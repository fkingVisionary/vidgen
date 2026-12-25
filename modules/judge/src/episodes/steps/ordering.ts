import { EPISODE_LOOPS, JudgeFix, PILOT_MIN_STORIES, type EpisodeHoldChoice, type RunningOrder, type RuntimeCheck } from '@docengine/core';
import type { Judgement, Prisma } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { GateArtifact } from '../../artifacts.ts';
import { JudgeUnavailableError } from '../../judge.ts';
import { frameCapUsd } from '../budget.ts';
import { DIRECTOR_ACTOR, lockEpisode, type Applied, type CandidateSnap, type Decision, type DirectorCtx, type EpisodeSnapshot, type HoldSpec } from '../director-ctx.ts';
import { episodeArtifact, type EpisodeArtifactResult, type EpisodeDigestStory } from '../episode-artifact.ts';
import {
  EPISODE_ORDER_OVERRIDDEN,
  EPISODE_ORDER_SENT_BACK,
  candidatesByKey,
  forbiddenPairsOf,
  loadProductionView,
  memberOf,
  narratedOrLater,
  openMembers,
  orderIdentity,
  orderKeys,
  orderStoryOf,
  ordersSentBack,
  orderTells,
  promoteStandby,
  recordedCheck,
  releaseStory,
  scripted,
  standbyOf,
  writeOrderVersion,
  type ProductionView,
} from '../production-facts.ts';
import { adjacencyPenalties, ORDER_PROBLEM_AT, proposeRunningOrder, validateOrderProposal, type AdjacentPair, type OrderProposalResult, type OrderStory } from '../running-order.ts';
import { alreadyAccepted, estimateAction, runtimeAdjustmentsUsed, runtimeCheckKey, type RuntimeStory } from '../runtime.ts';
import { applyCommissioning, decideCommissioning, liveStories, type CommissionAction, type ReconcileAction } from './commissioning.ts';
import { cannotStartHold, channelRefusal, resumedFor } from './common.ts';
import { alreadyMade, madeNow } from './made.ts';
import { applyRuntime, applyTighten, notCut, notCutClause, pendingTighten, TIGHTEN_FROM, type RuntimeActionStep, type TightenStep } from './runtime-actions.ts';
import { watched } from './waiting.ts';

/**
 * ORDERING (docs/design/ANTHOLOGY_EPISODES.md §5.1–§5.5). Every story the episode tells has an approved script, held
 * there (memberHold): no narration money is spent until the running order passes. The Director:
 *
 *   1. reconciles the stories' facts, and releases a standby whose commission or research failed;
 *   2. goes back for a story when a slot is open (COMMISSIONING; or, once stories are narrated, commissions it here:
 *      SCRIPTING's step waits for every story at its approved script, which a narrated story is past: KI-281);
 *   3. waits for every story's approved script (a tightened one is being revised);
 *   4. writes the running order (proposeRunningOrder over the stories, with the pairs a send-back keeps apart) as
 *      version N+1 and supersedes version N, in one transaction (stories rendered under N stay RENDERED: rule (b));
 *   5. checks the estimated runtime (ESTIMATE, keyed by runtimeCheckKey over the script ids) and carries out its
 *      action: a standby (skipped when the budget does not cover it, Q2), the standby promoted, a story added (held
 *      `budget` when it does not fit), the weakest dropped, the longest story that may be cut tightened (never one
 *      storyboarded or rendered, nor one tightened once in the order: notCut), or the owner asked (`runtime`), unless
 *      they already went on at that length for this order (alreadyAccepted, KI-979);
 *   6. pre-checks the order by code (§5.4, Q1): a pair of similar stories side by side that another order avoids is
 *      sent back by code (a round); one no order avoids is stated to the Judge as a fact (no round);
 *   7. asks the Judge (EPISODE, on the frame project, the frame's cap), once per artifact (episode-artifact.ts): PASS
 *      → NARRATING; SEND_BACK → a new order (the Judge's proposal, validated) or the story it names dropped, up to
 *      EPISODE_LOOPS.episodeSendBacks rounds; then, or on ESCALATE, the owner (`order`): go on with the order
 *      (EPISODE_ORDER_OVERRIDDEN, then NARRATING) or replace a story. A story already made is never dropped by the
 *      Judge, and at L0 none is (KI-968): its new order is taken where it gave one, else the owner is asked.
 */

export type OrderingAction =
  | ReconcileAction
  | { kind: 'DELEGATE'; action: CommissionAction }
  | ReleaseStandbyStep
  | { kind: 'WRITE_ORDER'; from: number; order: RunningOrder; search: string | null; reason: string; forbiddenPairs: [string, string][]; sentBack: SentBackWrite | null }
  | RuntimeActionStep
  | TightenStep
  | { kind: 'JUDGE'; artifact: GateArtifact }
  | { kind: 'DROP_FOR_JUDGE'; judgementId: string; candidateKey: string; reason: string }
  | { kind: 'OVERRIDE'; orderVersion: number; resumeId: string; judgementId: string | null; why: string };

/** The standby taken out of the episode (`ledger`: with its `order:` ledger row, as a standby released at the measured check). */
export type ReleaseStandbyStep = { kind: 'RELEASE_STANDBY'; candidateId: string; candidateKey: string; to: 'RESERVE' | 'REJECTED'; why: string; ledger: boolean };

/** A send-back recorded with the order it writes (EPISODE_ORDER_SENT_BACK). */
export interface SentBackWrite {
  by: 'code' | 'judge';
  judgementId: string | null;
  forbiddenPairs: [string, string][];
  proposal: string | null;
  reason: string;
  /** The order the Judge sent back (orderIdentity; null: a send-back by code). */
  judgedOrder: string[] | null;
}

/** What the step reads beyond the snapshot. */
export interface OrderingExtra {
  view: ProductionView;
  /** What each story shows the Judge (its script's blocks, its claims, its central question), by candidate key. */
  content: Map<string, StoryContent>;
  /** The order's EPISODE artifact, when it is ready to be judged (null: not yet). */
  artifact: EpisodeArtifactResult | null;
  /** Its judgement, when one is recorded (the newest). */
  judgement: Judgement | null;
}

/** One story's part of the digest that is read from its project. */
export interface StoryContent {
  centralQuestion: string | null;
  opening: string[];
  closing: string[];
  claims: { statement: string; verdict: string }[];
}

