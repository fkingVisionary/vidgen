import type { HealthView } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import Fastify, { type FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerBasicAuth } from '../auth.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';
import { healthRoutes } from './health.ts';

/**
 * /api/health under the shared password (KI-920): the platform's check, which sends no credentials, is told only
 * whether the app is ready, with the status codes it always had; the full report needs the password. A fake
 * container: no database, no network.
 */

const PASSWORD = 'a-long-enough-secret';
const RIGHT = { authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}` };
const WRONG = { authorization: `Basic ${Buffer.from('admin:not-the-password').toString('base64')}` };
const DETAIL = 'wrote, read back and deleted healthchecks/probe.txt';

let open: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of open) await app.close();
  open = [];
});

async function start(opts: { password?: string; database?: 'ok' | 'down'; auth?: 'legacy' | 'accounts'; uploading?: () => Promise<number> } = {}) {
  const count = vi.fn(opts.uploading ?? (async () => 0));
  const connectivity = { storage: 'ok', storageDetail: DETAIL, voice: 'mock', voiceDetail: null } as const;
  const c = {
    env: { STUDIO_AUTH: opts.auth ?? 'legacy', DASHBOARD_PASSWORD: opts.password, NODE_ENV: 'production', RAILWAY_GIT_COMMIT_SHA: 'abc1234', EPISODES_ENABLED: true },
    db: { $queryRaw: async () => (opts.database === 'down' ? Promise.reject(new Error('connection refused')) : [{ '?column?': 1 }]), publication: { count } },
    connectivity: { done: Promise.resolve(connectivity), current: () => connectivity },
    providers: createProviders(ALL_MOCK),
    runner: { running: true },
    realStages: ['RESEARCH', 'SCRIPT'],
  } as unknown as AppContainer;
  const app = Fastify() as unknown as FastifyInstance;
  open.push(app);
  // As studio-auth.ts does in legacy mode.
  if ((opts.auth ?? 'legacy') === 'legacy') registerBasicAuth(app, 'admin', opts.password);
  await healthRoutes(app, c);
  const get = (headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: '/api/health', headers });
  return { app, get, count };
}

const FULL = {
  status: 'ok',
  version: expect.any(String),
  commit: 'abc1234',
  environment: 'production',
  database: 'ok',
  worker: 'embedded',
  mockMode: true,
  realStages: ['RESEARCH', 'SCRIPT'],
  episodes: true,
  uploading: 0,
  storage: 'ok',
  storageDetail: DETAIL,
  voice: 'mock',
  voiceDetail: null,
};

describe('/api/health under the shared password', () => {
  it('tells a request without credentials only that the app is ready, with 200', async () => {
    const { get } = await start({ password: PASSWORD });
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    for (const word of ['abc1234', 'mock', 'production', 'healthchecks', 'RESEARCH', 'embedded']) expect(res.body).not.toContain(word);
  });

  it('gives the full report, as before, to a request with the password', async () => {
    const { get } = await start({ password: PASSWORD });
    const res = await get(RIGHT);
    expect(res.statusCode).toBe(200);
    const body = res.json<HealthView>();
    expect(body).toMatchObject(FULL);
    expect(body.providers).toHaveLength(9);
    expect(body.providers.every((p) => p.mock)).toBe(true);
    expect(Object.keys(body).sort()).toEqual(['commit', 'database', 'environment', 'episodes', 'mockMode', 'providers', 'realStages', 'status', 'storage', 'storageDetail', 'uploading', 'version', 'voice', 'voiceDetail', 'worker']);
  });

  it('a wrong password gets the short answer, not a refusal: the path stays open for the check', async () => {
    const { get } = await start({ password: PASSWORD });
    const res = await get(WRONG);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('keeps the failing status code so a failing check still fails the deploy, with and without the password', async () => {
    const { get } = await start({ password: PASSWORD, database: 'down' });
    const anonymous = await get();
    expect(anonymous.statusCode).toBe(503);
    expect(anonymous.json()).toEqual({ status: 'degraded' });
    const owner = await get(RIGHT);
    expect(owner.statusCode).toBe(503);
    // The body the dashboard keeps on a 503 (it looks for `database`).
    expect(owner.json()).toMatchObject({ ...FULL, status: 'degraded', database: 'error', uploading: null });
  });

  it('the studio page\'s own request (same-origin) is challenged, then gets the full report with the password', async () => {
    const { get } = await start({ password: PASSWORD });
    const page = { 'sec-fetch-site': 'same-origin' };
    const asked = await get(page);
    expect(asked.statusCode).toBe(401);
    expect(asked.headers['www-authenticate']).toMatch(/^Basic realm=/);
    const res = await get({ ...page, ...RIGHT });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject(FULL);
  });

  it('with no password configured (development) the whole app is open, and so is the full report', async () => {
    const { get } = await start();
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject(FULL);
    expect((await get({ 'sec-fetch-site': 'same-origin' })).json()).toMatchObject(FULL);
  });

  it('accounts mode is as it was: no member, the short answer (a password header means nothing there)', async () => {
    const { get } = await start({ auth: 'accounts', password: PASSWORD });
    expect((await get()).json()).toEqual({ status: 'ok' });
    expect((await get(RIGHT)).json()).toEqual({ status: 'ok' });
  });
});

describe('the videos on their way to YouTube, for whoever deploys (KI-990)', () => {
  it('says to the signed-in owner how many there are, and to nobody else', async () => {
    const { get, count } = await start({ password: PASSWORD, uploading: async () => 1 });
    expect((await get(RIGHT)).json<HealthView>().uploading).toBe(1);
    expect(count.mock.calls).toEqual([[{ where: { status: 'UPLOADING' } }]]);
    for (const other of [await get(), await get(WRONG)]) expect(other.json()).toEqual({ status: 'ok' });
    // The platform's check, which asks every few seconds, does not even count them.
    expect(count).toHaveBeenCalledTimes(1);
  });

  it('says null, never 0, when they cannot be counted, and the check answers as it did', async () => {
    const failing = await start({ password: PASSWORD, uploading: () => Promise.reject(new Error('Connection terminated (test)')) });
    const res = await failing.get(RIGHT);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ...FULL, uploading: null });
    // With the database down they are not asked for at all.
    const down = await start({ password: PASSWORD, database: 'down', uploading: async () => 1 });
    expect((await down.get(RIGHT)).json()).toMatchObject({ status: 'degraded', uploading: null });
    expect(down.count).not.toHaveBeenCalled();
  });

  it('gives up on a count that never comes, after three seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { get } = await start({ password: PASSWORD, uploading: () => new Promise(() => {}) });
      const asked = get(RIGHT);
      await vi.advanceTimersByTimeAsync(3_000);
      const res = await asked;
      expect(res.statusCode).toBe(200);
      expect(res.json<HealthView>().uploading).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('closing the app under an upload (KI-990)', () => {
  it('tells the uploader before anything else, and waits for its upload to end before the database is let go', async () => {
    const env = parseEnv({ DATABASE_URL: 'postgresql://u:p@localhost:5432/unused', LOG_LEVEL: 'silent' });
    const c = createContainer(env, pino({ level: 'silent' }), { db: { $queryRaw: async () => [{ ok: 1 }] } as unknown as Database });
    const seen: string[] = [];
    vi.spyOn(c.publisher, 'stop').mockImplementation(() => void seen.push('the uploader is told'));
    vi.spyOn(c.runner, 'stop').mockImplementation(async () => void seen.push('the jobs are stopped'));
    let end!: () => void;
    vi.spyOn(c.publisher, 'settled').mockImplementation(() => new Promise<void>((resolve) => (end = resolve)));
    let closed = false;
    const closing = c.close().then(() => void (closed = true));
    await vi.waitFor(() => expect(end).toBeTypeOf('function'));
    expect(seen).toEqual(['the uploader is told', 'the jobs are stopped']);
    expect(closed).toBe(false);
    end();
    await closing;
  });
});
