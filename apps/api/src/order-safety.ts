import type { StudioSafetyView } from '@docengine/core';
import type { OrderSpend, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';

type Incident = StudioSafetyView['incidents'][number];
type Limits = Partial<Pick<Env, 'STUDIO_SPIKE_MULTIPLIER' | 'STUDIO_SPIKE_MIN_CENTS'>>;
const cent = 10_000n;
const root = '/api/billing/orders/safety';

export async function lockSafety(tx: Tx) {
  const [row] = await tx.$queryRaw<{ id: string | null }[]>`
    SELECT safety_stop_id AS id FROM studio_binding WHERE slot = 1 AND kind = 'customer' AND accounts FOR UPDATE`;
  if (!row) throw new ConflictError('Customer studio binding unavailable.');
  return row.id;
}

/** Caller locks the binding before the shared spend lock. Every later overage
 * replaces the incident ID, invalidating any older review confirmation. */
export async function stopStudio(tx: Tx, data: {
  reason: Incident['reason']; provider?: string; actorId?: string; orderId?: string; observedMicros?: bigint; limitMicros?: bigint;
}) {
  const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
  const event = await tx.studioSafetyEvent.create({ data: { ...data, createdAt: at } });
  await tx.studioBinding.update({ where: { slot: 1 }, data: {
    safetyStopId: event.id, productionPaused: true, intakeClosed: true, intakeVersion: { increment: 1 },
  } });
  return event.id;
}

export async function burstUsage(tx: Tx, at: Date) {
  // Earlier unresolved requests still carry the full risk of a late charge.
  const [result] = await tx.$queryRaw<[{ used: bigint }]>`
    SELECT coalesce(sum(coalesce(spent_micros, maximum_micros)), 0)::bigint AS used
    FROM order_spend WHERE spent_micros IS NULL OR created_at >= ${at}::timestamptz - interval '15 minutes'`;
  return result.used;
}

/** A provider maximum is not a measured charge. Compare actual or metered
 * costs only, never simulated runs or owner-reviewed worst-case estimates. */
export async function unusualCost(tx: Tx, row: OrderSpend, amount: bigint, basis: string, limits: Limits) {
  if ((basis !== 'VENDOR' && basis !== 'METERED') || amount < BigInt(limits.STUDIO_SPIKE_MIN_CENTS ?? 100) * cent) return null;
  const production = await tx.orderProduction.findUniqueOrThrow({
    where: { id: row.productionId }, select: { mode: true, order: { select: { kind: true } } },
  });
  if (production.mode !== 'native') return null;
  const recent = await tx.orderSpend.findMany({
    where: {
      id: { not: row.id }, basis, service: row.service, model: row.model, stage: row.stage, operation: row.operation,
      production: { mode: 'native', order: { kind: production.order.kind } }, spentMicros: { gt: 0n },
    },
    take: 30, select: { spentMicros: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  if (recent.length < 8) return null;
  const costs = recent.map(r => r.spentMicros!).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const limit = costs[Math.ceil(costs.length * 0.75) - 1]! * BigInt(limits.STUDIO_SPIKE_MULTIPLIER ?? 3);
  return amount > limit ? limit : null;
}

export async function safetyView(tx: Tx, env: Env, activeId: string | null, now: Date): Promise<StudioSafetyView> {
  const rows = await tx.studioSafetyEvent.findMany({ take: 10, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  return {
    activeId, burstCapCents: env.STUDIO_BURST_CAP_CENTS,
    burstUsedCents: Number((await burstUsage(tx, now) + cent - 1n) / cent),
    spikeMultiplier: env.STUDIO_SPIKE_MULTIPLIER, spikeMinCents: env.STUDIO_SPIKE_MIN_CENTS,
    incidents: rows.map(r => ({
      id: r.id, ...(r.provider && { provider: r.provider }), reason: r.reason as Incident['reason'], orderId: r.orderId,
      observedMicros: r.observedMicros?.toString() ?? null, limitMicros: r.limitMicros?.toString() ?? null,
      createdAt: r.createdAt.toISOString(), resolvedAt: r.resolvedAt?.toISOString() ?? null,
    })),
  };
}

export function registerSafety(app: FastifyInstance, c: AppContainer, actor: (req: FastifyRequest, role: 'OWNER') => { id: string }) {
  app.post(root + '/stop', async req => {
    const { id } = actor(req, 'OWNER');
    z.strictObject({}).parse(req.body ?? {});
    if (c.env.STUDIO_FULFILLMENT === 'off') throw new ConflictError('Automatic production is disabled.');
    return c.db.$transaction(async tx => {
      const current = await lockSafety(tx);
      const activeId = current ?? await stopStudio(tx, { reason: 'EMERGENCY', actorId: id });
      return { activeId };
    });
  });
  app.post(root + '/review', async req => {
    const { id } = actor(req, 'OWNER');
    const { activeId } = z.strictObject({ activeId: z.uuid(), reviewed: z.literal(true) }).parse(req.body);
    return c.db.$transaction(async tx => {
      if (await lockSafety(tx) !== activeId) throw new ConflictError('The incident changed. Refresh and review the latest stop.');
      // Clear only the interlock. Separate owner actions are needed to
      // resume the worker, reopen intake and retry any held orders.
      const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
      await tx.studioSafetyEvent.updateMany({ where: { resolvedAt: null }, data: { resolvedAt: at, resolvedBy: id } });
      await tx.studioBinding.update({ where: { slot: 1 }, data: {
        safetyStopId: null, intakeVersion: { increment: 1 }, intakeClosed: true, productionPaused: true,
      } });
      return { activeId: null, paused: true, closed: true };
    });
  });
}
