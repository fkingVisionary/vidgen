import { EpisodeScriptMeta, FRAME_STALENESS_CHECKED, type AutonomyLevel, type JobStatus, type ProjectStatus, type RuntimeCheck } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ConflictError, EVENT } from '@docengine/pipeline';
import { budgetCheck, spentUsd, stepEstimateUsd } from '../../budget.ts';
import { EpisodeBudgetUnreadableError, frameCapUsd } from '../budget.ts';
import { catalogueEntry, loadCatalogueFacts, staleCatalogue, upsertCatalogue, type CatalogueEntry } from '../catalogue.ts';
import { DIRECTOR_ACTOR, lockEpisode, type Applied, type Decision, type DirectorCtx, type EpisodeSnapshot, type HoldSpec } from '../director-ctx.ts';
import { EPISODE_SEGMENT_RENDERED, loadProductionView, orderTells, recordedCheck, reopenings, standbyOf, type ProductionView } from '../production-facts.ts';
import { frameCheck, runtimeCheckKey, storySec } from '../runtime.ts';
import { applyFix, loadProducingFix, producingFixDecision, type FinishState, type FixAction } from './assembling.ts';
import { applyReconcile, decideReconcile, liveStories, type ReconcileAction } from './commissioning.ts';
import { EPISODE_RENDER_ACCEPTED, MEMBER_ESCALATED, cannotStartHold, renderAgainAsked, resumedFor, unreadableBudgetHold } from './common.ts';
import { firstWatchOfKey, renderAdvice } from './first-story.ts';
import { frameOwnerHold, type FrameNarration } from './frame-l0.ts';
import { applyReleaseStandby, orderedStories, standbyOut, type ReleaseStandbyStep } from './ordering.ts';
import { applyRuntime, scriptsMissingHold, type RuntimeActionStep } from './runtime-actions.ts';
import { watched } from './waiting.ts';

/**
 * PRODUCING (docs/design/ANTHOLOGY_EPISODES.md §6.5, §7, §7.9): the stories are storyboarded and rendered by their
 * Autopilot (released from their VOICE_COMPLETE hold by the status change), and the frame is written, narrated and
 * rendered for the running order in force. The Director:
 *
 *   0. a cut sent back (A5b3: a REJECTED newest cut) has its fix started and its routes asked for first
 *      (producingFixDecision, steps/assembling.ts): the stories and the frame parts its routes reopened are then made
 *      again by the steps below, the frame's picture fix once the stories are rendered again;
 *   1. reconciles the stories' facts, releases a standby that is left (none should be: NARRATING releases it);
 *   2. goes back to ORDERING when a slot is open or the order does not tell the episode's stories (the owner replaced
 *      one): the new order is judged again, and its unchanged stories keep their renders (rule (b));
 *   3. marks a story's segment RENDERED from the durable facts (§1.9): the newest SUCCEEDED render of its APPROVED
 *      storyboard, which the Judge passed at the ANIMATION gate and the Autopilot recorded as the segment
 *      (AUTOPILOT_ACTION APPROVED, `segment: true`), or which the owner kept as it is from a render hold
 *      (EPISODE_RENDER_ACCEPTED, KI-360); a segment reopened for a fix only from a render made after its
 *      reopening (rule (a)). In the same transaction the story's catalogue row is written (catalogue.ts);
 *   4. the frame lane, in parallel with the renders: the frame's script asked for once per order version
 *      (generateFrameScript; the Autopilot judges, approves and narrates it and stops at VOICE_COMPLETE); the frame
 *      re-checked against the stories' approved scripts (§7.3, FRAME_STALENESS_CHECKED: a story whose script changed in
 *      its hook, payoff or the claims the frame cites has the frame's adjacent parts revised); the FRAME runtime check
 *      once the frame is narrated (outside the window: the owner, `runtime`). The frame's script and its revision are
 *      paid from the frame's cap (frameCapUsd): each is checked against it before it starts (its SCRIPT estimate), and
 *      held `budget` when it does not fit; a frame script job FAILED or CANCELLED holds `job-failed` ("Write it again");
 *   5. once every story segment is RENDERED and the frame narrated: the frame render (EPISODE_FRAME_RENDER for the
 *      order in force, under the frame's cap, frameCapUsd), ensured once. Its jobs are read before anything else: a
 *      live one is waited for; the newest one FAILED or CANCELLED holds the episode (job-failed, "Render it again"),
 *      even with the parts still RENDERED from an earlier render. It is asked for again when the frame was narrated
 *      again after its last render, or when a story's segment was marked RENDERED with a new render after it (a
 *      reopened story rendered again: the cold open's clips and the transitions' stills follow the story's render;
 *      the job renders only the parts whose input changed). CPU only: no grant, and asked once per such change;
 *   6. every segment RENDERED by a frame render newer than the frame's narration and the stories' renders: ASSEMBLING.
 *
 * A superseded order is never rendered: the frame render is asked for the order in force only, re-checked under the
 * episode's lock, and the job itself refuses an order superseded meanwhile.
 */

/** A story segment to mark RENDERED, from its passed render. */
export interface SegmentMark {
  segmentId: string;
  segmentKey: string;
  candidateKey: string;
  projectId: string;
  renderId: string;
  assetId: string;
  judgementId: string;
  durationMs: number;
  narrationOffsetMs: number;
  /** The owner kept this render as it is though the Judge would not pass it (ACCEPT, KI-360): said so, not "passed". */
  kept?: true;
  /** L0-EP: the Judge only advised on it (its verdict, as advice): the owner kept it (ACCEPT, or "Make the rest" at Stop 2). */
  advised?: string;
}

/**
 * A story's finished render the Judge only advised on (L0-EP: the channel at L0, or the autopilot off), that nobody
 * kept yet: its owner decides it (the render hold, `render-escalated`, keyed by the advice as an escalation is).
 */
export interface AdvisedRender {
  projectId: string;
  candidateKey: string;
  title: string;
  segmentKey: string;
  renderId: string;
  /** The AUTOPILOT_ACTION ADVISED event (the hold's key names it, as EpisodeService.acceptRender reads it). */
  eventId: string;
  judgementId: string;
  verdict: string;
  summary: string;
}

/** A story whose approved script moved on since the frame's script was written for it (§7.3). */
export interface StaleFact {
  /** FRAME_STALENESS_CHECKED's key: the frame script, the story's segment, the story's new script. */
  key: string;
  segmentKey: string;
  candidateKey: string;
  projectId: string;
  fromVersion: number;
  toVersion: number;
  /** The frame is affected: its revision is asked for. */
  stale: boolean;
  reasons: string[];
  /** The frame's sections (section numbers) to rewrite. */
  sections: number[];
}

export interface FrameJobFact {
  id: string;
  type: 'SCRIPT' | 'VOICE' | 'EPISODE_FRAME_RENDER';
  status: JobStatus;
  /** The order it is for (SCRIPT: input.episodeFrame; EPISODE_FRAME_RENDER: input.orderVersion; VOICE: null). */
  orderVersion: number | null;
  error: string | null;
  createdAt: Date;
}

