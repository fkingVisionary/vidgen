import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PublishError, YouTubeClient, classify, readState, seal, signState, tokenKey, unseal } from './youtube.ts';

const key = randomBytes(32);

describe('the publishing account', () => {
  it('seals refresh tokens at rest and refuses a tampered one', () => {
    const sealed = seal(key, '1//refresh-token');
    expect(sealed).not.toContain('refresh');
    expect(unseal(key, sealed)).toBe('1//refresh-token');
    const [iv, tag, body] = sealed.split('.');
    expect(() => unseal(key, [iv, tag, Buffer.from('xx').toString('base64') + body].join('.'))).toThrow();
    expect(tokenKey({ DASHBOARD_PASSWORD: 'p' })).toHaveLength(32);
    expect(() => tokenKey({ TOKEN_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
  });

  it('signs the sign-in state, and refuses a forged or stale one', () => {
    const s = signState(key, { channelId: 'c1', redirectUri: 'https://x/cb', at: 1000 });
    expect(readState(key, s, 2000)).toEqual({ channelId: 'c1', redirectUri: 'https://x/cb', at: 1000 });
    expect(() => readState(randomBytes(32), s, 2000)).toThrow(/does not match/);
    expect(() => readState(key, s, 1000 + 16 * 60_000)).toThrow(/too long/);
  });

  it('waits out a platform limit, needs the person for a revoked sign-in', () => {
    expect(classify(400, '{"error":"invalid_grant"}').kind).toBe('AUTH');
    expect(classify(400, '{"error":{"errors":[{"reason":"uploadLimitExceeded"}]}}').kind).toBe('LIMIT');
    expect(classify(403, '{"error":{"errors":[{"reason":"quotaExceeded"}]}}').kind).toBe('QUOTA');
    expect(classify(503, 'busy').kind).toBe('TRANSIENT');
    expect(classify(400, 'invalid title').kind).toBe('REJECTED');
  });

  it('asks for offline access with a forced consent, and uploads in a resumable session', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', scope: 's' }));
      if (url.includes('/channels?')) return new Response(JSON.stringify({ items: [{ id: 'UC1', snippet: { title: 'History & Economics' }, status: { longUploadsStatus: 'allowed' } }] }));
      if (url.includes('uploadType=resumable')) return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
      if (url === 'https://upload.example/session') return new Response(JSON.stringify({ id: 'vid123' }));
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;
    const yt = new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake });
    const consent = new URL(yt.consentUrl('https://app/cb', 'st'));
    expect(consent.searchParams.get('access_type')).toBe('offline');
    expect(consent.searchParams.get('prompt')).toBe('consent select_account');
    expect(consent.searchParams.get('scope')).toMatch(/youtube\.upload/);
    expect(await yt.exchangeCode('code', 'https://app/cb')).toEqual({ accessToken: 'at', refreshToken: 'rt', scope: 's' });
    expect(await yt.myChannel('at')).toEqual({ id: 'UC1', title: 'History & Economics', longUploads: 'allowed' });
    const at = new Date('2026-12-24T17:00:00Z');
    expect(await yt.upload('at', { bytes: new Uint8Array([1, 2, 3]), title: 't', description: 'd', tags: ['a'], privacy: 'public', publishAt: at })).toBe('vid123');
    const init = calls.find((c) => c.url.includes('uploadType=resumable'))!;
    const meta = JSON.parse(String(init.init.body)) as { status: { privacyStatus: string; publishAt: string; containsSyntheticMedia: boolean } };
    // Scheduled: private until publishAt, then public by itself; synthetic media declared.
    expect(meta.status).toMatchObject({ privacyStatus: 'private', publishAt: at.toISOString(), containsSyntheticMedia: true });
    expect((init.init.headers as Record<string, string>)['x-upload-content-length']).toBe('3');
  });
});

// ── The upload body ──────────────────────────────────────────────────────────

const RESUMABLE = 'uploadType=resumable';

