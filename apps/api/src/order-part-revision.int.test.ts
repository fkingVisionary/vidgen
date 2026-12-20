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

async function preview(input = board, revisions = 1) {
  // Only 30 cents per included change remain after v1. Another minute cannot fit.
  const cap = String(80 + revisions * 30);
  const offer = { style: 'Coast', sampleCents: 1800, episodeCents: 3200, episodeMinutes: 1, revisionLimit: revisions, deliveryDays: 4 };
  const env = parseEnv({
    NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-part-revision-build',
    STUDIO_ID: 'part-revision', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: 'rehearsal',
    STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80', STUDIO_CALL_CAP_CENTS: '80', STUDIO_ORDER_CAP_CENTS: cap, STUDIO_MONTHLY_CAP_CENTS: cap,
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
    requestId: randomUUID(), standard: true, kind: 'EPISODE', brief: 'Private brief', creative: { kit, board: input, script: boardScript(input) },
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

async function mediaPackets(bytes: Buffer, track: 'a' | 'v' = 'a') {
  const dir = await mkdtemp(join(tmpdir(), 'revision-audio-'));
  try {
    await writeFile(join(dir, 'master.mp4'), bytes);
    const { stdout } = await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-nostdin', '-v', 'error', '-i', 'master.mp4', '-map', '0:' + track + ':0', '-c', 'copy', '-f', 'framecrc', '-',
    ], { cwd: dir, timeout: 30_000 });
    return stdout.split('\n').filter(line => line.startsWith('0,'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it('keeps a private rewrite and its timed cues through a later artwork-only revision', { timeout: 240_000 }, async () => {
  const input = structuredClone(board);
  const episode = input.episode!;
  episode.deliveryCaptions = true;
  episode.parts[0]!.narration = 'Watch the waves.';
  episode.parts[1]!.narration = 'The sky is grey.';
  episode.parts[2]!.narration = 'A boat comes home.';
  const { buyer, owner, path, id, revise } = await preview(input, 2);
  const outsider = await account('CLIENT');
  const narration = 'The sun has set. The tide is turning.';
  const scriptRevision = { index: 1, narration, pace: 'relaxed' };
  const request = { version: 1, requestId: randomUUID(), notes: 'Narration update', scriptRevision };
  const master = async (version: number) => {
    const res = await call(buyer, path + '/preview/' + version + '/master');
    expect(res.statusCode).toBe(200);
    return res.rawPayload;
  };
  const before = await master(1);
  const reserve = await db.billingReservation.findUniqueOrThrow({ where: { orderId: id } });
  expect((await call(outsider, revise, request)).statusCode).toBe(404);
  expect((await call(owner, revise, request)).statusCode).toBe(403);
  for (const change of [
    { requestId: undefined }, { partRevision }, { sceneEdits: [{ second: 13, note: 'Mix edits' }] },
    ...[{ narration: '  ' }, { narration: '!?!!' }, { index: 3 }, { pace: 'quick' }, { deliveryCaptions: true },
      { narration: 'The sky is grey.', pace: 'natural' }, { narration: 'Wave '.repeat(50) },
      { narration: 'x'.repeat(120_000) }].map(item => ({ scriptRevision: { ...scriptRevision, ...item } })),
  ]) expect([400, 409]).toContain((await call(buyer, revise, { ...request, ...change })).statusCode);
  expect(await db.orderProduction.count()).toBe(1);
  const edit = () => call(buyer, revise, request);
  for (const res of await Promise.all([edit(), edit()])) {
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().scriptRevision).toEqual({ index: 1, pace: 'relaxed' });
    expect(res.json().revisionNotes).not.toContain(narration);
  }
  expect((await call(buyer, revise, { ...request, scriptRevision: { ...scriptRevision, pace: 'natural' } })).statusCode).toBe(409);
  await runOrderProduction(c);
  const current = (await call(buyer, path)).json<BillingOrder>();
  expect(current).toMatchObject({ status: 'IN_REVIEW', previewVersion: 2, revisionsUsed: 1 });
  expect(current.creative!.board!.episode!.parts[1]).toMatchObject({ narration, pace: 'relaxed', seconds: 22 });
  expect((await call(outsider, path)).statusCode).toBe(404);
  expect((await call(outsider, path + '/production-check')).statusCode).toBe(404);
  for (const user of [buyer, owner]) {
    const poll = await call(user, base + '?omitScripts=1');
    expect(poll.body).not.toContain(narration);
    expect(poll.json().orders[0]).toMatchObject({ episodeScriptOmitted: true, scriptRevision: { index: 1, pace: 'relaxed' } });
    const report = await call(user, path + '/production-check');
    expect(report.body).not.toContain(narration);
    expect(report.json().openings[1]).toMatchObject({ words: 8, readSeconds: 5, startMs: 13000 });
  }
  expect((await call(owner, path)).json().production.partExpense).toEqual({
    kind: 'narration', seconds: 22, pendingCents: 0, spentCents: 30,
  });
  const revised = await master(2);
  expect(revised.includes(Buffer.from(narration))).toBe(false);
  const originalVideo = await mediaPackets(before, 'v');
  expect(originalVideo).toHaveLength(60 * 24);
  expect(await mediaPackets(revised, 'v')).toEqual(originalVideo);
  const originalAudio = await mediaPackets(before);
  const timedAudio = await mediaPackets(revised);
  expect(timedAudio).toHaveLength(originalAudio.length);
  const changed = timedAudio.flatMap((packet, i) => packet === originalAudio[i] ? [] : [i * 1024 / 24000]);
  expect(changed.length).toBeGreaterThan(0);
  expect(changed.every(t => t >= 13 && t < 35)).toBe(true);
  const visual = { version: 2, requestId: randomUUID(), notes: 'Illustration only',
    partRevision: { index: 1, shot: 'wide', motion: 'still', style: 'noir' } };
  expect((await call(buyer, revise, { ...visual, partRevision: { ...visual.partRevision, style: 'coast' } })).statusCode).toBe(409);
  expect((await call(buyer, revise, visual)).statusCode).toBe(200);
  await runOrderProduction(c);
  const third = (await edit()).json<BillingOrder>();
  expect(third).toMatchObject({ status: 'IN_REVIEW', previewVersion: 3, revisionsUsed: 2, partRevision: visual.partRevision });
  expect(third.scriptRevision).toBeUndefined();
  expect(third.creative!.board!.episode!.parts[1]).toMatchObject({ narration, pace: 'relaxed', style: 'noir' });
  const original = await db.billingOrder.findUniqueOrThrow({ where: { id } });
  expect(original.creative).toMatchObject({ board: input });
  expect((await call(owner, path)).json().production).toMatchObject({
    spentCents: 140, partExpense: { kind: 'artwork', seconds: 22, pendingCents: 0, spentCents: 30 },
  });
  expect(await db.billingReservation.findUnique({ where: { orderId: id } })).toEqual(reserve);
  const final = await master(3);
  expect(await mediaPackets(final)).toEqual(timedAudio);
  const art = await inspect(final), previous = await inspect(revised);
  expect(art.unchanged).toEqual(previous.unchanged);
  expect(art.middle).not.toEqual(previous.middle);
  const delivery = path + '/delivery/3/';
  expect((await call(buyer, delivery + 'srt')).statusCode).toBe(404);
  expect((await call(buyer, path + '/approve', { version: 2 })).statusCode).toBe(409);
  expect((await call(buyer, path + '/approve', { version: 3 })).statusCode).toBe(200);
  for (const name of ['vtt', 'srt']) {
    expect((await call(outsider, delivery + name)).statusCode).toBe(404);
    expect((await call(buyer, path + '/delivery/2/' + name)).statusCode).toBe(404);
    const track = await call(buyer, delivery + name);
    expect(track.statusCode).toBe(200);
    expect(track.headers['cache-control']).toContain('no-store');
    expect(track.body).toMatch(/00:00:13[,.]000 -->/);
    expect(track.body).toContain('The tide is turning.');
    expect(track.body).toContain('Watch the waves.');
    expect(track.body).toContain('A boat comes home.');
    expect(track.body).not.toMatch(/sky is grey|Private|Illustration only|Narration update/);
  }
  expect(await db.orderSpend.count()).toBe(3);
  expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(1);
  expect(await db.providerCall.count()).toBe(0);
  expect(await db.job.count()).toBe(0);
});
