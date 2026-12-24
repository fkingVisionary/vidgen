import {
  HISTORY_ECONOMICS_PROFILE,
  JOB_STATUSES,
  JOB_TYPES,
  JUDGE_GATES,
  JUDGE_VERDICTS,
  PROJECT_STATUSES,
  boardCounts,
  compareForBoard,
  deriveProgress,
  microsToUsd,
  needsOwner,
  usdToMicros,
  type AutonomyLevel,
  type BoardChannelView,
  type FilmSnapshot,
  type JobStatus,
  type JobType,
  type JudgeGate,
  type JudgeVerdict,
  type ProductionProgress,
  type ProductionsBoardView,
  type ProgressContext,
  type ProgressUnit,
  type ProjectStatus,
  type SnapshotAction,
  type SnapshotJob,
  type SnapshotPublication,
  type SnapshotRender,
  type SnapshotStatusChange,
  type UnitDurations,
} from '@docengine/core';
import { ChannelConfigError, guideContent, type GuideRow } from '@docengine/channel';
import { Prisma, type Database } from '@docengine/database';
import { SEND_BACK_LIMITS, STEP_ESTIMATES_USD, capsFor } from '../budget.ts';
import { SINGLE_FILM_SQL } from '../single-film.ts';

/**
 * The progress model's reader (docs/design/studio-audits/progress-model.md §3.11): the rows deriveProgress needs, for
 * every production at once. Set-based: the number of queries is the same for one production and for fifty (nine, one
 * more the first time a guide version is seen, one more for the detail view's history). No per-row query, no Prisma
 * model call (each `$queryRaw` is exactly one statement, which is what the test counts).
 *
 * Films only. An episode's stories and frame are projects of other kinds and are never rows here: they belong inside
 * their episode's card.
 */

/** What the loader needs of a database client: raw reads only. */
export type ProgressDb = Pick<Database, '$queryRaw'>;

export interface SnapshotFilter {
  /** Only these projects (the detail view): archived ones and those of internal or archived channels included. */
  projectIds?: readonly string[];
  /** Only this channel's (its slug or id). */
  channel?: string;
  /** Include archived films. Default: left out. */
  archived?: boolean;
  /** Include the films of internal and archived channels. Default: left out. */
  internal?: boolean;
  /** Each film's status history (the detail view's step times). */
  history?: boolean;
  /** The most films read, newest first. Default BOARD_MAX_FILMS. */
  max?: number;
}

/** The most films a board covers: the newest 500 the filter matches. Its counts are of these. */
export const BOARD_MAX_FILMS = 500;

/** A film's snapshot, with what the board groups it by. */
export interface LoadedProduction {
  snapshot: FilmSnapshot;
  channelId: string | null;
  /**
   * The database's clock when the rows were read. Job times (claimed, heartbeat, due) are written with the database's
   * `now()`, so every age on a card is counted from this clock and not from the API server's.
   */
  readAt: string;
}

/**
 * KI-934: what a storyboard and a new story's first render cost, measured on the pilot's first story at today's engine
 * (docs/design/COSTS.md Part 4 and the cost audit of 2026-12-24: the storyboard that was used US$3.37; a first render
 * US$11 to US$19 for about 100 shots). The Autopilot's own figures for the two (US$1 each, STEP_ESTIMATES_USD) are what
 * it holds back before a step has an estimate of its own, not what the step costs: a card that added them up said a
 * story costs about US$15 when a new one costs US$25 to US$35. Shown figures only: no budget check reads them.
 */
export const TYPICAL_STORYBOARD_USD = 3.4;
export const TYPICAL_RENDER_USD = 15;

/**
 * What each unit of a film usually costs (the expected total of a card): the Autopilot's step estimates, and for the
 * storyboard and the render what they measure (KI-934).
 */
export const PROGRESS_UNIT_COSTS_USD: Readonly<Partial<Record<ProgressUnit, number>>> = {
  RESEARCH: STEP_ESTIMATES_USD.RESEARCH,
  RESEARCH_GATE: STEP_ESTIMATES_USD.JUDGE,
  MINING: STEP_ESTIMATES_USD.STORY_MINING,
  SELECTION_GATE: STEP_ESTIMATES_USD.JUDGE,
  ARCHITECTURE: STEP_ESTIMATES_USD.STORY_ARCHITECTURE,
  STORY_GATE: STEP_ESTIMATES_USD.JUDGE,
  SCRIPT: STEP_ESTIMATES_USD.SCRIPT,
  SCRIPT_GATE: STEP_ESTIMATES_USD.JUDGE,
  NARRATION: STEP_ESTIMATES_USD.VOICE,
  VOICE_GATE: STEP_ESTIMATES_USD.JUDGE,
  STORYBOARD: TYPICAL_STORYBOARD_USD,
  STORYBOARD_GATE: STEP_ESTIMATES_USD.JUDGE,
  RENDER: TYPICAL_RENDER_USD,
  RENDER_GATE: STEP_ESTIMATES_USD.JUDGE,
  PACKAGE: STEP_ESTIMATES_USD.PACKAGE,
};

