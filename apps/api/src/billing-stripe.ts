import type { StripeTestCheckout, Tx } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type Stripe from 'stripe';
import { z } from 'zod';
import { lockMember } from './billing-ledger.ts';
import { TestBilling, check, guarded, id, openAccount, redirect, retry, type StripeContext } from './billing-stripe-core.ts';
import { stripeWebhook } from './billing-stripe-events.ts';
import { studioUser } from './studio-auth.ts';

const path = '/api/billing/stripe';
const checkoutInput = z.strictObject({ kind: z.enum(['topup', 'monthly']), requestId: z.uuid().toLowerCase() });
function buyer(req: FastifyRequest) {
  const user = studioUser(req);
  if (user?.role !== 'CLIENT') throw new DomainError('Client account required.', 403, 'FORBIDDEN');
  return user.id;
}

function latest(tx: Tx, memberId: string) {
  return tx.stripeTestCheckout.findFirst({
    where: { memberId, kind: 'monthly', subscriptionId: { not: null } },
    orderBy: { createdAt: 'desc' },
  });
}

/** Payment grants determine spendable balances. Subscription status alone gives no access. */
export function stripePlanStatus(row: Pick<StripeTestCheckout, 'status' | 'periodEnd' | 'cancelAtPeriodEnd'> | null, now = Date.now()): {
  status: 'none' | 'active' | 'past_due' | 'canceled' | 'ending'; periodEnd: string | null;
} {
  if (!row) return { status: 'none', periodEnd: null };
  const periodEnd = row.periodEnd?.toISOString() ?? null;
  if (row.status === 'canceled' || row.status === 'incomplete_expired') return { status: 'canceled', periodEnd };
  if (row.status !== 'active' || !row.periodEnd || +row.periodEnd <= now) return { status: 'past_due', periodEnd };
  return { status: row.cancelAtPeriodEnd ? 'ending' : 'active', periodEnd };
}

export async function stripePlan(tx: Tx, memberId: string) {
  return stripePlanStatus(await latest(tx, memberId));
}

export async function billingStripeRoutes(app: FastifyInstance, c: StripeContext, transport?: Stripe.HttpClient) {
  if (c.env.STUDIO_BILLING !== 'stripe_test') return;
  const b = new TestBilling(c, transport);
  app.get(path, async req => {
    const memberId = buyer(req);
    const row = await latest(c.db, memberId);
    return {
      topupCents: b.offers.topup.cents, monthlyCents: b.offers.monthly.cents, currency: 'USD',
      portalAvailable: !!await c.db.stripeTestCustomer.findUnique({ where: { memberId } }),
      subscription: row ? { status: row.status, expiresAt: row.periodEnd?.toISOString() ?? null, cancelAtPeriodEnd: row.cancelAtPeriodEnd } : null,
    };
  });
  app.post(path + '/checkout', async req => {
    const memberId = buyer(req);
    const { kind, requestId } = checkoutInput.parse(req.body);
    return guarded(() => b.checkout(memberId, kind, requestId));
  });
  app.post(path + '/portal', async req => {
    const memberId = buyer(req);
    z.strictObject({}).parse(req.body ?? {});
    return guarded(async () => {
      await openAccount(c.db, memberId, true);
      const customer = await b.customer(memberId, false);
      const portal = await b.stripe.billingPortal.sessions.create({ customer, return_url: b.returnURL });
      check(portal.livemode === false && portal.customer === customer);
      return redirect(portal.url, 'billing');
    });
  });
  // Scope the raw parser to this route. Re-serialising JSON changes the signed bytes.
  await app.register(async hook => {
    hook.removeContentTypeParser('application/json');
    hook.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 512 * 1024 }, (_req, body, done) => done(null, body));
    hook.post(path + '/webhook', async req => {
      await guarded(() => stripeWebhook(b, req.body, req.headers['stripe-signature']));
      return { received: true };
    });
  });
}

