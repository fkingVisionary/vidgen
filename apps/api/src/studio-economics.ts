import { maxEconomicBytes, parseEconomicLedger, type EconomicCharge, type EconomicLedger, type EconomicOrder } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { AppContainer } from './container.ts';
import { commandBinding } from './studio-command.ts';

type Evidence = Pick<EconomicOrder, 'id' | 'account' | 'priceCents' | 'targetSeconds' | 'creditCents' | 'operatorCents'
  | 'revisions' | 'productionMinutes' | 'verified'> & {
    kind: string; status: string; duration: string | null; started: boolean; reversed: boolean;
  };

// One fact per order. Only the approved master counts towards finished minutes.
// Sum production intervals before rounding, excluding time waiting for the buyer
// between versions. A gap in version history invalidates the entire timing.
async function evidence(tx: Tx) {
  return tx.$queryRaw<Evidence[]>`
    WITH timings AS (
      SELECT p.order_id, p.version,
        min(e.created_at) FILTER (WHERE e.action = 'PRODUCTION_STARTED') AS started,
        max(e.created_at) FILTER (WHERE e.action = 'QA_PASSED') AS finished
      FROM order_productions p LEFT JOIN billing_order_events e
        ON e.order_id = p.order_id AND e.details->>'version' = p.version::text
        AND e.action IN ('PRODUCTION_STARTED','QA_PASSED')
      GROUP BY p.order_id, p.version
    ), work AS (
      SELECT order_id, count(*) AS versions, min(version) AS first_version, max(version) AS last_version,
        count(*) FILTER (WHERE finished > started AND finished <= current_timestamp) AS timed,
        ceil(sum(extract(epoch FROM finished - started)) / 60)::float8 AS minutes
      FROM timings GROUP BY order_id
    ), settlements AS (
      SELECT order_id, count(*) AS n, min(amount_cents) AS amount, min(member_id::text) AS buyer
      FROM billing_receipts WHERE kind = 'SETTLE' GROUP BY order_id
    ), funding AS (
      SELECT a.order_id, sum(a.amount_cents) AS amount,
        bool_and(l.member_id = r.member_id AND a.amount_cents > 0 AND a.amount_cents <= l.amount_cents) AS matches,
        bool_or(EXISTS (SELECT 1 FROM billing_receipts x
          WHERE x.lot_id = a.lot_id AND x.kind IN ('REFUND', 'CHARGEBACK'))) AS reversed
      FROM billing_allocations a JOIN billing_lots l ON l.id = a.lot_id
        JOIN billing_reservations r ON a.order_id = r.order_id
      GROUP BY a.order_id
    )
    SELECT o.id, o.member_id AS account, o.kind, o.status, o.price_cents AS "priceCents",
      o.target_seconds AS "targetSeconds", o.credit_cents AS "creditCents", o.operator_cost_cents AS "operatorCents",
      o.started_at IS NOT NULL AS started, o.revisions_used AS revisions,
      CASE WHEN o.status = 'DELIVERED' AND o.approved_version = o.revisions_used + 1
           AND jsonb_typeof(d.snapshot->'durationMs') = 'number'
        THEN d.snapshot->>'durationMs' END AS duration,
      CASE WHEN o.status = 'DELIVERED' AND w.versions = w.timed AND w.first_version = 1
           AND w.versions = w.last_version AND w.last_version = o.revisions_used + 1
        THEN w.minutes END AS "productionMinutes",
      coalesce(f.reversed,false) AS reversed,
      coalesce(o.status = 'DELIVERED' AND o.delivered_at IS NOT NULL AND (
        (o.price_cents = o.credit_cents AND r.order_id IS NULL AND s.n IS NULL) OR
        (r.status = 'SETTLED' AND r.member_id = o.member_id AND r.amount_cents = o.price_cents - o.credit_cents
          AND s.n = 1 AND s.buyer = o.member_id::text AND s.amount = r.amount_cents
          AND f.matches AND f.amount = r.amount_cents)
      ), false) AS verified
    FROM billing_orders o
      LEFT JOIN billing_deliveries d ON d.order_id = o.id AND d.version = o.approved_version
      LEFT JOIN work w ON w.order_id = o.id
      LEFT JOIN billing_reservations r ON r.order_id = o.id::text
      LEFT JOIN settlements s ON s.order_id = o.id::text
      LEFT JOIN funding f ON f.order_id = o.id::text
    WHERE o.accepted_at IS NOT NULL OR o.status IN ('DELIVERED','CANCELLED') OR w.order_id IS NOT NULL
       OR o.operator_cost_cents > 0
    ORDER BY o.created_at DESC, o.id LIMIT 2001`;
}