/**
 * The approval that starts a gate's send-back count again (a copy of the Autopilot's CYCLE_GATE, which it does not
 * export; gate-parity.test.ts reads its source and fails if the two differ).
 */
export const PROGRESS_CYCLE_GATE: Readonly<Record<JudgeGate, string>> = {
  RESEARCH: 'RESEARCH',
  STORY_SELECTION: 'STORY',
  STORY: 'STORY',
  SCRIPT: 'SCRIPT',
  VOICE: 'VOICE',
  STORYBOARD: 'STORYBOARD',
  ANIMATION: 'STORYBOARD',
  COMMISSION: 'RESEARCH',
  EPISODE: 'SCRIPT',
  EPISODE_FINAL: 'FINAL_VIDEO',
};

/** The gates of a film whose send-backs a card shows. */
const FILM_GATES: readonly JudgeGate[] = ['RESEARCH', 'STORY_SELECTION', 'STORY', 'SCRIPT', 'VOICE', 'STORYBOARD', 'ANIMATION'];

// ── Rows ─────────────────────────────────────────────────────────────────────

interface ProjectRow {
  id: string;
  slug: string;
  title: string;
  status: string;
  failed_from_status: string | null;
  phase_seq: number;
  created_at: Date;
  status_changed_at: Date;
  archived_at: Date | null;
  db_now: Date;
  format: string | null;
  channel_id: string | null;
  channel_slug: string | null;
  channel_name: string | null;
  channel_level: string | null;
  channel_status: string | null;
  channel_guide_id: string | null;
  pinned_guide_channel_id: string | null;
  newest_guide_id: string | null;
  idea_status: string | null;
  idea_created_at: Date | null;
  idea_decided_at: Date | null;
  voice_runs: number | null;
  voice_whole: boolean | null;
  storyboard_id: string | null;
  storyboard_version: number | null;
}

interface JobRow {
  id: string;
  project_id: string;
  type: string;
  status: string;
  phase_seq: number;
  attempts: number;
  max_attempts: number;
  is_mock: boolean;
  error: string | null;
  created_at: Date;
  run_after: Date | null;
  locked_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  /** An ANIMATION_RENDER job's render (its input's renderId). */
  render_id: string | null;
  /** Queued and running jobs only: the job's channel is not active, so the queue does not claim it. */
  held?: boolean | null;
}

