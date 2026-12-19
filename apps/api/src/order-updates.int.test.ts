import { randomUUID } from 'node:crypto';
import type { StudioDailyView, StudioUpdatesView } from '@docengine/core';
import { DomainError } from '@docengine/pipeline';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { useTestDatabase } from '../../../test/helpers.ts';
import { creditPayment, reserveOrder, settleOrder } from './billing-ledger.ts';
import { billingOrderRoutes } from './billing-orders.ts';
import type { AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { studioAuth } from './studio-auth.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
type User = { id: string; cookie: string };
let client: User;
let owner: User;
let app: FastifyInstance;
let c: AppContainer;
async function identity(role: string) {
  const token = randomUUID();
  const member = await db.studioMember.create({ data: {
    role, email: token + '@example.test', name: 'Secret name', passwordHash: 'unused',
    sessions: { create: { tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 3600_000) } },
  } });
  return { id: member.id, cookie: 'studio=' + token };
}

const call = (user: User | null, path: string, payload?: object) => app.inject({
  url: '/api/billing/orders/' + path, method: payload ? 'POST' : 'GET',
  headers: { 'x-studio-action': '1', cookie: user?.cookie ?? '' }, ...(payload ? { payload } : {}),
});
async function read<T>(user: User, path: string, payload?: object): Promise<T> {
  const response = await call(user, path, payload);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers['cache-control']).toContain('no-store');
  expect(response.body).not.toMatch(/secret|@example|requestKey|internalReason|maximumMicros|paymentId/i);
  return response.json();
}
const feed = () => read<StudioUpdatesView>(client, 'updates');
const mark = (through: string) => read<{ seenAt: string }>(client, 'updates/seen', { through });
const report = (query = '') => read<StudioDailyView>(owner, 'daily' + query);
const brief = () => ({ memberId: client.id, kind: 'SAMPLE', brief: 'Secret brief', style: 'Secret style', targetSeconds: 30 });
const event = (action: string, createdAt: Date) => ({ action, createdAt, actorId: owner.id, details: { secret: 'Secret detail' } });
const operation = { service: 'Secret vendor', operation: 'Secret operation', model: 'Secret model', stage: 'voice' };
beforeEach(async () => {
  const env = parseEnv({ NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, STUDIO_KIND: 'customer',
    STUDIO_ID: 'reports', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox', STUDIO_OVERHEAD_CENTS: '50' });
  c = { db, env } as AppContainer;
  app = Fastify();
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof DomainError) return reply.code(error.httpStatus).send({ error: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ error: 'INVALID_INPUT' });
    return reply.code(500).send({ error: String(error) });
  });
  await studioAuth(app, c);
  await billingOrderRoutes(app, c);
  client = await identity('CLIENT');
  owner = await identity('OWNER');
});
afterEach(async () => { await app.close(); });

