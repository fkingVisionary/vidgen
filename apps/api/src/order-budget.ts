import type { BillingOrder, Database, Job, OrderProduction, Tx } from '@docengine/database';
import { priceCall } from '@docengine/pipeline';
import { OrderSpendError, withOrderGuard, type CallMeta, type OrderSpendRequest, type ProviderSet } from '@docengine/providers';
import { assertNoDebt, lockMember } from './billing-ledger.ts';
import type { Env } from './env.ts';
import { burstUsage, lockSafety, stopStudio, unusualCost } from './order-safety.ts';

const CENT = 10_000n;
export function cents(micros: bigint) { return Number((micros + CENT - 1n) / CENT); }
type Config = Pick<Env, 'STUDIO_ORDER_CAP_CENTS' | 'STUDIO_CALL_CAP_CENTS' | 'STUDIO_MONTHLY_CAP_CENTS' |
  'STUDIO_OVERHEAD_CENTS' | 'STUDIO_MIN_MARGIN_PERCENT' | 'STUDIO_FULFILLMENT' | 'STUDIO_MAX_VIDEO_COST_USD'> &
  Partial<Pick<Env, 'STUDIO_MAX_ORDER_CALLS' | 'STUDIO_MAX_STAGE_CALLS' | 'STUDIO_BURST_CAP_CENTS' |
    'STUDIO_SPIKE_MIN_CENTS' | 'STUDIO_SPIKE_MULTIPLIER'>>;
type Runtime = { db: Database; env: Config };
type Request = Pick<OrderSpendRequest, 'model' | 'maxCostMicros'> & { service: string; operation: string };

export function productionCap(env: Config, o: Pick<BillingOrder, 'priceCents' | 'creditCents' | 'operatorCostCents'>) {
  const net = (o.priceCents ?? 0) - o.creditCents;
  const netLimit = Math.floor(net * (100 - env.STUDIO_MIN_MARGIN_PERCENT) / 100) - env.STUDIO_OVERHEAD_CENTS - o.operatorCostCents;
  const videoLimit = env.STUDIO_FULFILLMENT === 'native' ? Math.floor(env.STUDIO_MAX_VIDEO_COST_USD * 100) : Infinity;
  return Math.max(0, Math.min(env.STUDIO_ORDER_CAP_CENTS, videoLimit, netLimit));
}

export async function spending(tx: Tx, orderId: string) {
  const [totals] = await tx.$queryRaw<{ spent: bigint; pending: bigint }[]>`
    SELECT coalesce(sum(s.spent_micros), 0)::bigint AS spent,
      coalesce(sum(s.maximum_micros) FILTER (WHERE s.spent_micros IS NULL), 0)::bigint AS pending
    FROM order_spend s JOIN order_productions p ON p.id = s.production_id WHERE p.order_id = ${orderId}::uuid`;
  return totals!;
}

/** Charge each operation to its UTC authorization month. Carry unresolved risk forward until reconciled. */
export async function monthSpend(tx: Tx, at?: Date) {
  const [row] = await tx.$queryRaw<{ total: bigint }[]>`
    SELECT coalesce(sum(coalesce(spent_micros, maximum_micros)), 0)::bigint AS total FROM order_spend
    WHERE spent_micros IS NULL OR created_at >= (date_trunc('month', coalesce(${at ?? null}::timestamptz, statement_timestamp()) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
  return row!.total;
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new OrderSpendError(message);
}

/** Serialize order transitions before the member balance, then the shared studio limit. */
export async function funded(tx: Tx, orderId: string) {
  await tx.$queryRaw`SELECT id FROM billing_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const order = await tx.billingOrder.findUniqueOrThrow({ where: { id: orderId } });
  await lockMember(tx, order.memberId);
  const client = await tx.studioMember.findUniqueOrThrow({ where: { id: order.memberId }, include: { billingProfile: true } });
  check(client.active && client.role === 'CLIENT' && !client.billingProfile?.deletionRequestedAt && !client.billingProfile?.closingAt
    && !client.billingProfile?.closedAt, 'The client account is unavailable or closing.');
  check(order.acceptedAt && ['RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED'].includes(order.status), 'The order is no longer active.');
  await assertNoDebt(tx, order.memberId);
  const due = (order.priceCents ?? 0) - order.creditCents;
  if (due > 0) {
    const hold = await tx.billingReservation.findUnique({ where: { orderId } });
    check(hold?.status === 'RESERVED' && hold.memberId === client.id && hold.amountCents === due, 'The customer reservation needs review.');
  }
  return order;
}

