import type { ApprovalGate, EpisodeSegmentRole, EpisodeSegmentStatus, EpisodeStatus, JobType, ProjectStatus } from './enums.ts';
import type { AttentionKind } from './contracts/studio.ts';
import type { EscalationKind } from './production-progress.ts';
import { frameHoldHref, type FrameHoldStep } from './episode-hold.ts';
import { storiesNamed, type JourneyTone } from './journey.ts';
import { getAvailableActions, STATUS_DEFINITIONS } from './pipeline.ts';

/**
 * The episode as a progress view (V4; docs/design/studio-audits/episodes-dashboard.md §4): what the episode is doing
 * now, what waits for the owner, how far each story is through its seven steps, the presenter's parts (the frame: cold
 * open, introduction, links, ending), the running order, the runtime against its window and the cost against its cap.
 * The read model (apps/api episode-views.ts) reads the facts the Director, the Autopilot and the jobs record, and these
 * pure functions say them, so the page and the cards on Making and Home agree (§4.2: "the mapping from facts to a lane
 * is a pure function ... in core"). Plain words only: no status names, codes, keys or ids reach the owner.
 */

// ── A story's seven steps ────────────────────────────────────────────────────

/** A story's own steps, the owner's list (§4.2). */
export const STORY_LANE_STEPS = ['RESEARCH', 'COMMISSION', 'STORY', 'SCRIPT', 'NARRATION', 'STORYBOARD', 'RENDER'] as const;
export type StoryLaneStep = (typeof STORY_LANE_STEPS)[number];

/**
 * How a step stands: done, being done, being checked by the Judge, a wait (planned, or its turn), waiting for the
 * owner, failed, not started.
 */
export const LANE_STEP_STATES = ['DONE', 'WORKING', 'JUDGE', 'WAIT', 'YOU', 'FAILED', 'TODO'] as const;
export type LaneStepState = (typeof LANE_STEP_STATES)[number];

/** One step of a lane: its label and how it stands. */
export interface LaneStepView {
  step: string;
  label: string;
  state: LaneStepState;
}

