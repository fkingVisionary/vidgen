import { boardEpisodeSchema, type StudioEstimate } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import {
  assertQuoteLimits, catalogueOffer, checkProfile, isBoardSandbox, sampleCredit, standardEpisode,
} from './order-create.ts';
import { forecast } from './order-forecast.ts';
import { requireIntake } from './order-health.ts';
import { requireUnblocked } from './order-protection.ts';

// Apply the real board's part counts, minimum lengths and total-time checks
// without accepting narration, titles, notes, prices, buyer IDs or discounts.
const schedule = z.strictObject({
  minutes: boardEpisodeSchema.shape.minutes,
  structure: boardEpisodeSchema.shape.structure,
  parts: z.array(z.int()).min(1).max(10),
}).transform(({ parts, ...plan }) => ({
  ...plan, parts: parts.map(seconds => ({ seconds, title: '', synopsis: '' })),
})).pipe(boardEpisodeSchema);

const quoteCeiling = 9_999_999;

/** Read-only snapshot. A submission still has to pass createBrief and every
 * acceptance check, including current credit, capacity and schedule. */
export async function estimateStudioEpisode(tx: Tx, c: AppContainer, memberId: string, input: unknown): Promise<StudioEstimate> {
  const { env } = c;
  if (!isBoardSandbox(env)) throw new ConflictError('Episode estimates require the private rehearsal studio.');
  const episode = schedule.parse(input);
  const { minutes } = episode;
  await checkProfile(tx, memberId);
  await requireUnblocked(tx, memberId);
  await requireIntake(tx, c);
  const binding = await tx.studioBinding.findUniqueOrThrow({
    where: { slot: 1 }, select: { fulfillmentMode: true, productionPaused: true, safetyStopId: true },
  });
  const paused: StudioEstimate = { minutes, status: 'paused', maxMinutes: null, standard: null };
  const offer = env.STUDIO_STANDARD_OFFER;
  if (binding.fulfillmentMode !== 'rehearsal' || binding.productionPaused || binding.safetyStopId || !offer ||
      !env.STUDIO_REHEARSAL_CENTS_PER_MINUTE || !env.STUDIO_CALL_CAP_CENTS ||
      !env.STUDIO_ORDER_CAP_CENTS || !env.STUDIO_MONTHLY_CAP_CENTS) return paused;

  const { creditCents } = await sampleCredit(tx, { kind: 'EPISODE', memberId }, quoteCeiling);
  const terms = { creative: { board: { episode } }, fulfillmentMode: 'rehearsal', operatorCostCents: 0, creditCents };
  // The rehearsal forecast is deterministic, monotone in whole minutes and
  // never queries production history. Probe the real quote checks at the
  // maximum legal quote to find a duration ceiling without disclosing cost.
  let lo = 0, hi = 120;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const estimate = await forecast(tx, env, {
      kind: 'EPISODE', targetSeconds: mid * 60, style: 'Storyboard episode', operatorCostCents: 0,
    }, 0, creditCents);
    try {
      assertQuoteLimits(env, { ...terms, priceCents: quoteCeiling }, estimate);
      lo = mid;
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      hi = mid - 1;
    }
  }
  const maxMinutes = lo || null;
  let standard: StudioEstimate['standard'] = null;
  if (offer.episodeMinutes <= lo && await catalogueOffer(tx, env)) {
    try {
      const estimate = await standardEpisode(tx, env, offer, creditCents);
      const priceCents = env.STUDIO_PRICING === 'adaptive' ? estimate.suggestedCents : offer.episodeCents;
      if (priceCents !== null) {
        const applied = Math.min(priceCents, creditCents);
        assertQuoteLimits(env, { ...terms, priceCents, creditCents: applied }, estimate);
        standard = {
          minutes: offer.episodeMinutes, priceCents, creditCents: applied, totalCents: priceCents - applied,
          revisionLimit: offer.revisionLimit, deliveryDays: offer.deliveryDays,
        };
      }
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
    }
  }
  if (minutes > lo) return { minutes, status: 'over_limit', maxMinutes, standard };
  if (minutes !== offer.episodeMinutes) return { minutes, status: 'custom', maxMinutes, standard };
  return standard ? { minutes, status: 'standard', maxMinutes, standard } : paused;
}