const minutes = (s: number) => `${(s / 60).toFixed(1).replace(/\.0$/, '')} min`;

// ── Pure readings ────────────────────────────────────────────────────────────

/** The newest resume that resets the order's rounds: the owner answered an `order` hold the rounds or the Judge set. */
function roundsResetAt(snap: Pick<EpisodeSnapshot, 'resumes'>): Date | null {
  return snap.resumes.filter((r) => r.kind === 'order' && (r.code === 'rounds-exhausted' || r.code === 'judge-escalated' || r.code === 'no-other-order')).at(-1)?.createdAt ?? null;
}

/** The send-backs of the order counted against EPISODE_LOOPS.episodeSendBacks (since the owner last reset them). */
export function roundsUsed(snap: Pick<EpisodeSnapshot, 'resumes'>, view: Pick<ProductionView, 'sentBacks'>): number {
  const since = roundsResetAt(snap);
  return view.sentBacks.filter((s) => !since || s.createdAt > since).length;
}

/** The pre-check of an order (§5.4, Q1): clean; a problem another order avoids (a code send-back); or one no order avoids (stated). */
export type OrderPrecheck = { kind: 'clean' } | { kind: 'avoidable'; order: RunningOrder; search: string; pairs: [string, string][]; problems: string[] } | { kind: 'unavoidable'; problems: string[] };

/**
 * The §5.4 pre-check of the order `ordered` (its stories in playback order): two similar stories side by side (a
 * pair at ORDER_PROBLEM_AT or more), or a pair to keep apart that is adjacent. When proposing again with every such
 * pair kept apart gives an order with no problem, the problem is avoidable: code sends the order back (Q1). When no
 * order the opener and closer rules allow avoids it, it is stated to the Judge as a fact, and no round is counted.
 */
export function precheckOrder(ordered: readonly OrderStory[], format: NonNullable<EpisodeSnapshot['episode']['settings']>['format'], o: { orderVersion: number; forbiddenPairs: readonly (readonly [string, string])[] }): OrderPrecheck {
  const pairs = adjacencyPenalties(ordered);
  const forbidden = new Set(o.forbiddenPairs.map(([a, b]) => [a, b].sort().join('|')));
  const bad = pairs.filter((p) => p.penalty >= ORDER_PROBLEM_AT || forbidden.has([p.from, p.to].sort().join('|')));
  if (!bad.length) return { kind: 'clean' };
  const label = (k: string) => `S${ordered.findIndex((s) => s.candidateKey === k) + 1} (${k})`;
  const describe = (p: AdjacentPair) => (p.penalty >= ORDER_PROBLEM_AT ? `${label(p.from)} and ${label(p.to)} are two similar stories side by side (+${p.penalty}: ${p.reasons.join(', ')})` : `${label(p.from)} and ${label(p.to)} were to be kept apart`);
  const keepApart: [string, string][] = [...o.forbiddenPairs.map(([a, b]) => [a, b] as [string, string]), ...bad.map((p) => [p.from, p.to] as [string, string])];
  const again = proposeRunningOrder(ordered, format, { orderVersion: o.orderVersion + 1, forbiddenPairs: keepApart });
  if (!again.order.orderProblems.length) return { kind: 'avoidable', order: again.order, search: again.search, pairs: bad.map((p) => [p.from, p.to]), problems: bad.map(describe) };
  return { kind: 'unavoidable', problems: bad.map((p) => `${describe(p)}; no order the opener and closer rules allow keeps them apart`) };
}

/** The ESTIMATE check's key and its check as it would be computed now (the stories' scripts, the standby, the adjustments made). */
function estimateOf(snap: EpisodeSnapshot, view: ProductionView, live: readonly CandidateSnap[]): { key: string; check: RuntimeCheck } | { missing: string } {
  const settings = snap.episode.settings!;
  const ids: string[] = [];
  const stories: RuntimeStory[] = [];
  for (const c of live) {
    const fact = view.stories.get(c.key);
    const m = memberOf(snap, c);
    const sec = fact?.script?.estimatedSec ?? m?.script?.estimatedSec ?? null;
    if (!fact?.script || sec === null) return { missing: c.key };
    ids.push(fact.script.id);
    // A story storyboarded or rendered before the episode came back, or tightened once in this order, is not cut.
    stories.push({ key: c.key, sec, commissionScore: c.commissionScore ?? 0, fixed: !!notCut(snap, view, c) });
  }
  const key = runtimeCheckKey('ESTIMATE', snap.episode.orderVersion, ids);
  const recorded = recordedCheck(view, key);
  if (recorded) return { key, check: recorded.check };
  const ctx = { settings, pitchedStories: snap.episode.pitchedStories, orderVersion: snap.episode.orderVersion, adjustmentsUsed: runtimeAdjustmentsUsed(view.checks.map((c) => ({ key: c.key, action: c.check.action })), key), standby: standbyOf(snap)?.key ?? null };
  return { key, check: estimateAction(ctx, stories) };
}

/** The order in force's stories, in playback order (null: a story of it is not live or has no approved script). */
export function orderedStories(snap: EpisodeSnapshot, view: ProductionView): OrderStory[] | null {
  const out: OrderStory[] = [];
  for (const key of orderKeys(snap, view)) {
    const c = snap.candidates.find((x) => x.key === key);
    const s = c ? orderStoryOf(snap, view, c) : null;
    if (!s) return null;
    out.push(s);
  }
  return out;
}

/** A standby that cannot serve any more: its commission rejected it or put it in reserve, or its research failed on its evidence. */
export function standbyOut(snap: EpisodeSnapshot): { c: CandidateSnap; to: 'RESERVE' | 'REJECTED'; why: string } | null {
  const c = standbyOf(snap);
  const m = c ? memberOf(snap, c) : null;
  if (!c || !m) return null;
  const newest = m.commissions.filter((x) => !x.record.rerun && x.record.outcome !== null).at(-1);
  if (newest?.record.outcome === 'REJECTED' || newest?.record.outcome === 'RESERVE') return { c, to: newest.record.outcome, why: `standby ${c.key}'s commission came back ${newest.record.outcome.toLowerCase()}: ${newest.record.reason.slice(0, 300)}` };
  if (m.status === 'FAILED' && m.failedFromStatus === 'RESEARCHING' && m.lastResearchJob?.status === 'FAILED') return { c, to: 'REJECTED', why: `standby ${c.key}'s research failed: ${(m.lastResearchJob.error ?? 'unknown error').slice(0, 300)}` };
  return null;
}

