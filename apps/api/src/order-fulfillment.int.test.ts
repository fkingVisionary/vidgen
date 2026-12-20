import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { BillingOrder } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import type { LedgerBalance } from './billing-ledger.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { assertStudioBinding } from './studio-binding.ts';

const db = useTestDatabase();
const orders = '/api/billing/orders';
const offer = { style: 'Paper cutouts', sampleCents: 1800, episodeCents: 32000, episodeMinutes: 20, revisionLimit: 1, deliveryDays: 4 };
const sample = { kind: 'SAMPLE', brief: 'A private sample about a lighthouse at dusk', standard: true };
const accept = { quoteVersion: 1 };
const cancel = { reason: 'Release the unused funds' };
const token = () => randomBytes(24).toString('hex');
type Account = { id: string; cookie: string };
let c: AppContainer;
let app: FastifyInstance;

afterEach(async () => { await app?.close(); await c?.close(); });

function call(user: Account | null, url: string, payload?: object) {
  return app.inject({
    url, method: payload ? 'POST' : 'GET', headers: { cookie: user?.cookie ?? '', 'x-studio-action': '1' },
    ...(payload ? { payload } : {}),
  });
}

async function join(invitation: string): Promise<Account> {
  const res = await call(null, '/api/studio/accept', { token: invitation, name: 'Test member', password: token() });
  expect(res.statusCode, res.body).toBe(200);
  return { id: res.json().user.id, cookie: String(res.headers['set-cookie']).split(';')[0]! };
}

async function invite(owner: Account) {
  const res = await call(owner, '/api/studio/invites', { email: randomUUID() + '@example.test', role: 'CLIENT' });
  expect(res.statusCode, res.body).toBe(200);
  return join(res.json().token);
}

async function setup(monthlyCap = '10000') {
  const bootstrap = token();
  const env = parseEnv({
    NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-fulfillment-build',
    STUDIO_ID: 'order-rehearsal', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    STUDIO_BOOTSTRAP_EMAIL: 'owner@example.test', STUDIO_BOOTSTRAP_TOKEN: bootstrap,
    STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: 'rehearsal',
    STUDIO_ORDER_CAP_CENTS: '2000', STUDIO_MONTHLY_CAP_CENTS: monthlyCap, STUDIO_CALL_CAP_CENTS: '1500',
    STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
  });
  await assertStudioBinding(db, { ...env, STUDIO_BILLING: 'off', STUDIO_FULFILLMENT: 'off' });
  await assertStudioBinding(db, env);
  await expect(assertStudioBinding(db, { ...env, STUDIO_FULFILLMENT: 'off' })).rejects.toThrow(/automation mode/);
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
  const owner = await join(bootstrap);
  const buyer = await invite(owner);
  const response = await call(buyer, orders, sample);
  expect(response.statusCode, response.body).toBe(201);
  const draft = response.json<BillingOrder>();
  expect(draft).toMatchObject({ status: 'QUOTED', targetSeconds: 30, priceCents: 1800, quoteVersion: 1 });
  return { owner, buyer, id: draft.id, path: orders + '/' + draft.id };
}

async function topUp(owner: Account, buyer: Account) {
  const response = await call(owner, '/api/billing/sandbox', { memberId: buyer.id, action: 'TOP_UP', requestId: randomUUID() });
  expect(response.statusCode, response.body).toBe(200);
}

async function order(user: Account, path: string, payload?: object) {
  const res = await call(user, path, payload);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<BillingOrder>();
}

async function wallet(user: Account) {
  const res = await call(user, '/api/billing');
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers['cache-control']).toContain('no-store');
  const { accounts } = res.json<{ accounts: (LedgerBalance & { id: string })[] }>();
  expect(accounts).toMatchObject([{ id: user.id }]);
  expect(res.body).not.toMatch(/refundablePayments|paymentId|operationKey|maximumMicros|spentMicros|projectId|storageKey/);
  return accounts[0]!;
}

