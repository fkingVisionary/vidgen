import {
  PROGRESS_UNITS,
  PROGRESS_UNIT_DEFINITIONS,
  SEED_DURATIONS,
  seedDuration,
  unitMeasuredFrom,
  type DurationRowView,
  type DurationScope,
  type ProgressDurationsView,
  type ProgressUnit,
  type UnitDuration,
  type UnitDurationView,
  type UnitDurations,
} from '@docengine/core';
import { Prisma, wholeBoardSql } from '@docengine/database';
import type { ProgressDb } from './loader.ts';

/**
 * How long each unit of machine work usually takes, measured (docs/design/studio-audits/progress-model.md §3.5): the
 * weights of the percentage, the estimate of work left and the "slower than usual" flag. One grouped statement over
 * the real runs of the last 120 days, kept in the process for ten minutes; a unit with fewer than three real runs
 * keeps its seed, and says so.
 */

/** Runs needed before a measurement replaces a seed. */
export const DURATION_MIN_SAMPLES = 3;
/** How far back runs are measured. */
export const DURATION_WINDOW_DAYS = 120;
/** How long the measured table is kept. */
export const DURATION_CACHE_MS = 10 * 60_000;
/** A run shorter than this only replayed saved progress: it says nothing about how long the work takes. */
export const DURATION_MIN_RUN_SECONDS = 5;

/**
 * Jobs that do part of a unit's work under the unit's job type. A unit is weighed, estimated and called slow by how
 * long the whole of it takes, so none of these is measured: three 20 s re-takes would otherwise make "the narration
 * usually takes 20 s". Each is told by the input the job was queued with (`j.input`).
 */
export const PARTIAL_RUNS: readonly { type: 'VOICE' | 'VISUAL_PLAN' | 'SCRIPT'; what: string; is: Prisma.Sql }[] = [
  // {runIds: [run], generationIds: [...]}: new takes of a few passages of a run (the owner's, or the Autopilot's after a send-back).
  { type: 'VOICE', what: 'new takes of some passages of a narration', is: Prisma.sql`jsonb_exists(j.input, 'generationIds')` },
  // {mode: 'BEATS' | 'APPROACH', base, ...}: some beats of a storyboard planned again. A whole plan is mode GENERATE.
  { type: 'VISUAL_PLAN', what: 're-plan of some beats of a storyboard', is: Prisma.sql`COALESCE(j.input ->> 'mode', 'GENERATE') <> 'GENERATE'` },
  // {revise: {sections: ['2', ...]}}: some sections of a script written again. A whole rewrite has no sections.
  { type: 'SCRIPT', what: 'rewrite of some sections of a script', is: Prisma.sql`CASE WHEN jsonb_typeof(j.input #> '{revise,sections}') = 'array' THEN jsonb_array_length(j.input #> '{revise,sections}') > 0 ELSE false END` },
  // {revise: {factCheck: true}}: the fact check alone, on a script as it stands (no writer).
  { type: 'SCRIPT', what: 'fact check of a script as it stands', is: Prisma.sql`j.input #>> '{revise,factCheck}' = 'true'` },
  // {revise: {refine: true}} and {revise: {narration: true}}: one pass over a written script (no planner, no first draft).
  { type: 'SCRIPT', what: 'refinement or narration pass over a written script', is: Prisma.sql`(j.input #>> '{revise,refine}' = 'true' OR j.input #>> '{revise,narration}' = 'true')` },
];

interface Row {
  type: string;
  kind: string | null;
  channel_id: string | null;
  all_kinds: number;
  all_channels: number;
  samples: number;
  run_s: number[] | null;
}

/**
 * The measured table: for each job type (and "JUDGE:<gate>" for the Judge's call at a gate), the 25th, 50th, 75th and
 * 90th percentile of the run time of real runs, per channel and project kind, per kind, and overall.
 *
 * Real runs only: succeeded, not mock, longer than five seconds. Only whole units are measured: a render of a
 * whole-film storyboard (a preview's render is a fraction of the length), a narration of the whole script (an audition
 * is a few lines), and none of PARTIAL_RUNS.
 */