interface RenderRow {
  id: string;
  project_id: string;
  storyboard_id: string;
  storyboard_version: number;
  /** Its storyboard's scope: FULL (the whole film) or PARTIAL (a preview). */
  scope: string;
  status: string;
  job_id: string | null;
  job_status: string | null;
  error: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  renders: number;
  verdict: string | null;
  advisory: boolean | null;
  summary: string | null;
  judged_at: Date | null;
  packaged_at: Date | null;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => (typeof v === 'string' && (all as readonly string[]).includes(v) ? (v as T) : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function toJob(r: JobRow): SnapshotJob {
  return {
    id: r.id,
    type: r.type as JobType,
    status: r.status as JobStatus,
    phaseSeq: r.phase_seq,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    isMock: r.is_mock,
    error: r.error,
    createdAt: r.created_at.toISOString(),
    runAfter: iso(r.run_after),
    lockedAt: iso(r.locked_at),
    startedAt: iso(r.started_at),
    completedAt: iso(r.completed_at),
    note: null,
    ...(r.render_id ? { renderId: r.render_id } : {}),
  };
}

function toRender(r: RenderRow): SnapshotRender {
  const verdict = oneOf<JudgeVerdict>(JUDGE_VERDICTS, r.verdict);
  return {
    id: r.id,
    status: r.status as SnapshotRender['status'],
    jobId: r.job_id,
    jobStatus: oneOf<JobStatus>(JOB_STATUSES, r.job_status),
    storyboardVersion: r.storyboard_version,
    error: r.error,
    createdAt: r.created_at.toISOString(),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    judgement: verdict && r.judged_at ? { verdict, advisory: r.advisory === true, summary: r.summary ?? '', at: r.judged_at.toISOString() } : null,
    packagedAt: iso(r.packaged_at),
  };
}

// ── Caps: one read per guide version, ever ───────────────────────────────────

type GuideCaps = { channelId: string; videoCapUsd: number | null; formats: readonly string[] } | { channelId: string; error: string };

/** A guide version is never edited (an edit is a new version), so what its profile says about caps is read once. */
const guideCaps = new Map<string, GuideCaps>();
const GUIDE_CACHE_MAX = 500;
let guideCacheMax = GUIDE_CACHE_MAX;

/** Forget the guide versions read so far (tests: a count of queries starts from a known state; a small cache). */
export function resetProgressCaches(options: { guideCacheMax?: number } = {}): void {
  guideCaps.clear();
  guideCacheMax = options.guideCacheMax ?? GUIDE_CACHE_MAX;
}

const DEFAULT_FORMATS: readonly string[] = HISTORY_ECONOMICS_PROFILE.editorial.formats.map((f) => f.key);

function readGuideCaps(row: GuideRow & { id: string; channel_id: string }): GuideCaps {
  try {
    const { profile } = guideContent(row);
    return { channelId: row.channel_id, videoCapUsd: profile.production.videoCapUsd, formats: profile.editorial.formats.map((f) => f.key) };
  } catch (err) {
    if (err instanceof ChannelConfigError) return { channelId: row.channel_id, error: err.message };
    throw err;
  }
}

/**
 * The per-video cap a film is held to, as resolveChannelConfig and capsFor decide it: its pinned guide version's (else
 * its channel's newest; a channel without a guide: the defaults), within the platform's ceiling. What makes that an
 * error there is an error here, in the same words: nothing paid starts until it is fixed.
 */
function capOf(p: ProjectRow, platformVideoUsd: number): FilmSnapshot['cap'] {
  const who = `Project ${p.slug}`;
  const format = (formats: readonly string[]): string | null => (p.format !== null && !formats.includes(p.format) ? `${who}: its format "${p.format}" is not one of the guide's formats (${formats.join(', ')})` : null);
  const platform = { videoUsd: platformVideoUsd, animationUsd: Number.POSITIVE_INFINITY };
  if (!p.channel_id) {
    if (p.channel_guide_id) return { error: `${who} is pinned to a channel guide version but belongs to no channel` };
    const wrong = format(DEFAULT_FORMATS);
    return wrong ? { error: wrong } : { usd: platformVideoUsd, source: 'platform' };
  }
  let videoCapUsd = HISTORY_ECONOMICS_PROFILE.production.videoCapUsd;
  let formats = DEFAULT_FORMATS;
  const guideId = p.channel_guide_id ?? p.newest_guide_id;
  if (p.channel_guide_id && p.pinned_guide_channel_id !== p.channel_id) return { error: `${who} is pinned to a guide version that is not one of ${p.channel_name}'s` };
  if (guideId) {
    const g = guideCaps.get(guideId);
    if (!g) return { error: `${who}: its channel guide version cannot be found` };
    if ('error' in g) return { error: g.error };
    videoCapUsd = g.videoCapUsd;
    formats = g.formats;
  }
  const wrong = format(formats);
  if (wrong) return { error: wrong };
  const caps = capsFor({ videoCapUsd, animationCapUsd: null }, platform);
  return { usd: caps.videoUsd, source: caps.video };
}

// ── The loader ───────────────────────────────────────────────────────────────

const JOB_COLUMNS = Prisma.sql`j.id, j.project_id, j.type::text AS type, j.status::text AS status, j.phase_seq, j.attempts, j.max_attempts, j.is_mock, left(j.error, 600) AS error, j.created_at, j.run_after, j.locked_at, j.started_at, j.completed_at,
  CASE WHEN j.type = 'ANIMATION_RENDER' THEN j.input ->> 'renderId' END AS render_id`;

/** The most jobs ahead of a queued one that a snapshot lists (a card says "behind 12 jobs"; it never names them). */
const MAX_AHEAD = 50;

/**
 * Snapshots of the films the filter covers, newest first. Archived films and the films of internal or archived
 * channels are left out unless asked for (`channels.internal` is read when the column exists and as false when it
 * does not, so this works before and after it is added).
 */
export async function loadProductionSnapshots(db: ProgressDb, filter: SnapshotFilter, platformVideoUsd: number): Promise<LoadedProduction[]> {
  const only = filter.projectIds ? [...new Set(filter.projectIds)] : null;
  if (only && only.length === 0) return [];
  const uuids = (ids: readonly string[]) => Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  // `to_jsonb(c) ->> 'internal'` is null where channels has no such column: the filter is the same statement either way.
  const internal = Prisma.sql`COALESCE((to_jsonb(c) ->> 'internal')::boolean, false)`;
  const where = only
    ? Prisma.sql`p.id IN (${uuids(only)})`
    : Prisma.sql`(${filter.archived === true} OR p.archived_at IS NULL)
        AND (${filter.internal === true} OR c.id IS NULL OR (c.status::text <> 'ARCHIVED' AND NOT ${internal}))
        AND (${filter.channel ?? null}::text IS NULL OR c.slug = ${filter.channel ?? null} OR c.id::text = ${filter.channel ?? null})`;

  // 1. The films, each with its channel, the idea it came from, the guide version its cap is read from, whether its
  //    approved script is narrated whole, and its approved whole-film storyboard.
  const projects = await db.$queryRaw<ProjectRow[]>`
    SELECT p.id, p.slug, p.title, p.status::text AS status, p.failed_from_status::text AS failed_from_status, p.phase_seq,
           p.created_at, p.status_changed_at, p.archived_at, now() AS db_now, p.format,
           c.id AS channel_id, c.slug AS channel_slug, c.name AS channel_name, c.autonomy_level::text AS channel_level, c.status::text AS channel_status,
           p.channel_guide_id, pg.channel_id AS pinned_guide_channel_id, ng.id AS newest_guide_id,
           i.status::text AS idea_status, i.created_at AS idea_created_at, i.decided_at AS idea_decided_at,
           vr.runs AS voice_runs, vr.whole AS voice_whole,
           sb.id AS storyboard_id, sb.version AS storyboard_version
      FROM projects p
      LEFT JOIN channels c ON c.id = p.channel_id
      LEFT JOIN channel_ideas i ON i.project_id = p.id
      LEFT JOIN channel_style_guides pg ON pg.id = p.channel_guide_id
      LEFT JOIN LATERAL (SELECT g.id FROM channel_style_guides g WHERE g.channel_id = p.channel_id AND p.channel_guide_id IS NULL ORDER BY g.version DESC LIMIT 1) ng ON true
      LEFT JOIN LATERAL (SELECT s.id FROM scripts s WHERE s.project_id = p.id AND s.status = 'APPROVED' ORDER BY s.version DESC LIMIT 1) sc ON true
      LEFT JOIN LATERAL (SELECT count(*)::int AS runs, COALESCE(bool_or(v.kind = 'FULL'), false) AS whole FROM voice_runs v WHERE v.script_id = sc.id) vr ON true
      LEFT JOIN LATERAL (SELECT s.id, s.version FROM storyboards s WHERE s.project_id = p.id AND s.scope = 'FULL' AND s.status = 'APPROVED' ORDER BY s.version DESC LIMIT 1) sb ON true
     WHERE ${Prisma.raw(SINGLE_FILM_SQL)} AND ${where}
     ORDER BY p.created_at DESC, p.id
     LIMIT ${Math.max(1, Math.min(filter.max ?? BOARD_MAX_FILMS, 2000))}`;
  if (projects.length === 0) return [];
  const ids = uuids(projects.map((p) => p.id));

  // 2. Every queued and running job, anywhere: this film's own, and the queue it waits in. A job whose channel is not
  //    active is held: the owner paused the channel, and the queue does not claim its jobs.
  const activeRows = await db.$queryRaw<JobRow[]>`
    SELECT ${JOB_COLUMNS}, (c.id IS NOT NULL AND c.status::text <> 'ACTIVE') AS held
      FROM jobs j
      JOIN projects p ON p.id = j.project_id
      LEFT JOIN channels c ON c.id = p.channel_id
     WHERE j.status IN ('QUEUED', 'RUNNING') ORDER BY j.run_after, j.created_at LIMIT 5000`;

  // 3. The newest job of each type of each film (the failed one of a failed film, mock work).
  const latestRows = await db.$queryRaw<JobRow[]>`
    SELECT DISTINCT ON (j.project_id, j.type) ${JOB_COLUMNS}
      FROM jobs j WHERE j.project_id IN (${ids})
     ORDER BY j.project_id, j.type, j.created_at DESC`;

  // 4. What each running job last said (notes of this try only).
  const notes = await db.$queryRaw<{ job_id: string; message: string; data: unknown; created_at: Date }[]>`
    SELECT DISTINCT ON (e.job_id) e.job_id, left(e.message, 400) AS message, e.data, e.created_at
      FROM jobs j
      JOIN project_events e ON e.project_id = j.project_id AND e.job_id = j.id AND e.type = 'JOB_PROGRESS' AND e.created_at >= j.started_at - interval '5 seconds'
     WHERE j.status = 'RUNNING' AND j.project_id IN (${ids})
     ORDER BY e.job_id, e.created_at DESC`;

  // 5. The Autopilot's newest action on each film since its status last changed.
  const actions = await db.$queryRaw<{ project_id: string; message: string; data: unknown; created_at: Date }[]>`
    SELECT DISTINCT ON (e.project_id) e.project_id, left(e.message, 600) AS message, e.data, e.created_at
      FROM project_events e
      JOIN projects p ON p.id = e.project_id
     WHERE e.type = 'AUTOPILOT_ACTION' AND e.project_id IN (${ids}) AND e.created_at >= p.status_changed_at
     ORDER BY e.project_id, e.created_at DESC`;

  // 6. Send-backs of each gate since the approval that starts its count again (as the Autopilot counts them).
  const cycle = Prisma.join(Object.entries(PROGRESS_CYCLE_GATE).map(([gate, approval]) => Prisma.sql`WHEN ${gate} THEN ${approval}`), ' ');
  const sendBacks = await db.$queryRaw<{ project_id: string; gate: string; used: number }[]>`
    SELECT e.project_id, e.data ->> 'gate' AS gate, count(*)::int AS used
      FROM project_events e
     WHERE e.type = 'AUTOPILOT_ACTION' AND e.project_id IN (${ids}) AND e.data ->> 'action' = 'SENT_BACK' AND e.data ->> 'gate' IS NOT NULL
       AND e.created_at > COALESCE((
             SELECT max(a.created_at) FROM approvals a
              WHERE a.project_id = e.project_id AND a.decision = 'APPROVED' AND a.gate::text = CASE e.data ->> 'gate' ${cycle} END), '-infinity'::timestamptz)
     GROUP BY e.project_id, e.data ->> 'gate'`;

  // 7. What each film has spent (recorded spend: the vendor's amount, else the estimate).
  const spend = await db.$queryRaw<{ project_id: string; total: string | null; estimated: boolean | null; unpriced: number }[]>`
    SELECT project_id, SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0))::text AS total,
           bool_or(cost_basis = 'ESTIMATED') AS estimated, (count(*) FILTER (WHERE cost_basis = 'UNPRICED'))::int AS unpriced
      FROM provider_calls WHERE project_id IN (${ids})
     GROUP BY project_id`;

  // 8. The newest render of each storyboard of each film, with how many there are, whether the storyboard is of the
  //    whole film or a preview, the Judge's newest verdict on it and its package.
  const renders = await db.$queryRaw<RenderRow[]>`
    SELECT r.id, r.project_id, r.storyboard_id, r.storyboard_version, r.scope, r.status, r.job_id, j.status::text AS job_status,
           left(COALESCE(r.error, j.error), 600) AS error, r.created_at, r.started_at, r.finished_at, r.renders,
           d.verdict, d.advisory, d.summary, d.created_at AS judged_at, k.created_at AS packaged_at
      FROM (
        SELECT a.id, a.project_id, a.storyboard_id, a.storyboard_version, sb.scope::text AS scope, a.status::text AS status, a.job_id, a.error, a.created_at, a.started_at, a.finished_at,
               row_number() OVER (PARTITION BY a.project_id, a.storyboard_id ORDER BY a.created_at DESC, a.id DESC) AS rn,
               (count(*) OVER (PARTITION BY a.project_id, a.storyboard_id))::int AS renders
          FROM animation_renders a JOIN storyboards sb ON sb.id = a.storyboard_id WHERE a.project_id IN (${ids})
      ) r
      LEFT JOIN jobs j ON j.id = r.job_id
      LEFT JOIN LATERAL (SELECT x.verdict::text AS verdict, x.advisory, left(x.summary, 600) AS summary, x.created_at FROM judgements x
                          WHERE x.project_id = r.project_id AND x.gate = 'ANIMATION' AND x.artifact_id = r.id ORDER BY x.created_at DESC LIMIT 1) d ON true
      LEFT JOIN LATERAL (SELECT x.created_at FROM video_packages x
                          WHERE x.project_id = r.project_id AND x.render_id = r.id AND x.episode_cut_id IS NULL ORDER BY x.created_at DESC LIMIT 1) k ON true
     WHERE r.rn = 1`;

  // 9. What was approved at Gate 2: the newest publication that has not failed, else the newest.
  const publications = await db.$queryRaw<{ id: string; project_id: string; render_id: string; status: string; publish_at: Date | null; not_before: Date | null; error: string | null; created_at: Date; updated_at: Date; uploaded_at: Date | null }[]>`
    SELECT DISTINCT ON (project_id) id, project_id, render_id, status, publish_at, not_before, left(error, 600) AS error, created_at, updated_at, uploaded_at
      FROM publications WHERE project_id IN (${ids}) AND episode_cut_id IS NULL
     ORDER BY project_id, (status = 'FAILED'), created_at DESC`;

  // A guide version not read before (one statement for all of them, once per version).
  const needed = new Set(projects.map((p) => (p.channel_guide_id && p.pinned_guide_channel_id === p.channel_id ? p.channel_guide_id : p.newest_guide_id)).filter((id): id is string => id !== null));
  const unread = [...needed].filter((id) => !guideCaps.has(id));
  if (unread.length) {
    const rows = await db.$queryRaw<(GuideRow & { id: string; channel_id: string })[]>`
      SELECT id, channel_id, version, visual_style AS "visualStyle", caption_style AS "captionStyle", music_tone AS "musicTone", pacing, rules, script_style AS "scriptStyle", profile
        FROM channel_style_guides WHERE id IN (${uuids(unread)})`;
    // Make room by forgetting versions this request does not read: one it reads is never dropped under it.
    if (guideCaps.size + rows.length > guideCacheMax) for (const id of [...guideCaps.keys()]) if (!needed.has(id)) guideCaps.delete(id);
    for (const row of rows) guideCaps.set(row.id, readGuideCaps(row));
  }

  // The detail view: every change of status, oldest first.
  const history = filter.history
    ? await db.$queryRaw<{ project_id: string; data: unknown; created_at: Date }[]>`
        SELECT project_id, data, created_at FROM project_events
         WHERE type = 'STATUS_CHANGED' AND project_id IN (${ids}) ORDER BY created_at ASC, id ASC LIMIT 2000`
    : [];

  // ── Rows to snapshots ──
  const by = <T extends { project_id: string }>(rows: readonly T[]): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const row of rows) {
      const list = map.get(row.project_id);
      if (list) list.push(row);
      else map.set(row.project_id, [row]);
    }
    return map;
  };
  const noteOf = new Map(notes.map((n) => [n.job_id, n]));
  const active = activeRows.map((row) => {
    const job = toJob(row);
    const note = noteOf.get(row.id);
    if (note) {
      const data = record(note.data);
      const fraction = typeof data.progress === 'number' && Number.isFinite(data.progress) ? Math.min(1, Math.max(0, data.progress)) : null;
      job.note = { message: note.message, at: note.created_at.toISOString(), step: text(data.step), fraction };
    }
    return { projectId: row.project_id, job, held: row.held === true };
  });
  const running = active.filter((a) => a.job.status === 'RUNNING').length;
  const activeOf = new Map<string, SnapshotJob[]>();
  for (const a of active) {
    const list = activeOf.get(a.projectId);
    if (list) list.push(a.job);
    else activeOf.set(a.projectId, [a.job]);
  }
  const latestOf = by(latestRows);
  const actionOf = new Map(actions.map((a) => [a.project_id, a]));
  const sendBacksOf = by(sendBacks);
  const spendOf = new Map(spend.map((s) => [s.project_id, s]));
  const rendersOf = by(renders);
  const publicationOf = new Map(publications.map((p) => [p.project_id, p]));
  const historyOf = by(history);

