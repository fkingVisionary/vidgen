import {
  EPISODE_ESCALATED,
  EPISODE_STATUS_CHANGED,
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
  ownerHoldSentence,
  deriveEpisodeJourney,
  scaledEpisodeCapUsd,
  scaledRuntimeWindow,
  type CandidateView,
  type CommissionBand,
  type CommissioningDecisionView,
  type EpisodeCost,
  type EpisodeCutView,
  type EpisodeJourneyStory,
  type EpisodeNamedStoryView,
  type EpisodeOpenHoldView,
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
import { EPISODE_NAMED_STORIES, NamedStoriesData, capsFor, missingSentence, type NamedStory } from '@docengine/judge';
import { NotFoundError } from '@docengine/pipeline';
import { z } from 'zod';
import { mediaUrl } from './media.ts';

/**
 * The episodes' read model (V3: the New video sheet, the episode's page, Making's and Home's cards). V4, V5 and V6
 * build on its names: episodeReadiness, loadEpisodeSummaries, loadEpisodePage, and the views core holds
 * (EpisodeReadinessView, EpisodeSummaryView, EpisodePageView).
 *
 * Episodes are read set-based: a fixed number of statements for any number of them (the episodes with their channel,
 * their candidates, their current running order, their story projects with whether a job of each is moving, their
 * spend, their newest picture, the events on their frames, and whether mock providers made them). One episode's page
 * adds its commissioning ledger and its cuts.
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
}

/**
 * Whether the channel can start an episode now, and if not why in plain words, mirroring the episode service's own
 * refusals (EpisodeService.pitch: archived, no guide, not an anthology, no episode budget, an episode already being
 * pitched), which it does not export; the format, each story count's length and cap, a single film's length and cap,
 * and the publishing connection.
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
  return {
    channel: { id: channel.id, slug: channel.slug, name: channel.name, status: channel.status },
    kind: anthology ? 'EPISODE' : 'FILM',
    ready: refusal === null,
    refusal,
    format: format && stories ? { key: format.key, label: format.label, stories: { min: stories.min, max: stories.max }, count: formatStoryCount(format), totalMinutes: format.totalMinutes } : null,
    counts,
    film: anthology ? null : { minutes: config.minutes, capUsd: caps.videoUsd },
    connection,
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
  escalation: Map<string, { at: Date; data: EpisodeEscalatedData }>;
  mock: Set<string>;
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

/** The rows of these episodes (already read with EPISODE_INCLUDE): seven more statements, whatever their number. */
async function loadRows(db: Database, episodes: EpisodeRow[]): Promise<Loaded> {
  const empty: Loaded = { episodes, candidates: new Map(), segments: new Map(), stories: new Map(), spend: new Map(), frames: new Map(), named: new Map(), statusAt: new Map(), escalation: new Map(), mock: new Set() };
  if (episodes.length === 0) return empty;
  const ids = episodes.map((e) => e.id);
  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  const frameList = Prisma.join(episodes.map((e) => Prisma.sql`${e.frameProjectId}::uuid`));
  const [candidates, segments, projects, spend, frames, events, mock] = await Promise.all([
    db.episodeCandidate.findMany({ where: { episodeId: { in: ids } }, orderBy: [{ rank: 'asc' }, { candidateKey: 'asc' }] }),
    db.episodeSegment.findMany({ where: { episodeId: { in: ids }, status: { not: 'SUPERSEDED' } }, orderBy: [{ orderVersion: 'asc' }, { position: 'asc' }] }),
    db.project.findMany({
      where: { episodeId: { in: ids }, kind: 'EPISODE_STORY' },
      select: { id: true, episodeId: true, status: true, failedFromStatus: true, _count: { select: { jobs: { where: { status: { in: ['QUEUED', 'RUNNING'] } } } } } },
    }),
    db.$queryRaw<{ episode_id: string; total: string | null; estimated: boolean | null; unpriced: number }[]>`
      SELECT p.episode_id, SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd, 0))::text AS total,
             bool_or(pc.cost_basis = 'ESTIMATED') AS estimated, (count(*) FILTER (WHERE pc.cost_basis = 'UNPRICED'))::int AS unpriced
        FROM provider_calls pc JOIN projects p ON p.id = pc.project_id
       WHERE p.episode_id IN (${idList})
       GROUP BY p.episode_id`,
    db.$queryRaw<{ episode_id: string; id: string }[]>`
      SELECT DISTINCT ON (p.episode_id) p.episode_id, a.id
        FROM media_assets a JOIN projects p ON p.id = a.project_id
       WHERE p.episode_id IN (${idList}) AND a.kind = 'IMAGE' AND a.mime_type LIKE 'image/%'
       ORDER BY p.episode_id, a.created_at DESC, a.id DESC`,
    db.$queryRaw<EventRow[]>`
      (SELECT DISTINCT ON (e.project_id, e.type) e.project_id, e.type, e.data, e.created_at
         FROM project_events e
        WHERE e.project_id IN (${frameList}) AND e.type IN (${EPISODE_NAMED_STORIES}, ${EPISODE_STATUS_CHANGED})
        ORDER BY e.project_id, e.type, e.created_at DESC, e.id DESC)
      UNION ALL
      (SELECT DISTINCT ON (e.project_id) e.project_id, e.type, e.data, e.created_at
         FROM project_events e JOIN episodes ep ON ep.frame_project_id = e.project_id
        WHERE ep.id IN (${idList}) AND e.type = ${EPISODE_ESCALATED} AND e.created_at = ep.held_at
        ORDER BY e.project_id, e.id DESC)`,
    db.$queryRaw<{ episode_id: string }[]>`
      SELECT DISTINCT p.episode_id FROM jobs j JOIN projects p ON p.id = j.project_id
       WHERE p.episode_id IN (${idList}) AND j.is_mock`,
  ]);
  const named = new Map<string, { at: Date; stories: NamedStory[] }>();
  const statusAt = new Map<string, Date>();
  const escalation = new Map<string, { at: Date; data: EpisodeEscalatedData }>();
  for (const ev of events) {
    if (ev.type === EPISODE_NAMED_STORIES) {
      const d = NamedStoriesData.safeParse(ev.data);
      if (d.success) named.set(ev.project_id, { at: ev.created_at, stories: d.data.stories });
    } else if (ev.type === EPISODE_STATUS_CHANGED) statusAt.set(ev.project_id, ev.created_at);
    else {
      const d = EpisodeEscalatedData.safeParse(ev.data);
      if (d.success) escalation.set(ev.project_id, { at: ev.created_at, data: d.data });
    }
  }
  const orderOf = new Map(episodes.map((e) => [e.id, e.orderVersion]));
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
        // waitsForYou: nothing of a story waits for the owner on its own yet (the Director decides its gates).
        rows.map((p): EpisodeJourneyStory => ({ projectId: p.id, status: p.status, failedFromStatus: p.failedFromStatus, working: p._count.jobs > 0, waitsForYou: false })),
      ]),
    ),
    spend: new Map(spend.map((s) => [s.episode_id, { spent: Math.round(num(s.total) * 100) / 100, estimated: s.estimated === true, unpriced: s.unpriced }])),
    frames: new Map(frames.map((f) => [f.episode_id, mediaUrl(f.id)])),
    named,
    statusAt,
    escalation,
    mock: new Set(mock.map((m) => m.episode_id)),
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