export interface FrameFacts {
  failedFromStatus: ProjectStatus | null;
  /** The frame's SCRIPT, VOICE and EPISODE_FRAME_RENDER jobs, oldest first. */
  jobs: FrameJobFact[];
  /** The newest approved frame script written for the order in force (null: none yet). */
  script: { id: string; version: number; meta: EpisodeScriptMeta } | null;
  /** Its approved, complete narration (`createdAt`: a frame render older than it rendered an earlier narration). */
  voice: { id: string; totalDurationMs: number; createdAt: Date } | null;
  /** Its stories whose script moved on, checked or not. */
  stale: StaleFact[];
  /** FRAME_STALENESS_CHECKED keys recorded. */
  checkedStale: string[];
  spentUsd: number;
  /** What a SCRIPT job of the frame is reckoned to cost (stepEstimateUsd): the frame's script, or its revision. */
  scriptEstimateUsd: number;
  /** When each story render was marked as its segment (EPISODE_SEGMENT_RENDERED, by render id: the newest mark). */
  storyMarkedAt: Map<string, Date>;
  /** The frame's whole cap (null: a grant cannot be read: `capProblem`). */
  capUsd: number | null;
  capProblem: string | null;
  /**
   * L0-FRAME (KI-640): the channel's level, as qa.ts reads it (a paused or archived channel: L0; absent: not read,
   * above L0). At L0 nobody but the owner approves the frame's script, voices it or approves its narration: the lane's
   * waits for those hold the episode for the owner (steps/frame-l0.ts).
   */
  level?: AutonomyLevel;
  /** At L0: the newest frame script under review written for the order in force (null or absent: none, or not read). */
  review?: { id: string; version: number; qualityPassed: boolean } | null;
  /** At L0: the approved script's narration as the VOICE gate reads it (absent: not read). */
  narration?: FrameNarration | null;
}

export interface ProducingExtra {
  view: ProductionView;
  marks: SegmentMark[];
  /** L0-EP: the stories' finished renders the Judge only advised on and nobody kept yet (absent: none read). */
  advised?: AdvisedRender[];
  /** Catalogue rows to write (a marked story's, or a RENDERED one's whose row is missing or names another render). */
  catalogue: CatalogueEntry[];
  frame: FrameFacts;
  /** The newest cut and its fix (A5b3, loadProducingFix); absent in a test of production alone. */
  fix?: FinishState;
}

export type ProducingAction =
  | ReconcileAction
  | ReleaseStandbyStep
  | RuntimeActionStep
  | { kind: 'SEGMENTS'; orderVersion: number; marks: SegmentMark[]; catalogue: CatalogueEntry[] }
  | { kind: 'FRAME_SCRIPT'; orderVersion: number }
  | { kind: 'FRAME_STALENESS'; fact: StaleFact; frameScriptId: string; baseVersion: number }
  | { kind: 'FRAME_RENDER'; orderVersion: number }
  | { kind: 'FIX'; fix: FixAction };

const ACTIVE: readonly JobStatus[] = ['QUEUED', 'RUNNING'];
const minutes = (s: number) => `${(s / 60).toFixed(1).replace(/\.0$/, '')} min`;
const usd = (n: number) => `$${n.toFixed(2)}`;
const list = (keys: readonly string[]) => (keys.length === 1 ? `${keys[0]} is` : `${keys.join(', ')} are`);
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** A frame job's failure, as the owner sees it. */
function frameJobHold(kind: 'script' | 'narration' | 'render', job: Pick<FrameJobFact, 'id' | 'error'> & { status?: JobStatus } | null, key: string, v: number): HoldSpec {
  const what = kind === 'script' ? `The frame's script for running order v${v}` : kind === 'narration' ? "The frame's narration" : `The frame render of running order v${v}`;
  return {
    kind: 'job-failed',
    code: 'job-failed',
    key,
    message: `${what} ${job?.status === 'CANCELLED' ? 'was cancelled' : 'failed'}${job?.error ? `: ${job.error.slice(0, 600)}` : ''}`,
    choices: [{ action: 'CONTINUE', label: kind === 'render' ? 'Render it again' : kind === 'script' ? 'Write it again' : 'Go on: I retried it' }],
  };
}

/**
 * The frame's cap before a SCRIPT job of its own starts (the frame's script, or its revision for a changed story): its
 * spend plus the SCRIPT estimate within frameCapUsd (null: it fits). The owner's grant raises the cap, and so the key.
 */
export function frameScriptBudgetHold(f: Pick<FrameFacts, 'spentUsd' | 'scriptEstimateUsd' | 'capUsd' | 'capProblem'>, what: string, to: string, key: string): HoldSpec | null {
  if (f.capUsd === null) return unreadableBudgetHold(f.capProblem ?? "the frame's grants cannot be read");
  const b = budgetCheck(f.spentUsd, f.scriptEstimateUsd, f.capUsd, what, "the frame's cap");
  if (b.ok) return null;
  const after = f.spentUsd + f.scriptEstimateUsd;
  return {
    kind: 'budget',
    code: 'budget',
    key: `${key}:${f.capUsd}`,
    message: `${what} (about ${usd(f.scriptEstimateUsd)}) would take the frame's spend to ${usd(after)}, over its cap of ${usd(f.capUsd)} (its reserve and grants; ${usd(f.spentUsd)} spent so far). Grant the frame more to ${to}`,
    choices: [{ action: 'CONTINUE', label: "Go on: the frame's budget is raised" }],
    numbers: { spentUsd: b.spentUsd, estimateUsd: f.scriptEstimateUsd, capUsd: f.capUsd },
  };
}

/**
 * The frame lane's next step, or null when the frame is narrated and checked (ready for its render). At L0 (L0-FRAME,
 * KI-640) a wait for the step nobody but the owner takes (the frame's script approved, its lines voiced, its narration
 * approved) is a hold that asks the owner for it instead (frameOwnerHold); above L0 the lane waits for the frame's
 * Autopilot as before.
 */
