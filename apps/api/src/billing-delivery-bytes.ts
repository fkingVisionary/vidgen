import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { StorageProvider } from '@docengine/providers';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseRange } from './media.ts';
import { unavailable } from './studio-review-delivery.ts';

export const Digest = z.string().regex(/^[a-f0-9]{64}$/);
export const FileProof = z.object({
  id: z.uuid(), key: z.string().min(1), size: z.number().int().positive(), checksum: Digest,
});
export type FileProof = z.infer<typeof FileProof>;
export const MasterProof = FileProof.extend({ blocks: z.array(Digest).nonempty() });
type MasterProof = z.infer<typeof MasterProof>;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// One proof per MiB lets a browser seek without downloading a whole feature on each Range request.
// Every block is authenticated before any of it can leave the API, including the first and last partial ranges.
const BLOCK = 1024 * 1024;
async function* blocks(storage: StorageProvider, file: FileProof, start: number, end: number, signal?: AbortSignal) {
  const { body } = await storage.getRange(file.key, start, end, signal ? { signal } : undefined).catch(() => { throw unavailable(); });
  let remaining = end - start + 1;
  let buffer = Buffer.allocUnsafe(Math.min(BLOCK, remaining));
  let offset = 0;
  for await (const chunk of body) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (bytes.length > remaining) throw unavailable();
    for (let pos = 0; pos < bytes.length;) {
      const count = bytes.copy(buffer, offset, pos, pos + buffer.length - offset);
      pos += count;
      offset += count;
      remaining -= count;
      if (offset === buffer.length) {
        yield buffer;
        buffer = Buffer.allocUnsafe(Math.min(BLOCK, remaining));
        offset = 0;
      }
    }
  }
  if (remaining) throw unavailable();
}

async function checkSize(storage: StorageProvider, file: FileProof) {
  const head = await storage.head(file.key).catch(() => null);
  if (head?.size !== file.size) throw unavailable();
}

export async function proveMaster(storage: StorageProvider, file: FileProof, stage?: (block: Buffer) => Promise<void>): Promise<MasterProof> {
  await checkSize(storage, file);
  const hash = createHash('sha256');
  const hashes = [];
  for await (const chunk of blocks(storage, file, 0, file.size - 1)) {
    hash.update(chunk);
    hashes.push(sha(chunk));
    if (stage) await stage(chunk);
  }
  if (hash.digest('hex') !== file.checksum) throw unavailable();
  return { ...file, blocks: hashes };
}

/** Small private sidecars only. Packaging predates thumbnail checksums, so compute them at attachment. */
export async function sidecar(storage: StorageProvider, key: string, size: number, checksum: string | null) {
  if (!Number.isSafeInteger(size) || size <= 0 || size > 16 * BLOCK) throw unavailable();
  const head = await storage.head(key).catch(() => null);
  if (head?.size !== size) throw unavailable();
  const data = Buffer.from(await storage.get(key).catch(() => { throw unavailable(); }));
  const digest = sha(data);
  if (data.length !== size || (checksum !== null && checksum !== digest)) throw unavailable();
  return { data, checksum: digest };
}

export async function sendMaster(req: FastifyRequest, reply: FastifyReply, storage: StorageProvider, file: MasterProof, filename?: string) {
  const control = new AbortController();
  reply.raw.once('close', () => control.abort());
  await checkSize(storage, file);
  const ask = parseRange(req.headers.range, file.size);
  if (ask.kind === 'unsatisfiable') return reply.code(416).header('content-range', 'bytes */' + file.size).send();
  const [start, end] = ask.kind === 'range' ? [ask.start, ask.end] : [0, file.size - 1];
  const first = Math.floor(start / BLOCK) * BLOCK;
  const last = Math.min(file.size, Math.ceil((end + 1) / BLOCK) * BLOCK) - 1;
  async function* verified() {
    let pos = first;
    for await (const chunk of blocks(storage, file, first, last, control.signal)) {
      if (sha(chunk) !== file.blocks[pos / BLOCK]) throw unavailable();
      yield chunk.subarray(Math.max(0, start - pos), end - pos + 1);
      pos += chunk.length;
    }
  }
  // Fail a missing or replaced first block before sending the status or attachment headers.
  const stream = verified();
  const firstChunk = req.method === 'HEAD' ? null : await stream.next();
  if (firstChunk?.done) throw unavailable();
  reply.type('video/mp4').header('accept-ranges', 'bytes').header('content-length', end - start + 1);
  if (filename) reply.header('content-disposition', 'attachment; filename="' + filename + '"');
  if (ask.kind === 'range') reply.code(206).header('content-range', 'bytes ' + start + '-' + end + '/' + file.size);
  if (!firstChunk) return reply.send();
  const body = Readable.from((async function* () {
    try { yield firstChunk.value; yield* stream; } finally { await stream.return(); }
  })(), { objectMode: false });
  return reply.send(body);
}
