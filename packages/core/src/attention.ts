import type { ApprovalDecision, ApprovalGate, JobType, ProjectStatus } from './enums.ts';
import { GATE_LABELS, JOB_TYPE_LABELS, STATUS_LABELS } from './labels.ts';
import type { EpisodeNeedView, EpisodeProgressSummaryView, StoryOwnerStep } from './episode-progress.ts';
import type { EpisodeSummaryView } from './journey.ts';
import {
  classifyEscalation,
  type EscalationKind,
  type ProgressActionKey,
  type SnapshotAction,
  type WaitingCode,
} from './production-progress.ts';
import { ATTENTION_GROUPS, type ActivityActor, type ActivityKind, type AttentionCard, type AttentionGroup, type AttentionKind } from './contracts/studio.ts';
import type { ChannelStatus } from './contracts/channel.ts';
import { JUDGE_GATE_LABELS, type JudgeGate, type JudgeVerdict } from './contracts/judge.ts';

/**
 * The "Needs you" queue and the activity feed (dashboard S5): which card a production's answer makes, how urgent each
 * card is, the queue's one order, and every word the two pages show. A production's card is read from the progress
 * model (deriveProgress, needsOwner): this file adds no second reading of a film, only the card's kind and frame.
 */

// ── A production's card kind, from the progress model's waiting code ─────────────────────────────────────────────

/**
 * The card a production waiting on the owner makes, by the progress model's code. Null: the code never waits on the
 * owner (`needsOwner` is false for it), so it makes no card. One code that does is mapped to a kind of its own or to
 * ESCALATION; BUDGET_STOP is told apart by the escalation's key (attentionKindOf).
 */
export const ATTENTION_KIND_OF_CODE: Readonly<Record<WaitingCode, AttentionKind | null>> = {
  PUBLISHED: null,
  ARCHIVED: null,
  JOB_FAILED: 'JOB_FAILED',
  RENDER_FAILED: 'RENDER_FAILED',
  UPLOAD_FAILED: 'UPLOAD_FAILED',
  BUDGET_STOP: 'BUDGET_STOP',
  GATE_RESEARCH: 'STAGE_GATE',
  GATE_STORY_SELECTION: 'STAGE_GATE',
  GATE_STORY: 'STAGE_GATE',
  GATE_SCRIPT: 'STAGE_GATE',
  GATE_VOICE: 'STAGE_GATE',
  GATE_STORYBOARD: 'STAGE_GATE',
  GATE_VISUALS: 'STAGE_GATE',
  GATE_2: 'GATE_2_FILM',
  GATE_2_UNPACKAGED: 'GATE_2_FILM',
  GATE_2_UNJUDGED: 'GATE_2_FILM',
  GATE_2_SENT_BACK: 'GATE_2_FILM',
  GATE_2_ESCALATED: 'GATE_2_FILM',
  START: 'NEXT_STEP',
  RESTART: 'NEXT_STEP',
  AUTOPILOT_OFF_GATE: 'STAGE_GATE',
  AUTOPILOT_OFF_START: 'NEXT_STEP',
  JUDGE_ESCALATED: 'JUDGE_ESCALATED',
  SEND_BACK_LIMIT: 'SEND_BACK_LIMIT',
  JUDGE_UNAVAILABLE: 'JUDGE_UNAVAILABLE',
  CONFIG: 'CONFIG',
  DECISION_STUCK: 'STUCK',
  NOTHING_TO_JUDGE: 'ESCALATION',
  CANNOT_START: 'CANNOT_START',
  CANNOT_APPROVE: 'ESCALATION',
  CANNOT_SEND_BACK: 'ESCALATION',
  PRONUNCIATION: 'ESCALATION',
  NARRATION_BLOCKED: 'ESCALATION',
  NO_NARRATION: 'NEXT_STEP',
  RENDER_BLOCKED: 'ESCALATION',
  HELD: 'ESCALATION',
  ESCALATED: 'ESCALATION',
  CHANNEL_PAUSED: null,
  RUNNING: null,
  SLOW: null,
  WORKER_SILENT: null,
  UPLOADING: null,
  QUEUED_NEXT: null,
  QUEUED_BEHIND_ONE: null,
  QUEUED_BEHIND: null,
  RETRY: null,
  UPLOAD_QUEUED: null,
  JUDGING: null,
  STARTING: null,
  REDOING: null,
  EPISODE_HOLD: null,
  GOES_PUBLIC: null,
  UPLOAD_WAITING: null,
  IDLE: 'STALLED',
  NO_WORKER: 'STALLED',
  WORKER_GONE: 'STALLED',
  UPLOAD_STUCK: 'STALLED',
};

