import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { reserveOrder, settleOrder } from './billing-ledger.ts';
import { assertStudioBinding } from './studio-binding.ts';

const db = useTestDatabase();
const token = () => randomBytes(24).toString('hex');
const password = token();
const env = {
  NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-billing-build',
  STUDIO_KIND: 'customer', STUDIO_ID: 'lighthouse', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
  STUDIO_BOOTSTRAP_EMAIL: 'producer@example.org', STUDIO_BOOTSTRAP_TOKEN: token(),
};
const stripe = {
  ...env, STUDIO_BILLING: 'stripe_test', STUDIO_PUBLIC_URL: 'https://studio.example.org',
  STRIPE_TEST_SECRET_KEY: 'sk_test_' + token(), STRIPE_TEST_WEBHOOK_SECRET: 'whsec_' + token(),
  STRIPE_TEST_TOPUP_PRICE_ID: 'price_topup', STRIPE_TEST_MONTHLY_PRICE_ID: 'price_monthly',
  STRIPE_TEST_TOPUP_CENTS: '5500', STRIPE_TEST_MONTHLY_CENTS: '39900',
};
const root = '/api/billing';
let c: AppContainer;
let app: FastifyInstance;
type Account = { id: string; cookie: string };
const call = (user: Account, url: string, data?: object, method: 'GET' | 'POST' | 'DELETE' | 'PATCH' = data ? 'POST' : 'GET') =>
  app.inject({ url, method, ...(data ? { payload: data } : {}), headers: { cookie: user.cookie, 'x-studio-action': '1' } });
const observer = { cookie: '', id: '' };
async function accept(invitation: string) {
  const res = await call(observer, '/api/studio/accept', { token: invitation, name: 'Client', password });
  expect(res.statusCode, res.body).toBe(200);
  return { id: res.json().user.id as string, cookie: String(res.headers['set-cookie']).split(';')[0]! };
}
async function open(settings: Record<string, string> = env) {
  const config = parseEnv(settings);
  await assertStudioBinding(db, config);
  c = createContainer(config, pino({ level: 'silent' }), { db });
  app = await buildApp(c);
  return accept(settings.STUDIO_BOOTSTRAP_TOKEN!);
}
async function invite(owner: Account, role = 'CLIENT') {
  const result = await call(owner, '/api/studio/invites', { email: randomUUID() + '@example.org', role });
  expect(result.statusCode, result.body).toBe(200);
  return accept(result.json().token);
}
async function read(user: Account) {
  const result = await call(user, root);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.headers['cache-control']).toContain('no-store');
  return result.json().accounts;
}
const sim = (owner: Account, buyer: Account, action: string, receiptId?: string) =>
  call(owner, root + '/sandbox', { action, requestId: randomUUID(), memberId: buyer.id, receiptId, expectedAmountCents: receiptId ? 5000 : undefined });
const brief = { kind: 'SAMPLE', targetSeconds: 30, style: 'Pencil', brief: 'A short excerpt for a pilot episode' };
afterEach(async () => { await app?.close(); await c?.close(); });

