import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fileStorage, type StorageProvider } from '../storage.ts';
import { MockStorageProvider } from './storage.ts';

/** A disk that fills up: with `fullAfter` set, the next write stops after that many bytes and fails. */
const disk = vi.hoisted(() => ({ fullAfter: -1 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  const writeFile: typeof fs.writeFile = async (path, data, opts) => {
    if (disk.fullAfter < 0) return fs.writeFile(path, data, opts);
    const n = disk.fullAfter;
    disk.fullAfter = -1;
    await fs.writeFile(path, (data as Uint8Array).subarray(0, n));
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  return { ...fs, writeFile, default: { ...fs, writeFile } };
});

describe('MOCK storage file transfers', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mock-storage-test-'));
  });
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('putFile stores the file; getToFile writes it back, creating the directory', async () => {
    const storage = new MockStorageProvider();
    const bytes = new Uint8Array(Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256));
    await writeFile(join(dir, 'in.mp4'), bytes);
    const put = await storage.putFile('episodes/c1/master.mp4', join(dir, 'in.mp4'), { contentType: 'video/mp4', metadata: { cut: 'c1' } });
    expect(put).toMatchObject({ key: 'episodes/c1/master.mp4', size: 70_000, contentType: 'video/mp4' });
    expect(await storage.get('episodes/c1/master.mp4')).toEqual(bytes);

    await storage.put('episodes/c1/captions.vtt', 'WEBVTT\n', { contentType: 'text/vtt' });
    const got = await storage.getToFile('episodes/c1/captions.vtt', join(dir, 'a', 'b', 'captions.vtt'));
    expect(got).toMatchObject({ key: 'episodes/c1/captions.vtt', size: 7, contentType: 'text/vtt' });
    expect(await readFile(join(dir, 'a', 'b', 'captions.vtt'), 'utf8')).toBe('WEBVTT\n');
  });

  it('a missing object rejects as on S3 (status 404, not retryable) and writes nothing; keys are checked as for put', async () => {
    const storage = new MockStorageProvider();
    await expect(storage.getToFile('episodes/missing.mp4', join(dir, 'missing.mp4'))).rejects.toMatchObject({ name: 'ProviderError', status: 404, retryable: false, message: expect.stringMatching(/not found/) });
    await expect(readFile(join(dir, 'missing.mp4'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(storage.putFile('../escape.mp4', join(dir, 'in.mp4'), { contentType: 'video/mp4' })).rejects.toThrow(/Invalid storage key/);
  });

  it('getToFile renames the file into place once complete: a failed write keeps the file that was there and leaves no part file', async () => {
    const storage = new MockStorageProvider();
    const bytes = new Uint8Array(70_000).fill(7);
    await storage.put('episodes/c1/master.mp4', bytes, { contentType: 'video/mp4' });
    const out = join(dir, 'full', 'master.mp4');
    await mkdir(join(dir, 'full'), { recursive: true });
    await writeFile(out, 'the previous download');
    disk.fullAfter = 1000;
    await expect(storage.getToFile('episodes/c1/master.mp4', out)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await readFile(out, 'utf8')).toBe('the previous download');
    expect(await readdir(join(dir, 'full'))).toEqual(['master.mp4']);
    // With room on the disk it replaces the file whole.
    expect(await storage.getToFile('episodes/c1/master.mp4', out)).toMatchObject({ size: 70_000 });
    expect(await readFile(out)).toEqual(Buffer.from(bytes));
    expect(await readdir(join(dir, 'full'))).toEqual(['master.mp4']);
  });

  it('fileStorage() hands back a storage that streams files and refuses one that cannot', () => {
    const storage = new MockStorageProvider();
    expect(fileStorage(storage)).toBe(storage);
    // A test double written before the file transfers existed.
    const legacy: StorageProvider = { info: storage.info, put: storage.put.bind(storage), get: storage.get.bind(storage), getRange: storage.getRange.bind(storage), head: storage.head.bind(storage), delete: storage.delete.bind(storage), list: storage.list.bind(storage), getSignedUrl: storage.getSignedUrl.bind(storage) };
    expect(() => fileStorage(legacy)).toThrow(expect.objectContaining({ name: 'ProviderError', retryable: false, message: expect.stringContaining('cannot stream files') }));
  });
});