export function decideFrame(snap: EpisodeSnapshot, x: Pick<ProducingExtra, 'view' | 'frame'>): Decision<ProducingAction> | null {
  const { view, frame: f } = x;
  const v = snap.episode.orderVersion;
  const frameStatus = snap.frame.status;
  if (!f.script) {
    const jobs = f.jobs.filter((j) => j.type === 'SCRIPT' && j.orderVersion === v);
    if (jobs.some((j) => ACTIVE.includes(j.status))) return { kind: 'wait', why: `the frame's script for running order v${v} is being written` };
    const last = jobs.at(-1);
    const write = (why: string): Decision<ProducingAction> => {
      const hold = frameScriptBudgetHold(f, `Writing the frame's script for running order v${v}`, 'write it', `frame-cap:script:v${v}`);
      return hold ? { kind: 'hold', hold } : { kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: v }, why };
    };
    // Its job FAILED (the frame project FAILED with it) or CANCELLED: the owner is asked, never a silent wait.
    if (last && (last.status === 'CANCELLED' || (last.status === 'FAILED' && frameStatus === 'FAILED'))) {
      const key = `frame-script-failed:${last.id}`;
      if (resumedFor(snap, key, 'CONTINUE')) return write(`the owner asked for the frame's script for running order v${v} again`);
      return { kind: 'hold', hold: frameJobHold('script', last, key, v) };
    }
    // L0-FRAME: its script under review waits for the owner (nobody else approves it at L0).
    const owner = frameOwnerHold(snap, f, null);
    if (owner) return { kind: 'hold', hold: owner };
    if (last) return { kind: 'wait', why: `the frame's script for running order v${v} is with the Judge (its SCRIPT gate) or being revised` };
    if (frameStatus === 'VOICE_GENERATING' || frameStatus === 'VOICE_REVIEW') return { kind: 'wait', why: `the frame's narration of its earlier script finishes before its script is written for running order v${v}` };
    return write(`the frame's script is written for running order v${v}`);
  }
  const pending = f.stale.find((s) => !f.checkedStale.includes(s.key));
  // The revision is paid from the frame's cap (KI-285): checked before it starts.
  const revisionHold = pending?.stale ? frameScriptBudgetHold(f, `Revising the frame's script for ${pending.candidateKey}'s new script`, 'revise it', `frame-cap:stale:${pending.key}`) : null;
  if (revisionHold) return { kind: 'hold', hold: revisionHold };
  if (pending) return { kind: 'act', action: { kind: 'FRAME_STALENESS', fact: pending, frameScriptId: f.script.id, baseVersion: f.script.version }, why: `${pending.candidateKey}'s script moved from v${pending.fromVersion} to v${pending.toVersion} since the frame was written: ${pending.stale ? `the frame's ${pending.reasons.join('; ')}` : 'the frame is not affected'}` };
  if (f.jobs.some((j) => j.type === 'SCRIPT' && ACTIVE.includes(j.status))) return { kind: 'wait', why: "the frame's script is being revised" };
  if (frameStatus === 'FAILED') {
    const failed = f.jobs.filter((j) => j.status === 'FAILED').at(-1) ?? null;
    const key = `frame-failed:${f.failedFromStatus ?? 'unknown'}:${failed?.id ?? 'none'}`;
    if (!resumedFor(snap, key)) return { kind: 'hold', hold: frameJobHold(f.failedFromStatus === 'SCRIPT_DRAFT' ? 'script' : 'narration', failed, key, v) };
    return { kind: 'wait', why: `the frame project is FAILED in ${f.failedFromStatus ?? 'its last step'}: retry its job on the frame project` };
  }
  if (frameStatus !== 'VOICE_COMPLETE' || !f.voice) {
    // L0-FRAME: its revision under review, its lines to voice, or its narration to approve wait for the owner.
    const owner = frameOwnerHold(snap, f, f.script);
    if (owner) return { kind: 'hold', hold: owner };
    return { kind: 'wait', why: `the frame's script v${f.script.version} for running order v${v} is approved: its narration is under way` };
  }

  // The FRAME check: the stories' measured narration plus the frame's own (§5.6, last paragraph).
  const stories: { key: string; sec: number }[] = [];
  const ids: string[] = [];
  for (const s of view.segments.filter((x) => x.role === 'STORY')) {
    const c = snap.candidates.find((k) => k.id === s.candidateId);
    const fact = c ? view.stories.get(c.key) : undefined;
    if (!c || !fact?.voice) return { kind: 'wait', why: `${s.segmentKey}'s approved narration cannot be found: the frame's runtime is checked once it is` };
    stories.push({ key: c.key, sec: storySec(fact.voice.totalDurationMs) });
    ids.push(fact.voice.id);
  }
  const key = runtimeCheckKey('FRAME', v, [...ids, f.voice.id]);
  const recorded = recordedCheck(view, key);
  const check = recorded?.check ?? frameCheck({ settings: snap.episode.settings!, orderVersion: v }, stories, f.voice.totalDurationMs / 1000);
  if (!recorded) return { kind: 'act', action: { kind: 'RUNTIME', key, check }, why: `the frame is narrated: the episode measures ${minutes(check.totalSec)}` };
  if (check.action === 'ESCALATE' && !resumedFor(snap, `runtime:${key}`, 'PROCEED')) return { kind: 'hold', hold: frameRuntimeHold(check, key) };
  return null;
}

function frameRuntimeHold(check: RuntimeCheck, key: string): HoldSpec {
  const over = check.totalSec > check.window.maxSec;
  return {
    kind: 'runtime',
    code: 'runtime-window',
    key: `runtime:${key}`,
    message: `With the frame narrated the episode measures ${minutes(check.totalSec)}, ${over ? 'over' : 'under'} its ${minutes(check.window.minSec)}–${minutes(check.window.maxSec)}: ${over ? 'dropping' : 'adding'} a story now means writing the frame again, which is your call`,
    choices: [{ action: 'PROCEED', label: `Go on at ${minutes(check.totalSec)}` }, { action: 'CONTINUE', label: 'I changed the frame or a story: measure again' }],
    numbers: { totalSec: check.totalSec, minSec: check.window.minSec, maxSec: check.window.maxSec, frameSec: check.frameSec },
  };
}

