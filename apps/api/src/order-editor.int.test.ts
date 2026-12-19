import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment, reserveOrder } from './billing-ledger.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { checkEditorExport, type EditorManifest } from './order-editor-contract.ts';
import { renderEditorFixture } from './order-editor-fixture.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
let dir: string;
let files: Awaited<ReturnType<typeof renderEditorFixture>>;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'order-editor-test-'));
  files = await renderEditorFixture(dir);
}, 120_000);
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

async function member(name: string, role: 'CLIENT' | 'OWNER') {
  const session = randomUUID();
  const { id } = await db.studioMember.create({ data: {
    name, role, email: name + '@example.test', passwordHash: 'unused',
    sessions: { create: { tokenHash: tokenHash(session), expiresAt: new Date(Date.now() + 600_000) } },
  } });
  return { id, headers: { cookie: 'studio=' + session, 'x-studio-action': '1' } };
}

// Represent the native rows a finished single-film editor would have left at
// the QA checkpoint. Only test PostgreSQL and an in-memory store are used.
// No engine jobs are dispatched, and no provider is configured as real.
async function checkpoint(manifest: EditorManifest, memberId: string) {
  const { workspaceId, channelSlug, orderId, orderVersion, projectId, targetSeconds,
    productionId, storyboardId, storyboardVersion, renderId, assetId } = manifest.ticket;
  await db.studioBinding.create({ data: {
    slot: 1, workspaceId, kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: 'native',
  } });
  const order = await db.billingOrder.create({ data: {
    id: orderId, memberId, status: 'IN_PROGRESS', acceptedAt: new Date(), startedAt: new Date(), fulfillmentMode: 'native',
    kind: 'EPISODE', style: 'Test pattern', brief: 'A fictional demonstration.', targetSeconds, priceCents: 2500, quoteVersion: 1,
  } });
  await db.$transaction(async tx => {
    await creditPayment(tx, { memberId, paymentId: randomUUID(), eventId: randomUUID(), amountCents: 2500 });
    await reserveOrder(tx, { memberId, orderId, amountCents: 2500 });
  });
  const channel = await db.channel.create({ data: { slug: channelSlug, name: 'Pattern', autonomyLevel: 'L1' } });
  const guide = await db.channelStyleGuide.create({ data: {
    channelId: channel.id, version: 1, visualStyle: {}, captionStyle: {}, musicTone: {}, pacing: {},
  } });
  await db.project.create({ data: {
    id: projectId, slug: 'fixture', title: 'Private test', topic: order.brief, status: 'STORYBOARD_APPROVED',
    channelId: channel.id, channelGuideId: guide.id, format: 'SINGLE_FILM', metadata: { orderId, orderVersion },
  } });
  const script = await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } });
  await db.storyboard.create({ data: {
    id: storyboardId, projectId, scriptId: script.id, version: storyboardVersion, status: 'APPROVED', scope: 'FULL',
  } });
  const completed = { projectId, status: 'SUCCEEDED' as const, completedAt: new Date(Date.now() - 2000) };
  const seed = await db.job.create({ data: { ...completed, type: 'RESEARCH', phaseSeq: 0 } });
  const job = await db.job.create({ data: { ...completed, type: 'ANIMATION_RENDER', phaseSeq: 1 } });
  const storageKey = 'private/' + projectId + '/master.mp4';
  await db.mediaAsset.create({ data: {
    id: assetId, projectId, storageKey, checksumSha256: manifest.checksumSha256,
    sizeBytes: manifest.sizeBytes, durationMs: manifest.durationMs, mimeType: manifest.contentType,
    kind: 'VIDEO_CLIP', metadata: { renderId, fixture: true },
  } });
  await db.animationRender.create({ data: {
    id: renderId, projectId, storyboardId, storyboardVersion, jobId: job.id, assetId, status: 'SUCCEEDED',
    maxCostUsd: 1, costUsd: 0, finishedAt: completed.completedAt, checksPassed: manifest.checksPassed,
  } });
  await db.judgement.create({ data: {
    projectId, gate: 'ANIMATION', artifactKind: 'animation_render', artifactId: renderId,
    verdict: 'PASS', summary: 'Scripted test verdict', rubricVersion: '1', rubric: {}, autonomyLevel: 'L1',
  } });
  await db.orderProduction.create({ data: {
    id: productionId, orderId, version: orderVersion, projectId, jobId: seed.id, assetId, channelSlug,
    capCents: 1000, mode: 'native', state: 'QA',
  } });
  return storageKey;
}

