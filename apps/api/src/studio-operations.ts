import { createHash } from 'node:crypto';
import { ATTENTION_GROUP_OF, JOB_TYPE_LABELS, STATUS_LABELS, episodeWaitsOf, roundUsd, type JobType, type OpenEpisodes, type StudioActiveJob, type StudioAlert, type StudioEpisodeReport, type StudioHeartbeatView, type StudioOperationsView, type StudioSpend, type StudioSpendRow } from '@docengine/core';
import { Prisma, type Database, type Tx } from '@docengine/database';
import { UPLOAD_STALE_MS } from '@docengine/judge';
import type { FastifyInstance } from 'fastify';
import { SCHEDULER_LEASE_MS } from './background.ts';
import { boardCacheOf, type SharedReadsDeps } from './board-cache.ts';
import type { AppContainer } from './container.ts';

const DAY = 86_400_000;
const STALE_MS = { worker: 60_000, scheduler: SCHEDULER_LEASE_MS };
const UPLOAD_GRACE_MS = 15 * 60_000;
const iso = (d: Date | null) => d?.toISOString() ?? null;
const title = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 100);

/**
 * A single scan of this studio's non-mock ledger. GROUPING distinguishes calls with
 * no project from the grand total. Bound each breakdown, including every remaining
 * row in "Other" so a large catalogue still adds up to the same spend.
 */
async function spend(db: Tx, since: Date, now: Date) {
  type Group = StudioSpendRow & { dimension: 'total' | 'provider' | 'stage' | 'project' };
  const groups = await db.$queryRaw<Group[]>`
    WITH calls AS (
      SELECT pc.project_id, pc.provider,
             COALESCE(j.type::text, 'Direct ' || lower(pc.kind::text)) AS stage,
             pc.status, pc.actual_cost_usd AS actual,
             CASE WHEN pc.actual_cost_usd IS NULL THEN pc.estimated_cost_usd END AS estimated,
             pc.cost_basis = 'UNPRICED' OR (pc.status = 'SUCCEEDED' AND pc.estimated_cost_usd IS NULL AND pc.actual_cost_usd IS NULL) AS unpriced
      FROM provider_calls pc LEFT JOIN jobs j ON j.id = pc.job_id
      WHERE NOT pc.is_mock AND pc.started_at BETWEEN ${since} AND ${now}
    ), grouped AS (
      SELECT CASE WHEN GROUPING(project_id) = 0 THEN 'project' WHEN GROUPING(stage) = 0 THEN 'stage'
                  WHEN GROUPING(provider) = 0 THEN 'provider' ELSE 'total' END AS dimension,
             project_id, COALESCE(project_id::text, stage, provider) AS key,
             COUNT(*) AS calls, COALESCE(SUM(actual),0) AS actual, COALESCE(SUM(estimated),0) AS estimated,
             COUNT(*) FILTER (WHERE unpriced) AS unpriced,
             COUNT(*) FILTER (WHERE status IN ('PENDING','RUNNING')) AS pending,
             COUNT(*) FILTER (WHERE status = 'FAILED') AS failed,
             COALESCE(SUM(COALESCE(actual,estimated)) FILTER (WHERE status = 'FAILED'),0) AS failed_cost
      FROM calls GROUP BY GROUPING SETS ((), (provider), (stage), (project_id))
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY dimension ORDER BY actual + estimated DESC, key) AS position FROM grouped
    ), compact AS (
      SELECT dimension, CASE WHEN position > 40 AND key IS NOT NULL THEN 'other' ELSE key END AS key,
             CASE WHEN position <= 40 THEN project_id END AS project_id,
             calls, actual, estimated, unpriced, pending, failed, failed_cost FROM ranked
    )
    SELECT g.dimension, g.key, COALESCE(left(p.title,100),g.key,'Unassigned') AS label,
           SUM(g.calls)::int AS calls, SUM(g.actual)::float8 AS "actualUsd", SUM(g.estimated)::float8 AS "estimatedUsd",
           SUM(g.actual + g.estimated)::float8 AS "spentUsd", SUM(g.unpriced)::int AS "unpricedCalls",
           SUM(g.pending)::int AS "pendingCalls", SUM(g.failed)::int AS "failedCalls", SUM(g.failed_cost)::float8 AS "failedUsd"
    FROM compact g LEFT JOIN projects p ON p.id = g.project_id
    GROUP BY g.dimension, g.key, p.title ORDER BY "spentUsd" DESC, g.key`;
  const { dimension: _, key: _key, label: _label, ...totals } = groups.find((g) => g.dimension === 'total')!;
  const rows = (dimension: Group['dimension']) =>
    groups.filter((r) => r.dimension === dimension).map(({ dimension: _, ...r }) => {
      if (r.key === 'other') r.label = 'Other';
      else if (dimension === 'stage') r.label = JOB_TYPE_LABELS[r.key as JobType] ?? r.label;
      return r;
    });
  return { totals, byProvider: rows('provider'), byStage: rows('stage'), byProject: rows('project') };
}

