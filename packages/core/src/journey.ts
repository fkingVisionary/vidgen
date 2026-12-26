import type { EpisodeStatus, JobType, ProjectStatus } from './enums.ts';
import type { EpisodeNamedStoryView, EpisodeOpenHoldView, EpisodeOwnerTopUps, EpisodePickView, EpisodeView } from './contracts/episode.ts';
import { holdKindOf } from './contracts/episode.ts';
import { quoted } from './episode-hold.ts';
import type { EpisodePublicationStatus, EpisodeWaitingView } from './episode-final.ts';
import type { EpisodeProgressSummaryView, EpisodeProgressView } from './episode-progress.ts';
import { statusIndex } from './pipeline.ts';
import { PROGRESS_GATE_OF_STATUS, STATUS_STEP, STEP_SEED_SEC, type ProductionProgress, type ProductionsBoardView, type ProductionStep, type WaitingCode } from './production-progress.ts';

/**
 * The journey (decision SW-028; scratch design "One video, start to finish", §1): one plain vocabulary for where a
 * video is, for an owner who reads it on a phone. Every video follows one path of six steps, Stories, Research,
 * Writing, Voice, Pictures and Finish, and then it is Out.
 *
 * - Each of the progress model's sixteen entries lands in exactly one of the seven stops (STEP_JOURNEY).
 * - Each stop has one state: done, now (the machine is on it), waiting for you, failed, waiting (held, its turn, a
 *   set time) or not yet.
 * - A film has one lane. An episode has one lane per story, plus its own steps (the pitch, the order, the cut).
 * - The "now" sentence is one line read in a second. It says only what the progress model knows: a time is said as
 *   "about" (from the measured or seeded durations the model already used), or not at all.
 *
 * Pure: a film's journey is read from its ProductionProgress; an episode's from the merged episode contracts and its
 * stories' rows. Every word is in JOURNEY_WORDS (one table: the dashboard never invents its own).
 */

// ── The steps ────────────────────────────────────────────────────────────────

/** The six steps every video follows. */
export const JOURNEY_STEPS = ['STORIES', 'RESEARCH', 'WRITING', 'VOICE', 'PICTURES', 'FINISH'] as const;
export type JourneyStep = (typeof JOURNEY_STEPS)[number];

/** The six steps and Out (where it goes out: the flag at the end of the rail). */
export const JOURNEY_STOPS = [...JOURNEY_STEPS, 'OUT'] as const;
export type JourneyStop = (typeof JOURNEY_STOPS)[number];

/** Where each of the sixteen entries of the progress model lands. */
export const STEP_JOURNEY: Readonly<Record<ProductionStep, JourneyStop>> = {
  DISCOVER: 'STORIES',
  GATE_1: 'STORIES',
  RESEARCH: 'RESEARCH',
  EVALUATE: 'RESEARCH',
  COMMISSION: 'RESEARCH',
  SCRIPT: 'WRITING',
  SCRIPT_QA: 'WRITING',
  NARRATE: 'VOICE',
  PLAN_VISUALS: 'PICTURES',
  GENERATE_VISUALS: 'PICTURES',
  EDIT: 'PICTURES',
  RENDER: 'PICTURES',
  INDEPENDENT_QA: 'FINISH',
  PACKAGE: 'FINISH',
  GATE_2: 'FINISH',
  PUBLISH: 'OUT',
};

/**
 * DONE; NOW: the machine is on it (working, in the queue, the Judge, the Autopilot); YOU: only the owner can move it;
 * FAILED: it failed or is stuck; WAITING: held on purpose, waiting its turn or a set time; TODO: not yet.
 */
export const JOURNEY_STATES = ['DONE', 'NOW', 'YOU', 'FAILED', 'WAITING', 'TODO'] as const;
export type JourneyState = (typeof JOURNEY_STATES)[number];

/** What the "now" sentence is about: a stop's state, or ENDED (archived, turned down, cancelled). */
export type JourneyTone = Exclude<JourneyState, 'TODO'> | 'ENDED';

// ── The shapes ───────────────────────────────────────────────────────────────

export interface JourneyStopView {
  stop: JourneyStop;
  state: JourneyState;
  /** Of the stop's own work, 0–100: what the current step's bar fills. 100 only when DONE. */
  percent: number;
  /** An episode's stories through this stop ("2 of 3"). Not produced for a film. */
  count?: { done: number; total: number };
}

/** One cell of a lane: a story (or the film) at one of the six steps. */
export interface JourneyCell {
  step: JourneyStep;
  state: JourneyState;
  percent: number;
}

export interface JourneyLane {
  /** The told order: 1, 2, 3 (a film's one lane is 1). */
  n: number;
  /** The story's (or the film's) project; null for a slot no story fills yet. */
  projectId: string | null;
  title: string;
  /** When and where a story is set ("1902", "301 AD"); null for a film. */
  era: string | null;
  /** Six cells, under the six steps (Out has none). */
  cells: JourneyCell[];
  /** The lane's own state, and its word ("done", "animating", "waits its turn", "waits for you", "failed"). */
  state: JourneyState;
  word: string;
}

export interface JourneyNow {
  tone: JourneyTone;
  /** What is happening, plainly: "Animating", "Writing 2 of 3 stories", "Waiting for you: approve the script". */
  text: string;
  /** Machine work left, as an estimate ("about 1 h 40 min left"); null when nothing honest can be said. */
  left: string | null;
  /** The one line: the text, then what is left ("Writing “Rome's prices” · about 10 min left"). */
  sentence: string;
  /** A second line for the video's page ("About 1 h 40 min left. Nothing needs you."), or null. */
  more: string | null;
  /** KI-993: the text is a service's trouble that holds up every story the episode waits for (sharedTrouble). */
  trouble?: true;
}

export interface Journey {
  kind: 'FILM' | 'EPISODE';
  /** The stop it stands at (Out once it goes out). */
  stop: JourneyStop;
  /** Seven: the six steps, then Out. */
  stops: JourneyStopView[];
  /** A film: one. An episode: one per story, in the told order (none before its stories are picked). */
  lanes: JourneyLane[];
  now: JourneyNow;
  /** The card's chip: "Working", "The Judge", "You", "Failed", "Stuck", "On hold", "Out". */
  badge: string;
  /** What it is: "film", "pilot · 3 stories", "episode · 4 stories". */
  what: string;
}

// ── The words (one table) ────────────────────────────────────────────────────

/**
 * Every word of the journey that reaches the owner. {braces} are filled by the journey: {doing}, {noun}, {Noun},
 * {thing}, {judging} by the step it stands at (the tables below), {reason} by the progress model's reason.
 */
