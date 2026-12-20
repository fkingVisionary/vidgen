import type { Tx } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import type { AppContainer, Connectivity } from './container.ts';
import type { Env } from './env.ts';
import { ownerSupply } from './studio-plans-offers.ts';
import { studioUser } from './studio-auth.ts';
import { day, growthReport, type Account, type Sale } from './studio-growth-model.ts';

// Sum every revision before rounding to cents, including spending on failed
// and cancelled work. Attribute overhead and labour to the first start, falling
// back to the first charge, delivery or order date for manually fulfilled work.
export async function orders(tx: Tx, since: Date, overhead: number) {
  return tx.$queryRaw<Sale[]>`
    WITH costs AS (
      SELECT p.order_id, min(s.created_at) AS first_charge,
        ceil(coalesce(sum(s.spent_micros), 0) / 10000) AS spent,
        ceil(coalesce(sum(s.spent_micros) FILTER (WHERE coalesce(s.settled_at, s.created_at) >= ${since}), 0) / 10000) AS recent,
        ceil(coalesce(sum(s.maximum_micros) FILTER (WHERE s.spent_micros IS NULL), 0) / 10000) AS pending
      FROM order_spend s JOIN order_productions p ON p.id = s.production_id GROUP BY p.order_id
    ), amounts AS (
      SELECT o.member_id, o.kind, o.status, o.delivered_at, o.expires_at, o.revisions_used, o.satisfaction->>'score' AS score,
        coalesce(o.price_cents, 0) - o.credit_cents AS net,
        coalesce(o.started_at, c.first_charge, o.delivered_at, o.created_at) AS cost_date,
        o.operator_cost_cents::bigint + CASE WHEN o.started_at IS NOT NULL OR o.status = 'DELIVERED' OR c.order_id IS NOT NULL
          THEN ${overhead}::int ELSE 0 END AS fixed,
        coalesce(c.spent, 0) AS spent, coalesce(c.recent, 0) AS recent, coalesce(c.pending, 0) AS pending
      FROM billing_orders o LEFT JOIN costs c ON c.order_id = o.id
    )
    SELECT member_id AS "memberId", kind, status, delivered_at AS "deliveredAt", expires_at AS "expiresAt",
      revisions_used AS revisions, score, net, (spent + fixed)::float8 AS cost, pending::float8 AS pending,
      (recent + CASE WHEN cost_date >= ${since} THEN fixed ELSE 0 END)::float8 AS recent
    FROM amounts`;
}

// Read-only, set-based projection. Credit is never granted here. Only a free
// unexpired monthly lot can trigger an unused credit reminder. Reversal debt
// and active cases suppress promotional previews.
export async function customers(tx: Tx, at: Date) {
  return tx.$queryRaw<Account[]>`
    WITH allocated AS (
      SELECT a.lot_id, sum(a.amount_cents) AS used
      FROM billing_allocations a JOIN billing_reservations r ON r.order_id = a.order_id
      WHERE r.status IN ('RESERVED', 'SETTLED') GROUP BY a.lot_id
    ), reversed AS (
      SELECT lot_id, sum(amount_cents) AS amount FROM billing_receipts
      WHERE kind IN ('REFUND', 'CHARGEBACK') GROUP BY lot_id
    ), lots AS (
      SELECT l.member_id, l.expires_at, l.amount_cents - coalesce(a.used,0) - coalesce(r.amount,0) AS free
      FROM billing_lots l LEFT JOIN allocated a ON a.lot_id = l.id LEFT JOIN reversed r ON r.lot_id = l.id
    ), balances AS (
      SELECT member_id, min(expires_at) FILTER (WHERE free > 0 AND expires_at > ${at}) AS expiry,
        sum(free) FILTER (WHERE free > 0 AND expires_at > ${at}) AS monthly,
        sum(free) FILTER (WHERE free < 0 OR expires_at IS NULL) < 0 AS debt
      FROM lots GROUP BY member_id
    )
    SELECT m.id, m.name, m.email, m.active, m.orders_blocked AS blocked, b.closed_at IS NOT NULL AS closed,
      b.deletion_requested_at IS NOT NULL OR b.closing_at IS NOT NULL AS closing,
      coalesce(a.debt, false) AS debt, a.expiry AS "creditExpiry", coalesce(a.monthly,0)::float8 AS "monthlyFree",
      EXISTS(SELECT 1 FROM studio_cases c WHERE c.member_id = m.id AND c.resolved_at IS NULL
        AND c.category IN ('DISPUTE','RIGHTS','REFUND')) AS support
    FROM studio_members m LEFT JOIN billing_profiles b ON m.id = b.member_id LEFT JOIN balances a ON a.member_id = m.id
    WHERE m.role = 'CLIENT'`;
}

async function snapshot(tx: Tx, env: Env, storage: Connectivity['storage']) {
  const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT current_timestamp AS at`;
  const reservations = await tx.billingReservation.aggregate({ where: { status: 'RESERVED' }, _sum: { amountCents: true } });
  const binding = await tx.studioBinding.findUnique({ where: { slot: 1 } });
  const enabled = binding && !binding.productionPaused && !binding.intakeClosed && !binding.safetyStopId;
  const plans = await tx.studioPlan.findMany({
    select: { memberId: true, tier: true, status: true, periodEnd: true, priceCents: true, nextPriceCents: true,
      updatedAt: true, slots: true, nextSlots: true },
  });
  return {
    capacity: {
      total: env.STUDIO_PLAN_CAPACITY, protected: env.STUDIO_PLAN_PROTECTED, recovery: env.STUDIO_PLAN_RECOVERY,
      committed: plans.filter(p => ['active', 'pausing', 'ending', 'past_due'].includes(p.status))
        .reduce((sum, p) => sum + Math.max(p.slots, p.nextSlots ?? 0), 0),
      waitlisted: plans.filter(p => p.status === 'waitlist').length, ...await ownerSupply(tx, env, !!enabled, storage),
    },
    asOf: at, outstandingCents: reservations._sum.amountCents ?? 0,
    accounts: await customers(tx, at), sales: await orders(tx, new Date(+at - 30 * day), env.STUDIO_OVERHEAD_CENTS),
    campaigns: await tx.studioCampaign.findMany({ select: { id: true, costCents: true } }),
    visits: await tx.studioProspect.findMany({
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: { id: true, memberId: true, email: true, status: true, source: true, campaign: true, segment: true, niche: true,
        referral: true, contact: true, updatedAt: true, configuredAt: true, appliedAt: true },
    }),
    plans,
    events: await tx.studioPlanEvent.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { memberId: true, createdAt: true, action: true, amountCents: true },
    }),
  };
}

export function registerGrowth(app: FastifyInstance, c: AppContainer) {
  if (c.env.STUDIO_STOREFRONT === 'closed') return;
  app.get('/api/billing/growth', async req => {
    if (studioUser(req)?.role !== 'OWNER') throw new DomainError('Only the owner can view the growth report.', 403, 'FORBIDDEN');
    const data = await c.db.$transaction(tx => snapshot(tx, c.env, c.connectivity.current().storage),
      { isolationLevel: 'RepeatableRead', timeout: 15_000 });
    return growthReport(data);
  });
}
