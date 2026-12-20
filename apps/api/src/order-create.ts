import { createHash } from 'node:crypto';
import type { OrderForecast } from '@docengine/core';
import { Prisma, type BillingOrder as OrderRow, type Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import { z } from 'zod';
import { lockMember } from './billing-ledger.ts';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';
import { productionCap } from './order-budget.ts';
import { Creative } from './order-creative.ts';
import { assertAffordable, forecast } from './order-forecast.ts';
import { requireIntake } from './order-health.ts';
import { requireUnblocked } from './order-protection.ts';
import { autoMode } from './order-state.ts';

const DAY = 86_400_000;
const MAX_CENTS = 9_999_999;
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !value.includes('\0'));
const requestKey = z.uuid().toLowerCase().optional();
const CustomOrder = z.strictObject({
  requestId: requestKey,
  creative: Creative.optional(),
  kind: z.enum(['SAMPLE', 'EPISODE']), brief: text(5_000), style: text(500), targetSeconds: z.int().min(1).max(7_200),
}).refine(x => x.kind !== 'SAMPLE' || x.targetSeconds === 30, { path: ['targetSeconds'], message: 'Samples are 30 seconds.' });
const NewOrder = z.union([CustomOrder, z.strictObject({
  requestId: requestKey,
  creative: Creative.optional(),
  kind: z.enum(['SAMPLE', 'EPISODE']), brief: text(5_000), standard: z.literal(true),
})]).refine(o => o.kind !== 'SAMPLE' || (o.creative?.script.length ?? 0) <= 700, 'Keep the sample script within 700 characters.');
export const member = { member: { select: { email: true } } } as const;
export type Stored = OrderRow & { member: { email: string } };
export type User = { id: string; role: 'CLIENT' | 'OWNER' };

export function isBoardSandbox(env: Env) {
  return env.STUDIO_AUTH === 'accounts' && env.STUDIO_KIND === 'customer' &&
    env.STUDIO_FULFILLMENT === 'rehearsal' && env.STUDIO_BILLING === 'sandbox';
}

export function hasBoard(order: Pick<OrderRow, 'creative'>) {
  const value = order.creative;
  return !!value && typeof value === 'object' && 'board' in value;
}

type QuoteTerms = Pick<OrderRow, 'creative' | 'fulfillmentMode' | 'priceCents' | 'creditCents' | 'operatorCostCents'>;

/** Storyboards must fit the entire rehearsal even on a private fixed-price storefront.
 * A proposal may wait for review without a quote, hold or production job. */
export function assertQuoteLimits(env: Env, order: QuoteTerms, estimate: OrderForecast) {
  assertAffordable(env, order, estimate);
  if (!hasBoard(order)) return;
  const callCap = Math.min(env.STUDIO_CALL_CAP_CENTS, env.STUDIO_BURST_CAP_CENTS || Infinity);
  const totalCap = Math.min(productionCap(env, order), env.STUDIO_MONTHLY_CAP_CENTS);
  if (!isBoardSandbox(env) || order.fulfillmentMode !== 'rehearsal' || estimate.source !== 'simulation' ||
    estimate.generationCents > callCap || estimate.generationCents + estimate.bufferCents > totalCap) {
    throw new ConflictError('This storyboard exceeds the rehearsal limits. Submit a shorter version or ask the studio to review the quote.');
  }
}

export async function checkProfile(tx: Tx, memberId: string) {
  const profile = await tx.billingProfile.findUnique({ where: { memberId } });
  if (profile?.deletionRequestedAt || profile?.closingAt || profile?.closedAt) throw new ConflictError('Your account is closing. No new work or charges can be authorised.');
}

/** Read the current time after waiting on locks, even across hosts with different clocks. */
export async function now(tx: Tx) {
  const [row] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
  if (!row) throw new Error('Missing database time');
  return row.at;
}

/** Under the ledger's member lock. A quote can show a discount, but only explicit acceptance consumes it.
 * Recheck on acceptance, including when a newly delivered sample now qualifies. Never silently change a total. */
