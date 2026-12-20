import { createHash, randomUUID } from 'node:crypto';
import type { RenewalBlock, StudioPlansAction, StudioPlansView } from '@docengine/core';
import type { StudioPlan, Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { creditPayment, ledgerBalance, ledgerMonthlyAvailable, lockMember } from './billing-ledger.ts';
import type { AppContainer, Connectivity } from './container.ts';
import type { Env } from './env.ts';
import { productionCap } from './order-budget.ts';
import { capacitySnapshot } from './order-capacity.ts';
import { member, now, sampleCredit } from './order-create.ts';
import { assertAffordable, forecast } from './order-forecast.ts';
import { requireSchedule } from './order-schedule.ts';
import { requireSeriesBudget } from './order-series.ts';
import { publicWorkerReady } from './studio-availability.ts';
import { studioUser } from './studio-auth.ts';
import { prevented, renewalBlock } from './studio-renewal.ts';
import { planOffers, plansEnabled } from './studio-plans-offers.ts';

export { planCapacity } from './studio-plans-offers.ts';

const root = '/api/billing/plans';
const day = 86_400_000;
const uuid = z.uuid().toLowerCase();
const key = { requestId: uuid, version: z.int().nonnegative() };
const amountCents = z.int().min(1).max(99_999_999);
const command = z.discriminatedUnion('action', [
  z.strictObject({ ...key, action: z.enum(['start', 'change', 'waitlist', 'resume', 'retry']),
    tier: z.enum(['creator', 'growth', 'studio']), amountCents }),
  z.strictObject({ ...key, action: z.enum(['pause', 'cancel']),
    feedback: z.string().trim().max(500).refine(value => !value.includes('\0')).optional() }),
  z.strictObject({ ...key, action: z.enum(['fail_next', 'restore']) }),
  z.strictObject({ ...key, action: z.literal('topup'), orderId: uuid, quoteVersion: z.int().positive(), amountCents }),
]);
type Terms = Pick<StudioPlan, 'tier' | 'priceCents' | 'slots'>;
type State = StudioPlansView['status'];
type Transition = Terms & {
  status: Exclude<State, 'none'>;
  periodEnd: Date | null;
  next?: Terms;
  failNext?: boolean;
  retryAt?: Date;
  failures?: number;
};
type Event = { id: string; digest: string; action: string; tier?: string; amountCents?: number; feedback?: string };
const automatic = (action: string, tier: string) => ({ id: randomUUID(), digest: 'system', action, tier });
const conflict = () => new ConflictError('The plan, quote or available credit changed. Refresh and review the total again.');
const unavailable = () => new ConflictError('That membership is unavailable. Check capacity and the current price before continuing.');
const termsOf = ({ tier, priceCents, slots }: Terms): Terms => ({ tier, priceCents, slots });
const iso = (d?: Date | null) => d?.toISOString() ?? null;

function buyer(req: FastifyRequest) {
  const user = studioUser(req);
  if (!user || user.role !== 'CLIENT' || (req.method === 'POST' && req.headers['x-studio-member'] !== user.id)) {
    throw new DomainError('Use your own client account to manage a plan.', 403, 'FORBIDDEN');
  }
  return user.id;
}

async function readPlan(tx: Tx, memberId: string) {
  await lockMember(tx, memberId);
  return tx.studioPlan.findUnique({ where: { memberId } });
}

/** Match order acceptance lock order. Read the database clock after waiting.
 * Debits, renewals, cancellations and reversals all share the member lock. */
async function lockSale(tx: Tx, memberId: string) {
  await tx.$queryRaw`SELECT id FROM studio_members WHERE id = ${memberId}::uuid FOR SHARE`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-capacity', 0))`;
  await tx.$queryRaw`SELECT slot FROM studio_binding WHERE slot = 1 FOR SHARE`;
  return now(tx);
}

async function eligibility(tx: Tx, env: Env, memberId: string, plan: StudioPlan | null, at: Date,
  request: Pick<Connectivity, 'storage'> | 'renewal') {
  const client = await tx.studioMember.findUniqueOrThrow({ where: { id: memberId }, include: { billingProfile: true } });
  const binding = await tx.studioBinding.findUnique({ where: { slot: 1 } });
  const profile = client.billingProfile;
  const balance = await ledgerBalance(tx, memberId);
  let reason: string | null = null;
  let block: 'account' | 'studio' = 'account';
  if (!client.active || client.ordersBlocked || client.role !== 'CLIENT' ||
      profile?.deletionRequestedAt || profile?.closedAt || profile?.closingAt) {
    reason = 'New funding is paused for this account.';
  } else if (!plansEnabled(env) || binding?.workspaceId !== env.STUDIO_ID || binding.kind !== 'customer' ||
             !binding.accounts || binding.billingMode !== 'sandbox' || binding.fulfillmentMode !== 'rehearsal' ||
             binding.intakeClosed || binding.productionPaused || binding.safetyStopId) {
    block = 'studio';
    reason = 'The studio has paused intake or production. New funding is unavailable.';
  } else if (request !== 'renewal' && !await publicWorkerReady(tx, env, request.storage)) {
    block = 'studio';
    reason = 'Production is temporarily unavailable. Try again later to add funds or choose a plan.';
  } else if (balance.owedCents) {
    reason = 'Resolve the reversed payment with the studio before adding a plan.';
  } else if ((!plan || plan.status === 'canceled') && profile && (profile.sandboxStatus === 'past_due' ||
    (profile.sandboxPeriodEnd && profile.sandboxPeriodEnd > at && profile.sandboxStatus !== 'canceled'))) {
    reason = 'Finish the existing sandbox allowance before starting a membership.';
  }
  return { balance, reason, block };
}

async function view(tx: Tx, c: AppContainer, memberId: string): Promise<StudioPlansView> {
  const { env } = c;
  const p = await readPlan(tx, memberId);
  const at = await now(tx);
  const { balance, reason } = await eligibility(tx, env, memberId, p, at, c.connectivity.current());
  const { offers } = await planOffers(tx, env, p, !!reason);
  const quotes = reason ? [] : await tx.billingOrder.findMany({
    where: { memberId, status: 'QUOTED', expiresAt: { gt: at } }, orderBy: { createdAt: 'desc' }, take: 20,
    select: { id: true, quoteVersion: true, kind: true, priceCents: true, creditCents: true },
  });
  const events = await tx.studioPlanEvent.findMany({
    where: { memberId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
    select: { id: true, action: true, amountCents: true, tier: true, createdAt: true },
  });
  // A later one-off top-up must not hide why this plan stopped, even when
  // it pushes the transition out of the most recent 50 wallet events.
  const last = p?.status === 'paused' ? await tx.studioPlanEvent.findFirst({
    where: { memberId, action: { not: 'topup' } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { action: true, tier: true, createdAt: true },
  }) : null;
  const cause = last && renewalBlock(last.action);
  return {
    reservedCents: balance.reservedCents,
    stoppedRenewal: cause && last?.tier ? { reason: cause, tier: last.tier, at: last.createdAt.toISOString() } : null,
    version: p?.version ?? 0, status: (p?.status as State) ?? 'none', tier: p?.tier ?? null,
    priceCents: p?.priceCents ?? 0, slots: p?.slots ?? 0, failNext: p?.failNext ?? false,
    nextTier: p?.nextTier ?? null, nextPriceCents: p?.nextPriceCents ?? null,
    periodEnd: iso(p?.periodEnd), retryAt: iso(p?.retryAt), failures: p?.failures ?? 0,
    rolloverDays: env.STUDIO_PLAN_GRACE_DAYS, availableCents: balance.availableCents,
    monthlyAvailableCents: await ledgerMonthlyAvailable(tx, memberId), blockedReason: reason, offers,
    shortfalls: quotes.map(q => ({
      orderId: q.id, quoteVersion: q.quoteVersion, kind: q.kind,
      amountCents: (q.priceCents ?? 0) - q.creditCents - balance.availableCents,
    })).filter(q => q.amountCents > 0),
    events: events.map(e => ({ ...e, createdAt: e.createdAt.toISOString() })),
  };
}

async function record(tx: Tx, memberId: string, event: Event, at: Date) {
  await tx.studioPlanEvent.create({ data: { memberId, ...event, createdAt: at } });
}

/** Never mutate the original credit lot. An extra grace window is set once at
 * issue. Allocation, holds, release, expiry and refunds stay in one ledger. */
async function transition(tx: Tx, memberId: string, state: Transition, event: Event, at: Date) {
  const data = {
    ...termsOf(state), status: state.status, periodEnd: state.periodEnd,
    nextTier: state.next?.tier ?? null, nextPriceCents: state.next?.priceCents ?? null, nextSlots: state.next?.slots ?? null,
    failNext: state.failNext ?? false, retryAt: state.retryAt ?? null, failures: state.failures ?? 0,
  };
  await tx.studioPlan.upsert({
    where: { memberId }, create: { memberId, ...data, version: 1 }, update: { ...data, version: { increment: 1 } },
  });
  const sandboxStatus = state.status === 'active' || state.status === 'past_due' ? state.status :
    state.status === 'pausing' || state.status === 'ending' ? 'ending' : 'canceled';
  const profile = { sandboxStatus, sandboxPeriodEnd: state.periodEnd };
  await tx.billingProfile.upsert({ where: { memberId }, create: { memberId, ...profile }, update: profile });
  await record(tx, memberId, event, at);
}

/** Clamp a UTC anniversary to the shorter month. A late scheduler charges at
 * most once from today, never for months when the studio was unavailable. */
function nextMonth(at: Date) {
  const end = new Date(at);
  end.setUTCMonth(at.getUTCMonth() + 2, 0);
  end.setUTCDate(Math.min(at.getUTCDate(), end.getUTCDate()));
  return end;
}

async function fund(tx: Tx, env: Env, memberId: string, choice: Terms, event: Event, at: Date) {
  const periodEnd = nextMonth(at);
  const applied = await creditPayment(tx, {
    memberId, amountCents: choice.priceCents, eventId: 'plan:' + event.id,
    paymentId: 'membership:' + memberId + ':' + periodEnd.getTime(),
    expiresAt: new Date(+periodEnd + env.STUDIO_PLAN_GRACE_DAYS * day),
  });
  if (!applied.applied) throw conflict();
  await transition(tx, memberId, { ...choice, status: 'active', periodEnd },
    { ...event, tier: choice.tier, amountCents: choice.priceCents }, at);
}

/** An owner refund of the current funded period also disables auto-renewal.
 * An older period still in grace, or a one-off credit, cannot cancel a newer one. */
export async function cancelRefundedPlan(tx: Tx, memberId: string, paymentId: string) {
  if (!paymentId.startsWith('membership:')) return;
  const plan = await readPlan(tx, memberId);
  if (!plan?.periodEnd || paymentId !== 'membership:' + memberId + ':' + plan.periodEnd.getTime()) return;
  await transition(tx, memberId, { ...termsOf(plan), status: 'canceled', periodEnd: null },
    automatic('end', plan.tier), await now(tx));
}

async function topup(tx: Tx, env: Env, memberId: string, input: Extract<StudioPlansAction, { action: 'topup' }>,
  available: number, event: Event, at: Date) {
  const order = await tx.billingOrder.findFirst({
    where: { memberId, id: input.orderId, status: 'QUOTED', quoteVersion: input.quoteVersion }, include: member,
  });
  if (!order?.priceCents || !order.expiresAt || order.expiresAt <= at ||
    order.priceCents - order.creditCents - available !== input.amountCents) throw conflict();
  const credit = await sampleCredit(tx, order, order.priceCents);
  if (credit.sampleOrderId !== order.sampleOrderId || credit.creditCents !== order.creditCents) throw conflict();
  const estimate = await forecast(tx, env, order, 0, credit.creditCents);
  assertAffordable(env, order, estimate);
  if (order.fulfillmentMode) {
    const ceiling = productionCap(env, order);
    const capacity = await capacitySnapshot(tx, env.STUDIO_MONTHLY_CAP_CENTS);
    const maxCall = Math.min(ceiling, env.STUDIO_CALL_CAP_CENTS, env.STUDIO_BURST_CAP_CENTS || Infinity);
    if (order.fulfillmentMode !== 'rehearsal' || ceiling > capacity.freeCents || estimate.generationCents > maxCall) {
      throw new ConflictError('This production no longer fits the studio limits. No funds were added.');
    }
  }
  await requireSeriesBudget(tx, env, order, order.priceCents - credit.creditCents, at);
  await requireSchedule(tx, env, order, at);
  const reference = 'plan-topup:' + event.id;
  await creditPayment(tx, { memberId, eventId: reference, paymentId: reference, amountCents: input.amountCents });
  await record(tx, memberId, { ...event, amountCents: input.amountCents }, at);
}

/** Schedule a paid plan change for the next period. Pause and cancel remain
 * possible during a stop. Removing an unstarted waitlist entry has no charge. */
async function applyCommand(tx: Tx, c: AppContainer, memberId: string, input: StudioPlansAction) {
  const { env } = c;
  const p = await readPlan(tx, memberId);
  const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'studio:plan-event:' + input.requestId}, 0))`;
  const prior = await tx.studioPlanEvent.findUnique({ where: { id: input.requestId } });
  if (prior) {
    if (prior.memberId !== memberId || prior.digest !== digest) throw conflict();
    return;
  }
  if (input.version !== (p?.version ?? 0)) throw conflict();
  if (input.action !== 'pause' && input.action !== 'cancel') {
    const recent = await tx.studioPlanEvent.count({ where: { memberId, createdAt: { gte: new Date(Date.now() - day) } } });
    if (recent >= 100) throw new DomainError('Too many changes today. Try again later.', 429, 'RATE_LIMITED');
  }
  const at = await lockSale(tx, memberId);
  const event: Event = { id: input.requestId, digest, action: input.action, tier: p?.tier };
  const paid = !!p?.periodEnd && p.periodEnd > at;
  if (input.action === 'cancel' || input.action === 'pause') {
    const cancel = input.action === 'cancel';
    if (!p || (cancel ? ['ending', 'canceled'].includes(p.status) : p.status !== 'active')) throw conflict();
    const status = paid ? (cancel ? 'ending' : 'pausing') : (cancel ? 'canceled' : 'paused');
    return transition(tx, memberId, { ...termsOf(p), status, periodEnd: paid ? p.periodEnd : null },
      { ...event, feedback: input.feedback || undefined }, at);
  }
  const { balance, reason } = await eligibility(tx, env, memberId, p, at, c.connectivity.current());
  if (reason && input.action !== 'restore') throw new ConflictError(reason);
  if (input.action === 'topup') return topup(tx, env, memberId, input, balance.availableCents, event, at);
  if (input.action === 'fail_next' || input.action === 'restore') {
    if (!p || !paid || p.status !== 'active' || p.failNext === (input.action === 'fail_next')) throw conflict();
    const next = p.nextTier ? { tier: p.nextTier, priceCents: p.nextPriceCents!, slots: p.nextSlots! } : undefined;
    return transition(tx, memberId, { ...termsOf(p), periodEnd: p.periodEnd, status: 'active',
      next, failNext: !p.failNext }, event, at);
  }
  if (!('tier' in input)) throw conflict();
  const { offers: options } = await planOffers(tx, env, p, false);
  const choice = options.find(item => item.tier === input.tier && item.priceCents === input.amountCents);
  if (!choice || (input.action === 'waitlist' ? choice.availability !== 'full' : choice.availability !== 'open')) {
    throw unavailable();
  }
  const selected = termsOf(choice);
  event.tier = choice.tier;
  if (input.action === 'start' || input.action === 'waitlist') {
    if (p && !['canceled', 'waitlist'].includes(p.status)) throw conflict();
    if (input.action === 'waitlist') {
      if (p?.status === 'waitlist' && p.tier === choice.tier) throw conflict();
      return transition(tx, memberId, { ...selected, status: 'waitlist', periodEnd: null }, event, at);
    }
  } else if (input.action === 'change') {
    if (!p || p.status !== 'active' || !paid) throw conflict();
    const original = p.tier === choice.tier && p.priceCents === choice.priceCents;
    if ((original && !p.nextTier) || (p.nextTier === choice.tier && p.nextPriceCents === choice.priceCents)) throw conflict();
    return transition(tx, memberId, { ...termsOf(p), status: 'active', periodEnd: p.periodEnd,
      next: original ? undefined : selected, failNext: p.failNext }, event, at);
  } else if (input.action === 'resume') {
    if (!p || p.tier !== choice.tier) throw conflict();
    if (['pausing', 'ending'].includes(p.status)) {
      if (!paid || p.priceCents !== choice.priceCents) throw conflict();
      return transition(tx, memberId, { ...selected, status: 'active', periodEnd: p.periodEnd }, event, at);
    }
    if (p.status !== 'paused') throw conflict();
  } else if (input.action !== 'retry' || p?.status !== 'past_due' ||
    p.tier !== choice.tier || p.priceCents !== choice.priceCents) throw conflict();
  return fund(tx, env, memberId, selected, event, at);
}

export function registerPlans(app: FastifyInstance, c: AppContainer) {
  if (!plansEnabled(c.env)) return;
  app.get(root, async req => {
    const id = buyer(req);
    return c.db.$transaction(tx => view(tx, c, id));
  });
  app.post(root, async req => {
    const id = buyer(req);
    const input = command.parse(req.body);
    return c.db.$transaction(async tx => {
      await applyCommand(tx, c, id, input);
      return view(tx, c, id);
    }, { timeout: 15_000 });
  });
}

async function renew(tx: Tx, env: Env, memberId: string) {
  const p = await readPlan(tx, memberId);
  if (!p) return false;
  const retry = p.status === 'past_due';
  const due = retry ? p.retryAt : p.periodEnd;
  if (!due || (!retry && !['active', 'pausing', 'ending'].includes(p.status))) return false;
  const at = await lockSale(tx, memberId);
  if (due > at) return false;
  const stop = (cancel: boolean, cause?: RenewalBlock) => transition(tx, memberId, {
    ...termsOf(p), periodEnd: null, status: cancel ? 'canceled' : 'paused',
  }, cause ? automatic(prevented(cause), p.nextTier ?? p.tier)
    : automatic(cancel ? 'end' : 'suspend', p.tier), at);
  if (p.status !== 'active' && !retry) {
    await stop(p.status === 'ending');
    return true;
  }
  // Existing commitments retain their ordinary renewal checks. Brief
  // heartbeat gaps must not permanently suspend an active subscription.
  const { reason, block } = await eligibility(tx, env, memberId, p, at, 'renewal');
  if (reason) {
    await stop(false, block);
    return true;
  }
  const { offers, limit } = await planOffers(tx, env, p, false);
  const choice = offers.find(offer => offer.tier === (p.nextTier ?? p.tier));
  if (!choice) {
    await stop(false, 'unavailable');
  } else if (choice.priceCents !== (p.nextPriceCents ?? p.priceCents) || choice.slots !== (p.nextSlots ?? p.slots)) {
    await stop(false, 'terms');
  } else if (choice.availability !== 'open') {
    await stop(false, limit);
  } else if (p.failNext) {
    await transition(tx, memberId, {
      ...termsOf(choice), status: 'past_due', periodEnd: p.periodEnd, failures: p.failures + 1, retryAt: new Date(+at + day),
    }, automatic('failed', choice.tier), at);
  } else {
    await fund(tx, env, memberId, choice, automatic('renew', choice.tier), at);
  }
  return true;
}

/** Elected scheduler. The under-lock due check protects duplicate, concurrent
 * and delayed ticks. One simulated decline schedules one retry in 24 hours. */
export async function renewPlans(c: AppContainer) {
  if (!plansEnabled(c.env)) return 0;
  const at = await now(c.db);
  const due = await c.db.studioPlan.findMany({
    where: { OR: [
      { status: { in: ['active', 'pausing', 'ending'] }, periodEnd: { lte: at } },
      { status: 'past_due', retryAt: { lte: at } },
    ] },
    orderBy: [{ periodEnd: 'asc' }, { memberId: 'asc' }], select: { memberId: true }, take: 40,
  });
  let processed = 0;
  for (const { memberId } of due) {
    if (await c.db.$transaction(tx => renew(tx, c.env, memberId))) processed++;
  }
  return processed;
}