/** The open hold, with its escalation's message and choices exactly as the EPISODE_ESCALATED event gives them. */
export function openHoldOf(e: Pick<EpisodeRow, 'holdReason' | 'heldAt'>, escalation: { data: EpisodeEscalatedData } | undefined): EpisodeOpenHoldView | null {
  if (!e.holdReason) return null;
  const kind = escalation?.data.kind ?? holdKindOf(e.holdReason);
  const choices = escalation?.data.choices ?? [];
  return {
    kind,
    code: escalation?.data.code ?? null,
    sentence: ownerHoldSentence(e.holdReason),
    message: escalation?.data.message ?? null,
    choices,
    at: e.heldAt?.toISOString() ?? null,
    atGate1: kind === 'pitch' && choices.length === 0,
  };
}

/**
 * The sentence saying why a story the owner named could not be confirmed: the hold's own (it says why the second
 * look ended, too), else the one the named state gives.
 */
export function namedSentence(s: Pick<NamedStory, 'line' | 'why' | 'status'>, holdMessage: string | null): string | null {
  if (s.status !== 'MISSING' && s.status !== 'LOOKING') return null;
  const start = `We could not confirm "${s.line}":`;
  const i = holdMessage?.indexOf(start) ?? -1;
  if (holdMessage && i >= 0) {
    const rest = holdMessage.slice(i + start.length);
    const ends = [rest.indexOf(' We could not confirm "'), rest.indexOf(' Gate 1 waits')].filter((x) => x >= 0);
    return `${start}${ends.length ? rest.slice(0, Math.min(...ends)) : rest}`.trim();
  }
  return missingSentence(s);
}