/**
 * Which cap a budget escalation names, by its key: core's classification reads both prefixes as `budget`, and the
 * key says which cap. An escalation with no key (the Judge's pass or send-back the budget then refused, or the Judge's
 * own cost risk) cannot be told: it stays BUDGET_STOP (KNOWN_ISSUES KI-220).
 */
const BUDGET_KEYS: readonly (readonly [string, AttentionKind])[] = [
  ['budget:', 'COST_OVERRUN'],
  ['render-cap:', 'RENDER_CAP'],
];

/**
 * The card kind of a production waiting on the owner: by its waiting code, and for a budget stop by the escalation
 * the progress model read it from (the snapshot's last action). Null: the code makes no card.
 */
export function attentionKindOf(code: WaitingCode, escalation: Pick<SnapshotAction, 'code' | 'key' | 'judgementId' | 'message'> | null = null): AttentionKind | null {
  const kind = ATTENTION_KIND_OF_CODE[code];
  if (kind !== 'BUDGET_STOP' || !escalation?.key || classifyEscalation(escalation) !== 'budget') return kind;
  return BUDGET_KEYS.find(([prefix]) => escalation.key!.startsWith(prefix))?.[1] ?? kind;
}

// ── KI-976: a card for what waits inside an episode ───────────────────────────────────────────────────────────────

/** The card an escalation open on an episode's story (or the presenter's lines) makes: the one a film's escalation makes. */
const CARD_OF_ESCALATION: Readonly<Record<EscalationKind, AttentionKind>> = {
  budget: 'BUDGET_STOP',
  config: 'CONFIG',
  'judge-unavailable': 'JUDGE_UNAVAILABLE',
  'judge-escalated': 'JUDGE_ESCALATED',
  'rounds-exhausted': 'SEND_BACK_LIMIT',
  stuck: 'STUCK',
  'job-failed': 'JOB_FAILED',
  'nothing-to-judge': 'ESCALATION',
  'cannot-start': 'CANNOT_START',
  'cannot-approve': 'ESCALATION',
  'cannot-send-back': 'ESCALATION',
  pronunciation: 'ESCALATION',
  'narration-blocked': 'ESCALATION',
  'no-narration': 'NEXT_STEP',
  'render-failed': 'RENDER_FAILED',
  'render-blocked': 'ESCALATION',
  hold: 'ESCALATION',
  other: 'ESCALATION',
};

/**
 * KI-976: the card an item of an episode's "Needs you" makes: names to check; a story's step only its owner takes (a
 * gate they approve, a step they start, one that failed and they try again); an escalation open on a story or on the
 * presenter's lines.
 */
export function episodeNeedCard(n: { names: true } | { step: StoryOwnerStep } | { escalation: EscalationKind }): AttentionKind {
  if ('names' in n) return 'EPISODE_PRONUNCIATION';
  if ('escalation' in n) return CARD_OF_ESCALATION[n.escalation];
  if (n.step.kind === 'APPROVE') return 'STAGE_GATE';
  if (n.step.kind === 'RETRY') return n.step.job === 'ANIMATION_RENDER' ? 'RENDER_FAILED' : 'JOB_FAILED';
  return 'NEXT_STEP';
}

/** An item of an episode's "Needs you" that is a card on Home. */
export type EpisodeWait = EpisodeNeedView & { projectId: string; card: AttentionKind };

/** An open episode as Home's queue and the Operations page read it (the same reading as its own page: loadEpisodeSummaries). */
export type OpenEpisode = Pick<
  EpisodeSummaryView,
  'id' | 'channel' | 'status' | 'title' | 'hold' | 'href' | 'since' | 'mock' | 'progress' | 'upload'
>;