export const JOURNEY_WORDS = {
  stops: { STORIES: 'Stories', RESEARCH: 'Research', WRITING: 'Writing', VOICE: 'Voice', PICTURES: 'Pictures', FINISH: 'Finish', OUT: 'Out' } satisfies Record<JourneyStop, string>,
  /** A state as a screen reader hears a step of the rail. */
  states: { DONE: 'done', NOW: 'in progress', YOU: 'waiting for you', FAILED: 'failed', WAITING: 'waiting', TODO: 'not yet' } satisfies Record<JourneyState, string>,
  /** What the machine is doing at each entry, as a sentence ("Animating"). */
  doing: {
    DISCOVER: 'Finding stories',
    GATE_1: 'Picking the stories',
    RESEARCH: 'Researching',
    EVALUATE: 'Checking the research',
    COMMISSION: 'Checking the research',
    SCRIPT: 'Writing the script',
    SCRIPT_QA: 'Checking the script',
    NARRATE: 'Recording the voice',
    PLAN_VISUALS: 'Planning the pictures',
    GENERATE_VISUALS: 'Drawing the cast',
    EDIT: 'Staging the scenes',
    RENDER: 'Animating',
    INDEPENDENT_QA: 'Checking the video',
    PACKAGE: 'Making the title and thumbnail',
    GATE_2: 'Getting it ready to watch',
    PUBLISH: 'Uploading',
  } satisfies Record<ProductionStep, string>,
  /** Finer than the entry where the job says more (the Writing step runs three jobs before the script). */
  doingJob: { STORY_MINING: 'Finding the story in the research', STORY_ARCHITECTURE: 'Planning the story', SCRIPT: 'Writing the script' } satisfies Partial<Record<JobType, string>>,
  /** The work of each entry, as a sentence names it ("start the research"). */
  noun: {
    DISCOVER: 'the stories',
    GATE_1: 'the stories',
    RESEARCH: 'the research',
    EVALUATE: 'the research check',
    COMMISSION: 'the research',
    SCRIPT: 'the script',
    SCRIPT_QA: 'the script check',
    NARRATE: 'the voice',
    PLAN_VISUALS: 'the storyboard',
    GENERATE_VISUALS: 'the animation',
    EDIT: 'the animation',
    RENDER: 'the animation',
    INDEPENDENT_QA: 'the final check',
    PACKAGE: 'the title and thumbnail',
    GATE_2: 'your approval',
    PUBLISH: 'the upload',
  } satisfies Record<ProductionStep, string>,
  /** What is decided at each entry ("approve the script"). */
  thing: {
    DISCOVER: 'the stories',
    GATE_1: 'the stories',
    RESEARCH: 'the research',
    EVALUATE: 'the research',
    COMMISSION: 'the research',
    SCRIPT: 'the story plan',
    SCRIPT_QA: 'the script',
    NARRATE: 'the voice',
    PLAN_VISUALS: 'the storyboard',
    GENERATE_VISUALS: 'the pictures',
    EDIT: 'the pictures',
    RENDER: 'the animation',
    INDEPENDENT_QA: 'the video',
    PACKAGE: 'the video',
    GATE_2: 'the video',
    PUBLISH: 'the upload',
  } satisfies Record<ProductionStep, string>,
  /** What the Judge does at each entry ("The Judge is reading the script"). */
  judging: {
    DISCOVER: 'looking at the stories',
    GATE_1: 'looking at the stories',
    RESEARCH: 'checking the research',
    EVALUATE: 'checking the research',
    COMMISSION: 'checking the research',
    SCRIPT: 'reading the story plan',
    SCRIPT_QA: 'reading the script',
    NARRATE: 'listening to the voice',
    PLAN_VISUALS: 'looking at the storyboard',
    GENERATE_VISUALS: 'looking at the pictures',
    EDIT: 'looking at the pictures',
    RENDER: 'watching the video',
    INDEPENDENT_QA: 'watching the video',
    PACKAGE: 'watching the video',
    GATE_2: 'watching the video',
    PUBLISH: 'watching the video',
  } satisfies Record<ProductionStep, string>,
  /** The "now" sentence of a film, by what the progress model says it waits on. */
  now: {
    PUBLISHED: 'Out: published',
    ARCHIVED: 'Archived',
    JOB_FAILED: '{Noun} failed',
    RENDER_FAILED: 'The animation failed',
    UPLOAD_FAILED: 'The upload failed',
    BUDGET_STOP: 'Waiting for you: it reached its spending cap',
    GATE_RESEARCH: 'Waiting for you: approve the research',
    GATE_STORY_SELECTION: 'Waiting for you: choose the stories to tell',
    GATE_STORY: 'Waiting for you: approve the story plan',
    GATE_SCRIPT: 'Waiting for you: approve the script',
    GATE_VOICE: 'Waiting for you: approve the voice',
    GATE_STORYBOARD: 'Waiting for you: approve the storyboard',
    GATE_VISUALS: 'Waiting for you: approve the pictures',
    GATE_2: 'Finished: ready to watch',
    GATE_2_UNPACKAGED: 'Finished: ready to watch',
    GATE_2_UNJUDGED: 'Finished: ready to watch',
    GATE_2_SENT_BACK: 'Finished, but the Judge has doubts: watch it',
    GATE_2_ESCALATED: 'Finished: the Judge asks you to watch it',
    START: 'Waiting for you: start {noun}',
    RESTART: 'Waiting for you: start {noun} again',
    AUTOPILOT_OFF_GATE: 'Waiting for you: approve {thing}',
    AUTOPILOT_OFF_START: 'Waiting for you: start {noun}',
    JUDGE_ESCALATED: 'Waiting for you: the Judge passed you {thing}',
    SEND_BACK_LIMIT: 'Waiting for you: decide on {thing}',
    JUDGE_UNAVAILABLE: 'Waiting for you: the Judge could not check {thing}',
    CONFIG: 'Waiting for you: fix the channel guide',
    DECISION_STUCK: 'Waiting for you: take a look',
    NOTHING_TO_JUDGE: 'Waiting for you: take a look',
    CANNOT_START: 'Waiting for you: {noun} could not start',
    CANNOT_APPROVE: 'Waiting for you: take a look at {thing}',
    CANNOT_SEND_BACK: 'Waiting for you: take a look at {thing}',
    PRONUNCIATION: 'Waiting for you: check how to say some names',
    NARRATION_BLOCKED: 'Waiting for you: the voice cannot start',
    NO_NARRATION: 'Waiting for you: voice the whole script',
    RENDER_BLOCKED: 'Waiting for you: the animation cannot start',
    HELD: 'Waiting for you: it is on hold',
    ESCALATED: 'Waiting for you: take a look',
    CHANNEL_PAUSED: 'On hold: {reason}',
    RUNNING: '{doing}',
    SLOW: '{doing}, slower than usual',
    WORKER_SILENT: '{doing}; it went quiet and is retried on its own',
    UPLOADING: 'Uploading',
    QUEUED_NEXT: '{Noun} starts next',
    QUEUED_BEHIND_ONE: '{Noun} starts after 1 other job',
    QUEUED_BEHIND: '{Noun} starts after {ahead} other jobs',
    RETRY: 'Trying {noun} again',
    UPLOAD_QUEUED: 'Approved: waiting to upload',
    JUDGING: 'The Judge is {judging}',
    STARTING: 'Starting {noun}',
    REDOING: "Redoing {noun} with the Judge's fixes",
    EPISODE_HOLD: 'Waiting for the other stories',
    GOES_PUBLIC: 'Uploaded: it goes public at the set time',
    // KI-937: true of every wait, as the film card's own words are (PROGRESS_WORDS.reasons.UPLOAD_WAITING): an upload
    // also waits after an interrupted fetch, or with the video up and only its thumbnail left.
    UPLOAD_WAITING: 'Publishing is not finished: tried again by itself',
    IDLE: 'Stuck: nothing is moving',
    NO_WORKER: 'Stuck: nothing is taking work',
    WORKER_GONE: 'Stuck: {noun} stopped and did not restart',
    UPLOAD_STUCK: 'Stuck: the upload is not moving',
  } satisfies Record<WaitingCode, string>,
  /** "(try 2 of 3)", after a retry's sentence. */
  attempt: ' (try {attempt} of {max})',
  /** The page's second line. */
  more: {
    nothingNeedsYou: 'Nothing needs you.',
    leftNothingNeedsYou: '{Left}. Nothing needs you.',
    slow: 'It is taking longer than usual. Nothing needs you.',
    afterYou: '{Left} of work after that.',
    failed: 'Nothing moves until it is tried again.',
    stuck: 'Nothing moves until it is nudged.',
    paused: 'It carries on when the channel is active again.',
    held: 'Nothing moves until you answer.',
    /** L0-FRAME: a hold with nothing to answer here; the owner's step on the presenter's page lifts it. */
    heldFrame: 'It goes on by itself once you have done it on the presenter’s page.',
    goesOn: '{Stories} {goes} on.',
  },
  /** "about 1 h 40 min left". */
  left: { about: 'about {span} left', underAMinute: 'under a minute left' },
  /** The card's chip. */
  badge: { WORKING: 'Working', JUDGE: 'The Judge', YOU: 'You', FAILED: 'Failed', STUCK: 'Stuck', ON_HOLD: 'On hold', WAITING: 'Waiting', SCHEDULED: 'Scheduled', OUT: 'Out', ENDED: 'Ended', ARCHIVED: 'Archived' },
  /** A lane's word while the machine works on it, by the entry it stands at. */
  laneDoing: {
    DISCOVER: 'being picked',
    GATE_1: 'being picked',
    RESEARCH: 'researching',
    EVALUATE: 'research check',
    COMMISSION: 'research check',
    SCRIPT: 'being written',
    SCRIPT_QA: 'script check',
    NARRATE: 'being voiced',
    PLAN_VISUALS: 'storyboarding',
    GENERATE_VISUALS: 'animating',
    EDIT: 'animating',
    RENDER: 'animating',
    INDEPENDENT_QA: 'final check',
    PACKAGE: 'finishing',
    GATE_2: 'finishing',
    PUBLISH: 'going out',
  } satisfies Record<ProductionStep, string>,
  lane: { DONE: 'done', YOU: 'waits for you', FAILED: 'failed', STUCK: 'stuck', TURN: 'waits its turn', HELD: 'on hold', TODO: 'not started', EMPTY: 'Story {n}' },
  what: { film: 'film', pilot: 'pilot · {stories}', episode: 'episode · {stories}' },
  /** An episode's own sentences, by its status (the stories' steps are said by their lanes). */
  episode: {
    PITCHING: 'Finding stories',
    PITCHED: 'Waiting for you: approve the stories',
    DENIED: 'Not made: you turned the stories down',
    ORDERING: 'Putting the stories in order',
    ASSEMBLING: 'Putting the video together',
    QA: 'The Judge is watching the video',
    AWAITING_APPROVAL: 'Finished: ready to watch',
    APPROVED: 'Approved: going out',
    /** APPROVED, the upload done, before the Director marks the episode published (KI-519). */
    OUT: 'Out on YouTube, {privacy}',
    PUBLISHED: 'Out: published',
    REJECTED: 'Not going out: you turned it down',
    CANCELLED: 'Cancelled',
    HELD: 'Waiting for you: it is on hold',
    /** "Make one story first" (PILOT-SAFE-1, SW-040): its two stops. */
    HELD_FIRST_SCRIPT: 'Waiting for you: read the script of {story}',
    HELD_FIRST_WATCH: 'Waiting for you: watch {story}',
    /** {story} while the story at that stop has no title yet: the first one, or one made after it (KI-1008). */
    FIRST: 'the first story',
    LATER: 'story {n}',
    /** L0-FRAME (KI-640): the presenter's lines wait for the owner's step on the frame's own page. */
    HELD_FRAME: 'Waiting for you: the presenter’s lines',
    NEXT: 'Getting the next step ready',
    /** A job no worker has taken yet. */
    QUEUED: 'Waiting to start',
    /** Nothing is moving for the step (no job, no fresh change): it waits, and nothing claims it is being done. */
    NOT_RUNNING: 'Waiting: the next step is not running yet',
    /** PITCHED, while a story the owner named is looked for again: nothing to pick yet. */
    LOOKING: 'Looking again for a story you named',
    /** PITCHED, while the owner's ask for more stories is answered. */
    MORE: 'Finding more stories',
  },
  /** The second line under QUEUED. */
  queuedMore: 'Nothing has picked it up yet.',
  /** What the stories at one step are doing ("Writing “Rome's prices”", "Writing 2 of 3 stories"). */
  storiesDoing: { STORIES: 'Picking', RESEARCH: 'Researching', WRITING: 'Writing', VOICE: 'Voicing', PICTURES: 'Animating', FINISH: 'Finishing', OUT: 'Sending out' } satisfies Record<JourneyStop, string>,
  storiesYou: '{Stories} {waits} for you',
  storiesFailed: '{Stories} failed',
} as const;

