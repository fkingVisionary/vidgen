import type { ChannelProfile } from '@docengine/core';
import type { StageContext } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';
import { mmss, type ContactSheet, type FrameSample, type SegmentTiming } from '@docengine/render';
import { z } from 'zod';

/**
 * The final QA's frame-sample vision review (design §9.2): the contact sheets
 * of the master's sampled frames, a few per call, shown to the QA model (never
 * a creator's model) with the transcript line spoken at each frame, the
 * segment map, the stories' approved claims and the channel's brand rules. It
 * returns findings by frame label. Only a `photoreal` or `off-model-mascot`
 * finding at severity `blocking` is a brand-rule violation and blocks; every
 * other finding is a warning for the FINAL digest.
 *
 * The review fails closed: a call that does not answer (a provider error, a
 * refusal, an output that does not fit the schema) leaves the review failed,
 * and QA reports that as a blocking finding: an episode nobody looked at
 * never passes.
 */

/** The AI task of the vision review (mock fixtures and the ledger are keyed by it). */
export const EPISODE_QA_TASK = 'qa.episode.frames';
/** Bumped whenever the prompt changes what the reviewer is asked. */
export const EPISODE_QA_PROMPT_VERSION = 1;
/** Contact sheets per call (§9.2: one call per 3 sheets). */
export const SHEETS_PER_CALL = 3;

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
  status: 'done' | 'failed';
  findings: VisionFinding[];
  calls: number;
  sheets: number;
  frames: number;
  /** Why calls did not answer (failed status). */
  failures: string[];
}

/** One sampled frame as the reviewer sees it: its label, its time and the words spoken there. */
export interface ReviewFrame {
  sample: FrameSample;
  label: string;
  transcript: string;
}

/** The brand rules the reviewer holds the frames to, from the channel's profile (§9.2). */
export function brandRulesOf(profile: Pick<ChannelProfile, 'identity' | 'visual'>): string[] {
  const p = profile.identity.presenter;
  const medium = profile.visual.medium;
  return [
    `Illustrated only: every picture is ${medium}. Nothing photographic: no photoreal backgrounds, people, objects or textures.`,
    ...(p
      ? [
          `The presenter, ${p.name}${p.aliases.length ? ` (also ${p.aliases.join(', ')})` : ''}, is always on model${p.look ? `: ${p.look}` : ''}.`,
          `The presenter never stands on a photograph or a photoreal background.`,
        ]
      : []),
    'Lower thirds are in the brand style: legible, inside the frame, never cut off or overlapping other text.',
    'No garbled, misspelt or meaningless text drawn into a picture.',
  ];
}

/** The reviewer's instructions (the system prompt). */
export function reviewSystemPrompt(brandRules: readonly string[]): string {
  return [
    "You are the final quality reviewer of an illustrated documentary episode. You did not make it, and you judge only what the frames show against the channel's brand rules and the narration.",
    'Each contact sheet shows frames of the finished episode, each under its label: "<segment> @ <mm:ss>".',
    'Report only real problems you can see. Name each by its frame label exactly as printed. Kinds:',
    '- off-model-mascot: the presenter is drawn wrongly (shape, colours, face, proportions) or appears where it must not;',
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

/** The segment map lines (key, role, where it plays, a story's title). */
export const segmentMapOf = (timeline: readonly SegmentTiming[], titles: Readonly<Record<string, string>>) =>
  timeline.map((s) => `${s.segmentKey} (${s.role.toLowerCase().replace('_', ' ')}${titles[s.segmentKey] ? `: "${titles[s.segmentKey]}"` : ''}) ${mmss(s.startMs)}–${mmss(s.startMs + s.durationMs)}`);

const LABEL = /^(\S+) @ (\d+):(\d{2})$/;

/** A finding's frame on the master: the sampled frame with that label, else the segment and time the label names. */
export function placeFinding(frame: string, frames: readonly ReviewFrame[], segmentKeys: ReadonlySet<string>): { segmentKey?: string; atMs?: number } {
  const known = frames.find((f) => f.label === frame.trim());
  if (known) return { segmentKey: known.sample.segmentKey, atMs: known.sample.atMs };
  const m = LABEL.exec(frame.trim());
  if (m && segmentKeys.has(m[1]!)) return { segmentKey: m[1]!, atMs: (Number(m[2]) * 60 + Number(m[3])) * 1000 };
  return {};
}

/**
 * The review: `SHEETS_PER_CALL` sheets per call, each through the job's ledger on the QA model. A call that fails is
 * not retried here (a retryable error is the job's to retry: `retry` true rethrows it); the review is then failed.
 */
export async function reviewFrames(
  ctx: StageContext,
  a: { qaModel: string; sheets: readonly ContactSheet[]; frames: readonly ReviewFrame[]; segmentMap: readonly string[]; claims: readonly string[]; brandRules: readonly string[]; segmentKeys: ReadonlySet<string>; retry: boolean },
): Promise<VisionReviewResult> {
  const out: VisionReviewResult = { status: 'done', findings: [], calls: 0, sheets: a.sheets.length, frames: a.frames.length, failures: [] };
  const system = reviewSystemPrompt(a.brandRules);
  for (let first = 0; first < a.sheets.length; first += SHEETS_PER_CALL) {
    const group = a.sheets.slice(first, first + SHEETS_PER_CALL);
    const content = reviewPrompt({ segmentMap: a.segmentMap, claims: a.claims, frames: a.frames, sheetLabels: group.map((s) => s.labels) });
    out.calls++;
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
            maxTokens: 4000,
            signal: ctx.signal,
          }),
        { request: { task: EPISODE_QA_TASK, promptVersion: EPISODE_QA_PROMPT_VERSION, sheets: group.length, frames: group.reduce((n, s) => n + s.labels.length, 0), model: a.qaModel }, summarize: (x) => x.object },
      );
      for (const f of r.object.findings) {
        out.findings.push({ ...f, blocks: f.severity === 'blocking' && BRAND_BLOCKING_KINDS.includes(f.kind), ...placeFinding(f.frame, a.frames, a.segmentKeys) });
      }
    } catch (err) {
      // A cancelled job, or a defect of the code, is not the reviewer's silence; a retryable failure is the job's to retry while it can.
      if (ctx.signal.aborted || !(err instanceof ProviderError) || (err.retryable && a.retry)) throw err;
      out.status = 'failed';
      out.failures.push(`call ${out.calls} (sheets ${first + 1}–${first + group.length}): ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
    }
  }
  return out;
}