// Explicit attribution only. The three branches are disjoint. A channel-wide
// purchase without an episode link stays unassigned, even for a single episode.
// Only read the episode marker from requests without a project or a job.
const episodeLedger = Prisma.sql`
  members AS (
    SELECT e.id AS episode_id, p.id AS project_id FROM cohort e
    JOIN projects p ON p.id = e.frame_project_id OR (p.episode_id = e.id AND p.kind = 'EPISODE_STORY')
  ), charges AS NOT MATERIALIZED (
    SELECT id, project_id, job_id, status, cost_basis, started_at, duration_ms, actual_cost_usd, estimated_cost_usd,
           CASE WHEN project_id IS NULL AND job_id IS NULL THEN request->>'episodeId' END AS explicit_episode
    FROM provider_calls WHERE NOT is_mock AND started_at <= CURRENT_TIMESTAMP
  ), linked AS (
    SELECT m.episode_id, pc.* FROM members m JOIN charges pc ON pc.project_id = m.project_id
    UNION ALL
    SELECT m.episode_id, pc.* FROM members m JOIN jobs j ON j.project_id = m.project_id
      JOIN charges pc ON pc.job_id = j.id WHERE pc.project_id IS NULL
    UNION ALL
    SELECT e.id, pc.* FROM cohort e JOIN charges pc ON pc.explicit_episode = e.id::text
      WHERE pc.project_id IS NULL AND pc.job_id IS NULL
  )`;

/**
 * Match spend and runtime to the same cohort. Rejected candidates and failed
 * attempts still cost money. One timed, approved master per episode. This is
 * a provider-cost metric, not an invoice. Do not quote a rate for missing costs.
 */
async function approved(db: Tx, since: Date, now: Date) {
  const [r] = await db.$queryRaw<{ episodes: number; ms: number; usd: number; incomplete: boolean }[]>`
    WITH cohort AS (
      SELECT DISTINCT ON (e.id) e.id, e.frame_project_id, c.duration_ms
      FROM approvals a JOIN episode_cuts c ON c.id = a.episode_cut_id JOIN episodes e ON e.id = c.episode_id
      WHERE a.created_at BETWEEN ${since} AND ${now} AND a.gate = 'FINAL_VIDEO' AND a.decision = 'APPROVED'
        AND e.status IN ('APPROVED','PUBLISHED') AND c.status = 'APPROVED' AND c.duration_ms > 0
      ORDER BY e.id, a.created_at DESC, a.id DESC
    ), ${episodeLedger}, costs AS (
      SELECT a.id, a.duration_ms,
             SUM(COALESCE(pc.actual_cost_usd,pc.estimated_cost_usd,0)) AS usd,
             COUNT(pc.id) = 0 OR BOOL_OR(pc.status IN ('PENDING','RUNNING') OR pc.cost_basis = 'UNPRICED'
                OR (pc.status = 'SUCCEEDED' AND pc.actual_cost_usd IS NULL AND pc.estimated_cost_usd IS NULL)) AS incomplete
      FROM cohort a LEFT JOIN linked pc ON pc.episode_id = a.id
      GROUP BY a.id, a.duration_ms
    )
    SELECT COUNT(*)::int AS episodes, COALESCE(SUM(duration_ms),0)::float8 AS ms,
           COALESCE(SUM(usd),0)::float8 AS usd, COALESCE(BOOL_OR(incomplete),false) AS incomplete FROM costs`;
  const minutes = r!.ms / 60_000;
  return { approvedMinutes: minutes, approvedEpisodes: r!.episodes, approvedUsd: r!.usd, costPerApprovedMinuteUsd: minutes && !r!.incomplete ? roundUsd(r!.usd / minutes) : null };
}

