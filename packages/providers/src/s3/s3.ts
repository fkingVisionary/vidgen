import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertValidKey, rangeRefusal, type PutOptions, type SignedUrlOptions, type StorageProvider, type StoredObject, type StoredRange, type TransferOptions } from '../storage.ts';
import { ProviderError, type ProviderInfo } from '../types.ts';

/**
 * S3-compatible object storage (Railway Storage Buckets, Cloudflare R2,
 * AWS S3, MinIO) over plain HTTPS with AWS Signature Version 4 — no SDK.
 * Buckets stay private: the browser never sees credentials, and media is
 * served through the API (or a short-lived presigned URL).
 */

export interface S3Options {
  /** e.g. https://t3.storageapi.dev (Railway), https://<account>.r2.cloudflarestorage.com (R2). */
  endpoint: string;
  /** Signing region ("auto" for Railway and R2). */
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Path-style URLs (endpoint/bucket/key) instead of virtual-hosted (bucket.endpoint/key). */
  forcePathStyle?: boolean;
  signedUrlTtlSec?: number;
  /** How long one try may take (default 60 s): the whole of it for put and get, without a byte moved for a file. */
  timeoutMs?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** The pauses before a request that failed in passing is sent again (tests; default RETRY_PAUSES_MS). */
  retryPausesMs?: readonly number[];
  now?: () => Date;
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
/** The payload hash of a streamed body: not hashed, so the file is read once (presigned URLs use it too). */
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

/**
 * KI-970: a request that fails in passing (no answer, a timeout, a body that broke off, 429 or 5xx) is sent again up to
 * three times. A blip of a second used to fail the whole job, or read as "nothing saved". The tries of one upload send
 * the same bytes to the same key, so one whose answer was lost may be sent again. A ranged read is sent again only
 * until its bytes are handed on: one that breaks off after that fails in its reader's hands.
 */
const RETRY_PAUSES_MS: readonly number[] = [500, 1_500, 3_000];
/**
 * How long all the tries of one put or get may take together, and one of them at most (`timeoutMs` may be less). For a
 * file's transfer `allMs` says only until when another try may start: one that is moving runs on, however long it
 * takes, and is cut off when no byte has moved for `timeoutMs`.
 */
const TRANSFER = { allMs: 180_000, oneMs: 180_000 };
/** The same for a ranged read. Somebody sits before the player: one that got no answer for a minute is not repeated. */
const RANGE = { allMs: 60_000, oneMs: 60_000 };
/** A mere look (head, delete) is answered at once or not at all. */
const LOOK = { allMs: 10_000, oneMs: 5_000 };

const sha256hex = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Uint8Array | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();
/** RFC 3986 encoding as SigV4 requires (encodeURIComponent leaves !'()* unescaped). */
export const encodeRfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SigV4Input {
  method: string;
  /** Host header value. */
  host: string;
  /** Canonical (already encoded) path, e.g. "/test.txt". */
  path: string;
  query?: Record<string, string>;
  /** Headers to sign (besides host); names any case. */
  headers?: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  date: Date;
  service?: string;
}

const amzDate = (d: Date) => d.toISOString().replace(/[:-]|\.\d{3}/g, '');

function canonicalQuery(q: Record<string, string>): string {
  return Object.entries(q)
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

function signature(input: SigV4Input, signedHeaders: Record<string, string>, query: Record<string, string>): { signature: string; signedHeaderNames: string; scope: string; stamp: string } {
  const stamp = amzDate(input.date);
  const day = stamp.slice(0, 8);
  const service = input.service ?? 's3';
  const names = Object.keys(signedHeaders).sort();
  const canonicalHeaders = names.map((n) => `${n}:${signedHeaders[n]!.trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaderNames = names.join(';');
  const canonicalRequest = [input.method, input.path, canonicalQuery(query), canonicalHeaders, signedHeaderNames, input.payloadHash].join('\n');
  const scope = `${day}/${input.region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256hex(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), service), 'aws4_request');
  return { signature: createHmac('sha256', key).update(stringToSign, 'utf8').digest('hex'), signedHeaderNames, scope, stamp };
}

/** The Authorization header (and x-amz-date) for a request signed in the header. */
export function signHeaders(input: SigV4Input): Record<string, string> {
  const stamp = amzDate(input.date);
  const headers: Record<string, string> = { host: input.host, 'x-amz-date': stamp, 'x-amz-content-sha256': input.payloadHash };
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = v;
  const s = signature(input, headers, input.query ?? {});
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${s.scope}, SignedHeaders=${s.signedHeaderNames}, Signature=${s.signature}`,
  };
}

/** A presigned URL (query-string authentication; only the host header is signed). */
export function presignUrl(input: Omit<SigV4Input, 'payloadHash' | 'headers'> & { protocol: string; expiresInSec: number }): string {
  const stamp = amzDate(input.date);
  const scope = `${stamp.slice(0, 8)}/${input.region}/${input.service ?? 's3'}/aws4_request`;
  const query: Record<string, string> = {
    ...(input.query ?? {}),
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${input.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(input.expiresInSec),
    'X-Amz-SignedHeaders': 'host',
  };
  const s = signature({ ...input, payloadHash: UNSIGNED_PAYLOAD }, { host: input.host }, query);
  return `${input.protocol}//${input.host}${input.path}?${canonicalQuery(query)}&X-Amz-Signature=${s.signature}`;
}

/**
 * Aborts a streamed transfer once no bytes have moved for `ms`; call `touch`
 * on every chunk. A whole-request timeout would cut off a large file that is
 * still moving.
 */
function idleTimeout(ms: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new DOMException(`no data moved for ${ms} ms`, 'TimeoutError')), ms);
  };
  touch();
  return { signal: controller.signal, touch, stop: () => clearTimeout(timer) };
}

