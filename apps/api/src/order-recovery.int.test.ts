import { randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders, OrderSpendError, ProviderError } from '@docengine/providers';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { creditPayment, reserveOrder } from './billing-ledger.ts';
import { createContainer, type AppContainer, type Connectivity } from './container.ts';
import { parseEnv } from './env.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { MediaFailure, TransientMediaFailure } from './order-media-qa.ts';
import { recordFailure } from './order-recovery.ts';
import { retryProduction, showProduction } from './order-state.ts';

const db = useTestDatabase();
const past = new Date(0);
const channelSlug = 'recovery-test';
let c: AppContainer;
afterEach(async () => { await c?.close(); });

async function setup(mode: 'native' | 'rehearsal' = 'native', limit = 2) {
  const style = 'Wildlife';
  const env = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!,
    STUDIO_ID: 'recovery-test', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    STUDIO_STANDARD_OFFER: JSON.stringify({ style, sampleCents: 3000, episodeCents: 5000, episodeMinutes: 2, revisionLimit: 1, deliveryDays: 2 }),
    STUDIO_ORDER_CHANNEL: channelSlug, STUDIO_FULFILLMENT: 'rehearsal', STUDIO_AUTO_RECOVERIES: String(limit),
    STUDIO_CALL_CAP_CENTS: '1000', STUDIO_ORDER_CAP_CENTS: '1500', STUDIO_MONTHLY_CAP_CENTS: '20000',
    STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
  });
  const base = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  c = { ...base, env: { ...env, STUDIO_FULFILLMENT: mode, STUDIO_NATIVE_SAMPLES: true, STUDIO_MAX_VIDEO_COST_USD: 20 } };
  await db.studioBinding.create({ data: {
    slot: 1, workspaceId: env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: mode,
  } });
  const { id: memberId } = await db.studioMember.create({ data: {
    role: 'CLIENT', name: 'Buyer', email: 'buyer@example.test', passwordHash: 'unused',
  } });
  const order = await db.billingOrder.create({ data: {
    memberId, kind: 'SAMPLE', brief: 'A private wildlife commission.', style, targetSeconds: 30, priceCents: 3000,
    acceptedAt: new Date(), status: 'RESERVED', fulfillmentMode: mode,
    ...(mode === 'native' && { creative: { kit: { name: 'Cove', audience: 'Families', tone: 'Quiet', voice: 'warm', color: '#11CC88', look: 'paper' } } }),
  } });
  await db.$transaction(async tx => {
    await creditPayment(tx, { memberId, paymentId: randomUUID(), eventId: randomUUID(), amountCents: 3000 });
    await reserveOrder(tx, { memberId, orderId: order.id, amountCents: 3000 });
  });
  const where = { id: randomUUID() };
  await db.orderProduction.create({ data: { ...where, orderId: order.id, version: 1, mode, channelSlug, capCents: 1500 } });
  const read = () => db.orderProduction.findUniqueOrThrow({ where });
  const due = () => db.orderProduction.update({ where, data: { nextRunAt: past } });
  const claim = async (leaseUntil = new Date(Date.now() + 120_000)) => {
    const lease = randomUUID();
    const run = await db.orderProduction.update({ where, data: { lease, leaseUntil, state: 'RUNNING' } });
    return { ...run, lease };
  };
  const events = () => db.billingOrderEvent.findMany({
    where: { orderId: order.id, action: { in: ['RECOVERY_SCHEDULED', 'PRODUCTION_HELD'] } },
    orderBy: { createdAt: 'asc' }, select: { action: true, details: true },
  });
  return { order, read, due, claim, events };
}

