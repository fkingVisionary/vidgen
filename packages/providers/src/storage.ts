import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { AssetKind } from '@docengine/core';
import { ProviderError, type ProviderInfo } from './types.ts';

export interface PutOptions {
  contentType: string;
  metadata?: Record<string, string>;
}

export interface StoredObject {
  key: string;
  size: number;
  contentType: string;
  etag?: string;
  lastModified?: Date;
}

/** Options of a transfer. */
export interface TransferOptions {
  /**
   * Cancels the transfer: it rejects with a ProviderError saying "cancelled",
   * not retryable, and a download leaves no file behind.
   */
  signal?: AbortSignal;
}

export interface SignedUrlOptions {
  /** Default 3600. */
  expiresInSec?: number;
  method?: 'GET' | 'PUT';
  contentType?: string;
}

/** A byte range of a stored object (getRange), its bytes streamed. */
export interface StoredRange {
  /**
   * The bytes from `start` to `end`, streamed as they arrive from the store. The reader consumes it or destroys it;
   * destroying it stops the read. It errors if the store sends fewer or more bytes than the range holds.
   */
  body: Readable;
  /** The first byte sent (inclusive). */
  start: number;
  /** The last byte sent (inclusive): the one asked for, or the object's last byte when that comes first. */
  end: number;
  /** The whole object's size in bytes. */
  size: number;
  contentType: string;
}

/**
 * Object storage. Designed for S3-compatible services (Cloudflare R2, AWS S3,
 * MinIO). The browser only ever receives short-lived signed URLs — never
 * credentials.
 */
export interface StorageProvider {
  readonly info: ProviderInfo;
  put(key: string, body: Uint8Array | string, opts: PutOptions & TransferOptions): Promise<StoredObject>;
  /** The object's bytes. One that is not there fails with status 404 (`noSuchObject`); other failures are the store's. */
  get(key: string, opts?: TransferOptions): Promise<Uint8Array>;
  /**
   * Bytes `start` to `end` of an object, both inclusive as in an HTTP range, streamed and never read whole into memory
   * (the in-memory mock slices its copy). An `end` past the object's last byte reads to the last byte, as HTTP does.
   * The size comes from head(). A range that starts past the last byte (every range of an empty object), or that is
   * not a range (negative, fractional, or ending before it starts), fails as a ProviderError with status 416 before
   * any byte is read; a missing object as get() does (status 404); neither is retryable.
   */
  getRange(key: string, start: number, end: number, opts?: TransferOptions): Promise<StoredRange>;
  head(key: string, opts?: TransferOptions): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<StoredObject[]>;
  getSignedUrl(key: string, opts?: SignedUrlOptions): Promise<string>;
  /**
   * Upload a local file in one streamed request, never holding it in memory
   * (the in-memory mock excepted). No multipart and no resume: a failed
   * upload is retried whole.
   * Optional so that test doubles written before it still type-check; the
   * S3 and mock providers implement it. `fileStorage()` asserts it is there.
   */
  putFile?(key: string, path: string, opts: PutOptions & TransferOptions): Promise<StoredObject>;
  /**
   * Download an object to a local file in one streamed request (parent
   * directories are created). The file appears only once complete; a failed
   * download leaves nothing behind and is retried whole.
   */
  getToFile?(key: string, path: string, opts?: TransferOptions): Promise<StoredObject>;
}

/** Storage that streams whole files to and from local disk. */
export type FileStorageProvider = StorageProvider & Required<Pick<StorageProvider, 'putFile' | 'getToFile'>>;

/** The storage, typed with its streamed file transfers; throws if it has none. */
export function fileStorage(storage: StorageProvider): FileStorageProvider {
  if (typeof storage.putFile !== 'function' || typeof storage.getToFile !== 'function') {
    throw new ProviderError(storage.info.name, 'this storage cannot stream files (putFile and getToFile)', false);
  }
  return storage as FileStorageProvider;
}

/**
 * Whether a read failed because the object is not there. Only that means "nothing saved": a store that did not answer
 * says nothing about what it holds, and work taken for missing is made, and paid for, again (KI-970).
 */
export const noSuchObject = (err: unknown): boolean => err instanceof ProviderError && err.status === 404;

/**
 * How long a file being stored may still take once its job was told to stop (KI-970). A stopping server closes itself
 * after 25 seconds (apps/api/src/worker.ts), and the job has to be handed back within them too.
 */
export const STORE_GRACE_MS = 15_000;

/**
 * The storage as one job uses it: its transfers end with the job (KI-970). Without a signal, a storage that did not
 * answer held a stopping worker for up to three minutes; the server was closed inside the call, the try stayed used and
 * the job waited out its lock. A read ends at once: the next try reads it again. A file being stored is given a moment
 * more (`graceMs`, counted from the stop): it is paid work, and a storage that is well takes it in a second or two. A
 * signal given with a call is used instead of these.
 */