/** Reconcile remote sessions first, then plans and the complete payment history.
 * Stripe's paginated SDK iteration includes older renewals and abandoned browser
 * redirects. No open session or subscription can start a payment after this pass. */
async function reconcile(b: TestBilling, memberId: string, customer: string) {
  const rows = await b.db.stripeTestCheckout.findMany({ where: { memberId } });
  if (rows.some(row => !row.sessionId && row.checkoutExpiresAt > new Date())) retry();
  const local = new Map(rows.map(row => [row.requestId, row]));
  const remaining = new Set(rows.flatMap(row => row.sessionId ? [row.sessionId] : []));
  async function funded(paymentId: string | undefined, amount: number | null) {
    if (!paymentId) retry();
    const lot = await b.db.billingLot.findUnique({ where: { paymentId } });
    if (!lot || lot.memberId !== memberId || lot.amountCents !== amount) retry();
  }
  async function examine(session: Stripe.Checkout.Session) {
    check(session.livemode === false && id(session.customer) === customer && session.client_reference_id);
    const row = local.get(session.client_reference_id);
    check(row && (!row.sessionId || session.id === row.sessionId));
    remaining.delete(session.id);
    if (session.status === 'expired') return;
    if (session.status === 'open') {
      const expired = await b.stripe.checkout.sessions.expire(session.id);
      if (expired.id !== session.id || expired.status !== 'expired') retry();
      return;
    }
    if (session.status !== 'complete' || session.payment_status !== 'paid') retry();
    if (row.kind === 'topup') await funded(id(session.payment_intent), session.amount_total);
    else if (!row.subscriptionId || row.subscriptionId !== id(session.subscription)) retry();
  }
  for await (const session of b.stripe.checkout.sessions.list({ customer, limit: 100 })) await examine(session);
  // A missing page entry cannot hide a completed local checkout, even after its local timeout.
  for (const sessionId of remaining) await examine(await b.stripe.checkout.sessions.retrieve(sessionId));
  await b.noActivePlan(memberId, customer);
  for await (const pi of b.stripe.paymentIntents.list({ customer, limit: 100 })) {
    check(pi.livemode === false && id(pi.customer) === customer);
    if (pi.status === 'canceled') continue;
    if (pi.status !== 'succeeded' || pi.currency !== 'usd') retry();
    await funded(pi.id, pi.amount_received);
  }
}

/** Called after the account enters closing state, before local anonymisation. */
export async function closeStripeAccount(c: StripeContext, memberId: string, transport?: Stripe.HttpClient) {
  const mapping = await c.db.stripeTestCustomer.findUnique({ where: { memberId } });
  if (!mapping) return;
  const profile = await c.db.billingProfile.findUnique({ where: { memberId } });
  const closingAt = profile?.closingAt;
  if (!profile || !closingAt || !profile.deletionRequestedAt || profile.closedAt) retry();
  const b = new TestBilling(c, transport);
  let mayReopen = false;
  try {
    await guarded(async () => {
      const customer = await b.stripe.customers.retrieve(mapping.customerId);
      check(customer.id === mapping.customerId);
      if (customer.deleted) return;
      check(customer.livemode === false && customer.metadata.memberId === memberId && customer.metadata.studioId === c.env.STUDIO_ID);
      mayReopen = true;
      await reconcile(b, memberId, customer.id);
      const sameAttempt = await c.db.billingProfile.findFirst({ where: { memberId, closingAt, closedAt: null, deletionRequestedAt: { not: null } } });
      if (!sameAttempt || Date.now() - closingAt.getTime() >= 15 * 60_000) retry();
      // Keep the durable fence after any ambiguous DELETE outcome.
      mayReopen = false;
      const removed = await b.stripe.customers.del(customer.id);
      check(removed.deleted && removed.id === customer.id);
    });
  } catch (error) {
    if (mayReopen) await c.db.$transaction(async tx => {
      await lockMember(tx, memberId);
      await tx.billingProfile.updateMany({ where: { memberId, closingAt, closedAt: null }, data: { closingAt: null } });
    });
    throw error;
  }
}
