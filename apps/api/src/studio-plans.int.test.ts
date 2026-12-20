import { randomUUID } from 'node:crypto';
import type { StudioPlansView } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { billingAudit } from './billing-audit.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { mediaTarget } from './studio-availability.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';
import { planCapacity, renewPlans } from './studio-plans.ts';

const db = useTestDatabase();
const root = '/api/billing/plans';
const [buyer, other, owner] = [randomUUID(), randomUUID(), randomUUID()] as const;
const offer = { style: 'Illustrated', episodeMinutes: 2, episodeCents: 3200, sampleCents: 500, deliveryDays: 4, revisionLimit: 1 };
const config = {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-membership-build',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'membership-test', STUDIO_BILLING: 'sandbox',
  STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REQUIRE_RIGHTS: 'true',
  STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
  STUDIO_ORDER_LIMIT: '4', STUDIO_RESERVED_SLOTS: '1', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
  STUDIO_COST_PER_MINUTE_CENTS: '400', STUDIO_ORDER_CAP_CENTS: '500', STUDIO_MONTHLY_CAP_CENTS: '5000',
  STUDIO_CALL_CAP_CENTS: '1000', STUDIO_STOREFRONT: 'open', STUDIO_PLAN_CAPACITY: '12',
  STUDIO_PLAN_PROTECTED: '2', STUDIO_PLAN_RECOVERY: '2', STUDIO_PLAN_GRACE_DAYS: '7',
};
let app: FastifyInstance;
let c: AppContainer;

function call(id: string, payload?: object, url = root, expectedMember = id) {
  return app.inject({
    url, method: payload ? 'POST' : 'GET',
    headers: { cookie: 'studio=' + id, 'x-studio-action': '1', 'x-studio-member': expectedMember },
    ...(payload && { payload }),
  });
}
async function read(payload?: object, id: string = buyer) {
  const response = await call(id, payload);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<StudioPlansView>();
}
const action = (action: string, version: number, extra = {}) => ({ requestId: randomUUID(), action, version, ...extra });
const creator = { tier: 'creator', amountCents: 6400 };
const growth = { tier: 'growth', amountCents: 12800 };
const start = () => action('start', 0, creator);
const trigger = async (memberId: string = buyer) => {
  await db.studioPlan.update({ where: { memberId }, data: { periodEnd: new Date(0) } });
  return renewPlans(c);
};

beforeEach(async () => {
  const env = parseEnv(config);
  await assertStudioBinding(db, env);
  for (const id of [buyer, other, owner]) {
    await db.studioMember.create({ data: {
      id, email: id + '@example.test', role: id === owner ? 'OWNER' : 'CLIENT', name: 'Test', passwordHash: 'unused',
      sessions: { create: { tokenHash: tokenHash(id), expiresAt: new Date(Date.now() + 300_000) } },
    } });
  }
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
});
afterEach(async () => { await app?.close(); await c?.close(); });