/** Whether the story with a candidate key is already made (steps/made.ts). */
const madeKey = (snap: EpisodeSnapshot, key: string): boolean => {
  const c = snap.candidates.find((x) => x.key === key);
  return !!c && alreadyMade(snap, c);
};

/**
 * The choices of an order the owner is asked about: go on with it, or replace one of its stories. KI-968: never one
 * already made, whose replacement would throw its render away in one tap (EpisodeService.resume refuses it as well).
 */
function orderChoices(snap: EpisodeSnapshot, view: ProductionView): EpisodeHoldChoice[] {
  const keys = orderKeys(snap, view).filter((k) => k !== '?' && !madeKey(snap, k));
  return [{ action: 'PROCEED', label: `Go on with running order v${snap.episode.orderVersion}` }, ...keys.slice(0, 12).map((k) => ({ action: 'REPLACE' as const, label: `Replace ${k}`, candidateKey: k }))];
}

/** What the owner is asked with those choices, as the last sentence of an order hold's message. */
const orderAsk = (choices: readonly EpisodeHoldChoice[]): string =>
  choices.some((c) => c.action === 'REPLACE')
    ? 'Go on with this order, or replace a story'
    : 'Go on with this order: every story in it is already made';

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const count = (n: number) => NUMBER_WORDS[n] ?? String(n);
const clause = (text: string, n: number) => text.trim().replace(/[.\s]+$/, '').slice(0, n);

/**
 * The owner's hold when the Judge sent the order back and code has no other order the rules allow (KI-280): why, in
 * plain words (every story of one subject, or the similar pairs no allowed order keeps apart), what the Judge said,
 * its own order and why the rules refused it, and the choices of an order hold: go on with this order, or replace a
 * story. Asked at once: the Judge is not asked about the same order again.
 */
export function noOtherOrderHold(snap: EpisodeSnapshot, view: ProductionView, ordered: readonly OrderStory[], j: Pick<Judgement, 'summary'>, result: Pick<OrderProposalResult, 'outcome' | 'proposed' | 'problems'>, key: string, used: number): HoldSpec {
  const v = snap.episode.orderVersion;
  const subjects = [...new Set(ordered.map((s) => s.subject))];
  const pairs = adjacencyPenalties(ordered).filter((p) => p.penalty >= ORDER_PROBLEM_AT);
  const why =
    subjects.length === 1 && ordered.length > 1
      ? `All ${count(ordered.length)} stories are about ${subjects[0]}, so two of them must sit side by side; the Judge would prefer they did not`
      : pairs.length
        ? `${pairs.map((p) => `${p.from} and ${p.to} are alike (${p.reasons.join(', ')})`).join('; ')}, and no order the opener and closer rules allow keeps them apart; the Judge would prefer they were not side by side`
        : `The opener and closer rules allow no other order of these ${count(ordered.length)} stories, and the Judge would prefer another`;
  const own = result.proposed.length
    ? result.outcome === 'ACCEPTED'
      ? ` Its own order (${result.proposed.join(', ')}) is this one.`
      : ` Its own order (${result.proposed.join(', ')}) was refused: ${clause(result.problems.join('; '), 400)}.`
    : ' It proposed no other order.';
  const choices = orderChoices(snap, view);
  return {
    kind: 'order',
    code: 'no-other-order',
    key,
    message: `${why} (it sent running order v${v} back: ${clause(j.summary, 300)}).${own} ${orderAsk(choices)}`,
    choices,
    numbers: { roundsUsed: used, rounds: EPISODE_LOOPS.episodeSendBacks },
  };
}

/** The Judge is not wired: nothing is judged (a deployment wires it). */
const judgeMissingHold = (): HoldSpec => ({ kind: 'config', code: 'config', key: 'director-judge-missing', message: 'The Director cannot judge the running order: it has no Judge wired. Restart the service with the episode wiring', choices: [{ action: 'CONTINUE', label: 'Go on: it is wired now' }] });

/** A fix that gives a new order. */
const isOrderFix = (f: JudgeFix): boolean => f.target?.trim().toLowerCase() === 'order';

/** The fixes of a judgement as stored. */
function fixesOf(j: Pick<Judgement, 'fixes'>): JudgeFix[] {
  const parsed = JudgeFix.array().safeParse(j.fixes);
  return parsed.success ? parsed.data : [];
}

/**
 * The story a Judge's fix drops (`story:S2`, or `story:K4`), as a candidate key of the order in force (null: none);
 * with `stays`, the first it names that does not stay in the episode whatever the Judge says.
 */
export function droppedBy(
  fixes: readonly JudgeFix[],
  keys: readonly string[],
  stays: (key: string) => boolean = () => false,
): string | null {
  for (const f of fixes) {
    const m = /^story\s*:\s*([SK])(\d+)$/i.exec(f.target?.trim() ?? '');
    if (!m) continue;
    const key = m[1]!.toUpperCase() === 'S' ? keys[Number(m[2]) - 1] : `K${m[2]}`;
    if (key && keys.includes(key) && !stays(key)) return key;
  }
  return null;
}

/**
 * The owner's hold when the Judge asked to drop a story that stays (KI-968): one already made, or any story at L0,
 * where the owner decides every one of them. It gave no new order, so there is nothing else to try: the owner goes on
 * with the order, or replaces a story themselves.
 */
function dropRefusedHold(
  snap: EpisodeSnapshot,
  view: ProductionView,
  drop: string,
  j: Pick<Judgement, 'summary'>,
  key: string,
  used: number,
): HoldSpec {
  const choices = orderChoices(snap, view);
  const title = snap.candidates.find((c) => c.key === drop)?.title ?? drop;
  const why = madeKey(snap, drop)
    ? 'It is already made, so it stays'
    : 'On this channel only its owner takes a story out, so it stays';
  const asked = `The Judge asked to drop ${drop} "${title}" from running order v${snap.episode.orderVersion}. ${why}`;
  return {
    kind: 'order',
    code: 'judge-escalated',
    key,
    message: `${asked}. What it said: ${clause(j.summary, 600)}. ${orderAsk(choices)}`,
    choices,
    numbers: { roundsUsed: used, rounds: EPISODE_LOOPS.episodeSendBacks },
  };
}