/** One aggregate per episode, including work done before the 30-day reporting window. */
async function episodeReports(db: Tx): Promise<StudioEpisodeReport[]> {
  type Recent = Omit<StudioEpisodeReport, 'createdAt' | 'lastRecovery' | 'lastRecoveryAt'> & {
    createdAt: Date;
    lastRecoveryAt: Date | null;
    recoveryType: JobType | null;
    recoveryState: 'QUEUED' | 'RUNNING' | 'FAILED' | 'CANCELLED' | 'SUCCEEDED' | null;
  };
  const rows = await db.$queryRaw<Recent[]>`
    WITH cohort AS (
      SELECT id, frame_project_id, theme, status, created_at, updated_at, episode_cap_usd, stories_target, order_version
      FROM episodes ORDER BY created_at DESC, id DESC LIMIT 3
    ), ${episodeLedger}, attempts AS (
      SELECT m.episode_id, j.id, j.type::text AS stage, j.status::text AS state, j.created_at,
             j.started_at, j.completed_at, j.updated_at, j.attempts,
             EXISTS (SELECT 1 FROM project_events ev WHERE ev.job_id = j.id AND ev.type = 'JOB_QUEUED'
                     AND ev.data ? 'retryOf') AS manual
      FROM members m JOIN jobs j ON j.project_id = m.project_id
    ), work AS (
      SELECT episode_id, stage, COUNT(*) AS jobs, MIN(created_at) AS first_at,
             COUNT(*) FILTER (WHERE state = 'FAILED') AS failures,
             SUM(GREATEST(attempts - 1, 0) + CASE WHEN manual AND attempts > 0 THEN 1 ELSE 0 END) AS retries,
             SUM(CASE WHEN started_at IS NOT NULL AND (state = 'RUNNING' OR completed_at IS NOT NULL)
                   THEN GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(completed_at,CURRENT_TIMESTAMP) - started_at)) * 1000) END) AS ms
      FROM attempts GROUP BY episode_id, stage
    ), recoveries AS (
      SELECT DISTINCT ON (episode_id) episode_id, stage, state,
             CASE WHEN state = 'QUEUED' THEN updated_at ELSE COALESCE(completed_at, started_at, created_at) END AS at
      FROM attempts WHERE attempts > 1 OR manual OR (state = 'QUEUED' AND attempts > 0)
      ORDER BY episode_id, at DESC, id DESC
    ), costs AS (
      SELECT pc.episode_id, COALESCE(j.type::text,'DIRECT') AS stage, COUNT(*) AS calls,
             COALESCE(SUM(pc.actual_cost_usd),0) AS actual,
             COALESCE(SUM(pc.estimated_cost_usd) FILTER (WHERE pc.actual_cost_usd IS NULL),0) AS estimated,
             COUNT(*) FILTER (WHERE pc.cost_basis = 'UNPRICED' OR
               (pc.status = 'SUCCEEDED' AND pc.actual_cost_usd IS NULL AND pc.estimated_cost_usd IS NULL)) AS unpriced,
             COUNT(*) FILTER (WHERE pc.status IN ('PENDING','RUNNING')) AS pending,
             COUNT(*) FILTER (WHERE pc.status = 'FAILED') AS failed,
             COALESCE(SUM(COALESCE(pc.actual_cost_usd,pc.estimated_cost_usd)) FILTER (WHERE pc.status = 'FAILED'),0) AS failed_cost,
             SUM(pc.duration_ms) FILTER (WHERE j.id IS NULL) AS direct_ms
      FROM linked pc LEFT JOIN jobs j ON j.id = pc.job_id GROUP BY pc.episode_id, j.type
    ), totals AS (
      SELECT episode_id, SUM(calls) AS calls, SUM(actual) AS actual, SUM(estimated) AS estimated, SUM(unpriced) AS unpriced,
             SUM(pending) AS pending, SUM(failed) AS failed, SUM(failed_cost) AS failed_cost,
             SUM(retries) AS retries, SUM(failures) AS failures,
             jsonb_agg(jsonb_build_object(
               'label',stage, 'jobCount',COALESCE(jobs,0), 'failedJobs',COALESCE(failures,0),
               'retryAttempts',COALESCE(retries,0), 'elapsedMs',ROUND(COALESCE(ms,direct_ms)),
               'spentUsd',COALESCE(actual + estimated,0)) ORDER BY first_at NULLS LAST, stage) AS stages
      FROM work FULL OUTER JOIN costs USING (episode_id, stage) GROUP BY episode_id
    )
    SELECT e.id, left(COALESCE(NULLIF(e.theme,''),p.title),100) AS title, e.status::text AS status,
           e.created_at AS "createdAt", e.episode_cap_usd::float8 AS "capUsd",
           ROUND(GREATEST(0, EXTRACT(EPOCH FROM
             ((CASE WHEN e.status IN ('CANCELLED','DENIED','REJECTED','PUBLISHED') THEN e.updated_at ELSE CURRENT_TIMESTAMP END)
               - e.created_at)) * 1000))::float8 AS "elapsedMs",
           seg.rendered AS "renderedStories", COALESCE(NULLIF(seg.total,0),e.stories_target) AS "totalStories",
           COALESCE(t.calls,0)::int AS calls, COALESCE(t.actual,0)::float8 AS "actualUsd",
           COALESCE(t.estimated,0)::float8 AS "estimatedUsd", COALESCE(t.actual+t.estimated,0)::float8 AS "spentUsd",
           COALESCE(t.unpriced,0)::int AS "unpricedCalls", COALESCE(t.pending,0)::int AS "pendingCalls",
           COALESCE(t.failed,0)::int AS "failedCalls", COALESCE(t.failed_cost,0)::float8 AS "failedUsd",
           COALESCE(t.retries,0)::int AS "retryAttempts", COALESCE(t.failures,0)::int AS "failedJobs",
           r.at AS "lastRecoveryAt", r.stage AS "recoveryType", r.state AS "recoveryState",
           COALESCE(t.stages,'[]'::jsonb) AS stages
    FROM cohort e JOIN projects p ON p.id = e.frame_project_id
    LEFT JOIN totals t ON t.episode_id = e.id LEFT JOIN recoveries r ON r.episode_id = e.id
    CROSS JOIN LATERAL (
      SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'RENDERED')::int AS rendered
      FROM episode_segments WHERE episode_id = e.id AND order_version = e.order_version AND role = 'STORY' AND status <> 'SUPERSEDED'
    ) seg ORDER BY e.created_at DESC, e.id DESC`;
  const actions = { QUEUED: 'queued', RUNNING: 'started', FAILED: 'failed', CANCELLED: 'cancelled', SUCCEEDED: 'completed' };
  return rows.map(({ createdAt, lastRecoveryAt, recoveryType, recoveryState, ...episode }) => ({
    ...episode,
    title: title(episode.title),
    createdAt: createdAt.toISOString(),
    lastRecoveryAt: iso(lastRecoveryAt),
    lastRecovery: recoveryType && recoveryState ? `${JOB_TYPE_LABELS[recoveryType]} retry ${actions[recoveryState]}` : null,
    stages: episode.stages.map((s) => ({ ...s, label: s.label === 'DIRECT' ? 'Direct calls' : JOB_TYPE_LABELS[s.label as JobType] })),
  }));
}

