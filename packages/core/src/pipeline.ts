import {
  JOB_TYPES,
  PROJECT_STATUSES,
  type ApprovalDecision,
  type ApprovalGate,
  type JobType,
  type ProjectKind,
  type ProjectStatus,
  type Stage,
  type StageState,
} from './enums.ts';

/**
 * The production pipeline, declared as data.
 *
 * Every ProjectStatus is described once here. All transition rules, the
 * dashboard stage view and the "what can I do next" actions are derived from
 * this table, so changing the pipeline means changing this table (and its
 * tests), not hunting through handlers.
 */

export interface GateDefinition {
  gate: ApprovalGate;
  onApprove: ProjectStatus;
  onReject: ProjectStatus;
}

export interface StatusDefinition {
  /** Dashboard stage this status belongs to (null only for FAILED, whose stage depends on where it failed). */
  stage: Stage | null;
  /** Stage state shown on the dashboard while in this status. */
  stageState: StageState;
  /** Jobs that may run while the project is in this status. */
  jobs: readonly JobType[];
  /** Automatic transition once every job in `jobs` has succeeded during the current phase. */
  onJobsComplete?: ProjectStatus;
  /** Human approval needed to leave this status. */
  gate?: GateDefinition;
  /** Manual "start the next phase" transition from a milestone status. */
  next?: ProjectStatus;
  /** Jobs completed with MOCK providers must not advance this status (e.g. a mock publish is not a publish). */
  requiresRealProviders?: boolean;
  terminal?: boolean;
}

