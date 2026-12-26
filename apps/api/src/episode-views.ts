import {
  EPISODE_ESCALATED,
  EPISODE_RESUMED,
  EPISODE_STATUS_CHANGED,
  LOOK_AGAIN_ESTIMATE_USD,
  PITCH_ESTIMATE_USD,
  EpisodeChapter,
  EpisodeEscalatedData,
  EpisodeLoudness,
  EpisodeSettings,
  IdeaRisk,
  PILOT_MIN_STORIES,
  PitchProbe,
  PlannedSec,
  formatOf,
  formatStoryCount,
  holdKindOf,
  holdSentenceOf,
  failedStepSentence,
  ownerHold,
  ownerNamedSentence,
  deriveEpisodeJourney,
  episodeOutSentence,
  scaledEpisodeCapUsd,
  scaledRuntimeWindow,
  EPISODE_PROGRESS_WORDS,
  classifyEscalation,
  episodeNeedCard,
  episodeNowOf,
  frameHoldHref,
  frameHoldStepOf,
  frameLaneOf,
  partLabel,
  runtimeOf,
  sectionsOf,
  startedWords,
  storiesLineOf,
  serviceAwayWords,
  storyLaneOf,
  storyOwnerWords,
  storyStepAction,
  storyStepFailedSentence,
  storyStepHref,
  type CandidateView,
  type CommissionBand,
  type CommissioningDecisionView,
  type EpisodeActivity,
  type EpisodeCost,
  type EpisodeCutView,
  type EpisodeJourneyStory,
  type EpisodeNamedStoryView,
  type EpisodeOpenHoldView,
  type EpisodeOwnerTopUps,
  type EpisodePageView,
  type EpisodePickView,
  type EpisodeReadinessView,
  type EpisodeSegmentView,
  type EpisodeStatus,
  type EpisodeSummaryView,
  type EpisodeUploadView,
  type EpisodeView,
  type EpisodeBudgetView,
  type EpisodeChannelNoteView,
  type EpisodeFrameProgressView,
  type EpisodeNeedView,
  type EpisodeOrderView,
  type EpisodeProgressSummaryView,
  type EpisodeProgressView,
  type EpisodeStoryProgressView,
  type EscalationKind,
  type FrameHoldStep,
  type HoldChoiceEstimates,
  type JobType,
  type Journey,
  type KeptStory,
  type ProjectStatus,
  type ProgressUnit,
  type RuntimeCheckFact,
  type StoryLane,
  type StoryLaneStep,
  type StoryOwnerStep,
  STORY_LANE_STEPS,
  soundNoteOf,
} from '@docengine/core';
import { INTERRUPTED_NOTE } from '@docengine/animation';
import { channelConfigById } from '@docengine/channel';
import { atTheirBoard, Prisma, wholeBoardSql, type Database } from '@docengine/database';
import { burnKeyOf, cutWatchOf, storyCaptionPreviews, type StoryPreviews } from '@docengine/episode-media';
import {
  FRAME_RESERVE_USD,
  FIX_TAIL_USD,
  PROGRESS_UNIT_COSTS_USD,
  EPISODE_DIRECTOR_WAITING,
  EPISODE_NAMED_STORIES,
  EPISODE_ORDER_OVERRIDDEN,
  EPISODE_ORDER_SENT_BACK,
  EPISODE_PACKAGING_ESTIMATE_USD,
  EPISODE_PRONUNCIATIONS_NEEDED,
  EPISODE_RUNTIME_CHECKED,
  EpisodeBudgetUnreadableError,
  NamedStoriesData,
  STEP_ESTIMATES_USD,
  capsFor,
  effectiveLevel,
  episodeBudget,
  ownerTopUps,
  readRecordedCheck,
  type EpisodeBudget,
  type NamedStory,
} from '@docengine/judge';
import { EVENT, NotFoundError } from '@docengine/pipeline';
import { z } from 'zod';
// The two read models use each other's functions, only once both are loaded (nothing of either runs as it loads).
import { publicationView } from './episode-final.ts';
import { ownerWaitSentence, waitingData, waitingViewOf, type StoryTitles, type WaitingData } from './episode-words.ts';
import { firstStoryState, keptFrom, oneStoryFirstDefault, stopOfHold, storiesToStart } from './first-story.ts';
import { mediaUrl } from './media.ts';

/**
 * The episodes' read model (V3: the New video sheet, the episode's page, Making's and Home's cards). V4, V5 and V6
 * build on its names: episodeReadiness, loadEpisodeSummaries, loadEpisodePage, and the views core holds
 * (EpisodeReadinessView, EpisodeSummaryView, EpisodePageView).
 *
 * Episodes are read set-based: a fixed number of statements for any number of them (the episodes with their channel,
 * their candidates, their current running order, their story projects with whether a job of each is moving, their
 * spend, their picture (the thumbnail their package uses, else the newest), the events on their frames, and whether
 * mock providers made them). One episode's page adds its commissioning ledger and its cuts.
 */

/** The statuses an episode ends in. */
export const CLOSED_EPISODE_STATUSES: readonly EpisodeStatus[] = ['DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED'];
const isOpen = (s: EpisodeStatus) => !CLOSED_EPISODE_STATUSES.includes(s);

/** What a new episode is called until its pitch gives it a theme (and no topic was asked for). */
export const UNTITLED_EPISODE = 'A new episode';