type JobSummary = Pick<StudioOperationsView, 'retriedJobs' | 'retryAttempts' | 'failedJobs'> & StudioOperationsView['queue'];

/** Actual repeat attempts and manually retried jobs, not scheduled retries still waiting to run. */
async function jobSummary(db: Tx, since: Date, now: Date, stale: Date) {
  const [r] = await db.$queryRaw<JobSummary[]>`
    WITH counted AS (
      SELECT j.status, j.completed_at, COALESCE(j.locked_at,j.started_at,j.created_at) AS last_seen,
             CASE WHEN j.started_at BETWEEN ${since} AND ${now} THEN GREATEST(j.attempts - 1, 0)
               + CASE WHEN EXISTS (SELECT 1 FROM project_events ev WHERE ev.job_id = j.id AND ev.type = 'JOB_QUEUED'
                                      AND ev.data ? 'retryOf') THEN 1 ELSE 0 END
               ELSE 0 END AS retries
      FROM jobs j WHERE j.status IN ('QUEUED','RUNNING') OR j.started_at >= ${since} OR j.completed_at >= ${since}
    )
    SELECT COUNT(*) FILTER (WHERE status = 'RUNNING')::int AS running,
           COUNT(*) FILTER (WHERE status = 'QUEUED')::int AS queued,
           COUNT(*) FILTER (WHERE status = 'RUNNING' AND last_seen < ${stale})::int AS stalled,
           COUNT(*) FILTER (WHERE retries > 0)::int AS "retriedJobs", COALESCE(SUM(retries),0)::int AS "retryAttempts",
           COUNT(*) FILTER (WHERE status = 'FAILED' AND completed_at BETWEEN ${since} AND ${now})::int AS "failedJobs"
    FROM counted`;
  return r!;
}

type Active = Omit<StudioActiveJob, 'checkpoint' | 'heartbeatAt' | 'checkpointAt' | 'queuedAt' | 'startedAt'> & {
  startedAt: Date | null;
  queuedAt: Date;
  heartbeatAt: Date | null;
  progressAt: Date | null;
  savedAt: Date | null;
  activityAt: Date | null;
  completed: number;
  assets: number;
  rendered: number | null;
  saved: boolean;
  paused: boolean;
};

