import type { JobStatus, JobType, ProjectStatus } from './enums.ts';
import { UPLOAD_WAIT_WORDS, aboutIn, uploadWaitWords } from './episode-final.ts';
import { STATUS_DEFINITIONS, statusIndex } from './pipeline.ts';
import type { AutonomyLevel, JudgeGate, JudgeVerdict } from './contracts/judge.ts';

/**
 * The progress model (docs/design/STUDIO_DASHBOARD_AND_CHANNELS.md §4,
 * docs/design/studio-audits/progress-model.md §3): one answer to "where is
 * this video, how far along is it, who or what is it waiting on, how long has
 * it been there, and what has it cost".
 *
 * deriveProgress(snapshot, ctx) is pure: no database, no clock (the time is
 * ctx.now), no provider, no environment. A snapshot is plain rows; the same
 * snapshot and context always give the same answer, so nothing here is stored
 * and nothing can disagree with the rows it was read from.
 *
 * - Sixteen entries (the thirteen steps of the production chain, the two owner
 *   gates and the upload) in five phases.
 * - The percentage is the share of the machine's work that is done, weighted
 *   by how long each unit of work usually takes. Time spent waiting for a
 *   person never moves it, and it is 100 only when the video is published.
 * - Exactly one "waiting on" answer, with a reason in plain words and at most
 *   one action.
 * - The back half of a film (render, the Judge's verdict on it, the package,
 *   Gate 2, the upload) is read from its artifacts: the render is a side job
 *   that never moves the project's status.
 *
 * Films only for now. An anthology episode is the same card with its stories
 * nested (kind EPISODE, `children`, `count`, the EPISODE answer): the types
 * carry those already, so adding it changes no existing shape.
 */

// ── The sixteen entries and the five phases ──────────────────────────────────

export const PRODUCTION_STEPS = [
  'DISCOVER',
  'GATE_1',
  'RESEARCH',
  'EVALUATE',
  'COMMISSION',
  'SCRIPT',
  'SCRIPT_QA',
  'NARRATE',
  'PLAN_VISUALS',
  'GENERATE_VISUALS',
  'EDIT',
  'RENDER',
  'INDEPENDENT_QA',
  'PACKAGE',
  'GATE_2',
  'PUBLISH',
] as const;
export type ProductionStep = (typeof PRODUCTION_STEPS)[number];

export const PRODUCTION_PHASES = ['IDEA', 'WORDS', 'VOICE', 'PICTURE', 'RELEASE'] as const;
export type ProductionPhase = (typeof PRODUCTION_PHASES)[number];

/** The phase each entry belongs to (the phone card's five-part bar). */
export const STEP_PHASE: Readonly<Record<ProductionStep, ProductionPhase>> = {
  DISCOVER: 'IDEA',
  GATE_1: 'IDEA',
  RESEARCH: 'WORDS',
  EVALUATE: 'WORDS',
  COMMISSION: 'WORDS',
  SCRIPT: 'WORDS',
  SCRIPT_QA: 'WORDS',
  NARRATE: 'VOICE',
  PLAN_VISUALS: 'PICTURE',
  GENERATE_VISUALS: 'PICTURE',
  EDIT: 'PICTURE',
  RENDER: 'PICTURE',
  INDEPENDENT_QA: 'RELEASE',
  PACKAGE: 'RELEASE',
  GATE_2: 'RELEASE',
  PUBLISH: 'RELEASE',
};

export const STEP_STATUSES = ['TODO', 'ACTIVE', 'WAITING', 'BLOCKED', 'DONE'] as const;
/** TODO: not reached; ACTIVE: the machine is on it; WAITING: someone must act or a time must come; BLOCKED: failed or stalled; DONE. */
export type StepStatus = (typeof STEP_STATUSES)[number];

export const WAITING_ON = ['WORKER', 'QUEUE', 'JUDGE', 'AUTOPILOT', 'OWNER', 'BUDGET', 'FAILURE', 'EPISODE', 'SCHEDULE', 'NOBODY', 'STALLED'] as const;
export type WaitingOn = (typeof WAITING_ON)[number];

export const PRODUCTION_KINDS = ['FILM', 'EPISODE', 'EPISODE_STORY', 'EPISODE_FRAME'] as const;
export type ProductionKind = (typeof PRODUCTION_KINDS)[number];

export type ProgressHealth = 'OK' | 'ATTENTION' | 'STUCK';

/**
 * The step a project's status stands at. A milestone status (work approved, the next not started) stands at the step
 * that is started next, so the card says what happens now. Every status has exactly one; FAILED stands where it failed
 * (stepOfStatus). The film's back half is refined from its artifacts (the render never moves the status).
 */
export const STATUS_STEP: Readonly<Record<Exclude<ProjectStatus, 'FAILED'>, ProductionStep>> = {
  IDEA: 'RESEARCH',
  RESEARCHING: 'RESEARCH',
  RESEARCH_REVIEW: 'EVALUATE',
  RESEARCH_COMPLETE: 'SCRIPT',
  STORY_MINING: 'SCRIPT',
  STORY_SELECTION: 'SCRIPT',
  STORY_ARCHITECTING: 'SCRIPT',
  STORY_REVIEW: 'SCRIPT',
  STORY_APPROVED: 'SCRIPT',
  SCRIPT_DRAFT: 'SCRIPT',
  SCRIPT_REVIEW: 'SCRIPT_QA',
  SCRIPT_APPROVED: 'NARRATE',
  VOICE_GENERATING: 'NARRATE',
  VOICE_REVIEW: 'NARRATE',
  VOICE_COMPLETE: 'PLAN_VISUALS',
  VISUAL_PLANNING: 'PLAN_VISUALS',
  STORYBOARD_REVIEW: 'PLAN_VISUALS',
  STORYBOARD_APPROVED: 'GENERATE_VISUALS',
  VISUAL_GENERATING: 'GENERATE_VISUALS',
  VISUAL_REVIEW: 'GENERATE_VISUALS',
  EDITING: 'EDIT',
  RENDERING: 'RENDER',
  QA: 'INDEPENDENT_QA',
  APPROVED: 'PUBLISH',
  PUBLISHED: 'PUBLISH',
};

/** The step a status stands at; a FAILED project stands where it failed. */
export function stepOfStatus(status: ProjectStatus, failedFrom: ProjectStatus | null = null): ProductionStep {
  if (status !== 'FAILED') return STATUS_STEP[status];
  return failedFrom && failedFrom !== 'FAILED' ? STATUS_STEP[failedFrom] : 'RESEARCH';
}

// ── The gate tables (a copy: modules/judge has a test that fails if they ever differ from the Autopilot's) ────────────

/** The gate each status is decided at. */
export const PROGRESS_GATE_OF_STATUS: Readonly<Partial<Record<ProjectStatus, JudgeGate>>> = {
  RESEARCH_REVIEW: 'RESEARCH',
  STORY_SELECTION: 'STORY_SELECTION',
  STORY_REVIEW: 'STORY',
  SCRIPT_REVIEW: 'SCRIPT',
  VOICE_REVIEW: 'VOICE',
  STORYBOARD_REVIEW: 'STORYBOARD',
};

/** Gates a person decides at L1 (the research dossier, unless the film came from an idea the person approved). */
export const PROGRESS_HUMAN_GATES: readonly JudgeGate[] = ['RESEARCH'];

/** The behaviour a level gets: L2 and L3 are not built and run as L1. */
export const progressLevel = (level: AutonomyLevel): 'L0' | 'L1' => (level === 'L0' ? 'L0' : 'L1');

// ── Units of machine work ────────────────────────────────────────────────────

/**
 * The units the percentage is summed over, in order. Finer than steps: a job, or a Judge's call at a gate. A gate a
 * person decides weighs nothing (it is no machine work), so waiting for a person never moves the percentage.
 */
export const PROGRESS_UNITS = [
  'RESEARCH',
  'RESEARCH_GATE',
  'MINING',
  'SELECTION_GATE',
  'ARCHITECTURE',
  'STORY_GATE',
  'SCRIPT',
  'SCRIPT_GATE',
  'NARRATION',
  'VOICE_GATE',
  'STORYBOARD',
  'STORYBOARD_GATE',
  'RENDER',
  'RENDER_GATE',
  'PACKAGE',
  'UPLOAD',
] as const;
export type ProgressUnit = (typeof PROGRESS_UNITS)[number];

export interface ProgressUnitDefinition {
  /** JOB: a job of the project; GATE: the Judge's call at a gate; OTHER: packaging, the upload. */
  kind: 'JOB' | 'GATE' | 'OTHER';
  /** The job type whose measured run time is this unit's expected time. */
  job?: JobType;
  /** The gate whose Judge call is this unit. */
  gate?: JudgeGate;
  /** The status the unit's work happens in (a job's phase, a gate's review). The unit is done once the project is past it. */
  status?: ProjectStatus;
  /** Expected machine time (seconds) until three real runs are measured. */
  seedSec: number;
  /** Where the seed comes from. */
  seedSource: string;
}

const JUDGE_SEED = 'seed: a Judge call, not measured';

export const PROGRESS_UNIT_DEFINITIONS: Readonly<Record<ProgressUnit, ProgressUnitDefinition>> = {
  RESEARCH: { kind: 'JOB', job: 'RESEARCH', status: 'RESEARCHING', seedSec: 1000, seedSource: 'measured once in production (996 s)' },
  RESEARCH_GATE: { kind: 'GATE', gate: 'RESEARCH', status: 'RESEARCH_REVIEW', seedSec: 60, seedSource: JUDGE_SEED },
  MINING: { kind: 'JOB', job: 'STORY_MINING', status: 'STORY_MINING', seedSec: 660, seedSource: 'measured twice in production (558 s, 775 s)' },
  SELECTION_GATE: { kind: 'GATE', gate: 'STORY_SELECTION', status: 'STORY_SELECTION', seedSec: 60, seedSource: JUDGE_SEED },
  ARCHITECTURE: { kind: 'JOB', job: 'STORY_ARCHITECTURE', status: 'STORY_ARCHITECTING', seedSec: 1300, seedSource: 'measured once in production (1,305 s)' },
  STORY_GATE: { kind: 'GATE', gate: 'STORY', status: 'STORY_REVIEW', seedSec: 60, seedSource: JUDGE_SEED },
  SCRIPT: { kind: 'JOB', job: 'SCRIPT', status: 'SCRIPT_DRAFT', seedSec: 640, seedSource: 'measured five times in production (median 630 s)' },
  SCRIPT_GATE: { kind: 'GATE', gate: 'SCRIPT', status: 'SCRIPT_REVIEW', seedSec: 60, seedSource: JUDGE_SEED },
  NARRATION: { kind: 'JOB', job: 'VOICE', status: 'VOICE_GENERATING', seedSec: 300, seedSource: 'seed: the one measured run is of unknown scope' },
  VOICE_GATE: { kind: 'GATE', gate: 'VOICE', status: 'VOICE_REVIEW', seedSec: 60, seedSource: JUDGE_SEED },
  STORYBOARD: { kind: 'JOB', job: 'VISUAL_PLAN', status: 'VISUAL_PLANNING', seedSec: 1100, seedSource: 'twice the measured 110 s preview (559 s); not measured for a whole film' },
  STORYBOARD_GATE: { kind: 'GATE', gate: 'STORYBOARD', status: 'STORYBOARD_REVIEW', seedSec: 60, seedSource: JUDGE_SEED },
  RENDER: { kind: 'JOB', job: 'ANIMATION_RENDER', seedSec: 3300, seedSource: "the design's 55 min per 12 min of video; a 113 s video measured 15.6 min" },
  RENDER_GATE: { kind: 'GATE', gate: 'ANIMATION', seedSec: 60, seedSource: JUDGE_SEED },
  PACKAGE: { kind: 'OTHER', seedSec: 120, seedSource: 'seed: packaging, not measured' },
  UPLOAD: { kind: 'OTHER', seedSec: 180, seedSource: 'seed: the upload, not measured' },
};

