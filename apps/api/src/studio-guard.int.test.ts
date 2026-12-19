import { randomUUID } from 'node:crypto';
import type { GuardView } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { requireSchedule } from './order-schedule.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const root = '/api/billing/command/guard';
const [buyer, other, owner] = [randomUUID(), randomUUID(), randomUUID()] as const;
const offer = { style: 'Illustrated', episodeMinutes: 2, episodeCents: 3200, sampleCents: 500, deliveryDays: 4, revisionLimit: 1 };
const config = {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-membership-build',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'command-test', STUDIO_BILLING: 'sandbox',
  STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REQUIRE_RIGHTS: 'true',
  STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
  STUDIO_ORDER_LIMIT: '2', STUDIO_RESERVED_SLOTS: '0', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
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

const command = '/api/billing/command';
const hour = 3_600_000;
const after = (hours: number) => new Date(Date.now() + hours * hour);
const schedule = (hours: number) => ({ action: 'schedule', dueAt: after(hours).toISOString(), title: 'Private episode', minutes: 30 });
const outage = { action: 'outage', provider: 'image' };
const data = { memberId: buyer, style: 'Illustrated', targetSeconds: 120, brief: 'Private brief', kind: 'EPISODE', priceCents: 3200 };

async function view() {
  const response = await call(owner);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<GuardView>();
}

describe('owner command centre', () => {
  it('requires an owner for both reports and binds every change to their session', async () => {
    for (const url of [root, command]) {
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect((await call(other, undefined, url)).statusCode).toBe(403);
      expect((await call(buyer, undefined, url)).statusCode).toBe(403);
      const report = await call(owner, undefined, url);
      expect(report.statusCode, report.body).toBe(200);
      expect(report.headers['cache-control']).toContain('no-store');
    }
    expect((await call(other, outage)).statusCode).toBe(403);
    expect((await call(buyer, schedule(12))).statusCode).toBe(403);
    expect((await call(owner, outage, root, buyer)).statusCode).toBe(401);
    for (const missing of ['x-studio-member', 'x-studio-action']) {
      const headers: Record<string, string> = { cookie: 'studio=' + owner, 'x-studio-action': '1', 'x-studio-member': owner };
      delete headers[missing];
      expect((await app.inject({ url: root, method: 'POST', headers, payload: outage })).statusCode).toBe(403);
    }
    expect((await call(owner, { ...outage, spend: true })).statusCode).toBe(400);
    expect((await call(owner, { ...schedule(1), minutes: 181 })).statusCode).toBe(400);
    expect((await call(owner, schedule(-1))).statusCode).toBe(409);
    expect(await db.studioSafetyEvent.count()).toBe(0);
    expect(await db.studioDeadline.count()).toBe(0);
  });

  it('refuses mismatched studio bindings for both reads and writes', async () => {
    await db.studioBinding.update({ where: { slot: 1 }, data: { workspaceId: 'other-customer' } });
    for (const request of [call(owner), call(owner, undefined, command), call(owner, schedule(12)), call(owner, outage)]) {
      expect((await request).statusCode).toBe(409);
    }
    expect(await db.studioDeadline.count()).toBe(0);
    expect(await db.studioSafetyEvent.count()).toBe(0);
  });

  it('protects near deadlines, closes new sales and waitlists a late application without displacing work or funding it', async () => {
    const accepted = await db.billingOrder.create({ data: { ...data, status: 'RESERVED', acceptedAt: new Date(), deliveryDays: 4 } });
    const publicRoute = (url: string, payload?: object) => app.inject({
      url: '/api/showcase' + url, method: payload ? 'POST' : 'GET', headers: { 'x-studio-action': '1' }, ...(payload && { payload }),
    });
    expect((await publicRoute('')).json()).toMatchObject({ open: true });
    const { token } = (await publicRoute('/visit', { source: 'studio', campaign: '', segment: 'channels', referral: '' })).json();
    const config = { name: 'Demo', niche: 'Art', topic: 'Test story', look: 'paper', voice: 'warm', episodes: 2 };
    expect((await publicRoute('/plan', { token, config })).statusCode).toBe(200);
    expect((await call(owner, schedule(70))).statusCode).toBe(200);
    expect((await view()).protectedSlots).toBe(0);
    const near = schedule(12);
    const duplicate = await Promise.all([call(owner, near), call(owner, near)]);
    expect(duplicate.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const status = await view();
    expect(status).toMatchObject({ protectedSlots: 1, full: true });
    expect((await call(owner, undefined, command)).json().schedule).toMatchObject({ customerSlots: 1, freeSlots: 0 });
    const quote = await db.billingOrder.create({ data: { ...data, status: 'QUOTED', deliveryDays: 4 } });
    await expect(db.$transaction(tx => requireSchedule(tx, c.env, quote, new Date()))).rejects.toThrow(/capacity/);
    const catalogue = await publicRoute('');
    expect(catalogue.json()).toMatchObject({ open: false, remaining: 0 });
    expect(catalogue.body).not.toContain(near.title);
    const applied = await publicRoute('/join', { token, email: 'new@example.test', contact: false, displayName: 'New' });
    expect(applied.json()).toEqual({ status: 'waitlisted' });
    const plans = await call(buyer, undefined, '/api/billing/plans');
    expect(plans.json().offers.map((o: { availability: string }) => o.availability)).toEqual(['full', 'full', 'full']);
    expect(await db.studioMember.count()).toBe(3);
    expect(await db.billingReservation.count()).toBe(0);
    const finish = { action: 'finish', id: status.episodes[0]!.id };
    expect((await call(owner, finish)).statusCode).toBe(200);
    expect((await call(owner, finish)).statusCode).toBe(409);
    expect((await publicRoute('')).json().open).toBe(true);
    await db.$transaction(tx => requireSchedule(tx, c.env, quote, new Date()));
    expect(await db.billingOrder.findUnique({ where: { id: accepted.id } })).toEqual(accepted);
    expect(await db.job.count()).toBe(0);
    expect(await db.studioProspect.count({ where: { status: 'waitlisted' } })).toBe(1);
  });

  it('deduplicates incident reports, rejects generic dismissal, and keeps the studio stopped after review', async () => {
    await Promise.all([call(owner, outage), call(owner, outage)]);
    const guard = await view();
    expect(guard).toMatchObject({ paused: true, alerts: [{ reason: 'PROVIDER', canReview: false }] });
    expect(await db.studioSafetyEvent.count()).toBe(1);
    expect((await call(owner, { action: 'review', key: guard.alerts[0]!.key })).statusCode).toBe(409);
    const reviewed = await call(owner, { activeId: guard.stopId, reviewed: true }, '/api/billing/orders/safety/review');
    expect(reviewed.json()).toMatchObject({ activeId: null, paused: true, closed: true });
    expect(await db.studioBinding.findFirst()).toMatchObject({ safetyStopId: null, productionPaused: true, intakeClosed: true });
    expect(await db.orderSpend.count()).toBe(0);
  });

  it('drafts for delayed orders, flags repeated revisions and closed-order losses and invalidates stale acknowledgements', async () => {
    const order = await db.billingOrder.create({ data: { ...data, status: 'IN_PROGRESS', acceptedAt: after(-48), deliveryDays: 1 } });
    await db.billingOrder.create({ data: { ...data, status: 'CANCELLED', operatorCostCents: 100, cancelledAt: new Date() } });
    const event = { orderId: order.id, actorId: buyer, action: 'REVISION_REQUESTED' };
    await db.billingOrderEvent.createMany({ data: [event, event, event] });
    const { alerts } = await view();
    expect(alerts.map(a => a.reason).sort()).toEqual(['DELIVERY', 'PRICING', 'REVISIONS']);
    expect(alerts[0]).toMatchObject({ orderId: order.id, draft: expect.stringContaining('missed') });
    expect(JSON.stringify(alerts)).not.toContain(data.brief);
    const key = alerts.find(a => a.reason === 'REVISIONS')!.key;
    for (let i = 0; i < 2; i++) expect((await call(owner, { action: 'review', key })).statusCode).toBe(200);
    expect(await db.studioAdvisoryReview.count()).toBe(1);
    expect((await view()).alerts.find(a => a.key === key)?.reviewed).toBe(true);
    await db.billingOrderEvent.create({ data: event });
    expect((await call(owner, { action: 'review', key })).statusCode).toBe(409);
    expect((await view()).alerts.every(a => !a.reviewed)).toBe(true);
    await db.billingOrder.update({ where: { id: order.id }, data: { status: 'IN_REVIEW' } });
    expect((await view()).alerts.some(a => a.draft)).toBe(false);
    expect(await db.billingOrderEvent.count()).toBe(4);
    expect(await db.studioCase.count()).toBe(0);
    expect(await db.orderSpend.count()).toBe(0);
  });
});
