import { randomUUID } from 'node:crypto';
import type { EconomicLedger } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { creditPayment, reserveOrder, settleOrder, refundPayment } from './billing-ledger.ts';
import { studioEconomicLedger } from './studio-economics.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const root = '/api/billing/economics';
const [buyer, other, owner] = [randomUUID(), randomUUID(), randomUUID()] as const;
const offer = { style: 'Illustrated', episodeMinutes: 2, episodeCents: 3200, sampleCents: 500, deliveryDays: 4, revisionLimit: 1 };
const config = {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-economics-build',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'economics-test', STUDIO_BILLING: 'sandbox',
  STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REQUIRE_RIGHTS: 'true',
  STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
  STUDIO_OVERHEAD_CENTS: '37', STUDIO_ORDER_LIMIT: '2', STUDIO_RESERVED_SLOTS: '0', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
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

beforeEach(async () => {
  const env = parseEnv(config);
  await assertStudioBinding(db, env);
  for (const id of [buyer, other, owner]) {
    await db.studioMember.create({ data: {
      id, email: id + '@example.test', role: id === owner ? 'OWNER' : id === other ? 'PRODUCER' : 'CLIENT', name: 'Test', passwordHash: 'unused',
      sessions: { create: { tokenHash: tokenHash(id), expiresAt: new Date(Date.now() + 300_000) } },
    } });
  }
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
});
afterEach(async () => { await app?.close(); await c?.close(); });

const base = { memberId: buyer, kind: 'EPISODE', style: 'Illustrated', brief: 'Sensitive plan', targetSeconds: 1800 };
const expense = {
  maximumMicros: 1_000_000n, stage: 'voice', service: 'elevenlabs', operation: 'sensitive-op',
  operationKey: 'sensitive-key', model: 'sensitive-model',
};

async function report() {
  const res = await call(owner);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers['cache-control']).toContain('no-store');
  expect(res.body).not.toMatch(/sensitive|@example|storageKey|processor|paymentId|operationKey|passwordHash/i);
  return res.json<EconomicLedger>();
}