const fill = (template: string, vars: Readonly<Record<string, string | number>>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ''));
const upper = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** "1 h 40 min", "45 min", "3 h", "2 days": a span as the journey says it, rounded so it never reads as exact. */
export function journeySpan(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  if (min < 15) return `${min} min`;
  if (min < 60) {
    const m = Math.round(min / 5) * 5;
    return m >= 60 ? '1 h' : `${m} min`;
  }
  if (min < 10 * 60) {
    const tens = Math.round(min / 10) * 10;
    const h = Math.floor(tens / 60);
    const m = tens % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const hours = Math.round(min / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** "about 1 h 40 min left", "under a minute left"; null without an estimate. */
export function aboutLeft(left: Pick<NonNullable<ProductionProgress['timing']['left']>, 'midSec'> | null | undefined): string | null {
  if (!left || !(left.midSec > 0)) return null;
  if (left.midSec < 45) return JOURNEY_WORDS.left.underAMinute;
  return fill(JOURNEY_WORDS.left.about, { span: journeySpan(left.midSec) });
}

/** "1 and 2", "1, 2 and 4". */
const list = (ns: readonly number[]): string => (ns.length <= 1 ? ns.join('') : `${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`);

/**
 * The stories a sentence is about, in its words: "story 2 of 3", "stories 1 and 2 of 3", "all 3 stories", "the
 * story" (an episode of one). `of` leaves the total off ("story 2").
 */
export function storiesWords(ns: readonly number[], total: number, of = true): string {
  if (total === 1 && ns.length === 1) return 'the story';
  if (ns.length === total && total > 1) return `all ${total} stories`;
  const which = ns.length === 1 ? `story ${ns[0]}` : `stories ${list(ns)}`;
  return of ? `${which} of ${total}` : which;
}

/**
 * KI-993: the same, for a sentence the owner reads. One story is said by its title, as its own line says it: "story 2"
 * named nothing the owner knows it by, and its number changes with the running order. More than one is a count ("2 of
 * 4 stories": two or three titles do not fit a phone's line, and the lanes under it say which). A story with no title
 * keeps its number.
 */
export function storiesNamed(
  ns: readonly number[],
  total: number,
  titleOf: (n: number) => string | null | undefined,
): string {
  if ((total === 1 && ns.length === 1) || (ns.length === total && total > 1)) return storiesWords(ns, total);
  if (ns.length > 1) return `${ns.length} of ${total} stories`;
  const title = titleOf(ns[0] ?? 0)?.trim();
  return title ? quoted(title) : storiesWords(ns, total, false);
}

/** "“Rome's prices” waits", "2 of 3 stories wait": the verb agrees with the stories. */
const agrees = (ns: readonly number[], singular: string, plural: string): string => (ns.length === 1 ? singular : plural);

// ── A film ───────────────────────────────────────────────────────────────────

/** The tone of a film's "now", from who the progress model says has it. */
export function filmTone(p: Pick<ProductionProgress, 'finished' | 'waitingOn'>): JourneyTone {
  const w = p.waitingOn;
  if (p.finished || w.code === 'PUBLISHED') return 'DONE';
  if (w.code === 'ARCHIVED') return 'ENDED';
  switch (w.who) {
    case 'WORKER':
    case 'QUEUE':
    case 'JUDGE':
    case 'AUTOPILOT':
      return 'NOW';
    case 'FAILURE':
    case 'STALLED':
      return 'FAILED';
    case 'EPISODE':
    case 'SCHEDULE':
      return 'WAITING';
    case 'NOBODY':
      return 'DONE';
    default:
      return w.code === 'CHANNEL_PAUSED' ? 'WAITING' : 'YOU';
  }
}

/** A stop's share of its work done, weighed by each entry's machine work at the seeds. */
function stopPercent(p: Pick<ProductionProgress, 'steps'>, stop: JourneyStop, state: JourneyState): number {
  if (state === 'DONE') return 100;
  let w = 0;
  let got = 0;
  for (const s of p.steps) {
    if (STEP_JOURNEY[s.step] !== stop) continue;
    const weight = STEP_SEED_SEC[s.step];
    w += weight;
    got += weight * (s.status === 'DONE' ? 100 : s.percent);
  }
  return w > 0 ? Math.min(99, Math.floor(got / w)) : 0;
}

/** The film's now: its sentence from the progress model's own facts, with "about" for the time or nothing. */
function filmNow(p: ProductionProgress, tone: JourneyTone): JourneyNow {
  const w = p.waitingOn;
  const step = p.step;
  const job = p.activity?.jobType ?? null;
  const doing = (job && (JOURNEY_WORDS.doingJob as Partial<Record<JobType, string>>)[job]) || JOURNEY_WORDS.doing[step];
  const noun = JOURNEY_WORDS.noun[step];
  // The number of jobs ahead is in the reason ("Queued behind 3 jobs"): the one fact the sentence borrows from it.
  const ahead = w.code === 'QUEUED_BEHIND' ? (/\d+/.exec(w.reason)?.[0] ?? '') : '';
  let text = fill(JOURNEY_WORDS.now[w.code], { doing, noun, Noun: upper(noun), thing: JOURNEY_WORDS.thing[step], judging: JOURNEY_WORDS.judging[step], reason: w.reason, ahead });
  if (w.code === 'RETRY' && p.activity?.attempt && p.activity.maxAttempts) text += fill(JOURNEY_WORDS.attempt, { attempt: p.activity.attempt, max: p.activity.maxAttempts });
  // Time is said only while the machine works, and never for a job already slower than usual (no estimate holds then).
  const slow = p.timing.slow || w.code === 'SLOW';
  const left = tone === 'NOW' && !slow ? aboutLeft(p.timing.left) : null;
  const after = tone === 'YOU' && w.who === 'OWNER' ? aboutLeft(p.timing.left) : null;
  let more: string | null = null;
  if (tone === 'NOW') more = slow ? JOURNEY_WORDS.more.slow : left ? fill(JOURNEY_WORDS.more.leftNothingNeedsYou, { Left: upper(left) }) : JOURNEY_WORDS.more.nothingNeedsYou;
  else if (tone === 'YOU' && after && p.timing.left && p.timing.left.midSec >= 600) more = fill(JOURNEY_WORDS.more.afterYou, { Left: upper(after.replace(/ left$/, '')) });
  else if (tone === 'FAILED') more = w.who === 'STALLED' ? JOURNEY_WORDS.more.stuck : JOURNEY_WORDS.more.failed;
  else if (tone === 'WAITING' && w.code === 'CHANNEL_PAUSED') more = JOURNEY_WORDS.more.paused;
  return { tone, text, left, sentence: left ? `${text} · ${left}` : text, more };
}

function filmBadge(p: Pick<ProductionProgress, 'waitingOn'>, tone: JourneyTone): string {
  const b = JOURNEY_WORDS.badge;
  switch (tone) {
    case 'NOW':
      return p.waitingOn.who === 'JUDGE' ? b.JUDGE : b.WORKING;
    case 'YOU':
      return b.YOU;
    case 'FAILED':
      return p.waitingOn.who === 'STALLED' ? b.STUCK : b.FAILED;
    case 'WAITING':
      return p.waitingOn.code === 'CHANNEL_PAUSED' ? b.ON_HOLD : p.waitingOn.who === 'SCHEDULE' ? b.SCHEDULED : b.WAITING;
    case 'DONE':
      return b.OUT;
    case 'ENDED':
      return b.ARCHIVED;
  }
}

/** A lane's word: what its current cell says. */
function laneWord(state: JourneyState, step: ProductionStep | null, opts: { stuck?: boolean; held?: boolean } = {}): string {
  const l = JOURNEY_WORDS.lane;
  switch (state) {
    case 'DONE':
      return l.DONE;
    case 'NOW':
      return step ? JOURNEY_WORDS.laneDoing[step] : l.TODO;
    case 'YOU':
      return l.YOU;
    case 'FAILED':
      return opts.stuck ? l.STUCK : l.FAILED;
    case 'WAITING':
      return opts.held ? l.HELD : l.TURN;
    case 'TODO':
      return l.TODO;
  }
}

/** A film's journey: its seven stops, its one lane and its "now", read from its progress. */
export function deriveJourney(p: ProductionProgress): Journey {
  const tone = filmTone(p);
  const at = STEP_JOURNEY[p.step];
  const current: JourneyState = tone === 'ENDED' ? 'WAITING' : tone;
  const stops: JourneyStopView[] = JOURNEY_STOPS.map((stop) => {
    const own = p.steps.filter((s) => STEP_JOURNEY[s.step] === stop);
    const state: JourneyState = tone === 'DONE' ? 'DONE' : stop === at ? current : own.length > 0 && own.every((s) => s.status === 'DONE') ? 'DONE' : 'TODO';
    return { stop, state, percent: stopPercent(p, stop, state) };
  });
  const cells: JourneyCell[] = stops.filter((s): s is JourneyStopView & { stop: JourneyStep } => s.stop !== 'OUT').map((s) => ({ step: s.stop, state: s.state, percent: s.percent }));
  const open = cells.find((c) => c.state !== 'DONE');
  const laneState = open?.state ?? 'DONE';
  const lane: JourneyLane = {
    n: 1,
    projectId: p.id,
    title: p.title,
    era: null,
    cells,
    state: laneState,
    word: laneWord(laneState, open && open.step === at ? p.step : null, { stuck: p.waitingOn.who === 'STALLED', held: p.waitingOn.code === 'CHANNEL_PAUSED' || tone === 'ENDED' }),
  };
  return { kind: 'FILM', stop: at, stops, lanes: [lane], now: filmNow(p, tone), badge: filmBadge(p, tone), what: JOURNEY_WORDS.what.film };
}

// ── An episode ───────────────────────────────────────────────────────────────

/** One story of an episode as the journey reads it: its project's row and whether anything of it is moving. */
export interface EpisodeJourneyStory {
  /** The story's project (kind EPISODE_STORY). */
  projectId: string;
  status: ProjectStatus;
  failedFromStatus?: ProjectStatus | null;
  /** A job of the story is running (V3: a queued one is `queued`, not work). */
  working?: boolean;
  /** A job of the story waits to run: a failed story with one is being tried again, not failed. */
  queued?: boolean;
  /** Something about the story waits for the owner (a decision only they can make). */
  waitsForYou?: boolean;
  /**
   * KI-993: its queued job waits for a service that is down (null or absent: none does): what the story's own line says
   * of it (serviceAwayWords), and when it is tried again (ms).
   */
  away?: { words: string; at: number } | null;
}

/** What is actually moving on an episode, as its read model finds it (V3). */
export interface EpisodeActivity {
  /** A job of the episode (its frame or one of its stories) is running. */
  running: boolean;
  /** A job of it is queued and no worker has taken it yet. */
  queued: boolean;
  /** Its status changed, or its hold was answered, so lately that the Director's next look may still be starting its step. */
  fresh: boolean;
  /** PITCHED: what is still being found before the stories can be picked (null: nothing). */
  finding?: 'LOOKING' | 'MORE' | null;
  /** APPROVED: the upload is out, in the owner's words (episodeOutSentence), until the Director marks it published (KI-519). */
  out?: string | null;
  /** APPROVED: its newest upload, until it is out (KI-976; null: none yet). */
  upload?: EpisodeUploadView | null;
}

/** KI-976: an approved episode's newest upload, in the words its own page says it in (the publication's sentence and why). */
export interface EpisodeUploadView {
  status: EpisodePublicationStatus;
  sentence: string;
  /** Why it failed or waits, and what to do about it (null: nothing more to say). */
  detail: string | null;
  /** Since when it stands so. */
  at: string;
}

/** The tone of an approved episode's upload that is not out yet (KI-976). */
const UPLOAD_TONE: Readonly<Record<Exclude<EpisodePublicationStatus, 'PUBLISHED'>, JourneyTone>> = {
  SCHEDULED: 'WAITING',
  UPLOADING: 'NOW',
  WAITING: 'WAITING',
  FAILED: 'FAILED',
};

/**
 * KI-519: an APPROVED episode's upload once the platform has it (its newest publication PUBLISHED), for the minute
 * before the Director's next look marks the episode published: "Out on YouTube, private", or, for one scheduled to go
 * public later, that it goes public at the set time. Null: not out yet (the journey says the step as it stands).
 */
export function episodeOutSentence(p: { status: string; privacy: string; publishAt: Date | null } | null | undefined, now: Date): string | null {
  if (!p || p.status !== 'PUBLISHED') return null;
  if (p.publishAt && p.publishAt.getTime() > now.getTime()) return JOURNEY_WORDS.now.GOES_PUBLIC;
  const privacy = p.privacy === 'public' || p.privacy === 'unlisted' ? p.privacy : 'private';
  return fill(JOURNEY_WORDS.episode.OUT, { privacy });
}

/** What an episode's journey reads: the merged episode contracts, and each story's own row. */
export interface EpisodeJourneyInput {
  /** `firstStory`: the story made on its own now (its title is said at its two stops; the others wait for it). */
  episode: Pick<EpisodeView, 'status' | 'storiesTarget' | 'pilot' | 'hold' | 'candidates' | 'segments'> &
    Partial<Pick<EpisodeView, 'firstStory'>>;
  stories: readonly EpisodeJourneyStory[];
  /** Machine work left as the progress model estimates it; absent or null: nothing is said about time. */
  left?: ProductionProgress['timing']['left'];
  /**
   * What is actually moving (absent: the status alone is read). With it, the journey says the episode is being worked
   * on only for a running job, a step just reached (the Director's next look), or a story at a gate the Judge decides:
   * a job no worker has taken is "waiting to start", and a step nothing is doing waits, whatever its status is called.
   */
  activity?: EpisodeActivity;
}

/** Where an episode's own status stands among the stops. */
export const EPISODE_STATUS_STOP: Readonly<Record<EpisodeStatus, JourneyStop>> = {
  PITCHING: 'STORIES',
  PITCHED: 'STORIES',
  DENIED: 'STORIES',
  COMMISSIONING: 'RESEARCH',
  SCRIPTING: 'WRITING',
  ORDERING: 'WRITING',
  NARRATING: 'VOICE',
  PRODUCING: 'PICTURES',
  ASSEMBLING: 'FINISH',
  QA: 'FINISH',
  AWAITING_APPROVAL: 'FINISH',
  APPROVED: 'OUT',
  PUBLISHED: 'OUT',
  REJECTED: 'FINISH',
  CANCELLED: 'STORIES',
};

const ENDED_EPISODE: ReadonlySet<EpisodeStatus> = new Set(['DENIED', 'REJECTED', 'CANCELLED']);
/** The statuses whose step is said by the stories' lanes. */
const LANE_STATUSES: ReadonlySet<EpisodeStatus> = new Set(['COMMISSIONING', 'SCRIPTING', 'NARRATING', 'PRODUCING']);
const STEP_INDEX = (s: JourneyStop) => JOURNEY_STOPS.indexOf(s);

interface StoryLane extends JourneyLane {
  /** The entry the story stands at (its lane's word), or null. */
  at: ProductionStep | null;
}

/** One story's six cells. */
function storyLane(n: number, c: EpisodeJourneyInput['episode']['candidates'][number] | null, story: EpisodeJourneyStory | null, input: EpisodeJourneyInput, finish: JourneyState): StoryLane {
  const cells: JourneyCell[] = JOURNEY_STEPS.map((step) => ({ step, state: 'TODO', percent: 0 }));
  const set = (upTo: JourneyStep, state: JourneyState) => {
    const i = JOURNEY_STEPS.indexOf(upTo);
    for (const [j, cell] of cells.entries()) {
      if (j < i) Object.assign(cell, { state: 'DONE', percent: 100 });
      else if (j === i) Object.assign(cell, { state, percent: state === 'DONE' ? 100 : 0 });
    }
  };
  let at: ProductionStep | null = null;
  if (!c) {
    // A slot no story fills yet.
  } else if (!story) {
    set('RESEARCH', c.status === 'RESEARCHING' ? 'NOW' : 'TODO');
    at = c.status === 'RESEARCHING' ? 'RESEARCH' : null;
  } else {
    const failed = story.status === 'FAILED';
    const eff: ProjectStatus = failed ? (story.failedFromStatus && story.failedFromStatus !== 'FAILED' ? story.failedFromStatus : 'RESEARCHING') : story.status;
    at = STATUS_STEP[eff as Exclude<ProjectStatus, 'FAILED'>];
    if (!failed && statusIndex(eff) >= statusIndex('STORYBOARD_APPROVED')) {
      // A story's pictures are its segment of the running order: rendered, failed, being rendered, or waiting its turn.
      const segs = input.episode.segments.filter((s) => s.role === 'STORY' && s.status !== 'SUPERSEDED' && (s.storyProjectId === story.projectId || (c && s.candidateId === c.id)));
      const pictures: JourneyState = segs.some((s) => s.status === 'FAILED') ? 'FAILED' : segs.length > 0 && segs.every((s) => s.status === 'RENDERED') ? 'DONE' : story.working ? 'NOW' : 'WAITING';
      at = 'RENDER';
      set('PICTURES', pictures);
      if (pictures === 'DONE') set('FINISH', finish);
    } else {
      const stop = STEP_JOURNEY[at] as JourneyStep;
      const gate = PROGRESS_GATE_OF_STATUS[eff] !== undefined;
      // The Director moves an episode's stories: a story at a gate is the Judge's, at a milestone it waits its turn.
      // A failed story tried again (its job queued or running) is not said to have failed.
      const retried = failed && (story.working === true || story.queued === true);
      const state: JourneyState = failed && !retried ? 'FAILED' : story.waitsForYou ? 'YOU' : story.working ? 'NOW' : retried || story.away ? 'WAITING' : gate ? 'NOW' : 'WAITING';
      set(stop, state);
    }
  }
  const open = cells.find((x) => x.state !== 'DONE' && x.step !== 'FINISH') ?? null;
  const state: JourneyState = open ? open.state : 'DONE';
  const title = c ? c.title : fill(JOURNEY_WORDS.lane.EMPTY, { n });
  return { n, projectId: story?.projectId ?? c?.projectId ?? null, title, era: c?.era ? c.era : null, cells, state, word: laneWord(state, at), at };
}

/**
 * KI-993: the one trouble that holds up every story the episode waits for, in the words those stories' own lines say
 * it in, or null. Every one must be held up by it: a story that is being worked on, waits for the owner or has failed
 * is what the episode waits for then, and two different troubles have no one sentence. The stories' next tries may be
 * minutes apart: the soonest is said.
 */
export function sharedTrouble(
  awaited: readonly (Pick<EpisodeJourneyStory, 'away' | 'working'> | null)[],
): string | null {
  const away = awaited.flatMap((s) => (s?.away && !s.working ? [s.away] : []));
  if (away.length === 0 || away.length < awaited.length) return null;
  // What is wrong is the words' first sentence; the rest says when it is tried again.
  const wrong = (words: string) => words.split('. ')[0];
  if (new Set(away.map((a) => wrong(a.words))).size > 1) return null;
  return away.reduce((soonest, a) => (a.at < soonest.at ? a : soonest)).words;
}

/**
 * An episode's journey: its own steps (the pitch, the order, the cut, out), one lane per story in the told order, and
 * its "now". Runs on the merged episode contracts and the stories' rows: no Director is needed to read it.
 */
export function deriveEpisodeJourney(input: EpisodeJourneyInput): Journey {
  const e = input.episode;
  const total = Math.max(1, e.storiesTarget);
  const ended = ENDED_EPISODE.has(e.status);
  const held = e.hold !== null && !ended && e.status !== 'PUBLISHED';

  // The lanes: the stories holding a slot (accepted, or in research for one), in the running order once there is
  // one and by rank before it, then any slot no story fills yet. Nothing before the stories are picked.
  const storyOf = new Map(input.stories.map((s) => [s.projectId, s]));
  const position = new Map<string, number>();
  for (const s of e.segments) if (s.role === 'STORY' && s.status !== 'SUPERSEDED') position.set(s.candidateId ?? s.storyProjectId ?? '', s.position);
  const pos = (c: (typeof e.candidates)[number]) => position.get(c.id) ?? (c.projectId ? position.get(c.projectId) : undefined) ?? Number.POSITIVE_INFINITY;
  const picked = e.candidates
    .filter((c) => c.status === 'ACCEPTED' || c.status === 'RESEARCHING')
    .sort((a, b) => (a.status === 'ACCEPTED' ? 0 : 1) - (b.status === 'ACCEPTED' ? 0 : 1) || a.rank - b.rank)
    .slice(0, total)
    .sort((a, b) => pos(a) - pos(b) || a.rank - b.rank);
  const finishState: JourneyState = e.status === 'APPROVED' || e.status === 'PUBLISHED' ? 'DONE' : e.status === 'AWAITING_APPROVAL' ? 'YOU' : e.status === 'ASSEMBLING' || e.status === 'QA' ? (held ? 'YOU' : 'NOW') : 'TODO';
  const lanesStarted = STEP_INDEX(EPISODE_STATUS_STOP[e.status]) >= STEP_INDEX('RESEARCH') || (e.status === 'CANCELLED' && picked.length > 0);
  const lanes: StoryLane[] = lanesStarted
    ? Array.from({ length: total }, (_, i) => {
        const c = picked[i] ?? null;
        return storyLane(i + 1, c, c?.projectId ? (storyOf.get(c.projectId) ?? null) : null, input, finishState);
      })
    : [];

  // Where the episode stands: by its status, and for a cancelled one, the first step not every story is through.
  let at = EPISODE_STATUS_STOP[e.status];
  if (e.status === 'CANCELLED' && lanes.length) at = JOURNEY_STEPS.find((step) => lanes.some((l) => l.cells.find((x) => x.step === step)!.state !== 'DONE')) ?? 'FINISH';
  const ai = STEP_INDEX(at);
  const cellAt = (l: JourneyLane, stop: JourneyStop) => l.cells.find((x) => x.step === stop) ?? null;
  const numbers = (state: JourneyState) => lanes.filter((l) => cellAt(l, at)?.state === state).map((l) => l.n);
  // A slot no story fills has no title of its own: it keeps its number.
  const named = (ns: readonly number[]) => storiesNamed(ns, total, (n) => (picked[n - 1] ? lanes[n - 1]?.title : null));

  // The now.
  const w = JOURNEY_WORDS;
  const act = input.activity;
  /** The step's sentence while something does it; else waiting to start (a queued job), or waiting with nothing running. */
  const moving = (a: EpisodeActivity | undefined, doing: string): [JourneyTone, string] =>
    !a || a.running || (a.fresh && !a.queued) ? ['NOW', doing] : a.queued ? ['WAITING', w.episode.QUEUED] : ['WAITING', w.episode.NOT_RUNNING];
  let tone: JourneyTone;
  let text: string;
  let more: string | null = null;
  let trouble = false;
  if (ended) {
    tone = 'ENDED';
    text = w.episode[e.status as 'DENIED' | 'REJECTED' | 'CANCELLED'];
  } else if (held) {
    tone = 'YOU';
    const kind = holdKindOf(e.hold!.reason);
    const first = kind === 'first-script' ? w.episode.HELD_FIRST_SCRIPT : kind === 'first-watch' ? w.episode.HELD_FIRST_WATCH : null;
    const { title, n = 1 } = e.firstStory ?? {};
    const story = title ? quoted(title) : n > 1 ? fill(w.episode.LATER, { n }) : w.episode.FIRST;
    text = first ? fill(first, { story }) : kind === 'frame' ? w.episode.HELD_FRAME : w.episode.HELD;
    more = kind === 'frame' ? w.more.heldFrame : w.more.held;
  } else if (LANE_STATUSES.has(e.status)) {
    const working = numbers('NOW');
    const you = numbers('YOU');
    const failed = numbers('FAILED');
    const goesOn = (ns: number[]) => (ns.length ? fill(w.more.goesOn, { Stories: upper(named(ns)), goes: agrees(ns, 'goes', 'go') }) : null);
    // KI-993: the stories the episode waits for, all held up by one service: that is where it is. They are the ones not
    // through this step; with "Make one story first" it is that story alone, whatever its step, until the rest start.
    const first = e.firstStory && e.firstStory.stage !== 'REST' ? e.firstStory.projectId : null;
    const awaited = first ? [first] : lanes.filter((l) => cellAt(l, at)?.state !== 'DONE').map((l) => l.projectId);
    const down = sharedTrouble(awaited.map((id) => (id ? (storyOf.get(id) ?? null) : null)));
    if (you.length) {
      tone = 'YOU';
      text = fill(w.storiesYou, { Stories: upper(named(you)), waits: agrees(you, 'waits', 'wait') });
      more = goesOn(working);
    } else if (failed.length) {
      tone = 'FAILED';
      text = fill(w.storiesFailed, { Stories: upper(named(failed)) });
      more = goesOn(working) ?? w.more.failed;
    } else if (down) {
      [tone, text, trouble] = ['WAITING', down, true];
    } else if (working.length) {
      tone = 'NOW';
      text = `${w.storiesDoing[at]} ${named(working)}`;
    } else {
      [tone, text] = moving(act, w.episode.NEXT);
    }
  } else {
    const own = e.status as Exclude<EpisodeStatus, 'DENIED' | 'REJECTED' | 'CANCELLED' | 'COMMISSIONING' | 'SCRIPTING' | 'NARRATING' | 'PRODUCING'>;
    if (own === 'PITCHED' && act?.finding) {
      // Finding more, or looking again: said as being done only while its job runs (a queued one waits to start).
      [tone, text] = moving(act, w.episode[act.finding]);
    } else if (own === 'PITCHED' || own === 'AWAITING_APPROVAL' || own === 'PUBLISHED') {
      tone = own === 'PUBLISHED' ? 'DONE' : 'YOU';
      text = w.episode[own];
    } else if (own === 'APPROVED' && act?.out) {
      // KI-519: uploaded, and the Director has not looked yet: said as out, not as a step being got ready.
      tone = 'DONE';
      text = act.out;
    } else if (own === 'APPROVED' && act?.upload && act.upload.status !== 'PUBLISHED') {
      // KI-976: the upload says where it is: it was called "the next step is not running yet", also once it had failed.
      tone = UPLOAD_TONE[act.upload.status];
      // The page's own sentence calls an upload that has not begun "uploading" too: here it still waits.
      text = act.upload.status === 'SCHEDULED' ? w.now.UPLOAD_QUEUED : act.upload.sentence;
      more = act.upload.detail;
    } else {
      // The episode's own step: said as being done only while something is doing it.
      [tone, text] = act && !act.running && !act.queued && act.fresh && own !== 'PITCHING' ? ['NOW', w.episode.NEXT] : moving(act, w.episode[own]);
    }
  }
  const left = tone === 'NOW' ? aboutLeft(input.left) : null;
  if (tone === 'NOW') more = left ? fill(w.more.leftNothingNeedsYou, { Left: upper(left) }) : w.more.nothingNeedsYou;
  else if (tone === 'WAITING' && text === w.episode.QUEUED) more = w.queuedMore;
  const sentence = left ? `${text} · ${left}` : text;
  const now: JourneyNow = { tone, text, left, sentence, more, ...(trouble ? { trouble: true as const } : {}) };

  // The stops.
  const current: JourneyState = tone === 'ENDED' ? 'WAITING' : tone;
  const stops: JourneyStopView[] = JOURNEY_STOPS.map((stop, i) => {
    const laneStop = stop !== 'STORIES' && stop !== 'FINISH' && stop !== 'OUT' && lanes.length > 0;
    const doneLanes = laneStop ? lanes.filter((l) => cellAt(l, stop)?.state === 'DONE').length : 0;
    let state: JourneyState;
    if (e.status === 'PUBLISHED') state = 'DONE';
    else if (ended) state = i < ai ? 'DONE' : i === ai && e.status !== 'CANCELLED' ? current : 'TODO';
    else state = i < ai ? 'DONE' : i === ai ? current : 'TODO';
    const percent = state === 'DONE' ? 100 : laneStop ? Math.min(99, Math.floor((100 * doneLanes) / lanes.length)) : 0;
    return { stop, state, percent, ...(laneStop ? { count: { done: doneLanes, total: lanes.length } } : {}) };
  });

  const b = w.badge;
  const badge = tone === 'NOW' ? (e.status === 'QA' ? b.JUDGE : b.WORKING) : tone === 'YOU' ? b.YOU : tone === 'FAILED' ? b.FAILED : tone === 'DONE' ? b.OUT : tone === 'WAITING' ? b.WAITING : b.ENDED;
  const stories = `${total} ${total === 1 ? 'story' : 'stories'}`;
  return {
    kind: 'EPISODE',
    stop: at,
    stops,
    lanes: lanes.map(({ at: _at, ...lane }) => lane),
    now,
    badge,
    what: fill(e.pilot ? w.what.pilot : w.what.episode, { stories }),
  };
}

// ── What the routes carry ────────────────────────────────────────────────────

/**
 * A production as GET /api/productions and GET /api/projects/:id/progress carry it: the progress model's answer, its
 * journey, and its newest frame (the most recent picture of it the media route serves, as /api/media/<id>, or null).
 */
export type ProductionWithJourney = ProductionProgress & { journey: Journey; frameUrl: string | null };

/** GET /api/productions: the board, each item with its journey and its newest frame. */
export type ProductionsJourneyBoardView = Omit<ProductionsBoardView, 'items'> & { items: ProductionWithJourney[] };

/** An episode's spend against its cap, in the shape the film cards' spend reads (capSource 'episode'). */
export type EpisodeCost = ProductionProgress['cost'];

/**
 * One episode as GET /api/episodes lists it (Making's and Home's cards): its title (the theme, else the owner's topic,
 * else "A new episode"), its journey, its newest frame, its spend against its cap, and its open hold's sentence.
 */
export interface EpisodeSummaryView {
  id: string;
  channel: { id: string; slug: string; name: string };
  status: EpisodeStatus;
  title: string;
  theme: string | null;
  topic: string | null;
  storiesTarget: number;
  pilot: boolean;
  /** Not closed (closed: denied, published, rejected, cancelled). */
  open: boolean;
  hold: { sentence: string; at: string | null } | null;
  /** KI-976: APPROVED: its newest upload, until the episode is marked published (absent: none). */
  upload?: EpisodeUploadView;
  /** What the Director waits for, in plain words, while no hold is open (V5; null: none kept for its status). */
  waiting: EpisodeWaitingView | null;
  journey: Journey;
  /** The newest picture of the episode (its frame or a story), as /api/media/<id>, or null. */
  frameUrl: string | null;
  cost: EpisodeCost;
  /** The episode's page: /episodes/<id>. */
  href: string;
  /** Since its status last changed. */
  since: string;
  createdAt: string;
  updatedAt: string;
  /** Made by mock providers (a job of its frame ran on a mock). */
  mock: boolean;
  /** V4: the now sentence, what needs the owner, each story's line and whether a job is moving (episode-progress.ts). */
  progress: EpisodeProgressSummaryView;
}

/**
 * GET /api/episodes/:id: the episode (EpisodeView), and what the New video sheet's second step and the episode's page
 * show: the owner's request (topic, brief, the stories named as asked, and each with its state and sentence once the
 * pitch has looked for them), the stories to pick (pinned first, in
 * the owner's order, then by rank), the open hold with its choices, the journey, the spend and the newest frame.
 */
export interface EpisodePageView extends EpisodeView {
  topic: string | null;
  brief: string | null;
  /** The stories the owner named, one line each, as asked (from the start, before the pitch has looked for them). */
  asked: string[];
  /** How many stories the owner asked the studio to suggest (the pitch's `suggest`), or null when not asked. */
  suggest: number | null;
  /**
   * The owner's asks for more stories ("Suggest more", PITCH-1's ownerTopUps): the one being answered (while it is,
   * Start and Suggest more wait), the asks used and left, and how the newest one ended. Null: none read (not PITCHED).
   */
  topUps: EpisodeOwnerTopUps | null;
  /** The channel's status: a paused or archived channel starts nothing new, so Start waits. */
  channelStatus: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  /** Each named story's state once the pitch has looked for them (empty before). */
  named: EpisodeNamedStoryView[];
  picks: EpisodePickView[];
  openHold: EpisodeOpenHoldView | null;
  /** What the Director waits for, in plain words, while no hold is open (V5; null: none kept for its status). */
  waiting: EpisodeWaitingView | null;
  journey: Journey;
  cost: EpisodeCost;
  frameUrl: string | null;
  since: string;
  mock: boolean;
  /** V4: the page as a progress view (episode-progress.ts): now, needs you, the lanes, the order, runtime and cost. */
  progress: EpisodeProgressView;
  /**
   * Gate 1's "Make one story first" (PILOT-SAFE-1, SW-040): on by default while the channel has no episode that reached
   * Gate 2 yet, off once one has.
   */
  oneStoryFirstDefault: boolean;
}