export const EPISODE_PROGRESS_WORDS = {
  steps: { RESEARCH: 'Research', COMMISSION: 'Research check', STORY: 'Story', SCRIPT: 'Script', NARRATION: 'Narration', STORYBOARD: 'Storyboard', RENDER: 'Animation' } satisfies Record<StoryLaneStep, string>,
  /** What the stories' line on a card says a story has been through ("2 of 3 stories drawn"). */
  through: { RESEARCH: 'researched', COMMISSION: 'commissioned', STORY: 'planned', SCRIPT: 'scripted', NARRATION: 'voiced', STORYBOARD: 'drawn', RENDER: 'animated' } satisfies Record<StoryLaneStep, string>,
  /** A step being done ("Writing the script"). */
  working: { RESEARCH: 'Researching', COMMISSION: 'The Judge is checking the research', STORY: 'Planning the story', SCRIPT: 'Writing the script', NARRATION: 'Recording the narration', STORYBOARD: 'Drawing the storyboard', RENDER: 'Animating' } satisfies Record<StoryLaneStep, string>,
  /** A story mining job: the story found in the research, before its plan. */
  mining: 'Finding the story in the research',
  /** A step at its gate, being checked. */
  judge: {
    RESEARCH: 'The Judge is checking the research',
    COMMISSION: 'The Judge is checking the research',
    STORY: 'The Judge is checking the story',
    SCRIPT: 'The Judge is reading the script',
    NARRATION: 'The narration is being checked',
    STORYBOARD: 'The Judge is checking the storyboard',
    RENDER: 'The Judge is watching the animation',
  } satisfies Record<StoryLaneStep, string>,
  /** What the stories are doing, said of several ("animating story 2 of 3"). */
  doingOf: { RESEARCH: 'researching {stories}', COMMISSION: 'checking the research of {stories}', STORY: 'planning {stories}', SCRIPT: 'writing {stories}', NARRATION: 'voicing {stories}', STORYBOARD: 'storyboarding {stories}', RENDER: 'animating {stories}' } satisfies Record<StoryLaneStep, string>,
  judgeOf: 'the Judge is checking {stories}',
  wait: {
    TURN: 'Waits its turn',
    QUEUED: 'Waiting to start',
    ORDER: 'Waits for the running order',
    RUNTIME: 'Waits for the running time check',
    ONE_RENDER: 'Waits: one story is animated at a time',
    /** KI-937: its render was started by its owner while another story's runs: it waits in the queue for its turn. */
    QUEUED_BEHIND_RENDER: 'Waiting its turn: another story is being animated now',
    /** KI-984: sent back with its owner's words; its render is asked for once no other story of the episode renders. */
    AGAIN: 'Waits its turn to be animated again with your change',
    PASSED: 'Passed by the Judge. It joins the episode shortly.',
    RETRY: 'Being tried again',
    /** A render a restart (a deploy) stopped, waiting for the next worker: it carries on where it stopped (KI-23). */
    RESTART: 'Waits to carry on after a restart',
  },
  /** A render that carried on after a restart from the scene it had reached (KI-23). */
  resumed: 'Animating: resumed at scene {scene} of {scenes} after a restart',
  failed: { RESEARCH: 'The research failed: the episode decides whether the story is replaced', RENDER: 'The animation failed', other: 'A step failed' },
  done: 'Done: it is in the episode',
  /** KI-968: the story made first, its finished animation kept with "Make the rest", until the episode takes it. */
  kept: 'Finished. You kept it.',
  /** KI-970: a step that waits for a service that is down; `{service}` says which: "The AI service is busy". */
  away: '{service}. It is tried again by itself {when}: nothing for you to do.',
  names: { one: 'Waits for you: how 1 name is said', many: 'Waits for you: how {n} names are said' },
  held: 'Waits for you: the episode is on hold over it',
  /**
   * KI-656: a story's step nobody but its owner takes (the channel at L0, or the Autopilot off), said as what they do: a
   * gate they approve, or a step they start, each on the story's own page. Its lane says "Waits for you: approve its
   * script" (it said the Judge had it, and the Judge decides nothing at L0); Needs you says "“<title>”: approve its
   * script", with a link to the page and tab where it is done.
   */
  you: {
    lane: 'Waits for you: {what}',
    approve: { RESEARCH: 'approve its research', STORY: 'approve its story', SCRIPT: 'approve its script', VOICE: 'approve its narration', STORYBOARD: 'approve its storyboard' } satisfies Record<StoryOwnerGate, string>,
    start: {
      STORY_MINING: 'start finding its story',
      STORY_ARCHITECTURE: 'plan its story',
      SCRIPT: 'start its script',
      VOICE: 'have it voiced',
      VISUAL_PLAN: 'plan its storyboard',
      ANIMATION_RENDER: 'start its animation',
    } satisfies Record<StoryOwnerJob, string>,
    /** KI-972: its script was turned down: nothing writes the next version until they ask for it. */
    revise: 'have its script revised',
    /**
     * KI-976: at its narration's check with nothing recorded of the whole script as it stands (only a try of the voice,
     * or an older script's recording): there is nothing to approve yet, and the page's approval says so. `why`: the
     * second line, true of both.
     */
    record: { words: 'start the recording', why: 'The whole script, as it stands now, has not been recorded yet.' },
    /** KI-974: its script's checks found what stops the approval, which is refused until it is fixed there. */
    fix: {
      words: 'have its script fixed',
      why: 'Its checks found something that stops the approval. Its page says what, and how to have it fixed.',
    },
    /**
     * KI-658: a step of theirs that failed (the story failed in it, or its animation render did), which they try again
     * (storyStepHref says where). Its lane says "Failed: try its narration again"; Needs you says "“<title>”: try its
     * narration again", beside the step's sentence ("Recording the narration of “<title>” stopped with an error.").
     */
    failed: 'Failed: {what}',
    retry: {
      STORY_MINING: 'try finding its story again',
      STORY_ARCHITECTURE: 'try shaping its story again',
      SCRIPT: 'try writing its script again',
      VOICE: 'try its narration again',
      VISUAL_PLAN: 'try planning its storyboard again',
      ANIMATION_RENDER: 'try its animation again',
    } satisfies Record<StoryOwnerJob, string>,
    /**
     * KI-968: its owner said they would re-plan it, and nothing has come of it yet: its lane said "The Judge is watching
     * the animation", and the Judge had said all it had to say. The words name only what the linked Animation page
     * does: the last one is kept from the episode's own question, never there. `later`: where that is asked again.
     */
    decide: {
      words: 'animate it again',
      later: 'If you change nothing on its storyboard, you are asked here again in a few minutes whether to keep it.',
    },
    /** KI-968: under a failed animation: which button goes on from what is paid (a new render starts over). */
    retryRender:
      'Tap “Retry” on the failed render there: that goes on from what is already paid for, unless the studio was ' +
      'updated since (then its planning is paid again). A new render pays for its planning again.',
    /** KI-970: the same under a failed narration: one made anew on the Voice page buys every part of it again. */
    retryVoice:
      'Tap “Retry” on the failed narration there: that makes only the parts that are missing. ' +
      'A new narration pays for all of them again.',
  },
  notYet: 'Not started',
  /** A story or the presenter's lane of an episode that ended before it was through (stopped by the owner, KI-367). */
  stoppedWith: 'Stopped with the episode',
  /** A story's escalation, by its kind: what the owner is asked, in their words. */
  escalation: {
    budget: 'Its next step costs more than its budget allows',
    config: "Its channel's settings cannot be read",
    'judge-unavailable': 'The Judge could not answer',
    'judge-escalated': 'The Judge wants you to look at it',
    'rounds-exhausted': 'It was sent back as often as it may be',
    stuck: 'A decision on it did not go through',
    'job-failed': 'A step of it failed',
    'nothing-to-judge': 'Nothing of it is ready to be checked',
    'cannot-start': 'Its next step could not start',
    'cannot-approve': 'It passed, and the approval did not go through',
    'cannot-send-back': 'It could not be sent back',
    pronunciation: 'Names in it need your pronunciation',
    other: 'It waits for you',
  } as Readonly<Record<string, string>>,
  frame: {
    title: "The presenter's parts",
    steps: { SCRIPT: 'Script', CHECK: 'Script check', NARRATION: 'Narration', PARTS: 'Parts' },
    notYet: "Starts once the stories are voiced and their running time is checked",
    writing: "Writing the presenter's script",
    checking: "The Judge is reading the presenter's script",
    recording: "Recording the presenter's lines",
    recordingCheck: "The presenter's recording is being checked",
    making: "Making the presenter's parts ({done} of {total} done)",
    /** The frame render carried on after a restart (KI-23). */
    resumed: "Making the presenter's parts: resumed at part {part} of {parts} after a restart",
    madeAll: "All the presenter's parts are made",
    partsWait: "The presenter's parts are made once every story is animated",
    failed: "A part of the presenter's failed",
    /** L0-FRAME (KI-640): the episode's hold asks the owner for this step of the presenter's lines, done on the frame's page. */
    you: { SCRIPT: 'Waits for you: read and approve the script', VOICE: 'Waits for you: have the lines voiced', VOICE_REVIEW: 'Waits for you: approve the narration' } satisfies Record<FrameHoldStep, string>,
    parts: { COLD_OPEN: 'Cold open', INTRO: 'Introduction', TRANSITION: 'Link: story {a} to {b}', CONCLUSION: 'Ending', STORY: 'Story {n}' } satisfies Record<EpisodeSegmentRole, string>,
  },
  now: {
    working: 'Working: {what}',
    you: 'Needs you: {what}',
    stopped: 'Stopped: {what}',
    waiting: 'Waiting: {what}',
    held: 'Needs you: the episode is on hold',
    heldMore: 'Answer the question below and it goes on.',
    /** "Make one story first" (PILOT-SAFE-1): under its two stops, which the journey says with the story's title. */
    heldStopMore: 'Nothing is spent on the other stories until you answer below.',
    /** L0-FRAME (KI-640): the presenter's lines wait for the owner's step on the frame's own page (no question here). */
    heldFrame: { SCRIPT: 'Waiting for you: approve the presenter’s lines', VOICE: 'Waiting for you: have the presenter’s lines voiced', VOICE_REVIEW: 'Waiting for you: approve the presenter’s narration' } satisfies Record<FrameHoldStep, string>,
    heldFrameMore: 'Do it on the presenter’s page: the episode goes on by itself once it is done.',
    pick: 'Needs you: pick the stories',
    approve: 'Needs you: watch the finished video and approve it',
    ended: { DENIED: 'Stopped: you turned the stories down', REJECTED: 'Stopped: you turned the finished video down', CANCELLED: 'Stopped: the episode was cancelled' },
    published: 'Out: published',
    alsoYou: { one: '1 thing below needs you.', many: '{n} things below need you.' },
    /** KI-976: the same after a sentence that names the first of them: what is left is more. */
    moreYou: { one: '1 more thing below needs you.', many: '{n} more things below need you.' },
    nothingYou: 'Nothing needs you.',
    more: '{n} more',
    own: { PITCHING: 'finding stories', ORDERING: 'putting the stories in order', ASSEMBLING: 'putting the video together', QA: 'the final check is watching the video' } as Readonly<Partial<Record<EpisodeStatus, string>>>,
  },
  needs: {
    gate1: 'Pick the stories',
    gate2: 'Watch the finished video and approve it',
    hold: 'The episode is on hold',
    names: { one: 'Check how 1 name is said in {title}', many: 'Check how {n} names are said in {title}' },
    namesAction: 'Check the names',
    storyAction: 'Open the story',
    frameAction: "Open the presenter's parts",
    /**
     * L0-FRAME (KI-640): a frame hold's link to the frame's page where its step is done. The lines are read there also
     * where their checks found something to fix, and no approval is offered then (KI-974).
     */
    frameStep: { SCRIPT: 'Read the lines', VOICE: 'Have the lines voiced', VOICE_REVIEW: 'Listen and approve' } satisfies Record<FrameHoldStep, string>,
    /** KI-656: a story's step at L0 (`you`): the link to the story's page where it is done. */
    stepAction: { research: 'Open the research', story: 'Open the story', script: 'Open the script', voice: 'Open the narration', storyboard: 'Open the storyboard', animation: 'Open the animation' } satisfies Record<StoryStepPage, string>,
    /**
     * KI-970: a failed narration is tried again from the story's jobs: the Retry there keeps what is already paid. A
     * failed animation has its Retry on the Animation page (KI-984, PAGES-3).
     */
    retryFromJobsAction: 'Open its jobs',
    answerAction: 'Answer below',
    watchAction: 'Watch below',
  },
  runtime: {
    ESTIMATE: "The scripts' estimate",
    MEASURED: 'The narration, measured',
    FRAME: "The narration with the presenter's parts",
    CUT: 'The finished video',
    did: {
      IN_WINDOW: 'in the window',
      STANDBY: 'a standby story was commissioned',
      ADD_STORY: 'a story was added',
      PROMOTE_STANDBY: 'the standby story was brought in',
      TIGHTEN: 'the longest story was shortened',
      DROP: 'a story was dropped',
      ESCALATE: 'outside the window: your call',
    } as Readonly<Record<string, string>>,
    verdict: { UNDER: 'under the window', INSIDE: 'inside the window', OVER: 'over the window' },
  },
  order: {
    first: 'The first running order',
    sentBack: 'Changed after the Judge sent the order back',
    overridden: 'You went on with it after the Judge sent it back',
    redone: 'Written again after a story changed',
  },
  members: { FRAME: "The presenter's parts", STORY: 'Story {n}', REPLACED: 'A replaced story' },
  /**
   * KI-976: when the work that runs began, and what a story's first animation takes. Never when it will be done: how
   * long a render takes is not known before it has run.
   */
  started: {
    now: 'Started just now.',
    ago: 'Started {span} ago.',
    againNow: 'Started again just now.',
    again: 'Started again {span} ago.',
    firstRender: "A story's first render takes several hours.",
  },
  budgetUnreadable: "The episode's budget cannot be read right now: what is committed is not shown",
  /**
   * The episode's channel, while it holds the episode (KI-366: paused or archived, said first in the now sentence) or
   * leaves its stories to the owner at every step (KI-365: at L0, or the Autopilot off, while the episode runs).
   */
  channel: {
    PAUSED: '{name} is paused: this episode goes on when you resume it.',
    ARCHIVED: '{name} is archived: this episode goes on when you bring it back.',
    /** After the pause, what was running goes on: "Work already running finishes: animating story 1 of 3." */
    running: 'Work already running finishes: {what}.',
    link: { PAUSED: 'Resume it on its page', ARCHIVED: 'Bring it back on its page', L0: 'Set the level on its page', AUTOPILOT_OFF: 'Open its page' },
  },
} as const;

const fill = (template: string, vars: Readonly<Record<string, string | number>>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ''));
const lower = (s: string): string => (s ? s[0]!.toLowerCase() + s.slice(1) : s);
const upper = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Where each project status puts a story among its seven steps (§4.2). */
export const LANE_STEP_OF_STATUS: Readonly<Record<Exclude<ProjectStatus, 'FAILED'>, StoryLaneStep>> = {
  IDEA: 'RESEARCH',
  RESEARCHING: 'RESEARCH',
  RESEARCH_REVIEW: 'COMMISSION',
  RESEARCH_COMPLETE: 'STORY',
  STORY_MINING: 'STORY',
  STORY_SELECTION: 'STORY',
  STORY_ARCHITECTING: 'STORY',
  STORY_REVIEW: 'STORY',
  STORY_APPROVED: 'STORY',
  SCRIPT_DRAFT: 'SCRIPT',
  SCRIPT_REVIEW: 'SCRIPT',
  SCRIPT_APPROVED: 'SCRIPT',
  VOICE_GENERATING: 'NARRATION',
  VOICE_REVIEW: 'NARRATION',
  VOICE_COMPLETE: 'NARRATION',
  VISUAL_PLANNING: 'STORYBOARD',
  STORYBOARD_REVIEW: 'STORYBOARD',
  STORYBOARD_APPROVED: 'RENDER',
  VISUAL_GENERATING: 'RENDER',
  VISUAL_REVIEW: 'RENDER',
  EDITING: 'RENDER',
  RENDERING: 'RENDER',
  QA: 'RENDER',
  APPROVED: 'RENDER',
  PUBLISHED: 'RENDER',
};

