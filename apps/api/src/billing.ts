import { Prisma, type BillingProfile, type Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { creditPayment, ledgerBalance, lockMember, refundPayment, refundablePayments } from './billing-ledger.ts';
import type { AppContainer } from './container.ts';
import { identityView } from './studio-identities.ts';
import { confirmStudioPassword, studioUser } from './studio-auth.ts';

const id = z.uuid().toLowerCase();
const simulate = z.strictObject({
  memberId: id, requestId: id, action: z.enum(['TOP_UP', 'MONTHLY', 'FAIL', 'CANCEL', 'REFUND']), receiptId: id.optional(), expectedAmountCents: z.int().positive().optional(),
}).refine(v => (v.action === 'REFUND') === !!v.receiptId && !!v.receiptId === !!v.expectedAmountCents, 'Choose the original payment to refund.');
const root = '/api/billing';

function requireRole(req: FastifyRequest, role?: 'CLIENT' | 'OWNER') {
  const user = studioUser(req);
  if (!user || !['CLIENT', 'OWNER'].includes(user.role) || (role && user.role !== role)) {
    throw new DomainError('This account cannot access client billing.', 403, 'FORBIDDEN');
  }
  return user;
}

async function client(tx: Tx, memberId: string, includeDisabled = false) {
  await lockMember(tx, memberId);
  const member = await tx.studioMember.findFirst({
    where: { id: memberId, role: 'CLIENT', ...(!includeDisabled && { active: true }) },
    select: { id: true, email: true, name: true, active: true, createdAt: true, billingProfile: true },
  });
  if (!member || member.billingProfile?.closedAt) throw new DomainError('Client account unavailable.', 404, 'NOT_FOUND');
  return member;
}

/** Same UTC day next month, clamped to that month's last day. */
function nextMonth(from: Date) {
  const end = new Date(from);
  end.setUTCMonth(end.getUTCMonth() + 2, 0);
  end.setUTCDate(Math.min(from.getUTCDate(), end.getUTCDate()));
  return end;
}

export function sandboxPlan(p: Pick<BillingProfile, 'sandboxPeriodEnd' | 'sandboxStatus'> | null, now = new Date()) {
  const expired = p?.sandboxPeriodEnd && p.sandboxPeriodEnd <= now;
  const state = p?.sandboxStatus ?? 'none';
  const status = expired && (state === 'active' || state === 'ending') ? 'canceled' : state;
  return { status, periodEnd: p?.sandboxPeriodEnd?.toISOString() ?? null };
}

async function plan(c: AppContainer, tx: Tx, memberId: string, profile: BillingProfile | null) {
  if (c.env.STUDIO_BILLING === 'stripe_test') {
    const { stripePlan } = await import('./billing-stripe.ts');
    return stripePlan(tx, memberId);
  }
  return sandboxPlan(profile);
}

// These illustrative sandbox balances never select a Stripe price or touch production.
function amounts(c: AppContainer) {
  return { topupCents: c.env.STRIPE_TEST_TOPUP_CENTS ?? 5000, monthlyCents: c.env.STRIPE_TEST_MONTHLY_CENTS ?? 20000 };
}

async function simulateEvent(c: AppContainer, actorId: string, input: z.infer<typeof simulate>) {
  const { action, memberId, requestId, receiptId } = input;
  const { topupCents, monthlyCents } = amounts(c);
  return c.db.$transaction(async tx => {
    const { billingProfile: profile } = await client(tx, memberId, true);
    const eventId = 'sim:' + requestId;
    const prior = await tx.billingSimulation.findUnique({ where: { id: requestId } });
    if (prior) {
      if (prior.actorId !== actorId || prior.action !== action || prior.memberId !== memberId || prior.receiptId !== (receiptId ?? null)) {
        throw new ConflictError('That test request has already been used for another action.');
      }
      if (action === 'REFUND') {
        const event = await tx.billingEvent.findUnique({ where: { eventId }, select: { receipt: { select: { amountCents: true } } } });
        if (event?.receipt.amountCents !== input.expectedAmountCents) throw new ConflictError('The previous refund amount was different.');
      }
      return { applied: false };
    }
    if (profile?.closingAt || (profile?.deletionRequestedAt && !['REFUND', 'CANCEL'].includes(action))) {
      throw new ConflictError('Complete or withdraw the account closure first.');
    }
    const [{ at: now }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
    if (['MONTHLY', 'FAIL', 'CANCEL'].includes(action) &&
        await tx.studioPlan.count({ where: { memberId, status: { not: 'canceled' } } })) {
      throw new ConflictError('Manage this membership from the subscription panel. A manual allowance could duplicate its funding.');
    }
    const periodEnd = profile?.sandboxPeriodEnd ?? null;
    const paid = periodEnd && periodEnd > now;
    const setPlan = (sandboxStatus: string, sandboxPeriodEnd: Date | null) => tx.billingProfile.upsert({
      where: { memberId }, create: { memberId, sandboxStatus, sandboxPeriodEnd }, update: { sandboxStatus, sandboxPeriodEnd },
    });
    if (action === 'TOP_UP') {
      await creditPayment(tx, { eventId, memberId, paymentId: eventId, amountCents: topupCents });
    } else if (action === 'MONTHLY') {
      if (paid) throw new ConflictError('The current month is already funded. A second allowance cannot be issued for it.');
      const expiresAt = nextMonth(now);
      await creditPayment(tx, { eventId, memberId, paymentId: eventId, amountCents: monthlyCents, expiresAt });
      await setPlan('active', expiresAt);
    } else if (action === 'REFUND') {
      const remaining = (await refundablePayments(tx, memberId)).find(row => row.receiptId === receiptId);
      if (!remaining || remaining.amountCents !== input.expectedAmountCents) throw new ConflictError('The refundable amount changed. Refresh to review the available funds.');
      const { lot } = await tx.billingReceipt.findUniqueOrThrow({ where: { id: remaining.receiptId }, select: { lot: true } });
      if (!lot || lot.memberId !== memberId) throw new ConflictError('This payment is unavailable.');
      await refundPayment(tx, { memberId, amountCents: remaining.amountCents, paymentId: lot.paymentId, eventId, refundId: eventId });
      if (lot.paymentId.startsWith('membership:')) {
        const { cancelRefundedPlan } = await import('./studio-plans.ts');
        await cancelRefundedPlan(tx, memberId, lot.paymentId);
      } else if (lot.expiresAt && +lot.expiresAt === Number(periodEnd)) await setPlan('canceled', now);
    } else {
      // A failed renewal creates no new funds. An already paid allowance keeps its original expiry.
      await setPlan(action === 'FAIL' ? 'past_due' : paid ? 'ending' : 'canceled', periodEnd);
    }
    await tx.billingSimulation.create({ data: { id: requestId, actorId, memberId, action, receiptId } });
    return { applied: true };
  });
}

async function ensureCanClose(c: AppContainer, tx: Tx, memberId: string) {
  const { billingProfile: profile } = await client(tx, memberId, true);
  if (!profile?.deletionRequestedAt) throw new ConflictError('The client must request account closure first.');
  const subscription = await plan(c, tx, memberId, profile);
  if (!['canceled', 'none'].includes(subscription.status)) throw new ConflictError('Cancel the subscription and wait for paid access to end.');
  const balance = await ledgerBalance(tx, memberId);
  if (balance.availableCents || balance.owedCents || balance.reservedCents) throw new ConflictError('Resolve unused credit, outstanding balances and reserved funds first.');
  if (await tx.studioCase.count({ where: { memberId, category: { in: ['REFUND', 'DISPUTE', 'RIGHTS'] }, resolvedAt: null } })) {
    throw new ConflictError('Resolve open support cases before closing this account.');
  }
  if (await tx.orderSpend.count({ where: { production: { order: { memberId } }, spentMicros: null } })) {
    throw new ConflictError('Reconcile pending production charges before closing this account.');
  }
  if (await tx.billingOrder.count({ where: { memberId, status: { notIn: ['CANCELLED', 'DELIVERED'] } } })) {
    throw new ConflictError('Complete or cancel open orders before closing this account.');
  }
  return profile;
}

async function closeClient(c: AppContainer, actorId: string, memberId: string) {
  // Do not hold a database connection over a network call. Keep a durable fence if the remote result is uncertain.
  const attempt = await c.db.$transaction(async tx => {
    const profile = await ensureCanClose(c, tx, memberId);
    const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
    if (profile.closingAt && +at - +profile.closingAt < 15 * 60_000) {
      throw new ConflictError('Account closure is already in progress. Allow 15 minutes before retrying.');
    }
    await tx.billingProfile.update({ where: { memberId }, data: { closingAt: at } });
    return at;
  });
  if (c.env.STUDIO_BILLING === 'stripe_test') {
    const { closeStripeAccount } = await import('./billing-stripe.ts');
    await closeStripeAccount(c, memberId);
  }
  await c.db.$transaction(async tx => {
    // Order mutations lock their row before the ledger. Match that order here too.
    await tx.$queryRaw`SELECT id FROM billing_orders WHERE member_id = ${memberId}::uuid ORDER BY id FOR UPDATE`;
    const profile = await ensureCanClose(c, tx, memberId);
    if (profile.closingAt?.getTime() !== +attempt) throw new ConflictError('Account closure changed. Refresh before continuing.');
    // Keep amounts, dates and independent processor references for reconciliation.
    await tx.studioSession.deleteMany({ where: { memberId } });
    await tx.studioSeries.deleteMany({ where: { memberId } });
    await tx.studioPlan.deleteMany({ where: { memberId } });
    await tx.studioPlanEvent.updateMany({ where: { memberId }, data: { feedback: null } });
    const email = (await tx.studioMember.findUniqueOrThrow({ where: { id: memberId }, select: { email: true } })).email;
    await tx.studioProspect.deleteMany({ where: { OR: [{ memberId }, { email, memberId: null }] } });
    await tx.studioCase.updateMany({ where: { memberId }, data: { message: '[removed]', resolution: null, redactedAt: new Date() } });
    await tx.billingOrderEvent.updateMany({ where: { order: { memberId } }, data: { details: {} } });
    await tx.billingDelivery.updateMany({ where: { order: { memberId } }, data: { snapshot: {} } });
    await tx.billingOrder.updateMany({ where: { memberId }, data: { brief: '[removed]', style: '[removed]', revisionNotes: null, reason: null,
      creative: Prisma.DbNull, sceneEdits: Prisma.DbNull, satisfaction: Prisma.DbNull, requestId: null, requestDigest: null } });
    await tx.studioMember.update({ where: { id: memberId }, data: {
      email: 'closed-' + memberId + '@account.invalid', name: 'Closed account', passwordHash: 'closed', active: false, brandKit: Prisma.DbNull,
      identityLibrary: Prisma.DbNull, creativeMemory: Prisma.DbNull, memoryVersion: 0, updatesSeenAt: null,
    } });
    await tx.billingProfile.update({ where: { memberId }, data: { closedBy: actorId, closedAt: new Date() } });
  });
}

export async function billingRoutes(app: FastifyInstance, c: AppContainer) {
  const mode = c.env.STUDIO_BILLING;
  if (mode === 'off') return;
  if (c.env.STUDIO_KIND !== 'customer' || c.env.STUDIO_AUTH !== 'accounts') throw new Error('Billing requires a private customer studio');
  const { db } = c;
  app.get(root, async req => {
    const user = requireRole(req);
    const rows = await db.studioMember.findMany({
      where: { role: 'CLIENT', ...(user.role === 'CLIENT' && { id: user.id }),
        OR: [{ billingProfile: null }, { billingProfile: { closedAt: null } }] },
      orderBy: { createdAt: 'desc' }, select: { id: true },
    });
    const accounts = [];
    for (const { id: memberId } of rows) {
      accounts.push(await db.$transaction(async tx => {
        const { billingProfile: p, ...member } = await client(tx, memberId, user.role === 'OWNER');
        const refunds = user.role === 'OWNER' && mode === 'sandbox' ? await refundablePayments(tx, memberId) : undefined;
        const membership = user.role === 'OWNER' && mode === 'sandbox'
          ? await tx.studioPlan.findUnique({ where: { memberId }, select: { tier: true, status: true } }) : null;
        return { ...member, ...(membership && membership.status !== 'canceled' ? { membership } : {}), refundablePayments: refunds, deletionRequestedAt: p?.deletionRequestedAt?.toISOString() ?? null,
          plan: await plan(c, tx, memberId, p), ...await ledgerBalance(tx, memberId) };
      }));
    }
    return { mode, ...amounts(c), accounts };
  });

  if (mode === 'sandbox') {
    app.post(root + '/sandbox', async req => simulateEvent(c, requireRole(req, 'OWNER').id, simulate.parse(req.body)));
  }

  app.get(root + '/export', async (req, reply) => {
    const { id: memberId } = requireRole(req, 'CLIENT');
    const body = await db.$transaction(async tx => {
      const { billingProfile: p, ...profile } = await client(tx, memberId);
      const orders = await tx.billingOrder.findMany({
        where: { memberId }, orderBy: { createdAt: 'desc' },
        select: { id: true, kind: true, brief: true, targetSeconds: true, style: true, status: true, quoteVersion: true,
          priceCents: true, creditCents: true, revisionLimit: true, revisionsUsed: true, deliveryDays: true, expiresAt: true,
          acceptedAt: true, startedAt: true, approvedVersion: true, revisionNotes: true, deliveredAt: true, creative: true, sceneEdits: true,
          satisfaction: true, events: { where: { action: 'REVISION_REQUESTED' }, orderBy: { createdAt: 'asc' },
            select: { details: true, createdAt: true } },
          cancelledAt: true, createdAt: true, updatedAt: true,
          deliveries: { select: { version: true, createdAt: true, checksum: true } } },
      });
      const receipts = await tx.billingReceipt.findMany({ where: { memberId }, orderBy: { createdAt: 'asc' },
        select: { id: true, orderId: true, amountCents: true, kind: true, createdAt: true, lot: { select: { expiresAt: true } } } });
      const { brandKit, identityLibrary, creativeMemory, updatesSeenAt } = await tx.studioMember.findUniqueOrThrow({
        where: { id: memberId }, select: { brandKit: true, identityLibrary: true, creativeMemory: true, updatesSeenAt: true },
      });
      const series = await tx.studioSeries.findMany({
        where: { memberId }, include: { slots: { orderBy: { sequence: 'asc' } } },
      });
      const support = await tx.studioCase.findMany({
        where: { memberId, category: { in: ['REFUND', 'DISPUTE', 'RIGHTS'] } }, orderBy: { createdAt: 'asc' },
        select: { orderId: true, category: true, createdAt: true, resolvedAt: true, message: true, resolution: true },
      });
      const onboarding = await tx.studioProspect.findUnique({ where: { memberId },
        select: { config: true, contact: true, segment: true, source: true, campaign: true, referral: true, joinedAt: true } });
      const membership = await tx.studioPlan.findUnique({ where: { memberId } });
      const changes = await tx.studioPlanEvent.findMany({ where: { memberId }, orderBy: { createdAt: 'asc' },
        select: { action: true, amountCents: true, tier: true, feedback: true, createdAt: true } });
      return { exportedAt: new Date(), series, support, onboarding, membership, changes, currency: 'USD', mode, profile, orders, receipts, brandKit, creativeMemory, updatesSeenAt,
        ...(identityLibrary && { identities: identityView(identityLibrary).items }),
        deletionRequestedAt: p?.deletionRequestedAt ?? null, plan: await plan(c, tx, memberId, p) };
    });
    return reply.header('content-disposition', 'attachment; filename="studio-account.json"').send(body);
  });

  app.post(root + '/deletion', async req => {
    const { id: memberId } = requireRole(req, 'CLIENT');
    const { password } = z.strictObject({ password: z.string() }).parse(req.body);
    await confirmStudioPassword(c, req, password);
    return db.$transaction(async tx => {
      const { billingProfile: profile } = await client(tx, memberId);
      const deletionRequestedAt = profile?.deletionRequestedAt ?? new Date();
      await tx.billingProfile.upsert({ where: { memberId }, create: { memberId, deletionRequestedAt }, update: { deletionRequestedAt } });
      return { deletionRequestedAt };
    });
  });

  app.delete(root + '/deletion', async req => {
    const { id: memberId } = requireRole(req, 'CLIENT');
    return db.$transaction(async tx => {
      const { billingProfile: p } = await client(tx, memberId);
      if (p?.closingAt) throw new ConflictError('This account is already being closed.');
      if (p) await tx.billingProfile.update({ where: { memberId }, data: { deletionRequestedAt: null } });
      return { deletionRequestedAt: null };
    });
  });

  app.post(root + '/deletion/:id', async req => {
    const actor = requireRole(req, 'OWNER');
    z.strictObject({ confirm: z.literal(true) }).parse(req.body);
    await closeClient(c, actor.id, z.object({ id }).parse(req.params).id);
    return { closed: true };
  });

  if (c.env.STUDIO_STOREFRONT !== 'closed') {
    const { registerProspects } = await import('./studio-prospects.ts');
    const { registerGrowth } = await import('./studio-growth.ts');
    const { registerPlans } = await import('./studio-plans.ts');
    registerProspects(app, c);
    registerGrowth(app, c);
    registerPlans(app, c);
  }
  app.get(root + '/economics', async req => {
    requireRole(req, 'OWNER');
    const { studioEconomicLedger } = await import('./studio-economics.ts');
    return studioEconomicLedger(c);
  });
  const { billingOrderRoutes } = await import('./billing-orders.ts');
  const { billingDeliveryRoutes } = await import('./billing-delivery.ts');
  await billingOrderRoutes(app, c);
  await billingDeliveryRoutes(app, c);
  if (mode === 'stripe_test') {
    const { billingStripeRoutes } = await import('./billing-stripe.ts');
    await billingStripeRoutes(app, c);
  }
}
