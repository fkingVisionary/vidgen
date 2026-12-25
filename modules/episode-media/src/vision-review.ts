import { createHash } from 'node:crypto';
import type { ChannelProfile } from '@docengine/core';
import type { StageContext } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';
import { CONTACT_SHEET, mmss, type ContactSheet, type FrameSample, type SegmentTiming } from '@docengine/render';
import { z } from 'zod';
import { fitsUnder, imageTokens, usd } from './spend.ts';

/**
 * The final QA's frame-sample vision review (design §9.2): the contact sheets
 * of the master's sampled frames, a few per call, shown to the QA model (never
 * a creator's model) with the transcript line spoken at each frame, the
 * segment map, the stories' approved claims and the channel's brand rules. It
 * returns findings by frame label. Only a `photoreal` or `off-model-mascot`
 * finding at severity `blocking` is a brand-rule violation and blocks; every
 * other finding is a warning for the FINAL digest.
 *
 * The review fails closed: it is `failed` when a call does not answer (a
 * provider error, a refusal, an output that does not fit the schema), when a
 * call is not made (it has no price, or it would pass the review's dollar
 * ceiling), when there is nothing to look at, and when a blocking finding
 * names a frame the episode does not have. QA reports that as a blocking
 * finding: an episode nobody looked at never passes. The review stops at its
 * first such failure: it will be made again in full, so nothing more is paid
 * for this one.
 *
 * What it may spend (design §11): every call is estimated before the first is
 * made (its sheets as image tokens, its prompt, the answer's limit, at the QA
 * model's rates). A review whose calls do not all fit together, under the
 * job's ceiling and under what is left of the frame project's cap, is not
 * started: nothing is paid for a review that could not be finished. Each call
 * is then checked again before it is made, against what the ledger holds by
 * then. The frames looked at are capped (MAX_REVIEW_SHEETS sheets, sampled
 * evenly across the cut), and the cap is reported.
 *
 * A review that failed for its price (`budget` true: no price, or over a
 * ceiling) fails the same way on every run until a ceiling, the cap or the
 * model changes: QA reports it apart from a review that did not answer.
 */

/** The AI task of the vision review (mock fixtures and the ledger are keyed by it). */
export const EPISODE_QA_TASK = 'qa.episode.frames';
/** Bumped whenever the prompt changes what the reviewer is asked. */
export const EPISODE_QA_PROMPT_VERSION = 1;
/**
 * The prompt's version for a channel with the narrator on screen (SW-024): its brand rules say he narrates from the
 * corner, and off-model-mascot is worded for him. A channel without him is asked EPISODE_QA_PROMPT_VERSION's prompt,
 * byte for byte.
 */
export const EPISODE_QA_NARRATOR_PROMPT_VERSION = 2;
/** The version of the prompt a review asks (reviewSystemPrompt's `narrator`). */
export const episodeQaPromptVersion = (narrator: boolean): number => (narrator ? EPISODE_QA_NARRATOR_PROMPT_VERSION : EPISODE_QA_PROMPT_VERSION);
/** The brand rule a channel with the narrator adds (design §5), said of the cold open's clips too: he stands over them as well. */
export const NARRATOR_BRAND_RULE = "In story segments and over the cold open's clips the presenter stands small in the bottom-left corner as the narrator; that is intended.";
/**
 * The brand rule of a channel whose captions are burned in its caption look (SW-041): the reviewer sees them on every
 * frame with words, and holds them to the words spoken there.
 */
export const CAPTIONS_BRAND_RULE =
  'Captions are burned in along the bottom: the words spoken there, white with the word being spoken in yellow, thickly outlined, no box, at most two lines, always in the same place; that is intended. A caption that does not match the words spoken, is cut off, or covers a face or a lower third is a fault.';
/** Contact sheets per call (§9.2: one call per 3 sheets). */
export const SHEETS_PER_CALL = 3;
/** The most contact sheets one review looks at (12 calls): a longer cut's frames are sampled evenly down to them. */
export const MAX_REVIEW_SHEETS = 36;
/** The frames one contact sheet shows. */
export const FRAMES_PER_SHEET = CONTACT_SHEET.columns * CONTACT_SHEET.rows;
/** The most frames one review looks at. */
export const MAX_REVIEW_FRAMES = MAX_REVIEW_SHEETS * FRAMES_PER_SHEET;
/** A call's answer is cut off at this many tokens: the output a call is estimated at. */
export const REVIEW_MAX_TOKENS = 4000;
/** What one review (a job, every attempt of it) may spend when the stage is not told otherwise, in USD: four times the design's estimate (§9.2). */
export const DEFAULT_MAX_REVIEW_COST_USD = 1;

