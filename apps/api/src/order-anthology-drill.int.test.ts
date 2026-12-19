import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { anthologyDemo, compareAnthology, type BillingOrder } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { billingAudit } from './billing-audit.ts';
import { creditPayment } from './billing-ledger.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { capacitySnapshot } from './order-capacity.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { renderRehearsal } from './order-rehearsal.ts';
import { scheduleView } from './order-schedule.ts';
import { renderAnthologyFixture } from './studio-anthology-fixture.ts';
import { measureAnthology } from './studio-anthology-media.ts';
import { mediaDigest } from './studio-episode-media.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

// Only the rehearsal renderer is replaced. Requests exercise the real HTTP
// routes, locks, spend controls, media inspection, private proofs and ledger.
vi.mock('./order-rehearsal.ts', () => ({ renderRehearsal: vi.fn() }));
const db = useTestDatabase();
const count = 52;
const price = 39_900;
const root = '/api/billing/orders';
const env = parseEnv({
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-drill-build',
  STUDIO_KIND: 'customer', STUDIO_ID: 'anthology-drill', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
  STUDIO_BOOTSTRAP_TOKEN: randomUUID(), STUDIO_BOOTSTRAP_EMAIL: 'owner@example.test',
  STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REQUIRE_RIGHTS: 'true', STUDIO_PRICING: 'adaptive',
  STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Anthology', episodeMinutes: 30, episodeCents: price,
    sampleCents: 2000, deliveryDays: 4, revisionLimit: 1 }),
  STUDIO_ORDER_LIMIT: '4', STUDIO_RESERVED_SLOTS: '1', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
  STUDIO_CALL_CAP_CENTS: '2400', STUDIO_ORDER_CAP_CENTS: '4800', STUDIO_MONTHLY_CAP_CENTS: '14400',
});

type Customer = { id: string; token: string; orderId: string };
const headers = (buyer: Customer) => ({ cookie: 'studio=' + buyer.token, 'x-studio-action': '1', 'x-studio-member': buyer.id });
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

async function prepare(app: FastifyInstance) {
  const owner = await db.studioMember.create({ data: {
    name: 'Owner', email: 'staff@example.test', role: 'OWNER', passwordHash: 'unused',
  } });
  await db.studioDeadline.createMany({ data: [1, 2].map(i => ({
    title: 'Personal episode ' + i, minutes: 30, createdBy: owner.id, dueAt: new Date(Date.now() + i * 3_600_000),
  })) });
  const buyers: Customer[] = Array.from({ length: count }, () => ({ id: randomUUID(), token: randomUUID(), orderId: '' }));
  await db.studioMember.createMany({ data: buyers.map(({ id }) => ({
    id, role: 'CLIENT', name: 'Applicant', email: id + '@example.test', passwordHash: 'unused',
  })) });
  const expiresAt = new Date(Date.now() + 600_000);
  await db.studioSession.createMany({ data: buyers.map(b => ({ memberId: b.id, tokenHash: tokenHash(b.token), expiresAt })) });

  // Two different processor event IDs can describe one payment. Replaying it
  // alongside the original must leave exactly enough credit for one order.
  const requestId = randomUUID();
  for (let i = 0; i < buyers.length; i += 5) {
    await Promise.all(buyers.slice(i, i + 5).map(async buyer => {
      const payment = { memberId: buyer.id, amountCents: price, paymentId: randomUUID() };
      const fund = () => db.$transaction(tx => creditPayment(tx, { ...payment, eventId: randomUUID() }));
      const payments = await Promise.all([fund(), fund()]);
      expect(payments.filter(r => r.applied)).toHaveLength(1);
      const response = await app.inject({ method: 'POST', url: root, headers: headers(buyer), payload: {
        requestId, kind: 'EPISODE', standard: true, brief: 'Five stories from the harbour ' + buyer.id,
      } });
      expect(response.statusCode, response.body).toBe(201);
      const quote = response.json<BillingOrder>();
      expect(quote).toMatchObject({ memberId: buyer.id, targetSeconds: 1800, totalCents: price, status: 'QUOTED' });
      buyer.orderId = quote.id;
    }));
  }
  expect(new Set(buyers.map(b => b.orderId)).size).toBe(count);
  expect(await db.billingReceipt.count({ where: { kind: 'TOP_UP' } })).toBe(count);
  return buyers;
}

function call(app: FastifyInstance, buyer: Customer, path: string, payload?: object, orderId = buyer.orderId) {
  return app.inject({ url: root + '/' + orderId + path, method: payload ? 'POST' : 'GET', headers: headers(buyer),
    ...(payload && { payload }) });
}

