import type { Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { cents } from './order-budget.ts';

/**
 * All amounts come from one database snapshot. An approved or cancelled order
 * releases its unused room, but never erases a provider receipt. A held order
 * and one awaiting review can still spend against their original lifetime cap.
 */
export async function capacitySnapshot(tx: Tx, monthlyCapCents: number) {
  const [row] = await tx.$queryRaw<{ used: bigint; remaining: bigint; active: number; missing: boolean }[]>`
    WITH commitments AS (
      SELECT o.id, first_run.cap_cents,
        COALESCE(SUM(COALESCE(s.spent_micros, s.maximum_micros)), 0) AS lifetime
      FROM billing_orders o
      LEFT JOIN order_productions first_run ON first_run.order_id = o.id AND first_run.version = 1
      LEFT JOIN order_productions p ON p.order_id = o.id
      LEFT JOIN order_spend s ON s.production_id = p.id
      WHERE o.fulfillment_mode IS NOT NULL AND o.accepted_at IS NOT NULL
        AND o.status IN ('RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED', 'IN_REVIEW')
      GROUP BY o.id, first_run.cap_cents
    )
    SELECT (
      SELECT COALESCE(SUM(COALESCE(spent_micros, maximum_micros)), 0)::bigint
      FROM order_spend WHERE spent_micros IS NULL OR
        created_at >= (date_trunc('month', statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
    ) AS used,
    COALESCE(SUM(GREATEST(0, cap_cents::bigint * 10000 - lifetime)), 0)::bigint AS remaining,
    COUNT(*)::int AS active, COUNT(cap_cents) <> COUNT(*) AS missing
    FROM commitments`;
  if (!row || row.missing) throw new ConflictError('An existing production needs studio review before another order can start.');
  // Round once across both components. Rounding each separately can charge
  // the last fraction of a cent twice and block an exact fit.
  const usedCents = cents(row.used);
  const allocated = cents(row.used + row.remaining);
  return {
    usedCents, committedCents: allocated - usedCents, freeCents: Math.max(0, monthlyCapCents - allocated),
    limitCents: monthlyCapCents, activeOrders: row.active,
  };
}

/** Called after inserting the first production, inside the buyer's hold transaction. */
export async function assertOrderCapacity(tx: Tx, monthlyCapCents: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-spend', 0))`;
  const { usedCents, committedCents } = await capacitySnapshot(tx, monthlyCapCents);
  if (usedCents + committedCents > monthlyCapCents) {
    throw new ConflictError('The studio is at capacity. No funds were reserved. Try again later.');
  }
}