describe('updates and daily reports', () => {
  it('requires the corresponding account role and rejects invalid or future date ranges and cursors', async () => {
    expect((await call(null, 'updates')).statusCode).toBe(401);
    expect((await call(owner, 'updates')).statusCode).toBe(403);
    expect((await call(client, 'daily')).statusCode).toBe(403);
    expect((await call(await identity('PRODUCER'), 'daily')).statusCode).toBe(403);
    expect((await call(await identity('REVIEWER'), 'updates')).statusCode).toBe(403);
    expect((await call(owner, 'updates/seen', { through: new Date().toISOString() })).statusCode).toBe(403);
    expect((await call(client, 'updates?memberId=' + owner.id)).statusCode).toBe(400);
    expect((await call(client, 'updates/seen', { through: '2999-01-01T00:00:00.000Z' })).statusCode).toBe(409);
    for (const q of ['end=2025-02-29', 'end=2999-01-01', 'days=1', 'days=91', 'memberId=' + client.id]) {
      expect((await call(owner, 'daily?' + q)).statusCode, q).toBe(400);
    }
    expect(await feed()).toMatchObject({ unread: 0, items: [] });
    const latest = await report();
    expect(latest.timeZone).toBe('Australia/Brisbane');
    expect(latest.days).toHaveLength(7);
    expect(latest.days[0]).toMatchObject({ partial: true, revenueCents: 0, averageScore: null });
    expect(latest.days[1]).toMatchObject({ partial: false, contributionCents: 0 });
  });

  it('deduplicates stages, shows delays and recovery, and filters other buyers and operator activity', async () => {
    const earlier = new Date(Date.now() - 3600_000);
    const { id } = await db.billingOrder.create({ data: {
      ...brief(), status: 'IN_PROGRESS', acceptedAt: new Date(Date.now() - 100_000_000), deliveryDays: 1,
      events: { create: ['PRODUCTION_STARTED', 'RECOVERY_SCHEDULED', 'SUPPORT', 'REVIEWED_MAXIMUM'].map(action => event(action, earlier)) },
      productions: { create: { version: 1, mode: 'native', capCents: 100, state: 'RUNNING', reason: 'Secret internalReason',
        expenses: { create: ['A','B'].map(operationKey => ({ ...operation, operationKey, maximumMicros: 101, createdAt: earlier })) } } },
    } });
    const other = await identity('CLIENT');
    await db.billingOrder.create({ data: { ...brief(), memberId: other.id, events: { create: event('DELIVERED', earlier) } } });
    const initial = await feed();
    expect(initial.unread).toBe(4);
    expect(initial.items.every(item => item.orderId === id && item.unread)).toBe(true);
    expect(initial.items.filter(item => item.attention)).toMatchObject([{ message: expect.stringContaining('late') }]);
    expect(initial.items.map(item => item.message)).toContain('Narration started.');
    expect((await feed()).items).toEqual(initial.items);
    expect((await read<StudioUpdatesView>(other, 'updates')).unread).toBe(1);
    expect((await mark(initial.asOf)).seenAt).toBe(initial.asOf);
    expect((await feed()).unread).toBe(0);
    expect((await read<StudioUpdatesView>(other, 'updates')).unread).toBe(1);
  });

  it('reminds buyers once a quote enters its final day and never backdates an alert before a short quote', async () => {
    const now = Date.now();
    const issue = (createdAt: Date, expiresAt: Date) => db.billingOrder.create({ data: {
      ...brief(), createdAt, expiresAt, status: 'QUOTED', quoteVersion: 1,
      events: { create: event('QUOTED', createdAt) },
    } });
    const later = new Date(now + 3600_000);
    const newlyIssued = await issue(new Date(now - 60_000), later);
    const older = await issue(new Date(now - 100_000_000), later);
    const expired = await issue(new Date(now - 200_000), new Date(now - 100_000));
    const updates = await feed();
    expect(updates.items.filter(item => item.orderId === newlyIssued.id)).toHaveLength(1);
    const reminders = updates.items.filter(item => item.message.includes('24 hours'));
    expect(reminders).toMatchObject([{ orderId: older.id, attention: true }]);
    expect(updates.items.filter(item => item.orderId === expired.id && item.attention)).toMatchObject([
      { message: expect.stringContaining('expired') },
    ]);
  });

  it('counts unread beyond the visible limit, respects acknowledgements across tabs and retains later alerts', async () => {
    const first = new Date(Date.now() - 50_000);
    const second = new Date(Date.now() - 10_000);
    const { id } = await db.billingOrder.create({ data: {
      ...brief(), events: { create: Array.from({ length: 44 }, () => event('QUOTED', first)) },
    } });
    const initial = await feed();
    expect(initial.unread).toBe(44);
    expect(initial.items).toHaveLength(40);
    const newest = await db.billingOrderEvent.create({ data: { ...event('PREVIEW', second), orderId: id } });
    await mark(first.toISOString());
    const last = await feed();
    expect(last.unread).toBe(1);
    expect(last.items[0]).toMatchObject({ unread: true, at: newest.createdAt.toISOString() });
    await mark(last.asOf);
    expect((await mark(first.toISOString())).seenAt).toBe(last.asOf);
    expect((await feed()).unread).toBe(0);
  });

  it('recognises only verified sales, counts late costs against closed orders and separates cancellation exposure', async () => {
    const before = new Date('2025-10-02T13:59:59.000Z');
    const after = new Date('2025-10-02T14:00:00.000Z');
    const memberId = client.id;
    const order = await db.billingOrder.create({ data: {
      ...brief(), status: 'DELIVERED', fulfillmentMode: 'native', startedAt: before, deliveredAt: after, acceptedAt: before,
      deliveryDays: 1, priceCents: 2200, creditCents: 200, operatorCostCents: 100,
      satisfaction: { score: 5, note: 'Secret feedback', dislikes: ['Secret note'] },
      events: { create: [
        event('PREVIEW', before), event('QA_PASSED', after), event('REVISION_REQUESTED', after),
        event('PRODUCTION_HELD', after), event('RECOVERY_SCHEDULED', after),
      ] },
      productions: { create: [1, 2].map(version => ({
        mode: 'native', version, capCents: 500, state: 'DELIVERED',
        expenses: { create: { ...operation, operationKey: 'art', maximumMicros: 200_000, spentMicros: 100_001, settledAt: new Date() } },
      })) },
    } });
    const orderId = order.id;
    await db.$transaction(async tx => {
      await creditPayment(tx, { memberId, eventId: randomUUID(), paymentId: randomUUID(), amountCents: 9000 });
      await reserveOrder(tx, { memberId, orderId, amountCents: 2000 });
      await settleOrder(tx, { memberId, orderId });
    });
    const pending = await db.billingOrder.create({ data: {
      ...brief(), status: 'CANCELLED', startedAt: before, cancelledAt: after, operatorCostCents: 80,
      productions: { create: { version: 1, mode: 'native', capCents: 100, state: 'CANCELLED',
        expenses: { create: [
          { ...operation, operationKey: 'one', maximumMicros: 200_000, spentMicros: 150_000, settledAt: new Date() },
          { ...operation, operationKey: 'two', maximumMicros: 400_000 },
        ] } } },
    } });
    const query = '?days=3&end=2025-10-03';
    const first = await report(query);
    expect(first.days[0]).toMatchObject({
      date: '2025-10-03', partial: false, accepted: 0, delivered: 1, cancelled: 1, previews: 1, withDeadline: 0,
      revisions: 1, recoveries: 1, holds: 1, revenueCents: 2000, generationCents: 21, cancellationCostCents: 15,
      operatorCents: 180, overheadCents: 100, pendingCents: 40, contributionCents: 1644, unverified: 0, ratings: 1, averageScore: 5,
    });
    expect(first.days[1]).toMatchObject({ date: '2025-10-02', accepted: 1, previews: 1, withDeadline: 1, onTime: 1, delivered: 0, revenueCents: 0 });
    expect(first.days[2]).toMatchObject({ date: '2025-10-01', contributionCents: 0 });
    await db.orderSpend.updateMany({ where: { production: { orderId: pending.id }, spentMicros: null },
      data: { spentMicros: 100_000, settledAt: new Date() } });
    const changed = await report(query);
    expect(changed.days[0]).toMatchObject({ cancellationCostCents: 25, pendingCents: 0, contributionCents: 1674 });
    await db.billingReceipt.updateMany({ where: { orderId, kind: 'SETTLE' }, data: { amountCents: 1000 } });
    expect((await report(query)).days[0]).toMatchObject({ unverified: 1, revenueCents: 0, contributionCents: -326 });
  });

  it('respects short and long reporting days across both clock changes', async () => {
    c.env.STUDIO_REPORT_TIMEZONE = 'America/New_York';
    for (const [day, start, end] of [
      ['2025-03-09','2025-03-09T05:00Z','2025-03-10T04:00Z'],
      ['2025-11-02','2025-11-02T04:00Z','2025-11-03T05:00Z'],
    ] as const) {
      const from = Date.parse(start), until = Date.parse(end);
      await db.billingOrder.createMany({ data: [from - 1, from, until - 1, until].map(time => ({
        ...brief(), status: 'RESERVED', acceptedAt: new Date(time),
      })) });
      const days = (await report('?days=2&end=' + day)).days;
      expect(days[0]).toMatchObject({ date: day, accepted: 2 });
      expect(days[1]?.accepted).toBe(1);
    }
  });
});
