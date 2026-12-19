import type { OrderEconomics } from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import { z } from 'zod';
import { sandboxPlan } from './billing.ts';
import type { Env } from './env.ts';
import { cents } from './order-budget.ts';

const stages = ['research', 'writing', 'voice', 'artwork', 'review', 'other'] as const;
const amount = z.int().nonnegative();
const Forecast = z.object({
  pricing: z.enum(['fixed', 'adaptive']), source: z.enum(['configured', 'history', 'simulation']),
  observations: amount, generationCents: amount, overheadCents: amount, bufferCents: amount,
  suggestedCents: amount.nullable(), stages: z.record(z.enum(stages), amount),
}).refine(f => Object.values(f.stages).reduce((a, b) => a + b, 0) === f.generationCents);

type Spend = { orderId: string; stage: string; booked: bigint | null; pending: bigint; simulated: boolean };

/** Round once per order like the budget guard. Assign leftover cents to the largest fractions. */
export function stageCosts(records: Spend[]) {
  const byStage = new Map<string, bigint>();
  let paid = 0n;
  let pending = 0n;
  for (const row of records) {
    pending += row.pending;
    if (row.booked === null) continue;
    const stage = stages.find(key => key === row.stage) ?? 'other';
    byStage.set(stage, (byStage.get(stage) ?? 0n) + row.booked);
    paid += row.booked;
  }
  const spentCents = cents(paid);
  let remaining = spentCents;
  const result: Record<string, number> = {};
  const weights = [...byStage].map(([stage, micros]) => {
    result[stage] = Number(micros / 10_000n);
    remaining -= result[stage];
    return { stage, remainder: Number(micros % 10_000n) };
  });
  weights.sort((a, b) => b.remainder - a.remainder || a.stage.localeCompare(b.stage));
  for (const { stage } of weights.slice(0, remaining)) result[stage]!++;
  return { stages: result, spentCents, pendingCents: cents(pending) };
}

// Current account status is a way to group orders, never evidence that an order was funded by a subscription.
async function planStatuses(tx: Tx, env: Env, memberIds: string[]) {
  const now = new Date();
  const result = new Map<string, string>();
  if (env.STUDIO_BILLING === 'sandbox') {
    const profiles = await tx.billingProfile.findMany({
      where: { memberId: { in: memberIds } }, select: { memberId: true, sandboxStatus: true, sandboxPeriodEnd: true },
    });
    for (const profile of profiles) result.set(profile.memberId, sandboxPlan(profile, now).status);
  } else if (env.STUDIO_BILLING === 'stripe_test') {
    const { stripePlanStatus } = await import('./billing-stripe.ts');
    const plans = await tx.stripeTestCheckout.findMany({
      where: { memberId: { in: memberIds }, kind: 'monthly', subscriptionId: { not: null } },
      orderBy: { createdAt: 'desc' }, distinct: ['memberId'],
      select: { memberId: true, status: true, periodEnd: true, cancelAtPeriodEnd: true },
    });
    for (const plan of plans) result.set(plan.memberId, stripePlanStatus(plan, +now).status);
  }
  return result;
}

/** A verified empty list means top-up only. An absent result means funding could not be confirmed. */
async function fundingPeriods(tx: Tx, rows: BillingOrder[]) {
  const periods = new Map<string, NonNullable<OrderEconomics['periods']>>();
  const delivered = new Map(rows.filter(row => row.status === 'DELIVERED').map(row => [row.id, row]));
  if (!delivered.size) return periods;
  const settled = await tx.billingReservation.findMany({
    where: { orderId: { in: [...delivered.keys()] }, status: 'SETTLED' },
    select: {
      orderId: true, memberId: true, amountCents: true, allocations: {
        select: { amountCents: true, lot: { select: { id: true, memberId: true, expiresAt: true, amountCents: true } } },
      },
    },
  });
  for (const receipt of settled) {
    const order = delivered.get(receipt.orderId);
    if (!order || order.memberId !== receipt.memberId || order.priceCents === null ||
      order.priceCents - order.creditCents !== receipt.amountCents ||
      receipt.allocations.some(a => a.lot.memberId !== receipt.memberId || a.amountCents <= 0 || a.amountCents > a.lot.amountCents) ||
      receipt.allocations.reduce((sum, a) => sum + a.amountCents, 0) !== receipt.amountCents) continue;
    const monthly = receipt.allocations.flatMap(({ lot, amountCents }) => lot.expiresAt ?
      [{ id: lot.id, endsAt: lot.expiresAt.toISOString(), fundedCents: amountCents }] : []);
    periods.set(order.id, monthly.sort((a, b) => a.endsAt.localeCompare(b.endsAt) || a.id.localeCompare(b.id)));
  }
  return periods;
}

/** Owner projection only. Aggregate the complete revision history before converting micros to USD cents. */
export async function economics(tx: Tx, env: Env, rows: BillingOrder[]): Promise<Map<string, OrderEconomics>> {
  const result = new Map<string, OrderEconomics>();
  if (!rows.length) return result;
  const ids = rows.map(o => o.id);
  const charges = await tx.$queryRaw<Spend[]>`
    SELECT p.order_id AS "orderId", s.stage, sum(s.spent_micros)::bigint AS booked,
      coalesce(sum(s.maximum_micros) FILTER (WHERE s.spent_micros IS NULL), 0)::bigint AS pending,
      bool_or(p.mode = 'rehearsal' OR s.basis IS NOT DISTINCT FROM 'SIMULATED') AS simulated
    FROM order_spend s JOIN order_productions p ON p.id = s.production_id
    WHERE p.order_id = ANY(${ids}::uuid[]) GROUP BY p.order_id, s.stage`;
  const costs = new Map<string, Spend[]>();
  for (const charge of charges) {
    const records = costs.get(charge.orderId) ?? [];
    records.push(charge);
    costs.set(charge.orderId, records);
  }
  const statuses = await planStatuses(tx, env, [...new Set(rows.map(o => o.memberId))]);
  const periods = await fundingPeriods(tx, rows);
  for (const row of rows) {
    const parsed = Forecast.safeParse(row.forecast);
    const forecast = parsed.success ? parsed.data : null;
    const records = costs.get(row.id) ?? [];
    // The saved quote includes operator cost as of pricing. Actuals use the current recorded operator cost separately.
    const started = row.startedAt !== null || row.status === 'DELIVERED' || records.length > 0;
    result.set(row.id, {
      ...stageCosts(records), forecast, overheadCents: started ? env.STUDIO_OVERHEAD_CENTS : 0,
      subscription: statuses.get(row.memberId) ?? 'none', periods: periods.get(row.id),
      simulated: row.fulfillmentMode === 'rehearsal' || forecast?.source === 'simulation' || records.some(r => r.simulated),
    });
  }
  return result;
}