/** A transfer the caller cancelled: not retryable, whatever broke off underneath. */
const cancelled = (what: string, cause: unknown) => new ProviderError('s3', `${what}: cancelled`, false, { cause });

/** Waits, or until the caller cancels. */
const pauseFor = (ms: number, cancel?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      cancel?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    cancel?.addEventListener('abort', done, { once: true });
  });

const decodeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1];

export class S3StorageProvider implements StorageProvider {
  readonly info: ProviderInfo = { kind: 'STORAGE', name: 's3', mock: false, rates: [] };
  private readonly endpoint: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly opts: S3Options) {
    for (const [name, v] of Object.entries({ S3_ENDPOINT: opts.endpoint, S3_BUCKET: opts.bucket, S3_ACCESS_KEY_ID: opts.accessKeyId, S3_SECRET_ACCESS_KEY: opts.secretAccessKey })) {
      if (!v) throw new ProviderError('s3', `${name} is not set`, false);
    }
    this.endpoint = new URL(opts.endpoint);
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.now = opts.now ?? (() => new Date());
  }

  private target(key: string | null): { host: string; path: string } {
    const encoded = key === null ? '' : key.split('/').map(encodeRfc3986).join('/');
    if (this.opts.forcePathStyle) return { host: this.endpoint.host, path: `/${encodeRfc3986(this.opts.bucket)}/${encoded}` };
    return { host: `${this.opts.bucket}.${this.endpoint.host}`, path: `/${encoded}` };
  }

  private get timeoutMs(): number {
    return this.opts.timeoutMs ?? 60_000;
  }

  /**
   * Does `once` again after each pause while it fails in passing and there is time left, never what the store refused
   * or does not have. `once` is given the signal of its own try: the time it may take, and the caller's cancellation.
   * A file's transfer and a ranged read keep their own (no bytes moved for a while): a large one may take longer than
   * all of this.
   */
  private async tried<T>(
    what: string, limits: typeof TRANSFER, cancel: AbortSignal | undefined, once: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const pauses = this.opts.retryPausesMs ?? RETRY_PAUSES_MS;
    const started = performance.now();
    const left = () => limits.allMs - (performance.now() - started);
    for (let n = 0; ; n++) {
      if (cancel?.aborted) throw cancelled(what, cancel.reason);
      const limit = AbortSignal.timeout(Math.max(1, Math.ceil(Math.min(this.timeoutMs, limits.oneMs, left()))));
      try {
        return await once(cancel ? AbortSignal.any([cancel, limit]) : limit);
      } catch (err) {
        if (cancel?.aborted) throw cancelled(what, err);
        const pause = pauses[n];
        if (!(err instanceof ProviderError && err.retryable) || pause === undefined || pause >= left()) throw err;
        await pauseFor(pause, cancel);
      }
    }
  }

  /**
   * One signed request. A `stream` body is sent as it is read, with its length
   * in a signed content-length and the payload hash UNSIGNED-PAYLOAD (S3
   * accepts that over HTTPS), so it is never hashed or held in memory.
   */
  private async send(
    method: string,
    key: string | null,
    opts: {
      query?: Record<string, string>;
      body?: Uint8Array;
      stream?: { body: AsyncIterable<Uint8Array>; length: number };
      headers?: Record<string, string>;
      signal: AbortSignal;
      /** The caller's own signal (inside `signal`): its abort is a cancellation, not a failure. */
      cancel?: AbortSignal;
    },
  ): Promise<Response> {
    const { host, path } = this.target(key);
    const payloadHash = opts.stream ? UNSIGNED_PAYLOAD : opts.body ? sha256hex(opts.body) : EMPTY_SHA256;
    const signed = opts.stream ? { ...opts.headers, 'content-length': String(opts.stream.length) } : (opts.headers ?? {});
    const headers = signHeaders({ method, host, path, query: opts.query ?? {}, headers: signed, payloadHash, region: this.opts.region, accessKeyId: this.opts.accessKeyId, secretAccessKey: this.opts.secretAccessKey, date: this.now() });
    const qs = opts.query && Object.keys(opts.query).length ? `?${canonicalQuery(opts.query)}` : '';
    delete headers.host;
    try {
      return await this.fetchImpl(`${this.endpoint.protocol}//${host}${path}${qs}`, {
        method,
        headers,
        ...(opts.body ? { body: opts.body } : {}),
        // Unless redirects are refused, fetch clones the request first, teeing a streamed body
        // into a copy nobody reads: the whole file would end up in memory.
        ...(opts.stream ? { body: opts.stream.body, duplex: 'half' as const, redirect: 'error' as const } : {}),
        signal: opts.signal,
      });
    } catch (err) {
      if (opts.cancel?.aborted) throw cancelled(`${method} ${key ?? '(bucket)'}`, err);
      throw new ProviderError('s3', `${method} ${key ?? '(bucket)'}: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err });
    }
  }

  private async fail(res: Response, what: string): Promise<never> {
    const body = await res.text().catch(() => '');
    const code = tag(body, 'Code');
    const message = tag(body, 'Message');
    // 501 is a store that cannot do what was asked: it says the same however often it is asked.
    const passing = res.status === 429 || (res.status >= 500 && res.status !== 501);
    const said = `HTTP ${res.status}${code ? ` ${code}` : ''}${message ? `: ${decodeXml(message)}` : ''}`;
    throw new ProviderError('s3', `${what}: ${said}`, passing, { status: res.status });
  }

  /** A body that breaks off after the headers (a timeout or reset) fails like a request that never arrived. */
  private async read<T>(res: Response, what: string, body: (r: Response) => Promise<T>): Promise<T> {
    try {
      return await body(res);
    } catch (err) {
      throw new ProviderError('s3', `${what}: HTTP ${res.status}, then reading the response failed: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err, status: res.status });
    }
  }

  async put(key: string, body: Uint8Array | string, opts: PutOptions & TransferOptions): Promise<StoredObject> {
    assertValidKey(key);
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    const meta: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.metadata ?? {})) meta[`x-amz-meta-${k.toLowerCase()}`] = v;
    return this.tried(`PUT ${key}`, TRANSFER, opts.signal, async (signal) => {
      const headers = { 'content-type': opts.contentType, ...meta };
      const res = await this.send('PUT', key, { body: bytes, headers, signal });
      if (!res.ok) await this.fail(res, `PUT ${key}`);
      return { key, size: bytes.byteLength, contentType: opts.contentType, ...(res.headers.get('etag') ? { etag: res.headers.get('etag')!.replace(/"/g, '') } : {}) };
    });
  }

  /** A streamed PUT of the file, sent again whole when it fails in passing. */
  async putFile(key: string, path: string, opts: PutOptions & TransferOptions): Promise<StoredObject> {
    assertValidKey(key);
    return this.tried(`PUT ${key}`, TRANSFER, opts.signal, () => this.putFileOnce(key, path, opts));
  }

  /** One streamed PUT of the file: content-length from `stat`, the bytes read once as they are sent. */
  private async putFileOnce(key: string, path: string, opts: PutOptions & TransferOptions): Promise<StoredObject> {
    const { size } = await stat(path);
    const meta: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.metadata ?? {})) meta[`x-amz-meta-${k.toLowerCase()}`] = v;
    const idle = idleTimeout(this.timeoutMs);
    const file = createReadStream(path);
    async function* body() {
      for await (const chunk of file) {
        idle.touch();
        yield chunk as Uint8Array;
      }
    }
    try {
      const signal = opts.signal ? AbortSignal.any([opts.signal, idle.signal]) : idle.signal;
      const res = await this.send('PUT', key, { stream: { body: body(), length: size }, headers: { 'content-type': opts.contentType, ...meta }, signal, ...(opts.signal ? { cancel: opts.signal } : {}) });
      if (!res.ok) await this.fail(res, `PUT ${key}`);
      return { key, size, contentType: opts.contentType, ...(res.headers.get('etag') ? { etag: res.headers.get('etag')!.replace(/"/g, '') } : {}) };
    } finally {
      idle.stop();
      file.destroy();
    }
  }

  /** A streamed GET to a file, asked for again whole when it fails in passing. */
  async getToFile(key: string, path: string, opts: TransferOptions = {}): Promise<StoredObject> {
    assertValidKey(key);
    return this.tried(`GET ${key}`, TRANSFER, opts.signal, () => this.getToFileOnce(key, path, opts));
  }

  /**
   * One streamed GET piped to `path`. The bytes go to a temporary file beside
   * it, renamed into place only when complete; a failure removes it.
   */
  private async getToFileOnce(key: string, path: string, opts: TransferOptions): Promise<StoredObject> {
    const idle = idleTimeout(this.timeoutMs);
    const part = `${path}.part-${randomUUID().slice(0, 8)}`;
    try {
      await mkdir(dirname(path), { recursive: true });
      const signal = opts.signal ? AbortSignal.any([opts.signal, idle.signal]) : idle.signal;
      const res = await this.send('GET', key, { signal, ...(opts.signal ? { cancel: opts.signal } : {}) });
      if (!res.ok) await this.fail(res, `GET ${key}`);
      let size = 0;
      let readFailed = false;
      async function* counted(source: AsyncIterable<Uint8Array>) {
        try {
          for await (const chunk of source) {
            idle.touch();
            size += chunk.byteLength;
            yield chunk;
          }
        } catch (err) {
          readFailed = true;
          throw err;
        }
      }
      try {
        const source: AsyncIterable<Uint8Array> = res.body ?? (async function* () {})();
        await pipeline(source, counted, createWriteStream(part));
        const length = res.headers.get('content-length');
        if (length !== null && !res.headers.get('content-encoding') && Number(length) !== size) {
          readFailed = true;
          throw new Error(`the body ended after ${size} of ${length} bytes`);
        }
        await rename(part, path);
      } catch (err) {
        await rm(part, { force: true });
        if (opts.signal?.aborted) throw cancelled(`GET ${key}`, err);
        // A local write failure (a full disk) is not the storage's: it surfaces as it is.
        if (!readFailed) throw err;
        throw new ProviderError('s3', `GET ${key}: HTTP ${res.status}, then reading the response failed: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err, status: res.status });
      }
      const modified = res.headers.get('last-modified');
      return {
        key,
        size,
        contentType: res.headers.get('content-type') ?? 'application/octet-stream',
        ...(res.headers.get('etag') ? { etag: res.headers.get('etag')!.replace(/"/g, '') } : {}),
        ...(modified ? { lastModified: new Date(modified) } : {}),
      };
    } finally {
      idle.stop();
    }
  }

  async get(key: string, opts: TransferOptions = {}): Promise<Uint8Array> {
    assertValidKey(key);
    return this.tried(`GET ${key}`, TRANSFER, opts.signal, async (signal) => {
      const res = await this.send('GET', key, { signal });
      if (!res.ok) await this.fail(res, `GET ${key}`);
      return new Uint8Array(await this.read(res, `GET ${key}`, (r) => r.arrayBuffer()));
    });
  }

  /**
   * One GET with a signed Range header, its body handed on as it arrives (never held whole). The store must answer
   * 206 with the range asked (its Content-Range is checked); a store that ignores the header (200) is refused rather
   * than streamed whole. Waiting on the store longer than the timeout cuts the read off; a reader that is slow to take
   * the bytes does not count as waiting. Destroying the body aborts the request. It is asked for again while no byte of
   * it has been handed on: a video on a page failed at one 503 (KI-970).
   */
  async getRange(key: string, start: number, end: number, opts: TransferOptions = {}): Promise<StoredRange> {
    assertValidKey(key);
    const what = `GET ${key} bytes ${start}-${end}`;
    const refused = rangeRefusal('s3', key, start, end);
    if (refused) throw refused;
    return this.tried(what, RANGE, opts.signal, () => this.getRangeOnce(what, key, start, end, opts));
  }

  private async getRangeOnce(
    what: string, key: string, start: number, end: number, opts: TransferOptions,
  ): Promise<StoredRange> {
    const idle = idleTimeout(this.timeoutMs);
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, idle.signal, ...(opts.signal ? [opts.signal] : [])]);
    let handedOn = false;
    try {
      const res = await this.send('GET', key, { headers: { range: `bytes=${start}-${end}` }, signal, ...(opts.signal ? { cancel: opts.signal } : {}) });
      if (res.status !== 206) {
        // An empty object has no byte to send: a store may answer its range with 200 and nothing.
        if (res.status === 200 && res.headers.get('content-length') === '0') {
          await res.body?.cancel();
          throw rangeRefusal('s3', key, start, end, 0)!;
        }
        if (!res.ok) await this.fail(res, what);
        await res.body?.cancel();
        throw new ProviderError('s3', `${what}: HTTP ${res.status}, not 206: the store ignored the range`, false, { status: res.status });
      }
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
      const sent = range ? { start: Number(range[1]), end: Number(range[2]), size: Number(range[3]) } : null;
      if (!sent || sent.start !== start || sent.end !== Math.min(end, sent.size - 1)) {
        await res.body?.cancel();
        throw new ProviderError('s3', `${what}: HTTP 206 with Content-Range "${res.headers.get('content-range') ?? ''}", not the range asked`, true, { status: 206 });
      }
      const length = sent.end - sent.start + 1;
      const source: AsyncIterable<Uint8Array> = res.body ?? (async function* () {})();
      async function* bytes() {
        let read = 0;
        try {
          idle.touch();
          for await (const chunk of source) {
            idle.stop();
            read += chunk.byteLength;
            if (read > length) throw new Error(`the body ran past the ${length} bytes of the range`);
            yield chunk;
            idle.touch();
          }
          if (read !== length) throw new Error(`the body ended after ${read} of ${length} bytes`);
        } catch (err) {
          if (opts.signal?.aborted) throw cancelled(what, err);
          throw new ProviderError('s3', `${what}: HTTP 206, then reading the response failed: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err, status: 206 });
        } finally {
          idle.stop();
        }
      }
      const chunks = bytes();
      const body = new Readable({
        read() {
          chunks.next().then(
            (next) => this.push(next.done ? null : next.value),
            (err: Error) => this.destroy(err),
          );
        },
        // A reader that stops early (a player seeking elsewhere) ends the request at once, even mid-wait.
        destroy(err, callback) {
          stop.abort();
          chunks.return(undefined).then(
            () => callback(err),
            () => callback(err),
          );
        },
      });
      handedOn = true;
      return { body, start: sent.start, end: sent.end, size: sent.size, contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
    } finally {
      if (!handedOn) {
        idle.stop();
        stop.abort();
      }
    }
  }

  async head(key: string, opts: TransferOptions = {}): Promise<StoredObject | null> {
    assertValidKey(key);
    const res = await this.tried(`HEAD ${key}`, LOOK, opts.signal, async (signal) => {
      const answer = await this.send('HEAD', key, { signal });
      if (!answer.ok && answer.status !== 404) await this.fail(answer, `HEAD ${key}`);
      return answer;
    });
    if (res.status === 404) return null;
    const modified = res.headers.get('last-modified');
    return {
      key,
      size: Number(res.headers.get('content-length') ?? 0),
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      ...(res.headers.get('etag') ? { etag: res.headers.get('etag')!.replace(/"/g, '') } : {}),
      ...(modified ? { lastModified: new Date(modified) } : {}),
    };
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    await this.tried(`DELETE ${key}`, LOOK, undefined, async (signal) => {
      const res = await this.send('DELETE', key, { signal });
      if (!res.ok && res.status !== 404) await this.fail(res, `DELETE ${key}`);
    });
  }

  async list(prefix: string): Promise<StoredObject[]> {
    const out: StoredObject[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) };
      const xml = await this.tried(`LIST ${prefix}`, TRANSFER, undefined, async (signal) => {
        const res = await this.send('GET', null, { query, signal });
        if (!res.ok) await this.fail(res, `LIST ${prefix}`);
        return this.read(res, `LIST ${prefix}`, (r) => r.text());
      });
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const c = m[1]!;
        const modified = tag(c, 'LastModified');
        out.push({
          key: decodeXml(tag(c, 'Key') ?? ''),
          size: Number(tag(c, 'Size') ?? 0),
          contentType: 'application/octet-stream',
          ...(tag(c, 'ETag') ? { etag: decodeXml(tag(c, 'ETag')!).replace(/"/g, '') } : {}),
          ...(modified ? { lastModified: new Date(modified) } : {}),
        });
      }
      token = tag(xml, 'IsTruncated') === 'true' ? decodeXml(tag(xml, 'NextContinuationToken') ?? '') || undefined : undefined;
    } while (token);
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  async getSignedUrl(key: string, opts: SignedUrlOptions = {}): Promise<string> {
    assertValidKey(key);
    const { host, path } = this.target(key);
    return presignUrl({
      method: opts.method ?? 'GET',
      host,
      path,
      protocol: this.endpoint.protocol,
      region: this.opts.region,
      accessKeyId: this.opts.accessKeyId,
      secretAccessKey: this.opts.secretAccessKey,
      date: this.now(),
      expiresInSec: opts.expiresInSec ?? this.opts.signedUrlTtlSec ?? 3600,
    });
  }
}