/** The stories to pick: the owner's named ones first (pinned, in the owner's order), then the pitch's by rank. Struck and dropped ones are left out. */
export function picksOf(candidates: readonly Pick<CandidateView, 'candidateKey' | 'title' | 'hook' | 'region' | 'era' | 'rank' | 'status'>[], named: readonly NamedStory[]): EpisodePickView[] {
  const pinned = new Map(named.filter((s) => s.status === 'PINNED' && s.key).map((s) => [s.key!, s.named]));
  return candidates
    .filter((c) => c.status !== 'REJECTED' && c.status !== 'DROPPED')
    .map((c) => ({ key: c.candidateKey, title: c.title, hook: c.hook, place: c.region, year: c.era, rank: c.rank, status: c.status, named: pinned.get(c.candidateKey) ?? null, pinned: pinned.has(c.candidateKey) }))
    .sort((a, b) => (a.pinned ? a.named! : Number.POSITIVE_INFINITY) - (b.pinned ? b.named! : Number.POSITIVE_INFINITY) || a.rank - b.rank);
}

function costOf(e: EpisodeRow, spend: Loaded['spend']): EpisodeCost {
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

const journeyOf = (view: EpisodeView, l: Loaded): Journey => deriveEpisodeJourney({ episode: view, stories: l.stories.get(view.id) ?? [], left: null });

function summaryOf(e: EpisodeRow, l: Loaded): EpisodeSummaryView {
  const view = episodeView(e, l);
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
    hold: e.holdReason ? { sentence: ownerHoldSentence(e.holdReason), at: e.heldAt?.toISOString() ?? null } : null,
    journey: journeyOf(view, l),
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

/** GET /api/episodes/:id: the episode as its page shows it (a 404 for none, or one of an internal channel). */
/** How many stories the owner asked the studio to suggest, as the episode's settings keep it (null: not asked, the writer's own count). */
export function suggestOf(settings: unknown): number | null {
  const n = (settings as { suggest?: unknown } | null)?.suggest;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * More stories being found for the owner to pick from: the episode's open EPISODE_PITCH job (queued or running) in
 * TOP_UP mode, with how many it asks for (its input's `want`), and since when. Null: none, or another kind of pitch.
 */
export function findingMoreOf(job: { input: unknown; createdAt: Date } | null): { want: number; since: string } | null {
  const input = job?.input as { mode?: unknown; want?: unknown } | null | undefined;
  if (!job || input?.mode !== 'TOP_UP' || typeof input.want !== 'number') return null;
  return { want: input.want, since: job.createdAt.toISOString() };
}

export async function loadEpisodePage(db: Database, id: string): Promise<EpisodePageView> {
  const e = UUID.test(id) ? await db.episode.findUnique({ where: { id }, include: { ...EPISODE_INCLUDE, channel: { select: { id: true, slug: true, name: true, internal: true } } } }) : null;
  if (!e || e.channel.internal) throw new NotFoundError('Episode', id);
  const row: EpisodeRow = { ...e, channel: { id: e.channel.id, slug: e.channel.slug, name: e.channel.name } };
  const [l, ledger, cuts, pitchJob] = await Promise.all([
    loadRows(db, [row]),
    db.commissioningDecision.findMany({ where: { episodeId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    db.episodeCut.findMany({ where: { episodeId: id }, orderBy: { version: 'asc' } }),
    // An open pitch job of the episode: a TOP_UP one while the stories wait for the owner is "finding more".
    db.job.findFirst({ where: { projectId: row.frameProjectId, type: 'EPISODE_PITCH', status: { in: ['QUEUED', 'RUNNING'] } }, orderBy: { createdAt: 'desc' }, select: { input: true, createdAt: true } }),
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
  const escalation = l.escalation.get(row.frameProjectId);
  const openHold = openHoldOf(row, escalation);
  const namedStories = l.named.get(row.frameProjectId)?.stories ?? [];
  const named: EpisodeNamedStoryView[] = namedStories.map((s) => ({ named: s.named, line: s.line, status: s.status, key: s.key, swapped: s.swapped, sentence: namedSentence(s, openHold?.message ?? null), lookedAgain: s.lookedAgain }));
  return {
    ...view,
    topic: settings.success ? (settings.data.topic ?? null) : null,
    brief: settings.success ? (settings.data.brief ?? null) : null,
    asked: settings.success ? (settings.data.named ?? []) : [],
    suggest: suggestOf(row.settings),
    findingMore: row.status === 'PITCHED' ? findingMoreOf(pitchJob) : null,
    named,
    picks: picksOf(view.candidates, namedStories),
    openHold,
    journey: journeyOf(view, l),
    cost: costOf(row, l.spend),
    frameUrl: l.frames.get(row.id) ?? null,
    since: (l.statusAt.get(row.frameProjectId) ?? row.createdAt).toISOString(),
    mock: l.mock.has(row.id),
  };
}