export const STATUS_DEFINITIONS: Record<ProjectStatus, StatusDefinition> = {
  IDEA: { stage: 'RESEARCH', stageState: 'NOT_STARTED', jobs: [], next: 'RESEARCHING' },

  RESEARCHING: {
    stage: 'RESEARCH',
    stageState: 'IN_PROGRESS',
    jobs: ['RESEARCH'],
    onJobsComplete: 'RESEARCH_REVIEW',
  },
  RESEARCH_REVIEW: {
    stage: 'RESEARCH',
    stageState: 'AWAITING_APPROVAL',
    jobs: [],
    gate: { gate: 'RESEARCH', onApprove: 'RESEARCH_COMPLETE', onReject: 'RESEARCHING' },
  },
  RESEARCH_COMPLETE: { stage: 'RESEARCH', stageState: 'COMPLETE', jobs: [], next: 'STORY_MINING' },

  // Story mining finds candidate story units in the approved dossier; the editor
  // curates them (approve/reject/flag, select, prioritise) before the architect
  // turns the selection into a documentary plan, which a human must approve.
  STORY_MINING: {
    stage: 'STORY',
    stageState: 'IN_PROGRESS',
    jobs: ['STORY_MINING'],
    onJobsComplete: 'STORY_SELECTION',
  },
  STORY_SELECTION: { stage: 'STORY', stageState: 'IN_PROGRESS', jobs: [], next: 'STORY_ARCHITECTING' },
  STORY_ARCHITECTING: {
    stage: 'STORY',
    stageState: 'IN_PROGRESS',
    jobs: ['STORY_ARCHITECTURE'],
    onJobsComplete: 'STORY_REVIEW',
  },
  STORY_REVIEW: {
    stage: 'STORY',
    stageState: 'AWAITING_APPROVAL',
    jobs: [],
    gate: { gate: 'STORY', onApprove: 'STORY_APPROVED', onReject: 'STORY_SELECTION' },
  },
  // Nothing proceeds to the script automatically.
  STORY_APPROVED: { stage: 'STORY', stageState: 'COMPLETE', jobs: [], next: 'SCRIPT_DRAFT' },

  SCRIPT_DRAFT: {
    stage: 'SCRIPT',
    stageState: 'IN_PROGRESS',
    jobs: ['SCRIPT'],
    onJobsComplete: 'SCRIPT_REVIEW',
  },
  SCRIPT_REVIEW: {
    stage: 'SCRIPT',
    stageState: 'AWAITING_APPROVAL',
    jobs: [],
    gate: { gate: 'SCRIPT', onApprove: 'SCRIPT_APPROVED', onReject: 'SCRIPT_DRAFT' },
  },
  SCRIPT_APPROVED: { stage: 'SCRIPT', stageState: 'COMPLETE', jobs: [], next: 'VOICE_GENERATING' },

  // Narration is generated in small chunks, auditioned and reviewed take by
  // take; the assembled narration of the whole approved script needs a human
  // approval before anything is timed against it.
  VOICE_GENERATING: {
    stage: 'VOICE',
    stageState: 'IN_PROGRESS',
    jobs: ['VOICE'],
    onJobsComplete: 'VOICE_REVIEW',
  },
  VOICE_REVIEW: {
    stage: 'VOICE',
    stageState: 'AWAITING_APPROVAL',
    jobs: [],
    gate: { gate: 'VOICE', onApprove: 'VOICE_COMPLETE', onReject: 'VOICE_GENERATING' },
  },
  VOICE_COMPLETE: { stage: 'VOICE', stageState: 'COMPLETE', jobs: [], next: 'VISUAL_PLANNING' },

  VISUAL_PLANNING: {
    stage: 'STORYBOARD',
    stageState: 'IN_PROGRESS',
    jobs: ['VISUAL_PLAN'],
    onJobsComplete: 'STORYBOARD_REVIEW',
  },
  STORYBOARD_REVIEW: {
    stage: 'STORYBOARD',
    stageState: 'AWAITING_APPROVAL',
    jobs: [],
    gate: { gate: 'STORYBOARD', onApprove: 'STORYBOARD_APPROVED', onReject: 'VISUAL_PLANNING' },
  },
  // An approved storyboard starts nothing: paid visual generation is a separate, human-initiated start.
  STORYBOARD_APPROVED: { stage: 'STORYBOARD', stageState: 'COMPLETE', jobs: [], next: 'VISUAL_GENERATING' },

  VISUAL_GENERATING: {
    stage: 'ASSETS',
    stageState: 'IN_PROGRESS',
    jobs: ['VISUAL_GENERATION', 'INFOGRAPHIC'],
    onJobsComplete: 'VISUAL_REVIEW',
  },
  VISUAL_REVIEW: {
    stage: 'ASSETS',
    stageState: 'AWAITING_APPROVAL',
    jobs: [],
    gate: { gate: 'VISUAL_ASSETS', onApprove: 'EDITING', onReject: 'VISUAL_GENERATING' },
  },

  EDITING: { stage: 'TIMELINE', stageState: 'IN_PROGRESS', jobs: ['EDIT'], onJobsComplete: 'RENDERING' },

  RENDERING: { stage: 'QA', stageState: 'IN_PROGRESS', jobs: ['RENDER'], onJobsComplete: 'QA' },
  QA: {
    stage: 'QA',
    stageState: 'AWAITING_APPROVAL',
    jobs: ['QA'],
    gate: { gate: 'FINAL_VIDEO', onApprove: 'APPROVED', onReject: 'EDITING' },
  },

  APPROVED: {
    stage: 'FINAL',
    stageState: 'IN_PROGRESS',
    jobs: ['PUBLISH'],
    onJobsComplete: 'PUBLISHED',
    requiresRealProviders: true,
  },
  PUBLISHED: { stage: 'FINAL', stageState: 'COMPLETE', jobs: [], terminal: true },

  FAILED: { stage: null, stageState: 'FAILED', jobs: [] },
};

/**
 * An anthology episode's frame project (kind EPISODE_FRAME) hosts the episode's own jobs and its connective script,
 * which it narrates. It moves only through FRAME_STATUSES: IDEA → SCRIPT_DRAFT → SCRIPT_REVIEW → SCRIPT_APPROVED →
 * VOICE_GENERATING → VOICE_REVIEW → VOICE_COMPLETE, where it stops (its pictures are the episode's own jobs), and
 * FAILED. Its IDEA starts the script (FRAME_NEXT; ProjectService.generateFrameScript), never research, and it is never
 * rewound into research or story. Between those statuses it follows the table above, and it runs only FRAME_JOBS. A
 * film, and an episode's story (EPISODE_STORY), follow the table as it is.
 */
