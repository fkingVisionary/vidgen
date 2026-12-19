import type { OrderForecast } from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { Env } from './env.ts';
import { productionCap } from './order-budget.ts';

const MAX_QUOTE_CENTS = 9_999_999;
const stages = ['research', 'writing', 'voice', 'artwork', 'review', 'other'] as const;
type Stage = typeof stages[number];
type Brief = Pick<BillingOrder, 'kind' | 'targetSeconds' | 'style' | 'operatorCostCents'>;
type Observation = { seconds: number; total: bigint } & Record<Exclude<Stage, 'other'>, bigint>;

/**
 * Bound the set before joining individual charges. Each sale gets one vote,
 * including all its revisions. An unresolved receipt invalidates the whole
 * observation. No customer details or brief text leave the database.
 */
async function comparable(tx: Tx, order: Brief): Promise<Observation[]> {
  return tx.$queryRaw<Observation[]>`
    WITH recent AS (
      SELECT id, target_seconds FROM billing_orders
      WHERE status = 'DELIVERED' AND fulfillment_mode = 'native' AND delivered_at IS NOT NULL
        AND kind = ${order.kind} AND style = ${order.style}
        AND target_seconds BETWEEN ${Math.ceil(order.targetSeconds / 2)} AND ${order.targetSeconds * 2}
      ORDER BY delivered_at DESC, id DESC LIMIT 30
    )
    SELECT r.target_seconds AS seconds, sum(s.spent_micros)::bigint AS total,
      coalesce(sum(s.spent_micros) FILTER (WHERE s.stage = 'research'), 0)::bigint AS research,
      coalesce(sum(s.spent_micros) FILTER (WHERE s.stage = 'writing'), 0)::bigint AS writing,
      coalesce(sum(s.spent_micros) FILTER (WHERE s.stage = 'voice'), 0)::bigint AS voice,
      coalesce(sum(s.spent_micros) FILTER (WHERE s.stage = 'artwork'), 0)::bigint AS artwork,
      coalesce(sum(s.spent_micros) FILTER (WHERE s.stage = 'review'), 0)::bigint AS review
    FROM recent r JOIN order_productions p ON p.order_id = r.id JOIN order_spend s ON s.production_id = p.id
    GROUP BY r.id, r.target_seconds
    HAVING sum(s.spent_micros) > 0
      AND bool_and(p.mode = 'native' AND s.spent_micros IS NOT NULL AND s.basis IS DISTINCT FROM 'SIMULATED')`;
}

/** Nearest-rank 75th percentile of cost per second, rounded up once to whole cents at the new duration. */
function learnedCost(rows: Observation[], seconds: number) {
  if (!rows.length) return 0;
  const sorted = [...rows].sort((a, b) => {
    const diff = a.total * BigInt(b.seconds) - b.total * BigInt(a.seconds);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });
  const row = sorted[Math.ceil(rows.length * 0.75) - 1]!;
  const divisor = BigInt(row.seconds) * 10_000n;
  const amount = Number((row.total * BigInt(seconds) + divisor - 1n) / divisor);
  if (!Number.isSafeInteger(amount)) throw new ConflictError('The production cost history needs studio review.');
  return amount;
}

/** Share by historical spend. Largest remainders conserve cents even on tiny quotes. */
function split(rows: Observation[], amount: number): Record<Stage, number> {
  const result = { research: 0, writing: 0, voice: 0, artwork: 0, review: 0, other: amount };
  if (!rows.length || !amount) return result;
  const total = rows.reduce((sum, row) => sum + row.total, 0n);
  let unclassified = total;
  let remaining = amount;
  const shares = stages.map(stage => {
    const weight = stage === 'other' ? unclassified : rows.reduce((sum, row) => sum + row[stage], 0n);
    unclassified -= weight;
    const exact = weight * BigInt(amount);
    result[stage] = Number(exact / total);
    remaining -= result[stage];
    return { stage, remainder: exact % total };
  });
  shares.sort((a, b) => a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : 0);
  for (const { stage } of shares.slice(0, remaining)) result[stage]++;
  return result;
}