const acceptance = { quoteVersion: 1, rights: true };
async function burst(app: FastifyInstance, buyers: Customer[], slots: number) {
  const results = await Promise.all(buyers.map(async buyer => ({
    buyer, res: await call(app, buyer, '/accept', acceptance),
  })));
  const admitted: Customer[] = [];
  const waiting: Customer[] = [];
  for (const { buyer, res } of results) {
    if (res.statusCode === 200) {
      expect(res.json()).toMatchObject({ id: buyer.orderId, memberId: buyer.id, status: 'RESERVED' });
      admitted.push(buyer);
    } else {
      expect(res.statusCode, res.body).toBe(409);
      expect(res.body).toMatch(/at capacity.*No funds were reserved/);
      waiting.push(buyer);
    }
  }
  expect(admitted).toHaveLength(slots);
  return { admitted, waiting };
}

async function cancelTwice(app: FastifyInstance, buyer: Customer) {
  const cancel = () => call(app, buyer, '/cancel', { reason: 'Withdraw before production' });
  for (const res of await Promise.all([cancel(), cancel()])) {
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'CANCELLED', memberId: buyer.id });
  }
  const orderId = buyer.orderId;
  expect(await db.billingReceipt.count({ where: { orderId, kind: 'RELEASE' } })).toBe(1);
  expect(await db.orderProduction.findFirst({ where: { orderId } })).toMatchObject({ state: 'CANCELLED' });
  expect((await call(app, buyer, '/accept', acceptance)).statusCode).toBe(409);
}

