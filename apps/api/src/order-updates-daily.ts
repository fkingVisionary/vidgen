import type { StudioDailyView, StudioReportDay } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';
import type { Env } from './env.ts';

/**
 * Local calendar-day boundaries come from PostgreSQL, including both DST
 * transitions. Attribute work to the day it closed. Late charges, operator
 * adjustments and ratings restate that day. Unfinished orders, new deposits
 * and reserved balances do not count as sales. Never join events to charges
 * directly, since the many-to-many join would inflate both.
 */
export async function dailyReport(tx: Tx, env: Env, length: number, end?: string): Promise<StudioDailyView> {
  const timeZone = env.STUDIO_REPORT_TIMEZONE;
  const [{ at, today }] = await tx.$queryRaw<[{ at: Date; today: string }]>`
    SELECT now() AS at, to_char(now() AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS today`;
  if (end && end > today) throw new DomainError('Choose today or an earlier date.', 400, 'FUTURE_REPORT');
  const rows = await tx.$queryRaw<Omit<StudioReportDay, 'contributionCents'>[]>`
    WITH bounds AS (
      SELECT ${end ?? today}::date AS last_day, ${timeZone}::text AS zone,
        ((${end ?? today}::date - (${length}::int - 1))::timestamp AT TIME ZONE ${timeZone}) AS lo,
        least(((${end ?? today}::date + 1)::timestamp AT TIME ZONE ${timeZone}), now()) AS hi
    ), calendar AS (
      SELECT last_day - i AS day FROM bounds, generate_series(0, ${length}::int - 1) i
    ), orders_in AS (
      SELECT (accepted_at AT TIME ZONE zone)::date AS day, count(*)::int AS accepted
      FROM billing_orders, bounds WHERE accepted_at >= lo AND accepted_at < hi GROUP BY 1
    ), milestones AS (
      SELECT (e.created_at AT TIME ZONE b.zone)::date AS day, e.action, e.created_at,
        o.accepted_at + o.delivery_days * interval '24 hours' AS due,
        e.action IN ('PREVIEW','QA_PASSED') AND NOT EXISTS (
          SELECT FROM billing_order_events earlier WHERE earlier.order_id = e.order_id
            AND earlier.action IN ('PREVIEW','QA_PASSED') AND (earlier.created_at, earlier.id) < (e.created_at, e.id)
        ) AS first_preview
      FROM billing_order_events e JOIN billing_orders o ON o.id = e.order_id CROSS JOIN bounds b
      WHERE e.created_at >= b.lo AND e.created_at < b.hi
        AND e.action IN ('PREVIEW','QA_PASSED','REVISION_REQUESTED','RECOVERY_SCHEDULED','PRODUCTION_HELD')
    ), activity AS (
      SELECT day, count(*) FILTER (WHERE action IN ('PREVIEW','QA_PASSED'))::int AS previews,
        count(*) FILTER (WHERE first_preview AND due IS NOT NULL)::int AS deadlines,
        count(*) FILTER (WHERE first_preview AND created_at <= due)::int AS on_time,
        count(*) FILTER (WHERE action = 'REVISION_REQUESTED')::int AS revisions,
        count(*) FILTER (WHERE action = 'RECOVERY_SCHEDULED')::int AS recoveries,
        count(*) FILTER (WHERE action = 'PRODUCTION_HELD')::int AS holds
      FROM milestones GROUP BY day
    ), closed AS (
      SELECT (coalesce(o.delivered_at, o.cancelled_at) AT TIME ZONE b.zone)::date AS day, o.id, o.member_id,
        o.status = 'DELIVERED' AS delivered, o.fulfillment_mode IS NULL AS manual,
        o.price_cents - o.credit_cents AS net, o.operator_cost_cents, o.started_at IS NOT NULL AS started,
        CASE WHEN o.status = 'DELIVERED' AND jsonb_typeof(o.satisfaction->'score') = 'number'
                  AND o.satisfaction->>'score' ~ '^[1-5]$' THEN (o.satisfaction->>'score')::int END AS score
      FROM billing_orders o CROSS JOIN bounds b
      WHERE (o.status = 'DELIVERED' AND o.delivered_at >= b.lo AND o.delivered_at < b.hi)
         OR (o.status = 'CANCELLED' AND o.cancelled_at >= b.lo AND o.cancelled_at < b.hi)
    ), spend AS (
      SELECT p.order_id, ceil(coalesce(sum(s.spent_micros),0) / 10000) AS booked,
        ceil(coalesce(sum(s.maximum_micros) FILTER (WHERE s.spent_micros IS NULL),0) / 10000) AS pending
      FROM closed o JOIN order_productions p ON p.order_id = o.id JOIN order_spend s ON s.production_id = p.id
      GROUP BY p.order_id
    ), outcomes AS (
      SELECT o.*, s.order_id IS NULL AS untracked, coalesce(s.booked, 0) AS booked, coalesce(s.pending, 0) AS pending,
        o.started OR o.delivered OR s.order_id IS NOT NULL AS incurred,
        CASE WHEN o.net = 0 AND r.order_id IS NULL THEN true
          WHEN o.net > 0 AND r.status = 'SETTLED' AND r.member_id = o.member_id AND r.amount_cents = o.net
          THEN (SELECT count(*) = 1 AND bool_and(t.member_id = o.member_id AND t.amount_cents = o.net)
                FROM billing_receipts t WHERE t.order_id = r.order_id AND t.kind = 'SETTLE')
          ELSE false END AS verified
      FROM closed o LEFT JOIN spend s ON s.order_id = o.id
      LEFT JOIN billing_reservations r ON r.order_id = o.id::text
    ), totals AS (
      SELECT day, count(*) FILTER (WHERE delivered)::int AS delivered,
        count(*) FILTER (WHERE NOT delivered)::int AS cancelled,
        sum(net) FILTER (WHERE delivered AND verified) AS revenue,
        sum(booked) FILTER (WHERE delivered) AS booked, sum(booked) FILTER (WHERE NOT delivered) AS lost,
        sum(pending) AS pending, sum(operator_cost_cents) AS operator_cost,
        count(*) FILTER (WHERE incurred) * ${env.STUDIO_OVERHEAD_CENTS}::bigint AS overhead,
        count(*) FILTER (WHERE delivered AND (manual OR untracked OR NOT verified))::int AS unverified,
        count(score)::int AS ratings, round(avg(score), 2)::float8 AS score
      FROM outcomes GROUP BY day
    )
    SELECT to_char(d.day, 'YYYY-MM-DD') AS date, d.day = ${today}::date AS partial,
      coalesce(i.accepted,0) AS accepted, coalesce(t.delivered,0) AS delivered, coalesce(t.cancelled,0) AS cancelled,
      coalesce(a.previews,0) AS previews, coalesce(a.revisions,0) AS revisions, coalesce(a.recoveries,0) AS recoveries,
      coalesce(a.holds,0) AS holds, coalesce(a.on_time,0) AS "onTime", coalesce(a.deadlines,0) AS "withDeadline",
      coalesce(t.revenue,0)::float8 AS "revenueCents", coalesce(t.booked,0)::float8 AS "generationCents",
      coalesce(t.pending,0)::float8 AS "pendingCents", coalesce(t.lost,0)::float8 AS "cancellationCostCents",
      coalesce(t.operator_cost,0)::float8 AS "operatorCents", coalesce(t.overhead,0)::float8 AS "overheadCents",
      coalesce(t.unverified,0) AS unverified, coalesce(t.ratings,0) AS ratings, t.score AS "averageScore"
    FROM calendar d LEFT JOIN orders_in i USING (day) LEFT JOIN activity a USING (day) LEFT JOIN totals t USING (day)
    ORDER BY d.day DESC`;
  const days = rows.map(row => {
    const contributionCents = row.revenueCents - row.generationCents - row.pendingCents
      - row.cancellationCostCents - row.operatorCents - row.overheadCents;
    if (![row.revenueCents, row.generationCents, row.pendingCents, row.cancellationCostCents,
      row.operatorCents, row.overheadCents, contributionCents].every(Number.isSafeInteger)) {
      throw new DomainError('The report amounts need manual reconciliation.', 409, 'REPORT_RANGE');
    }
    return { ...row, contributionCents };
  });
  return { asOf: at.toISOString(), timeZone, mode: env.STUDIO_FULFILLMENT, days };
}
