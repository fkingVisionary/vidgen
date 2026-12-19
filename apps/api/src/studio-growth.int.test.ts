import { randomUUID } from 'node:crypto';
import type { GrowthReport } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment } from './billing-ledger.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';
import { day } from './studio-growth-model.ts';

const db = useTestDatabase();
const owner = randomUUID();
const client = randomUUID();
const other = randomUUID();
const producer = randomUUID();
const root = '/api/billing/growth';
const today = (n: number) => new Date(Date.now() + n * day);
const lead = { source: 'youtube', segment: 'creators', campaign: 'pilot', referral: 'partner', niche: 'History', configuredAt: today(-7) };
const brief = { memberId: client, brief: 'Confidential words', targetSeconds: 30, style: 'Cartoon', status: 'DELIVERED' };
const session = (id: string) => ({ cookie: 'studio=' + id, 'x-studio-member': id, 'x-studio-action': '1' });

let app: FastifyInstance;
let c: AppContainer;

beforeEach(async () => {
  const env = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-growth-build',
    STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'growth', STUDIO_BILLING: 'sandbox',
    STUDIO_STOREFRONT: 'open', STUDIO_FULFILLMENT: 'rehearsal', STUDIO_PLAN_CAPACITY: '16', STUDIO_PLAN_PROTECTED: '2',
    STUDIO_PLAN_RECOVERY: '2', STUDIO_OVERHEAD_CENTS: '50', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
    STUDIO_MONTHLY_CAP_CENTS: '100000', STUDIO_ORDER_CAP_CENTS: '5000', STUDIO_CALL_CAP_CENTS: '5000',
    STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(), WORKER_ENABLED: 'false',
    STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Cartoon', episodeMinutes: 2, episodeCents: 32000, sampleCents: 1800,
      deliveryDays: 4, revisionLimit: 1 }),
  });
  await assertStudioBinding(db, env);
  for (const [id, role] of new Map([[owner, 'OWNER'], [client, 'CLIENT'], [other, 'CLIENT'], [producer, 'PRODUCER']])) {
    await db.studioMember.create({ data: {
      id, role, email: id + '@example.test', name: role, passwordHash: 'private',
      sessions: { create: { tokenHash: tokenHash(id), expiresAt: today(1) } },
    } });
  }
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
});
afterEach(async () => { await app?.close(); await c?.close(); });

async function report() {
  const result = await app.inject({ method: 'GET', url: root, headers: session(owner) });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.headers['cache-control']).toMatch(/no-store/);
  expect(result.body).not.toMatch(/Confidential words|secret-token|cancellation details|digest-value/);
  return result.json<GrowthReport>();
}

describe('commercial rehearsal report', () => {
  it('attributes once per tracked visitor, rounds costs per order and separates recurring cash from delivered revenue', async () => {
    expect((await app.inject({ method: 'GET', url: root })).statusCode).toBe(401);
    for (const id of [client, producer]) {
      expect((await app.inject({ method: 'GET', url: root, headers: session(id) })).statusCode).toBe(403);
    }
    await db.studioProspect.create({ data: { ...lead, tokenHash: 'secret-token', email: client + '@example.test',
      memberId: client, status: 'joined', joinedAt: today(-6), contact: true } });
    await db.studioCampaign.create({ data: { id: 'pilot', costCents: 4000 } });
    await db.studioPlan.create({ data: { memberId: client, tier: 'creator', status: 'active', slots: 2, priceCents: 64000,
      nextSlots: 4, nextTier: 'growth', nextPriceCents: 128000, periodEnd: today(20) } });
    await db.studioPlanEvent.create({ data: { memberId: client, createdAt: today(-1), action: 'start', amountCents: 64000,
      digest: 'digest-value', feedback: 'cancellation details' } });
    await db.billingOrder.create({ data: { ...brief, kind: 'SAMPLE', priceCents: 1800, deliveredAt: today(-4) } });
    const sale = await db.billingOrder.create({ data: { ...brief, kind: 'EPISODE', priceCents: 32000, creditCents: 1800,
      targetSeconds: 120, deliveredAt: today(-2), operatorCostCents: 800 } });
    for (const version of [1, 2]) {
      await db.orderProduction.create({ data: {
        orderId: sale.id, mode: 'rehearsal', version, state: 'DELIVERED', capCents: 5000,
        expenses: { create: {
          operationKey: 'artwork', service: 'local', operation: 'mock', model: 'fixture', maximumMicros: 8000n, spentMicros: 5000n, settledAt: today(-3),
        } },
      } });
    }
    await db.billingOrder.create({ data: { ...brief, status: 'CANCELLED', kind: 'EPISODE', operatorCostCents: 100,
      productions: { create: { version: 1, mode: 'rehearsal', capCents: 5000, state: 'CANCELLED',
        expenses: { create: { operationKey: 'audio', service: 'local', operation: 'mock', model: 'fixture', maximumMicros: 10_001n } } } } } });
    const view = await report();
    expect(view.funnel).toMatchObject({ visits: 1, registrations: 2, trackedRegistrations: 1, buyers: 1,
      samples: 1, convertedSamples: 1, episodes: 1, convertedEpisodes: 1, subscriptions: 1,
      spendCents: 4000, cacCents: 4000, revenueCents: 32000, contributionCents: 30949 });
    expect(view.attribution.find(row => row.label === 'pilot')).toMatchObject({ trackedBuyers: 1, spendCents: 4000, cacCents: 4000 });
    expect(view.attribution.find(row => row.label === 'partner')).toMatchObject({ trackedBuyers: 1, spendCents: 0 });
    expect(view.capacity).toMatchObject({ total: 16, committed: 4, protected: 2, recovery: 2, available: 8 });
    expect(view.recurring).toMatchObject({ mrrCents: 64000, costs30dCents: 1051, pendingCents: 2 });
    expect(view.projections[0]?.renewalsCents).toBe(128000);
    await db.studioBinding.update({ where: { slot: 1 }, data: { intakeClosed: true } });
    expect((await report()).capacity.available).toBe(0);
  });

  it('derives current follow-ups without writes and removes an opted-out buyer immediately', async () => {
    const data = { ...lead, memberId: client, email: client + '@example.test', status: 'joined', contact: true };
    const row = await db.studioProspect.create({ data: { ...data, tokenHash: 'secret-token' } });
    await db.studioProspect.create({ data: { ...lead, status: 'saved', tokenHash: 'secret-token-2',
      email: 'first@example.test', contact: true, updatedAt: today(-1) } });
    await db.studioPlan.create({ data: { memberId: client, tier: 'creator', status: 'active', slots: 2, priceCents: 64000, periodEnd: today(2) } });
    await db.$transaction(tx => creditPayment(tx, { paymentId: 'sim:cash', eventId: 'test:1',
      memberId: client, amountCents: 64000, expiresAt: today(4) }));
    const view = await report();
    expect(view.drafts.map(d => d.trigger).sort()).toEqual(['Monthly credit expiring', 'Unfinished setup']);
    expect(view.funnel.revenueCents).toBe(0);
    expect((await report()).drafts).toEqual(view.drafts);
    const unsubscribed = await app.inject({ method: 'POST', url: '/api/billing/prospects/' + row.id + '/unsubscribe',
      headers: session(owner), payload: {} });
    expect(unsubscribed.statusCode).toBe(200);
    const fresh = await report();
    expect(fresh.drafts.map(d => d.recipient)).toEqual(['first@example.test']);
    expect(await db.billingReceipt.count()).toBe(1);
    expect(await db.job.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
  });
});
