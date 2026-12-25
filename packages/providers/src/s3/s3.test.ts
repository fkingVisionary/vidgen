import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runStorageContract } from '../contract/index.ts';
import { noSuchObject } from '../storage.ts';
import { S3StorageProvider, presignUrl, signHeaders } from './s3.ts';
import { startFakeS3 } from './testing.ts';

/**
 * Signature Version 4, checked against the worked examples in the AWS S3
 * documentation ("Signature Calculations for the Authorization Header" and
 * "Authenticating Requests: Using Query Parameters"), then the provider's
 * requests against a recorded fake endpoint.
 */

const EXAMPLE = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
  date: new Date('2013-05-24T00:00:00Z'),
  host: 'examplebucket.s3.amazonaws.com',
};

describe('AWS Signature Version 4', () => {
  it('signs the documented GET Object example (Range header) to the documented signature', () => {
    const h = signHeaders({ ...EXAMPLE, method: 'GET', path: '/test.txt', headers: { Range: 'bytes=0-9' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' });
    expect(h.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('signs the documented PUT Object example (payload hash, $ in the key) to the documented signature', () => {
    const h = signHeaders({
      ...EXAMPLE,
      method: 'PUT',
      path: '/test%24file.text',
      headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payloadHash: '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    });
    expect(h.authorization).toContain('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });

  it('signs the documented GET Bucket (list objects) example, with a sorted query string', () => {
    const h = signHeaders({ ...EXAMPLE, method: 'GET', path: '/', query: { prefix: 'J', 'max-keys': '2' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' });
    expect(h.authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  });

  it('presigns the documented query-string example', () => {
    const url = presignUrl({ ...EXAMPLE, method: 'GET', path: '/test.txt', protocol: 'https:', expiresInSec: 86400 });
    expect(url).toBe(
      'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });
});

describe('the S3 storage provider (fake endpoint, no network)', () => {
  const store = new Map<string, { body: Uint8Array; type: string }>();
  const calls: { method: string; url: string; auth: string | null }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({ method: init?.method ?? 'GET', url: url.toString(), auth: headers.get('authorization') });
    const key = decodeURIComponent(url.pathname.slice(1));
    if (init?.method === 'PUT') {
      store.set(key, { body: new Uint8Array(init.body as Uint8Array), type: headers.get('content-type') ?? '' });
      return new Response(null, { status: 200, headers: { etag: '"abc"' } });
    }
    if (init?.method === 'HEAD' || init?.method === 'GET') {
      if (url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const items = [...store.keys()].filter((k) => k.startsWith(prefix)).map((k) => `<Contents><Key>${k}</Key><Size>${store.get(k)!.body.length}</Size><ETag>"e"</ETag></Contents>`);
        return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${items.join('')}</ListBucketResult>`, { status: 200 });
      }
      const o = store.get(key);
      if (!o) return new Response('<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>', { status: 404 });
      return new Response(init?.method === 'HEAD' ? null : o.body, { status: 200, headers: { 'content-type': o.type, 'content-length': String(o.body.length) } });
    }
    if (init?.method === 'DELETE') {
      store.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response('unexpected', { status: 500 });
  };
  const s3 = new S3StorageProvider({ endpoint: 'https://t3.storageapi.dev', region: 'auto', bucket: 'media-abc123', accessKeyId: 'AKID', secretAccessKey: 'SECRET', fetch: fakeFetch, now: () => new Date('2026-10-05T12:00:00Z') });

  it('puts, heads, gets, lists and deletes through signed virtual-hosted requests', async () => {
    const key = 'projects/p1/en/narration_audio/a1.mp3';
    const put = await s3.put(key, new Uint8Array([1, 2, 3]), { contentType: 'audio/mpeg', metadata: { take: 'g1' } });
    expect(put).toMatchObject({ key, size: 3, contentType: 'audio/mpeg', etag: 'abc' });
    expect(calls[0]!.url).toBe(`https://media-abc123.t3.storageapi.dev/${key}`);
    expect(calls[0]!.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/20261005\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-meta-take, Signature=[0-9a-f]{64}$/);
    expect(await s3.head(key)).toMatchObject({ size: 3, contentType: 'audio/mpeg' });
    expect([...(await s3.get(key))]).toEqual([1, 2, 3]);
    expect((await s3.list('projects/p1/')).map((o) => o.key)).toEqual([key]);
    await s3.delete(key);
    expect(await s3.head(key)).toBeNull();
    await expect(s3.get(key)).rejects.toThrow(/HTTP 404 NoSuchKey: The specified key does not exist/);
    // The status is a field, so callers tell a missing object or a refused key from a retryable failure without parsing.
    await expect(s3.get(key)).rejects.toMatchObject({ status: 404, retryable: false });
  });

  it('a ranged read sends a signed Range header, and refuses a store that ignores it (200) rather than stream the whole object', async () => {
    const key = 'projects/p1/en/render/r1.mp4';
    await s3.put(key, new Uint8Array([1, 2, 3, 4, 5]), { contentType: 'video/mp4' });
    // This endpoint answers every GET whole, as a store that does not do ranges would.
    await expect(s3.getRange(key, 1, 2)).rejects.toMatchObject({ name: 'ProviderError', status: 200, retryable: false, message: expect.stringContaining('the store ignored the range') });
    expect(calls.at(-1)).toMatchObject({ method: 'GET', url: `https://media-abc123.t3.storageapi.dev/${key}` });
    expect(calls.at(-1)!.auth).toMatch(/SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    // A range that is no range is refused before any request.
    const before = calls.length;
    await expect(s3.getRange(key, 3, 2)).rejects.toMatchObject({ status: 416, retryable: false });
    expect(calls.length).toBe(before);
  });

  it('turns a body that breaks off after the headers into a retryable ProviderError, not a raw DOMException', async () => {
    const broken = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.error(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
          },
        }),
        { status: 200 },
      );
    const flaky = new S3StorageProvider({ endpoint: 'https://t3.storageapi.dev', region: 'auto', bucket: 'media-abc123', accessKeyId: 'AKID', secretAccessKey: 'SECRET', fetch: async () => broken(), retryPausesMs: [] });
    await expect(flaky.get('projects/p1/a.mp3')).rejects.toMatchObject({
      name: 'ProviderError',
      message: '[s3] GET projects/p1/a.mp3: HTTP 200, then reading the response failed: The operation was aborted due to timeout',
      retryable: true,
      status: 200,
    });
    await expect(flaky.list('projects/p1/')).rejects.toMatchObject({ name: 'ProviderError', message: '[s3] LIST projects/p1/: HTTP 200, then reading the response failed: The operation was aborted due to timeout', retryable: true, status: 200 });
  });

  it('never puts credentials in a presigned URL, and refuses to start without configuration', async () => {
    const url = await s3.getSignedUrl('projects/p1/a.mp3', { expiresInSec: 600 });
    expect(url).toMatch(/^https:\/\/media-abc123\.t3\.storageapi\.dev\/projects\/p1\/a\.mp3\?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKID%2F20261005%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261005T120000Z&X-Amz-Expires=600&X-Amz-SignedHeaders=host&X-Amz-Signature=[0-9a-f]{64}$/);
    expect(url).not.toContain('SECRET');
    expect(() => new S3StorageProvider({ endpoint: 'https://x', region: 'auto', bucket: '', accessKeyId: 'a', secretAccessKey: 'b' })).toThrow(/S3_BUCKET is not set/);
  });
});

describe('a request that fails in passing is sent again (KI-970; fake endpoint, no network)', () => {
  const KEY = 'projects/p1/a.mp3';
  const ok = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg', 'content-length': '3' } });
  const refused = (status: number, code = 'Code') => () => new Response(`<Error><Code>${code}</Code></Error>`, { status });
  const brokenOff = () => new Response(new ReadableStream({ pull: (c) => c.error(new Error('reset by the other end')) }), { status: 200 });
  type Answer = () => Response | Promise<Response>;

  /** A store that gives these answers in turn, the last one for ever; `signals` are the time limits it was asked under. */
  function store(answers: Answer[], opts: { timeoutMs?: number; retryPausesMs?: number[] } = {}) {
    const methods: string[] = [];
    const signals: AbortSignal[] = [];
    const bodies: Uint8Array[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const answer = answers[Math.min(methods.length, answers.length - 1)]!;
      methods.push(init!.method!);
      signals.push(init!.signal!);
      if (init!.body) bodies.push(new Uint8Array(await new Response(init!.body).arrayBuffer()));
      return answer();
    };
    const s3 = new S3StorageProvider({ endpoint: 'https://t3.storageapi.dev', region: 'auto', bucket: 'media', accessKeyId: 'AKID', secretAccessKey: 'SECRET', fetch: fetchImpl, retryPausesMs: [1, 1, 1], ...opts });
    return { s3, methods, signals, bodies };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each<[string, (s3: S3StorageProvider) => Promise<unknown>, unknown]>([
    ['get', (s3) => s3.get(KEY), new Uint8Array([1, 2, 3])],
    ['put', (s3) => s3.put(KEY, 'the same bytes', { contentType: 'text/plain' }), { key: KEY, size: 14, contentType: 'text/plain' }],
    ['head', (s3) => s3.head(KEY), { key: KEY, size: 3, contentType: 'audio/mpeg' }],
    ['delete', (s3) => s3.delete(KEY), undefined],
  ])('%s: 503, 503, then 200 succeeds, each try with a time limit of its own', async (_what, ask, answer) => {
    const { s3, methods, signals, bodies } = store([refused(503), refused(503), ok]);
    expect(await ask(s3)).toEqual(answer);
    expect(methods).toHaveLength(3);
    expect(new Set(signals).size).toBe(3);
    // An upload is sent whole each time.
    expect(new Set(bodies.map((b) => new TextDecoder().decode(b))).size).toBe(bodies.length ? 1 : 0);
  });

  it('a lost connection, a body that broke off and a 429 are passing too; the fourth failure is the last, and says so', async () => {
    const lost = () => Promise.reject(new TypeError('fetch failed'));
    const passing = store([lost, brokenOff, refused(429), ok]);
    expect([...(await passing.s3.get(KEY))]).toEqual([1, 2, 3]);
    const down = store([refused(503, 'SlowDown')]);
    await expect(down.s3.get(KEY)).rejects.toMatchObject({ name: 'ProviderError', status: 503, retryable: true, message: `[s3] GET ${KEY}: HTTP 503 SlowDown` });
    expect(down.methods).toHaveLength(4);
  });

  it('what is not there, and what is refused, is not asked for again; only the first says "no such object"', async () => {
    const missing = store([refused(404, 'NoSuchKey')]);
    const err = await missing.s3.get(KEY).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, retryable: false });
    expect(noSuchObject(err)).toBe(true);
    expect(await missing.s3.head(KEY)).toBeNull();
    expect(missing.methods).toEqual(['GET', 'HEAD']);

    const denied = store([refused(403, 'AccessDenied')]);
    const no = await denied.s3.get(KEY).catch((e: unknown) => e);
    expect(no).toMatchObject({ status: 403, retryable: false });
    expect(denied.methods).toHaveLength(1);
    // A store that cannot do what is asked says so with a 5xx of its own.
    const unable = store([refused(501, 'NotImplemented')]);
    await expect(unable.s3.put(KEY, 'x', { contentType: 'text/plain' })).rejects.toMatchObject({ status: 501, retryable: false });
    expect(unable.methods).toHaveLength(1);
    const away = await store([refused(503)]).s3.head(KEY).catch((e: unknown) => e);
    expect([no, away, new Error('404'), null].map(noSuchObject)).toEqual([false, false, false, false]);
  });

  it('a try that gets no answer is cut off at its own limit, and the next one starts afresh', async () => {
    const { s3, signals, methods } = store([() => new Promise<Response>((_, reject) => signals[0]!.addEventListener('abort', () => reject(signals[0]!.reason as Error))), ok], { timeoutMs: 50 });
    expect(await s3.head(KEY)).toMatchObject({ size: 3 });
    expect(methods).toHaveLength(2);
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
  });

  it.each<[string, (s3: S3StorageProvider) => Promise<unknown>, number, number[], number]>([
    // 60 s a try: the third starts with 58 s left and gets no more; there is no room for a fourth.
    ['get', (s3) => s3.get(KEY), 3, [60_000, 60_000, 58_000], 180_000],
    ['put', (s3) => s3.put(KEY, 'x', { contentType: 'text/plain' }), 3, [60_000, 60_000, 58_000], 180_000],
    // A look is given 10 s in all.
    ['head', (s3) => s3.head(KEY), 2, [5_000, 4_500], 10_000],
  ])('%s: all tries together stay within the cap', async (_what, ask, tries, limits, all) => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: false });
    const given: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (given.push(ms), new AbortController().signal));
    // Every try takes all the time it was given, and the pauses pass at once.
    const { s3, methods } = store([async () => {
      vi.advanceTimersByTime(given.at(-1)!);
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }], { retryPausesMs: undefined });
    const started = performance.now();
    const failed = expect(ask(s3)).rejects.toMatchObject({ retryable: true });
    while (vi.getTimerCount() === 0) await Promise.resolve();
    for (let i = 1; i < tries; i++) await vi.advanceTimersByTimeAsync(i === 1 ? 500 : 1_500);
    await failed;
    expect(methods).toHaveLength(tries);
    expect(given).toEqual(limits);
    expect(performance.now() - started).toBe(all);
  });

  it('a caller that cancels is answered at once, in a try or in the pause after it, and nothing more is sent', async () => {
    const inPause = store([refused(503)], { retryPausesMs: [60_000] });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const started = Date.now();
    await expect(inPause.s3.get(KEY, { signal: stop.signal })).rejects.toMatchObject({ retryable: false, message: `[s3] GET ${KEY}: cancelled` });
    await expect(inPause.s3.put(KEY, 'x', { contentType: 'text/plain', signal: stop.signal })).rejects.toMatchObject({ retryable: false, message: `[s3] PUT ${KEY}: cancelled` });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(inPause.methods).toEqual(['GET']);
  });

  it('a ranged read is asked for again until its bytes are handed on, and not after that', async () => {
    const headers = { 'content-range': 'bytes 0-2/9' };
    const range = (body: Uint8Array | ReadableStream) => () => new Response(body, { status: 206, headers });
    const lost = () => Promise.reject(new TypeError('fetch failed'));
    const passing = store([refused(503), lost, range(new Uint8Array([1, 2, 3]))]);
    const read = await passing.s3.getRange(KEY, 0, 2);
    expect(Buffer.concat(await read.body.toArray())).toEqual(Buffer.from([1, 2, 3]));
    expect(passing.methods).toHaveLength(3);

    const cut = store([range(new ReadableStream({ pull: (c) => c.error(new Error('reset by the other end')) }))]);
    const { body } = await cut.s3.getRange(KEY, 0, 2);
    await expect(body.toArray()).rejects.toMatchObject({ retryable: true, status: 206 });
    expect(cut.methods).toHaveLength(1);

    const missing = store([refused(404, 'NoSuchKey')]);
    await expect(missing.s3.getRange(KEY, 0, 2)).rejects.toMatchObject({ status: 404, retryable: false });
    expect(missing.methods).toHaveLength(1);

    // Nobody waits three minutes for a video to start: a store silent for a minute is not asked again.
    vi.useFakeTimers({ toFake: ['performance'] });
    const silent = store([() => (vi.advanceTimersByTime(60_000), lost())]);
    await expect(silent.s3.getRange(KEY, 0, 2)).rejects.toMatchObject({ retryable: true });
    expect(silent.methods).toHaveLength(1);
  });

  it('a file is sent, and fetched, again whole, and leaves no part behind', async () => {
    const dir = await mkdtemp(join(tmpdir(), 's3-again-test-'));
    try {
      const file = join(dir, 'a.bin');
      const bytes = randomBytes(200_000);
      await writeFile(file, bytes);
      const up = store([refused(503), ok]);
      expect(await up.s3.putFile(KEY, file, { contentType: 'video/mp4' })).toMatchObject({ size: bytes.length });
      expect(up.bodies.map((b) => Buffer.from(b).equals(bytes))).toEqual([true, true]);

      const down = store([brokenOff, ok]);
      const out = join(dir, 'back.bin');
      expect(await down.s3.getToFile(KEY, out)).toMatchObject({ size: 3 });
      expect([...(await readFile(out))]).toEqual([1, 2, 3]);
      expect((await readdir(dir)).sort()).toEqual(['a.bin', 'back.bin']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('streamed file transfers (a local HTTP endpoint)', () => {
  const KEYS = { region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'SECRET', date: new Date('2026-10-05T12:00:00Z') };
  let fake: Awaited<ReturnType<typeof startFakeS3>>;
  let s3: S3StorageProvider;
  let dir = '';
  let file = '';
  let bytes = new Uint8Array();
  const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
  const leftovers = async (d: string) => (await readdir(d, { recursive: true })).filter((f) => f.includes('.part-'));

  beforeAll(async () => {
    fake = await startFakeS3(KEYS);
    s3 = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date, timeoutMs: 2000, retryPausesMs: [1] });
    dir = await mkdtemp(join(tmpdir(), 's3-stream-test-'));
    bytes = randomBytes(3 * 2 ** 20 + 17);
    file = join(dir, 'master.mp4');
    await writeFile(file, bytes);
  });

  afterAll(async () => {
    await fake?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('putFile sends the file as one streamed PUT: content-length from the file, UNSIGNED-PAYLOAD, signed', async () => {
    const key = 'episodes/c1/master.mp4';
    const put = await s3.putFile(key, file, { contentType: 'video/mp4', metadata: { cut: 'c1' } });
    expect(put).toEqual({ key, size: bytes.length, contentType: 'video/mp4', etag: sha256(bytes).slice(0, 32) });
    const [received] = fake.puts;
    expect(received).toMatchObject({ key, bytes: bytes.length, sha256: sha256(bytes) });
    expect(received!.headers).toMatchObject({ 'content-length': String(bytes.length), 'content-type': 'video/mp4', 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-meta-cut': 'c1' });
    // A length up front, not a chunked body, and the length is signed with the rest.
    expect(received!.headers['transfer-encoding']).toBeUndefined();
    expect(received!.headers.authorization).toMatch(/SignedHeaders=content-length;content-type;host;x-amz-content-sha256;x-amz-date;x-amz-meta-cut, Signature=[0-9a-f]{64}$/);
    expect(received!.chunks).toBeGreaterThan(1);
    // The endpoint checks every signature: the same upload with a wrong secret is refused.
    const forged = new S3StorageProvider({ ...KEYS, secretAccessKey: 'WRONG', endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date });
    await expect(forged.putFile(key, file, { contentType: 'video/mp4' })).rejects.toMatchObject({ status: 403, message: expect.stringContaining('SignatureDoesNotMatch') });
  });

  it('putFile refuses redirects, so fetch never keeps a copy of the streamed body', async () => {
    // Otherwise fetch clones the request and tees the body: the LARGE_IO test saw a 300 MB upload held whole.
    const seen: RequestInit[] = [];
    const recording = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date, fetch: (input, init) => (seen.push(init ?? {}), fetch(input, init)) });
    await recording.putFile('episodes/c1/redirect.mp4', file, { contentType: 'video/mp4' });
    expect(seen[0]).toMatchObject({ method: 'PUT', duplex: 'half', redirect: 'error' });
  });

  it('getToFile streams the object into the file, creating its directory, and leaves no part file', async () => {
    const out = join(dir, 'work', 'j1', '0.mp4');
    const got = await s3.getToFile('episodes/c1/master.mp4', out);
    expect(got).toEqual({ key: 'episodes/c1/master.mp4', size: bytes.length, contentType: 'video/mp4', etag: sha256(bytes).slice(0, 32), lastModified: KEYS.date });
    expect(sha256(await readFile(out))).toBe(sha256(bytes));
    expect(await leftovers(dir)).toEqual([]);
  });

  it('a missing object is a ProviderError with status 404, not retryable, and writes nothing', async () => {
    const out = join(dir, 'missing', 'x.mp4');
    await expect(s3.getToFile('episodes/c1/missing.mp4', out)).rejects.toMatchObject({ name: 'ProviderError', status: 404, retryable: false, message: expect.stringMatching(/GET episodes\/c1\/missing\.mp4: HTTP 404 NoSuchKey/) });
    expect(existsSync(out)).toBe(false);
    expect(await leftovers(dir)).toEqual([]);
  });

  it('a download that breaks off is retryable and leaves neither the file nor a part file', async () => {
    await s3.putFile('episodes/c1/cut.mp4', file, { contentType: 'video/mp4' });
    fake.cutOff.add('episodes/c1/cut.mp4');
    const out = join(dir, 'cut.mp4');
    await expect(s3.getToFile('episodes/c1/cut.mp4', out)).rejects.toMatchObject({ name: 'ProviderError', status: 200, retryable: true, message: expect.stringMatching(/GET episodes\/c1\/cut\.mp4: HTTP 200, then reading the response failed/) });
    expect(existsSync(out)).toBe(false);
    expect(await leftovers(dir)).toEqual([]);
  });

  it('a download that goes quiet is cut off after the idle timeout, retryable', async () => {
    await s3.putFile('episodes/c1/stall.mp4', file, { contentType: 'video/mp4' });
    fake.stall.add('episodes/c1/stall.mp4');
    const quick = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date, timeoutMs: 300, retryPausesMs: [] });
    const started = Date.now();
    await expect(quick.getToFile('episodes/c1/stall.mp4', join(dir, 'stall.mp4'))).rejects.toMatchObject({ name: 'ProviderError', retryable: true, message: expect.stringContaining('no data moved for 300 ms') });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(existsSync(join(dir, 'stall.mp4'))).toBe(false);
    expect(await leftovers(dir)).toEqual([]);
  });

  it('a download cancelled midway stops at once, not retryable, and leaves neither the file nor a part file', async () => {
    await s3.putFile('episodes/c1/cancel-get.mp4', file, { contentType: 'video/mp4' });
    fake.stall.add('episodes/c1/cancel-get.mp4');
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    const started = Date.now();
    const out = join(dir, 'cancel-get.mp4');
    await expect(s3.getToFile('episodes/c1/cancel-get.mp4', out, { signal: stop.signal })).rejects.toMatchObject({ name: 'ProviderError', retryable: false, message: '[s3] GET episodes/c1/cancel-get.mp4: cancelled' });
    // Well before the idle timeout (2 s) would have cut it off.
    expect(Date.now() - started).toBeLessThan(1500);
    expect(existsSync(out)).toBe(false);
    expect(await leftovers(dir)).toEqual([]);
  });

  it('an upload cancelled midway stops at once, not retryable', async () => {
    fake.stall.add('episodes/c1/cancel-put.mp4');
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    const started = Date.now();
    await expect(s3.putFile('episodes/c1/cancel-put.mp4', file, { contentType: 'video/mp4', signal: stop.signal })).rejects.toMatchObject({ name: 'ProviderError', retryable: false, message: '[s3] PUT episodes/c1/cancel-put.mp4: cancelled' });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('a refused upload is a ProviderError with the status; a file that is not there fails before any request', async () => {
    fake.refuse.add('episodes/c1/denied.mp4');
    await expect(s3.putFile('episodes/c1/denied.mp4', file, { contentType: 'video/mp4' })).rejects.toMatchObject({ name: 'ProviderError', status: 403, retryable: false, message: expect.stringContaining('HTTP 403 AccessDenied') });
    const before = fake.puts.length;
    await expect(s3.putFile('episodes/c1/none.mp4', join(dir, 'nope.mp4'), { contentType: 'video/mp4' })).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fake.puts.length).toBe(before);
  });

  it('getRange asks the store for exactly the range (Range: bytes=start-end) and streams it back', async () => {
    const r = await s3.getRange('episodes/c1/master.mp4', 1_000_000, 2_000_000);
    expect([r.start, r.end, r.size, r.contentType]).toEqual([1_000_000, 2_000_000, bytes.length, 'video/mp4']);
    let received = 0;
    let chunks = 0;
    const h = createHash('sha256');
    for await (const chunk of r.body) {
      received += (chunk as Buffer).length;
      chunks++;
      h.update(chunk as Buffer);
    }
    expect([received, h.digest('hex')]).toEqual([1_000_001, sha256(bytes.subarray(1_000_000, 2_000_001))]);
    // Streamed: it arrived in pieces, not as one buffer.
    expect(chunks).toBeGreaterThan(1);
    expect(fake.ranges.at(-1)).toEqual({ key: 'episodes/c1/master.mp4', range: 'bytes=1000000-2000000' });
  });

  it('a ranged read that breaks off fails retryable; one that goes quiet is cut off after the idle timeout', async () => {
    await s3.putFile('episodes/c1/range-cut.mp4', file, { contentType: 'video/mp4' });
    fake.cutOff.add('episodes/c1/range-cut.mp4');
    const cut = await s3.getRange('episodes/c1/range-cut.mp4', 0, 999_999);
    await expect(cut.body.toArray()).rejects.toMatchObject({ name: 'ProviderError', status: 206, retryable: true, message: expect.stringContaining('GET episodes/c1/range-cut.mp4 bytes 0-999999: HTTP 206, then reading the response failed') });

    await s3.putFile('episodes/c1/range-stall.mp4', file, { contentType: 'video/mp4' });
    fake.stall.add('episodes/c1/range-stall.mp4');
    const quick = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date, timeoutMs: 300, retryPausesMs: [] });
    const started = Date.now();
    const stalled = await quick.getRange('episodes/c1/range-stall.mp4', 0, 999_999);
    await expect(stalled.body.toArray()).rejects.toMatchObject({ name: 'ProviderError', retryable: true, message: expect.stringContaining('no data moved for 300 ms') });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('a reader that waits does not count against the idle timeout: only the store going quiet does', async () => {
    const quick = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date, timeoutMs: 300, retryPausesMs: [] });
    const r = await quick.getRange('episodes/c1/master.mp4', 0, bytes.length - 1);
    let received = 0;
    for await (const chunk of r.body) {
      // The first chunk read, then a pause longer than the timeout, as a paused player's would be.
      if (received === 0) await new Promise((resolve) => setTimeout(resolve, 600));
      received += (chunk as Buffer).length;
    }
    expect(received).toBe(bytes.length);
  });

  it('destroying a ranged read midway aborts the request at once, even while the store is quiet', async () => {
    await s3.putFile('episodes/c1/range-abandon.mp4', file, { contentType: 'video/mp4' });
    fake.stall.add('episodes/c1/range-abandon.mp4');
    const r = await s3.getRange('episodes/c1/range-abandon.mp4', 0, bytes.length - 1);
    r.body.resume();
    setTimeout(() => r.body.destroy(), 200);
    const started = Date.now();
    await new Promise((resolve) => r.body.once('close', resolve));
    // Well before the idle timeout (2 s) would have cut it off.
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('an empty file round-trips', async () => {
    const empty = join(dir, 'empty.vtt');
    await writeFile(empty, '');
    expect(await s3.putFile('episodes/c1/empty.vtt', empty, { contentType: 'text/vtt' })).toMatchObject({ size: 0 });
    expect(fake.puts.at(-1)!.headers['content-length']).toBe('0');
    expect(await s3.getToFile('episodes/c1/empty.vtt', join(dir, 'empty-back.vtt'))).toMatchObject({ size: 0, contentType: 'text/vtt' });
    expect((await readFile(join(dir, 'empty-back.vtt'))).length).toBe(0);
  });
});

describe('the S3 provider against a local endpoint that checks every signature', () => {
  const KEYS = { region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'SECRET', date: new Date('2026-10-05T12:00:00Z') };
  let fake: Awaited<ReturnType<typeof startFakeS3>>;
  let s3: S3StorageProvider;
  beforeAll(async () => {
    fake = await startFakeS3(KEYS);
    s3 = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date, timeoutMs: 2000, retryPausesMs: [1] });
  });
  afterAll(async () => {
    await fake?.close();
  });

  // The same contract as the MOCK: the streamed transfers included.
  runStorageContract('s3', () => s3);
});