/** The machine work behind each entry: a unit, or a slice of one (the render job is three entries, in the order it works). */
interface StepSlice {
  unit: ProgressUnit;
  from: number;
  to: number;
}
const whole = (unit: ProgressUnit): StepSlice => ({ unit, from: 0, to: 1 });

/**
 * How far through the render job each of its three entries reaches: it designs the cast first (Generate visuals),
 * stages the shots and draws what is missing (Edit), then renders, reviews the look, re-stages what failed, renders
 * again and mixes (Render). Shares of the job's time, not measured: seeds.
 */
export const RENDER_SHARES = { generate: 0.15, edit: 0.5 } as const;

const STEP_SLICES: Readonly<Record<ProductionStep, readonly StepSlice[]>> = {
  DISCOVER: [],
  GATE_1: [],
  RESEARCH: [whole('RESEARCH')],
  EVALUATE: [whole('RESEARCH_GATE')],
  COMMISSION: [],
  SCRIPT: [whole('MINING'), whole('SELECTION_GATE'), whole('ARCHITECTURE'), whole('STORY_GATE'), whole('SCRIPT')],
  SCRIPT_QA: [whole('SCRIPT_GATE')],
  NARRATE: [whole('NARRATION'), whole('VOICE_GATE')],
  PLAN_VISUALS: [whole('STORYBOARD'), whole('STORYBOARD_GATE')],
  GENERATE_VISUALS: [{ unit: 'RENDER', from: 0, to: RENDER_SHARES.generate }],
  EDIT: [{ unit: 'RENDER', from: RENDER_SHARES.generate, to: RENDER_SHARES.edit }],
  RENDER: [{ unit: 'RENDER', from: RENDER_SHARES.edit, to: 1 }],
  INDEPENDENT_QA: [whole('RENDER_GATE')],
  PACKAGE: [whole('PACKAGE')],
  GATE_2: [],
  PUBLISH: [whole('UPLOAD')],
};

/**
 * Each entry's machine work at the seeds (seconds; a gate of the owner's and Gate 2 weigh nothing): what the journey
 * (journey.ts) weighs its steps' own shares by when it fills one of its six steps.
 */
export const STEP_SEED_SEC: Readonly<Record<ProductionStep, number>> = Object.fromEntries(
  PRODUCTION_STEPS.map((step) => [step, STEP_SLICES[step].reduce((sum, x) => sum + (x.to - x.from) * PROGRESS_UNIT_DEFINITIONS[x.unit].seedSec, 0)]),
) as Record<ProductionStep, number>;

/** Expected machine time of a unit, as a range, and whether it was measured. */
export interface UnitDuration {
  /** 25th percentile, seconds. */
  lowSec: number;
  /** The median, seconds: the unit's weight in the percentage. */
  midSec: number;
  /** 75th percentile. */
  highSec: number;
  /** 90th percentile: a running job past it is slower than usual. */
  slowSec: number;
  basis: 'MEASURED' | 'SEEDED';
}
export type UnitDurations = Readonly<Record<ProgressUnit, UnitDuration>>;

/** A seed as a range: half to one and a half times the seed, slow at twice (the audit's "seed: twice the median"). */
export function seedDuration(seedSec: number): UnitDuration {
  return { lowSec: Math.round(seedSec * 0.5), midSec: seedSec, highSec: Math.round(seedSec * 1.5), slowSec: seedSec * 2, basis: 'SEEDED' };
}

/** Every unit's seed (what an estimate rests on until real runs are measured). */
export const SEED_DURATIONS: UnitDurations = Object.fromEntries(PROGRESS_UNITS.map((u) => [u, seedDuration(PROGRESS_UNIT_DEFINITIONS[u].seedSec)])) as Record<ProgressUnit, UnitDuration>;

// ── The words (one table: the dashboard never invents its own) ───────────────

export const WAITING_CODES = [
  // NOBODY
  'PUBLISHED',
  'ARCHIVED',
  // FAILURE
  'JOB_FAILED',
  'RENDER_FAILED',
  'UPLOAD_FAILED',
  // BUDGET
  'BUDGET_STOP',
  // OWNER
  'GATE_RESEARCH',
  'GATE_STORY_SELECTION',
  'GATE_STORY',
  'GATE_SCRIPT',
  'GATE_VOICE',
  'GATE_STORYBOARD',
  'GATE_VISUALS',
  'GATE_2',
  'GATE_2_UNPACKAGED',
  'GATE_2_UNJUDGED',
  'GATE_2_SENT_BACK',
  'GATE_2_ESCALATED',
  'START',
  'RESTART',
  'AUTOPILOT_OFF_GATE',
  'AUTOPILOT_OFF_START',
  'JUDGE_ESCALATED',
  'SEND_BACK_LIMIT',
  'JUDGE_UNAVAILABLE',
  'CONFIG',
  'DECISION_STUCK',
  'NOTHING_TO_JUDGE',
  'CANNOT_START',
  'CANNOT_APPROVE',
  'CANNOT_SEND_BACK',
  'PRONUNCIATION',
  'NARRATION_BLOCKED',
  'NO_NARRATION',
  'RENDER_BLOCKED',
  'HELD',
  'ESCALATED',
  'CHANNEL_PAUSED',
  // WORKER
  'RUNNING',
  'SLOW',
  'WORKER_SILENT',
  'UPLOADING',
  // QUEUE
  'QUEUED_NEXT',
  'QUEUED_BEHIND_ONE',
  'QUEUED_BEHIND',
  'RETRY',
  'UPLOAD_QUEUED',
  // JUDGE
  'JUDGING',
  // AUTOPILOT
  'STARTING',
  'REDOING',
  // EPISODE (an episode's story held for its episode; not produced for a film)
  'EPISODE_HOLD',
  // SCHEDULE
  'GOES_PUBLIC',
  'UPLOAD_WAITING',
  // STALLED
  'IDLE',
  'NO_WORKER',
  'WORKER_GONE',
  'UPLOAD_STUCK',
] as const;
export type WaitingCode = (typeof WAITING_CODES)[number];

export const PROGRESS_ACTIONS = [
  'OPEN',
  'WATCH',
  'REVIEW_RESEARCH',
  'CHOOSE_STORIES',
  'REVIEW_STORY',
  'REVIEW_SCRIPT',
  'REVIEW_VOICE',
  'NARRATE',
  'REVIEW_STORYBOARD',
  'WATCH_VIDEO',
  'START',
  'RETRY',
  'RENDER_AGAIN',
  'APPROVE_AGAIN',
  'SEE_BUDGET',
  'OPEN_CHANNEL',
  'NUDGE',
] as const;
export type ProgressActionKey = (typeof PROGRESS_ACTIONS)[number];

/**
 * Every word of the progress model that reaches the owner: the names of the entries and the phases, who has the ball,
 * the reason in a sentence, and the label of the one action. Plain and short, written for a phone. A reason states
 * facts that stay true between two refreshes: it never says "for 4 min" or "at 18:00" (the card shows those from
 * `since`, `until` and `timing`, in the owner's own time zone). {words} in braces are filled by the model.
 */
export const PROGRESS_WORDS = {
  steps: {
    DISCOVER: 'Discover',
    GATE_1: 'Gate 1',
    RESEARCH: 'Research',
    EVALUATE: 'Evaluate',
    COMMISSION: 'Commission',
    SCRIPT: 'Script',
    SCRIPT_QA: 'Script QA',
    NARRATE: 'Narrate',
    PLAN_VISUALS: 'Plan visuals',
    GENERATE_VISUALS: 'Generate visuals',
    EDIT: 'Edit',
    RENDER: 'Render',
    INDEPENDENT_QA: 'Independent QA',
    PACKAGE: 'Publishing package',
    GATE_2: 'Gate 2',
    PUBLISH: 'Publish',
  } satisfies Record<ProductionStep, string>,
  phases: { IDEA: 'Idea', WORDS: 'Words', VOICE: 'Voice', PICTURE: 'Picture', RELEASE: 'Release' } satisfies Record<ProductionPhase, string>,
  who: {
    WORKER: 'Working',
    QUEUE: 'In the queue',
    JUDGE: 'The Judge',
    AUTOPILOT: 'The Autopilot',
    OWNER: 'You',
    BUDGET: 'Budget',
    FAILURE: 'Failed',
    EPISODE: 'Its episode',
    SCHEDULE: 'Scheduled',
    NOBODY: 'Nobody',
    STALLED: 'Stalled',
  } satisfies Record<WaitingOn, string>,
  /** What a gate decides, as the reasons name it. */
  things: {
    RESEARCH: 'the research',
    STORY_SELECTION: 'the story choice',
    STORY: 'the story plan',
    SCRIPT: 'the script',
    VOICE: 'the narration',
    STORYBOARD: 'the storyboard',
    ANIMATION: 'the video',
    COMMISSION: 'the story',
    EPISODE: 'the running order',
    EPISODE_FINAL: 'the episode',
  } satisfies Record<JudgeGate, string>,
  reasons: {
    PUBLISHED: 'Published',
    ARCHIVED: 'Archived',
    JOB_FAILED: '{step} failed{after}',
    RENDER_FAILED: 'The render failed',
    UPLOAD_FAILED: 'The upload failed',
    BUDGET_STOP: 'Stopped at the budget cap',
    GATE_RESEARCH: 'Your call: the research',
    GATE_STORY_SELECTION: 'Choose the stories to tell',
    GATE_STORY: 'Your call: the story plan',
    GATE_SCRIPT: 'Your call: the script',
    GATE_VOICE: 'Your call: the narration',
    GATE_STORYBOARD: 'Your call: the storyboard',
    GATE_VISUALS: 'Your call: the pictures',
    GATE_2: 'Watch the video and approve it',
    GATE_2_UNPACKAGED: 'Watch the video. It has no title or thumbnail yet',
    GATE_2_UNJUDGED: 'Watch the video. The Judge has not checked it',
    GATE_2_SENT_BACK: 'The Judge says it is not ready. Watch it and decide',
    GATE_2_ESCALATED: 'The Judge passed this video to you',
    START: 'Ready for the next step: {step}',
    RESTART: 'Nothing is running. Start this step again: {step}',
    AUTOPILOT_OFF_GATE: 'The Autopilot is off. Your call: {thing}',
    AUTOPILOT_OFF_START: 'The Autopilot is off. Start the next step: {step}',
    JUDGE_ESCALATED: 'The Judge passed this to you',
    SEND_BACK_LIMIT: 'Sent back as often as allowed. Yours now',
    JUDGE_UNAVAILABLE: 'The Judge could not answer. Ask again or decide yourself',
    CONFIG: 'Nothing paid starts until the channel guide is fixed',
    DECISION_STUCK: 'A decision was made but nothing moved. Take a look',
    NOTHING_TO_JUDGE: 'Nothing is under review here. Take a look',
    CANNOT_START: 'The next step could not start',
    CANNOT_APPROVE: 'The Judge passed it, but it could not be approved',
    CANNOT_SEND_BACK: 'The Judge sent it back, but the redo could not start',
    PRONUNCIATION: 'Names need a pronunciation before the narration',
    NARRATION_BLOCKED: 'The narration cannot start',
    NO_NARRATION: 'There is no narration of the whole script yet',
    RENDER_BLOCKED: 'The render cannot start',
    HELD: 'On hold',
    ESCALATED: 'This needs you',
    CHANNEL_PAUSED: '{channel} is {state}',
    RUNNING: 'Working on: {step}',
    SLOW: 'Taking longer than usual (usually about {usual})',
    WORKER_SILENT: 'The worker has gone quiet. The job is retried on its own',
    UPLOADING: 'Uploading',
    QUEUED_NEXT: 'Next in the queue',
    QUEUED_BEHIND_ONE: 'Queued behind 1 job',
    QUEUED_BEHIND: 'Queued behind {ahead} jobs',
    RETRY: 'It failed. Try {attempt} of {max} is waiting',
    UPLOAD_QUEUED: 'Waiting to upload',
    JUDGING: 'The Judge is reviewing {thing}',
    STARTING: 'Starting: {step}',
    REDOING: "Redoing it with the Judge's fixes",
    EPISODE_HOLD: 'Waiting for the other stories',
    GOES_PUBLIC: 'Uploaded. It goes public at the set time',
    // True of every wait, as the episode page's own sentence for one is (EPISODE_FINAL_WORDS.publication.WAITING, too
    // long for a card): a film's upload also waits after an interrupted fetch, or with the video already up and only
    // its thumbnail left, and "the platform asked us to wait" was said of them all.
    UPLOAD_WAITING: 'Publishing is not finished yet. It is tried again by itself',
    IDLE: 'Nothing is running. Nudge the Autopilot to carry on.',
    NO_WORKER: 'No worker is taking jobs',
    WORKER_GONE: 'The worker stopped and the job was not picked up again',
    UPLOAD_STUCK: 'The upload has not moved',
  } satisfies Record<WaitingCode, string>,
  actions: {
    OPEN: 'Open',
    WATCH: 'Watch',
    REVIEW_RESEARCH: 'Review the research',
    CHOOSE_STORIES: 'Choose stories',
    REVIEW_STORY: 'Review the story',
    REVIEW_SCRIPT: 'Review the script',
    REVIEW_VOICE: 'Review the narration',
    NARRATE: 'Narrate the script',
    REVIEW_STORYBOARD: 'Review the storyboard',
    WATCH_VIDEO: 'Watch the video',
    START: 'Start',
    RETRY: 'Retry',
    RENDER_AGAIN: 'Render again',
    APPROVE_AGAIN: 'Approve again',
    SEE_BUDGET: 'See the budget',
    OPEN_CHANNEL: 'Open the channel',
    NUDGE: 'Nudge',
  } satisfies Record<ProgressActionKey, string>,
  /** The Start button of a step that ran before and has to be started again (RESTART). */
  startAgain: 'Start it again',
  /**
   * What one entry of the step strip says about itself. A WAITING entry is "waiting for you" when only the owner can
   * move it, "held" when a pause or a hold keeps it, and plain "waiting" otherwise (a publish time).
   */
  stepStates: {
    DONE: 'Done',
    ACTIVE: 'Working',
    WAITING_YOU: 'Waiting for you',
    WAITING: 'Waiting',
    HELD: 'Held',
    BLOCKED: 'Blocked',
    TODO: 'Not started',
  } satisfies Record<StepShownState, string>,
} as const;