export async function sampleCredit(tx: Tx, o: Pick<Stored, 'kind' | 'memberId'>, priceCents: number) {
  const none = { sampleOrderId: null, creditCents: 0 };
  if (o.kind !== 'EPISODE') return none;
  const prior = await tx.billingOrder.findFirst({
    where: { memberId: o.memberId, kind: 'EPISODE', acceptedAt: { not: null }, status: { not: 'CANCELLED' } }, select: { id: true },
  });
  if (prior) return none;
  const [sample] = await tx.$queryRaw<{ id: string; amount: number }[]>`
    SELECT s.id, r.amount_cents AS amount FROM billing_orders s
    JOIN billing_reservations r ON r.order_id = s.id::text AND r.member_id = s.member_id
    WHERE s.member_id = ${o.memberId}::uuid AND s.kind = 'SAMPLE' AND s.status = 'DELIVERED' AND r.status = 'SETTLED'
    ORDER BY r.amount_cents DESC, s.delivered_at DESC, s.id LIMIT 1`;
  return sample ? { sampleOrderId: sample.id, creditCents: Math.min(priceCents, sample.amount) } : none;
}

/** Order snapshots and their history commit atomically with the reservation and immutable delivery proof. */
export async function change(tx: Tx, o: Stored, user: User, action: string, data: Prisma.BillingOrderUpdateInput, details: Prisma.InputJsonObject = {}) {
  return tx.billingOrder.update({
    where: { id: o.id }, data: { ...data, events: { create: { actorId: user.id, action, details } } }, include: member,
  });
}

// Compute the same gross amount before any eligible buyer-specific credit.
// This function is shared by the planner and the actual order submission.
export async function standardEpisode(tx: Tx, env: Env, offer: NonNullable<Env['STUDIO_STANDARD_OFFER']>, credit: number) {
  const format = { style: offer.style, operatorCostCents: 0 };
  const adaptive = env.STUDIO_PRICING === 'adaptive';
  const allowance = adaptive
    ? (await forecast(tx, env, { ...format, kind: 'SAMPLE', targetSeconds: 30 }, offer.sampleCents, 0)).suggestedCents
    : env.STUDIO_STOREFRONT !== 'closed' ? Math.max(credit, offer.sampleCents) : credit;
  if (allowance === null) throw new ConflictError('This format requires a custom quote.');
  return forecast(tx, env, { ...format, kind: 'EPISODE', targetSeconds: offer.episodeMinutes * 60 }, offer.episodeCents, allowance);
}

export async function episodePrice(tx: Tx, env: Env) {
  const offer = env.STUDIO_STANDARD_OFFER;
  if (!offer) return null;
  try {
    const estimate = await standardEpisode(tx, env, offer, 0);
    const priceCents = env.STUDIO_PRICING === 'adaptive' ? estimate.suggestedCents : offer.episodeCents;
    if (!priceCents) return null;
    const terms = { priceCents, operatorCostCents: 0, creditCents: 0, fulfillmentMode: autoMode(env, 'EPISODE', true) };
    assertAffordable(env, terms, estimate);
    if (terms.fulfillmentMode === 'rehearsal' && estimate.generationCents > Math.min(
      env.STUDIO_CALL_CAP_CENTS, env.STUDIO_MONTHLY_CAP_CENTS, productionCap(env, terms),
      env.STUDIO_BURST_CAP_CENTS || Infinity,
    )) return null;
    return priceCents;
  } catch (err) {
    if (!(err instanceof ConflictError)) throw err;
    return null;
  }
}

export async function catalogueOffer(tx: Tx, env: Env) {
  const offer = env.STUDIO_STANDARD_OFFER;
  if (!offer || env.STUDIO_STOREFRONT === 'closed') return offer;
  const episodeCents = await episodePrice(tx, env);
  const sample = await forecast(tx, env, { kind: 'SAMPLE', targetSeconds: 30, style: offer.style, operatorCostCents: 0 }, offer.sampleCents, 0);
  const sampleCents = env.STUDIO_PRICING === 'adaptive' ? sample.suggestedCents : offer.sampleCents;
  if (!episodeCents || !sampleCents) return;
  try {
    assertAffordable(env, { priceCents: sampleCents, creditCents: 0, operatorCostCents: 0, fulfillmentMode: 'rehearsal' }, sample);
  } catch (err) {
    if (err instanceof ConflictError) return;
    throw err;
  }
  return { ...offer, episodeCents, sampleCents };
}

/** Both immediate submissions and scheduled quote preparation use this path.
 * No reservation, provider request or production job is created here. */
