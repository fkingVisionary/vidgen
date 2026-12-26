import { createHash } from 'node:crypto';
import { EPISODE_LOOPS, RuntimeCheck, TRANSITION_MS, productionMinutes, type ChannelFormat, type EpisodeSettings, type ProjectKind, type RuntimeAction, type RuntimeCheckStage } from '@docengine/core';
import type { EpisodeSnapshot } from './director-ctx.ts';
import type { ProductionView } from './production-facts.ts';
import { compareCandidateKeys, connectiveMidpointsSec } from './running-order.ts';
import { ownerAnswer } from './steps/common.ts';

/**
 * The runtime rules (docs/design/ANTHOLOGY_EPISODES.md §5.2, §5.6, §5.7): what the Director does when an episode's
 * estimated or measured runtime is outside its window, or near its floor. Pure code: each function returns the
 * RuntimeCheck the Director records as EPISODE_RUNTIME_CHECKED, with the action to take and the story it concerns.
 * The Director does the action (and checks the budget before any commission, §11.2).
 *
 * The window is episodes.settings.runtimeMinutes, fixed at the pitch and already scaled for a pilot (§5.7). It is never
 * recomputed from a later story count: a story added for runtime does not move it.
 *
 * The tables' two columns are the number of stories the episode was pitched for ("with 5 stories"; three for a
 * three-story pilot) and one story more ("with 6 stories"): the one story the Director may add for runtime. An
 * episode never tells more than that, nor more than its format's stories.max (the story limit). The pitched number
 * is RuntimeContext.pitchedStories; it is not the column episodes.stories_target, which the Director raises when it
 * adds a story.
 *
 * The runtime adjustments an episode may make are bounded (EPISODE_LOOPS.runtimeAdjustments). They are exactly:
 * adding a story (ADD_STORY), promoting the standby (PROMOTE_STANDBY), dropping a story (DROP) and tightening one
 * (TIGHTEN). Commissioning a standby is not one (it prepares for a promotion, which must still be possible), nor is
 * an escalation, nor a check in the window. With the adjustments used up, a check that would make one escalates.
 *
 * A check never says TIGHTEN when the story cannot be tightened: when the longest story cannot lose the excess
 * without going under the format's story minimum (tightenToSec's floor), no story can, and the check is ESCALATE.
 * Tightening is the rule of an episode at its pitched count or fewer, and the rules drop a story only from an
 * episode that tells more than it was pitched for, so there is no drop to fall back on: telling fewer stories than
 * the owner approved is the owner's call. The escalation is not a runtime adjustment.
 *
 * A length the owner went on at is carried to the later checks of the same running order (acceptedLength, KI-979):
 * the estimate, the measured stories and the narrated frame are one question, asked once.
 *
 * Ties, so equal inputs give one answer whatever order the stories come in:
 *   - the weakest story is the lowest commission score, then the longest, then the later candidate key (K10 after K2);
 *   - the longest story is the largest sec, then the lower commission score, then the later candidate key.
 * Candidate keys follow the pitch's rank, so a tie falls on the story the pitch ranked lower.
 */

/** The shortest a story of the format may be estimated at (seconds): 90% of its shortest length (§3.6: 216 s for 4 minutes). */
export function runtimeFloorSec(format: Pick<ChannelFormat, 'stories' | 'totalMinutes'>): number {
  return productionMinutes(format as ChannelFormat).min * 60 * 0.9;
}

/**
 * Whether a story's approved architecture or script is estimated under the format's floor (§3.6): the runtime would
 * need padding, so the Autopilot does not start the next paid step and the Director replaces the story, unless a person
 * approved that version: then its callers keep the story and go on with it (KI-968). Pure. False for anything but an
 * episode's story, and for an artifact with no estimate (what is not known is not a rejection).
 */
export function belowFloor(project: { kind: ProjectKind }, artifact: { estimatedDurationSec: number | null }, format: Pick<ChannelFormat, 'stories' | 'totalMinutes'>): boolean {
  if (project.kind !== 'EPISODE_STORY' || artifact.estimatedDurationSec === null) return false;
  return artifact.estimatedDurationSec < runtimeFloorSec(format);
}

