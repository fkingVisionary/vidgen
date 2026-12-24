import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';

const PUBLIC_PATHS = new Set(['/api/health']);

/**
 * KI-917: a browser attaches the Basic credentials by itself to a form posted from any other site, so a write must
 * also carry the header only the studio page's own scripts can set (every write of apps/web/src/api.ts sends it, the
 * music upload included). A tab opened before this shipped still runs the old page: its music upload is refused with
 * NOT_FROM_STUDIO until the page is reloaded.
 */
export const REQUIRE_STUDIO_ACTION = true;

const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const NOT_FROM_STUDIO = 'This request did not come from the studio page. Reload the page and try again.';
const CHALLENGE = 'Basic realm="Documentary Engine", charset="UTF-8"';

/** KI-918: wrong passwords one address may present within a window before its further guesses are refused unheard. */
export const FAILURE_LIMIT = 20;
/** KI-918: the same for every address together: the backstop when a guesser can change the address it is seen at. */
export const TOTAL_FAILURE_LIMIT = 300;
const FAILURE_WINDOW_MS = 5 * 60_000;
const MAX_ADDRESSES = 5_000;
const KNOWN_COOKIE = 'studio_known';
const KNOWN_SECONDS = 30 * 24 * 3600;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * KI-918: wrong dashboard passwords, counted per client address and for all addresses together, in this process's
 * memory (the app is one container). Once an address has presented FAILURE_LIMIT wrong ones within FAILURE_WINDOW_MS
 * (or all addresses together TOTAL_FAILURE_LIMIT), `refused` says so until the window ends, and the caller then does
 * not compare the password at all: a guess that is still compared is a guess still answered, whatever status the
 * wrong ones get. A refused guess is not counted, so it does not stretch the window. Keys are hashes (an "address"
 * can be any text of any length), and the oldest address is dropped at `maxAddresses`.
 */
export function failedSignIns(now: () => number = Date.now, maxAddresses = MAX_ADDRESSES) {
  const windows = new Map<string, { count: number; until: number }>();
  const all = { count: 0, until: 0 };
  const keyOf = (address: string) => createHash('sha256').update(address).digest('base64');
  const left = (until: number, at: number) => Math.max(1, Math.ceil((until - at) / 1000));
  return {
    /** Whether a guess from this address is refused unheard right now. Counts nothing. */
    refused(address: string): { refused: boolean; retryAfterSeconds: number } {
      const at = now();
      const entry = windows.get(keyOf(address));
      if (entry && entry.until > at && entry.count >= FAILURE_LIMIT) return { refused: true, retryAfterSeconds: left(entry.until, at) };
      if (all.until > at && all.count >= TOTAL_FAILURE_LIMIT) return { refused: true, retryAfterSeconds: left(all.until, at) };
      return { refused: false, retryAfterSeconds: 0 };
    },
    /** Counts one wrong password and says where that leaves the address and all addresses together. */
    record(address: string): { count: number; total: number; retryAfterSeconds: number } {
      const key = keyOf(address);
      const at = now();
      let entry = windows.get(key);
      if (!entry || entry.until <= at) {
        // Deleted first so a returning address is the newest again, not the next one dropped.
        windows.delete(key);
        if (windows.size >= maxAddresses) {
          for (const oldest of windows.keys()) {
            windows.delete(oldest);
            break;
          }
        }
        entry = { count: 0, until: at + FAILURE_WINDOW_MS };
        windows.set(key, entry);
      }
      entry.count++;
      if (all.until <= at) {
        all.count = 0;
        all.until = at + FAILURE_WINDOW_MS;
      }
      all.count++;
      return { count: entry.count, total: all.count, retryAfterSeconds: left(entry.until, at) };
    },
    /** The right password from an address: its own count starts again (the count of all addresses does not). */
    clear(address: string): void {
      if (windows.size > 0) windows.delete(keyOf(address));
    },
    tracked: (): number => windows.size,
  };
}