export async function measureDurations(db: ProgressDb, now: Date = new Date()): Promise<DurationRowView[]> {
  const partial = Prisma.join(PARTIAL_RUNS.map((p) => Prisma.sql`(j.type::text = ${p.type} AND COALESCE(${p.is}, false))`), ' OR ');
  const rows = await db.$queryRaw<Row[]>`
    WITH runs AS (
      SELECT j.type::text AS type, p.kind::text AS kind, p.channel_id, extract(epoch FROM j.completed_at - j.started_at)::float8 AS seconds
        FROM jobs j JOIN projects p ON p.id = j.project_id
       WHERE j.status = 'SUCCEEDED' AND NOT j.is_mock AND j.started_at IS NOT NULL
         AND j.completed_at > ${now}::timestamptz - make_interval(days => ${DURATION_WINDOW_DAYS}::int)
         AND j.completed_at - j.started_at > make_interval(secs => ${DURATION_MIN_RUN_SECONDS}::int)
         AND (j.type <> 'ANIMATION_RENDER' OR EXISTS (SELECT 1 FROM animation_renders r JOIN storyboards s ON s.id = r.storyboard_id WHERE r.job_id = j.id AND ${wholeBoardSql('s')}))
         AND (j.type <> 'VOICE' OR EXISTS (SELECT 1 FROM voice_runs v WHERE v.project_id = j.project_id AND v.kind = 'FULL' AND jsonb_exists(j.input -> 'runIds', v.id::text)))
         AND NOT (${partial})
      UNION ALL
      SELECT 'JUDGE:' || d.gate::text, p.kind::text, p.channel_id, (c.duration_ms / 1000.0)::float8
        FROM judgements d JOIN provider_calls c ON c.id = d.provider_call_id JOIN projects p ON p.id = d.project_id
       WHERE NOT c.is_mock AND c.duration_ms > 0
         AND d.created_at > ${now}::timestamptz - make_interval(days => ${DURATION_WINDOW_DAYS}::int)
    )
    SELECT type, kind, channel_id, GROUPING(kind)::int AS all_kinds, GROUPING(channel_id)::int AS all_channels, count(*)::int AS samples,
           percentile_cont(ARRAY[0.25, 0.5, 0.75, 0.9]) WITHIN GROUP (ORDER BY seconds) AS run_s
      FROM runs
     GROUP BY GROUPING SETS ((type, kind, channel_id), (type, kind), (type))
     ORDER BY type, all_kinds, all_channels, kind, channel_id`;
  const round = (n: number | undefined) => Math.round((n ?? 0) * 10) / 10;
  return rows.map((r) => {
    const scope: DurationScope = r.all_kinds ? 'TYPE' : r.all_channels ? 'KIND' : 'CHANNEL';
    const p = r.run_s ?? [];
    return { type: r.type, scope, kind: scope === 'TYPE' ? null : r.kind, channelId: scope === 'CHANNEL' ? r.channel_id : null, samples: r.samples, p25Sec: round(p[0]), p50Sec: round(p[1]), p75Sec: round(p[2]), p90Sec: round(p[3]) };
  });
}

/**
 * Each unit's expected time for a project of `kind` in `channelId` (null: in no channel), from the measured rows: the
 * first of (this channel's projects of the kind), (every project of the kind), (every project) with at least
 * `minSamples` real runs; else the seed, marked as a seed. Packaging and the upload are measured by nothing yet and
 * are always seeds. Pure.
 */
export function unitDurationViews(rows: readonly DurationRowView[], kind: string, channelId: string | null, minSamples: number = DURATION_MIN_SAMPLES): UnitDurationView[] {
  return PROGRESS_UNITS.map((unit): UnitDurationView => {
    const def = PROGRESS_UNIT_DEFINITIONS[unit];
    const type = unitMeasuredFrom(unit);
    const seed = { unit, measuredFrom: type, seedSec: def.seedSec, seedSource: def.seedSource };
    const mine = type === null ? [] : rows.filter((r) => r.type === type && r.samples >= minSamples);
    const row = mine.find((r) => r.scope === 'CHANNEL' && r.kind === kind && r.channelId === channelId) ?? mine.find((r) => r.scope === 'KIND' && r.kind === kind) ?? mine.find((r) => r.scope === 'TYPE');
    if (!row) return { ...seed, ...seedDuration(def.seedSec), source: 'SEED', scope: null, samples: 0 };
    const sec = (n: number) => Math.max(1, Math.round(n));
    return { ...seed, lowSec: sec(row.p25Sec), midSec: sec(row.p50Sec), highSec: sec(row.p75Sec), slowSec: slowAfter(row), basis: 'MEASURED', source: 'MEASURED', scope: row.scope, samples: row.samples };
  });
}

