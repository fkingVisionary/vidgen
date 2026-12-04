import { createHash } from 'node:crypto';
import { EPISODE_LOOPS, RuntimeCheck, TRANSITION_MS, type EpisodeSettings, type RuntimeAction, type RuntimeCheckStage } from '@docengine/core';
import { compareCandidateKeys, connectiveMidpointsSec } from './running-order.ts';

/**
 * The runtime rules (docs/design/ANTHOLOGY_EPISODES.md §5.2, §5.6, §5.7): what the Director does when an episode's
 * estimated or measured runtime is outside its window, or near its floor. Pure code: each function returns the
 * RuntimeCheck the Director records as EPISODE_RUNTIME_CHECKED, with the action to take and the story it concerns.
 * The Director does the action (and checks the budget before any commission, §11.2).
 *
 * The window is episodes.settings.runtimeMinutes, fixed at the pitch and already scaled for a pilot (§5.7). It is never
 * recomputed from a later story count: a story added for runtime does not move it.
 *
 * The tables' two columns are the episode's pitched story count ("with 5 stories"; three for a three-story pilot) and
 * one story more ("with 6 stories"): the one story the Director may add for runtime. An episode never tells more
 * than that, nor more than its format's stories.max.
 *
 * Ties, so equal inputs give one answer whatever order the stories come in:
 *   - the weakest story is the lowest commission score, then the longest, then the later candidate key (K10 after K2);
 *   - the longest story is the largest sec, then the lower commission score, then the later candidate key.
 * Candidate keys follow the pitch's rank, so a tie falls on the story the pitch ranked lower.
 */

/** The share of the window above its floor where an estimate commissions a standby story (§5.2: 25–27.75 min of 25–36). */
export const STANDBY_BAND = 0.25;

/** One story as a runtime check reads it: its candidate key, its length (seconds) and its commission score. */
export interface RuntimeStory {
  key: string;
  /** The script's estimatedDurationSec (ESTIMATE) or storySec of its approved narration (MEASURED, FRAME). */
  sec: number;
  /** episode_candidates.commission_score: who is weakest. */
  commissionScore: number;
}

export interface RuntimeContext {
  /** episodes.settings: the format (for the connective midpoints and stories.max) and the window. */
  settings: Pick<EpisodeSettings, 'format' | 'runtimeMinutes'>;
  /**
   * The number of stories the episode was pitched for (episodes.stories_target at the pitch; §5.7's n): the tables'
   * "5 stories" column. When the Director adds a story for runtime this stays the pitched number: the added story is
   * the "6 stories" column. (The EPISODE_CREATED event on the frame project records it.)
   */
  storiesTarget: number;
  /** The order version the stories are in. */
  orderVersion: number;
  /** Runtime checks of this episode so far whose action counted (isRuntimeAdjustment). */
  adjustmentsUsed: number;
  /** The candidate key of a standby story held at SCRIPT_APPROVED, if the episode has one (§5.2). */
  standby?: string | null;
}

/** The episode's window in seconds: settings.runtimeMinutes, fixed at the pitch. */
export function runtimeWindowSec(settings: Pick<EpisodeSettings, 'runtimeMinutes'>): RuntimeCheck['window'] {
  return { minSec: settings.runtimeMinutes.min * 60, maxSec: settings.runtimeMinutes.max * 60 };
}

/** The top of the standby band (seconds): min + 25% of the window (§5.2; 27.75 min for 25–36, 16.625 min for 15–21.5). */
export function standbyBandSec(settings: Pick<EpisodeSettings, 'runtimeMinutes'>): number {
  const { minSec, maxSec } = runtimeWindowSec(settings);
  return minSec + STANDBY_BAND * (maxSec - minSec);
}

/** The most stories the episode may tell: one more than it was pitched for, and never more than the format's stories.max. */
export function storyLimit(ctx: Pick<RuntimeContext, 'settings' | 'storiesTarget'>): number {
  const max = ctx.settings.format.stories?.max;
  if (max === undefined) throw new Error(`The ${ctx.settings.format.key} format tells one story: only an anthology has a runtime check`);
  return Math.min(ctx.storiesTarget + 1, max);
}

/**
 * Whether a runtime check's action counts against EPISODE_LOOPS.runtimeAdjustments: every action but IN_WINDOW (the
 * RuntimeCheck contract; §3.7 lists the sixth story, the standby promotion, the drop and the tighten, and the
 * contract counts the standby too).
 */
export function isRuntimeAdjustment(action: RuntimeAction): boolean {
  return action !== 'IN_WINDOW';
}

/** A story's share of the measured runtime (seconds, §5.6): its approved narration plus the member variant's fade in and out. */
export function storySec(totalDurationMs: number): number {
  if (!Number.isFinite(totalDurationMs) || totalDurationMs < 0) throw new RangeError(`A narration lasts a non-negative number of milliseconds, not ${totalDurationMs}`);
  return (Math.round(totalDurationMs) + 2 * TRANSITION_MS) / 1000;
}