/** An episode's title: its theme, else the topic it was asked for, else that it is new. */
export function episodeTitle(e: { theme: string; settings: unknown }): string {
  const settings = EpisodeSettings.safeParse(e.settings);
  return e.theme || (settings.success ? settings.data.topic : null) || UNTITLED_EPISODE;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (d: Prisma.Decimal | number | string | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const parsed = <T>(schema: z.ZodType<T>, value: unknown, fallback: T): T => {
  const r = schema.safeParse(value);
  return r.success ? r.data : fallback;
};
const Scores = z.record(z.string(), z.number());
const Risks = z.array(IdeaRisk);
const HardFailures = z.array(z.object({ failure: z.string(), evidence: z.string() }));
const Chapters = z.array(EpisodeChapter);

// ── Readiness ────────────────────────────────────────────────────────────────

/** The episode-readiness deps: the database, the platform's video ceiling, and the channel's connection. */
export interface ReadinessDeps {
  db: Database;
  /** STUDIO_MAX_VIDEO_COST_USD: a film's cap is its channel's within it. */
  videoCeilingUsd: number;
  connection: (channelId: string) => Promise<{ configured: boolean; connected: boolean; status: string | null }>;
  /** AUTOPILOT_ENABLED: the Autopilot moves a channel's stories at L1 (unset: on). */
  autopilotEnabled?: boolean;
  /**
   * The channel's topic ideas (TOPICS-1: TopicIdeasService.view), given whether it can start an episode now (a set is
   * made in the background only then). Unset: none (NO_TOPIC_IDEAS).
   */
  topicIdeas?: (channel: { id: string; slug: string; name: string; status: string }, ready: boolean) => Promise<EpisodeReadinessView['topicIdeas']>;
}

/** No topic ideas, and none being made. */
export const NO_TOPIC_IDEAS: EpisodeReadinessView['topicIdeas'] = { topics: [], generatedAt: null, making: false, failed: false, mock: false, costUsd: null };

/**
 * Whether a started episode runs on its own: its stories are moved by the Autopilot, which acts only when it is on and
 * only for a channel above L0. When it does not, the owner is told before Start, in plain words.
 */
export function episodeAutonomy(name: string, level: Parameters<typeof effectiveLevel>[0], autopilot: boolean): EpisodeReadinessView['autonomy'] {
  const effective = effectiveLevel(level);
  const A = AUTONOMY_WORDS;
  const message = !autopilot ? A.off.before : effective === 'L0' ? `${A.l0.before.replace('{name}', name)} ${A.raise}` : null;
  return { level: effective, autopilot, runsOnItsOwn: message === null, message };
}

/**
 * Why a started episode's stories wait for the owner at every step, before Start (V3, episodeAutonomy) and while it
 * runs (KI-365: a channel resumed at L0, say): the same words, the second said of a running episode.
 */
export const AUTONOMY_WORDS = {
  off: {
    before: "The studio's autopilot is switched off, so once you tap Start the stories of this episode wait for you at every step.",
    running: "The studio's autopilot is switched off, so the stories of this episode wait for you at every step.",
  },
  l0: {
    before: '{name} is set to Manual, so once you tap Start its stories wait for you at every step.',
    running: '{name} is set to Manual, so the stories of this episode wait for you at every step.',
  },
  raise: 'Set it to Two gates on the channel page to have the episode made on its own up to the finished video, which still waits for your approval.',
} as const;

/** The statuses in which an episode's stories are being made: the channel's level decides whether they wait for the owner. */
const STORY_STATUSES: readonly EpisodeStatus[] = ['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING', 'PRODUCING'];

/** The episode's channel as the views read it. */
interface ChannelFacts {
  name: string;
  slug: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  autonomyLevel: Parameters<typeof effectiveLevel>[0];
}

/**
 * What the episode's channel does to it, said on its page and its card with a link to the channel's page (null:
 * nothing): paused or archived while the episode is open (KI-366); at L0, or with the Autopilot off, while its stories
 * are being made (KI-365), not once every story is done (`storiesLeft` false): nothing of theirs waits for the level then.
 */
export function channelNoteOf(status: EpisodeStatus, channel: ChannelFacts | null, autopilot: boolean, storiesLeft = true): EpisodeChannelNoteView | null {
  if (!channel || !isOpen(status)) return null;
  const href = `/channels/${encodeURIComponent(channel.slug)}`;
  const w = EPISODE_PROGRESS_WORDS.channel;
  if (channel.status !== 'ACTIVE') return { kind: channel.status, sentence: w[channel.status].replace('{name}', channel.name), href, link: w.link[channel.status] };
  if (!STORY_STATUSES.includes(status) || !storiesLeft) return null;
  if (!autopilot) return { kind: 'AUTOPILOT_OFF', sentence: AUTONOMY_WORDS.off.running, href, link: w.link.AUTOPILOT_OFF };
  if (effectiveLevel(channel.autonomyLevel) === 'L0') return { kind: 'L0', sentence: `${AUTONOMY_WORDS.l0.running.replace('{name}', channel.name)} ${AUTONOMY_WORDS.raise}`, href, link: w.link.L0 };
  return null;
}

/**
 * KI-656: whether nobody but the owner moves the episode's stories on now, read as the channel note reads it (KI-365):
 * the channel active, the episode making its stories, and the channel at L0 or the Autopilot off. Its stories' gates and
 * the steps only the owner starts are then theirs (storyOwnerStepOf), said on their lanes and in Needs you. A paused or
 * archived channel holds the episode instead (its note says so), and at L1 the Autopilot moves them.
 */
export function ownerMovesStories(status: EpisodeStatus, channel: Pick<ChannelFacts, 'status' | 'autonomyLevel'> | null, autopilot: boolean): boolean {
  return !!channel && channel.status === 'ACTIVE' && STORY_STATUSES.includes(status) && (!autopilot || effectiveLevel(channel.autonomyLevel) === 'L0');
}

/**
 * Whether the channel can start an episode now, and if not why in plain words, mirroring the episode service's own
 * refusals (EpisodeService.pitch: archived, no guide, not an anthology, no episode budget, an episode already being
 * pitched), which it does not export; the format, each story count's length and cap, a single film's length and cap,
 * the publishing connection, and the channel's topic ideas (reading them may start a set in the background).
 */
export async function episodeReadiness(deps: ReadinessDeps, ref: string): Promise<EpisodeReadinessView> {
  const { db } = deps;
  const channel = UUID.test(ref) ? await db.channel.findUnique({ where: { id: ref } }) : await db.channel.findUnique({ where: { slug: ref } });
  if (!channel || channel.internal) throw new NotFoundError('Channel', ref);
  const [config, open, connection] = await Promise.all([
    channelConfigById(db, channel.id),
    db.episode.findFirst({ where: { channelId: channel.id, status: { in: ['PITCHING', 'PITCHED'] } }, select: { id: true } }),
    deps.connection(channel.id),
  ]);
  const production = config.profile.production;
  const anthology = config.guide !== null && config.profile.editorial.defaultFormat === 'ANTHOLOGY';
  const format = anthology ? formatOf(config.profile, 'ANTHOLOGY') : null;
  const stories = format?.stories ?? null;
  const name = channel.name;
  const refusal: EpisodeReadinessView['refusal'] =
    channel.status === 'ARCHIVED'
      ? { code: 'ARCHIVED', message: `${name} is archived: nothing new is made for it`, episodeId: null }
      : !config.guide
        ? { code: 'NO_GUIDE', message: `${name} has no style guide yet: an episode is made with its channel's guide`, episodeId: null }
        : !anthology || !stories
          ? { code: 'NOT_ANTHOLOGY', message: `${name} makes single films, not episodes of true stories`, episodeId: null }
          : production.episodeCapUsd === null || production.episodeCapUsd === undefined
            ? { code: 'NO_EPISODE_BUDGET', message: `Set the episode budget: ${name} has none yet, so no episode can be started`, episodeId: null }
            : open
              ? { code: 'OPEN_PITCH', message: `${name} already has an episode being pitched: pick its stories, or turn them down, first`, episodeId: open.id }
              : null;
  const counts: EpisodeReadinessView['counts'] = [];
  if (format && stories && production.episodeCapUsd !== null && production.episodeCapUsd !== undefined) {
    const count = formatStoryCount(format);
    for (let n = PILOT_MIN_STORIES; n <= stories.max; n++) {
      counts.push({ stories: n, runtimeMinutes: scaledRuntimeWindow(format, n), episodeCapUsd: scaledEpisodeCapUsd(production.episodeCapUsd, format, n)!, expectedUsd: expectedBeforeStartUsd(n), pilot: n < count });
    }
  }
  const caps = capsFor(production, { videoUsd: deps.videoCeilingUsd, animationUsd: Number.POSITIVE_INFINITY });
  const topicIdeas = deps.topicIdeas ? await deps.topicIdeas(channel, refusal === null) : NO_TOPIC_IDEAS;
  return {
    channel: { id: channel.id, slug: channel.slug, name: channel.name, status: channel.status },
    kind: anthology ? 'EPISODE' : 'FILM',
    ready: refusal === null,
    refusal,
    format: format && stories ? { key: format.key, label: format.label, stories: { min: stories.min, max: stories.max }, count: formatStoryCount(format), totalMinutes: format.totalMinutes } : null,
    counts,
    film: anthology ? null : { minutes: config.minutes, capUsd: caps.videoUsd },
    connection,
    autonomy: episodeAutonomy(name, channel.autonomyLevel, deps.autopilotEnabled ?? true),
    topicIdeas,
  };
}

// ── What an episode is expected to cost (KI-278) ─────────────────────────────

const cents = (usd: number) => Math.round(usd * 100) / 100;

/**
 * What each step usually costs (what a film's card adds up for its expected total, PROGRESS_UNIT_COSTS_USD: the
 * Autopilot's step estimates, and the storyboard and the render at what they measure, KI-934) by the seven steps of a
 * story's lane, each with its Judge's check. No packaging: an episode is packaged once, on its frame.
 */
const LANE_UNITS: Readonly<Record<StoryLaneStep, readonly ProgressUnit[]>> = {
  RESEARCH: ['RESEARCH'],
  COMMISSION: ['RESEARCH_GATE'],
  STORY: ['MINING', 'SELECTION_GATE', 'ARCHITECTURE', 'STORY_GATE'],
  SCRIPT: ['SCRIPT', 'SCRIPT_GATE'],
  NARRATION: ['NARRATION', 'VOICE_GATE'],
  STORYBOARD: ['STORYBOARD', 'STORYBOARD_GATE'],
  RENDER: ['RENDER', 'RENDER_GATE'],
};

/** What a story's step usually costs (USD). */
export const STORY_STEP_ESTIMATES_USD: Readonly<Record<StoryLaneStep, number>> = Object.fromEntries(
  STORY_LANE_STEPS.map((step) => [step, cents(LANE_UNITS[step].reduce((n, u) => n + (PROGRESS_UNIT_COSTS_USD[u] ?? 0), 0))]),
) as Record<StoryLaneStep, number>;

/** One story, all seven steps, at what they usually cost (USD). */
export const STORY_ESTIMATE_USD = cents(STORY_LANE_STEPS.reduce((n, step) => n + STORY_STEP_ESTIMATES_USD[step], 0));

/**
 * What an episode of `stories` is expected to cost before Start, an estimate: each story at what its steps usually
 * cost, and the presenter's parts at their share of the budget (FRAME_RESERVE_USD, the pitch's spend inside it). It
 * may be more than the episode's cap (KI-934): the cap is where the episode stops and asks, not what it costs.
 */
export const expectedBeforeStartUsd = (stories: number) => cents(stories * STORY_ESTIMATE_USD + FRAME_RESERVE_USD);

/**
 * What an open episode is expected to cost in all, an estimate: what it has spent; each open story's steps not yet
 * done at what they usually cost; a whole story for each place no story fills yet (all of them before Start); and what
 * the presenter's share has left. The members are the Director's (the budget's open members); one that is archived or
 * finished adds nothing more. KI-934: a story's steps are not held to what its share has left. A story over its share
 * stops and asks, the owner gives it more (GRANT) and it goes on, so the share is not the end of what it costs: held to
 * it, the total said the three stories to come would cost half of what they do.
 */
export function expectedTotalUsdOf(f: {
  spentUsd: number;
  storiesTarget: number;
  /** The lanes (none before the stories are picked): each story's project and the steps it has not done. */
  lanes: readonly { projectId: string | null; left: readonly StoryLaneStep[] }[];
  budget: Pick<EpisodeBudget, 'members'>;
}): number {
  let more = 0;
  const member = new Map(f.budget.members.map((m) => [m.projectId, m]));
  if (f.lanes.length === 0) more += f.storiesTarget * STORY_ESTIMATE_USD;
  for (const lane of f.lanes) {
    const m = lane.projectId ? member.get(lane.projectId) : undefined;
    if (!lane.projectId) more += STORY_ESTIMATE_USD;
    else if (m?.open) more += lane.left.reduce((n, step) => n + STORY_STEP_ESTIMATES_USD[step], 0);
  }
  for (const m of f.budget.members) if (m.role === 'FRAME' && m.open) more += m.headroomUsd;
  return cents(f.spentUsd + more);
}

// ── The episodes' rows ───────────────────────────────────────────────────────

const EPISODE_INCLUDE = {
  channel: { select: { id: true, slug: true, name: true } },
  channelGuide: { select: { id: true, version: true } },
} as const satisfies Prisma.EpisodeInclude;
type EpisodeRow = Prisma.EpisodeGetPayload<{ include: typeof EPISODE_INCLUDE }>;
type CandidateRow = Prisma.EpisodeCandidateGetPayload<object>;
type SegmentRow = Prisma.EpisodeSegmentGetPayload<object>;

/** KI-1008: how loadRows tells an answer that kept a story (EPISODE_RESUMED with its keptStory) from the newest answer. */
const KEPT_STORY = 'KEPT_STORY';

interface EventRow {
  project_id: string;
  type: string;
  data: unknown;
  created_at: Date;
}

/** What the owner's paid hold choices may spend: a story's research as the Autopilot estimates it, a pitch, one more look. */
export const HOLD_ESTIMATES = { researchUsd: STEP_ESTIMATES_USD.RESEARCH, pitchUsd: PITCH_ESTIMATE_USD, lookUsd: LOOK_AGAIN_ESTIMATE_USD };

/** The figures an open hold's words say that only the episode's own facts give (ownerHold's estimates beyond HOLD_ESTIMATES). */
export type HoldMoney = Pick<
  HoldChoiceEstimates,
  'expectedTotalUsd' | 'restStories' | 'restLaterUsd' | 'nextLaterUsd' | 'nextRunsOn' | 'nextTotalUsd'
>;

/**
 * About what the studio runs by itself, with no tap, after "Make the rest" starts `stories` more stories, where only
 * the owner starts a story's paid steps (the channel at L0, or the Autopilot off): the Judge's look at each of those
 * stories once it is rendered and at the order they are told in, the presenter's lines the Director has written, the
 * final check with the Judge's look at the finished video (FIX_TAIL_USD), and its packaging. Each at the estimate its
 * own call is checked against. Not in it, because only some episodes owe them: one more story researched for the
 * runtime, a script cut or the presenter's lines rewritten for it, and presenter pictures the channel does not have yet
 * (KI-937: the page says those beside this figure, as "plus up to" what their render may spend at most).
 */
export const restLaterUsdOf = (stories: number) =>
  cents(Math.max(0, stories) * STEP_ESTIMATES_USD.JUDGE + STEP_ESTIMATES_USD.JUDGE + STEP_ESTIMATES_USD.SCRIPT + FIX_TAIL_USD + EPISODE_PACKAGING_ESTIMATE_USD);

/**
 * How lately the episode's status changed (or its hold was answered) for its step to count as starting: the Director
 * looks at an episode every minute (DIRECTOR_SWEEP_MS), so three looks.
 */
export const FRESH_MS = 3 * 60_000;

interface Loaded {
  episodes: EpisodeRow[];
  candidates: Map<string, CandidateRow[]>;
  segments: Map<string, SegmentRow[]>;
  stories: Map<string, EpisodeJourneyStory[]>;
  spend: Map<string, { spent: number; estimated: boolean; unpriced: number }>;
  frames: Map<string, string>;
  /** By frame project: the newest named-stories state, the newest status change, and the escalation the hold names. */
  named: Map<string, { at: Date; stories: NamedStory[] }>;
  statusAt: Map<string, Date>;
  /** By frame project: when the owner last answered a hold. */
  resumedAt: Map<string, Date>;
  /** KI-1008, by frame project: the stories its owner kept one at a time ("Make one story first"), oldest first. */
  kept: Map<string, KeptStory[]>;
  escalation: Map<string, { at: Date; data: EpisodeEscalatedData }>;
  /** By frame project: the Director's newest wait sentence for the episode (EPISODE_DIRECTOR_WAITING, V5). */
  waiting: Map<string, WaitingData>;
  /** By episode: whether a job of it (its frame or a story) is running, or queued with none running for it. */
  jobs: Map<string, { running: boolean; queued: boolean }>;
  /** By episode (PITCHED): the owner's asks for more stories (ownerTopUps). */
  topUps: Map<string, EpisodeOwnerTopUps>;
  mock: Set<string>;
  now: Date;
  /** V4, by project: the episodes' stories and frames. */
  members: Map<string, MemberRow>;
  /**
   * V4, by project: the types of its jobs running and queued. KI-976: with when each running one started (its newest
   * attempt: a job keeps no other), and whether it had been worked on before that (JOB_STARTED_AGAIN). `away`: what a
   * queued one says while it waits for a service that is down (KI-970; null: none does).
   */
  jobTypes: Map<string, {
    running: JobType[]; queued: JobType[]; started: Map<JobType, { at: Date; again: boolean }>; away: string | null;
  }>;
  /** V4, by story project: its newest animation render, and its newest finished one (with its MP4). */
  renders: Map<string, { latest: RenderRow | null; finished: RenderRow | null }>;
  /** By frame project: its frame render a restart stopped (queued again) or that resumed after one (KI-23). */
  frameRestarts: Map<string, { interrupted: boolean; resumed: { part: number; parts: number } | null }>;
  /** V4, by project: the Autopilot's newest action since the project came to its status. */
  actions: Map<string, ActionRow>;
  /** V4, by project: the names that wait for the owner's pronunciation (the newest card's, not yet approved). */
  names: Map<string, string[]>;
  /** KI-976, by project: since when the first of those names waits: the first card that asked for it. */
  namesAt: Map<string, Date>;
  /** KI-976, by story project at its narration's check: whether the whole of its approved script is recorded. */
  fullRuns: Map<string, boolean>;
  /** By channel id: its name, status and level (KI-365, KI-366). */
  channels: Map<string, ChannelFacts>;
  /** AUTOPILOT_ENABLED (unset: on). */
  autopilot: boolean;
  /** By open episode: its budget (A5a: what is committed, each member's share and spend); null when it cannot be read. */
  budgets: Map<string, EpisodeBudget | null>;
  /** By APPROVED episode: its upload once the platform has it, in the owner's words (KI-519; episodeOutSentence). */
  out: Map<string, string>;
  /** By APPROVED episode: its newest upload, in the words its page says it in (KI-976; publicationView). */
  uploads: Map<string, EpisodeUploadView>;
}

/** What the episodes' views are read with besides the database. */
export interface EpisodeViewOptions {
  /** AUTOPILOT_ENABLED: the Autopilot moves a channel's stories at L1 (unset: on). */
  autopilotEnabled?: boolean;
  /**
   * KI-988: told, on every read of an open episode's page, the finished renders that have no lighter copy to watch yet
   * (unset: none is made). It must not be waited for: the page plays the full video until the copy is there.
   */
  makePreviews?: (renders: { projectId: string; renderId: string }[]) => void;
}

/**
 * KI-976: whether the running job `j` had been worked on before its present start: it is on another try, or it said
 * what it did, or called a service, before then. Its count of tries alone does not tell: a shutdown hands the try back,
 * so after every deploy a render that had worked for hours is on its first try again. The five seconds are for two
 * clocks: the database sets a job's start, the worker the times of what it writes (the progress model allows the same).
 * The one rule for an episode's lanes and for a project's jobs, so that no two pages say different things of one job.
 */
export const JOB_STARTED_AGAIN = Prisma.sql`(j.attempts > 1
  OR EXISTS (SELECT 1 FROM project_events said
              WHERE said.job_id = j.id AND said.type = ${EVENT.JOB_PROGRESS}
                AND said.created_at < j.started_at - interval '5 seconds')
  OR EXISTS (SELECT 1 FROM provider_calls called
              WHERE called.job_id = j.id AND called.started_at < j.started_at - interval '5 seconds'))`;

/** KI-927, KI-992: whether the render `r` is of a whole story's storyboard; the render of a part is not the story's. */
const WHOLE_RENDER = Prisma.sql`EXISTS (SELECT 1 FROM storyboards s WHERE s.id = r.storyboard_id AND ${wholeBoardSql('s')})`;
/** Whether the render `r` made its video. */
const FINISHED_RENDER = Prisma.sql`(r.status = 'SUCCEEDED' AND r.asset_id IS NOT NULL)`;

/**
 * KI-976: whether the job `j` of the project `p` makes a story's first animated video: none of the whole story is
 * finished yet. For a project's jobs; an episode's lanes go by the same two rules (loadRows), so that the Animation
 * page and the episode's page promise the same time.
 */
export const JOB_FIRST_RENDER = Prisma.sql`(j.type = 'ANIMATION_RENDER' AND p.kind = 'EPISODE_STORY' AND NOT EXISTS (
  SELECT 1 FROM animation_renders r WHERE r.project_id = p.id AND ${FINISHED_RENDER} AND ${WHOLE_RENDER}))`;

// ── V4's rows ────────────────────────────────────────────────────────────────

interface MemberRow {
  id: string;
  episodeId: string | null;
  kind: string;
  title: string;
  status: ProjectStatus;
  failedFromStatus: ProjectStatus | null;
  /** Its newest script's status, and whether its checks found nothing that stops its approval ([]: it has none). */
  scripts: { status: string; qualityPassed: boolean }[];
  statusChangedAt: Date;
  archivedAt: Date | null;
}

interface RenderRow {
  project_id: string;
  id: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  asset_id: string | null;
  voice_assembly_id: string | null;
  /** Of its report, only `durationMs`, `narrationOffsetMs` and `sfx` (placed, missing, mixedWithout): what the page reads. */
  report: unknown;
  created_at: Date;
  /** When it ended (KI-976: since when a failed one waits to be tried again). */
  finished_at: Date | null;
  /** SUCCEEDED with its MP4. */
  finished: boolean;
  /** Queued again after a restart stopped it (KI-23). */
  interrupted: boolean;
  /** Where its running attempt resumed after a restart: the newest ANIMATION_RENDER_RESUMED since it started (KI-23). */
  resumed: unknown;
  /**
   * KI-659: it was made of a storyboard still approved. Approving a new storyboard supersedes the one before it, and a
   * render of a replaced storyboard is not the story's animation (as the Director's segment marks read it).
   */
  current_board: boolean;
}

const ResumedAt = z.object({ scene: z.number().int().positive(), scenes: z.number().int().positive() });
const FrameResumedAt = z.object({ part: z.number().int().positive(), parts: z.number().int().positive() });

/** By frame project: whether its queued frame render waits after a restart, and where its running one resumed (KI-23). */
function frameRestartsOf(rows: readonly { project_id: string; status: string; interrupted: boolean; resumed: unknown }[]) {
  const out = new Map<string, { interrupted: boolean; resumed: { part: number; parts: number } | null }>();
  for (const r of rows) {
    const cur = out.get(r.project_id) ?? { interrupted: false, resumed: null };
    const at = r.status === 'RUNNING' ? FrameResumedAt.safeParse(r.resumed) : null;
    out.set(r.project_id, { interrupted: cur.interrupted || (r.status === 'QUEUED' && r.interrupted), resumed: cur.resumed ?? (at?.success ? { part: at.data.part, parts: at.data.parts } : null) });
  }
  return out;
}
/** Where a render's running attempt resumed, as its event says (null: it did not resume, or the event cannot be read). */
const resumedOf = (data: unknown): { scene: number; scenes: number } | null => {
  const r = ResumedAt.safeParse(data);
  return r.success ? { scene: r.data.scene, scenes: r.data.scenes } : null;
};

interface ActionRow {
  project_id: string;
  data: unknown;
  message: string;
  created_at: Date;
  /** A failed render's escalation whose hold the owner answered with "Render it again" (KI-510): its Autopilot renders it again. */
  render_again?: boolean;
  /** The Judge's advice on a finished render whose hold the owner answered with "I will re-plan it" (KI-968). */
  replan?: boolean;
  /** When the owner sent the finished render back with their words, while that is their newest answer on it. */
  fix_asked_at?: Date | null;
}

/** The fields of an AUTOPILOT_ACTION event the progress view reads. */
interface ActionData {
  action?: string;
  gate?: string | null;
  code?: string;
  key?: string;
  judgementId?: string | null;
  segment?: boolean;
}

/** An EPISODE_PRONUNCIATIONS_NEEDED card's names (the fields read). */
const PronunciationCard = z.looseObject({ names: z.array(z.looseObject({ projectId: z.string(), pronunciationId: z.string(), term: z.string() })) });

const group = <T, K>(rows: readonly T[], key: (r: T) => K): Map<K, T[]> => {
  const m = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
};

/** What the episodes have spent, by episode (one statement): every provider call of their projects. */
async function spendRows(db: Database, idList: Prisma.Sql): Promise<Loaded['spend']> {
  const rows = await db.$queryRaw<{ episode_id: string; total: string | null; estimated: boolean | null; unpriced: number }[]>`
    SELECT p.episode_id, SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd, 0))::text AS total,
           bool_or(pc.cost_basis = 'ESTIMATED') AS estimated, (count(*) FILTER (WHERE pc.cost_basis = 'UNPRICED'))::int AS unpriced
      FROM provider_calls pc JOIN projects p ON p.id = pc.project_id
     WHERE p.episode_id IN (${idList})
     GROUP BY p.episode_id`;
  return new Map(rows.map((s) => [s.episode_id, { spent: Math.round(num(s.total) * 100) / 100, estimated: s.estimated === true, unpriced: s.unpriced }]));
}

/** The episodes' spend against their caps (V5's Watch and approve and Out tab), in one statement. */
export async function loadEpisodeCosts(db: Database, episodes: readonly Pick<EpisodeRow, 'id' | 'episodeCapUsd'>[]): Promise<Map<string, EpisodeCost>> {
  if (episodes.length === 0) return new Map();
  const spend = await spendRows(db, Prisma.join(episodes.map((e) => Prisma.sql`${e.id}::uuid`)));
  return new Map(episodes.map((e) => [e.id, costOf(e, spend)]));
}

/**
 * The rows of these episodes (already read with EPISODE_INCLUDE): eleven more statements, whatever their number (V4 adds
 * each story's renders and the Autopilot's newest action on each member; KI-976 the stories whose narration is recorded
 * in full), one more when a pronunciation card names names, and for each pitched one its owner's asks for more stories
 * (ownerTopUps: one open pitch a channel at most).
 */
async function loadRows(db: Database, episodes: EpisodeRow[], o: EpisodeViewOptions = {}): Promise<Loaded> {
  const now = new Date();
  const autopilot = o.autopilotEnabled ?? true;
  const empty: Loaded = { episodes, candidates: new Map(), segments: new Map(), stories: new Map(), spend: new Map(), frames: new Map(), named: new Map(), statusAt: new Map(), resumedAt: new Map(), kept: new Map(), escalation: new Map(), waiting: new Map(), jobs: new Map(), topUps: new Map(), mock: new Set(), now, members: new Map(), jobTypes: new Map(), renders: new Map(), frameRestarts: new Map(), actions: new Map(), names: new Map(), namesAt: new Map(), fullRuns: new Map(), channels: new Map(), autopilot, budgets: new Map(), out: new Map(), uploads: new Map() };
  if (episodes.length === 0) return empty;
  const ids = episodes.map((e) => e.id);
  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  const frameList = Prisma.join(episodes.map((e) => Prisma.sql`${e.frameProjectId}::uuid`));
  const approved = episodes.filter((e) => e.status === 'APPROVED');
  const [budgets, channels, candidates, segments, stored, jobs, spend, frames, events, mock, topUps, renders, actions, frameJobs, publications, voiced] = await Promise.all([
    // The open episodes' budgets (KI-278: what is committed and expected), a few statements each.
    Promise.all(episodes.filter((e) => isOpen(e.status)).map(async (e) => [e.id, await readBudget(db, e.id)] as const)),
    // The episodes' channels: whether one is paused, and its level (KI-365, KI-366).
    db.channel.findMany({ where: { id: { in: [...new Set(episodes.map((e) => e.channelId))] } }, select: { id: true, name: true, slug: true, status: true, autonomyLevel: true } }),
    db.episodeCandidate.findMany({ where: { episodeId: { in: ids } }, orderBy: [{ rank: 'asc' }, { candidateKey: 'asc' }] }),
    db.episodeSegment.findMany({ where: { episodeId: { in: ids }, status: { not: 'SUPERSEDED' } }, orderBy: [{ orderVersion: 'asc' }, { position: 'asc' }] }),
    // The episodes' stories and frames.
    db.project.findMany({
      where: { OR: [{ episodeId: { in: ids }, kind: 'EPISODE_STORY' }, { id: { in: episodes.map((e) => e.frameProjectId) } }] },
      select: {
        id: true, episodeId: true, kind: true, title: true, status: true, failedFromStatus: true,
        statusChangedAt: true, archivedAt: true,
        // Of its newest script: one turned down is revised, not started (KI-972), and one whose checks failed is
        // fixed, not approved (KI-974).
        scripts: { orderBy: { version: 'desc' }, take: 1, select: { status: true, qualityPassed: true } },
      },
    }),
    // The jobs moving or waiting to move, by project (the episode's frame and its stories), with their types.
    // KI-970: with the first line of the error of the one that waits longest to be tried again, and when that is.
    db.$queryRaw<{ episode_id: string; project_id: string; running: number; queued: number; running_types: string[] | null; queued_types: string[] | null; started: Record<string, { at: number; again: boolean }> | null; retry_at: Date | null; retry_said: string | null }[]>`
      SELECT p.episode_id, p.id AS project_id, (count(*) FILTER (WHERE j.status = 'RUNNING'))::int AS running, (count(*) FILTER (WHERE j.status = 'QUEUED'))::int AS queued,
             array_agg(DISTINCT j.type::text) FILTER (WHERE j.status = 'RUNNING') AS running_types, array_agg(DISTINCT j.type::text) FILTER (WHERE j.status = 'QUEUED') AS queued_types,
             jsonb_object_agg(j.type::text, jsonb_build_object('at', round(extract(epoch FROM j.started_at) * 1000),
                                                               'again', ${JOB_STARTED_AGAIN}) ORDER BY j.started_at DESC)
               FILTER (WHERE j.status = 'RUNNING' AND j.started_at IS NOT NULL) AS started,
             max(j.run_after) FILTER (WHERE j.status = 'QUEUED' AND j.attempts > 0) AS retry_at,
             (array_agg(split_part(j.error, E'\\n', 1) ORDER BY j.run_after DESC)
               FILTER (WHERE j.status = 'QUEUED' AND j.attempts > 0))[1] AS retry_said
        FROM jobs j JOIN projects p ON p.id = j.project_id
       WHERE p.episode_id IN (${idList}) AND j.status IN ('QUEUED', 'RUNNING')
       GROUP BY p.episode_id, p.id`,
    spendRows(db, idList),
    db.$queryRaw<{ episode_id: string; id: string }[]>`
      SELECT DISTINCT ON (p.episode_id) p.episode_id, a.id
        FROM media_assets a JOIN projects p ON p.id = a.project_id
       WHERE p.episode_id IN (${idList}) AND a.kind = 'IMAGE' AND a.mime_type LIKE 'image/%'
       ORDER BY p.episode_id, EXISTS (SELECT 1 FROM video_packages vp WHERE vp.thumbnail_asset_id = a.id) DESC, a.created_at DESC, a.id DESC`,
    db.$queryRaw<EventRow[]>`
      (SELECT DISTINCT ON (e.project_id, e.type) e.project_id, e.type, e.data, e.created_at
         FROM project_events e
        WHERE e.project_id IN (${frameList}) AND e.type IN (${EPISODE_NAMED_STORIES}, ${EPISODE_STATUS_CHANGED}, ${EPISODE_RESUMED}, ${EPISODE_PRONUNCIATIONS_NEEDED})
        ORDER BY e.project_id, e.type, e.created_at DESC, e.id DESC)
      UNION ALL
      (SELECT DISTINCT ON (e.project_id) e.project_id, e.type, e.data, e.created_at
         FROM project_events e JOIN episodes ep ON ep.frame_project_id = e.project_id
        WHERE ep.id IN (${idList}) AND e.type = ${EPISODE_ESCALATED} AND e.created_at = ep.held_at
        ORDER BY e.project_id, e.id DESC)
      UNION ALL
      (SELECT DISTINCT ON (e.project_id) e.project_id, e.type, e.data, e.created_at
         FROM project_events e JOIN episodes ep ON ep.frame_project_id = e.project_id
        WHERE ep.id IN (${idList}) AND e.type = ${EPISODE_DIRECTOR_WAITING} AND e.data ->> 'episodeId' = ep.id::text
        ORDER BY e.project_id, e.created_at DESC, e.id DESC)
      UNION ALL
      (SELECT e.project_id, ${KEPT_STORY}::text AS type, e.data, e.created_at
         FROM project_events e
        WHERE e.project_id IN (${frameList}) AND e.type = ${EPISODE_RESUMED} AND e.data ->> 'keptStory' IS NOT NULL)`,
    db.$queryRaw<{ episode_id: string }[]>`
      SELECT DISTINCT p.episode_id FROM jobs j JOIN projects p ON p.id = j.project_id
       WHERE p.episode_id IN (${idList}) AND j.is_mock`,
    Promise.all(episodes.filter((e) => e.status === 'PITCHED').map(async (e) => [e.id, await ownerTopUps(db, e.id)] as const)),
    // V4: each story's newest render, and its newest finished one. KI-927: of a whole-script storyboard; a preview's
    // render is not the story's (the Director's steps and the owner's waits read the same). KI-937: of its report only
    // what the page reads (its length, where its narration starts, and what soundNoteOf reads of its sound effects):
    // a report runs to every scene of the story, and the page is read every few seconds.
    db.$queryRaw<RenderRow[]>`
      SELECT DISTINCT ON (r.project_id, ${FINISHED_RENDER}) r.project_id, r.id, r.status::text AS status, r.asset_id, r.voice_assembly_id,
             CASE WHEN jsonb_typeof(r.report) = 'object' THEN jsonb_build_object(
               'durationMs', r.report -> 'durationMs',
               'narrationOffsetMs', r.report -> 'narrationOffsetMs',
               'sfx', CASE WHEN jsonb_typeof(r.report -> 'sfx') = 'object' THEN jsonb_build_object(
                 'placed', r.report #> '{sfx,placed}', 'missing', r.report #> '{sfx,missing}', 'mixedWithout', r.report #> '{sfx,mixedWithout}') END) END AS report,
             r.created_at, r.finished_at,
             ${FINISHED_RENDER} AS finished,
             COALESCE(r.error = ${INTERRUPTED_NOTE}, false) AS interrupted,
             (SELECT e.data FROM project_events e
               WHERE e.project_id = r.project_id AND e.type = ${EVENT.ANIMATION_RENDER_RESUMED} AND e.data ->> 'renderId' = r.id::text
                 AND e.created_at >= COALESCE(r.started_at, r.created_at)
               ORDER BY e.created_at DESC LIMIT 1) AS resumed,
             EXISTS (SELECT 1 FROM storyboards s WHERE s.id = r.storyboard_id AND s.status = 'APPROVED') AS current_board
        FROM animation_renders r JOIN projects p ON p.id = r.project_id
       WHERE p.episode_id IN (${idList}) AND p.kind = 'EPISODE_STORY'
         AND ${WHOLE_RENDER}
       ORDER BY r.project_id, ${FINISHED_RENDER}, r.created_at DESC, r.id DESC`,
    // V4: the Autopilot's newest action on each member since it came to its status (an escalation open, a render passed).
    // KI-510: with whether its owner went on from its hold: "Render it again" on a failed render (render_again), or, on
    // a finished one the Judge only advised on, "I will re-plan it" (replan, KI-968). KI-984: and with when they sent
    // it back with their words, until they keep it instead, there or on a hold about its new render (storyFix).
    db.$queryRaw<ActionRow[]>`
      SELECT a.project_id, a.data, a.message, a.created_at,
             (a.data ->> 'action' = 'ESCALATED' AND a.data ->> 'code' = 'render-failed' AND a.went_on) AS render_again,
             (a.data ->> 'action' = 'ADVISED' AND a.data ->> 'gate' = 'ANIMATION' AND a.went_on) AS replan,
             (SELECT CASE WHEN r.data ->> 'action' = 'CHANGE' THEN r.created_at END
                FROM project_events h
                JOIN project_events r ON r.project_id = h.project_id AND r.type = ${EPISODE_RESUMED}
                                     AND r.data ->> 'escalationId' = h.id::text
               WHERE h.project_id = a.frame_project_id AND h.type = ${EPISODE_ESCALATED}
                 AND COALESCE(r.data ->> 'by', '') <> 'director' AND r.created_at >= a.status_changed_at
                 AND (h.data ->> 'key' LIKE ${MEMBER_ESCALATED_KEY} || a.project_id::text || ':%'
                      OR (r.data ->> 'action' = 'ACCEPT'
                          AND h.data ->> 'key' ~ ('^story-render(-budget)?:' || a.project_id::text || ':')))
               ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS fix_asked_at
        FROM (SELECT n.*, EXISTS (
                SELECT 1 FROM project_events h JOIN project_events r ON r.project_id = h.project_id AND r.type = ${EPISODE_RESUMED} AND r.data ->> 'escalationId' = h.id::text
                 WHERE h.project_id = n.frame_project_id AND h.type = ${EPISODE_ESCALATED} AND h.data ->> 'key' = ${MEMBER_ESCALATED_KEY} || n.project_id::text || ':' || n.id::text
                   AND r.data ->> 'action' = 'CONTINUE' AND COALESCE(r.data ->> 'by', '') <> 'director') AS went_on
                FROM (SELECT DISTINCT ON (e.project_id) e.project_id, e.id, e.data, e.message, e.created_at, ep.frame_project_id, p.status_changed_at
                        FROM project_events e JOIN projects p ON p.id = e.project_id JOIN episodes ep ON ep.id = p.episode_id
                       WHERE p.episode_id IN (${idList}) AND e.type = ${EVENT.AUTOPILOT_ACTION} AND e.created_at >= p.status_changed_at
                       ORDER BY e.project_id, e.created_at DESC, e.id DESC) n) a`,
    // KI-23: the frame renders moving: queued again after a restart stopped one (its job's note), or where the running
    // attempt resumed (its EPISODE_FRAME_RESUMED since it started).
    db.$queryRaw<{ project_id: string; status: string; interrupted: boolean; resumed: unknown }[]>`
      SELECT j.project_id, j.status::text AS status, (j.checkpoint ->> 'interrupted') IS NOT NULL AS interrupted,
             (SELECT e.data FROM project_events e
               WHERE e.project_id = j.project_id AND e.job_id = j.id AND e.type = ${EVENT.EPISODE_FRAME_RESUMED} AND e.created_at >= j.started_at
               ORDER BY e.created_at DESC LIMIT 1) AS resumed
        FROM jobs j
       WHERE j.project_id IN (${frameList}) AND j.type = 'EPISODE_FRAME_RENDER' AND j.status IN ('QUEUED', 'RUNNING')`,
    // KI-519: the APPROVED episodes' uploads (their frame projects' publications), newest first (the order in which the
    // Operations page's alerts take the latest one).
    approved.length
      ? db.publication.findMany({
          where: { projectId: { in: approved.map((e) => e.frameProjectId) } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })
      : Promise.resolve([]),
    // KI-976: the stories at their narration's check, and whether the whole of the script they are recorded from (the
    // newest approved one) has a full run: the Voice page's own rule for what its approval takes.
    db.$queryRaw<{ project_id: string; full_run: boolean }[]>`
      SELECT s.project_id,
             EXISTS (SELECT 1 FROM voice_runs v
                      WHERE v.project_id = s.project_id AND v.script_id = s.id AND v.kind = 'FULL') AS full_run
        FROM (SELECT DISTINCT ON (x.project_id) x.project_id, x.id FROM scripts x JOIN projects p ON p.id = x.project_id
               WHERE p.episode_id IN (${idList}) AND p.kind = 'EPISODE_STORY' AND p.status = 'VOICE_REVIEW'
                 AND x.status = 'APPROVED'
               ORDER BY x.project_id, x.version DESC) s`,
  ]);
  const named = new Map<string, { at: Date; stories: NamedStory[] }>();
  const statusAt = new Map<string, Date>();
  const resumedAt = new Map<string, Date>();
  const escalation = new Map<string, { at: Date; data: EpisodeEscalatedData }>();
  const waiting = new Map<string, WaitingData>();
  const answers = new Map<string, { data: unknown; createdAt: Date }[]>();
  const cards: { projectId: string; pronunciationId: string; term: string }[] = [];
  for (const ev of events) {
    if (ev.type === EPISODE_PRONUNCIATIONS_NEEDED) {
      const d = PronunciationCard.safeParse(ev.data);
      if (d.success) cards.push(...d.data.names);
    } else if (ev.type === EPISODE_NAMED_STORIES) {
      const d = NamedStoriesData.safeParse(ev.data);
      if (d.success) named.set(ev.project_id, { at: ev.created_at, stories: d.data.stories });
    } else if (ev.type === EPISODE_STATUS_CHANGED) statusAt.set(ev.project_id, ev.created_at);
    else if (ev.type === EPISODE_RESUMED) resumedAt.set(ev.project_id, ev.created_at);
    else if (ev.type === KEPT_STORY) answers.set(ev.project_id, [...(answers.get(ev.project_id) ?? []), { data: ev.data, createdAt: ev.created_at }]);
    else if (ev.type === EPISODE_DIRECTOR_WAITING) {
      const w = waitingData(ev.data, ev.created_at);
      if (w) waiting.set(ev.project_id, w);
    } else {
      const d = EpisodeEscalatedData.safeParse(ev.data);
      if (d.success) escalation.set(ev.project_id, { at: ev.created_at, data: d.data });
    }
  }
  // KI-992: a story whose whole storyboard was approved as a preview stands at its approved storyboard.
  const members = await atTheirBoard(db, stored);
  // The newest card's names that still wait (one more statement, only when a card names any), each since the first card
  // that asked for it (KI-976): a new card is made of every name still open whenever one more is left, and the wait of
  // one story's names does not begin again because another story's are left too.
  const asked = cards.map((c) => Prisma.sql`${c.pronunciationId}::uuid`);
  const waits = cards.length
    ? await db.$queryRaw<{ id: string; since: Date | null }[]>`
        SELECT v.id,
               (SELECT min(e.created_at) FROM project_events e
                 WHERE e.project_id IN (${frameList}) AND e.type = ${EPISODE_PRONUNCIATIONS_NEEDED}
                   AND e.data -> 'names' @> jsonb_build_array(jsonb_build_object('pronunciationId', v.id::text)))
                 AS since
          FROM voice_pronunciations v
         WHERE v.id IN (${Prisma.join(asked)}) AND v.status <> 'APPROVED'`
    : [];
  const open = new Map(waits.map((w) => [w.id, w.since]));
  const names = new Map<string, string[]>();
  const namesAt = new Map<string, Date>();
  for (const c of cards) {
    if (!open.has(c.pronunciationId)) continue;
    names.set(c.projectId, [...(names.get(c.projectId) ?? []), c.term]);
    const since = open.get(c.pronunciationId);
    const first = namesAt.get(c.projectId);
    if (since && (!first || since < first)) namesAt.set(c.projectId, since);
  }
  const renderOf = new Map<string, { latest: RenderRow | null; finished: RenderRow | null }>();
  for (const r of renders) {
    const cur = renderOf.get(r.project_id) ?? { latest: null, finished: null };
    if (r.finished) cur.finished = r;
    if (!cur.latest || r.created_at > cur.latest.created_at) cur.latest = r;
    renderOf.set(r.project_id, cur);
  }
  const orderOf = new Map(episodes.map((e) => [e.id, e.orderVersion]));
  const running = new Set(jobs.filter((j) => j.running > 0).map((j) => j.project_id));
  const queued = new Set(jobs.filter((j) => j.queued > 0).map((j) => j.project_id));
  const moving = new Map<string, { running: boolean; queued: boolean }>();
  for (const j of jobs) {
    const m = moving.get(j.episode_id) ?? { running: false, queued: false };
    moving.set(j.episode_id, { running: m.running || j.running > 0, queued: m.queued || j.queued > 0 });
  }
  // KI-993: what each project's queued job waits for while a service is down, and when it is tried again: the journey
  // says it once for the episode when it holds up every story it waits for.
  const held = new Map(jobs.flatMap((j) => ((words) => (words ? [[j.project_id, { words, at: j.retry_at!.getTime() }] as const] : []))(awayOf(j, now))));
  return {
    episodes,
    candidates: group(candidates, (c) => c.episodeId),
    // The current running order only.
    segments: group(
      segments.filter((s) => s.orderVersion === orderOf.get(s.episodeId)),
      (s) => s.episodeId,
    ),
    stories: new Map(
      [...group(members.filter((p) => p.kind === 'EPISODE_STORY'), (p) => p.episodeId!)].map(([id, rows]) => [
        id,
        // working: a job of it is running (a queued one no worker has taken is not work); queued: one waits to run (a
        // failed story's retry, say). waitsForYou: nothing of a story waits for the owner on its own yet (the Director
        // decides its gates).
        rows.map((p): EpisodeJourneyStory => ({ projectId: p.id, status: p.status, failedFromStatus: p.failedFromStatus, working: running.has(p.id), queued: queued.has(p.id), waitsForYou: false, away: held.get(p.id) ?? null })),
      ]),
    ),
    spend,
    frames: new Map(frames.map((f) => [f.episode_id, mediaUrl(f.id)])),
    named,
    statusAt,
    resumedAt,
    kept: new Map([...answers].map(([id, rows]) => [id, keptFrom(rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()))])),
    escalation,
    waiting,
    jobs: moving,
    topUps: new Map(topUps.filter((t): t is readonly [string, EpisodeOwnerTopUps] => t[1] !== null)),
    mock: new Set(mock.map((m) => m.episode_id)),
    now,
    members: new Map(members.map((m) => [m.id, m])),
    jobTypes: new Map(jobs.map((j) => [j.project_id, { running: (j.running_types ?? []) as JobType[], queued: (j.queued_types ?? []) as JobType[], started: startsOf(j.started), away: awayOf(j, now) }])),
    renders: renderOf,
    frameRestarts: frameRestartsOf(frameJobs),
    actions: new Map(actions.map((a) => [a.project_id, a])),
    names,
    namesAt,
    fullRuns: new Map(voiced.map((v) => [v.project_id, v.full_run])),
    channels: new Map(channels.map((ch) => [ch.id, { name: ch.name, slug: ch.slug, status: ch.status, autonomyLevel: ch.autonomyLevel }])),
    autopilot,
    budgets: new Map(budgets),
    ...uploadsOf(approved, publications, now),
  };
}

/** What a project's lane says while its queued job waits for a service that is down (KI-970; null: none does). */
const awayOf = (j: { retry_at: Date | null; retry_said: string | null }, now: Date): string | null =>
  j.retry_at && serviceAwayWords(j.retry_said, j.retry_at.getTime() - now.getTime());

/** The running jobs' starts of one project as the jobs' statement gives them, by type (KI-976). */
const startsOf = (started: Record<string, { at: number; again: boolean }> | null) =>
  new Map(Object.entries(started ?? {}).map(([t, s]) => [t as JobType, { at: new Date(s.at), again: s.again }]));

/**
 * By APPROVED episode, from its frame project's publications, newest first: its newest one's sentence once it is out
 * (KI-519), and where it stands in the words the episode's page says it in (KI-976: a failed one was said nowhere else).
 */
function uploadsOf(
  approved: readonly EpisodeRow[],
  publications: readonly Prisma.PublicationGetPayload<object>[],
  now: Date,
): Pick<Loaded, 'out' | 'uploads'> {
  const newest = new Map<string, (typeof publications)[number]>();
  for (const p of publications) if (!newest.has(p.projectId)) newest.set(p.projectId, p);
  const out = new Map<string, string>();
  const uploads = new Map<string, EpisodeUploadView>();
  for (const e of approved) {
    const p = newest.get(e.frameProjectId);
    if (!p) continue;
    const said = episodeOutSentence(p, now);
    if (said) out.set(e.id, said);
    const v = publicationView(p, now);
    uploads.set(e.id, { status: v.status, sentence: v.sentence, detail: v.error, at: p.updatedAt.toISOString() });
  }
  return { out, uploads };
}

/** The episode's budget, or null when a grant on it cannot be read (the page says committed is not shown). */
const readBudget = (db: Database, id: string): Promise<EpisodeBudget | null> =>
  episodeBudget(db, id).catch((err: unknown) => {
    if (err instanceof EpisodeBudgetUnreadableError) return null;
    throw err;
  });

// ── The views ────────────────────────────────────────────────────────────────

function decisionView(d: Omit<Prisma.CommissioningDecisionGetPayload<object>, 'evidence'>): CommissioningDecisionView {
  return {
    id: d.id,
    decisionKey: d.decisionKey,
    storyKey: d.storyKey,
    candidateId: d.candidateId,
    projectId: d.projectId,
    storyVersion: d.storyVersion,
    stage: d.stage,
    outcome: d.outcome,
    scores: parsed(Scores, d.scores, {}),
    score: d.score,
    band: (d.band as CommissionBand | null) ?? null,
    hardFailures: parsed(HardFailures, d.hardFailures, []),
    reason: d.reason,
    resolvable: d.resolvable,
    retired: d.retired,
    guideVersion: d.guideVersion,
    judgementId: d.judgementId,
    jobId: d.jobId,
    decidedBy: d.decidedBy,
    createdAt: d.createdAt.toISOString(),
  };
}

function candidateView(c: CandidateRow, decisions: CommissioningDecisionView[]): CandidateView {
  return {
    id: c.id,
    candidateKey: c.candidateKey,
    storyKey: c.storyKey,
    status: c.status,
    title: c.title,
    subjectKey: c.subjectKey,
    hook: c.hook,
    premise: c.premise,
    angle: c.angle,
    evidenceNotes: c.evidenceNotes,
    subject: c.subject,
    era: c.era,
    region: c.region,
    tone: c.tone,
    newEvidence: c.newEvidence,
    risks: parsed(Risks, c.risks, []),
    pitchScores: parsed(Scores, c.pitchScores, {}),
    pitchScore: c.pitchScore,
    probe: c.probe && typeof c.probe === 'object' && Object.keys(c.probe).length ? parsed(PitchProbe.nullable(), c.probe, null) : null,
    rank: c.rank,
    projectId: c.projectId,
    commissionScore: c.commissionScore,
    band: (c.band as CommissionBand | null) ?? null,
    decisions,
  };
}

function segmentView(s: SegmentRow): EpisodeSegmentView {
  return {
    id: s.id,
    orderVersion: s.orderVersion,
    position: s.position,
    role: s.role,
    segmentKey: s.segmentKey,
    storyProjectId: s.storyProjectId,
    candidateId: s.candidateId,
    plannedSec: parsed(PlannedSec, s.plannedSec, { min: 0, max: 0 }),
    durationMs: s.durationMs,
    status: s.status,
    error: s.error,
  };
}

/**
 * What a page plays of a cut (KI-751): its copy to watch, when its master was upscaled (2160p) and the copy was made,
 * else the master itself. Approving uploads the master either way.
 */
export function playedOf(cut: { assetId: string | null; manifest: unknown }): { videoUrl: string | null; watchCopy: boolean } {
  if (!cut.assetId) return { videoUrl: null, watchCopy: false };
  const watch = cutWatchOf(cut.manifest);
  return watch ? { videoUrl: mediaUrl(watch.assetId), watchCopy: true } : { videoUrl: mediaUrl(cut.assetId), watchCopy: false };
}

/** A cut as the page shows it. */
export function cutView(c: Omit<Prisma.EpisodeCutGetPayload<object>, 'manifest'> & { manifest: unknown }): EpisodeCutView {
  return {
    id: c.id,
    version: c.version,
    orderVersion: c.orderVersion,
    status: c.status,
    durationMs: c.durationMs,
    // A 2160p master's copy to watch when it has one (KI-751): the page plays it on a phone.
    videoUrl: playedOf(c).videoUrl,
    srtUrl: c.srtAssetId ? mediaUrl(c.srtAssetId) : null,
    // KI-988: captions burned into the picture are not laid over it a second time; the caption file stays (srtUrl).
    vttUrl: c.vttAssetId && burnKeyOf(c.manifest) === null ? mediaUrl(c.vttAssetId) : null,
    chapters: parsed(Chapters, c.chapters, []),
    loudness: c.loudness ? parsed(EpisodeLoudness.nullable(), c.loudness, null) : null,
    qaReportId: c.qaReportId,
    finalJudgementId: c.finalJudgementId,
    rejectedBy: c.rejectedBy,
    rejectionReason: c.rejectionReason,
    rejectionTarget: c.rejectionTarget,
    createdAt: c.createdAt.toISOString(),
    finishedAt: c.finishedAt?.toISOString() ?? null,
  };
}

/** The episode's stories' titles, by candidate key (a hold names them by title). */
const titlesOf = (candidates: readonly Pick<CandidateRow, 'candidateKey' | 'title'>[]) => Object.fromEntries(candidates.map((c) => [c.candidateKey, c.title]));

/**
 * The open hold in the owner's words (ownerHold: the sentence naming each story by title, the raw reason for the
 * "Details" fold, each choice labelled with what it does and what it may spend), from its escalation's message and
 * choices (the hold reason alone when it has none). `money`: the figures its words say from the episode's own facts
 * (what the whole episode is expected to cost, what "Make the rest" starts); without them those words are left out.
 */
export function openHoldOf(
  e: Pick<EpisodeRow, 'holdReason' | 'heldAt'>,
  escalation: { data: EpisodeEscalatedData } | undefined,
  titles: Record<string, string>,
  named: readonly Pick<NamedStory, 'named' | 'line'>[],
  money: HoldMoney = {},
): EpisodeOpenHoldView | null {
  if (!e.holdReason) return null;
  const kind = escalation?.data.kind ?? holdKindOf(e.holdReason);
  const code = escalation?.data.code ?? null;
  const raw = escalation?.data.choices ?? [];
  const hold = ownerHold({ kind, code, message: escalation?.data.message ?? holdSentenceOf(e.holdReason), choices: raw, titles, named: Object.fromEntries(named.map((s) => [s.named, s.line])) }, { ...HOLD_ESTIMATES, ...money });
  // KI-910: a hold about one story's render ("member-escalated:<the story's project>:<event>") links to its Animation page.
  // KI-984: and so do the holds that a "Fix this" on it can come to.
  const about = heldStoryOf(escalation?.data.key);
  const member = code === 'render-escalated' || code === 'render-failed' || about?.again ? about?.projectId : undefined;
  return {
    kind,
    code,
    storyHref: member ? `/projects/${member}/animation` : null,
    storyProjectId: member ?? null,
    sentence: hold.sentence,
    details: hold.details,
    message: escalation?.data.message ?? null,
    choices: hold.choices,
    at: e.heldAt?.toISOString() ?? null,
    atGate1: kind === 'pitch' && raw.length === 0,
  };
}

/** A story the owner named, as it stands: being looked for again (LOOKING, while the hold does not ask about it). */
export function namedView(s: NamedStory, hold: EpisodeOpenHoldView | null): EpisodeNamedStoryView {
  const asks = hold?.choices.some((c) => c.named === s.named) ?? false;
  return {
    named: s.named,
    line: s.line,
    status: s.status,
    key: s.key,
    swapped: s.swapped,
    sentence: ownerNamedSentence(s, { message: hold?.message ?? null, asks }),
    lookedAgain: s.lookedAgain,
    looking: s.status === 'LOOKING' && !asks,
  };
}

/** What is actually moving on the episode, for its journey (deriveEpisodeJourney's activity). */
function activityOf(e: EpisodeRow, l: Loaded, hold: EpisodeOpenHoldView | null): EpisodeActivity {
  const jobs = l.jobs.get(e.id) ?? { running: false, queued: false };
  const changed = Math.max((l.statusAt.get(e.frameProjectId) ?? e.createdAt).getTime(), l.resumedAt.get(e.frameProjectId)?.getTime() ?? 0);
  const named = l.named.get(e.frameProjectId)?.stories ?? [];
  const looking = e.status === 'PITCHED' && named.some((s) => namedView(s, hold).looking);
  const more = e.status === 'PITCHED' && !!l.topUps.get(e.id)?.pending;
  return { ...jobs, fresh: l.now.getTime() - changed < FRESH_MS, finding: looking ? 'LOOKING' : more ? 'MORE' : null, out: l.out.get(e.id) ?? null, upload: l.uploads.get(e.id) ?? null };
}

/** The stories to pick: the owner's named ones first (pinned, in the owner's order), then the pitch's by rank. Struck and dropped ones are left out. */
export function picksOf(candidates: readonly Pick<CandidateView, 'candidateKey' | 'title' | 'hook' | 'region' | 'era' | 'rank' | 'status'>[], named: readonly NamedStory[]): EpisodePickView[] {
  const pinned = new Map(named.filter((s) => s.status === 'PINNED' && s.key).map((s) => [s.key!, s.named]));
  return candidates
    .filter((c) => c.status !== 'REJECTED' && c.status !== 'DROPPED')
    .map((c) => ({ key: c.candidateKey, title: c.title, hook: c.hook, place: c.region, year: c.era, rank: c.rank, status: c.status, named: pinned.get(c.candidateKey) ?? null, pinned: pinned.has(c.candidateKey) }))
    .sort((a, b) => (a.pinned ? a.named! : Number.POSITIVE_INFINITY) - (b.pinned ? b.named! : Number.POSITIVE_INFINITY) || a.rank - b.rank);
}

/**
 * The episode's spend against its cap, with (KI-278) what is committed (the Director's budget: spent plus what the open
 * members may still spend) and what it is expected to cost in all (an estimate, expectedTotalUsdOf) while it is open.
 */
function costOf(e: Pick<EpisodeRow, 'id' | 'episodeCapUsd'>, spend: Loaded['spend'], money: { budget?: EpisodeBudget | null; expectedUsd?: number | null } = {}): EpisodeCost {
  const s = spend.get(e.id) ?? { spent: 0, estimated: false, unpriced: 0 };
  const cap = num(e.episodeCapUsd);
  const committed = money.budget ? cents(Math.max(money.budget.committedUsd, s.spent)) : null;
  return { spentUsd: s.spent, capUsd: cap, capSource: 'episode', capError: null, committedUsd: committed, expectedTotalUsd: money.expectedUsd ?? null, over: s.spent > cap, enforced: true, includesEstimates: s.estimated, unpricedCalls: s.unpriced };
}

/** The open episode's expected total from its lanes and its budget (null: closed, or its budget cannot be read). */
function expectedOf(e: EpisodeRow, l: Loaded, lanes: readonly { projectId: string | null; lane: Pick<StoryLane, 'steps'> }[]): number | null {
  const budget = l.budgets.get(e.id);
  if (!budget) return null;
  return expectedTotalUsdOf({
    spentUsd: l.spend.get(e.id)?.spent ?? 0,
    storiesTarget: e.storiesTarget,
    lanes: lanes.map((x) => ({ projectId: x.projectId, left: x.lane.steps.filter((st) => st.state !== 'DONE').map((st) => st.step as StoryLaneStep) })),
    budget,
  });
}

function episodeView(e: EpisodeRow, l: Loaded, extra: { decisions?: Map<string, CommissioningDecisionView[]>; cuts?: EpisodeCutView[] } = {}): EpisodeView {
  const settings = EpisodeSettings.safeParse(e.settings);
  return {
    id: e.id,
    channel: e.channel,
    guide: e.channelGuide,
    format: e.format as EpisodeView['format'],
    status: e.status,
    theme: e.theme,
    logline: e.logline,
    whyItWorks: e.whyItWorks,
    storiesTarget: e.storiesTarget,
    pilot: settings.success ? settings.data.pilot : false,
    runtimeMinutes: settings.success ? settings.data.runtimeMinutes : { min: 0, max: 0 },
    storyCapUsd: num(e.storyCapUsd),
    episodeCapUsd: num(e.episodeCapUsd),
    orderVersion: e.orderVersion,
    replacementsUsed: e.replacementsUsed,
    repitchesUsed: e.repitchesUsed,
    hold: e.holdReason ? { reason: e.holdReason, at: e.heldAt?.toISOString() ?? null } : null,
    themeDecision: e.themeDecidedBy && e.themeDecidedAt ? { decidedBy: e.themeDecidedBy, decidedAt: e.themeDecidedAt.toISOString(), reason: e.themeReason } : null,
    oneStoryFirst: e.oneStoryFirst,
    firstStory: firstStoryState(e, titled(e, l), l.kept.get(e.frameProjectId)),
    frameProjectId: e.frameProjectId,
    candidates: (l.candidates.get(e.id) ?? []).map((c) => candidateView(c, extra.decisions?.get(c.id) ?? [])),
    segments: (l.segments.get(e.id) ?? []).map(segmentView),
    cuts: extra.cuts ?? [],
    createdBy: e.createdBy,
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
  };
}

const journeyOf = (e: EpisodeRow, view: EpisodeView, l: Loaded, hold: EpisodeOpenHoldView | null): Journey =>
  deriveEpisodeJourney({ episode: view, stories: l.stories.get(view.id) ?? [], left: null, activity: activityOf(e, l, hold) });

/**
 * The episode's stories under the title each has now (KI-995): its project's, where it has one, which its owner may
 * have changed. The pitch list (candidateView) keeps the title the story was pitched with.
 */
const titled = (e: EpisodeRow, l: Loaded): CandidateRow[] =>
  (l.candidates.get(e.id) ?? []).map((c) => ({ ...c, title: (c.projectId && l.members.get(c.projectId)?.title) || c.title }));

/** The episode's stories' titles by candidate key and by the segment key that tells each (the wait sentence names them). */
function storyTitles(e: EpisodeRow, l: Loaded): StoryTitles {
  const candidates = titled(e, l);
  const byId = new Map(candidates.map((c) => [c.id, c.title]));
  const segments = (l.segments.get(e.id) ?? []).flatMap((s) => (s.candidateId && byId.has(s.candidateId) ? [[s.segmentKey, byId.get(s.candidateId)!] as const] : []));
  return { ...titlesOf(candidates), ...Object.fromEntries(segments) };
}

/** The Director's newest wait sentence, while the episode is not held and still at the status it was written for (V5). */
const waitingOf = (e: EpisodeRow, l: Loaded) => waitingViewOf(e, l.waiting.get(e.frameProjectId) ?? null, storyTitles(e, l), l.now);

/** The open hold of a listed episode, as its escalation alone says it (`money`: the figures moneyHoldOf adds). */
const holdOf = (e: EpisodeRow, l: Loaded, money: HoldMoney = {}) =>
  openHoldOf(e, l.escalation.get(e.frameProjectId), titlesOf(titled(e, l)), l.named.get(e.frameProjectId)?.stories ?? [], money);

/**
 * The open hold of a listed episode with the money its words say. A budget hold says what the whole episode is expected
 * to cost by the estimate the page's budget and "Make the rest" read (expectedOf, on the same lanes), so the two can
 * never name different figures. The stop after the first story says what "Make the rest" starts (the research of every
 * other story) and, where only the owner starts a story's paid steps, about what then runs by itself. The lanes read
 * nothing of a hold's words (its choices about a named story alone), so the ones built on the hold as first read are
 * the ones the page shows.
 */
function moneyHoldOf(e: EpisodeRow, view: EpisodeView, l: Loaded): EpisodeOpenHoldView | null {
  const hold = holdOf(e, l);
  const money = holdMoneyOf(e, view, l, hold);
  return money ? holdOf(e, l, money) : hold;
}

/** The money an open hold's words say (null: its words say none), from the hold as first read. */
function holdMoneyOf(e: EpisodeRow, view: EpisodeView, l: Loaded, hold: EpisodeOpenHoldView | null): HoldMoney | null {
  if (hold?.kind === 'budget' && hold.code === 'budget') return { expectedTotalUsd: expectedOf(e, l, lanesOf(e, journeyOf(e, view, l, hold), l)) };
  if (hold?.kind === 'first-watch') {
    const restStories = storiesToStart(e.storiesTarget, l.candidates.get(e.id) ?? [], l.kept.get(e.frameProjectId) ?? []);
    const channel = l.channels.get(e.channelId) ?? null;
    const active = !!channel && channel.status === 'ACTIVE';
    const ownerStarts = active && (!l.autopilot || effectiveLevel(channel.autonomyLevel) === 'L0');
    // KI-1008: one story asked for next is looked at by the Judge once it is rendered, and is then watched; only after
    // the last one does the episode go on to its own last steps.
    const nextLaterUsd = !ownerStarts ? null : restStories > 1 ? STEP_ESTIMATES_USD.JUDGE : restLaterUsdOf(restStories);
    // Its share alone was the only figure of a whole story in that question, and a story usually costs about twice that.
    const nextTotalUsd = STORY_ESTIMATE_USD;
    if (ownerStarts) return { restStories, nextLaterUsd, nextTotalUsd, restLaterUsd: restLaterUsdOf(restStories) };
    // Where the studio takes a story's steps itself, the tap for one story starts them all, and its question says so.
    return { restStories, nextLaterUsd, nextTotalUsd, ...(active ? { nextRunsOn: true } : {}) };
  }
  return null;
}

/**
 * KI-937: the estimates the open holds of these episodes are said with, the same as their own pages read them
 * (HOLD_ESTIMATES and moneyHoldOf's figures), for the Needs-you cards (the attention queue's `holdMoney`): a card and
 * the episode's page never name different figures for one hold. One reading for them all (loadRows).
 */
export async function episodeHoldEstimates(db: Database, ids: readonly string[], o: EpisodeViewOptions = {}): Promise<Map<string, HoldChoiceEstimates>> {
  const out = new Map<string, HoldChoiceEstimates>();
  const wanted = [...new Set(ids)].filter((id) => UUID.test(id));
  if (!wanted.length) return out;
  const rows = await db.episode.findMany({ where: { id: { in: wanted }, holdReason: { not: null } }, include: EPISODE_INCLUDE });
  if (!rows.length) return out;
  const l = await loadRows(db, rows, o);
  for (const e of l.episodes) out.set(e.id, { ...HOLD_ESTIMATES, ...holdMoneyOf(e, episodeView(e, l), l, holdOf(e, l)) });
  return out;
}

// ── V4: the episode as a progress view ──────────────────────────────────────

/**
 * A member's escalation open now: the Autopilot's newest action since the member came to its status is ESCALATED (the
 * Autopilot's own state() reads it so), classified by its code.
 */
export function escalationOf(a: Pick<ActionRow, 'data' | 'message' | 'created_at'> | undefined): { kind: EscalationKind; message: string; at: Date } | null {
  const d = (a?.data ?? null) as ActionData | null;
  if (!a || d?.action !== 'ESCALATED') return null;
  return { kind: classifyEscalation({ code: d.code ?? null, key: d.key ?? null, judgementId: d.judgementId ?? null, message: a.message }), message: a.message, at: a.created_at };
}

/** The key prefix of the Director's hold for a member's escalation (modules/judge steps/common.ts MEMBER_ESCALATED). */
const MEMBER_ESCALATED_KEY = 'member-escalated:';

/**
 * The story (or the frame) a hold of the Director's asks about, by the hold's key: a member's escalation, or (KI-984,
 * `again`) one that a render again its owner asked for came to: it cannot start, it needs more than the story's share,
 * or its new video was not made and the earlier one is offered (modules/judge steps/common.ts: STORY_RENDER,
 * STORY_RENDER_BUDGET, FIRST_WATCH_BUDGET, STORY_EARLIER), or it cannot be asked for from the episode at all
 * (steps/first-story.ts FIRST_WATCH_REFUSED: "make the change on the story's own page", which needs the way there).
 */
const HELD_STORY = /^(member-escalated|story-render|story-render-budget|first-watch-budget|first-watch-refused|story-earlier):([0-9a-f-]{36}):/;
export function heldStoryOf(key: string | null | undefined): { projectId: string; again: boolean } | null {
  const m = HELD_STORY.exec(key ?? '');
  return m ? { projectId: m[2]!, again: m[1] !== 'member-escalated' } : null;
}

/**
 * A member's escalation for a step that stopped with an error, as it stands for the owner (KI-511): not theirs any more
 * once the step is being done again — the member has a job queued or running, or a render newer than the escalation
 * that has not failed (rendered again from the Animation page, say), or the owner answered its hold with "Render it
 * again" (KI-510: its Autopilot renders it at its next look). Nor is any escalation from before they sent the finished
 * render back with their words (`fixAsked`, KI-984): they answered it, and its new render is next. Any other escalation
 * is as escalationOf read it.
 */
export function standingEscalation(
  esc: { kind: EscalationKind; message: string; at: Date } | null,
  f: {
    jobsActive: boolean;
    render: { status: string; createdAt: Date } | null;
    renderAgain: boolean;
    fixAsked?: boolean;
  },
): { kind: EscalationKind; message: string; at: Date } | null {
  if (f.fixAsked) return null;
  if (!esc || !FAILED_ESCALATIONS.has(esc.kind)) return esc;
  if (f.jobsActive || f.renderAgain) return null;
  if (f.render && f.render.createdAt.getTime() > esc.at.getTime() && f.render.status !== 'FAILED' && f.render.status !== 'CANCELLED') return null;
  return esc;
}

/** The Judge passed the member's newest render as its segment (the Autopilot's newest action records it). */
const passedRender = (a: Pick<ActionRow, 'data'> | undefined): boolean => {
  const d = (a?.data ?? null) as ActionData | null;
  return d?.action === 'APPROVED' && d.gate === 'ANIMATION' && d.segment === true;
};

/**
 * Whether the open hold is about this story, outside a question about the running order (which offers to replace any
 * story): the one story its REPLACE choice would replace, else the story its sentence names by key (the Director's
 * sentences say `K3 "<title>"`; KI-373).
 */
export function heldOver(esc: (Pick<EpisodeEscalatedData, 'kind' | 'message'> & { choices?: readonly { action: string; candidateKey?: string | undefined }[] }) | null | undefined, key: string | null): boolean {
  if (!esc || !key || esc.kind === 'order') return false;
  const replaces = [...new Set((esc.choices ?? []).filter((c) => c.action === 'REPLACE' && c.candidateKey).map((c) => c.candidateKey))];
  if (replaces.length === 1) return replaces[0] === key;
  return new RegExp(`(?<![A-Za-z0-9])${key}(?![0-9])`).test(esc.message);
}

/** One member's facts that wait for the owner, as needsYouOf reads them. */
export interface MemberNeedFacts {
  /** The story's lane number (null: the presenter's parts). */
  n: number | null;
  title: string;
  projectId: string;
  escalation: { kind: EscalationKind; message: string; at: Date } | null;
  names: readonly string[];
  /**
   * KI-656: the story's step nobody but its owner takes now (L0, or the Autopilot off), as its lane says it (absent or
   * null: none, or one the open hold, or a stop of "Make one story first", already asks for).
   */
  step?: StoryOwnerStep | null;
  /** KI-976: since when its names wait, and since when its step does (absent or null: not known). */
  namesSince?: Date | null;
  stepSince?: Date | null;
  /** KI-976: the open hold is this member's escalation: the hold's own card asks it, so the escalation makes none. */
  asked?: boolean;
}

const quoted = (title: string) => `“${title}”`;
/** A member's escalations for a step that stopped with an error: said by the step, never by the error (KI-369). */
const FAILED_ESCALATIONS: ReadonlySet<EscalationKind> = new Set(['job-failed', 'render-failed', 'judge-unavailable']);
const lowerFirst = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s);
/** The first sentence of the Autopilot's message, said plainly (no codes, keys or status names). */
const firstSentence = (message: string, titles: StoryTitles) => {
  const one = (message.split(/(?<=[.!?])\s+|\n/)[0] ?? message).replace(/(\d[\d.,]*)\s*USD\b/g, '$$$1');
  return ownerWaitSentence(one.length > 220 ? `${one.slice(0, 219).trim()}…` : one, titles);
};

/**
 * The second line of a story's step in Needs you: the step that failed, named (never its error, KI-369), and for a
 * failed animation or narration which button goes on from what is already paid (KI-968, KI-970); what becomes of a
 * finished animation its owner said they would re-plan (KI-968); why a narration at its check is still to be recorded
 * (KI-976); why a script is not to be approved yet (KI-974). Null: nothing more to say.
 */
function stepDetail(step: StoryOwnerStep, title: string): string | null {
  const you = EPISODE_PROGRESS_WORDS.you;
  if (step.kind === 'DECIDE') return you.decide.later;
  if (step.kind === 'START' && step.record) return you.record.why;
  if (step.kind === 'APPROVE' && step.fix) return you.fix.why;
  if (step.kind !== 'RETRY') return null;
  const failed = storyStepFailedSentence(step.job, quoted(title));
  if (step.job === 'VOICE') return `${failed} ${you.retryVoice}`;
  return step.job === 'ANIMATION_RENDER' ? `${failed} ${you.retryRender}` : failed;
}

/**
 * What waits for the owner on this episode (§4.2 "Needs you"): the episode's own gate or hold first (answered on this
 * page; an L0 frame hold, L0-FRAME, on the frame's own page, which its link opens), then the names to check (on each
 * member's voice page), each member's escalation (on its project), and at L0 each story's step only its owner takes
 * (KI-656: "“<title>”: approve its script", in lane order, linked to the page and tab where it is done; KI-658: a step
 * of theirs that failed, "“<title>”: try its narration again", linked to where it is tried again). KI-976: each of a
 * member's says its project, since when it waits, and the card it makes on Home (episodeWaitsOf reads them). What the
 * open hold asks makes no card of its own: the hold has one.
 */
export function needsYouOf(f: {
  status: EpisodeStatus;
  hold: (Pick<EpisodeOpenHoldView, 'sentence' | 'at'> & Partial<Pick<EpisodeOpenHoldView, 'code'>>) | null;
  /** The frame project: an L0 frame hold links to its page (absent: none is linked). */
  frameProjectId?: string;
  /** KI-976: the story or the presenter's lines the hold is about (absent or null: the episode as a whole). */
  holdAbout?: string | null;
  finding: boolean;
  members: readonly MemberNeedFacts[];
  titles?: StoryTitles;
}): EpisodeNeedView[] {
  const w = EPISODE_PROGRESS_WORDS.needs;
  const out: EpisodeNeedView[] = [];
  const about = f.holdAbout ? { projectId: f.holdAbout } : {};
  const frameStep = f.hold && f.frameProjectId ? frameHoldStepOf(f.hold.code) : null;
  if (f.hold && frameStep) out.push({ kind: 'HOLD', title: w.hold, detail: f.hold.sentence, story: null, href: frameHoldHref(frameStep, f.frameProjectId!), action: w.frameStep[frameStep], since: f.hold.at, ...about });
  // KI-937 (H2): a failed step of the presenter's that could not be tried again from here is tried again on their page.
  else if (f.hold && f.frameProjectId && f.hold.code === 'frame-retry-refused') out.push({ kind: 'HOLD', title: w.hold, detail: f.hold.sentence, story: null, href: `/projects/${f.frameProjectId}`, action: w.frameAction, since: f.hold.at, ...about });
  else if (f.hold) out.push({ kind: 'HOLD', title: w.hold, detail: f.hold.sentence, story: null, href: null, action: w.answerAction, since: f.hold.at, ...about });
  else if (f.status === 'PITCHED' && !f.finding) out.push({ kind: 'GATE_1', title: w.gate1, detail: null, story: null, href: null, action: w.answerAction, since: null });
  else if (f.status === 'AWAITING_APPROVAL') out.push({ kind: 'GATE_2', title: w.gate2, detail: null, story: null, href: null, action: w.watchAction, since: null });
  if (CLOSED_EPISODE_STATUSES.includes(f.status)) return out;
  // KI-976: the Director's hold for names (its code) asks for these, a story's and the presenter's alike, and is asked
  // again whenever one more is left. Once the owner said "Go on" with a name undecided, its own card asks for it.
  const namesHeld = f.hold?.code === 'names';
  for (const m of f.members) {
    if (!m.names.length) continue;
    const title = m.n === null ? lowerFirst(EPISODE_PROGRESS_WORDS.frame.title) : quoted(m.title);
    out.push({
      kind: 'NAMES',
      title: m.names.length === 1 ? w.names.one.replace('{title}', title) : w.names.many.replace('{n}', String(m.names.length)).replace('{title}', title),
      detail: m.names.join(' · '),
      story: m.n,
      // Straight to the names, each with what the pronunciation pass proposed for it (KI-370).
      href: `/projects/${m.projectId}/voice?tab=pronunciation`,
      action: w.namesAction,
      since: m.namesSince?.toISOString() ?? null,
      projectId: m.projectId,
      ...(namesHeld ? {} : { card: episodeNeedCard({ names: true }) }),
    });
  }
  for (const m of f.members) {
    if (!m.escalation || (m.escalation.kind === 'pronunciation' && m.names.length)) continue;
    const said = EPISODE_PROGRESS_WORDS.escalation[m.escalation.kind] ?? EPISODE_PROGRESS_WORDS.escalation.other!;
    out.push({
      kind: m.n === null ? 'FRAME' : 'STORY',
      title: `${m.n === null ? EPISODE_PROGRESS_WORDS.frame.title : quoted(m.title)}: ${lowerFirst(said)}`,
      // A step that failed is named; its error (an ffmpeg log, a provider's message) is never shown (KI-369).
      detail: FAILED_ESCALATIONS.has(m.escalation.kind) ? failedStepSentence(m.escalation.message, m.n === null ? null : quoted(m.title), m.n === null) : firstSentence(m.escalation.message, f.titles ?? {}),
      story: m.n,
      href: `/projects/${m.projectId}`,
      action: m.n === null ? w.frameAction : w.storyAction,
      since: m.escalation.at.toISOString(),
      projectId: m.projectId,
      ...(m.asked ? {} : { card: episodeNeedCard({ escalation: m.escalation.kind }) }),
    });
  }
  // KI-656: at L0 a story waiting for its owner's step was listed nowhere (its lane said the Judge had it). KI-658: nor
  // was one whose step failed: it is theirs to try again, the step that stopped named (its error never shown, KI-369).
  for (const m of f.members) {
    if (m.n === null || !m.step) continue;
    const detail = stepDetail(m.step, m.title);
    out.push({
      kind: 'STEP',
      title: `${quoted(m.title)}: ${storyOwnerWords(m.step)}`,
      detail,
      story: m.n,
      href: storyStepHref(m.step, m.projectId),
      action: storyStepAction(m.step),
      since: m.stepSince?.toISOString() ?? null,
      projectId: m.projectId,
      card: episodeNeedCard({ step: m.step }),
    });
  }
  return out;
}

/**
 * KI-656: the step a story's lane asks of its owner (L0), as Needs you lists it: none while the open hold is about the
 * story (heldOver; its lane says the hold), nor for the story a stop of "Make one story first" asks about (`stopped`:
 * read its script, watch it), whose own card asks for it then. KI-968: but a render that failed is listed beside them.
 * Their card asks whether to keep the finished video; trying the failed render again carries on from what it had paid
 * for, and nothing on that card says or does it.
 */
export function listedStep(x: { lane: Pick<StoryLane, 'you'>; held: boolean; projectId: string | null }, stopped: string | null): StoryOwnerStep | null {
  const step = x.lane.you;
  if (!step || x.projectId === null) return null;
  const asked = x.held || x.projectId === stopped;
  return !asked || (step.kind === 'RETRY' && step.job === 'ANIMATION_RENDER') ? step : null;
}

/** One lane with the facts it was said from. */
interface LaneFacts {
  n: number;
  title: string;
  era: string | null;
  projectId: string | null;
  candidate: CandidateRow | null;
  member: MemberRow | null;
  segment: SegmentRow | null;
  lane: StoryLane;
  escalation: ReturnType<typeof escalationOf>;
  names: string[];
  held: boolean;
  /** KI-976: since when the step its lane asks of its owner waits (null: the lane asks none). */
  stepSince: Date | null;
  /** KI-976: when the work its lane says began (null: none runs, or its start is not known). */
  started: string | null;
}

/**
 * KI-976: when the work a lane says is being done began: of its animation when that is what runs, else of the job that
 * has run the longest. A job that had been worked on before says so: the time is its newest try's, not the work's.
 */
function startedOf(
  jobs: { started: Map<JobType, { at: Date; again: boolean }> } | undefined,
  now: Date,
  o: { firstRender?: boolean } = {},
): string | null {
  if (!jobs?.started.size) return null;
  const render = jobs.started.get('ANIMATION_RENDER') ?? null;
  const job = render ?? [...jobs.started.values()].reduce((a, b) => (b.at < a.at ? b : a));
  return startedWords(job.at, now, { again: job.again, firstRender: !!render && !!o.firstRender });
}

/**
 * KI-976: since when a story's step waits for its owner: since its failed animation ended, or since the finished one
 * they said they would make again did; for any other step (a gate, a step to start, one that failed the story) since
 * the story came to the status it is at.
 */
function stepSinceOf(step: StoryOwnerStep | undefined, member: MemberRow | null, render: RenderRow | null): Date | null {
  if (!step) return null;
  const came = member?.statusChangedAt ?? null;
  const ofRender = step.kind === 'DECIDE' || (step.kind === 'RETRY' && step.job === 'ANIMATION_RENDER');
  return ofRender ? (render?.finished_at ?? render?.created_at ?? came) : came;
}

/** The stories' lanes, in the journey's order (the running order once there is one, rank before), each from its facts. */
function lanesOf(e: EpisodeRow, journey: Journey, l: Loaded): LaneFacts[] {
  const candidates = l.candidates.get(e.id) ?? [];
  const storySegments = (l.segments.get(e.id) ?? []).filter((s) => s.role === 'STORY');
  const storyIds = (l.stories.get(e.id) ?? []).map((s) => s.projectId);
  const rendering = (id: string) => (l.jobTypes.get(id)?.running.includes('ANIMATION_RENDER') ?? false) || l.renders.get(id)?.latest?.status === 'RUNNING';
  const esc = e.holdReason ? l.escalation.get(e.frameProjectId)?.data : undefined;
  // KI-656: nobody but the owner moves the stories on (L0, or the Autopilot off): each lane says the step that is theirs.
  // The story made one story first goes ahead of the episode's waits until "Make the rest", as its Autopilot reads it.
  const owner = ownerMovesStories(e.status, l.channels.get(e.channelId) ?? null, l.autopilot);
  const ahead = e.oneStoryFirst && !e.restStartedAt ? e.firstStoryProjectId : null;
  return journey.lanes.map((jl) => {
    const projectId = jl.projectId;
    const c = (projectId ? candidates.find((x) => x.projectId === projectId) : candidates.find((x) => x.projectId === null && x.title === jl.title && (x.status === 'RESEARCHING' || x.status === 'ACCEPTED'))) ?? null;
    const member = projectId ? (l.members.get(projectId) ?? null) : null;
    const segment = storySegments.find((s) => (projectId !== null && s.storyProjectId === projectId) || (c !== null && s.candidateId === c.id)) ?? null;
    const jobs = projectId ? l.jobTypes.get(projectId) : undefined;
    const renders = projectId ? l.renders.get(projectId) : undefined;
    // KI-968: "Make the rest" kept story 1's finished render: a newer one that had failed by then asks nothing of its
    // owner any more. The lane told them to try it again, at its price, until the running order took the kept one.
    // KI-1008: and so does an answer that asked for one story next, for the story it kept.
    const answered = projectId !== null && projectId === e.firstStoryProjectId ? e.restStartedAt : null;
    const keptAt = l.kept.get(e.frameProjectId)?.find((k) => k.projectId === projectId)?.at ?? answered;
    const last = renders?.latest ?? null;
    const moot = !!keptAt && !!renders?.finished && last?.status === 'FAILED' && last.created_at < keptAt;
    const render = moot ? renders.finished : last;
    // … and the finished one is done with, whatever the Judge advised on it.
    const kept = !!keptAt && !!render?.finished && render.created_at < keptAt;
    // KI-659: the lane reads the render of the story's current storyboard. Once a new storyboard is approved, the
    // finished render of the one it replaced (the pilot's story 1, voiced and planned again) is not its animation: its
    // lane asks for the new render ("start its animation"), not "The Judge is watching the animation".
    const animation = render?.current_board ? render : null;
    const action = projectId ? l.actions.get(projectId) : undefined;
    // KI-984: sent back with their words, and no render was asked for since: its new one waits for its turn.
    const asked = action?.fix_asked_at ?? null;
    const ended = animation?.status === 'SUCCEEDED' || animation?.status === 'FAILED';
    const again = !!asked && !!animation && ended && animation.created_at < asked;
    const escalation = standingEscalation(escalationOf(action), {
      jobsActive: !!jobs && (jobs.running.length > 0 || jobs.queued.length > 0),
      render: render ? { status: render.status, createdAt: render.created_at } : null,
      renderAgain: !!action?.render_again,
      // Answered for good, while its new render waits, runs and is judged: one written after their words stands.
      fixAsked: !!asked && action!.created_at < asked,
    });
    // Advice written before this render was asked for is about the one before it: the Judge has this one.
    const replan = !!animation && !!action?.replan && action.created_at >= animation.created_at;
    const names = projectId ? (l.names.get(projectId) ?? []) : [];
    const held = heldOver(esc, c?.candidateKey ?? null);
    const lane = storyLaneOf({
      n: jl.n,
      episodeStatus: e.status,
      status: member?.status ?? null,
      failedFromStatus: member?.failedFromStatus ?? null,
      scriptTurnedDown: member?.scripts[0]?.status === 'REJECTED',
      scriptFails: member?.scripts[0]?.status === 'IN_REVIEW' && !member.scripts[0].qualityPassed,
      running: jobs?.running ?? [],
      queued: jobs?.queued ?? [],
      render: animation ? { status: animation.status, passed: passedRender(action), resumed: animation.status === 'RUNNING' ? resumedOf(animation.resumed) : null, interrupted: animation.status === 'QUEUED' && animation.interrupted, replan, kept, again } : null,
      away: jobs?.away ?? null,
      segment: segment ? { status: segment.status } : null,
      otherRendering: projectId !== null && storyIds.some((id) => id !== projectId && rendering(id)),
      escalation: escalation ? { kind: escalation.kind } : null,
      names: names.length,
      held,
      ...(projectId !== null && l.fullRuns.has(projectId) ? { hasFullRun: l.fullRuns.get(projectId)! } : {}),
      empty: c === null && projectId === null,
      ...(owner ? { owner, ahead: projectId !== null && projectId === ahead } : {}),
    });
    const started = lane.state === 'WORKING' ? startedOf(jobs, l.now, { firstRender: !renders?.finished }) : null;
    return { n: jl.n, title: member?.title ?? jl.title, era: jl.era, projectId, candidate: c, member, segment, lane, escalation, names, held, stepSince: stepSinceOf(lane.you, member, render), started };
  });
}

/**
 * The presenter's lane's facts: the frame project, its jobs, the running order's connective parts. `held`: the step an
 * L0 frame hold asks the owner for (L0-FRAME; null: none).
 */
function frameOf(e: EpisodeRow, l: Loaded, held: FrameHoldStep | null = null) {
  const member = l.members.get(e.frameProjectId) ?? null;
  const jobs = l.jobTypes.get(e.frameProjectId);
  const parts = (l.segments.get(e.id) ?? []).filter((s) => s.role !== 'STORY');
  const escalation = standingEscalation(escalationOf(l.actions.get(e.frameProjectId)), { jobsActive: !!jobs && (jobs.running.length > 0 || jobs.queued.length > 0), render: null, renderAgain: false });
  const names = l.names.get(e.frameProjectId) ?? [];
  const lane = frameLaneOf({
    episodeStatus: e.status,
    status: member?.status ?? null,
    failedFromStatus: member?.failedFromStatus ?? null,
    running: jobs?.running ?? [],
    queued: jobs?.queued ?? [],
    parts: parts.map((p) => ({ role: p.role, status: p.status })),
    escalation: escalation ? { kind: escalation.kind } : null,
    names: names.length,
    held,
    away: jobs?.away ?? null,
    ...(l.frameRestarts.get(e.frameProjectId) ?? {}),
  });
  const started = lane.state === 'WORKING' ? startedOf(jobs, l.now) : null;
  return { member, parts, escalation, names, lane, started };
}

/** The episode's own jobs (on its frame) that are its step: the pitch, the assembly, the final check. */
const OWN_JOBS: readonly JobType[] = ['EPISODE_PITCH', 'EPISODE_ASSEMBLE', 'EPISODE_QA'];

/** The progress every read of the episode carries (the cards' and the page's): now, needs you, the lanes, activity. */
function progressCore(e: EpisodeRow, l: Loaded, hold: EpisodeOpenHoldView | null, journey: Journey, waiting: { sentence: string } | null) {
  const lanes = lanesOf(e, journey, l);
  // L0-FRAME: an L0 frame hold asks the owner for a step of the presenter's lines, done on the frame's page.
  const frameHold = hold && isOpen(e.status) ? frameHoldStepOf(hold.code) : null;
  const frame = lanes.length ? frameOf(e, l, frameHold) : null;
  const activity = activityOf(e, l, hold);
  const titles = storyTitles(e, l);
  const channel = l.channels.get(e.channelId) ?? null;
  // KI-656: the story a stop of "Make one story first" asks about (read its script, watch it), while one is open.
  const atStop = hold && isOpen(e.status) && stopOfHold(e.holdReason) ? firstStoryState(e, titled(e, l), l.kept.get(e.frameProjectId)) : null;
  const stopped = atStop?.projectId ?? null;
  // KI-976: the member the open hold asks about: its escalation is the hold's question, already on the hold's card.
  const holdKey = e.holdReason ? l.escalation.get(e.frameProjectId)?.data.key : null;
  const asked = (projectId: string, held = false) => held || heldStoryOf(holdKey)?.projectId === projectId;
  const askedStory = lanes.find((x) => x.projectId !== null && asked(x.projectId, x.held))?.projectId ?? null;
  const holdAbout = frameHold || asked(e.frameProjectId) ? e.frameProjectId : (stopped ?? askedStory);
  const namesSince = (projectId: string) => l.namesAt.get(projectId) ?? null;
  const needsYou = needsYouOf({
    status: e.status,
    hold,
    frameProjectId: e.frameProjectId,
    holdAbout,
    finding: !!activity.finding,
    titles,
    members: [
      ...lanes.flatMap((x) => (x.projectId ? [{ n: x.n, title: x.title, projectId: x.projectId, escalation: x.escalation, names: x.names, namesSince: namesSince(x.projectId), step: listedStep(x, stopped), stepSince: x.stepSince, asked: asked(x.projectId, x.held) }] : [])),
      ...(frame ? [{ n: null, title: EPISODE_PROGRESS_WORDS.frame.title, projectId: e.frameProjectId, escalation: frame.escalation, names: frame.names, namesSince: namesSince(e.frameProjectId), asked: asked(e.frameProjectId) }] : []),
    ],
  });
  const ownJobs = l.jobTypes.get(e.frameProjectId);
  const ownRunning = (ownJobs?.running ?? []).some((t) => OWN_JOBS.includes(t));
  const said = episodeNowOf({
    status: e.status,
    storiesTarget: e.storiesTarget,
    held: hold !== null && isOpen(e.status),
    stop: stopOfHold(e.holdReason),
    frameHold,
    journey: journey.now,
    finding: !!activity.finding,
    ownRunning,
    lanes: lanes.map((x) => ({ n: x.n, title: x.title, at: x.lane.at, state: x.lane.state })),
    frame: frame?.lane ?? null,
    needs: needsYou,
    waiting: waiting?.sentence ?? null,
    channel: channel ? { name: channel.name, status: channel.status } : null,
  });
  // KI-976: when the episode's own step began (the pitch, putting the video together, the final check).
  const ownStarted = ownRunning && said.tone === 'NOW' ? startedOf(ownJobs, l.now) : null;
  const now = ownStarted ? { ...said, started: ownStarted } : said;
  const summary: EpisodeProgressSummaryView = {
    now,
    channelNote: channelNoteOf(e.status, channel, l.autopilot, lanes.length === 0 || lanes.some((x) => x.lane.state !== 'DONE')),
    needsYou,
    stories: lanes.map((x) => ({ n: x.n, title: x.title, step: x.lane.at ? EPISODE_PROGRESS_WORDS.steps[x.lane.at] : null, doing: x.lane.doing, state: x.lane.state, done: x.lane.done, total: x.lane.total, ...(x.started ? { started: x.started } : {}), ...(x.lane.asks ? { asks: x.lane.asks } : {}) })),
    storiesLine: storiesLineOf(lanes.map((x) => x.lane)),
    activity: { running: activity.running, queued: activity.queued },
  };
  return { summary, lanes, frame };
}

/** The page's own rows for the progress view: pictures, narrations, each member's spend, the runtime checks, the order's changes, the budget. */
async function progressRows(db: Database, e: EpisodeRow, l: Loaded) {
  const ids = [...l.members.values()].filter((m) => m.episodeId === e.id || m.id === e.frameProjectId).map((m) => m.id);
  const idList = ids.length ? Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`)) : null;
  const [thumbs, assemblies, spent, scripts, checks, orderEvents, budget] = await Promise.all([
    idList
      ? db.$queryRaw<{ project_id: string; id: string }[]>`
          SELECT DISTINCT ON (a.project_id) a.project_id, a.id FROM media_assets a
           WHERE a.project_id IN (${idList}) AND a.kind = 'IMAGE' AND a.mime_type LIKE 'image/%'
           ORDER BY a.project_id, a.created_at DESC, a.id DESC`
      : Promise.resolve([]),
    idList
      ? db.$queryRaw<{ project_id: string; id: string; total_duration_ms: number }[]>`
          SELECT DISTINCT ON (v.project_id) v.project_id, v.id, v.total_duration_ms FROM voice_assemblies v
           WHERE v.project_id IN (${idList}) AND v.complete AND v.status = 'APPROVED'
           ORDER BY v.project_id, v.created_at DESC, v.id DESC`
      : Promise.resolve([]),
    idList
      ? db.$queryRaw<{ project_id: string; total: string | null }[]>`
          SELECT pc.project_id, SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd, 0))::text AS total FROM provider_calls pc
           WHERE pc.project_id IN (${idList}) GROUP BY pc.project_id`
      : Promise.resolve([]),
    // Each member's approved script's estimated length (the newest version).
    idList
      ? db.$queryRaw<{ project_id: string; estimated_duration_sec: number }[]>`
          SELECT DISTINCT ON (s.project_id) s.project_id, s.estimated_duration_sec FROM scripts s
           WHERE s.project_id IN (${idList}) AND s.status = 'APPROVED' AND s.estimated_duration_sec IS NOT NULL
           ORDER BY s.project_id, s.version DESC`
      : Promise.resolve([]),
    // KI-937: the newest of them, read newest first and put back in the order they were recorded (an episode records a
    // handful: one for each estimate, measurement and check of a running order).
    db.projectEvent
      .findMany({ where: { projectId: e.frameProjectId, type: EPISODE_RUNTIME_CHECKED }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: RUNTIME_CHECKS_READ, select: { id: true, data: true, createdAt: true } })
      .then((rows) => rows.reverse()),
    db.projectEvent.findMany({ where: { projectId: e.frameProjectId, type: { in: [EPISODE_ORDER_SENT_BACK, EPISODE_ORDER_OVERRIDDEN] } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 40, select: { type: true, data: true } }),
    l.budgets.has(e.id) ? Promise.resolve(l.budgets.get(e.id) ?? null) : readBudget(db, e.id),
  ]);
  return {
    thumbs: new Map(thumbs.map((t) => [t.project_id, mediaUrl(t.id)])),
    assemblies: new Map(assemblies.map((a) => [a.project_id, { url: `/api/voice/assemblies/${a.id}/audio`, seconds: Math.round(a.total_duration_ms / 100) / 10 }])),
    spent: new Map(spent.map((x) => [x.project_id, Math.round(num(x.total) * 100) / 100])),
    scripts: new Map(scripts.map((x) => [x.project_id, x.estimated_duration_sec])),
    checks: checks.flatMap((c) => {
      const r = readRecordedCheck(c);
      return r ? [r] : [];
    }),
    orderEvents: orderEvents.map((o) => ({ type: o.type, orderVersion: Number((o.data as { orderVersion?: unknown } | null)?.orderVersion ?? 0) })),
    budget,
  };
}

/** How many of an episode's runtime checks the page reads, the newest (KI-937: it read them all, every few seconds). */
const RUNTIME_CHECKS_READ = 200;

/** Why the running order in force is this one, in the owner's words (its version and the changes recorded on it). */
export function orderWhy(version: number, events: readonly { type: string; orderVersion: number }[]): string {
  const w = EPISODE_PROGRESS_WORDS.order;
  if (events.some((x) => x.type === EPISODE_ORDER_OVERRIDDEN && x.orderVersion === version)) return w.overridden;
  if (version <= 1) return w.first;
  return events.some((x) => x.type === EPISODE_ORDER_SENT_BACK && x.orderVersion === version - 1) ? w.sentBack : w.redone;
}

/**
 * The cost against the cap (§4.2): spent as the cards say it, committed and headroom from the episode's budget (A5a:
 * each open member's cap, grants included), and each member against its own cap; committed is not shown, and why,
 * while the budget cannot be read. Once the episode ended (`ended`: stopped, say) its stories are archived with it: each
 * still in its lanes keeps its number, and only a story it replaced is "A replaced story".
 */
export function budgetViewOf(cost: EpisodeCost, budget: Pick<EpisodeBudget, 'committedUsd' | 'headroomUsd' | 'members'> | null, laneOf: ReadonlyMap<string, number>, expectedUsd: number | null = null, ended = false): EpisodeBudgetView {
  const m = EPISODE_PROGRESS_WORDS.members;
  const members = (budget?.members ?? []).map((x) => {
    const n = laneOf.get(x.projectId) ?? null;
    const story = x.role === 'FRAME' || (x.archived && !ended) ? null : n;
    const label = x.role === 'FRAME' ? m.FRAME : story !== null ? m.STORY.replace('{n}', String(story)) : m.REPLACED;
    return { label, story, spentUsd: x.spentUsd, capUsd: x.capUsd, grantsUsd: x.grantsUsd, ...(x.headroomUsd > 0 ? { asideUsd: x.headroomUsd } : {}) };
  });
  members.sort((a, b) => (a.story ?? (a.label === m.FRAME ? 0 : 99)) - (b.story ?? (b.label === m.FRAME ? 0 : 99)));
  const committed = budget ? Math.max(budget.committedUsd, cost.spentUsd) : null;
  return {
    spentUsd: cost.spentUsd,
    capUsd: cost.capUsd ?? 0,
    committedUsd: committed,
    expectedUsd: budget ? expectedUsd : null,
    headroomUsd: budget ? budget.headroomUsd : null,
    over: cost.over,
    includesEstimates: cost.includesEstimates,
    unpricedCalls: cost.unpricedCalls,
    members,
    unreadable: budget ? null : EPISODE_PROGRESS_WORDS.budgetUnreadable,
  };
}

/** A part's planned seconds: the middle of its range. */
const plannedMid = (s: SegmentRow) => {
  const p = parsed(PlannedSec, s.plannedSec, { min: 0, max: 0 });
  return Math.round((p.min + p.max) / 2);
};

/**
 * KI-988: by finished render, the lighter copy the page plays of it (storyCaptionPreviews; none when that cannot be
 * read, and the page plays the videos themselves). The finished stories of an open episode that have no copy yet are
 * named to `makePreviews`; not one whose storyboard was replaced, as another render of it is coming.
 */
async function storyCopies(
  db: Database,
  e: EpisodeRow,
  renders: readonly RenderRow[],
  o: EpisodeViewOptions,
): Promise<StoryPreviews['stored']> {
  const asked = renders.map((r) => ({ renderId: r.id, projectId: r.project_id }));
  const none: StoryPreviews = { stored: new Map(), missing: [] };
  const { stored, missing } = await storyCaptionPreviews(db, asked).catch(() => none);
  const current = new Set(renders.filter((r) => r.current_board).map((r) => r.id));
  const wanted = missing.filter((m) => current.has(m.renderId));
  if (wanted.length && isOpen(e.status)) o.makePreviews?.(wanted);
  return stored;
}

/** The page's progress view: the summary's, with each story's picture, media, spend and length, the frame, the order, the runtime and the cost. */
async function progressPage(db: Database, e: EpisodeRow, view: EpisodeView, l: Loaded, hold: EpisodeOpenHoldView | null, journey: Journey, waiting: { sentence: string } | null, o: EpisodeViewOptions): Promise<EpisodeProgressView> {
  const { summary, lanes, frame } = progressCore(e, l, hold, journey, waiting);
  const made = lanes.flatMap((x) => (x.projectId ? (l.renders.get(x.projectId)?.finished ?? []) : []));
  const [rows, copies] = await Promise.all([progressRows(db, e, l), storyCopies(db, e, made, o)]);
  const budgetOf = new Map((rows.budget?.members ?? []).map((m) => [m.projectId, m]));
  const estimate = [...rows.checks].reverse().find((c) => c.check.stage === 'ESTIMATE')?.check ?? null;
  const measured = [...rows.checks].reverse().find((c) => c.check.stage !== 'ESTIMATE')?.check ?? null;

  const stories: EpisodeStoryProgressView[] = lanes.map((x, i) => {
    const p = x.projectId;
    const finished = p ? (l.renders.get(p)?.finished ?? null) : null;
    const inEpisode = x.segment?.status === 'RENDERED' && !!x.segment.assetId;
    const report = (finished?.report ?? null) as { durationMs?: unknown; narrationOffsetMs?: unknown } | null;
    const renderMs = inEpisode && x.segment!.durationMs ? x.segment!.durationMs : typeof report?.durationMs === 'number' ? report.durationMs : null;
    const offsetMs = inEpisode && x.segment!.narrationOffsetMs !== null ? x.segment!.narrationOffsetMs : typeof report?.narrationOffsetMs === 'number' ? report.narrationOffsetMs : 0;
    const assemblyId = finished?.voice_assembly_id ?? null;
    const videoAsset = inEpisode ? x.segment!.assetId! : (finished?.asset_id ?? null);
    // KI-988: the lighter copy, when what is played is the render it was made of.
    const copy = finished && videoAsset === finished.asset_id ? copies.get(finished.id) : undefined;
    const narration = p ? (rows.assemblies.get(p) ?? null) : null;
    const key = x.candidate?.candidateKey ?? null;
    const measuredSec = key ? (measured?.stories.find((s) => s.key === key)?.sec ?? null) : null;
    const estimatedSec = (p ? rows.scripts.get(p) : undefined) ?? (key ? (estimate?.stories.find((s) => s.key === key)?.sec ?? null) : null);
    const runtime: EpisodeStoryProgressView['runtime'] =
      renderMs !== null && videoAsset ? { seconds: Math.round(renderMs / 1000), basis: 'ANIMATION' } : narration ? { seconds: Math.round(narration.seconds), basis: 'NARRATION' } : measuredSec !== null ? { seconds: Math.round(measuredSec), basis: 'NARRATION' } : estimatedSec !== null ? { seconds: Math.round(estimatedSec), basis: 'ESTIMATE' } : null;
    const member = p ? budgetOf.get(p) : undefined;
    return {
      ...summary.stories[i]!,
      projectId: p,
      era: x.era,
      place: x.candidate?.region || null,
      steps: x.lane.steps,
      thumbnailUrl: p ? (rows.thumbs.get(p) ?? null) : null,
      needsYou: x.lane.state === 'YOU' ? x.lane.doing : null,
      held: x.held,
      spentUsd: p ? (member?.spentUsd ?? rows.spent.get(p) ?? 0) : null,
      capUsd: member?.capUsd ?? (p ? num(e.storyCapUsd) : null),
      runtime,
      narration,
      video: videoAsset
        ? {
            url: mediaUrl(copy?.assetId ?? videoAsset),
            ...(copy ? { fullUrl: mediaUrl(videoAsset) } : {}),
            seconds: renderMs !== null ? Math.round(renderMs / 1000) : null,
            inEpisode,
            captions:
              assemblyId && !copy
                ? { timelineUrl: `/api/voice/assemblies/${assemblyId}/timeline`, narrationOffsetMs: offsetMs ?? 0 }
                : null,
            soundNote: soundNoteOf(finished?.report ?? null),
          }
        : null,
      href: p ? `/projects/${p}` : null,
    };
  });

  let frameView: EpisodeFrameProgressView | null = null;
  if (frame) {
    let before = 0;
    const segments = l.segments.get(e.id) ?? [];
    const labels = new Map<string, string>();
    for (const s of segments) {
      if (s.role === 'STORY') before++;
      else labels.set(s.id, partLabel(s.role, before));
    }
    const fm = budgetOf.get(e.frameProjectId);
    frameView = {
      title: EPISODE_PROGRESS_WORDS.frame.title,
      steps: frame.lane.steps,
      state: frame.lane.state,
      doing: frame.lane.doing,
      done: frame.lane.done,
      total: frame.lane.total,
      ...(frame.started ? { started: frame.started } : {}),
      parts: frame.parts.map((s, i) => ({ label: labels.get(s.id) ?? EPISODE_PROGRESS_WORDS.frame.parts[s.role], state: frame.lane.parts[i] ?? 'TODO', seconds: s.durationMs ? Math.round(s.durationMs / 1000) : null, videoUrl: s.status === 'RENDERED' && s.assetId ? mediaUrl(s.assetId) : null })),
      spentUsd: fm?.spentUsd ?? rows.spent.get(e.frameProjectId) ?? 0,
      capUsd: fm?.capUsd ?? null,
      narration: rows.assemblies.get(e.frameProjectId) ?? null,
    };
  }

  // The running order in force, each part as long as it is measured, else planned.
  const segments = l.segments.get(e.id) ?? [];
  let order: EpisodeOrderView | null = null;
  if (segments.length) {
    let before = 0;
    const parts = segments.map((s) => {
      if (s.role === 'STORY') {
        const k = lanes.findIndex((x) => x.segment?.id === s.id);
        const story = k >= 0 ? stories[k]! : null;
        before++;
        const seconds = s.durationMs ? Math.round(s.durationMs / 1000) : (story?.runtime?.seconds ?? plannedMid(s));
        const state = s.status === 'RENDERED' ? 'DONE' : s.status === 'FAILED' ? 'FAILED' : story?.steps.at(-1)?.state === 'TODO' ? 'TODO' : (story?.state ?? 'TODO');
        return { label: story?.title ?? partLabel('STORY', before - 1), story: story?.n ?? null, seconds, measured: !!s.durationMs || story?.runtime?.basis === 'NARRATION' || story?.runtime?.basis === 'ANIMATION', state, videoUrl: s.status === 'RENDERED' && s.assetId ? mediaUrl(s.assetId) : null } satisfies EpisodeOrderView['parts'][number];
      }
      const part = frameView?.parts[frame!.parts.findIndex((x) => x.id === s.id)];
      return { label: part?.label ?? partLabel(s.role, before), story: null, seconds: s.durationMs ? Math.round(s.durationMs / 1000) : plannedMid(s), measured: !!s.durationMs, state: part?.state ?? 'TODO', videoUrl: part?.videoUrl ?? null } satisfies EpisodeOrderView['parts'][number];
    });
    order = { version: e.orderVersion, why: orderWhy(e.orderVersion, rows.orderEvents), parts, totalSec: parts.reduce((n, p) => n + p.seconds, 0) };
  }

  const win = view.runtimeMinutes.max > 0 ? { minSec: view.runtimeMinutes.min * 60, maxSec: view.runtimeMinutes.max * 60 } : null;
  const checkFacts: RuntimeCheckFact[] = rows.checks.map((c) => ({ stage: c.check.stage, totalSec: c.check.totalSec, action: c.check.action, window: c.check.window, at: c.createdAt.toISOString() }));
  const cut = [...view.cuts].reverse().find((c) => c.durationMs && (c.status === 'READY' || c.status === 'APPROVED')) ?? null;
  const runtime = runtimeOf(win, checkFacts, cut ? { seconds: Math.round(cut.durationMs! / 1000), at: cut.finishedAt ?? cut.createdAt } : null);
  const laneOf = new Map(lanes.flatMap((x) => (x.projectId ? [[x.projectId, x.n] as const] : [])));
  const budget = budgetViewOf(costOf(e, l.spend), rows.budget, laneOf, expectedOf(e, l, lanes), CLOSED_EPISODE_STATUSES.includes(e.status));
  const progress = { ...summary, stories, frame: frameView, order, runtime, budget };
  return { ...progress, shows: sectionsOf(progress, { status: e.status, cuts: view.cuts.length }) };
}

function summaryOf(e: EpisodeRow, l: Loaded): EpisodeSummaryView {
  const view = episodeView(e, l);
  const hold = moneyHoldOf(e, view, l);
  const settings = EpisodeSettings.safeParse(e.settings);
  const topic = settings.success ? (settings.data.topic ?? null) : null;
  const waiting = waitingOf(e, l);
  const journey = journeyOf(e, view, l, hold);
  const core = progressCore(e, l, hold, journey, waiting);
  return {
    id: e.id,
    channel: e.channel,
    status: e.status,
    title: episodeTitle(e),
    theme: e.theme || null,
    topic,
    storiesTarget: e.storiesTarget,
    pilot: view.pilot,
    open: isOpen(e.status),
    hold: hold ? { sentence: hold.sentence, at: hold.at } : null,
    ...(l.uploads.has(e.id) ? { upload: l.uploads.get(e.id)! } : {}),
    waiting,
    journey,
    frameUrl: l.frames.get(e.id) ?? null,
    cost: costOf(e, l.spend, { budget: l.budgets.get(e.id) ?? null, expectedUsd: expectedOf(e, l, core.lanes) }),
    href: `/episodes/${e.id}`,
    since: (l.statusAt.get(e.frameProjectId) ?? e.createdAt).toISOString(),
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
    mock: l.mock.has(e.id),
    progress: core.summary,
  };
}

/**
 * GET /api/episodes: open episodes first, then the newest first (open: every open one, and only them; otherwise the
 * open ones and the newest closed ones, `closed` at most). Episodes of internal channels are never listed.
 */
export async function loadEpisodeSummaries(db: Database, o: { open?: boolean; closed?: number } & EpisodeViewOptions = {}): Promise<EpisodeSummaryView[]> {
  const notInternal = { channel: { internal: false } } satisfies Prisma.EpisodeWhereInput;
  const [open, closed] = await Promise.all([
    db.episode.findMany({ where: { ...notInternal, status: { notIn: [...CLOSED_EPISODE_STATUSES] } }, include: EPISODE_INCLUDE, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    o.open ? Promise.resolve([] as EpisodeRow[]) : db.episode.findMany({ where: { ...notInternal, status: { in: [...CLOSED_EPISODE_STATUSES] } }, include: EPISODE_INCLUDE, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: o.closed ?? 20 }),
  ]);
  const l = await loadRows(db, [...open, ...closed], o);
  return l.episodes.map((e) => summaryOf(e, l));
}

/** How many stories the owner asked the studio to suggest, as the episode's settings keep it (null: not asked, the writer's own count). */
export function suggestOf(settings: unknown): number | null {
  const n = (settings as { suggest?: unknown } | null)?.suggest;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

/** GET /api/episodes/:id: the episode as its page shows it (a 404 for none, or one of an internal channel). */
export async function loadEpisodePage(db: Database, id: string, o: EpisodeViewOptions = {}): Promise<EpisodePageView> {
  const e = UUID.test(id) ? await db.episode.findUnique({ where: { id }, include: { ...EPISODE_INCLUDE, channel: { select: { id: true, slug: true, name: true, internal: true } } } }) : null;
  if (!e || e.channel.internal) throw new NotFoundError('Episode', id);
  const row: EpisodeRow = { ...e, channel: { id: e.channel.id, slug: e.channel.slug, name: e.channel.name } };
  // KI-937: the page reads nothing of a decision's evidence, and of a cut's manifest (every segment it was made of)
  // only its copy to watch (playedOf) and its burned captions (cutView, KI-988): neither is loaded whole for a page
  // that is read every few seconds.
  const [l, ledger, cutRows, watches, channel, firstDefault] = await Promise.all([
    loadRows(db, [row], o),
    db.commissioningDecision.findMany({ where: { episodeId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], omit: { evidence: true } }),
    db.episodeCut.findMany({ where: { episodeId: id }, orderBy: { version: 'asc' }, omit: { manifest: true } }),
    db.$queryRaw<{ id: string; watch: unknown; burn: unknown }[]>`
      SELECT c.id, c.manifest -> 'watch' AS watch, c.manifest -> 'captionBurn' AS burn
        FROM episode_cuts c WHERE c.episode_id = ${id}::uuid`,
    db.channel.findUniqueOrThrow({ where: { id: row.channelId }, select: { status: true } }),
    row.status === 'PITCHED' || row.status === 'PITCHING' ? oneStoryFirstDefault(db, row.channelId) : Promise.resolve(false),
  ]);
  const decisions = new Map<string, CommissioningDecisionView[]>();
  for (const d of ledger) {
    if (!d.candidateId) continue;
    const list = decisions.get(d.candidateId) ?? [];
    list.push(decisionView(d));
    decisions.set(d.candidateId, list);
  }
  const watchOf = new Map(watches.map((w) => [w.id, { watch: w.watch, captionBurn: w.burn }]));
  const cuts = cutRows.map((c) => ({ ...c, manifest: watchOf.get(c.id) ?? {} }));
  const view = episodeView(row, l, { decisions, cuts: cuts.map(cutView) });
  const settings = EpisodeSettings.safeParse(row.settings);
  const openHold = moneyHoldOf(row, view, l);
  const namedStories = l.named.get(row.frameProjectId)?.stories ?? [];
  const named = namedStories.map((s) => namedView(s, openHold));
  const waiting = waitingOf(row, l);
  const journey = journeyOf(row, view, l, openHold);
  const progress = await progressPage(db, row, view, l, openHold, journey, waiting, o);
  return {
    ...view,
    topic: settings.success ? (settings.data.topic ?? null) : null,
    brief: settings.success ? (settings.data.brief ?? null) : null,
    asked: settings.success ? (settings.data.named ?? []) : [],
    suggest: suggestOf(row.settings),
    topUps: l.topUps.get(row.id) ?? null,
    channelStatus: channel.status,
    named,
    picks: picksOf(view.candidates, namedStories),
    openHold,
    waiting,
    journey,
    cost: costOf(row, l.spend, { budget: l.budgets.get(row.id) ?? null, expectedUsd: progress.budget.expectedUsd }),
    frameUrl: l.frames.get(row.id) ?? null,
    since: (l.statusAt.get(row.frameProjectId) ?? row.createdAt).toISOString(),
    mock: l.mock.has(row.id),
    progress,
    oneStoryFirstDefault: firstDefault,
  };
}
