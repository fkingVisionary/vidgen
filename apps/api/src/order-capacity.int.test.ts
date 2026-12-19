import { randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment } from './billing-ledger.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { monthSpend, postSpend } from './order-budget.ts';
import { capacitySnapshot } from './order-capacity.ts';
import { queueProduction } from './order-state.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const offer = { style: 'Cutouts', sampleCents: 1000, episodeCents: 2000, episodeMinutes: 2, revisionLimit: 1, deliveryDays: 2 };
const env = parseEnv({
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, STUDIO_ID: 'order-capacity',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox', STUDIO_FULFILLMENT: 'rehearsal',
  STUDIO_BOOTSTRAP_EMAIL: 'owner@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(), STUDIO_STANDARD_OFFER: JSON.stringify(offer),
  STUDIO_ORDER_LIMIT: '5', STUDIO_MONTHLY_CAP_CENTS: '500', STUDIO_ORDER_CAP_CENTS: '500', STUDIO_CALL_CAP_CENTS: '100',
  STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80', WEB_DIST_DIR: '/no-capacity-build',
});
const snapshot = () => capacitySnapshot(db, 500);

async function buyer() {
  const token = randomUUID();
  const member = await db.studioMember.create({ data: {
    email: randomUUID() + '@example.test', name: 'Buyer', role: 'CLIENT', passwordHash: 'unused',
    sessions: { create: { tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 3600_000) } },
  } });
  return { memberId: member.id, headers: { cookie: 'studio=' + token, 'x-studio-action': '1' } };
}

