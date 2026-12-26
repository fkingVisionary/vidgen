import { z } from 'zod';
import type { OwnerHoldChoice } from '../episode-hold.ts';
import {
  EPISODE_SEGMENT_ROLES,
  EPISODE_STATUSES,
  type CommissioningOutcome,
  type CommissioningStage,
  type EpisodeCandidateStatus,
  type EpisodeCutStatus,
  type EpisodeSegmentRole,
  type EpisodeSegmentStatus,
  type EpisodeStatus,
  type JobType,
} from '../enums.ts';
import { usdToMicros } from '../cost.ts';
import { ChannelFormat, CommissioningProfile, type FormatKey, type MinuteRange } from './channel-profile.ts';
import { JudgeScore, type Rubric } from './judge.ts';
import { RENDER_WORDS_MAX } from './render-words.ts';
import { IdeaRisk, type IdeaBand, type VideoPackageView } from './studio.ts';

/**
 * Anthology episodes (docs/design/ANTHOLOGY_EPISODES.md): the contracts the
 * episode's work packages share. An episode composes independently researched
 * story projects (kind EPISODE_STORY) with the connective segments its frame
 * project (kind EPISODE_FRAME) narrates; the EpisodeDirector drives it, the
 * Judge scores its gates (COMMISSION, EPISODE, EPISODE_FINAL), and the owner
 * decides Gate 1 (the theme) and Gate 2 (the finished episode).
 */

const Text = (max: number) => z.string().trim().min(1).max(max);

// ── Loop bounds ──────────────────────────────────────────────────────────────

/**
 * The bounds of every loop an episode can go round (§3.7). They are code constants, never configuration: when one is
 * exhausted the Director escalates to the owner (more research: the candidate goes to reserve; FINAL send-backs: Gate 2
 * with the faults listed). The story gates' own send-backs stay SEND_BACK_LIMITS.
 */
export const EPISODE_LOOPS = {
  /** Replacement stories per episode (a candidate rejected, failed or dropped, replaced from the pitch, a reserve or a repitch). */
  replacements: 3,
  /** Repitches per episode (a top-up pitch with the theme fixed). */
  repitches: 1,
  /** More-research rounds per candidate (a REVIEW-band candidate's one further round; after it, reserve). */
  moreResearch: 1,
  /** Extra calls inside one pitch job when the pitch lacks variety (after it, the weak pitch is flagged at Gate 1). */
  pitchTopUps: 1,
  /**
   * Runtime adjustments per episode. They are exactly: adding a story, promoting the standby, dropping a story and
   * tightening a story. Commissioning a standby is not one (it prepares for a promotion, which must still be
   * possible), and neither is an escalation or a check that finds the runtime in its window.
   */
  runtimeAdjustments: 2,
  /** Send-backs of the running order at the EPISODE gate. */
  episodeSendBacks: 2,
  /** Send-backs of a cut at the EPISODE_FINAL gate. */
  finalSendBacks: 1,
  /** Re-runs of EPISODE_QA on one READY cut whose only blocking findings target QA (the vision review is not complete); after them, the owner. */
  qaReruns: 2,
  /** Actions per Director advance (the next sweep goes on from there). */
  directorActions: 8,
  /** The Director's lease on an episode row (seconds); renewed before each action. */
  leaseSec: 300,
} as const;
export type EpisodeLoop = keyof typeof EPISODE_LOOPS;

// ── Keys and small vocabularies ──────────────────────────────────────────────

/** A candidate's key within its episode: K1, K2, … (a top-up or a repitch continues the numbering). */
export const CandidateKey = z.string().regex(/^K[1-9]\d?$/, 'a candidate key: K1, K2, …');

/** A segment's key within a running order: COLD_OPEN, INTRO, S1…, T1… (T1 bridges S1 → S2), CONCLUSION. */
export const SegmentKey = z.string().regex(/^(?:COLD_OPEN|INTRO|CONCLUSION|[ST][1-9]\d?)$/, 'a segment key: COLD_OPEN, INTRO, S1…, T1… or CONCLUSION');
export type SegmentKey = z.infer<typeof SegmentKey>;

/** A story's identity across episodes (storyKeyOf(subjectKey)): lower-case words joined by hyphens, at most 80 characters. */
const StoryKeyText = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'a story key: lower-case words joined by hyphens').max(80);

/** A story's tone (one per candidate): the running order keeps similar tones, and two tragedies, apart. */
export const STORY_TONES = ['MYSTERY', 'TRIUMPH', 'TRAGEDY', 'ABSURD', 'WONDER', 'SCANDAL'] as const;
export type StoryTone = (typeof STORY_TONES)[number];

/** A commissioning band (by code, from the profile's strongAt and reviewAt and the floors): the bands an idea has. */
export type CommissionBand = IdeaBand;

/** A pilot tells fewer stories than the format's count (§5.7), never fewer than this. */
export const PILOT_MIN_STORIES = 3;

/** The most stories an episode's first pitch suggests when the owner says how many (EpisodePitchInput.suggest). */
export const MAX_SUGGESTIONS = 12;

/** Candidate keys run K1…K99 (CandidateKey): no story is pitched for an episode past the 99th. */
export const MAX_CANDIDATE_NUMBER = 99;

/**
 * The owner's "suggest more" while the pitch waits for Gate 1 (EpisodeService.suggestMore): at most `asks` asks an
 * episode (an ask whose job failed or was cancelled is not counted), each for `min` to `max` more stories, with a
 * note of at most `noteMax` characters.
 */
export const SUGGEST_MORE = { asks: 3, min: 1, max: 8, noteMax: 500 } as const;

/** A catalogue story's QA: its render passed the ANIMATION gate, then its episode passed final QA, or it was withdrawn. */
export const CATALOGUE_QA_STATUSES = ['RENDER_PASSED', 'EPISODE_QA_PASSED', 'WITHDRAWN'] as const;
export type CatalogueQaStatus = (typeof CATALOGUE_QA_STATUSES)[number];