// ── The decision ─────────────────────────────────────────────────────────────

/**
 * What the step decides once the stories are in and scripted (steps 4–7), on the order in force. Exported for the
 * tests; the handler's decide runs steps 1–3 first.
 */
export function decideOrder(snap: EpisodeSnapshot, x: OrderingExtra, live: readonly CandidateSnap[]): Decision<OrderingAction> {
  const { view } = x;
  const settings = snap.episode.settings!;
  const v = snap.episode.orderVersion;
  const forbidden = forbiddenPairsOf(view);
  const used = roundsUsed(snap, view);
  // KI-280: an order the Judge sent back is never written again, nor shown to the Judge again.
  const sentBack = ordersSentBack(view);
  const identityOf = (order: RunningOrder) => orderIdentity(order.segments.flatMap((s) => (s.candidateKey ? [s.candidateKey] : [])), view);

  // 4. The running order: written when there is none, or when the stories it tells are not the episode's.
  const keys = live.map((c) => c.key);
  if (v === 0 || !orderTells(snap, view, keys)) {
    const stories = live.map((c) => orderStoryOf(snap, view, c));
    if (stories.some((s) => !s)) return { kind: 'wait', why: 'a story has no runtime estimate on its approved script yet' };
    const proposal = proposeRunningOrder(stories as OrderStory[], settings.format, { orderVersion: v + 1, forbiddenPairs: forbidden });
    const reason = v === 0 ? `the first running order of the ${live.length} stories` : `the stories changed (${keys.join(', ')})`;
    return { kind: 'act', action: { kind: 'WRITE_ORDER', from: v, order: proposal.order, search: proposal.search, reason, forbiddenPairs: forbidden, sentBack: null }, why: `write running order v${v + 1}: ${reason}` };
  }
  const ordered = orderedStories(snap, view);
  if (!ordered) return { kind: 'wait', why: `a story of running order v${v} has no runtime estimate yet` };

  // 5. The estimated runtime.
  const estimate = estimateOf(snap, view, live);
  if ('missing' in estimate) return { kind: 'wait', why: `${estimate.missing} has no runtime estimate on its approved script yet` };
  const recorded = recordedCheck(view, estimate.key);
  const accepted = alreadyAccepted(snap, view, estimate.check);
  if (!recorded) {
    if (accepted) {
      return { kind: 'act', action: { kind: 'RUNTIME', key: estimate.key, check: { ...estimate.check, action: 'ESCALATE', target: null }, note: accepted }, why: `the estimated runtime is ${minutes(estimate.check.totalSec)}: ${accepted}` };
    }
    const addKey = `budget:runtime-add:${estimate.key}`;
    if (estimate.check.action === 'ADD_STORY' && resumedFor(snap, addKey, 'PROCEED')) {
      return { kind: 'act', action: { kind: 'RUNTIME', key: estimate.key, check: { ...estimate.check, action: 'ESCALATE', target: null }, wanted: 'ADD_STORY' }, why: 'the owner chose to go on without a story more' };
    }
    if (estimate.check.action !== 'IN_WINDOW' && estimate.check.action !== 'ESCALATE' && 'unreadable' in snap.budget) return { kind: 'wait', why: "the episode's budget cannot be read" };
    const refused = estimate.check.action === 'STANDBY' || estimate.check.action === 'ADD_STORY' ? channelRefusal(snap) : null;
    if (refused) return { kind: 'hold', hold: cannotStartHold(refused, estimate.check.action === 'STANDBY' ? "the episode's standby story" : 'a story more for the runtime') };
    return { kind: 'act', action: { kind: 'RUNTIME', key: estimate.key, check: estimate.check }, why: `the estimated runtime is ${minutes(estimate.check.totalSec)}: ${estimate.check.action}${estimate.check.target ? ` ${estimate.check.target}` : ''}` };
  }
  const check = recorded.check;
  if (!recorded.wanted) {
    if (check.action === 'TIGHTEN') {
      const t = pendingTighten(snap, view, [estimate.key], TIGHTEN_FROM, settings.format);
      if (t) return { kind: 'act', action: t, why: `${t.candidateKey}'s script is cut to ${t.sec} s for the runtime` };
      return { kind: 'wait', why: `${check.target}'s script is being tightened for the runtime` };
    }
    if (check.action === 'ESCALATE') {
      const key = `runtime:${estimate.key}`;
      if (!accepted && !resumedFor(snap, key, 'PROCEED')) {
        const over = check.totalSec > check.window.maxSec;
        return {
          kind: 'hold',
          hold: {
            kind: 'runtime',
            code: 'runtime-window',
            key,
            message: `The stories' scripts are estimated at ${minutes(check.totalSec)}, ${over ? 'over' : 'under'} the episode's ${minutes(check.window.minSec)}–${minutes(check.window.maxSec)}, and the Director cannot ${over ? 'cut' : 'add'} more on its own${runtimeAdjustmentsUsed(view.checks.map((c) => ({ key: c.key, action: c.check.action })), estimate.key) >= EPISODE_LOOPS.runtimeAdjustments ? ` (its ${EPISODE_LOOPS.runtimeAdjustments} runtime adjustments are used)` : over && notCutClause(snap, view, live) ? ` (${notCutClause(snap, view, live)})` : ''}`,
            choices: [{ action: 'PROCEED', label: `Go on at ${minutes(check.totalSec)}` }, { action: 'CONTINUE', label: "I changed a story's script: check again" }],
            numbers: { totalSec: check.totalSec, minSec: check.window.minSec, maxSec: check.window.maxSec },
          },
        };
      }
    }
  }

  // 6. The code pre-check (§5.4, Q1).
  const pre = precheckOrder(ordered, settings.format, { orderVersion: v, forbiddenPairs: forbidden });
  if (pre.kind === 'avoidable') {
    // The owner's "go on" first: answering the hold also resets the rounds, which must not send the order back again.
    const key = `order-rounds:v${v}`;
    const resumed = resumedFor(snap, key, 'PROCEED');
    if (resumed) return { kind: 'act', action: { kind: 'OVERRIDE', orderVersion: v, resumeId: resumed.id, judgementId: null, why: 'the owner went on with the order code would have sent back' }, why: 'the owner went on with the running order' };
    if (sentBack.has(identityOf(pre.order).join('>'))) {
      const choices = orderChoices(snap, view);
      return { kind: 'hold', hold: { kind: 'order', code: 'no-other-order', key, message: `Running order v${v} has ${pre.problems.join('; ')}, and the order that keeps them apart is one the Judge already sent back: it is not shown to the Judge again. ${orderAsk(choices)}`, choices, numbers: { roundsUsed: used, rounds: EPISODE_LOOPS.episodeSendBacks } } };
    }
    if (used < EPISODE_LOOPS.episodeSendBacks) {
      const reason = `code sent running order v${v} back (§5.4): ${pre.problems.join('; ')}`;
      return { kind: 'act', action: { kind: 'WRITE_ORDER', from: v, order: pre.order, search: pre.search, reason, forbiddenPairs: [...forbidden, ...pre.pairs], sentBack: { by: 'code', judgementId: null, forbiddenPairs: pre.pairs, proposal: null, reason: pre.problems.join('; '), judgedOrder: null } }, why: reason };
    }
    return { kind: 'hold', hold: { kind: 'order', code: 'rounds-exhausted', key, message: `Running order v${v} has ${pre.problems.join('; ')}, and its ${EPISODE_LOOPS.episodeSendBacks} send-backs are used`, choices: orderChoices(snap, view), numbers: { roundsUsed: used, rounds: EPISODE_LOOPS.episodeSendBacks } } };
  }

  // 7. The Judge.
  const a = x.artifact;
  if (!a) return { kind: 'wait', why: 'the running order is not ready to be judged' };
  if (!a.ok) {
    const key = `order-digest:v${v}`;
    const resumed = resumedFor(snap, key, 'PROCEED');
    if (resumed) return { kind: 'act', action: { kind: 'OVERRIDE', orderVersion: v, resumeId: resumed.id, judgementId: null, why: 'the owner went on without the Judge (the digest was too large)' }, why: 'the owner went on with the running order' };
    return { kind: 'hold', hold: { kind: 'order', code: 'cannot-start', key, message: `Running order v${v} cannot be shown to the Judge: ${a.why}`, choices: [{ action: 'PROCEED', label: `Go on with running order v${v} without the Judge` }, { action: 'CONTINUE', label: "I shortened the episode's texts: try again" }], numbers: { chars: a.chars } } };
  }
  const j = x.judgement;
  if ((!j || j.artifactId !== a.artifact.id) && sentBack.has(orderIdentity(orderKeys(snap, view), view).join('>'))) {
    // The order in force tells its stories as an order the Judge already sent back: not asked again (KI-280).
    const key = `order-judged:v${v}`;
    const resumed = resumedFor(snap, key, 'PROCEED');
    if (resumed) return { kind: 'act', action: { kind: 'OVERRIDE', orderVersion: v, resumeId: resumed.id, judgementId: null, why: 'the owner went on with an order the Judge had sent back' }, why: 'the owner went on with the running order' };
    const choices = orderChoices(snap, view);
    return { kind: 'hold', hold: { kind: 'order', code: 'no-other-order', key, message: `Running order v${v} tells the stories in an order the Judge already sent back, so it is not shown to the Judge again. ${orderAsk(choices)}`, choices } };
  }
  if (!j || j.artifactId !== a.artifact.id) {
    const refused = channelRefusal(snap);
    if (refused) return { kind: 'hold', hold: cannotStartHold(refused, 'the Judge on the running order') };
    return { kind: 'act', action: { kind: 'JUDGE', artifact: a.artifact }, why: `ask the Judge about running order v${v}` };
  }
  if (j.verdict === 'PASS') return { kind: 'status', to: 'NARRATING', reason: `The Judge passed running order v${v}${j.score !== null ? ` (${j.score.toFixed(1)}/10)` : ''}: the ${live.length} stories are narrated now` };
  const holdKey = j.verdict === 'SEND_BACK' ? `order-rounds:${j.id}` : `order-judge:${j.id}`;
  const resumed = resumedFor(snap, holdKey, 'PROCEED');
  if (resumed) return { kind: 'act', action: { kind: 'OVERRIDE', orderVersion: v, resumeId: resumed.id, judgementId: j.id, why: `the owner went on with running order v${v} the Judge ${j.verdict === 'SEND_BACK' ? 'sent back' : 'escalated'}` }, why: 'the owner went on with the running order' };
  if (j.verdict === 'SEND_BACK' && used < EPISODE_LOOPS.episodeSendBacks) {
    const fixes = fixesOf(j);
    // KI-968: the Judge drops no story already made (its narration and render are paid for), and none at L0, where the
    // owner decides every story. Its new order is taken where it gave one; else its owner is asked, once.
    const keys = orderKeys(snap, view);
    const drop = droppedBy(fixes, keys, (k) => view.level === 'L0' || madeKey(snap, k));
    const refused = drop ? null : droppedBy(fixes, keys);
    if (refused && !fixes.some(isOrderFix)) {
      return { kind: 'hold', hold: dropRefusedHold(snap, view, refused, j, holdKey, used) };
    }
    if (drop) return { kind: 'act', action: { kind: 'DROP_FOR_JUDGE', judgementId: j.id, candidateKey: drop, reason: j.summary }, why: `the Judge sent running order v${v} back: drop ${drop}, a story the owner approved at Gate 1` };
    const proposal = (fixes.filter(isOrderFix).map((f) => f.instruction).join('\n') || fixes.map((f) => f.instruction).join('\n')).slice(0, 4000);
    const result = validateOrderProposal(proposal, ordered, settings.format, { orderVersion: v + 1, forbiddenPairs: forbidden });
    const judged = orderIdentity(orderKeys(snap, view), view);
    const next = identityOf(result.order);
    // KI-280: the order code would write is the one the Judge just sent back (or another it sent back): no other
    // order the rules allow, so the owner is asked at once, and the Judge is not asked about the same order again.
    if (next.join('>') === judged.join('>') || sentBack.has(next.join('>'))) return { kind: 'hold', hold: noOtherOrderHold(snap, view, ordered, j, result, holdKey, used) };
    const reason = `the Judge sent running order v${v} back: ${j.summary.slice(0, 300)}${result.outcome === 'ACCEPTED' ? ' (its order taken)' : result.proposed.length ? ` (its order did not keep the rules: ${result.problems.join('; ').slice(0, 300)}; code's order with it as the tiebreak)` : ' (no order proposed: code proposes again)'}`;
    return { kind: 'act', action: { kind: 'WRITE_ORDER', from: v, order: result.order, search: result.search, reason, forbiddenPairs: forbidden, sentBack: { by: 'judge', judgementId: j.id, forbiddenPairs: [], proposal: proposal || null, reason: j.summary.slice(0, 1000), judgedOrder: judged } }, why: reason };
  }
  const refusedForBudget = j.precheck && (Array.isArray(j.risks) ? j.risks : []).some((r) => !!r && typeof r === 'object' && (r as { flag?: unknown }).flag === 'COST_OVERRUN');
  const why = j.verdict === 'SEND_BACK' ? `The Judge sent running order v${v} back again and its ${EPISODE_LOOPS.episodeSendBacks} send-backs are used` : refusedForBudget ? `The frame's reserve cannot pay for the Judge's look at running order v${v}, so it was not judged` : `The Judge did not decide running order v${v}`;
  return {
    kind: 'hold',
    hold: { kind: 'order', code: j.verdict === 'SEND_BACK' ? 'rounds-exhausted' : 'judge-escalated', key: holdKey, message: `${why}: ${j.summary.slice(0, 600)}`, choices: orderChoices(snap, view), numbers: { roundsUsed: used, rounds: EPISODE_LOOPS.episodeSendBacks, ...(j.score !== null ? { score: j.score } : {}) } },
  };
}

export function decideOrdering(snap: EpisodeSnapshot, x: OrderingExtra): Decision<OrderingAction> {
  if (!snap.episode.settings) return { kind: 'hold', hold: { kind: 'config', code: 'config', key: 'settings-unreadable', message: "The episode's settings cannot be read, so its running order and runtime cannot be worked out", choices: [{ action: 'CONTINUE', label: 'Go on: the settings are repaired' }] } };
  // 1. The facts, and a standby that cannot serve any more.
  const commissioning = decideCommissioning(snap);
  if (commissioning.kind === 'act' && commissioning.action.kind === 'RECONCILE') return { kind: 'act', action: commissioning.action, why: commissioning.why };
  const out = standbyOut(snap);
  if (out) return { kind: 'act', action: { kind: 'RELEASE_STANDBY', candidateId: out.c.id, candidateKey: out.c.key, to: out.to, why: out.why, ledger: false }, why: out.why };

  // 2. A slot open, or a story still in research.
  const live = liveStories(snap);
  const target = snap.episode.storiesTarget;
  const researching = live.filter((c) => c.status === 'RESEARCHING');
  if (live.length < target || researching.length) {
    const narrated = live.some((c) => {
      const m = memberOf(snap, c);
      return !!m && narratedOrLater(m);
    });
    if (!narrated) return { kind: 'status', to: 'COMMISSIONING', reason: live.length < target ? `${live.length} of the ${target} stories are in the episode: a replacement is commissioned, and the running order is written once its script is approved` : `${researching.map((c) => c.key).join(', ')} ${researching.length === 1 ? 'is' : 'are'} back in research: the running order waits for ${researching.length === 1 ? 'it' : 'them'}` };
    // Stories are narrated already: SCRIPTING's step would wait for them at their approved scripts for ever (KI-281),
    // so the slot is filled from here, by the COMMISSIONING handler's own decisions.
    if (commissioning.kind === 'status') return { kind: 'wait', why: 'every slot is filled' };
    if (commissioning.kind === 'act') return { kind: 'act', action: { kind: 'DELEGATE', action: commissioning.action }, why: commissioning.why };
    return commissioning.kind === 'hold' ? commissioning : { kind: 'wait', why: commissioning.why };
  }

  // 3. Every story's approved script (a story rendered in the order in force counts, whatever its project's status:
  // the episode goes on with its render, rewoundStoryHold).
  const members = live.map((c) => memberOf(snap, c)!);
  const ready = members.filter((m) => (scripted(m) && m.script && !m.activeJobs.includes('SCRIPT')) || m.segmentStatus === 'RENDERED');
  if (ready.length < members.length) return { kind: 'wait', why: `${ready.length} of ${members.length} scripts are approved` };
  if (live.length < PILOT_MIN_STORIES) return { kind: 'wait', why: `the episode has ${live.length} stories: it tells at least ${PILOT_MIN_STORIES}` };
  return decideOrder(snap, x, live);
}

// ── Reading what the step needs ──────────────────────────────────────────────

/** What a story shows the Judge, read from its project: its script's first and last two blocks, its claims, its question. */
async function storyContent(ctx: DirectorCtx, projectId: string, scriptId: string | null): Promise<StoryContent> {
  const { db } = ctx;
  const blocks = scriptId
    ? await db.scriptBlock.findMany({ where: { scriptId }, select: { text: true, sortOrder: true, narration: { select: { scene: { select: { sequenceNumber: true } } } } } })
    : [];
  blocks.sort((a, b) => (a.narration.scene.sequenceNumber ?? 0) - (b.narration.scene.sequenceNumber ?? 0) || a.sortOrder - b.sortOrder);
  const texts = blocks.map((b) => b.text);
  const dossier = await db.researchDossier.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  const claims = dossier ? await db.researchClaim.findMany({ where: { dossierId: dossier.id }, orderBy: [{ sortOrder: 'asc' }, { claimKey: 'asc' }], select: { statement: true, verdict: true, importance: true } }) : [];
  claims.sort((a, b) => Number(b.importance === 'KEY') - Number(a.importance === 'KEY'));
  const arch = await db.storyArchitecture.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { content: true } });
  const script = scriptId ? await db.script.findUnique({ where: { id: scriptId }, select: { content: true } }) : null;
  const archQ = (arch?.content as { centralQuestion?: unknown } | null)?.centralQuestion;
  const scriptQ = ((script?.content as { centralQuestion?: { text?: unknown } } | null)?.centralQuestion as { text?: unknown } | undefined)?.text;
  return {
    centralQuestion: typeof archQ === 'string' && archQ.trim() ? archQ : typeof scriptQ === 'string' && scriptQ.trim() ? scriptQ : null,
    opening: texts.slice(0, 2),
    closing: texts.slice(Math.max(2, texts.length - 2)),
    claims: claims.slice(0, 3).map((c) => ({ statement: c.statement, verdict: c.verdict })),
  };
}