/** How the dashboard shows one entry: its StepStatus, with WAITING told apart by who can move it. */
export const STEP_SHOWN_STATES = ['DONE', 'ACTIVE', 'WAITING_YOU', 'WAITING', 'HELD', 'BLOCKED', 'TODO'] as const;
export type StepShownState = (typeof STEP_SHOWN_STATES)[number];

function say(code: WaitingCode, vars: Readonly<Record<string, string | number>> = {}): string {
  return PROGRESS_WORDS.reasons[code].replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ''));
}

/** "11 min", "2 h", "45 s": a usual duration in the reasons (a fact, not a countdown). */
export function durationWords(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 360) / 10} h`;
}

// ── Escalations ──────────────────────────────────────────────────────────────

/** What an escalation is about, as the model reads it. */
export const ESCALATION_KINDS = [
  'budget',
  'config',
  'judge-unavailable',
  'judge-escalated',
  'rounds-exhausted',
  'stuck',
  'job-failed',
  'nothing-to-judge',
  'cannot-start',
  'cannot-approve',
  'cannot-send-back',
  'pronunciation',
  'narration-blocked',
  'no-narration',
  'render-failed',
  'render-blocked',
  'hold',
  'other',
] as const;
export type EscalationKind = (typeof ESCALATION_KINDS)[number];

/** Other spellings of a code (the audit proposed upper-case names; the Autopilot writes the short ones). */
const CODE_ALIASES: Readonly<Record<string, EscalationKind>> = {
  'cost-overrun': 'budget',
  'failed-job': 'job-failed',
  failure: 'job-failed',
  'send-back-limit': 'rounds-exhausted',
  blocked: 'cannot-start',
};

/** The prefix of an escalation's dedupe key (what an event carries when it has no code). */
const KEY_PREFIXES: readonly (readonly [string, EscalationKind])[] = [
  ['budget:', 'budget'],
  ['render-cap:', 'budget'],
  ['config:', 'config'],
  ['settings:', 'config'],
  ['grants:', 'config'],
  ['unavailable:', 'judge-unavailable'],
  ['stuck:', 'stuck'],
  ['failed:', 'job-failed'],
  ['none:', 'nothing-to-judge'],
  ['start:', 'cannot-start'],
  ['voice-blocked:', 'narration-blocked'],
  ['no-narration:', 'no-narration'],
  ['no-full-run:', 'no-narration'],
  ['render-failed:', 'render-failed'],
  ['render-blocked:', 'render-blocked'],
  ['no-episode:', 'hold'],
];

/**
 * The last resort, for an escalation with neither a code nor a key (the Judge's own, written before escalations
 * carried a code): the two a card must not get wrong, read from the sentence the Autopilot writes.
 */
const SENTENCE_HINTS: readonly (readonly [RegExp, EscalationKind])[] = [
  [/over its budget|above the cap per render|cannot be priced/i, 'budget'],
  [/\(the limit is \d+\)/i, 'rounds-exhausted'],
];

/**
 * What an escalation is about: by its code when the event has one, by the prefix of its key when it has none, and for
 * an event with neither, the Judge's own (it names a judgement) or `other`.
 */
export function classifyEscalation(e: { code?: string | null; key?: string | null; judgementId?: string | null; message?: string | null }): EscalationKind {
  if (e.code) {
    const code = e.code.trim().toLowerCase().replace(/_/g, '-');
    if ((ESCALATION_KINDS as readonly string[]).includes(code)) return code as EscalationKind;
    const alias = CODE_ALIASES[code];
    if (alias) return alias;
  }
  if (e.key) {
    const hit = KEY_PREFIXES.find(([prefix]) => e.key!.startsWith(prefix));
    if (hit) return hit[1];
  }
  if (!e.code && !e.key && e.message) {
    const hint = SENTENCE_HINTS.find(([re]) => re.test(e.message!));
    if (hint) return hint[1];
  }
  return e.judgementId ? 'judge-escalated' : 'other';
}

// ── The snapshot: plain rows, dates as ISO strings ───────────────────────────

/** A job as the model reads it (no input, result or saved progress). */
export interface SnapshotJob {
  id: string;
  type: JobType;
  status: JobStatus;
  phaseSeq: number;
  /** Tries made so far (counted when a worker claims the job). */
  attempts: number;
  maxAttempts: number;
  isMock: boolean;
  /** The last error (a queued job with one is a retry). */
  error: string | null;
  createdAt: string;
  /** Not claimable before this time (a retry's backoff). */
  runAfter: string | null;
  /** The worker's last heartbeat while it runs. */
  lockedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** The newest progress note of a running job. */
  note?: { message: string; at: string; step: string | null; fraction: number | null } | null;
  /**
   * The render an ANIMATION_RENDER job makes (its input's renderId). A retried render job is a new job that names the
   * same render, while the render's own row keeps the old job until a worker claims the new one.
   */
  renderId?: string | null;
}

/** An Autopilot action from the activity log. */
export interface SnapshotAction {
  action: string;
  gate: JudgeGate | null;
  judgementId: string | null;
  /** An escalation's code (absent on events written before escalations carried one). */
  code: string | null;
  /** An escalation's dedupe key (absent on the Judge's own). */
  key: string | null;
  message: string;
  at: string;
}

/** An animated render of one storyboard version, with the Judge's newest verdict on it and its package. */
export interface SnapshotRender {
  id: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  jobId: string | null;
  /** The status of its job (a queued render whose job failed or was cancelled never runs). */
  jobStatus: JobStatus | null;
  storyboardVersion: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  judgement: { verdict: JudgeVerdict; advisory: boolean; summary: string; at: string } | null;
  /** When it was packaged (title options, description, thumbnail); null: it is not. */
  packagedAt: string | null;
}

/** What the person approved at Gate 2, and what became of it. */
export interface SnapshotPublication {
  id: string;
  renderId: string;
  /** SCHEDULED (waiting to upload), UPLOADING, WAITING (a platform limit; tried again at notBefore), PUBLISHED (uploaded; public at publishAt), FAILED. */
  status: string;
  /** When it goes public (null: as soon as it is uploaded). */
  publishAt: string | null;
  notBefore: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  uploadedAt: string | null;
}

/** One change of the project's status (the activity log's STATUS_CHANGED), oldest first: the detail view's step times. */
export interface SnapshotStatusChange {
  from: ProjectStatus;
  to: ProjectStatus;
  kind: string;
  actor: string | null;
  at: string;
}

export interface FilmSnapshot {
  kind: 'FILM';
  project: {
    id: string;
    slug: string;
    title: string;
    status: ProjectStatus;
    failedFromStatus: ProjectStatus | null;
    phaseSeq: number;
    createdAt: string;
    statusChangedAt: string;
    archivedAt: string | null;
  };
  channel: { id: string; slug: string; name: string; autonomyLevel: AutonomyLevel; status: string } | null;
  /** The idea the film was started from (Gate 1); null: made by hand. */
  idea: { status: string; createdAt: string; decidedAt: string | null } | null;
  jobs: {
    /** The project's queued and running jobs. */
    active: SnapshotJob[];
    /** The newest job of each type (any status): the failed one of a failed project, the phase's own. */
    latest: SnapshotJob[];
  };
  /** The queue around this production's oldest queued job. */
  queue: {
    /** Jobs anywhere that are due before it. */
    ahead: { type: JobType; status: 'QUEUED' | 'RUNNING'; startedAt: string | null }[];
    /** Jobs running anywhere. */
    running: number;
  };
  /** The newest Autopilot action since the status last changed. */
  lastAction: SnapshotAction | null;
  /** Send-backs used at each gate in its current cycle, with the limit. */
  sendBacks: { gate: JudgeGate; used: number; limit: number }[];
  /**
   * The narration of the approved script: how many voice runs it has, and whether one of them is of the whole script
   * (asked for, running or done). Every run (an audition, a section, the whole script) is the VOICE job and ends at
   * the VOICE gate, so the status alone does not say whether the film is narrated. No runs at all: the status is
   * trusted.
   */
  narration: { runs: number; whole: boolean };
  /** The newest approved storyboard of the whole film; null: none. */
  storyboard: { id: string; version: number } | null;
  /** Its newest render. */
  render: SnapshotRender | null;
  /** Renders of previews (storyboards of part of the script), all of them, and the newest: they finish no step. */
  preview: { renders: number; newest: SnapshotRender | null } | null;
  /** The newest publication that has not failed, else the newest. */
  publication: SnapshotPublication | null;
  spend: { spentUsd: number; includesEstimates: boolean; unpricedCalls: number };
  /** The per-video cap that applies, or why it cannot be read. */
  cap: { usd: number; source: 'channel' | 'platform' } | { error: string };
  /** Any of its jobs used a mock provider. */
  mock: boolean;
  /** Detail view only. */
  history?: SnapshotStatusChange[];
}

/**
 * What deriveProgress reads. A union by `kind`: a film today; an episode adds its own member (its row, its candidates,
 * segments and cut, and each member project's own snapshot) without changing this one.
 */
export type ProductionSnapshot = FilmSnapshot;

/** What the model is told about the system around the production. */
export interface ProgressContext {
  /** The time, ISO. The model has no clock of its own. */
  now: string;
  /** AUTOPILOT_ENABLED: off, the Judge only advises and every gate and start is the owner's. */
  autopilotEnabled: boolean;
  /** Worker slots (WORKER_CONCURRENCY). */
  workerConcurrency: number;
  /** A running job silent this long is taken from its worker and retried (JOB_LOCK_TIMEOUT_MS). */
  lockTimeoutMs: number;
  /** How often a worker says a job is alive. Three missed and the card says so. Default 30 s. */
  heartbeatMs?: number;
  /** Nothing running, nothing waiting on a person, for this long: stalled. Default two minutes. */
  stallAfterMs?: number;
  /** An upload that has not moved for this long is stuck. Default fifteen minutes. */
  uploadStuckMs?: number;
  /** Expected machine time per unit for this production (measured where three runs exist); absent: the seeds. */
  durations?: UnitDurations;
  /** What each unit usually costs (USD), for the expected total; absent: no expected total. */
  unitCostsUsd?: Readonly<Partial<Record<ProgressUnit, number>>>;
  /** Include each step's start and end (from snapshot.history): the detail view. */
  detail?: boolean;
}

// ── The answer ───────────────────────────────────────────────────────────────

export interface StepProgress {
  step: ProductionStep;
  phase: ProductionPhase;
  status: StepStatus;
  /** Of this step's own machine work, 0–100. */
  percent: number;
  /** An episode's "2 of 3 stories" (not produced for a film). */
  count?: { done: number; total: number; unit: 'stories' | 'segments' | 'takes' };
  /** Detail view only. */
  startedAt?: string | null;
  finishedAt?: string | null;
  decidedBy?: 'judge' | 'owner' | 'code' | null;
  mock?: boolean;
}

export interface PhaseProgress {
  phase: ProductionPhase;
  status: StepStatus;
  percent: number;
}

export interface ProgressAction {
  key: ProgressActionKey;
  label: string;
  /** The page where it is decided or watched. */
  href: string;
  /** Set when the action is a call, not a page: POST this path (the nudge). */
  post: string | null;
}

export interface ProductionProgress {
  kind: ProductionKind;
  id: string;
  href: string;
  title: string;
  channel: { id: string; slug: string; name: string; autonomyLevel: AutonomyLevel } | null;
  /** 0–100: the machine's work done, by its usual time. 100 only when published. */
  percent: number;
  finished: boolean;
  /** The current entry and its phase. */
  step: ProductionStep;
  phase: ProductionPhase;
  steps: StepProgress[];
  phases: PhaseProgress[];
  /** What is happening, in a sentence (a running job's newest note, the queue, the Autopilot's last action). */
  activity: { text: string; since: string; jobType: JobType | null; fraction: number | null; attempt: number | null; maxAttempts: number | null } | null;
  waitingOn: {
    who: WaitingOn;
    code: WaitingCode;
    /** Short and plain, from PROGRESS_WORDS. */
    reason: string;
    /** The specifics, as recorded: an error's first line, the Autopilot's or the Judge's sentence. */
    detail: string | null;
    /** Since when (the fact that made it so). */
    since: string;
    /** When the wait ends on its own, when it does (a retry's backoff, the next upload attempt, the publish time). */
    until: string | null;
    action: ProgressAction | null;
  };
  health: ProgressHealth;
  timing: {
    startedAt: string;
    statusSince: string;
    slow: boolean;
    /** Machine work left, as a range. Never the owner's time. */
    left: { lowSec: number; midSec: number; highSec: number; basis: 'MEASURED' | 'SEEDED' | 'MIXED' } | null;
    publishesAt: string | null;
    finishedAt: string | null;
  };
  cost: {
    spentUsd: number;
    capUsd: number | null;
    capSource: 'channel' | 'platform' | 'episode' | null;
    capError: string | null;
    /** An episode's committed budget (null for a film). */
    committedUsd: number | null;
    expectedTotalUsd: number | null;
    over: boolean;
    /** Whether anything holds the production to the cap: only the Autopilot checks it, so only above L0 with the Autopilot on. */
    enforced: boolean;
    includesEstimates: boolean;
    unpricedCalls: number;
  };
  rework: { gate: JudgeGate | 'REPLACEMENTS' | 'REPITCHES'; used: number; limit: number }[];
  /** Renders of previews (storyboards of part of the script), which finish no step: shown, never counted. */
  preview: { renders: number; status: string | null; finishedAt: string | null; judge: JudgeVerdict | null; packaged: boolean } | null;
  flags: { mock: boolean; autopilotOff: boolean; archived: boolean; channelPaused: boolean };
  /** A member project's episode (not produced for a film). */
  episode?: { id: string; theme: string | null; href: string };
  /** An episode's stories and frame; detail view only. */
  children?: ProductionProgress[];
}

// ── The model ────────────────────────────────────────────────────────────────

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};
const firstLine = (s: string | null | undefined, max = 240): string | null => {
  const line = (s ?? '').split('\n')[0]!.trim();
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/**
 * The line under a waiting upload's sentence. A waiting publication's stored error is the platform's or the Publisher's
 * own text (the platform's JSON included): it stays in the record and is never shown. The one wait a film's snapshot
 * can tell apart is said in the episode page's words: the video is up and its thumbnail is tried again (the
 * Publisher's own note says so). Any other wait has its sentence alone, which is true of them all: whether the video
 * went up is not in the snapshot, and a line that guessed would say "nothing was sent" of a video that is out.
 */
export function uploadWaitDetail(pub: Pick<SnapshotPublication, 'error' | 'notBefore'>, now: number): string | null {
  if (!UPLOAD_WAIT_WORDS.out.thumbnail.match.test(pub.error ?? '')) return null;
  return uploadWaitWords({ error: pub.error, videoOut: true, when: aboutIn(pub.notBefore, new Date(now)) }).details;
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const idx = (s: ProjectStatus) => statusIndex(s);

/** Jobs that run beside the main line and decide nothing about where the production stands. */
const SIDE_ACTIVITY: readonly JobType[] = ['STORY_ANGLES', 'STORYBOARD_PREVIEW'];

/** A running job's share done by time alone: never complete (time alone finishes nothing). */
const byTime = (elapsedMs: number, expectedSec: number) => (expectedSec > 0 ? clamp(elapsedMs / 1000 / expectedSec, 0, 0.9) : 0);

/**
 * How far a running render job is, 0–1, from its newest note: the note's step places it in the job's own order, and
 * time fills the space inside a step. Only the frame render reports a fraction of its own.
 */
function renderFraction(job: SnapshotJob, nowMs: number, expectedSec: number): number {
  const elapsed = Math.max(0, nowMs - (ms(job.startedAt) ?? nowMs));
  const timed = byTime(elapsed, expectedSec);
  const step = job.note?.step ?? null;
  const f = job.note?.fraction ?? null;
  const { generate, edit } = RENDER_SHARES;
  // No note yet: it has only just been claimed.
  if (step === null || step === 'direct' || step === 'inputs') return clamp(timed, 0, generate);
  // FIX-AT-SOURCE (SW-049): the look on stills, its redraws and re-staging come before the one render of the video.
  if (step === 'look.1' || step === 'look.2' || step.startsWith('restage') || step.startsWith('redraw')) return clamp(timed, edit, edit + 0.05);
  if (step === 'render') return edit + 0.05 + 0.4 * clamp(f ?? 0, 0, 1);
  // A render made before it: its second pass.
  if (step === 'render.2') return edit + 0.35 + 0.1 * clamp(f ?? 0, 0, 1);
  if (step === 'mix' || step === 'mux' || step === 'probe' || step === 'store') return clamp(timed, edit + 0.45, 0.98);
  // choreograph.N, cast, review, and any step this table does not know: staging (the Edit entry).
  return clamp(timed, generate, edit);
}

type RenderState = 'NONE' | 'ACTIVE' | 'FAILED' | 'DONE';

/**
 * A render as it stands: a queued or running one whose job failed has failed; one whose job was cancelled was never
 * made. Whatever its row says, a render with a queued or running job of its own (`retried`: the owner retried the
 * failed or cancelled job, and no worker has claimed the new one yet) is being made.
 */
function renderState(r: SnapshotRender | null, retried = false): RenderState {
  if (!r) return 'NONE';
  if (r.status === 'SUCCEEDED') return 'DONE';
  if (retried) return 'ACTIVE';
  if (r.status === 'FAILED') return 'FAILED';
  if (r.jobStatus === 'FAILED') return 'FAILED';
  if (r.jobStatus === 'CANCELLED') return 'NONE';
  return 'ACTIVE';
}

/** Where the film's back half is read from. */
type Track = 'FRONT' | 'ARTIFACTS' | 'STATUS';

interface Waiting {
  who: WaitingOn;
  code: WaitingCode;
  vars?: Record<string, string | number>;
  detail?: string | null;
  since: string;
  until?: string | null;
  action: ProgressActionKey | null;
  /** The entry the answer is about (default: where the status stands). */
  step: ProductionStep;
  health?: ProgressHealth;
  slow?: boolean;
}

const GATE_CODE: Readonly<Partial<Record<JudgeGate, WaitingCode>>> = {
  RESEARCH: 'GATE_RESEARCH',
  STORY_SELECTION: 'GATE_STORY_SELECTION',
  STORY: 'GATE_STORY',
  SCRIPT: 'GATE_SCRIPT',
  VOICE: 'GATE_VOICE',
  STORYBOARD: 'GATE_STORYBOARD',
};
const GATE_ACTION: Readonly<Partial<Record<JudgeGate, ProgressActionKey>>> = {
  RESEARCH: 'REVIEW_RESEARCH',
  STORY_SELECTION: 'CHOOSE_STORIES',
  STORY: 'REVIEW_STORY',
  SCRIPT: 'REVIEW_SCRIPT',
  VOICE: 'REVIEW_VOICE',
  STORYBOARD: 'REVIEW_STORYBOARD',
};

/** The page of the project where a step is started, reviewed or watched. */
const STEP_PAGE: Readonly<Record<ProductionStep, string>> = {
  DISCOVER: '',
  GATE_1: '',
  RESEARCH: '/research',
  EVALUATE: '/research',
  COMMISSION: '/research',
  SCRIPT: '/story',
  SCRIPT_QA: '/script',
  NARRATE: '/voice',
  PLAN_VISUALS: '/storyboard',
  GENERATE_VISUALS: '/animation',
  EDIT: '/animation',
  RENDER: '/animation',
  INDEPENDENT_QA: '/animation',
  PACKAGE: '/animation',
  GATE_2: '/animation',
  PUBLISH: '',
};

const ESCALATION_ANSWER: Readonly<Record<EscalationKind, { who: WaitingOn; code: WaitingCode; health?: ProgressHealth; action?: ProgressActionKey }>> = {
  budget: { who: 'BUDGET', code: 'BUDGET_STOP', action: 'SEE_BUDGET' },
  config: { who: 'OWNER', code: 'CONFIG', health: 'STUCK', action: 'OPEN_CHANNEL' },
  'judge-unavailable': { who: 'OWNER', code: 'JUDGE_UNAVAILABLE' },
  'judge-escalated': { who: 'OWNER', code: 'JUDGE_ESCALATED' },
  'rounds-exhausted': { who: 'OWNER', code: 'SEND_BACK_LIMIT' },
  stuck: { who: 'OWNER', code: 'DECISION_STUCK' },
  'job-failed': { who: 'FAILURE', code: 'JOB_FAILED', action: 'RETRY' },
  'nothing-to-judge': { who: 'OWNER', code: 'NOTHING_TO_JUDGE' },
  'cannot-start': { who: 'OWNER', code: 'CANNOT_START' },
  'cannot-approve': { who: 'OWNER', code: 'CANNOT_APPROVE' },
  'cannot-send-back': { who: 'OWNER', code: 'CANNOT_SEND_BACK' },
  pronunciation: { who: 'OWNER', code: 'PRONUNCIATION', action: 'REVIEW_VOICE' },
  'narration-blocked': { who: 'OWNER', code: 'NARRATION_BLOCKED', action: 'REVIEW_VOICE' },
  'no-narration': { who: 'OWNER', code: 'NO_NARRATION', action: 'NARRATE' },
  'render-failed': { who: 'FAILURE', code: 'RENDER_FAILED', action: 'RENDER_AGAIN' },
  'render-blocked': { who: 'OWNER', code: 'RENDER_BLOCKED' },
  hold: { who: 'OWNER', code: 'HELD' },
  other: { who: 'OWNER', code: 'ESCALATED' },
};

function deriveFilm(s: FilmSnapshot, ctx: ProgressContext): ProductionProgress {
  const now = ms(ctx.now) ?? 0;
  const { project } = s;
  const durations = ctx.durations ?? SEED_DURATIONS;
  const heartbeatMs = ctx.heartbeatMs ?? 30_000;
  const stallAfterMs = ctx.stallAfterMs ?? 120_000;
  const uploadStuckMs = ctx.uploadStuckMs ?? 15 * 60_000;
  const level = progressLevel(s.channel?.autonomyLevel ?? 'L0');
  const auto = level === 'L1' && ctx.autopilotEnabled;
  const failed = project.status === 'FAILED';
  const effective: ProjectStatus = failed ? (project.failedFromStatus && project.failedFromStatus !== 'FAILED' ? project.failedFromStatus : 'IDEA') : project.status;
  const at = idx(effective);
  const track: Track = at < idx('STORYBOARD_APPROVED') ? 'FRONT' : effective === 'STORYBOARD_APPROVED' ? 'ARTIFACTS' : 'STATUS';
  const fromIdea = s.idea !== null && s.idea.status === 'STARTED';
  // Past the VOICE gate the narration was approved. Before it, the film is narrated once a run covers the whole script.
  const narrated = at >= idx('VOICE_COMPLETE') || s.narration.whole || s.narration.runs === 0;
  const base = `/projects/${project.slug}`;

  const latest = (type: JobType) => s.jobs.latest.find((j) => j.type === type) ?? null;
  const running = (types: readonly JobType[]) => s.jobs.active.find((j) => j.status === 'RUNNING' && types.includes(j.type)) ?? null;

  // ── Facts of the back half ──
  const render = track === 'ARTIFACTS' ? s.render : null;
  // The render's job: the one its row names, or one that names it (a retry, until a worker claims it and the row follows).
  const ofRender = (j: SnapshotJob) => j.type === 'ANIMATION_RENDER' && render !== null && (j.id === render.jobId || (j.renderId != null && j.renderId === render.id));
  const renderJobs = s.jobs.active.filter(ofRender);
  const renderJob = renderJobs.find((j) => j.status === 'RUNNING') ?? renderJobs[0] ?? null;
  const rState = renderState(render, renderJob !== null);
  const pub = s.publication;
  const pubLive = pub !== null && pub.status !== 'FAILED';
  const publishedAt = pub?.status === 'PUBLISHED' ? Math.max(ms(pub.uploadedAt) ?? ms(pub.updatedAt) ?? 0, ms(pub.publishAt) ?? 0) : null;
  const finished = (publishedAt !== null && publishedAt <= now) || (track === 'STATUS' && effective === 'PUBLISHED' && !failed);

  // ── The main line's job: what the production is doing, if anything ──
  const isMain = (j: SnapshotJob) => !SIDE_ACTIVITY.includes(j.type) && (j.type !== 'ANIMATION_RENDER' || ofRender(j));
  const byAge = (a: SnapshotJob, b: SnapshotJob) => (ms(a.createdAt) ?? 0) - (ms(b.createdAt) ?? 0);
  const mainJobs = s.jobs.active.filter(isMain).sort(byAge);
  const mainJob = mainJobs.find((j) => j.status === 'RUNNING') ?? mainJobs[0] ?? null;
  const sideJob = s.jobs.active.filter((j) => !isMain(j)).sort(byAge).find((j) => j.status === 'RUNNING') ?? null;

  // ── Done fraction of each unit ──
  const done = {} as Record<ProgressUnit, number>;
  const weight = {} as Record<ProgressUnit, number>;
  for (const unit of PROGRESS_UNITS) {
    const def = PROGRESS_UNIT_DEFINITIONS[unit];
    const expected = durations[unit].midSec;
    // A gate the owner decides is no machine work. The research is the owner's at L0, and at L1 unless the film came
    // from an idea the owner approved; every finished render is judged, whatever the level.
    const judged = def.kind !== 'GATE' || unit === 'RENDER_GATE' || (level === 'L1' && !(unit === 'RESEARCH_GATE' && !fromIdea));
    weight[unit] = judged ? expected : 0;
    let d = 0;
    if (def.status) {
      // A passage narrated to hear the voice is not the film's narration: it counts for nothing, running or done.
      const counts = unit !== 'NARRATION' || narrated;
      if (at > idx(def.status)) d = counts ? 1 : 0;
      else if (effective === def.status && def.kind === 'JOB' && !failed && counts) {
        const job = running([def.job!]);
        if (job) d = byTime(now - (ms(job.startedAt) ?? now), expected);
      }
    }
    done[unit] = d;
  }
  if (track === 'ARTIFACTS') {
    if (rState === 'DONE') done.RENDER = 1;
    else if (rState === 'ACTIVE' && renderJob?.status === 'RUNNING') done.RENDER = renderFraction(renderJob, now, durations.RENDER.midSec);
    done.RENDER_GATE = rState === 'DONE' && render!.judgement ? 1 : 0;
    done.PACKAGE = rState === 'DONE' && render!.packagedAt ? 1 : 0;
  } else if (track === 'STATUS') {
    // The status path that mock stages still walk (visuals, edit, render, QA, publish as project statuses).
    const { generate, edit } = RENDER_SHARES;
    const within = (types: readonly JobType[], share: number) => {
      const job = failed ? null : running(types);
      return job ? share * byTime(now - (ms(job.startedAt) ?? now), durations.RENDER.midSec * share) : 0;
    };
    if (effective === 'VISUAL_GENERATING') done.RENDER = within(['VISUAL_GENERATION', 'INFOGRAPHIC'], generate);
    else if (effective === 'VISUAL_REVIEW') done.RENDER = generate;
    else if (effective === 'EDITING') done.RENDER = generate + within(['EDIT'], edit - generate);
    else if (effective === 'RENDERING') done.RENDER = edit + within(['RENDER'], 1 - edit);
    else done.RENDER = 1;
    const qa = latest('QA');
    const qaDone = at > idx('QA') || (effective === 'QA' && qa?.status === 'SUCCEEDED' && qa.phaseSeq === project.phaseSeq);
    const qaJob = effective === 'QA' && !failed ? running(['QA']) : null;
    done.RENDER_GATE = qaDone ? 1 : qaJob ? byTime(now - (ms(qaJob.startedAt) ?? now), durations.RENDER_GATE.midSec) : 0;
    // This path has no package of its own: nothing is left to do for it once the video is approved.
    done.PACKAGE = at >= idx('APPROVED') ? 1 : 0;
    const publishJob = effective === 'APPROVED' && !failed ? running(['PUBLISH']) : null;
    done.UPLOAD = effective === 'PUBLISHED' ? 1 : publishJob ? byTime(now - (ms(publishJob.startedAt) ?? now), durations.UPLOAD.midSec) : 0;
  }
  if (pub?.status === 'PUBLISHED') done.UPLOAD = 1;
  else if (pub?.status === 'UPLOADING') done.UPLOAD = byTime(now - (ms(pub.updatedAt) ?? now), durations.UPLOAD.midSec);

  // ── Who has the ball ──
  const since = project.statusChangedAt;
  const gate = failed ? undefined : PROGRESS_GATE_OF_STATUS[project.status];
  const statusStep = stepOfStatus(project.status, project.failedFromStatus);
  const stale = (iso: string) => now - (ms(iso) ?? now) > stallAfterMs;

  const jobAnswer = (job: SnapshotJob, step: ProductionStep): Waiting => {
    const unit = PROGRESS_UNITS.find((u) => PROGRESS_UNIT_DEFINITIONS[u].job === job.type);
    const usual = unit ? durations[unit] : null;
    if (job.status === 'RUNNING') {
      const started = job.startedAt ?? job.createdAt;
      const silentFor = now - (ms(job.lockedAt) ?? ms(started) ?? now);
      if (silentFor > ctx.lockTimeoutMs + stallAfterMs) return { who: 'STALLED', code: 'WORKER_GONE', since: job.lockedAt ?? started, action: 'OPEN', step, health: 'STUCK' };
      if (silentFor > heartbeatMs * 3) return { who: 'WORKER', code: 'WORKER_SILENT', since: job.lockedAt ?? started, action: 'WATCH', step, health: 'ATTENTION' };
      if (usual && now - (ms(started) ?? now) > usual.slowSec * 1000) return { who: 'WORKER', code: 'SLOW', vars: { usual: durationWords(usual.midSec) }, since: started, action: 'WATCH', step, health: 'ATTENTION', slow: true };
      return { who: 'WORKER', code: 'RUNNING', vars: { step: PROGRESS_WORDS.steps[step] }, since: started, action: 'WATCH', step };
    }
    const due = ms(job.runAfter) ?? ms(job.createdAt) ?? now;
    // The first line of the job's error says in plain words that a service is down, when that is what it waits for
    // (KI-970: the runner writes it above the error itself).
    if (job.attempts >= 1) return { who: 'QUEUE', code: 'RETRY', vars: { attempt: job.attempts + 1, max: job.maxAttempts }, detail: firstLine(job.error), since: job.createdAt, until: due > now ? job.runAfter : null, action: 'WATCH', step, health: 'ATTENTION' };
    if (s.queue.running === 0 && now - due > 60_000) return { who: 'STALLED', code: 'NO_WORKER', since: job.runAfter ?? job.createdAt, action: 'OPEN', step, health: 'STUCK' };
    const ahead = s.queue.ahead.length;
    return { who: 'QUEUE', code: ahead === 0 ? 'QUEUED_NEXT' : ahead === 1 ? 'QUEUED_BEHIND_ONE' : 'QUEUED_BEHIND', vars: { ahead }, since: job.createdAt, action: 'WATCH', step };
  };

  /** The step a job works on (the render job: by its newest note, in the job's own order). */
  const stepOfJob = (job: SnapshotJob): ProductionStep => {
    if (job.type !== 'ANIMATION_RENDER') {
      const unit = PROGRESS_UNITS.find((u) => PROGRESS_UNIT_DEFINITIONS[u].job === job.type);
      const step = unit ? PRODUCTION_STEPS.find((p) => STEP_SLICES[p].some((x) => x.unit === unit)) : undefined;
      return step ?? statusStep;
    }
    if (job.status !== 'RUNNING') return 'GENERATE_VISUALS';
    const d = done.RENDER;
    return d < RENDER_SHARES.generate ? 'GENERATE_VISUALS' : d < RENDER_SHARES.edit ? 'EDIT' : 'RENDER';
  };

  /** A step the owner starts (L0, the Autopilot off) or the Autopilot does. */
  const startAnswer = (step: ProductionStep, ownerAlways = false): Waiting => {
    const vars = { step: PROGRESS_WORDS.steps[step] };
    if (level === 'L0' || ownerAlways) return { who: 'OWNER', code: 'START', vars, since, action: 'START', step };
    if (!ctx.autopilotEnabled) return { who: 'OWNER', code: 'AUTOPILOT_OFF_START', vars, since, action: 'START', step };
    const last = s.lastAction?.at ?? since;
    if (stale(last)) return { who: 'STALLED', code: 'IDLE', since: last, action: 'NUDGE', step, health: 'STUCK' };
    return { who: 'AUTOPILOT', code: 'STARTING', vars, since: last, action: null, step };
  };

  /** The Judge's call at a gate: reviewing, or (nothing came of it for too long) stalled. */
  const judgeAnswer = (thing: JudgeGate, unit: ProgressUnit, from: string, step: ProductionStep): Waiting => {
    const patience = Math.max(stallAfterMs, durations[unit].slowSec * 1000 * 1.5);
    if (now - (ms(from) ?? now) > patience) return { who: 'STALLED', code: 'IDLE', since: from, action: 'NUDGE', step, health: 'STUCK' };
    return { who: 'JUDGE', code: 'JUDGING', vars: { thing: PROGRESS_WORDS.things[thing] }, since: from, action: 'OPEN', step };
  };

  const waiting = ((): Waiting => {
    // 1. What was approved at Gate 2, whatever else is true.
    if (finished) return { who: 'NOBODY', code: 'PUBLISHED', since: publishedAt !== null ? new Date(publishedAt).toISOString() : since, action: 'OPEN', step: 'PUBLISH' };
    if (pub && pubLive) {
      if (pub.status === 'PUBLISHED') return { who: 'SCHEDULE', code: 'GOES_PUBLIC', since: pub.uploadedAt ?? pub.updatedAt, until: pub.publishAt, action: 'OPEN', step: 'PUBLISH' };
      // An upload not started yet waits while its channel is paused or archived (the publisher holds it until the channel
      // is active again): the pause's answer, not a stall. One already uploading runs to its end, and can still stall.
      if ((pub.status === 'SCHEDULED' || pub.status === 'WAITING') && s.channel !== null && s.channel.status !== 'ACTIVE') {
        return { who: 'OWNER', code: 'CHANNEL_PAUSED', vars: { channel: s.channel.name, state: s.channel.status === 'ARCHIVED' ? 'archived' : 'paused' }, since: pub.updatedAt, action: 'OPEN_CHANNEL', step: 'PUBLISH', health: 'OK' };
      }
      if (pub.status === 'WAITING') return { who: 'SCHEDULE', code: 'UPLOAD_WAITING', detail: uploadWaitDetail(pub, now), since: pub.updatedAt, until: pub.notBefore, action: 'OPEN', step: 'PUBLISH' };
      const still = now - (ms(pub.updatedAt) ?? now) > uploadStuckMs && (ms(pub.notBefore) ?? 0) <= now;
      if (still) return { who: 'STALLED', code: 'UPLOAD_STUCK', since: pub.updatedAt, action: 'OPEN', step: 'PUBLISH', health: 'STUCK' };
      if (pub.status === 'UPLOADING') return { who: 'WORKER', code: 'UPLOADING', since: pub.updatedAt, action: 'OPEN', step: 'PUBLISH' };
      return { who: 'QUEUE', code: 'UPLOAD_QUEUED', since: pub.createdAt, until: (ms(pub.notBefore) ?? 0) > now ? pub.notBefore : null, action: 'OPEN', step: 'PUBLISH' };
    }
    if (project.archivedAt) return { who: 'NOBODY', code: 'ARCHIVED', since: project.archivedAt, action: 'OPEN', step: statusStep };

    // 2. A failed phase job: the project waits for a retry or a rewind.
    if (failed) {
      const job = s.jobs.latest.filter((j) => j.status === 'FAILED').sort((a, b) => (ms(b.completedAt) ?? 0) - (ms(a.completedAt) ?? 0))[0] ?? null;
      const step = job ? stepOfJob(job) : statusStep;
      const tries = job?.attempts ?? 0;
      return { who: 'FAILURE', code: 'JOB_FAILED', vars: { step: PROGRESS_WORDS.steps[step], after: tries === 1 ? ' after 1 try' : tries > 1 ? ` after ${tries} tries` : '' }, detail: firstLine(job?.error), since, action: 'RETRY', step, health: 'STUCK' };
    }

    // 3. A job of the main line is queued or running.
    if (mainJob) return jobAnswer(mainJob, stepOfJob(mainJob));

    // 4. The upload failed and nothing newer replaced it: Gate 2 is open again.
    if (pub && pub.status === 'FAILED') return { who: 'FAILURE', code: 'UPLOAD_FAILED', detail: firstLine(pub.error), since: pub.updatedAt, action: 'APPROVE_AGAIN', step: 'PUBLISH', health: 'STUCK' };

    // 5. The Autopilot's newest word since the status changed is an escalation, and nothing newer answers it.
    const esc = s.lastAction?.action === 'ESCALATED' ? s.lastAction : null;
    const answered = esc !== null && ((render !== null && (ms(render.createdAt) ?? 0) > (ms(esc.at) ?? 0)) || (render?.judgement != null && (ms(render.judgement.at) ?? 0) > (ms(esc.at) ?? 0)));
    if (esc && !answered) {
      const kind = classifyEscalation(esc);
      const a = ESCALATION_ANSWER[kind];
      const step = kind === 'render-failed' || kind === 'render-blocked' ? 'RENDER' : esc.gate === 'ANIMATION' ? 'GATE_2' : statusStep;
      const action = a.action ?? (esc.gate === 'ANIMATION' ? 'WATCH_VIDEO' : gate ? GATE_ACTION[gate]! : 'OPEN');
      const used = kind === 'rounds-exhausted' ? s.sendBacks.find((x) => x.gate === esc.gate)?.used : undefined;
      return { who: a.who, code: a.code, vars: used === undefined ? {} : { used }, detail: firstLine(esc.message, 400), since: esc.at, action, step, health: a.health ?? (a.who === 'FAILURE' ? 'STUCK' : 'ATTENTION') };
    }

    // 6. The back half, read from the render and what was made of it.
    if (track === 'ARTIFACTS') {
      if (rState === 'FAILED') return { who: 'FAILURE', code: 'RENDER_FAILED', detail: firstLine(render!.error), since: render!.finishedAt ?? render!.createdAt, action: 'RENDER_AGAIN', step: 'RENDER', health: 'STUCK' };
      if (rState === 'NONE' || rState === 'ACTIVE') return startAnswer('GENERATE_VISUALS');
      const r = render!;
      const finishedAt = r.finishedAt ?? r.createdAt;
      const j = r.judgement;
      if (!j) {
        // Every finished render is judged: at L1 by the gate, at L0 as advice. Until it answers, the Judge has it.
        const asked = judgeAnswer('ANIMATION', 'RENDER_GATE', finishedAt, 'INDEPENDENT_QA');
        if (asked.who === 'JUDGE' || auto) return asked;
        return { who: 'OWNER', code: 'GATE_2_UNJUDGED', since: finishedAt, action: 'WATCH_VIDEO', step: 'GATE_2' };
      }
      if (j.verdict === 'PASS') return { who: 'OWNER', code: r.packagedAt ? 'GATE_2' : 'GATE_2_UNPACKAGED', since: j.at, action: 'WATCH_VIDEO', step: 'GATE_2' };
      if (j.verdict === 'SEND_BACK' && auto) {
        // The Autopilot renders it again with the fixes; that render would be the newest one.
        if (stale(j.at)) return { who: 'STALLED', code: 'IDLE', since: j.at, action: 'NUDGE', step: 'RENDER', health: 'STUCK' };
        return { who: 'AUTOPILOT', code: 'REDOING', since: j.at, action: null, step: 'RENDER' };
      }
      return { who: 'OWNER', code: j.verdict === 'SEND_BACK' ? 'GATE_2_SENT_BACK' : 'GATE_2_ESCALATED', detail: firstLine(j.summary, 400), since: j.at, action: 'WATCH_VIDEO', step: 'GATE_2' };
    }
    if (track === 'STATUS') {
      if (effective === 'VISUAL_REVIEW') return { who: 'OWNER', code: 'GATE_VISUALS', since, action: 'OPEN', step: 'GENERATE_VISUALS' };
      if (effective === 'QA' && done.RENDER_GATE === 1) return { who: 'OWNER', code: 'GATE_2', since, action: 'OPEN', step: 'GATE_2' };
      // A phase with no job queued or running: someone starts it again (these phases have no Autopilot).
      return { who: 'OWNER', code: 'RESTART', vars: { step: PROGRESS_WORDS.steps[statusStep] }, since, action: 'OPEN', step: statusStep };
    }

    // 7. The front half, by the status.
    if (gate) {
      // Only a passage is narrated: there is nothing to approve at this gate until the whole script is, at any level.
      if (gate === 'VOICE' && !narrated) return { who: 'OWNER', code: 'NO_NARRATION', since, action: 'NARRATE', step: statusStep };
      const ownerGate = level === 'L0' || (PROGRESS_HUMAN_GATES.includes(gate) && !(gate === 'RESEARCH' && fromIdea));
      if (ownerGate) return { who: 'OWNER', code: GATE_CODE[gate]!, since, action: GATE_ACTION[gate]!, step: statusStep };
      if (!ctx.autopilotEnabled) return { who: 'OWNER', code: 'AUTOPILOT_OFF_GATE', vars: { thing: PROGRESS_WORDS.things[gate] }, since, action: GATE_ACTION[gate]!, step: statusStep };
      const unit = PROGRESS_UNITS.find((u) => PROGRESS_UNIT_DEFINITIONS[u].gate === gate)!;
      return judgeAnswer(gate, unit, s.lastAction?.at ?? since, statusStep);
    }
    const def = STATUS_DEFINITIONS[project.status];
    // A person starts the research of a film made by hand; an approved idea's research is started with its approval.
    if (def.next) return startAnswer(statusStep, project.status === 'IDEA');
    // A working phase with nothing queued or running: the owner rejected its gate, rewound to it, or cancelled its job,
    // and none of those starts a job. At every level it is the owner's to start again: the Autopilot starts the step
    // after a milestone (above), and never a working phase a second time.
    return { who: 'OWNER', code: 'RESTART', vars: { step: PROGRESS_WORDS.steps[statusStep] }, since, action: 'START', step: statusStep };
  })();

  // Nothing of the main line is moving, but a side job is: say so instead of "stalled".
  const moving: Waiting = waiting.who === 'STALLED' && waiting.code === 'IDLE' && sideJob ? { ...jobAnswer(sideJob, waiting.step), step: waiting.step } : waiting;

  // A channel the owner paused (or archived) holds its films: nothing of theirs is claimed from the queue, so "next in
  // the queue", "no worker" and every call for the owner would be untrue or beside the point. Three things stay as
  // they are: what is finished, what was approved at Gate 2 (the publication's own answer), and a job that is running
  // now (it was claimed before the pause and runs to its end).
  const channelPaused = s.channel !== null && s.channel.status !== 'ACTIVE';
  const held = channelPaused && moving.who !== 'NOBODY' && moving.who !== 'WORKER' && !(pub !== null && pubLive);
  const answer: Waiting = held
    ? { who: 'OWNER', code: 'CHANNEL_PAUSED', vars: { channel: s.channel!.name, state: s.channel!.status === 'ARCHIVED' ? 'archived' : 'paused' }, since: moving.since, action: 'OPEN_CHANNEL', step: moving.step, health: 'OK' }
    : moving;

  // ── The percentage ──
  const total = PROGRESS_UNITS.reduce((sum, u) => sum + weight[u], 0);
  const worked = PROGRESS_UNITS.reduce((sum, u) => sum + weight[u] * clamp(done[u], 0, 1), 0);
  const percent = finished ? 100 : Math.min(99, total > 0 ? Math.floor((100 * worked) / total) : 0);

  // ── The entries ──
  const current = PRODUCTION_STEPS.indexOf(answer.step);
  const currentStatus: StepStatus = finished
    ? 'DONE'
    : answer.who === 'WORKER' || answer.who === 'QUEUE' || answer.who === 'JUDGE' || answer.who === 'AUTOPILOT'
      ? 'ACTIVE'
      : answer.who === 'FAILURE' || answer.who === 'STALLED'
        ? 'BLOCKED'
        : 'WAITING';
  const times = ctx.detail ? stepTimes(s) : null;
  const mockTypes = new Set(s.jobs.latest.filter((j) => j.isMock).map((j) => j.type));
  const steps: StepProgress[] = PRODUCTION_STEPS.map((step, i) => {
    const slices = STEP_SLICES[step];
    let w = 0;
    let got = 0;
    for (const x of slices) {
      const span = (x.to - x.from) * weight[x.unit];
      w += span;
      got += span * clamp((done[x.unit] - x.from) / (x.to - x.from), 0, 1);
    }
    // A step with machine work is done when that work is; one with none (a gate of the owner's) once the film is past it.
    const workDone = slices.every((x) => done[x.unit] >= x.to);
    const status: StepStatus = finished ? 'DONE' : i === current ? currentStatus : i < current ? (slices.length === 0 || workDone ? 'DONE' : 'TODO') : 'TODO';
    const stepPercent = status === 'DONE' ? 100 : w > 0 ? Math.min(99, Math.floor((100 * got) / w)) : 0;
    const mock = slices.some((x) => {
      const job = PROGRESS_UNIT_DEFINITIONS[x.unit].job;
      return job !== undefined && mockTypes.has(job);
    });
    return { step, phase: STEP_PHASE[step], status, percent: stepPercent, ...(mock ? { mock: true } : {}), ...(times ? (times[step] ?? { startedAt: null, finishedAt: null, decidedBy: null }) : {}) };
  });
  const phases: PhaseProgress[] = PRODUCTION_PHASES.map((phase) => {
    const own = PRODUCTION_STEPS.filter((p) => STEP_PHASE[p] === phase);
    const mine = steps.filter((x) => x.phase === phase);
    let w = 0;
    let got = 0;
    for (const p of own) {
      for (const x of STEP_SLICES[p]) {
        const span = (x.to - x.from) * weight[x.unit];
        w += span;
        got += span * clamp((done[x.unit] - x.from) / (x.to - x.from), 0, 1);
      }
    }
    const status: StepStatus = mine.every((x) => x.status === 'DONE') ? 'DONE' : (mine.find((x) => x.status !== 'DONE' && x.status !== 'TODO')?.status ?? (mine.some((x) => x.status === 'DONE') && own.includes(answer.step) ? 'ACTIVE' : 'TODO'));
    return { phase, status, percent: status === 'DONE' ? 100 : w > 0 ? Math.min(99, Math.floor((100 * got) / w)) : 0 };
  });

  // ── What is happening ──
  const shown = mainJob ?? sideJob ?? s.jobs.active.slice().sort(byAge)[0] ?? null;
  let activity: ProductionProgress['activity'] = null;
  if (shown && !finished) {
    const jobStep = isMain(shown) ? stepOfJob(shown) : statusStep;
    // A queued job says what the answer about it says (next, behind others, a retry, no worker, the channel paused):
    // the card never reads "next in the queue" beside "no worker is taking jobs".
    const waits = held ? answer : jobAnswer(shown, jobStep);
    const text = shown.status === 'RUNNING' ? (firstLine(shown.note?.message) ?? say('RUNNING', { step: PROGRESS_WORDS.steps[jobStep] })) : say(waits.code, waits.vars);
    activity = {
      text,
      since: shown.status === 'RUNNING' ? (shown.startedAt ?? shown.createdAt) : shown.createdAt,
      jobType: shown.type,
      fraction: shown.status === 'RUNNING' ? (shown.note?.fraction ?? null) : null,
      attempt: shown.status === 'RUNNING' ? shown.attempts : shown.attempts + 1,
      maxAttempts: shown.maxAttempts,
    };
  } else if (s.lastAction && !finished) {
    activity = { text: firstLine(s.lastAction.message, 300) ?? s.lastAction.action, since: s.lastAction.at, jobType: null, fraction: null, attempt: null, maxAttempts: null };
  }

  // ── Work left (machine time only) ──
  let left: ProductionProgress['timing']['left'] = null;
  if (!finished) {
    let low = 0;
    let mid = 0;
    let high = 0;
    const bases = new Set<UnitDuration['basis']>();
    for (const u of PROGRESS_UNITS) {
      const rest = 1 - clamp(done[u], 0, 1);
      if (rest <= 0 || weight[u] === 0) continue;
      low += durations[u].lowSec * rest;
      mid += durations[u].midSec * rest;
      high += durations[u].highSec * rest;
      bases.add(durations[u].basis);
    }
    // A queued job waits for the jobs ahead of it when every worker slot is busy.
    if (mainJob?.status === 'QUEUED' && s.queue.running >= Math.max(1, ctx.workerConcurrency)) {
      let wait = 0;
      for (const a of s.queue.ahead) {
        const unit = PROGRESS_UNITS.find((u) => PROGRESS_UNIT_DEFINITIONS[u].job === a.type);
        const usual = unit ? durations[unit].midSec : 600;
        wait += a.status === 'RUNNING' ? Math.max(0, usual - (now - (ms(a.startedAt) ?? now)) / 1000) : usual;
      }
      wait /= Math.max(1, ctx.workerConcurrency);
      low += wait;
      mid += wait;
      high += wait;
    }
    if (mid > 0) left = { lowSec: Math.round(low), midSec: Math.round(mid), highSec: Math.round(high), basis: bases.size === 1 ? (bases.has('MEASURED') ? 'MEASURED' : 'SEEDED') : 'MIXED' };
  }

  // ── Money ──
  const capUsd = 'usd' in s.cap ? s.cap.usd : null;
  let expectedTotalUsd: number | null = null;
  if (ctx.unitCostsUsd && !finished) {
    let rest = 0;
    for (const u of PROGRESS_UNITS) if (done[u] < 1 && (weight[u] > 0 || PROGRESS_UNIT_DEFINITIONS[u].kind !== 'GATE')) rest += ctx.unitCostsUsd[u] ?? 0;
    expectedTotalUsd = Math.round((s.spend.spentUsd + rest) * 100) / 100;
  }
  const over = capUsd !== null && s.spend.spentUsd > capUsd;

  // ── Health ──
  const rank: Record<ProgressHealth, number> = { OK: 0, ATTENTION: 1, STUCK: 2 };
  let health: ProgressHealth = answer.health ?? (answer.who === 'FAILURE' || answer.who === 'STALLED' ? 'STUCK' : answer.who === 'OWNER' || answer.who === 'BUDGET' ? 'ATTENTION' : 'OK');
  if (over && !finished && rank[health] < rank.ATTENTION) health = 'ATTENTION';
  if (project.archivedAt && !pubLive) health = 'OK';

  const action = ((): ProgressAction | null => {
    const key = answer.action;
    if (!key) return null;
    const label = key === 'START' && answer.code === 'RESTART' ? PROGRESS_WORDS.startAgain : PROGRESS_WORDS.actions[key];
    const page = (suffix: string) => ({ key, label, href: `${base}${suffix}`, post: null });
    switch (key) {
      case 'REVIEW_RESEARCH':
        return page('/research');
      case 'CHOOSE_STORIES':
      case 'REVIEW_STORY':
        return page('/story');
      case 'REVIEW_SCRIPT':
        return page('/script');
      case 'REVIEW_VOICE':
      case 'NARRATE':
        return page('/voice');
      case 'REVIEW_STORYBOARD':
        return page('/storyboard');
      case 'RENDER_AGAIN':
        return page('/animation');
      case 'START':
        // The script is started from the story page once the story plan is approved, and from the script page after.
        return page(project.status === 'STORY_APPROVED' || project.status === 'SCRIPT_DRAFT' ? '/script' : project.status === 'IDEA' ? '' : STEP_PAGE[answer.step]);
      case 'WATCH_VIDEO':
      case 'APPROVE_AGAIN':
        return { key, label, href: '/inbox', post: null };
      case 'OPEN_CHANNEL':
        return { key, label, href: s.channel ? `/channels/${s.channel.slug}` : base, post: null };
      case 'NUDGE':
        return { key, label, href: base, post: `/api/projects/${project.id}/autopilot/run` };
      default:
        return page('');
    }
  })();

  const p = s.preview;
  return {
    kind: 'FILM',
    id: project.id,
    href: base,
    title: project.title,
    channel: s.channel ? { id: s.channel.id, slug: s.channel.slug, name: s.channel.name, autonomyLevel: s.channel.autonomyLevel } : null,
    percent,
    finished,
    step: answer.step,
    phase: STEP_PHASE[answer.step],
    steps,
    phases,
    activity,
    waitingOn: { who: answer.who, code: answer.code, reason: say(answer.code, answer.vars), detail: answer.detail ?? null, since: answer.since, until: answer.until ?? null, action },
    health,
    timing: {
      startedAt: project.createdAt,
      statusSince: project.statusChangedAt,
      slow: answer.slow === true,
      left,
      publishesAt: pub && pubLive ? pub.publishAt : null,
      finishedAt: finished ? (publishedAt !== null ? new Date(publishedAt).toISOString() : project.statusChangedAt) : null,
    },
    cost: {
      spentUsd: s.spend.spentUsd,
      capUsd,
      capSource: 'usd' in s.cap ? s.cap.source : null,
      capError: 'error' in s.cap ? s.cap.error : null,
      committedUsd: null,
      expectedTotalUsd,
      over,
      enforced: auto,
      includesEstimates: s.spend.includesEstimates,
      unpricedCalls: s.spend.unpricedCalls,
    },
    rework: s.sendBacks.filter((x) => x.used > 0).map((x) => ({ gate: x.gate, used: x.used, limit: x.limit })),
    preview: p && p.renders > 0 ? { renders: p.renders, status: p.newest ? (renderState(p.newest) === 'FAILED' ? 'FAILED' : p.newest.status) : null, finishedAt: p.newest?.finishedAt ?? null, judge: p.newest?.judgement?.verdict ?? null, packaged: !!p.newest?.packagedAt } : null,
    flags: { mock: s.mock, autopilotOff: level === 'L1' && !ctx.autopilotEnabled, archived: project.archivedAt !== null, channelPaused },
  };
}

type StepTimes = Partial<Record<ProductionStep, { startedAt: string | null; finishedAt: string | null; decidedBy: 'judge' | 'owner' | 'code' | null }>>;

/** When each step started and ended: the front half from the status history, the back half from the artifacts' own times. */
function stepTimes(s: FilmSnapshot): StepTimes {
  const out: StepTimes = {};
  const at = (step: ProductionStep) => (out[step] ??= { startedAt: null, finishedAt: null, decidedBy: null });
  at('DISCOVER').startedAt = s.idea?.createdAt ?? s.project.createdAt;
  at('DISCOVER').finishedAt = s.idea?.createdAt ?? s.project.createdAt;
  at('GATE_1').finishedAt = s.idea?.decidedAt ?? s.project.createdAt;
  at('GATE_1').decidedBy = 'owner';
  for (const change of s.history ?? []) {
    if (change.to === 'FAILED' || change.from === 'FAILED') continue;
    const from = STATUS_STEP[change.from];
    const to = STATUS_STEP[change.to];
    const forward = statusIndex(change.to) > statusIndex(change.from);
    if (!forward) {
      // Sent back or rewound: the steps from there on are open again.
      for (const step of PRODUCTION_STEPS.slice(PRODUCTION_STEPS.indexOf(to))) if (out[step]) out[step]!.finishedAt = null;
      continue;
    }
    if (STATUS_DEFINITIONS[change.to].jobs.length && at(to).startedAt === null) at(to).startedAt = change.at;
    if (from !== to || change.kind === 'APPROVE') {
      const who = change.kind === 'APPROVE' ? (change.actor === 'judge' ? 'judge' : 'owner') : change.kind === 'COMPLETE' ? 'code' : null;
      const entry = at(from);
      // The step the status stood at ends when the project leaves it for a later one.
      if (from !== to) entry.finishedAt = change.at;
      if (who) entry.decidedBy = who;
    }
    // The research's approval is the commission.
    if (change.from === 'RESEARCH_REVIEW' && change.kind === 'APPROVE') out.COMMISSION = { startedAt: change.at, finishedAt: change.at, decidedBy: change.actor === 'judge' ? 'judge' : 'owner' };
  }
  const r = s.render;
  if (r) {
    at('GENERATE_VISUALS').startedAt = r.startedAt ?? r.createdAt;
    if (r.status === 'SUCCEEDED') {
      for (const step of ['GENERATE_VISUALS', 'EDIT', 'RENDER'] as const) at(step).finishedAt = r.finishedAt;
      if (r.judgement) out.INDEPENDENT_QA = { startedAt: r.finishedAt, finishedAt: r.judgement.at, decidedBy: 'judge' };
      if (r.packagedAt) out.PACKAGE = { startedAt: null, finishedAt: r.packagedAt, decidedBy: 'code' };
    }
  }
  const pub = s.publication;
  if (pub && pub.status !== 'FAILED') {
    out.GATE_2 = { startedAt: null, finishedAt: pub.createdAt, decidedBy: 'owner' };
    out.PUBLISH = { startedAt: pub.createdAt, finishedAt: pub.uploadedAt, decidedBy: null };
  }
  return out;
}

/**
 * Where a production is, how far along, who or what it is waiting on, since when, and what it has cost. Pure: the same
 * snapshot and context always give the same answer.
 */
export function deriveProgress(snapshot: ProductionSnapshot, ctx: ProgressContext): ProductionProgress {
  return deriveFilm(snapshot, ctx);
}

// ── The board ────────────────────────────────────────────────────────────────

export const BOARD_GROUPS = ['STUCK', 'NEEDS_YOU', 'WORKING', 'FINISHED'] as const;
/** Where a card sits on the board: stuck first, then what needs the owner, then what is moving, then what is finished. */
export type BoardGroup = (typeof BOARD_GROUPS)[number];

/**
 * Whether the production waits for something only the owner can do (a decision, a start, a retry, a nudge). A film
 * held by a paused channel does not: the owner paused it on purpose, and it waits with what waits.
 */
export function needsOwner(p: Pick<ProductionProgress, 'waitingOn'>): boolean {
  if (p.waitingOn.code === 'CHANNEL_PAUSED') return false;
  return p.waitingOn.who === 'OWNER' || p.waitingOn.who === 'BUDGET' || p.waitingOn.who === 'FAILURE' || p.waitingOn.who === 'STALLED';
}

export function boardGroup(p: Pick<ProductionProgress, 'waitingOn' | 'health'>): BoardGroup {
  if (p.waitingOn.who === 'NOBODY') return 'FINISHED';
  if (p.health === 'STUCK') return 'STUCK';
  return needsOwner(p) ? 'NEEDS_YOU' : 'WORKING';
}

/** The board's order: stuck, then needs you (oldest first), then working (least work left first), then finished (newest first). */
export function compareForBoard(a: ProductionProgress, b: ProductionProgress): number {
  const ga = BOARD_GROUPS.indexOf(boardGroup(a));
  const gb = BOARD_GROUPS.indexOf(boardGroup(b));
  if (ga !== gb) return ga - gb;
  const since = (p: ProductionProgress) => ms(p.waitingOn.since) ?? 0;
  const group = BOARD_GROUPS[ga]!;
  if (group === 'WORKING') return (a.timing.left?.midSec ?? 0) - (b.timing.left?.midSec ?? 0) || since(a) - since(b) || a.id.localeCompare(b.id);
  if (group === 'FINISHED') return since(b) - since(a) || a.id.localeCompare(b.id);
  return since(a) - since(b) || a.id.localeCompare(b.id);
}

export interface BoardCounts {
  total: number;
  /** Waiting for something only the owner can do. */
  needsYou: number;
  /** Failed or stalled (most of these need the owner too: they are counted in both). */
  stuck: number;
  /** Moving, or waiting for a time. */
  working: number;
  finished: number;
}

export function boardCounts(items: readonly Pick<ProductionProgress, 'waitingOn' | 'health'>[]): BoardCounts {
  const counts: BoardCounts = { total: items.length, needsYou: 0, stuck: 0, working: 0, finished: 0 };
  for (const p of items) {
    if (p.waitingOn.who === 'NOBODY') counts.finished++;
    else if (needsOwner(p)) counts.needsYou++;
    else counts.working++;
    if (p.health === 'STUCK') counts.stuck++;
  }
  return counts;
}

/** One channel's part of the board (null: productions in no channel). */
export interface BoardChannelView {
  channel: { id: string; slug: string; name: string; autonomyLevel: AutonomyLevel; status: string } | null;
  counts: BoardCounts;
  /** Its productions among `items`, in the board's order. */
  ids: string[];
}

/** GET /api/productions. */
export interface ProductionsBoardView {
  /**
   * The clock the board was computed against: the database's, the one job times are written with. The browser ticks
   * its clocks from it, never from its own.
   */
  serverNow: string;
  view: 'all' | 'active' | 'needs-me' | 'finished';
  /**
   * Of every production the board covers, before `view` and `limit` narrow the items. The board covers the newest
   * 500 films its query matches; a studio with more has older films in neither the items nor these counts.
   */
  counts: BoardCounts;
  /** The items grouped by channel: channels by name, productions in no channel last. */
  channels: BoardChannelView[];
  /** Films (an episode later), in the board's order. No step times, no children. */
  items: ProductionProgress[];
}

/** What a measured figure covers: one channel's projects of a kind, every project of a kind, or every project. */
export type DurationScope = 'CHANNEL' | 'KIND' | 'TYPE';

/** One row of the measured run times (GET /api/progress/durations). */
export interface DurationRowView {
  /** A job type, or "JUDGE:<gate>" for the Judge's call at a gate. */
  type: string;
  scope: DurationScope;
  /** The project kind it was measured for (null at scope TYPE). */
  kind: string | null;
  /** The channel it was measured for (null at scope KIND and TYPE, and at scope CHANNEL for projects in no channel). */
  channelId: string | null;
  /** Real runs measured: succeeded, not mock, in the window. */
  samples: number;
  p25Sec: number;
  p50Sec: number;
  p75Sec: number;
  p90Sec: number;
}

/** One unit's expected time as an estimate uses it: measured, or a seed marked as a seed. */
export interface UnitDurationView extends UnitDuration {
  unit: ProgressUnit;
  /** What it is measured from: a job type, "JUDGE:<gate>", or null when nothing measures it (packaging, the upload). */
  measuredFrom: string | null;
  /** MEASURED: from `samples` real runs at `scope`; SEED: fewer than the runs needed, so the seed is used. */
  source: 'MEASURED' | 'SEED';
  /** What the measured figure covers; null for a seed. */
  scope: DurationScope | null;
  /** The runs behind the figure (0 for a seed). */
  samples: number;
  /** The seed, shown beside a measurement too. */
  seedSec: number;
  seedSource: string;
}

/** GET /api/progress/durations. */
export interface ProgressDurationsView {
  computedAt: string;
  /** How long the table is kept before it is measured again. */
  cachedForSec: number;
  /** Runs needed before a measurement replaces a seed. */
  minSamples: number;
  /** How far back runs are measured. */
  windowDays: number;
  /** The channel the units were resolved for (null: films in no channel). */
  channel: { id: string; slug: string; name: string } | null;
  /** Each unit of a film as an estimate uses it for that channel. */
  units: UnitDurationView[];
  /** Every measured row. */
  rows: DurationRowView[];
}

/** The type a unit's time is measured from: its job type, "JUDGE:<gate>" for the Judge's call, null when nothing measures it. */
export function unitMeasuredFrom(unit: ProgressUnit): string | null {
  const def = PROGRESS_UNIT_DEFINITIONS[unit];
  return def.kind === 'JOB' && def.job ? def.job : def.kind === 'GATE' && def.gate ? `JUDGE:${def.gate}` : null;
}