  return projects.map((p): LoadedProduction => {
    const mine = activeOf.get(p.id) ?? [];
    // The queue as the runner claims it: by the time a job is due, then by its age. Everything running, and everything
    // queued that is due before this film's first queued job, is ahead of it. A queued job of a paused channel is ahead
    // of nothing: it is not claimed until its channel is active again.
    const queued = mine.find((j) => j.status === 'QUEUED');
    const ahead: FilmSnapshot['queue']['ahead'] = [];
    if (queued) {
      let before = true;
      for (const a of active) {
        if (a.job.id === queued.id) before = false;
        else if (a.job.status === 'QUEUED' && a.held) continue;
        else if (ahead.length < MAX_AHEAD && (a.job.status === 'RUNNING' || before)) ahead.push({ type: a.job.type, status: a.job.status === 'RUNNING' ? 'RUNNING' : 'QUEUED', startedAt: a.job.startedAt });
      }
    }

    const last = actionOf.get(p.id);
    const lastData = record(last?.data);
    const lastAction: SnapshotAction | null = last
      ? { action: text(lastData.action) ?? '', gate: oneOf<JudgeGate>(JUDGE_GATES, lastData.gate), judgementId: text(lastData.judgementId), code: text(lastData.code), key: text(lastData.key), message: last.message, at: last.created_at.toISOString() }
      : null;

    const used = new Map((sendBacksOf.get(p.id) ?? []).map((s) => [s.gate, s.used]));
    const mineRenders = rendersOf.get(p.id) ?? [];
    const whole = p.storyboard_id ? (mineRenders.find((r) => r.storyboard_id === p.storyboard_id) ?? null) : null;
    // Previews: renders of storyboards of part of the script. A render of an older whole-film storyboard is neither the
    // film's render nor a preview, and is shown as neither.
    const previews = mineRenders.filter((r) => r.scope !== 'FULL').sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
    const pub = publicationOf.get(p.id);
    const publication: SnapshotPublication | null = pub
      ? { id: pub.id, renderId: pub.render_id, status: pub.status, publishAt: iso(pub.publish_at), notBefore: iso(pub.not_before), error: pub.error, createdAt: pub.created_at.toISOString(), updatedAt: pub.updated_at.toISOString(), uploadedAt: iso(pub.uploaded_at) }
      : null;
    const money = spendOf.get(p.id);
    const latest = (latestOf.get(p.id) ?? []).map((row) => mine.find((j) => j.id === row.id) ?? toJob(row));

    const snapshot: FilmSnapshot = {
      kind: 'FILM',
      project: {
        id: p.id,
        slug: p.slug,
        title: p.title,
        status: oneOf<ProjectStatus>(PROJECT_STATUSES, p.status) ?? 'IDEA',
        failedFromStatus: oneOf<ProjectStatus>(PROJECT_STATUSES, p.failed_from_status),
        phaseSeq: p.phase_seq,
        createdAt: p.created_at.toISOString(),
        statusChangedAt: p.status_changed_at.toISOString(),
        archivedAt: iso(p.archived_at),
      },
      channel: p.channel_id ? { id: p.channel_id, slug: p.channel_slug ?? '', name: p.channel_name ?? '', autonomyLevel: (p.channel_level ?? 'L0') as AutonomyLevel, status: p.channel_status ?? 'ACTIVE' } : null,
      idea: p.idea_status && p.idea_created_at ? { status: p.idea_status, createdAt: p.idea_created_at.toISOString(), decidedAt: iso(p.idea_decided_at) } : null,
      jobs: { active: mine, latest },
      queue: { ahead, running },
      lastAction,
      sendBacks: FILM_GATES.map((gate) => ({ gate, used: used.get(gate) ?? 0, limit: SEND_BACK_LIMITS[gate] })),
      narration: { runs: p.voice_runs ?? 0, whole: p.voice_whole === true },
      storyboard: p.storyboard_id && p.storyboard_version !== null ? { id: p.storyboard_id, version: p.storyboard_version } : null,
      render: whole ? toRender(whole) : null,
      preview: previews.length ? { renders: previews.reduce((n, r) => n + r.renders, 0), newest: toRender(previews[0]!) } : null,
      publication,
      spend: { spentUsd: money?.total ? microsToUsd(usdToMicros(Number(money.total))) : 0, includesEstimates: money?.estimated === true, unpricedCalls: money?.unpriced ?? 0 },
      cap: capOf(p, platformVideoUsd),
      mock: latest.some((j) => j.isMock),
      ...(filter.history ? { history: (historyOf.get(p.id) ?? []).flatMap((h) => toChange(h.data, h.created_at)) } : {}),
    };
    return { snapshot, channelId: p.channel_id, readAt: p.db_now.toISOString() };
  });
}

