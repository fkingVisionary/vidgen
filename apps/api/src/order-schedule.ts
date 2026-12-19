import type { BillingOrderKind, StudioScheduleView } from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { Env } from './env.ts';

// A deadline is a planning reservation only. Count overlapping deadlines
// against existing protected slots first. Never evict an accepted order.
export function protectionWindow(at: Date) {
  return { gt: new Date(+at - day), lte: new Date(+at + 2 * day) };
}

export async function customerSlotLimit(tx: Tx, env: Env, at: Date) {
  const due = await tx.studioDeadline.count({ where: { closedAt: null, dueAt: protectionWindow(at) } });
  return Math.max(0, env.STUDIO_ORDER_LIMIT - Math.max(env.STUDIO_RESERVED_SLOTS, due));
}

export async function productionFull(tx: Tx, env: Env, at: Date) {
  const active = await tx.billingOrder.count({
    where: { acceptedAt: { not: null }, status: { notIn: ['CANCELLED', 'DELIVERED'] } },
  });
  return active >= await customerSlotLimit(tx, env, at);
}

const day = 86_400_000;
const fairnessWindow = 10 * 60_000;
const tick = 15_000;
type Mode = Env['STUDIO_FULFILLMENT'];
type Format = { kind: BillingOrderKind; targetSeconds: number; style: string };
type Forecast = StudioScheduleView['offers'][number];
type State = StudioScheduleView['queue'][number]['state'];

/** Called inside the claim transaction. Age from the next eligible attempt, so
 * a repeatedly polled job cannot keep its place ahead of a waiting order. */