/** The local encoder can create mock clips, but no pipeline work or paid generation. */
async function verifyLocalOnly(versions: number) {
  expect(await db.job.count()).toBe(0);
  expect(await db.providerCall.count()).toBe(0);
  expect(await db.publication.count()).toBe(0);
  expect(await db.animationRender.count()).toBe(0);
  expect(await db.mediaAsset.count()).toBe(versions);
  expect(await db.mediaAsset.count({ where: {
    isMock: true, provider: 'order-rehearsal', kind: 'VIDEO_CLIP', mimeType: 'video/mp4',
    durationMs: 30_000, project: { archivedAt: { not: null } },
  } })).toBe(versions);
  expect(await db.billingDelivery.count()).toBe(versions);
  expect(await db.orderSpend.count()).toBe(versions);
  expect(await db.orderSpend.count({ where: { spentMicros: 400_000n, settledAt: { not: null } } })).toBe(versions);
}

async function preview(buyer: Account, path: string, version: number) {
  const current = await order(buyer, path);
  const url = path + '/preview/' + version + '/master';
  expect(current).toMatchObject({
    status: 'IN_REVIEW', previewVersion: version, previewUrl: url, downloadUrl: null, operatorCostCents: null, supportMinutes: null,
    production: {
      state: 'REVIEW', version, mode: 'rehearsal', capCents: null, spentCents: null, pendingCents: null,
      monthlyCents: null, monthlyCapCents: null, projectId: null, canRetry: false,
    },
  });
  expect((await call(buyer, path + '/delivery/' + version + '/master')).statusCode).toBe(404);
  const file = await call(buyer, url);
  expect(file.statusCode).toBe(200);
  expect(file.headers['content-type']).toContain('video/mp4');
  expect(file.headers['cache-control']).toContain('no-store');
  expect(file.rawPayload.subarray(4, 8).toString()).toBe('ftyp');
  const stored = await db.billingDelivery.findUniqueOrThrow({ where: { orderId_version: { orderId: current.id, version } } });
  expect(createHash('sha256').update(file.rawPayload).digest('hex')).toBe(stored.checksum);
  expect((await call(buyer, '/api/media/' + stored.assetId)).statusCode).toBe(403);
  return file.rawPayload;
}

