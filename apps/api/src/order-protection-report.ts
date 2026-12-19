import type { ProtectionAccount, ProtectionSummary } from '@docengine/core';
import type { Tx } from '@docengine/database';

type Activity = {
  memberId: string; email: string; blocked: boolean; briefs: number; cancellations: number;
  refunds: number; chargebacks: number; pending: number; openCases: number; disputes: number; rights: number;
};

/** Aggregate each source before joining. A single reversal, case or cancellation
 * counts only once even if the order has multiple production attempts. */
export async function protectionSummary(tx: Tx): Promise<ProtectionSummary> {
  const rows = await tx.$queryRaw<Activity[]>`
    WITH activity AS (
      SELECT member_id,
        count(*) FILTER (WHERE created_at >= now() - interval '1 hour') AS briefs,
        count(*) FILTER (WHERE cancelled_at >= now() - interval '7 days' AND status = 'CANCELLED') AS cancellations
      FROM billing_orders WHERE created_at >= now() - interval '1 hour' OR cancelled_at >= now() - interval '7 days'
      GROUP BY member_id
    ), reversals AS (
      SELECT member_id,
        count(*) FILTER (WHERE kind = 'REFUND') AS refunds,
        count(*) FILTER (WHERE kind = 'CHARGEBACK') AS chargebacks
      FROM billing_receipts WHERE created_at >= now() - interval '30 days' AND kind IN ('REFUND','CHARGEBACK')
      GROUP BY member_id
    ), outstanding AS (
      SELECT o.member_id, count(*) AS pending
      FROM order_spend s JOIN order_productions p ON p.id = s.production_id JOIN billing_orders o ON o.id = p.order_id
      WHERE s.spent_micros IS NULL AND (p.state IN ('CANCELLED','HELD') OR s.created_at < now() - interval '15 minutes')
      GROUP BY o.member_id
    ), requests AS (
      SELECT member_id, count(*) AS open_cases,
        count(*) FILTER (WHERE category = 'DISPUTE') AS disputes,
        count(*) FILTER (WHERE category = 'RIGHTS') AS rights
      FROM studio_cases WHERE resolved_at IS NULL AND category IN ('DISPUTE','REFUND','RIGHTS')
      GROUP BY member_id
    )
    SELECT m.id AS "memberId", m.email, m.orders_blocked AS blocked, coalesce(briefs,0)::int AS briefs,
      coalesce(cancellations,0)::int AS cancellations, coalesce(refunds,0)::int AS refunds,
      coalesce(chargebacks,0)::int AS chargebacks, coalesce(pending,0)::int AS pending,
      coalesce(open_cases,0)::int AS "openCases", coalesce(disputes,0)::int AS disputes, coalesce(rights,0)::int AS rights
    FROM studio_members m LEFT JOIN billing_profiles b ON b.member_id = m.id
      LEFT JOIN activity a ON a.member_id = m.id LEFT JOIN reversals r ON r.member_id = m.id
      LEFT JOIN outstanding o ON o.member_id = m.id LEFT JOIN requests q ON q.member_id = m.id
    WHERE m.role = 'CLIENT' AND b.closed_at IS NULL ORDER BY m.email`;
  const clients = rows.map(({ memberId, email, blocked, openCases, ...counts }): ProtectionAccount => {
    const signals: ProtectionAccount['signals'] = {};
    if (counts.rights) signals.RIGHTS = counts.rights;
    if (counts.disputes) signals.DISPUTES = counts.disputes;
    if (counts.chargebacks) signals.CHARGEBACKS = counts.chargebacks;
    if (counts.pending) signals.PENDING = counts.pending;
    if (counts.refunds >= 3) signals.REFUNDS = counts.refunds;
    if (counts.cancellations >= 3) signals.CANCELLATIONS = counts.cancellations;
    if (counts.briefs >= 5) signals.BRIEFS = counts.briefs;
    return { memberId, email, blocked, openCases, signals };
  });
  clients.sort((a, b) => b.openCases - a.openCases || Object.keys(b.signals).length - Object.keys(a.signals).length
    || Number(b.blocked) - Number(a.blocked));
  return {
    clients, attention: clients.filter(c => c.openCases || Object.keys(c.signals).length).length,
    openCases: clients.reduce((sum, c) => sum + c.openCases, 0), blocked: clients.filter(c => c.blocked).length,
  };
}