export async function nextProduction(tx: Tx, env: Env) {
  const [candidate] = await tx.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM order_productions p JOIN studio_binding b ON b.slot = 1
    JOIN billing_orders o ON o.id = p.order_id AND p.version = o.revisions_used + 1
    WHERE p.mode = ${env.STUDIO_FULFILLMENT} AND p.mode = b.fulfillment_mode AND NOT b.production_paused
      AND o.status IN ('RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED') AND o.accepted_at IS NOT NULL
      AND p.state IN ('QUEUED','RUNNING','QA') AND p.next_run_at <= statement_timestamp()
      AND (p.lease_until IS NULL OR p.lease_until < statement_timestamp())
    ORDER BY CASE WHEN p.next_run_at <= statement_timestamp() - ${fairnessWindow} * interval '1 millisecond'
                  THEN p.next_run_at END ASC NULLS LAST,
      o.accepted_at + o.delivery_days * interval '24 hours',
      (p.state = 'QA') DESC, p.next_run_at, p.id
    LIMIT 1 FOR UPDATE OF p SKIP LOCKED`;
  return candidate;
}

const key = (f: Format) => JSON.stringify([f.kind, f.targetSeconds, f.style]);

/** Match mode, style, kind and exact runtime. Measure actual work from the
 * earliest start of each version, not the time spent behind other orders or
 * waiting for buyer review. Recent comparable cuts are each counted once. */
async function estimates(tx: Tx, mode: Mode, formats: Format[]) {
  const samples = new Map<string, { observations: number; seconds: number }>();
  if (formats.length) {
    const unique = new Map(formats.map(f => [key(f), { kind: f.kind, seconds: f.targetSeconds, style: f.style }]));
    const rows = await tx.$queryRaw<(Format & { observations: number; seconds: number })[]>`
      WITH formats AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify([...unique.values()])}::jsonb)
          AS f(kind text, seconds int, style text)
      ), versions AS (
        SELECT p.id, o.kind, o.target_seconds, o.style,
          min(e.created_at) FILTER (WHERE e.action = 'PRODUCTION_STARTED') AS started,
          min(e.created_at) FILTER (WHERE e.action = 'QA_PASSED') AS finished
        FROM formats f JOIN billing_orders o ON o.kind = f.kind AND o.target_seconds = f.seconds AND o.style = f.style
        JOIN order_productions p ON p.order_id = o.id AND p.mode = ${mode}
        JOIN billing_order_events e ON e.order_id = o.id AND e.details->>'version' = p.version::text
        WHERE e.action IN ('PRODUCTION_STARTED','QA_PASSED') AND e.created_at <= statement_timestamp()
        GROUP BY o.id, p.id
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY kind, target_seconds, style ORDER BY finished DESC, id DESC) AS n
        FROM versions WHERE finished > started
      )
      SELECT kind, target_seconds AS "targetSeconds", style, count(*)::int AS observations,
        ceil(percentile_disc(0.75) WITHIN GROUP (ORDER BY extract(epoch FROM finished - started)))::float8 AS seconds
      FROM ranked WHERE n <= 20 GROUP BY kind, target_seconds, style`;
    for (const r of rows) samples.set(key(r), r);
  }
  return (format: Format) => {
    const result = samples.get(key(format));
    const observations = result?.observations ?? 0;
    const observed = result && observations >= 3;
    // Planning assumptions only. Cold start reserves at least a minute for local
    // media, 15 minutes for a native sample and 15x runtime for a native episode.
    const fallback = mode === 'rehearsal' ? Math.max(60, format.targetSeconds)
      : format.kind === 'SAMPLE' ? 900 : Math.max(1800, 15 * format.targetSeconds);
    const serviceSeconds = (observed ? result.seconds : fallback) + tick / 1000;
    return { observations, source: observed ? 'history' as const : 'fallback' as const, serviceSeconds };
  };
}

type Work = {
  id: string; orderId: string; kind: BillingOrderKind; state: State; version: number;
  due: number; ready: number; duration: number; busy: boolean;
};

// Mirror nextProduction at each projected dispatch. A live lease is never
// preempted. A deferred recovery does not obstruct other eligible jobs.
function earlier(a: Work, b: Work, at: number) {
  if (a.busy !== b.busy) return a.busy;
  if (a.ready !== b.ready && Math.min(a.ready, b.ready) <= at - fairnessWindow) return a.ready < b.ready;
  if (a.due !== b.due) return a.due < b.due;
  if ((a.state === 'QA') !== (b.state === 'QA')) return a.state === 'QA';
  return a.ready === b.ready ? a.id < b.id : a.ready < b.ready;
}

/** Plan against one serial worker. Avoid promising extra capacity on the basis
 * of heartbeat replicas or overlapping stages inside the film engine. */
function project(work: Work[], at: number) {
  const pending = [...work].sort((a, b) => a.ready - b.ready);
  const timeline: { job: Work; finish: number }[] = [];
  while (pending.length) {
    at = Math.max(at, pending[0]!.ready);
    let first = 0;
    for (let i = 1; i < pending.length && pending[i]!.ready <= at; i++) {
      if (earlier(pending[i]!, pending[first]!, at)) first = i;
    }
    const job = pending.splice(first, 1)[0]!;
    at += job.duration;
    timeline.push({ job, finish: at });
  }
  return timeline;
}

type Open = Format & {
  orderId: string; id: string | null; version: number; state: State | 'HELD' | 'REVIEW' | null;
  due: Date | null; next: Date; leaseUntil: Date | null; started: Date | null; reviewing: boolean;
};

async function plan(tx: Tx, env: Env, at: number, candidates: Format[]) {
  const active = await tx.$queryRaw<Open[]>`
    SELECT o.id AS "orderId", o.kind, o.target_seconds AS "targetSeconds", o.style,
      o.accepted_at + o.delivery_days * interval '24 hours' AS due, o.status = 'IN_REVIEW' AS reviewing,
      p.id, p.version, p.state, p.next_run_at AS next, p.lease_until AS "leaseUntil",
      (SELECT min(e.created_at) FROM billing_order_events e WHERE e.order_id = o.id
         AND e.action = 'PRODUCTION_STARTED' AND e.details->>'version' = p.version::text) AS started
    FROM billing_orders o LEFT JOIN order_productions p ON p.order_id = o.id AND p.version = o.revisions_used + 1
    WHERE o.accepted_at IS NOT NULL AND o.status NOT IN ('DELIVERED','CANCELLED')`;
  const totalSlots = env.STUDIO_ORDER_LIMIT;
  const customerSlots = await customerSlotLimit(tx, env, new Date(at));
  const reservedSlots = totalSlots - customerSlots;
  const activeOrders = active.length;
  const freeSlots = Math.max(0, customerSlots - activeOrders);
  const waiting = active.filter(r => !r.reviewing && r.id && r.state && ['QUEUED','RUNNING','QA'].includes(r.state));
  const estimate = await estimates(tx, env.STUDIO_FULFILLMENT, [...waiting, ...candidates]);
  const work = waiting.map((r): Work => {
    const full = 1000 * estimate(r).serviceSeconds;
    const elapsed = r.state !== 'QUEUED' && r.started ? Math.max(0, at - +r.started) : 0;
    const busy = !!r.leaseUntil && +r.leaseUntil > at;
    return {
      id: r.id!, orderId: r.orderId, kind: r.kind, state: r.state as State, version: r.version,
      due: r.due ? +r.due : at, ready: busy ? Math.min(at, +r.next) : +r.next, busy,
      // An overlong active job still occupies capacity until QA finishes.
      duration: Math.max(tick, Math.ceil(full / 4), full - elapsed),
    };
  });
  const timeline = project(work, at);
  const deadlines = new Map(timeline.map(({ job, finish }) => [job.id, Math.max(job.due, finish)]));
  const predict = (format: Format, days: number): Forecast => {
    const stats = estimate(format);
    const proposal: Work = { id: '~', orderId: '', kind: format.kind, state: 'QUEUED', version: 1,
      due: at + days * day, ready: at, busy: false, duration: stats.serviceSeconds * 1000 };
    const trial = project([...work, proposal], at);
    const finish = trial.find(item => item.job === proposal)!.finish;
    // Protect prior commitments too, including an existing late order that a
    // new high-priority brief would otherwise delay further.
    const misses = trial.some(item => item.finish > (deadlines.get(item.job.id) ?? proposal.due));
    return {
      kind: format.kind, targetSeconds: format.targetSeconds, ...stats,
      previewAt: new Date(finish).toISOString(), dueAt: new Date(proposal.due).toISOString(),
      constraint: !freeSlots ? 'slots' : misses ? 'deadline' : null,
    };
  };
  return {
    predict, timeline,
    slots: {
      totalSlots, reservedSlots, customerSlots, activeOrders, freeSlots,
      held: active.filter(row => row.state === 'HELD').length,
      awaitingReview: active.filter(row => row.reviewing).length,
    },
  };
}

/** Run under the existing studio:order-capacity lock before reserving any
 * funds. Manual work occupies a customer slot but has no automated deadline forecast. */
export async function requireSchedule(tx: Tx, env: Env, order: BillingOrder, at: Date) {
  // The common overload case needs no history scan or timeline simulation.
  if (await productionFull(tx, env, at)) throw new ConflictError('The studio is at capacity. No funds were reserved. Try again later.');
  if (!order.fulfillmentMode) return;
  const format = { kind: order.kind as BillingOrderKind, targetSeconds: order.targetSeconds, style: order.style };
  const { predict } = await plan(tx, env, +at, [format]);
  const constraint = predict(format, order.deliveryDays ?? 0).constraint;
  if (constraint === 'slots') throw new ConflictError('The studio is at capacity. No funds were reserved. Try again later.');
  if (constraint === 'deadline') throw new ConflictError('The studio cannot meet this delivery window. No funds were reserved. Ask for a later date.');
}

/** Complete projection, before the dashboard truncates its queue for display. */
export async function predictedDelays(tx: Tx, env: Env, at: Date) {
  const { timeline } = await plan(tx, env, +at, []);
  return new Set(timeline.filter(item => item.finish > item.job.due).map(item => item.job.orderId));
}

export async function scheduleView(tx: Tx, env: Env): Promise<StudioScheduleView> {
  const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT statement_timestamp() AS at`;
  const offer = env.STUDIO_STANDARD_OFFER;
  const candidates: Format[] = [];
  if (offer && env.STUDIO_FULFILLMENT !== 'off') {
    if (env.STUDIO_FULFILLMENT === 'rehearsal' || env.STUDIO_NATIVE_SAMPLES) {
      candidates.push({ kind: 'SAMPLE', targetSeconds: 30, style: offer.style });
    }
    candidates.push({ kind: 'EPISODE', targetSeconds: offer.episodeMinutes * 60, style: offer.style });
  }
  const { slots, timeline, predict } = await plan(tx, env, +at, candidates);
  const last = timeline.at(-1);
  return {
    ...slots, asOf: at.toISOString(), queueCount: timeline.length,
    clearAt: last ? new Date(last.finish).toISOString() : null,
    atRisk: timeline.filter(({ job, finish }) => finish > job.due).length,
    queue: timeline.slice(0, 20).map(({ job, finish }) => ({
      orderId: job.orderId, kind: job.kind, version: job.version, state: job.state,
      dueAt: new Date(job.due).toISOString(), previewAt: new Date(finish).toISOString(), atRisk: finish > job.due,
    })),
    offers: candidates.map(format => predict(format, offer!.deliveryDays)),
  };
}
