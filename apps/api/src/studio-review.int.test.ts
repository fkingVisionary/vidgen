import { createHash, randomBytes } from 'node:crypto';
import type { StudioMaster } from '@docengine/core';
import { ALL_MOCK, createProviders, fileStorage } from '@docengine/providers';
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
const prefix = '/api/studio/reviews';
let server: FastifyInstance;
let container: AppContainer;
afterEach(async () => { await server?.close(); await container?.close(); });

/** Use the real app and session middleware, local test sessions and mocked providers. No worker or upload. */
async function setup() {
  const providers = createProviders(ALL_MOCK);
  const episode = await gate2Episode(db, providers.storage, { theme: 'An assigned story' });
  const member = (name: string, role: string) => db.studioMember.create({ data: { name, email: name + '@example.test', role, passwordHash: 'unused' } });
  const [owner, producer, alice, bob] = await Promise.all([member('owner', 'OWNER'), member('producer', 'PRODUCER'), member('alice', 'REVIEWER'), member('bob', 'REVIEWER')]);
  const sessions: Record<string, string> = {};
  for (const account of [owner, producer, alice, bob]) {
    const token = randomBytes(32).toString('base64url');
    sessions[account.name] = 'studio=' + token;
    await db.studioSession.create({ data: { tokenHash: tokenHash(token), memberId: account.id, expiresAt: new Date(Date.now() + 60_000) } });
  }
  const env = parseEnv({
    NODE_ENV: 'test', STUDIO_AUTH: 'accounts', STUDIO_KIND: 'customer', STUDIO_ID: 'studio-test',
    DATABASE_URL: process.env.TEST_DATABASE_URL!, LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent',
    EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model',
  });
  container = createContainer(env, pino({ level: 'silent' }), { db, providers });
  server = await buildApp(container);
  const call = (who: string, path = '', method: 'GET' | 'POST' | 'DELETE' | 'HEAD' = 'GET', body?: object, range?: string) =>
    server.inject({ method, url: prefix + path, headers: { cookie: sessions[who] ?? '', 'x-studio-action': '1', ...(range ? { range } : {}) }, ...(body ? { payload: body } : {}) });
  const assign = (reviewerId: string, who = 'owner') => call(who, '', 'POST', { cutId: episode.cut.id, reviewerId });
  return { call, assign, episode, owner, alice, bob, producer, sessions };
}

function approval({ id, kind, checksum, sizeBytes, assetId }: StudioMaster) {
  return { id, kind, checksum, sizeBytes, assetId };
}