export async function forecast(tx: Tx, env: Env, order: Brief, baseCents: number, creditCents: number): Promise<OrderForecast> {
  const simulation = env.STUDIO_FULFILLMENT === 'rehearsal';
  const rows = simulation ? [] : await comparable(tx, order);
  const rate = simulation ? env.STUDIO_REHEARSAL_CENTS_PER_MINUTE : env.STUDIO_COST_PER_MINUTE_CENTS;
  const configured = Math.ceil(order.targetSeconds * rate / 60);
  const history = learnedCost(rows, order.targetSeconds);
  const generationCents = Math.max(configured, history);
  const overheadCents = env.STUDIO_OVERHEAD_CENTS + order.operatorCostCents;
  const bufferCents = Math.ceil(generationCents * env.STUDIO_REVISION_BUFFER_PERCENT / 100);
  // A cheap local test render is not evidence of a viable list price. Keep
  // provider caps based on the real rehearsal, and apply the commercial
  // estimate only to the minimum price the customer sees.
  const pricingBasis = env.STUDIO_STOREFRONT === 'open' || env.STUDIO_STOREFRONT === 'beta'
    ? Math.max(generationCents, Math.ceil(order.targetSeconds * env.STUDIO_COST_PER_MINUTE_CENTS / 60))
    : generationCents;
  const cost = pricingBasis + Math.ceil(pricingBasis * env.STUDIO_REVISION_BUFFER_PERCENT / 100) + overheadCents;
  const share = 100 - env.STUDIO_MIN_MARGIN_PERCENT;
  // Round up before adding the sample credit. The margin applies to net revenue.
  const required = cost === 0 ? 0 : share > 0 ? Math.ceil(cost * 100 / share) : Infinity;
  const gross = Math.max(1, baseCents, creditCents + required);
  return {
    pricing: env.STUDIO_PRICING,
    source: simulation ? 'simulation' : history > configured ? 'history' : 'configured',
    observations: rows.length, generationCents, overheadCents, bufferCents,
    suggestedCents: gross <= MAX_QUOTE_CENTS ? gross : null,
    stages: split(rows, generationCents),
  };
}

type PriceTerms = Pick<BillingOrder, 'priceCents' | 'creditCents' | 'operatorCostCents' | 'fulfillmentMode'>;

export function assertAffordable<T extends PriceTerms>(env: Env, order: T, estimate: OrderForecast): void {
  if (env.STUDIO_PRICING !== 'adaptive' && !['open','beta'].includes(env.STUDIO_STOREFRONT)) return;
  const price = order.priceCents;
  if (estimate.suggestedCents === null) {
    throw new ConflictError('This production cannot meet the studio margin within the quote limit. Ask for a shorter format or a custom quote.');
  }
  const generation = estimate.generationCents + estimate.bufferCents;
  const overhead = env.STUDIO_OVERHEAD_CENTS + order.operatorCostCents;
  if (!price || price < estimate.suggestedCents ||
      Math.floor((price - order.creditCents) * (100 - env.STUDIO_MIN_MARGIN_PERCENT) / 100) < generation + overhead) {
    throw new ConflictError('The total after credit no longer covers production, revisions and the studio margin. Request an updated quote.');
  }
  if (!order.fulfillmentMode) return;
  if (order.fulfillmentMode !== env.STUDIO_FULFILLMENT) {
    throw new ConflictError('Production settings changed. Request an updated quote.');
  }
  if (generation > productionCap(env, order) || generation > env.STUDIO_MONTHLY_CAP_CENTS) {
    throw new ConflictError('Production and revisions exceed the studio spending limits. Ask for a shorter format or a custom quote.');
  }
  // Rehearsal dispatches a single operation. Native operations are priced individually at authorization.
  if (order.fulfillmentMode === 'rehearsal' && estimate.generationCents > env.STUDIO_CALL_CAP_CENTS) {
    throw new ConflictError('This rehearsal exceeds the studio per-call limit. Ask for a shorter format or a custom quote.');
  }
}
