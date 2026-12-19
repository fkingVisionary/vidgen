import type { StudioCommandData, StudioCommandPeriod, StudioReportDay } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';
import { capacitySnapshot } from './order-capacity.ts';
import { scheduleView } from './order-schedule.ts';
import { dailyReport } from './order-updates-daily.ts';
import { customers } from './studio-growth.ts';

function safe(value: number) {
  if (!Number.isSafeInteger(value)) throw new DomainError('The report amounts need manual reconciliation.', 409, 'REPORT_RANGE');
  return value;
}

// dailyReport supplies local calendar dates newest first. Counting calendar
// rows instead of elapsed hours also covers daylight saving and year changes.
export function commandPeriods(days: StudioReportDay[]): StudioCommandData['periods'] {
  const today = new Date(days[0]!.date + 'T00:00:00Z');
  function total(length: number): StudioCommandPeriod {
    const window = days.slice(0, length);
    const sum = (key: Exclude<keyof StudioCommandPeriod, 'start'>) =>
      safe(window.reduce((acc, day) => acc + day[key], 0));
    return {
      start: window.at(-1)!.date, delivered: sum('delivered'), cancelled: sum('cancelled'),
      revenueCents: sum('revenueCents'), generationCents: sum('generationCents'),
      cancellationCostCents: sum('cancellationCostCents'), operatorCents: sum('operatorCents'),
      overheadCents: sum('overheadCents'), pendingCents: sum('pendingCents'),
      contributionCents: sum('contributionCents'), unverified: sum('unverified'),
    };
  }
  return { today: total(1), week: total(today.getUTCDay() || 7), month: total(today.getUTCDate()) };
}

async function accounts(tx: Tx, env: Env, at: Date) {
  const active = new Map((await customers(tx, at)).filter(a => a.active && !a.blocked && !a.closed && !a.closing)
    .map(a => [a.id, a]));
  // Count the current membership once. Studio plans mirror their status in
  // the older sandbox profile. Stripe test workspaces keep local receipts.
  const plans = env.STUDIO_BILLING === 'stripe_test'
    ? await stripeStatuses(tx, at)
    : await tx.$queryRaw<{ memberId: string; status: string; periodEnd: Date | null }[]>`
        SELECT member_id AS "memberId", status, period_end AS "periodEnd"
        FROM studio_plans WHERE status <> 'canceled'
        UNION ALL
        SELECT b.member_id, b.sandbox_status, b.sandbox_period_end
        FROM billing_profiles b WHERE b.sandbox_status IN ('active', 'past_due')
          AND NOT EXISTS (SELECT 1 FROM studio_plans p WHERE p.member_id = b.member_id AND p.status <> 'canceled')`;
  return {
    activeCustomers: active.size,
    activeSubscriptions: plans.filter(p => p.status === 'active' && p.periodEnd && p.periodEnd > at
      && active.get(p.memberId)?.debt === false).length,
    pastDue: plans.filter(p => p.status === 'past_due').length,
    waitlisted: await tx.studioProspect.count({ where: { status: 'waitlisted' } }),
  };
}

async function stripeStatuses(tx: Tx, at: Date) {
  const { stripePlanStatus } = await import('./billing-stripe.ts');
  const rows = await tx.$queryRaw<{ memberId: string; status: string | null; periodEnd: Date | null; cancelAtPeriodEnd: boolean }[]>`
    SELECT DISTINCT ON (member_id) member_id AS "memberId", status, period_end AS "periodEnd",
      cancel_at_period_end AS "cancelAtPeriodEnd"
    FROM stripe_test_checkouts WHERE kind = 'monthly' AND subscription_id IS NOT NULL
    ORDER BY member_id, created_at DESC, request_id DESC`;
  return rows.map(row => ({ ...row, status: stripePlanStatus(row, +at).status }));
}

async function support(tx: Tx, zone: string) {
  const [row] = await tx.$queryRaw<[StudioCommandData['support']]>`
    WITH cases AS (
      SELECT count(*) FILTER (WHERE category = 'DISPUTE')::int AS disputes,
        count(*) FILTER (WHERE category = 'RIGHTS')::int AS rights,
        count(*) FILTER (WHERE category = 'REFUND')::int AS "refundRequests"
      FROM studio_cases WHERE resolved_at IS NULL
    ), reversals AS (
      SELECT count(*) FILTER (WHERE kind = 'REFUND')::int AS refunds,
        coalesce(sum(amount_cents) FILTER (WHERE kind = 'REFUND'), 0)::float8 AS "refundCents",
        count(*) FILTER (WHERE kind = 'CHARGEBACK')::int AS chargebacks,
        coalesce(sum(amount_cents) FILTER (WHERE kind = 'CHARGEBACK'), 0)::float8 AS "chargebackCents"
      FROM billing_receipts WHERE kind IN ('REFUND','CHARGEBACK') AND created_at < now()
        AND created_at >= (date_trunc('month', now() AT TIME ZONE ${zone}) AT TIME ZONE ${zone})
    )
    SELECT * FROM cases CROSS JOIN reversals`;
  return { ...row, refundCents: safe(row.refundCents), chargebackCents: safe(row.chargebackCents) };
}

