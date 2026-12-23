import {
  ACTIVITY_KINDS,
  ACTIVITY_WORDS,
  APPROVAL_DECISIONS,
  APPROVAL_GATES,
  CHANNEL_STATUSES,
  DEFAULT_ACTIVITY_KINDS,
  JOB_TYPES,
  JUDGE_GATES,
  JUDGE_VERDICTS,
  PROJECT_STATUSES,
  activityActorOf,
  approvalWords,
  channelStatusWords,
  fillWords,
  jobDoneWords,
  jobFailedWords,
  plainError,
  judgementWords,
  statusChangeWords,
  type ActivityKind,
  type ActivityLine,
  type ActivityView,
  type ApprovalDecision,
  type ApprovalGate,
  type ChannelStatus,
  type JobType,
  type JudgeGate,
  type JudgeVerdict,
  type ProjectStatus,
} from '@docengine/core';
import { Prisma } from '@docengine/database';
import { digestCutOf, digestCutWords } from './digest-cut.ts';
import type { ProgressDb } from './progress/loader.ts';

/**
 * The activity feed (dashboard S5, owner-controls OC-6): what the studio did, newest first, read from what is already
 * stored. No table of its own and nothing written: a film's events (status changes, approvals, the Autopilot's
 * actions, the Judge's judgements, failed and finished jobs, archives), its publications (approved, uploaded,
 * failed), the channels' idea batches and Gate 1 decisions, and the channels' status changes.
 *
 * What is not stored as a row is not here: a change of a channel's autonomy level, its guide or profile, its
 * publishing connection, or a setting (KNOWN_ISSUES KI-222). Internal channels and their films are never shown.
 *
 * Two statements per page, whatever its size: the page (every source as one UNION ALL, each source cut to the page's
 * size before they are merged), then the costs and mock flags of the page's lines.
 */

export const ACTIVITY_PAGE = 50;
export const ACTIVITY_PAGE_MAX = 200;

export interface ActivityQuery {
  /** Only this channel's lines (its id). */
  channelId?: string | null;
  /** Only lines at or after this time. */
  since?: Date | null;
  /** Default DEFAULT_ACTIVITY_KINDS. */
  kinds?: readonly ActivityKind[];
  /** The cursor of the page before (ActivityView.next). */
  before?: string | null;
  limit?: number;
  /** EPISODES_ENABLED: the lines of an anthology's productions (episodes, their stories and frames) too. Default: films only. */
  episodes?: boolean;
}

/** The project event types each kind reads. */
const EVENT_TYPES: Readonly<Partial<Record<ActivityKind, readonly string[]>>> = {
  STATUS: ['STATUS_CHANGED', 'PROJECT_ARCHIVED', 'PROJECT_UNARCHIVED'],
  APPROVAL: ['APPROVAL_RECORDED'],
  AUTOPILOT: ['AUTOPILOT_ACTION'],
  JUDGEMENT: ['JUDGEMENT_RECORDED'],
  JOB_FAILED: ['JOB_FAILED'],
  JOB_DONE: ['JOB_SUCCEEDED'],
};

/** "2026-12-04T10:00:00.000Z|event:0193…": the last line's time and id. Null: not a cursor. */
export function parseCursor(raw: string | null | undefined): { at: Date; id: string } | null {
  if (!raw) return null;
  const bar = raw.indexOf('|');
  if (bar < 0) return null;
  const at = new Date(raw.slice(0, bar));
  const id = raw.slice(bar + 1);
  if (Number.isNaN(at.getTime()) || !/^[a-z-]+:[0-9a-f-]{36}$/.test(id)) return null;
  return { at, id };
}

export const cursorOf = (line: Pick<ActivityLine, 'at' | 'id'>) => `${line.at}|${line.id}`;

/** The kinds named that the feed does not know ("NOPE" in "APPROVAL,NOPE"): the route answers 400 for any. */
export function unknownKinds(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k !== '' && !(ACTIVITY_KINDS as readonly string[]).includes(k.toUpperCase()));
}

