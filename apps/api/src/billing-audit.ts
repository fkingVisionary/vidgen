import type { Tx } from '@docengine/database';

const messages = {
  ORDER_STATE: 'Check the accepted quote, cancellation and approval record.',
  RESERVATION: 'The hold, settlement or release differs from the accepted quote.',
  RECEIPT: 'Check the amount, account and number of reservation receipts.',
  ALLOCATION: 'The credit allocations do not back this reservation.',
  SAMPLE_CREDIT: 'Check the discount against the original paid sample.',
  GRANT: 'The current preview or approved download has no matching master record.',
  FUNDING: 'Check original funding, allocated amounts and reversal receipts in Billing.',
  ACCOUNT_DEBT: 'A credit shortfall remains. Check outstanding balances in Billing.',
  ORPHAN: 'A credit reservation has no corresponding studio order.',
};
type Scan = {
  checkedAccounts: number;
  checkedOrders: number;
  issueCount: number;
  issues: { code: keyof typeof messages; orderId: string | null }[];
};

/**
 * Owner diagnostics only. A single statement sees the same committed snapshot
 * across orders, receipts and files even while other sessions approve orders.
 * Only real order UUIDs and fixed issue codes leave PostgreSQL. A reservation
 * key is arbitrary text, so never expose an unmatched key or cast it to UUID.
 */