/** A local server standing in for the upload session: it hashes what it receives as it arrives (never holding it) and answers with a video id. */
async function sessionServer(answer: { status: number; body: string } = { status: 200, body: JSON.stringify({ id: 'vid-streamed' }) }) {
  const received: { method: string; headers: IncomingHttpHeaders; bytes: number; chunks: number; sha256: string }[] = [];
  const server = createServer((req, res) => {
    const hash = createHash('sha256');
    let bytes = 0;
    let chunks = 0;
    req.on('data', (c: Buffer) => {
      hash.update(c);
      bytes += c.length;
      chunks++;
    });
    req.on('end', () => {
      received.push({ method: req.method ?? '', headers: req.headers, bytes, chunks, sha256: hash.digest('hex') });
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/upload/session`;
  return { url, received, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A client whose resumable session points at `location`; every request it makes is recorded (the session's PUT goes over the wire). */
function clientTo(location: string) {
  const calls: { url: string; init: RequestInit & { duplex?: string } }[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url.includes(RESUMABLE)) return new Response('', { status: 200, headers: { location } });
    return fetch(url, init);
  }) as unknown as typeof fetch;
  return { yt: new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: f }), calls };
}

const details = { title: 'Five Bubbles', description: 'd', tags: ['history'], privacy: 'private' as const, publishAt: null };

describe('the upload body', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });
  async function file(size: number): Promise<{ path: string; size: number; sha256: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'yt-upload-'));
    dirs.push(dir);
    const path = join(dir, 'master.mp4');
    const bytes = randomBytes(size);
    await writeFile(path, bytes);
    return { path, size, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  it('sends bytes exactly as before: their length in the session, then one PUT of the same bytes', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url.includes(RESUMABLE)) return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
      return new Response(JSON.stringify({ id: 'vid-bytes' }));
    }) as unknown as typeof fetch;
    const yt = new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake });
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    expect(await yt.upload('at', { ...details, bytes })).toBe('vid-bytes');
    expect(calls).toHaveLength(2);
    expect((calls[0]!.init.headers as Record<string, string>)['x-upload-content-length']).toBe('5');
    const put = calls[1]!;
    expect(put.url).toBe('https://upload.example/session');
    // The same request as before streaming existed: method, headers and the bytes themselves, nothing else.
    expect(Object.keys(put.init)).toEqual(['method', 'headers', 'body']);
    expect(put.init).toMatchObject({ method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': '5' } });
    expect(put.init.body).toBe(bytes);
  });

  it('streams a file from disk in the one PUT, with its content-length (never chunked, never a buffer)', async () => {
    const server = await sessionServer();
    try {
      const master = await file(6 * 1024 * 1024 + 17);
      const { yt, calls } = clientTo(server.url);
      expect(await yt.upload('at', { ...details, file: { path: master.path, size: master.size } })).toBe('vid-streamed');
      // The session announces the file's size.
      const init = calls.find((c) => c.url.includes(RESUMABLE))!;
      expect((init.init.headers as Record<string, string>)['x-upload-content-length']).toBe(String(master.size));
      // The PUT's body is a stream read from disk, half-duplex, redirects refused (a redirect would tee it into memory).
      const put = calls.find((c) => c.url === server.url)!;
      expect(put.init.body).not.toBeInstanceOf(Uint8Array);
      expect(typeof put.init.body).not.toBe('string');
      expect(Symbol.asyncIterator in (put.init.body as object)).toBe(true);
      expect(put.init).toMatchObject({ method: 'PUT', duplex: 'half', redirect: 'error', headers: { 'content-type': 'video/mp4', 'content-length': String(master.size) } });
      // On the wire: one PUT with a content-length (no chunked transfer), every byte, arriving in pieces.
      expect(server.received).toHaveLength(1);
      const got = server.received[0]!;
      expect(got.method).toBe('PUT');
      expect(got.headers['content-length']).toBe(String(master.size));
      expect(got.headers['transfer-encoding']).toBeUndefined();
      expect(got.bytes).toBe(master.size);
      expect(got.sha256).toBe(master.sha256);
      expect(got.chunks).toBeGreaterThan(1);
    } finally {
      await server.close();
    }
  });

  it('classifies an answer that comes while the file is still being sent as before: nothing is on the platform, so it may be tried again', async () => {
    // The platform answers at once, without waiting for the body.
    const early = createServer((_req, res) => void res.writeHead(503, { 'content-type': 'text/plain' }).end('busy'));
    await new Promise<void>((r) => early.listen(0, '127.0.0.1', r));
    try {
      const master = await file(48 * 1024 * 1024);
      const { yt } = clientTo(`http://127.0.0.1:${(early.address() as AddressInfo).port}/session`);
      const err = await yt.upload('at', { ...details, file: master }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PublishError);
      expect(err).toMatchObject({ kind: 'TRANSIENT', message: 'the platform answered 503 (busy)' });
    } finally {
      early.closeAllConnections();
      await new Promise<void>((r) => early.close(() => r()));
    }
  });

  it('never tries again after an error answer to the whole file, of any status: the platform may hold the video (UNCONFIRMED)', async () => {
    const master = await file(64 * 1024);
    const answers = [
      [500, 'backend error'],
      [503, 'busy'],
      [504, 'gateway timeout'],
      [408, 'request timeout'],
      [403, '{"error":{"errors":[{"reason":"quotaExceeded"}]}}'],
      [401, 'unauthorized'],
      [400, 'bad request'],
    ] as const;
    for (const [status, body] of answers) {
      // The platform reads the whole body, then answers with an error.
      const server = await sessionServer({ status, body });
      try {
        const err = await clientTo(server.url).yt.upload('at', { ...details, file: master }).catch((e: unknown) => e);
        expect(server.received, String(status)).toHaveLength(1);
        expect(server.received[0]!.bytes).toBe(master.size);
        expect(err, String(status)).toBeInstanceOf(PublishError);
        expect((err as PublishError).kind, String(status)).toBe('UNCONFIRMED');
        expect((err as PublishError).message).toBe(`the whole video was sent, and the platform answered ${status} without naming a video (${body})`);
      } finally {
        await server.close();
      }
    }
  });

  it('never calls a lost, unreadable or id-less answer after the whole file was sent a failure to try again: UNCONFIRMED', async () => {
    const kindOf = async (location: string, master: { path: string; size: number }) => {
      const err = await clientTo(location).yt.upload('at', { ...details, file: master }).catch((e: unknown) => e);
      return err instanceof PublishError ? `${err.kind}: ${err.message}` : `not a PublishError: ${String(err)}`;
    };
    const master = await file(256 * 1024);
    // The platform reads the whole body, then the connection drops before its answer.
    const dropping = createServer((req) => {
      req.resume();
      req.on('end', () => req.socket.destroy());
    });
    await new Promise<void>((r) => dropping.listen(0, '127.0.0.1', r));
    try {
      expect(await kindOf(`http://127.0.0.1:${(dropping.address() as AddressInfo).port}/session`, master)).toMatch(/^UNCONFIRMED: the whole video was sent, and the platform's answer was lost/);
    } finally {
      await new Promise<void>((r) => dropping.close(() => r()));
    }
    // A 2xx that names no video, and one that cannot be read.
    for (const [body, message] of [['{}', /^UNCONFIRMED: .*named no video/], ['<html>ok</html>', /^UNCONFIRMED: .*could not be read/]] as const) {
      const server = await sessionServer({ status: 200, body });
      try {
        expect(await kindOf(server.url, master)).toMatch(message);
        expect(server.received).toHaveLength(1);
      } finally {
        await server.close();
      }
    }
    // The connection drops while the file is still being sent: the platform holds no video, so it is tried again as before.
    const large = await file(48 * 1024 * 1024);
    const cutting = createServer((req) => {
      req.once('data', () => req.socket.destroy());
    });
    await new Promise<void>((r) => cutting.listen(0, '127.0.0.1', r));
    try {
      expect(await kindOf(`http://127.0.0.1:${(cutting.address() as AddressInfo).port}/session`, large)).toMatch(/^not a PublishError/);
    } finally {
      await new Promise<void>((r) => cutting.close(() => r()));
    }
  });

  it("leaves a film's bytes upload that ends without a video id as it was: tried again", async () => {
    const fake = (async (url: string) => (url.includes(RESUMABLE) ? new Response('', { status: 200, headers: { location: 'https://upload.example/session' } }) : new Response('{}'))) as unknown as typeof fetch;
    const err = await new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake }).upload('at', { ...details, bytes: new Uint8Array([1, 2, 3]) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PublishError);
    expect(err).toMatchObject({ kind: 'TRANSIENT', message: 'the upload finished without a video id' });
  });

  it('refuses to follow a redirect with a streamed body', async () => {
    const redirecting = createServer((req, res) => {
      req.resume();
      req.on('end', () => res.writeHead(308, { location: 'http://127.0.0.1:9/elsewhere' }).end());
    });
    await new Promise<void>((r) => redirecting.listen(0, '127.0.0.1', r));
    try {
      const master = await file(128 * 1024);
      const { yt } = clientTo(`http://127.0.0.1:${(redirecting.address() as AddressInfo).port}/session`);
      await expect(yt.upload('at', { ...details, file: master })).rejects.toThrow();
    } finally {
      await new Promise<void>((r) => redirecting.close(() => r()));
    }
  });

  // A large master (LARGE_IO=1, as the storage's large-file test): memory stays far below the file's size.
  it.skipIf(!process.env.LARGE_IO)('streams a large master with memory bounded far below its size', { timeout: 300_000 }, async () => {
    const MiB = 1024 * 1024;
    const SIZE = 300 * MiB;
    const dir = await mkdtemp(join(tmpdir(), 'yt-large-'));
    dirs.push(dir);
    const path = join(dir, 'master.mp4');
    await new Promise<void>((resolve, reject) => {
      const out = createWriteStream(path);
      const chunk = randomBytes(MiB);
      let written = 0;
      const more = () => {
        while (written < SIZE) {
          written += MiB;
          if (!out.write(chunk)) return void out.once('drain', more);
        }
        out.end(resolve);
      };
      out.on('error', reject);
      more();
    });
    const server = await sessionServer();
    try {
      const { yt } = clientTo(server.url);
      global.gc?.();
      const baseline = process.memoryUsage().rss;
      let peak = baseline;
      const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
      try {
        expect(await yt.upload('at', { ...details, file: { path, size: (await stat(path)).size } })).toBe('vid-streamed');
      } finally {
        clearInterval(sampler);
      }
      expect(server.received[0]!.bytes).toBe(SIZE);
      console.log(`rss grew ${((peak - baseline) / MiB).toFixed(1)} MB streaming ${SIZE / MiB} MB`);
      expect(peak - baseline).toBeLessThan(SIZE / 4);
    } finally {
      await server.close();
    }
  });
});