/** Statuses that finish their step: the story stands at the next one (STORYBOARD_APPROVED: at its animation). */
const MILESTONES: ReadonlySet<ProjectStatus> = new Set(['STORY_APPROVED', 'SCRIPT_APPROVED', 'VOICE_COMPLETE']);
/** Statuses at a gate: the Judge (or the checks) decide them. */
const GATES: ReadonlySet<ProjectStatus> = new Set(['RESEARCH_REVIEW', 'STORY_SELECTION', 'STORY_REVIEW', 'SCRIPT_REVIEW', 'VOICE_REVIEW', 'STORYBOARD_REVIEW']);
/** The jobs that do each step. */
const STEP_JOBS: Readonly<Record<StoryLaneStep, readonly JobType[]>> = {
  RESEARCH: ['RESEARCH'],
  COMMISSION: [],
  STORY: ['STORY_MINING', 'STORY_ARCHITECTURE', 'STORY_ANGLES'],
  SCRIPT: ['SCRIPT'],
  NARRATION: ['VOICE'],
  STORYBOARD: ['VISUAL_PLAN', 'STORYBOARD_PREVIEW'],
  RENDER: ['ANIMATION_RENDER'],
};
/** The episode statuses before its stories are narrated (a scripted story waits for the order) and before PRODUCING. */
const BEFORE_NARRATING: ReadonlySet<EpisodeStatus> = new Set(['PITCHING', 'PITCHED', 'COMMISSIONING', 'SCRIPTING', 'ORDERING']);
const BEFORE_PRODUCING: ReadonlySet<EpisodeStatus> = new Set([...BEFORE_NARRATING, 'NARRATING']);
/** The statuses in which the episode ended before it was published. */
const ENDED: ReadonlySet<EpisodeStatus> = new Set(['DENIED', 'REJECTED', 'CANCELLED']);

