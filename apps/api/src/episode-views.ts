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
  ownerHold,
  ownerNamedSentence,
  deriveEpisodeJourney,
  scaledEpisodeCapUsd,
  scaledRuntimeWindow,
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
  type EpisodeView,
  type Journey,
} from '@docengine/core';
import { channelConfigById } from '@docengine/channel';
import { Prisma, type Database } from '@docengine/database';
import { EPISODE_DIRECTOR_WAITING, EPISODE_NAMED_STORIES, NamedStoriesData, STEP_ESTIMATES_USD, capsFor, effectiveLevel, ownerTopUps, type NamedStory } from '@docengine/judge';
import { NotFoundError } from '@docengine/pipeline';
import { z } from 'zod';
import { waitingData, waitingViewOf, type StoryTitles, type WaitingData } from './episode-words.ts';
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
  const message = !autopilot
    ? `The studio's autopilot is switched off, so once you tap Start the stories of this episode wait for you at every step.`
    : effective === 'L0'
      ? `${name} is set to L0 (you approve every step), so once you tap Start its stories wait for you at every step. Set it to L1 on the channel page to have the episode made on its own up to the finished video, which still waits for your approval.`
      : null;
  return { level: effective, autopilot, runsOnItsOwn: message === null, message };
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
      counts.push({ stories: n, runtimeMinutes: scaledRuntimeWindow(format, n), episodeCapUsd: scaledEpisodeCapUsd(production.episodeCapUsd, format, n)!, pilot: n < count });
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

// ── The episodes' rows ───────────────────────────────────────────────────────

const EPISODE_INCLUDE = {
  channel: { select: { id: true, slug: true, name: true } },
  channelGuide: { select: { id: true, version: true } },
} as const satisfies Prisma.EpisodeInclude;
type EpisodeRow = Prisma.EpisodeGetPayload<{ include: typeof EPISODE_INCLUDE }>;
type CandidateRow = Prisma.EpisodeCandidateGetPayload<object>;
type SegmentRow = Prisma.EpisodeSegmentGetPayload<object>;

interface EventRow {
  project_id: string;
  type: string;
  data: unknown;
  created_at: Date;
}

/** What the owner's paid hold choices may spend: a story's research as the Autopilot estimates it, a pitch, one more look. */
export const HOLD_ESTIMATES = { researchUsd: STEP_ESTIMATES_USD.RESEARCH, pitchUsd: PITCH_ESTIMATE_USD, lookUsd: LOOK_AGAIN_ESTIMATE_USD };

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
  escalation: Map<string, { at: Date; data: EpisodeEscalatedData }>;
  /** By frame project: the Director's newest wait sentence for the episode (EPISODE_DIRECTOR_WAITING, V5). */
  waiting: Map<string, WaitingData>;
  /** By episode: whether a job of it (its frame or a story) is running, or queued with none running for it. */
  jobs: Map<string, { running: boolean; queued: boolean }>;
  /** By episode (PITCHED): the owner's asks for more stories (ownerTopUps). */
  topUps: Map<string, EpisodeOwnerTopUps>;
  mock: Set<string>;
  now: Date;
}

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
 * The rows of these episodes (already read with EPISODE_INCLUDE): eight more statements, whatever their number, and
 * for each pitched one its owner's asks for more stories (ownerTopUps: one open pitch a channel at most).
 */