/** The order's EPISODE artifact as the Judge would be shown it (pure, from what was read). */
export function orderArtifact(snap: EpisodeSnapshot, view: ProductionView, content: ReadonlyMap<string, StoryContent>, logline = ''): EpisodeArtifactResult | null {
  const settings = snap.episode.settings;
  if (!settings) return null;
  const ordered = orderedStories(snap, view);
  const live = liveStories(snap);
  if (!ordered || !live.length || !orderTells(snap, view, live.map((c) => c.key))) return null;
  const estimate = estimateOf(snap, view, live);
  if ('missing' in estimate) return null;
  const pre = precheckOrder(ordered, settings.format, { orderVersion: snap.episode.orderVersion, forbiddenPairs: forbiddenPairsOf(view) });
  const stories: EpisodeDigestStory[] = ordered.map((s, i) => {
    const c = snap.candidates.find((x) => x.key === s.candidateKey)!;
    const fact = view.stories.get(s.candidateKey);
    const got = content.get(s.candidateKey);
    return {
      segmentKey: `S${i + 1}`,
      candidateKey: s.candidateKey,
      title: c.title,
      subject: c.subject,
      era: c.era,
      region: c.region,
      tone: s.tone,
      commissionScore: c.commissionScore,
      centralQuestion: got?.centralQuestion ?? null,
      scriptVersion: fact?.script?.version ?? null,
      opening: got?.opening ?? [],
      closing: got?.closing ?? [],
      estimatedSec: s.estimatedSec,
      claims: got?.claims ?? [],
      made: alreadyMade(snap, c),
    };
  });
  const sequenceMs = ordered.reduce((n, s) => n + Math.round(s.estimatedSec * 1000), 0);
  const estimateSec = (sequenceMs + Math.round(estimate.check.frameSec * 1000)) / 1000;
  const pairs = adjacencyPenalties(ordered);
  return episodeArtifact({
    episodeId: snap.episode.id,
    orderVersion: snap.episode.orderVersion,
    theme: snap.episode.theme,
    logline,
    stories,
    runtime: { estimateSec, minSec: estimate.check.window.minSec, maxSec: estimate.check.window.maxSec, action: estimate.check.action },
    penalty: pairs.reduce((n, p) => n + p.penalty, 0),
    pairs,
    unavoidable: pre.kind === 'unavoidable' ? pre.problems : [],
    ownerDrops: view.level === 'L0',
  });
}