/**
 * Queue.heartbeat only updates locked_at. Never echo checkpoint JSON or progress
 * messages, which can include prompts. A checkpoint inherited on retry has no
 * trustworthy save time until a fresh update during that attempt.
 */
async function activeJobs(db: Tx, stale: Date): Promise<StudioActiveJob[]> {
  const rows = await db.$queryRaw<Active[]>`
    WITH sample AS (
      SELECT j.id, j.project_id AS "projectId", j.type::text AS type, j.status::text AS status, j.attempts,
             j.created_at AS "queuedAt", j.started_at AS "startedAt", j.locked_at AS "heartbeatAt",
             j.checkpoint IS NOT NULL AS saved,
             CASE WHEN j.checkpoint IS NOT NULL AND j.status = 'RUNNING' AND j.updated_at > j.started_at THEN j.updated_at END AS "savedAt",
             j.status = 'RUNNING' AND COALESCE(j.locked_at,j.started_at,j.created_at) < ${stale} AS stalled,
             j.run_after
      FROM jobs j WHERE j.status IN ('QUEUED','RUNNING')
      ORDER BY stalled DESC, j.status = 'RUNNING' DESC, j.run_after, j.created_at, j.id LIMIT 32
    )
    SELECT s.id, s."projectId", s.type, s.status, s.attempts, s."queuedAt", s."startedAt", s."heartbeatAt", s.saved, s."savedAt", s.stalled, left(p.title,100) AS "projectTitle", COALESCE(c.status <> 'ACTIVE', false) AS paused,
           ev."progressAt", ev.rendered, pc."activityAt", pc.completed, pc.assets
    FROM sample s JOIN projects p ON p.id = s."projectId" LEFT JOIN channels c ON c.id = p.channel_id
    LEFT JOIN LATERAL (
      SELECT created_at AS "progressAt",
             CASE WHEN s.status = 'RUNNING' AND created_at >= s."startedAt" AND data->>'step' = 'render'
                   AND jsonb_typeof(data->'progress') = 'number'
                  THEN ROUND(100 * LEAST(1,GREATEST(0,(data->>'progress')::numeric)))::int END AS rendered
      FROM project_events WHERE job_id = s.id AND type = 'JOB_PROGRESS'
      ORDER BY created_at DESC, id DESC LIMIT 1
    ) ev ON true
    LEFT JOIN LATERAL (
      SELECT MAX(COALESCE(completed_at,started_at)) AS "activityAt", COUNT(completed_at)::int AS completed,
             COUNT(DISTINCT output_asset_id)::int AS assets
      FROM provider_calls WHERE job_id = s.id
    ) pc ON true ORDER BY s.stalled DESC, s.status = 'RUNNING' DESC, s.run_after, s."queuedAt", s.id`;
  return rows.map(({ paused, progressAt, savedAt, activityAt, completed, assets, rendered, saved, heartbeatAt, queuedAt, startedAt, ...job }) => {
    const at = [savedAt, activityAt, progressAt].filter((d): d is Date => d !== null).sort((a, b) => +b - +a)[0];
    const details = [];
    if (job.status === 'QUEUED') details.push(paused ? 'Channel paused' : job.attempts ? 'Retry queued' : 'Waiting for a worker');
    if (rendered !== null) details.push(`Rendering ${rendered}%`);
    if (assets) details.push(`${assets} asset${assets === 1 ? '' : 's'} saved`);
    if (saved) details.push('Checkpoint saved');
    if (completed) details.push(`${completed} provider call${completed === 1 ? '' : 's'} completed`);
    if (!details.length) details.push(at ? (at === activityAt ? 'Provider request started' : 'Progress recorded') : 'Waiting for first update');
    return { ...job, projectTitle: title(job.projectTitle), heartbeatAt: iso(heartbeatAt), queuedAt: queuedAt.toISOString(), startedAt: iso(startedAt), checkpointAt: iso(at ?? null), checkpoint: details.join(' · ') };
  });
}

/** Only the newest signal for each role matters. Process IDs and hostnames stay private. */
async function health(db: Tx, now: Date): Promise<StudioHeartbeatView[]> {
  const rows = await db.$queryRaw<{ role: string; seen_at: Date; started_at: Date }[]>`
    SELECT DISTINCT ON (role) role, seen_at, started_at FROM studio_heartbeats
    WHERE role IN ('worker','scheduler') ORDER BY role, seen_at DESC`;
  return (['worker', 'scheduler'] as const).map((role) => {
    const r = rows.find((row) => row.role === role);
    return { role, seenAt: iso(r?.seen_at ?? null), startedAt: iso(r?.started_at ?? null), status: !r ? 'unknown' : +now - +r.seen_at >= STALE_MS[role] ? 'stale' : 'healthy' };
  });
}

