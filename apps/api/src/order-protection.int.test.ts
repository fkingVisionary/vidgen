import { randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment, refundPayment } from './billing-ledger.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const root = '/api/billing/orders';
const queue = root + '/protection';
const buyer = randomUUID();
const other = randomUUID();
const owner = randomUUID();
const producer = randomUUID();
const journal = queue + '/' + buyer;
const decisions = journal + '/decision';
const resolve = journal + '/resolve';
const profiles = new Map([[buyer, 'CLIENT'], [other, 'CLIENT'], [owner, 'OWNER'], [producer, 'PRODUCER']]);
const offer = { style: 'Cartoon', episodeMinutes: 15, episodeCents: 50000, sampleCents: 1500, deliveryDays: 1, revisionLimit: 1 };
const draft = { kind: 'SAMPLE', brief: 'Private title', standard: true };
const order = { memberId: buyer, kind: draft.kind, style: offer.style, brief: draft.brief, targetSeconds: 30 };
const issue = { message: 'Check my payment', category: 'DISPUTE', previousId: null };
const pause = { message: 'Private reason', action: 'BLOCK', version: 0 };
let app: FastifyInstance;
let c: AppContainer;

beforeEach(async () => {
  const env = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-protection-build',
    STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'protection', STUDIO_BILLING: 'sandbox',
    STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
    STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_ORDER_LIMIT: '5', WORKER_ENABLED: 'false',
  });
  await assertStudioBinding(db, env);
  for (const [id, role] of profiles) {
    await db.studioMember.create({ data: {
      id, role, email: id + '@example.test', name: role, passwordHash: 'unusable',
      sessions: { create: { tokenHash: tokenHash(id), expiresAt: new Date(Date.now() + 600_000) } },
    } });
  }
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
});

afterEach(async () => { await app?.close(); await c?.close(); });

const call = (id: string, url: string, payload?: object) => app.inject({
  url, method: payload ? 'POST' : 'GET', headers: { cookie: 'studio=' + id, 'x-studio-action': '1' },
  ...(payload && { payload }),
});