export function decideProducing(snap: EpisodeSnapshot, x: ProducingExtra): Decision<ProducingAction> {
  // A cut sent back: its fix is started and its routes asked for before production goes on (A5b3).
  const fix = x.fix ? producingFixDecision(snap, x.fix) : null;
  if (fix) return fix.kind === 'act' ? { kind: 'act', action: { kind: 'FIX', fix: fix.action }, why: fix.why } : fix;
  const { view } = x;
  if (!snap.episode.settings) return { kind: 'hold', hold: { kind: 'config', code: 'config', key: 'settings-unreadable', message: "The episode's settings cannot be read, so its production cannot be checked", choices: [{ action: 'CONTINUE', label: 'Go on: the settings are repaired' }] } };
  const reconcile = decideReconcile(snap);
  if (reconcile) return reconcile;
  const out = standbyOut(snap);
  if (out) return { kind: 'act', action: { kind: 'RELEASE_STANDBY', candidateId: out.c.id, candidateKey: out.c.key, to: out.to, why: out.why, ledger: false }, why: out.why };
  const standby = standbyOf(snap);
  if (standby) {
    const why = `the episode is in production: standby ${standby.key} is not needed`;
    return { kind: 'act', action: { kind: 'RELEASE_STANDBY', candidateId: standby.id, candidateKey: standby.key, to: 'RESERVE', why, ledger: true }, why };
  }

  const live = liveStories(snap);
  const target = snap.episode.storiesTarget;
  if (live.length < target || live.some((c) => c.status === 'RESEARCHING')) {
    return { kind: 'status', to: 'ORDERING', reason: `${live.filter((c) => c.status === 'ACCEPTED').length} of the ${target} stories are in the episode: a story is found for the open slot, and the running order is written and judged again (the stories already rendered keep their renders)` };
  }
  if (!orderTells(snap, view, live.map((c) => c.key))) {
    return { kind: 'status', to: 'ORDERING', reason: `Running order v${snap.episode.orderVersion} does not tell the episode's stories any more (${live.map((c) => c.key).join(', ')}): it is written and judged again (the stories already rendered keep their renders)` };
  }
  const v = snap.episode.orderVersion;
  if (x.marks.length || x.catalogue.length) {
    const named = (ms: SegmentMark[]) => ms.map((m) => `${m.segmentKey} (${m.candidateKey})`).join(', ');
    const passed = x.marks.filter((m) => !m.kept);
    const kept = x.marks.filter((m) => m.kept);
    const how = [passed.length ? `${named(passed)} passed the Judge's render gate` : null, kept.length ? `${named(kept)} ${kept.length === 1 ? 'was' : 'were'} kept by the owner as rendered` : null].filter(Boolean).join('; ');
    const why = x.marks.length ? `${how}: ${x.marks.length === 1 ? 'its segment is' : 'their segments are'} rendered` : `the catalogue is written for ${x.catalogue.map((c) => c.storyKey).join(', ')}`;
    return { kind: 'act', action: { kind: 'SEGMENTS', orderVersion: v, marks: x.marks, catalogue: x.catalogue }, why };
  }

  const frame = decideFrame(snap, x);
  if (frame && frame.kind !== 'wait') return frame;
  // L0-EP: a story's finished render the Judge only advised on waits for its owner to keep it, or to re-plan it.
  const owed = x.advised?.[0];
  if (owed) return { kind: 'hold', hold: advisedRenderHold(owed) };
  const storySegments = view.segments.filter((s) => s.role === 'STORY');
  const unrendered = storySegments.filter((s) => s.status !== 'RENDERED');
  if (unrendered.length || frame) {
    const stories = unrendered.length ? `${storySegments.length - unrendered.length} of ${storySegments.length} stories are rendered (${list(unrendered.map((s) => s.segmentKey))} not yet)` : `all ${storySegments.length} stories are rendered`;
    return { kind: 'wait', why: frame ? `${stories}; ${frame.why}` : stories };
  }

  // Every story is rendered and the frame narrated and checked: the frame render. Its jobs come first: a live one is
  // waited for, and the newest one FAILED or CANCELLED holds (even with the parts RENDERED from an earlier render: a
  // fix's render, say). A render older than the frame's approved narration rendered an earlier one (the frame was
  // revised and narrated again, §7.3), and one older than a story's mark took its clips and stills from the story's
  // earlier render (a reopened story rendered again): it is asked for again, once, and the job renders only the parts
  // whose input changed (their input hash).
  const connective = view.segments.filter((s) => s.role !== 'STORY');
  const jobs = x.frame.jobs.filter((j) => j.type === 'EPISODE_FRAME_RENDER' && j.orderVersion === v);
  const lastDone = jobs.filter((j) => j.status === 'SUCCEEDED').at(-1) ?? null;
  const renarrated = !!x.frame.voice && !!lastDone && lastDone.createdAt.getTime() < x.frame.voice.createdAt.getTime();
  const restoried = lastDone ? storySegments.filter((s) => (x.frame.storyMarkedAt.get(s.animationRenderId ?? '')?.getTime() ?? 0) > lastDone.createdAt.getTime()).map((s) => s.segmentKey) : [];
  if (jobs.some((j) => ACTIVE.includes(j.status))) {
    const done = connective.filter((s) => s.status === 'RENDERED').length;
    return { kind: 'wait', why: renarrated ? `the frame's parts whose narration changed are rendering again` : restoried.length ? `the frame's parts that show ${restoried.join(', ')} (rendered again) are rendering` : `the frame's ${connective.length} parts are rendering (${done} done)` };
  }
  const last = jobs.at(-1) ?? null;
  const failedParts = connective.filter((s) => s.status === 'FAILED');
  let again = false;
  if (last?.status === 'FAILED' || last?.status === 'CANCELLED' || failedParts.length) {
    const key = `frame-render-failed:${last && last.status !== 'SUCCEEDED' ? last.id : failedParts.map((s) => s.segmentKey).join(',')}`;
    if (!resumedFor(snap, key, 'CONTINUE')) {
      const hold = frameJobHold('render', last?.status === 'SUCCEEDED' ? null : last, key, v);
      if (failedParts.length && (last?.status === 'SUCCEEDED' || !last?.error)) hold.message = `The frame render of running order v${v} failed: ${list(failedParts.map((s) => s.segmentKey))} not rendered`;
      return { kind: 'hold', hold };
    }
    again = true;
  } else if (connective.every((s) => s.status === 'RENDERED') && !renarrated && !restoried.length) {
    return { kind: 'status', to: 'ASSEMBLING', reason: `Every part of running order v${v} is rendered (${storySegments.length} stories and ${connective.length} frame parts): the episode is assembled into its master now` };
  } else if (last?.status === 'SUCCEEDED' && !renarrated && !restoried.length) {
    const missing = connective.filter((s) => s.status !== 'RENDERED').map((s) => s.segmentKey);
    const key = `frame-render-incomplete:${last.id}`;
    if (!resumedFor(snap, key, 'CONTINUE')) return { kind: 'hold', hold: { kind: 'job-failed', code: 'job-failed', key, message: `The frame render of running order v${v} finished, and ${list(missing)} still not rendered`, choices: [{ action: 'CONTINUE', label: 'Render it again' }] } };
    again = true;
  }
  if (x.frame.capUsd === null) return { kind: 'hold', hold: unreadableBudgetHold(x.frame.capProblem ?? "the frame's grants cannot be read") };
  if (x.frame.spentUsd >= x.frame.capUsd) {
    const key = `frame-cap:v${v}:${x.frame.capUsd}`;
    return {
      kind: 'hold',
      hold: {
        kind: 'budget',
        code: 'budget',
        key,
        message: `The frame has spent ${usd(x.frame.spentUsd)} of its ${usd(x.frame.capUsd)} cap, so its render cannot start: grant the frame more to render it`,
        choices: [{ action: 'CONTINUE', label: "Go on: the frame's budget is raised" }],
        numbers: { spentUsd: x.frame.spentUsd, capUsd: x.frame.capUsd },
      },
    };
  }
  const why = again
    ? `the frame render of running order v${v} is asked for again`
    : renarrated
      ? `the frame was narrated again after its render: the parts of running order v${v} whose narration changed are rendered again`
      : restoried.length
        ? `${list(restoried)} rendered again after the frame render: the frame's parts of running order v${v} that show ${restoried.length === 1 ? 'it' : 'them'} are rendered again`
        : `every story is rendered and the frame narrated: the frame's ${connective.length} parts of running order v${v} are rendered`;
  return { kind: 'act', action: { kind: 'FRAME_RENDER', orderVersion: v }, why };
}

// ── Loading ──────────────────────────────────────────────────────────────────