function systemAlerts(heartbeats: StudioHeartbeatView[], jobs: StudioActiveJob[], totals: StudioSpend, uptimeMs: number): StudioAlert[] {
  const alerts: StudioAlert[] = [];
  for (const h of heartbeats) {
    if (h.status === 'healthy' || (h.status === 'unknown' && uptimeMs < 60_000)) continue;
    const message = h.status === 'unknown' ? `No ${h.role} heartbeat recorded. Check the worker service.` : `The ${h.role} stopped reporting. Check the worker service.`;
    alerts.push({ id: `heartbeat-${h.role}-${h.seenAt ?? 'missing'}`, kind: 'heartbeat', severity: 'critical', message, projectId: null, episodeId: null });
  }
  for (const job of jobs) {
    if (!job.stalled) continue;
    alerts.push({ id: `stalled-${job.id}-${job.attempts}`, kind: 'stalled', severity: 'critical', message: `${job.projectTitle} has an expired job heartbeat. Check worker recovery.`, projectId: job.projectId, episodeId: null });
  }
  if (totals.unpricedCalls) {
    const n = totals.unpricedCalls;
    alerts.push({ id: 'unpriced', kind: 'unpriced', severity: 'warning', message: `${n} provider call${n === 1 ? ' has' : 's have'} incomplete pricing. Recorded spend may be low.`, projectId: null, episodeId: null });
  }
  return alerts;
}

