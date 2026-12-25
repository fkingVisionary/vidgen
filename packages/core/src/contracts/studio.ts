import { z } from 'zod';
import { PROGRESS_ACTIONS, type ProductionKind, type WaitingCode } from '../production-progress.ts';
import type { ChannelStatus } from './channel.ts';

/**
 * Studio contracts (STUDIO_PLAN §2–§3, §6): the Ideas agent's pitches, the
 * person's decision at Gate 1, and the approvals inbox (ideas waiting, and
 * finished videos waiting to be watched at Gate 2).
 */

export const IDEA_STATUSES = ['PITCHED', 'APPROVED', 'DENIED', 'STARTED', 'EXPIRED', 'REJECTED'] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

/** What the Ideas agent scores, 0–10, and how much each counts. */
export const IDEA_SCORE_WEIGHTS = { interest: 0.35, evidence: 0.25, fit: 0.25, novelty: 0.15 } as const;
export const IdeaScores = z.object({
  /** Would the channel's audience click and stay (hook, curiosity, stakes)? */
  interest: z.number().min(0).max(10),
  /** Is the history well enough documented to tell honestly at this length? */
  evidence: z.number().min(0).max(10),
  /** Does it fit the channel's niche, style and format? */
  fit: z.number().min(0).max(10),
  /** Is it fresh against the channel's own videos and the obvious takes on it? */
  novelty: z.number().min(0).max(10),
});
export type IdeaScores = z.infer<typeof IdeaScores>;

/**
 * The commissioning band of an idea, when its channel sets a bar (strongAt, reviewAt) or a hard failure applies:
 * STRONG and REVIEW wait for the person (best first); REJECT is kept with its reason, never waiting.
 */
export const IDEA_BANDS = ['STRONG', 'REVIEW', 'REJECT'] as const;
export type IdeaBand = (typeof IDEA_BANDS)[number];

export function ideaScore(s: IdeaScores): number {
  const w = IDEA_SCORE_WEIGHTS;
  return Math.round((s.interest * w.interest + s.evidence * w.evidence + s.fit * w.fit + s.novelty * w.novelty) * 100) / 100;
}

export const IDEA_RISKS = ['SENSITIVE_TOPIC', 'THIN_SOURCES', 'REAL_PEOPLE', 'CONTESTED_HISTORY', 'OVERDONE'] as const;
export type IdeaRiskKind = (typeof IDEA_RISKS)[number];
export const IdeaRisk = z.object({ kind: z.enum(IDEA_RISKS), detail: z.string().trim().min(1).max(400) });
export type IdeaRisk = z.infer<typeof IdeaRisk>;

export const GenerateIdeasInput = z.object({ count: z.number().int().min(1).max(10).default(5) }).strict();
export type GenerateIdeasInput = z.input<typeof GenerateIdeasInput>;