const one = (value: string | string[] | undefined): string => (Array.isArray(value) ? (value[0] ?? '') : (value ?? '')).trim();

/**
 * KI-918: the address a sign-in is counted under, which the client must not be able to choose. Behind the platform's
 * edge that is X-Real-IP, which the edge sets to the address it saw the client at; with no such header (local runs,
 * tests) it is the socket's own address. Never req.ip: with trustProxy that is the FIRST entry of X-Forwarded-For,
 * text the client writes, so a guesser could give every guess an address of its own. Should a platform ever pass a
 * client's own X-Real-IP through, TOTAL_FAILURE_LIMIT still holds.
 */
export function clientAddress(req: Pick<FastifyRequest, 'headers' | 'ip'> & { socket?: { remoteAddress?: string } }): string {
  return one(req.headers['x-real-ip']) || req.socket?.remoteAddress || req.ip;
}

export interface BasicAuthOptions {
  /** The clock the failure windows and the known-browser pass run on (tests pass their own). */
  now?: () => number;
  /** KI-917: overrides REQUIRE_STUDIO_ACTION (tests cover both settings; the app passes nothing). */
  requireStudioAction?: boolean;
  /**
   * A secret of the server that outlives the process, from which the known-browser pass is signed (never used as it
   * is). Not given: the server's own (serverSecret). Null, or a server with none (local runs, tests): a secret of this
   * process, and every pass dies with it.
   */
  passKey?: string | null;
}

/**
 * A secret this server holds across deploys and restarts, to sign the known-browser pass from: the token key where one
 * is set, else the database's address (it carries the database's own random password). Either is only ever the key of
 * an HMAC: nothing of it reaches a cookie.
 */
const serverSecret = (): string | null => process.env.TOKEN_ENCRYPTION_KEY?.trim() || process.env.DATABASE_URL?.trim() || null;

interface Marked {
  actor?: string;
  dashboardCredentials?: true;
}

/**
 * HTTP Basic auth for the whole app (dashboard and API) when a password is
 * configured. Required in production (enforced by env validation). A single
 * shared credential is enough for a one-creator studio; proper user accounts
 * can replace this later without touching the routes.
 */