/** Only live conditions. The underlying project, publication or episode resolves an alert by moving on. */
async function productionAlerts(db: Tx, now: Date): Promise<StudioAlert[]> {
  const alerts: StudioAlert[] = [];
  // A successful retry clears an old failure. Upload eligibility (not_before)
  // is distinct from public release (publish_at). Never poke the Publisher.
  const uploads = await db.$queryRaw<{ id: string; projectId: string; episodeId: string | null; title: string; status: string; attempts: number; missed: boolean }[]>`
    WITH latest AS (
      SELECT DISTINCT ON (project_id) id, project_id, channel_id, status, attempts, publish_at, updated_at,
             COALESCE(not_before, created_at) AS due
      FROM publications ORDER BY project_id, created_at DESC, id DESC
    )
    SELECT u.id, u.project_id AS "projectId", p.episode_id AS "episodeId", left(p.title,100) AS title, u.status, u.attempts,
           COALESCE(u.publish_at < ${now}, false) AS missed
    FROM latest u JOIN projects p ON p.id = u.project_id JOIN channels c ON c.id = u.channel_id
    WHERE p.archived_at IS NULL AND (
      u.status = 'FAILED'
      OR (u.status = 'UPLOADING' AND u.updated_at < ${new Date(+now - UPLOAD_STALE_MS)})
      OR (u.status IN ('SCHEDULED','WAITING') AND c.status = 'ACTIVE' AND u.due <= ${now}
          AND (u.publish_at < ${now} OR u.due < ${new Date(+now - UPLOAD_GRACE_MS)}))
    ) ORDER BY u.due, u.id LIMIT 16`;
  for (const u of uploads) {
    const failed = u.status === 'FAILED';
    const name = title(u.title);
    const message = failed ? `Upload failed for ${name}. Review delivery before retrying.`
      : u.status === 'UPLOADING' ? `The upload for ${name} has stopped reporting. Check for a copy before retrying.`
      : u.missed ? `${name} has passed its publication time without a confirmed upload.`
      : `${name} has waited over 15 minutes for an upload attempt. Check the publishing queue.`;
    alerts.push({ id: `upload-${u.id}-${u.status}-${u.attempts}`, kind: failed ? 'delivery' : 'overdue', severity: 'critical', message, projectId: u.projectId, episodeId: u.episodeId });
  }

  // This warning measures recorded spend. Outstanding commitments remain in the Director's own budget check.
  type Episode = { id: string; theme: string; status: string; hold: string | null; since: Date; spent: number; cap: number; adjustment: string | null };
  const episodes = await db.$queryRaw<Episode[]>`
    WITH open AS (
      SELECT e.id, left(COALESCE(NULLIF(e.theme,''),f.title),100) AS theme, e.status::text AS status,
             left(split_part(e.hold_reason, ':', 1),32) AS hold, COALESCE(e.held_at,e.updated_at) AS since,
             e.episode_cap_usd AS cap, e.frame_project_id
      FROM episodes e JOIN projects f ON f.id = e.frame_project_id
      WHERE e.status NOT IN ('PUBLISHED','DENIED','REJECTED','CANCELLED','APPROVED')
    ), live AS (
      SELECT e.*, COALESCE((
        SELECT SUM(COALESCE(pc.actual_cost_usd,pc.estimated_cost_usd)) FROM projects p
        JOIN provider_calls pc ON pc.project_id = p.id AND NOT pc.is_mock
        WHERE p.id = e.frame_project_id OR (p.episode_id = e.id AND p.kind = 'EPISODE_STORY')
      ),0) AS spent FROM open e
    )
    SELECT id, theme, status, hold, since, spent::float8 AS spent, cap::float8 AS cap,
           (SELECT ev.id FROM project_events ev WHERE ev.project_id = live.frame_project_id AND ev.type = 'EPISODE_CAP_CHANGED'
            ORDER BY ev.created_at DESC, ev.id DESC LIMIT 1) AS adjustment
    FROM live WHERE hold IS NOT NULL OR status IN ('PITCHED','AWAITING_APPROVAL') OR spent >= cap * 0.9
    ORDER BY (hold IS NOT NULL) DESC, since, id LIMIT 24`;
  for (const e of episodes) {
    const ref = { projectId: null, episodeId: e.id };
    const name = title(e.theme);
    if (e.hold === 'budget' || e.spent >= e.cap * 0.9) {
      const blocked = e.hold === 'budget' || e.spent >= e.cap;
      alerts.push({ ...ref, id: `budget-${e.id}-${e.adjustment ?? 'initial'}-${blocked ? 'stop' : 'near'}`, kind: 'budget', severity: blocked ? 'critical' : 'warning',
        message: `${name} has used US$${e.spent.toFixed(2)} of US$${e.cap.toFixed(2)}. ${blocked ? 'Review the budget before continuing.' : 'At most 10% remains.'}` });
    }
    if (e.hold === 'budget') continue;
    const eventId = `episode-${e.id}-${+e.since}`;
    if (e.hold === 'job-failed') {
      alerts.push({ ...ref, id: eventId, kind: 'failed', severity: 'critical', message: `A step failed for ${name}. Review the episode before retrying.` });
    } else if (e.hold || e.status === 'PITCHED' || e.status === 'AWAITING_APPROVAL') {
      const action = e.hold === 'first-script' ? 'Review the first script' : e.hold === 'first-watch' ? 'Watch the finished story' : e.hold ? 'Review the hold' : e.status === 'PITCHED' ? 'Review the pitch' : 'Review the final cut';
      alerts.push({ ...ref, id: eventId, kind: 'approval', severity: 'info', message: `${action} for ${name}.` });
    }
  }

  const films = await db.project.findMany({
    where: {
      kind: 'FILM', archivedAt: null,
      status: { in: ['FAILED', 'RESEARCH_REVIEW', 'STORY_SELECTION', 'STORY_REVIEW', 'SCRIPT_REVIEW', 'VOICE_REVIEW', 'STORYBOARD_REVIEW', 'VISUAL_REVIEW', 'QA'] },
      jobs: { none: { status: { in: ['QUEUED', 'RUNNING'] } } },
      OR: [{ channelId: null }, { channel: { status: 'ACTIVE' } }],
    },
    select: { id: true, title: true, status: true, statusChangedAt: true },
    orderBy: [{ statusChangedAt: 'asc' }, { id: 'asc' }], take: 16,
  });
  for (const film of films) {
    const failed = film.status === 'FAILED';
    alerts.push({ id: `film-${film.id}-${+film.statusChangedAt}`, kind: failed ? 'failed' : 'approval', severity: failed ? 'critical' : 'info',
      message: failed ? `A step failed for ${title(film.title)}.` : `${title(film.title)} is at ${STATUS_LABELS[film.status].toLowerCase()}.`, projectId: film.id, episodeId: null });
  }
  return alerts;
}

/** How many of the episodes' own waits become alerts at most, as the other lists here. */
const EPISODE_ALERTS_MAX = 16;

/**
 * KI-976: what waits or has failed inside an open episode (a story's step at Manual, names to check): the cards Home
 * makes of the same reading (episodeWaitsOf), in the same words, those that failed first and then the longest waiting.
 * The episode's own gate, hold and failed upload have their alerts above. An episode that could not be read is said,
 * never left out. Null: episodes are switched off. `failed`: nothing of them could be read.
 */