export async function productionEnabled(tx: Tx, env: Config) {
  const [binding] = await tx.$queryRaw<{ mode: string; paused: boolean }[]>`
    SELECT fulfillment_mode AS mode, production_paused AS paused FROM studio_binding WHERE slot = 1 FOR SHARE`;
  check(env.STUDIO_FULFILLMENT !== 'off' && binding?.mode === env.STUDIO_FULFILLMENT && !binding.paused, 'Automatic production is paused or misconfigured.');
}

type Authority = { job: Pick<Job, 'id' | 'attempts' | 'lockedBy'> } | { lease: string };

function stageOf(request: Request, key: string, job?: string) {
  if (request.service === 'tavily') return 'research';
  if (request.service === 'elevenlabs') return 'voice';
  if (request.service === 'runware') return 'artwork';
  if (request.service !== 'anthropic') return 'other';
  if (key.startsWith('judge:') || key.startsWith('sample:qa')) return 'review';
  if (job === 'RESEARCH') return 'research';
  if (job === 'VISUAL_PLAN' || job === 'ANIMATION_RENDER') return 'artwork';
  return 'writing';
}
export async function reserveSpend(c: Runtime, run: OrderProduction, authority: Authority,
  operationKey: string, request: Request) {
  check(Number.isSafeInteger(request.maxCostMicros) && request.maxCostMicros >= 0, 'A firm price is required.');
  const maximumMicros = BigInt(request.maxCostMicros);
  check(maximumMicros <= BigInt(c.env.STUDIO_CALL_CAP_CENTS) * CENT, 'The request exceeds the per-call limit.');
  const result = await c.db.$transaction(async tx => {
    const order = await funded(tx, run.orderId);
    const burstCap = BigInt(c.env.STUDIO_BURST_CAP_CENTS ?? 0) * CENT;
    // Take the stronger lock up front if this request could trip a stop.
    if (burstCap) await lockSafety(tx);
    await productionEnabled(tx, c.env);
    await tx.$queryRaw`SELECT id FROM order_productions WHERE id = ${run.id}::uuid FOR SHARE`;
    const current = await tx.orderProduction.findUniqueOrThrow({ where: { id: run.id } });
    check(current.orderId === order.id && current.state === 'RUNNING' && current.mode === c.env.STUDIO_FULFILLMENT &&
      current.version === order.revisionsUsed + 1, 'Production is no longer running.');
    let jobType: string | undefined;
    if ('job' in authority) {
      const { job } = authority;
      const [owned] = await tx.$queryRaw<{ id: string; type: string }[]>`
        SELECT id, type::text AS type FROM jobs WHERE id = ${job.id}::uuid AND project_id = ${current.projectId}::uuid
          AND status = 'RUNNING' AND locked_by = ${job.lockedBy} AND attempts = ${job.attempts} FOR SHARE`;
      check(owned, 'The job changed workers.');
      jobType = owned.type;
    } else {
      check(current.lease === authority.lease && current.leaseUntil && current.leaseUntil > new Date(), 'Production changed workers.');
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-spend', 0))`;
    // PostgreSQL's now() is fixed at transaction start. A blocked request
    // can acquire the budget lock in a new month. The check and receipt
    // must use the same instant, to the precision of the persisted column.
    const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS at`;
    const totals = await spending(tx, run.orderId);
    const cap = Math.min(current.capCents, productionCap(c.env, order));
    check(totals.spent + totals.pending + maximumMicros <= BigInt(cap) * CENT, 'The order limit or minimum margin would be exceeded.');
    check((await monthSpend(tx, at)) + maximumMicros <= BigInt(c.env.STUDIO_MONTHLY_CAP_CENTS) * CENT, 'The studio monthly spending limit would be exceeded.');
    if ('lease' in authority) check(current.leaseUntil && current.leaseUntil > new Date(), 'The production lease expired.');
    const stage = stageOf(request, operationKey, jobType);
    // Bound cheap or zero-cost correction loops as well as dollars. Count the
    // entire order, including unresolved attempts, prior versions and retries.
    const [counts] = await tx.$queryRaw<{ calls: number; inStage: number }[]>`
      SELECT count(*)::int AS calls, (count(*) FILTER (WHERE s.stage = ${stage}))::int AS "inStage"
      FROM order_spend s JOIN order_productions p ON p.id = s.production_id WHERE p.order_id = ${run.orderId}::uuid`;
    check(counts && counts.calls < (c.env.STUDIO_MAX_ORDER_CALLS ?? 4000) &&
      counts.inStage < (c.env.STUDIO_MAX_STAGE_CALLS ?? 2000), 'Generation stopped at the request limit. Check the stage for repeated work.');
    // A lost sample response has no checkpoint to restore. After the owner
    // records the full maximum AND explicitly retries, allow exactly one fresh
    // authorization. Restarting that worker must reuse the new key. Successful
    // responses and untouched stages never become eligible for a second charge.
    let key = operationKey;
    if (order.kind === 'SAMPLE' && current.mode === 'native' && operationKey.startsWith('sample:')) {
      const reviewed = await tx.orderSpend.findFirst({ where: {
        productionId: current.id, basis: 'REVIEWED_MAXIMUM', settledAt: { not: null },
        OR: [{ operationKey }, { operationKey: { startsWith: operationKey + ':recovery:' } }],
      }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, settledAt: true } });
      if (reviewed?.settledAt) {
        const retry = await tx.billingOrderEvent.findFirst({ where: {
          orderId: run.orderId, action: 'RETRY_PRODUCTION', createdAt: { gte: reviewed.settledAt },
          details: { path: ['version'], equals: current.version },
        } });
        check(retry, 'Explicit studio approval is required to replace this missing sample response.');
        key = operationKey + ':recovery:' + reviewed.id;
      }
    }
    const data = { productionId: current.id, operationKey: key, maximumMicros, stage, createdAt: at,
      operation: request.operation, model: request.model, service: request.service };
    check(!await tx.orderSpend.count({ where: { productionId: current.id, operationKey: key } }), 'This operation was already authorized. Check the previous receipt.');
    if (burstCap) {
      const projected = await burstUsage(tx, at) + maximumMicros;
      if (projected > burstCap) {
        await stopStudio(tx, { reason: 'BURST', orderId: order.id, observedMicros: projected, limitMicros: burstCap });
        return null;
      }
    }
    return tx.orderSpend.create({ data });
  });
  // Throw after committing the pause, without issuing a receipt or invoking the provider.
  check(result, 'The 15-minute spending limit blocked the request. Production has been paused.');
  return result;
}

/** Post even after cancellation. The vendor may already have accepted the request. */
export async function postSpend(db: Database, id: string, micros: number, basis: string,
  limits: Pick<Config, 'STUDIO_SPIKE_MIN_CENTS' | 'STUDIO_SPIKE_MULTIPLIER'> = {}) {
  check(Number.isSafeInteger(micros) && micros >= 0, 'Uncertain provider cost. Reconcile before continuing.');
  const spentMicros = BigInt(micros);
  const over = await db.$transaction(async tx => {
    // Acquire the binding lock before the shared budget lock. Commit a
    // circuit-breaker pause in the same transaction as any over-limit charge.
    const original = await tx.orderSpend.findUniqueOrThrow({ where: { id } });
    if (spentMicros > original.maximumMicros ||
        ((basis === 'VENDOR' || basis === 'METERED') && spentMicros >= BigInt(limits.STUDIO_SPIKE_MIN_CENTS ?? 100) * CENT)) {
      await lockSafety(tx);
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-spend', 0))`;
    const row = await tx.orderSpend.findUniqueOrThrow({ where: { id } });
    // A receipt may return after an owner accounted for a lost response,
    // including after cancellation. Only raise exposure on a late overage.
    // Never release money or re-enable the operation by correcting a receipt.
    const overrun = spentMicros > row.maximumMicros;
    const correction = overrun && row.spentMicros !== null && spentMicros > row.spentMicros
      && (basis === 'VENDOR' || basis === 'METERED');
    if (row.spentMicros !== null && !correction) {
      check(row.spentMicros === spentMicros && row.basis === basis, 'A different charge is already recorded.');
      return overrun ? 'OVERRUN' : null;
    }
    const spike = overrun ? null : await unusualCost(tx, row, spentMicros, basis, limits);
    if (overrun || spike !== null) {
      const { orderId } = await tx.orderProduction.findUniqueOrThrow({ where: { id: row.productionId }, select: { orderId: true } });
      await stopStudio(tx, { reason: overrun ? 'OVERRUN' : 'SPIKE', orderId, observedMicros: spentMicros, limitMicros: spike ?? row.maximumMicros });
    }
    await tx.orderSpend.update({ where: { id }, data: { spentMicros, basis, settledAt: new Date() } });
    return overrun ? 'OVERRUN' : spike !== null ? 'SPIKE' : null;
  });
  // Keep a valid, in-budget response available for checkpointing. The
  // incident is committed already and blocks every new authorization.
  if (over === 'OVERRUN') {
    throw new OrderSpendError('A provider exceeded its authorized maximum. Production has been paused.');
  }
}

function accounted(request: OrderSpendRequest, meta: CallMeta, providers: ProviderSet) {
  const slot = request.service === 'anthropic' ? 'ai' : request.service === 'tavily' ? 'research' :
    request.service === 'runware' ? 'image' : request.operation === 'music' ? 'music' : 'voice';
  const price = priceCall(meta, providers[slot].info.rates);
  if (meta.actualCostUsd != null) return { micros: Math.ceil(meta.actualCostUsd * 1e6), basis: 'VENDOR' };
  // Only release unused room for metered model usage. A missing receipt, unreported
  // quantity or incomplete rate card can never make a request look free.
  if (request.service === 'anthropic' && price.costBasis === 'ESTIMATED' && price.estimatedCostUsd && price.estimatedCostUsd > 0) {
    return { micros: Math.ceil(price.estimatedCostUsd * 1e6) + 1, basis: 'METERED' };
  }
  return { micros: request.maxCostMicros, basis: 'MAXIMUM' };
}

export async function managed<T>(c: Runtime & { providers: ProviderSet }, run: OrderProduction, authority: Authority, work: () => Promise<T>, operationPrefix?: string) {
  // A restart of the same phase must not pay twice for a lost Judge response.
  // Project phase and completed job identity advance only with durable work.
  let prefix: string;
  if ('job' in authority) prefix = 'job:' + authority.job.id;
  else if (operationPrefix) {
    check(operationPrefix.startsWith('sample:') && operationPrefix.length <= 256, 'Invalid sample operation.');
    prefix = operationPrefix;
  } else {
    const project = await c.db.project.findUniqueOrThrow({ where: { id: run.projectId! }, select: {
      phaseSeq: true, status: true, jobs: { where: { status: 'SUCCEEDED' },
        orderBy: [{ completedAt: 'desc' }, { id: 'desc' }], take: 1, select: { id: true } },
    } });
    prefix = ['judge', project.phaseSeq, project.status, project.jobs[0]?.id].join(':');
  }
  let next = 0;
  // A new execution after a crash may never blindly repeat a request accepted by a vendor.
  check(!await c.db.orderSpend.count({ where: { productionId: run.id, spentMicros: null } }), 'Unresolved provider request. Review the original payment first.');
  return withOrderGuard(async request => {
    const receipt = await reserveSpend(c, run, authority, prefix + ':' + (++next), request);
    return async meta => {
      const { micros, basis } = accounted(request, meta, c.providers);
      await postSpend(c.db, receipt.id, micros, basis, c.env);
    };
  }, work);
}