/** The dollar ceiling a review's calls are held to. */
export interface ReviewBudget {
  /** The most the job may have spent after a call, in USD. */
  ceilingUsd: number;
  /** What the job has spent so far (its ledger rows, every attempt). */
  spentUsd: () => Promise<number>;
  /** A call's estimate at the QA model's rates before it is made; null when the model has no price. */
  estimateUsd: (tokens: { input: number; output: number }) => number | null;
  /** The frame project's cap (design §11.1: its reserve and grants) and everything its ledger holds: no call takes the project past it. */
  project?: { capUsd: number; spentUsd: () => Promise<number> };
}

/** A call's tokens as the ceiling counts them: each sheet as image tokens, the prompt at three characters a token, the answer at its limit. */
export const reviewCallTokens = (sheets: readonly Pick<ContactSheet, 'width' | 'height'>[], promptChars: number) => ({
  input: sheets.reduce((n, s) => n + imageTokens(s.width, s.height), 0) + Math.ceil(promptChars / 3),
  output: REVIEW_MAX_TOKENS,
});

/** The frames a review looks at: all of them, or `max` sampled evenly across the cut (in order), and how many were left out. */
export function capReviewFrames<T>(samples: readonly T[], max: number = MAX_REVIEW_FRAMES): { kept: T[]; leftOut: number } {
  if (samples.length <= max) return { kept: [...samples], leftOut: 0 };
  const kept = Array.from({ length: max }, (_, i) => samples[Math.floor(((i + 0.5) * samples.length) / max)]!);
  return { kept, leftOut: samples.length - max };
}

/**
 * The frames a review looks at so that all of its calls fit what its ceilings leave: the cap's frames, or fewer,
 * sampled evenly across the cut, one call's worth fewer at a time until `fits` says the review's estimate does. A
 * review that did not fit was not started at all, and running QA again changed nothing: a long episode on a dear model
 * stopped for its owner with no way on. One call's frames are always kept: a review whose single call does not fit is
 * still refused by reviewFrames, with its reason. `leftOut` counts every sampled frame the review does not look at,
 * `forPrice` those of them left out for the price alone.
 */
export function fitReviewFrames<T>(samples: readonly T[], max: number, fits: (kept: readonly T[]) => boolean): { kept: T[]; leftOut: number; forPrice: number } {
  const perCall = SHEETS_PER_CALL * FRAMES_PER_SHEET;
  let { kept, leftOut } = capReviewFrames(samples, max);
  const capped = kept.length;
  while (kept.length > perCall && !fits(kept)) {
    // Whole calls only, one fewer each time.
    ({ kept, leftOut } = capReviewFrames(samples, (Math.ceil(kept.length / perCall) - 1) * perCall));
  }
  return { kept, leftOut, forPrice: capped - kept.length };
}

/**
 * The frames a try of the QA looks at: those an earlier try of the same job chose (`before`: their places among the
 * sampled ones), while what is left of their review fits, else fitReviewFrames' choice. Chosen anew each time, their
 * number was cut by what the tries before had spent, and none of the answers already paid for was about the same sheets
 * any more (KI-969).
 */
export function framesToReview<T>(
  samples: readonly T[],
  max: number,
  before: { frames: readonly number[]; forPrice: number } | null,
  fits: (kept: readonly T[]) => boolean,
): { kept: T[]; leftOut: number; forPrice: number } {
  const again = (before?.frames ?? []).flatMap((i) => (i < samples.length ? [samples[i]!] : []));
  if (before && again.length && again.length === before.frames.length && fits(again)) {
    return { kept: again, leftOut: samples.length - again.length, forPrice: before.forPrice };
  }
  return fitReviewFrames(samples, max, fits);
}