describe('Private studio cut reviews', () => {
  it('limits the directory to managers and shares one master with only the chosen reviewer', async () => {
    const { call, assign, episode, alice, bob, producer, sessions } = await setup();
    expect((await call('anonymous')).statusCode).toBe(401);
    expect((await call('alice', '/options')).statusCode).toBe(403);
    expect((await call('owner', '/options')).json().reviewers.map((m: { id: string }) => m.id)).toEqual([alice.id, bob.id]);
    expect((await assign(bob.id, 'alice')).statusCode).toBe(403);
    expect((await assign(producer.id)).statusCode).toBe(404);
    const { id } = (await assign(alice.id, 'producer')).json();
    expect((await assign(alice.id)).json().id).toBe(id);
    for (const url of ['/api/media/' + episode.cut.assetId, '/api/episodes/' + episode.episodeId + '/final', '/api/studio/team', '/api/studio/operations']) {
      expect((await server.inject({ method: 'GET', url, headers: { cookie: sessions.alice! } })).statusCode).toBe(403);
    }
    const inbox = await call('alice');
    expect(inbox.json().items).toMatchObject([{ id, title: 'An assigned story', noteCount: 0, version: 1 }]);
    for (const privateData of [episode.episodeId, episode.cut.id, episode.cut.assetId, bob.email, 'storageKey', 'passwordHash']) expect(inbox.body).not.toContain(privateData);
    expect((await call('bob')).json().items).toEqual([]);
    const file = '/' + id + '/master';
    expect((await call('bob', file)).statusCode).toBe(404);
    expect((await call('bob', file, 'HEAD')).statusCode).toBe(404);
    const preview = await call('alice', file, 'GET', undefined, 'bytes=42-49');
    expect(preview.statusCode).toBe(206);
    expect(preview.headers['cache-control']).toContain('no-store');
    expect(preview.rawPayload).toEqual(Buffer.from(episode.master.subarray(42, 50)));
    expect((await call('owner', file, 'HEAD')).statusCode).toBe(200);
  });

  it('accepts only timestamped feedback within the reviewed version and retains it privately on revocation', async () => {
    const { call, assign, alice } = await setup();
    const { id } = (await assign(alice.id)).json();
    const base = '/' + id;
    const path = base + '/notes';
    const note = { text: 'Please retime this entrance.', atMs: 5700 };
    expect((await call('owner', path, 'POST', note)).statusCode).toBe(403);
    expect((await call('bob', path, 'POST', note)).statusCode).toBe(404);
    expect((await call('bob', path)).statusCode).toBe(404);
    for (const invalid of [{ ...note, text: ' ' }, { ...note, atMs: -1 }, { ...note, atMs: 999_999_999 }, { ...note, reviewerId: alice.id }]) {
      expect((await call('alice', path, 'POST', invalid)).statusCode).toBe(400);
    }
    expect((await call('alice', path, 'POST', note)).statusCode).toBe(201);
    expect((await call('alice', base, 'DELETE')).statusCode).toBe(403);
    expect((await call('owner', base, 'DELETE')).statusCode).toBe(204);
    expect((await call('alice')).json().items).toEqual([]);
    for (const resource of [path, base + '/master']) expect((await call('alice', resource)).statusCode).toBe(404);
    expect((await call('alice', path, 'POST', note)).statusCode).toBe(404);
    expect((await call('producer', path)).json().items).toMatchObject([note]);
    expect(await db.studioReviewNote.count()).toBe(1);
    expect(await db.publication.count()).toBe(0);
  });

  it('withdraws reviewer access when a cut is rejected or a member is inactive', async () => {
    const { call, assign, episode, alice, bob } = await setup();
    const { id } = (await assign(alice.id)).json();
    await db.studioMember.update({ where: { id: alice.id }, data: { active: false } });
    expect((await call('alice', '/' + id + '/master')).statusCode).toBe(401);
    expect((await assign(alice.id)).statusCode).toBe(404);
    const second = (await assign(bob.id)).json();
    await db.episodeCut.update({ where: { id: episode.cut.id }, data: { status: 'REJECTED' } });
    expect((await call('bob')).json().items).toEqual([]);
    expect((await call('bob', '/' + second.id + '/master')).statusCode).toBe(404);
    expect((await assign(bob.id)).statusCode).toBe(404);
  });

  it('shares an exact finished film, excluding partial renders and episode components', async () => {
    const { call, episode, alice } = await setup();
    const project = await db.project.create({ data: { slug: 'first-film', title: 'A film', topic: 'Test', channelId: episode.frame.channel.channelId } });
    const projectId = project.id;
    const script = await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'PARTIAL' } });
    const key = 'review/finished.mp4';
    const bytes = Buffer.from('test film master');
    await container.providers.storage.put(key, bytes, { contentType: 'video/mp4' });
    const asset = await db.mediaAsset.create({ data: { projectId, kind: 'VIDEO_CLIP', storageKey: key, mimeType: 'video/mp4', durationMs: 15_000, sizeBytes: bytes.length, checksumSha256: createHash('sha256').update(bytes).digest('hex') } });
    const render = await db.animationRender.create({ data: { projectId, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 3, finishedAt: new Date() } });
    const assignFilm = (renderId: string) => call('producer', '', 'POST', { reviewerId: alice.id, renderId });
    expect((await assignFilm(render.id)).statusCode).toBe(404);
    expect((await call('owner', '', 'POST', { reviewerId: alice.id, renderId: render.id, cutId: episode.cut.id })).statusCode).toBe(400);
    await db.storyboard.update({ where: { id: board.id }, data: { scope: 'FULL' } });
    await db.project.update({ where: { id: projectId }, data: { episodeId: episode.episodeId } });
    expect((await assignFilm(render.id)).statusCode).toBe(404);
    await db.project.update({ where: { id: projectId }, data: { episodeId: null } });
    expect((await call('owner', '/options')).json().cuts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: render.id, kind: 'film', durationMs: 15_000 }), expect.objectContaining({ id: episode.cut.id, kind: 'episode' }),
    ]));
    const { id } = (await assignFilm(render.id)).json();
    expect((await call('alice')).json().items).toMatchObject([{ id, kind: 'film', title: 'A film' }]);
    const path = '/' + id;
    expect((await call('alice', path + '/master')).rawPayload).toEqual(bytes);
    expect((await call('alice', path + '/notes', 'POST', { text: 'Timing', atMs: 15_001 })).statusCode).toBe(400);
    expect((await call('alice', path + '/notes', 'POST', { text: 'Timing', atMs: 9301 })).statusCode).toBe(201);
    expect((await call('producer', path + '/notes')).json().items[0].atMs).toBe(9301);
    const choices = async () => (await call('owner', '/deliveries/options')).json<StudioMaster[]>().find((m) => m.kind === 'film');
    expect(await choices()).toBeUndefined();
    await db.animationRender.update({ where: { id: render.id }, data: { checksPassed: true } });
    const choice = (await choices())!;
    const grant = await call('owner', '/deliveries', 'POST', approval(choice));
    const download = '/deliveries/' + grant.json().id + '/master';
    expect((await call('producer', download)).rawPayload).toEqual(bytes);
    const revision = await db.animationRender.create({ data: { projectId, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 3, checksPassed: true, finishedAt: new Date() } });
    expect((await choices())?.id).toBe(revision.id);
    expect((await call('owner', download)).statusCode).toBe(409);
    expect((await call('owner', '/deliveries', 'POST', approval(choice))).statusCode).toBe(409);
    await db.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
    expect(await choices()).toBeUndefined();
    expect((await call('alice', path + '/master')).statusCode).toBe(404);
    expect((await call('alice')).json().items).toEqual([]);
  });
});