/** A run past this many medians is slow, whatever the 90th percentile says. */
export const SLOW_MEDIANS = 3;

/**
 * When a running job is slower than usual: past its 90th percentile, but no later than three times its median, and
 * never before its 75th percentile. With few runs one run of several hours is the 90th percentile, and without the
 * bound nothing would be called slow for hours.
 */
export function slowAfter(row: Pick<DurationRowView, 'p50Sec' | 'p75Sec' | 'p90Sec'>): number {
  const sec = (n: number) => Math.max(1, Math.round(n));
  return Math.max(sec(row.p75Sec), Math.min(sec(row.p90Sec), SLOW_MEDIANS * sec(row.p50Sec)));
}

/** The durations deriveProgress takes (ProgressContext.durations), from their views. */
export function toUnitDurations(views: readonly UnitDurationView[]): UnitDurations {
  const out = { ...SEED_DURATIONS } as Record<ProgressUnit, UnitDuration>;
  for (const v of views) out[v.unit] = { lowSec: v.lowSec, midSec: v.midSec, highSec: v.highSec, slowSec: v.slowSec, basis: v.basis };
  return out;
}

export interface DurationsOptions {
  /** How long the measured table is kept. Default ten minutes. */
  cacheMs?: number;
  /** The clock (tests). */
  now?: () => Date;
  /** Told when a measurement fails and the seeds are used instead: once, until a measurement works again. */
  warn?: (message: string, err: unknown) => void;
}

/**
 * The measured table behind a small cache: measured at most once every ten minutes per process, however many boards
 * are asked for, and once for all of them when several ask at the same moment. A failed measurement is not kept: the
 * next ask measures again. While it fails, a card's durations are the seeds (`unitsFor` never rejects): a statistic
 * that cannot be read must not take the owner's board down.
 */
export class ProgressDurations {
  private table: { rows: DurationRowView[]; at: Date } | null = null;
  private pending: Promise<{ rows: DurationRowView[]; at: Date }> | null = null;
  private failing = false;
  private readonly cacheMs: number;
  private readonly now: () => Date;
  private readonly warn: ((message: string, err: unknown) => void) | undefined;

  constructor(
    private readonly db: ProgressDb,
    options: DurationsOptions = {},
  ) {
    this.cacheMs = options.cacheMs ?? DURATION_CACHE_MS;
    this.now = options.now ?? (() => new Date());
    this.warn = options.warn;
  }

  /** The measured rows, and when they were measured. Rejects when they cannot be measured. */
  async rows(): Promise<{ rows: DurationRowView[]; at: Date }> {
    const now = this.now();
    if (this.table && now.getTime() - this.table.at.getTime() < this.cacheMs) return this.table;
    this.pending ??= measureDurations(this.db, now)
      .then((rows) => {
        this.failing = false;
        return (this.table = { rows, at: now });
      })
      .finally(() => (this.pending = null));
    return this.pending;
  }

  /** Each unit of a film of this channel (null: in no channel), measured where it can be; the seeds while measuring fails. */
  async unitsFor(channelId: string | null): Promise<UnitDurations> {
    try {
      return toUnitDurations(unitDurationViews((await this.rows()).rows, 'FILM', channelId));
    } catch (err) {
      if (!this.failing) this.warn?.('The run times could not be measured: the progress estimates use the seeds until they can', err);
      this.failing = true;
      return SEED_DURATIONS;
    }
  }

  /** Where the estimates come from: every measured row, and each unit of a film as an estimate uses it for `channel`. */
  async view(channel: { id: string; slug: string; name: string } | null): Promise<ProgressDurationsView> {
    const { rows, at } = await this.rows();
    return { computedAt: at.toISOString(), cachedForSec: Math.round(this.cacheMs / 1000), minSamples: DURATION_MIN_SAMPLES, windowDays: DURATION_WINDOW_DAYS, channel, units: unitDurationViews(rows, 'FILM', channel?.id ?? null), rows };
  }

  /** Measure again at the next ask. */
  forget(): void {
    this.table = null;
  }
}