export const VISION_FINDING_KINDS = ['off-model-mascot', 'photoreal', 'text-artifact', 'irrelevant-to-narration', 'continuity', 'illegible-lower-third', 'other'] as const;
export type VisionFindingKind = (typeof VISION_FINDING_KINDS)[number];
/** The kinds that break a brand rule: at severity blocking they block the episode (§9.2). */
export const BRAND_BLOCKING_KINDS: readonly VisionFindingKind[] = ['photoreal', 'off-model-mascot'];

/** What the reviewer answers. */
export const VisionReviewOutput = z.object({
  findings: z
    .array(
      z.object({
        /** The frame's label as the sheet shows it ("S2 @ 03:20"). */
        frame: z.string().min(1).max(60),
        kind: z.enum(VISION_FINDING_KINDS),
        severity: z.enum(['blocking', 'warning']),
        detail: z.string().min(1).max(600),
      }),
    )
    .max(60),
});
export type VisionReviewOutput = z.infer<typeof VisionReviewOutput>;

/** A vision finding placed on the master. */
export interface VisionFinding {
  frame: string;
  kind: VisionFindingKind;
  /** As the reviewer said it. */
  severity: 'blocking' | 'warning';
  /** Whether it blocks the episode (a brand rule broken: BRAND_BLOCKING_KINDS at severity blocking). */
  blocks: boolean;
  detail: string;
  segmentKey?: string;
  atMs?: number;
}

export interface VisionReviewResult {
  /** done: every sheet was looked at and every blocking finding names a frame of the episode. failed: the review is not complete (it is made again). */
  status: 'done' | 'failed';
  findings: VisionFinding[];
  /** Calls made (a call that was refused before it was made is not one). */
  calls: number;
  sheets: number;
  frames: number;
  /** Why the review is not complete (failed status). */
  failures: string[];
  /** The estimates of the calls made, together (USD). */
  estimatedUsd: number;
  /** Failed for its price: a call had no price, or did not fit a ceiling. Running it again as it is changes nothing. */
  budget: boolean;
}

/**
 * The answers an earlier try of the job paid for (KI-969), by what was asked (reviewCallKey): a busy AI service in the
 * middle of a review threw them away, and the next try paid for them again out of the same ceiling, so that it looked
 * at fewer frames, or at none, though nothing was wrong with the episode.
 */
export interface KeptAnswers {
  of: (key: string) => VisionReviewOutput | undefined;
  keep: (key: string, answer: VisionReviewOutput) => Promise<void>;
}

/** What one call of the review asks, model and all: its sheets are the frames its message names, from one master. */
export const reviewCallKey = (model: string, system: string, content: string): string =>
  createHash('sha256').update(JSON.stringify([model, system, content])).digest('hex');

/** One sampled frame as the reviewer sees it: its label, its time and the words spoken there. */
export interface ReviewFrame {
  sample: FrameSample;
  label: string;
  transcript: string;
}

/** The brand rules the reviewer holds the frames to, from the channel's profile (§9.2); with the narrator on screen, NARRATOR_BRAND_RULE too; with captions burned in a caption look, CAPTIONS_BRAND_RULE. */
export function brandRulesOf(profile: Pick<ChannelProfile, 'identity' | 'visual'>): string[] {
  const p = profile.identity.presenter;
  const medium = profile.visual.medium;
  return [
    `Illustrated only: every picture is ${medium}. Nothing photographic: no photoreal backgrounds, people, objects or textures.`,
    ...(p
      ? [
          `The presenter, ${p.name}${p.aliases.length ? ` (also ${p.aliases.join(', ')})` : ''}, is always on model${p.look ? `: ${p.look}` : ''}.`,
          `The presenter never stands on a photograph or a photoreal background.`,
          ...(profile.visual.narrator ? [NARRATOR_BRAND_RULE] : []),
        ]
      : []),
    'Lower thirds are in the brand style: legible, inside the frame, never cut off or overlapping other text.',
    'No garbled, misspelt or meaningless text drawn into a picture.',
    ...(profile.visual.captionLook && profile.visual.burnInCaptions !== false ? [CAPTIONS_BRAND_RULE] : []),
  ];
}

