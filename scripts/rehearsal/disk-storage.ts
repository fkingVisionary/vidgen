import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { ProviderError, assertValidKey, rangeRefusal, type PutOptions, type SignedUrlOptions, type StorageProvider, type StoredObject, type StoredRange, type TransferOptions } from '../../packages/providers/src/index.ts';

/**
 * The rehearsal's storage (scripts/rehearsal): the app's MOCK storage keeps objects in memory, so they vanish when the
 * server restarts, which production's S3 bucket does not; a deploy mid-render cannot be rehearsed on it. This keeps the
 * same objects in a directory instead. It reports itself as MOCK (nothing leaves the machine), behaves as the MOCK
 * store does (404 for a missing object, 416 for a range past the end, the bytes renamed into place only when complete)
 * and streams files as S3 does. A rehearsal device, never wired into the app.
 *
 * `durable`: it reports itself as durable storage (name rehearsal-disk, not MOCK), which it is: the voice refuses a
 * voice that is not MOCK on MOCK storage ("would lose paid audio on restart"), so the scripted voice (scripted-voice.ts)
 * needs it. Still nothing leaves the machine.
 */
export const REHEARSAL_DISK = 'rehearsal-disk';

export class DiskStorage implements StorageProvider {
  readonly info: { kind: 'STORAGE'; name: string; mock: boolean; rates: [] };

  constructor(
    private readonly root: string,
    o: { durable?: boolean } = {},
  ) {
    this.info = { kind: 'STORAGE', name: o.durable ? REHEARSAL_DISK : 'mock', mock: !o.durable, rates: [] };
  }

  private path(key: string): string {
    assertValidKey(key);
    return join(this.root, 'objects', ...key.split('/'));
  }

  private meta(key: string): string {
    return `${this.path(key)}.__meta.json`;
  }

  private notFound(key: string): ProviderError {
    return new ProviderError('mock', `GET ${key}: object not found (MOCK storage, on disk)`, false, { status: 404 });
  }

  private async write(key: string, from: { bytes: Uint8Array } | { file: string }, opts: PutOptions): Promise<StoredObject> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    const part = `${path}.part-${randomUUID().slice(0, 8)}`;
    if ('bytes' in from) await writeFile(part, from.bytes);
    else await copyFile(from.file, part);
    const bytes = await readFile(part);
    const etag = createHash('md5').update(bytes).digest('hex');
    await writeFile(this.meta(key), JSON.stringify({ contentType: opts.contentType, metadata: opts.metadata ?? {}, etag }));
    await rename(part, path);
    return this.describe(key);
  }

  async put(key: string, body: Uint8Array | string, opts: PutOptions): Promise<StoredObject> {
    return this.write(key, { bytes: typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body) }, opts);
  }

  async get(key: string): Promise<Uint8Array> {
    try {
      return new Uint8Array(await readFile(this.path(key)));
    } catch {
      throw this.notFound(key);
    }
  }

  async getRange(key: string, start: number, end: number, opts: TransferOptions = {}): Promise<StoredRange> {
    const notRange = rangeRefusal('mock', key, start, end);
    if (notRange) throw notRange;
    if (opts.signal?.aborted) throw new ProviderError('mock', `GET ${key}: cancelled`, false);
    const head = await this.head(key);
    if (!head) throw this.notFound(key);
    const refused = rangeRefusal('mock', key, start, end, head.size);
    if (refused) throw refused;
    const last = Math.min(end, head.size - 1);
    return { body: createReadStream(this.path(key), { start, end: last }), start, end: last, size: head.size, contentType: head.contentType };
  }

  async putFile(key: string, path: string, opts: PutOptions & TransferOptions): Promise<StoredObject> {
    if (opts.signal?.aborted) throw new ProviderError('mock', `PUT ${key}: cancelled`, false);
    return this.write(key, { file: path }, opts);
  }

  async getToFile(key: string, path: string, opts: TransferOptions = {}): Promise<StoredObject> {
    if (opts.signal?.aborted) throw new ProviderError('mock', `GET ${key}: cancelled`, false);
    const head = await this.head(key);
    if (!head) throw this.notFound(key);
    await mkdir(dirname(path), { recursive: true });
    const part = `${path}.part-${randomUUID().slice(0, 8)}`;
    try {
      await copyFile(this.path(key), part);
      await rename(part, path);
    } catch (err) {
      await rm(part, { force: true });
      throw err;
    }
    return head;
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      return await this.describe(key);
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
    await rm(this.meta(key), { force: true });
  }

  async list(prefix: string): Promise<StoredObject[]> {
    const base = join(this.root, 'objects');
    const out: StoredObject[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (!e.name.endsWith('.__meta.json') && !e.name.includes('.part-')) {
          const key = relative(base, p).split(sep).join('/');
          if (key.startsWith(prefix)) out.push(await this.describe(key));
        }
      }
    };
    await walk(base);
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  async getSignedUrl(key: string, opts: SignedUrlOptions = {}): Promise<string> {
    assertValidKey(key);
    const expires = Math.floor(Date.now() / 1000) + (opts.expiresInSec ?? 3600);
    return `mock-storage://${key}?method=${opts.method ?? 'GET'}&expires=${expires}`;
  }

  private async describe(key: string): Promise<StoredObject> {
    const s = await stat(this.path(key));
    const m = JSON.parse(await readFile(this.meta(key), 'utf8')) as { contentType: string; etag: string };
    return { key, size: s.size, contentType: m.contentType, etag: m.etag, lastModified: s.mtime };
  }
}