function toChange(raw: unknown, at: Date): SnapshotStatusChange[] {
  const data = record(raw);
  const from = oneOf<ProjectStatus>(PROJECT_STATUSES, data.from);
  const to = oneOf<ProjectStatus>(PROJECT_STATUSES, data.to);
  if (!from || !to) return [];
  return [{ from, to, kind: text(data.kind) ?? '', actor: text(data.actor), at: at.toISOString() }];
}

// ── The board and the card ───────────────────────────────────────────────────

/** What the routes are built with. */
export interface ProgressDeps {
  db: ProgressDb;
  config: {
    /** STUDIO_MAX_VIDEO_COST_USD: the platform's ceiling per video. */
    videoCapUsd: number;
    /** AUTOPILOT_ENABLED. */
    autopilotEnabled: boolean;
    /** WORKER_CONCURRENCY. */
    workerConcurrency: number;
    /** JOB_LOCK_TIMEOUT_MS. */
    lockTimeoutMs: number;
  };
  /**
   * Expected machine time per unit for a film of this channel (measured where it can be); absent: the seeds. When it
   * fails, the seeds are used and `warn` is told: a statistic that cannot be read never takes the board down.
   */
  durations?: (channelId: string | null) => Promise<UnitDurations> | UnitDurations;
  warn?: (message: string, err: unknown) => void;
  /** The clock (tests). Absent: the database's, read with the rows. */
  now?: () => Date;
}