describe('bounded production recovery', () => {
  it('reuses the same master after a storage interruption, checks all media and only submits one private preview', async () => {
    const { read, due, order, events } = await setup('rehearsal');
    const storage = vi.spyOn(c.providers.storage, 'getRange')
      .mockRejectedValueOnce(new ProviderError('s3', 'PRIVATE-OBJECT', true, { status: 503 }));
    const before = Date.now();
    await runOrderProduction(c);
    const saved = await read();
    expect(saved).toMatchObject({ state: 'QA', attempts: 1, recoveryCount: 1, lease: null, leaseUntil: null });
    expect(saved.assetId).toBeTruthy();
    expect(+saved.nextRunAt).toBeGreaterThanOrEqual(before + 30_000);
    const retryAt = saved.nextRunAt.toISOString();
    expect(await events()).toEqual([{ action: 'RECOVERY_SCHEDULED', details: { version: 1, recoveryCount: 1, retryAt } }]);
    expect(await showProduction(db, c.env, order, false)).toMatchObject({
      state: 'QA', recoveryCount: 1, retryAt, reason: null, stage: expect.stringMatching(/automatically/),
    });
    expect(JSON.stringify(await showProduction(db, c.env, order, true))).not.toContain('PRIVATE-OBJECT');
    await runOrderProduction(c);
    expect((await read()).attempts).toBe(1);
    await due();
    await Promise.all([runOrderProduction(c), runOrderProduction(c)]);
    expect(await read()).toMatchObject({ state: 'REVIEW', assetId: saved.assetId, recoveryCount: 1, attempts: 2, reason: null });
    expect((await showProduction(db, c.env, order, false))?.retryAt).toBeUndefined();
    expect(storage.mock.calls.length).toBeGreaterThan(1);
    expect(new Set(storage.mock.calls.map(([key]) => key)).size).toBe(1);
    expect(await db.orderSpend.count()).toBe(1);
    expect(await db.mediaAsset.count()).toBe(1);
    expect(await db.billingDelivery.count()).toBe(1);
    expect(await db.billingReservation.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: 'RESERVED' });
  });

  it('optionally stops intake on a failed readiness recheck without generation, retries or disclosing raw errors', async () => {
    const { read, order } = await setup();
    c = { ...c, env: { ...c.env, STUDIO_PROVIDER_STOP: true } };
    const offline: Connectivity = { storage: 'ok', storageDetail: null, voice: 'error', voiceDetail: 'PRIVATE-VOICE' };
    c.connectivity = { done: Promise.resolve(offline), current: () => offline };
    c.providers.voice.check = vi.fn(async () => ({ ok: false, detail: 'PRIVATE-VOICE' }));
    await runOrderProduction(c);
    await runOrderProduction(c);
    expect(c.providers.voice.check).toHaveBeenCalledTimes(1);
    expect(await read()).toMatchObject({ state: 'HELD', recoveryCount: 0, lease: null });
    const incidents = await db.studioSafetyEvent.findMany();
    expect(incidents).toMatchObject([{ provider: 'readiness', orderId: order.id, reason: 'EMERGENCY' }]);
    expect(JSON.stringify(incidents)).not.toContain('PRIVATE-VOICE');
    expect(await db.studioBinding.findFirst()).toMatchObject({
      intakeClosed: true, productionPaused: true, safetyStopId: incidents[0]!.id,
    });
    expect(await db.orderSpend.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('bounds preflight retries, doubles the delay, respects a pause and keeps explicit retries separate from automatic recovery', async () => {
    const { read, due, order, events } = await setup();
    const offline: Connectivity = { storage: 'ok', storageDetail: null, voice: 'error', voiceDetail: 'PRIVATE-VOICE' };
    c.connectivity = { done: Promise.resolve(offline), current: () => offline };
    const check = vi.fn(async () => ({ ok: false, detail: 'PRIVATE-VOICE' }));
    c.providers.voice.check = check;
    await runOrderProduction(c);
    expect(await read()).toMatchObject({ state: 'QUEUED', recoveryCount: 1, lease: null });
    await due();
    await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: true } });
    await runOrderProduction(c);
    expect(check).toHaveBeenCalledTimes(1);
    await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: false } });
    const before = Date.now();
    await runOrderProduction(c);
    expect(+((await read()).nextRunAt)).toBeGreaterThanOrEqual(before + 60_000);
    await due();
    await runOrderProduction(c);
    await runOrderProduction(c);
    expect(await read()).toMatchObject({ state: 'HELD', attempts: 3, recoveryCount: 2, lease: null });
    expect(await events()).toMatchObject([
      { action: 'RECOVERY_SCHEDULED', details: { version: 1, recoveryCount: 1 } },
      { action: 'RECOVERY_SCHEDULED', details: { version: 1, recoveryCount: 2 } },
      { action: 'PRODUCTION_HELD', details: { version: 1, recoveryCount: 2 } },
    ]);
    expect(JSON.stringify(await read())).not.toContain('PRIVATE-VOICE');
    await db.$transaction(tx => retryProduction(tx, c.env, order));
    await runOrderProduction(c);
    expect(await read()).toMatchObject({ state: 'HELD', attempts: 4, recoveryCount: 2 });
    expect(await db.orderSpend.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('fences expired workers, meters interruption before work and stops on an ambiguous payment, even at zero estimated cost', async () => {
    const { read, due, claim, order, events } = await setup();
    const stale = await claim(past);
    const error = new TransientMediaFailure('Storage offline');
    await recordFailure(c, stale, randomUUID(), error);
    expect(await events()).toHaveLength(0);
    await Promise.all([runOrderProduction(c), runOrderProduction(c)]);
    expect(await read()).toMatchObject({ state: 'RUNNING', recoveryCount: 1, lease: null });
    await due();
    await db.orderSpend.create({ data: {
      productionId: stale.id, operationKey: 'sample:voice', service: 'elevenlabs', operation: 'voice', model: 'test', maximumMicros: 0n,
    } });
    await claim(past);
    await runOrderProduction(c);
    expect(await read()).toMatchObject({ state: 'HELD', recoveryCount: 1, reason: expect.stringMatching(/Outstanding/) });
    expect(await db.orderSpend.count()).toBe(1);
    expect(await events()).toHaveLength(2);
    expect(await showProduction(db, c.env, order, true)).toMatchObject({
      canRetry: false, pendingCents: 0, pendingRequests: [{ maximumMicros: '0', service: 'elevenlabs' }],
    });
    expect((await showProduction(db, c.env, order, false))?.pendingRequests).toBeUndefined();
    await expect(db.$transaction(tx => retryProduction(tx, c.env, order))).rejects.toThrow(/pending/);
  });

  it.each([
    new MediaFailure('The master contains missing or silent audio.'),
    new OrderSpendError('The order limit would be exceeded.'),
    new ProviderError('anthropic', 'PRIVATE-CALL', true, { status: 503 }),
    new Error('PRIVATE-UNKNOWN'),
  ])('holds nonrecoverable work once and never stores raw provider errors (%s)', async error => {
    const { claim, read, events } = await setup();
    const current = await claim();
    await Promise.all([recordFailure(c, current, randomUUID(), error), recordFailure(c, current, randomUUID(), error)]);
    expect(await read()).toMatchObject({ state: 'HELD', recoveryCount: 0, lease: null });
    expect((await read()).reason).not.toMatch(/PRIVATE/);
    expect(await events()).toEqual([{ action: 'PRODUCTION_HELD', details: { version: 1, recoveryCount: 0 } }]);
  });

  it('does not reactivate a cancelled order or a lease belonging to a different worker', async () => {
    const { claim, order, events } = await setup();
    const old = await claim();
    const current = await claim();
    const error = new TransientMediaFailure('Storage offline');
    await recordFailure(c, old, randomUUID(), error);
    await db.billingOrder.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
    await recordFailure(c, current, randomUUID(), error);
    expect(await events()).toHaveLength(0);
  });

  it('can disable recovery even after a worker dies', async () => {
    const { claim, read } = await setup('native', 0);
    await claim(past);
    await runOrderProduction(c);
    expect(await read()).toMatchObject({ state: 'HELD', recoveryCount: 0, lease: null });
  });
});
