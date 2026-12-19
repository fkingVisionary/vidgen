import { randomUUID } from 'node:crypto';
import { DomainError } from '@docengine/pipeline';
import Fastify, { type FastifyInstance } from 'fastify';
import Stripe from 'stripe';
import { afterEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { useTestDatabase } from '../../../test/helpers.ts';
import { ledgerBalance } from './billing-ledger.ts';
import { billingStripeRoutes, closeStripeAccount, stripePlan } from './billing-stripe.ts';
import type { AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { studioAuth } from './studio-auth.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const endpoint = '/api/billing/stripe';
const env = parseEnv({
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL, STUDIO_ID: 'stripe-tests',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'stripe_test',
  STUDIO_PUBLIC_URL: 'https://studio.example', STRIPE_TEST_SECRET_KEY: 'sk_test_offline',
  STRIPE_TEST_WEBHOOK_SECRET: 'whsec_offline', STRIPE_TEST_TOPUP_CENTS: '1500', STRIPE_TEST_MONTHLY_CENTS: '5000',
  STRIPE_TEST_TOPUP_PRICE_ID: 'price_once', STRIPE_TEST_MONTHLY_PRICE_ID: 'price_plan',
});
const root = { env, db };
let app: FastifyInstance;
afterEach(async () => { if (app) await app.close(); });

/** Exercise the actual SDK, Stripe signature verification, Fastify auth and PostgreSQL. No network transport. */
async function fixture(kind: 'topup' | 'monthly' = 'topup') {
  const member = await db.studioMember.create({ data: { name: 'Buyer', email: 'buyer@example.test', role: 'CLIENT', passwordHash: 'unused' } });
  const memberId = member.id;
  await db.studioSession.create({ data: { memberId, tokenHash: tokenHash('client'), expiresAt: new Date(Date.now() + 60_000) } });
  const requestId = randomUUID();
  const monthly = kind === 'monthly';
  const cents = monthly ? 5000 : 1500;
  const metadata = { studioId: env.STUDIO_ID, memberId, requestId, kind };
  const common = { livemode: false, currency: 'usd' };
  const price = {
    ...common, id: monthly ? 'price_plan' : 'price_once', unit_amount: cents, active: true, billing_scheme: 'per_unit',
    type: monthly ? 'recurring' : 'one_time', recurring: monthly ? { interval: 'month', interval_count: 1, usage_type: 'licensed' } : null,
  };
  const customer = { id: 'cus_1', metadata: { ...metadata }, livemode: false };
  const session = {
    ...common, object: 'checkout.session', id: 'cs_test_1', metadata: { ...metadata }, client_reference_id: requestId, customer: customer.id,
    status: 'open', payment_status: 'unpaid', url: 'https://checkout.stripe.com/test', mode: monthly ? 'subscription' : 'payment',
    line_items: { has_more: false, data: [{ price, quantity: 1 }] }, amount_total: cents, subscription: monthly ? 'sub_1' : null,
    payment_intent: 'pi_1',
  };
  const sub = {
    ...common, id: 'sub_1', metadata, customer: customer.id, status: 'active', cancel_at_period_end: false,
    items: { has_more: false, data: [{ price, quantity: 1 }] },
  };
  const pi = { ...common, id: 'pi_1', metadata, status: 'succeeded', amount_received: cents, customer: customer.id };
  const now = Math.floor(Date.now() / 1000);
  const period = { start: now, end: now + 30 * 86400 };
  const invoice = {
    ...common, id: 'in_1', customer: customer.id, total: cents, amount_paid: cents, billing_reason: 'subscription_create',
    parent: { subscription_details: { subscription: sub.id } }, status: 'paid',
    lines: { has_more: false, data: [{ quantity: 1, period, amount: cents, currency: 'usd', subscription: sub.id, pricing: { price_details: { price: price.id } } }] },
  };
  const paid = { ...common, status: 'paid', invoice: invoice.id, amount_paid: cents, payment: { type: 'payment_intent', payment_intent: pi.id } };
  const portal = { customer: customer.id, livemode: false, url: 'https://billing.stripe.com/test' };
  const refund = { object: 'refund', id: 're_1', amount: 500, currency: 'usd', status: 'succeeded', payment_intent: pi.id };
  const dispute = { ...refund, object: 'dispute', id: 'dp_1', status: 'lost', livemode: false };
  const requests: { path: string; payload: URLSearchParams }[] = [];
  const mocks: Record<string, unknown> = {
    'GET subscriptions': { data: [], has_more: false },
    'GET checkout/sessions': { data: [session], has_more: false },
    'GET payment_intents': { data: [], has_more: false },
    ['GET prices/' + price.id]: price,
    'POST customers': customer, 'GET customers/cus_1': customer, 'DELETE customers/cus_1': { deleted: true, id: customer.id },
    'POST checkout/sessions': session, 'GET checkout/sessions/cs_test_1': session, 'POST checkout/sessions/cs_test_1/expire': { ...session, status: 'expired' },
    'POST billing_portal/sessions': portal, 'GET subscriptions/sub_1': sub, 'GET payment_intents/pi_1': pi, 'GET invoices/in_1': invoice,
    'GET invoice_payments': { data: [paid], has_more: false }, 'GET refunds/re_1': refund, 'GET disputes/dp_1': dispute,
  };
  const transport: Stripe.HttpClient = {
    getClientName: () => 'offline',
    async makeRequest(_host, _port, url, method, _headers, data) {
      const path = method + ' ' + url.slice(4).split('?')[0] + (url.includes('starting_after=') ? ' next' : '');
      requests.push({ path, payload: new URLSearchParams(data) });
      if (!mocks[path]) throw new Error('Missing offline fixture: ' + path);
      return {
        getStatusCode: () => 200, getHeaders: () => ({}), getRawResponse: () => ({}), toStream: () => undefined,
        toJSON: async () => structuredClone(mocks[path]),
      };
    },
  };
  const stripe = new Stripe(env.STRIPE_TEST_SECRET_KEY!, { httpClient: transport });
  app = Fastify();
  app.setErrorHandler((e, _req, reply) => {
    if (e instanceof DomainError) return reply.code(e.httpStatus).send({ error: e.code });
    return reply.code(e instanceof ZodError ? 400 : 500).send({ error: 'unexpected' });
  });
  await studioAuth(app, root as AppContainer);
  await billingStripeRoutes(app, root, transport);
  const headers = { cookie: 'studio=client', 'x-studio-action': '1' };
  const checkout = (input = { kind, requestId }) => app.inject({ method: 'POST', url: endpoint + '/checkout', headers, payload: input });
  const openPortal = () => app.inject({ method: 'POST', url: endpoint + '/portal', headers, payload: {} });
  const notify = (type: string, object: string, id: string, opts: { event?: string; tamper?: boolean; live?: boolean; account?: string; old?: boolean } = {}) => {
    const payload = JSON.stringify({
      id: opts.event ?? 'evt_' + randomUUID().replaceAll('-', ''), object: 'event', type,
      livemode: opts.live ?? false, account: opts.account, data: { object: { id, object } },
    }, null, 2) + '\n';
    const signature = stripe.webhooks.generateTestHeaderString({ secret: env.STRIPE_TEST_WEBHOOK_SECRET!, payload, timestamp: opts.old ? now - 900 : now });
    return app.inject({
      method: 'POST', url: endpoint + '/webhook',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      payload: opts.tamper ? payload.trim() : payload,
    });
  };
  const complete = async () => {
    const res = await checkout();
    expect(res.statusCode, res.body + JSON.stringify(requests)).toBe(200);
    session.status = 'complete';
    session.payment_status = 'paid';
  };
  const fund = (opts: Parameters<typeof notify>[3] = {}) => notify('checkout.session.completed', session.object, session.id, opts);
  const plan = () => stripePlan(db, memberId);
  const balance = () => db.$transaction(tx => ledgerBalance(tx, memberId));
  return { requests, memberId, requestId, checkout, openPortal, notify, complete, fund, plan, balance, price, customer, session, pi, sub, invoice, paid, period, refund, portal, mocks, transport };
}

describe('Stripe test mode', () => {
  it('limits checkout and portal to the signed-in buyer and configured price and return origins', async () => {
    const s = await fixture();
    expect((await app.inject({ method: 'GET', url: endpoint })).statusCode).toBe(401);
    expect((await s.checkout({ kind: 'topup', requestId: s.requestId, ...{ amount: 1 } })).statusCode).toBe(400);
    expect(s.requests).toHaveLength(0);
    expect((await s.checkout()).json()).toEqual({ url: s.session.url });
    expect((await s.checkout()).json()).toEqual({ url: s.session.url });
    const hosted = s.requests.filter(r => r.path === 'POST checkout/sessions');
    expect(hosted).toHaveLength(1);
    expect(hosted[0]!.payload.get('line_items[0][price]')).toBe(s.price.id);
    expect(hosted[0]!.payload.get('success_url')).toBe('https://studio.example/billing?checkout=success');
    expect((await s.openPortal()).json()).toEqual({ url: s.portal.url });
    s.portal.url = 'https://billing.stripe.com.evil.test/';
    expect((await s.openPortal()).statusCode).toBe(400);
    s.session.url = 'https://checkout.stripe.com@evil.test/checkout';
    expect((await s.checkout()).statusCode).toBe(400);
    expect(await db.billingLot.count()).toBe(0);
  });

  it('verifies the unmodified raw body and refuses stale, live, Connect, cross-studio and wrong-price data', async () => {
    const s = await fixture();
    await s.complete();
    const before = s.requests.length;
    for (const opts of [{ tamper: true }, { old: true }, { live: true }, { account: 'acct_elsewhere' }]) {
      expect((await s.fund(opts)).statusCode).toBe(400);
    }
    expect(s.requests.length).toBe(before);
    s.session.metadata.studioId = 'other';
    expect((await s.fund()).statusCode).toBe(400);
    s.session.metadata.studioId = env.STUDIO_ID;
    s.session.metadata.memberId = randomUUID();
    expect((await s.fund()).statusCode).toBe(400);
    s.session.metadata.memberId = s.memberId;
    s.price.id = 'price_wrong';
    expect((await s.fund()).statusCode).toBe(400);
    s.price.id = 'price_once';
    s.pi.customer = 'cus_other';
    expect((await s.fund()).statusCode).toBe(400);
    expect(await db.stripeTestEvent.count()).toBe(0);
    expect(await db.billingLot.count()).toBe(0);
  });

  it('applies exactly one deposit, retries an early refund, and reverses only successful refunds and lost disputes', async () => {
    const s = await fixture();
    await s.complete();
    const refund = () => s.notify('refund.created', 'refund', 're_1', { event: 'evt_re' });
    expect((await refund()).statusCode).toBe(409);
    const concurrent = await Promise.all([s.fund({ event: 'evt_a' }), s.fund({ event: 'evt_a' }), s.fund({ event: 'evt_b' })]);
    expect(concurrent.map(r => r.statusCode)).toEqual([200, 200, 200]);
    expect((await s.balance()).availableCents).toBe(1500);
    s.refund.status = 'pending';
    expect((await s.notify('refund.updated', 'refund', 're_1')).statusCode).toBe(200);
    expect((await s.balance()).availableCents).toBe(1500);
    s.refund.status = 'succeeded';
    expect((await refund()).statusCode).toBe(200);
    expect((await s.notify('refund.updated', 'refund', 're_1')).statusCode).toBe(200);
    expect((await s.balance()).availableCents).toBe(1000);
    expect((await s.notify('charge.dispute.closed', 'dispute', 'dp_1')).statusCode).toBe(200);
    expect((await s.balance()).availableCents).toBe(500);
    expect(await db.billingReceipt.count()).toBe(3);
  });

  it('does not grant money for open checkout, a subscription by itself, a wrong invoice line or an unconfirmed payment', async () => {
    const s = await fixture('monthly');
    expect((await s.checkout()).statusCode).toBe(200);
    expect((await s.fund()).statusCode).toBe(409);
    s.session.status = 'complete';
    expect((await s.fund()).statusCode).toBe(200);
    expect((await s.balance()).availableCents).toBe(0);
    const paid = () => s.notify('invoice.paid', 'invoice', s.invoice.id);
    const line = s.invoice.lines.data[0]!;
    line.pricing.price_details.price = 'price_elsewhere';
    expect((await paid()).statusCode).toBe(400);
    line.pricing.price_details.price = s.price.id;
    s.pi.status = 'requires_action';
    expect((await paid()).statusCode).toBe(400);
    expect(await db.billingLot.count()).toBe(0);
    expect((await s.plan()).status).toBe('past_due');
  });

  it('uses paid invoice periods, preserves prior credits after failed renewal and cancellation, and expires access', async () => {
    const s = await fixture('monthly');
    await s.complete();
    const paid = () => s.notify('invoice.paid', 'invoice', s.invoice.id);
    expect((await paid()).statusCode).toBe(200); // invoice delivered before checkout completion
    expect((await s.fund()).statusCode).toBe(200);
    expect((await paid()).statusCode).toBe(200);
    expect((await s.balance()).availableCents).toBe(5000);
    expect((await s.plan()).status).toBe('active');
    expect((await s.checkout({ kind: 'monthly', requestId: randomUUID() })).statusCode).toBe(409);
    const previousEnd = (await s.plan()).periodEnd;
    s.sub.status = 'past_due';
    expect((await s.notify('invoice.payment_failed', 'invoice', s.invoice.id)).statusCode).toBe(200);
    expect(await s.plan()).toEqual({ status: 'past_due', periodEnd: previousEnd });
    expect((await s.balance()).availableCents).toBe(5000);
    s.sub.status = 'active';
    s.sub.cancel_at_period_end = true;
    s.invoice.id = s.paid.invoice = 'in_2';
    s.invoice.billing_reason = 'subscription_cycle';
    s.pi.id = s.paid.payment.payment_intent = 'pi_2';
    s.period.start = s.period.end;
    s.period.end += 30 * 86400;
    s.mocks['GET invoices/in_2'] = s.invoice;
    s.mocks['GET payment_intents/pi_2'] = s.pi;
    expect((await paid()).statusCode).toBe(200);
    expect(await s.plan()).toEqual({ status: 'ending', periodEnd: new Date(s.period.end * 1000).toISOString() });
    expect((await s.balance()).availableCents).toBe(10000);
    await db.stripeTestCheckout.update({ where: { requestId: s.requestId }, data: { periodEnd: new Date(0) } });
    expect((await s.plan()).status).toBe('past_due');
    s.sub.status = 'canceled';
    expect((await s.notify('customer.subscription.deleted', 'subscription', 'sub_1')).statusCode).toBe(200);
    expect((await s.plan()).status).toBe('canceled');
    expect((await s.balance()).availableCents).toBe(10000);
  });

  it('allows pending accounts to cancel, expires open sessions and never acknowledges a missing deposit', async () => {
    const s = await fixture();
    expect((await s.checkout()).statusCode).toBe(200);
    await db.billingProfile.create({ data: { memberId: s.memberId, deletionRequestedAt: new Date() } });
    expect((await s.checkout()).statusCode).toBe(409);
    expect((await s.openPortal()).statusCode).toBe(200);
    await db.billingProfile.update({ where: { memberId: s.memberId }, data: { closingAt: new Date() } });
    expect((await s.openPortal()).statusCode).toBe(409);
    await closeStripeAccount(root, s.memberId, s.transport);
    expect(s.requests.map(r => r.path)).toContain('POST checkout/sessions/cs_test_1/expire');
    expect(s.requests.at(-1)?.path).toBe('DELETE customers/cus_1');
    s.session.status = 'complete';
    s.session.payment_status = 'paid';
    expect((await s.fund()).statusCode).toBe(409);
    expect(await db.billingLot.count()).toBe(0);
  });

  it('fences a paid checkout until its missing webhook can be retried after preflight', async () => {
    const s = await fixture();
    await s.complete();
    await db.stripeTestCheckout.update({ where: { requestId: s.requestId }, data: { checkoutExpiresAt: new Date(1) } });
    await db.billingProfile.create({ data: { memberId: s.memberId, deletionRequestedAt: new Date(), closingAt: new Date() } });
    expect((await s.fund({ event: 'evt_delayed' })).statusCode).toBe(409);
    await expect(closeStripeAccount(root, s.memberId, s.transport)).rejects.toMatchObject({ code: 'STRIPE_PENDING' });
    expect(s.requests.some(r => r.path.startsWith('DELETE'))).toBe(false);
    expect(await db.billingProfile.findUnique({ where: { memberId: s.memberId } })).toMatchObject({ closingAt: null, deletionRequestedAt: expect.any(Date) });
    expect((await s.fund({ event: 'evt_delayed' })).statusCode).toBe(200);
    expect((await s.balance()).availableCents).toBe(1500);
  });

  it('checks older payment pages and preserves the fence when DELETE has an uncertain result', async () => {
    const s = await fixture();
    await s.checkout();
    await db.billingProfile.create({ data: { memberId: s.memberId, deletionRequestedAt: new Date(), closingAt: new Date() } });
    s.mocks['GET payment_intents'] = { data: [{ ...s.pi, id: 'pi_latest', status: 'canceled' }], has_more: true };
    s.mocks['GET payment_intents next'] = { data: [s.pi], has_more: false };
    await expect(closeStripeAccount(root, s.memberId, s.transport)).rejects.toMatchObject({ code: 'STRIPE_PENDING' });
    expect(s.requests.some(r => r.path === 'GET payment_intents next')).toBe(true);
    expect(s.requests.some(r => r.path.startsWith('DELETE'))).toBe(false);
    await db.billingProfile.update({ where: { memberId: s.memberId }, data: { closingAt: new Date() } });
    s.mocks['GET payment_intents'] = { data: [], has_more: false };
    delete s.mocks['DELETE customers/cus_1'];
    await expect(closeStripeAccount(root, s.memberId, s.transport)).rejects.toMatchObject({ code: 'STRIPE_UNAVAILABLE' });
    expect((await db.billingProfile.findUnique({ where: { memberId: s.memberId } }))?.closingAt).toBeInstanceOf(Date);
  });

  it('checks Stripe before replacing a locally expired checkout or duplicating an active monthly plan', async () => {
    const s = await fixture('monthly');
    await s.complete();
    await db.stripeTestCheckout.update({ where: { requestId: s.requestId }, data: { checkoutExpiresAt: new Date(10) } });
    const another = () => s.checkout({ kind: 'monthly', requestId: randomUUID() });
    expect((await another()).json()).toMatchObject({ error: 'STRIPE_PENDING' });
    s.mocks['GET subscriptions'] = { data: [s.sub], has_more: false };
    expect((await another()).json()).toMatchObject({ error: 'PLAN_EXISTS' });
    expect(s.requests.filter(r => r.path === 'POST checkout/sessions')).toHaveLength(1);
  });
});