export const BOARD_VIEWS = ['all', 'active', 'needs-me', 'finished'] as const;
export type BoardView = (typeof BOARD_VIEWS)[number];

export interface BoardQuery {
  channel?: string;
  view?: BoardView;
  archived?: boolean;
  internal?: boolean;
  /** The most items returned (the counts are of every film the board covers: the newest BOARD_MAX_FILMS). Default 50. */
  limit?: number;
}

async function contextFor(deps: ProgressDeps, now: Date, channelIds: readonly (string | null)[]): Promise<(channelId: string | null, detail: boolean) => ProgressContext> {
  const durations = new Map<string | null, UnitDurations>();
  if (deps.durations) {
    try {
      for (const id of new Set(channelIds)) durations.set(id, await deps.durations(id));
    } catch (err) {
      // The seeds for every film of this answer: one card measured and the next seeded would not compare.
      durations.clear();
      deps.warn?.('The measured durations could not be read: the progress estimates use the seeds', err);
    }
  }
  return (channelId, detail) => {
    const measured = durations.get(channelId);
    return {
      now: now.toISOString(),
      autopilotEnabled: deps.config.autopilotEnabled,
      workerConcurrency: deps.config.workerConcurrency,
      lockTimeoutMs: deps.config.lockTimeoutMs,
      unitCostsUsd: PROGRESS_UNIT_COSTS_USD,
      ...(measured ? { durations: measured } : {}),
      ...(detail ? { detail: true } : {}),
    };
  };
}

