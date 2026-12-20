import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { boardScript, type BillingOrder, type StudioBoard } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const base = '/api/billing/orders';
const scene = { visual: 'Private sketch', narration: 'Private trailer', caption: '', host: false, shot: 'auto', motion: 'auto' } as const;
const board: StudioBoard = {
  version: 1, mode: 'auto', approved: 0, research: 'Private research', title: 'Tides', outro: '', lettering: 'auto',
  style: 'coast', host: null, accent: 'auto', speed: 'natural', format: 'youtube', captions: 'plain', transition: 'cut',
  score: 'auto', mix: 30, sfx: 'off', scenes: [scene, scene, scene],
  episode: { structure: 'anthology', minutes: 1, parts: [
    { title: 'Bayside', seconds: 13, synopsis: 'Opening', shot: 'medium', motion: 'pan' },
    { title: 'Rock pools', seconds: 22, synopsis: 'Middle', shot: 'wide', motion: 'still' },
    { title: 'First light', seconds: 25, synopsis: 'Closing', shot: 'detail', motion: 'push' },
  ] },
};
const partRevision = { index: 1, shot: 'detail', motion: 'pan' } as const;
const feedback = () => ({ version: 1, requestId: randomUUID(), notes: 'Move closer to the rocks.', partRevision });
let c: AppContainer;
let app: FastifyInstance;
afterEach(async () => { await app?.close(); await c?.close(); });

async function account(role: 'OWNER' | 'CLIENT') {
  const token = randomUUID();
  const { id } = await db.studioMember.create({ data: {
    role, name: 'Test member', email: token + '@example.test', passwordHash: 'unused',
    sessions: { create: { tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 3600_000) } },
  } });
  return { id, cookie: 'studio=' + token };
}

function call(user: { cookie: string }, url: string, payload?: object) {
  return app.inject({ method: payload ? 'POST' : 'GET', url, headers: { cookie: user.cookie, 'x-studio-action': '1' },
    ...(payload && { payload }) });
}

async function preview() {
  // Only 30 cents remain after v1. Another minute of work cannot fit.
  const offer = { style: 'Coast', sampleCents: 1800, episodeCents: 3200, episodeMinutes: 1, revisionLimit: 1, deliveryDays: 4 };
  const env = parseEnv({
    NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-part-revision-build',
    STUDIO_ID: 'part-revision', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: 'rehearsal',
    STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80', STUDIO_CALL_CAP_CENTS: '80', STUDIO_ORDER_CAP_CENTS: '110', STUDIO_MONTHLY_CAP_CENTS: '110',
  });
  await db.studioBinding.create({ data: {
    workspaceId: env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: 'rehearsal',
  } });
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
  const buyer = await account('CLIENT');
  const owner = await account('OWNER');
  const kit = { name: 'Harbour', audience: '', tone: '', look: 'paper', voice: 'warm', color: '#20aa88' };
  const draft = await call(buyer, base, {
    requestId: randomUUID(), standard: true, kind: 'EPISODE', brief: 'Private brief', creative: { kit, board, script: boardScript(board) },
  });
  expect(draft.statusCode, draft.body).toBe(201);
  const { id, quoteVersion } = draft.json<BillingOrder>();
  const path = base + '/' + id;
  const topUp = await call(owner, '/api/billing/sandbox', { memberId: buyer.id, action: 'TOP_UP', requestId: randomUUID() });
  expect(topUp.statusCode, topUp.body).toBe(200);
  const accepted = await call(buyer, path + '/accept', { quoteVersion, rights: true });
  expect(accepted.statusCode, accepted.body).toBe(200);
  await runOrderProduction(c);
  const current = (await call(buyer, path)).json<BillingOrder>();
  expect(current).toMatchObject({ status: 'IN_REVIEW', previewVersion: 1, totalCents: 3200 });
  expect(current.previewJoins?.map(row => row.cutMs)).toEqual([13000, 35000]);
  return { id, path, buyer, owner, revise: path + '/revise' };
}

