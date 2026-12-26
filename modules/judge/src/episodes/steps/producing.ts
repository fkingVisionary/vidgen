import { EPISODE_STORY_REOPENED, EpisodeScriptMeta, FRAME_STALENESS_CHECKED, PRESENTER_SET_KEYS, TransitionError, aimWords, ownerFixes, type AutonomyLevel, type JobStatus, type ProjectStatus, type RuntimeCheck } from '@docengine/core';
import { APPROVED_WHOLE_BOARD, type Database, type Prisma } from '@docengine/database';
import { ConflictError, EVENT, NotFoundError } from '@docengine/pipeline';
import { budgetCheck, spentUsd, stepEstimateUsd } from '../../budget.ts';
import { EpisodeBudgetUnreadableError, frameCapUsd } from '../budget.ts';
import { catalogueEntry, loadCatalogueFacts, staleCatalogue, upsertCatalogue, type CatalogueEntry } from '../catalogue.ts';
import { DIRECTOR_ACTOR, lockEpisode, startRefusal, type Applied, type Decision, type DirectorCtx, type EpisodeSnapshot, type HoldSpec, type ResumeSnap } from '../director-ctx.ts';
import { EPISODE_SEGMENT_RENDERED, loadProductionView, orderTells, recordedCheck, reopenings, standbyOf, type ProductionView } from '../production-facts.ts';
import { alreadyAccepted, frameCheck, runtimeCheckKey, storySec } from '../runtime.ts';
import { askForRender, centsUp, grantFor } from '../fix-routes.ts';
import { applyFix, grantAnswer, loadProducingFix, producingFixDecision, type FinishState, type FixAction } from './assembling.ts';
import { applyReconcile, decideReconcile, liveStories, type ReconcileAction } from './commissioning.ts';
import {
  EPISODE_RENDER_ACCEPTED,
  MEMBER_ESCALATED,
  NEW_VIDEO_MEANT,
  STORY_EARLIER,
  STORY_RENDER,
  STORY_RENDER_BUDGET,
  cannotStartHold,
  fixThis,
  offerAgain,
  renderAgainAsked,
  replanLabel,
  resumedFor,
  storyFix,
  unmadeHold,
  unreadableBudgetHold,
} from './common.ts';
import { firstWatchOfKey } from './first-story.ts';
import { frameOwnerHold, type FrameNarration } from './frame-l0.ts';
import { atItsRender, renderAdvice, renderFacts, scenesOf } from './made.ts';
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
 *      once the frame is narrated (outside the window: the owner, `runtime`, unless they already went on at that
 *      length for this order: alreadyAccepted, KI-979). The frame's script and its revision are
 *      paid from the frame's cap (frameCapUsd): each is checked against it before it starts (its SCRIPT estimate), and
 *      held `budget` when it does not fit. That hold's choice names what the step is short of, and the owner's "go on"
 *      grants the frame exactly that for the one step (one answer, one grant, as QA's budget holds: grantAnswer): nothing
 *      else raises the frame's cap, so a hold that only waited for it came straight back at every "go on". A frame
 *      script job FAILED holds `job-failed` ("Try it again": the job's own retry), a CANCELLED one too ("Write it again");
 *   5. once every story segment is RENDERED and the frame narrated: the frame render (EPISODE_FRAME_RENDER for the
 *      order in force, under the frame's cap, frameCapUsd), ensured once. Its jobs are read before anything else: a
 *      live one is waited for; the newest one FAILED or CANCELLED holds the episode (job-failed, "Render it again"),
 *      even with the parts still RENDERED from an earlier render. It is asked for again when the frame was narrated
 *      again after its last render, or when a story's segment was marked RENDERED with a new render after it (a
 *      reopened story rendered again: the cold open's clips and the transitions' stills follow the story's render;
 *      the job renders only the parts whose input changed). Asked once per such change. A frame that has spent its cap
 *      is held `budget` before the render starts; the owner's "go on" grants it what its presenter pictures may cost
 *      at most (FRAME_RENDER_SETS_CEILING_USD) over what it has spent, and the render starts;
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
  /** PHONE-5: the drawings it was made without, in a sentence (absent or null: none, or its report does not say). */
  missing?: string | null;
  /** KI-984: the owner's words of a fix whose render came to nothing, so this one is theirs to keep again. */
  unmade?: { words: string };
}

/** A story whose finished render its owner wants made again with their words (KI-984, common.ts storyFix). */
export interface StoryRenderAgain {
  projectId: string;
  candidateKey: string;
  title: string;
  /** The finished render their words are about, and the event it is kept from (the hold's key names it). */
  renderId: string;
  eventId: string;
  words: string;
  change: Pick<ResumeSnap, 'id' | 'createdAt'>;
}

/** A story taken out of the episode for a new video its owner asked for, which was not made (DIRECTOR-4). */
export interface EarlierVideo {
  projectId: string;
  candidateKey: string;
  title: string;
  /** The EPISODE_STORY_REOPENED event of their tap. */
  reopenedId: string;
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
  /**
   * KI-937: the frame's newest script, when a person rejected it (their notes, as the approval keeps them). The frame
   * went back to SCRIPT_DRAFT with nothing started: only its owner's "write them again" writes it anew (null or absent:
   * its newest script is not a rejected one, or it was not read).
   */
  rejected?: { id: string; version: number; notes: string | null } | null;
  /** What a VOICE job of the frame is reckoned to cost (stepEstimateUsd; absent: not read). */
  voiceEstimateUsd?: number;
  /**
   * KI-937: how many of the presenter's sets the channel's library does not hold approved yet. The frame render pays
   * for those (a picture and its check, FRAME_RENDER_SETS_CEILING_USD at most in all); with every set approved it pays
   * for nothing (absent: not read).
   */
  setsOwed?: number;
}

export interface ProducingExtra {
  view: ProductionView;
  marks: SegmentMark[];
  /** L0-EP: the stories' finished renders the Judge only advised on and nobody kept yet (absent: none read). */
  advised?: AdvisedRender[];
  /** KI-984: the stories to render again as their owner asked, and those whose new video was not made (absent: none). */
  again?: StoryRenderAgain[];
  earlier?: EarlierVideo[];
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
  | ({ kind: 'FRAME_SCRIPT'; orderVersion: number; notes?: string; rewind?: true } & FrameGrant)
  | ({ kind: 'FRAME_RETRY'; jobId: string; step: 'script' | 'narration' } & FrameGrant)
  | ({ kind: 'FRAME_STALENESS'; fact: StaleFact; frameScriptId: string; baseVersion: number } & FrameGrant)
  | ({ kind: 'FRAME_RENDER'; orderVersion: number } & FrameGrant)
  | ({ kind: 'RENDER_AGAIN' } & StoryRenderAgain)
  | { kind: 'FIX'; fix: FixAction };

/**
 * The owner's answer to a frame budget hold, carried by the step it lets go on: the amount the hold's choice named is
 * granted to the frame first (grantFor: checked against the episode's cap, recorded with the hold's key).
 */
export interface FrameGrant {
  grantUsd?: number;
  holdKey?: string;
}

/**
 * What one frame render may spend on presenter pictures (USD), its only paid calls that can stop it:
 * @docengine/episode-media's DEFAULT_MAX_SET_COST_USD (no deployment sets another; the judge package does not depend on
 * episode-media, and l0-frame.test.ts reads that the two agree).
 */
export const FRAME_RENDER_SETS_CEILING_USD = 0.5;

const ACTIVE: readonly JobStatus[] = ['QUEUED', 'RUNNING'];
const minutes = (s: number) => `${(s / 60).toFixed(1).replace(/\.0$/, '')} min`;
const usd = (n: number) => `$${n.toFixed(2)}`;
const list = (keys: readonly string[]) => (keys.length === 1 ? `${keys[0]} is` : `${keys.join(', ')} are`);
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/**
 * A frame job's failure, as the owner sees it. KI-937: its choice says what trying the step again may cost (`price`:
 * " (about $2.00)", or a ceiling's " (up to $0.50)"; none: it is free, or its price is not known).
 */
function frameJobHold(kind: 'script' | 'narration' | 'render', job: Pick<FrameJobFact, 'id' | 'error'> & { status?: JobStatus } | null, key: string, v: number, o: { label?: string; price?: string } = {}): HoldSpec {
  const what = kind === 'script' ? `The frame's script for running order v${v}` : kind === 'narration' ? "The frame's narration" : `The frame render of running order v${v}`;
  return {
    kind: 'job-failed',
    code: 'job-failed',
    key,
    message: `${what} ${job?.status === 'CANCELLED' ? 'was cancelled' : 'failed'}${job?.error ? `: ${job.error.slice(0, 600)}` : ''}`,
    choices: [{ action: 'CONTINUE', label: `${o.label ?? (kind === 'render' ? 'Render it again' : kind === 'script' ? 'Write it again' : 'Try it again')}${o.price ?? ''}` }],
  };
}

/** " (about $2.00)": what a paid step is reckoned to cost, as its choice says it (nothing for none known). */
const about = (n: number | null | undefined) => (n && n > 0 ? ` (about ${usd(n)})` : '');

/** The owner's own "go on" to the hold with `key`: never the Director's clearing of a hold the facts answered. */
function ownerSaid(snap: Pick<EpisodeSnapshot, 'resumes'>, key: string) {
  return snap.resumes.filter((r) => r.escalationKey === key && r.action === 'CONTINUE' && r.by !== DIRECTOR_ACTOR).at(-1) ?? null;
}

/** The keys of the frame holds the frame's own status answers (frameFactsAnswered). */
const FRAME_FAILED = 'frame-failed:';
const FRAME_RETRY_REFUSED = 'frame-retry-refused:';
const FRAME_SCRIPT_REJECTED = 'frame-script-rejected:';

/**
 * KI-937 (H1): the owner turned the frame's script down, so the frame is back at SCRIPT_DRAFT with nothing started. The
 * hold says so and offers to write it again, at what a frame script is reckoned to cost; nothing is written until the
 * owner taps it.
 */
function frameRejectedHold(f: Pick<FrameFacts, 'scriptEstimateUsd'>, r: NonNullable<FrameFacts['rejected']>, v: number): HoldSpec {
  return {
    kind: 'config',
    code: 'frame-script-rejected',
    key: `${FRAME_SCRIPT_REJECTED}${r.id}`,
    message: `The frame's script v${r.version} for running order v${v} was rejected (${r.notes ? 'with notes' : 'no notes'}), and nothing was started since: it is written again only when the owner asks`,
    choices: [{ action: 'CONTINUE', label: `Write them again${about(f.scriptEstimateUsd)}` }],
    numbers: { estimateUsd: f.scriptEstimateUsd },
  };
}

/**
 * KI-937 (H2): the retry of the frame's failed job was refused (the project page's own Retry would be too). The owner
 * is sent to the frame's page, where the step is started again, and the hold goes once the frame has left FAILED.
 */
function frameRetryRefusedHold(a: { jobId: string; step: 'script' | 'narration' }, why: string): HoldSpec {
  return {
    kind: 'job-failed',
    code: 'frame-retry-refused',
    key: `${FRAME_RETRY_REFUSED}${a.jobId}`,
    message: `The frame's ${a.step} could not be tried again from here: ${why.slice(0, 600)}`,
    choices: [{ action: 'CONTINUE', label: 'Go on: I tried it again there' }],
  };
}

/**
 * A hold about the frame's failed step or its rejected script, when the frame itself answered it since (null: it has
 * not, or the hold is not one of them): the frame left FAILED (its step was tried again on its own page), or it left
 * SCRIPT_DRAFT or its script is being written (it was asked for there). The Director clears the hold itself
 * (DirectorCtx.clearAnsweredHold) and decides again; its clearing is never read as the owner's tap (ownerSaid).
 */
export function frameFactsAnswered(snap: Pick<EpisodeSnapshot, 'frame' | 'escalations' | 'episode'>): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  if (!escalation) return null;
  const { status, activeJobs } = snap.frame;
  const failed = escalation.key.startsWith(FRAME_FAILED) || escalation.key.startsWith(FRAME_RETRY_REFUSED);
  if (failed && status !== 'FAILED') return { escalationId: escalation.id, heldAt, why: `the presenter's failed step was tried again on its own page (it is at ${status} now)` };
  if (escalation.key.startsWith(FRAME_SCRIPT_REJECTED) && (status !== 'SCRIPT_DRAFT' || activeJobs.includes('SCRIPT'))) {
    return { escalationId: escalation.id, heldAt, why: `the presenter's lines were asked for again on their own page (${activeJobs.includes('SCRIPT') ? 'they are being written' : `it is at ${status} now`})` };
  }
  return null;
}

/**
 * The frame's cap before a SCRIPT job of its own starts (the frame's script, or its revision for a changed story): its
 * spend plus the SCRIPT estimate within frameCapUsd (null: it fits). Its choice names what the step is short of, to the
 * cent (`grantUsd`): the owner's "go on" grants the frame that (frameGrantOf). The grant raises the cap, and so the key:
 * the next shortfall asks again.
 */
export function frameScriptBudgetHold(f: Pick<FrameFacts, 'spentUsd' | 'scriptEstimateUsd' | 'capUsd' | 'capProblem'>, what: string, to: string, key: string): HoldSpec | null {
  if (f.capUsd === null) return unreadableBudgetHold(f.capProblem ?? "the frame's grants cannot be read");
  const b = budgetCheck(f.spentUsd, f.scriptEstimateUsd, f.capUsd, what, "the frame's cap");
  if (b.ok) return null;
  const after = f.spentUsd + f.scriptEstimateUsd;
  const need = centsUp(after - f.capUsd);
  return {
    kind: 'budget',
    code: 'budget',
    key: `${key}:${f.capUsd}`,
    message: `${what} (about ${usd(f.scriptEstimateUsd)}) would take the frame's spend to ${usd(after)}, over its cap of ${usd(f.capUsd)} (its reserve and grants; ${usd(f.spentUsd)} spent so far). Grant the frame more to ${to}`,
    choices: [{ action: 'CONTINUE', label: `Grant the frame ${usd(need)} and ${to}` }],
    numbers: { spentUsd: b.spentUsd, estimateUsd: f.scriptEstimateUsd, capUsd: f.capUsd, grantUsd: need },
  };
}

/**
 * The owner's "go on" to a frame budget hold whose choice names its amount, while no grant was booked for it since
 * (grantAnswer: one answer, one grant): the grant its step carries. Null: not answered yet, or answered and granted.
 */
function frameGrantOf(snap: EpisodeSnapshot, x: Pick<ProducingExtra, 'fix'>, hold: HoldSpec): Required<FrameGrant> | null {
  const grantUsd = hold.numbers?.grantUsd ?? 0;
  return grantUsd > 0 && grantAnswer(snap, { grants: x.fix?.grants ?? [] }, hold.key) ? { grantUsd, holdKey: hold.key } : null;
}

/**
 * The frame's script asked for (the order in force), within the frame's cap: its hold when it does not fit, the grant
 * its owner's "go on" named when they gave it. `notes`: the owner's words for the writer; `rewind`: the frame leaves its
 * narration of an earlier script first.
 */
function writeFrameScript(snap: EpisodeSnapshot, x: Pick<ProducingExtra, 'frame' | 'fix'>, why: string, more: { notes?: string; rewind?: true } = {}): Decision<ProducingAction> {
  const v = snap.episode.orderVersion;
  const hold = frameScriptBudgetHold(x.frame, `Writing the frame's script for running order v${v}`, 'write it', `frame-grant:script:v${v}`);
  if (!hold) return { kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: v, ...more }, why };
  const grant = frameGrantOf(snap, x, hold);
  return grant ? { kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: v, ...more, ...grant }, why: `the owner granted the frame ${usd(grant.grantUsd)} for it: ${why}` } : { kind: 'hold', hold };
}