/** The episode's own jobs (artifact side jobs on its frame project). */
export const EPISODE_JOB_TYPES = ['EPISODE_PITCH', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE', 'EPISODE_QA'] as const satisfies readonly JobType[];
export type EpisodeJobType = (typeof EPISODE_JOB_TYPES)[number];

/**
 * The commissioning ledger's idempotency keys (§2.7): each names the durable fact its row was derived from, so a
 * replayed advance, a sweep racing a nudge or a crash between two writes never writes a second row.
 */
export const DECISION_KEYS = {
  /** PITCH / REJECTED: the resurfacing guard dropped the candidate inside the pitch job. */
  guard: (episodeId: string, candidateKey: string) => `guard:${episodeId}:${candidateKey}`,
  /** PITCH / REJECTED: the owner struck the candidate at Gate 1. */
  strike: (episodeId: string, candidateKey: string) => `strike:${episodeId}:${candidateKey}`,
  /** RESEARCH / any outcome: the COMMISSION judgement. */
  commission: (judgementId: string) => `commission:${judgementId}`,
  /** RESEARCH / ACCEPTED: a person approved the story's research while no COMMISSION judgement decided it (L0-EP: the channel at L0). */
  researchApproved: (approvalId: string) => `research-approved:${approvalId}`,
  /** RESEARCH / REJECTED: a failed RESEARCH job with a research quality failure. */
  researchFailed: (jobId: string) => `research-failed:${jobId}`,
  /** STORY or SCRIPT / REJECTED: an approved architecture or script below the format's runtime floor. */
  runtime: (projectId: string, stage: Extract<CommissioningStage, 'STORY' | 'SCRIPT'>, version: number) => `runtime:${projectId}:${stage}:${version}`,
  /** EPISODE / RESERVE: a story dropped from an order, or a standby released at the measured checkpoint. */
  order: (episodeId: string, orderVersion: number, candidateKey: string) => `order:${episodeId}:${orderVersion}:${candidateKey}`,
  /** FINAL / REJECTED: the owner rejected the whole episode at Gate 2. */
  final: (cutId: string, candidateKey: string) => `final:${cutId}:${candidateKey}`,
  /** The source row's stage / REJECTED, retired: the owner retired a story from the ledger. */
  retire: (sourceDecisionId: string) => `retire:${sourceDecisionId}`,
  /** The story's stage / REJECTED: the owner chose to replace the story when they cleared a hold (EpisodeResumeInput REPLACE). */
  replace: (resumeEventId: string, candidateKey: string) => `replace:${resumeEventId}:${candidateKey}`,
} as const;

// ── The Director's record: status changes, holds and resumes ─────────────────

/**
 * The ProjectEvent written on the episode's frame project at every change of the episode's status (the pitch, Gate 1,
 * every Director transition), in the transaction that changes it: the episode's "since" and its step history.
 */
export const EPISODE_STATUS_CHANGED = 'EPISODE_STATUS_CHANGED';

/** An EPISODE_STATUS_CHANGED event's data: from (null when the episode is made), to, why and who. */
export const EpisodeStatusChangedData = z.looseObject({
  episodeId: z.uuid(),
  from: z.enum(EPISODE_STATUSES).nullable(),
  to: z.enum(EPISODE_STATUSES),
  reason: z.string().min(1),
  by: z.string().min(1),
});
export type EpisodeStatusChangedData = z.infer<typeof EpisodeStatusChangedData>;

/**
 * What an episode can be held for (an escalation: the Director does nothing more until the owner clears it). The kind
 * is the start of episodes.hold_reason (`<kind>: <sentence>`, as a weak pitch's `pitch:` always was) and travels in
 * the EPISODE_ESCALATED event's data, so the dashboard reads it without a column. `frame` (L0-FRAME, KI-640): at L0
 * the presenter's lines wait for the owner's step on the frame's own page (its script approved, its lines voiced, its
 * narration approved); the hold offers no choice and clears itself once the step is done.
 */
export const EPISODE_HOLD_KINDS = ['budget', 'runtime', 'order', 'research', 'qa', 'final', 'config', 'job-failed', 'pitch', 'first-script', 'first-watch', 'frame'] as const;
export type EpisodeHoldKind = (typeof EPISODE_HOLD_KINDS)[number];

/** episodes.hold_reason for a hold of `kind`: `<kind>: <sentence>` (at most 1000 characters). */
export function holdReasonOf(kind: EpisodeHoldKind, sentence: string): string {
  const reason = `${kind}: ${sentence.trim()}`;
  return reason.length > 1000 ? `${reason.slice(0, 999)}…` : reason;
}

/** The kind a hold_reason starts with (null: none, or a reason written before hold kinds). */
export function holdKindOf(reason: string | null | undefined): EpisodeHoldKind | null {
  if (!reason) return null;
  const m = /^([a-z-]+):/.exec(reason);
  return m && (EPISODE_HOLD_KINDS as readonly string[]).includes(m[1]!) ? (m[1] as EpisodeHoldKind) : null;
}

/** A hold's sentence without its kind (what the owner reads). */
export function holdSentenceOf(reason: string): string {
  return holdKindOf(reason) ? reason.slice(reason.indexOf(':') + 1).trim() : reason;
}

/**
 * What the owner can choose when they clear a hold (EpisodeService.resume): go on as things stand (after a fix made
 * elsewhere: a job retried, the guide repaired, the budget raised), pitch more stories once more, go on with the
 * stories at hand (never fewer than PILOT_MIN_STORIES), or replace one story (named by its candidate key). Each
 * escalation offers the choices that make sense for it, in its event's data; resume accepts only those.
 *
 * For a story the owner named in the pitch request that could not be pitched (NAMED_RESUME_ACTIONS, each naming the
 * story by its number, `named`): look for it once more (one more pitch call), drop it (its place goes to the next
 * story), or swap in a spare candidate in its place (by its candidate key).
 *
 * REOPEN answers the hold on a finished story rewound by hand on its own project (the story the hold is about): it is
 * reopened for its fix (its render is made again from where it was rewound, with the fix granted to it), instead of
 * the episode going on with its render.
 *
 * ACCEPT answers the hold on a story's render the Judge would not pass (render-escalated, KI-360): the owner takes the
 * render as it is for the story's segment (EPISODE_RENDER_ACCEPTED), instead of re-planning the shot.
 *
 * GRANT answers the hold on a story over its share of the episode's budget (story-over-share, PILOT-DRY): the story is
 * given more from what the episode has not committed (EPISODE_BUDGET_GRANTED), and its Autopilot tries the step again.
 *
 * CHANGE answers the stops of "Make one story first" (PILOT-SAFE-1, SW-040) with the owner's words (`note`, required):
 * at the first ("Read story 1's script") story 1's script is revised with them as the brief, at the second ("Watch
 * story 1") story 1 is rendered again with them as its fixes; the stop comes back once the Judge passes the change.
 * CONTINUE at those stops is "Looks good" and "Make the rest". On the hold of any other story's finished render
 * (render-escalated, KI-984) CHANGE has that story rendered again with the words as its fixes, in the episode's render
 * turn and within the story's share, or asks once for what it is short of; a new render that comes to nothing brings
 * the finished one back to be kept.
 */
export const EPISODE_RESUME_ACTIONS = ['CONTINUE', 'REPITCH', 'PROCEED', 'REPLACE', 'KEEP_LOOKING', 'DROP', 'SWAP', 'REOPEN', 'ACCEPT', 'GRANT', 'CHANGE'] as const;
export type EpisodeResumeAction = (typeof EPISODE_RESUME_ACTIONS)[number];
/** The choices about one story the owner named: each names it by its number (1 = the first named). */
export const NAMED_RESUME_ACTIONS = ['KEEP_LOOKING', 'DROP', 'SWAP'] as const satisfies readonly EpisodeResumeAction[];

/** A story the owner named, by its number in the pitch request's `named` (1 = the first). */
const NamedNumber = z.number().int().min(1).max(12);

/** One choice an escalation offers the owner. */
export const EpisodeHoldChoice = z.strictObject({
  action: z.enum(EPISODE_RESUME_ACTIONS),
  /** What the button says. */
  label: Text(200),
  /** REPLACE: the story it replaces. SWAP: the spare it suggests (any spare candidate is accepted). */
  candidateKey: CandidateKey.optional(),
  /** KEEP_LOOKING, DROP, SWAP: the story the owner named that the choice is about. */
  named: NamedNumber.optional(),
  /** CHANGE (KI-984): the words its box starts with, the owner's own whose render came to nothing. */
  note: Text(RENDER_WORDS_MAX).optional(),
});
export type EpisodeHoldChoice = z.infer<typeof EpisodeHoldChoice>;

/** The ProjectEvent of an episode's escalation (on its frame project): the hold it set, why, and the owner's choices. */
export const EPISODE_ESCALATED = 'EPISODE_ESCALATED';

/** An EPISODE_ESCALATED event's data. An escalation never changes the episode's status. */
export const EpisodeEscalatedData = z.looseObject({
  episodeId: z.uuid(),
  kind: z.enum(EPISODE_HOLD_KINDS),
  /** The short stable code (the Autopilot's escalation codes: budget, config, job-failed, rounds-exhausted, …). */
  code: z.string().min(1).max(40),
  /** What the escalation is about (dedupe): the same key is not escalated twice without a resume between. */
  key: z.string().min(1).max(300),
  /** The episode's status, unchanged by the escalation. */
  status: z.enum(EPISODE_STATUSES),
  message: z.string().min(1),
  /** At most 40: three for each story the owner named that could not be pitched, or a handful otherwise. */
  choices: z.array(EpisodeHoldChoice).max(40),
  /** The numbers behind it (a budget refusal's committed, cap and headroom; counts used of their bounds). */
  numbers: z.record(z.string(), z.number()).optional(),
});
export type EpisodeEscalatedData = z.infer<typeof EpisodeEscalatedData>;

/** The owner clears an episode's hold with one of the choices its escalation offered (and a note, kept with it). */
export const EpisodeResumeInput = z
  .strictObject({
    action: z.enum(EPISODE_RESUME_ACTIONS),
    candidateKey: CandidateKey.optional(),
    /** KEEP_LOOKING, DROP, SWAP: the story the owner named that the choice is about (its number, 1 = the first). */
    named: NamedNumber.optional(),
    note: z.string().trim().max(RENDER_WORDS_MAX).optional(),
    /**
     * KI-1008: when the hold this answers was set (the view's `heldAt`), so that an old page, or a tap that lands on the
     * next question, answers nothing (absent: not checked, as every answer was before).
     */
    heldAt: z.iso.datetime().optional(),
  })
  .superRefine((d, ctx) => {
    const aboutNamed = (NAMED_RESUME_ACTIONS as readonly string[]).includes(d.action);
    if (d.action === 'REPLACE' && !d.candidateKey) ctx.addIssue({ code: 'custom', message: 'REPLACE names the story it replaces (candidateKey)', path: ['candidateKey'] });
    if (d.action === 'SWAP' && !d.candidateKey) ctx.addIssue({ code: 'custom', message: 'SWAP names the spare story it puts in (candidateKey)', path: ['candidateKey'] });
    // KI-1008: CONTINUE names a story at one hold alone, "Watch story n": the one to make next (the service holds it to that).
    if (!(['REPLACE', 'SWAP', 'CONTINUE'] as string[]).includes(d.action) && d.candidateKey) ctx.addIssue({ code: 'custom', message: 'only REPLACE, SWAP and CONTINUE name a story', path: ['candidateKey'] });
    if (aboutNamed && d.named === undefined) ctx.addIssue({ code: 'custom', message: `${d.action} says which story you named it is about (named: its number)`, path: ['named'] });
    if (!aboutNamed && d.named !== undefined) ctx.addIssue({ code: 'custom', message: 'only KEEP_LOOKING, DROP and SWAP are about a story you named', path: ['named'] });
    if (d.action === 'CHANGE' && (d.note?.length ?? 0) < 3) ctx.addIssue({ code: 'custom', message: 'say what to change (a few words, in note)', path: ['note'] });
  });
export type EpisodeResumeInput = z.infer<typeof EpisodeResumeInput>;

/** The ProjectEvent of a cleared hold (on the frame project): the owner's choice, which the Director acts on. */
export const EPISODE_RESUMED = 'EPISODE_RESUMED';

/** An EPISODE_RESUMED event's data: the choice, the hold it cleared (kind and code), and who chose. */
export const EpisodeResumedData = z.looseObject({
  episodeId: z.uuid(),
  action: z.enum(EPISODE_RESUME_ACTIONS),
  candidateKey: CandidateKey.nullable(),
  /** KEEP_LOOKING, DROP, SWAP: the story the owner named (absent before these choices existed). */
  named: NamedNumber.nullable().optional(),
  note: z.string().nullable(),
  kind: z.enum(EPISODE_HOLD_KINDS).nullable(),
  code: z.string().nullable(),
  /** The escalation event the choice answers (null: a hold with no escalation event). */
  escalationId: z.string().nullable(),
  by: z.string().min(1),
  /**
   * KI-1008: the finished story its owner watched and kept with this answer (its project; "Make one story first"), at
   * "Watch story n". With `candidateKey` they asked for that story next, alone; without it for all the others at once.
   * Absent: any other answer, and every one written before stories could be made one at a time.
   */
  keptStory: z.uuid().optional(),
});
export type EpisodeResumedData = z.infer<typeof EpisodeResumedData>;

// ── Stopping an episode (KI-367) ─────────────────────────────────────────────

/** Where an episode can no longer be stopped: at Gate 2 or after it (Gate 2 decides it), or over already. */
export const EPISODE_NOT_STOPPABLE: readonly EpisodeStatus[] = ['AWAITING_APPROVAL', 'APPROVED', 'PUBLISHED', 'DENIED', 'REJECTED', 'CANCELLED'];

/** POST /api/episodes/:id/cancel: the owner stops the episode, with words of their own or none. */
export const EpisodeCancelInput = z.strictObject({ reason: z.string().trim().max(1000).optional() });
export type EpisodeCancelInput = z.infer<typeof EpisodeCancelInput>;

/** The ProjectEvent of an episode the owner stopped (on the frame project), beside its EPISODE_STATUS_CHANGED. */
export const EPISODE_CANCELLED = 'EPISODE_CANCELLED';

/**
 * An EPISODE_CANCELLED event's data: where it stood, why and who, the queued jobs cancelled (its frame's and its
 * stories'), the jobs left running to finish or fail, whether a hold was closed, and what it had spent by then.
 */
export const EpisodeCancelledData = z.looseObject({
  episodeId: z.uuid(),
  from: z.enum(EPISODE_STATUSES),
  reason: z.string().min(1),
  by: z.string().min(1),
  cancelledJobs: z.number().int().min(0),
  runningJobs: z.number().int().min(0),
  holdClosed: z.boolean(),
  spentUsd: z.number().min(0),
});
export type EpisodeCancelledData = z.infer<typeof EpisodeCancelledData>;

// ── Changing an episode's budget (BUDGET-1) ──────────────────────────────────

/** The least and the most an episode's budget (its cap, US$) can be: set at the pitch (EpisodePitchInput.capUsd) or later. */
export const EPISODE_CAP_BOUNDS = { min: 1, max: 1000 } as const;

/**
 * Where an episode's budget can no longer be changed: it is over (its theme turned down, published, rejected at the
 * final check, or stopped), the statuses the Director stops at for good. At Gate 2, and once approved, it still can:
 * the owner may still send the cut back there, and its fix may need the budget raised.
 */
export const EPISODE_CAP_LOCKED: readonly EpisodeStatus[] = ['DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED'];

/**
 * The lowest budget an episode with `committedUsd` committed can take (US$): that amount, rounded up to the cent, so
 * the budget the owner is told is the lowest is always one they can set.
 */
export const lowestCapUsd = (committedUsd: number): number => Math.ceil(usdToMicros(committedUsd) / 10_000) / 100;

/** A whole number of cents (with room for a double's rounding: 115.1 is 11509.999999999998 cents). */
const toTheCent = (usd: number) => Math.abs(usd * 100 - Math.round(usd * 100)) < 1e-6;

/**
 * POST /api/episodes/:id/cap: the owner sets the episode's budget (episodes.episode_cap_usd), in US dollars to the cent,
 * within EPISODE_CAP_BOUNDS, with a few words of why if they like. The service refuses (409) a budget below what the
 * episode has committed already, the budget it has, and any change once it is over (EPISODE_CAP_LOCKED).
 */
export const EpisodeCapInput = z.strictObject({
  capUsd: z
    .number({ error: 'say the new budget in US dollars (capUsd)' })
    .min(EPISODE_CAP_BOUNDS.min, `a budget is at least US$${EPISODE_CAP_BOUNDS.min}`)
    .max(EPISODE_CAP_BOUNDS.max, `a budget is at most US$${EPISODE_CAP_BOUNDS.max}`)
    .refine(toTheCent, 'a budget is in dollars and cents: at most two decimals')
    .overwrite((usd) => Math.round(usd * 100) / 100),
  reason: z.string().trim().max(300, 'a reason is at most 300 characters').optional(),
});
export type EpisodeCapInput = z.infer<typeof EpisodeCapInput>;

/** The ProjectEvent of a change to the episode's budget (on the frame project), append-only like every event. */
export const EPISODE_CAP_CHANGED = 'EPISODE_CAP_CHANGED';

/**
 * An EPISODE_CAP_CHANGED event's data: the budget before and after (US$), who changed it, their words (null: none),
 * and what the episode had spent and committed when it was changed. Parsed before the event is written.
 */
export const EpisodeCapChangedData = z.looseObject({
  episodeId: z.uuid(),
  fromUsd: z.number().nonnegative(),
  toUsd: z.number().min(EPISODE_CAP_BOUNDS.min).max(EPISODE_CAP_BOUNDS.max),
  actor: z.string().min(1),
  reason: z.string().nullable(),
  spentUsd: z.number().nonnegative(),
  committedUsd: z.number().nonnegative(),
});
export type EpisodeCapChangedData = z.infer<typeof EpisodeCapChangedData>;

/** What came of a change to the episode's budget (EpisodeService.setCap): the budget before and after, and the figures under it now (US$). */
export interface EpisodeCapChange {
  episodeId: string;
  fromUsd: number;
  toUsd: number;
  /** What the episode has spent. */
  spentUsd: number;
  /** Spent, plus the most its open parts may still spend (the budget's committed cost): the least the budget can be. */
  committedUsd: number;
  /** The new budget less what is committed. */
  headroomUsd: number;
  reason: string | null;
  changedBy: string;
  changedAt: string;
  /** The EPISODE_CAP_CHANGED event. */
  eventId: string;
}

/** The ProjectEvent the Director writes when it checks whether the frame script is stale against the running order (A5b2). */
export const FRAME_STALENESS_CHECKED = 'FRAME_STALENESS_CHECKED';

// ── The pilot: fewer stories (§5.7) ──────────────────────────────────────────

/** The stories an episode of this format tells by default: its story count (Say What?: five, six allowed). */
export function formatStoryCount(format: Pick<ChannelFormat, 'stories'>): number {
  if (!format.stories) throw new Error('only an anthology format tells stories');
  return format.stories.min;
}

/**
 * The runtime window of an episode of `stories` stories (minutes): the format's totalMinutes, scaled by stories over
 * the format's story count and rounded to the nearest half minute (Say What?: three stories 15–21.5, five 25–36). It
 * is fixed when the episode is pitched: a story the Director adds for runtime later does not move it.
 */
export function scaledRuntimeWindow(format: Pick<ChannelFormat, 'totalMinutes' | 'stories'>, stories: number): MinuteRange {
  const count = formatStoryCount(format);
  if (stories === count) return { min: format.totalMinutes.min, max: format.totalMinutes.max };
  const half = (m: number) => Math.round(m * 2) / 2;
  return { min: half((format.totalMinutes.min * stories) / count), max: half((format.totalMinutes.max * stories) / count) };
}

/**
 * The episode cap for `stories` stories (USD): the channel's production.episodeCapUsd scaled by stories over the
 * format's story count, unless the request names a lower one. Null: the channel has no episode budget, so it is never
 * pitched.
 */
export function scaledEpisodeCapUsd(episodeCapUsd: number | null | undefined, format: Pick<ChannelFormat, 'stories'>, stories: number, requestedUsd?: number): number | null {
  if (episodeCapUsd === null || episodeCapUsd === undefined) return null;
  const scaled = Math.round(((episodeCapUsd * stories) / formatStoryCount(format)) * 100) / 100;
  return requestedUsd !== undefined && requestedUsd < scaled ? requestedUsd : scaled;
}

// ── Inputs ───────────────────────────────────────────────────────────────────

/** Every character that ends a line, as a brief may carry them: CRLF, CR, VT, FF, NEL (U+0085), LS (U+2028), PS (U+2029). */
const LINE_TERMINATORS = /\r\n|[\r\u000b\u000c\u0085\u2028\u2029]/g;
/** A control character that ends no line (LF is kept: every line terminator has become one by then, and a tab a space). */
const OTHER_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
/** Half of a surrogate pair on its own: text that is not well formed, which the store cannot hold. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** A character a reader sees: not a space or a separator, not a control or a format character (a zero-width space). */
const VISIBLE = /[^\p{Z}\p{C}]/u;

/**
 * The owner's brief on a pitch, in the owner's words: the stories to consider first. The pitch writer reads it as
 * data, each of its lines marked as the owner's: it changes which stories are pitched, never a rule they are held to.
 * As stored: every line terminator is a line feed (so no line of it can reach the writer unmarked), a tab is a space
 * (pasted text holds them), it is trimmed, and it is 10 to 2000 characters long. Refused: any other control character
 * and text that is not well formed (a NUL or a lone surrogate cannot be stored at all), and a brief with nothing a
 * reader can see.
 */
const PitchBrief = z
  .string()
  .overwrite((brief) => brief.replace(LINE_TERMINATORS, '\n').replace(/\t/g, ' '))
  .trim()
  .min(10)
  .max(2000)
  .superRefine((brief, ctx) => {
    const control = OTHER_CONTROL.exec(brief);
    if (control) ctx.addIssue({ code: 'custom', message: `a brief is plain text: it holds a control character (U+${control[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')})` });
    if (LONE_SURROGATE.test(brief)) ctx.addIssue({ code: 'custom', message: 'a brief is plain text: it holds half of a character (a lone surrogate)' });
    if (!VISIBLE.test(brief)) ctx.addIssue({ code: 'custom', message: 'a brief names stories: this one has no visible character' });
  });

/**
 * One line of plain text in the owner's words (a topic, a story they name): tabs become spaces, it is trimmed, and it
 * is `min` to `max` characters on one line. Refused: a line break or any other control character, text that is not
 * well formed, and a line with nothing a reader can see.
 */
const PitchLine = (what: string, min: number, max: number) =>
  z
    .string()
    .overwrite((line) => line.replace(/\t/g, ' '))
    .trim()
    .min(min, `${what} is at least ${min} characters`)
    .max(max, `${what} is at most ${max} characters`)
    .superRefine((line, ctx) => {
      if (/[\n\r\u000b\u000c\u0085\u2028\u2029]/.test(line)) ctx.addIssue({ code: 'custom', message: `${what} is one line: it holds a line break` });
      const control = OTHER_CONTROL.exec(line);
      if (control) ctx.addIssue({ code: 'custom', message: `${what} is plain text: it holds a control character (U+${control[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')})` });
      if (LONE_SURROGATE.test(line)) ctx.addIssue({ code: 'custom', message: `${what} is plain text: it holds half of a character (a lone surrogate)` });
      if (!VISIBLE.test(line)) ctx.addIssue({ code: 'custom', message: `${what} has no visible character` });
    });

/** The theme the owner asks for, in their words ("Fixes that backfired"): the pitch's theme is this topic, worded by the writer. */
export const PitchTopic = PitchLine('a topic', 3, 120);
/** A story the owner names, in their words ("Hanoi rat bounty, 1902"): it is pitched, and first, or the owner is told why not. */
export const NamedStoryLine = PitchLine('a named story', 3, 200);

/**
 * The owner's note on an ask for more stories ("more from Asia, fewer disasters"): it steers the writer as the brief
 * does, marked as their words and as data. Stored as the brief is (line terminators become line feeds, a tab a
 * space, trimmed), at most SUGGEST_MORE.noteMax characters; empty is no note. Refused: any other control character
 * and text that is not well formed.
 */
export const SuggestNote = z
  .string()
  .overwrite((note) => note.replace(LINE_TERMINATORS, '\n').replace(/\t/g, ' '))
  .trim()
  .max(SUGGEST_MORE.noteMax, `a note is at most ${SUGGEST_MORE.noteMax} characters`)
  .superRefine((note, ctx) => {
    const control = OTHER_CONTROL.exec(note);
    if (control) ctx.addIssue({ code: 'custom', message: `a note is plain text: it holds a control character (U+${control[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')})` });
    if (LONE_SURROGATE.test(note)) ctx.addIssue({ code: 'custom', message: 'a note is plain text: it holds half of a character (a lone surrogate)' });
  });

/** How many stories the first pitch suggests (EpisodePitchInput.suggest): from the story count (the service checks) to MAX_SUGGESTIONS. */
export const SuggestCount = z
  .number()
  .int('a suggestion count is a whole number')
  .min(PILOT_MIN_STORIES, `to pick ${PILOT_MIN_STORIES} stories, ask for at least ${PILOT_MIN_STORIES} suggestions`)
  .max(MAX_SUGGESTIONS, `the studio suggests at most ${MAX_SUGGESTIONS} stories: ask for ${MAX_SUGGESTIONS} or fewer`);

/** A runtime the owner asks for (minutes): min to max, inside the window the format gives the story count (the service checks). */
export const PitchRuntime = z
  .strictObject({ min: z.number().positive().max(600), max: z.number().positive().max(600) })
  .refine((r) => r.min <= r.max, { message: 'a runtime runs from min to max minutes: min is not above max' });

/**
 * A request to pitch an episode (the owner's, or the scheduler's): its story count (`stories`: any count from 3 to the
 * format's maximum, chosen at the start; absent: the format's count; the runtime window and the episode cap are
 * scaled by it: scaledRuntimeWindow, scaledEpisodeCapUsd) and a lower episode cap if asked. The owner may add a brief, which only steers
 * the writer, and make binding requests: a `topic` (the episode's theme is that topic, worded by the writer), the
 * stories they want (`named`, 1 to 12 lines, each a different story: every one is pitched, first and in their order,
 * or they are told why it could not be and choose what to do), and a `runtimeMinutes` window. The service checks the
 * count, the runtime and the named stories against the format and the story count, and the topic against the
 * channel's open and recently denied themes.
 *
 * `suggest`: how many stories the first pitch suggests for the owner to pick from at Gate 1, from the story count
 * (the service checks: "to pick 5 stories, ask for at least 5 suggestions") to MAX_SUGGESTIONS. Absent: the pitch
 * asks for 6 to 8, as it always has.
 */
export const EpisodePitchInput = z.strictObject({
  stories: z
    .number()
    .int('a story count is a whole number')
    .min(PILOT_MIN_STORIES, `an episode tells at least ${PILOT_MIN_STORIES} stories`)
    .max(12, 'an episode tells at most 12 stories')
    .optional(),
  capUsd: z.number().min(EPISODE_CAP_BOUNDS.min).max(EPISODE_CAP_BOUNDS.max).optional(),
  brief: PitchBrief.optional(),
  topic: PitchTopic.optional(),
  named: z
    .array(NamedStoryLine)
    .min(1, 'name at least one story, or leave named out')
    .max(12)
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      for (const [i, line] of lines.entries()) {
        const key = line.toLowerCase().replace(/\s+/g, ' ');
        if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `story ${i + 1} ("${line}") is named twice`, path: [i] });
        seen.add(key);
      }
    })
    .optional(),
  runtimeMinutes: PitchRuntime.optional(),
  suggest: SuggestCount.optional(),
});
export type EpisodePitchInput = z.infer<typeof EpisodePitchInput>;

