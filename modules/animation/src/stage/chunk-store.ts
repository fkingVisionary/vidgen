import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Database } from '@docengine/database';
import { partSaved } from '@docengine/pipeline';
import { ProviderError, noSuchObject, type StorageProvider } from '@docengine/providers';
import type { ChunkManifest, ChunkStore } from '@docengine/render';

/**
 * Where a story render keeps the chunks of its silent picture between
 * attempts (docs/design/RENDER_RESUME.md, KI-23): the project storage, under
 * `render-chunks/<renderId>/<digest>.mp4` with its manifest beside it,
 * written after it. They are deleted when the render's MP4 is stored. A
 * render that failed keeps them, so Retry on its job takes the parts already
 * made; the sweep clears them after CHUNK_TTL_MS when nobody comes back.
 */

export const CHUNK_PREFIX = 'render-chunks';
/** How long the chunks of a render that never finished are kept (when no job of it is queued or running). */
export const CHUNK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const chunkKey = (renderId: string, digest: string, ext: 'mp4' | 'json') => `${CHUNK_PREFIX}/${renderId}/${digest}.${ext}`;

const isAbort = (err: unknown, signal?: AbortSignal) => signal?.aborted === true || (err instanceof Error && err.name === 'AbortError');

/**
 * The render's chunks in the storage. A chunk that is not there, or not whole, is rendered again. A storage that does
 * not answer is an error (KI-970): read as "not stored", it had parts drawn again that were there all along.
 */
export function storageChunkStore(storage: StorageProvider, renderId: string): ChunkStore {
  return {
    async fetch(digest, file, signal) {
      try {
        const opts = signal ? { signal } : {};
        const noted = await storage.get(chunkKey(renderId, digest, 'json'), opts);
        const manifest = JSON.parse(new TextDecoder().decode(noted)) as ChunkManifest;
        if (storage.getToFile) await storage.getToFile(chunkKey(renderId, digest, 'mp4'), file, opts);
        else {
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, await storage.get(chunkKey(renderId, digest, 'mp4'), opts));
        }
        return manifest;
      } catch (err) {
        if (isAbort(err, signal) || (err instanceof ProviderError && !noSuchObject(err))) throw err;
        return null;
      }
    },
    async save(file, manifest, signal) {
      const metadata = { render: renderId, chunk: manifest.digest };
      if (storage.putFile) await storage.putFile(chunkKey(renderId, manifest.digest, 'mp4'), file, { contentType: 'video/mp4', metadata, ...(signal ? { signal } : {}) });
      else await storage.put(chunkKey(renderId, manifest.digest, 'mp4'), await readFile(file), { contentType: 'video/mp4', metadata });
      signal?.throwIfAborted();
      await storage.put(chunkKey(renderId, manifest.digest, 'json'), JSON.stringify(manifest), { contentType: 'application/json', metadata });
      // KI-970: only now is it a part that the next attempt goes on from.
      partSaved();
    },
  };
}

/** Deletes every chunk object of a render; returns how many there were. */
export async function deleteChunks(storage: StorageProvider, renderId: string): Promise<number> {
  const objects = await storage.list(`${CHUNK_PREFIX}/${renderId}/`);
  for (const o of objects) await storage.delete(o.key).catch(() => undefined);
  return objects.length;
}

/**
 * Deletes the chunk objects older than `ttlMs` of every render that has no
 * ANIMATION_RENDER job queued or running (a worker that died on its last
 * attempt, a cancelled job, an episode stopped mid-render). A render still
 * waiting for its next attempt keeps its chunks, however old.
 */
export async function sweepChunks(db: Database, storage: StorageProvider, opts: { now?: Date; ttlMs?: number } = {}): Promise<{ deleted: number; renders: string[] }> {
  const now = (opts.now ?? new Date()).getTime();
  const ttl = opts.ttlMs ?? CHUNK_TTL_MS;
  const old = (await storage.list(`${CHUNK_PREFIX}/`)).filter((o) => o.lastModified && now - o.lastModified.getTime() > ttl);
  if (!old.length) return { deleted: 0, renders: [] };
  const active = new Set(
    (
      await db.$queryRaw<{ render_id: string | null }[]>`
        SELECT DISTINCT input->>'renderId' AS render_id FROM jobs WHERE type = 'ANIMATION_RENDER' AND status IN ('QUEUED', 'RUNNING')`
    ).flatMap((r) => (r.render_id ? [r.render_id] : [])),
  );
  let deleted = 0;
  const renders = new Set<string>();
  for (const o of old) {
    const renderId = o.key.slice(CHUNK_PREFIX.length + 1).split('/')[0] ?? '';
    if (!renderId || active.has(renderId)) continue;
    await storage.delete(o.key).catch(() => undefined);
    deleted++;
    renders.add(renderId);
  }
  return { deleted, renders: [...renders].sort() };
}