/**
 * KI-937 (H1): the frame at SCRIPT_DRAFT with nothing running and its newest script rejected by a person (null: it is
 * not). Held until the owner taps "Write them again"; then the script is written anew for the order in force, with
 * their notes as the writer's brief, within the frame's cap like its first writing.
 */
function frameRejected(snap: EpisodeSnapshot, x: Pick<ProducingExtra, 'frame' | 'fix'>): Decision<ProducingAction> | null {
  const f = x.frame;
  if (snap.frame.status !== 'SCRIPT_DRAFT' || !f.rejected) return null;
  if (snap.frame.activeJobs.includes('SCRIPT') || f.jobs.some((j) => j.type === 'SCRIPT' && ACTIVE.includes(j.status))) return null;
  const hold = frameRejectedHold(f, f.rejected, snap.episode.orderVersion);
  if (!ownerSaid(snap, hold.key)) return { kind: 'hold', hold };
  const notes = f.rejected.notes?.trim().slice(0, 5000);
  return writeFrameScript(snap, x, `the owner turned the frame's script v${f.rejected.version} down and asked for it to be written again`, notes ? { notes } : {});
}

/**
 * KI-937 (H2): the frame FAILED at its script or its narration. The owner's "try it again" retries the failed job as the
 * frame's own page does (ProjectService.retryJob, which goes on from what the job had saved), at what the step is
 * reckoned to cost and within the frame's cap. Until then, and whenever the retry is refused, the episode stays held and
 * says so: never a wait nobody ends.
 */