/**
 * The stories waiting for the episode's render turn while it is free (PILOT-DRY). A story's render waits while another
 * story of the episode renders (§6.7: the Autopilot's holdRender returns and asks again only when it is told to look),
 * and nothing told the waiting stories' Autopilots when that render ended: the episode waited with nothing running
 * until the stall hold and the owner's "Go on", after every story's render. While no story render is queued or
 * running, each open story of the order not yet rendered, at STORYBOARD_APPROVED with nothing running, its Autopilot not
 * acting and not escalated, is nudged at every look of PRODUCING (loadProducing): its Autopilot asks for its render (one
 * takes the turn, the others wait for the next) or judges a render that has finished. A nudge that changes nothing
 * leaves the stall watch as it was (the decision is the same).
 */
export function renderTurnWaiting(snap: Pick<EpisodeSnapshot, 'members'> & Partial<Pick<EpisodeSnapshot, 'resumes'>>, view: Pick<ProductionView, 'segments'>): string[] {
  const live = snap.members.filter((m) => !m.archived);
  if (live.some((m) => m.activeJobs.includes('ANIMATION_RENDER'))) return [];
  const open = new Set(view.segments.filter((s) => s.role === 'STORY' && s.storyProjectId && s.status !== 'RENDERED' && s.status !== 'SUPERSEDED').map((s) => s.storyProjectId!));
  // A story whose failed render the owner asked for again (KI-510) waits for the turn too: its escalation is answered.
  const waits = (m: (typeof live)[number]) => !m.escalated || renderAgainAsked({ resumes: snap.resumes ?? [] }, m);
  return live.filter((m) => open.has(m.projectId) && m.status === 'STORYBOARD_APPROVED' && !m.activeJobs.length && !m.autopilotBusy && waits(m)).map((m) => m.projectId);
}

/**
 * The marks the durable facts give for the order's unrendered story segments (§6.5, rule (a)): the newest passed render
 * of the story, made from the story's current approved narration (the render's voiceAssemblyId is the narration the
 * production view reads for its newest approved script: a render of an earlier narration never stands for a newer
 * one), and, for a story reopened for a fix, made after its reopening. One query at a time.
 */
export async function segmentMarks(db: Database, snap: EpisodeSnapshot, view: Pick<ProductionView, 'segments' | 'stories'>): Promise<SegmentMark[]> {
  return (await storyRenderFacts(db, snap, view)).marks;
}

/**
 * The owner's "Make the rest" at Stop 2 (L0-EP): the judgements of the renders they kept as story 1 by it (their own
 * CONTINUE of a first-watch hold; never the Director's, which clears a stop whose story moved on).
 */
function watchedJudgements(snap: Pick<EpisodeSnapshot, 'resumes'>): string[] {
  return snap.resumes.filter((r) => r.action === 'CONTINUE' && r.by !== DIRECTOR_ACTOR && r.escalationKey).flatMap((r) => {
    const of = firstWatchOfKey(r.escalationKey!);
    return of ? [of.judgementId] : [];
  });
}

/**
 * segmentMarks, with the renders the Judge only advised on that nobody kept yet (L0-EP, AdvisedRender): the newest
 * render of each open story, of its current narration and after its reopening, with nothing running on the story.
 * A render is the story's segment once the Judge passed it and its Autopilot gave it the episode, or once the owner
 * kept it: from a render hold (ACCEPT, EPISODE_RENDER_ACCEPTED), or as story 1 by "Make the rest" at Stop 2.
 */
