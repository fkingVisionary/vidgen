import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HealthView } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ProviderError } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { buildApp, securityHeaders } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The complete app as deployed (one shared password, STUDIO_AUTH=legacy), built over a database that only answers
 * the health query: what the owner's browser, the platform's health check and a stranger each get. No network.
 */

const PASSWORD = 'a-long-enough-secret';
const RIGHT = { authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}` };
const WRONG = { authorization: `Basic ${Buffer.from('admin:not-the-password').toString('base64')}` };

// A dashboard build: the page and one fingerprinted script.
const web = mkdtempSync(join(tmpdir(), 'docengine-web-'));
mkdirSync(join(web, 'assets'));
writeFileSync(join(web, 'index.html'), '<!doctype html><title>Studio</title><script type="module" src="/assets/index-abc123.js"></script>');
writeFileSync(join(web, 'assets', 'index-abc123.js'), 'console.log("studio")');
afterAll(() => rmSync(web, { recursive: true, force: true }));

let open: { app: FastifyInstance; c: AppContainer }[] = [];
afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

async function start(extraEnv: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: 'postgresql://u:p@localhost:5432/unused', LOG_LEVEL: 'silent', WEB_DIST_DIR: web, ...extraEnv });
  const db = { $queryRaw: async () => [{ ok: 1 }] } as unknown as Database;
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  const app = await buildApp(c);
  open.push({ app, c });
  return app;
}

const deployed = () => start({ NODE_ENV: 'production', DASHBOARD_PASSWORD: PASSWORD });

describe('KI-921: strict-transport-security', () => {
  it('is added to the security headers in production only', () => {
    expect(securityHeaders('production')).toMatchObject({ 'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    for (const env of ['development', 'test']) {
      expect(securityHeaders(env)).not.toHaveProperty('strict-transport-security');
      expect(securityHeaders(env)).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
    }
    // The other headers are the same everywhere.
    const { 'strict-transport-security': _hsts, ...rest } = securityHeaders('production');
    expect(rest).toEqual(securityHeaders('development'));
  });

  it('goes out on every answer in production: the page, the API, a refusal and a not-found', async () => {
    const app = await deployed();
    for (const [url, headers, status] of [
      ['/', RIGHT, 200],
      ['/assets/index-abc123.js', RIGHT, 200],
      ['/api/health', {}, 200],
      ['/api/health', RIGHT, 200],
      ['/api/studio/session', RIGHT, 200],
      ['/api/studio/session', {}, 401],
      ['/api/no-such-route', RIGHT, 404],
    ] as const) {
      const res = await app.inject({ method: 'GET', url, headers });
      expect(res.statusCode, url).toBe(status);
      expect(res.headers['strict-transport-security'], url).toBe('max-age=31536000');
      expect(res.headers['x-content-type-options'], url).toBe('nosniff');
    }
  });

  it('does not go out in development or in the tests', async () => {
    for (const NODE_ENV of ['development', 'test']) {
      const app = await start({ NODE_ENV, DASHBOARD_PASSWORD: PASSWORD });
      for (const [url, headers] of [['/', RIGHT], ['/api/health', {}], ['/api/studio/session', {}]] as const) {
        const res = await app.inject({ method: 'GET', url, headers });
        expect(res.headers['strict-transport-security'], `${NODE_ENV} ${url}`).toBeUndefined();
        expect(res.headers['x-content-type-options'], `${NODE_ENV} ${url}`).toBe('nosniff');
      }
    }
  });
});

describe('the deployed app under the shared password', () => {
  it('serves the owner the dashboard, its script and the API with the password, and asks anyone else for it', async () => {
    const app = await deployed();
    for (const url of ['/', '/assets/index-abc123.js', '/episodes/some-id', '/api/studio/session']) {
      const none = await app.inject({ method: 'GET', url });
      expect(none.statusCode, url).toBe(401);
      expect(none.headers['www-authenticate'], url).toBe('Basic realm="Documentary Engine", charset="UTF-8"');
      expect((await app.inject({ method: 'GET', url, headers: WRONG })).statusCode, url).toBe(401);
      expect((await app.inject({ method: 'GET', url, headers: RIGHT })).statusCode, url).toBe(200);
    }
    expect((await app.inject({ method: 'GET', url: '/episodes/some-id', headers: RIGHT })).body).toContain('<title>Studio</title>');
    expect((await app.inject({ method: 'GET', url: '/api/studio/session', headers: RIGHT })).json()).toMatchObject({ mode: 'legacy', user: null });
  });

  it('KI-920: the health check without credentials is told only that the app is ready; the owner gets the full report', async () => {
    const app = await deployed();
    const check = await app.inject({ method: 'GET', url: '/api/health' });
    expect(check.statusCode).toBe(200);
    expect(check.json()).toEqual({ status: 'ok' });
    const owner = await app.inject({ method: 'GET', url: '/api/health', headers: RIGHT });
    expect(owner.statusCode).toBe(200);
    const body = owner.json<HealthView>();
    expect(body).toMatchObject({ status: 'ok', database: 'ok', environment: 'production', mockMode: true, worker: 'disabled', realStages: [], episodes: false, storage: 'mock', voice: 'mock' });
    expect(body.providers).toHaveLength(9);
    // The dashboard's own request, from a browser that has not sent the password to this path yet: asked, then full.
    const page = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: page })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: { ...page, ...RIGHT } })).json<HealthView>().providers).toHaveLength(9);
  });

  it('KI-917 as shipped (on): the owner\'s write needs the page\'s header, and a stranger\'s gets no further than the password', async () => {
    const app = await deployed();
    const bare = await app.inject({ method: 'POST', url: '/api/projects', headers: RIGHT, payload: { title: '' } });
    expect(bare.statusCode).toBe(403);
    expect(bare.json()).toEqual({ error: 'FORBIDDEN', message: 'This request did not come from the studio page. Reload the page and try again.' });
    // With the header: the route's own answer to an empty title, not this check's 403.
    const withHeader = await app.inject({ method: 'POST', url: '/api/projects', headers: { ...RIGHT, 'x-studio-action': '1' }, payload: { title: '' } });
    expect(withHeader.statusCode).toBe(400);
    expect(withHeader.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    expect((await app.inject({ method: 'POST', url: '/api/projects', headers: { ...RIGHT, 'x-studio-action': '1', 'sec-fetch-site': 'cross-site' }, payload: { title: '' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/projects', payload: { title: '' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/projects', headers: { ...WRONG, 'x-studio-action': '1' }, payload: { title: '' } })).statusCode).toBe(401);
  });

  it('KI-918: after 20 wrong passwords an address is refused unheard, the right password too; a browser that signed in before still gets in', async () => {
    const app = await deployed();
    const from = { remoteAddress: '203.0.113.7' };
    const signedIn = await app.inject({ method: 'GET', url: '/', headers: RIGHT, ...from });
    expect(signedIn.statusCode).toBe(200);
    const cookie = String(signedIn.headers['set-cookie']).split(';')[0]!;
    expect(cookie).toMatch(/^studio_known=/);
    for (let i = 1; i <= 20; i++) expect((await app.inject({ method: 'GET', url: '/', headers: WRONG, ...from })).json().error, `attempt ${i}`).toBe('UNAUTHORIZED');
    const refused = await app.inject({ method: 'GET', url: '/', headers: WRONG, ...from });
    // A challenge, never a 429: a browser would take that for "accepted" and keep the wrong password.
    expect(refused.statusCode).toBe(401);
    expect(refused.headers['www-authenticate']).toMatch(/^Basic /);
    expect(refused.json()).toEqual({ error: 'RATE_LIMITED', message: 'Too many wrong passwords from this network. Wait 5 minutes, then try again.' });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(300);
    expect((await app.inject({ method: 'GET', url: '/', headers: RIGHT, ...from })).json().error).toBe('RATE_LIMITED');
    // The health check is answered whatever that address did, and the owner's own browser is let in.
    expect((await app.inject({ method: 'GET', url: '/api/health', ...from })).json()).toEqual({ status: 'ok' });
    expect((await app.inject({ method: 'GET', url: '/', ...from })).json().error).toBe('UNAUTHORIZED');
    expect((await app.inject({ method: 'GET', url: '/', headers: { ...RIGHT, cookie }, ...from })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/', headers: RIGHT, remoteAddress: '198.51.100.20' })).statusCode).toBe(200);
  });

  it('KI-970: a service that is down for the moment is named, with what to do; any other failure is not', async () => {
    let failure: Error = new Error('unset');
    // A database whose every table answers with the failure in hand.
    const table = new Proxy({}, { get: () => () => Promise.reject(failure) });
    const db = new Proxy({}, { get: (_, name) => (name === '$queryRaw' ? async () => [{ ok: 1 }] : table) });
    const env = parseEnv({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/unused', LOG_LEVEL: 'silent', WEB_DIST_DIR: web,
    });
    const c = createContainer(env, pino({ level: 'silent' }), { db: db as unknown as Database });
    // The storage as it is in use (never called here): its name tells what is down.
    c.providers = { ...c.providers, storage: { info: { kind: 'STORAGE', name: 's3', mock: false } } as never };
    const app = await buildApp(c);
    open.push({ app, c });
    const said = async (err: Error) => {
      failure = err;
      const res = await app.inject({ method: 'GET', url: '/api/projects/some-story/animation/estimate' });
      return { status: res.statusCode, ...res.json<{ error: string; message: string }>() };
    };
    expect(await said(new ProviderError('s3', 'HEAD secret/key.json: HTTP 503', true, { status: 503 }))).toEqual({
      status: 503, error: 'SERVICE_DOWN',
      message: 'The file storage is having trouble (HTTP 503). Try again in a minute.',
    });
    expect(await said(new Error('Connection terminated unexpectedly'))).toEqual({
      status: 503, error: 'SERVICE_DOWN', message: 'The database did not answer. Try again in a minute.',
    });
    const refused = new ProviderError('s3', 'HEAD a: HTTP 403', false, { status: 403 });
    for (const err of [refused, new Error('a fault of our own')]) {
      expect(await said(err)).toMatchObject({ status: 500, error: 'INTERNAL_ERROR', message: 'Internal server error' });
    }
  });

  it('with no password configured (development) everything is open, the full health report included', async () => {
    const app = await start({ NODE_ENV: 'development' });
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json<HealthView>().providers).toHaveLength(9);
    expect((await app.inject({ method: 'POST', url: '/api/projects', payload: { title: '' } })).statusCode).toBe(400);
  });
});