/**
 * The reviewer's instructions (the system prompt). With `narrator` (the channel has him on screen) off-model-mascot is
 * worded for him in his corner (design §5); without it the prompt is EPISODE_QA_PROMPT_VERSION's, byte for byte.
 */
export function reviewSystemPrompt(brandRules: readonly string[], o: { narrator?: boolean } = {}): string {
  return [
    "You are the final quality reviewer of an illustrated documentary episode. You did not make it, and you judge only what the frames show against the channel's brand rules and the narration.",
    'Each contact sheet shows frames of the finished episode, each under its label: "<segment> @ <mm:ss>".',
    'Report only real problems you can see. Name each by its frame label exactly as printed. Kinds:',
    o.narrator
      ? "- off-model-mascot: the presenter is drawn wrongly (shape, colours, face, proportions), mirrored, or covers a story character's face or the words on the picture;"
      : '- off-model-mascot: the presenter is drawn wrongly (shape, colours, face, proportions) or appears where it must not;',
    '- photoreal: anything photographic or photoreal;',
    '- text-artifact: garbled, misspelt or meaningless text in the picture;',
    '- irrelevant-to-narration: the picture has nothing to do with the words spoken at that moment;',
    '- continuity: a jarring change between neighbouring frames of the same segment;',
    '- illegible-lower-third: a lower third that cannot be read or is cut off;',
    '- other: anything else a viewer would notice as a fault.',
    'Severity: blocking only for a clear brand-rule violation a viewer would notice; warning otherwise. Frames at a segment boundary may be darker (each segment fades from and to black): that is not a fault.',
    'The brand rules:',
    ...brandRules.map((r) => `- ${r}`),
    'Answer with the findings only; no findings means the frames are fine.',
  ].join('\n');
}

/** The user message of one call: the segment map, the approved claims, and each frame's label with the words spoken there. */
export function reviewPrompt(a: { segmentMap: readonly string[]; claims: readonly string[]; frames: readonly ReviewFrame[]; sheetLabels: readonly (readonly string[])[] }): string {
  return [
    'The episode, segment by segment:',
    ...a.segmentMap.map((l) => `- ${l}`),
    ...(a.claims.length ? ['', "The stories' approved claims (what the narration may state as fact):", ...a.claims.map((c) => `- ${c}`)] : []),
    '',
    ...a.sheetLabels.flatMap((labels, i) => [`Sheet ${i + 1} shows, left to right and top to bottom:`, ...labels.map((l) => `- ${l}: "${a.frames.find((f) => f.label === l)?.transcript ?? ''}"`)]),
  ].join('\n');
}

/**
 * What a review of these frames is estimated at before a sheet is drawn, in USD: its calls as reviewFrames plans them
 * (SHEETS_PER_CALL sheets a call, the same prompts), each sheet at the size contactSheets gives it, and none for a call
 * whose answer is kept (`answered`, told what it asks). Null when the model has no price.
 */
export function reviewEstimateUsd(a: {
  frames: readonly ReviewFrame[];
  segmentMap: readonly string[];
  claims: readonly string[];
  brandRules: readonly string[];
  narrator?: boolean;
  estimateUsd: ReviewBudget['estimateUsd'];
  answered?: (system: string, content: string) => boolean;
}): number | null {
  const system = reviewSystemPrompt(a.brandRules, { narrator: !!a.narrator });
  const cellHeight = CONTACT_SHEET.labelHeight + CONTACT_SHEET.tileHeight;
  const sheets: { width: number; height: number; labels: string[] }[] = [];
  for (let first = 0; first < a.frames.length; first += FRAMES_PER_SHEET) {
    const group = a.frames.slice(first, first + FRAMES_PER_SHEET);
    sheets.push({ width: CONTACT_SHEET.columns * CONTACT_SHEET.tileWidth, height: Math.ceil(group.length / CONTACT_SHEET.columns) * cellHeight, labels: group.map((f) => f.label) });
  }
  let whole = 0;
  for (let first = 0; first < sheets.length; first += SHEETS_PER_CALL) {
    const group = sheets.slice(first, first + SHEETS_PER_CALL);
    const content = reviewPrompt({ segmentMap: a.segmentMap, claims: a.claims, frames: a.frames, sheetLabels: group.map((x) => x.labels) });
    const estimate = a.estimateUsd(reviewCallTokens(group, system.length + content.length));
    if (estimate === null) return null;
    if (!a.answered?.(system, content)) whole += estimate;
  }
  return +whole.toFixed(6);
}