/**
 * The owner asks for more stories while the pitch waits for Gate 1 (EpisodeService.suggestMore): `count` more (1 to
 * 8), for the theme as it stands, steered by an optional note as the brief steers the pitch.
 */
export const EpisodeSuggestMoreInput = z.strictObject({
  count: z
    .number({ error: `say how many more stories to suggest (count: ${SUGGEST_MORE.min} to ${SUGGEST_MORE.max})` })
    .int('a count of stories is a whole number')
    .min(SUGGEST_MORE.min, `ask for at least ${SUGGEST_MORE.min} more story`)
    .max(SUGGEST_MORE.max, `ask for at most ${SUGGEST_MORE.max} more stories at a time`),
  note: SuggestNote.optional(),
});
export type EpisodeSuggestMoreInput = z.infer<typeof EpisodeSuggestMoreInput>;

/** The ProjectEvent of the owner's ask for more stories (on the frame project): who asked, how many, and their note. */
export const EPISODE_MORE_ASKED = 'EPISODE_MORE_ASKED';

/**
 * An EPISODE_MORE_ASKED event's data: the stories asked for (the owner's count, cut to the candidate keys left), the
 * owner's count, their note, who asked, and the pitch's own hold (a weak pitch, Gate 1's to decide) set aside while the
 * stories are found: the Director sets it again once the ask's job has ended.
 */