/** The weakest story: the lowest commission score, then the longest, then the later candidate key. */
export function weakestStory<S extends RuntimeStory>(stories: readonly S[]): S {
  return pick(stories, (a, b) => a.commissionScore - b.commissionScore || b.sec - a.sec || compareCandidateKeys(b.key, a.key));
}

/** The longest story: the largest sec, then the lower commission score, then the later candidate key. */
export function longestStory<S extends RuntimeStory>(stories: readonly S[]): S {
  return pick(stories, (a, b) => b.sec - a.sec || a.commissionScore - b.commissionScore || compareCandidateKeys(b.key, a.key));
}

/**
 * The estimated-runtime check at ORDERING (§5.2), from the slot stories' script estimates (the standby's is not
 * among them) and the connective midpoints:
 *
 * | Estimate                    | Pitched count                                  | One story more        |
 * |-----------------------------|------------------------------------------------|-----------------------|
 * | below min                   | ADD_STORY (PROMOTE_STANDBY when one is held)   | ESCALATE              |
 * | min to min + 25% (inclusive)| STANDBY (IN_WINDOW when one is already held)   | IN_WINDOW             |
 * | above that, up to max       | IN_WINDOW                                      | IN_WINDOW             |
 * | above max                   | TIGHTEN the longest                            | DROP the weakest      |
 *
 * At the story limit (the format's stories.max, when the episode was pitched with it) below min is ESCALATE. With
 * the runtime adjustments used up, an action that would count is ESCALATE, except the standby, which is a precaution
 * inside the window: that is IN_WINDOW. ADD_STORY and STANDBY name no story (the commissioning picks it).
 */
export function estimateAction(ctx: RuntimeContext, stories: readonly RuntimeStory[]): RuntimeCheck {
  const t = totals(ctx, stories);
  const extra = stories.length > ctx.storiesTarget;
  const exhausted = ctx.adjustmentsUsed >= EPISODE_LOOPS.runtimeAdjustments;
  let action: RuntimeAction;
  let target: string | null = null;
  if (t.totalMs < t.minMs) [action, target] = short(ctx, stories);
  else if (t.totalMs <= Math.round(standbyBandSec(ctx.settings) * 1000)) action = extra || ctx.standby || exhausted ? 'IN_WINDOW' : 'STANDBY';
  else if (t.totalMs <= t.maxMs) action = 'IN_WINDOW';
  else [action, target] = extra ? ['DROP', weakestStory(stories).key] : ['TIGHTEN', longestStory(stories).key];
  return check('ESTIMATE', ctx, stories, t, bounded(ctx, action, target));
}

/**
 * The measured-runtime check at NARRATING (§5.6), from each slot story's storySec and the connective midpoints:
 *
 * | Measured                              | Action                                   |
 * |---------------------------------------|------------------------------------------|
 * | in the window                         | IN_WINDOW (the Director releases any standby) |
 * | below min, a standby held             | PROMOTE_STANDBY (target: the standby)    |
 * | below min, no standby, below the limit| ADD_STORY                                |
 * | below min at the story limit          | ESCALATE                                 |
 * | above max with one story more         | DROP the weakest                         |
 * | above max with the pitched count      | TIGHTEN the longest                      |
 *
 * The story limit is one story more than pitched, and never more than the format's stories.max (§5.6's "fewer than
 * stories.max stories" with §5.7's "adds one story"; for a five-story Say What? episode the two are the same, six).
 * With the runtime adjustments used up, any action but IN_WINDOW is ESCALATE.
 */
export function measuredAction(ctx: RuntimeContext, stories: readonly RuntimeStory[]): RuntimeCheck {
  const t = totals(ctx, stories);
  let action: RuntimeAction = 'IN_WINDOW';
  let target: string | null = null;
  if (t.totalMs < t.minMs) [action, target] = short(ctx, stories);
  else if (t.totalMs > t.maxMs) [action, target] = stories.length > ctx.storiesTarget ? ['DROP', weakestStory(stories).key] : ['TIGHTEN', longestStory(stories).key];
  return check('MEASURED', ctx, stories, t, bounded(ctx, action, target));
}

/**
 * The check after the frame's VOICE gate (§5.6, last paragraph): the stories' measured lengths plus the frame's own
 * measured narration (seconds) in place of the midpoints. Outside the window it escalates: adding or dropping a story
 * would mean rewriting the frame, which is the owner's call. No runtime adjustment is spent here.
 */
export function frameCheck(ctx: Pick<RuntimeContext, 'settings' | 'orderVersion'>, stories: readonly Pick<RuntimeStory, 'key' | 'sec'>[], frameSec: number): RuntimeCheck {
  const t = totals(ctx, stories, frameSec);
  const action: RuntimeAction = t.totalMs < t.minMs || t.totalMs > t.maxMs ? 'ESCALATE' : 'IN_WINDOW';
  return check('FRAME', ctx, stories, t, { action, target: null });
}