export async function billingAudit(tx: Tx) {
  const [scan] = await tx.$queryRaw<Scan[]>`
    WITH allocations AS (
      SELECT a.order_id, sum(a.amount_cents) AS amount,
             bool_or(l.member_id <> r.member_id OR l.expires_at <= r.created_at) AS invalid
      FROM billing_allocations a JOIN billing_lots l ON a.lot_id = l.id
      JOIN billing_reservations r ON r.order_id = a.order_id GROUP BY a.order_id
    ), receipts AS (
      SELECT r.order_id, count(*) FILTER (WHERE b.kind = 'RESERVE') AS holds,
             count(*) FILTER (WHERE b.kind = 'RELEASE') AS releases,
             count(*) FILTER (WHERE b.kind = 'SETTLE') AS settlements,
             bool_or(b.member_id <> r.member_id OR b.amount_cents <> r.amount_cents OR b.lot_id IS NOT NULL
               OR b.kind NOT IN ('RESERVE','RELEASE','SETTLE')) AS invalid
      FROM billing_receipts b JOIN billing_reservations r ON r.order_id = b.order_id GROUP BY r.order_id
    ), orders AS (
      SELECT o.id, o.member_id, o.kind, o.status, o.accepted_at, o.cancelled_at, o.delivered_at,
             o.price_cents, o.credit_cents, o.sample_order_id, o.credited_sample_id, o.preview_version, o.approved_version,
             CASE WHEN o.accepted_at IS NOT NULL AND o.price_cents > o.credit_cents THEN
               CASE o.status WHEN 'DELIVERED' THEN 'SETTLED' WHEN 'CANCELLED' THEN 'RELEASED' ELSE 'RESERVED' END
             END AS expected
      FROM billing_orders o
    ), lot_usage AS (
      -- Released orders retain their audit trail but no longer consume credit.
      SELECT a.lot_id, sum(a.amount_cents) AS used FROM billing_allocations a
      JOIN billing_reservations r ON r.order_id = a.order_id
      WHERE r.status IN ('RESERVED','SETTLED') GROUP BY a.lot_id
    ), funding AS (
      SELECT l.id, l.member_id, l.expires_at, l.amount_cents,
             count(*) FILTER (WHERE b.kind IN ('TOP_UP','MONTHLY')) AS deposits,
             bool_or(b.member_id <> l.member_id OR b.order_id IS NOT NULL OR
               b.kind NOT IN ('TOP_UP','MONTHLY','REFUND','CHARGEBACK') OR
               (b.kind IN ('TOP_UP','MONTHLY') AND
                 (b.amount_cents <> l.amount_cents OR (b.kind = 'MONTHLY') <> (l.expires_at IS NOT NULL)))) AS invalid,
             coalesce(sum(b.amount_cents) FILTER (WHERE b.kind IN ('REFUND','CHARGEBACK')),0) AS reversed
      FROM billing_lots l LEFT JOIN billing_receipts b ON b.lot_id = l.id GROUP BY l.id
    ), lots AS (
      SELECT f.*, coalesce(u.used,0) AS used, f.amount_cents - coalesce(u.used,0) - f.reversed AS remaining
      FROM funding f LEFT JOIN lot_usage u ON u.lot_id = f.id
    ), issues(code, id) AS (
      SELECT 'ORDER_STATE', o.id FROM orders o JOIN studio_members m ON m.id = o.member_id
      WHERE m.role <> 'CLIENT' OR o.status NOT IN
        ('REQUESTED','QUOTED','RESERVED','IN_PROGRESS','REVISION_REQUESTED','IN_REVIEW','CANCELLED','DELIVERED')
        OR (o.status <> 'CANCELLED' AND (o.status IN ('REQUESTED','QUOTED')) <> (o.accepted_at IS NULL))
        OR (o.accepted_at IS NOT NULL AND (coalesce(o.price_cents,0) <= 0 OR o.credit_cents > o.price_cents))
        OR (o.status = 'CANCELLED') <> (o.cancelled_at IS NOT NULL)
        OR (o.status = 'DELIVERED') <> (o.delivered_at IS NOT NULL)
        OR (o.status = 'DELIVERED') <> (o.approved_version IS NOT NULL)
        OR (o.status = 'DELIVERED' AND o.approved_version IS DISTINCT FROM o.preview_version)
      UNION ALL
      SELECT 'RESERVATION', o.id FROM orders o LEFT JOIN billing_reservations r ON r.order_id = o.id::text
      WHERE r.status IS DISTINCT FROM o.expected OR r.member_id <> o.member_id
        OR r.amount_cents <> o.price_cents - o.credit_cents OR (r.status = 'RESERVED') <> (r.closed_at IS NULL)
      UNION ALL
      SELECT 'ORPHAN', NULL FROM billing_reservations r LEFT JOIN orders o ON o.id::text = r.order_id WHERE o.id IS NULL
      UNION ALL
      SELECT 'RECEIPT', o.id FROM orders o JOIN billing_reservations r ON r.order_id = o.id::text
      LEFT JOIN receipts b ON b.order_id = r.order_id
      WHERE b.invalid OR b.holds IS DISTINCT FROM 1 OR b.releases <> (r.status = 'RELEASED')::int
        OR b.settlements <> (r.status = 'SETTLED')::int
      UNION ALL
      SELECT 'ALLOCATION', o.id FROM orders o JOIN billing_reservations r ON r.order_id = o.id::text
      LEFT JOIN allocations a ON a.order_id = r.order_id
      WHERE a.invalid OR a.amount IS DISTINCT FROM r.amount_cents
      UNION ALL
      SELECT 'SAMPLE_CREDIT', o.id FROM orders o
      LEFT JOIN orders s ON s.id = o.credited_sample_id AND s.member_id = o.member_id
      LEFT JOIN billing_reservations r ON r.order_id = s.id::text
      WHERE CASE WHEN o.accepted_at IS NOT NULL AND o.status <> 'CANCELLED' AND o.credit_cents > 0 THEN
        o.kind <> 'EPISODE' OR o.sample_order_id IS DISTINCT FROM s.id OR s.id IS NULL OR s.kind <> 'SAMPLE'
        OR s.status <> 'DELIVERED' OR r.status IS DISTINCT FROM 'SETTLED'
        OR o.credit_cents <> least(o.price_cents, r.amount_cents)
      ELSE o.credited_sample_id IS NOT NULL END
      UNION ALL
      -- Account closure deliberately redacts the bundle. Only the current
      -- visible version needs a grant. Storage bytes are checked on download.
      SELECT 'GRANT', o.id FROM orders o LEFT JOIN billing_profiles p ON p.member_id = o.member_id
      LEFT JOIN billing_deliveries d ON d.order_id = o.id
        AND d.version = CASE WHEN o.status = 'DELIVERED' THEN o.approved_version ELSE o.preview_version END
      LEFT JOIN media_assets a ON a.id = d.asset_id
      WHERE o.status IN ('IN_REVIEW','DELIVERED') AND p.closed_at IS NULL AND (
        d.id IS NULL OR d.version < 1 OR a.id IS NULL OR a.mime_type <> 'video/mp4' OR d.size_bytes <= 0
        OR a.size_bytes IS DISTINCT FROM d.size_bytes OR a.checksum_sha256 IS DISTINCT FROM d.checksum
        OR d.snapshot #>> '{master,id}' IS DISTINCT FROM d.asset_id::text
        OR d.snapshot #>> '{master,key}' IS DISTINCT FROM a.storage_key
        OR d.snapshot #>> '{master,checksum}' IS DISTINCT FROM d.checksum
        OR d.snapshot #> '{master,size}' IS DISTINCT FROM to_jsonb(d.size_bytes)
        OR CASE WHEN jsonb_typeof(d.snapshot #> '{master,blocks}') = 'array'
             THEN jsonb_array_length(d.snapshot #> '{master,blocks}') <> ceil(d.size_bytes::numeric / 1048576)
             ELSE true END)
      UNION ALL
      SELECT 'FUNDING', NULL FROM lots WHERE deposits <> 1 OR invalid OR used > amount_cents OR reversed > amount_cents
      UNION ALL
      SELECT 'FUNDING', NULL FROM billing_receipts WHERE lot_id IS NULL AND order_id IS NULL
      UNION ALL
      -- Match billing-ledger.ts. Negative lots survive expiry. Only permanent
      -- unused credit offsets a reversal, even when monthly credit is available.
      SELECT 'ACCOUNT_DEBT', NULL FROM lots GROUP BY member_id
      HAVING sum(CASE WHEN expires_at IS NULL OR remaining < 0 THEN remaining ELSE 0 END) < 0
    )
    SELECT (SELECT count(*)::int FROM studio_members WHERE role = 'CLIENT') AS "checkedAccounts",
           (SELECT count(*)::int FROM orders) AS "checkedOrders",
           (SELECT count(*)::int FROM issues) AS "issueCount",
           coalesce((SELECT jsonb_agg(jsonb_build_object('code', code, 'orderId', id) ORDER BY id, code)
                     FROM (SELECT code, id FROM issues ORDER BY id, code LIMIT 20) sample), '[]') AS issues`;
  if (!scan) throw new Error('Billing audit unavailable.');
  return { ...scan, issues: scan.issues.map(issue => ({ ...issue, message: messages[issue.code] })) };
}