async function loadRows(db: Database, episodes: EpisodeRow[]): Promise<Loaded> {
  const now = new Date();
  const empty: Loaded = { episodes, candidates: new Map(), segments: new Map(), stories: new Map(), spend: new Map(), frames: new Map(), named: new Map(), statusAt: new Map(), resumedAt: new Map(), escalation: new Map(), waiting: new Map(), jobs: new Map(), topUps: new Map(), mock: new Set(), now };
  if (episodes.length === 0) return empty;
  const ids = episodes.map((e) => e.id);
  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  const frameList = Prisma.join(episodes.map((e) => Prisma.sql`${e.frameProjectId}::uuid`));
  const [candidates, segments, projects, jobs, spend, frames, events, mock, topUps] = await Promise.all([
    db.episodeCandidate.findMany({ where: { episodeId: { in: ids } }, orderBy: [{ rank: 'asc' }, { candidateKey: 'asc' }] }),
    db.episodeSegment.findMany({ where: { episodeId: { in: ids }, status: { not: 'SUPERSEDED' } }, orderBy: [{ orderVersion: 'asc' }, { position: 'asc' }] }),
    db.project.findMany({
      where: { episodeId: { in: ids }, kind: 'EPISODE_STORY' },
      select: { id: true, episodeId: true, status: true, failedFromStatus: true },
    }),
    // The jobs moving or waiting to move, by project: the episode's frame and its stories.
    db.$queryRaw<{ episode_id: string; project_id: string; running: number; queued: number }[]>`
      SELECT p.episode_id, p.id AS project_id, (count(*) FILTER (WHERE j.status = 'RUNNING'))::int AS running, (count(*) FILTER (WHERE j.status = 'QUEUED'))::int AS queued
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
        WHERE e.project_id IN (${frameList}) AND e.type IN (${EPISODE_NAMED_STORIES}, ${EPISODE_STATUS_CHANGED}, ${EPISODE_RESUMED})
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
        ORDER BY e.project_id, e.created_at DESC, e.id DESC)`,
    db.$queryRaw<{ episode_id: string }[]>`
      SELECT DISTINCT p.episode_id FROM jobs j JOIN projects p ON p.id = j.project_id
       WHERE p.episode_id IN (${idList}) AND j.is_mock`,
    Promise.all(episodes.filter((e) => e.status === 'PITCHED').map(async (e) => [e.id, await ownerTopUps(db, e.id)] as const)),
  ]);
  const named = new Map<string, { at: Date; stories: NamedStory[] }>();
  const statusAt = new Map<string, Date>();
  const resumedAt = new Map<string, Date>();
  const escalation = new Map<string, { at: Date; data: EpisodeEscalatedData }>();
  const waiting = new Map<string, WaitingData>();
  for (const ev of events) {
    if (ev.type === EPISODE_NAMED_STORIES) {
      const d = NamedStoriesData.safeParse(ev.data);
      if (d.success) named.set(ev.project_id, { at: ev.created_at, stories: d.data.stories });
    } else if (ev.type === EPISODE_STATUS_CHANGED) statusAt.set(ev.project_id, ev.created_at);
    else if (ev.type === EPISODE_RESUMED) resumedAt.set(ev.project_id, ev.created_at);
    else if (ev.type === EPISODE_DIRECTOR_WAITING) {
      const w = waitingData(ev.data, ev.created_at);
      if (w) waiting.set(ev.project_id, w);
    } else {
      const d = EpisodeEscalatedData.safeParse(ev.data);
      if (d.success) escalation.set(ev.project_id, { at: ev.created_at, data: d.data });
    }
  }
  const orderOf = new Map(episodes.map((e) => [e.id, e.orderVersion]));
  const running = new Set(jobs.filter((j) => j.running > 0).map((j) => j.project_id));
  const queued = new Set(jobs.filter((j) => j.queued > 0).map((j) => j.project_id));
  const moving = new Map<string, { running: boolean; queued: boolean }>();
  for (const j of jobs) {
    const m = moving.get(j.episode_id) ?? { running: false, queued: false };
    moving.set(j.episode_id, { running: m.running || j.running > 0, queued: m.queued || j.queued > 0 });
  }
  return {
    episodes,
    candidates: group(candidates, (c) => c.episodeId),
    // The current running order only.
    segments: group(
      segments.filter((s) => s.orderVersion === orderOf.get(s.episodeId)),
      (s) => s.episodeId,
    ),
    stories: new Map(
      [...group(projects, (p) => p.episodeId!)].map(([id, rows]) => [
        id,
        // working: a job of it is running (a queued one no worker has taken is not work); queued: one waits to run (a
        // failed story's retry, say). waitsForYou: nothing of a story waits for the owner on its own yet (the Director
        // decides its gates).
        rows.map((p): EpisodeJourneyStory => ({ projectId: p.id, status: p.status, failedFromStatus: p.failedFromStatus, working: running.has(p.id), queued: queued.has(p.id), waitsForYou: false })),
      ]),
    ),
    spend,
    frames: new Map(frames.map((f) => [f.episode_id, mediaUrl(f.id)])),
    named,
    statusAt,
    resumedAt,
    escalation,
    waiting,
    jobs: moving,
    topUps: new Map(topUps.filter((t): t is readonly [string, EpisodeOwnerTopUps] => t[1] !== null)),
    mock: new Set(mock.map((m) => m.episode_id)),
    now,
  };
}

