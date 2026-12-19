import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { gate2Episode } from '../../../test/fixtures/episode-gate2.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
let app: FastifyInstance;
let c: AppContainer;
afterEach(async () => { await app?.close(); await c?.close(); });

type PickMaster = { id: string; kind: string; assetId: string; checksum: string; sizeBytes: string };
function select({ id, kind, assetId, checksum, sizeBytes }: PickMaster) { return { id, kind, assetId, checksum, sizeBytes }; }

async function setup(kind = 'EPISODE', standardOffer?: string) {
  const providers = createProviders(ALL_MOCK);
  const env = parseEnv({
    NODE_ENV: 'test', STUDIO_AUTH: 'accounts', STUDIO_KIND: 'customer', STUDIO_ID: 'order-test', STUDIO_BILLING: 'sandbox',
    STUDIO_STANDARD_OFFER: standardOffer,
    DATABASE_URL: process.env.TEST_DATABASE_URL!, LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent',
    EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model',
  });
  await db.studioBinding.create({ data: { workspaceId: env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox' } });
  c = createContainer(env, pino({ level: 'silent' }), { db, providers });
  app = await buildApp(c);
  const sessions: Record<string, string> = {};
  async function member(name: string, role: string) {
    const user = await db.studioMember.create({ data: { name, role, email: name + '@example.test', passwordHash: 'unused' } });
    const token = randomBytes(32).toString('base64url');
    sessions[name] = 'studio=' + token;
    await db.studioSession.create({ data: { memberId: user.id, tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 600_000) } });
    return user;
  }
  const [buyer, other] = await Promise.all([
    member('buyer', 'CLIENT'), member('other', 'CLIENT'), member('owner', 'OWNER'), member('reviewer', 'REVIEWER'), member('producer', 'PRODUCER'),
  ]);
  const createOrder = (memberId: string) => db.billingOrder.create({ data: {
    memberId, status: 'IN_PROGRESS', kind, targetSeconds: kind === 'SAMPLE' ? 30 : 600, brief: 'Test', style: 'Animated',
    acceptedAt: new Date(), quoteVersion: 1, priceCents: 500, creditCents: 500, revisionLimit: 1,
  } });
  const order = await createOrder(buyer.id);
  const otherOrder = await createOrder(other.id);
  const call = (who: string, path: string, body?: object, range?: string, id = order.id) => app.inject({
    method: body ? 'POST' : 'GET', url: '/api/billing/orders/' + id + path,
    headers: { cookie: sessions[who] ?? '', 'x-studio-action': '1', ...(range ? { range } : {}) }, ...(body ? { payload: body } : {}),
  });
  const episode = await gate2Episode(db, providers.storage, { theme: 'Private episode' });
  return { call, order, otherOrder, episode, buyer, sessions, storage: providers.storage };
}

describe('Order-bound verified delivery', () => {
  it('settles a funded order once through the full HTTP app and allows repeat downloads without new charges', async () => {
    const { sessions, buyer, episode } = await setup('EPISODE', JSON.stringify({
      style: 'Illustrated', sampleCents: 500, episodeCents: 4500, episodeMinutes: 10, revisionLimit: 1, deliveryDays: 7,
    }));
    // Free the two fixture slots. All funding and order transitions below go through authenticated routes.
    await db.billingOrder.deleteMany();
    const request = async (who: 'buyer' | 'owner', path: string, payload?: object) => {
      const res = await app.inject({
        url: '/api/billing' + path, method: payload ? 'POST' : 'GET',
        headers: { cookie: sessions[who]!, 'x-studio-action': '1' }, ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, path).toBe(path === '/orders' ? 201 : 200);
      return res;
    };
    await request('owner', '/sandbox', { memberId: buyer.id, requestId: randomUUID(), action: 'TOP_UP' });
    const draft = (await request('buyer', '/orders', { standard: true, kind: 'EPISODE', brief: 'Private episode' })).json();
    const path = '/orders/' + draft.id;
    await request('buyer', path + '/accept', { quoteVersion: draft.quoteVersion });
    await request('owner', path + '/start', {});
    const master = (await request('owner', path + '/masters')).json<PickMaster[]>()[0]!;
    await request('owner', path + '/preview', select(master));
    expect((await request('buyer', '')).json().accounts[0]).toMatchObject({ availableCents: 500, reservedCents: 4500 });
    for (let attempt = 0; attempt < 2; attempt++) {
      const approved = (await request('buyer', path + '/approve', { version: 1 })).json();
      expect(approved).toMatchObject({ status: 'DELIVERED', totalCents: 4500, downloadUrl: '/api/billing' + path + '/delivery/1/master' });
      expect((await request('buyer', path + '/delivery/1/master')).rawPayload).toEqual(Buffer.from(episode.master));
    }
    const wallet = (await request('buyer', '')).json().accounts[0];
    expect(wallet).toMatchObject({ availableCents: 500, reservedCents: 0, owedCents: 0 });
    expect(wallet.receipts.map((r: { kind: string }) => r.kind).sort()).toEqual(['RESERVE', 'SETTLE', 'TOP_UP']);
  });

  it('checks both identity and order on every request and pins the complete package across later edits', async () => {
    const { call, episode, otherOrder, buyer, sessions, storage } = await setup();
    const text = Buffer.from('1\n00:00:00,000 --> 00:00:02,000\nA private caption\n');
    await storage.put('orders/test.srt', text, { contentType: 'application/x-subrip' });
    const caption = await db.mediaAsset.create({ data: {
      projectId: episode.frame.frameProjectId, kind: 'SUBTITLE', storageKey: 'orders/test.srt', sizeBytes: text.length, mimeType: 'application/x-subrip',
    } });
    await db.episodeCut.update({ where: { id: episode.cut.id }, data: { srtAssetId: caption.id } });
    await db.source.create({ data: {
      projectId: episode.frame.frameProjectId, sourceType: 'BOOK', title: 'Published account', citation: 'The book', retrievalStatus: 'RETRIEVED', notes: 'Private working notes',
    } });
    for (const role of ['buyer', 'reviewer', 'producer']) expect((await call(role, '/masters')).statusCode).toBe(403);
    const choices = await call('owner', '/masters');
    expect(choices.json()).toMatchObject([{ id: episode.cut.id, assetId: episode.cut.assetId }]);
    const selection = select(choices.json()[0]);
    expect((await call('buyer', '/preview', selection)).statusCode).toBe(403);
    expect((await call('owner', '/preview', { ...selection, sizeBytes: '123' })).statusCode).toBe(409);
    expect((await call('owner', '/preview', selection)).json()).toMatchObject({ status: 'IN_REVIEW', previewVersion: 1 });
    expect((await call('owner', '/masters', undefined, undefined, otherOrder.id)).json()).toEqual([]);
    expect((await call('owner', '/preview', selection, undefined, otherOrder.id)).statusCode).toBe(409);
    const path = '/preview/1/master';
    const granted = '/delivery/1';
    expect((await call('other', path)).statusCode).toBe(404);
    expect((await call('buyer', granted + '/master')).statusCode).toBe(404);
    expect((await call('buyer', '/preview/2/master')).statusCode).toBe(404);
    for (const url of ['/api/media/' + episode.cut.assetId, '/api/studio/reviews', '/api/studio/reviews/deliveries']) {
      expect((await app.inject({ url, headers: { cookie: sessions.buyer! } })).statusCode).toBe(403);
    }
    const range = await call('buyer', path, undefined, 'bytes=7-19');
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload).toEqual(Buffer.from(episode.master.subarray(7, 20)));
    expect(range.headers['cache-control']).toContain('no-store');
    expect((await call('buyer', '/approve', { version: 1 })).json()).toMatchObject({ status: 'DELIVERED', approvedVersion: 1 });
    await db.videoPackage.update({ where: { id: episode.packageId }, data: { description: 'Newer text' } });
    await db.episodeCut.update({ where: { id: episode.cut.id }, data: { status: 'REJECTED' } });
    const index = await call('buyer', granted);
    expect(index.json().files.map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(['master', 'metadata', 'thumbnail', 'srt', 'sources', 'chapters']));
    expect(index.body).not.toContain(episode.cut.assetId);
    expect((await call('buyer', granted + '/metadata')).body).not.toContain('Newer text');
    expect((await call('buyer', granted + '/sources')).body).not.toContain('Private working notes');
    expect((await call('buyer', granted + '/srt')).rawPayload).toEqual(text);
    expect((await call('buyer', granted + '/thumbnail')).headers['content-type']).toContain('image/png');
    for (const route of [granted, granted + '/master', granted + '/srt', granted + '/metadata']) {
      expect((await call('other', route)).statusCode).toBe(404);
    }
    for (let i = 0; i < 2; i++) {
      const download = await call('buyer', granted + '/master');
      expect(download.rawPayload).toEqual(Buffer.from(episode.master));
      expect(download.headers['content-disposition']).toContain('attachment');
    }
    await db.billingProfile.create({ data: { memberId: buyer.id, closedAt: new Date() } });
    expect((await call('buyer', granted + '/master')).statusCode).toBe(404);
    expect(await db.publication.count()).toBe(0);
  });

  it('rejects changed storage and superseded previews before approval or any settlement', async () => {
    const { call, episode, storage } = await setup();
    const selection = select((await call('owner', '/masters')).json()[0]);
    await call('owner', '/preview', selection);
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: episode.cut.assetId } });
    await storage.put(asset.storageKey, Buffer.alloc(episode.master.byteLength), { contentType: 'video/mp4' });
    expect((await call('buyer', '/preview/1/master', undefined, 'bytes=128-142')).statusCode).toBe(409);
    expect((await call('buyer', '/approve', { version: 1 })).statusCode).toBe(409);
    await storage.put(asset.storageKey, episode.master, { contentType: 'video/mp4' });
    await db.episodeCut.create({ data: { episodeId: episode.episodeId, version: 2, orderVersion: 1, manifest: {}, manifestHash: 'changed' } });
    expect((await call('buyer', '/approve', { version: 1 })).statusCode).toBe(409);
    expect(await db.billingOrder.count({ where: { status: 'DELIVERED' } })).toBe(0);
    expect(await db.billingReceipt.count()).toBe(0);
  });

  it('pins a checked full film, derives both caption formats and serialises competing orders', async () => {
    const { call, storage, episode, order, otherOrder } = await setup();
    const project = await db.project.create({ data: { slug: 'a-film', title: 'A film', topic: 'A test', channelId: episode.frame.channel.channelId } });
    const projectId = project.id;
    const script = await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    const key = 'orders/film.mp4';
    const bytes = randomBytes(1536);
    await storage.put(key, bytes, { contentType: 'video/mp4' });
    const file = await db.mediaAsset.create({ data: {
      projectId, kind: 'VIDEO_CLIP', storageKey: key, mimeType: 'video/mp4', durationMs: 120_000, sizeBytes: bytes.length,
      checksumSha256: createHash('sha256').update(bytes).digest('hex'), metadata: { attributions: ['Music by Studio'] },
    } });
    const film = await db.animationRender.create({ data: {
      projectId, storyboardId: board.id, storyboardVersion: 1, assetId: file.id, status: 'SUCCEEDED', checksPassed: true,
      maxCostUsd: 1, finishedAt: new Date(), spec: { captions: { words: [{ text: 'Finished', startMs: 20, endMs: 500 }] } },
    } });
    const options = (await call('owner', '/masters')).json<PickMaster[]>();
    const input = select(options.find((m) => m.id === film.id)!);
    const attempts = await Promise.all([order, otherOrder].map((o) => call('owner', '/preview', input, undefined, o.id)));
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const placed = attempts[0]!.statusCode === 200 ? order : otherOrder;
    const who = placed.id === order.id ? 'buyer' : 'other';
    expect((await call(who, '/approve', { version: 1 }, undefined, placed.id)).statusCode).toBe(200);
    for (const format of ['srt', 'vtt']) {
      expect((await call(who, '/delivery/1/' + format, undefined, undefined, placed.id)).body).toContain('Finished');
    }
    expect((await call(who, '/delivery/1/sources', undefined, undefined, placed.id)).body).toContain('Music by Studio');
    expect(await db.billingDelivery.count()).toBe(1);
  });

  it('limits sample orders to short checked files and binds a new immutable revision after feedback', async () => {
    const { call, storage, episode, order } = await setup('SAMPLE');
    const channelId = episode.frame.channel.channelId;
    const project = await db.project.create({ data: { slug: 'sample', title: 'New sample', topic: 'A test', channelId, archivedAt: new Date() } });
    const createSample = async (durationMs: number) => {
      const sampleId = randomUUID();
      const bytes = randomBytes(1_048_599);
      const key = 'orders/' + sampleId + '.mp4';
      await storage.put(key, bytes, { contentType: 'video/mp4' });
      const file = await db.mediaAsset.create({ data: {
        projectId: project.id, kind: 'VIDEO_CLIP', storageKey: key, mimeType: 'video/mp4', sizeBytes: bytes.length,
        durationMs, checksumSha256: createHash('sha256').update(bytes).digest('hex'), metadata: { sampleId },
      } });
      await db.job.create({ data: {
        projectId: project.id, type: 'ANIMATION_RENDER', status: 'SUCCEEDED', phaseSeq: 1, input: { sample: { channelId }, renderId: sampleId },
        result: { sampleId, assetId: file.id, report: { checksPassed: true } }, completedAt: new Date(),
      } });
      return bytes;
    };
    await createSample(59_000);
    expect((await call('owner', '/masters')).json()).toEqual([]);
    const bytes = await createSample(29_950);
    const first = select((await call('owner', '/masters')).json()[0]);
    expect(first.kind).toBe('sample');
    expect((await call('owner', '/preview', first)).statusCode).toBe(200);
    const seek = await call('buyer', '/preview/1/master', undefined, 'bytes=1048570-1048580');
    expect(seek.rawPayload).toEqual(bytes.subarray(1048570, 1048581));
    expect((await call('buyer', '/revise', { version: 1, notes: 'Change the music' })).statusCode).toBe(200);
    expect((await call('buyer', '/preview/1/master')).statusCode).toBe(404);
    const revised = await createSample(30_000);
    const second = select((await call('owner', '/masters')).json()[0]);
    expect((await call('owner', '/preview', second)).json()).toMatchObject({ previewVersion: 2 });
    expect((await call('buyer', '/approve', { version: 1 })).statusCode).toBe(409);
    expect((await call('buyer', '/approve', { version: 2 })).statusCode).toBe(200);
    expect((await call('buyer', '/delivery/1/master')).statusCode).toBe(404);
    expect((await call('buyer', '/delivery/2/master')).rawPayload).toEqual(revised);
    expect(await db.billingDelivery.count({ where: { orderId: order.id } })).toBe(2);
  });
});