/** Today's morning brief stays available throughout the day. Early risers
 * get the same window ending at the current instant until local 08:00. */
async function overnight(tx: Tx, zone: string) {
  type Night = Omit<StudioCommandData['overnight'], 'from' | 'to'> & { start: Date; finish: Date };
  const [row] = await tx.$queryRaw<[Night]>`
    WITH calendar AS (SELECT (now() AT TIME ZONE ${zone})::date AS today),
    bounds AS (
      SELECT (today - 1 + time '18:00') AT TIME ZONE ${zone} AS start,
        least(now(), (today + time '08:00') AT TIME ZONE ${zone}) AS finish FROM calendar
    )
    SELECT start, finish,
      (SELECT count(*)::int FROM billing_orders
        WHERE status = 'DELIVERED' AND delivered_at >= start AND delivered_at < finish) AS delivered,
      count(*) FILTER (WHERE action IN ('QA_PASSED', 'PREVIEW'))::int AS previews,
      count(*) FILTER (WHERE action = 'PRODUCTION_HELD')::int AS holds,
      count(*) FILTER (WHERE action = 'RECOVERY_SCHEDULED')::int AS recoveries
    FROM bounds LEFT JOIN billing_order_events ON created_at >= start AND created_at < finish
    GROUP BY start, finish`;
  const { start, finish, ...counts } = row;
  return { from: start.toISOString(), to: finish.toISOString(), ...counts };
}

async function work(tx: Tx) {
  // Current version only. Internal hold reasons and customer text never enter
  // the response, even when an order has moved into manual handling.
  type Due = Omit<StudioCommandData['upcoming'][number], 'dueAt'> & { dueAt: Date };
  type Hold = Omit<StudioCommandData['failures'][number], 'heldAt'> & { heldAt: Date };
  const due = await tx.$queryRaw<Due[]>`
    SELECT o.id AS "orderId", o.kind, o.accepted_at + o.delivery_days * interval '24 hours' AS "dueAt",
      CASE WHEN p.state IN ('QUEUED', 'RUNNING', 'QA', 'HELD') THEN p.state
        WHEN o.fulfillment_mode IS NULL THEN 'MANUAL' ELSE 'MISSING' END AS state
    FROM billing_orders o LEFT JOIN order_productions p ON p.order_id = o.id AND p.version = o.revisions_used + 1
    WHERE o.accepted_at IS NOT NULL AND o.delivery_days IS NOT NULL
      AND o.status IN ('RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED')
    ORDER BY "dueAt", o.id LIMIT 20`;
  const holds = await tx.$queryRaw<Hold[]>`
    SELECT o.id AS "orderId", o.kind, p.version, p.updated_at AS "heldAt"
    FROM billing_orders o JOIN order_productions p ON p.order_id = o.id AND p.version = o.revisions_used + 1
    WHERE p.state = 'HELD' AND o.accepted_at IS NOT NULL AND o.status NOT IN ('DELIVERED', 'CANCELLED')
    ORDER BY p.updated_at, o.id LIMIT 20`;
  return {
    upcoming: due.map(row => ({ ...row, dueAt: row.dueAt.toISOString() })),
    failures: holds.map(row => ({ ...row, heldAt: row.heldAt.toISOString() })),
  };
}

export async function commandBinding(tx: Tx, env: Env) {
  const binding = await tx.studioBinding.findUniqueOrThrow({ where: { slot: 1 } });
  if (binding.kind !== 'customer' || !binding.accounts || binding.workspaceId !== env.STUDIO_ID
    || binding.billingMode !== env.STUDIO_BILLING || env.STUDIO_BILLING === 'off'
    || binding.fulfillmentMode !== (env.STUDIO_FULFILLMENT === 'off' ? null : env.STUDIO_FULFILLMENT)) {
    throw new ConflictError('Check the customer workspace binding before viewing operations.');
  }
  return binding;
}

/** One owner-only customer-workspace snapshot. No writes, worker commands,
 * provider probes or access to the personal studio. */
export async function studioCommand({ db, env }: Pick<AppContainer, 'db' | 'env'>): Promise<StudioCommandData> {
  return db.$transaction(async tx => {
    const binding = await commandBinding(tx, env);
    const { days, asOf, timeZone, mode } = await dailyReport(tx, env, 31);
    let budget: StudioCommandData['budget'] = null;
    try {
      const { usedCents, committedCents, freeCents, limitCents } = await capacitySnapshot(tx, env.STUDIO_MONTHLY_CAP_CENTS);
      budget = { usedCents, committedCents, freeCents, limitCents };
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
    }
    return {
      asOf, timeZone, mode, billing: env.STUDIO_BILLING, periods: commandPeriods(days),
      productionPaused: binding.productionPaused, intakeClosed: binding.intakeClosed,
      ...await accounts(tx, env, new Date(asOf)), schedule: await scheduleView(tx, env), budget,
      support: await support(tx, timeZone), overnight: await overnight(tx, timeZone), ...await work(tx),
    };
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 });
}