export const EpisodeMoreAskedData = z.looseObject({
  episodeId: z.uuid(),
  count: z.number().int().min(SUGGEST_MORE.min).max(SUGGEST_MORE.max),
  requested: z.number().int().min(SUGGEST_MORE.min).max(SUGGEST_MORE.max),
  note: z.string().nullable(),
  held: z.string().nullable(),
  by: z.string().min(1),
});
export type EpisodeMoreAskedData = z.infer<typeof EpisodeMoreAskedData>;

/**
 * Gate 1: the owner approves the theme (optionally striking candidates, retired or not, and optionally putting
 * candidates first) or denies it with a reason.
 */
export const EpisodeDecisionInput = z
  .strictObject({
    decision: z.enum(['APPROVE', 'DENY']),
    /** Required to deny (at least 10 characters): a denial's reason is the lesson the next pitch reads. */
    reason: z.string().trim().max(1000).optional(),
    /** Candidates struck at approval: each becomes REJECTED with a ledger row. */
    strike: z.array(CandidateKey).max(20).optional(),
    /** The struck stories are retired: never pitched again for this channel. */
    strikeRetire: z.boolean().optional(),
    /**
     * Candidates the owner puts first at approval, in the order given: they take the lowest ranks, so they are
     * researched first, and the other pitched candidates keep their order after them. Each must be pitched, none
     * struck; at most as many as the episode tells stories (the service checks both against the episode).
     */
    first: z.array(CandidateKey).max(12).optional(),
    /**
     * "Make one story first" (PILOT-SAFE-1, SW-040): the first story alone is made until the owner has read its script
     * and watched it finished. Approve only. Absent: off, as before (the dashboard sends it, on by default before the
     * channel's first episode reaches Gate 2: oneStoryFirstDefault).
     */
    oneStoryFirst: z.boolean().optional(),
  })
  .superRefine((d, ctx) => {
    if (d.decision === 'DENY' && d.oneStoryFirst) ctx.addIssue({ code: 'custom', message: 'one story first is chosen when the stories are approved; a denial ends the pitch', path: ['oneStoryFirst'] });
    if (d.decision === 'DENY' && (d.reason?.length ?? 0) < 10) ctx.addIssue({ code: 'custom', message: 'a denial needs a reason (at least 10 characters): the next pitch learns from it', path: ['reason'] });
    if (d.decision === 'DENY' && d.strike?.length) ctx.addIssue({ code: 'custom', message: 'candidates are struck when the theme is approved; a denial ends the pitch', path: ['strike'] });
    if (d.strikeRetire && !d.strike?.length) ctx.addIssue({ code: 'custom', message: 'strikeRetire needs the candidates struck', path: ['strikeRetire'] });
    if (d.strike && new Set(d.strike).size !== d.strike.length) ctx.addIssue({ code: 'custom', message: 'a candidate is struck twice', path: ['strike'] });
    if (d.decision === 'DENY' && d.first?.length) ctx.addIssue({ code: 'custom', message: 'candidates are put first when the theme is approved; a denial ends the pitch', path: ['first'] });
    if (d.first && new Set(d.first).size !== d.first.length) ctx.addIssue({ code: 'custom', message: 'a candidate is put first twice', path: ['first'] });
    const both = (d.first ?? []).filter((key) => d.strike?.includes(key));
    if (both.length) ctx.addIssue({ code: 'custom', message: `a candidate is struck or put first, not both: ${both.join(', ')}`, path: ['first'] });
  });
export type EpisodeDecisionInput = z.infer<typeof EpisodeDecisionInput>;

/** What a Gate 2 rejection targets: segments (re-rendered or re-written), the package only, or the whole episode. */
export const EpisodeRejectionTarget = z.union([z.tuple([z.literal('PACKAGE')]), z.tuple([z.literal('EPISODE')]), z.array(SegmentKey).min(1).max(20)]);
export type EpisodeRejectionTarget = z.infer<typeof EpisodeRejectionTarget>;

/**
 * Gate 2's approval of one cut: the cut the owner saw, the chosen title and thumbnail variant, the privacy and the
 * publish time (the proposal confirmed or edited).
 */
export const EpisodeApproveInput = z.strictObject({
  decision: z.literal('APPROVE'),
  /** The cut the owner saw and approves. It must be the episode's newest, or the approval is refused (a 409): a cut made meanwhile is never approved unseen. */
  cutId: z.uuid(),
  title: z.string().trim().min(3).max(100).optional(),
  /** The thumbnail variant's layout (absent: the package's default variant). */
  thumbnail: z.string().trim().min(1).max(60).optional(),
  /** Absent: the channel's default privacy. */
  privacy: z.enum(['public', 'unlisted', 'private']).optional(),
  /**
   * ISO time it goes public. Absent: it uploads now, and is as its privacy says (public, unlisted or private) as soon
   * as the upload ends. Gate 2 sends the proposed date, or the owner's, explicitly.
   */
  publishAt: z.iso.datetime({ offset: true }).optional(),
  /**
   * The owner's word that they looked at the channel and it holds no copy of this episode (or they removed it). Needed,
   * as true, only to approve a cut again after an upload of it may have left a video on the platform (it was
   * interrupted, it ended without the platform naming a video, or its publication failed holding a video id): without
   * it that approval is refused (a 409 saying why, with the video id where one is known). Recorded with who gave it.
   */
  checkedNoCopy: z.boolean().optional(),
});
export type EpisodeApproveInput = z.infer<typeof EpisodeApproveInput>;

/**
 * Gate 2's rejection: a reason (always recorded, on the approval and the cut) and a target. A segment target is
 * routed by `kind` (visual: re-rendered; words: re-written; a connective segment's default is words).
 */
export const EpisodeRejectInput = z
  .strictObject({
    decision: z.literal('REJECT'),
    /** The cut the owner saw and rejects. It must be the one waiting at Gate 2 (the newest), or the rejection is refused (a 409). */
    cutId: z.uuid(),
    reason: z.string().trim().min(10).max(2000),
    target: EpisodeRejectionTarget,
    kind: z.enum(['visual', 'words']).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.kind && (d.target[0] === 'PACKAGE' || d.target[0] === 'EPISODE')) ctx.addIssue({ code: 'custom', message: 'kind applies to segment targets only', path: ['kind'] });
    if (new Set(d.target).size !== d.target.length) ctx.addIssue({ code: 'custom', message: 'a segment is targeted twice', path: ['target'] });
  });
export type EpisodeRejectInput = z.infer<typeof EpisodeRejectInput>;

/** Gate 2: the owner approves the finished episode for publishing, or rejects it with a reason and a target. */
export const EpisodeFinalDecisionInput = z.discriminatedUnion('decision', [EpisodeApproveInput, EpisodeRejectInput]);
export type EpisodeFinalDecisionInput = z.infer<typeof EpisodeFinalDecisionInput>;

// ── Job inputs (the Director enqueues them on the frame project) ─────────────

/**
 * EPISODE_PITCH: the initial themed pitch (theme + 6–8 candidates, or the owner's `suggest`: up to MAX_SUGGESTIONS),
 * or a top-up of candidates with the theme fixed. A TOP_UP with `ask` is the owner's (EpisodeService.suggestMore,
 * while the pitch waits for Gate 1): `ask` is its EPISODE_MORE_ASKED event, `note` the owner's note on it.
 */
export const EpisodePitchJobInput = z
  .strictObject({
    episodeId: z.uuid(),
    /** NAMED: one more look for a story the owner named that the pitch could not confirm (the owner's KEEP_LOOKING). */
    mode: z.enum(['INITIAL', 'TOP_UP', 'NAMED']),
    want: z.number().int().min(1).max(MAX_SUGGESTIONS),
    /** NAMED: the story's number in the owner's request (1 = the first named). */
    named: NamedNumber.optional(),
    /** TOP_UP: the owner's ask for more stories it answers (its EPISODE_MORE_ASKED event's id). */
    ask: z.uuid().optional(),
    /** TOP_UP with `ask`: the owner's note on it, shown to the writer as their words. */
    note: SuggestNote.pipe(z.string().min(1)).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.mode === 'NAMED' && d.named === undefined) ctx.addIssue({ code: 'custom', message: 'a NAMED pitch says which story the owner named it looks for (named)', path: ['named'] });
    if (d.mode !== 'NAMED' && d.named !== undefined) ctx.addIssue({ code: 'custom', message: 'only a NAMED pitch names a story', path: ['named'] });
    if (d.mode !== 'TOP_UP' && d.ask !== undefined) ctx.addIssue({ code: 'custom', message: "only a TOP_UP answers the owner's ask for more stories", path: ['ask'] });
    if (d.ask === undefined && d.note !== undefined) ctx.addIssue({ code: 'custom', message: "a note comes with the owner's ask for more stories (ask)", path: ['note'] });
    if (d.ask !== undefined && d.want > SUGGEST_MORE.max) ctx.addIssue({ code: 'custom', message: `the owner asks for at most ${SUGGEST_MORE.max} more stories at a time`, path: ['want'] });
  });