async function loadOrdering(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<OrderingExtra> {
  const view = await loadProductionView(ctx.db, snap);
  const content = new Map<string, StoryContent>();
  let artifact: EpisodeArtifactResult | null = null;
  let judgement: Judgement | null = null;
  const live = liveStories(snap);
  if (snap.episode.orderVersion > 0 && live.length && orderTells(snap, view, live.map((c) => c.key))) {
    for (const c of live) {
      const fact = view.stories.get(c.key);
      if (fact) content.set(c.key, await storyContent(ctx, fact.projectId, fact.script?.id ?? null));
    }
    const logline = (await ctx.db.episode.findUnique({ where: { id: snap.episode.id }, select: { logline: true } }))?.logline ?? '';
    artifact = orderArtifact(snap, view, content, logline);
    if (artifact?.ok) judgement = await ctx.judgementFor(snap.episode.frameProjectId, 'EPISODE', artifact.artifact.id);
  }
  return { view, content, artifact, judgement };
}

// ── Applying it ──────────────────────────────────────────────────────────────

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

async function applyWriteOrder(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<OrderingAction, { kind: 'WRITE_ORDER' }>): Promise<Applied> {
  const done = await ctx.db.$transaction(async (tx): Promise<Applied> => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || e.status !== snap.episode.status || e.holdReason !== null || e.orderVersion !== a.from) return { wait: 'the episode changed meanwhile' };
    if (a.sentBack) {
      await tx.projectEvent.create({
        data: {
          projectId: e.frameProjectId,
          type: EPISODE_ORDER_SENT_BACK,
          message: `Running order v${a.from} sent back by ${a.sentBack.by === 'code' ? 'code (two similar stories side by side that another order avoids)' : 'the Judge'}: ${a.sentBack.reason}`.slice(0, 2000),
          data: json({ episodeId: e.id, orderVersion: a.from, by: a.sentBack.by, judgementId: a.sentBack.judgementId, forbiddenPairs: a.sentBack.forbiddenPairs, proposal: a.sentBack.proposal, dropped: null, reason: a.sentBack.reason, judgedOrder: a.sentBack.judgedOrder }),
        },
      });
    }
    const written = await writeOrderVersion(tx, { id: e.id, frameProjectId: e.frameProjectId }, a.from, a.order, { reason: a.reason, search: a.search, forbiddenPairs: a.forbiddenPairs, candidates: candidatesByKey(snap) });
    if (!written) throw new ConflictError('The running order moved meanwhile');
    return 'did';
  });
  if (done === 'did') ctx.logger.info({ episodeId: snap.episode.id, orderVersion: a.order.orderVersion, sentBack: a.sentBack?.by ?? null }, 'the Director wrote a running order');
  return done;
}

