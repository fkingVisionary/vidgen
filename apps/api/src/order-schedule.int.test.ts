import { randomUUID } from 'node:crypto';
import type { BillingOrder } from '@docengine/database';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment } from './billing-ledger.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { nextProduction, requireSchedule, scheduleView } from './order-schedule.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const offer = { style: 'Cartoon', episodeMinutes: 30, episodeCents: 50000, sampleCents: 1500, deliveryDays: 1, revisionLimit: 1 };
const env = parseEnv({
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-schedule-build',
  STUDIO_KIND: 'customer', STUDIO_ID: 'schedule', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
  STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_ORDER_LIMIT: '4', STUDIO_RESERVED_SLOTS: '1',
  STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80', STUDIO_CALL_CAP_CENTS: '1000',
  STUDIO_MONTHLY_CAP_CENTS: '10000', STUDIO_ORDER_CAP_CENTS: '1000',
});
const minute = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * minute);
const token = randomUUID();
const memberId = randomUUID();
const sample = { memberId, brief: 'Private client material', style: offer.style, kind: 'SAMPLE', targetSeconds: 30,
  fulfillmentMode: 'rehearsal', priceCents: 1500, quoteVersion: 1, deliveryDays: 1 };
const episode = { ...sample, kind: 'EPISODE', targetSeconds: offer.episodeMinutes * 60 };
beforeEach(async () => {
  await db.studioBinding.create({ data: { kind: 'customer', accounts: true, workspaceId: env.STUDIO_ID,
    fulfillmentMode: env.STUDIO_FULFILLMENT, billingMode: env.STUDIO_BILLING } });
  await db.studioMember.create({ data: { id: memberId, name: 'Test', email: 'private@example.test', role: 'CLIENT',
    passwordHash: 'unused', sessions: { create: { tokenHash: tokenHash(token), expiresAt: ago(-30) } } } });
});

async function acceptFixture(acceptedAt: Date, minutesWaiting: number, data = sample, state = 'QUEUED') {
  const order = await db.billingOrder.create({ data: { ...data, acceptedAt, status: state === 'REVIEW' ? 'IN_REVIEW' : 'RESERVED' } });
  return db.orderProduction.create({ data: { orderId: order.id, mode: data.fulfillmentMode, capCents: 700,
    nextRunAt: ago(minutesWaiting), state, version: 1 } });
}

async function completed(minutes: number, data = sample) {
  const id = randomUUID();
  const started = ago(minutes + 1);
  await db.billingOrder.create({ data: {
    id, ...data, status: 'DELIVERED', acceptedAt: started, deliveredAt: ago(1),
    productions: { create: { mode: data.fulfillmentMode, capCents: 700, version: 1, state: 'DELIVERED' } },
    events: { create: ['PRODUCTION_STARTED', 'QA_PASSED'].map((action, i) => ({
      action, actorId: randomUUID(), createdAt: new Date(+started + i * minutes * minute), details: { version: 1 },
    })) },
  } });
}

const claim = () => db.$transaction(tx => nextProduction(tx, env));
const gate = (order: BillingOrder) => db.$transaction(tx => requireSchedule(tx, env, order, new Date()));