describe('production receipts on the bound customer ledger', () => {
  it('is an owner read only, has no personal studio lookup, and respects account changes', async () => {
    expect((await app.inject({ url: root })).statusCode).toBe(401);
    expect((await call(buyer)).statusCode).toBe(403);
    expect((await call(other)).statusCode).toBe(403);
    expect((await call(owner, undefined, root, buyer)).statusCode).toBe(401);
    expect((await call(owner, { priceCents: 1 })).statusCode).not.toBe(200);
    await db.billingOrder.create({ data: { ...base, status: 'QUOTED', priceCents: 4500 } });
    expect(await report()).toEqual({ schema: 'studio.economics.v1', currency: 'USD', complete: true, source: 'sandbox', orders: [] });
    await expect(studioEconomicLedger({ db, env: { ...c.env, STUDIO_ID: 'different' } })).rejects.toThrow(/binding/);
    expect(await db.orderSpend.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('counts one approved master, production time per version, credits and settled revenue without charging customer wait time', async () => {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const versions = [1, 2];
    const order = await db.billingOrder.create({ data: {
      ...base, priceCents: 50000, creditCents: 1000, operatorCostCents: 1200, revisionsUsed: 1, revisionLimit: 1,
      status: 'DELIVERED', approvedVersion: 2, deliveredAt: ago(5), startedAt: ago(200), acceptedAt: ago(210),
      productions: { create: versions.map(version => ({
        mode: 'rehearsal', version, capCents: 3000, state: 'DELIVERED',
        expenses: { create: { ...expense, spentMicros: 124001n, basis: 'SIMULATED', settledAt: ago(10) } },
      })) },
      deliveries: { create: versions.map(version => ({
        version, kind: 'rehearsal', sourceId: randomUUID(), assetId: randomUUID(), checksum: 'a'.repeat(64), sizeBytes: 2345n,
        snapshot: { title: 'Sensitive film', durationMs: version === 2 ? 1_782_450 : 1_805_000 },
      })) },
      events: { create: versions.flatMap(version => [
        { action: 'PRODUCTION_STARTED', actorId: owner, details: { version }, createdAt: ago(version === 1 ? 200 : 45) },
        { action: 'QA_PASSED', actorId: owner, details: { version }, createdAt: ago(version === 1 ? 135 : 30) },
      ]) },
    } });
    const paymentId = 'sensitive-processor-' + randomUUID();
    const identity = { memberId: buyer, orderId: order.id };
    await db.$transaction(async tx => {
      await creditPayment(tx, { memberId: buyer, eventId: randomUUID(), paymentId, amountCents: 55000 });
      await reserveOrder(tx, { ...identity, amountCents: 49000 });
      await settleOrder(tx, identity);
    });
    const first = (await report()).orders;
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      id: order.id, account: buyer, status: 'delivered', kind: 'episode', priceCents: 50000, creditCents: 1000,
      productionMinutes: 80, finishedSeconds: 1782, operatorCents: 1200, overheadCents: 37, feeCents: null,
      verified: true, refundCents: 0, revisions: 1,
    });
    expect(first[0]!.charges).toHaveLength(2);
    expect(first[0]!.charges.map(r => r.version).sort()).toEqual([1, 2]);
    expect(first[0]!.charges.every(r => r.basis === 'rehearsal' && r.spentMicros === 124001)).toBe(true);
    await db.$transaction(tx => refundPayment(tx, { memberId: buyer, eventId: randomUUID(), paymentId, refundId: randomUUID(), amountCents: 100 }));
    expect((await report()).orders[0]).toMatchObject({ verified: true, refundCents: null });
    await db.billingOrderEvent.deleteMany({ where: { orderId: order.id, action: 'QA_PASSED' } });
    await db.billingReceipt.updateMany({ where: { orderId: order.id, kind: 'SETTLE' }, data: { amountCents: 999 } });
    await db.billingDelivery.updateMany({ where: { orderId: order.id, version: 2 }, data: { snapshot: {} } });
    expect((await report()).orders[0]).toMatchObject({
      verified: false, finishedSeconds: null, productionMinutes: null, refundCents: null,
    });
  });

  it('keeps maximum exposure, classifies known rework and recognises native charges without treating test funds as cash', async () => {
    const now = new Date();
    const charged = { ...expense, spentMicros: 910000n, settledAt: now };
    await db.billingOrder.create({ data: {
      ...base, kind: 'SAMPLE', targetSeconds: 30, status: 'CANCELLED', cancelledAt: now,
      productions: { create: {
        version: 1, mode: 'native', state: 'CANCELLED', capCents: 5000,
        expenses: { create: [
          { ...charged, basis: 'VENDOR', operationKey: 'sample:image:3:1', stage: 'artwork', service: 'runware' },
          { ...charged, basis: 'METERED', operationKey: 'sample:qa:1', stage: 'review', service: 'anthropic' },
          { ...charged, basis: 'REVIEWED_MAXIMUM', operationKey: 'sample:voice:0:1:recovery:' + randomUUID() },
          { ...expense, service: 'sensitive-vendor', stage: 'sensitive-stage' },
        ] },
      } },
    } });
    const snapshot = await report();
    expect(snapshot.source).toBe('sandbox');
    expect(snapshot.orders[0]).toMatchObject({ status: 'cancelled', finishedSeconds: null, overheadCents: 37, verified: false });
    expect(snapshot.orders[0]!.charges).toEqual(expect.arrayContaining([
      expect.objectContaining({ basis: 'vendor', provider: 'runware', stage: 'artwork', repeated: true }),
      expect.objectContaining({ basis: 'metered', provider: 'anthropic', repeated: false }),
      expect.objectContaining({ basis: 'estimate', provider: 'elevenlabs', repeated: true }),
      expect.objectContaining({ basis: 'pending', provider: 'other', stage: 'other', maximumMicros: 1000000, spentMicros: null, repeated: null }),
    ]));
    expect(await db.orderSpend.count()).toBe(4);
    expect(await db.billingReceipt.count()).toBe(0);
  });

  it('refuses to present truncated history as an entire account lifetime', async () => {
    await db.billingOrder.createMany({ data: Array.from({ length: 2001 }, () => ({
      ...base, status: 'CANCELLED', cancelledAt: new Date(),
    })) });
    expect((await call(owner)).statusCode).toBe(409);
  });
});