describe('prepaid studio through the complete HTTP app', () => {
  it('keeps the production owner out of billing and pins the test funding source', async () => {
    expect(() => parseEnv({ ...env, STUDIO_KIND: 'owner' })).toThrow('STUDIO_BILLING');
    expect(() => parseEnv({ ...stripe, STRIPE_TEST_SECRET_KEY: 'sk_live_invalid' })).toThrow('STRIPE_TEST_SECRET_KEY');
    expect(() => parseEnv({ ...stripe, STUDIO_PUBLIC_URL: 'https://studio.example.org/?next=x' })).toThrow('STUDIO_PUBLIC_URL');
    const owner = await open({ ...env, STUDIO_BILLING: 'off' });
    expect((await call(owner, root)).statusCode).toBe(404);
    expect((await call(owner, '/api/studio/invites', { role: 'CLIENT', email: 'client@example.org' })).statusCode).toBe(403);
    await assertStudioBinding(db, parseEnv(env));
    await assertStudioBinding(db, parseEnv({ ...env, STUDIO_BILLING: 'off' }));
    await expect(assertStudioBinding(db, parseEnv(stripe))).rejects.toThrow('another ledger');
  });

  it('quotes only the server format and holds the last studio slot for one client at a time', async () => {
    const offer = { style: 'Paper cutouts', sampleCents: 1800, episodeCents: 32000, episodeMinutes: 20, revisionLimit: 1, deliveryDays: 4 };
    const owner = await open({ ...env, STUDIO_STANDARD_OFFER: JSON.stringify(offer) });
    const url = root + '/orders';
    const buyers: [Account, Account] = [await invite(owner), await invite(owner)];
    const [first] = buyers;
    const standard = { kind: 'SAMPLE', brief: brief.brief, standard: true };
    expect((await call(first, url)).json().standardOffer).toEqual(offer);
    expect((await call(first, url, { ...standard, priceCents: 1 })).statusCode).toBe(400);
    expect((await call(first, url, { ...standard, style: 'Custom' })).statusCode).toBe(400);
    expect((await call(first, url, brief)).json().status).toBe('REQUESTED');
    expect((await call(first, url, { ...standard, kind: 'EPISODE' })).json()).toMatchObject({
      status: 'QUOTED', style: offer.style, targetSeconds: 1200, priceCents: offer.episodeCents, revisionLimit: 1, deliveryDays: 4,
    });
    const orders = await Promise.all(buyers.map(async buyer => {
      const order = (await call(buyer, url, standard)).json();
      expect(order).toMatchObject({ status: 'QUOTED', style: offer.style, targetSeconds: 30, priceCents: 1800, quoteVersion: 1 });
      await sim(owner, buyer, 'TOP_UP');
      return { buyer, path: url + '/' + order.id };
    }));
    expect(await db.billingReservation.count()).toBe(0);
    const results = await Promise.all(orders.map(({ buyer, path }) => call(buyer, path + '/accept', { quoteVersion: 1 })));
    expect(results.map(v => v.statusCode).sort()).toEqual([200, 409]);
    const winner = results.findIndex(v => v.statusCode === 200);
    const current = orders[winner]!;
    const waiting = orders[1 - winner]!;
    expect((await read(waiting.buyer))[0]).toMatchObject({ availableCents: 5000, reservedCents: 0 });
    await call(current.buyer, current.path + '/cancel', { reason: 'Rescheduling' });
    expect((await call(waiting.buyer, waiting.path + '/accept', { quoteVersion: 1 })).statusCode).toBe(200);
    expect(await db.job.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
  });

  it('only accepts a verified webhook through the cookie-free endpoint, without making an external call', async () => {
    const owner = await open(stripe);
    await expect(assertStudioBinding(db, parseEnv({ ...stripe, STRIPE_TEST_MONTHLY_CENTS: '49800' }))).rejects.toThrow('original prices');
    await assertStudioBinding(db, parseEnv({ ...stripe, STRIPE_TEST_SECRET_KEY: 'sk_test_' + token() }));
    const client = await invite(owner);
    for (const path of ['/stripe', '/stripe/checkout', '/stripe/portal']) {
      const res = await call(observer, root + path, path === '/stripe' ? undefined : {});
      expect(res.statusCode).toBe(401);
    }
    const bad = await app.inject({ url: root + '/stripe/webhook', method: 'POST', payload: { type: 'invoice.paid', livemode: false } });
    expect(bad.statusCode, bad.body).toBe(400);
    expect((await call(client, root + '/stripe')).json()).toMatchObject({ topupCents: 5500, monthlyCents: 39900, portalAvailable: false });
    expect((await sim(owner, client, 'TOP_UP')).statusCode).toBe(404);
    expect(await db.billingLot.count()).toBe(0);
  });

  it('separates buyers from staff, media and other clients, and applies a repeated test payment once', async () => {
    const owner = await open();
    const first = await invite(owner);
    const second = await invite(owner);
    for (const role of ['PRODUCER', 'REVIEWER']) {
      const staff = await invite(owner, role);
      expect((await call(staff, root)).statusCode).toBe(403);
      expect((await call(staff, root + '/orders')).statusCode).toBe(403);
    }
    for (const path of ['/api/projects', '/api/channels', '/api/inbox', '/api/studio/reviews', '/api/studio/team', '/api/studio/operations']) {
      expect((await call(first, path)).statusCode, path).toBe(403);
    }
    expect((await call(first, '/api/health')).json()).toEqual({ status: 'ok' });
    expect((await call(owner, '/api/studio/members/' + owner.id.toUpperCase(), { active: false }, 'PATCH')).statusCode).toBe(409);
    expect((await call(owner, '/api/studio/members/' + first.id, { role: 'OWNER' }, 'PATCH')).statusCode).toBe(409);
    expect((await sim(first, first, 'TOP_UP')).statusCode).toBe(403);
    const request = { memberId: first.id, requestId: randomUUID(), action: 'TOP_UP' };
    const both = await Promise.all([call(owner, root + '/sandbox', request), call(owner, root + '/sandbox', request)]);
    expect(both.map(v => v.json().applied).sort()).toEqual([false, true]);
    expect((await call(owner, root + '/sandbox', { ...request, action: 'MONTHLY' })).statusCode).toBe(409);
    expect((await read(owner)).length).toBe(2);
    expect(await read(second)).toMatchObject([{ id: second.id, availableCents: 0, receipts: [] }]);
    const [account] = await read(first);
    expect(account.availableCents).toBe(5000);
    expect((await sim(owner, second, 'REFUND', account.receipts[0].id)).statusCode).toBe(409);
    expect((await sim(owner, first, 'REFUND', account.receipts[0].id)).statusCode).toBe(200);
    expect((await read(first))[0].availableCents).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
  });

  it('quotes a partial refund from remaining funds and refuses a stale or replayed amount', async () => {
    const owner = await open();
    const user = await invite(owner);
    await sim(owner, user, 'TOP_UP');
    const receiptId = (await read(user))[0].receipts[0].id;
    const order = { memberId: user.id, orderId: randomUUID(), amountCents: 1800 };
    await db.$transaction(tx => reserveOrder(tx, order));
    expect((await read(owner))[0].refundablePayments).toEqual([]);
    await db.$transaction(tx => settleOrder(tx, order));
    expect((await read(owner))[0].refundablePayments).toMatchObject([{ receiptId, amountCents: 3200 }]);
    const payload = { requestId: randomUUID(), memberId: user.id, receiptId, action: 'REFUND', expectedAmountCents: 3200 };
    const submit = (expectedAmountCents: number) => call(owner, root + '/sandbox', { ...payload, expectedAmountCents });
    expect((await submit(5000)).statusCode).toBe(409);
    expect((await submit(3200)).json()).toEqual({ applied: true });
    expect((await submit(3200)).json()).toEqual({ applied: false });
    expect((await submit(3000)).statusCode).toBe(409);
    expect((await read(user))[0]).toMatchObject({ availableCents: 0, owedCents: 0 });
  });

  it('uses one allowance per cycle, keeps paid time through cancellation and grants nothing on failure', async () => {
    const owner = await open();
    const user = await invite(owner);
    expect((await sim(owner, user, 'FAIL')).statusCode).toBe(200);
    expect((await read(user))[0]).toMatchObject({ availableCents: 0, plan: { status: 'past_due' } });
    const responses = await Promise.all([sim(owner, user, 'MONTHLY'), sim(owner, user, 'MONTHLY')]);
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect((await sim(owner, user, 'CANCEL')).statusCode).toBe(200);
    const [period] = await read(user);
    expect(period).toMatchObject({ availableCents: 20000, plan: { status: 'ending', periodEnd: period.nextExpiry } });
    await db.billingLot.updateMany({ data: { expiresAt: new Date(0) } });
    await db.billingProfile.updateMany({ data: { sandboxPeriodEnd: new Date(0) } });
    expect((await read(user))[0]).toMatchObject({ availableCents: 0, plan: { status: 'canceled' } });
  });

  it('exports only the buyer’s records and requires a password, cleared funds and staff confirmation to close', async () => {
    const owner = await open();
    const user = await invite(owner);
    const other = await invite(owner);
    const created = await call(user, root + '/orders', brief);
    expect(created.statusCode, created.body).toBe(201);
    const order = created.json();
    await sim(owner, user, 'TOP_UP');
    const report = await call(user, root + '/export');
    expect(report.headers['content-disposition']).toContain('studio-account.json');
    expect(report.json().orders[0]).toMatchObject({ id: order.id, brief: brief.brief });
    expect(report.json().receipts).toHaveLength(1);
    expect(report.body).not.toMatch(/passwordHash|operationKey|operatorCostCents|storageKey|paymentId/);
    expect((await call(other, root + '/export')).json().orders).toEqual([]);
    expect((await call(user, root + '/deletion', { password: token() })).statusCode).toBe(403);
    expect((await call(user, root + '/deletion', { password })).statusCode).toBe(200);
    expect((await call(user, root + '/orders', brief)).statusCode).toBe(409);
    expect((await call(user, root + '/deletion', undefined, 'DELETE')).statusCode).toBe(200);
    const close = () => call(owner, root + '/deletion/' + user.id, { confirm: true });
    expect((await close()).statusCode).toBe(409);
    await call(user, root + '/deletion', { password });
    expect((await close()).statusCode).toBe(409);
    expect((await sim(owner, user, 'REFUND', report.json().receipts[0].id)).statusCode).toBe(200);
    expect((await close()).statusCode).toBe(409);
    expect((await call(user, root + '/orders/' + order.id + '/cancel', { reason: 'No longer needed' })).statusCode).toBe(200);
    await db.billingProfile.update({ where: { memberId: user.id }, data: { closingAt: new Date() } });
    expect((await close()).statusCode).toBe(409);
    await db.billingProfile.update({ where: { memberId: user.id }, data: { closingAt: new Date(0) } });
    expect((await close()).statusCode).toBe(200);
    expect((await call(user, root)).statusCode).toBe(401);
    expect((await call(owner, '/api/studio/members/' + user.id, { active: true }, 'PATCH')).statusCode).toBe(403);
    expect((await db.billingOrder.findUniqueOrThrow({ where: { id: order.id } })).brief).toBe('[removed]');
    expect((await db.studioMember.findUniqueOrThrow({ where: { id: user.id } })).active).toBe(false);
    expect(await db.billingReceipt.count()).toBe(2);
    expect(await db.job.count()).toBe(0);
  });
});