// Both cuts fall in the middle of a four-second loop. Compare the actual decoded
// frames and the picture area alone so changing the version label cannot pass.
async function inspect(bytes: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'part-revision-'));
  try {
    await writeFile(join(dir, 'master.mp4'), bytes);
    const selected = [0, 311, 312, 360, 839, 840, 1439].map(n => 'eq(n,' + n + ')').join('+');
    const { stdout } = await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-nostdin', '-v', 'error', '-threads', '1', '-filter_complex_threads', '1', '-i', 'master.mp4',
      '-filter_complex', "[0:v]select='" + selected + "',split=2[full][art];[art]crop=448:252:742:224[region]",
      '-map', '[full]', '-map', '[region]', '-fps_mode', 'passthrough', '-threads', '1', '-f', 'framecrc', '-',
    ], { cwd: dir, timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    const stream = (index: number) => stdout.trim().split('\n').filter(line => line.startsWith(index + ','))
      .map(line => line.split(',')[5]!.trim());
    const full = stream(0), art = stream(1);
    expect(full).toHaveLength(7);
    expect(art).toHaveLength(7);
    return { unchanged: [full[0], full[1], full[5], full[6]], middle: art.slice(2, 5) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it('rebuilds only the selected story under the original hold and settles the private v2 once', { timeout: 180_000 }, async () => {
  const { buyer, owner, id, path, revise } = await preview();
  const other = await account('CLIENT');
  const first = await call(buyer, path + '/preview/1/master');
  expect(first.statusCode).toBe(200);
  const hold = await db.billingReservation.findUniqueOrThrow({ where: { orderId: id } });
  expect(hold).toMatchObject({ memberId: buyer.id, status: 'RESERVED', amountCents: 3200 });
  const edit = feedback();
  expect((await call(other, revise, edit)).statusCode).toBe(404);
  expect((await call(owner, revise, edit)).statusCode).toBe(403);
  expect((await call(buyer, revise, { ...edit, version: 2 })).statusCode).toBe(409);
  for (const change of [
    { requestId: undefined }, { notes: '' }, { sceneEdits: [{ second: 14, note: 'Also change this' }] },
    { partRevision: { ...partRevision, index: -1 } }, { partRevision: { ...partRevision, seconds: 1 } },
    { partRevision: { ...partRevision, index: 3 } }, { partRevision: { ...partRevision, shot: 'wide', motion: 'still' } },
  ]) {
    expect([400, 409]).toContain((await call(buyer, revise, { ...edit, ...change })).statusCode);
  }
  expect(await db.orderProduction.count()).toBe(1);
  const send = () => call(buyer, revise, edit);
  for (const result of await Promise.all([send(), send()])) {
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ status: 'REVISION_REQUESTED', revisionsUsed: 1, partRevision });
  }
  expect((await call(buyer, revise, { ...edit, partRevision: { ...partRevision, motion: 'push' } })).statusCode).toBe(409);
  expect((await call(buyer, path + '/preview/1/master')).statusCode).toBe(404);
  await Promise.all([runOrderProduction(c), runOrderProduction(c)]);
  const replay = await send();
  expect(replay.statusCode, replay.body).toBe(200);
  expect(replay.json<BillingOrder>()).toMatchObject({
    status: 'IN_REVIEW', previewVersion: 2, revisionsUsed: 1, partRevision, production: { spentCents: null, capCents: null },
    creative: { board: { episode: { parts: [board.episode!.parts[0], { shot: 'detail', motion: 'pan' }, board.episode!.parts[2]] } } },
  });
  expect(replay.body).not.toContain(edit.requestId);
  for (const response of [replay, await call(buyer, path), await call(buyer, base)]) {
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toMatch(/partExpense|storageKey|maximumMicros|spentMicros|operationKey/);
  }
  expect((await call(buyer, revise, feedback())).statusCode).toBe(409);
  expect((await call(buyer, path + '/approve', { version: 1 })).statusCode).toBe(409);
  expect(await db.billingOrderEvent.count({ where: { orderId: id, action: 'REVISION_REQUESTED' } })).toBe(1);
  expect(await db.billingReservation.findUnique({ where: { orderId: id } })).toEqual(hold);
  expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(0);
  const runs = await db.orderProduction.findMany({ where: { orderId: id }, orderBy: { version: 'asc' }, include: { expenses: true } });
  expect(runs).toHaveLength(2);
  for (const [index, seconds] of [60, 22].entries()) {
    const micros = BigInt(Math.ceil(seconds * 80 / 60)) * 10_000n;
    expect(runs[index]).toMatchObject({ version: index + 1, capCents: 110,
      expenses: [{ spentMicros: micros, basis: 'SIMULATED', service: 'local' }] });
  }
  expect((await call(owner, path)).json().production).toMatchObject({
    spentCents: 110, pendingCents: 0, monthlyCents: 110,
    partExpense: { seconds: 22, pendingCents: 0, spentCents: 30 },
  });
  const download = path + '/delivery/2/master';
  expect((await call(buyer, download)).statusCode).toBe(404);
  expect((await call(other, path + '/preview/2/master')).statusCode).toBe(404);
  const second = await call(buyer, path + '/preview/2/master');
  expect(second.statusCode).toBe(200);
  const before = await inspect(first.rawPayload);
  const after = await inspect(second.rawPayload);
  expect(after.unchanged).toEqual(before.unchanged);
  expect(after.middle).not.toEqual(before.middle);
  expect(new Set(after.middle).size).toBeGreaterThan(1);
  for (let i = 0; i < 2; i++) {
    const approval = await call(buyer, path + '/approve', { version: 2 });
    expect(approval.json()).toMatchObject({ status: 'DELIVERED', approvedVersion: 2, downloadUrl: download });
  }
  expect((await call(other, download)).statusCode).toBe(404);
  const delivered = await call(buyer, download);
  expect(delivered.headers['cache-control']).toContain('no-store');
  expect(delivered.rawPayload.equals(second.rawPayload)).toBe(true);
  expect(await db.billingReceipt.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } })).toMatchObject([
    { kind: 'RESERVE', amountCents: 3200 }, { kind: 'SETTLE', amountCents: 3200 },
  ]);
  expect(await db.job.count()).toBe(0);
  expect(await db.providerCall.count()).toBe(0);
});