/**
 * KI-976: the open episodes as they were read, or, when the reading failed, each by its name alone (`unread`), so that
 * Home says that it could not be read and links to it, and never that nothing waits.
 */
export interface OpenEpisodes {
  read: readonly OpenEpisode[];
  unread: readonly Pick<OpenEpisode, 'id' | 'title' | 'href' | 'channel'>[];
}

/**
 * KI-976: what of an episode's "Needs you" becomes a card on Home and an alert on the Operations page: every item that
 * names its card (needsYouOf). The episode's own gate and hold name none: they have their cards. None while its channel
 * is paused or archived: the episode goes on when the channel does, which its page says first, as for a film.
 */
export function episodeWaitsOf(e: { progress: Pick<EpisodeProgressSummaryView, 'needsYou' | 'channelNote'> }): EpisodeWait[] {
  const kind = e.progress.channelNote?.kind;
  if (kind === 'PAUSED' || kind === 'ARCHIVED') return [];
  return e.progress.needsYou.filter((n): n is EpisodeWait => n.card !== undefined && n.projectId !== undefined);
}

// ── Urgency and the queue's one order ────────────────────────────────────────────────────────────────────────────

/** Failures first, then what is stopped (a cap, the configuration, a step that would not start), then what was passed to the owner, then the decisions. */
export const ATTENTION_GROUP_OF: Readonly<Record<AttentionKind, AttentionGroup>> = {
  JOB_FAILED: 'FAILED',
  RENDER_FAILED: 'FAILED',
  UPLOAD_FAILED: 'FAILED',
  STALLED: 'FAILED',
  CHANNEL_ERROR: 'FAILED',
  EPISODE_UNREAD: 'FAILED',
  COST_OVERRUN: 'STOPPED',
  RENDER_CAP: 'STOPPED',
  BUDGET_STOP: 'STOPPED',
  CONFIG: 'STOPPED',
  CANNOT_START: 'STOPPED',
  STUCK: 'STOPPED',
  JUDGE_ESCALATED: 'ESCALATED',
  SEND_BACK_LIMIT: 'ESCALATED',
  JUDGE_UNAVAILABLE: 'ESCALATED',
  ESCALATION: 'ESCALATED',
  EPISODE_PRONUNCIATION: 'ESCALATED',
  EPISODE_HOLD: 'ESCALATED',
  STAGE_GATE: 'DECISION',
  NEXT_STEP: 'DECISION',
  GATE_2_FILM: 'DECISION',
  GATE_1_IDEA: 'DECISION',
  COSTUMES_WAITING: 'DECISION',
  GATE_1_EPISODE: 'DECISION',
  GATE_2_EPISODE: 'DECISION',
};

const at = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

/**
 * THE QUEUE'S ORDER, stated once: the most urgent group first (ATTENTION_GROUPS: failed, stopped, passed to you,
 * decisions), and inside a group what has waited longest first; equal times by the card's id, so the order never
 * flickers between two refreshes. The server sorts with it and the web keeps the server's order.
 */
export function compareAttention(a: Pick<AttentionCard, 'group' | 'since' | 'id'>, b: Pick<AttentionCard, 'group' | 'since' | 'id'>): number {
  const g = ATTENTION_GROUPS.indexOf(a.group) - ATTENTION_GROUPS.indexOf(b.group);
  if (g !== 0) return g;
  return at(a.since) - at(b.since) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Where on a project page each decision is made: the anchors the stage pages already carry (the web's making-plan
 * links the board's buttons to the same ones; a test keeps the two equal).
 */
export const PROGRESS_ACTION_ANCHORS: Readonly<Partial<Record<ProgressActionKey, string>>> = {
  REVIEW_VOICE: 'narration-gate',
  REVIEW_STORYBOARD: 'decision',
  RENDER_AGAIN: 'render',
  NUDGE: 'judge',
};

/** Where on Home an idea and a video wait to be decided (the ids of their places in the lists below the queue). */
export const HOME_ANCHORS = {
  idea: (id: string) => `idea-${id}`,
  video: (projectId: string) => `video-${projectId}`,
} as const;

// ── The words ────────────────────────────────────────────────────────────────────────────────────────────────────

/** {words} in braces are filled in (fillWords). */
export function fillWords(template: string, vars: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ''));
}