/**
 * The clock every age on a card is counted from: the database's, read with the films (the same clock the job times
 * are written with). With nothing read there is nothing to age, and the server's own will do.
 */
function clock(deps: ProgressDeps, loaded: readonly LoadedProduction[]): Date {
  return deps.now?.() ?? (loaded[0] ? new Date(loaded[0].readAt) : new Date());
}

/**
 * The board: every film with its progress, in the board's order (stuck, needs you, working, finished), with the counts
 * of all of them and the same per channel. `view` narrows the items, never the counts. "All of them" is the newest
 * BOARD_MAX_FILMS films the query covers.
 */
export async function productionsBoard(deps: ProgressDeps, query: BoardQuery = {}, cache?: BoardFilmsCache): Promise<ProductionsBoardView> {
  const view = query.view ?? 'all';
  // The default reading (every channel, no archived film, no internal channel) is the one Home's queue reads: shared
  // for a few seconds when the caller keeps one (BoardFilmsCache).
  const shared = cache !== undefined && !query.channel && query.archived !== true && query.internal !== true;
  const { now, films } = shared ? await cache.read(deps) : await readBoardFilms(deps, { ...(query.channel ? { channel: query.channel } : {}), archived: query.archived === true, internal: query.internal === true, max: BOARD_MAX_FILMS });
  const all = films.map((f) => ({ channel: f.loaded.snapshot.channel, card: f.progress })).sort((a, b) => compareForBoard(a.card, b.card));
  const shown = (card: ProductionProgress) => view === 'all' || (view === 'finished' ? card.waitingOn.who === 'NOBODY' : view === 'needs-me' ? needsOwner(card) : card.waitingOn.who !== 'NOBODY');
  const items = all.filter((x) => shown(x.card)).slice(0, Math.max(1, Math.min(query.limit ?? 50, 500))).map((x) => x.card);
  const listed = new Set(items.map((card) => card.id));

  const groups = new Map<string | null, { channel: BoardChannelView['channel']; cards: ProductionProgress[] }>();
  for (const { channel, card } of all) {
    const key = channel?.id ?? null;
    const group = groups.get(key);
    if (group) group.cards.push(card);
    else groups.set(key, { channel, cards: [card] });
  }
  const channels: BoardChannelView[] = [...groups.values()]
    .sort((a, b) => (a.channel === null ? 1 : b.channel === null ? -1 : a.channel.name.localeCompare(b.channel.name) || a.channel.id.localeCompare(b.channel.id)))
    .map((g) => ({ channel: g.channel, counts: boardCounts(g.cards), ids: g.cards.filter((card) => listed.has(card.id)).map((card) => card.id) }));

  return { serverNow: now.toISOString(), view, counts: boardCounts(all.map((x) => x.card)), channels, items };
}

