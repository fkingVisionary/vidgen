import { estimateCost, microsToUsd, roundUsd, usdToMicros } from '@docengine/core';
import type { Database } from '@docengine/database';
import type { ProviderSet } from '@docengine/providers';

/**
 * What the episode stages may spend (design §11): every paid call of this
 * module is estimated before it is made, checked against a dollar ceiling,
 * and refused when it has no price. A call the ledger could not price would
 * be booked at $0, so no cap would ever see it: it is never made.
 *
 * The ledger (provider_calls) is the one record of what was spent: a
 * ceiling counts what the ledger holds, so it holds across the attempts of a
 * job and across the jobs of a project.
 */

/** The frame project's cap when a stage is not given one: the design's frame reserve (§11.1), no grants. */
export const DEFAULT_FRAME_CAP_USD = 6;

/** Tokens a picture costs a vision model: about one per 750 pixels (a 1568×1568 picture is about 3,300). */
export const PIXELS_PER_IMAGE_TOKEN = 750;
export const imageTokens = (width: number, height: number) => Math.ceil((width * height) / PIXELS_PER_IMAGE_TOKEN);

/**
 * An AI call's estimate in USD at the provider's own price list, or null when it has no price.
 *
 * With a model named, the rates are the ledger's own (`estimateCost`: the model's rate, else the provider-wide one), so
 * a call estimated here is a call the ledger can price. With none (the provider's default model, whose name is not
 * known here), the dearest listed rate of each unit. A MOCK provider's call costs nothing.
 */
export function aiCallEstimateUsd(info: ProviderSet['ai']['info'], model: string | undefined, tokens: { input: number; output: number }): number | null {
  if (info.mock) return 0;
  if (model !== undefined) {
    const priced = estimateCost(
      info.name,
      model,
      [
        { unit: 'INPUT_TOKENS', quantity: Math.max(1, Math.ceil(tokens.input)) },
        { unit: 'OUTPUT_TOKENS', quantity: Math.max(1, Math.ceil(tokens.output)) },
      ],
      info.rates,
    );
    return priced.unpriced.length ? null : roundUsd(priced.costUsd);
  }
  const dearest = (unit: 'INPUT_TOKENS' | 'OUTPUT_TOKENS') => info.rates.filter((r) => r.provider === info.name && r.unit === unit).sort((a, b) => b.usdPerUnit - a.usdPerUnit)[0];
  const input = dearest('INPUT_TOKENS');
  const output = dearest('OUTPUT_TOKENS');
  if (!input || !output) return null;
  return roundUsd(tokens.input * input.usdPerUnit + tokens.output * output.usdPerUnit);
}

/**
 * What the ledger holds for a project (the vendor's figure, else the estimate), in USD: all of it, or only the calls of
 * one of its jobs (every attempt of it).
 */
export async function ledgerSpendUsd(db: Database, where: { projectId: string; jobId?: string }): Promise<number> {
  const rows = where.jobId
    ? await db.$queryRaw<{ total: string | null }[]>`
        SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0))::text AS total FROM provider_calls
        WHERE project_id = ${where.projectId}::uuid AND job_id = ${where.jobId}::uuid`
    : await db.$queryRaw<{ total: string | null }[]>`
        SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0))::text AS total FROM provider_calls WHERE project_id = ${where.projectId}::uuid`;
  return rows[0]?.total ? microsToUsd(usdToMicros(Number(rows[0].total))) : 0;
}

/** Whether a call estimated at `usd` fits under `ceilingUsd` after `spentUsd`, at micro-dollar precision. A call without a price (null) never fits. */
export const fitsUnder = (spentUsd: number, usd: number | null, ceilingUsd: number): boolean => usd !== null && usdToMicros(spentUsd) + usdToMicros(Math.max(0, usd)) <= usdToMicros(ceilingUsd);

/** A dollar figure as a refusal names it. */
export const usd = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`;