/**
 * Every word of the "Needs you" queue that is not the progress model's own (a production card's sentence is
 * PROGRESS_WORDS.reasons, its button PROGRESS_WORDS.actions). Plain and short, written for a phone.
 */
export const ATTENTION_WORDS = {
  title: 'Needs you',
  /** What waits, in a few words: the card's label. */
  kinds: {
    GATE_1_IDEA: 'A new idea',
    GATE_2_FILM: 'A finished video',
    STAGE_GATE: 'Your call',
    NEXT_STEP: 'Next step',
    JUDGE_ESCALATED: 'Passed to you by the Judge',
    SEND_BACK_LIMIT: 'Send-back limit reached',
    COST_OVERRUN: 'Over its budget',
    RENDER_CAP: 'Render above its cap',
    BUDGET_STOP: 'Stopped at a budget cap',
    JUDGE_UNAVAILABLE: 'The Judge could not answer',
    CONFIG: 'Configuration problem',
    STUCK: 'Stuck after a decision',
    CANNOT_START: 'Could not start',
    ESCALATION: 'Escalated to you',
    JOB_FAILED: 'A step failed',
    RENDER_FAILED: 'The render failed',
    UPLOAD_FAILED: 'Not published',
    STALLED: 'Stalled',
    CHANNEL_ERROR: 'Publishing account error',
    COSTUMES_WAITING: 'Costumes waiting for your OK',
    GATE_1_EPISODE: 'A new episode: pick its stories',
    EPISODE_PRONUNCIATION: 'Names to pronounce',
    EPISODE_HOLD: 'An episode on hold',
    GATE_2_EPISODE: 'A finished episode: watch it',
    EPISODE_UNREAD: 'Could not be read',
  } satisfies Record<AttentionKind, string>,
  /** The queue's headings, most urgent first. */
  groups: {
    FAILED: 'Failed',
    STOPPED: 'Stopped',
    ESCALATED: 'Passed to you',
    DECISION: 'Your decisions',
  } satisfies Record<AttentionGroup, string>,
  /** The sentence of a card that is not a production's (a production's is the progress model's reason). */
  sentences: {
    GATE_1_IDEA: 'Approve it to start its research, or deny it',
    CHANNEL_ERROR: 'Its publishing account must be connected again. Nothing of it can be uploaded until then',
    /** COSTUME-2: the channel's topic costumes waiting on its Brand page; thumbnails may wear them meanwhile. */
    COSTUMES_WAITING: 'Approve or remove them on the Brand page. Thumbnails may wear them until you do',
    /** A pitched episode waiting for Gate 1 (V3): its stories are picked on its page. */
    GATE_1_EPISODE: 'Your stories are ready to pick',
    /** A finished episode waiting for Gate 2 (V5): it is watched, and approved or not, on its page. */
    GATE_2_EPISODE: 'Your episode is ready to watch',
    /** KI-976: the episodes' reading failed: said openly, with the way to the episode's own page. */
    EPISODE_UNREAD: 'What waits for you on this episode could not be read just now. Open it to see.',
  },
  /**
   * The two stops of an episode made one story first (PILOT-SAFE-1, SW-040): an EPISODE_HOLD card says which. The
   * first one has no number (KI-993): it need not stand first in the video, and the card's sentence names it.
   */
  firstStory: {
    readLabel: 'Waiting for you: read the first story’s script',
    /** {story}: the first story, or its number once stories are made one at a time after it (KI-1008). */
    watchLabel: 'Waiting for you: watch {story}',
    first: 'the first story',
    later: 'story {n}',
    read: 'Read the script',
    watch: 'Watch the story',
  },
  /** Buttons that are not the progress model's. */
  actions: {
    DECIDE_IDEA: 'Decide',
    /** A failed upload's card opens the video on Home, where it is approved again (or not): it approves nothing itself. */
    OPEN_VIDEO: 'Open the video',
    /** The costumes' card (COSTUME-2) opens the channel's Brand page at its costumes. */
    SEE_COSTUMES: 'See the costumes',
    /** An episode's card (V3) opens the episode's page. */
    PICK_STORIES: 'Pick the stories',
    OPEN_EPISODE: 'Open the episode',
    /** KI-976: the way back from a story's own pages. */
    BACK_TO_EPISODE: 'Back to the episode',
    /** A finished episode's card (V5) opens Watch and approve. */
    WATCH_EPISODE: 'Watch and approve',
  },
  /** What a call may spend, beside its button. */
  price: 'May spend about {usd} (an estimate)',
  /** A film made by mock providers: what a real run would cost, so the figure is not read as this film's spend. */
  priceMock: 'Mock film: a real run would cost about {usd}',
  /** Retry from a card: asked once, with what it may spend and what the video has spent; or not offered past the cap. */
  retry: {
    confirm: 'Retry: {step}. It may spend about {usd}, an estimate from {basis}.',
    confirmMock: 'Retry: {step}. This film ran on mock providers; a real run would cost about {usd}, an estimate from {basis}.',
    spent: 'This video has spent {spent} of its {cap} cap.',
    spentNoCap: 'This video has spent {spent}.',
    basis: {
      USUAL: "this step's usual cost",
      LAST_RUN: "this film's last run of it",
      CEILING: "this film's research ceiling",
    } satisfies Record<RetryBasis, string>,
    yes: 'Retry now',
    no: 'Cancel',
    /** The route refused a second retry: one is queued or running already. */
    running: 'It is being retried already; the card goes once its run starts.',
    over: 'Not retried from here: this video has spent {spent}, over its {cap} cap. Open it to decide.',
    wouldPass: 'Not retried from here: about {usd} more would take this video past its {cap} cap ({spent} spent). Open it to decide.',
  },
  /** Since when a card has waited ({span}: "3 h", "2 d 4 h"). */
  since: 'for {span}',
  /**
   * The empty queue, in one plain sentence with what the machine is doing. KI-976: said only when every open episode was
   * read and its own page lists nothing for the owner; else each such episode, as its page says it.
   */
  empty: 'Nothing needs you.',
  emptyEpisode: '“{title}”: {sentence}',
  running: {
    none: 'Nothing is running.',
    one: '1 production is running.',
    many: '{n} productions are running.',
  },
  /** A retry that was refused (the server says why, in a sentence without ids). */
  callFailed: 'That did not work: {reason}',
  /** What a screen reader hears for a card's button: the action and what it is about ("Open: The Bank of Amsterdam"). */
  actionFor: '{action}: {title}',
  /** The queue could not be read this time; the lists below it still could. */
  unavailable: 'The queue could not be read just now. It is read again within half a minute; the lists below are up to date.',
  /** The two lists below the queue, and why they are there: a decision is made in them (each note shown when a card opens it). */
  ideasTitle: 'Ideas waiting',
  ideasNote: 'Each “A new idea” card above opens its idea here, where it is approved or denied.',
  videosTitle: 'Videos to watch',
  videosNote: 'Each “A finished video” card above opens its video here, where it is watched and approved for publishing.',
  /** What a screen reader hears after "Home" for the badge (the number itself is shown). */
  badge: { one: '1 thing needs you', many: '{n} things need you' },
  activityLink: 'Activity',
  activityHint: 'What the studio did, newest first',
} as const;