describe('anthology order rehearsal under concurrent demand', () => {
  it('protects two personal deadlines and settles only the inspected cut despite retries, restart and substitution', async () => {
    await assertStudioBinding(db, env);
    const providers = createProviders(ALL_MOCK);
    const open = async (settings: typeof env) => {
      const c = createContainer(settings, pino({ level: 'silent' }), { db, providers });
      const app = await buildApp(c);
      await app.ready();
      return { c, app, close: async () => { await app.close(); await c.close(); } };
    };
    let studio = await open(env);
    const dir = await mkdtemp(join(tmpdir(), 'anthology-order-'));
    try {
      const buyers = await prepare(studio.app);
      // Funding would cover a third order. Only the protected personal
      // deadlines explain the second slot being the last available one.
      const first = await burst(studio.app, buyers, 2);
      const buyer = first.admitted[0]!;
      const orderId = buyer.orderId;
      expect(await scheduleView(db, env)).toMatchObject({ reservedSlots: 2, customerSlots: 2, freeSlots: 0, queueCount: 2 });
      expect(await capacitySnapshot(db, env.STUDIO_MONTHLY_CAP_CENTS)).toMatchObject({
        usedCents: 0, committedCents: 9600, freeCents: 4800, activeOrders: 2,
      });
      await cancelTwice(studio.app, first.admitted[1]!);
      const second = await burst(studio.app, first.waiting, 1);
      await cancelTwice(studio.app, second.admitted[0]!);
      expect(await db.billingReservation.count({ where: { status: 'RESERVED' } })).toBe(1);
      expect(await db.orderSpend.count()).toBe(0);

      // Rebuild the app with a tighter monthly budget. The reservation must
      // survive and the same database cannot be adopted by another studio.
      await studio.close();
      await expect(assertStudioBinding(db, { ...env, STUDIO_ID: 'unrelated-studio' })).rejects.toThrow(/different studio/);
      const reduced = { ...env, STUDIO_MONTHLY_CAP_CENTS: 9600 };
      await assertStudioBinding(db, reduced);
      studio = await open(reduced);
      const { app, c } = studio;
      const replay = () => call(app, buyer, '/accept', acceptance);
      for (const res of await Promise.all([replay(), replay()])) {
        expect(res.json()).toMatchObject({ id: orderId, status: 'RESERVED' });
      }
      expect(await db.orderProduction.count({ where: { orderId } })).toBe(1);
      expect(await db.billingReceipt.count({ where: { orderId, kind: 'RESERVE' } })).toBe(1);

      // Run both HD cuts through the separate anthology inspector. Only
      // the verified correction may be handed to the rehearsal renderer.
      // Internal quality corrections do not use the buyer's revision.
      const demo = anthologyDemo();
      const original = await renderAnthologyFixture(join(dir, 'original'), false, true);
      const baseline = await measureAnthology(demo.baseline, original, await mediaDigest(original));
      const revised = await renderAnthologyFixture(join(dir, 'cut'), true, true);
      const candidate = await measureAnthology({ ...demo.candidate, previousSha256: baseline.media.sha256 },
        revised, await mediaDigest(revised));
      expect(compareAnthology(baseline, candidate, ['story-3'])).toMatchObject({
        baseline: { status: 'FAIL' }, candidate: { status: 'PASS', eligible: false },
        changed: ['story-3'], unexpected: [], shifted: ['bridge-3', 'story-4', 'bridge-4', 'story-5', 'conclusion'],
      });
      const { durationMs, sha256: checksum } = candidate.media;
      const bytes = await readFile(revised);
      expect(sha(bytes)).toBe(checksum);
      const key = 'private/' + orderId + '/master.mp4';
      const save = (data: Buffer) => providers.storage.put(key, data, { contentType: 'video/mp4' });
      vi.mocked(renderRehearsal).mockImplementationOnce(async (_ctx, order, version, runId) => {
        expect(order.id).toBe(orderId);
        await save(bytes);
        const asset = await db.mediaAsset.create({ data: {
          kind: 'VIDEO_CLIP', mimeType: 'video/mp4', provider: 'order-rehearsal', isMock: true,
          storageKey: key, sizeBytes: bytes.length, checksumSha256: checksum, durationMs,
          width: 1280, height: 720, metadata: { orderId, runId, version, rehearsal: true },
        } });
        return { assetId: asset.id, checksum, sizeBytes: String(bytes.length), key, durationMs };
      });
      await Promise.all([runOrderProduction(c), runOrderProduction(c)]);
      expect(renderRehearsal).toHaveBeenCalledTimes(1);
      const run = await db.orderProduction.findFirstOrThrow({ where: { orderId } });
      expect(run, run.reason ?? undefined).toMatchObject({
        state: 'REVIEW', mode: 'rehearsal', version: 1, quality: { width: 1280, height: 720, durationMs },
      });
      expect(await db.orderSpend.findMany()).toMatchObject([{
        productionId: run.id, service: 'local', basis: 'SIMULATED', spentMicros: 24_000_000n,
      }]);
      expect(await db.billingDelivery.findMany()).toMatchObject([{ orderId, version: 1, checksum }]);
      const preview = '/preview/1/master';
      const master = '/delivery/1/master';
      const approve = () => call(app, buyer, '/approve', { version: 1 });
      const other = second.waiting[0]!;
      expect((await call(app, other, preview, undefined, orderId)).statusCode).toBe(404);
      expect((await call(app, other, '/approve', { version: 1 }, orderId)).statusCode).toBe(404);
      expect((await call(app, buyer, master)).statusCode).toBe(404);
      expect(sha((await call(app, buyer, preview)).rawPayload)).toBe(checksum);

      // One changed byte, same key and exact size. Reject before settlement.
      const altered = Buffer.from(bytes);
      altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
      await save(altered);
      const mismatch = await approve();
      expect(mismatch.statusCode, mismatch.body).toBe(409);
      expect(mismatch.body).toMatch(/master changed/);
      expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(0);
      expect((await call(app, buyer, master)).statusCode).toBe(404);
      await save(bytes);
      for (const result of await Promise.all([approve(), approve()])) {
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({ id: orderId, approvedVersion: 1, status: 'DELIVERED' });
      }
      expect(await db.billingReceipt.findMany({ where: { kind: 'SETTLE' } })).toMatchObject([{
        memberId: buyer.id, orderId, amountCents: price,
      }]);
      expect(await db.billingOrderEvent.count({ where: { action: 'DELIVERED' } })).toBe(1);
      expect((await call(app, other, master, undefined, orderId)).statusCode).toBe(404);
      const delivery = await call(app, buyer, master);
      expect(delivery.statusCode).toBe(200);
      expect(sha(delivery.rawPayload)).toBe(checksum);

      // Two free customer slots, but only one new lifetime cap still fits.
      expect((await scheduleView(db, reduced)).freeSlots).toBe(2);
      const third = await burst(app, second.waiting, 1);
      expect(await capacitySnapshot(db, reduced.STUDIO_MONTHLY_CAP_CENTS)).toMatchObject({
        activeOrders: 1, usedCents: 2400, committedCents: 4800, freeCents: 2400,
      });
      await cancelTwice(app, third.admitted[0]!);
      expect(await db.studioDeadline.count({ where: { closedAt: null } })).toBe(2);
      expect(await db.billingReservation.count()).toBe(4);
      expect(await billingAudit(db)).toMatchObject({ checkedAccounts: count, checkedOrders: count, issueCount: 0 });
      expect(await db.providerCall.count()).toBe(0);
      expect(await db.job.count()).toBe(0);
      expect(await db.publication.count()).toBe(0);
    } finally {
      await studio.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
