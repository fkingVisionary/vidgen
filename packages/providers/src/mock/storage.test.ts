import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileStorage, type StorageProvider } from '../storage.ts';
import { MockStorageProvider } from './storage.ts';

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

  it('a missing object rejects and writes nothing; keys are checked as for put', async () => {
    const storage = new MockStorageProvider();
    await expect(storage.getToFile('episodes/missing.mp4', join(dir, 'missing.mp4'))).rejects.toThrow(/not found/);
    await expect(readFile(join(dir, 'missing.mp4'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(storage.putFile('../escape.mp4', join(dir, 'in.mp4'), { contentType: 'video/mp4' })).rejects.toThrow(/Invalid storage key/);
  });

  it('fileStorage() hands back a storage that streams files and refuses one that cannot', () => {
    const storage = new MockStorageProvider();
    expect(fileStorage(storage)).toBe(storage);
    // A test double written before the file transfers existed.
    const legacy: StorageProvider = { info: storage.info, put: storage.put.bind(storage), get: storage.get.bind(storage), head: storage.head.bind(storage), delete: storage.delete.bind(storage), list: storage.list.bind(storage), getSignedUrl: storage.getSignedUrl.bind(storage) };
    expect(() => fileStorage(legacy)).toThrow(expect.objectContaining({ name: 'ProviderError', retryable: false, message: expect.stringContaining('cannot stream files') }));
  });
});