describe('isolated editor to delivery rehearsal', () => {
  it('rejects substituted files even with a matching byte count and rejects undecodable media with a fresh digest', async () => {
    const damaged = join(dir, 'damaged.mp4');
    const bytes = await readFile(files.mp4Path);
    bytes.fill(0);
    await writeFile(damaged, bytes);
    await expect(checkEditorExport(files.ticketPath, files.manifestPath, damaged)).rejects.toThrow(/does not match/);
    const updated = join(dir, 'damaged.json');
    const invalid = JSON.parse(await readFile(files.manifestPath, 'utf8')) as EditorManifest;
    invalid.checksumSha256 = createHash('sha256').update(bytes).digest('hex');
    await writeFile(updated, JSON.stringify(invalid));
    await expect(checkEditorExport(files.ticketPath, updated, damaged)).rejects.toThrow(/could not be verified|decoded/);
    expect(await db.billingDelivery.count()).toBe(0);
  });

  it('rechecks stored bytes, recovers the same cut and settles only for its own approving buyer', async () => {
    const { manifest, measured } = await checkEditorExport(files.ticketPath, files.manifestPath, files.mp4Path);
    expect(measured).toEqual({ width: 1280, height: 720, durationMs: 60_000 });
    const { workspaceId, orderId, projectId, orderVersion, productionId, renderId, assetId } = manifest.ticket;
    const buyer = await member('buyer', 'CLIENT');
    const other = await member('other', 'CLIENT');
    const owner = await member('owner', 'OWNER');
    const key = await checkpoint(manifest, buyer.id);
    const env = parseEnv({
      NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, LOG_LEVEL: 'silent', WEB_DIST_DIR: '/no-test-assets',
      STUDIO_ID: workspaceId, STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    });
    const providers = createProviders(ALL_MOCK);
    const base = createContainer(env, pino({ level: 'silent' }), { db, providers });
    const c = { ...base, env: { ...env, STUDIO_FULFILLMENT: 'native' as const } };
    const app = await buildApp(c);
    const call = (account: typeof buyer, path: string, payload?: object) => app.inject({
      method: payload ? 'POST' : 'GET', url: '/api/billing/orders/' + orderId + path,
      headers: account.headers, ...(payload ? { payload } : {}),
    });
    const production = () => db.orderProduction.findUniqueOrThrow({ where: { id: productionId } });
    const reservation = () => db.billingReservation.findUniqueOrThrow({ where: { orderId } });
    const bytes = await readFile(files.mp4Path);
    const store = (data: Uint8Array) => providers.storage.put(key, data, { contentType: manifest.contentType });
    try {
      await store(Buffer.alloc(bytes.length));
      await runOrderProduction(c);
      expect(await production()).toMatchObject({ state: 'HELD', assetId });
      expect(await db.billingDelivery.count()).toBe(0);
      expect((await reservation()).status).toBe('RESERVED');
      await store(bytes);
      expect((await call(owner, '/retry-production', {})).statusCode).toBe(200);
      await Promise.all([runOrderProduction(c), runOrderProduction(c)]);
      const result = await production();
      expect(result, result.reason ?? undefined).toMatchObject({ state: 'REVIEW', quality: measured, assetId });
      expect(await db.billingDelivery.findMany()).toMatchObject([{ orderId, version: orderVersion, sourceId: renderId, assetId }]);
      expect((await call(other, '/preview/1/master')).statusCode).toBe(404);
      expect((await call(buyer, '/delivery/1/master')).statusCode).toBe(404);
      const approve = () => call(buyer, '/approve', { version: orderVersion });
      expect((await call(buyer, '/approve', { version: 2 })).statusCode).toBe(409);
      await db.project.update({ where: { id: projectId }, data: { metadata: { orderId: randomUUID(), orderVersion } } });
      expect((await approve()).statusCode).toBe(409);
      expect((await reservation()).status).toBe('RESERVED');
      await db.project.update({ where: { id: projectId }, data: { metadata: { orderId, orderVersion } } });
      for (const response of await Promise.all([approve(), approve()])) {
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json().status).toBe('DELIVERED');
      }
      expect((await reservation()).status).toBe('SETTLED');
      expect(await db.billingReceipt.count({ where: { orderId, kind: 'SETTLE' } })).toBe(1);
      expect((await call(other, '/delivery/1/master')).statusCode).toBe(404);
      const video = await call(buyer, '/delivery/1/master');
      expect(video.statusCode).toBe(200);
      expect(video.rawPayload.equals(bytes)).toBe(true);
      expect(await db.providerCall.count()).toBe(0);
      expect(await db.orderSpend.count()).toBe(0);
      expect(await db.publication.count()).toBe(0);
    } finally {
      await app.close();
      await c.close();
    }
  }, 120_000);
});