/** One story's facts, as the read model finds them. */
export interface StoryFacts {
  /** The lane's number (the journey's: running order once there is one, rank before). */
  n: number;
  episodeStatus: EpisodeStatus;
  /** The story's project, or null while it has none yet. */
  status: ProjectStatus | null;
  failedFromStatus?: ProjectStatus | null;
  /** The types of its jobs running, and queued. */
  running?: readonly JobType[];
  queued?: readonly JobType[];
  /**
   * Its newest animation render (null: none), and whether the Judge passed it (the Autopilot recorded its segment);
   * where its running attempt resumed after a restart, and whether it waits after one (KI-23). `replan`: the Judge only
   * advised on it, and its owner answered that they would re-plan the story (KI-968). `kept`: its owner kept it
   * finished, with "Make the rest" (KI-968): the Judge only advised on it, and has nothing left to say.
   * `again`: its owner sent it back with their words ("Fix this", KI-984), and no render was asked for since.
   */
  render?: { status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'; passed: boolean; resumed?: { scene: number; scenes: number } | null; interrupted?: boolean; replan?: boolean; kept?: boolean; again?: boolean } | null;
  /** Its queued job waits for a service that is down (KI-970, serviceAwayWords): said, not "Waiting to start". */
  away?: string | null;
  /** Its part of the running order in force (null: no order yet). */
  segment?: { status: EpisodeSegmentStatus } | null;
  /** Another story of the episode is being animated now (the Autopilot starts one render at a time; an owner's own waits in the queue). */
  otherRendering?: boolean;
  /** At its script step: its newest version was turned down (KI-972), so the next one is a revision, not a start. */
  scriptTurnedDown?: boolean;
  /** At its script's check: the checks of the version under review found what stops its approval (KI-974). */
  scriptFails?: boolean;
  /** An escalation open on it (the Autopilot asked the owner since it came to its status). */
  escalation?: { kind: EscalationKind | 'other' } | null;
  /** How many of its names wait for the owner's pronunciation. */
  names?: number;
  /** The episode's hold is about this story. */
  held?: boolean;
  /**
   * KI-976: the whole of its approved script is recorded (a full voice run of it): only then does its narration's check
   * wait for the owner's approval (storyOwnerStepOf). Absent: not known, and the check is said as before.
   */
  hasFullRun?: boolean;
  /** A slot no story fills yet. */
  empty?: boolean;
  /**
   * KI-656: nobody but the owner moves the story on (the channel at L0, or the Autopilot off, read as the channel note
   * reads it): its gates and the steps only they start are theirs (storyOwnerStepOf). Absent or false: the Autopilot
   * moves it, and the lane is said as before.
   */
  owner?: boolean;
  /**
   * KI-656: the story "Make one story first" makes ahead of the others once its owner passed its script (the episode's
   * first story): with `owner`, no wait of the episode's holds it (the running order, the running time check).
   */
  ahead?: boolean;
}

/**
 * KI-975: what the owner is asked about a story before its own next step: its episode is on hold over it, how its names
 * are said, or what the studio could not decide or do itself.
 */
export type StoryAsked = 'HOLD' | 'NAMES' | 'ESCALATION';

/** A lane as the progress view says it. */
export interface StoryLane {
  steps: LaneStepView[];
  /** The step it stands at (null: all done). */
  at: StoryLaneStep | null;
  /** How that step stands (DONE once every step is). */
  state: LaneStepState;
  /** The sentence for it: "Writing the script", "Waits for the running order". */
  doing: string;
  done: number;
  total: number;
  /**
   * KI-656: the step its owner takes now, when that is what its lane says (state YOU); KI-658: or the step of theirs
   * that failed, to try again (state FAILED). Absent otherwise.
   */
  you?: StoryOwnerStep;
  /** KI-975: what its owner is asked about it before its own next step (absent: nothing). */
  asks?: StoryAsked;
}

// ── KI-656: a story's steps nobody but its owner takes ───────────────────────

/** The gates of a story its owner decides, and the jobs they start, where nobody else moves it on (KI-656). */
export type StoryOwnerGate = 'RESEARCH' | 'STORY' | 'SCRIPT' | 'VOICE' | 'STORYBOARD';
export type StoryOwnerJob = 'STORY_MINING' | 'STORY_ARCHITECTURE' | 'SCRIPT' | 'VOICE' | 'VISUAL_PLAN' | 'ANIMATION_RENDER';
/**
 * A story's step its owner takes: a gate they approve, or a job they start (KI-656); a job of theirs that failed, which
 * they start again where they started it (KI-658); or a finished animation they said they would make again (KI-968).
 */
export type StoryOwnerStep =
  /** `fix` (KI-974): what the script's checks found is to be fixed first: until then its approval is refused. */
  | { kind: 'APPROVE'; gate: StoryOwnerGate; fix?: true }
  /** `revise` (KI-972): its script was turned down. `record` (KI-976): at the narration's check, not recorded yet. */
  | { kind: 'START'; job: StoryOwnerJob; revise?: true; record?: true }
  | { kind: 'RETRY'; job: StoryOwnerJob }
  | { kind: 'DECIDE'; job: 'ANIMATION_RENDER' };

/** The story's page where its owner takes a step: its path under the project ("/projects/<id>/script"). */
type StoryStepPage = 'research' | 'story' | 'script' | 'voice' | 'storyboard' | 'animation';
const STEP_PAGE = {
  APPROVE: { RESEARCH: 'research', STORY: 'story', SCRIPT: 'script', VOICE: 'voice', STORYBOARD: 'storyboard' },
  START: { STORY_MINING: 'story', STORY_ARCHITECTURE: 'story', SCRIPT: 'script', VOICE: 'voice', VISUAL_PLAN: 'storyboard', ANIMATION_RENDER: 'animation' },
} as const satisfies { APPROVE: Record<StoryOwnerGate, StoryStepPage>; START: Record<StoryOwnerJob, StoryStepPage> };
const pageOf = (step: StoryOwnerStep): StoryStepPage => (step.kind === 'APPROVE' ? STEP_PAGE.APPROVE[step.gate] : STEP_PAGE.START[step.job]);
const ownerGate = (gate: ApprovalGate): gate is StoryOwnerGate => Object.hasOwn(STEP_PAGE.APPROVE, gate);
const ownerJob = (job: JobType): job is StoryOwnerJob => Object.hasOwn(STEP_PAGE.START, job);

/**
 * KI-656: the step that moves a story on from `status` when nobody but its owner does (the channel at L0, or the
 * Autopilot off), as the pipeline's own table says it (getAvailableActions), not said again here. A status at a gate
 * waits for the owner's approval; an approval starts no job by itself (ProjectService.recordApproval only moves the
 * status, and its gate hooks only check), so a status whose jobs are not running waits for the owner to start them: the
 * next phase's from a milestone (`startsPhase`), or its own again after a rejection sent it back. Two are not the
 * owner's: the research, which the episode's Director starts; and from an approved storyboard, the story's next job is
 * its animation render (an artifact's side job, ARTIFACT_SIDE_JOBS), never the film's visual generation the table
 * starts there. Null: nothing of the owner's moves it on from there, or it is past its steps.
 *
 * KI-976: any voice job brings a story to its narration's check, a short try of the voice too, and the approval there
 * takes only a full recording of the script as it stands. Without one (`hasFullRun` false) the owner's step is to start
 * that recording, not to approve what the page then refuses. Not known (absent): the approval, as before. KI-974: nor
 * is a script approved whose checks failed (`scriptFails`): the step there is to have it fixed.
 */
export function storyOwnerStepOf(
  status: ProjectStatus,
  o: Pick<StoryFacts, 'hasFullRun' | 'scriptFails'> = {},
): StoryOwnerStep | null {
  if (status === 'SCRIPT_REVIEW' && o.scriptFails) return { kind: 'APPROVE', gate: 'SCRIPT', fix: true };
  if (status === 'STORYBOARD_APPROVED') return { kind: 'START', job: 'ANIMATION_RENDER' };
  if (status === 'VOICE_REVIEW' && o.hasFullRun === false) return { kind: 'START', job: 'VOICE', record: true };
  if (status === 'FAILED' || LANE_STEP_OF_STATUS[status] === 'RENDER') return null;
  const a = getAvailableActions(status);
  if (a.gate) return ownerGate(a.gate.gate) ? { kind: 'APPROVE', gate: a.gate.gate } : null;
  const job = a.runnableJobs.find(ownerJob);
  return job ? { kind: 'START', job } : null;
}

/**
 * The owner's step in their words: "approve its script", "have it voiced" (KI-656), "try its narration again" (KI-658),
 * "animate it again" (KI-968), "start the recording" (KI-976), "have its script fixed" (KI-974).
 */
export function storyOwnerWords(step: StoryOwnerStep): string {
  const you = EPISODE_PROGRESS_WORDS.you;
  if (step.kind === 'DECIDE') return you.decide.words;
  if (step.kind === 'START' && step.revise) return you.revise;
  if (step.kind === 'START' && step.record) return you.record.words;
  if (step.kind === 'APPROVE' && step.fix) return you.fix.words;
  return step.kind === 'APPROVE' ? you.approve[step.gate] : step.kind === 'RETRY' ? you.retry[step.job] : you.start[step.job];
}

/**
 * KI-658: the step a story that failed in `failedFrom` waits for, where nobody but its owner moves it on: the job of
 * the phase it failed in, when that is a job only they start, started again where they started it (the story's, the
 * script's and the storyboard plan's Retry: each page offers it on a failed job), or for the narration from its Retry
 * among the story's jobs (KI-970).
 * Null: a failure that is not theirs to retry (the research, whose story the episode's Director replaces) or none.
 */
export function storyRetryOf(failedFrom: ProjectStatus | null): StoryOwnerStep | null {
  if (!failedFrom || failedFrom === 'FAILED') return null;
  const job = STATUS_DEFINITIONS[failedFrom].jobs.find(ownerJob);
  return job ? { kind: 'RETRY', job } : null;
}

/**
 * Whether a failed step is tried again from the story's list of jobs, and not from the page it was started on. The
 * page of a failed narration (KI-970) has no Retry, only the button that starts over and pays for every part of it.
 * The Retry goes on from what was paid.
 */
const fromItsJobs = (step: StoryOwnerStep): boolean => step.kind === 'RETRY' && step.job === 'VOICE';

/**
 * Where the owner takes a story's step (KI-656), as the frame's steps are linked (frameHoldHref: the same targets for
 * the script and the narration): the research page; the story page (its mining, its plan, its approval); the script
 * page; the voice page on Generate with the whole script chosen (an audition is not the narration), or at the
 * narration's approval (`narration-gate`); the storyboard page at its plan or at its decision; the Animation page at its
 * render form. The anchors are the web's own (apps/web next-step.ts ANCHORS). A failed step is tried again where it
 * was started (KI-658): the same page and tab. Except one tried again from the story's list of jobs (fromItsJobs), and
 * a failed animation, at the failed render itself: why it failed, with the Retry that keeps what is paid (KI-984).
 */
export function storyStepHref(step: StoryOwnerStep, projectId: string): string {
  const base = `/projects/${projectId}`;
  if (fromItsJobs(step)) return `${base}#jobs`;
  if (step.kind === 'APPROVE') {
    if (step.gate === 'SCRIPT') return frameHoldHref('SCRIPT', projectId);
    if (step.gate === 'VOICE') return frameHoldHref('VOICE_REVIEW', projectId);
    if (step.gate === 'STORYBOARD') return `${base}/storyboard#decision`;
    return `${base}/${pageOf(step)}`;
  }
  if (step.job === 'SCRIPT') return frameHoldHref('SCRIPT', projectId);
  if (step.job === 'VOICE') return frameHoldHref('VOICE', projectId);
  if (step.job === 'VISUAL_PLAN') return `${base}/storyboard#plan`;
  if (step.job === 'ANIMATION_RENDER') return `${base}/animation#${step.kind === 'RETRY' ? 'open-render' : 'render'}`;
  return `${base}/${pageOf(step)}`;
}

/** The link's words for a story's step: the page it opens ("Open the script"; KI-656). */
export function storyStepAction(step: StoryOwnerStep): string {
  const w = EPISODE_PROGRESS_WORDS.needs;
  return fromItsJobs(step) ? w.retryFromJobsAction : w.stepAction[pageOf(step)];
}

/**
 * A story's seven steps from its facts (§4.2): the steps before the one it stands at are done, the ones after not
 * started, and the one it stands at says what is happening to it: worked on (a job of the step runs), checked (at its
 * gate), a planned wait (scripted, it waits for the running order; voiced, for the running time check; one story is
 * animated at a time), the owner's (an escalation, names to check, the episode's hold over it; KI-656: where nobody but
 * the owner moves it on, a gate or a step only they start, with nothing of its own running or queued), failed (KI-658:
 * there, theirs to try again), or done (its animation passed the Judge and is the story's part of the running order).
 */
export function storyLaneOf(f: StoryFacts): StoryLane {
  const running = new Set(f.running ?? []);
  const queued = new Set(f.queued ?? []);
  const failed = f.status === 'FAILED';
  const eff: Exclude<ProjectStatus, 'FAILED'> = f.status === null ? 'IDEA' : failed ? (f.failedFromStatus && f.failedFromStatus !== 'FAILED' ? f.failedFromStatus : 'RESEARCHING') : (f.status as Exclude<ProjectStatus, 'FAILED'>);
  let at: StoryLaneStep | null = LANE_STEP_OF_STATUS[eff];
  if (!failed && MILESTONES.has(eff)) at = STORY_LANE_STEPS[STORY_LANE_STEPS.indexOf(at) + 1] ?? null;
  const rendered = f.segment?.status === 'RENDERED';
  // Its render is the story's part of the episode: done. So is a story whose storyboard was approved as a preview and
  // rendered from it (a side job each, so it stays at VOICE_COMPLETE, as the pilot's story 1 did): a step "plan its
  // storyboard" would ask its owner to make again a story the episode already has (KI-656 review).
  // KI-968: so is the story made first once its owner kept its animation: until the episode took it, its lane said that
  // the Judge was watching it, and the page that it was working, while the other stories waited for their owner.
  const asked = !!f.held || !!f.escalation || (f.names ?? 0) > 0 || running.size > 0 || queued.size > 0;
  const kept = !!f.render?.kept && f.render.status === 'SUCCEEDED' && !rendered && !asked;
  if ((at === 'RENDER' || eff === 'VOICE_COMPLETE') && (rendered || kept) && !failed) at = null;

  const w = EPISODE_PROGRESS_WORDS;
  const toStart = f.away ?? w.wait.QUEUED;
  if (f.empty) return { steps: STORY_LANE_STEPS.map((step) => ({ step, label: w.steps[step], state: 'TODO' })), at: 'RESEARCH', state: 'TODO', doing: w.notYet, done: 0, total: STORY_LANE_STEPS.length };
  let state: LaneStepState = 'DONE';
  let doing: string = kept ? w.kept : w.done;
  let you: StoryOwnerStep | null = null;
  let asks: StoryAsked | null = null;
  if (at !== null) {
    const stepRuns = STEP_JOBS[at].some((t) => running.has(t));
    const stepQueued = STEP_JOBS[at].some((t) => queued.has(t));
    const runningStep = STORY_LANE_STEPS.find((s) => STEP_JOBS[s].some((t) => running.has(t))) ?? null;
    const anyRuns = running.size > 0;
    const anyQueued = queued.size > 0;
    const retried = failed && (anyRuns || anyQueued);
    const render = f.render ?? null;
    // KI-656: where nobody but the owner moves the story on, its gate or a step only they start is theirs once nothing
    // of its own runs or is queued, said as what they do. The episode's planned waits stay (the running order, the
    // running time check), except for the story made ahead of the others.
    const ahead = !!f.owner && !!f.ahead;
    const planned = !ahead && ((eff === 'SCRIPT_APPROVED' && BEFORE_NARRATING.has(f.episodeStatus)) || (eff === 'VOICE_COMPLETE' && BEFORE_PRODUCING.has(f.episodeStatus)));
    const theirs = f.owner && !failed && !anyRuns && !anyQueued && !planned ? storyOwnerStepOf(eff, f) : null;
    const revise = theirs?.kind === 'START' && eff === 'SCRIPT_DRAFT' && !!f.scriptTurnedDown;
    const mine: StoryOwnerStep | null = revise ? { kind: 'START', job: 'SCRIPT', revise: true } : theirs;
    if (ENDED.has(f.episodeStatus) && !anyRuns) {
      // The episode was stopped: nothing more is done to the story (a job still running finishes, and says so above).
      [state, doing] = ['TODO', w.stoppedWith];
    } else if (f.escalation && !anyRuns) {
      [state, asks] = ['YOU', 'ESCALATION'];
      doing = w.escalation[f.escalation.kind] ?? w.escalation.other!;
    } else if (f.held) {
      [state, asks] = ['YOU', 'HOLD'];
      doing = w.held;
      // KI-968: the hold asks about the finished video, and never offers to try the render that failed after it again:
      // that stays its owner's step beside the hold (listedStep), as it is where no hold is open.
      const failedRender = at === 'RENDER' && render?.status === 'FAILED';
      if (f.owner && failedRender && !anyRuns && !anyQueued) you = { kind: 'RETRY', job: 'ANIMATION_RENDER' };
    } else if ((f.names ?? 0) > 0 && !anyRuns) {
      [state, asks] = ['YOU', 'NAMES'];
      doing = f.names === 1 ? w.names.one : fill(w.names.many, { n: f.names! });
    } else if (failed && !retried) {
      // KI-658: where nobody but the owner moves the story on, a step of theirs that failed is theirs to try again.
      const again = f.owner ? storyRetryOf(eff) : null;
      state = 'FAILED';
      if (again) [doing, you] = [fill(w.you.failed, { what: storyOwnerWords(again) }), again];
      else doing = at === 'RESEARCH' ? w.failed.RESEARCH : w.failed.other;
    } else if (retried) {
      [state, doing] = anyRuns ? ['WORKING', w.wait.RETRY] : ['WAIT', toStart];
    } else if (at === 'RENDER') {
      const asked = running.has('ANIMATION_RENDER') || queued.has('ANIMATION_RENDER');
      if (render?.again && !render.passed && !asked) [state, doing] = ['WAIT', w.wait.AGAIN];
      else if (f.segment?.status === 'FAILED' || render?.status === 'FAILED') {
        // KI-658: at L0 its owner starts it again on the Animation page, once nothing of its own runs or is queued.
        const again: StoryOwnerStep | null = f.owner && !anyRuns && !anyQueued ? { kind: 'RETRY', job: 'ANIMATION_RENDER' } : null;
        state = 'FAILED';
        if (again) [doing, you] = [fill(w.you.failed, { what: storyOwnerWords(again) }), again];
        else doing = w.failed.RENDER;
      } else if (render?.status === 'RUNNING' || running.has('ANIMATION_RENDER')) [state, doing] = ['WORKING', render?.resumed ? fill(w.resumed, render.resumed) : w.working.RENDER];
      else if (render?.status === 'SUCCEEDED' && !render.passed && render.replan && mine) {
        you = { kind: 'DECIDE', job: 'ANIMATION_RENDER' };
        [state, doing] = ['YOU', fill(w.you.lane, { what: storyOwnerWords(you) })];
      } else if (render?.status === 'SUCCEEDED') [state, doing] = render.passed ? ['WAIT', w.wait.PASSED] : ['JUDGE', w.judge.RENDER];
      // KI-937: "one story is animated at a time" is the Autopilot's own rule for the renders it starts. Where only the
      // owner starts a story's steps nothing holds theirs back: the step stays theirs to take while another story
      // renders, and a render they started then waits in the queue for a worker, which is said as that.
      else if (f.otherRendering && !f.owner) [state, doing] = ['WAIT', w.wait.ONE_RENDER];
      else if (render?.status === 'QUEUED' || queued.has('ANIMATION_RENDER')) [state, doing] = ['WAIT', render?.interrupted ? w.wait.RESTART : f.away ? f.away : f.otherRendering ? w.wait.QUEUED_BEHIND_RENDER : w.wait.QUEUED];
      else if (mine) [state, doing, you] = ['YOU', fill(w.you.lane, { what: storyOwnerWords(mine) }), mine];
      else [state, doing] = ['WAIT', w.wait.TURN];
    } else if (stepRuns || runningStep) {
      // A job of the step runs, or one of another (more research sent back from the check, a script tightened).
      const s = stepRuns ? at : runningStep!;
      state = 'WORKING';
      doing = s === 'STORY' && running.has('STORY_MINING') ? w.mining : w.working[s];
    } else if (mine) {
      [state, doing, you] = ['YOU', fill(w.you.lane, { what: storyOwnerWords(mine) }), mine];
    } else if (GATES.has(eff)) {
      // KI-656: where nobody but the owner decides the gate, a job queued on it waits to start: the Judge never has it.
      [state, doing] = f.owner ? ['WAIT', toStart] : ['JUDGE', w.judge[at]];
    } else if (at === 'NARRATION' && eff === 'SCRIPT_APPROVED' && BEFORE_NARRATING.has(f.episodeStatus) && !ahead) {
      [state, doing] = ['WAIT', w.wait.ORDER];
    } else if (at === 'STORYBOARD' && eff === 'VOICE_COMPLETE' && BEFORE_PRODUCING.has(f.episodeStatus) && !ahead) {
      [state, doing] = ['WAIT', w.wait.RUNTIME];
    } else if (stepQueued || anyQueued) {
      [state, doing] = ['WAIT', toStart];
    } else {
      [state, doing] = ['WAIT', w.wait.TURN];
    }
  }
  const atIndex = at === null ? STORY_LANE_STEPS.length : STORY_LANE_STEPS.indexOf(at);
  const steps: LaneStepView[] = STORY_LANE_STEPS.map((step, i) => ({ step, label: w.steps[step], state: i < atIndex ? 'DONE' : i === atIndex ? state : 'TODO' }));
  return { steps, at, state, doing, done: Math.min(atIndex, STORY_LANE_STEPS.length), total: STORY_LANE_STEPS.length, ...(you ? { you } : {}), ...(asks ? { asks } : {}) };
}

const TRIED_AGAIN = 'This step is tried again by itself; what is already saved is kept.';

/**
 * The error of a job that waits for a service that is down (`down`: "The AI service is busy (HTTP 429)"), as the
 * runner writes it (KI-970). Its first line is what the pages show: what is down, and that nothing needs doing. The
 * error itself is kept below.
 */
export const serviceAwayError = (down: string, message: string): string => `${down}. ${TRIED_AGAIN}\n${message}`;

/**
 * What a lane says while its job waits so, from the first line of that error and when the job is tried again:
 * "Waiting to start" told an outage of half an hour and a full queue alike. Null: it waits for another reason, or is
 * due.
 */
export function serviceAwayWords(error: string | null | undefined, dueMs: number): string | null {
  const [first = ''] = (error ?? '').split('\n');
  if (!first.endsWith(`. ${TRIED_AGAIN}`) || dueMs <= 0) return null;
  const said = first.slice(0, -TRIED_AGAIN.length - 2).replace(/ \(HTTP \d+\)$/, '');
  const minutes = Math.round(dueMs / 60_000);
  const when = minutes < 1 ? 'in a moment' : minutes === 1 ? 'in about a minute' : `in about ${minutes} minutes`;
  return fill(EPISODE_PROGRESS_WORDS.away, { service: said, when });
}

/**
 * The card's line for the stories, by the first step not every story is through: "2 of 3 stories drawn"; "All 3
 * stories animated" once each is. Null without lanes.
 */
export function storiesLineOf(lanes: readonly Pick<StoryLane, 'steps'>[]): string | null {
  if (lanes.length === 0) return null;
  const total = lanes.length;
  const doneAt = (i: number) => lanes.filter((l) => l.steps[i]?.state === 'DONE').length;
  const i = STORY_LANE_STEPS.findIndex((_, k) => doneAt(k) < total);
  if (i < 0) return `All ${total} ${total === 1 ? 'story' : 'stories'} ${EPISODE_PROGRESS_WORDS.through.RENDER}`;
  return `${doneAt(i)} of ${total} ${total === 1 ? 'story' : 'stories'} ${EPISODE_PROGRESS_WORDS.through[STORY_LANE_STEPS[i]!]}`;
}

// ── The presenter's parts (the frame) ────────────────────────────────────────

export interface FramePartFacts {
  role: EpisodeSegmentRole;
  status: EpisodeSegmentStatus;
}

export interface FrameFacts {
  episodeStatus: EpisodeStatus;
  /** The frame project's status. */
  status: ProjectStatus | null;
  failedFromStatus?: ProjectStatus | null;
  running?: readonly JobType[];
  queued?: readonly JobType[];
  /** The connective parts of the running order in force, in playback order. */
  parts: readonly FramePartFacts[];
  escalation?: { kind: EscalationKind | 'other' } | null;
  names?: number;
  /** L0-FRAME (KI-640): the episode's hold asks the owner for this step of the frame (absent or null: no such hold). */
  held?: FrameHoldStep | null;
  /** Its queued job waits for a service that is down (KI-970), as a story's. */
  away?: string | null;
  /** Where its running frame render resumed after a restart, and whether its queued one waits after one (KI-23). */
  resumed?: { part: number; parts: number } | null;
  interrupted?: boolean;
}

export interface FrameLane {
  steps: LaneStepView[];
  state: LaneStepState;
  doing: string;
  done: number;
  total: number;
  /** Each part's state, in playback order. */
  parts: LaneStepState[];
}

/** The frame's statuses by its own steps: its script, the Judge's check, its narration. */
const FRAME_STEP: Readonly<Partial<Record<ProjectStatus, 'SCRIPT' | 'CHECK' | 'NARRATION' | 'PARTS'>>> = {
  SCRIPT_DRAFT: 'SCRIPT',
  SCRIPT_REVIEW: 'CHECK',
  SCRIPT_APPROVED: 'NARRATION',
  VOICE_GENERATING: 'NARRATION',
  VOICE_REVIEW: 'NARRATION',
  VOICE_COMPLETE: 'PARTS',
};
const FRAME_STEPS = ['SCRIPT', 'CHECK', 'NARRATION', 'PARTS'] as const;

/**
 * The presenter's lane (§4.2, "the frame lane"): its script, the Judge's check of it, its narration, then its parts
 * (cold open, introduction, the links, the ending). The frame is written for the final order once the stories are
 * narrated and their running time is checked (PRODUCING): before that the lane says when it starts, so an empty lane
 * never reads as a stall.
 */
export function frameLaneOf(f: FrameFacts): FrameLane {
  const w = EPISODE_PROGRESS_WORDS.frame;
  const toStart = f.away ?? EPISODE_PROGRESS_WORDS.wait.QUEUED;
  const running = new Set(f.running ?? []);
  const queued = new Set(f.queued ?? []);
  const parts: LaneStepState[] = f.parts.map((p) => (p.status === 'RENDERED' ? 'DONE' : p.status === 'FAILED' ? 'FAILED' : running.has('EPISODE_FRAME_RENDER') ? 'WORKING' : 'TODO'));
  const label = (s: (typeof FRAME_STEPS)[number]) => w.steps[s];
  const made = parts.filter((p) => p === 'DONE').length;
  const allMade = parts.length > 0 && made === parts.length;
  const lane = (at: number, state: LaneStepState, doing: string): FrameLane => ({
    steps: FRAME_STEPS.map((s, i) => ({ step: s, label: label(s), state: i < at ? 'DONE' : i === at ? state : 'TODO' })),
    state,
    doing,
    done: Math.min(at, FRAME_STEPS.length),
    total: FRAME_STEPS.length,
    parts,
  });
  if (BEFORE_PRODUCING.has(f.episodeStatus) && !running.size && !allMade) return lane(0, 'TODO', w.notYet);
  if (allMade && !running.has('EPISODE_FRAME_RENDER') && !running.has('SCRIPT') && !running.has('VOICE')) return lane(FRAME_STEPS.length, 'DONE', w.madeAll);
  const failed = f.status === 'FAILED';
  const eff = failed ? (f.failedFromStatus ?? 'SCRIPT_DRAFT') : (f.status ?? 'SCRIPT_DRAFT');
  // A frame job running says the step first: the frame project's own status does not follow the Director's jobs (it
  // stays IDEA from the pitch), so during the frame render the lane said it waited (PILOT-DRY: "Getting the next step
  // ready" for the 14 minutes of the render).
  const byJob = running.has('EPISODE_FRAME_RENDER') ? 'PARTS' : running.has('VOICE') ? 'NARRATION' : running.has('SCRIPT') ? 'SCRIPT' : null;
  const step = byJob ?? FRAME_STEP[eff] ?? 'SCRIPT';
  const at = FRAME_STEPS.indexOf(step);
  if (ENDED.has(f.episodeStatus) && !running.size) return lane(at, 'TODO', EPISODE_PROGRESS_WORDS.stoppedWith);
  // L0-FRAME: its step is the owner's (nothing else moves it at L0), never "with the Judge".
  if (f.held && !running.size) return lane(at, 'YOU', w.you[f.held]);
  if (f.escalation && !running.size) return lane(at, 'YOU', EPISODE_PROGRESS_WORDS.escalation[f.escalation.kind] ?? EPISODE_PROGRESS_WORDS.escalation.other!);
  if ((f.names ?? 0) > 0 && !running.size) return lane(at, 'YOU', f.names === 1 ? EPISODE_PROGRESS_WORDS.names.one : fill(EPISODE_PROGRESS_WORDS.names.many, { n: f.names! }));
  if (failed && !running.size && !queued.size) return lane(at, 'FAILED', w.failed);
  if (step === 'PARTS') {
    if (parts.includes('FAILED') && !running.has('EPISODE_FRAME_RENDER')) return lane(at, 'FAILED', w.failed);
    if (running.has('EPISODE_FRAME_RENDER')) return lane(at, 'WORKING', f.resumed ? fill(w.resumed, f.resumed) : fill(w.making, { done: made, total: parts.length }));
    if (queued.has('EPISODE_FRAME_RENDER')) return lane(at, 'WAIT', f.interrupted ? EPISODE_PROGRESS_WORDS.wait.RESTART : toStart);
    return lane(at, 'WAIT', w.partsWait);
  }
  if (step === 'SCRIPT') return running.has('SCRIPT') ? lane(at, 'WORKING', w.writing) : lane(at, 'WAIT', queued.size ? toStart : EPISODE_PROGRESS_WORDS.wait.TURN);
  if (step === 'CHECK') return lane(at, 'JUDGE', w.checking);
  if (running.has('VOICE')) return lane(at, 'WORKING', w.recording);
  if (eff === 'VOICE_REVIEW') return lane(at, 'JUDGE', w.recordingCheck);
  return lane(at, 'WAIT', queued.size ? toStart : EPISODE_PROGRESS_WORDS.wait.TURN);
}

/** A connective part's name: "Cold open", "Link: story 1 to 2", "Ending"; `before` is the number of stories ahead of it. */
export function partLabel(role: EpisodeSegmentRole, before: number): string {
  const p = EPISODE_PROGRESS_WORDS.frame.parts;
  if (role === 'TRANSITION') return fill(p.TRANSITION, { a: before, b: before + 1 });
  if (role === 'STORY') return fill(p.STORY, { n: before + 1 });
  return p[role];
}

// ── The now ──────────────────────────────────────────────────────────────────

/** The one "now" sentence the page and the cards show (§4.2: needs you, working, stopped; or waiting). */
export interface EpisodeNowView {
  tone: JourneyTone;
  sentence: string;
  /** The line under it (null: none). */
  more: string | null;
  /** KI-976: when the episode's own step that runs began (startedWords; absent: none runs, or its start is not known). */
  started?: string;
}

export interface NowFacts {
  status: EpisodeStatus;
  storiesTarget: number;
  held: boolean;
  /** The hold is a stop of "Make one story first" (PILOT-SAFE-1; absent or null: another hold, or none). */
  stop?: 'READ' | 'WATCH' | null;
  /** L0-FRAME (KI-640): the hold asks for this step of the presenter's lines, done on the frame's page (absent or null: another hold, or none). */
  frameHold?: FrameHoldStep | null;
  /**
   * The journey's own now (deriveEpisodeJourney): said when nothing more specific is known, at a stop of "Make one
   * story first", and when one service's trouble holds up every story the episode waits for (KI-993, `trouble`).
   */
  journey: { tone: JourneyTone; text: string; more: string | null; trouble?: true };
  /** PITCHED while stories are still being found (the journey says it). */
  finding?: boolean;
  /** The episode's own jobs running (on its frame project): the pitch, the assembly, the final check. */
  ownRunning: boolean;
  /** `title`: one story is said by it (KI-993). */
  lanes: readonly (Pick<StoryLane, 'at' | 'state'> & { n: number; title?: string | null })[];
  frame: Pick<FrameLane, 'state' | 'doing'> | null;
  needs: readonly Pick<EpisodeNeedView, 'title'>[];
  /** The Director's wait sentence (V5), in the owner's words, or null. */
  waiting: string | null;
  /** The episode's channel (KI-366): while it is not ACTIVE, the now sentence says so first. Absent: not known. */
  channel?: { name: string; status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' } | null;
}

/** "a, b and c". */
const and = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/**
 * The episode's now: stopped (it ended), the owner's (a hold, a gate, or something only they decide while nothing
 * runs), working (what runs, story by story and the presenter's parts, with what needs the owner under it), or
 * waiting (the Director's own sentence, else the journey's).
 */
export function episodeNowOf(f: NowFacts): EpisodeNowView {
  const now = workNowOf(f);
  const ch = f.channel;
  // KI-366: a paused (or archived) channel holds the episode, whatever it is doing; said first, until it is over.
  if (!ch || ch.status === 'ACTIVE' || ENDED.has(f.status) || f.status === 'PUBLISHED') return now;
  const c = EPISODE_PROGRESS_WORDS.channel;
  const working = EPISODE_PROGRESS_WORDS.now.working.replace('{what}', '');
  const more = now.tone === 'NOW' ? fill(c.running, { what: lower(now.sentence.startsWith(working) ? now.sentence.slice(working.length) : now.sentence) }) : now.sentence;
  return { tone: 'WAITING', sentence: fill(c[ch.status], { name: ch.name }), more };
}

/** The episode's now from its own work alone (episodeNowOf says the channel first when it holds the episode). */
function workNowOf(f: NowFacts): EpisodeNowView {
  const w = EPISODE_PROGRESS_WORDS.now;
  const youMore = f.needs.length === 0 ? null : f.needs.length === 1 ? w.alsoYou.one : fill(w.alsoYou.many, { n: f.needs.length });
  if (ENDED.has(f.status)) return { tone: 'ENDED', sentence: w.ended[f.status as keyof typeof w.ended], more: null };
  if (f.status === 'PUBLISHED') return { tone: 'DONE', sentence: w.published, more: null };
  if (f.held && f.stop) return { tone: 'YOU', sentence: f.journey.text, more: w.heldStopMore };
  if (f.held && f.frameHold) return { tone: 'YOU', sentence: w.heldFrame[f.frameHold], more: w.heldFrameMore };
  if (f.held) return { tone: 'YOU', sentence: w.held, more: w.heldMore };
  if (f.status === 'PITCHED' && !f.finding) return { tone: 'YOU', sentence: w.pick, more: null };
  if (f.status === 'AWAITING_APPROVAL') return { tone: 'YOU', sentence: w.approve, more: null };
  if (f.status === 'APPROVED') return { tone: f.journey.tone, sentence: f.journey.text, more: f.journey.more };

  // What is being done: the episode's own step, the stories by what is done to them, the presenter's parts.
  const clauses: string[] = [];
  const own = w.own[f.status];
  if (f.ownRunning && own) clauses.push(own);
  const total = Math.max(1, f.storiesTarget);
  const byStep = new Map<string, number[]>();
  for (const l of f.lanes) {
    if (l.at === null || (l.state !== 'WORKING' && l.state !== 'JUDGE')) continue;
    const key = l.state === 'JUDGE' ? 'JUDGE' : l.at;
    byStep.set(key, [...(byStep.get(key) ?? []), l.n]);
  }
  for (const [key, ns] of byStep) {
    const stories = storiesNamed(ns, total, (n) => f.lanes.find((l) => l.n === n)?.title);
    clauses.push(fill(key === 'JUDGE' ? EPISODE_PROGRESS_WORDS.judgeOf : EPISODE_PROGRESS_WORDS.doingOf[key as StoryLaneStep], { stories }));
  }
  if (f.frame?.state === 'WORKING' || f.frame?.state === 'JUDGE') clauses.push(lower(f.frame.doing));
  if (clauses.length) {
    const said = clauses.length > 3 ? [...clauses.slice(0, 2), fill(w.more, { n: clauses.length - 2 })] : clauses;
    return { tone: 'NOW', sentence: fill(w.working, { what: and(said) }), more: youMore ?? w.nothingYou };
  }
  if (f.needs.length) {
    const rest = f.needs.length - 1;
    return { tone: 'YOU', sentence: fill(w.you, { what: lower(f.needs[0]!.title) }), more: rest === 0 ? null : rest === 1 ? w.moreYou.one : fill(w.moreYou.many, { n: rest }) };
  }
  if (f.journey.tone === 'FAILED') return { tone: 'FAILED', sentence: f.journey.text, more: f.journey.more };
  // KI-993: "1 of 4 stories are narrated" says what is waited for, and not why nothing moves.
  if (f.journey.trouble) return { tone: 'WAITING', sentence: f.journey.text, more: f.journey.more };
  if (f.waiting) return { tone: f.journey.tone === 'NOW' ? 'NOW' : 'WAITING', sentence: fill(f.journey.tone === 'NOW' ? w.working : w.waiting, { what: lower(f.waiting) }), more: f.journey.tone === 'NOW' ? w.nothingYou : null };
  if (f.journey.tone === 'NOW') return { tone: 'NOW', sentence: fill(w.working, { what: lower(f.journey.text) }), more: w.nothingYou };
  return { tone: f.journey.tone, sentence: upper(f.journey.text), more: f.journey.more };
}

/** "1 h 20 min", "45 min", "26 h": how long ago, in whole minutes. */
const agoSpan = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  return h === 0 ? `${minutes} min` : `${h} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
};

/**
 * KI-976: when the work that runs began: "Started 1 h 20 min ago.", so the owner can tell a long wait from a stuck one.
 * `again`: it had been worked on before that start (another try, or it carried on after a restart: a job keeps only its
 * newest start, and its count of tries does not tell a restart). `firstRender`: a story's first animation, which draws
 * everything it shows. Never when it will be done. Null: its start is not known.
 */
export function startedWords(
  at: Date | string | null | undefined,
  now: Date,
  o: { again?: boolean; firstRender?: boolean } = {},
): string | null {
  const ms = at ? now.getTime() - new Date(at).getTime() : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const w = EPISODE_PROGRESS_WORDS.started;
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const [justNow, ago] = o.again ? [w.againNow, w.again] : [w.now, w.ago];
  const said = minutes < 1 ? justNow : fill(ago, { span: agoSpan(minutes) });
  return o.firstRender ? `${said} ${w.firstRender}` : said;
}

// ── Needs you ────────────────────────────────────────────────────────────────

/** What waits for the owner on this episode (§4.2 "Needs you"), each answered where its link (or this page) says. */
export interface EpisodeNeedView {
  /** STEP (KI-656): a story's step nobody but its owner takes (L0), done on the story's own page its link opens. */
  kind: 'GATE_1' | 'HOLD' | 'NAMES' | 'STORY' | 'FRAME' | 'STEP' | 'GATE_2';
  title: string;
  /** A second line (the names, the Autopilot's own sentence), or null. */
  detail: string | null;
  /** The story's lane number, when it is about one. */
  story: number | null;
  /** Where it is answered (null: on this page). */
  href: string | null;
  action: string;
  /**
   * Since when it has waited (KI-976: a story's step since the story came to where it stands, or since its step or its
   * animation failed; the names since the episode asked for them). Null: not known, or the episode's own gate.
   */
  since: string | null;
  /** KI-976: the project it is about: a story's, or the presenter's lines' (absent: the episode's own gate or hold). */
  projectId?: string;
  /**
   * KI-976: the card it makes on Home, and with it the count on the Home tab and the alert on the Operations page
   * (episodeNeedCard). Absent: none. The episode's own gate and hold have their cards, and what the open hold asks (an
   * escalation, names to check) is on the hold's card.
   */
  card?: AttentionKind;
}

// ── The running order and the runtime ────────────────────────────────────────

/** One part of the running order, as wide as its seconds. */
export interface EpisodeOrderPartView {
  label: string;
  /** The story's lane number, for a story. */
  story: number | null;
  seconds: number;
  /** Measured (rendered, or narrated); else planned (the format's range, or the script's estimate). */
  measured: boolean;
  state: LaneStepState;
  /** Its MP4 once rendered (ranged, /api/media). */
  videoUrl: string | null;
}

export interface EpisodeOrderView {
  /** The running order's number (it changes when the Judge or the owner changes it). */
  version: number;
  /** Why it is this order, in the owner's words. */
  why: string;
  parts: EpisodeOrderPartView[];
  totalSec: number;
}

export type RuntimeMarkKind = 'ESTIMATE' | 'MEASURED' | 'FRAME' | 'CUT';

export interface EpisodeRuntimeMarkView {
  kind: RuntimeMarkKind;
  label: string;
  seconds: number;
  /** What the Director did on it ("in the window", "the longest story was shortened"), or null (the cut). */
  did: string | null;
  at: string;
}

export interface EpisodeRuntimeView {
  /** The episode's window, in seconds. */
  window: { minSec: number; maxSec: number };
  /** Up to three markers (the scripts' estimate, the narration measured, the finished video), oldest first. */
  marks: EpisodeRuntimeMarkView[];
  /** The newest marker against the window. */
  verdict: 'UNDER' | 'INSIDE' | 'OVER';
  sentence: string;
}

/** "17:40"; "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export interface RuntimeCheckFact {
  stage: 'ESTIMATE' | 'MEASURED' | 'FRAME';
  totalSec: number;
  action: string;
  window: { minSec: number; maxSec: number };
  at: string;
}

/**
 * The runtime against the window (§4.2): the newest check of each stage, the narration said once (the check with the
 * presenter's parts replaces the stories' alone), and the finished video's length. Null with nothing measured or
 * estimated yet: the section is left out rather than drawn empty.
 */
export function runtimeOf(window: { minSec: number; maxSec: number } | null, checks: readonly RuntimeCheckFact[], cut: { seconds: number; at: string } | null): EpisodeRuntimeView | null {
  const newest = (stage: RuntimeCheckFact['stage']) => checks.filter((c) => c.stage === stage).sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null;
  const w = EPISODE_PROGRESS_WORDS.runtime;
  const marks: EpisodeRuntimeMarkView[] = [];
  const mark = (c: RuntimeCheckFact | null) => {
    if (c) marks.push({ kind: c.stage, label: w[c.stage], seconds: c.totalSec, did: w.did[c.action] ?? null, at: c.at });
  };
  mark(newest('ESTIMATE'));
  mark(newest('FRAME') ?? newest('MEASURED'));
  if (cut && cut.seconds > 0) marks.push({ kind: 'CUT', label: w.CUT, seconds: cut.seconds, did: null, at: cut.at });
  const win = window && window.maxSec > 0 ? window : (checks.at(-1)?.window ?? null);
  if (!marks.length || !win) return null;
  const last = marks.at(-1)!;
  const verdict = last.seconds < win.minSec ? 'UNDER' : last.seconds > win.maxSec ? 'OVER' : 'INSIDE';
  return { window: win, marks, verdict, sentence: `${last.label}: ${clock(last.seconds)}, ${w.verdict[verdict]} of ${clock(win.minSec)} to ${clock(win.maxSec)}` };
}

// ── The cost ─────────────────────────────────────────────────────────────────

/** The cost against the cap (§4.2), with each member against its own cap. */
export interface EpisodeBudgetView {
  spentUsd: number;
  capUsd: number;
  /** Spent plus what the open members may still spend (null: the budget cannot be read now). */
  committedUsd: number | null;
  /**
   * What the episode is expected to cost in all, an estimate (KI-278): spent, plus each story's steps not yet done at
   * the Autopilot's own step estimates (within its share), plus what the presenter's share has left (null: the budget
   * cannot be read, or the episode is over).
   */
  expectedUsd: number | null;
  /** The cap less what is committed (null: unknown). */
  headroomUsd: number | null;
  over: boolean;
  /** Part of the spend is an estimate (a provider that reports no price). */
  includesEstimates: boolean;
  unpricedCalls: number;
  /** `asideUsd`: what is set aside for the part and not spent yet (absent: nothing, or it is out or done). */
  members: { label: string; story: number | null; spentUsd: number; capUsd: number; grantsUsd: number; asideUsd?: number }[];
  /** Why committed is not shown, in plain words (null: it is). */
  unreadable: string | null;
}

// ── The views ────────────────────────────────────────────────────────────────

/** A story's line on a card: its title, where it stands and how far it is. */
export interface EpisodeStoryLineView {
  n: number;
  title: string;
  /** The step it stands at, in words ("Script"); null once all are done. */
  step: string | null;
  doing: string;
  state: LaneStepState;
  done: number;
  total: number;
  /** KI-976: when the work running on it began (startedWords; absent: nothing runs, or its start is not known). */
  started?: string;
  /** KI-975: what its owner is asked about it before its own next step (absent: nothing). */
  asks?: StoryAsked;
}

/** A story's lane on the page. */
export interface EpisodeStoryProgressView extends EpisodeStoryLineView {
  projectId: string | null;
  era: string | null;
  place: string | null;
  steps: LaneStepView[];
  /** Its newest picture (/api/media), or null. */
  thumbnailUrl: string | null;
  /** What it waits for from the owner, or null. */
  needsYou: string | null;
  /** The episode's hold is about it. */
  held: boolean;
  spentUsd: number | null;
  capUsd: number | null;
  /** Its length: the animation's, else the narration's, else the script's estimate (`basis` says which). */
  runtime: { seconds: number; basis: 'ANIMATION' | 'NARRATION' | 'ESTIMATE' } | null;
  /** Its approved narration to listen to. */
  narration: { url: string; seconds: number } | null;
  /**
   * Its newest finished animation (ranged MP4): passed by the Judge and in the episode, or not yet. Captions come from
   * its narration's timeline (`timelineUrl`, words on the narration's clock) shifted by where the narration starts in
   * the MP4 (`narrationOffsetMs`). `soundNote` (KI-935): what to say under it when it was made without sound effects
   * it was planned with (soundNoteOf). `fullUrl` (KI-988): the full-quality video the episode is made from, where `url`
   * is a lighter copy of it to watch (its captions burned in, so `captions` is null).
   */
  video: { url: string; fullUrl?: string | null; seconds: number | null; inEpisode: boolean; captions: { timelineUrl: string; narrationOffsetMs: number } | null; soundNote?: string | null } | null;
  /** The story's own page. */
  href: string | null;
}

export interface EpisodeFrameProgressView {
  title: string;
  steps: LaneStepView[];
  state: LaneStepState;
  doing: string;
  done: number;
  total: number;
  /** KI-976: when the work running on it began (as EpisodeStoryLineView's). */
  started?: string;
  parts: { label: string; state: LaneStepState; seconds: number | null; videoUrl: string | null }[];
  spentUsd: number | null;
  capUsd: number | null;
  narration: { url: string; seconds: number } | null;
}

/** Which sections the page shows: one the facts cannot fill is left out, not drawn empty. */
export interface EpisodeProgressSections {
  needsYou: boolean;
  rail: boolean;
  stories: boolean;
  frame: boolean;
  order: boolean;
  runtime: boolean;
  cost: boolean;
  cuts: boolean;
}

/** What a card on Making and Home adds (EpisodeSummaryView.progress). */
/**
 * What the episode's channel does to it, in plain words, with a link to the channel's page (null: nothing): paused or
 * archived (KI-366), or, while the episode runs, at L0 or with the Autopilot off so its stories wait for the owner at
 * every step (KI-365, in the words New video uses before Start).
 */
export interface EpisodeChannelNoteView {
  kind: 'PAUSED' | 'ARCHIVED' | 'L0' | 'AUTOPILOT_OFF';
  sentence: string;
  /** The channel's page, where it is resumed or its level set. */
  href: string;
  /** The link's words. */
  link: string;
}

export interface EpisodeProgressSummaryView {
  now: EpisodeNowView;
  /** The channel's note (KI-365, KI-366), or null. */
  channelNote: EpisodeChannelNoteView | null;
  needsYou: EpisodeNeedView[];
  stories: EpisodeStoryLineView[];
  /** "2 of 3 stories drawn" (null before the stories are picked). */
  storiesLine: string | null;
  /** A job of the episode is running, or queued (the page and the board refresh faster while one is). */
  activity: { running: boolean; queued: boolean };
}

/** The episode's page as a progress view (EpisodePageView.progress). */
export interface EpisodeProgressView extends EpisodeProgressSummaryView {
  stories: EpisodeStoryProgressView[];
  frame: EpisodeFrameProgressView | null;
  order: EpisodeOrderView | null;
  runtime: EpisodeRuntimeView | null;
  budget: EpisodeBudgetView;
  shows: EpisodeProgressSections;
}

/** The sections a page shows, from what its view holds (§4.1; the rail is replaced by a banner once it ended). */
export function sectionsOf(v: Pick<EpisodeProgressView, 'needsYou' | 'stories' | 'frame' | 'order' | 'runtime'>, o: { status: EpisodeStatus; cuts: number }): EpisodeProgressSections {
  const ended = ENDED.has(o.status);
  return {
    needsYou: v.needsYou.length > 0,
    rail: !ended,
    stories: v.stories.length > 0,
    frame: v.frame !== null && v.stories.length > 0 && o.status !== 'DENIED',
    order: (v.order?.parts.length ?? 0) > 0,
    runtime: v.runtime !== null,
    cost: true,
    cuts: o.cuts > 0,
  };
}
