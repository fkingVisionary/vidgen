import type { StudioPlanOffer } from '@docengine/core';
import type { StudioPlan, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { Connectivity } from './container.ts';
import type { Env } from './env.ts';
import { productionCap } from './order-budget.ts';
import { capacitySnapshot } from './order-capacity.ts';
import { episodePrice } from './order-create.ts';
import { productionFull } from './order-schedule.ts';
import { publicWorkerReady } from './studio-availability.ts';
import { forecast } from './order-forecast.ts';

const packages = [{ tier: 'creator', slots: 2 }, { tier: 'growth', slots: 4 }, { tier: 'studio', slots: 8 }];

export function plansEnabled(env: Env) {
  return (env.STUDIO_STOREFRONT === 'beta' || env.STUDIO_STOREFRONT === 'open') && env.STUDIO_KIND === 'customer' && env.STUDIO_AUTH === 'accounts' &&
    env.STUDIO_BILLING === 'sandbox' && env.STUDIO_FULFILLMENT === 'rehearsal' && !!env.STUDIO_STANDARD_OFFER;
}

/** Never extrapolate commercial margins from a cheap local test render. Require
 * both a feasible rehearsal and a conservative commercial estimate, even for
 * a fixed-price catalogue. A subscription never alters the order price. */
async function terms(tx: Tx, env: Env) {
  const offer = env.STUDIO_STANDARD_OFFER;
  if (!offer || !plansEnabled(env)) return null;
  const price = await episodePrice(tx, env);
  if (!price) return null;
  const estimate = await forecast(tx, env, {
    style: offer.style, targetSeconds: offer.episodeMinutes * 60, kind: 'EPISODE', operatorCostCents: 0,
  }, price, 0);
  const base = Math.max(estimate.generationCents, offer.episodeMinutes * env.STUDIO_COST_PER_MINUTE_CENTS);
  const commercial = base + Math.ceil(base * env.STUDIO_REVISION_BUFFER_PERCENT / 100) + env.STUDIO_OVERHEAD_CENTS;
  const ceiling = productionCap(env, { priceCents: price, creditCents: 0, operatorCostCents: 0 });
  if (Math.floor(price * (100 - env.STUDIO_MIN_MARGIN_PERCENT) / 100) < commercial ||
      !ceiling || estimate.generationCents + estimate.bufferCents > ceiling) return null;
  return { price, ceiling };
}

/** Account for the bigger of the current and scheduled plan until a switch
 * actually takes effect. One-off productions and work still in progress
 * from an old allowance also occupy the team's time.
 * The second ceiling uses the uncommitted portion of the order budget. This
 * is a conservative sales forecast. It never holds funds or starts work. */
export async function readBudget(tx: Tx, env: Env) {
  try {
    return await capacitySnapshot(tx, env.STUDIO_MONTHLY_CAP_CENTS);
  } catch (err) {
    if (err instanceof ConflictError) return null;
    throw err;
  }
}

type Supply = { slots: number; limit: 'capacity' | 'budget' | 'unavailable' };
async function available(tx: Tx, env: Env, ceiling: number, plan: StudioPlan | null,
  snapshot?: Awaited<ReturnType<typeof readBudget>>): Promise<Supply> {
  const except = plan?.memberId;
  const [{ sold, oneOff }] = await tx.$queryRaw<[{ sold: number; oneOff: number }]>`
    SELECT (
      SELECT coalesce(sum(greatest(slots,next_slots)),0)::int FROM studio_plans
      WHERE status IN ('active', 'pausing', 'ending', 'past_due')
      AND member_id IS DISTINCT FROM ${except ?? null}::uuid
    ) AS sold, (
      SELECT count(*)::int FROM billing_orders o
      WHERE o.accepted_at IS NOT NULL AND o.status NOT IN ('CANCELLED', 'DELIVERED')
        AND NOT EXISTS (
          SELECT 1 FROM billing_allocations a JOIN billing_lots l ON a.lot_id = l.id
          JOIN studio_plans p ON p.member_id = l.member_id
          WHERE a.order_id = o.id::text AND p.status IN ('active', 'ending', 'pausing')
            AND p.period_end > statement_timestamp()
            AND l.payment_id = 'membership:' || p.member_id::text || ':' || (EXTRACT(EPOCH FROM p.period_end) * 1000)::bigint::text
        )
    ) AS "oneOff"`;
  const remaining = env.STUDIO_PLAN_CAPACITY - env.STUDIO_PLAN_PROTECTED - env.STUDIO_PLAN_RECOVERY - sold - oneOff;
  if (remaining <= 0) return { slots: 0, limit: 'capacity' };
  const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
  // A full concurrent queue gates new sales and upgrades, not the monthly
  // allocation already committed to an existing plan. Its other limits,
  // eligibility checks and emergency stops still apply on every renewal.
  const committed = plan && ['active', 'ending', 'pausing', 'past_due'].includes(plan.status)
    ? Math.max(plan.slots, plan.nextSlots ?? 0) : 0;
  const saleLimit = await productionFull(tx, env, at) ? committed : remaining;
  if (!saleLimit) return { slots: 0, limit: 'capacity' };
  const budget = snapshot === undefined ? await readBudget(tx, env) : snapshot;
  if (!budget) return { slots: 0, limit: 'unavailable' };
  const affordable = Math.floor(budget.freeCents / ceiling) - sold;
  const openings = Math.min(remaining, saleLimit);
  return { slots: Math.max(0, Math.min(openings, affordable)), limit: affordable < openings ? 'budget' : 'capacity' };
}

export async function ownerSupply(tx: Tx, env: Env, enabled: boolean, storage: Connectivity['storage']) {
  const budget = await readBudget(tx, env);
  const sale = await terms(tx, env);
  const supply = enabled && sale && budget && await publicWorkerReady(tx, env, storage) ? await available(tx, env, sale.ceiling, null, budget) : null;
  return { budget, ceilingCents: sale?.ceiling ?? null, available: supply?.slots ?? 0 };
}

export async function planCapacity(tx: Tx, env: Env, storage: Connectivity['storage']): Promise<number> {
  const sale = await terms(tx, env);
  return sale && await publicWorkerReady(tx, env, storage) ? (await available(tx, env, sale.ceiling, null)).slots : 0;
}

export async function planOffers(tx: Tx, env: Env, plan: StudioPlan | null, blocked: boolean):
  Promise<{ offers: StudioPlanOffer[]; limit: Supply['limit'] }> {
  const sale = await terms(tx, env);
  if (!sale) return { offers: [], limit: 'unavailable' };
  const capacity = blocked ? null : await available(tx, env, sale.ceiling, plan);
  return {
    limit: capacity?.limit ?? 'unavailable',
    offers: packages.map(({ tier, slots }) => ({
      tier, slots, priceCents: slots * sale.price,
      availability: !capacity ? 'blocked' : slots > capacity.slots ? 'full' : 'open',
    })),
  };
}