function frameFailed(snap: EpisodeSnapshot, x: Pick<ProducingExtra, 'frame' | 'fix'>): Decision<ProducingAction> {
  const f = x.frame;
  const v = snap.episode.orderVersion;
  const step = f.failedFromStatus === 'SCRIPT_DRAFT' ? 'script' : 'narration';
  const failures = f.jobs.filter((j) => j.status === 'FAILED' && j.type !== 'EPISODE_FRAME_RENDER');
  const failed = failures.filter((j) => j.type === (step === 'script' ? 'SCRIPT' : 'VOICE')).at(-1) ?? failures.at(-1) ?? f.jobs.filter((j) => j.status === 'FAILED').at(-1) ?? null;
  const key = `${FRAME_FAILED}${f.failedFromStatus ?? 'unknown'}:${failed?.id ?? 'none'}`;
  const estimateUsd = step === 'script' ? f.scriptEstimateUsd : (f.voiceEstimateUsd ?? 0);
  if (!failed || !ownerSaid(snap, key)) return { kind: 'hold', hold: frameJobHold(step, failed, key, v, { label: failed ? 'Try it again' : 'Go on: I tried it again on its page', price: failed ? about(estimateUsd) : '' }) };
  const short = estimateUsd > 0 ? frameScriptBudgetHold({ ...f, scriptEstimateUsd: estimateUsd }, `Trying the frame's ${step} again`, 'try it again', `frame-grant:retry:${failed.id}`) : null;
  const grant = short ? frameGrantOf(snap, x, short) : null;
  if (short && !grant) return { kind: 'hold', hold: short };
  const why = `the owner asked for the frame's ${step} to be tried again`;
  return { kind: 'act', action: { kind: 'FRAME_RETRY', jobId: failed.id, step, ...grant }, why: grant ? `the owner granted the frame ${usd(grant.grantUsd)} for it: ${why}` : why };
}