export function registerBasicAuth(app: FastifyInstance, user: string, password: string | undefined, options: BasicAuthOptions = {}): void {
  if (!password) {
    app.log.warn('DASHBOARD_PASSWORD not set: dashboard and API are unauthenticated (development only)');
    return;
  }
  const requireStudioAction = options.requireStudioAction ?? REQUIRE_STUDIO_ACTION;
  const now = options.now ?? Date.now;
  const failures = failedSignIns(now);
  // KI-918: the known-browser pass. A browser that signed in with the right password is handed a signed cookie; while
  // it holds, that browser's password is always compared, so wrong guesses made from the owner's own network (or from
  // anywhere, past the total) never keep the owner's own browser out. The pass grants nothing by itself: the password
  // is still needed.
  //
  // What it is signed with outlives the process: a key made from a secret the server keeps (serverSecret) and from the
  // credentials themselves. A pass signed with a secret of the process died at every deploy and restart, and anyone
  // who kept the total of wrong guesses full from then on kept the owner out too, with the worker still running paid
  // jobs nobody could stop or approve. A changed password makes every pass void; so does a changed server secret.
  // With no server secret at all the key is this process's own, as before.
  const passKey = options.passKey === undefined ? serverSecret() : options.passKey;
  const secret = passKey ? createHmac('sha256', passKey).update(`studio-known-pass.1\n${user}\n${password}`).digest() : randomBytes(32);
  const sign = (expires: number) => createHmac('sha256', secret).update(String(expires)).digest('base64url');
  const passPattern = new RegExp(`(?:^|;\\s*)${KNOWN_COOKIE}=(\\d{1,15})\\.([A-Za-z0-9_-]{20,64})(?:;|$)`);
  const known = (cookies: string | undefined, at: number): boolean => {
    const m = passPattern.exec(cookies ?? '');
    if (!m) return false;
    const expires = Number(m[1]);
    return expires > at && safeEqual(m[2]!, sign(expires));
  };
  const pass = (at: number, secure: boolean): string => {
    const expires = at + KNOWN_SECONDS * 1000;
    return `${KNOWN_COOKIE}=${expires}.${sign(expires)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${KNOWN_SECONDS}${secure ? '; Secure' : ''}`;
  };
  app.addHook('onRequest', async (req, reply) => {
    // KI-920: a public path is open for the platform's check, which sends no credentials. The studio page's own
    // request for it (a browser marks that same-origin) is challenged like any other path, so the browser answers
    // with the password it already holds and the page is never handed the short answer meant for strangers.
    const open = PUBLIC_PATHS.has(req.url.split('?')[0]!) && req.headers['sec-fetch-site'] !== 'same-origin';
    const header = req.headers.authorization ?? '';
    const [scheme, encoded] = header.split(' ');
    if (scheme === 'Basic' && encoded) {
      const at = now();
      const address = clientAddress(req);
      const knownBrowser = known(req.headers.cookie, at);
      const gate = knownBrowser ? null : failures.refused(address);
      if (gate?.refused) {
        // KI-918: not compared, right or wrong. A 401 with the challenge, never a 429: a browser takes any other
        // answer for "password accepted", would keep a mistyped one and never ask again. A public path still
        // answers the platform's check below, as for a request with no credentials.
        if (!open) {
          const minutes = Math.ceil(gate.retryAfterSeconds / 60);
          return reply
            .code(401)
            .header('WWW-Authenticate', CHALLENGE)
            .header('Retry-After', String(gate.retryAfterSeconds))
            .send({ error: 'RATE_LIMITED', message: `Too many wrong passwords from this network. Wait ${minutes} minute${minutes === 1 ? '' : 's'}, then try again.` });
        }
      } else {
        const decoded = Buffer.from(encoded, 'base64').toString('utf8');
        const sep = decoded.indexOf(':');
        if (sep > 0 && safeEqual(decoded.slice(0, sep), user) && safeEqual(decoded.slice(sep + 1), password)) {
          failures.clear(address);
          if (!knownBrowser) reply.header('Set-Cookie', pass(at, req.protocol === 'https'));
          (req as Marked).actor = decoded.slice(0, sep);
          (req as Marked).dashboardCredentials = true;
          // KI-917: the same rule as accounts mode (studio-auth.ts). No route here is called by anything but the page.
          if (requireStudioAction && !open && !READ_METHODS.includes(req.method)
            && (req.headers['x-studio-action'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site')) {
            return reply.code(403).send({ error: 'FORBIDDEN', message: NOT_FROM_STUDIO });
          }
          return;
        }
        // Only a password that was presented and is wrong counts; a request with none is a browser's first.
        const failed = failures.record(address);
        // Each said once per window, and never with what was tried.
        if (failed.count === FAILURE_LIMIT) {
          req.log.warn({ address: address.slice(0, 45), failures: failed.count, retryAfterSeconds: failed.retryAfterSeconds },
            'dashboard sign-in: too many wrong passwords from one address; its further guesses are refused unheard until the window ends');
        }
        if (failed.total === TOTAL_FAILURE_LIMIT) {
          req.log.warn({ failures: failed.total },
            'dashboard sign-in: too many wrong passwords from all addresses together; browsers that have not signed in before are refused until the window ends');
        }
      }
    }
    if (open) return;
    return reply
      .code(401)
      .header('WWW-Authenticate', CHALLENGE)
      .send({ error: 'UNAUTHORIZED', message: 'Authentication required' });
  });
}

export const actorOf = (req: object): string => (req as { actor?: string }).actor ?? 'dashboard';

/** KI-920: whether the request presented the dashboard's own credentials (they are optional on a public path). */
export const hasDashboardCredentials = (req: object): boolean => (req as Marked).dashboardCredentials === true;