export const FRAME_STATUSES: readonly ProjectStatus[] = ['IDEA', 'SCRIPT_DRAFT', 'SCRIPT_REVIEW', 'SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW', 'VOICE_COMPLETE', 'FAILED'];
export const FRAME_NEXT: Readonly<Partial<Record<ProjectStatus, ProjectStatus>>> = { IDEA: 'SCRIPT_DRAFT' };
/** The jobs a frame project runs (docs/design/ANTHOLOGY_EPISODES.md §1.4): its script, its narration, and the episode's own jobs. */
export const FRAME_JOBS: readonly JobType[] = ['SCRIPT', 'VOICE', 'EPISODE_PITCH', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE', 'EPISODE_QA'];

/** Whether a project of the context's kind may be in `status`: a frame only in FRAME_STATUSES, any other project anywhere. */
function kindAllows(status: ProjectStatus, ctx: TransitionContext): boolean {
  return ctx.projectKind !== 'EPISODE_FRAME' || FRAME_STATUSES.includes(status);
}

/** The status a milestone STARTs into: the table's `next`, unless the project is a frame that starts elsewhere or stops. */
function nextOf(status: ProjectStatus, ctx: TransitionContext): ProjectStatus | undefined {
  const next = (ctx.projectKind === 'EPISODE_FRAME' ? FRAME_NEXT[status] : undefined) ?? STATUS_DEFINITIONS[status].next;
  return next && kindAllows(next, ctx) ? next : undefined;
}

/** Why a project of the context's kind never runs a job of `type`, or null: a frame runs only FRAME_JOBS. */
export function frameJobRefusal(type: JobType, ctx: TransitionContext = {}): string | null {
  if (ctx.projectKind !== 'EPISODE_FRAME' || FRAME_JOBS.includes(type)) return null;
  return `${type} does not run on an episode's frame project: it runs only its script (SCRIPT), its narration (VOICE) and the episode's own jobs`;
}

/**
 * Side jobs: auxiliary work that may run while the project is in one of the
 * listed statuses without belonging to any phase. They never start, complete
 * or fail a phase — the project's status is the same whether they succeed or
 * fail — and they are not part of the happy path.
 */
export const SIDE_JOBS: Readonly<Partial<Record<JobType, readonly ProjectStatus[]>>> = {
  // Alternative narrative angles from the curated story pack, before committing to one.
  STORY_ANGLES: ['STORY_SELECTION', 'STORY_REVIEW', 'STORY_APPROVED'],
  // A storyboard of the narrated part of the script (an audition, a section), before or after the VOICE gate.
  STORYBOARD_PREVIEW: ['VOICE_REVIEW', 'VOICE_COMPLETE'],
};

/**
 * Side jobs allowed by an artifact rather than by the project's status: an
 * ANIMATION_RENDER runs whenever the project has an APPROVED storyboard
 * version (checked by its service), whatever the status — even FAILED, since
 * it never moves the project. Not listed in `getAvailableActions().sideJobs`
 * (which needs only the status to answer). An anthology episode's jobs run on
 * its frame project beside its status, which they never move (its Director
 * starts them).
 */
export const ARTIFACT_SIDE_JOBS: readonly JobType[] = ['ANIMATION_RENDER', 'EPISODE_PITCH', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE', 'EPISODE_QA'];

export function isSideJob(type: JobType): boolean {
  return SIDE_JOBS[type] !== undefined || ARTIFACT_SIDE_JOBS.includes(type);
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

const ORDER: Record<ProjectStatus, number> = Object.fromEntries(
  PROJECT_STATUSES.map((s, i) => [s, i]),
) as Record<ProjectStatus, number>;

/** Position in the canonical pipeline order. FAILED sorts last but is never "after" anything for rewinds. */
export function statusIndex(status: ProjectStatus): number {
  return ORDER[status];
}

const JOB_PHASE = new Map<JobType, ProjectStatus>();
for (const status of PROJECT_STATUSES) {
  for (const job of STATUS_DEFINITIONS[status].jobs) {
    if (JOB_PHASE.has(job)) throw new Error(`Job type ${job} is declared in more than one status`);
    JOB_PHASE.set(job, status);
  }
}

/** The status in which a job type runs. Every job type runs in exactly one status. */
export function jobPhase(type: JobType): ProjectStatus {
  const phase = JOB_PHASE.get(type);
  if (!phase) throw new Error(isSideJob(type) ? `Job type ${type} is a side job: it belongs to no phase` : `Job type ${type} is not part of the pipeline`);
  return phase;
}

/** The next status on the happy path (start → jobs complete → approve), or null at the end (a frame's: VOICE_COMPLETE). */
export function forwardStatus(status: ProjectStatus, ctx: TransitionContext = {}): ProjectStatus | null {
  const def = STATUS_DEFINITIONS[status];
  const forward = nextOf(status, ctx) ?? def.onJobsComplete ?? def.gate?.onApprove ?? null;
  return forward && kindAllows(forward, ctx) ? forward : null;
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

export const TRANSITION_KINDS = [
  'START', // milestone → next phase (human-initiated or by enqueueing its first job)
  'COMPLETE', // all phase jobs succeeded → next status
  'APPROVE', // human approval at a gate
  'REJECT', // human rejection at a gate → back to the working phase
  'FAIL', // a job exhausted its retries
  'RECOVER', // FAILED → the phase that failed (retry)
  'REWIND', // human moves the project back to an earlier status
] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];

export interface TransitionContext {
  /** For FAILED projects: the status the project was in when it failed. */
  failedFrom?: ProjectStatus | null;
  /**
   * What the project is. Only an episode's frame project (EPISODE_FRAME) moves differently (FRAME_STATUSES,
   * FRAME_NEXT, FRAME_JOBS); absent, a FILM and an EPISODE_STORY follow the film table.
   */
  projectKind?: ProjectKind;
}

/**
 * Classifies a transition, or returns null if it is not allowed.
 * This is the single authority on legal status changes.
 */
export function getTransitionKind(
  from: ProjectStatus,
  to: ProjectStatus,
  ctx: TransitionContext = {},
): TransitionKind | null {
  if (from === to) return null;
  // An episode's frame never moves out of its own statuses.
  if (!kindAllows(to, ctx)) return null;

  if (from === 'FAILED') {
    const failedFrom = ctx.failedFrom;
    if (!failedFrom || failedFrom === 'FAILED') return null;
    if (to === failedFrom) return 'RECOVER';
    if (to !== 'FAILED' && statusIndex(to) < statusIndex(failedFrom)) return 'REWIND';
    return null;
  }

  const def = STATUS_DEFINITIONS[from];
  if (def.terminal) return null;

  if (to === 'FAILED') return def.jobs.length > 0 ? 'FAIL' : null;
  if (nextOf(from, ctx) === to) return 'START';
  if (def.onJobsComplete === to) return 'COMPLETE';
  if (def.gate?.onApprove === to) return 'APPROVE';
  if (def.gate?.onReject === to) return 'REJECT';
  if (statusIndex(to) < statusIndex(from)) return 'REWIND';
  return null;
}

export function canTransition(from: ProjectStatus, to: ProjectStatus, ctx?: TransitionContext): boolean {
  return getTransitionKind(from, to, ctx) !== null;
}

export class TransitionError extends Error {
  constructor(
    readonly from: ProjectStatus,
    readonly to: ProjectStatus,
    detail?: string,
  ) {
    super(`Illegal project status transition ${from} → ${to}${detail ? `: ${detail}` : ''}`);
    this.name = 'TransitionError';
  }
}

export function assertTransition(
  from: ProjectStatus,
  to: ProjectStatus,
  ctx?: TransitionContext,
): TransitionKind {
  const kind = getTransitionKind(from, to, ctx);
  if (!kind) throw new TransitionError(from, to);
  return kind;
}

/**
 * Whether a transition begins a new "phase run". Jobs are stamped with the
 * project's phase sequence when enqueued; only jobs from the current run count
 * towards completing a phase. Failing and recovering do not start a new run,
 * so work that already succeeded in the failed phase is not thrown away.
 */
export function startsNewPhaseRun(kind: TransitionKind): boolean {
  return kind !== 'FAIL' && kind !== 'RECOVER';
}

// ---------------------------------------------------------------------------
// Commands: enqueueing jobs and recording approvals
// ---------------------------------------------------------------------------

export type EnqueueResolution =
  | { ok: true; /** Status to START into before enqueueing, if the job belongs to the next phase. */ enterStatus: ProjectStatus | null }
  | { ok: false; reason: string };

/**
 * Can a job of `type` be enqueued while the project is in `status`? `ctx.projectKind`: a frame project runs only
 * FRAME_JOBS, and its IDEA starts its script (FRAME_NEXT).
 */
export function resolveEnqueue(status: ProjectStatus, type: JobType, ctx: TransitionContext = {}): EnqueueResolution {
  const notOnFrame = frameJobRefusal(type, ctx);
  if (notOnFrame) return { ok: false, reason: notOnFrame };
  // An artifact side job is allowed by its artifact, whatever the status. An episode's jobs run on its frame project,
  // where its Director starts them. No other kind refuses them here, so the film table stays as it was: the generic
  // jobs route (POST /api/projects/:id/jobs) refuses to start one on any project, but POST /api/jobs/:id/retry re-runs
  // an existing job of any type, these included.
  if (ARTIFACT_SIDE_JOBS.includes(type)) return { ok: true, enterStatus: null };
  if (status === 'FAILED') {
    return { ok: false, reason: 'Project has FAILED: retry the failed job or rewind the project first' };
  }
  const side = SIDE_JOBS[type];
  if (side) {
    return side.includes(status) ? { ok: true, enterStatus: null } : { ok: false, reason: `${type} runs while the project is in ${side.join(', ')}; it is in ${status}` };
  }
  const def = STATUS_DEFINITIONS[status];
  if (def.jobs.includes(type)) return { ok: true, enterStatus: null };
  const next = nextOf(status, ctx);
  if (next && STATUS_DEFINITIONS[next].jobs.includes(type)) {
    return { ok: true, enterStatus: next };
  }
  const frameStart = ctx.projectKind === 'EPISODE_FRAME' && FRAME_NEXT[status] ? `An episode's frame project starts with its script (${FRAME_NEXT[status]}): ` : '';
  return {
    ok: false,
    reason: `${frameStart}${type} jobs run in ${jobPhase(type)}; the project is in ${status}`,
  };
}

export type ApprovalResolution =
  | { ok: true; /** null when the decision does not move the project (FLAGGED). */ nextStatus: ProjectStatus | null }
  | { ok: false; reason: string };

export function resolveApproval(
  status: ProjectStatus,
  gate: ApprovalGate,
  decision: ApprovalDecision,
  opts: { phaseJobsComplete: boolean },
): ApprovalResolution {
  const def = STATUS_DEFINITIONS[status];
  if (!def.gate) return { ok: false, reason: `Status ${status} is not an approval gate` };
  if (def.gate.gate !== gate) {
    return { ok: false, reason: `Status ${status} is gated by ${def.gate.gate}, not ${gate}` };
  }
  if (decision === 'FLAGGED') return { ok: true, nextStatus: null };
  if (decision === 'APPROVED' && !opts.phaseJobsComplete) {
    return { ok: false, reason: `Cannot approve ${gate}: ${def.jobs.join(', ')} must succeed first` };
  }
  return { ok: true, nextStatus: decision === 'APPROVED' ? def.gate.onApprove : def.gate.onReject };
}

export interface AvailableActions {
  /** Job types that can be enqueued right now. */
  runnableJobs: JobType[];
  /** Side jobs that can run now without changing the project's status. */
  sideJobs: JobType[];
  /** Status the project will START into when one of those jobs is enqueued, if any. */
  startsPhase: ProjectStatus | null;
  gate: GateDefinition | null;
  rewindTargets: ProjectStatus[];
}

export function getAvailableActions(status: ProjectStatus, ctx: TransitionContext = {}): AvailableActions {
  const def = STATUS_DEFINITIONS[status];
  const next = nextOf(status, ctx);
  // A frame is offered only the jobs it runs.
  const runs = (type: JobType) => frameJobRefusal(type, ctx) === null;
  let runnableJobs: JobType[] = [];
  let startsPhase: ProjectStatus | null = null;
  if (status !== 'FAILED') {
    if (def.jobs.length > 0) {
      runnableJobs = def.jobs.filter(runs);
    } else if (next) {
      runnableJobs = STATUS_DEFINITIONS[next].jobs.filter(runs);
      startsPhase = next;
    }
  }
  const rewindTargets = PROJECT_STATUSES.filter(
    (to) => getTransitionKind(status, to, ctx) === 'REWIND',
  );
  const sideJobs = JOB_TYPES.filter((t) => (SIDE_JOBS[t]?.includes(status) ?? false) && runs(t));
  return { runnableJobs, sideJobs, startsPhase, gate: def.gate ?? null, rewindTargets };
}
