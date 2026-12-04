import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { assertValidKey, rangeRefusal, type PutOptions, type SignedUrlOptions, type StorageProvider, type StoredObject, type StoredRange, type TransferOptions } from '../storage.ts';
import { ProviderError } from '../types.ts';
import { mockInfo } from './common.ts';

interface Entry {
  body: Uint8Array;
  contentType: string;
  metadata: Record<string, string>;
  etag: string;
  lastModified: Date;
}

/** A missing object fails as it does on S3: a ProviderError with status 404, not retryable. */
const notFound = (key: string) => new ProviderError('mock', `GET ${key}: object not found (MOCK storage, in memory)`, false, { status: 404 });
/** A transfer the caller cancelled, as on S3. */
const cancelled = (what: string, cause: unknown) => new ProviderError('mock', `${what}: cancelled`, false, { cause });

/**
 * MOCK storage: in-memory, per process. Contents vanish on restart. Signed
 * URLs use a `mock-storage://` scheme that no browser can fetch, so nothing
 * pretends to be durably stored.
 */
export class MockStorageProvider implements StorageProvider {
  readonly info = mockInfo('STORAGE');
  private readonly objects = new Map<string, Entry>();

  async put(key: string, body: Uint8Array | string, opts: PutOptions): Promise<StoredObject> {
    assertValidKey(key);
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
    const entry: Entry = {
      body: bytes,
      contentType: opts.contentType,
      metadata: { ...opts.metadata },
      etag: createHash('md5').update(bytes).digest('hex'),
      lastModified: new Date(),
    };
    this.objects.set(key, entry);
    return this.describe(key, entry);
  }

  async get(key: string): Promise<Uint8Array> {
    assertValidKey(key);
    const entry = this.objects.get(key);
    if (!entry) throw notFound(key);
    return new Uint8Array(entry.body);
  }

  /** A slice of the object in memory, as a stream (the range checked as on S3). */
  async getRange(key: string, start: number, end: number, opts: TransferOptions = {}): Promise<StoredRange> {
    assertValidKey(key);
    const notRange = rangeRefusal('mock', key, start, end);
    if (notRange) throw notRange;
    if (opts.signal?.aborted) throw cancelled(`GET ${key} bytes ${start}-${end}`, opts.signal.reason);
    const entry = this.objects.get(key);
    if (!entry) throw notFound(key);
    const size = entry.body.byteLength;
    const refused = rangeRefusal('mock', key, start, end, size);
    if (refused) throw refused;
    const last = Math.min(end, size - 1);
    return { body: Readable.from([Buffer.from(entry.body.subarray(start, last + 1))], { objectMode: false }), start, end: last, size, contentType: entry.contentType };
  }

  /** The mock keeps objects in memory, so it reads the file whole. */
  async putFile(key: string, path: string, opts: PutOptions & TransferOptions): Promise<StoredObject> {
    assertValidKey(key);
    if (opts.signal?.aborted) throw cancelled(`PUT ${key}`, opts.signal.reason);
    let bytes: Uint8Array;
    try {
      bytes = await readFile(path, opts.signal ? { signal: opts.signal } : {});
    } catch (err) {
      if (opts.signal?.aborted) throw cancelled(`PUT ${key}`, err);
      throw err;
    }
    return this.put(key, bytes, { contentType: opts.contentType, ...(opts.metadata ? { metadata: opts.metadata } : {}) });
  }

  /**
   * As on S3: the bytes go to a temporary file beside `path`, renamed into
   * place only when complete; a failure removes it and leaves `path` as it was.
   */
  async getToFile(key: string, path: string, opts: TransferOptions = {}): Promise<StoredObject> {
    assertValidKey(key);
    if (opts.signal?.aborted) throw cancelled(`GET ${key}`, opts.signal.reason);
    const entry = this.objects.get(key);
    if (!entry) throw notFound(key);
    await mkdir(dirname(path), { recursive: true });
    const part = `${path}.part-${randomUUID().slice(0, 8)}`;
    try {
      await writeFile(part, entry.body, opts.signal ? { signal: opts.signal } : {});
      opts.signal?.throwIfAborted();
      await rename(part, path);
    } catch (err) {
      await rm(part, { force: true });
      if (opts.signal?.aborted) throw cancelled(`GET ${key}`, err);
      throw err;
    }
    return this.describe(key, entry);
  }

  async head(key: string): Promise<StoredObject | null> {
    assertValidKey(key);
    const entry = this.objects.get(key);
    return entry ? this.describe(key, entry) : null;
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    this.objects.delete(key);
  }

  async list(prefix: string): Promise<StoredObject[]> {
    return [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => this.describe(key, entry));
  }

  async getSignedUrl(key: string, opts: SignedUrlOptions = {}): Promise<string> {
    assertValidKey(key);
    const expires = Math.floor(Date.now() / 1000) + (opts.expiresInSec ?? 3600);
    return `mock-storage://${key}?method=${opts.method ?? 'GET'}&expires=${expires}`;
  }

  private describe(key: string, e: Entry): StoredObject {
    return { key, size: e.body.byteLength, contentType: e.contentType, etag: e.etag, lastModified: e.lastModified };
  }
}