// Deliberately omit free text, operation keys, vendor references, asset locations,
// prompts, staff notes and processor IDs. Only recognise known service/stage tags.
// A stage can legitimately have many calls. Only explicit redos count as repeats.
async function charges(tx: Tx) {
  return tx.$queryRaw<(EconomicCharge & { orderId: string })[]>`
    SELECT s.id, p.order_id AS "orderId", p.version,
      CASE WHEN s.service IN ('local','anthropic','elevenlabs','tavily','runware') THEN s.service ELSE 'other' END AS provider,
      CASE WHEN s.stage IN ('research','writing','voice','artwork','review') THEN s.stage ELSE 'other' END AS stage,
      s.spent_micros::float8 AS "spentMicros", s.maximum_micros::float8 AS "maximumMicros",
      CASE WHEN s.spent_micros IS NULL THEN 'pending'
        WHEN p.mode = 'rehearsal' OR s.basis = 'SIMULATED' THEN 'rehearsal'
        WHEN s.basis = 'VENDOR' THEN 'vendor' WHEN s.basis = 'METERED' THEN 'metered'
        ELSE 'estimate' END AS basis,
      CASE WHEN s.operation_key LIKE 'sample:%:recovery:%' OR s.operation_key LIKE 'sample:qa:repair:%'
          OR s.operation_key ~ '^sample:image:[3-5]:' THEN true
        WHEN s.operation_key = 'rehearsal' OR s.operation_key ~ '^sample:(plan|qa|voice:[0-2]|image:[0-2]):1$' THEN false
        ELSE NULL END AS repeated
    FROM order_spend s JOIN order_productions p ON p.id = s.production_id
    ORDER BY s.created_at, s.id LIMIT 50001`;
}

function seconds(duration: string | null) {
  if (duration === null || !/^\d{1,8}$/.test(duration)) return null;
  const ms = Number(duration);
  return ms >= 1000 && ms <= 86_400_000 ? Math.round(ms / 1000) : null;
}

/** Read only the bound customer ledger. A large history must never look like a
 * complete, inexpensive subset. Test billing remains labelled even when a native
 * order really incurred generation costs. Never read the personal workspace. */
export async function studioEconomicLedger({ db, env }: Pick<AppContainer, 'db' | 'env'>): Promise<EconomicLedger> {
  return db.$transaction(async tx => {
    await commandBinding(tx, env);
    const source = env.STUDIO_BILLING;
    if (source === 'off') throw new ConflictError('Billing is disabled.');
    const rows = await evidence(tx);
    const costs = await charges(tx);
    if (rows.length > 2000 || costs.length > 50000) {
      throw new ConflictError('This ledger exceeds the report limit. Analyse smaller labelled cohorts offline.');
    }
    const groups = new Map<string, EconomicCharge[]>();
    for (const { orderId, ...charge } of costs) {
      const group = groups.get(orderId) ?? [];
      group.push(charge);
      groups.set(orderId, group);
    }
    const orders: EconomicOrder[] = rows.map(o => {
      const expenses = groups.get(o.id) ?? [];
      const delivered = o.status === 'DELIVERED';
      return {
        id: o.id, account: o.account, kind: o.kind === 'EPISODE' ? 'episode' : 'sample',
        status: delivered ? 'delivered' : o.status === 'CANCELLED' ? 'cancelled' : 'open',
        targetSeconds: o.targetSeconds, finishedSeconds: seconds(o.duration), productionMinutes: o.productionMinutes,
        priceCents: o.priceCents, creditCents: o.creditCents, verified: o.verified,
        // Reversals are at wallet lot level. Never assign a shared refund to
        // several orders, or report an unknown processing fee as measured zero.
        refundCents: o.reversed || (delivered && !o.verified) ? null : 0,
        feeCents: null, operatorCents: o.operatorCents,
        overheadCents: o.started || expenses.length || delivered ? env.STUDIO_OVERHEAD_CENTS : 0,
        revisions: o.revisions, charges: expenses,
      };
    });
    const result: EconomicLedger = { schema: 'studio.economics.v1', source, currency: 'USD', complete: true, orders };
    if (Buffer.byteLength(JSON.stringify(result)) > maxEconomicBytes) throw new ConflictError('The ledger is too large for a single report.');
    try {
      return parseEconomicLedger(result);
    } catch {
      throw new ConflictError('The studio has inconsistent or out-of-range records. Reconcile the ledger before estimating prices.');
    }
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 });
}