/**
 * Every film the board covers by default (the newest BOARD_MAX_FILMS, archived films and the films of internal or
 * archived channels left out), each with its snapshot and its progress, read against one clock: the board's own
 * reading, for the Needs-you queue (dashboard S5), so a film the board counts as "needs you" is exactly a card.
 */
export async function boardFilms(deps: ProgressDeps): Promise<BoardFilms> {
  return readBoardFilms(deps, { archived: false, internal: false, max: BOARD_MAX_FILMS });
}

/** Films read against one clock, each with its snapshot and its progress (the board's reading). */
export interface BoardFilms {
  now: Date;
  films: { loaded: LoadedProduction; progress: ProductionProgress }[];
}

async function readBoardFilms(deps: ProgressDeps, filter: SnapshotFilter): Promise<BoardFilms> {
  const loaded = await loadProductionSnapshots(deps.db, filter, deps.config.videoCapUsd);
  const now = clock(deps, loaded);
  const context = await contextFor(deps, now, loaded.map((l) => l.channelId));
  return { now, films: loaded.map((l) => ({ loaded: l, progress: deriveProgress(l.snapshot, context(l.channelId, false)) })) };
}

/**
 * The board's default reading (boardFilms) shared for a few seconds, single-flight: the Making board, Home's queue and
 * the badge's count read it once between them, and callers that come while it is being read wait for that one read.
 * `clear()` drops it, so a change made through the API is seen by the next read. A failed read is not kept.
 */
export class BoardFilmsCache {
  private entry: { value: Promise<BoardFilms>; settledAt: number | null } | null = null;
  /** How many times the films were read (the measure of what the sharing saves). */
  reads = 0;

  constructor(
    private readonly ttlMs: number,
    private readonly nowMs: () => number = Date.now,
    private readonly reader: (deps: ProgressDeps) => Promise<BoardFilms> = boardFilms,
  ) {}

  read(deps: ProgressDeps): Promise<BoardFilms> {
    const e = this.entry;
    if (e && (e.settledAt === null || this.nowMs() - e.settledAt < this.ttlMs)) return e.value;
    const entry: { value: Promise<BoardFilms>; settledAt: number | null } = { value: this.reader(deps), settledAt: null };
    this.entry = entry;
    this.reads++;
    entry.value.then(
      () => {
        entry.settledAt = this.nowMs();
      },
      () => {
        if (this.entry === entry) this.entry = null;
      },
    );
    return entry.value;
  }

  clear(): void {
    this.entry = null;
  }
}

/** One film's progress, with each step's start and end (the detail view). Null: no such film (an episode's story or frame is not one). */
export async function productionProgress(deps: ProgressDeps, projectId: string): Promise<ProductionProgress | null> {
  const [loaded] = await loadProductionSnapshots(deps.db, { projectIds: [projectId], history: true }, deps.config.videoCapUsd);
  if (!loaded) return null;
  const now = clock(deps, [loaded]);
  const context = await contextFor(deps, now, [loaded.channelId]);
  return deriveProgress(loaded.snapshot, context(loaded.channelId, true));
}
