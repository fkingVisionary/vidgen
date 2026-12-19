import { randomBytes, randomUUID } from 'node:crypto';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const config = { NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-studio-build' };
const bootstrap = randomBytes(32).toString('base64url');
const ownerEmail = 'owner@example.org';
const customer = {
  ...config, STUDIO_ID: 'studio-one', STUDIO_NAME: 'One', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts',
  STUDIO_BOOTSTRAP_EMAIL: ownerEmail, STUDIO_BOOTSTRAP_TOKEN: bootstrap,
};
const password = randomBytes(20).toString('base64url');
const base = '/api/studio/';
let app: FastifyInstance;
let c: AppContainer;
async function open(env = parseEnv(customer)) {
  await assertStudioBinding(db, env);
  c = createContainer(env, pino({ level: 'silent' }), { db });
  app = await buildApp(c);
}
afterEach(async () => { await app?.close(); await c?.close(); });
const get = (url: string, cookie = '') => app.inject({ url, headers: { cookie } });
const post = (url: string, payload: object, cookie = '', method: 'POST' | 'PATCH' | 'DELETE' | 'PUT' = 'POST') =>
  app.inject({ method, url, payload, headers: { cookie, 'x-studio-action': '1' } });
async function accept(token: string) {
  const response = await post(base + 'accept', { name: 'Member', token, password });
  expect(response.statusCode).toBe(200);
  expect(response.body).not.toContain('passwordHash');
  const header = String(response.headers['set-cookie']);
  expect(header).toContain('HttpOnly');
  return { user: response.json().user, cookie: header.split(';')[0]! };
}
async function invite(role: string, owner: string) {
  const res = await post(base + 'invites', { role, email: role + '@example.net' }, owner);
  expect(res.statusCode).toBe(200);
  return res.json().token as string;
}

describe('account boundary in the complete Fastify app', () => {
  it('keeps Basic auth for the owner by default, even for the operations dashboard', async () => {
    await open(parseEnv({ ...config, DASHBOARD_PASSWORD: password }));
    expect((await get(base + 'operations')).statusCode).toBe(401);
    const headers = { authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64') };
    expect((await app.inject({ url: base + 'session', headers })).json().mode).toBe('legacy');
    expect((await app.inject({ url: base + 'operations', headers })).statusCode).toBe(200);
    expect((await app.inject({ url: base + 'team', headers })).statusCode).toBe(404);
  });

  it('keeps old owner IDs, refuses accidental cross-binding, and cannot downgrade accounts to a shared login', async () => {
    const project = await db.project.create({ data: { slug: 'legacy', title: 'Private', topic: 'Owner' } });
    await expect(assertStudioBinding(db, parseEnv(customer))).rejects.toThrow('empty database');
    const legacy = parseEnv(config);
    await assertStudioBinding(db, legacy);
    await expect(assertStudioBinding(db, parseEnv(customer))).rejects.toThrow('different studio');
    await assertStudioBinding(db, parseEnv({ ...customer, STUDIO_KIND: 'owner', STUDIO_ID: 'owner' }));
    await expect(assertStudioBinding(db, legacy)).rejects.toThrow('Shared login is disabled');
    expect(await db.project.findUnique({ where: { id: project.id } })).toMatchObject({ title: 'Private' });
    expect(() => parseEnv({ ...config, STUDIO_KIND: 'customer' })).toThrow('unique STUDIO_ID');
  });

  it('requires a private publishing key when enabling YouTube in a new studio', () => {
    const youtube = { ...customer, YOUTUBE_CLIENT_ID: 'local-id', YOUTUBE_CLIENT_SECRET: 'local-secret' };
    expect(() => parseEnv(youtube)).toThrow('TOKEN_ENCRYPTION_KEY');
    expect(() => parseEnv({ ...youtube, TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64') })).not.toThrow();
  });

  it('binds once, denies forged identity, rotates bootstrap links, and expires sessions', async () => {
    await open();
    await expect(assertStudioBinding(db, parseEnv({ ...customer, STUDIO_ID: 'studio-two' }))).rejects.toThrow('different studio');
    expect((await get(base + 'session')).json()).toMatchObject({ mode: 'accounts', user: null, workspace: { id: 'studio-one' } });
    expect((await app.inject({ url: '/api/projects', headers: { 'x-studio-id': 'owner', 'x-studio-role': 'OWNER' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: base + 'accept', payload: { token: bootstrap, name: 'A', password } })).statusCode).toBe(403);
    const next = randomBytes(32).toString('base64url');
    await assertStudioBinding(db, parseEnv({ ...customer, STUDIO_BOOTSTRAP_TOKEN: next }));
    expect((await post(base + 'accept', { token: bootstrap, password, name: 'Previous' })).statusCode).toBe(409);
    const { cookie, user } = await accept(next);
    expect(user.role).toBe('OWNER');
    expect((await get(base + 'session', cookie)).json().user.id).toBe(user.id);
    expect((await get('/api/animation/model-trial', cookie)).statusCode).toBe(404);
    expect((await get('/api/ops/render-probe', cookie)).statusCode).toBe(404);
    await assertStudioBinding(db, parseEnv(customer));
    expect(await db.studioInvite.count()).toBe(0);
    expect((await post(base + 'logout', {}, cookie)).statusCode).toBe(204);
    expect((await get(base + 'operations', cookie)).statusCode).toBe(401);
    expect((await post(base + 'login', { email: ownerEmail, password: 'wrong-password' })).statusCode).toBe(401);
    const login = await post(base + 'login', { email: ownerEmail.toUpperCase(), password });
    expect(login.statusCode).toBe(200);
    const auth = String(login.headers['set-cookie']).split(';')[0]!;
    expect(auth).not.toBe(cookie);
    await db.studioSession.updateMany({ data: { expiresAt: new Date(0) } });
    expect((await get('/api/projects', auth)).statusCode).toBe(401);
  });

  it('does not spend on topic refills when an account opens the New video sheet', async () => {
    await open(parseEnv({ ...customer, STUDIO_ID: 'owner', STUDIO_KIND: 'owner', EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model' }));
    const { cookie } = await accept(bootstrap);
    await createChannel(db, { slug: 'example', name: 'Example', niche: 'Short stories', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    const view = await get('/api/channels/example/episodes/readiness', cookie);
    expect(view.statusCode).toBe(200);
    expect(view.json().ready).toBe(true);
    expect(await db.channelTopicIdeas.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
    const requested = await post('/api/channels/example/topic-ideas', {}, cookie);
    expect(requested.statusCode).toBe(200);
    expect(requested.json().topics.length).toBeGreaterThan(0);
    expect(await db.channelTopicIdeas.count()).toBe(1);
  });

  it('scopes approvals, publishing, costs and media by role and revokes access immediately', async () => {
    await open();
    const owner = await accept(bootstrap);
    const producer = await accept(await invite('PRODUCER', owner.cookie));
    const reviewerToken = await invite('REVIEWER', owner.cookie);
    expect(await db.studioInvite.findUnique({ where: { tokenHash: tokenHash(reviewerToken) } })).toBeTruthy();
    const reviewer = await accept(reviewerToken);
    expect((await post(base + 'accept', { token: reviewerToken, name: 'Other', password })).statusCode).toBe(409);
    const team = await get(base + 'team', owner.cookie);
    expect(team.json().members).toHaveLength(3);
    expect(team.body).not.toContain('Hash');
    expect((await get('/api/health')).json()).toEqual({ status: 'ok' });
    expect((await get('/api/health', reviewer.cookie)).json()).toEqual({ status: 'ok' });
    expect((await get('/api/health', producer.cookie)).json()).toHaveProperty('providers');
    expect((await post('/api/channels/test/status', { status: 'ACTIVE', restoreLevel: true }, producer.cookie, 'PUT')).statusCode).toBe(403);
    expect((await post('/api/channels/test/episodes/pitch', { capUsd: 500 }, producer.cookie)).statusCode).toBe(403);
    expect((await post('/api/episodes/' + randomUUID() + '/resume', { action: 'GRANT' }, producer.cookie)).statusCode).toBe(403);
    expect((await post('/api/projects/' + randomUUID() + '/jobs', { type: 'PUBLISH' }, producer.cookie)).statusCode).toBe(403);
    expect((await post('/api/projects/' + randomUUID() + '/approvals', { gate: 'FINAL_VIDEO', decision: 'APPROVED' }, producer.cookie)).statusCode).toBe(403);
    expect((await get(base + 'operations', producer.cookie)).statusCode).toBe(200);
    expect((await get('/api/projects', producer.cookie)).statusCode).toBe(200);
    expect((await get(base + 'reviews', reviewer.cookie)).statusCode).toBe(200);
    for (const path of ['/api/channels', '/api/inbox', '/api/writing/corpus', '/api/projects', '/api/media/' + randomUUID(), base + 'operations']) {
      expect((await get(path, reviewer.cookie)).statusCode, path).toBe(403);
    }
    for (const cookie of [reviewer.cookie, producer.cookie]) {
      expect((await get(base + 'team', cookie)).statusCode).toBe(403);
      expect((await post(base + 'invites', { email: 'x@example.net', role: 'OWNER' }, cookie)).statusCode).toBe(403);
      expect((await get('/api/channels/anything/youtube/connect', cookie)).statusCode).toBe(403);
      expect((await post('/api/episodes/' + randomUUID() + '/final', {}, cookie)).statusCode).toBe(403);
      expect((await post('/api/projects/' + randomUUID() + '/publish', {}, cookie)).statusCode).toBe(403);
    }
    const change = (id: string, data: object) => post(base + 'members/' + id, data, owner.cookie, 'PATCH');
    expect((await change(owner.user.id, { active: false })).statusCode).toBe(409);
    expect((await change(reviewer.user.id, { active: false })).statusCode).toBe(204);
    expect((await get(base + 'reviews', reviewer.cookie)).statusCode).toBe(401);
    expect((await change(producer.user.id, { role: 'REVIEWER' })).statusCode).toBe(204);
    expect((await get('/api/health', producer.cookie)).json()).toEqual({ status: 'ok' });
    expect((await post('/api/projects/' + randomUUID() + '/jobs', { type: 'RESEARCH' }, producer.cookie)).statusCode).toBe(401);
    expect((await get(base + 'operations', producer.cookie)).statusCode).toBe(401);
    expect(await db.job.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
  });
});