export const IdeaDecisionInput = z
  .object({
    decision: z.enum(['APPROVE', 'DENY']),
    /** Why: a denial's reason is a lesson the Ideas agent reads on its next batch. */
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();
export type IdeaDecisionInput = z.infer<typeof IdeaDecisionInput>;

export interface IdeaView {
  id: string;
  /** Its channel, with the channel's status: a paused channel's idea can be denied but not approved, an archived channel's is only read. */
  channel: { id: string; slug: string; name: string; status: ChannelStatus };
  batchId: string | null;
  status: IdeaStatus;
  title: string;
  hook: string;
  premise: string;
  angle: string;
  whyNow: string | null;
  thumbnail: string | null;
  evidenceNotes: string;
  risks: IdeaRisk[];
  /** One score per commissioning criterion of its channel (History & Economics: interest, evidence, fit, novelty). */
  scores: Record<string, number>;
  score: number;
  /** Its commissioning band (null: the channel sets no bar and no hard failure applies; a person decides). */
  band: IdeaBand | null;
  /** The channel's hard failures flagged for it (any one rejects it). */
  hardFailures: string[];
  /** The channel guide version whose commissioning scored and banded it (null: pitched before it was kept). */
  guideVersion: number | null;
  targetMinutesMin: number;
  targetMinutesMax: number;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  projectId: string | null;
  createdAt: string;
}

export interface IdeaBatchView {
  id: string;
  channelId: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  requested: number;
  pitched: number;
  duplicates: number;
  /** Ideas the channel's commissioning rejected (kept with their reasons). */
  rejected?: number;
  requestedBy: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** A finished video waiting for the person at Gate 2. */
export interface InboxVideoView {
  projectId: string;
  projectTitle: string;
  channel: { slug: string; name: string } | null;
  renderId: string;
  videoUrl: string | null;
  durationMs: number | null;
  costUsd: number | null;
  finishedAt: string | null;
  /** The Judge's verdict on it (ANIMATION gate), if it has one. */
  judge: { verdict: string; score: number | null; summary: string } | null;
  /** Its YouTube package (titles, thumbnail…), once the Packager has made one. */
  package: VideoPackageView | null;
  /** The privacy Gate 2 offers first: the channel's default (its profile's publishing section); null: it cannot be read. */
  defaultPrivacy?: 'public' | 'unlisted' | 'private' | null;
}

/**
 * An autonomous channel whose Ideas agent is resting: its last batches pitched nothing for the person to decide (the
 * commissioning rejected every idea, they repeated earlier ones, or they failed), so none is started on its own until
 * `until`; a person can ask for ideas at any time, and a batch that pitches something ends the rest.
 */
export interface IdeasPauseView {
  channel: { slug: string; name: string };
  /** The batches in a row that pitched nothing. */
  batches: number;
  rejected: number;
  duplicates: number;
  failed: number;
  /** Why, in a sentence ("The channel's commissioning rejected every idea of its last 2 batches (10 ideas)."). */
  message: string;
  until: string;
}

export interface InboxView {
  ideas: IdeaView[];
  videos: InboxVideoView[];
  batches: IdeaBatchView[];
  /** Autonomous channels whose Ideas agent is resting, and why. */
  ideasPaused: IdeasPauseView[];
  /**
   * The "Needs you" queue: one card for everything waiting on the owner, in the queue's order (compareAttention). The
   * lists above stay as they were; a Gate 1 or Gate 2 card points at its idea or video in them.
   */
  cards: AttentionCard[];
  /** The counts beside the queue: the Home badge, and what the board's "Needs you" counts of the same films. */
  attention: AttentionSummary;
}

// ── The "Needs you" queue (dashboard S5: owner-controls OC-1; episodes-dashboard E5) ──────────────────────────────

/**
 * What a card is about. Every kind has its own label (ATTENTION_WORDS.kinds) and its urgency group
 * (ATTENTION_GROUP_OF). A production's card is the progress model's answer for it: a film waiting on the owner (core's
 * `needsOwner`) is exactly one card, so the queue and the board's "Needs you" agree on films.
 *
 * The four episode kinds (E5) are reserved: no card of theirs is made yet. An episode's card is the same shape with
 * `production.kind` EPISODE (or a story's own, EPISODE_STORY) and `episode` set; its actions are links or safe calls.
 */
export const ATTENTION_KINDS = [
  // Decisions at the gates.
  /** An idea its channel's Ideas agent pitched: approve it (its research starts) or deny it. */
  'GATE_1_IDEA',
  /** A finished film to watch and approve for publishing (or not). */
  'GATE_2_FILM',
  /** A stage gate the owner decides: every gate at L0, the research at L1, any gate with the Autopilot off. */
  'STAGE_GATE',
  /** A step only the owner starts (L0, the Autopilot off), one to start again, or the whole-script narration. */
  'NEXT_STEP',
  /** A channel's topic costumes waiting for the owner's OK on its Brand page (COSTUME-2). */
  'COSTUMES_WAITING',
  // Escalations, by their kind.
  'JUDGE_ESCALATED',
  'SEND_BACK_LIMIT',
  /** The next paid step would pass the film's cap per video (an escalation keyed `budget:`). */
  'COST_OVERRUN',
  /** A render's estimate is above the cap per render (keyed `render-cap:`). */
  'RENDER_CAP',
  /** Stopped at a cap the escalation does not name (a Judge's pass or send-back the budget refused: no key). */
  'BUDGET_STOP',
  'JUDGE_UNAVAILABLE',
  /** The channel's configuration cannot be read: nothing paid starts. */
  'CONFIG',
  /** A decision was made and nothing came of it. */
  'STUCK',
  /** The next step was refused when it was started. */
  'CANNOT_START',
  /** Any other escalation (its sentence is the progress model's own; its kind has no card of its own). */
  'ESCALATION',
  // Failures.
  /** A failed film and the job that failed it. */
  'JOB_FAILED',
  'RENDER_FAILED',
  /** The upload of an approved film failed (Gate 2 is open again). */
  'UPLOAD_FAILED',
  /** Nothing is moving and nothing says why: the Autopilot idle, no worker, a worker gone, an upload stuck. */
  'STALLED',
  /** A channel's publishing account answers with an error: nothing of it can be uploaded until it is signed in again. */
  'CHANNEL_ERROR',
  // Of an anthology episode: its stories to pick, names to check, its open hold, its finished video.
  'GATE_1_EPISODE',
  'EPISODE_PRONUNCIATION',
  'EPISODE_HOLD',
  'GATE_2_EPISODE',
  /** KI-976: what waits on an open episode could not be read this time: said openly, never taken for "nothing waits". */
  'EPISODE_UNREAD',
] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];

/** The kinds only an episode makes: no answer of the progress model (a film's) is one of them. */
export const RESERVED_ATTENTION_KINDS: readonly AttentionKind[] = ['GATE_1_EPISODE', 'EPISODE_PRONUNCIATION', 'EPISODE_HOLD', 'GATE_2_EPISODE', 'EPISODE_UNREAD'];

/** How urgent a card is, most urgent first: failures and stops before what was passed to the owner, before the gates. */
export const ATTENTION_GROUPS = ['FAILED', 'STOPPED', 'ESCALATED', 'DECISION'] as const;
export type AttentionGroup = (typeof ATTENTION_GROUPS)[number];

/** A card's actions: the progress model's own, and opening an idea on Home. */
export const ATTENTION_ACTIONS = [...PROGRESS_ACTIONS, 'DECIDE_IDEA'] as const;
export type AttentionActionKey = (typeof ATTENTION_ACTIONS)[number];

/**
 * One thing a card offers. A link to the dashboard page (and part of it) where it is decided, or, only for a call the
 * server already allows and that is safe to repeat (Retry of the failed job), a POST of `post` with an empty body. A
 * call that spends says its estimate in `priceUsd`. No card publishes, approves, or spends without its price.
 */
export interface AttentionAction {
  key: AttentionActionKey;
  /** From core's words (PROGRESS_WORDS.actions, ATTENTION_WORDS.actions). */
  label: string;
  /** The dashboard path, with the part of the page where it is decided (`/projects/x/voice#narration-gate`, `/#idea-<id>`). */
  href: string;
  /** Set only for a call: the API path to POST (empty body). Null: a link. */
  post: string | null;
  /** What the call may spend, USD (an estimate; null: it spends nothing, or it is a link). */
  priceUsd: number | null;
  /**
   * A call is asked once before it is made: this question restates what it is, what it may spend (an estimate, and
   * from where) and what the video has spent of its cap. Set for every call; null for a link.
   */
  confirm?: string | null;
  /** One plain sentence under the action: why a link is offered where a call would spend past the cap. */
  note?: string | null;
}

/** What a card is about: a film, an episode or one of its stories, an idea, or a channel. */
export interface AttentionSubject {
  type: 'PRODUCTION' | 'IDEA' | 'CHANNEL';
  id: string;
  title: string;
  /** Its own page. */
  href: string;
}

export interface AttentionCard {
  /** Stable while the same thing waits: "<kind>:<subject id>". */
  id: string;
  kind: AttentionKind;
  group: AttentionGroup;
  subject: AttentionSubject;
  /** The production it is about (a film, an episode, a story of one); null for an idea or a channel. */
  production: { kind: ProductionKind; id: string; slug: string; title: string; href: string } | null;
  /** The episode it is about or its story belongs to (absent for a film). */
  episode?: { id: string; title: string; href: string } | null;
  /** The channel it is about or belongs to (null: a film in no channel). */
  channel: { id: string; slug: string; name: string } | null;
  /** What waits, in a few words (ATTENTION_WORDS.kinds). */
  label: string;
  /** Why, in a sentence: the progress model's reason for a production, ATTENTION_WORDS for an idea or a channel. */
  sentence: string;
  /** The specifics as recorded (an error's first line, the Judge's or the Autopilot's sentence); null: none. */
  detail: string | null;
  /** Since when it has waited (ISO): the queue's order inside a group, oldest first. */
  since: string;
  /** The progress model's waiting code it was made from (null: an idea or a channel). */
  code: WaitingCode | null;
  /** The first is the card's one action; a second, when there is one, is a quieter link. */
  actions: AttentionAction[];
  /** Made by mock providers: a placeholder, not real work. */
  mock: boolean;
}

/** An open episode as the empty queue says it: its title, and its page's now sentence (KI-976). */
export interface AttentionEpisodeLine {
  id: string;
  title: string;
  href: string;
  sentence: string;
}

export interface AttentionSummary {
  /** The Home badge: the number of cards. */
  count: number;
  /** Cards about productions: the board's "Needs you" over the same films (the newest 500 the board covers). */
  productions: number;
  /**
   * Productions the machine is working on now (a job, the queue, the Judge, the Autopilot), an open episode counted as
   * one (KI-976): the empty queue says so.
   */
  running: number;
  /**
   * KI-976: the open episodes whose own page lists something for the owner that no card here says (a paused channel's
   * stories to pick: they cannot be started now), each with that page's own now sentence. While there is one, the empty
   * queue does not say that nothing needs the owner. Absent: none.
   */
  episodes?: AttentionEpisodeLine[];
  /** The clock the cards were read against (the database's): the browser ticks "for 3 h" from it. */
  serverNow: string;
  /** The queue could not be read this time (no cards, no count): the ideas and videos lists are still there. */
  unavailable?: boolean;
}

// ── The activity feed (dashboard S5: owner-controls OC-6) ─────────────────────────────────────────────────────────

/**
 * What a line of the activity feed is. Read from what is already stored: project events (approvals, the Autopilot's
 * actions, the Judge's judgements, failed and finished jobs, status changes, archives), publications, idea batches and
 * Gate 1 decisions, and channel status changes.
 */
export const ACTIVITY_KINDS = ['APPROVAL', 'AUTOPILOT', 'JUDGEMENT', 'JOB_FAILED', 'JOB_DONE', 'PUBLICATION', 'STATUS', 'IDEAS', 'CHANNEL'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
/** What the feed shows when no kind is asked for: everything but finished jobs (one line per job; their cost is in the Money page). */
export const DEFAULT_ACTIVITY_KINDS: readonly ActivityKind[] = ['APPROVAL', 'AUTOPILOT', 'JUDGEMENT', 'JOB_FAILED', 'PUBLICATION', 'STATUS', 'IDEAS', 'CHANNEL'];

/** Who did it. SYSTEM: the pipeline itself (a job finished or failed, the publisher's upload, the commissioning's own rejection). */
export const ACTIVITY_ACTORS = ['OWNER', 'JUDGE', 'AUTOPILOT', 'SCHEDULER', 'SYSTEM'] as const;
export type ActivityActor = (typeof ACTIVITY_ACTORS)[number];

export interface ActivityLine {
  /** "<source>:<row id>": unique in the feed, and the order's tie-break. */
  id: string;
  /** When, ISO. */
  at: string;
  kind: ActivityKind;
  channel: { id: string; slug: string; name: string } | null;
  production: { id: string; slug: string; title: string; kind: string; href: string } | null;
  who: ActivityActor;
  /** What happened, in a sentence: as recorded, or from ACTIVITY_WORDS. */
  what: string;
  /** The specifics under it, in one plain sentence (a failure's reason, trimmed of the provider's raw body); null: none. */
  detail?: string | null;
  /** What it cost, USD, when known (a judgement, a job's calls, an idea batch); null: nothing recorded. */
  costUsd: number | null;
  /** Done by mock providers. */
  mock: boolean;
}

/** GET /api/activity: one page, newest first. */
export interface ActivityView {
  serverNow: string;
  kinds: ActivityKind[];
  lines: ActivityLine[];
  /** Pass as `before` for the next (older) page; null: there is none. */
  next: string | null;
}

/** A finished video's YouTube package: what the person sees beside the video at Gate 2. */
export interface VideoPackageView {
  id: string;
  projectId: string;
  renderId: string;
  status: string;
  titles: string[];
  chosenTitle: string | null;
  description: string;
  chapters: { startMs: number; title: string }[];
  tags: string[];
  thumbnailText: string | null;
  /** The thumbnail used (the chosen variant's, else the default's); null: none could be used. */
  thumbnailUrl: string | null;
  notes: string[];
  createdAt: string;
  /** The thumbnail variants, one per layout the channel allows (at most three), each with its pays-off verdict when checked. */
  thumbnails: PackageThumbnailView[];
  /** The layout the person chose (null: the default variant is used). */
  chosenThumbnail: string | null;
  /** Layouts that were not drawn, with why (the mascot layout without a mascot image among the brand assets). */
  skippedLayouts: { layout: string; reason: string }[];
  /**
   * The pays-off check of every title and the thumbnail's words against the approved script (null: not asked for —
   * the channel's packaging is the default profile's).
   */
  payOffCheck: PayOffCheckView | null;
  /** The title used when the person chooses none: the first that is not flagged (null: every title is flagged). */
  defaultTitle: string | null;
}

export interface PackageThumbnailView {
  layout: string;
  url: string;
  text: string;
  /** null: not checked. */
  paysOff: boolean | null;
  reason: string | null;
}

export interface PayOffCheckView {
  /** RAN: every item has its verdict; FAILED: the check could not run (nothing is chosen by default). */
  status: 'RAN' | 'FAILED';
  items: { kind: 'title' | 'thumbnail'; text: string; paysOff: boolean; reason: string }[];
  error: string | null;
  /** The check's own call in the ledger (the package's providerCallId is the Packager's); absent on checks stored before it was kept. */
  providerCallId?: string | null;
}

export const ChooseTitleInput = z.object({ title: z.string().trim().min(3).max(100) }).strict();
export type ChooseTitleInput = z.infer<typeof ChooseTitleInput>;

/** The thumbnail variant (by its layout) the person picks at Gate 2. */
export const ChooseThumbnailInput = z.object({ layout: z.string().trim().min(1).max(40) }).strict();
export type ChooseThumbnailInput = z.infer<typeof ChooseThumbnailInput>;
