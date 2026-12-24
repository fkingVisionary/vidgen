import { connect } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAILURE_LIMIT, REQUIRE_STUDIO_ACTION, TOTAL_FAILURE_LIMIT, clientAddress, failedSignIns, hasDashboardCredentials, registerBasicAuth, type BasicAuthOptions } from './auth.ts';

/**
 * The dashboard's shared password (STUDIO_AUTH=legacy) on a bare Fastify app: what is let in matters as much as what
 * is refused, so every refusal below has the allowed request next to it. No database, no network.
 */

const USER = 'admin';
const PASSWORD = 'a-long-enough-secret';
const basic = (password: string, user = USER) => ({ authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` });
const RIGHT = basic(PASSWORD);
const WRONG = basic('not-the-password');
const WRITES = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

let open: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of open) await app.close();
  open = [];
  vi.unstubAllEnvs();
});

/** The auth hook, the public health path and one protected route per method; `reached` counts each handler's runs. */
function start(options: BasicAuthOptions = {}, password: string | null = PASSWORD) {
  const lines: Record<string, unknown>[] = [];
  const app = Fastify({ loggerInstance: pino({ level: 'info' }, { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) }) }) as unknown as FastifyInstance;
  open.push(app);
  const reached = { health: 0, episodes: 0 };
  // No server secret unless a test names one: whatever this machine's environment holds, a pass dies with its process.
  registerBasicAuth(app, USER, password ?? undefined, { passKey: null, ...options });
  app.get('/api/health', async (req) => {
    reached.health++;
    return { route: 'health', credentials: hasDashboardCredentials(req) };
  });
  app.get('/api/health/secret', async () => {
    reached.episodes++;
    return { route: 'under the public path' };
  });
  app.route({
    method: ['GET', ...WRITES],
    url: '/api/episodes',
    handler: async (req) => {
      reached.episodes++;
      return { route: 'episodes', method: req.method, actor: (req as { actor?: string }).actor ?? null };
    },
  });
  return { app, reached, lines };
}

describe('the shared password', () => {
  it('lets the right password in and refuses a missing or wrong one with a challenge', async () => {
    const { app, reached } = start({ now: () => 0 });
    const none = await app.inject({ method: 'GET', url: '/api/episodes' });
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toBe('Basic realm="Documentary Engine", charset="UTF-8"');
    expect(none.json()).toEqual({ error: 'UNAUTHORIZED', message: 'Authentication required' });
    for (const headers of [WRONG, basic(PASSWORD, 'someone-else'), basic(''), { authorization: 'Basic' }, { authorization: 'Basic !!!' }, { authorization: `Bearer ${PASSWORD}` }]) {
      const res = await app.inject({ method: 'GET', url: '/api/episodes', headers });
      expect(res.statusCode, JSON.stringify(headers)).toBe(401);
      expect(res.headers['www-authenticate'], JSON.stringify(headers)).toMatch(/^Basic /);
    }
    expect(reached.episodes).toBe(0);
    const ok = await app.inject({ method: 'GET', url: '/api/episodes', headers: RIGHT });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ route: 'episodes', method: 'GET', actor: USER });
  });

  it('with no password configured registers nothing: every request passes (development)', async () => {
    const { app } = start({ requireStudioAction: true }, null);
    expect((await app.inject({ method: 'GET', url: '/api/episodes' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/episodes' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ route: 'health', credentials: false });
  });
});

describe('KI-917: writes must come from the studio page (when switched on)', () => {
  const on = { requireStudioAction: true };

  it('refuses a write without the header, though the password is right', async () => {
    const { app, reached } = start(on);
    for (const method of WRITES) {
      const res = await app.inject({ method, url: '/api/episodes', headers: RIGHT });
      expect(res.statusCode, method).toBe(403);
      expect(res.json(), method).toEqual({ error: 'FORBIDDEN', message: 'This request did not come from the studio page. Reload the page and try again.' });
    }
    // The header must be exactly what the page sends.
    for (const value of ['0', 'true', '', '1 ']) {
      expect((await app.inject({ method: 'POST', url: '/api/episodes', headers: { ...RIGHT, 'x-studio-action': value } })).statusCode, JSON.stringify(value)).toBe(403);
    }
    expect(reached.episodes).toBe(0);
  });

  it('lets a write with the header reach its handler, with or without a body, whatever the browser says but cross-site', async () => {
    const { app, reached } = start(on);
    const headers = { ...RIGHT, 'x-studio-action': '1' };
    for (const method of WRITES) {
      const res = await app.inject({ method, url: '/api/episodes', headers });
      expect(res.statusCode, method).toBe(200);
      expect(res.json(), method).toEqual({ route: 'episodes', method, actor: USER });
    }
    expect((await app.inject({ method: 'POST', url: '/api/episodes', headers, payload: { title: 'A film' } })).statusCode).toBe(200);
    // What browsers send from the page itself, from a bookmark or the address bar, and browsers that send nothing.
    for (const site of ['same-origin', 'same-site', 'none']) {
      expect((await app.inject({ method: 'POST', url: '/api/episodes', headers: { ...headers, 'sec-fetch-site': site } })).statusCode, site).toBe(200);
    }
    expect(reached.episodes).toBe(WRITES.length + 4);
  });

  it('refuses a write the browser marks cross-site even with the header', async () => {
    const { app, reached } = start(on);
    const res = await app.inject({ method: 'POST', url: '/api/episodes', headers: { ...RIGHT, 'x-studio-action': '1', 'sec-fetch-site': 'cross-site' } });
    expect(res.statusCode).toBe(403);
    expect(res.json().message).toMatch(/did not come from the studio page/);
    expect(reached.episodes).toBe(0);
  });

  it('leaves reads alone: GET, HEAD and OPTIONS need no header, cross-site or not', async () => {
    const { app } = start(on);
    expect((await app.inject({ method: 'GET', url: '/api/episodes', headers: RIGHT })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/episodes', headers: { ...RIGHT, 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'HEAD', url: '/api/episodes', headers: RIGHT })).statusCode).toBe(200);
    // No route answers OPTIONS: the app's own 404, not this check's 403.
    expect((await app.inject({ method: 'OPTIONS', url: '/api/episodes', headers: RIGHT })).statusCode).toBe(404);
  });

  it('leaves the public path alone', async () => {
    const { app } = start(on);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ route: 'health', credentials: false });
    expect((await app.inject({ method: 'HEAD', url: '/api/health' })).statusCode).toBe(200);
    // Nothing answers a POST there: the app's own 404, with or without the password, never this check's 403.
    expect((await app.inject({ method: 'POST', url: '/api/health' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/health', headers: RIGHT })).statusCode).toBe(404);
  });

  it('still asks for the password first: a wrong or missing one is 401, header or not', async () => {
    const { app, reached } = start(on);
    for (const headers of [{}, WRONG, { 'x-studio-action': '1' }, { ...WRONG, 'x-studio-action': '1' }]) {
      const res = await app.inject({ method: 'POST', url: '/api/episodes', headers });
      expect(res.statusCode, JSON.stringify(headers)).toBe(401);
      expect(res.headers['www-authenticate'], JSON.stringify(headers)).toMatch(/^Basic /);
    }
    expect(reached.episodes).toBe(0);
  });
});

describe('KI-917: as shipped the check is on', () => {
  it('is on: every write of the page sends the header, its music upload included', () => {
    expect(REQUIRE_STUDIO_ACTION).toBe(true);
  });

  it('by default a write needs the header, and a read does not', async () => {
    const { app, reached } = start();
    for (const method of WRITES) {
      expect((await app.inject({ method, url: '/api/episodes', headers: RIGHT })).statusCode, method).toBe(403);
      expect((await app.inject({ method, url: '/api/episodes', headers: { ...RIGHT, 'x-studio-action': '1' } })).statusCode, method).toBe(200);
    }
    expect((await app.inject({ method: 'POST', url: '/api/episodes', headers: { ...RIGHT, 'x-studio-action': '1', 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/episodes', headers: RIGHT })).statusCode).toBe(200);
    expect(reached.episodes).toBe(WRITES.length + 1);
    expect((await app.inject({ method: 'POST', url: '/api/episodes' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/episodes', headers: WRONG })).statusCode).toBe(401);
  });

  it('an explicit false switches it off: a write with the right password reaches its handler without the header, cross-site or not', async () => {
    const { app, reached } = start({ requireStudioAction: false });
    for (const method of WRITES) {
      expect((await app.inject({ method, url: '/api/episodes', headers: RIGHT })).statusCode, method).toBe(200);
    }
    expect((await app.inject({ method: 'POST', url: '/api/episodes', headers: { ...RIGHT, 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(200);
    expect(reached.episodes).toBe(WRITES.length + 1);
  });
});

describe('KI-918: wrong passwords are limited per address, and a refused guess is not compared at all', () => {
  const clock = (at = 1_000_000) => ({ now: () => at, advance: (ms: number) => void (at += ms) });
  const tryWith = (app: FastifyInstance, headers: Record<string, string>, remoteAddress = '203.0.113.7') => app.inject({ method: 'GET', url: '/api/episodes', headers, remoteAddress });
  /** The known-browser pass a sign-in handed out, as the browser sends it back. */
  const passOf = (res: { headers: Record<string, unknown> }): string => String(res.headers['set-cookie']).split(';')[0]!;

  it('20 wrong ones are each challenged; from the next on the address is refused unheard, with a challenge and Retry-After, for the rest of the window', async () => {
    const time = clock();
    const { app, reached } = start({ now: time.now });
    for (let i = 1; i <= 20; i++) {
      const res = await tryWith(app, WRONG);
      expect(res.statusCode, `attempt ${i}`).toBe(401);
      expect(res.headers['www-authenticate'], `attempt ${i}`).toMatch(/^Basic /);
      expect(res.headers['retry-after'], `attempt ${i}`).toBeUndefined();
      expect(res.json().error, `attempt ${i}`).toBe('UNAUTHORIZED');
      time.advance(1_000);
    }
    const refused = await tryWith(app, WRONG);
    // A 401 with the challenge, never a 429: a browser takes any other answer for "accepted" and keeps a mistyped password.
    expect(refused.statusCode).toBe(401);
    expect(refused.headers['www-authenticate']).toBe('Basic realm="Documentary Engine", charset="UTF-8"');
    // The window opened at the first wrong one, 20 seconds ago.
    expect(refused.headers['retry-after']).toBe('280');
    expect(refused.json()).toEqual({ error: 'RATE_LIMITED', message: 'Too many wrong passwords from this network. Wait 5 minutes, then try again.' });
    time.advance(200_000);
    const later = await tryWith(app, basic('another-guess'));
    expect(later.statusCode).toBe(401);
    expect(later.headers['retry-after']).toBe('80');
    expect(later.json().message).toBe('Too many wrong passwords from this network. Wait 2 minutes, then try again.');
    expect(reached.episodes).toBe(0);
    // Refused guesses do not stretch the window: it ends five minutes after it opened, and counting starts again.
    time.advance(80_000);
    const fresh = await tryWith(app, WRONG);
    expect(fresh.json().error).toBe('UNAUTHORIZED');
    expect(fresh.headers['retry-after']).toBeUndefined();
  });

  it('a refused address is not compared: the right password does not get in either, until the window ends', async () => {
    const time = clock();
    const { app, reached } = start({ now: time.now });
    for (let i = 0; i < 20; i++) await tryWith(app, WRONG);
    // Were it still compared, 5,000 guesses a second would each be answered: the limit would limit nothing.
    const right = await tryWith(app, RIGHT);
    expect(right.statusCode).toBe(401);
    expect(right.json().error).toBe('RATE_LIMITED');
    expect(right.headers['set-cookie']).toBeUndefined();
    expect(reached.episodes).toBe(0);
    time.advance(5 * 60_000);
    expect((await tryWith(app, RIGHT)).statusCode).toBe(200);
  });

  it('the right password before the limit clears the count of its address', async () => {
    const time = clock();
    const { app } = start({ now: time.now });
    for (let i = 0; i < 19; i++) await tryWith(app, WRONG);
    expect((await tryWith(app, RIGHT)).statusCode).toBe(200);
    // Cleared: 20 more wrong ones are heard before the address is refused.
    for (let i = 1; i <= 20; i++) expect((await tryWith(app, WRONG)).json().error, `attempt ${i} after the right password`).toBe('UNAUTHORIZED');
    expect((await tryWith(app, WRONG)).json().error).toBe('RATE_LIMITED');
  });

  it('a browser that signed in before is always heard: wrong guesses from its own network never keep the owner out', async () => {
    const time = clock();
    const { app, reached } = start({ now: time.now });
    const signedIn = await tryWith(app, RIGHT);
    expect(signedIn.statusCode).toBe(200);
    expect(String(signedIn.headers['set-cookie'])).toMatch(/^studio_known=\d+\.[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
    const cookie = passOf(signedIn);
    // Someone on the same network (or the owner's own typos) uses up the address.
    for (let i = 0; i < 25; i++) await tryWith(app, WRONG);
    expect((await tryWith(app, RIGHT)).json().error).toBe('RATE_LIMITED');
    // The owner's browser, pass in hand: heard, in, and no new pass is handed out while this one holds.
    const owner = await tryWith(app, { ...RIGHT, cookie: `theme=dark; ${cookie}; other=1` });
    expect(owner.statusCode).toBe(200);
    expect(owner.headers['set-cookie']).toBeUndefined();
    expect((await app.inject({ method: 'POST', url: '/api/episodes', headers: { ...RIGHT, cookie, 'x-studio-action': '1' }, remoteAddress: '203.0.113.7' })).statusCode).toBe(200);
    expect(reached.episodes).toBe(3);
    // The pass lets nobody in by itself, and a wrong password with it is a plain challenge (so the browser asks again).
    expect((await tryWith(app, { cookie })).statusCode).toBe(401);
    const typo = await tryWith(app, { ...WRONG, cookie });
    expect(typo.statusCode).toBe(401);
    expect(typo.json().error).toBe('UNAUTHORIZED');
    expect(typo.headers['www-authenticate']).toMatch(/^Basic /);
  });

  it('a pass that is forged, altered, expired or from another process is no pass', async () => {
    const time = clock();
    const { app } = start({ now: time.now });
    const cookie = passOf(await tryWith(app, RIGHT));
    const [expires, signature] = cookie.slice('studio_known='.length).split('.') as [string, string];
    for (let i = 0; i < 20; i++) await tryWith(app, WRONG, '198.51.100.9');
    const from = (c: string) => tryWith(app, { ...RIGHT, cookie: c }, '198.51.100.9');
    expect((await from(cookie)).statusCode).toBe(200);
    for (let i = 0; i < 20; i++) await tryWith(app, WRONG, '198.51.100.9');
    const forged = [
      `studio_known=${Number(expires) + 1}.${signature}`,
      `studio_known=${expires}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`,
      `studio_known=${expires}.`,
      `studio_known=${expires}`,
      'studio_known=1',
      `not_studio_known=${expires}.${signature}`,
    ];
    for (const c of forged) expect((await from(c)).json().error, c).toBe('RATE_LIMITED');
    // Another process (a restart) of a server that keeps no secret signs with another one.
    const other = start({ now: time.now });
    for (let i = 0; i < 20; i++) await tryWith(other.app, WRONG, '198.51.100.9');
    expect((await tryWith(other.app, { ...RIGHT, cookie }, '198.51.100.9')).json().error).toBe('RATE_LIMITED');
    // Thirty days on, the pass has run out (the address's window ended long ago, so it is used up afresh).
    time.advance(30 * 24 * 3600 * 1000);
    for (let i = 0; i < 20; i++) await tryWith(app, WRONG, '198.51.100.9');
    expect((await from(cookie)).json().error).toBe('RATE_LIMITED');
  });

  it('a server that keeps a secret signs the pass from it: the pass outlives a restart, and a guesser who fills the total straight after one does not keep the owner out', async () => {
    const time = clock();
    const before = start({ now: time.now, passKey: 'a secret the server keeps' });
    const cookie = passOf(await tryWith(before.app, RIGHT, '192.0.2.1'));
    // The restart: a new process, the same server secret, and a guesser at a new address for every guess.
    const after = start({ now: time.now, passKey: 'a secret the server keeps' });
    for (let i = 0; i < TOTAL_FAILURE_LIMIT; i++) await tryWith(after.app, WRONG, `198.18.${Math.floor(i / 250)}.${i % 250}`);
    expect((await tryWith(after.app, RIGHT, '192.0.2.1')).json().error).toBe('RATE_LIMITED');
    expect((await tryWith(after.app, { ...RIGHT, cookie }, '192.0.2.1')).statusCode).toBe(200);
    // The pass still grants nothing by itself: a wrong password with it is a wrong password.
    time.advance(5 * 60_000);
    expect((await tryWith(after.app, { ...WRONG, cookie }, '192.0.2.1')).json().error).toBe('UNAUTHORIZED');
    // Another server secret, another password or another user name: the pass is none.
    const filled = async (app: FastifyInstance) => {
      for (let i = 0; i < 20; i++) await tryWith(app, WRONG, '192.0.2.1');
    };
    const otherSecret = start({ now: time.now, passKey: 'another secret' });
    await filled(otherSecret.app);
    expect((await tryWith(otherSecret.app, { ...RIGHT, cookie }, '192.0.2.1')).json().error).toBe('RATE_LIMITED');
    const otherPassword = start({ now: time.now, passKey: 'a secret the server keeps' }, `${PASSWORD}-changed`);
    await filled(otherPassword.app);
    const changed = { authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}-changed`).toString('base64')}` };
    expect((await tryWith(otherPassword.app, { ...changed, cookie }, '192.0.2.1')).json().error).toBe('RATE_LIMITED');
    // No secret of the server's is in the cookie: its signature is not the secret, and is as long as any other.
    expect(cookie).not.toContain('a secret the server keeps');
    expect(cookie).toMatch(/^studio_known=\d+\.[A-Za-z0-9_-]{43}$/);
  });

  it("with no key named, the server's own secret is used: the token key where one is set, else the database's address", async () => {
    const time = clock();
    const restarted = async (cookie: string): Promise<string> => {
      const { app } = start({ now: time.now, passKey: undefined });
      for (let i = 0; i < 20; i++) await tryWith(app, WRONG, '192.0.2.1');
      return (await tryWith(app, { ...RIGHT, cookie }, '192.0.2.1')).statusCode === 200 ? 'kept' : 'void';
    };
    const signIn = async () => passOf(await tryWith(start({ now: time.now, passKey: undefined }).app, RIGHT, '192.0.2.1'));
    vi.stubEnv('TOKEN_ENCRYPTION_KEY', '');
    vi.stubEnv('DATABASE_URL', 'postgresql://studio:one-random-password@db.internal:5432/studio');
    const byDatabase = await signIn();
    expect(await restarted(byDatabase)).toBe('kept');
    expect(byDatabase).not.toContain('one-random-password');
    // The database's password changed: the pass is void, once.
    vi.stubEnv('DATABASE_URL', 'postgresql://studio:another-password@db.internal:5432/studio');
    expect(await restarted(byDatabase)).toBe('void');
    // A token key, where set, is the one used.
    vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'the-token-key');
    const byKey = await signIn();
    vi.stubEnv('DATABASE_URL', 'postgresql://studio:a-third-password@db.internal:5432/studio');
    expect(await restarted(byKey)).toBe('kept');
    // Neither: a secret of the process, as on a developer's machine.
    vi.stubEnv('TOKEN_ENCRYPTION_KEY', '');
    vi.stubEnv('DATABASE_URL', '');
    expect(await restarted(await signIn())).toBe('void');
  });

  it('the pass is marked Secure when the request came over https', async () => {
    const app = Fastify({ trustProxy: true }) as unknown as FastifyInstance;
    open.push(app);
    registerBasicAuth(app, USER, PASSWORD, { now: () => 0 });
    app.get('/api/episodes', async () => ({}));
    const https = await app.inject({ method: 'GET', url: '/api/episodes', headers: { ...RIGHT, 'x-forwarded-proto': 'https' } });
    expect(String(https.headers['set-cookie'])).toMatch(/; Secure$/);
    const http = await app.inject({ method: 'GET', url: '/api/episodes', headers: RIGHT });
    expect(String(http.headers['set-cookie'])).not.toMatch(/Secure/);
  });

  it('never counts a request without credentials (a browser asks once without them before every sign-in)', async () => {
    const time = clock();
    const { app } = start({ now: time.now });
    for (let i = 0; i < 19; i++) await tryWith(app, WRONG);
    for (let i = 0; i < 100; i++) {
      const res = await tryWith(app, {});
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toMatch(/^Basic /);
    }
    // Nor one that presents something other than a Basic user and password.
    for (const authorization of ['Bearer some-token', 'Basic', 'Digest username="admin"']) expect((await tryWith(app, { authorization })).json().error).toBe('UNAUTHORIZED');
    expect((await tryWith(app, WRONG)).json().error).toBe('UNAUTHORIZED'); // the 20th wrong one
    expect((await tryWith(app, WRONG)).json().error).toBe('RATE_LIMITED'); // the 21st
    // Refused for presented passwords only: the same address without credentials still gets the plain challenge.
    const fresh = await tryWith(app, {});
    expect(fresh.statusCode).toBe(401);
    expect(fresh.json().error).toBe('UNAUTHORIZED');
    expect(fresh.headers['www-authenticate']).toMatch(/^Basic /);
  });

  it('counts each address by itself', async () => {
    const time = clock();
    const { app } = start({ now: time.now });
    for (let i = 0; i < 21; i++) await tryWith(app, WRONG, '203.0.113.7');
    expect((await tryWith(app, WRONG, '203.0.113.7')).json().error).toBe('RATE_LIMITED');
    expect((await tryWith(app, WRONG, '198.51.100.20')).json().error).toBe('UNAUTHORIZED');
    expect((await tryWith(app, RIGHT, '198.51.100.20')).statusCode).toBe(200);
    // Another address signing in does not clear the first one's count.
    expect((await tryWith(app, WRONG, '203.0.113.7')).json().error).toBe('RATE_LIMITED');
  });

  it('the address is the one the platform saw, never one the client writes: X-Forwarded-For buys no fresh count', async () => {
    const time = clock();
    const { app } = start({ now: time.now });
    // No X-Real-IP (no edge in front): the socket's own address, whatever X-Forwarded-For claims.
    for (let i = 0; i < 20; i++) await tryWith(app, { ...WRONG, 'x-forwarded-for': `10.0.0.${i}` });
    expect((await tryWith(app, { ...WRONG, 'x-forwarded-for': '10.9.9.9' })).json().error).toBe('RATE_LIMITED');
    // Behind the edge: its X-Real-IP, whatever X-Forwarded-For claims and whichever proxy address the socket has.
    for (let i = 0; i < 20; i++) await tryWith(app, { ...WRONG, 'x-real-ip': '192.0.2.44', 'x-forwarded-for': `10.1.0.${i}, 192.0.2.44` }, `100.64.0.${i}`);
    expect((await tryWith(app, { ...WRONG, 'x-real-ip': '192.0.2.44', 'x-forwarded-for': '10.7.7.7, 192.0.2.44' }, '100.64.0.99')).json().error).toBe('RATE_LIMITED');
    expect((await tryWith(app, { ...WRONG, 'x-real-ip': '192.0.2.45' }, '100.64.0.99')).json().error).toBe('UNAUTHORIZED');
    expect(clientAddress({ headers: { 'x-real-ip': ' 192.0.2.44 ', 'x-forwarded-for': '1.1.1.1' }, ip: '1.1.1.1', socket: { remoteAddress: '100.64.0.2' } })).toBe('192.0.2.44');
    expect(clientAddress({ headers: { 'x-real-ip': ['192.0.2.50', '192.0.2.51'] }, ip: '1.1.1.1' })).toBe('192.0.2.50');
    expect(clientAddress({ headers: { 'x-forwarded-for': '1.1.1.1' }, ip: '1.1.1.1', socket: { remoteAddress: '100.64.0.2' } })).toBe('100.64.0.2');
    expect(clientAddress({ headers: {}, ip: '127.0.0.1' })).toBe('127.0.0.1');
  });

  it('all addresses together are limited too: past 300 wrong ones in a window, only browsers that signed in before are heard', async () => {
    const time = clock();
    const { app, lines } = start({ now: time.now });
    const cookie = passOf(await tryWith(app, RIGHT, '192.0.2.1'));
    // A guesser that is seen at a new address for every guess: never 20 from one of them.
    for (let i = 0; i < TOTAL_FAILURE_LIMIT; i++) expect((await tryWith(app, WRONG, `198.18.${Math.floor(i / 250)}.${i % 250}`)).json().error, `guess ${i + 1}`).toBe('UNAUTHORIZED');
    expect((await tryWith(app, WRONG, '198.19.0.1')).json().error).toBe('RATE_LIMITED');
    expect((await tryWith(app, RIGHT, '198.19.0.2')).json().error).toBe('RATE_LIMITED');
    expect((await tryWith(app, { ...RIGHT, cookie }, '192.0.2.1')).statusCode).toBe(200);
    expect(lines.filter((l) => l.level === 40).map((l) => l.msg)).toEqual([expect.stringMatching(/from all addresses together/)]);
    // A sign-in clears its own address only, never the count of all.
    expect((await tryWith(app, RIGHT, '198.19.0.3')).json().error).toBe('RATE_LIMITED');
    time.advance(5 * 60_000);
    expect((await tryWith(app, RIGHT, '198.19.0.2')).statusCode).toBe(200);
  });

  it('logs one warning per lockout, without what was tried', async () => {
    const time = clock();
    const { app, lines } = start({ now: time.now });
    const warnings = () => lines.filter((l) => l.level === 40);
    for (let i = 0; i < 19; i++) await tryWith(app, basic(`guess-number-${i}`));
    expect(warnings()).toEqual([]);
    for (let i = 19; i < 40; i++) await tryWith(app, basic(`guess-number-${i}`));
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatchObject({ address: '203.0.113.7', failures: 20, msg: expect.stringMatching(/too many wrong passwords from one address/) });
    // The next window's lockout is said once more.
    time.advance(5 * 60_000);
    for (let i = 0; i < 25; i++) await tryWith(app, basic(`guess-number-${i}`));
    expect(warnings()).toHaveLength(2);
    const text = JSON.stringify(lines);
    expect(text).not.toContain('guess-number');
    expect(text).not.toContain(Buffer.from(`${USER}:guess-number-0`).toString('base64'));
    expect(text).not.toContain(PASSWORD);
  });

  it('keeps at most the given number of addresses, dropping the oldest', () => {
    let at = 0;
    const failures = failedSignIns(() => at, 3);
    for (let i = 0; i < 5; i++) failures.record('a');
    failures.record('b');
    failures.record('c');
    expect(failures.tracked()).toBe(3);
    // A fourth address drops "a", the oldest: its count starts again.
    expect(failures.record('d')).toMatchObject({ count: 1 });
    expect(failures.tracked()).toBe(3);
    expect(failures.record('b')).toMatchObject({ count: 2 });
    // "a" returns and drops "b", now the oldest (its second wrong one did not make it newer).
    expect(failures.record('a')).toMatchObject({ count: 1 });
    expect(failures.tracked()).toBe(3);
    expect(failures.record('b')).toMatchObject({ count: 1 });
    // An address whose window ended comes back as the newest, so it is not the next one dropped: "c" lost its place
    // to "b" just now; after the window "d" returns, then two new addresses drop "a" and "b", and "d" still counts 2.
    at += 5 * 60_000;
    expect(failures.record('d')).toMatchObject({ count: 1 });
    failures.record('e');
    failures.record('f');
    expect(failures.tracked()).toBe(3);
    expect(failures.record('d')).toMatchObject({ count: 2 });
    for (let i = 0; i < 10_000; i++) failures.record(`address-${i}`);
    expect(failures.tracked()).toBe(3);
  });

  it('by default keeps 5,000 addresses, and an address of any length costs the same', () => {
    const failures = failedSignIns(() => 0);
    for (let i = 0; i < 5_200; i++) failures.record(`${'x'.repeat(4_000)}-${i}`);
    expect(failures.tracked()).toBe(5_000);
    failures.clear(`${'x'.repeat(4_000)}-5199`);
    expect(failures.tracked()).toBe(4_999);
  });

  it('refuses an address from its 20th wrong one until five minutes after its first, and says how long is left', () => {
    let at = 50_000;
    const failures = failedSignIns(() => at);
    expect(failures.refused('a')).toEqual({ refused: false, retryAfterSeconds: 0 });
    for (let i = 1; i <= FAILURE_LIMIT; i++) {
      expect(failures.refused('a').refused, `before wrong one ${i}`).toBe(false);
      expect(failures.record('a')).toMatchObject({ count: i, total: i });
    }
    expect(failures.refused('a')).toEqual({ refused: true, retryAfterSeconds: 300 });
    expect(failures.refused('b').refused).toBe(false);
    at += 299_000;
    expect(failures.refused('a')).toEqual({ refused: true, retryAfterSeconds: 1 });
    at += 1_000;
    expect(failures.refused('a')).toEqual({ refused: false, retryAfterSeconds: 0 });
    expect(failures.record('a')).toEqual({ count: 1, total: 1, retryAfterSeconds: 300 });
    failures.clear('a');
    expect(failures.tracked()).toBe(0);
    failures.clear('never-seen');
  });
});

describe('KI-920: the public path and credentials', () => {
  it('needs none, and says whether the dashboard\'s own were presented', async () => {
    const { app } = start();
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ route: 'health', credentials: false });
    expect((await app.inject({ method: 'GET', url: '/api/health?probe=1' })).json()).toEqual({ route: 'health', credentials: false });
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: RIGHT })).json()).toEqual({ route: 'health', credentials: true });
  });

  it('answers the platform\'s check whatever comes with it: wrong credentials are counted there, and the check is never refused', async () => {
    const { app } = start({ now: () => 0 });
    for (let i = 0; i < 30; i++) {
      const res = await app.inject({ method: 'GET', url: '/api/health', headers: WRONG });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ route: 'health', credentials: false });
    }
    // Counted: the same address is now refused elsewhere, so the public path is no way round the limit.
    expect((await app.inject({ method: 'GET', url: '/api/episodes', headers: WRONG })).json().error).toBe('RATE_LIMITED');
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    // Nor a way to keep guessing: while refused the password is not compared there either, so the right one gets
    // the short answer meant for strangers.
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: RIGHT })).json()).toEqual({ route: 'health', credentials: false });
  });

  it('challenges the studio page\'s own request (same-origin) so the browser sends the password it holds', async () => {
    const { app, reached } = start();
    const page = { 'sec-fetch-site': 'same-origin' };
    const asked = await app.inject({ method: 'GET', url: '/api/health', headers: page });
    expect(asked.statusCode).toBe(401);
    expect(asked.headers['www-authenticate']).toBe('Basic realm="Documentary Engine", charset="UTF-8"');
    expect(reached.health).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: { ...page, ...WRONG } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: { ...page, ...RIGHT } })).json()).toEqual({ route: 'health', credentials: true });
    // Anything else a browser may say stays open, as a check that says nothing does.
    for (const site of ['none', 'cross-site', 'same-site']) {
      expect((await app.inject({ method: 'GET', url: '/api/health', headers: { 'sec-fetch-site': site } })).json(), site).toEqual({ route: 'health', credentials: false });
    }
  });
});

/** One request as written, over a real socket: `inject` tidies the path before the app sees it, a socket does not. */
async function raw(port: number, target: string, extra: string[] = []): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write([`GET ${target} HTTP/1.1`, 'Host: studio.test', 'Connection: close', ...extra, '', ''].join('\r\n')));
    socket.on('data', (chunk: string) => void (data += chunk));
    socket.on('error', reject);
    socket.on('close', () => resolve({ status: Number(data.split(' ')[1]), body: data.slice(data.indexOf('\r\n\r\n') + 4) }));
  });
}

describe('KI-923: only the exact public path skips the password', () => {
  it('a path that merely starts with, contains or decodes to the public one is asked for the password', async () => {
    const { app, reached } = start();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as { port: number };

    for (const target of ['/api/health', '/api/health?x=1', '/api/health?/../episodes', '/api/health?x=/api/episodes']) {
      const res = await raw(port, target);
      expect(res.status, target).toBe(200);
      expect(JSON.parse(res.body), target).toEqual({ route: 'health', credentials: false });
    }
    expect(reached).toEqual({ health: 4, episodes: 0 });

    const attempts = [
      '/api/health/../episodes',
      '/api/health/..%2fepisodes',
      '/api/health%2f..%2fepisodes',
      '/api/health%2f..',
      '/api/health%2F../episodes',
      '/api/health/%2e%2e/episodes',
      '/api/health/./../episodes',
      '/api/health/',
      '/api/health//',
      '/api/health/secret',
      '/api/healthz',
      '/api/health.json',
      '/api/health;x=1',
      '/api/health%3Fx',
      '/api/health%00',
      '/api/health#/../episodes',
      '/api/health#',
      '//api/health',
      '/./api/health',
      '/api//health',
      '/API/HEALTH',
      '/api/Health',
      '/api/episodes?/api/health',
      '/api/episodes#/api/health',
      '/api/episodes/../health',
      'http://studio.test/api/health',
      '/api/health\\..\\episodes',
    ];
    for (const target of attempts) {
      const res = await raw(port, target);
      expect(res.status, target).toBe(401);
    }
    expect(reached).toEqual({ health: 4, episodes: 0 });

    // The same paths with the password are whatever the router makes of them: the hook only ever asks, never routes.
    const authorised = [`Authorization: ${RIGHT.authorization}`];
    expect(JSON.parse((await raw(port, '/api/health/secret', authorised)).body)).toEqual({ route: 'under the public path' });
    expect(JSON.parse((await raw(port, '/api/episodes', authorised)).body)).toMatchObject({ route: 'episodes' });
    expect((await raw(port, '/api/health/../episodes', authorised)).status).not.toBe(401);
  });

  it('as `inject` delivers them (dot segments already resolved), the same holds', async () => {
    const { app, reached } = start();
    for (const url of ['/api/health/../episodes', '/api/health%2f..', '/api/health/', '/api/healthz', '/api/health/secret', '/api/health;x=1']) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
    expect(reached).toEqual({ health: 0, episodes: 0 });
  });
});