export function storageUntil(storage: StorageProvider, stop: AbortSignal, graceMs = STORE_GRACE_MS): StorageProvider {
  const cut = new AbortController();
  const stopped = () => void setTimeout(() => cut.abort(stop.reason), graceMs).unref();
  if (stop.aborted) stopped();
  else stop.addEventListener('abort', stopped, { once: true });
  const [read, write] = [{ signal: stop }, { signal: cut.signal }];
  return {
    info: storage.info,
    put: (key, body, opts) => storage.put(key, body, { ...write, ...opts }),
    get: (key, opts) => storage.get(key, { ...read, ...opts }),
    getRange: (key, start, end, opts) => storage.getRange(key, start, end, { ...read, ...opts }),
    head: (key, opts) => storage.head(key, { ...read, ...opts }),
    delete: (key) => storage.delete(key),
    list: (prefix) => storage.list(prefix),
    getSignedUrl: (key, opts) => storage.getSignedUrl(key, opts),
    ...(storage.putFile && { putFile: (key, path, opts) => storage.putFile!(key, path, { ...write, ...opts }) }),
    ...(storage.getToFile && { getToFile: (key, path, opts) => storage.getToFile!(key, path, { ...read, ...opts }) }),
  };
}

/**
 * The ProviderError (status 416, not retryable) for a range getRange refuses: not a range at all, or one that starts
 * past the object's last byte (`size`, when it is known). Null when the range can be read.
 */
export function rangeRefusal(provider: string, key: string, start: number, end: number, size?: number): ProviderError | null {
  const isRange = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start;
  if (isRange && (size === undefined || start < size)) return null;
  const why = isRange ? `the object has ${size} bytes` : 'not a byte range';
  return new ProviderError(provider, `GET ${key} bytes ${start}-${end}: ${why}`, false, { status: 416 });
}

export class StorageKeyError extends Error {
  constructor(key: string, reason: string) {
    super(`Invalid storage key "${key}": ${reason}`);
    this.name = 'StorageKeyError';
  }
}

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;

export function assertValidKey(key: string): void {
  if (key.length === 0 || key.length > 1024) throw new StorageKeyError(key, 'length must be 1–1024');
  if (!KEY_PATTERN.test(key)) throw new StorageKeyError(key, 'only letters, digits, . _ - / allowed; no leading slash');
  if (key.split('/').some((part) => part === '..' || part === '.' || part === '')) {
    throw new StorageKeyError(key, 'empty, "." and ".." path segments are not allowed');
  }
}

/**
 * Canonical object key for a project asset:
 *   projects/{projectId}/{language | "shared"}/{kind}/{assetId}.{ext}
 * "shared" holds language-neutral assets (visuals, maps) reused by every language.
 */
export function buildAssetKey(parts: {
  projectId: string;
  language?: string | null;
  kind: AssetKind;
  assetId: string;
  ext: string;
}): string {
  const scope = parts.language ?? 'shared';
  const key = `projects/${parts.projectId}/${scope}/${parts.kind.toLowerCase()}/${parts.assetId}.${parts.ext.replace(/^\./, '')}`;
  assertValidKey(key);
  return key;
}

/** What a storage probe found. Never contains a secret. */
export interface StorageProbe {
  ok: boolean;
  /** Short and readable: what was written, read back and deleted, or the step that failed and why. */
  detail: string;
}

/** Probe objects live here and nowhere else. */
export const PROBE_PREFIX = 'healthchecks/';

/** The probe's streamed round trip: a few KB, sent and fetched as the episode files are. */
export const PROBE_FILE_BYTES = 4096;

/**
 * Whether storage really works, end to end: one tiny object put, head, get
 * and compare, delete; then a few KB streamed up and back down as the
 * episode pipeline moves its files (putFile: one streamed PUT with an
 * unsigned payload; getToFile), compared and deleted. Never throws; both
 * objects are deleted and the local scratch files removed even when a step
 * fails, and the detail names the step.
 */
export async function probeStorage(storage: StorageProvider): Promise<StorageProbe> {
  const id = randomUUID();
  const key = `${PROBE_PREFIX}probe-${id}.txt`;
  const fileKey = `${PROBE_PREFIX}probe-${id}.bin`;
  const body = `storage probe ${new Date().toISOString()}`;
  const started = performance.now();
  // Keys that may have been written: a failed put may still have written (e.g. a timeout after the upload).
  const written = new Set<string>();
  let scratch: string | undefined;
  let step = 'put';
  try {
    written.add(key);
    await storage.put(key, body, { contentType: 'text/plain' });
    step = 'head';
    if (!(await storage.head(key))) throw new Error('the object just written is not there');
    step = 'get';
    if (new TextDecoder().decode(await storage.get(key)) !== body) throw new Error('read back different bytes');
    step = 'delete';
    await storage.delete(key);
    written.delete(key);

    step = 'local scratch file';
    scratch = await mkdtemp(join(tmpdir(), 'storage-probe-'));
    const bytes = randomBytes(PROBE_FILE_BYTES);
    await writeFile(join(scratch, 'up.bin'), bytes);
    step = 'putFile';
    const files = fileStorage(storage);
    written.add(fileKey);
    await files.putFile(fileKey, join(scratch, 'up.bin'), { contentType: 'application/octet-stream' });
    step = 'getToFile';
    await files.getToFile(fileKey, join(scratch, 'down.bin'));
    if (!bytes.equals(await readFile(join(scratch, 'down.bin')))) throw new Error('read back different bytes');
    step = 'delete';
    await storage.delete(fileKey);
    written.delete(fileKey);
    return { ok: true, detail: `wrote, read back and deleted ${key}, then streamed ${PROBE_FILE_BYTES} bytes up and back as ${fileKey} and deleted it, in ${Math.round(performance.now() - started)} ms` };
  } catch (err) {
    return { ok: false, detail: `${step} failed: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    for (const k of written) await storage.delete(k).catch(() => undefined);
    if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}
