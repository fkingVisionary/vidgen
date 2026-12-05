import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { ChunkManifest } from '@docengine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { CHUNK_PREFIX, CHUNK_TTL_MS, chunkKey, deleteChunks, storageChunkStore, sweepChunks } from './chunk-store.ts';

/**
 * The story render's chunk store (KI-23, docs/design/RENDER_RESUME.md) on the mock storage and the test database: a
 * chunk is found only with its manifest, a render's chunks are deleted together, and the sweep deletes only old
 * chunks of renders no job will resume.
 */

const db = useTestDatabase();
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const manifestOf = (digest: string, bytes: number): ChunkManifest => ({ format: 'render-chunk.1', digest, fromFrame: 0, toFrame: 29, frames: 30, bytes, sha256: 'x'.repeat(64), run: 'run-1' });

async function chunkFile(name: string, body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'chunk-store-'));
  dirs.push(dir);
  const file = join(dir, name);
  await writeFile(file, body);
  return file;
}

describe('the render chunk store (mock storage, real database)', () => {
  it('stores a chunk then its manifest; finds it only with its manifest; deletes a render\'s chunks together', async () => {
    const { storage } = createProviders(ALL_MOCK);
    const store = storageChunkStore(storage, 'render-a');
    const file = await chunkFile('a.mp4', 'chunk bytes');
    await store.save(file, manifestOf('d1', 11));
    expect((await storage.list(`${CHUNK_PREFIX}/render-a/`)).map((o) => o.key)).toEqual([chunkKey('render-a', 'd1', 'json'), chunkKey('render-a', 'd1', 'mp4')]);

    const back = join(dirs[0]!, 'back.mp4');
    expect(await store.fetch('d1', back)).toEqual(manifestOf('d1', 11));
    expect(await readFile(back, 'utf8')).toBe('chunk bytes');
    // Not stored, or its file without its manifest (an upload cut off before the manifest): not there.
    expect(await store.fetch('d2', join(dirs[0]!, 'none.mp4'))).toBeNull();
    await storage.put(chunkKey('render-a', 'd3', 'mp4'), 'half', { contentType: 'video/mp4' });
    expect(await store.fetch('d3', join(dirs[0]!, 'half.mp4'))).toBeNull();
    // A manifest whose file is gone: not there either (it is rendered again).
    await storage.put(chunkKey('render-a', 'd4', 'json'), JSON.stringify(manifestOf('d4', 4)), { contentType: 'application/json' });
    expect(await store.fetch('d4', join(dirs[0]!, 'gone.mp4'))).toBeNull();

    // Another render's chunks are left alone.
    await storageChunkStore(storage, 'render-b').save(file, manifestOf('d1', 11));
    expect(await deleteChunks(storage, 'render-a')).toBe(4);
    expect(await storage.list(`${CHUNK_PREFIX}/render-a/`)).toEqual([]);
    expect(await storage.list(`${CHUNK_PREFIX}/render-b/`)).toHaveLength(2);
  });

  it('sweeps the chunks older than the TTL of renders no job will resume, and keeps a render whose job waits', async () => {
    const { storage } = createProviders(ALL_MOCK);
    const file = await chunkFile('c.mp4', 'chunk');
    const project = await db.project.create({ data: { slug: `chunks-${randomUUID().slice(0, 8)}`, title: 'Chunks', topic: 'A test film' } });
    const waiting = randomUUID();
    const done = randomUUID();
    const cancelled = randomUUID();
    await db.job.create({ data: { projectId: project.id, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 1, input: { renderId: waiting } } });
    await db.job.create({ data: { projectId: project.id, type: 'ANIMATION_RENDER', status: 'CANCELLED', phaseSeq: 1, input: { renderId: cancelled } } });
    for (const id of [waiting, done, cancelled]) await storageChunkStore(storage, id).save(file, manifestOf('d1', 5));

    // Within the TTL nothing goes.
    expect(await sweepChunks(db, storage)).toEqual({ deleted: 0, renders: [] });
    // Past it: the chunks of the render with no job and of the cancelled one go; the queued one's stay, however old.
    const later = new Date(Date.now() + CHUNK_TTL_MS + 60_000);
    expect(await sweepChunks(db, storage, { now: later })).toEqual({ deleted: 4, renders: [cancelled, done].sort() });
    expect((await storage.list(`${CHUNK_PREFIX}/`)).map((o) => o.key)).toEqual([chunkKey(waiting, 'd1', 'json'), chunkKey(waiting, 'd1', 'mp4')]);
  });
});