export type EpisodePitchJobInput = z.infer<typeof EpisodePitchJobInput>;

/** EPISODE_FRAME_RENDER: the connective segments of one running order; fixes by segment key change only those segments. */
export const EpisodeFrameRenderJobInput = z.strictObject({
  episodeId: z.uuid(),
  orderVersion: z.number().int().min(1),
  fixes: z.record(SegmentKey, z.array(Text(1500)).max(12)).optional(),
});
export type EpisodeFrameRenderJobInput = z.infer<typeof EpisodeFrameRenderJobInput>;

/** EPISODE_ASSEMBLE and EPISODE_QA: one cut. */
export const EpisodeCutJobInput = z.strictObject({ episodeId: z.uuid(), cutId: z.uuid() });
export type EpisodeCutJobInput = z.infer<typeof EpisodeCutJobInput>;

/** The frame script's episode: which order its connective parts are written for (a SCRIPT job's input.episodeFrame). */
export const EpisodeFrameRef = z.strictObject({ episodeId: z.uuid(), orderVersion: z.number().int().min(1) });
export type EpisodeFrameRef = z.infer<typeof EpisodeFrameRef>;

// ── Model outputs ────────────────────────────────────────────────────────────

const PitchScore = z.number().min(0).max(10);

/** One story as the pitch writer proposes it. Its scores are the writer's estimate: never used to accept a story. */
export const PitchCandidate = z.strictObject({
  title: z.string().trim().min(3).max(120),
  /** The canonical name of the event, person or thing ("Dyatlov Pass incident, 1959"): the story key is made from it. */
  subjectKey: Text(160),
  hook: z.string().trim().min(10).max(600),
  premise: z.string().trim().min(20).max(1200),
  angle: z.string().trim().min(10).max(600),
  evidenceNotes: z.string().trim().min(10).max(1200),
  /** One of the profile's editorial subjects. */
  subject: Text(60),
  /** Decade or century bucket ("1950s", "17th century", "present"). */
  era: Text(40),
  /** Country or region. */
  region: Text(120),
  tone: z.enum(STORY_TONES),
  /** One score per criterion of the channel's commissioning profile, 0–10 (pitchOutputFor holds the keys to it). */
  scores: z.record(z.string().min(1).max(60), PitchScore),
  risks: z.array(IdeaRisk).max(5),
  /** For a story rejected before as resolvable: what is new since (the guard admits it only with this). */
  newEvidence: z.string().trim().max(1200).nullable(),
  /**
   * The writer's mapping: the number of the story the owner named that this candidate is (null: none). Asked only of
   * a pitch for an episode with named stories (pitchOutputFor); code checks it against the owner's words.
   */
  named: z.number().int().min(1).max(12).nullable().optional(),
});
export type PitchCandidate = z.infer<typeof PitchCandidate>;

/**
 * The themed pitch: a theme, why it works, and its candidate stories (6–8 as the writer is asked by default, up to
 * MAX_SUGGESTIONS when the owner says how many: initialCandidateBounds gives what one pitch may return).
 */
export const PitchOutput = z.strictObject({
  theme: Text(120),
  logline: Text(300),
  whyItWorks: Text(800),
  candidates: z.array(PitchCandidate).min(PILOT_MIN_STORIES).max(MAX_SUGGESTIONS),
});
export type PitchOutput = z.infer<typeof PitchOutput>;

/**
 * How many stories a first pitch that asks for `count` may return: 6 to 8 when the owner said nothing (`count`
 * absent, as always), else down to `count` below six and up to `count` above eight (the writer may fall short of a
 * large ask by as much as it may of the default one).
 */
export function initialCandidateBounds(count?: number): { min: number; max: number } {
  if (count === undefined) return { min: 6, max: 8 };
  return { min: Math.min(6, count), max: Math.max(8, count) };
}

/** A top-up (inside the pitch job, or a repitch): more candidates for the theme as it stands. */
export const PitchTopUpOutput = z.strictObject({ candidates: z.array(PitchCandidate).min(1).max(8) });
export type PitchTopUpOutput = z.infer<typeof PitchTopUpOutput>;

/**
 * The pitch's output for a channel: every candidate's scores have exactly the commissioning profile's criterion keys.
 * With `named` (the stories the owner named, 1 or more), every candidate also says which of them it is (`named`: its
 * number, or null); without, the field is not asked for, and the schema is as it always was. With `count` (the
 * owner's `suggest`), a first pitch takes initialCandidateBounds(count) stories; without, 6 to 8.
 */
export function pitchOutputFor(criterionKeys: readonly string[], mode: EpisodePitchJobInput['mode'] = 'INITIAL', named = 0, count?: number) {
  const scored = PitchCandidate.omit({ named: true }).extend({ scores: z.strictObject(Object.fromEntries(criterionKeys.map((k) => [k, PitchScore]))) });
  const candidate = named > 0 ? scored.extend({ named: z.number().int().min(1).max(named).nullable() }) : scored;
  const bounds = initialCandidateBounds(count);
  return mode === 'INITIAL' ? PitchOutput.extend({ candidates: z.array(candidate).min(bounds.min).max(bounds.max) }) : PitchTopUpOutput.extend({ candidates: z.array(candidate).min(1).max(8) });
}

export const DEFAMATION_RISKS = ['NONE', 'LOW', 'HIGH'] as const;
export type DefamationRisk = (typeof DEFAMATION_RISKS)[number];

/**
 * The rights and legal screen the Judge fills at COMMISSION from the dossier (§3.5). Code decides what is a hard
 * failure (rightsHardFailures): a named private living person central to the story, an identified minor, active
 * litigation, a high defamation risk, media the channel cannot license, or a policy flag marked unresolvable. A recent
 * tragedy and a real person's likeness are risks, never failures on their own. needsCounsel: the Judge cannot decide,
 * and the owner is asked.
 */
export const RightsScreen = z.strictObject({
  /** Named private (not public) living persons central to the story. */
  livingPrivatePersons: z.array(Text(120)).max(20),
  minorsIdentified: z.boolean(),
  /** Active litigation with named living parties. */
  activeLitigation: z.boolean(),
  defamationRisk: z.enum(DEFAMATION_RISKS),
  /** Deaths less than 10 years ago. */
  recentTragedy: z.boolean(),
  /** The story cannot be told without footage or photos the channel cannot license (the channel is fully illustrated). */
  needsThirdPartyMedia: z.boolean(),
  realPersonLikeness: z.boolean(),
  /** Platform-policy concerns (graphic violence, self-harm, …), each marked whether it can be resolved in the telling. */
  policyFlags: z.array(z.strictObject({ flag: Text(120), unresolvable: z.boolean() })).max(10),
  needsCounsel: z.boolean(),
});
export type RightsScreen = z.infer<typeof RightsScreen>;

/** Evidence for a hard failure: the claims and sources it rests on, and what they show. */
export const FailureEvidence = z.strictObject({
  claimKeys: z.array(Text(40)).max(20),
  sourceIds: z.array(Text(80)).max(20),
  text: Text(800),
});
export type FailureEvidence = z.infer<typeof FailureEvidence>;

/**
 * The Judge's answer at COMMISSION (§3.2): scores, flagged hard failures, the rights screen and whether more research
 * could resolve it. It has no verdict: code computes the mean, the band, the floors and the verdict (REJECT is code's
 * only), so no model ever decides a commission.
 */
export const CommissionOutput = z.strictObject({
  /** One score per criterion of the channel's commissioning profile (the criterion is its key), 0–10 integers. */
  scores: z.array(JudgeScore).min(1).max(12),
  /** The profile's hard failures that apply, by number (1 = the first listed), each with its evidence. */
  hardFailures: z.array(z.strictObject({ index: z.number().int().min(1).max(20), evidence: FailureEvidence })).max(20),
  rights: RightsScreen,
  /** Could more research resolve what holds the story back? */
  resolvable: z.boolean(),
  /** The brief for the further research round, when resolvable (else empty). */
  moreResearch: z.string().trim().max(2000),
  summary: Text(800),
});
export type CommissionOutput = z.infer<typeof CommissionOutput>;

// ── Stored shapes (the JSON columns of §2) ───────────────────────────────────

/** episode_candidates.probe: the discovery probe's two searches. */
export const PitchProbe = z.strictObject({
  searches: z.number().int().min(0),
  results: z.number().int().min(0),
  /** Results on the research stage's preferred domains. */
  preferredHits: z.number().int().min(0),
  /** Existing coverage of the story on the video platform (an originality input; it never rejects on its own). */
  coverageHits: z.number().int().min(0),
});
export type PitchProbe = z.infer<typeof PitchProbe>;

/** commissioning_decisions.hard_failures: a profile hard failure's text, or 'floor:<criterion>', with its evidence. Any one rejects. */
export const CommissionHardFailure = z.strictObject({ failure: Text(300), evidence: z.string().max(2000) });
export type CommissionHardFailure = z.infer<typeof CommissionHardFailure>;

/** commissioning_decisions.evidence. */
export const CommissioningEvidence = z.looseObject({
  claimKeys: z.array(z.string()).default([]),
  sourceIds: z.array(z.string()).default([]),
  /** The dossier's automated quality report. */
  qualityReport: z.unknown().optional(),
  rights: RightsScreen.optional(),
  /** A research run that failed its quality gate (the kind names the throw site). */
  researchFailure: z.strictObject({ kind: Text(40), message: z.string().max(2000) }).optional(),
  /** The runtime numbers behind a STORY, SCRIPT or EPISODE decision. */
  runtime: z.unknown().optional(),
  notes: z.string().max(2000).optional(),
});
export type CommissioningEvidence = z.infer<typeof CommissioningEvidence>;

/** A part's planned length, seconds (episode_segments.planned_sec: the format's part range; a STORY: minutesEach × 60). */
export const PlannedSec = z.strictObject({ min: z.number().nonnegative(), max: z.number().nonnegative() }).refine((r) => r.min <= r.max, { message: 'min is above max', path: ['max'] });
export type PlannedSec = z.infer<typeof PlannedSec>;

/** One assembled segment as the cut's manifest records it (the assembler fills the timing, the video path and the gain). */
export const EpisodeManifestSegment = z.strictObject({
  key: SegmentKey,
  role: z.enum(EPISODE_SEGMENT_ROLES),
  assetId: z.uuid(),
  inputHash: Text(128),
  offsetMs: z.number().int().min(0).optional(),
  durationMs: z.number().int().min(0).optional(),
  video: z.enum(['copy', 'reencode']).optional(),
  audioGainDb: z.number().optional(),
});
export type EpisodeManifestSegment = z.infer<typeof EpisodeManifestSegment>;

/**
 * episode_cuts.manifest: everything the master is made from, so it can be reproduced. The Director writes the segments
 * in playback order and the assembler version (manifest_hash is their hash); `reencode` names segments an ASSEMBLY fix
 * re-encodes; the assembly job records the target stream and the encoder version it used.
 */