describe('automated order capacity', () => {
  it('admits only one of two simultaneous buyers, rolls back the losing hold and releases room on cancellation', async () => {
    await assertStudioBinding(db, env);
    const c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
    const app = await buildApp(c);
    try {
      async function quote() {
        const { headers, memberId } = await buyer();
        await db.$transaction(tx => creditPayment(tx, { memberId, amountCents: 2000, paymentId: randomUUID(), eventId: randomUUID() }));
        const root = '/api/billing/orders';
        const res = await app.inject({ method: 'POST', headers, url: root, payload: { kind: 'SAMPLE', standard: true, brief: 'A lighthouse' } });
        expect(res.statusCode, res.body).toBe(201);
        const url = root + '/' + res.json().id;
        return {
          accept: () => app.inject({ method: 'POST', headers, url: url + '/accept', payload: { quoteVersion: 1 } }),
          cancel: () => app.inject({ method: 'POST', headers, url: url + '/cancel', payload: { reason: 'Plans changed' } }),
        };
      }
      const [one, two] = await Promise.all([quote(), quote()]);
      expect(await snapshot()).toMatchObject({ activeOrders: 0, freeCents: 500 });
      const [a, b] = await Promise.all([one.accept(), two.accept()]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const [winner, loser, denied] = a.statusCode === 200 ? [one, two, b] as const : [two, one, a] as const;
      expect(denied.json().message).toContain('No funds were reserved');
      expect(denied.body).not.toMatch(/500|committed|pending|monthly/i);
      expect(await db.billingReservation.count()).toBe(1);
      expect(await db.billingReceipt.count({ where: { kind: 'RESERVE' } })).toBe(1);
      expect(await db.billingOrderEvent.count({ where: { action: 'RESERVED' } })).toBe(1);
      expect(await db.billingOrder.count({ where: { status: 'QUOTED', acceptedAt: null } })).toBe(1);
      expect(await db.orderProduction.count()).toBe(1);
      expect((await winner.accept()).statusCode).toBe(200);
      expect(await snapshot()).toEqual({ usedCents: 0, committedCents: 500, freeCents: 0, limitCents: 500, activeOrders: 1 });
      expect((await winner.cancel()).statusCode).toBe(200);
      expect(await snapshot()).toMatchObject({ activeOrders: 0, freeCents: 500 });
      expect((await loser.accept()).statusCode).toBe(200);
      expect(await db.orderSpend.count()).toBe(0);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('requires a known cap for each open order and keeps current charges after delivery', async () => {
    const { memberId } = await buyer();
    const order = await db.billingOrder.create({ data: {
      memberId, kind: 'EPISODE', style: offer.style, brief: 'A film', targetSeconds: 120, priceCents: 1000,
      status: 'IN_PROGRESS', acceptedAt: new Date(), fulfillmentMode: 'native',
    } });
    await expect(snapshot()).rejects.toThrow(/studio review/);
    await db.orderProduction.create({ data: {
      orderId: order.id, version: 1, mode: 'native', capCents: 500, state: 'DELIVERED', expenses: { create: {
        service: 'test', model: 'test', operation: 'test', operationKey: 'art',
        maximumMicros: 2_000_000n, spentMicros: 1_500_000n, settledAt: new Date(),
      } },
    } });
    await db.billingOrder.update({ where: { id: order.id }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
    expect(await snapshot()).toMatchObject({ activeOrders: 0, usedCents: 150, committedCents: 0, freeCents: 350 });
    expect(await capacitySnapshot(db, 100)).toMatchObject({ usedCents: 150, freeCents: 0 });
  });

  it('counts a held or reviewable order only once over revisions, with fractional cents and a prior month', async () => {
    const { memberId } = await buyer();
    const prior = new Date('2020-01-01T00:00:00Z');
    const data = { memberId, kind: 'EPISODE', style: offer.style, brief: 'A film', targetSeconds: 120, priceCents: 1000 };
    const order = await db.billingOrder.create({ data: {
      ...data, status: 'IN_REVIEW', acceptedAt: prior, expiresAt: prior, fulfillmentMode: 'native', revisionLimit: 1,
    } });
    const charge = { service: 'test', model: 'test', operation: 'test', maximumMicros: 1_000_000n };
    await db.orderProduction.create({ data: {
      orderId: order.id, version: 1, mode: 'native', capCents: 500, state: 'REVIEW', expenses: { create: [
        { ...charge, operationKey: 'prior', createdAt: prior, settledAt: prior, spentMicros: 1_000_000n },
        { ...charge, operationKey: 'current', settledAt: new Date(), spentMicros: 1n },
      ] },
    } });
    expect(await snapshot()).toEqual({ usedCents: 1, committedCents: 399, freeCents: 100, limitCents: 500, activeOrders: 1 });
    const settings = { ...env, STUDIO_FULFILLMENT: 'native' as const, STUDIO_MAX_VIDEO_COST_USD: 10 };
    await db.$transaction(async tx => {
      const revised = await tx.billingOrder.update({ where: { id: order.id }, data: { status: 'REVISION_REQUESTED', revisionsUsed: 1 } });
      await queueProduction(tx, settings, revised);
    });
    const run = await db.orderProduction.update({
      where: { orderId_version: { orderId: order.id, version: 2 } }, data: { state: 'HELD' },
    });
    const pending = await db.orderSpend.create({ data: { ...charge, productionId: run.id, operationKey: 'pending', createdAt: prior } });
    expect(await monthSpend(db)).toBe(1_000_001n);
    expect(await snapshot()).toMatchObject({ usedCents: 101, committedCents: 299, freeCents: 100, activeOrders: 1 });

    // A manual order, an expired unaccepted quote and approved work take no new room.
    await db.billingOrder.createMany({ data: [
      { ...data, status: 'RESERVED', acceptedAt: new Date() },
      { ...data, status: 'QUOTED', fulfillmentMode: 'native', expiresAt: prior },
      { ...data, status: 'DELIVERED', fulfillmentMode: 'native', acceptedAt: prior, deliveredAt: new Date() },
    ] });
    const attempt = (priceCents: number) => db.$transaction(async tx => {
      const next = await tx.billingOrder.create({ data: { ...data, priceCents, status: 'RESERVED', acceptedAt: new Date(), fulfillmentMode: 'native' } });
      await queueProduction(tx, settings, next);
    });
    await expect(attempt(202)).rejects.toThrow(/capacity/);
    await attempt(200);
    expect(await snapshot()).toMatchObject({ freeCents: 0, activeOrders: 2 });
    await db.billingOrder.update({ where: { id: order.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    expect(await snapshot()).toMatchObject({ usedCents: 101, committedCents: 100, freeCents: 299, activeOrders: 1 });
    await postSpend(db, pending.id, 100_000, 'METERED');
    expect(await snapshot()).toMatchObject({ usedCents: 1, committedCents: 100, freeCents: 399, activeOrders: 1 });
  });
});