/**
 * The frame lane's next step, or null when the frame is narrated and checked (ready for its render). At L0 (L0-FRAME,
 * KI-640) a wait for the step nobody but the owner takes (the frame's script approved, its lines voiced, its narration
 * approved) is a hold that asks the owner for it instead (frameOwnerHold); above L0 the lane waits for the frame's
 * Autopilot as before.
 */
export function decideFrame(snap: EpisodeSnapshot, x: Pick<ProducingExtra, 'view' | 'frame' | 'fix'>): Decision<ProducingAction> | null {
  const { view, frame: f } = x;
  const v = snap.episode.orderVersion;
  const frameStatus = snap.frame.status;
  if (!f.script) {
    const jobs = f.jobs.filter((j) => j.type === 'SCRIPT' && j.orderVersion === v);
    if (jobs.some((j) => ACTIVE.includes(j.status))) return { kind: 'wait', why: `the frame's script for running order v${v} is being written` };
    const last = jobs.at(-1);
    const write = (why: string, more: { notes?: string; rewind?: true } = {}): Decision<ProducingAction> => writeFrameScript(snap, x, why, more);
    // Its job FAILED (the frame project FAILED with it) or CANCELLED: the owner is asked, never a silent wait. A failed one
    // is tried again, going on from what it saved; there is nothing to retry of a cancelled one, so it is written anew.
    if (last?.status === 'FAILED' && frameStatus === 'FAILED') return frameFailed(snap, x);
    if (last?.status === 'CANCELLED') {
      const key = `frame-script-failed:${last.id}`;
      if (resumedFor(snap, key, 'CONTINUE')) return write(`the owner asked for the frame's script for running order v${v} again`);
      return { kind: 'hold', hold: frameJobHold('script', last, key, v, { price: about(f.scriptEstimateUsd) }) };
    }
    // L0-FRAME: its script under review waits for the owner (nobody else approves it at L0).
    const owner = frameOwnerHold(snap, f, null);
    if (owner) return { kind: 'hold', hold: owner };
    // KI-937 (H1): its script for this order was turned down by the owner: said so, and written again when they ask.
    const rejected = last ? frameRejected(snap, x) : null;
    if (rejected) return rejected;
    if (last) return { kind: 'wait', why: `the frame's script for running order v${v} is with the Judge (its SCRIPT gate) or being revised` };
    if (frameStatus === 'VOICE_GENERATING' || frameStatus === 'VOICE_REVIEW') {
      // KI-937 (M4): at L0 nobody but the owner finishes the narration of the earlier script, and it is of no use to
      // the new order: with nothing recording, it is set aside (the frame goes back to its approved script) and the
      // script is written for the order in force, as it is from any other status. Above L0 the frame's Autopilot
      // finishes it.
      const voicing = snap.frame.activeJobs.includes('VOICE') || f.jobs.some((j) => j.type === 'VOICE' && ACTIVE.includes(j.status));
      if (f.level !== 'L0' || voicing) return { kind: 'wait', why: `the frame's narration of its earlier script finishes before its script is written for running order v${v}` };
      return write(`the running order changed while the frame's narration of its earlier script waited for the owner: it is set aside, and the frame's script is written for running order v${v}`, { rewind: true });
    }
    return write(`the frame's script is written for running order v${v}`);
  }
  const pending = f.stale.find((s) => !f.checkedStale.includes(s.key));
  // The revision is paid from the frame's cap (KI-285): checked before it starts.
  const revisionHold = pending?.stale ? frameScriptBudgetHold(f, `Revising the frame's script for ${pending.candidateKey}'s new script`, 'revise it', `frame-grant:stale:${pending.key}`) : null;
  const revisionGrant = revisionHold ? frameGrantOf(snap, x, revisionHold) : null;
  if (revisionHold && !revisionGrant) return { kind: 'hold', hold: revisionHold };
  if (pending) return { kind: 'act', action: { kind: 'FRAME_STALENESS', fact: pending, frameScriptId: f.script.id, baseVersion: f.script.version, ...revisionGrant }, why: `${pending.candidateKey}'s script moved from v${pending.fromVersion} to v${pending.toVersion} since the frame was written: ${pending.stale ? `the frame's ${pending.reasons.join('; ')}` : 'the frame is not affected'}` };
  if (f.jobs.some((j) => j.type === 'SCRIPT' && ACTIVE.includes(j.status))) return { kind: 'wait', why: "the frame's script is being revised" };
  if (frameStatus === 'FAILED') return frameFailed(snap, x);
  if (frameStatus !== 'VOICE_COMPLETE' || !f.voice) {
    // L0-FRAME: its revision under review, its lines to voice, or its narration to approve wait for the owner.
    const owner = frameOwnerHold(snap, f, f.script);
    if (owner) return { kind: 'hold', hold: owner };
    // KI-937 (H1): its revision was turned down by the owner: said so, and the script written again when they ask.
    const rejected = frameRejected(snap, x);
    if (rejected) return rejected;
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
  const accepted = alreadyAccepted(snap, view, check);
  if (!recorded) return { kind: 'act', action: { kind: 'RUNTIME', key, check, ...(accepted ? { note: accepted } : {}) }, why: `the frame is narrated: the episode measures ${minutes(check.totalSec)}${accepted ? `: ${accepted}` : ''}` };
  if (check.action === 'ESCALATE' && !accepted && !resumedFor(snap, `runtime:${key}`, 'PROCEED')) return { kind: 'hold', hold: frameRuntimeHold(check, key) };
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

  // KI-984: the owner said what to fix on a finished story: it is rendered again with their words, once no story of the
  // episode renders (its turn; the presenter's parts go on meanwhile).
  const asked = x.again?.[0];
  if (asked && !snap.members.some((m) => !m.archived && m.activeJobs.includes('ANIMATION_RENDER'))) {
    return { kind: 'act', action: { kind: 'RENDER_AGAIN', ...asked }, why: `the owner asked for a fix to story ${asked.candidateKey} "${asked.title}"` };
  }

  const frame = decideFrame(snap, x);
  if (frame && frame.kind !== 'wait') return frame;
  // L0-EP: a story's finished render the Judge only advised on waits for its owner to keep it, or to have it made again.
  const owed = x.advised?.[0];
  if (owed) return { kind: 'hold', hold: advisedRenderHold(owed) };
  const back = x.earlier?.[0];
  if (back) return { kind: 'hold', hold: earlierVideoHold(back) };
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
  // KI-937: a render pays only for the presenter's sets the channel's library does not hold approved yet.
  const setsOwed = (x.frame.setsOwed ?? 0) > 0;
  const renderPrice = setsOwed ? ` (up to ${usd(FRAME_RENDER_SETS_CEILING_USD)})` : '';
  let again = false;
  if (last?.status === 'FAILED' || last?.status === 'CANCELLED' || failedParts.length) {
    const key = `frame-render-failed:${last && last.status !== 'SUCCEEDED' ? last.id : failedParts.map((s) => s.segmentKey).join(',')}`;
    if (!resumedFor(snap, key, 'CONTINUE')) {
      const hold = frameJobHold('render', last?.status === 'SUCCEEDED' ? null : last, key, v, { price: renderPrice });
      if (failedParts.length && (last?.status === 'SUCCEEDED' || !last?.error)) hold.message = `The frame render of running order v${v} failed: ${list(failedParts.map((s) => s.segmentKey))} not rendered`;
      return { kind: 'hold', hold };
    }
    again = true;
  } else if (connective.every((s) => s.status === 'RENDERED') && !renarrated && !restoried.length) {
    return { kind: 'status', to: 'ASSEMBLING', reason: `Every part of running order v${v} is rendered (${storySegments.length} stories and ${connective.length} frame parts): the episode is assembled into its master now` };
  } else if (last?.status === 'SUCCEEDED' && !renarrated && !restoried.length) {
    const missing = connective.filter((s) => s.status !== 'RENDERED').map((s) => s.segmentKey);
    const key = `frame-render-incomplete:${last.id}`;
    if (!resumedFor(snap, key, 'CONTINUE')) return { kind: 'hold', hold: { kind: 'job-failed', code: 'job-failed', key, message: `The frame render of running order v${v} finished, and ${list(missing)} still not rendered`, choices: [{ action: 'CONTINUE', label: `Render it again${renderPrice}` }] } };
    again = true;
  }
  if (x.frame.capUsd === null) return { kind: 'hold', hold: unreadableBudgetHold(x.frame.capProblem ?? "the frame's grants cannot be read") };
  let grant: Required<FrameGrant> | null = null;
  // KI-937 (M3): the render job refuses a presenter picture that does not fit the frame's cap, and fails for good. So
  // with a set still to pay for, what the pictures may cost at most has to fit before the job starts, not only once
  // the cap is spent: the job is never started only to fail.
  const usedUp = x.frame.spentUsd >= x.frame.capUsd;
  if (usedUp || (setsOwed && x.frame.spentUsd + FRAME_RENDER_SETS_CEILING_USD > x.frame.capUsd)) {
    // What the render's presenter pictures may cost at most, over what the frame has spent: the owner's "go on" grants it.
    const need = centsUp(x.frame.spentUsd + FRAME_RENDER_SETS_CEILING_USD - x.frame.capUsd);
    const hold: HoldSpec = {
      kind: 'budget',
      code: 'budget',
      key: `frame-grant:render:v${v}:${x.frame.capUsd}`,
      message: usedUp
        ? `The frame has spent ${usd(x.frame.spentUsd)} of its ${usd(x.frame.capUsd)} cap, so its render cannot start: grant the frame more to render it (it may spend up to ${usd(FRAME_RENDER_SETS_CEILING_USD)} on its presenter pictures)`
        : `The frame has spent ${usd(x.frame.spentUsd)} of its ${usd(x.frame.capUsd)} cap, and its render may spend up to ${usd(FRAME_RENDER_SETS_CEILING_USD)} on presenter pictures the channel does not have yet: grant the frame more to render it`,
      choices: [{ action: 'CONTINUE', label: `Grant the frame ${usd(need)} and render it` }],
      numbers: { spentUsd: x.frame.spentUsd, capUsd: x.frame.capUsd, ceilingUsd: FRAME_RENDER_SETS_CEILING_USD, grantUsd: need },
    };
    grant = frameGrantOf(snap, x, hold);
    if (!grant) return { kind: 'hold', hold };
  }
  const why = again
    ? `the frame render of running order v${v} is asked for again`
    : renarrated
      ? `the frame was narrated again after its render: the parts of running order v${v} whose narration changed are rendered again`
      : restoried.length
        ? `${list(restoried)} rendered again after the frame render: the frame's parts of running order v${v} that show ${restoried.length === 1 ? 'it' : 'them'} are rendered again`
        : `every story is rendered and the frame narrated: the frame's ${connective.length} parts of running order v${v} are rendered`;
  return { kind: 'act', action: { kind: 'FRAME_RENDER', orderVersion: v, ...grant }, why: grant ? `the owner granted the frame ${usd(grant.grantUsd)} for its render: ${why}` : why };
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

/** What storyRenderFacts reads of a finished render. */
const STORY_RENDER_SELECT = { id: true, projectId: true, assetId: true, voiceAssemblyId: true, report: true, createdAt: true, asset: { select: { durationMs: true } } } as const;

interface StoryRenderFacts {
  marks: SegmentMark[];
  advised: AdvisedRender[];
  unadvised: string[];
  again: StoryRenderAgain[];
  earlier: EarlierVideo[];
}

/**
 * segmentMarks, with the renders the Judge only advised on that nobody kept yet (L0-EP, AdvisedRender): the newest
 * render of each open story, of its current narration and after its reopening, with nothing running on the story.
 * A render is the story's segment once the Judge passed it and its Autopilot gave it the episode, or once the owner
 * kept it: from a render hold (ACCEPT, EPISODE_RENDER_ACCEPTED), or as story 1 by "Make the rest" at Stop 2.
 * KI-984: and the finished renders their owner asked to have made again (`again`), and the stories whose new video,
 * meant for the episode, was not made (`earlier`).
 */
async function storyRenderFacts(db: Database, snap: EpisodeSnapshot, view: Pick<ProductionView, 'segments' | 'stories'>): Promise<StoryRenderFacts> {
  const none = { marks: [], advised: [], unadvised: [], again: [], earlier: [] };
  const open = view.segments.filter((s) => s.role === 'STORY' && s.storyProjectId && s.status !== 'RENDERED' && s.status !== 'SUPERSEDED');
  if (!open.length) return none;
  const ids = open.map((s) => s.storyProjectId!);
  const renders = await db.animationRender.findMany({
    // KI-927: of the whole story's storyboard, as its Autopilot renders it: a render of an approved preview is not it.
    where: { projectId: { in: ids }, status: 'SUCCEEDED', assetId: { not: null }, storyboard: APPROVED_WHOLE_BOARD },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: STORY_RENDER_SELECT,
  });
  const newest = new Map<string, (typeof renders)[number]>();
  for (const r of renders) if (!newest.has(r.projectId)) newest.set(r.projectId, r);
  // KI-984: and the render a part of the order had before it was reopened: not always the newest finished one (another
  // was made since and not used), nor always of a storyboard that is still the approved one.
  const hadIds = open.flatMap((s) => (s.animationRenderId ? [s.animationRenderId] : []));
  const had = new Map((hadIds.length ? await db.animationRender.findMany({ where: { id: { in: hadIds }, status: 'SUCCEEDED', assetId: { not: null } }, select: STORY_RENDER_SELECT }) : []).map((r) => [r.projectId, r]));
  if (!newest.size && !had.size) return none;
  // A render the Judge would not pass that the owner kept as it is (ACCEPT, KI-360) stands as a pass: its judgement;
  // so does one the Judge only advised on (L0-EP) that the owner kept, from its render hold or as story 1 at Stop 2.
  const kept = await db.projectEvent.findMany({ where: { projectId: snap.episode.frameProjectId, type: EPISODE_RENDER_ACCEPTED }, select: { data: true, createdAt: true } });
  const accepted = kept.map((k) => (k.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string');
  const owned = [...new Set([...accepted, ...watchedJudgements(snap)])];
  // Rule (a): a story reopened for a fix is rendered again before its segment is marked; its earlier render does not count.
  // KI-984: the render asked for in the reopening's own transaction carries its time, and counts; and so does an
  // earlier render its owner kept since the reopening (the new one was not made).
  const reopened = await reopenings(db, snap.episode.frameProjectId);
  const current = new Map<string, (typeof renders)[number]>();
  for (const id of ids) {
    const at = reopened.get(id);
    const last = newest.get(id);
    const keptSince = (r: { id: string } | undefined) => !!r && kept.some((k) => k.createdAt >= at! && (k.data as { renderId?: unknown } | null)?.renderId === r.id);
    const r = !at || (last && last.createdAt >= at) ? last : [last, had.get(id)].find(keptSince);
    if (r) current.set(id, r);
  }
  const judgements = await db.judgement.findMany({
    where: { projectId: { in: ids }, gate: 'ANIMATION', artifactId: { in: [...current.values()].map((r) => r.id) }, OR: [{ advisory: false, verdict: 'PASS' }, ...(owned.length ? [{ id: { in: owned } }] : [])] },
    select: { id: true, artifactId: true, verdict: true, advisory: true },
  });
  const passes = judgements.length
    ? await db.projectEvent.findMany({
        where: { projectId: { in: ids }, type: EVENT.AUTOPILOT_ACTION, AND: [{ data: { path: ['action'], equals: 'APPROVED' } }, { data: { path: ['segment'], equals: true } }] },
        select: { data: true },
      })
    : [];
  const passed = new Set([...passes.map((p) => (p.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string'), ...owned]);
  const out: SegmentMark[] = [];
  const advised: AdvisedRender[] = [];
  const again: StoryRenderAgain[] = [];
  const earlier: EarlierVideo[] = [];
  // KI-910: the stories whose finished render nobody advised on (its look was missed, or the line about it was never
  // written): their Autopilot is nudged (loadProducing), which asks the Judge within its tries or writes the line.
  const unadvised: string[] = [];
  for (const s of open) {
    // The render's input is the story's current approved narration: one made from an earlier narration (the story was
    // narrated again since, or has no approved narration now) waits for the render of this one.
    const key = snap.candidates.find((c) => c.id === s.candidateId)?.key;
    const voice = key ? view.stories.get(key)?.voice : undefined;
    const r = current.get(s.storyProjectId!);
    const at = reopened.get(s.storyProjectId!);
    if (!r && at && voice && had.get(s.storyProjectId!)?.voiceAssemblyId === voice.id) {
      const back = await earlierVideo(db, snap, s.storyProjectId!, at);
      if (back) earlier.push(back);
    }
    if (!r || !voice || r.voiceAssemblyId !== voice.id) continue;
    const j = judgements.find((x) => x.artifactId === r.id && passed.has(x.id));
    if (!j) {
      // L0-EP: the Judge only advised on it, and nobody kept it yet: its owner decides it (decideProducing's render
      // hold), unless something runs on the story (a render again, say). An answer to that hold hides the render only
      // while something comes of it (KI-968, offerAgain): a second render that failed leaves this one to keep.
      const m = snap.members.find((x) => x.projectId === s.storyProjectId);
      if (!m || m.archived || m.activeJobs.length) continue;
      const fix = storyFix(snap, m);
      if (fix?.state === 'ASK' && atItsRender(m.status)) {
        again.push({ projectId: m.projectId, candidateKey: key ?? '?', title: m.title, renderId: r.id, eventId: m.keepable!, words: fix.change.note ?? '', change: { id: fix.change.id, createdAt: fix.change.createdAt } });
        continue;
      }
      const advice = await renderAdvice({ db }, s.storyProjectId!, r.id);
      if (!advice) {
        // Not a render the Judge decided at its gate (sent back or escalated above L0): that one is its Autopilot's.
        const judged = await db.judgement.findFirst({ where: { projectId: s.storyProjectId!, gate: 'ANIMATION', artifactId: r.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { advisory: true } });
        if (!judged || judged.advisory) unadvised.push(s.storyProjectId!);
        continue;
      }
      // The hold is set only on what the snapshot would let stand (MemberSnap.keepable), or it would be cleared at the
      // next look and set again for ever.
      if (m.keepable !== advice.eventId) continue;
      const answer = resumedFor(snap, `${MEMBER_ESCALATED}${s.storyProjectId!}:${advice.eventId}`);
      const unmade = fix?.state === 'FAILED';
      if (!offerAgain(answer, { now: snap.now, running: false, atRender: atItsRender(m.status), unmade })) continue;
      advised.push({
        projectId: s.storyProjectId!,
        candidateKey: key ?? '?',
        title: m.title,
        segmentKey: s.segmentKey,
        renderId: r.id,
        eventId: advice.eventId,
        judgementId: advice.judgementId,
        verdict: advice.verdict,
        summary: advice.summary,
        missing: m.missing ?? null,
        ...(unmade ? { unmade: { words: fix!.change.note ?? '' } } : {}),
      });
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
  return { marks: out, advised, unadvised, again, earlier };
}

/**
 * The story its owner took out of the episode for a new video (NEW_VIDEO_MEANT), when that video was not made: its
 * newest render ended without one and nothing runs on it (null: another reopening, or the new render is still on).
 */
async function earlierVideo(db: Database, snap: EpisodeSnapshot, projectId: string, at: Date): Promise<EarlierVideo | null> {
  const m = snap.members.find((x) => x.projectId === projectId);
  if (!m || m.archived || m.activeJobs.length) return null;
  const where = { projectId: snap.episode.frameProjectId, type: EPISODE_STORY_REOPENED, createdAt: at, data: { path: ['projectId'], equals: projectId } };
  const tap = await db.projectEvent.findFirst({ where, select: { id: true, data: true } });
  if (!tap || (tap.data as { reason?: unknown } | null)?.reason !== NEW_VIDEO_MEANT) return null;
  const { last } = await renderFacts(db, projectId);
  return last?.failed && last.at >= at ? { projectId, candidateKey: m.candidateKey ?? '?', title: m.title, reopenedId: tap.id } : null;
}

/**
 * The earlier video of a story offered back (DIRECTOR-4), once the new one its owner meant for the episode was not made.
 * ACCEPT keeps the render the story's part had (EpisodeService.acceptRender); a render of the story tried again on its
 * own page takes the question away (memberEscalationAnswered).
 */
export function earlierVideoHold(e: EarlierVideo): HoldSpec {
  return {
    kind: 'config',
    code: 'earlier-video',
    key: `${STORY_EARLIER}${e.projectId}:${e.reopenedId}`,
    message: `The new video of story ${e.candidateKey} "${e.title}" meant for the episode was not made: its render did not finish. The episode can go on with the earlier video of it`,
    choices: [{ action: 'ACCEPT', label: `Go on with ${e.candidateKey}'s earlier video` }],
  };
}

/**
 * The render hold of a story the Judge only advised on (L0-EP): its owner keeps the render as the story in the episode
 * (ACCEPT: EpisodeService.acceptRender reads the advice from the key as it reads an escalation, and PRODUCING marks the
 * segment from it), says what to fix and has it rendered again (CHANGE, KI-984: RENDER_AGAIN), or re-plans it on its
 * storyboard page and renders it again there (CONTINUE). The new render's advice asks again, and this one comes back if
 * nothing comes of it (offerAgain). Kind config, code render-escalated, as the
 * Autopilot's own render escalation (KI-360).
 */
export function advisedRenderHold(a: AdvisedRender): HoldSpec {
  if (a.unmade) return unmadeHold({ projectId: a.projectId, candidateKey: a.candidateKey, title: a.title, keepable: a.eventId }, a.unmade.words);
  return {
    kind: 'config',
    code: 'render-escalated',
    key: `${MEMBER_ESCALATED}${a.projectId}:${a.eventId}`,
    message: `Story ${a.candidateKey} "${a.title}" is rendered: keep it as the story in the episode, say what to fix, or re-plan it on its storyboard page and render it again. ${a.missing ? `${a.missing} ` : ''}The Judge only advised on it (${a.verdict}): ${a.summary}`.slice(0, 2200),
    choices: [
      { action: 'ACCEPT', label: `Keep ${a.candidateKey}'s render as it is` },
      fixThis(a.candidateKey),
      { action: 'CONTINUE', label: replanLabel(a.candidateKey) },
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
  // KI-937: the frame's newest script, when a person rejected it, with the notes they left (the SCRIPT gate's
  // approval).
  const newest = await db.script.findFirst({ where: { projectId: e.frameProjectId }, orderBy: { version: 'desc' }, select: { id: true, version: true, status: true } });
  let rejected: FrameFacts['rejected'] = null;
  if (newest?.status === 'REJECTED') {
    const said = await db.approval.findFirst({ where: { projectId: e.frameProjectId, scriptId: newest.id, gate: 'SCRIPT', decision: 'REJECTED' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { notes: true } });
    // Only a rejection that was recorded as one is said as "turned down".
    if (said) rejected = { id: newest.id, version: newest.version, notes: said.notes?.trim() || null };
  }
  const setsApproved = await db.castSet.count({ where: { channelId: e.channelId, key: { in: [...PRESENTER_SET_KEYS] }, status: 'APPROVED' } });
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
    rejected,
    voiceEstimateUsd: await stepEstimateUsd(db, e.frameProjectId, 'VOICE'),
    setsOwed: Math.max(0, PRESENTER_SET_KEYS.length - setsApproved),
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
  const { marks, advised, unadvised, again, earlier } = await storyRenderFacts(db, snap, view);
  if (unadvised.length) ctx.nudgeMembers(unadvised, 'a finished render the Judge has not advised on');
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
  return { view, marks, advised, again, earlier, catalogue, frame: await loadFrameFacts(db, snap, view), fix: await loadProducingFix(db, snap) };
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

/**
 * Grants the frame what the owner's "go on" allowed for this step (FrameGrant), before the step starts: nothing when it
 * carries none; a budget hold when the episode's cap has no room for it (nothing is granted, and the step does not start).
 */
async function grantFrame(ctx: DirectorCtx, snap: EpisodeSnapshot, a: FrameGrant, what: string): Promise<HoldSpec | null> {
  if (!a.grantUsd || !a.holdKey) return null;
  return grantFor(ctx, { projectId: snap.episode.frameProjectId, usd: a.grantUsd, to: 'the frame', what, holdKey: a.holdKey, lockEpisode });
}

async function applyFrameScript(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'FRAME_SCRIPT' }>): Promise<Applied> {
  const scripts = ctx.deps.scripts;
  if (!scripts) return { hold: scriptsMissingHold("write the frame's script") };
  if (!(await ctx.renewLease())) return { wait: "the lease was lost before the frame's script was asked for" };
  const short = await grantFrame(ctx, snap, a, `writing the frame's script for running order v${a.orderVersion}`);
  if (short) return { hold: short };
  try {
    // KI-937 (M4): the narration of an earlier script that waited for the owner is set aside first (the frame goes back
    // to its approved script, from where a script is written), only while the frame is still there.
    if (a.rewind) {
      const frame = await ctx.db.project.findUnique({ where: { id: snap.episode.frameProjectId }, select: { status: true } });
      if (frame?.status === 'VOICE_GENERATING' || frame?.status === 'VOICE_REVIEW') {
        await scripts.rewind(snap.episode.frameProjectId, { to: 'SCRIPT_APPROVED', reason: `Running order v${a.orderVersion} replaced the one this narration was made for: the episode's Director writes the frame's script for it` }, DIRECTOR_ACTOR);
      }
    }
    // KI-937 (H1): the owner's notes on the script they turned down are the writer's brief.
    await scripts.generateFrameScript(snap.episode.frameProjectId, { episodeId: snap.episode.id, orderVersion: a.orderVersion, ...(a.notes ? { notes: a.notes } : {}) }, DIRECTOR_ACTOR);
  } catch (err) {
    if (err instanceof ConflictError || err instanceof TransitionError) return { wait: `refused: the frame's script cannot be asked for now: ${err.message}` };
    throw err;
  }
  return 'did';
}

/**
 * KI-937 (H2): the frame's failed job is tried again as its own page's Retry does (ProjectService.retryJob: the frame
 * goes back to the step it failed in, and the new job resumes what the failed one saved). A retry that is refused (the
 * step was tried again since, or its order is not the one in force) holds the episode with why, and where it is done.
 */
async function applyFrameRetry(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'FRAME_RETRY' }>): Promise<Applied> {
  if (!(await ctx.renewLease())) return { wait: `the lease was lost before the frame's ${a.step} was tried again` };
  const refused = await startRefusal(ctx.db, snap.episode.frameProjectId);
  if (refused) return { hold: cannotStartHold(refused, `the frame's ${a.step}`) };
  const short = await grantFrame(ctx, snap, a, `trying the frame's ${a.step} again`);
  if (short) return { hold: short };
  try {
    await ctx.projects.retryJob(a.jobId, DIRECTOR_ACTOR);
  } catch (err) {
    if (err instanceof ConflictError || err instanceof NotFoundError || err instanceof TransitionError) return { hold: frameRetryRefusedHold(a, err.message) };
    throw err;
  }
  ctx.logger.info({ episodeId: snap.episode.id, jobId: a.jobId, step: a.step }, "the Director tried the frame's failed step again for its owner");
  return 'did';
}

async function applyStaleness(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'FRAME_STALENESS' }>): Promise<Applied> {
  const { fact } = a;
  if (fact.stale) {
    const scripts = ctx.deps.scripts;
    if (!scripts) return { hold: scriptsMissingHold("revise the frame's script") };
    if (!(await ctx.renewLease())) return { wait: "the lease was lost before the frame's revision was asked for" };
    const short = await grantFrame(ctx, snap, a, `revising the frame's script for ${fact.candidateKey}'s new script`);
    if (short) return { hold: short };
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
  const short = await grantFrame(ctx, snap, a, `the frame render of running order v${a.orderVersion}`);
  if (short) return { hold: short };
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

/**
 * RENDER_AGAIN (KI-984): the story's render again with its owner's words as fixes for every scene (each time and scene
 * they name with its key beside it, PAGES-4), as a cut's fix asks for one (askForRender: the episode's render turn, the
 * story's share, more of it only for a priced yes). Where it cannot be asked for, the owner is told once and may keep
 * the finished render instead; it is never tried on every look.
 */
async function applyRenderAgain(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<ProducingAction, { kind: 'RENDER_AGAIN' }>): Promise<Applied> {
  if (!ctx.deps.fixes) return { hold: scriptsMissingHold(`render ${a.candidateKey} again as the owner asked`) };
  const story = `Story ${a.candidateKey} "${a.title}"`;
  const of = `${a.projectId}:${a.eventId}:${a.change.id}`;
  const keep = { action: 'ACCEPT' as const, label: `Keep ${a.candidateKey}'s render as it is` };
  const key = `${STORY_RENDER}${of}`;
  const ask = { projectId: a.projectId, story, fixes: ownerFixes(aimWords(a.words, await scenesOf(ctx.db, a.renderId)).words), what: 'its render again as its owner asked', key, budgetKey: `${STORY_RENDER_BUDGET}${of}`, askedAt: a.change.createdAt, keep };
  try {
    const done = await askForRender(ctx, snap, ask, lockEpisode);
    if (done === 'did') ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId }, 'the Director asked for a story to be rendered again as the owner said');
    return done;
  } catch (err) {
    if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
    const why = err.message.replace(/\.$/, '');
    return { hold: { kind: 'config', code: 'render-blocked', key, message: `${story} cannot be rendered again for its fix: ${why}`, choices: [{ action: 'CONTINUE', label: 'Go on: it can render now' }, keep] } };
  }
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
    case 'FRAME_RETRY':
      return applyFrameRetry(ctx, snap, action);
    case 'FRAME_STALENESS':
      return applyStaleness(ctx, snap, action);
    case 'FRAME_RENDER':
      return applyFrameRender(ctx, snap, action);
    case 'RENDER_AGAIN':
      return applyRenderAgain(ctx, snap, action);
    case 'FIX':
      return x.fix ? applyFix(ctx, snap, x.fix, action.fix) : { wait: "the cut's fix was not read" };
  }
}

/** Its waits kept for the dashboard and watched for a stall (waiting.ts). */
export const producing = watched<ProducingAction, ProducingExtra>({ load: loadProducing, decide: decideProducing, apply: applyProducing });
