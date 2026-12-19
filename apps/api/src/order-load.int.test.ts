import { randomUUID } from 'node:crypto';
import type { BillingOrder } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { billingAudit } from './billing-audit.ts';
import { creditPayment } from './billing-ledger.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { capacitySnapshot } from './order-capacity.ts';
import { nextProduction, scheduleView } from './order-schedule.ts';
import { tokenHash } from './studio-binding.ts';

// In-process HTTP requests, a disposable test database and a five-connection
// pool. No server sockets, editor, generation, external payments or uploads.
const db = useTestDatabase();
const full = process.env.STUDIO_LOAD_TEST === '1';
const sizes = full ? [10, 50, 100, 500] : [10];
const orders = '/api/billing/orders';
const slots = 4;
const price = 2_000;
const env = parseEnv({
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-load-test-build',
  STUDIO_KIND: 'customer', STUDIO_ID: 'customer-rehearsal', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
  STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Short film', episodeMinutes: 20, episodeCents: 32_000, sampleCents: price,
    deliveryDays: 4, revisionLimit: 1 }),
  STUDIO_ORDER_LIMIT: String(slots + 1), STUDIO_RESERVED_SLOTS: '1', STUDIO_REQUIRE_RIGHTS: 'true',
  STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80', STUDIO_CALL_CAP_CENTS: '1000',
  STUDIO_MONTHLY_CAP_CENTS: '5000', STUDIO_ORDER_CAP_CENTS: '1000',
});

type Buyer = { id: string; token: string; orderId: string };
const headers = (buyer: Buyer) => ({ cookie: 'studio=' + buyer.token, 'x-studio-action': '1', 'x-studio-member': buyer.id });
function accept(app: FastifyInstance, buyer: Buyer, orderId = buyer.orderId) {
  return app.inject({ method: 'POST', url: orders + '/' + orderId + '/accept', headers: headers(buyer),
    payload: { quoteVersion: 1, rights: true } });
}

// Keep the setup separate from the acceptance burst. All members deliberately
// reuse a request ID. A global dedupe key would give buyers the wrong order.
async function prepare(app: FastifyInstance, count: number) {
  await db.studioBinding.create({ data: { slot: 1, workspaceId: env.STUDIO_ID, kind: 'customer',
    accounts: true, billingMode: env.STUDIO_BILLING, fulfillmentMode: env.STUDIO_FULFILLMENT } });
  const buyers: Buyer[] = Array.from({ length: count }, () => ({ id: randomUUID(), token: randomUUID(), orderId: '' }));
  await db.studioMember.createMany({ data: buyers.map(({ id }) => ({
    id, name: 'Load fixture', role: 'CLIENT', email: id + '@example.test', passwordHash: 'unused',
  })) });
  const expiresAt = new Date(Date.now() + 600_000);
  await db.studioSession.createMany({ data: buyers.map(b => ({ memberId: b.id, tokenHash: tokenHash(b.token), expiresAt })) });
  const requestId = randomUUID();
  for (let i = 0; i < count; i += 10) {
    await Promise.all(buyers.slice(i, i + 10).map(async buyer => {
      const event = { memberId: buyer.id, amountCents: price, paymentId: randomUUID(), eventId: randomUUID() };
      await db.$transaction(tx => creditPayment(tx, event));
      if (i === 0) expect((await db.$transaction(tx => creditPayment(tx, event))).applied).toBe(false);
      const payload = { standard: true, brief: 'Private topic ' + buyer.id, kind: 'SAMPLE', requestId };
      const response = await app.inject({ method: 'POST', url: orders, headers: headers(buyer), payload });
      expect(response.statusCode, response.body).toBe(201);
      const quote = response.json<BillingOrder>();
      expect(quote).toMatchObject({ memberId: buyer.id, brief: payload.brief, status: 'QUOTED', totalCents: price });
      buyer.orderId = quote.id;
    }));
  }
  expect(new Set(buyers.map(b => b.orderId)).size).toBe(count);
  return buyers;
}