/** Where a retry's estimate comes from: the step's usual cost, this film's last run of it (it cost more), or the research ceiling it ran with (lower). */
export const RETRY_BASES = ['USUAL', 'LAST_RUN', 'CEILING'] as const;
export type RetryBasis = (typeof RETRY_BASES)[number];

/** "$4.50". */
export const moneyWords = (usd: number) => `$${(Math.round(usd * 100) / 100).toFixed(2)}`;

/**
 * A failure's reason in one plain sentence: its first line, without the provider's raw body (a parenthesised or bare
 * JSON object or list, as an API error carries it) and without the code's own name for the error (a job's error is
 * stored as "NonRetryableError: <sentence>"), capitalised, cut at `max`. Null when nothing is left.
 * "the sign-in no longer works ({"error":"invalid_grant"}): reconnect the channel" → "The sign-in no longer works: reconnect the channel".
 */
export function plainError(text: string | null | undefined, max = 200): string | null {
  let line = (text ?? '').split('\n')[0]!.replace(/^(?:[A-Z][A-Za-z]*)?Error: /, '');
  line = line.replace(/\s*\([^()]*[{}[\]][^()]*\)/g, '').replace(/\s*[{[].*[}\]]/g, '');
  line = line.replace(/\s+/g, ' ').replace(/\s+([:;,.])/g, '$1').trim().replace(/[:;,]$/, '').trim();
  if (!line) return null;
  // A sentence starts with a capital; a code ("invalid_grant") is left as it is.
  if (/^[a-z][a-z'-]*(?=[\s:,.]|$)/.test(line)) line = line.charAt(0).toUpperCase() + line.slice(1);
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export interface RetryCost {
  /** The step, in words ("Research"). */
  step: string;
  /** The estimate of the run. */
  usd: number;
  basis: RetryBasis;
  /** What the video has spent, and its cap (null: none can be read). */
  spentUsd: number;
  capUsd: number | null;
  /** The film ran on mock providers. */
  mock: boolean;
}

/** The question a card asks before it retries: what, what it may spend and from where, and what the video has spent of its cap. */
export function retryConfirmWords(r: RetryCost): string {
  const vars = { step: r.step, usd: moneyWords(r.usd), basis: ATTENTION_WORDS.retry.basis[r.basis], spent: moneyWords(r.spentUsd), cap: r.capUsd === null ? '' : moneyWords(r.capUsd) };
  const what = fillWords(r.mock ? ATTENTION_WORDS.retry.confirmMock : ATTENTION_WORDS.retry.confirm, vars);
  return `${what} ${fillWords(r.capUsd === null ? ATTENTION_WORDS.retry.spentNoCap : ATTENTION_WORDS.retry.spent, vars)}`;
}

/**
 * Why a card links to the film instead of retrying: the video is over its cap already, or the run would take it past
 * the cap. Null: the retry stays within the cap (or no cap can be read, which the confirmation says).
 */
export function retryHeldWords(r: Pick<RetryCost, 'usd' | 'spentUsd' | 'capUsd'> & { over: boolean }): string | null {
  if (r.capUsd === null) return null;
  const vars = { usd: moneyWords(r.usd), spent: moneyWords(r.spentUsd), cap: moneyWords(r.capUsd) };
  if (r.over || r.spentUsd >= r.capUsd) return fillWords(ATTENTION_WORDS.retry.over, vars);
  if (r.spentUsd + r.usd > r.capUsd) return fillWords(ATTENTION_WORDS.retry.wouldPass, vars);
  return null;
}

/** The empty queue's second sentence: how many productions the machine is working on now. */
export function runningWords(n: number): string {
  if (n <= 0) return ATTENTION_WORDS.running.none;
  if (n === 1) return ATTENTION_WORDS.running.one;
  return fillWords(ATTENTION_WORDS.running.many, { n });
}

// ── The activity feed's words ────────────────────────────────────────────────────────────────────────────────────

const DECISION_WORDS: Readonly<Record<ApprovalDecision, string>> = { APPROVED: 'Approved', REJECTED: 'Rejected', FLAGGED: 'Flagged' };
const VERDICT_WORDS: Readonly<Record<JudgeVerdict, string>> = { PASS: 'passed', SEND_BACK: 'sent back', ESCALATE: 'passed to you', REJECT: 'rejected' };
const CHANNEL_STATUS_WORDS: Readonly<Record<ChannelStatus, string>> = { ACTIVE: 'Resumed the channel', PAUSED: 'Paused the channel', ARCHIVED: 'Archived the channel' };

export const ACTIVITY_WORDS = {
  title: 'Activity',
  intro: 'What the studio did, newest first. Read from what is stored: changes made outside a film (settings, levels, connections) are not here yet.',
  kinds: {
    APPROVAL: 'Approvals',
    AUTOPILOT: 'Autopilot',
    JUDGEMENT: 'The Judge',
    JOB_FAILED: 'Failures',
    JOB_DONE: 'Finished steps',
    PUBLICATION: 'Publishing',
    STATUS: 'Status changes',
    IDEAS: 'Ideas',
    CHANNEL: 'Channels',
  } satisfies Record<ActivityKind, string>,
  who: {
    OWNER: 'You',
    JUDGE: 'The Judge',
    AUTOPILOT: 'The Autopilot',
    SCHEDULER: 'The scheduler',
    SYSTEM: 'The studio',
  } satisfies Record<ActivityActor, string>,
  lines: {
    status: 'Moved from {from} to {to}',
    approval: '{decision}: {gate}',
    judgement: 'Judged {thing}: {verdict}',
    judgementScore: '{score}/10',
    judgementAdvice: 'advice only',
    jobFailed: '{job} failed',
    jobDone: '{job} finished',
    archived: 'Archived the film',
    unarchived: 'Brought the film back',
    published: 'Approved for publishing',
    uploaded: 'Uploaded',
    uploadFailed: 'The upload failed',
    ideasAsked: 'Asked for {n} ideas',
    ideasPitched: 'Pitched {pitched} ideas ({rejected} rejected by the channel guide, {duplicates} repeats)',
    ideasFailed: 'The ideas batch failed',
    ideaApproved: 'Approved the idea "{title}"',
    ideaDenied: 'Denied the idea "{title}"',
    ideaRejected: 'The channel guide rejected the idea "{title}"',
    ideaExpired: 'The idea "{title}" expired',
  },
  noChannel: 'No channel',
  channelLabel: 'Channel',
  allChannels: 'All channels',
  empty: 'Nothing has happened yet.',
  older: 'Show older',
  loading: 'Loading…',
  failed: 'Could not load the activity: {reason}',
  back: '← More',
  /** The link from a channel's page to its slice of the feed. */
  channelLink: "This channel's activity",
} as const;

/** "Moved from Script review to Script approved". */
export const statusChangeWords = (from: ProjectStatus, to: ProjectStatus) => fillWords(ACTIVITY_WORDS.lines.status, { from: STATUS_LABELS[from] ?? from, to: STATUS_LABELS[to] ?? to });
/** "Approved: Script". */
export const approvalWords = (gate: ApprovalGate, decision: ApprovalDecision) => fillWords(ACTIVITY_WORDS.lines.approval, { decision: DECISION_WORDS[decision] ?? decision, gate: GATE_LABELS[gate] ?? gate });
/** "Script failed" (the error goes on the line's detail, as plainError writes it). */
export const jobFailedWords = (type: JobType) => fillWords(ACTIVITY_WORDS.lines.jobFailed, { job: JOB_TYPE_LABELS[type] ?? type });
export const jobDoneWords = (type: JobType) => fillWords(ACTIVITY_WORDS.lines.jobDone, { job: JOB_TYPE_LABELS[type] ?? type });
export const verdictWords = (verdict: JudgeVerdict) => VERDICT_WORDS[verdict] ?? verdict;
/** "Judged the script: passed to you (5.4/10)", with "advice only" when the Judge only advised. */
export function judgementWords(gate: JudgeGate, verdict: JudgeVerdict, score: number | null = null, advisory = false): string {
  const said = fillWords(ACTIVITY_WORDS.lines.judgement, { thing: JUDGE_GATE_LABELS[gate] ?? gate, verdict: verdictWords(verdict) });
  const notes = [score === null ? null : fillWords(ACTIVITY_WORDS.lines.judgementScore, { score: Math.round(score * 10) / 10 }), advisory ? ACTIVITY_WORDS.lines.judgementAdvice : null].filter((n) => n !== null);
  return notes.length > 0 ? `${said} (${notes.join(', ')})` : said;
}
export const channelStatusWords = (to: ChannelStatus) => CHANNEL_STATUS_WORDS[to] ?? to;

/**
 * Who did it, from the actor a row records: the Judge and the Autopilot by their names, the ideas scheduler, the
 * pipeline itself ("system", the commissioning's own rejection) as the studio, and anyone else (a signed-in user, the
 * dashboard) as the owner.
 */
export function activityActorOf(actor: string | null | undefined): ActivityActor {
  switch ((actor ?? '').trim().toLowerCase()) {
    case 'judge':
      return 'JUDGE';
    case 'autopilot':
      return 'AUTOPILOT';
    case 'scheduler':
      return 'SCHEDULER';
    case '':
    case 'system':
    case 'commissioning':
    case 'worker':
      return 'SYSTEM';
    default:
      return 'OWNER';
  }
}