/**
 * The length (seconds) to cut a TIGHTEN check's story to, for reviseScript's "cut to N s": its share less the
 * excess over the window's max, in whole seconds rounded down. A measured share includes the member variant's fades,
 * which the script does not; they are taken off.
 */
export function tightenToSec(check: RuntimeCheck): number {
  if (check.action !== 'TIGHTEN' || !check.target) throw new Error(`Only a TIGHTEN check names a story to cut, not ${check.action}`);
  const story = check.stories.find((s) => s.key === check.target);
  if (!story) throw new Error(`The check does not list ${check.target}`);
  const fades = check.stage === 'ESTIMATE' ? 0 : (2 * TRANSITION_MS) / 1000;
  return Math.max(0, Math.floor(story.sec - fades - (check.totalSec - check.window.maxSec)));
}

/**
 * The key a runtime check is recorded under, so a replayed check writes nothing new (§5.6): its stage, its order
 * version and the set of sources it was computed from (the voice assembly ids of the stories at MEASURED, those and
 * the frame's at FRAME; the script ids at ESTIMATE). The set is order-free: "runtime:MEASURED:v3:<sha-256 of the
 * sorted ids>".
 */
export function runtimeCheckKey(stage: RuntimeCheckStage, orderVersion: number, sourceIds: readonly string[]): string {
  if (!Number.isInteger(orderVersion) || orderVersion < 1) throw new RangeError(`An order version is a positive integer, not ${orderVersion}`);
  const ids = [...new Set(sourceIds)].sort();
  return `runtime:${stage}:v${orderVersion}:${createHash('sha256').update(ids.join('\n')).digest('hex')}`;
}

// ── Internals ────────────────────────────────────────────────────────────────

interface Totals {
  storiesMs: number;
  frameMs: number;
  totalMs: number;
  minMs: number;
  maxMs: number;
}

const ms = (sec: number) => Math.round(sec * 1000);

function pick<S>(items: readonly S[], compare: (a: S, b: S) => number): S {
  if (!items.length) throw new RangeError('No stories to choose from');
  return items.reduce((best, s) => (compare(s, best) < 0 ? s : best));
}

function totals(ctx: Pick<RuntimeContext, 'settings'>, stories: readonly Pick<RuntimeStory, 'key' | 'sec'>[], frameSec?: number): Totals {
  if (!stories.length) throw new RangeError('A runtime check needs the stories');
  if (new Set(stories.map((s) => s.key)).size !== stories.length) throw new Error('A story is listed twice');
  for (const s of stories) if (!Number.isFinite(s.sec) || s.sec < 0) throw new RangeError(`Story ${s.key} lasts ${s.sec} s`);
  if (frameSec !== undefined && (!Number.isFinite(frameSec) || frameSec < 0)) throw new RangeError(`The frame lasts ${frameSec} s`);
  const window = runtimeWindowSec(ctx.settings);
  const storiesMs = stories.reduce((n, s) => n + ms(s.sec), 0);
  const frameMs = ms(frameSec ?? connectiveMidpointsSec(ctx.settings.format, stories.length));
  return { storiesMs, frameMs, totalMs: storiesMs + frameMs, minMs: ms(window.minSec), maxMs: ms(window.maxSec) };
}

/** Below the window: promote a held standby or add a story while under the limit; escalate at it. */
function short(ctx: RuntimeContext, stories: readonly RuntimeStory[]): [RuntimeAction, string | null] {
  if (stories.length > ctx.storiesTarget || stories.length >= storyLimit(ctx)) return ['ESCALATE', null];
  return ctx.standby ? ['PROMOTE_STANDBY', ctx.standby] : ['ADD_STORY', null];
}

/** EPISODE_LOOPS.runtimeAdjustments: with the adjustments used up, an action that would count escalates instead. */
function bounded(ctx: Pick<RuntimeContext, 'adjustmentsUsed'>, action: RuntimeAction, target: string | null): { action: RuntimeAction; target: string | null } {
  if (action !== 'ESCALATE' && isRuntimeAdjustment(action) && ctx.adjustmentsUsed >= EPISODE_LOOPS.runtimeAdjustments) return { action: 'ESCALATE', target: null };
  return { action, target };
}

function check(stage: RuntimeCheckStage, ctx: Pick<RuntimeContext, 'settings' | 'orderVersion'>, stories: readonly Pick<RuntimeStory, 'key' | 'sec'>[], t: Totals, decided: { action: RuntimeAction; target: string | null }): RuntimeCheck {
  return RuntimeCheck.parse({
    stage,
    orderVersion: ctx.orderVersion,
    window: runtimeWindowSec(ctx.settings),
    totalSec: t.totalMs / 1000,
    stories: stories.map((s) => ({ key: s.key, sec: ms(s.sec) / 1000 })),
    frameSec: t.frameMs / 1000,
    action: decided.action,
    target: decided.target,
  });
}