// ── The views ────────────────────────────────────────────────────────────────

function decisionView(d: Prisma.CommissioningDecisionGetPayload<object>): CommissioningDecisionView {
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

function cutView(c: Prisma.EpisodeCutGetPayload<object>): EpisodeCutView {
  return {
    id: c.id,
    version: c.version,
    orderVersion: c.orderVersion,
    status: c.status,
    durationMs: c.durationMs,
    videoUrl: c.assetId ? mediaUrl(c.assetId) : null,
    srtUrl: c.srtAssetId ? mediaUrl(c.srtAssetId) : null,
    vttUrl: c.vttAssetId ? mediaUrl(c.vttAssetId) : null,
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
 * choices (the hold reason alone when it has none).
 */
export function openHoldOf(
  e: Pick<EpisodeRow, 'holdReason' | 'heldAt'>,
  escalation: { data: EpisodeEscalatedData } | undefined,
  titles: Record<string, string>,
  named: readonly Pick<NamedStory, 'named' | 'line'>[],
): EpisodeOpenHoldView | null {
  if (!e.holdReason) return null;
  const kind = escalation?.data.kind ?? holdKindOf(e.holdReason);
  const code = escalation?.data.code ?? null;
  const raw = escalation?.data.choices ?? [];
  const hold = ownerHold({ kind, code, message: escalation?.data.message ?? holdSentenceOf(e.holdReason), choices: raw, titles, named: Object.fromEntries(named.map((s) => [s.named, s.line])) }, HOLD_ESTIMATES);
  return {
    kind,
    code,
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
  return { ...jobs, fresh: l.now.getTime() - changed < FRESH_MS, finding: looking ? 'LOOKING' : more ? 'MORE' : null };
}

/** The stories to pick: the owner's named ones first (pinned, in the owner's order), then the pitch's by rank. Struck and dropped ones are left out. */
export function picksOf(candidates: readonly Pick<CandidateView, 'candidateKey' | 'title' | 'hook' | 'region' | 'era' | 'rank' | 'status'>[], named: readonly NamedStory[]): EpisodePickView[] {
  const pinned = new Map(named.filter((s) => s.status === 'PINNED' && s.key).map((s) => [s.key!, s.named]));
  return candidates
    .filter((c) => c.status !== 'REJECTED' && c.status !== 'DROPPED')
    .map((c) => ({ key: c.candidateKey, title: c.title, hook: c.hook, place: c.region, year: c.era, rank: c.rank, status: c.status, named: pinned.get(c.candidateKey) ?? null, pinned: pinned.has(c.candidateKey) }))
    .sort((a, b) => (a.pinned ? a.named! : Number.POSITIVE_INFINITY) - (b.pinned ? b.named! : Number.POSITIVE_INFINITY) || a.rank - b.rank);
}

function costOf(e: Pick<EpisodeRow, 'id' | 'episodeCapUsd'>, spend: Loaded['spend']): EpisodeCost {
  const s = spend.get(e.id) ?? { spent: 0, estimated: false, unpriced: 0 };
  const cap = num(e.episodeCapUsd);
  return { spentUsd: s.spent, capUsd: cap, capSource: 'episode', capError: null, committedUsd: null, expectedTotalUsd: null, over: s.spent > cap, enforced: true, includesEstimates: s.estimated, unpricedCalls: s.unpriced };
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

/** The episode's stories' titles by candidate key and by the segment key that tells each (the wait sentence names them). */
function storyTitles(e: EpisodeRow, l: Loaded): StoryTitles {
  const candidates = l.candidates.get(e.id) ?? [];
  const byId = new Map(candidates.map((c) => [c.id, c.title]));
  const segments = (l.segments.get(e.id) ?? []).flatMap((s) => (s.candidateId && byId.has(s.candidateId) ? [[s.segmentKey, byId.get(s.candidateId)!] as const] : []));
  return { ...titlesOf(candidates), ...Object.fromEntries(segments) };
}

/** The Director's newest wait sentence, while the episode is not held and still at the status it was written for (V5). */
const waitingOf = (e: EpisodeRow, l: Loaded) => waitingViewOf(e, l.waiting.get(e.frameProjectId) ?? null, storyTitles(e, l), l.now);

/** The open hold of a listed episode. */
const holdOf = (e: EpisodeRow, l: Loaded) => openHoldOf(e, l.escalation.get(e.frameProjectId), titlesOf(l.candidates.get(e.id) ?? []), l.named.get(e.frameProjectId)?.stories ?? []);

function summaryOf(e: EpisodeRow, l: Loaded): EpisodeSummaryView {
  const view = episodeView(e, l);
  const hold = holdOf(e, l);
  const settings = EpisodeSettings.safeParse(e.settings);
  const topic = settings.success ? (settings.data.topic ?? null) : null;
  return {
    id: e.id,
    channel: e.channel,
    status: e.status,
    title: e.theme || topic || UNTITLED_EPISODE,
    theme: e.theme || null,
    topic,
    storiesTarget: e.storiesTarget,
    pilot: view.pilot,
    open: isOpen(e.status),
    hold: hold ? { sentence: hold.sentence, at: hold.at } : null,
    waiting: waitingOf(e, l),
    journey: journeyOf(e, view, l, hold),
    frameUrl: l.frames.get(e.id) ?? null,
    cost: costOf(e, l.spend),
    href: `/episodes/${e.id}`,
    since: (l.statusAt.get(e.frameProjectId) ?? e.createdAt).toISOString(),
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
    mock: l.mock.has(e.id),
  };
}

/**
 * GET /api/episodes: open episodes first, then the newest first (open: every open one, and only them; otherwise the
 * open ones and the newest closed ones, `closed` at most). Episodes of internal channels are never listed.
 */
export async function loadEpisodeSummaries(db: Database, o: { open?: boolean; closed?: number } = {}): Promise<EpisodeSummaryView[]> {
  const notInternal = { channel: { internal: false } } satisfies Prisma.EpisodeWhereInput;
  const [open, closed] = await Promise.all([
    db.episode.findMany({ where: { ...notInternal, status: { notIn: [...CLOSED_EPISODE_STATUSES] } }, include: EPISODE_INCLUDE, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    o.open ? Promise.resolve([] as EpisodeRow[]) : db.episode.findMany({ where: { ...notInternal, status: { in: [...CLOSED_EPISODE_STATUSES] } }, include: EPISODE_INCLUDE, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: o.closed ?? 20 }),
  ]);
  const l = await loadRows(db, [...open, ...closed]);
  return l.episodes.map((e) => summaryOf(e, l));
}

/** How many stories the owner asked the studio to suggest, as the episode's settings keep it (null: not asked, the writer's own count). */
export function suggestOf(settings: unknown): number | null {
  const n = (settings as { suggest?: unknown } | null)?.suggest;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

/** GET /api/episodes/:id: the episode as its page shows it (a 404 for none, or one of an internal channel). */
export async function loadEpisodePage(db: Database, id: string): Promise<EpisodePageView> {
  const e = UUID.test(id) ? await db.episode.findUnique({ where: { id }, include: { ...EPISODE_INCLUDE, channel: { select: { id: true, slug: true, name: true, internal: true } } } }) : null;
  if (!e || e.channel.internal) throw new NotFoundError('Episode', id);
  const row: EpisodeRow = { ...e, channel: { id: e.channel.id, slug: e.channel.slug, name: e.channel.name } };
  const [l, ledger, cuts, channel] = await Promise.all([
    loadRows(db, [row]),
    db.commissioningDecision.findMany({ where: { episodeId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    db.episodeCut.findMany({ where: { episodeId: id }, orderBy: { version: 'asc' } }),
    db.channel.findUniqueOrThrow({ where: { id: row.channelId }, select: { status: true } }),
  ]);
  const decisions = new Map<string, CommissioningDecisionView[]>();
  for (const d of ledger) {
    if (!d.candidateId) continue;
    const list = decisions.get(d.candidateId) ?? [];
    list.push(decisionView(d));
    decisions.set(d.candidateId, list);
  }
  const view = episodeView(row, l, { decisions, cuts: cuts.map(cutView) });
  const settings = EpisodeSettings.safeParse(row.settings);
  const openHold = holdOf(row, l);
  const namedStories = l.named.get(row.frameProjectId)?.stories ?? [];
  const named = namedStories.map((s) => namedView(s, openHold));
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
    waiting: waitingOf(row, l),
    journey: journeyOf(row, view, l, openHold),
    cost: costOf(row, l.spend),
    frameUrl: l.frames.get(row.id) ?? null,
    since: (l.statusAt.get(row.frameProjectId) ?? row.createdAt).toISOString(),
    mock: l.mock.has(row.id),
  };
}