export function episodeAlerts(open: OpenEpisodes | 'failed' | null): StudioAlert[] {
  if (open === null) return [];
  const unread = (name: string, id: string, episodeId: string | null): StudioAlert => ({
    id: `unread-${id}`, kind: 'stalled', severity: 'warning', projectId: null, episodeId,
    message: `What waits for you on ${name} could not be read just now. Open Making to see.`,
  });
  if (open === 'failed') return [unread('your episodes', 'all', null)];
  const waits = open.read
    .flatMap((e) => episodeWaitsOf(e).map((n) => ({ e, n, failed: ATTENTION_GROUP_OF[n.card] === 'FAILED' })))
    .sort((a, b) =>
      Number(b.failed) - Number(a.failed)
      || (a.n.since ?? '').localeCompare(b.n.since ?? '')
      || a.n.projectId.localeCompare(b.n.projectId));
  return [
    ...open.unread.map((e) => unread(title(e.title), e.id, e.id)),
    ...waits.slice(0, EPISODE_ALERTS_MAX).map(({ e, n, failed }): StudioAlert => ({
      id: `wait-${e.id}-${n.projectId}-${n.card}-${n.since ?? 'open'}`,
      kind: failed ? 'failed' : 'approval',
      severity: failed ? 'critical' : 'info',
      message: `${title(e.title)}: ${n.title}${/[.!?]$/.test(n.title) ? '' : '.'}`,
      projectId: n.projectId,
      episodeId: e.id,
    })),
  ];
}

/** A consistent database snapshot. No scans of application-side prompt/log payloads or per-job round trips. */
export function studioOperationsSnapshot(
  db: Database,
  lockTimeoutMs: number,
  uptimeMs: number,
  open: OpenEpisodes | 'failed' | null = null,
): Promise<StudioOperationsView> {
  return db.$transaction(async (tx) => {
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT CURRENT_TIMESTAMP(3) AS now`;
    const now = clock!.now;
    const since = new Date(+now - 30 * DAY);
    const stale = new Date(+now - lockTimeoutMs);
    const costs = await spend(tx, since, now);
    const cohort = await approved(tx, since, now);
    const recentEpisodes = await episodeReports(tx);
    const { retriedJobs, retryAttempts, failedJobs, ...queue } = await jobSummary(tx, since, now, stale);
    const jobs = await activeJobs(tx, stale);
    const heartbeats = await health(tx, now);
    const alerts = [
      ...systemAlerts(heartbeats, jobs, costs.totals, uptimeMs),
      ...await productionAlerts(tx, now),
      ...episodeAlerts(open),
    ];
    // A phone can remember which incidents it has seen without storing episode or project identifiers.
    for (const alert of alerts) alert.id = createHash('sha256').update(alert.id).digest('base64url');
    const priority = { critical: 0, warning: 1, info: 2 };
    alerts.sort((a, b) => priority[a.severity] - priority[b.severity]);
    return { generatedAt: now.toISOString(), since: since.toISOString(), ...costs, ...cohort, recentEpisodes, retriedJobs, retryAttempts, failedJobs, queue, jobs, heartbeats, alerts };
  }, { isolationLevel: 'RepeatableRead', timeout: 10_000 });
}

/** What the page reads with: the shared readings, and whether episodes are switched on (absent: they are not). */
type OperationsDeps = SharedReadsDeps & {
  env: Pick<AppContainer['env'], 'JOB_LOCK_TIMEOUT_MS'> & Partial<Pick<AppContainer['env'], 'EPISODES_ENABLED'>>;
};

/** One studio per DB. Concurrent polls share a read only inside this app instance. */
export async function studioOperationsRoutes(app: FastifyInstance, c: OperationsDeps): Promise<void> {
  const started = performance.now();
  let reading: Promise<StudioOperationsView> | null = null;
  let until = 0;
  app.get('/api/studio/operations', async (_req, reply) => {
    reply.header('cache-control', 'private, no-store');
    if (!reading || performance.now() >= until) {
      until = Infinity;
      // KI-976: the open episodes, by their own pages' loader (the reading Home shares), before the snapshot's own
      // transaction.
      const open = c.env.EPISODES_ENABLED
        ? boardCacheOf(c).episodes().catch(() => 'failed' as const)
        : Promise.resolve(null);
      const snapshot = (read: OpenEpisodes | 'failed' | null) =>
        studioOperationsSnapshot(c.db, c.env.JOB_LOCK_TIMEOUT_MS, performance.now() - started, read);
      reading = open.then(snapshot).then(
        (result) => { until = performance.now() + (c.env.NODE_ENV === 'test' ? 0 : 5_000); return result; },
        (error) => { reading = null; throw error; },
      );
    }
    return reading;
  });
}