/** The segment map lines (key, role, where it plays, a story's title). */
export const segmentMapOf = (timeline: readonly SegmentTiming[], titles: Readonly<Record<string, string>>) =>
  timeline.map((s) => `${s.segmentKey} (${s.role.toLowerCase().replace('_', ' ')}${titles[s.segmentKey] ? `: "${titles[s.segmentKey]}"` : ''}) ${mmss(s.startMs)}–${mmss(s.startMs + s.durationMs)}`);

/** A label as a reviewer may write it: "<segment> @ mm:ss" first, whatever follows ("S2 @ 03:20 (top left)", "S2@03:20"). */
const LABEL = /^(\S+?)\s*@\s*(\d+):(\d{2})(?!\d)/;

/**
 * A finding's frame on the master, read leniently: the sampled frame with that label, else the sampled frame whose
 * label the text starts with, else the segment and time its leading "<segment> @ mm:ss" names. Nothing when it names
 * no segment of the episode.
 */
export function placeFinding(frame: string, frames: readonly ReviewFrame[], segmentKeys: ReadonlySet<string>): { segmentKey?: string; atMs?: number } {
  const text = frame.trim();
  const m = LABEL.exec(text);
  const label = m ? `${m[1]} @ ${m[2]!.padStart(2, '0')}:${m[3]}` : null;
  const known = frames.find((f) => f.label === text) ?? (label ? frames.find((f) => f.label === label) : undefined);
  if (known) return { segmentKey: known.sample.segmentKey, atMs: known.sample.atMs };
  if (m && segmentKeys.has(m[1]!)) return { segmentKey: m[1]!, atMs: (Number(m[2]) * 60 + Number(m[3])) * 1000 };
  return {};
}

/**
 * The review: `SHEETS_PER_CALL` sheets per call, all of them estimated before the first is made, and each made
 * through the job's ledger on the QA model only while it fits the ceilings. A call that fails is not retried here (a
 * retryable error is the job's to retry: `retry` true rethrows it). The review stops at the first thing that leaves
 * it failed.
 */