export async function createBrief(tx: Tx, c: AppContainer, user: User, body: unknown) {
  const { requestId, ...input } = NewOrder.parse(body);
  const board = input.creative?.board;
  if (board) {
    if (!requestId || user.role !== 'CLIENT' || !isBoardSandbox(c.env)) {
      throw new ConflictError('Storyboards require a customer account in the rehearsal sandbox.');
    }
    if (board.episode) {
      if (input.kind !== 'EPISODE' || ('style' in input && (input.style !== 'Storyboard episode' ||
        input.targetSeconds !== board.episode.minutes * 60))) {
        throw new ConflictError('The episode request must match the storyboard runtime. Review the episode and try again.');
      }
    } else if (input.kind !== 'SAMPLE' || !('standard' in input)) {
      throw new ConflictError('A storyboard without an episode plan requires a standard 30-second sample.');
    }
  }
  // Hash the validated, normalised schema fields, independent of JSON key order.
  const requestDigest = requestId ? createHash('sha256').update(JSON.stringify(input)).digest('hex') : null;
  await lockMember(tx, user.id);
  await checkProfile(tx, user.id);
  if (requestId) {
    const existing = await tx.billingOrder.findUnique({
      where: { memberId_requestId: { memberId: user.id, requestId } }, include: member,
    });
    if (existing) {
      if (requestDigest !== existing.requestDigest) throw new ConflictError('This submission belongs to a different brief. Review your existing projects.');
      return existing;
    }
  }
  await requireUnblocked(tx, user.id);
  await requireIntake(tx, c);
  const current = await now(tx);
  const recent = await tx.billingOrder.count({ where: { memberId: user.id, createdAt: { gte: new Date(+current - DAY) } } });
  // An expired quote remains available for re-quoting, but cannot be accepted or block a new brief.
  const open = await tx.billingOrder.count({
    where: {
      memberId: user.id,
      OR: [
        { status: { notIn: ['DELIVERED', 'CANCELLED', 'QUOTED'] } },
        { status: 'QUOTED', expiresAt: { gt: current } },
      ],
    },
  });
  if (recent >= 20 || open >= 20) throw new DomainError('You can have 20 open requests and submit up to 20 briefs per day.', 429, 'RATE_LIMITED');
  // Exact retries return the original snapshot above, even if the catalogue changed.
  // A new request must use the right quote path for its chosen runtime.
  const currentOffer = c.env.STUDIO_STANDARD_OFFER;
  if (board?.episode && ('standard' in input) !== (board.episode.minutes === currentOffer?.episodeMinutes)) {
    throw new ConflictError('The standard episode length changed. Refresh the offer and review the runtime before submitting.');
  }
  const offer = 'standard' in input ? currentOffer : undefined;
  if ('standard' in input && !offer) throw new ConflictError('This studio format is unavailable. Request a custom quote.');
  const { kind, brief, creative } = input;
  const format = 'style' in input ? input : {
    kind, brief, creative, style: offer!.style, targetSeconds: kind === 'SAMPLE' ? 30 : offer!.episodeMinutes * 60,
  };
  const order = await tx.billingOrder.create({
    data: { ...format, requestId, requestDigest, memberId: user.id, fulfillmentMode: board ? 'rehearsal' : null,
      events: { create: { actorId: user.id, action: 'REQUESTED' } } }, include: member,
  });
  const base = offer ? (kind === 'SAMPLE' ? offer.sampleCents : offer.episodeCents) : 0;
  // Standard episodes carry the same sample allowance for EVERY buyer.
  // Derive it independently of eligibility, so applying a buyer's discount
  // cannot itself raise their gross quote. Existing and custom sample
  // credits above the allowance still get the same affordability check.
  const adaptive = c.env.STUDIO_PRICING === 'adaptive';
  const eligible = await sampleCredit(tx, order, MAX_CENTS);
  const estimate = offer && kind === 'EPISODE' ? await standardEpisode(tx, c.env, offer, eligible.creditCents)
    : await forecast(tx, c.env, order, base, eligible.creditCents);
  if (!offer) return tx.billingOrder.update({ where: { id: order.id }, data: { forecast: estimate }, include: member });
  const priceCents = adaptive ? estimate.suggestedCents : base;
  if (priceCents === null) throw new ConflictError('This format requires a custom quote.');
  const credit = { ...eligible, creditCents: Math.min(priceCents, eligible.creditCents) };
  const fulfillmentMode = autoMode(c.env, kind, !!creative);
  assertQuoteLimits(c.env, { ...order, ...credit, priceCents, fulfillmentMode }, estimate);
  const terms = { priceCents, ...credit, revisionLimit: offer.revisionLimit, deliveryDays: offer.deliveryDays, quoteVersion: 1 };
  const expiresAt = new Date(+current + 7 * DAY);
  return change(tx, order, user, 'QUOTED', { ...terms, expiresAt, status: 'QUOTED', fulfillmentMode, forecast: estimate },
    { ...terms, standard: true, expiresAt: expiresAt.toISOString() });
}