export async function applyReleaseStandby(ctx: DirectorCtx, snap: EpisodeSnapshot, a: ReleaseStandbyStep): Promise<Applied> {
  return ctx.db.$transaction(async (tx): Promise<Applied> => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || e.status !== snap.episode.status || e.holdReason !== null) return { wait: 'the episode changed meanwhile' };
    const c = snap.candidates.find((x) => x.id === a.candidateId)!;
    // A standby out on its commission or its research has that fact's ledger row (the reconcile's): no other is added.
    const done = await releaseStory(tx, snap, { id: e.id, frameProjectId: e.frameProjectId }, c, { from: 'STANDBY', to: a.to, why: a.why, orderVersion: e.orderVersion, ledger: a.ledger });
    return done ? 'did' : { wait: `${a.candidateKey} changed meanwhile` };
  });
}

async function applyJudge(ctx: DirectorCtx, snap: EpisodeSnapshot, x: OrderingExtra, a: Extract<OrderingAction, { kind: 'JUDGE' }>): Promise<Applied> {
  const judge = ctx.deps.judge;
  if (!judge) return { hold: judgeMissingHold() };
  const frame = snap.episode.frameProjectId;
  // Looked up under the lease (Q11): another Director's advance may have judged it since this one's snapshot.
  if (await ctx.judgementFor(frame, 'EPISODE', a.artifact.id)) return 'did';
  const cap = await frameCapUsd(ctx.db, snap.episode.id);
  if (!(await ctx.renewLease())) return { wait: 'the lease was lost before the Judge was asked' };
  try {
    const r = await judge.judge(frame, 'EPISODE', { level: x.view.level, advisory: false, capUsd: cap, artifact: a.artifact, projectCap: { usd: cap, name: "the episode's frame reserve" } });
    if (!r) return { wait: 'the Judge found nothing to judge' };
    ctx.logger.info({ episodeId: snap.episode.id, orderVersion: snap.episode.orderVersion, judgementId: r.judgement.id, verdict: r.judgement.verdict, score: r.judgement.score }, 'the Judge judged the running order');
    return 'did';
  } catch (err) {
    if (!(err instanceof JudgeUnavailableError)) throw err;
    return { hold: { kind: 'order', code: 'judge-unavailable', key: `order-judge-unavailable:${a.artifact.id}`, message: `${err.message.slice(0, 600)}. The running order waits for its verdict`, choices: [{ action: 'CONTINUE', label: 'Ask the Judge again' }] } };
  }
}