describe('production scheduling', () => {
  it('orders ready checks by deadline then QA, ages to FIFO, and claims only unlocked current attempts', async () => {
    const regular = await acceptFixture(ago(15), 5);
    const deadline = ago(45);
    const urgent = await acceptFixture(deadline, 1);
    const qa = await acceptFixture(deadline, 0.3, sample, 'QA');
    await acceptFixture(ago(300), -30); // delayed recovery
    const leased = await acceptFixture(ago(300), 40);
    await db.orderProduction.update({ where: { id: leased.id }, data: { lease: randomUUID(), leaseUntil: ago(-15) } });
    const stale = await acceptFixture(ago(300), 30);
    await db.billingOrder.update({ where: { id: stale.orderId }, data: { revisionsUsed: 1 } });
    expect(await claim()).toEqual({ id: qa.id });
    await db.$transaction(async tx => {
      expect(await nextProduction(tx, env)).toEqual({ id: qa.id });
      expect(await claim()).toEqual({ id: urgent.id });
    });
    await db.orderProduction.update({ where: { id: regular.id }, data: { nextRunAt: ago(11) } });
    expect(await claim()).toEqual({ id: regular.id });
    await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: true } });
    expect(await claim()).toBeUndefined();
  });

  it('estimates time to preview from recent matching versions and isolates other formats and simulations', async () => {
    await completed(10);
    await completed(20);
    await completed(600, { ...sample, style: 'Other studio style' });
    await completed(900, { ...sample, fulfillmentMode: 'native' });
    const before = await scheduleView(db, env);
    expect(before.offers[0]).toMatchObject({ source: 'fallback', observations: 2, serviceSeconds: 75 });
    await completed(60);
    await completed(90);
    const result = await scheduleView(db, env);
    expect(result.offers[0]).toMatchObject({ source: 'history', observations: 4, serviceSeconds: 3615 });
    expect(result.offers[1]).toMatchObject({ source: 'fallback', observations: 0, serviceSeconds: 1815 });
    expect(result).toMatchObject({ activeOrders: 0, clearAt: null, atRisk: 0 });
    expect(JSON.stringify(result)).not.toMatch(/private|cartoon|example|memberId/i);
    const native = await scheduleView(db, { ...env, STUDIO_FULFILLMENT: 'native' });
    expect(native.offers).toMatchObject([{ kind: 'EPISODE', source: 'fallback', serviceSeconds: 27015 }]);
  });

  it('can fill a deferred gap but protects existing deadlines and honours an active lease', async () => {
    await completed(45);
    await completed(45);
    await completed(45);
    const delayed = await acceptFixture(ago(10), -60);
    const proposal = await db.billingOrder.create({ data: { ...episode, status: 'QUOTED' } });
    await expect(gate(proposal)).resolves.toBeUndefined();
    const today = new Date();
    const oneHour = 60 * minute;
    const acceptedAt = new Date(+today - 23 * oneHour);
    await db.billingOrder.update({ where: { id: delayed.orderId }, data: { acceptedAt } });
    await db.orderProduction.update({ where: { id: delayed.id }, data: { nextRunAt: ago(-2) } });
    // The new episode is due tomorrow but starting it now would miss the earlier preview.
    await expect(gate(proposal)).rejects.toThrow(/delivery window/);
    const result = await scheduleView(db, env);
    expect(result.offers[1]?.constraint).toBe('deadline');
    expect(result.queue[0]).toMatchObject({ orderId: delayed.orderId, atRisk: false });
    await db.orderProduction.update({ where: { id: delayed.id }, data: { nextRunAt: ago(1), lease: randomUUID(), leaseUntil: ago(-2) } });
    await expect(gate(proposal)).resolves.toBeUndefined();
    await db.billingOrder.update({ where: { id: delayed.orderId }, data: { acceptedAt: ago(1441) } });
    expect((await scheduleView(db, env)).atRisk).toBe(1);
  });

  it('retains held and review slots but excludes them from worker time, and protects reserved capacity from manual orders', async () => {
    await acceptFixture(ago(1), 1, sample, 'HELD');
    await acceptFixture(ago(2), 1, sample, 'REVIEW');
    await db.billingOrder.create({ data: { ...sample, status: 'RESERVED', fulfillmentMode: null, acceptedAt: ago(1) } });
    const result = await scheduleView(db, env);
    expect(result).toMatchObject({ totalSlots: 4, reservedSlots: 1, activeOrders: 3, customerSlots: 3, freeSlots: 0,
      held: 1, awaitingReview: 1, queueCount: 0, clearAt: null, offers: [{ constraint: 'slots' }, { constraint: 'slots' }] });
    const order = await db.billingOrder.create({ data: { ...sample, status: 'QUOTED' } });
    await expect(gate(order)).rejects.toThrow(/capacity/);
    await expect(gate({ ...order, fulfillmentMode: null })).rejects.toThrow(/capacity/);
    await db.billingOrder.updateMany({ where: { status: 'IN_REVIEW' }, data: { status: 'DELIVERED' } });
    await expect(gate({ ...order, fulfillmentMode: null })).resolves.toBeUndefined();
  });

  it('refuses a late preview through the buyer API before holding any funds', async () => {
    for (const minutes of [20, 1500, 1600]) await completed(minutes);
    await db.$transaction(tx => creditPayment(tx, { memberId, amountCents: 3000, paymentId: randomUUID(), eventId: randomUUID() }));
    const c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
    const app = await buildApp(c);
    try {
      const headers = { cookie: 'studio=' + token, 'x-studio-action': '1' };
      const url = '/api/billing/orders';
      const schedule = url + '/schedule';
      expect((await app.inject({ method: 'GET', url: schedule, headers })).statusCode).toBe(403);
      const owner = randomUUID();
      await db.studioMember.create({ data: { name: 'Owner', email: 'owner@example.test', role: 'OWNER',
        passwordHash: 'unused', sessions: { create: { tokenHash: tokenHash(owner), expiresAt: ago(-30) } } } });
      const forecast = await app.inject({ method: 'GET', url: schedule, headers: { cookie: 'studio=' + owner } });
      expect(forecast.statusCode, forecast.body).toBe(200);
      expect(forecast.headers['cache-control']).toContain('no-store');
      expect(forecast.json().offers[0]).toMatchObject({ kind: 'SAMPLE', constraint: 'deadline', observations: 3 });
      const res = await app.inject({ method: 'POST', url, headers, payload: { standard: true, kind: 'SAMPLE', brief: 'New story' } });
      expect(res.statusCode, res.body).toBe(201);
      const response = await app.inject({ method: 'POST', url: url + '/' + res.json().id + '/accept', headers, payload: { quoteVersion: 1 } });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.body).toContain('No funds were reserved');
      expect(response.body).not.toMatch(/observations|deadline|slots|private|serviceSeconds/i);
      expect(await db.billingReservation.count()).toBe(0);
      expect(await db.orderProduction.count({ where: { orderId: res.json().id } })).toBe(0);
    } finally {
      await app.close();
      await c.close();
    }
  });
});