describe('Private delivery without publishing', () => {
  it('lets only owners grant and withdraw an exact episode and producers download the approved file', async () => {
    const { call, owner, episode } = await setup();
    const path = '/deliveries';
    const options = (await call('owner', path + '/options')).json<StudioMaster[]>();
    expect(options).toMatchObject([{ kind: 'episode', id: episode.cut.id, assetId: episode.cut.assetId }]);
    const body = approval(options[0]!);
    for (const who of ['alice', 'producer']) {
      expect((await call(who, path + '/options')).statusCode).toBe(403);
      expect((await call(who, path, 'POST', body)).statusCode).toBe(403);
    }
    expect((await call('alice', path)).statusCode).toBe(403);
    expect((await call('owner', path, 'POST', { ...body, checksum: '0'.repeat(64) })).statusCode).toBe(409);
    const grants = await Promise.all([call('owner', path, 'POST', body), call('owner', path, 'POST', body)]);
    const { id } = grants[0].json();
    expect(grants[1].json()).toEqual({ id });
    expect(await db.studioDelivery.count()).toBe(1);
    expect((await call('owner', path + '/options')).json()).toEqual([]);
    expect((await call('producer', path)).json().items).toMatchObject([{ id, available: true, version: 1 }]);
    const item = path + '/' + id;
    const file = item + '/master';
    expect((await call('alice', file)).statusCode).toBe(403);
    const download = await call('producer', file);
    expect(download.rawPayload).toEqual(Buffer.from(episode.master));
    expect(download.headers['content-disposition']).toContain('attachment;');
    expect(download.headers['cache-control']).toContain('no-store');
    expect((await call('producer', item, 'DELETE')).statusCode).toBe(403);
    expect((await call('owner', item, 'DELETE')).statusCode).toBe(204);
    expect((await call('owner', file)).statusCode).toBe(404);
    expect((await call('producer', path)).json().items).toEqual([]);
    const by = 'member:' + owner.id;
    expect(await db.studioDelivery.findUnique({ where: { id } })).toMatchObject({ approvedBy: by, withdrawnBy: by, withdrawnAt: expect.any(Date) });
    expect((await call('owner', path, 'POST', body)).json().id).not.toBe(id);
    expect(await db.studioDelivery.count()).toBe(2);
    expect(await db.publication.count()).toBe(0);
    expect((await db.episode.findUniqueOrThrow({ where: { id: episode.episodeId } })).status).toBe('AWAITING_APPROVAL');
  });

  it('never serves a substituted master, even with the same length, or a cut on hold', async () => {
    const { call, episode } = await setup();
    const path = '/deliveries';
    const body = approval((await call('owner', path + '/options')).json()[0]);
    const { id } = (await call('owner', path, 'POST', body)).json();
    const file = path + '/' + id + '/master';
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: episode.cut.assetId } });
    const storage = container.providers.storage;
    await storage.put(asset.storageKey, Buffer.alloc(episode.master.byteLength), { contentType: 'video/mp4' });
    expect((await call('owner', file)).statusCode).toBe(409);
    await storage.delete(asset.storageKey);
    expect((await call('producer', file)).statusCode).toBe(409);
    expect((await call('owner', path, 'POST', body)).statusCode).toBe(409);
    await storage.put(asset.storageKey, episode.master, { contentType: 'video/mp4' });
    await db.episode.update({ where: { id: episode.episodeId }, data: { holdReason: 'Review again' } });
    expect((await call('producer', file)).statusCode).toBe(409);
    expect((await call('owner', path)).json().items).toMatchObject([{ id, available: false }]);
    expect(await db.publication.count()).toBe(0);
  });

  it('checks role and approval again after a long transfer from storage', async () => {
    const { call, producer } = await setup();
    const path = '/deliveries';
    const body = approval((await call('owner', path + '/options')).json()[0]);
    const { id } = (await call('owner', path, 'POST', body)).json();
    const file = path + '/' + id + '/master';
    const storage = fileStorage(container.providers.storage);
    const read = storage.getToFile.bind(storage);
    storage.getToFile = async (...args) => {
      const result = await read(...args);
      await db.studioMember.update({ where: { id: producer.id }, data: { role: 'REVIEWER' } });
      return result;
    };
    expect((await call('producer', file)).statusCode).toBe(403);
    storage.getToFile = async (...args) => {
      const result = await read(...args);
      await call('owner', path + '/' + id, 'DELETE');
      return result;
    };
    expect((await call('owner', file)).statusCode).toBe(404);
  });

  it('requires the authenticated legacy owner and same-origin write header, without granting review access', async () => {
    const providers = createProviders(ALL_MOCK);
    const episode = await gate2Episode(db, providers.storage);
    const env = parseEnv({
      NODE_ENV: 'test', STUDIO_AUTH: 'legacy', DASHBOARD_PASSWORD: 'test-only-credential',
      DATABASE_URL: process.env.TEST_DATABASE_URL!, LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent',
    });
    container = createContainer(env, pino({ level: 'silent' }), { db, providers });
    server = await buildApp(container);
    const url = prefix + '/deliveries';
    const authorization = 'Basic ' + Buffer.from('admin:test-only-credential').toString('base64');
    expect((await server.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect((await server.inject({ method: 'GET', url: prefix, headers: { authorization } })).statusCode).toBe(403);
    const options = await server.inject({ method: 'GET', url: url + '/options', headers: { authorization } });
    const payload = approval(options.json()[0]);
    const headers = { authorization, 'x-studio-action': '1' };
    expect((await server.inject({ method: 'POST', url, payload, headers: { authorization } })).statusCode).toBe(403);
    expect((await server.inject({ method: 'POST', url, payload, headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
    const { id } = (await server.inject({ method: 'POST', url, payload, headers })).json();
    const item = url + '/' + id;
    expect((await server.inject({ method: 'GET', url: item + '/master', headers })).rawPayload).toEqual(Buffer.from(episode.master));
    expect((await server.inject({ method: 'DELETE', url: item, headers })).statusCode).toBe(204);
    expect(await db.studioDelivery.findUnique({ where: { id } })).toMatchObject({ approvedBy: 'admin', withdrawnBy: 'admin' });
    expect(await db.publication.count()).toBe(0);
  });
});