describe('customer acceptance bursts', () => {
  it.each(sizes)('protects slots, credit and queued work under %i simultaneous buyers', async count => {
    let firstFailure = '';
    const logger = pino({ level: 'error' }, {
      write(line: string) {
        const { err } = JSON.parse(line);
        if (err && !firstFailure) firstFailure = [err.code, err.message].join(' ');
      },
    });
    const c = createContainer(env, logger, { db, providers: createProviders(ALL_MOCK) });
    const app = await buildApp(c);
    try {
      await app.ready();
      const buyers = await prepare(app, count);
      const start = performance.now();
      const responses = await Promise.all(buyers.map(async buyer => {
        const res = await accept(app, buyer);
        return { buyer, res, ms: Math.round(performance.now() - start) };
      }));
      const reserved = responses.filter(({ res }) => res.statusCode === 200);
      const denied = responses.filter(({ res }) => res.statusCode === 409);
      const unexpected = responses.filter(({ res }) => ![200, 409].includes(res.statusCode));
      if (full) {
        const times = responses.map(r => r.ms).sort((a, b) => a - b);
        console.log({ buyers: count, reserved: reserved.length, declined: denied.length, errors: unexpected.length,
          p95ms: times[Math.ceil(count * 0.95) - 1], maxMs: times.at(-1) });
      }
      expect(unexpected.length, firstFailure || unexpected[0]?.res.body).toBe(0);
      expect(reserved).toHaveLength(slots);
      expect(denied).toHaveLength(count - slots);
      for (const { res } of denied) expect(res.body).toMatch(/at capacity.*No funds were reserved/);
      for (const { buyer, res } of reserved) {
        expect(res.json()).toMatchObject({ id: buyer.orderId, memberId: buyer.id, status: 'RESERVED' });
      }

      // Lost-response retries and attempted access by another valid buyer.
      // The second buyer cannot read the first customer's brief or accept it.
      await Promise.all(reserved.map(async ({ buyer }, i) => {
        const other = denied[i]!.buyer;
        const [a, b, foreign, read] = await Promise.all([
          accept(app, buyer), accept(app, buyer), accept(app, other, buyer.orderId),
          app.inject({ method: 'GET', url: orders + '/' + buyer.orderId, headers: headers(other) }),
        ]);
        for (const replay of [a, b]) expect(replay.json()).toMatchObject({ id: buyer.orderId, status: 'RESERVED' });
        for (const rejected of [foreign, read]) {
          expect(rejected.statusCode).toBe(404);
          expect(rejected.body).not.toContain(buyer.id);
        }
      }));
      const acceptedIds = reserved.map(({ buyer }) => buyer.orderId).sort();
      const holds = await db.billingReservation.findMany();
      expect(holds.map(h => h.orderId).sort()).toEqual(acceptedIds);
      expect(holds.every(h => h.amountCents === price && h.status === 'RESERVED')).toBe(true);
      expect(await db.billingReceipt.count({ where: { kind: 'TOP_UP' } })).toBe(count);
      expect(await db.billingReceipt.count({ where: { kind: 'RESERVE' } })).toBe(slots);
      expect(await db.billingOrderEvent.count({ where: { action: 'RESERVED' } })).toBe(slots);
      expect(await billingAudit(db)).toMatchObject({ checkedAccounts: count, checkedOrders: count, issueCount: 0 });
      expect(await scheduleView(db, env)).toMatchObject({ reservedSlots: 1, freeSlots: 0, queueCount: slots });
      expect(await capacitySnapshot(db, env.STUDIO_MONTHLY_CAP_CENTS)).toMatchObject({
        activeOrders: slots, committedCents: 4_000, usedCents: 0, freeCents: 1_000,
      });

      // Only exercise the dispatcher and lease boundary. Do not start any worker.
      const claimed = await Promise.all(Array.from({ length: slots * 2 }, () => db.$transaction(async tx => {
        const candidate = await nextProduction(tx, env);
        if (!candidate) return null;
        const run = await tx.orderProduction.update({
          where: candidate, data: { lease: randomUUID(), leaseUntil: new Date(Date.now() + 120_000) },
        });
        return run.orderId;
      })));
      expect(claimed.filter(Boolean).sort()).toEqual(acceptedIds);
      expect(await db.orderProduction.count()).toBe(slots);
      expect(await db.orderSpend.count()).toBe(0);
      expect(await db.job.count()).toBe(0);
    } finally {
      await app.close();
      await c.close();
    }
  });
});