/** The share of the window above its floor where an estimate commissions a standby story (§5.2: 25–27.75 min of 25–36). */
export const STANDBY_BAND = 0.25;

/** One story as a runtime check reads it: its candidate key, its length (seconds) and its commission score. */
export interface RuntimeStory {
  key: string;
  /** The script's estimatedDurationSec (ESTIMATE) or storySec of its approved narration (MEASURED, FRAME). */
  sec: number;
  /** episode_candidates.commission_score: who is weakest. */
  commissionScore: number;
  /**
   * It is left as it is for the runtime (neither TIGHTEN nor DROP names it, KI-968): it is storyboarded or rendered
   * already (cutting or dropping it would throw the render away), or it was tightened once in this order version.
   */
  fixed?: boolean;
}

export interface RuntimeContext {
  /** episodes.settings: the format (for the connective midpoints and stories.max) and the window. */
  settings: Pick<EpisodeSettings, 'format' | 'runtimeMinutes'>;
  /**
   * The number of stories the episode was pitched for (§5.7's n): the tables' "5 stories" column. Read it from the
   * EPISODE_CREATED event on the frame project (its data.storiesTarget), which never changes. Never pass the column
   * episodes.stories_target: that is the stories the episode tells now, and the Director raises it when it adds a
   * story, which would turn the "6 stories" column back into the "5 stories" one. It comes from event JSON, so it
   * is checked: anything but a positive integer (a missing value, "3" as a string, 5.5) is a RangeError that names
   * the value, from storyLimit, estimateAction and measuredAction.
   */
  pitchedStories: number;
  /** The order version the stories are in. */
  orderVersion: number;
  /**
   * The runtime adjustments the episode has made before this check: its recorded checks whose action counts
   * (isRuntimeAdjustment), not counting the check being computed (runtimeAdjustmentsUsed leaves it out by its key).
   * On a replay, when a check with the same runtimeCheckKey is already recorded, the Director acts on the recorded
   * check and does not compute it again.
   */
  adjustmentsUsed: number;
  /**
   * The candidate key of the episode's standby story, if it has one (§5.2): commissioned as a standby and neither
   * released nor promoted since, whatever state its project is in (it may still be in research; it holds at
   * SCRIPT_APPROVED).
   */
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
export function storyLimit(ctx: Pick<RuntimeContext, 'settings' | 'pitchedStories'>): number {
  const max = ctx.settings.format.stories?.max;
  if (max === undefined) throw new Error(`The ${ctx.settings.format.key} format tells one story: only an anthology has a runtime check`);
  return Math.min(pitched(ctx) + 1, max);
}

/**
 * Whether a runtime check's action is a runtime adjustment, counted against EPISODE_LOOPS.runtimeAdjustments: adding
 * a story, promoting the standby, dropping a story, tightening a story (§3.7's list), and nothing else. STANDBY is
 * not: commissioning a standby prepares for an adjustment, and its promotion must still be possible. ESCALATE is
 * not: an episode the owner resumes from an escalation has made no adjustment. IN_WINDOW is not.
 */
export function isRuntimeAdjustment(action: RuntimeAction): boolean {
  return action === 'ADD_STORY' || action === 'PROMOTE_STANDBY' || action === 'DROP' || action === 'TIGHTEN';
}

/** A runtime check as the Director recorded it (EPISODE_RUNTIME_CHECKED): its runtimeCheckKey and its action. */
export interface RecordedRuntimeCheck {
  key: string;
  action: RuntimeAction;
}

/**
 * RuntimeContext.adjustmentsUsed, from the episode's recorded checks: those whose action is a runtime adjustment,
 * each key once, leaving out the check being computed (`computingKey`, its runtimeCheckKey). So a check that was
 * recorded and is computed again on a replay does not count against itself, and gives the action it gave before.
 */
export function runtimeAdjustmentsUsed(recorded: readonly RecordedRuntimeCheck[], computingKey?: string | null): number {
  const keys = new Set<string>();
  for (const c of recorded) if (c.key !== computingKey && isRuntimeAdjustment(c.action)) keys.add(c.key);
  return keys.size;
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
 * | above max                   | TIGHTEN the longest not `fixed` (ESCALATE when it cannot) | DROP the weakest not `fixed` |
 *
 * TIGHTEN is given only when the longest story can lose the excess and stay at or above the format's story minimum
 * (tightenToSec, `floorHit` false); otherwise the check is ESCALATE, which is no adjustment.
 *
 * An episode pitched with the format's stories.max is at its story limit from the start: it has no "one story
 * more" column, below min is ESCALATE, and in the band it is IN_WINDOW, because a standby could never be promoted.
 * With the runtime adjustments used up, an adjustment (ADD_STORY, PROMOTE_STANDBY, TIGHTEN, DROP) is ESCALATE, and no
 * standby is commissioned, for the same reason: the band is IN_WINDOW. A standby is commissioned while one adjustment
 * is left, and commissioning it uses none. ADD_STORY and STANDBY name no story (the commissioning picks it).
 */
export function estimateAction(ctx: RuntimeContext, stories: readonly RuntimeStory[]): RuntimeCheck {
  pitched(ctx);
  const t = totals(ctx, stories);
  let action: RuntimeAction;
  let target: string | null = null;
  if (t.totalMs < t.minMs) [action, target] = short(ctx, stories);
  else if (t.totalMs <= Math.round(standbyBandSec(ctx.settings) * 1000)) {
    const promotable = stories.length < storyLimit(ctx) && ctx.adjustmentsUsed < EPISODE_LOOPS.runtimeAdjustments;
    action = promotable && !ctx.standby ? 'STANDBY' : 'IN_WINDOW';
  } else if (t.totalMs <= t.maxMs) action = 'IN_WINDOW';
  else [action, target] = long('ESTIMATE', ctx, stories, t);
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
 * | above max with one story more         | DROP the weakest not `fixed`             |
 * | above max with the pitched count      | TIGHTEN the longest not `fixed`          |
 * | the same, the cut below the minimum   | ESCALATE (the longest cannot lose the excess above the story minimum) |
 * | above max, every story `fixed`        | ESCALATE (no story may be cut or dropped) |
 *
 * The story limit is one story more than pitched, and never more than the format's stories.max (§5.6's "fewer than
 * stories.max stories" with §5.7's "adds one story"; for a five-story Say What? episode the two are the same, six).
 * With the runtime adjustments used up, every action but IN_WINDOW is ESCALATE.
 */
export function measuredAction(ctx: RuntimeContext, stories: readonly RuntimeStory[]): RuntimeCheck {
  pitched(ctx);
  const t = totals(ctx, stories);
  let action: RuntimeAction = 'IN_WINDOW';
  let target: string | null = null;
  if (t.totalMs < t.minMs) [action, target] = short(ctx, stories);
  else if (t.totalMs > t.maxMs) [action, target] = long('MEASURED', ctx, stories, t);
  return check('MEASURED', ctx, stories, t, bounded(ctx, action, target));
}

/**
 * The check after the frame's VOICE gate (§5.6, last paragraph): the stories' measured lengths plus the frame's own
 * measured narration (seconds) in place of the midpoints. Outside the window it escalates: adding or dropping a story
 * would mean rewriting the frame, which is the owner's call. It makes no runtime adjustment, whatever it finds.
 */
export function frameCheck(ctx: Pick<RuntimeContext, 'settings' | 'orderVersion'>, stories: readonly Pick<RuntimeStory, 'key' | 'sec'>[], frameSec: number): RuntimeCheck {
  const t = totals(ctx, stories, frameSec);
  const action: RuntimeAction = t.totalMs < t.minMs || t.totalMs > t.maxMs ? 'ESCALATE' : 'IN_WINDOW';
  return check('FRAME', ctx, stories, t, { action, target: null });
}

/**
 * How much further out than the length the owner went on at a later check may come without asking again: the larger of
 * a minute and this share of that length. A narration is never exactly as long as its script's estimate.
 */
export const ACCEPTED_FURTHER = { sec: 60, share: 0.05 } as const;

/**
 * The length the owner went on at for the running order in force (KI-979; null: none): the newest check of that order
 * version that asked the owner (ESCALATE) and was answered "go on" at its own hold. The three length checks hold under
 * keys of their own, so the same answer was asked for up to three times. Only the owner's own tap counts, and only the
 * length it was given to: a check carried on it is answered by nobody, so the length never creeps from check to check.
 */
export function acceptedLength(
  snap: { episode: Pick<EpisodeSnapshot['episode'], 'orderVersion'>; resumes: EpisodeSnapshot['resumes'] },
  view: Pick<ProductionView, 'checks'>,
): RuntimeCheck | null {
  const asked = view.checks.filter((c) => c.check.orderVersion === snap.episode.orderVersion && c.check.action === 'ESCALATE');
  return asked.filter((c) => ownerAnswer(snap, `runtime:${c.key}`, 'PROCEED')).at(-1)?.check ?? null;
}

/**
 * Whether a length is one the owner went on at already: outside the window on the same side as the accepted one, and
 * at most ACCEPTED_FURTHER further out. Nearer to the window is always covered. In the window nothing is asked, so
 * nothing is covered. Whole milliseconds, as the check's own totals are.
 */
export function coveredBy(accepted: Pick<RuntimeCheck, 'totalSec' | 'window'> | null, now: Pick<RuntimeCheck, 'totalSec' | 'window'>): boolean {
  if (!accepted) return false;
  const side = sideOf(now);
  if (side === 0 || side !== sideOf(accepted)) return false;
  const furtherMs = side * (ms(now.totalSec) - ms(accepted.totalSec));
  return furtherMs <= Math.max(ms(ACCEPTED_FURTHER.sec), Math.round(ms(accepted.totalSec) * ACCEPTED_FURTHER.share));
}

/**
 * Why a check outside the window goes on without asking (null: it asks, or acts, as the tables say): the owner already
 * went on at that length for this running order. Such a check is recorded with its real numbers as ESCALATE and starts
 * no cut, no drop and no story more.
 */
export function alreadyAccepted(
  snap: Parameters<typeof acceptedLength>[0],
  view: Parameters<typeof acceptedLength>[1],
  now: Pick<RuntimeCheck, 'totalSec' | 'window'>,
): string | null {
  const accepted = acceptedLength(snap, view);
  if (!accepted || !coveredBy(accepted, now)) return null;
  return `the owner already went on at ${(accepted.totalSec / 60).toFixed(1).replace(/\.0$/, '')} min`;
}

/** What a TIGHTEN check asks of its story. */
export interface TightenTarget {
  /** The length to cut the story's script to (whole seconds): never less than the format's story minimum. */
  sec: number;
  /** The format's story minimum (seconds): stories.minutesEach.min × 60. */
  floorSec: number;
  /**
   * True when the cut the window needs is below the story minimum: `sec` is the minimum, and a story cut to it
   * leaves the episode above its window. estimateAction and measuredAction never give TIGHTEN then (they escalate),
   * so this is false for a check they computed with the same format; it can be true for a check computed under
   * another story minimum, which the Director must not act on.
   */
  floorHit: boolean;
}

/**
 * The length to cut a TIGHTEN check's story to, for reviseScript's "cut to N s": its share less the excess over the
 * window's max, in whole seconds rounded down. A measured share includes the member variant's fades, which the
 * script does not; they are taken off. The arithmetic is in whole milliseconds, as the check's own totals are, so a
 * need of exactly 240.000 s is 240 s. It never asks for less than the format's story minimum (minutesEach.min × 60:
 * 240 s for Say What?), the shortest story the format describes. (A story is rejected for its runtime only below
 * 0.9 × that, 216 s, §3.6; the cut keeps clear of it.) When the excess is more than the story can lose, the answer
 * is the minimum with `floorHit` true.
 */
export function tightenToSec(check: RuntimeCheck, format: Pick<ChannelFormat, 'key' | 'stories'>): TightenTarget {
  if (check.action !== 'TIGHTEN' || !check.target) throw new Error(`Only a TIGHTEN check names a story to cut, not ${check.action}`);
  const story = check.stories.find((s) => s.key === check.target);
  if (!story) throw new Error(`The check does not list ${check.target}`);
  return tightenTarget(check.stage, ms(story.sec), ms(check.totalSec), ms(check.window.maxSec), format);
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

/** Which side of its window a length is on: 1 over it, -1 under it, 0 inside (its edges included). */
function sideOf(c: Pick<RuntimeCheck, 'totalSec' | 'window'>): -1 | 0 | 1 {
  if (ms(c.totalSec) > ms(c.window.maxSec)) return 1;
  return ms(c.totalSec) < ms(c.window.minSec) ? -1 : 0;
}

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

/** Below the window: promote the standby or add a story while under the story limit; escalate at it. */
function short(ctx: RuntimeContext, stories: readonly RuntimeStory[]): [RuntimeAction, string | null] {
  if (stories.length >= storyLimit(ctx)) return ['ESCALATE', null];
  return ctx.standby ? ['PROMOTE_STANDBY', ctx.standby] : ['ADD_STORY', null];
}

/**
 * Above the window, among the stories that may be cut (not `fixed`): drop the weakest of more stories than were
 * pitched; tighten the longest otherwise. When that one cannot lose the excess above the story minimum, no shorter one
 * can; when every story is fixed, none can be cut, so the check escalates. KI-968: a finished story was dropped with
 * its render when it was the weakest of one story more than pitched.
 */
function long(stage: RuntimeCheckStage, ctx: RuntimeContext, stories: readonly RuntimeStory[], t: Totals): [RuntimeAction, string | null] {
  const open = stories.filter((s) => !s.fixed);
  if (!open.length) return ['ESCALATE', null];
  if (stories.length > ctx.pitchedStories) return ['DROP', weakestStory(open).key];
  const longest = longestStory(open);
  return tightenTarget(stage, ms(longest.sec), t.totalMs, t.maxMs, ctx.settings.format).floorHit ? ['ESCALATE', null] : ['TIGHTEN', longest.key];
}

/** tightenToSec in whole milliseconds: the story's script length (its share less the fades) less the excess over max. */
function tightenTarget(stage: RuntimeCheckStage, storyMs: number, totalMs: number, maxMs: number, format: Pick<ChannelFormat, 'key' | 'stories'>): TightenTarget {
  if (!format.stories) throw new Error(`The ${format.key} format tells one story: only an anthology has a runtime check`);
  const floorMs = ms(format.stories.minutesEach.min * 60);
  const fadesMs = stage === 'ESTIMATE' ? 0 : 2 * TRANSITION_MS;
  const wanted = Math.floor((storyMs - fadesMs - (totalMs - maxMs)) / 1000);
  const floorHit = wanted * 1000 < floorMs;
  return { sec: floorHit ? Math.ceil(floorMs / 1000) : wanted, floorSec: floorMs / 1000, floorHit };
}

/** RuntimeContext.pitchedStories, checked: it is read from event JSON. */
function pitched(ctx: Pick<RuntimeContext, 'pitchedStories'>): number {
  const n: unknown = ctx.pitchedStories;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
    throw new RangeError(`pitchedStories is the number of stories the episode was pitched for, a positive integer, not ${typeof n === 'string' || (typeof n === 'object' && n !== null) ? JSON.stringify(n) : String(n)}`);
  }
  return n;
}

/** EPISODE_LOOPS.runtimeAdjustments: with the adjustments used up, a check that would make one escalates instead. */
function bounded(ctx: Pick<RuntimeContext, 'adjustmentsUsed'>, action: RuntimeAction, target: string | null): { action: RuntimeAction; target: string | null } {
  if (isRuntimeAdjustment(action) && ctx.adjustmentsUsed >= EPISODE_LOOPS.runtimeAdjustments) return { action: 'ESCALATE', target: null };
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