describe('sandbox order production through the full HTTP app', () => {
  it('stops intake and spending together, keeping both paused after review and blocking stale resumes', async () => {
    const { owner, buyer, path } = await setup();
    await topUp(owner, buyer);
    const stop = orders + '/safety/stop';
    const review = orders + '/safety/review';
    const resume = orders + '/automation-pause';
    const intake = orders + '/intake';
    expect((await call(buyer, stop, {})).statusCode).toBe(403);
    const { activeId } = (await call(owner, stop, {})).json();
    expect((await call(owner, stop, {})).json()).toEqual({ activeId });
    expect((await call(owner, orders + '/health')).json().safety).toMatchObject({
      activeId, incidents: [{ id: activeId, reason: 'EMERGENCY', resolvedAt: null }],
    });
    expect((await call(buyer, orders)).body).not.toMatch(/intakeVersion|safetyStopped|EMERGENCY/);
    expect((await call(buyer, path + '/accept', accept)).statusCode).toBe(409);
    expect((await call(owner, resume, { paused: false, intakeVersion: 1 })).statusCode).toBe(409);
    expect((await call(owner, intake, { closed: false, version: 1 })).statusCode).toBe(409);
    expect((await call(buyer, review, { activeId, reviewed: true })).statusCode).toBe(403);
    expect((await call(owner, review, { activeId: randomUUID(), reviewed: true })).statusCode).toBe(409);
    expect((await call(owner, review, { activeId, reviewed: true })).json()).toEqual({ activeId: null, paused: true, closed: true });
    expect((await call(owner, orders)).json()).toMatchObject({ paused: true, intakeClosed: true, intakeVersion: 2 });
    expect((await call(owner, resume, { paused: false, intakeVersion: 1 })).statusCode).toBe(409);
    expect((await call(owner, resume, { paused: false, intakeVersion: 2 })).statusCode).toBe(200);
    expect((await call(owner, intake, { closed: false, version: 2 })).statusCode).toBe(200);
    expect((await call(buyer, path + '/accept', accept)).statusCode).toBe(200);
    expect(await db.studioSafetyEvent.findMany()).toMatchObject([{ actorId: owner.id, resolvedBy: owner.id }]);
  });

  it('deduplicates concurrent submissions per account, rejects a conflicting retry and recovers a lost response after closure', async () => {
    const { buyer, owner } = await setup();
    const other = await invite(owner);
    const requestId = randomUUID();
    const request = { ...sample, requestId };
    const [a, b, foreign] = await Promise.all([
      call(buyer, orders, request),
      call(buyer, orders, { requestId, standard: true, brief: ' ' + sample.brief, kind: 'SAMPLE' }),
      call(other, orders, request),
    ]);
    expect([a.statusCode, b.statusCode, foreign.statusCode]).toEqual([201, 201, 201]);
    expect(a.json().id).toBe(b.json().id);
    expect(a.json().id).not.toBe(foreign.json().id);
    expect(a.body).not.toMatch(/requestId|requestDigest/);
    expect((await call(buyer, orders, { ...request, brief: 'Another story' })).statusCode).toBe(409);
    const closed = await call(owner, orders + '/intake', { closed: true, version: 0 });
    expect(closed.json()).toEqual({ closed: true, version: 1 });
    expect((await call(buyer, orders, request)).json().id).toBe(a.json().id);
    expect(await db.billingOrderEvent.count({ where: { orderId: a.json().id } })).toBe(2);
    expect((await call(owner, orders)).body).not.toMatch(/requestId|requestDigest/);
    expect((await call(buyer, '/api/billing/export')).body).not.toMatch(/requestId|requestDigest/);
    expect(await db.billingReservation.count()).toBe(0);
  });

  it('serves a checksum-bound master report only to the current buyer or owner', async () => {
    const { buyer, owner, id, path } = await setup();
    const other = await invite(owner);
    const endpoint = path + '/master-check/1';
    await topUp(owner, buyer);
    await order(buyer, path + '/accept', accept);
    expect((await call(buyer, endpoint)).statusCode).toBe(404);
    await runOrderProduction(c);
    const current = await order(buyer, path);
    expect(current.status).toBe('IN_REVIEW');
    const report = await call(buyer, endpoint);
    expect(report.statusCode, report.body).toBe(200);
    expect(report.headers['cache-control']).toContain('no-store');
    expect(report.json()).toMatchObject({ report: { reportVersion: 1, videoCodec: 'h264', audioCodec: 'aac' } });
    // AAC padding varies slightly by encoder; retain the measured length
    // rather than replacing it with the nominal 30-second target.
    expect(Math.abs(report.json().report.durationMs - 30_000)).toBeLessThanOrEqual(150);
    expect(report.body).not.toMatch(/checksum|sizeBytes|storageKey|assetId|projectId|private/);
    expect((await call(owner, endpoint)).json()).toEqual(report.json());
    expect((await call(other, endpoint)).statusCode).toBe(404);
    expect((await call(null, endpoint)).statusCode).toBe(401);
    expect((await call(buyer, path + '/master-check/2')).statusCode).toBe(404);
    const where = { orderId_version: { orderId: id, version: 1 } };
    const run = await db.orderProduction.findUniqueOrThrow({ where });
    const quality = run.quality as Record<string, string | number>;
    await db.orderProduction.update({ where, data: { quality: { ...quality, checksum: '0'.repeat(64) } } });
    expect((await call(buyer, endpoint)).json()).toEqual({ report: null });
    await db.orderProduction.update({ where, data: { quality } });
    expect((await order(buyer, path + '/approve', { version: 1 })).status).toBe('DELIVERED');
    expect((await call(buyer, endpoint)).json()).toEqual(report.json());
    await verifyLocalOnly(1);
  }, 120_000);

  it('rejects stale tabs and closes intake independently of running orders and buyer approval', async () => {
    const { buyer, owner, path } = await setup();
    const other = await invite(owner);
    const stale = await app.inject({ method: 'POST', url: orders, payload: sample,
      headers: { cookie: other.cookie, 'x-studio-action': '1', 'x-studio-member': buyer.id } });
    expect(stale.statusCode).toBe(401);
    expect(await db.billingOrder.count()).toBe(1);
    const target = orders + '/intake';
    await topUp(owner, buyer);
    const close = { closed: true, version: 0 };
    expect((await call(buyer, target, close)).statusCode).toBe(403);
    const competing = await Promise.all([call(owner, target, close), call(owner, target, close)]);
    expect(competing.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect((await call(buyer, orders)).json()).toMatchObject({ intakeClosed: true });
    expect((await call(buyer, orders, sample)).statusCode).toBe(409);
    expect((await call(buyer, path + '/accept', accept)).statusCode).toBe(409);
    expect(await wallet(buyer)).toMatchObject({ availableCents: 5000, reservedCents: 0 });
    expect(await db.orderProduction.count()).toBe(0);
    expect((await call(owner, target, { closed: false, version: 0 })).statusCode).toBe(409);
    expect((await call(owner, target, { closed: false, version: 1 })).json()).toEqual({ closed: false, version: 2 });
    await order(buyer, path + '/accept', accept);
    expect((await call(owner, target, { closed: true, version: 2 })).statusCode).toBe(200);
    expect((await order(buyer, path + '/accept', accept)).status).toBe('RESERVED');
    expect((await call(owner, orders + '/health')).json()).toMatchObject({
      intake: { closed: true, version: 3 }, paused: false, slots: { used: 1 },
      capacity: { committedCents: 900, usedCents: 0, freeCents: 9100 }, audit: { issueCount: 0 },
    });
    await runOrderProduction(c);
    expect((await order(buyer, path + '/approve', { version: 1 })).status).toBe('DELIVERED');
    expect((await call(owner, orders + '/health')).json()).toMatchObject({
      intake: { closed: true }, slots: { used: 0 },
      capacity: { committedCents: 0, usedCents: 40, freeCents: 9960 }, audit: { issueCount: 0 },
    });
    await verifyLocalOnly(1);
  });

  it('shows owner-only operational issues without copying any brief, processor or worker details', async () => {
    const { owner, buyer, id, path } = await setup();
    const endpoint = orders + '/health';
    expect((await call(null, endpoint)).statusCode).toBe(401);
    expect((await call(buyer, endpoint)).statusCode).toBe(403);
    for (const role of ['PRODUCER', 'REVIEWER']) {
      const invitation = await call(owner, '/api/studio/invites', { email: randomUUID() + '@example.test', role });
      const staff = await join(invitation.json().token);
      expect((await call(staff, endpoint)).statusCode).toBe(403);
    }
    await topUp(owner, buyer);
    await order(buyer, path + '/accept', accept);
    const report = await call(owner, endpoint);
    expect(report.statusCode, report.body).toBe(200);
    expect(report.headers['cache-control']).toContain('no-store');
    expect(report.json().checks).toContainEqual(expect.objectContaining({ label: 'Worker and scheduler', state: 'blocked' }));
    const now = new Date();
    await db.studioHeartbeat.createMany({ data: ['worker', 'scheduler'].map(role => ({ id: role, role, seenAt: now, startedAt: now })) });
    const where = { orderId_version: { orderId: id, version: 1 } };
    await db.orderProduction.update({ where, data: { nextRunAt: new Date(+now - 600_000) } });
    const delayed = (await call(owner, endpoint)).json();
    expect(delayed.checks).toContainEqual(expect.objectContaining({ label: 'Worker and scheduler', state: 'ok' }));
    expect(delayed.attention).toMatchObject([{ code: 'STALLED', urgent: true, orderId: id }]);
    await db.orderProduction.update({ where, data: {
      state: 'HELD', reason: 'Sensitive internal error', expenses: { create: {
        operationKey: 'private key', service: 'private service', operation: 'production', model: 'private model', maximumMicros: 3000n,
      } },
    } });
    const hold = await call(owner, endpoint);
    expect(hold.json().attention).toMatchObject([{ code: 'UNSETTLED', urgent: true, orderId: id }]);
    expect(hold.body).not.toMatch(/private|Sensitive|@example|lighthouse|maximumMicros/);
    expect((await call(buyer, orders)).body).not.toMatch(/intakeVersion|committedCents|attentionCount|issueCount|operationKey|maximumMicros/);
    expect(await db.billingReceipt.count()).toBe(2);
  });

  it('estimates preview readiness from comparable completed runs and exposes only the stage label', async () => {
    const { buyer, owner, id, path } = await setup();
    await topUp(owner, buyer);
    await order(buyer, path + '/accept', accept);
    const current = await db.orderProduction.update({
      where: { orderId_version: { orderId: id, version: 1 } },
      data: { state: 'RUNNING', expenses: { create: {
        operationKey: 'secret', service: 'test', stage: 'voice', operation: 'test', model: 'private', maximumMicros: 200,
      } } },
    });
    const early = await order(buyer, path);
    expect(early.production?.stage).toContain('soundtrack');
    expect(early.production?.etaAt).toBeUndefined();
    expect(JSON.stringify(early)).not.toMatch(/secret|forecast|ownerEconomics|operationKey/);
    const createdAt = new Date(Date.now() - 3600_000);
    for (const [seconds, elapsed] of [[30, 100], [30, 120], [30, 95], [60, 400]] as const) {
      await db.billingOrder.create({ data: {
        memberId: buyer.id, kind: 'SAMPLE', targetSeconds: seconds, brief: 'Finished sample', style: 'Cutouts',
        productions: { create: { mode: 'rehearsal', state: 'REVIEW', version: 1, capCents: 1000, createdAt } },
        events: { create: { actorId: owner.id, action: 'QA_PASSED', details: { version: 1 },
          createdAt: new Date(+createdAt + elapsed * 1000) } },
      } });
    }
    expect((await order(buyer, path)).production?.etaAt).toBe(new Date(+current.createdAt + 120_000).toISOString());
    await db.orderProduction.update({ where: { id: current.id }, data: { createdAt } });
    expect((await order(buyer, path)).production?.etaAt).toBeUndefined();
  });

  it('keeps brand kits private, snapshots creative direction and rejects forged settings', async () => {
    const { buyer, owner } = await setup();
    const other = await invite(owner);
    const url = orders + '/kit';
    const kit = { name: 'The lantern', color: '#d3f4a3', voice: 'warm', look: 'paper', audience: 'Sailors', tone: 'Dry wit' };
    const creative = { kit, script: 'The sea tells a story.' };
    expect((await call(owner, url)).statusCode).toBe(403);
    expect((await call(buyer, url, { kit, memberId: other.id })).statusCode).toBe(400);
    expect((await call(buyer, url, { kit: { ...kit, color: 'url(test)' } })).statusCode).toBe(400);
    expect((await call(buyer, url, { kit })).json()).toEqual({ kit });
    expect((await call(buyer, url)).json()).toEqual({ kit });
    expect((await call(other, url)).json()).toEqual({ kit: null });
    expect((await call(buyer, orders, { ...sample, creative: { ...creative, script: 'a'.repeat(701) } })).statusCode).toBe(400);
    expect((await call(buyer, orders, { ...sample, creative: { ...creative, model: 'test' } })).statusCode).toBe(400);
    const created = await call(buyer, orders, { ...sample, creative });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().creative).toEqual(creative);
    const path = orders + '/' + created.json().id;
    expect((await call(buyer, '/api/billing/export')).json()).toMatchObject({ brandKit: kit });
    expect((await call(buyer, url, { kit: null })).json()).toEqual({ kit: null });
    expect((await call(buyer, url)).json()).toEqual({ kit: null });
    expect((await order(buyer, path)).creative).toEqual(creative);
    expect((await call(other, path)).statusCode).toBe(404);
    expect((await call(other, '/api/billing/export')).body).not.toContain('The lantern');
  });

  it('shows unresolved charges only to staff and conservatively accounts for a verified maximum without retrying', async () => {
    const { owner, buyer, id, path } = await setup();
    await topUp(owner, buyer);
    await order(buyer, path + '/accept', accept);
    const project = await db.project.create({ data: { slug: randomUUID(), topic: 'Timeout fixture', title: 'Timeout fixture' } });
    // Simulate a native transport timeout without creating network providers.
    const run = await db.orderProduction.update({ where: { orderId_version: { orderId: id, version: 1 } },
      data: { projectId: project.id, state: 'HELD', mode: 'native' } });
    const receipt = await db.orderSpend.create({ data: {
      productionId: run.id, operationKey: 'unanswered', operation: 'image', service: 'runware', model: 'fixture', maximumMicros: 3300n,
    } });
    expect((await order(buyer, path)).production?.pendingRequests).toBeUndefined();
    expect((await order(owner, path)).production).toMatchObject({
      pendingCents: 1, canRetry: false, pendingRequests: [{ id: receipt.id, maximumMicros: '3300' }],
    });
    const target = path + '/account-maximum';
    const data = { id: receipt.id, maximumMicros: '3300', verified: true };
    expect((await call(buyer, target, data)).statusCode).toBe(403);
    expect((await call(owner, target, { ...data, maximumMicros: '1' })).statusCode).toBe(409);
    expect((await call(owner, target, { ...data, verified: false })).statusCode).toBe(400);
    expect((await order(owner, target, data)).production).toMatchObject({ pendingCents: 0, spentCents: 1, state: 'HELD' });
    expect((await call(owner, target, data)).statusCode).toBe(409);
    expect(await db.orderSpend.findUnique({ where: { id: receipt.id } })).toMatchObject({ spentMicros: 3300n, basis: 'REVIEWED_MAXIMUM' });
    const zero = await db.orderSpend.create({ data: {
      productionId: run.id, operationKey: 'zero', operation: 'voice', service: 'elevenlabs', model: 'fixture', maximumMicros: 0n,
    } });
    expect((await order(owner, path)).production).toMatchObject({ pendingCents: 0, canRetry: false });
    expect((await order(owner, target, { ...data, id: zero.id, maximumMicros: '0' })).production).toMatchObject({
      spentCents: 1, pendingCents: 0, state: 'HELD', canRetry: true,
    });
    expect(await wallet(buyer)).toMatchObject({ availableCents: 3200, reservedCents: 1800 });
    expect(await db.job.count()).toBe(0);
  });

  it('queues once on acceptance, privately rehearses each version and settles only the approved revision', async () => {
    const { owner, buyer, path, id } = await setup();
    const other = await invite(owner);
    expect(await db.orderProduction.count()).toBe(0);
    expect((await call(buyer, path + '/accept', accept)).json().error).toBe('INSUFFICIENT_CREDIT');
    await topUp(owner, buyer);
    expect((await call(buyer, path + '/accept', { quoteVersion: 2 })).statusCode).toBe(409);
    await runOrderProduction(c);
    expect(await db.orderProduction.count()).toBe(0);
    expect(await db.billingReservation.count()).toBe(0);
    await verifyLocalOnly(0);

    const reserve = () => order(buyer, path + '/accept', accept);
    const accepted = await Promise.all([reserve(), reserve()]);
    for (const row of accepted) expect(row).toMatchObject({ status: 'RESERVED', totalCents: 1800 });
    expect(await db.orderProduction.findMany()).toMatchObject([{ orderId: id, version: 1, state: 'QUEUED', capCents: 900 }]);
    expect(await db.billingReservation.findMany()).toMatchObject([{ orderId: id, amountCents: 1800, status: 'RESERVED' }]);
    expect(await wallet(buyer)).toMatchObject({ availableCents: 3200, reservedCents: 1800 });
    expect((await call(owner, path + '/start', {})).statusCode).toBe(409);
    expect((await call(owner, path + '/preview', {})).statusCode).toBe(409);
    expect((await call(other, path)).statusCode).toBe(404);
    expect((await call(other, orders)).json().orders).toEqual([]);
    expect(await wallet(other)).toMatchObject({ availableCents: 0, reservedCents: 0, receipts: [] });

    // Concurrent worker sweeps contend for the same durable item. No sleeps or background timers.
    await Promise.all([runOrderProduction(c), runOrderProduction(c)]);
    await verifyLocalOnly(1);
    expect((await reserve()).status).toBe('IN_REVIEW');
    expect(await db.orderProduction.count()).toBe(1);
    const first = await preview(buyer, path, 1);
    const staff = await order(owner, path);
    expect(staff.production).toMatchObject({
      state: 'REVIEW', version: 1, capCents: 900, spentCents: 40, pendingCents: 0, monthlyCents: 40, monthlyCapCents: 10000,
    });
    const list = await call(buyer, orders);
    expect(list.json()).toMatchObject({ metrics: null, orders: [{ id, production: { spentCents: null, projectId: null, capCents: null } }] });
    expect(list.body).not.toMatch(/storageKey|maximumMicros|leaseUntil|operationKey|assetId/);
    expect((await call(other, path + '/preview/1/master')).statusCode).toBe(404);
    expect((await call(other, path + '/approve', { version: 1 })).statusCode).toBe(404);

    const revision = { version: 1, notes: 'Move the opening to sunrise.', sceneEdits: [{ second: 4, note: 'Warm light.' }] };
    expect((await call(buyer, path + '/revise', { ...revision, sceneEdits: [{ second: 30, note: 'Outside clip' }] })).statusCode).toBe(409);
    expect((await call(buyer, path + '/revise', { ...revision, sceneEdits: [...revision.sceneEdits, ...revision.sceneEdits] })).statusCode).toBe(400);
    const keyed = { ...revision, requestId: randomUUID() };
    const sendRevision = () => order(buyer, path + '/revise', keyed);
    const [revised, replay] = await Promise.all([sendRevision(), sendRevision()]);
    expect(replay).toMatchObject({ status: 'REVISION_REQUESTED', revisionsUsed: 1 });
    expect((await call(other, path + '/revise', keyed)).statusCode).toBe(404);
    expect((await call(owner, path + '/revise', keyed)).statusCode).toBe(403);
    for (const diff of [{ notes: 'Different request' }, { version: 2 }, { sceneEdits: [] }, { requestId: randomUUID() }]) {
      expect((await call(buyer, path + '/revise', { ...keyed, ...diff })).statusCode).toBe(409);
    }
    expect(await db.billingOrderEvent.count({ where: { orderId: id, action: 'REVISION_REQUESTED' } })).toBe(1);
    expect(revised.sceneEdits).toEqual(revision.sceneEdits);
    expect(revised).toMatchObject({ status: 'REVISION_REQUESTED', revisionsUsed: 1 });
    expect((await call(buyer, path + '/revise', revision)).statusCode).toBe(409);
    expect((await call(buyer, path + '/preview/1/master')).statusCode).toBe(404);
    expect((await call(owner, path + '/preview', {})).statusCode).toBe(409);
    expect(await db.orderProduction.findMany({ orderBy: { version: 'asc' } })).toMatchObject([
      { orderId: id, version: 1 }, { orderId: id, version: 2, state: 'QUEUED', capCents: 900 },
    ]);
    await runOrderProduction(c);
    const second = await preview(buyer, path, 2);
    expect(second.equals(first)).toBe(false);
    const latest = await order(buyer, path + '/revise', keyed);
    expect(latest).toMatchObject({ status: 'IN_REVIEW', revisionsUsed: 1, previewVersion: 2 });
    expect(JSON.stringify(latest)).not.toContain(keyed.requestId);
    expect(await db.orderProduction.count({ where: { orderId: id } })).toBe(2);
    expect((await order(owner, path)).production).toMatchObject({ capCents: 900, spentCents: 80, pendingCents: 0 });
    expect((await call(buyer, path + '/approve', { version: 1 })).statusCode).toBe(409);
    expect((await call(buyer, path + '/revise', { ...revision, version: 2 })).statusCode).toBe(409);
    expect(await wallet(buyer)).toMatchObject({ availableCents: 3200, reservedCents: 1800 });
    expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(0);

    const delivery = path + '/delivery/2';
    const download = delivery + '/master';
    for (let attempt = 0; attempt < 2; attempt++) {
      const approved = await order(buyer, path + '/approve', { version: 2 });
      expect(approved).toMatchObject({ status: 'DELIVERED', approvedVersion: 2, totalCents: 1800, downloadUrl: download });
      const file = await call(buyer, download);
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-disposition']).toContain('attachment');
      expect(file.headers['cache-control']).toContain('no-store');
      expect(file.rawPayload.equals(second)).toBe(true);
    }
    const manifest = (await call(buyer, delivery)).json();
    expect(manifest).toMatchObject({ mock: true, version: 2 });
    for (const name of ['thumbnail', 'description', 'metadata', 'chapters']) {
      expect(manifest.files).toContainEqual(expect.objectContaining({ name }));
      const file = await call(buyer, delivery + '/' + name);
      expect(file.statusCode).toBe(200);
      if (name === 'thumbnail') expect(file.rawPayload.subarray(1, 4).toString()).toBe('PNG');
      else expect(file.body).not.toContain('Warm light.');
      expect((await call(other, delivery + '/' + name)).statusCode).toBe(404);
    }
    // The MP4's final AAC packet can extend a fraction beyond the video stream.
    expect(Math.abs(manifest.durationMs - 30_000)).toBeLessThan(100);
    expect((await call(buyer, path + '/delivery/1/master')).statusCode).toBe(404);
    expect((await call(null, download)).statusCode).toBe(401);
    for (const url of [delivery, download, path + '/preview/2/master']) expect((await call(other, url)).statusCode).toBe(404);
    expect((await call(other, '/api/billing/export')).json().orders).toEqual([]);
    const final = await wallet(buyer);
    expect(final).toMatchObject({ availableCents: 3200, reservedCents: 0, owedCents: 0 });
    expect(final.receipts.map(r => r.kind).sort()).toEqual(['RESERVE', 'SETTLE', 'TOP_UP']);
    expect(final.receipts.find(r => r.kind === 'SETTLE')).toMatchObject({ amountCents: 1800, orderId: id });
    expect((await order(owner, path)).production).toMatchObject({ state: 'DELIVERED', version: 2 });
    expect(await db.billingOrderEvent.count({ where: { orderId: id, action: 'DELIVERED' } })).toBe(1);
    await verifyLocalOnly(2);
  }, 90_000);

  it('cancels queued work before a worker starts and releases the hold exactly once', async () => {
    const { buyer, owner, path } = await setup();
    const pause = orders + '/automation-pause';
    expect((await call(buyer, pause, { paused: true })).statusCode).toBe(403);
    expect((await call(owner, pause, { paused: true })).json()).toEqual({ paused: true });
    await topUp(owner, buyer);
    await order(buyer, path + '/accept', accept);
    await runOrderProduction(c);
    expect((await call(owner, orders)).json().paused).toBe(true);
    expect((await call(buyer, orders)).json().paused).toBeUndefined();
    expect((await call(owner, pause, { paused: false })).json()).toEqual({ paused: false });
    expect(await db.orderProduction.findMany()).toMatchObject([{ state: 'QUEUED' }]);
    for (let i = 0; i < 2; i++) expect((await order(buyer, path + '/cancel', cancel)).status).toBe('CANCELLED');
    expect((await call(buyer, path + '/accept', accept)).statusCode).toBe(409);
    await runOrderProduction(c);
    expect(await db.orderProduction.findMany()).toMatchObject([{ state: 'CANCELLED', assetId: null }]);
    const final = await wallet(buyer);
    expect(final).toMatchObject({ availableCents: 5000, reservedCents: 0 });
    expect(final.receipts.map(r => r.kind).sort()).toEqual(['RELEASE', 'RESERVE', 'TOP_UP']);
    await verifyLocalOnly(0);
  });

  it('holds production above the monthly cap before rendering and allows the owner to release client funds', async () => {
    const { buyer, owner, path } = await setup();
    await topUp(owner, buyer);
    await order(buyer, path + '/accept', accept);
    // A tighter limit after admission must still stop the next operation.
    c.env.STUDIO_MONTHLY_CAP_CENTS = 1;
    await runOrderProduction(c);
    const held = await order(owner, path);
    expect(held.production).toMatchObject({ state: 'HELD', monthlyCapCents: 1, spentCents: 0, pendingCents: 0 });
    expect(held.production?.reason).toBeTruthy();
    expect((await order(buyer, path)).production).toMatchObject({ state: 'HELD', monthlyCapCents: null, canRetry: false });
    expect((await call(buyer, path + '/retry-production', {})).statusCode).toBe(403);
    expect((await order(owner, path + '/retry-production', {})).production?.state).toBe('QUEUED');
    await runOrderProduction(c);
    expect((await order(owner, path)).production?.state).toBe('HELD');
    expect(await wallet(buyer)).toMatchObject({ availableCents: 3200, reservedCents: 1800 });
    expect((await call(buyer, path + '/preview/1/master')).statusCode).toBe(404);
    expect((await order(owner, path + '/cancel', cancel)).status).toBe('CANCELLED');
    expect(await wallet(buyer)).toMatchObject({ availableCents: 5000, reservedCents: 0 });
    expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(0);
    await verifyLocalOnly(0);
  });
});