describe('isolated customer memberships', () => {
  it('requires the authenticated client and confirmed terms, replays a lost response, and keeps immutable grant expiry', async () => {
    expect((await call(owner)).statusCode).toBe(403);
    expect((await call(buyer, start(), root, other)).statusCode).toBe(401);
    expect((await call(buyer, { ...start(), amountCents: 6399 })).statusCode).toBe(409);
    const begin = start();
    const views = await Promise.all([read(begin), read(begin)]);
    expect(views[0]).toEqual(views[1]);
    const [p] = views;
    expect(p).toMatchObject({ version: 1, tier: 'creator', slots: 2, availableCents: 6400, monthlyAvailableCents: 6400 });
    const lot = await db.billingLot.findFirstOrThrow();
    expect(+lot.expiresAt! - Date.parse(p.periodEnd!)).toBe(7 * 86_400_000);
    expect((await call(other, begin)).statusCode).toBe(409);
    expect((await call(buyer, { ...begin, ...growth })).statusCode).toBe(409);
    expect((await call(buyer, start())).statusCode).toBe(409);
    expect(await read(undefined, other)).toMatchObject({ status: 'none', availableCents: 0, events: [] });
    expect(await db.billingReceipt.count()).toBe(1);
    expect(await db.billingReservation.count()).toBe(0);
    expect(await db.orderProduction.count()).toBe(0);
    expect((await billingAudit(db)).issueCount).toBe(0);
  });

  it('requires durable, reachable storage before selling a public rehearsal or accepting its quote', async () => {
    // Keep the test sessions and providers, then exercise the production intake policy.
    c.env.NODE_ENV = 'production';
    const status = c.connectivity.current();
    c.connectivity.current = () => ({ ...status, storage: 'ok' });
    const seenAt = new Date(Date.now() - 1000);
    await db.studioHeartbeat.createMany({ data: ['worker', 'scheduler'].map(role => ({ id: role, role, startedAt: seenAt, seenAt })) });
    const capacity = () => db.$transaction(tx => planCapacity(tx, c.env, c.connectivity.current().storage));
    const quote = await call(buyer, { kind: 'SAMPLE', standard: true, brief: 'A tide pool.' }, '/api/billing/orders');
    expect(quote.statusCode, quote.body).toBe(201);
    const orderId = quote.json().id;
    const topup = action('topup', 0, { orderId, quoteVersion: 1, amountCents: 500 });
    const accept = () => call(buyer, { quoteVersion: 1, rights: true }, '/api/billing/orders/' + orderId + '/accept');
    expect(await capacity()).toBe(0);
    expect((await call(buyer, topup)).statusCode).toBe(409);
    const health = await call(owner, undefined, '/api/billing/orders/health');
    expect(health.json().checks).toContainEqual(expect.objectContaining({ label: 'Durable media storage', state: 'blocked' }));
    c.env.STORAGE_PROVIDER = 's3';
    c.env.S3_ENDPOINT = 'https://media.example.test';
    c.env.S3_BUCKET = 'customer-test';
    c.connectivity.current = () => ({ ...status, storage: 'error' });
    expect((await read()).offers[0]?.availability).toBe('blocked');
    expect((await call(other, start())).statusCode).toBe(409);
    expect((await call(buyer, topup)).statusCode).toBe(409);
    expect((await call(owner, undefined, '/api/billing/growth')).json().capacity.available).toBe(0);
    expect(await db.billingLot.count()).toBe(0);

    c.connectivity.current = () => ({ ...status, storage: 'ok' });
    expect(await capacity()).toBe(0);
    await db.studioHeartbeat.updateMany({ data: { mediaTarget: mediaTarget(c.env, 'ok') } });
    expect(await capacity()).toBe(8);
    expect(await read(topup)).toMatchObject({ availableCents: 500 });
    c.connectivity.current = () => ({ ...status, storage: 'error' });
    expect((await accept()).statusCode).toBe(409);
    expect(await db.billingReservation.count()).toBe(0);
    expect(await db.orderProduction.count()).toBe(0);
    c.connectivity.current = () => ({ ...status, storage: 'ok' });
    expect((await accept()).statusCode).toBe(200);
  });

  it('rechecks worker and scheduler freshness after funding and permits replays during an outage', async () => {
    c.env.NODE_ENV = 'production';
    c.env.STUDIO_STOREFRONT = 'beta';
    c.env.STORAGE_PROVIDER = 's3';
    c.env.S3_ENDPOINT = 'https://media.example.test';
    c.env.S3_BUCKET = 'customer-test';
    const status = c.connectivity.current();
    c.connectivity.current = () => ({ ...status, storage: 'ok' });
    const seenAt = new Date(Date.now() - 1000);
    await db.studioHeartbeat.createMany({ data: ['preview', 'scheduler'].map(role => ({ id: role, role, startedAt: seenAt, seenAt, mediaTarget: mediaTarget(c.env, 'ok') })) });
    expect((await read()).blockedReason).toMatch(/temporarily unavailable/);
    const begin = start();
    expect((await call(buyer, begin)).statusCode).toBe(409);
    await db.studioHeartbeat.create({ data: { id: 'worker', role: 'worker', startedAt: seenAt, seenAt, mediaTarget: mediaTarget(c.env, 'ok') } });
    expect(await read(begin)).toMatchObject({ status: 'active', availableCents: 6400 });
    const quote = await call(buyer, { kind: 'SAMPLE', standard: true, brief: 'A tide pool.' }, '/api/billing/orders');
    const accept = () => call(buyer, { quoteVersion: 1, rights: true }, '/api/billing/orders/' + quote.json().id + '/accept');
    for (const id of ['worker', 'scheduler']) {
      await db.studioHeartbeat.update({ where: { id }, data: { seenAt: new Date(0) } });
      expect((await accept()).statusCode).toBe(409);
      expect((await call(other, start())).statusCode).toBe(409);
      await db.studioHeartbeat.update({ where: { id }, data: { seenAt } });
    }
    expect(await db.billingReservation.count()).toBe(0);
    expect(await db.orderProduction.count()).toBe(0);
    expect((await accept()).statusCode).toBe(200);
    await db.studioHeartbeat.deleteMany();
    expect((await accept()).statusCode).toBe(200);
    expect(await read(begin)).toMatchObject({ version: 1, status: 'active', reservedCents: 500 });
    expect(await db.billingLot.count()).toBe(1);
    expect(await db.billingReservation.count()).toBe(1);
    expect(await db.orderProduction.count()).toBe(1);
  });

  it('preserves active renewals and allows pause and cancellation during a temporary production outage', async () => {
    await read(start());
    c.env.NODE_ENV = 'production';
    expect((await call(buyer, action('change', 1, growth))).statusCode).toBe(409);
    expect(await trigger()).toBe(1);
    expect(await read()).toMatchObject({ version: 2, status: 'active', tier: 'creator' });
    expect(await read(action('pause', 2))).toMatchObject({ status: 'pausing' });
    expect(await read(action('cancel', 3))).toMatchObject({ status: 'ending' });
    expect(await trigger()).toBe(1);
    expect(await read()).toMatchObject({ status: 'canceled' });
    expect(await db.billingLot.count()).toBe(2);
  });

  it('allows only one sale of the last capacity, holds the full period and never automatically charges waitlisted buyers', async () => {
    c.env.STUDIO_PLAN_CAPACITY = 6;
    const eligible = () => db.$transaction(tx => planCapacity(tx, c.env, c.connectivity.current().storage));
    expect(await eligible()).toBe(2);
    const responses = await Promise.all([call(buyer, start()), call(other, start())]);
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const [winner, waiting] = responses[0].statusCode === 200 ? [buyer, other] : [other, buyer];
    expect(await eligible()).toBe(0);
    expect(await read(action('waitlist', 0, creator), waiting)).toMatchObject({ status: 'waitlist', availableCents: 0 });
    await read(action('cancel', 1, { feedback: 'I need a different format.' }), winner);
    expect(await eligible()).toBe(0);
    expect(await trigger(winner)).toBe(1);
    expect(await eligible()).toBe(2);
    expect(await renewPlans(c)).toBe(0);
    expect((await read(undefined, waiting)).status).toBe('waitlist');
    expect(await db.billingLot.count()).toBe(1);
    expect((await read(action('start', 1, creator), waiting)).status).toBe('active');
  });

  it('keeps existing monthly commitments when personal deadlines leave no slots for new sales', async () => {
    await read(start());
    await db.studioDeadline.createMany({ data: [1, 2, 3, 4].map(i => ({
      title: 'Private ' + i, minutes: 30, dueAt: new Date(Date.now() + i * 3_600_000), createdBy: owner,
    })) });
    expect(await db.$transaction(tx => planCapacity(tx, c.env, c.connectivity.current().storage))).toBe(0);
    expect((await call(other, start())).statusCode).toBe(409);
    expect((await call(buyer, action('change', 1, growth))).statusCode).toBe(409);
    expect(await trigger()).toBe(1);
    expect(await read()).toMatchObject({ version: 2, tier: 'creator', status: 'active' });
    expect(await db.billingLot.count()).toBe(2);
  });

  it('blocks sales or reapproval outside studio limits and never renews a changed price silently', async () => {
    c.env.STUDIO_MONTHLY_CAP_CENTS = 999;
    expect((await read()).offers[0]?.availability).toBe('full');
    c.env.STUDIO_MONTHLY_CAP_CENTS = 5000;
    c.env.STUDIO_COST_PER_MINUTE_CENTS = 800;
    expect((await read()).offers).toEqual([]);
    expect((await call(buyer, start())).statusCode).toBe(409);
    c.env.STUDIO_COST_PER_MINUTE_CENTS = 400;
    await read(start());
    c.env.STUDIO_STANDARD_OFFER = { ...offer, episodeCents: 3300 };
    expect(await trigger()).toBe(1);
    expect((await read()).stoppedRenewal).toMatchObject({ reason: 'terms', tier: 'creator' });
    expect(await read()).toMatchObject({ status: 'paused', version: 2 });
    expect((await call(buyer, action('resume', 2, creator))).statusCode).toBe(409);
    expect(await db.billingLot.count()).toBe(1);
    const paid = await read(action('resume', 2, { ...creator, amountCents: 6600 }));
    expect(paid).toMatchObject({ priceCents: 6600, status: 'active' });
    expect(await db.billingLot.count()).toBe(2);
  });

  it('reserves upgrades and applies downgrades only on renewal, preserving funds through pause or cancellation', async () => {
    const capacity = () => db.$transaction(tx => planCapacity(tx, c.env, c.connectivity.current().storage));
    await read(start());
    expect(await capacity()).toBe(6);
    expect(await read(action('change', 1, growth))).toMatchObject({ nextTier: 'growth', tier: 'creator', availableCents: 6400 });
    expect(await capacity()).toBe(4);
    await db.studioPlan.update({ where: { memberId: buyer }, data: { periodEnd: new Date(0) } });
    expect((await Promise.all([renewPlans(c), renewPlans(c)])).sort()).toEqual([0, 1]);
    expect(await read()).toMatchObject({ version: 3, tier: 'growth', nextTier: null, availableCents: 19200 });
    await read(action('change', 3, creator));
    expect(await capacity()).toBe(4);
    await trigger();
    expect(await capacity()).toBe(6);
    expect(await read(action('pause', 5))).toMatchObject({ status: 'pausing' });
    expect(await read(action('resume', 6, creator))).toMatchObject({ status: 'active' });
    await read(action('pause', 7));
    await trigger();
    expect(await read()).toMatchObject({ status: 'paused', version: 9, stoppedRenewal: null });
    expect(await capacity()).toBe(8);
    await read(action('cancel', 9));
    expect(await read()).toMatchObject({ status: 'canceled', availableCents: 25600 });
    expect(await db.billingLot.count()).toBe(3);
  });

  it('simulates one failed invoice, handles customer recovery and performs a single automatic retry', async () => {
    await read(start());
    await read(action('fail_next', 1));
    await trigger();
    expect(await read()).toMatchObject({ status: 'past_due', version: 3, failures: 1, failNext: false });
    expect(await db.billingLot.count()).toBe(1);
    expect(await renewPlans(c)).toBe(0);
    const retry = action('retry', 3, creator);
    expect(await read(retry)).toMatchObject({ status: 'active', retryAt: null, failures: 0 });
    await read(retry);
    expect(await db.billingLot.count()).toBe(2);
    await read(action('fail_next', 4));
    await trigger();
    await db.studioPlan.update({ where: { memberId: buyer }, data: { retryAt: new Date(0) } });
    expect(await renewPlans(c)).toBe(1);
    expect(await renewPlans(c)).toBe(0);
    expect(await db.billingLot.count()).toBe(3);
    expect((await billingAudit(db)).issueCount).toBe(0);
  });

  it('blocks renewal on an account hold and still allows cancellation when intake closes', async () => {
    await read(start());
    await db.studioMember.update({ where: { id: buyer }, data: { ordersBlocked: true } });
    await trigger();
    expect((await read()).stoppedRenewal?.reason).toBe('account');
    expect(await read()).toMatchObject({ status: 'paused', version: 2 });
    expect((await call(buyer, action('resume', 2, creator))).statusCode).toBe(409);
    await db.studioBinding.update({ where: { slot: 1 }, data: { intakeClosed: true } });
    expect(await read(action('cancel', 2))).toMatchObject({ status: 'canceled' });
    expect((await call(other, start())).statusCode).toBe(409);
    expect(await db.billingLot.count()).toBe(1);
  });

  it('funds exactly the current shortfall without accepting a quote or starting production', async () => {
    const quote = await call(buyer, { kind: 'SAMPLE', standard: true, brief: 'A tide pool.' }, '/api/billing/orders');
    expect(quote.statusCode, quote.body).toBe(201);
    const orderId = quote.json().id;
    const extra = { orderId, quoteVersion: 1, amountCents: 500 };
    expect((await read()).shortfalls[0]).toMatchObject(extra);
    const topup = action('topup', 0, extra);
    expect((await call(other, topup)).statusCode).toBe(409);
    expect((await call(buyer, { ...topup, amountCents: 501 })).statusCode).toBe(409);
    expect((await call(buyer, { ...topup, quoteVersion: 2 })).statusCode).toBe(409);
    c.env.STUDIO_MONTHLY_CAP_CENTS = 100;
    expect((await call(buyer, topup)).statusCode).toBe(409);
    expect(await db.billingLot.count()).toBe(0);
    c.env.STUDIO_MONTHLY_CAP_CENTS = 5000;
    await Promise.all([read(topup), read(topup)]);
    expect((await call(buyer, action('topup', 0, extra))).statusCode).toBe(409);
    expect(await read()).toMatchObject({ availableCents: 500, monthlyAvailableCents: 0, shortfalls: [] });
    expect(await db.billingLot.count()).toBe(1);
    expect(await db.billingReservation.count()).toBe(0);
    expect(await db.orderProduction.count()).toBe(0);
    expect((await db.billingOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('QUOTED');
  });

  it('disallows overlapping manual funding and reconciles a full owner refund against only its own period', async () => {
    await read(start());
    const simulate = (action: string, extra = {}) => call(owner, {
      requestId: randomUUID(), action, memberId: buyer, ...extra,
    }, '/api/billing/sandbox');
    expect((await simulate('MONTHLY')).statusCode).toBe(409);
    expect((await simulate('CANCEL')).statusCode).toBe(409);
    const original = await db.billingReceipt.findFirstOrThrow({ where: { memberId: buyer } });
    const refund = await simulate('REFUND', { receiptId: original.id, expectedAmountCents: 6400 });
    expect(refund.statusCode, refund.body).toBe(200);
    expect(await read()).toMatchObject({ status: 'canceled', availableCents: 0 });
    expect(await renewPlans(c)).toBe(0);
    expect((await billingAudit(db)).issueCount).toBe(0);
  });

  it('explains an unfunded switch once, keeps the order hold and resumes only on explicit confirmation', async () => {
    await read(start());
    await read(action('change', 1, growth));
    const quote = await call(buyer, { kind: 'SAMPLE', standard: true, brief: 'Coral reef.' }, '/api/billing/orders');
    const path = '/api/billing/orders/' + quote.json().id;
    expect((await call(buyer, { quoteVersion: 1, rights: true }, path + '/accept')).statusCode).toBe(200);
    await db.studioPlan.update({ where: { memberId: buyer }, data: { periodEnd: new Date(0) } });
    c.env.STUDIO_MONTHLY_CAP_CENTS = 999;
    expect((await Promise.all([renewPlans(c), renewPlans(c)])).sort()).toEqual([0, 1]);
    const paused = await read();
    expect(paused).toMatchObject({ status: 'paused', tier: 'creator', version: 3, reservedCents: 500,
      availableCents: 5900, stoppedRenewal: { reason: 'budget', tier: 'growth' } });
    expect(paused.events.filter(e => e.action === 'renewal_blocked_budget')).toMatchObject([{ amountCents: 0 }]);
    expect(JSON.stringify(paused)).not.toMatch(/limitCents|committedCents|ceilingCents|prevented30d/);
    expect((await read(undefined, other))).toMatchObject({ stoppedRenewal: null, reservedCents: 0 });
    expect((await call(buyer, undefined, '/api/billing/growth')).statusCode).toBe(403);
    expect((await call(owner, undefined, '/api/billing/growth')).json()).toMatchObject({
      prevented30d: { budget: 1, capacity: 0 }, recurring: { mrrCents: 0, outstandingCents: 500 },
      // One slot remains, below the two-slot minimum even for Creator.
      capacity: { available: 1, ceilingCents: 500, budget: { limitCents: 999, usedCents: 0 } },
    });
    expect((await call(buyer, action('resume', 3, creator))).statusCode).toBe(409);
    expect(await db.billingLot.count()).toBe(1);
    c.env.STUDIO_MONTHLY_CAP_CENTS = 5000;
    expect((await read()).stoppedRenewal).toEqual(paused.stoppedRenewal);
    const resume = action('resume', 3, creator);
    const results = await Promise.all([read(resume), read(resume)]);
    for (const result of results) expect(result).toMatchObject({ status: 'active', reservedCents: 500,
      availableCents: 12300, stoppedRenewal: null, version: 4 });
    expect((await call(buyer, action('resume', 3, creator))).statusCode).toBe(409);
    expect(await db.billingLot.count()).toBe(2);
    expect((await billingAudit(db)).issueCount).toBe(0);
  });

  it('fails closed when an open production lacks its cost ceiling', async () => {
    await read(start());
    await db.billingOrder.create({ data: { memberId: other, kind: 'SAMPLE', brief: 'Synthetic missing production',
      style: 'Test', status: 'RESERVED', fulfillmentMode: 'rehearsal', acceptedAt: new Date(), targetSeconds: 30 } });
    await trigger();
    expect(await read()).toMatchObject({ status: 'paused', stoppedRenewal: { reason: 'unavailable' } });
    expect((await call(owner, undefined, '/api/billing/growth')).json().capacity).toMatchObject({ available: 0, budget: null });
    expect((await call(buyer, action('resume', 2, creator))).statusCode).toBe(409);
    expect(await db.billingLot.count()).toBe(1);
  });

  it.each(['studio', 'capacity', 'unavailable'] as const)('identifies a %s stop without issuing credit', async reason => {
    await read(start());
    if (reason === 'studio') await db.studioBinding.update({ where: { slot: 1 }, data: { intakeClosed: true } });
    if (reason === 'capacity') c.env.STUDIO_PLAN_CAPACITY = 5;
    if (reason === 'unavailable') c.env.STUDIO_COST_PER_MINUTE_CENTS = 800;
    await trigger();
    expect(await read()).toMatchObject({ status: 'paused', stoppedRenewal: { reason }, availableCents: 6400 });
    expect(await db.billingLot.count()).toBe(1);
  });

  it('holds a reservation over grace expiry and never restores expired credit on release', async () => {
    const receipt = await read(start());
    const quote = await call(buyer, { kind: 'SAMPLE', standard: true, brief: 'Coral reef.' }, '/api/billing/orders');
    const orderId = quote.json().id;
    const accepted = await call(buyer, { quoteVersion: 1, rights: true }, '/api/billing/orders/' + orderId + '/accept');
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(await read(action('cancel', receipt.version))).toMatchObject({ status: 'ending', monthlyAvailableCents: 5900 });
    expect(await db.$transaction(tx => planCapacity(tx, c.env, c.connectivity.current().storage))).toBe(6);
    await trigger();
    expect(await db.$transaction(tx => planCapacity(tx, c.env, c.connectivity.current().storage))).toBe(7);
    expect(await read()).toMatchObject({ status: 'canceled', monthlyAvailableCents: 5900 });
    // Advance just this test lot beyond the original grace period.
    await db.billingLot.updateMany({ where: { memberId: buyer }, data: { expiresAt: new Date(0) } });
    expect(await read()).toMatchObject({ monthlyAvailableCents: 0, availableCents: 0 });
    expect(await db.billingReservation.findUnique({ where: { orderId } })).toMatchObject({ status: 'RESERVED', amountCents: 500 });
    const released = await call(buyer, { reason: 'No longer needed' }, '/api/billing/orders/' + orderId + '/cancel');
    expect(released.statusCode, released.body).toBe(200);
    expect(await read()).toMatchObject({ monthlyAvailableCents: 0, availableCents: 0 });
    expect(await db.billingReservation.findUnique({ where: { orderId } })).toMatchObject({ status: 'RELEASED' });
  });

  it('stops retries on deletion and removes membership feedback from the retained ledger after closure', async () => {
    await read(start());
    await read(action('pause', 1, { feedback: 'My personal reason for pausing.' }));
    await read(action('resume', 2, creator));
    await read(action('fail_next', 3));
    await trigger();
    expect((await read()).status).toBe('past_due');
    await db.billingProfile.update({ where: { memberId: buyer }, data: { deletionRequestedAt: new Date() } });
    expect((await call(buyer, action('retry', 5, creator))).statusCode).toBe(409);
    await db.studioPlan.update({ where: { memberId: buyer }, data: { retryAt: new Date(0) } });
    await renewPlans(c);
    expect(await db.billingLot.count()).toBe(1);
    await db.billingLot.updateMany({ where: { memberId: buyer }, data: { expiresAt: new Date(0) } });
    const close = await call(owner, { confirm: true }, '/api/billing/deletion/' + buyer);
    expect(close.statusCode, close.body).toBe(200);
    expect(await db.studioPlan.count()).toBe(0);
    expect(await db.studioPlanEvent.count({ where: { feedback: { not: null } } })).toBe(0);
    expect(await db.billingReceipt.count()).toBe(1);
    expect((await call(buyer)).statusCode).toBe(401);
  });
});