describe('customer support and account protections', () => {
  it('keeps owner signals and journal out of client sessions and checks project ownership for every request', async () => {
    const project = await db.billingOrder.create({ data: order });
    const path = root + '/' + project.id + '/cases';
    for (const viewer of [other, producer, buyer]) {
      expect((await call(viewer, queue)).statusCode).toBe(403);
      expect((await call(viewer, journal)).statusCode).toBe(403);
      expect((await call(viewer, decisions, pause)).statusCode).toBe(403);
      expect((await call(viewer, resolve, { caseId: randomUUID(), resolution: 'done' })).statusCode).toBe(403);
    }
    for (const viewer of [other, owner, producer]) {
      for (const payload of [undefined, issue]) {
        expect((await call(viewer, path, payload)).statusCode).toBe(viewer === other ? 404 : 403);
      }
    }
    expect((await call(buyer, path, { ...issue, category: 'NOTE' })).statusCode).toBe(400);
    expect((await call(buyer, path, { ...issue, actorId: owner })).statusCode).toBe(400);
    expect((await call(owner, decisions, { ...pause, action: 'NOTE' })).statusCode).toBe(200);
    expect((await call(buyer, path)).json()).toEqual({ orderId: project.id, cases: [] });
    for (const route of [root, '/api/billing', '/api/billing/export', root + '/updates']) {
      expect((await call(buyer, route)).body).not.toMatch(/Private reason|ordersBlocked|protectionVersion/);
    }
    const result = await call(owner, journal);
    expect(result.headers['cache-control']).toContain('no-store');
    expect(result.json().entries).toMatchObject([{ category: 'NOTE', message: pause.message, actorId: owner }]);
    expect((await call(owner, queue)).json().clients).toHaveLength(2);
  });

  it('serialises pauses with new bookings, retains existing holds, rejects stale decisions and preserves replay', async () => {
    await db.$transaction(tx => creditPayment(tx, { memberId: buyer, paymentId: randomUUID(), eventId: randomUUID(), amountCents: 6000 }));
    const original = { ...draft, requestId: randomUUID() };
    const started = (await call(buyer, root, original)).json();
    const accept = { quoteVersion: 1, rights: true };
    const path = root + '/' + started.id;
    expect((await call(buyer, path + '/accept', accept)).statusCode).toBe(200);
    const next = root + '/' + (await call(buyer, root, draft)).json().id + '/accept';
    const dual = await Promise.all([call(owner, decisions, pause), call(owner, decisions, pause)]);
    expect(dual.map(res => res.statusCode).sort()).toEqual([200, 409]);
    expect((await call(buyer, root, draft)).statusCode).toBe(409);
    expect((await call(buyer, next, accept)).statusCode).toBe(409);
    expect((await call(buyer, root, original)).json().id).toBe(started.id);
    expect((await call(buyer, path + '/accept', accept)).statusCode).toBe(200);
    expect((await call(owner, path + '/start', {})).statusCode).toBe(200);
    expect((await call(other, root, draft)).statusCode).toBe(201);
    expect((await call(buyer, path + '/cases', issue)).statusCode).toBe(200);
    expect(await db.billingReservation.findMany()).toMatchObject([{ memberId: buyer, status: 'RESERVED', amountCents: 1500 }]);
    expect((await call(owner, decisions, { ...pause, action: 'UNBLOCK', version: 1 })).statusCode).toBe(409);
    expect((await call(owner, decisions, { ...pause, action: 'UNBLOCK', version: 2 })).statusCode).toBe(200);
    expect((await call(buyer, next, accept)).statusCode).toBe(200);
    expect(await db.studioCase.count()).toBe(3);
  });

  it('deduplicates concurrent disputes, publishes one response and never issues a payment during resolution', async () => {
    const project = await db.billingOrder.create({ data: { ...order, status: 'DELIVERED', deliveredAt: new Date() } });
    const path = root + '/' + project.id + '/cases';
    const results = await Promise.all([call(buyer, path, issue), call(buyer, path, issue)]);
    expect(results.map(res => res.statusCode)).toEqual([200, 200]);
    expect(await db.studioCase.count()).toBe(1);
    expect((await call(buyer, path, { ...issue, message: 'different' })).statusCode).toBe(409);
    const { id: caseId } = await db.studioCase.findFirstOrThrow();
    const reply = { caseId, resolution: 'Checked with the billing team' };
    expect((await call(owner, queue + '/' + other + '/resolve', reply)).statusCode).toBe(404);
    const replies = await Promise.all([call(owner, resolve, reply), call(owner, resolve, reply)]);
    expect(replies.map(res => res.statusCode).sort()).toEqual([200, 409]);
    const view = await call(buyer, path);
    expect(view.json().cases).toMatchObject([{ message: issue.message, resolution: reply.resolution, resolvedAt: expect.any(String) }]);
    expect(view.body).not.toMatch(/actorId|resolvedBy|memberId/);
    const updates = await call(buyer, root + '/updates');
    expect(updates.body).toContain('studio replied');
    expect(updates.body).not.toMatch(/Check my payment|billing team/);
    expect((await call(other, root + '/updates')).body).not.toContain('studio replied');
    expect((await call(buyer, path, issue)).statusCode).toBe(409);
    expect((await call(buyer, path, { ...issue, category: 'REFUND', previousId: caseId })).statusCode).toBe(200);
    expect(await db.billingOrderEvent.count()).toBe(1);
    expect(await db.billingReceipt.count()).toBe(0);
    expect(await db.orderSpend.count()).toBe(0);
    expect((await db.billingOrder.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('DELIVERED');
  });

  it('exports buyer correspondence only and requires resolution before anonymising an account', async () => {
    const project = await db.billingOrder.create({ data: { ...order, status: 'CANCELLED', cancelledAt: new Date() } });
    const path = root + '/' + project.id + '/cases';
    expect((await call(owner, decisions, { ...pause, action: 'NOTE' })).statusCode).toBe(200);
    expect((await call(buyer, path, issue)).statusCode).toBe(200);
    await db.billingProfile.create({ data: { memberId: buyer, deletionRequestedAt: new Date() } });
    const close = '/api/billing/deletion/' + buyer;
    expect((await call(owner, close, { confirm: true })).statusCode).toBe(409);
    expect((await call(owner, decisions, { ...pause, version: 2, action: 'NOTE' })).statusCode).toBe(409);
    const caseId = (await call(buyer, path)).json().cases[0].id;
    const resolution = 'Resolved with customer.';
    expect((await call(owner, resolve, { caseId, resolution })).statusCode).toBe(200);
    const exported = await call(buyer, '/api/billing/export');
    expect(exported.json().support).toMatchObject([{ orderId: project.id, message: issue.message, resolution }]);
    expect(exported.body).not.toMatch(/Private reason|actorId|resolvedBy/);
    expect((await call(other, '/api/billing/export')).body).not.toContain(issue.message);
    expect((await call(owner, close, { confirm: true })).statusCode).toBe(200);
    expect(await db.studioCase.count({ where: { redactedAt: { not: null }, message: '[removed]', resolution: null } })).toBe(2);
    expect((await call(owner, journal)).statusCode).toBe(404);
    expect((await call(owner, queue)).body).not.toContain(buyer);
    expect((await call(buyer, path)).statusCode).toBe(401);
  });

  it('counts independent activity windows, does not double count spend joins and caps support bursts across orders', async () => {
    const paymentId = randomUUID();
    await db.$transaction(async tx => {
      await creditPayment(tx, { memberId: buyer, paymentId, eventId: randomUUID(), amountCents: 500 });
      for (const reason of ['REFUND','REFUND','REFUND','CHARGEBACK'] as const) {
        await refundPayment(tx, { paymentId, amountCents: 10, eventId: randomUUID(), refundId: randomUUID(), reason });
      }
    });
    const paths = [];
    for (let i = 0; i < 6; i++) {
      const cancelled = i < 3;
      const row = await db.billingOrder.create({ data: {
        ...order, ...(cancelled && { status: 'CANCELLED', cancelledAt: new Date() }),
        ...(i === 0 && { productions: { create: { mode: 'native', version: 1, capCents: 500, state: 'CANCELLED',
          expenses: { create: ['a', 'b'].map(operationKey => ({
            operationKey, service: 'dummy', model: 'test', operation: 'test', maximumMicros: 0n,
          })) },
        } } }),
      } });
      paths.push(root + '/' + row.id + '/cases');
    }
    const submission = { ...issue, category: 'RIGHTS' };
    const responses = await Promise.all(paths.map(url => call(buyer, url, submission)));
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 200, 200, 200, 200, 429]);
    const report = await call(owner, queue);
    expect(report.json()).toMatchObject({ blocked: 0, attention: 1, openCases: 5, clients: [
      { memberId: buyer, signals: { CANCELLATIONS: 3, BRIEFS: 6, PENDING: 2, CHARGEBACKS: 1, REFUNDS: 3, RIGHTS: 5 } },
      { memberId: other, signals: {} },
    ] });
    expect(report.body).not.toMatch(/Private title|Check my payment|dummy|paymentId|operationKey/);
    expect((await call(buyer, root, draft)).statusCode).toBe(201);
  });
});