export async function reviewFrames(
  ctx: StageContext,
  a: {
    qaModel: string;
    sheets: readonly ContactSheet[];
    frames: readonly ReviewFrame[];
    segmentMap: readonly string[];
    claims: readonly string[];
    brandRules: readonly string[];
    /** The channel has the narrator on screen (SW-024): the prompt worded for him (reviewSystemPrompt), at its own version. */
    narrator?: boolean;
    segmentKeys: ReadonlySet<string>;
    retry: boolean;
    budget: ReviewBudget;
    kept?: KeptAnswers;
  },
): Promise<VisionReviewResult> {
  const out: VisionReviewResult = { status: 'done', findings: [], calls: 0, sheets: a.sheets.length, frames: a.frames.length, failures: [], estimatedUsd: 0, budget: false };
  const fail = (why: string) => {
    out.status = 'failed';
    out.failures.push(why.slice(0, 400));
    return out;
  };
  const unaffordable = (why: string) => {
    out.budget = true;
    return fail(why);
  };
  /** Which ceiling a spend estimated at `ask` would pass, in words; null when it fits both. */
  const over = async (ask: number): Promise<string | null> => {
    const spent = await a.budget.spentUsd();
    if (!fitsUnder(spent, ask, a.budget.ceilingUsd)) return `this QA has spent ${usd(spent)} of the ${usd(a.budget.ceilingUsd)} its review may cost`;
    if (!a.budget.project) return null;
    const all = await a.budget.project.spentUsd();
    return fitsUnder(all, ask, a.budget.project.capUsd) ? null : `the frame project has spent ${usd(all)} of its cap of ${usd(a.budget.project.capUsd)}`;
  };
  // Nothing to look at is not a pass.
  if (!a.sheets.length || !a.frames.length) return fail('no frame of the master could be sampled, so nothing was looked at');
  const system = reviewSystemPrompt(a.brandRules, { narrator: !!a.narrator });
  // Every call and its price, before the first is made.
  const plan: {
    which: string;
    group: readonly ContactSheet[];
    content: string;
    estimate: number;
    key: string;
    /** Its answer, where an earlier try of the job was given it. */
    saved: VisionReviewOutput | undefined;
  }[] = [];
  for (let first = 0; first < a.sheets.length; first += SHEETS_PER_CALL) {
    const group = a.sheets.slice(first, first + SHEETS_PER_CALL);
    const content = reviewPrompt({ segmentMap: a.segmentMap, claims: a.claims, frames: a.frames, sheetLabels: group.map((s) => s.labels) });
    const which = `call ${plan.length + 1} (sheets ${first + 1}–${first + group.length})`;
    const estimate = a.budget.estimateUsd(reviewCallTokens(group, system.length + content.length));
    if (estimate === null) return unaffordable(`the reviewer could not be priced: ${a.qaModel} has no price with the AI provider, and a call that cannot be priced is never made (${which} was not made)`);
    const key = reviewCallKey(a.qaModel, system, content);
    plan.push({ which, group, content, estimate, key, saved: a.kept?.of(key) });
  }
  const place = (answer: VisionReviewOutput) =>
    answer.findings.map((f): VisionFinding => ({
      ...f,
      blocks: f.severity === 'blocking' && BRAND_BLOCKING_KINDS.includes(f.kind),
      ...placeFinding(f.frame, a.frames, a.segmentKeys),
    }));
  // A review that cannot be finished under its ceilings is not started: its first calls would be paid for nothing.
  const left = plan.filter((c) => !c.saved);
  const whole = +left.reduce((n, c) => n + c.estimate, 0).toFixed(6);
  const short = left.length ? await over(whole) : null;
  if (short) {
    const all = `its ${left.length} call(s) are estimated at ${usd(whole)} together`;
    return unaffordable(`the review was not started: ${all}, and ${short}`);
  }
  for (const { which, group, content, estimate, key, saved } of plan) {
    // Answered in an earlier try of this job, and paid for in it: a call of this review all the same.
    if (saved) {
      out.calls++;
      out.estimatedUsd = +(out.estimatedUsd + estimate).toFixed(6);
      out.findings.push(...place(saved));
      continue;
    }
    // Again before each call, against what the ledger holds by now (a call may be booked above its estimate).
    const stop = await over(estimate);
    if (stop) return unaffordable(`${which} was not made: it is estimated at ${usd(estimate)}, and ${stop}`);
    out.calls++;
    out.estimatedUsd = +(out.estimatedUsd + estimate).toFixed(6);
    try {
      const r = await ctx.callProvider(
        'ai',
        'generateObject',
        () =>
          ctx.providers.ai.generateObject({
            task: EPISODE_QA_TASK,
            schema: VisionReviewOutput,
            schemaName: 'EpisodeFrameReview',
            system,
            cacheSystemPrompt: true,
            messages: [{ role: 'user', content, images: group.map((s, i) => ({ mimeType: 'image/jpeg' as const, data: s.image, label: `SHEET ${i + 1}` })) }],
            model: a.qaModel,
            effort: 'low',
            maxTokens: REVIEW_MAX_TOKENS,
            signal: ctx.signal,
          }),
        { request: { task: EPISODE_QA_TASK, promptVersion: episodeQaPromptVersion(!!a.narrator), sheets: group.length, frames: group.reduce((n, s) => n + s.labels.length, 0), model: a.qaModel, estimatedUsd: estimate }, summarize: (x) => x.object },
      );
      const placed = place(r.object);
      out.findings.push(...placed);
      // A blocking finding nobody can place is no answer: no segment could be fixed for it, and a re-run must look again.
      const lost = placed.filter((f) => f.blocks && !f.segmentKey);
      if (lost.length) return fail(`${which}: ${lost.length} blocking finding(s) name a frame the episode does not have (${lost.map((f) => `"${f.frame}"`).join(', ')})`);
      await a.kept?.keep(key, r.object);
    } catch (err) {
      // A cancelled job, or a defect of the code, is not the reviewer's silence; a retryable failure is the job's to retry while it can.
      if (ctx.signal.aborted || !(err instanceof ProviderError) || (err.retryable && a.retry)) throw err;
      return fail(`${which}: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
    }
  }
  return out;
}