export const EpisodeCutManifest = z.looseObject({
  assemblerVersion: Text(40),
  segments: z.array(EpisodeManifestSegment).min(1),
  reencode: z.array(SegmentKey).optional(),
  target: z.unknown().optional(),
  encoderVersion: z.string().max(200).optional(),
});
export type EpisodeCutManifest = z.infer<typeof EpisodeCutManifest>;

/** episode_cuts.chapters: one per story, plus the cold open, the intro and the conclusion (a transition folds into the next story). */
export const EpisodeChapter = z.strictObject({ startMs: z.number().int().min(0), title: Text(100), segmentKey: SegmentKey });
export type EpisodeChapter = z.infer<typeof EpisodeChapter>;

/** episode_cuts.loudness: the master's measured loudness and the gain the passes applied. */
export const EpisodeLoudness = z.strictObject({
  integratedLufs: z.number(),
  truePeakDb: z.number(),
  lra: z.number(),
  passes: z.number().int().min(0),
  gainDb: z.number(),
});
export type EpisodeLoudness = z.infer<typeof EpisodeLoudness>;

/**
 * episodes.settings: the snapshot taken when the episode is pitched, from its pinned guide version. Later guide
 * versions never change a running episode. Further keys (the final cost report, frozen when it is published) are kept.
 */
export const EpisodeSettings = z.looseObject({
  format: ChannelFormat,
  commissioning: CommissioningProfile,
  /** Fewer stories than the format's count (§5.7). */
  pilot: z.boolean(),
  /** The runtime window (minutes): the format's, scaled for a pilot (scaledRuntimeWindow). */
  runtimeMinutes: z.strictObject({ min: z.number().positive(), max: z.number().positive() }),
  /** The research configuration the stories are researched with, as resolved for the format. */
  research: z.record(z.string(), z.unknown()).nullable().default(null),
  /** The expected costs the cost report compares against (USD by stage). */
  estimates: z.strictObject({ perStory: z.record(z.string(), z.number().nonnegative()), perEpisode: z.record(z.string(), z.number().nonnegative()) }).nullable().default(null),
  /** The owner's brief the episode was pitched with (absent: none). Every pitch job of the episode reads it from here. */
  brief: PitchBrief.optional(),
  /** The topic the owner asked for (absent: none): the pitch's theme is this topic. */
  topic: PitchTopic.optional(),
  /** The stories the owner named, in their order (absent: none): each is pitched and pinned first, or the owner is asked. */
  named: z.array(NamedStoryLine).min(1).max(12).optional(),
  /** How many stories the owner asked the first pitch to suggest (absent: the pitch asks for 6 to 8). */
  suggest: SuggestCount.optional(),
});
export type EpisodeSettings = z.infer<typeof EpisodeSettings>;

// ── Running order and runtime ────────────────────────────────────────────────

/** One part of a running order, in playback order (a STORY part names its candidate). */
export const RunningOrderSegment = z.strictObject({
  position: z.number().int().min(0),
  role: z.enum(EPISODE_SEGMENT_ROLES),
  segmentKey: SegmentKey,
  candidateKey: CandidateKey.nullable(),
  plannedSec: PlannedSec,
});
export type RunningOrderSegment = z.infer<typeof RunningOrderSegment>;

/**
 * A running order (§5.2): COLD_OPEN, INTRO, S1, T1, S2, …, Sn, CONCLUSION, with the estimated runtime and the
 * adjacency problems code found (two similar stories side by side). Code proposes it; the Judge's EPISODE gate judges it.
 */
export const RunningOrder = z
  .strictObject({
    orderVersion: z.number().int().min(1),
    segments: z.array(RunningOrderSegment).min(3).max(40),
    /** Σ the stories' script estimates + the connective parts' midpoints (seconds). */
    estimateSec: z.number().nonnegative(),
    /** The order's adjacency penalty (lowest wins). */
    penalty: z.number().int().min(0),
    orderProblems: z.array(Text(300)).max(20),
  })
  .superRefine((o, ctx) => {
    if (o.segments.some((s, i) => s.position !== i)) ctx.addIssue({ code: 'custom', message: 'positions run 0, 1, … in playback order', path: ['segments'] });
    if (new Set(o.segments.map((s) => s.segmentKey)).size !== o.segments.length) ctx.addIssue({ code: 'custom', message: 'segment keys repeat', path: ['segments'] });
    o.segments.forEach((s, i) => {
      if ((s.role === 'STORY') !== (s.candidateKey !== null)) ctx.addIssue({ code: 'custom', message: 'a STORY part names its candidate; no other part does', path: ['segments', i, 'candidateKey'] });
    });
  });
export type RunningOrder = z.infer<typeof RunningOrder>;

export const RUNTIME_CHECK_STAGES = ['ESTIMATE', 'MEASURED', 'FRAME'] as const;
export type RuntimeCheckStage = (typeof RUNTIME_CHECK_STAGES)[number];

/**
 * The ProjectEvent the Director writes on an episode's frame project when it reopens a finished story (its STORY
 * segment RENDERED) for a fix (§9.5, a REOPEN commitment). Until one exists that is newer than the segment's last
 * change, the Autopilot starts nothing paid on the story: a person rewinding a finished story does not reopen its
 * budget.
 */
export const EPISODE_STORY_REOPENED = 'EPISODE_STORY_REOPENED';

/** An EPISODE_STORY_REOPENED event's data: the story project reopened, who reopened it, and why. */
export const EpisodeStoryReopenedData = z.looseObject({ projectId: z.uuid(), by: z.string().min(1), reason: z.string().min(1) });
export type EpisodeStoryReopenedData = z.infer<typeof EpisodeStoryReopenedData>;

/**
 * What a runtime check did: in the window; commission a standby (near the floor); add a story; promote the standby;
 * tighten the longest story; drop the weakest; escalate with the numbers.
 */
export const RUNTIME_ACTIONS = ['IN_WINDOW', 'STANDBY', 'ADD_STORY', 'PROMOTE_STANDBY', 'TIGHTEN', 'DROP', 'ESCALATE'] as const;
export type RuntimeAction = (typeof RUNTIME_ACTIONS)[number];

/**
 * One runtime check (the EPISODE_RUNTIME_CHECKED event, §5.2, §5.6): from the scripts' estimates at ORDERING, from the
 * measured narration once every story is narrated, and again with the frame's own narration. ADD_STORY,
 * PROMOTE_STANDBY, TIGHTEN and DROP count against EPISODE_LOOPS.runtimeAdjustments; IN_WINDOW, STANDBY and ESCALATE
 * do not.
 */
export const RuntimeCheck = z.strictObject({
  stage: z.enum(RUNTIME_CHECK_STAGES),
  orderVersion: z.number().int().min(1),
  /** The episode's window (seconds), fixed at the pitch. */
  window: z.strictObject({ minSec: z.number().nonnegative(), maxSec: z.number().nonnegative() }),
  /** The estimated (ESTIMATE) or measured (MEASURED, FRAME) total (seconds). */
  totalSec: z.number().nonnegative(),
  /** Each story's share (seconds), by candidate key. */
  stories: z.array(z.strictObject({ key: CandidateKey, sec: z.number().nonnegative() })),
  /** The connective parts' share: the format's midpoints (ESTIMATE, MEASURED) or the frame's narration (FRAME). */
  frameSec: z.number().nonnegative(),
  action: z.enum(RUNTIME_ACTIONS),
  /** The story the action concerns (added, promoted, tightened or dropped), if any. */
  target: CandidateKey.nullable(),
});
export type RuntimeCheck = z.infer<typeof RuntimeCheck>;

// ── Views ────────────────────────────────────────────────────────────────────

/** One row of the commissioning ledger. */
export interface CommissioningDecisionView {
  id: string;
  decisionKey: string;
  storyKey: string;
  candidateId: string | null;
  projectId: string | null;
  storyVersion: number | null;
  stage: CommissioningStage;
  outcome: CommissioningOutcome;
  scores: Record<string, number>;
  score: number | null;
  band: CommissionBand | null;
  hardFailures: CommissionHardFailure[];
  reason: string;
  resolvable: boolean;
  retired: boolean;
  guideVersion: number;
  judgementId: string | null;
  jobId: string | null;
  decidedBy: string;
  createdAt: string;
}

/** One story pitched for an episode, from the pitch to its selection. */
export interface CandidateView {
  id: string;
  candidateKey: string;
  storyKey: string;
  status: EpisodeCandidateStatus;
  title: string;
  subjectKey: string;
  hook: string;
  premise: string;
  angle: string;
  evidenceNotes: string;
  subject: string;
  era: string;
  region: string;
  tone: string;
  newEvidence: string | null;
  risks: IdeaRisk[];
  /** The pitch writer's estimate (never used to accept). */
  pitchScores: Record<string, number>;
  pitchScore: number;
  probe: PitchProbe | null;
  /** The order the stories are researched in (1 = first): the pitch's, by code, unless the owner put candidates first at Gate 1. */
  rank: number;
  /** The story project, once commissioned for research. */
  projectId: string | null;
  /** From the newest ledger row. */
  commissionScore: number | null;
  band: CommissionBand | null;
  /** The ledger's rows on this candidate, newest first. */
  decisions: CommissioningDecisionView[];
}

/** One part of the current running order. */
export interface EpisodeSegmentView {
  id: string;
  orderVersion: number;
  position: number;
  role: EpisodeSegmentRole;
  segmentKey: string;
  storyProjectId: string | null;
  candidateId: string | null;
  plannedSec: PlannedSec;
  durationMs: number | null;
  status: EpisodeSegmentStatus;
  error: string | null;
}

/** One assembled master of an order. */
export interface EpisodeCutView {
  id: string;
  version: number;
  orderVersion: number;
  status: EpisodeCutStatus;
  durationMs: number | null;
  videoUrl: string | null;
  srtUrl: string | null;
  vttUrl: string | null;
  chapters: EpisodeChapter[];
  loudness: EpisodeLoudness | null;
  qaReportId: string | null;
  finalJudgementId: string | null;
  rejectedBy: string | null;
  rejectionReason: string | null;
  rejectionTarget: string[];
  createdAt: string;
  finishedAt: string | null;
}