it('holds on same-size corruption and restores one scoped reservation after an explicit retry', { timeout: 210_000 }, async () => {
  const { buyer, owner, id, path, revise } = await preview();
  const edit = feedback();
  expect((await call(buyer, revise, edit)).statusCode).toBe(200);
  const { assetId } = await db.billingDelivery.findUniqueOrThrow({ where: { orderId_version: { orderId: id, version: 1 } } });
  const { storageKey } = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
  const bytes = Buffer.from(await c.providers.storage.get(storageKey));
  const pristine = Buffer.from(bytes);
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
  await c.providers.storage.put(storageKey, bytes, { contentType: 'video/mp4' });
  await runOrderProduction(c);
  const current = (await call(buyer, path)).json<BillingOrder>();
  expect(current).toMatchObject({ revisionsUsed: 1, production: { version: 2, state: 'HELD' }, downloadUrl: null });
  expect(await db.billingDelivery.count()).toBe(1);
  expect((await call(buyer, path + '/preview/2/master')).statusCode).toBe(404);
  expect((await call(buyer, path + '/approve', { version: 2 })).statusCode).toBe(409);
  expect(await db.billingReservation.findUnique({ where: { orderId: id } })).toMatchObject({ status: 'RESERVED', amountCents: 3200 });
  expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(0);
  expect(await db.providerCall.count()).toBe(0);
  const receipt = await db.orderSpend.findFirstOrThrow({ where: { production: { orderId: id, version: 2 } } });
  expect(receipt).toMatchObject({ spentMicros: null, maximumMicros: 300000n });
  expect((await call(owner, path)).json().production).toMatchObject({
    spentCents: 80, pendingCents: 30, partExpense: { seconds: 22, pendingCents: 30, spentCents: 0 },
  });
  await c.providers.storage.put(storageKey, pristine, { contentType: 'video/mp4' });
  const retry = path + '/retry-production';
  expect((await call(buyer, retry, {})).statusCode).toBe(403);
  // A previously reserved receipt does not override a newly tightened limit.
  c.env.STUDIO_ORDER_CAP_CENTS = 109;
  expect((await call(owner, retry, {})).statusCode).toBe(200);
  await runOrderProduction(c);
  expect((await call(owner, path)).json().production).toMatchObject({ state: 'HELD', spentCents: 80, pendingCents: 30 });
  expect(await db.billingDelivery.count()).toBe(1);
  c.env.STUDIO_ORDER_CAP_CENTS = 110;
  expect((await call(owner, retry, {})).statusCode).toBe(200);
  expect((await call(owner, retry, {})).statusCode).toBe(409);
  await runOrderProduction(c);
  expect((await call(owner, path)).json().production).toMatchObject({ state: 'REVIEW', version: 2, spentCents: 110, pendingCents: 0 });
  expect(await db.orderSpend.findMany({ where: { productionId: receipt.productionId } })).toMatchObject([
    { id: receipt.id, spentMicros: 300000n, basis: 'SIMULATED' },
  ]);
  expect(await db.billingDelivery.count()).toBe(2);
  expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(0);
});