async function applyDropForJudge(ctx: DirectorCtx, snap: EpisodeSnapshot, x: OrderingExtra, a: Extract<OrderingAction, { kind: 'DROP_FOR_JUDGE' }>): Promise<Applied> {
  const judgedOrder = orderIdentity(orderKeys(snap, x.view), x.view);
  return ctx.db.$transaction(async (tx): Promise<Applied> => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || e.status !== snap.episode.status || e.holdReason !== null || e.orderVersion !== snap.episode.orderVersion) return { wait: 'the episode changed meanwhile' };
    const c = snap.candidates.find((x) => x.key === a.candidateKey);
    if (!c) return { wait: `${a.candidateKey} is not in the episode` };
    // KI-968: asked again here, as the story (or the channel's level) may have changed since the decision. The next
    // look then decides on what is true now: the owner is asked instead.
    const channel = await tx.channel.findUnique({ where: { id: e.channelId }, select: { autonomyLevel: true } });
    if (channel?.autonomyLevel === 'L0' || (c.projectId && (await madeNow(tx, c.projectId)))) {
      return { wait: `${c.key} stays in the episode: it is already made, or only its owner takes it out` };
    }
    const at = { id: e.id, frameProjectId: e.frameProjectId };
    // Every story in the episode is one the owner approved at Gate 1 (the pitch they approved): said so.
    const why = `The Judge dropped ${c.key} "${c.title}", a story the owner approved at Gate 1, from running order v${e.orderVersion}: ${a.reason}`;
    if (!(await releaseStory(tx, snap, at, c, { from: c.status, to: 'RESERVE', why, orderVersion: e.orderVersion, ledger: true, judgementId: a.judgementId, decidedBy: 'judge' }))) return { wait: `${c.key} changed meanwhile` };
    const standby = standbyOf(snap);
    const promoted = standby ? await promoteStandby(tx, snap, standby) : false;
    await tx.projectEvent.create({
      data: {
        projectId: e.frameProjectId,
        type: EPISODE_ORDER_SENT_BACK,
        message: `Running order v${e.orderVersion} sent back by the Judge: ${c.key} "${c.title}", a story the owner approved at Gate 1, dropped${promoted ? `, standby ${standby!.key} promoted into its slot` : ', a replacement is commissioned'}`.slice(0, 2000),
        data: json({ episodeId: e.id, orderVersion: e.orderVersion, by: 'judge', judgementId: a.judgementId, forbiddenPairs: [], proposal: null, dropped: c.key, promoted: promoted ? standby!.key : null, reason: a.reason.slice(0, 1000), judgedOrder }),
      },
    });
    return 'did';
  });
}

async function applyOverride(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<OrderingAction, { kind: 'OVERRIDE' }>): Promise<Applied> {
  const resume = await ctx.db.projectEvent.findUnique({ where: { id: a.resumeId }, select: { data: true } });
  const by = String((resume?.data as { by?: unknown } | null)?.by ?? 'owner');
  const moved = await ctx.db.$transaction(async (tx) => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || e.status !== 'ORDERING' || e.holdReason !== null || e.orderVersion !== a.orderVersion) return false;
    await tx.projectEvent.create({
      data: {
        projectId: e.frameProjectId,
        type: EPISODE_ORDER_OVERRIDDEN,
        message: `${by} went on with running order v${a.orderVersion}: ${a.why}`.slice(0, 2000),
        data: json({ episodeId: e.id, orderVersion: a.orderVersion, by, judgementId: a.judgementId, resumeId: a.resumeId }),
      },
    });
    return ctx.setStatus('ORDERING', 'NARRATING', `${by} went on with running order v${a.orderVersion} (${a.why}): the stories are narrated now`, tx);
  });
  if (!moved) return { wait: 'the episode changed meanwhile' };
  ctx.nudgeMembers(openMembers(snap), 'the episode is narrating');
  return 'did';
}

export async function applyOrdering(ctx: DirectorCtx, snap: EpisodeSnapshot, action: OrderingAction, x: OrderingExtra): Promise<Applied> {
  switch (action.kind) {
    case 'RECONCILE':
      return applyCommissioning(ctx, snap, action);
    case 'DELEGATE':
      return applyCommissioning(ctx, snap, action.action);
    case 'RELEASE_STANDBY':
      return applyReleaseStandby(ctx, snap, action);
    case 'WRITE_ORDER':
      return applyWriteOrder(ctx, snap, action);
    case 'RUNTIME': {
      const live = liveStories(snap);
      return applyRuntime(ctx, snap, x.view, action, live.map((c) => orderStoryOf(snap, x.view, c)).filter((s): s is OrderStory => !!s));
    }
    case 'TIGHTEN':
      return applyTighten(ctx, snap, action);
    case 'JUDGE':
      return applyJudge(ctx, snap, x, action);
    case 'DROP_FOR_JUDGE':
      return applyDropForJudge(ctx, snap, x, action);
    case 'OVERRIDE':
      return applyOverride(ctx, snap, action);
  }
}

/** Its waits kept for the dashboard and watched for a stall (waiting.ts). */
export const ordering = watched<OrderingAction, OrderingExtra>({ load: loadOrdering, decide: decideOrdering, apply: applyOrdering });