async function storyRenderFacts(db: Database, snap: EpisodeSnapshot, view: Pick<ProductionView, 'segments' | 'stories'>): Promise<{ marks: SegmentMark[]; advised: AdvisedRender[] }> {
  const none = { marks: [], advised: [] };
  const open = view.segments.filter((s) => s.role === 'STORY' && s.storyProjectId && s.status !== 'RENDERED' && s.status !== 'SUPERSEDED');
  if (!open.length) return none;
  const ids = open.map((s) => s.storyProjectId!);
  const renders = await db.animationRender.findMany({
    where: { projectId: { in: ids }, status: 'SUCCEEDED', assetId: { not: null }, storyboard: { status: 'APPROVED' } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, projectId: true, assetId: true, voiceAssemblyId: true, report: true, createdAt: true, asset: { select: { durationMs: true } } },
  });
  const newest = new Map<string, (typeof renders)[number]>();
  for (const r of renders) if (!newest.has(r.projectId)) newest.set(r.projectId, r);
  if (!newest.size) return none;
  // A render the Judge would not pass that the owner kept as it is (ACCEPT, KI-360) stands as a pass: its judgement;
  // so does one the Judge only advised on (L0-EP) that the owner kept, from its render hold or as story 1 at Stop 2.
  const kept = await db.projectEvent.findMany({ where: { projectId: snap.episode.frameProjectId, type: EPISODE_RENDER_ACCEPTED }, select: { data: true } });
  const accepted = kept.map((k) => (k.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string');
  const owned = [...new Set([...accepted, ...watchedJudgements(snap)])];
  const judgements = await db.judgement.findMany({
    where: { projectId: { in: ids }, gate: 'ANIMATION', artifactId: { in: [...newest.values()].map((r) => r.id) }, OR: [{ advisory: false, verdict: 'PASS' }, ...(owned.length ? [{ id: { in: owned } }] : [])] },
    select: { id: true, artifactId: true, verdict: true, advisory: true },
  });
  const passes = judgements.length
    ? await db.projectEvent.findMany({
        where: { projectId: { in: ids }, type: EVENT.AUTOPILOT_ACTION, AND: [{ data: { path: ['action'], equals: 'APPROVED' } }, { data: { path: ['segment'], equals: true } }] },
        select: { data: true },
      })
    : [];
  const passed = new Set([...passes.map((p) => (p.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string'), ...owned]);
  const reopened = await reopenings(db, snap.episode.frameProjectId);
  const out: SegmentMark[] = [];
  const advised: AdvisedRender[] = [];
  for (const s of open) {
    const r = newest.get(s.storyProjectId!);
    if (!r) continue;
    // The render's input is the story's current approved narration: one made from an earlier narration (the story was
    // narrated again since, or has no approved narration now) waits for the render of this one.
    const key = snap.candidates.find((c) => c.id === s.candidateId)?.key;
    const voice = key ? view.stories.get(key)?.voice : undefined;
    if (!voice || r.voiceAssemblyId !== voice.id) continue;
    // Rule (a): a story reopened for a fix is rendered again before its segment is marked; its earlier render does not count.
    const at = reopened.get(s.storyProjectId!);
    if (at && r.createdAt.getTime() <= at.getTime()) continue;
    const j = judgements.find((x) => x.artifactId === r.id && passed.has(x.id));
    if (!j) {
      // L0-EP: the Judge only advised on it, and nobody kept it yet: its owner decides it (decideProducing's render
      // hold), unless they answered that hold already or something runs on the story (a render again, say).
      const m = snap.members.find((x) => x.projectId === s.storyProjectId);
      if (!m || m.archived || m.activeJobs.length) continue;
      const advice = await renderAdvice({ db }, s.storyProjectId!, r.id);
      if (!advice || resumedFor(snap, `${MEMBER_ESCALATED}${s.storyProjectId!}:${advice.eventId}`)) continue;
      advised.push({ projectId: s.storyProjectId!, candidateKey: key ?? '?', title: m.title, segmentKey: s.segmentKey, renderId: r.id, eventId: advice.eventId, judgementId: advice.judgementId, verdict: advice.verdict, summary: advice.summary });
      continue;
    }
    const report = (r.report ?? {}) as { durationMs?: unknown; narrationOffsetMs?: unknown };
    const reported = Number(report.durationMs);
    const offset = Number(report.narrationOffsetMs);
    out.push({
      segmentId: s.id,
      segmentKey: s.segmentKey,
      candidateKey: key ?? '?',
      projectId: s.storyProjectId!,
      renderId: r.id,
      assetId: r.assetId!,
      judgementId: j.id,
      durationMs: Number.isInteger(reported) && reported > 0 ? reported : (r.asset?.durationMs ?? 0),
      narrationOffsetMs: Number.isInteger(offset) && offset >= 0 ? offset : 0,
      // Kept by the owner, not passed: a render the Judge would not pass, or one it only advised on (L0-EP).
      ...(owned.includes(j.id) && (j.advisory || j.verdict !== 'PASS') ? { kept: true as const, ...(j.advisory ? { advised: j.verdict } : {}) } : {}),
    });
  }
  return { marks: out, advised };
}

/**
 * The render hold of a story the Judge only advised on (L0-EP): its owner keeps the render as the story in the episode
 * (ACCEPT: EpisodeService.acceptRender reads the advice from the key as it reads an escalation, and PRODUCING marks the
 * segment from it), or re-plans it on its storyboard page and renders it again (CONTINUE; the new render's advice
 * asks again). Kind config, code render-escalated, as the Autopilot's own render escalation (KI-360).
 */
export function advisedRenderHold(a: AdvisedRender): HoldSpec {
  return {
    kind: 'config',
    code: 'render-escalated',
    key: `${MEMBER_ESCALATED}${a.projectId}:${a.eventId}`,
    message: `Story ${a.candidateKey} "${a.title}" is rendered: keep it as the story in the episode, or re-plan it on its storyboard page and render it again. The Judge only advised on it (${a.verdict}): ${a.summary}`.slice(0, 1900),
    choices: [
      { action: 'ACCEPT', label: `Keep ${a.candidateKey}'s render as it is` },
      { action: 'CONTINUE', label: `Go on: I re-planned ${a.candidateKey} on its storyboard page` },
    ],
  };
}

async function blockTexts(db: Database, scriptId: string): Promise<string[]> {
  const blocks = await db.scriptBlock.findMany({ where: { scriptId }, select: { text: true, sortOrder: true, narration: { select: { scene: { select: { sequenceNumber: true } } } } } });
  blocks.sort((a, b) => (a.narration.scene.sequenceNumber ?? 0) - (b.narration.scene.sequenceNumber ?? 0) || a.sortOrder - b.sortOrder);
  return blocks.map((b) => b.text.replace(/\s+/g, ' ').trim());
}

const edges = (t: readonly string[]) => [...t.slice(0, 2), ...t.slice(Math.max(2, t.length - 2))];

/** The frame's stories whose approved script moved on since it was written (§7.3), and whether the frame is affected. */
export async function frameStaleness(db: Database, snap: EpisodeSnapshot, view: ProductionView, script: { id: string; meta: EpisodeScriptMeta }): Promise<StaleFact[]> {
  const out: StaleFact[] = [];
  const segments = view.segments;
  const seqOf = (key: string) => script.meta.parts.find((p) => p.key === key)?.seq ?? null;
  for (const s of script.meta.stories) {
    const fact = [...view.stories.values()].find((f) => f.projectId === s.projectId);
    if (!fact?.script || fact.script.version === s.scriptVersion) continue;
    const reasons: string[] = [];
    if (JSON.stringify(edges(await blockTexts(db, s.scriptId))) !== JSON.stringify(edges(await blockTexts(db, fact.script.id)))) reasons.push(`${s.key}'s opening or closing blocks changed (the hook and payoff its transitions bridge)`);
    const cites = await db.scriptBlockClaim.findMany({ where: { block: { scriptId: script.id }, claim: { dossier: { projectId: s.projectId } } }, select: { claimId: true, claim: { select: { claimKey: true } }, block: { select: { narration: { select: { scene: { select: { sequenceNumber: true } } } } } } } });
    const now = new Set((await db.scriptBlockClaim.findMany({ where: { block: { scriptId: fact.script.id } }, select: { claimId: true } })).map((c) => c.claimId));
    const lost = [...new Set(cites.filter((c) => !now.has(c.claimId)).map((c) => `${s.key}:${c.claim.claimKey}`))];
    if (lost.length) reasons.push(`claims it cites are no longer in ${s.key}'s script (${lost.join(', ')})`);
    const at = segments.find((x) => x.segmentKey === s.key);
    const sections = new Set<number>();
    if (at) {
      for (const n of segments.filter((x) => x.role !== 'STORY' && Math.abs(x.position - at.position) === 1)) {
        const seq = seqOf(n.segmentKey);
        if (seq !== null) sections.add(seq);
      }
    }
    const cold = seqOf('COLD_OPEN');
    if (cold !== null && cites.some((c) => c.block.narration.scene.sequenceNumber === cold)) sections.add(cold);
    out.push({
      key: `frame-stale:${script.id}:${s.key}:${fact.script.id}`,
      segmentKey: s.key,
      candidateKey: fact.candidateKey,
      projectId: s.projectId,
      fromVersion: s.scriptVersion,
      toVersion: fact.script.version,
      stale: reasons.length > 0 && sections.size > 0,
      reasons,
      sections: [...sections].sort((a, b) => a - b),
    });
  }
  return out;
}

/** What PRODUCING reads beyond the snapshot. One query at a time. */
export async function loadFrameFacts(db: Database, snap: EpisodeSnapshot, view: ProductionView): Promise<FrameFacts> {
  const e = snap.episode;
  const project = await db.project.findUnique({ where: { id: e.frameProjectId }, select: { failedFromStatus: true } });
  const rows = await db.job.findMany({ where: { projectId: e.frameProjectId, type: { in: ['SCRIPT', 'VOICE', 'EPISODE_FRAME_RENDER'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, type: true, status: true, input: true, error: true, createdAt: true } });
  const jobs: FrameJobFact[] = rows.map((j) => {
    const input = (j.input ?? {}) as { orderVersion?: unknown; episodeFrame?: { orderVersion?: unknown } };
    const v = Number(j.type === 'SCRIPT' ? input.episodeFrame?.orderVersion : j.type === 'EPISODE_FRAME_RENDER' ? input.orderVersion : NaN);
    return { id: j.id, type: j.type as FrameJobFact['type'], status: j.status, orderVersion: Number.isInteger(v) ? v : null, error: j.error, createdAt: j.createdAt };
  });
  let script: FrameFacts['script'] = null;
  const approved = await db.script.findMany({ where: { projectId: e.frameProjectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, version: true, content: true } });
  for (const row of approved) {
    const meta = EpisodeScriptMeta.safeParse((row.content as { episode?: unknown } | null)?.episode);
    if (meta.success && meta.data.episodeId === e.id && meta.data.orderVersion === e.orderVersion) {
      script = { id: row.id, version: row.version, meta: meta.data };
      break;
    }
  }
  const voice = script ? await db.voiceAssembly.findFirst({ where: { projectId: e.frameProjectId, scriptId: script.id, status: 'APPROVED', complete: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, totalDurationMs: true, createdAt: true } }) : null;
  const stale = script ? await frameStaleness(db, snap, view, script) : [];
  const checked = stale.length ? await db.projectEvent.findMany({ where: { projectId: e.frameProjectId, type: FRAME_STALENESS_CHECKED }, select: { data: true } }) : [];
  const storyMarkedAt = new Map<string, Date>();
  const marked = await db.projectEvent.findMany({ where: { projectId: e.frameProjectId, type: EPISODE_SEGMENT_RENDERED, data: { path: ['episodeId'], equals: e.id } }, select: { data: true, createdAt: true } });
  for (const m of marked) {
    const renderId = (m.data as { renderId?: unknown } | null)?.renderId;
    if (typeof renderId !== 'string') continue;
    const at = storyMarkedAt.get(renderId);
    if (!at || at.getTime() < m.createdAt.getTime()) storyMarkedAt.set(renderId, m.createdAt);
  }
  let capUsd: number | null = null;
  let capProblem: string | null = null;
  try {
    capUsd = await frameCapUsd(db, e.id);
  } catch (err) {
    if (!(err instanceof EpisodeBudgetUnreadableError)) throw err;
    capProblem = err.message;
  }
  // L0-FRAME: the channel's level, as qa.ts reads it (a paused or archived channel acts on nothing by itself: L0).
  const channel = await db.channel.findUnique({ where: { id: e.channelId }, select: { status: true, autonomyLevel: true } });
  const level: AutonomyLevel = channel?.status === 'ACTIVE' ? channel.autonomyLevel : 'L0';
  return {
    failedFromStatus: project?.failedFromStatus ?? null,
    jobs,
    script,
    voice,
    stale,
    checkedStale: checked.map((c) => (c.data as { key?: unknown } | null)?.key).filter((k): k is string => typeof k === 'string'),
    spentUsd: await spentUsd(db, e.frameProjectId),
    scriptEstimateUsd: await stepEstimateUsd(db, e.frameProjectId, 'SCRIPT'),
    storyMarkedAt,
    capUsd,
    capProblem,
    level,
    ...(level === 'L0' ? { review: await frameReview(db, snap), narration: script ? await frameNarration(db, e.frameProjectId, script.id) : null } : {}),
  };
}

/** L0-FRAME: the newest frame script under review, when it was written for the order in force (null: none). */
async function frameReview(db: Database, snap: EpisodeSnapshot): Promise<FrameFacts['review']> {
  const e = snap.episode;
  const row = await db.script.findFirst({ where: { projectId: e.frameProjectId, status: 'IN_REVIEW' }, orderBy: { version: 'desc' }, select: { id: true, version: true, content: true, qualityPassed: true } });
  const meta = row ? EpisodeScriptMeta.safeParse((row.content as { episode?: unknown } | null)?.episode) : null;
  return row && meta?.success && meta.data.episodeId === e.id && meta.data.orderVersion === e.orderVersion ? { id: row.id, version: row.version, qualityPassed: row.qualityPassed } : null;
}

/**
 * L0-FRAME: the approved frame script's narration as the VOICE gate reads it (modules/voice gate.ts): the newest whole
 * (FULL) run of the script, and its newest assembly. RECORDED: that assembly covers the whole script (it waits for its
 * approval); PART: something of the script is voiced, not the whole; NONE: nothing is.
 */
async function frameNarration(db: Database, frameProjectId: string, scriptId: string): Promise<FrameNarration> {
  const run = await db.voiceRun.findFirst({ where: { projectId: frameProjectId, scriptId, kind: 'FULL' }, orderBy: { number: 'desc' }, select: { id: true } });
  const assembly = run ? await db.voiceAssembly.findFirst({ where: { runId: run.id }, orderBy: { version: 'desc' }, select: { id: true, complete: true } }) : null;
  if (assembly?.complete) return { state: 'RECORDED', assemblyId: assembly.id };
  const any = run ?? (await db.voiceRun.findFirst({ where: { projectId: frameProjectId, scriptId }, select: { id: true } }));
  return any ? { state: 'PART' } : { state: 'NONE' };
}

async function loadProducing(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<ProducingExtra> {
  const { db } = ctx;
  const view = await loadProductionView(db, snap);
  const turn = renderTurnWaiting(snap, view);
  if (turn.length) ctx.nudgeMembers(turn, "the episode's render turn is free");
  const { marks, advised } = await storyRenderFacts(db, snap, view);
  // Catalogue rows: a story marked now, or rendered (carried over, or marked before a crash) with its row missing or behind.
  const rendered = view.segments.filter((s) => s.role === 'STORY' && s.status === 'RENDERED' && s.storyProjectId && s.animationRenderId).map((s) => ({ projectId: s.storyProjectId!, renderId: s.animationRenderId! }));
  const wanted = await staleCatalogue(db, [...rendered, ...marks.map((m) => ({ projectId: m.projectId, renderId: m.renderId }))]);
  const catalogue: CatalogueEntry[] = [];
  for (const w of wanted) {
    const facts = await loadCatalogueFacts(db, { channelId: snap.episode.channelId, episodeId: snap.episode.id, projectId: w.projectId, renderId: w.renderId });
    const built = facts ? catalogueEntry(facts) : { missing: ['its render or its candidate'] };
    if ('entry' in built) catalogue.push(built.entry);
    else ctx.logger.warn({ episodeId: snap.episode.id, projectId: w.projectId, missing: built.missing }, 'a rendered story cannot be catalogued: it lacks approved versions');
  }
  return { view, marks, advised, catalogue, frame: await loadFrameFacts(db, snap, view), fix: await loadProducingFix(db, snap) };
}

// ── Applying ─────────────────────────────────────────────────────────────────

/** Whether the episode is still producing the order the decision saw, with no hold. */
async function stillProducing(tx: Prisma.TransactionClient, snap: EpisodeSnapshot, orderVersion: number) {
  const e = await lockEpisode(tx, snap.episode.id);
  return e && e.status === 'PRODUCING' && e.holdReason === null && e.orderVersion === orderVersion ? e : null;
}

async function applySegments(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'SEGMENTS' }>): Promise<Applied> {
  const done = await ctx.db.$transaction(async (tx) => {
    const e = await stillProducing(tx, snap, a.orderVersion);
    if (!e) return null;
    const marked: string[] = [];
    for (const m of a.marks) {
      const moved = await tx.episodeSegment.updateMany({
        where: { id: m.segmentId, orderVersion: a.orderVersion, status: { notIn: ['RENDERED', 'SUPERSEDED'] } },
        data: { status: 'RENDERED', animationRenderId: m.renderId, assetId: m.assetId, inputHash: `render:${m.renderId}`, durationMs: m.durationMs, narrationOffsetMs: m.narrationOffsetMs, error: null },
      });
      if (moved.count !== 1) continue;
      marked.push(m.segmentKey);
      await tx.projectEvent.create({
        data: {
          projectId: e.frameProjectId,
          type: EPISODE_SEGMENT_RENDERED,
          message: `${m.segmentKey} (${m.candidateKey}) is rendered for running order v${a.orderVersion}: ${m.kept ? (m.advised ? `the owner kept its render (the Judge only advised on it: ${m.advised})` : 'the owner kept its render as it is (the Judge would not pass it)') : 'its render passed the Judge'} (${(m.durationMs / 1000).toFixed(1)} s)`,
          data: json({ episodeId: e.id, orderVersion: a.orderVersion, segmentKey: m.segmentKey, candidateKey: m.candidateKey, projectId: m.projectId, renderId: m.renderId, assetId: m.assetId, judgementId: m.judgementId, durationMs: m.durationMs, narrationOffsetMs: m.narrationOffsetMs }),
        },
      });
    }
    const written: string[] = [];
    for (const entry of a.catalogue) if ((await upsertCatalogue(tx, entry)) !== 'unchanged') written.push(entry.storyKey);
    return { marked, written };
  });
  if (!done) return { wait: 'the episode changed meanwhile' };
  if (!done.marked.length && !done.written.length) return { wait: 'the segments and the catalogue were written already' };
  ctx.logger.info({ episodeId: snap.episode.id, marked: done.marked, catalogued: done.written }, 'the Director marked story segments rendered and wrote the catalogue');
  return 'did';
}

async function applyFrameScript(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'FRAME_SCRIPT' }>): Promise<Applied> {
  const scripts = ctx.deps.scripts;
  if (!scripts) return { hold: scriptsMissingHold("write the frame's script") };
  if (!(await ctx.renewLease())) return { wait: "the lease was lost before the frame's script was asked for" };
  try {
    await scripts.generateFrameScript(snap.episode.frameProjectId, { episodeId: snap.episode.id, orderVersion: a.orderVersion }, DIRECTOR_ACTOR);
  } catch (err) {
    if (err instanceof ConflictError) return { wait: `refused: the frame's script cannot be asked for now: ${err.message}` };
    throw err;
  }
  return 'did';
}

async function applyStaleness(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'FRAME_STALENESS' }>): Promise<Applied> {
  const { fact } = a;
  if (fact.stale) {
    const scripts = ctx.deps.scripts;
    if (!scripts) return { hold: scriptsMissingHold("revise the frame's script") };
    if (!(await ctx.renewLease())) return { wait: "the lease was lost before the frame's revision was asked for" };
    try {
      await scripts.reviseScript(
        snap.episode.frameProjectId,
        { baseVersion: a.baseVersion, sections: fact.sections, brief: `${fact.segmentKey}'s script was revised (v${fact.fromVersion} to v${fact.toVersion}) after this frame was written: ${fact.reasons.join('; ')}. Rewrite these parts so they bridge and cite the story as it now stands.` },
        DIRECTOR_ACTOR,
      );
    } catch (err) {
      if (err instanceof ConflictError) return { wait: `refused: the frame's revision cannot be asked for now: ${err.message}` };
      throw err;
    }
  }
  const e = snap.episode;
  await ctx.db.projectEvent.create({
    data: {
      projectId: e.frameProjectId,
      type: FRAME_STALENESS_CHECKED,
      message: `${fact.segmentKey} (${fact.candidateKey}) script v${fact.fromVersion} → v${fact.toVersion}: ${fact.stale ? `the frame's section${fact.sections.length === 1 ? '' : 's'} ${fact.sections.join(', ')} ${fact.sections.length === 1 ? 'is' : 'are'} revised (${fact.reasons.join('; ')})` : fact.reasons.length ? `nothing of the frame is revised (${fact.reasons.join('; ')}, in no part next to it)` : 'the frame is not affected'}`.slice(0, 2000),
      data: json({ episodeId: e.id, orderVersion: e.orderVersion, key: fact.key, frameScriptId: a.frameScriptId, segmentKey: fact.segmentKey, candidateKey: fact.candidateKey, projectId: fact.projectId, fromVersion: fact.fromVersion, toVersion: fact.toVersion, stale: fact.stale, reasons: fact.reasons, sections: fact.sections }),
    },
  });
  return 'did';
}

async function applyFrameRender(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'FRAME_RENDER' }>): Promise<Applied> {
  type Queued = Awaited<ReturnType<DirectorCtx['projects']['enqueueJob']>>;
  const done = await ctx.db.$transaction(async (tx): Promise<{ wait: string } | { hold: HoldSpec } | { job: Queued | null }> => {
    const e = await stillProducing(tx, snap, a.orderVersion);
    if (!e) return { wait: 'the episode changed meanwhile' };
    // Never a superseded order: the order in force, re-read under the episode's lock.
    const superseded = await tx.episodeSegment.count({ where: { episodeId: e.id, orderVersion: a.orderVersion, status: 'SUPERSEDED' } });
    if (superseded) return { wait: `running order v${a.orderVersion} was superseded` };
    const ensured = await ctx.ensureJob({ projectId: e.frameProjectId, type: 'EPISODE_FRAME_RENDER', input: { episodeId: e.id, orderVersion: a.orderVersion }, key: { orderVersion: a.orderVersion } }, tx);
    if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, 'the frame render') };
    return { job: ensured.created ? (ensured.job as Queued) : null };
  });
  if (!('job' in done)) return done;
  if (done.job) await ctx.projects.jobQueued(done.job);
  return 'did';
}

export async function applyProducing(ctx: DirectorCtx, snap: EpisodeSnapshot, action: ProducingAction, x: ProducingExtra): Promise<Applied> {
  switch (action.kind) {
    case 'RECONCILE':
      return applyReconcile(ctx, action);
    case 'RELEASE_STANDBY':
      return applyReleaseStandby(ctx, snap, action);
    case 'RUNTIME':
      return applyRuntime(ctx, snap, x.view, action, orderedStories(snap, x.view) ?? []);
    case 'SEGMENTS':
      return applySegments(ctx, snap, action);
    case 'FRAME_SCRIPT':
      return applyFrameScript(ctx, snap, action);
    case 'FRAME_STALENESS':
      return applyStaleness(ctx, snap, action);
    case 'FRAME_RENDER':
      return applyFrameRender(ctx, snap, action);
    case 'FIX':
      return x.fix ? applyFix(ctx, snap, x.fix, action.fix) : { wait: "the cut's fix was not read" };
  }
}

/** Its waits kept for the dashboard and watched for a stall (waiting.ts). */
export const producing = watched<ProducingAction, ProducingExtra>({ load: loadProducing, decide: decideProducing, apply: applyProducing });