/** An anthology episode as the episode page shows it. */
export interface EpisodeView {
  id: string;
  channel: { id: string; slug: string; name: string };
  guide: { id: string; version: number };
  format: FormatKey;
  status: EpisodeStatus;
  theme: string;
  logline: string;
  whyItWorks: string;
  /** The stories it tells (the Director adds one when the runtime needs it). */
  storiesTarget: number;
  /** Fewer stories than the format's count (§5.7). */
  pilot: boolean;
  /** The runtime window (minutes), fixed at the pitch. */
  runtimeMinutes: MinuteRange;
  storyCapUsd: number;
  episodeCapUsd: number;
  orderVersion: number;
  replacementsUsed: number;
  repitchesUsed: number;
  /** Why the Director holds it for the owner (an escalation), or null. */
  hold: { reason: string; at: string | null } | null;
  /** Gate 1. */
  themeDecision: { decidedBy: string; decidedAt: string; reason: string | null } | null;
  /** "Make one story first" (PILOT-SAFE-1, SW-040), as chosen at Gate 1's Start. */
  oneStoryFirst: boolean;
  /** Where the first story stands while the option is on (null: off). */
  firstStory: EpisodeFirstStoryState | null;
  frameProjectId: string;
  candidates: CandidateView[];
  /** The current running order. */
  segments: EpisodeSegmentView[];
  cuts: EpisodeCutView[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * An episode made one story first (PILOT-SAFE-1, SW-040): the stage the owner's two stops have reached. WRITING: story 1
 * is researched and written (the others wait, nothing spent on them); READ: its script waits for the owner (the first
 * stop); MAKING: the owner passed it, and it is voiced, drawn and rendered; WATCH: it is finished and waits for the
 * owner (the second stop); REST: the owner tapped "Make the rest", and the episode goes on as any other.
 * KI-1008: at WATCH the owner may ask for one story next instead: the stages then come again for that story (never READ:
 * only story 1's script is read at a stop), until the last one is asked for, which is REST.
 */
export const FIRST_STORY_STAGES = ['WRITING', 'READ', 'MAKING', 'WATCH', 'REST'] as const;
export type FirstStoryStage = (typeof FIRST_STORY_STAGES)[number];

export interface EpisodeFirstStoryState {
  stage: FirstStoryStage;
  /** The story being made (the one made first, until the owner asked for another): its project, once commissioned (null: not yet). */
  projectId: string | null;
  title: string | null;
  /** When the owner tapped "Make the rest", or asked for the last story (null: not yet). */
  restStartedAt: string | null;
  /** KI-1008: which story it is: 1 the one made first, 2 the one asked for after it, … (absent: 1). */
  n?: number;
}

/**
 * KI-1008: the stories of an episode made one story first that its owner has watched and kept so far, oldest first, from
 * its answers (EPISODE_RESUMED data, oldest first): each with when, and the story they asked for next (null: all the
 * others at once). The one reading of it, for the Director and for the pages.
 */
export interface KeptStory {
  projectId: string;
  at: Date;
  next: string | null;
}
export function keptStoriesOf(answers: readonly { keptStory?: string | null; candidateKey: string | null; createdAt: Date }[]): KeptStory[] {
  const kept = new Map<string, KeptStory>();
  for (const a of answers) if (a.keptStory && !kept.has(a.keptStory)) kept.set(a.keptStory, { projectId: a.keptStory, at: a.createdAt, next: a.candidateKey });
  return [...kept.values()];
}

/** Which of the two stops waits for the owner (from the hold's kind). */
export type FirstStoryStop = 'READ' | 'WATCH';

/** One of the owner's notes at the stops (a review note on the episode: it may become a channel rule, never on its own). */
export interface FirstStoryNoteView {
  id: string;
  channelId: string;
  projectId: string | null;
  target: { kind: string; ref: string };
  text: string;
  author: string;
  status: 'OPEN' | 'RULED' | 'DISMISSED';
  ruleId: string | null;
  guideId: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

/**
 * The first story's page section (GET /api/episodes/:id/first-story; PILOT-SAFE-1, SW-040): what the owner reads at
 * either stop, in plain words. `mock`: something shown was made with stand-ins (the page says MOCK).
 */
export interface EpisodeFirstStoryView {
  episodeId: string;
  stage: FirstStoryStage;
  /** The stop waiting for the owner now (null: neither). */
  stop: FirstStoryStop | null;
  story: { projectId: string; title: string } | null;
  /** The script as it will be spoken: its parts in order, each with its paragraphs (null: no approved script yet). */
  script: { version: number; seconds: number | null; words: number; parts: { n: number; title: string; paragraphs: { text: string; quote: boolean }[] }[] } | null;
  /** The Judge on what the stop is about (the script at the first, the finished story at the second). */
  judge: { verdict: string; score: number | null; summary: string; scores: { label: string; score: number; reason: string }[]; notes: string[] } | null;
  /**
   * The names and words the narrator could say wrong, each with how it is to be said (null: as the voice reads it), what
   * its sample costs (about, in US$, priced as the call will be; 0 with a stand-in voice; null: no price) and its sample, once made.
   */
  terms: { term: string; sayAs: string | null; why: string | null; aboutUsd: number | null; sample: { url: string; mock: boolean } | null }[];
  /** What a term's sample costs at most (about, in US$; null: the voice has no price) and the voice it is made with. */
  termSample: { aboutUsd: number | null; voice: string; mock: boolean } | null;
  /**
   * The finished story (the second stop): its video, with captions from the narration it was timed on. `soundNote`
   * (KI-935): what to say under it when it was made without sound effects it was planned with (soundNoteOf).
   * `missingNote` (KI-984): the same for drawings it was made without (missingSentence). `fullUrl` (KI-988): the
   * full-quality video, where `url` is a lighter copy of it to watch.
   */
  video: {
    url: string;
    fullUrl?: string | null;
    seconds: number | null;
    captions: { timelineUrl: string; narrationOffsetMs: number } | null;
    mock: boolean;
    soundNote?: string | null;
    missingNote?: string | null;
  } | null;
  /** The owner's notes at the stops, oldest first. */
  notes: FirstStoryNoteView[];
  /** The stop's choices, labelled (empty: no stop waits). */
  choices: OwnerHoldChoice[];
  /** How many stories are still to start (what "Make the rest" starts), and what the story shown has spent. */
  rest: { stories: number; spentUsd: number };
  /** KI-1008: which story this is: 1 the one made first, 2 the one asked for after it, … (absent: 1). */
  n?: number;
  /** KI-1008: when the open stop was set: an answer sends it back, so it never answers another stop (null: no stop waits). */
  heldAt?: string | null;
  /**
   * KI-1008: at "Watch story n", the stories that can be made next, the one that comes next by itself first (empty: none
   * can be asked for, and the card offers "Make the rest" alone).
   */
  next?: NextStoryOption[];
  mock: boolean;
}

/** KI-1008: a story the owner can ask for next: still only suggested, nothing spent on it. */
export interface NextStoryOption {
  key: string;
  title: string;
  /** Its one-line pitch. */
  pitch: string;
}

/** POST /api/episodes/:id/first-story/terms/sample: one term, voiced in the channel's voice (priced before the call). */
export const FirstStoryTermSampleInput = z.strictObject({ term: z.string().trim().min(1).max(120), maxCostUsd: z.number().positive().max(1).optional() });
export type FirstStoryTermSampleInput = z.infer<typeof FirstStoryTermSampleInput>;

/**
 * How an owner's note at either stop is carried into the other stories' briefs. `story`: the number of the story it was
 * said about (KI-1008: there is a stop after each story made one at a time; before it, every note was about story 1);
 * null: that story is out of the episode since.
 */
export const ownerNoteLine = (text: string, story: number | null = 1) =>
  `The owner said, about ${story ? `story ${story}` : 'a story that is no longer in the episode'}: ${text.trim()}`;

/**
 * Which of the two stops an owner's note was given at (KI-972): story 1's script, or its finished video. What is said
 * about a finished video is about its pictures and sound, so it is never an order to another story's writer.
 */
export const OWNER_NOTE_STOPS = ['script', 'watch'] as const;
export type OwnerNoteStop = (typeof OWNER_NOTE_STOPS)[number];

/** The most owner's notes a story's briefs carry: the newest. */
export const MAX_OWNER_NOTES = 12;

/** An owner's note as a story's project keeps it: its line, and the stop it was given at (null: not known). */
export interface CarriedOwnerNote {
  line: string;
  stop: OwnerNoteStop | null;
}

/** The project metadata that carries the owner's notes ({}: none); ownerNotesWithStops reads it back. */
export function ownerNotesMetadata(notes: readonly CarriedOwnerNote[]): {
  ownerNotes?: string[];
  ownerNoteStops?: (OwnerNoteStop | null)[];
} {
  return notes.length ? { ownerNotes: notes.map((n) => n.line), ownerNoteStops: notes.map((n) => n.stop) } : {};
}

/**
 * The owner's notes a story of an episode made one story first was commissioned with (project.metadata.ownerNotes,
 * each "The owner said, about story 1: …"), each with the stop it was given at (metadata.ownerNoteStops, in the same
 * order). A project commissioned before the stops were kept, or a list that does not match, has notes of no known stop.
 */
export function ownerNotesWithStops(metadata: unknown): CarriedOwnerNote[] {
  const m = (metadata && typeof metadata === 'object' ? metadata : {}) as Record<string, unknown>;
  const lines: unknown[] = Array.isArray(m.ownerNotes) ? m.ownerNotes : [];
  const kept: unknown[] = Array.isArray(m.ownerNoteStops) ? m.ownerNoteStops : [];
  const stops = kept.length === lines.length ? kept : [];
  const notes = lines.flatMap((line, i): CarriedOwnerNote[] => {
    if (typeof line !== 'string' || !line.trim()) return [];
    return [{ line: line.trim(), stop: OWNER_NOTE_STOPS.find((s) => s === stops[i]) ?? null }];
  });
  return notes.slice(0, MAX_OWNER_NOTES);
}

/** The owner's notes a story was commissioned with, whatever stop they were given at (the storyboard's). Empty: none. */
export function ownerNotesOf(metadata: unknown): string[] {
  return ownerNotesWithStops(metadata).map((n) => n.line);
}

// ── The New video sheet (V3): what the dashboard reads before and after Gate 1 ──

/** Why a channel cannot start an episode now (GET /api/channels/:ref/episodes/readiness). */
export const EPISODE_READINESS_REFUSALS = ['NO_GUIDE', 'NOT_ANTHOLOGY', 'NO_EPISODE_BUDGET', 'ARCHIVED', 'OPEN_PITCH'] as const;
export type EpisodeReadinessRefusal = (typeof EPISODE_READINESS_REFUSALS)[number];

/** One story count the owner may ask for: the runtime window and the episode cap it gives. */
export interface EpisodeCountOption {
  stories: number;
  /** scaledRuntimeWindow(format, stories). */
  runtimeMinutes: MinuteRange;
  /** scaledEpisodeCapUsd(the guide's episode cap, format, stories). */
  episodeCapUsd: number;
  /**
   * What an episode of this many stories is expected to cost, an estimate (KI-278): each story at the Autopilot's own
   * step estimates, and the presenter's parts at their share of the budget (the frame's reserve).
   */
  expectedUsd: number;
  /** Fewer stories than the format's count. */
  pilot: boolean;
}

/**
 * Whether a channel can start a video now, and what the New video sheet offers: for an anthology channel the story
 * counts (each with its length and its cap), for a single-film channel its film's length and cap; and whether the
 * publishing account is connected.
 */
export interface EpisodeReadinessView {
  channel: { id: string; slug: string; name: string; status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' };
  /** What the channel makes: anthology episodes, or single films (its guide's default format; no guide: FILM). */
  kind: 'EPISODE' | 'FILM';
  /** An episode can be started now. */
  ready: boolean;
  /** Why not, in plain words (null: ready). OPEN_PITCH names the episode being pitched. */
  refusal: { code: EpisodeReadinessRefusal; message: string; episodeId: string | null } | null;
  /** The anthology format (null: the channel makes no episodes). */
  format: { key: FormatKey; label: string; stories: { min: number; max: number }; count: number; totalMinutes: MinuteRange } | null;
  /** One per story count from PILOT_MIN_STORIES to the format's maximum (empty: no format, or no episode budget). */
  counts: EpisodeCountOption[];
  /** A single film's length and its cap (null: the channel makes episodes, or has no guide). */
  film: { minutes: MinuteRange; capUsd: number } | null;
  /** The publishing account (the channel's connection). */
  connection: { configured: boolean; connected: boolean; status: string | null };
  /**
   * Whether a started episode runs to the finished video on its own: the studio's autopilot is on and the channel is
   * above L0. When not, its stories wait for the owner at every step; `message` says so in plain words (null: it runs).
   * Starting stays allowed either way.
   */
  autonomy: { level: 'L0' | 'L1'; autopilot: boolean; runsOnItsOwn: boolean; message: string | null };
  /** The channel's topic ideas for "What's it about?" (TOPICS-1): its unused ones, and whether a set is being made. */
  topicIdeas: EpisodeTopicIdeasView;
}

/**
 * A channel's topic ideas as the New video sheet reads them (TOPICS-1): topics only (a few words each, never stories),
 * made by the AI provider from the channel's guide and stored, so the list opens at once and costs nothing per visit.
 * Reading readiness starts a set in the background when the channel has none or fewer than five unused ones.
 */
export interface EpisodeTopicIdeasView {
  /** The stored set's topics no episode of the channel was pitched with yet, in the order made. */
  topics: string[];
  /** When the stored set was made (null: none yet). */
  generatedAt: string | null;
  /** A set is being made now (the sheet says "Getting topic ideas…" while it has none). */
  making: boolean;
  /** The last attempt failed and no set was made since. */
  failed: boolean;
  /** The stored set came from the MOCK AI provider. */
  mock: boolean;
  /** What the stored set cost by the price table (its calls, a retry included): what "Fresh ideas" may spend. Null: unpriced, or none yet. */
  costUsd: number | null;
  /**
   * Each topic's era span ("1902", "2010s", "301 AD and 2008"), for a channel with an era policy (ERA-1): the
   * dropdown shows it beside the topic. Absent for any other channel.
   */
  eras?: Record<string, string>;
}

/** POST /api/channels/:ref/topic-ideas: the fresh set (its unused topics), whether it is MOCK, and what it cost (null: unpriced). */
export interface TopicIdeasFreshView {
  topics: string[];
  mock: boolean;
  costUsd: number | null;
  /** Each topic's era span, for a channel with an era policy (absent for any other channel). */
  eras?: Record<string, string>;
}

/** One story the owner named, as it stands, in plain words. */
export interface EpisodeNamedStoryView {
  /** Its number in the owner's request (1 = the first named). */
  named: number;
  line: string;
  status: 'PINNED' | 'MISSING' | 'LOOKING' | 'DROPPED';
  /** PINNED: the candidate in its place. */
  key: string | null;
  /** Pinned by the owner's swap. */
  swapped: boolean;
  /** MISSING, LOOKING: the owner's sentence (ownerNamedSentence): why it could not be confirmed, or that it is being looked for again. */
  sentence: string | null;
  lookedAgain: boolean;
  /** Being looked for again (LOOKING while the hold does not ask about it): work in progress, nothing to answer yet. */
  looking: boolean;
}

/** One story on the picking screen. */
export interface EpisodePickView {
  key: string;
  title: string;
  hook: string;
  /** Where it happened (the candidate's region). */
  place: string;
  /** When (the candidate's era: "1902", "301 AD"). */
  year: string;
  rank: number;
  status: EpisodeCandidateStatus;
  /** The number of the story the owner named that it is (null: the pitch's own). */
  named: number | null;
  /** The owner named it and it was confirmed: it is in, first, in the owner's order. */
  pinned: boolean;
}

/**
 * The episode's open hold in the owner's words (ownerHold): its sentence naming each story by title, the raw reason
 * for a "Details" fold, and the choices its escalation offered, each labelled with what it does and what it may spend.
 */
export interface EpisodeOpenHoldView {
  kind: EpisodeHoldKind | null;
  code: string | null;
  /** The owner's sentence (ownerHold). */
  sentence: string;
  /** The raw reason, as the Director wrote it (null: nothing more than the sentence). */
  details: string | null;
  /** The escalation's message (null: the hold has no escalation event, as a weak pitch's). */
  message: string | null;
  choices: OwnerHoldChoice[];
  at: string | null;
  /** Gate 1 decides it (a pitch hold with no choices): approving the stories clears it. */
  atGate1: boolean;
  /**
   * KI-910: where the owner looks at the story a hold about one story's render is about (its Animation page), so
   * "watch it, then keep it" is one tap away; null or absent: the hold names no story's render.
   */
  storyHref?: string | null;
  /**
   * KI-984: the story's project on such a hold: "Fix this" there reads what its render again costs before it is sent
   * (RenderAgainView). Null or absent as for storyHref.
   */
  storyProjectId?: string | null;
}

/** What the owner's ask for more stories did (EpisodeService.suggestMore): accepted, and the Director finds them. */
export interface EpisodeSuggestedMore {
  episodeId: string;
  /** The stories asked for: the owner's count, cut to the candidate keys left (never past K99). */
  asked: number;
  /** The owner's count. */
  requested: number;
  note: string | null;
  askedBy: string;
  askedAt: string;
  /** The EPISODE_MORE_ASKED event (the TOP_UP job's input names it: `ask`). */
  askId: string;
  /** Asks left for the episode after this one (SUGGEST_MORE.asks in all). */
  asksLeft: number;
}

/** The owner's ask for more stories still being answered: no job yet (ASKED), or its TOP_UP job QUEUED or RUNNING. */
export interface EpisodePendingTopUp {
  askId: string;
  /** The TOP_UP job (null: the Director has not queued it yet). */
  jobId: string | null;
  status: 'ASKED' | 'QUEUED' | 'RUNNING';
  /** The stories asked for. */
  count: number;
  note: string | null;
  askedBy: string;
  askedAt: string;
}

/** The owner's asks for more stories on one episode, as a reader shows them (ownerTopUps). */
export interface EpisodeOwnerTopUps {
  /** The ask still being answered (null: none: "Suggest more" may be asked, while asks are left). */
  pending: EpisodePendingTopUp | null;
  /** Asks counted against SUGGEST_MORE.asks (an ask whose job failed or was cancelled is not). */
  used: number;
  left: number;
  /** The newest ask once it has ended: how its job ended and how many stories it added (null: none ended yet). */
  last: { askId: string; status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED'; added: number | null; error: string | null } | null;
}

/** One group of the episode's spend: a story (by candidate) or the frame, and a stage (job type, Judge gate or task). */
export interface EpisodeCostLine {
  scope: 'story' | 'frame';
  projectId: string;
  candidateKey: string | null;
  label: string;
  stage: string;
  calls: number;
  /** Vendor-reported. */
  actualUsd: number;
  /** From the rate card. */
  estimatedUsd: number;
  unpricedCalls: number;
  /** The snapshotted expectation for this stage (settings.estimates), if any. */
  expectedUsd: number | null;
  thinkingTokens: number | null;
}

/** The episode's cost report (§11.4): spend by story and stage, expected vs actual, the budget's headroom and the time taken. */
export interface EpisodeCostReport {
  episodeId: string;
  pilot: boolean;
  storiesTarget: number;
  lines: EpisodeCostLine[];
  totals: { calls: number; actualUsd: number; estimatedUsd: number; unpricedCalls: number; expectedUsd: number | null };
  budget: { episodeCapUsd: number; storyCapUsd: number; grantsUsd: number; committedUsd: number; headroomUsd: number };
  /** Thinking tokens per stage against the expectation. */
  thinking: { stage: string; tokens: number; expectedTokens: number | null }[];
  /** Production time per stage (job started to completed). */
  productionTime: { stage: string; jobs: number; seconds: number }[];
  generatedAt: string;
  /** Set when the report was frozen into settings.finalCost (the episode was published). */
  frozenAt: string | null;
}

// ── Interface contracts with the media plane (§12.2) ─────────────────────────

/** The episode's media jobs, whose stage handlers the media plane provides. */
export type EpisodeMediaJobType = Exclude<EpisodeJobType, 'EPISODE_PITCH'>;

/**
 * A pipeline stage as packages/pipeline defines it (StageHandler), restated structurally because core cannot import
 * the pipeline: `Ctx` is the pipeline's StageContext.
 */
export interface EpisodeStage<Ctx, T extends EpisodeMediaJobType = EpisodeMediaJobType> {
  type: T;
  mock: boolean;
  run(ctx: Ctx): Promise<Record<string, unknown>>;
}

/** createEpisodeFrameRenderStage(deps), createEpisodeAssembleStage(deps), createEpisodeQaStage(deps). */
export type EpisodeStageFactory<Deps, Ctx, T extends EpisodeMediaJobType> = (deps: Deps) => EpisodeStage<Ctx, T>;

/** The SCRIPT job's input on a frame project, as the script stage hands it to runEpisodeScript. */
export interface EpisodeScriptJobInput {
  episodeFrame: EpisodeFrameRef;
  notes?: string;
  /**
   * A revision of the named sections (scene sequence numbers) of a base version; with `factCheck`, the fact checker
   * alone over every part of the base as it stands (no writer; `sections` is empty).
   */
  revise?: { baseVersion: number; sections: number[]; brief: string; factCheck?: boolean };
}

/**
 * What the media plane exports and the control plane wires (container) and calls (the Director): the three episode
 * stages, the episode packager and publisher, the connective script writer and its rubric. Types only; each work
 * package states its own Deps.
 */
export interface EpisodeMediaContract<Ctx, FrameRenderDeps = unknown, AssembleDeps = unknown, QaDeps = unknown, Publication = unknown> {
  createEpisodeFrameRenderStage: EpisodeStageFactory<FrameRenderDeps, Ctx, 'EPISODE_FRAME_RENDER'>;
  createEpisodeAssembleStage: EpisodeStageFactory<AssembleDeps, Ctx, 'EPISODE_ASSEMBLE'>;
  createEpisodeQaStage: EpisodeStageFactory<QaDeps, Ctx, 'EPISODE_QA'>;
  /** Packager.packageEpisode: titles, summary, three thumbnail variants and the pays-off check for one cut. */
  packageEpisode(episodeId: string, cutId: string): Promise<VideoPackageView>;
  /** Publisher.approveEpisode: Gate 2's approval of a READY cut with a FINAL judgement → a publication. */
  approveEpisode(episodeId: string, input: EpisodeApproveInput, actor: string): Promise<Publication>;
  /** The connective script writer the script stage dispatches a frame project's SCRIPT job to. */
  runEpisodeScript(ctx: Ctx, input: EpisodeScriptJobInput): Promise<Record<string, unknown>>;
  /** The frame script's rubric (modules/script/src/episode-rubric.ts) at the SCRIPT gate. */
  EPISODE_SCRIPT_RUBRIC: Rubric & { gate: 'SCRIPT' };
}