/** The kinds asked for ("APPROVAL,AUTOPILOT"), unknown ones dropped; none: the default ones. */
export function parseKinds(raw: string | null | undefined): ActivityKind[] {
  const asked = (raw ?? '')
    .split(',')
    .map((k) => k.trim().toUpperCase())
    .filter((k): k is ActivityKind => (ACTIVITY_KINDS as readonly string[]).includes(k));
  return asked.length > 0 ? [...new Set(asked)] : [...DEFAULT_ACTIVITY_KINDS];
}

/** One row of the page, as the statement returns it. */
export interface ActivityRow {
  line_id: string;
  at: Date;
  kind: ActivityKind;
  source: string;
  actor: string | null;
  message: string | null;
  data: unknown;
  job_id: string | null;
  call_id: string | null;
  project_id: string | null;
  project_slug: string | null;
  project_title: string | null;
  project_kind: string | null;
  channel_id: string | null;
  channel_slug: string | null;
  channel_name: string | null;
  job_type: string | null;
  judgement_cost: Prisma.Decimal | number | string | null;
  judgement_call: string | null;
  /** The Judge's one-paragraph summary (JUDGEMENT_RECORDED lines only). */
  judgement_summary: string | null;
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => (typeof v === 'string' && (all as readonly string[]).includes(v) ? (v as T) : null);
const firstLine = (s: string | null | undefined, max = 300): string => {
  const line = (s ?? '').split('\n')[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const withReason = (what: string, reason: unknown) => (text(reason) ? `${what}: ${firstLine(text(reason), 200)}` : what);

/** What a row says, in a sentence: from ACTIVITY_WORDS, or as recorded (the Autopilot's own sentence). */
export function activityWhat(row: Pick<ActivityRow, 'source' | 'message' | 'data' | 'job_type'> & { judgement_summary?: string | null }): string {
  const d = record(row.data);
  const lines = ACTIVITY_WORDS.lines;
  switch (row.source) {
    case 'STATUS_CHANGED': {
      const from = oneOf<ProjectStatus>(PROJECT_STATUSES, d.from);
      const to = oneOf<ProjectStatus>(PROJECT_STATUSES, d.to);
      return from && to ? statusChangeWords(from, to) : firstLine(row.message);
    }
    case 'PROJECT_ARCHIVED':
      return withReason(lines.archived, d.reason);
    case 'PROJECT_UNARCHIVED':
      return withReason(lines.unarchived, d.reason);
    case 'APPROVAL_RECORDED': {
      const [gate, decision] = (row.message ?? '').split(':').map((s) => s.trim());
      const g = oneOf<ApprovalGate>(APPROVAL_GATES, gate);
      const dec = oneOf<ApprovalDecision>(APPROVAL_DECISIONS, decision);
      return g && dec ? withReason(approvalWords(g, dec), d.notes) : firstLine(row.message);
    }
    case 'JOB_FAILED': {
      const type = oneOf<JobType>(JOB_TYPES, row.job_type);
      return type ? jobFailedWords(type) : firstLine(row.message);
    }
    case 'JOB_SUCCEEDED': {
      const type = oneOf<JobType>(JOB_TYPES, row.job_type);
      return type ? jobDoneWords(type) : firstLine(row.message);
    }
    case 'PUBLICATION_APPROVED':
      return lines.published;
    case 'PUBLICATION_UPLOADED':
      return lines.uploaded;
    case 'PUBLICATION_FAILED':
      return lines.uploadFailed;
    case 'IDEA_BATCH': {
      if (d.status === 'FAILED') return lines.ideasFailed;
      if (d.status === 'RUNNING') return fillWords(lines.ideasAsked, { n: num(d.requested) ?? 0 });
      return fillWords(lines.ideasPitched, { pitched: num(d.pitched) ?? 0, rejected: num(d.rejected) ?? 0, duplicates: num(d.duplicates) ?? 0 });
    }
    case 'IDEA_DECIDED': {
      const title = text(d.title) ?? '';
      if (d.status === 'DENIED') return withReason(fillWords(lines.ideaDenied, { title }), d.reason);
      if (d.status === 'REJECTED') return fillWords(lines.ideaRejected, { title });
      if (d.status === 'EXPIRED') return fillWords(lines.ideaExpired, { title });
      return fillWords(lines.ideaApproved, { title });
    }
    case 'JUDGEMENT_RECORDED': {
      // The recorded message carries the verdict's code ("ESCALATE"): say it in words, then the Judge's summary.
      const gate = oneOf<JudgeGate>(JUDGE_GATES, d.gate);
      const verdict = oneOf<JudgeVerdict>(JUDGE_VERDICTS, d.verdict);
      return gate && verdict ? withReason(judgementWords(gate, verdict, num(d.score), d.advisory === true), row.judgement_summary) : firstLine(row.message);
    }
    case 'CHANNEL_STATUS': {
      const to = oneOf<ChannelStatus>(CHANNEL_STATUSES, d.to);
      return to ? withReason(channelStatusWords(to), d.reason) : firstLine(row.message);
    }
    default:
      // The Autopilot's actions: their own sentence, as the Autopilot wrote it.
      return firstLine(row.message) || row.source;
  }
}

/**
 * A failure's reason, under its line in one plain sentence (plainError: the provider's raw body left out), and what a
 * judgement's Judge was not shown of the work when its digest was over the bound (KI-899); null for every other line,
 * whose sentence says it all.
 */
export function activityDetail(row: Pick<ActivityRow, 'source' | 'message' | 'data'>): string | null {
  const d = record(row.data);
  if (row.source === 'JOB_FAILED') return plainError(text(d.error) ?? row.message?.replace(/^.*?failed after \d+ attempt\(s\):\s*/, '') ?? null);
  if (row.source === 'PUBLICATION_FAILED' || (row.source === 'IDEA_BATCH' && d.status === 'FAILED')) return plainError(text(d.error));
  // KI-899: a judgement whose Judge was not shown the whole work says so under its line, with what was left out.
  if (row.source === 'JUDGEMENT_RECORDED') {
    const cut = digestCutOf(d);
    return cut ? digestCutWords(cut) : null;
  }
  return null;
}

/** Who did it, from the actor the row records (the Autopilot's and the Judge's lines are theirs whatever the actor). */
export function activityWho(row: Pick<ActivityRow, 'source' | 'actor'>): ActivityLine['who'] {
  if (row.source === 'AUTOPILOT_ACTION') return 'AUTOPILOT';
  if (row.source === 'JUDGEMENT_RECORDED') return 'JUDGE';
  if (row.source === 'JOB_FAILED' || row.source === 'JOB_SUCCEEDED' || row.source === 'PUBLICATION_UPLOADED' || row.source === 'PUBLICATION_FAILED') return 'SYSTEM';
  return activityActorOf(row.actor);
}

/** The page of lines (newest first), and the costs of its lines, in two statements. */
export async function activityFeed(db: ProgressDb, q: ActivityQuery = {}): Promise<ActivityView> {
  const kinds = q.kinds && q.kinds.length > 0 ? [...new Set(q.kinds)] : [...DEFAULT_ACTIVITY_KINDS];
  const limit = Math.max(1, Math.min(q.limit ?? ACTIVITY_PAGE, ACTIVITY_PAGE_MAX));
  const take = limit + 1;
  const before = parseCursor(q.before);
  const channelId = q.channelId ?? null;
  const since = q.since ?? null;
  const types = kinds.flatMap((k) => EVENT_TYPES[k] ?? []);
  const has = (k: ActivityKind) => kinds.includes(k);

  // Every source's own time and id, cut by the same window: the channel, `since` and the cursor.
  const window = (at: Prisma.Sql, id: Prisma.Sql) => Prisma.sql`
        AND (${since}::timestamptz IS NULL OR ${at} >= ${since}::timestamptz)
        AND (${before?.at ?? null}::timestamptz IS NULL OR ${at} < ${before?.at ?? null}::timestamptz OR (${at} = ${before?.at ?? null}::timestamptz AND ${id} COLLATE "C" < ${before?.id ?? null}::text COLLATE "C"))`;
  const owned = Prisma.sql`(c.id IS NULL OR NOT c.internal) AND (${channelId}::uuid IS NULL OR c.id = ${channelId}::uuid)`;
  // An anthology's productions stay behind EPISODES_ENABLED: without it, a film's lines only.
  const films = Prisma.sql`(${q.episodes === true} OR p.kind::text = 'FILM')`;
  // Each source cut to the page's size, in the page's order (its own time and id expressions: a branch of a UNION
  // cannot order by an expression of its output names).
  const page = (sql: Prisma.Sql, at: Prisma.Sql, id: Prisma.Sql) => Prisma.sql`(${sql} ORDER BY ${at} DESC, ${id} COLLATE "C" DESC LIMIT ${take})`;

  const parts: Prisma.Sql[] = [];
  if (types.length > 0) {
    const id = Prisma.sql`('event:' || e.id::text)`;
    parts.push(
      page(Prisma.sql`
      SELECT ${id} AS line_id, e.created_at AS at,
             CASE e.type WHEN 'APPROVAL_RECORDED' THEN 'APPROVAL' WHEN 'AUTOPILOT_ACTION' THEN 'AUTOPILOT' WHEN 'JUDGEMENT_RECORDED' THEN 'JUDGEMENT'
                         WHEN 'JOB_FAILED' THEN 'JOB_FAILED' WHEN 'JOB_SUCCEEDED' THEN 'JOB_DONE' ELSE 'STATUS' END AS kind,
             e.type AS source, e.data ->> 'actor' AS actor, left(e.message, 2000) AS message, e.data, e.job_id, NULL::uuid AS call_id, p.id AS project_id, c.id AS channel_id
        FROM project_events e
        JOIN projects p ON p.id = e.project_id
        LEFT JOIN channels c ON c.id = p.channel_id
       WHERE e.type = ANY(${types}::text[]) AND ${owned} AND ${films} ${window(Prisma.sql`e.created_at`, id)}`, Prisma.sql`e.created_at`, id),
    );
  }
  if (has('PUBLICATION')) {
    const sources = [
      { name: 'PUBLICATION_APPROVED', prefix: 'pub-approved:', at: Prisma.sql`pub.created_at`, actor: Prisma.sql`pub.approved_by`, when: Prisma.sql`true` },
      { name: 'PUBLICATION_UPLOADED', prefix: 'pub-uploaded:', at: Prisma.sql`pub.uploaded_at`, actor: Prisma.sql`NULL::text`, when: Prisma.sql`pub.uploaded_at IS NOT NULL` },
      { name: 'PUBLICATION_FAILED', prefix: 'pub-failed:', at: Prisma.sql`pub.updated_at`, actor: Prisma.sql`NULL::text`, when: Prisma.sql`pub.status = 'FAILED'` },
    ];
    for (const s of sources) {
      const id = Prisma.sql`(${s.prefix}::text || pub.id::text)`;
      parts.push(
        page(Prisma.sql`
        SELECT ${id} AS line_id, ${s.at} AS at, 'PUBLICATION' AS kind, ${s.name}::text AS source, ${s.actor} AS actor, NULL::text AS message,
               jsonb_build_object('error', left(pub.error, 600), 'privacy', pub.privacy) AS data, NULL::uuid AS job_id, NULL::uuid AS call_id, p.id AS project_id, c.id AS channel_id
          FROM publications pub
          JOIN projects p ON p.id = pub.project_id
          JOIN channels c ON c.id = pub.channel_id
         WHERE ${s.when} AND ${owned} AND ${films} ${window(s.at, id)}`, s.at, id),
      );
    }
  }
  if (has('IDEAS')) {
    const batch = Prisma.sql`('batch:' || b.id::text)`;
    // At the moment it was asked for: the line says what came of it once it finishes, and does not move in the feed.
    const at = Prisma.sql`b.created_at`;
    parts.push(
      page(Prisma.sql`
      SELECT ${batch} AS line_id, ${at} AS at, 'IDEAS' AS kind, 'IDEA_BATCH' AS source, b.requested_by AS actor, NULL::text AS message,
             jsonb_build_object('status', b.status, 'requested', b.requested, 'pitched', b.pitched, 'rejected', b.rejected, 'duplicates', b.duplicates, 'error', left(b.error, 600)) AS data,
             NULL::uuid AS job_id, b.provider_call_id AS call_id, NULL::uuid AS project_id, c.id AS channel_id
        FROM idea_batches b
        JOIN channels c ON c.id = b.channel_id
       WHERE ${owned} ${window(at, batch)}`, at, batch),
    );
    // The owner's (and the Autopilot's) Gate 1 decisions. The commissioning's own rejections are counted on their batch's line.
    const idea = Prisma.sql`('idea:' || i.id::text)`;
    parts.push(
      page(Prisma.sql`
      SELECT ${idea} AS line_id, i.decided_at AS at, 'IDEAS' AS kind, 'IDEA_DECIDED' AS source, i.decided_by AS actor, NULL::text AS message,
             jsonb_build_object('status', i.status::text, 'title', i.title, 'reason', left(i.reason, 600)) AS data,
             NULL::uuid AS job_id, NULL::uuid AS call_id, i.project_id, c.id AS channel_id
        FROM channel_ideas i
        JOIN channels c ON c.id = i.channel_id
       WHERE i.decided_at IS NOT NULL AND i.status::text <> 'PITCHED' AND COALESCE(i.decided_by, '') <> 'commissioning' AND ${owned} ${window(Prisma.sql`i.decided_at`, idea)}`, Prisma.sql`i.decided_at`, idea),
    );
  }
  if (has('CHANNEL')) {
    const id = Prisma.sql`('channel:' || s.id::text)`;
    parts.push(
      page(Prisma.sql`
      SELECT ${id} AS line_id, s.created_at AS at, 'CHANNEL' AS kind, 'CHANNEL_STATUS' AS source, s.actor, NULL::text AS message,
             jsonb_build_object('from', s.from_status::text, 'to', s.to_status::text, 'reason', left(s.reason, 600)) AS data,
             NULL::uuid AS job_id, NULL::uuid AS call_id, NULL::uuid AS project_id, c.id AS channel_id
        FROM channel_status_changes s
        JOIN channels c ON c.id = s.channel_id
       WHERE ${owned} ${window(Prisma.sql`s.created_at`, id)}`, Prisma.sql`s.created_at`, id),
    );
  }
  const serverNow = new Date();
  if (parts.length === 0) return { serverNow: serverNow.toISOString(), kinds, lines: [], next: null };

  // 1. The page: the newest `take` lines of every source, merged, with their film, channel, job type and judgement.
  const rows = await db.$queryRaw<(ActivityRow & { db_now: Date })[]>`
    WITH u AS (${Prisma.join(parts, ' UNION ALL ')}),
         pg AS (SELECT * FROM u ORDER BY at DESC, line_id COLLATE "C" DESC LIMIT ${take})
    SELECT pg.*, now() AS db_now,
           p.slug AS project_slug, p.title AS project_title, p.kind::text AS project_kind,
           c.slug AS channel_slug, c.name AS channel_name,
           jb.type::text AS job_type,
           jg.cost_usd AS judgement_cost, jg.provider_call_id AS judgement_call, jg.summary AS judgement_summary
      FROM pg
      LEFT JOIN projects p ON p.id = pg.project_id
      LEFT JOIN channels c ON c.id = pg.channel_id
      LEFT JOIN jobs jb ON jb.id = pg.job_id
      LEFT JOIN judgements jg ON pg.source = 'JUDGEMENT_RECORDED' AND jg.id = CASE WHEN pg.data ->> 'judgementId' ~ '^[0-9a-f-]{36}$' THEN (pg.data ->> 'judgementId')::uuid END
     ORDER BY pg.at DESC, pg.line_id COLLATE "C" DESC`;

  const shown = rows.slice(0, limit);
  // 2. What the page's jobs and calls cost, and whether they were mock.
  const jobIds = [...new Set(shown.filter((r) => r.job_id && (r.source === 'JOB_FAILED' || r.source === 'JOB_SUCCEEDED')).map((r) => r.job_id!))];
  const callIds = [...new Set(shown.flatMap((r) => [r.call_id, r.judgement_call]).filter((id): id is string => id !== null))];
  const costs = new Map<string, { usd: number | null; mock: boolean }>();
  if (jobIds.length + callIds.length > 0) {
    const uuids = (ids: readonly string[]) => (ids.length ? Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`)) : Prisma.sql`NULL::uuid`);
    const priced = await db.$queryRaw<{ ref: string; usd: Prisma.Decimal | number | string | null; priced: number; mock: boolean }[]>`
      SELECT 'job:' || pc.job_id::text AS ref, sum(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd)) AS usd, count(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd))::int AS priced, bool_or(pc.is_mock) AS mock
        FROM provider_calls pc WHERE pc.job_id IN (${uuids(jobIds)}) GROUP BY pc.job_id
      UNION ALL
      SELECT 'call:' || pc.id::text AS ref, COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd) AS usd, (COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd) IS NOT NULL)::int AS priced, pc.is_mock AS mock
        FROM provider_calls pc WHERE pc.id IN (${uuids(callIds)})`;
    for (const p of priced) costs.set(p.ref, { usd: p.priced > 0 ? num(p.usd?.toString()) : null, mock: p.mock === true });
  }

  const lines: ActivityLine[] = shown.map((r) => {
    const d = record(r.data);
    const job = r.job_id ? costs.get(`job:${r.job_id}`) : undefined;
    const call = r.call_id ? costs.get(`call:${r.call_id}`) : r.judgement_call ? costs.get(`call:${r.judgement_call}`) : undefined;
    let costUsd: number | null = null;
    if (r.source === 'JUDGEMENT_RECORDED') costUsd = num(r.judgement_cost?.toString()) ?? num(d.costUsd) ?? call?.usd ?? null;
    else if (r.source === 'JOB_FAILED' || r.source === 'JOB_SUCCEEDED') costUsd = job?.usd ?? null;
    else if (r.source === 'IDEA_BATCH') costUsd = call?.usd ?? null;
    const mock = (r.source === 'JOB_SUCCEEDED' && d.isMock === true) || job?.mock === true || call?.mock === true;
    return {
      id: r.line_id,
      at: r.at.toISOString(),
      kind: r.kind,
      channel: r.channel_id && r.channel_slug && r.channel_name ? { id: r.channel_id, slug: r.channel_slug, name: r.channel_name } : null,
      production: r.project_id && r.project_slug ? { id: r.project_id, slug: r.project_slug, title: r.project_title ?? r.project_slug, kind: r.project_kind ?? 'FILM', href: `/projects/${r.project_slug}` } : null,
      who: activityWho(r),
      what: activityWhat(r),
      detail: activityDetail(r),
      costUsd: costUsd === null ? null : Math.round(costUsd * 1_000_000) / 1_000_000,
      mock,
    };
  });
  const last = lines[lines.length - 1];
  return { serverNow: (rows[0]?.db_now ?? serverNow).toISOString(), kinds, lines, next: rows.length > limit && last ? cursorOf(last) : null };
}
