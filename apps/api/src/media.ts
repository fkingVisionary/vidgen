import type { Readable } from 'node:stream';
import type { StorageProvider } from '@docengine/providers';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** The same-origin URL a stored asset is played or shown from (the media route, GET /api/media/:id). */
export const mediaUrl = (assetId: string) => `/api/media/${assetId}`;

/**
 * What a Range header asks of an object of `size` bytes (RFC 9110 §14):
 * - `whole`: no header, a unit other than bytes, or a header that is not a byte-range set (each is ignored, as the
 *   RFC allows);
 * - `range`: the first range of the set the object can satisfy, both ends inclusive, the end clamped to its last
 *   byte. `bytes=N-` reads from N to the end and `bytes=-N` the last N bytes;
 * - `unsatisfiable`: no range of the set can be (each starts past the end, ends before it starts, or is the
 *   suffix -0; every range of an empty object), answered 416.
 *
 * A set of several ranges is answered with its first satisfiable range alone, as a single-part 206 whose
 * Content-Range says which bytes they are, never as multipart/byteranges and never as the whole object: a media
 * element asks for one range at a time, and the few clients that ask for several (download tools) read the
 * Content-Range and ask again for the rest. Answering the whole object instead would turn a stray multi-range
 * request into a download of an entire master over mobile data.
 */
export type RangeAsk = { kind: 'whole' } | { kind: 'range'; start: number; end: number } | { kind: 'unsatisfiable' };

const RANGE_SET = /^bytes\s*=\s*((?:\d*\s*-\s*\d*)(?:\s*,\s*\d*\s*-\s*\d*)*)$/i;
const RANGE_SPEC = /^(\d*)\s*-\s*(\d*)$/;

export function parseRange(header: string | undefined, size: number): RangeAsk {
  if (header === undefined) return { kind: 'whole' };
  const set = RANGE_SET.exec(header.trim());
  if (!set) return { kind: 'whole' };
  const specs = set[1]!.split(',').map((s) => RANGE_SPEC.exec(s.trim())!);
  // "bytes=-" (neither end) is no range spec at all.
  if (specs.some((m) => !m[1] && !m[2])) return { kind: 'whole' };
  for (const [, first, last] of specs) {
    // Positions beyond the safe integers cannot be satisfied by any object stored here (and would lose precision).
    const a = first ? Number(first) : null;
    const b = last ? Number(last) : null;
    if (a === null) {
      // A suffix: the last b bytes (all of them when b is larger than the object).
      if (b! > 0 && size > 0) return { kind: 'range', start: Math.max(0, size - b!), end: size - 1 };
      continue;
    }
    if (!Number.isSafeInteger(a) || a >= size || (b !== null && b < a)) continue;
    return { kind: 'range', start: a, end: b === null ? size - 1 : Math.min(b, size - 1) };
  }
  return { kind: 'unsatisfiable' };
}

interface MediaOptions {
  mock: boolean;
  /** The header that says whether the bytes are a MOCK placeholder ("x-audio-mock" for narration); default x-media-mock. */
  mockHeader?: string;
}

/** The headers every media answer carries, whatever its status. */
const mediaHeaders = (reply: FastifyReply, mimeType: string, o: MediaOptions) =>
  reply.header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600').header(o.mockHeader ?? 'x-media-mock', o.mock ? 'true' : 'false').type(mimeType);

/**
 * Media held in memory, with byte ranges (players seek with Range requests: 206 with the range asked, 416 for one
 * outside the file). Same-origin, behind the dashboard's auth. For small files read whole anyway (narration, the
 * look bench's files); a stored asset of any size goes through `sendStored`.
 */
export function sendRanged(req: FastifyRequest, reply: FastifyReply, bytes: Uint8Array, mimeType: string, o: MediaOptions) {
  mediaHeaders(reply, mimeType, o);
  const ask = parseRange(req.headers.range, bytes.length);
  if (ask.kind === 'unsatisfiable') return reply.code(416).header('content-range', `bytes */${bytes.length}`).send();
  if (ask.kind === 'range') return reply.code(206).header('content-range', `bytes ${ask.start}-${ask.end}/${bytes.length}`).send(Buffer.from(bytes.subarray(ask.start, ask.end + 1)));
  return reply.send(Buffer.from(bytes));
}

/**
 * A stored object, streamed from storage and never held whole: its size from head(), then one ranged read of
 * exactly the bytes answered (the whole object for a request without a Range header, 200; the range asked, 206 with
 * its Content-Range; 416 with the size for a range outside it). A HEAD answers the same status and headers and reads
 * no byte. The content type is the caller's (the stored asset's), not the store's.
 *
 * `missing` turns a failure to find or open the object into the caller's error (the response has not started). A
 * failure once bytes flow ends the response early: the player sees a short read and asks again.
 */
export async function sendStored(
  req: FastifyRequest,
  reply: FastifyReply,
  storage: StorageProvider,
  key: string,
  mimeType: string,
  o: MediaOptions & { missing: (err: unknown) => Error },
) {
  let size: number;
  try {
    const head = await storage.head(key);
    if (!head) throw new Error(`${key}: no such object`);
    size = head.size;
  } catch (err) {
    throw o.missing(err);
  }
  const ask = parseRange(req.headers.range, size);
  if (ask.kind === 'unsatisfiable') return mediaHeaders(reply, mimeType, o).code(416).header('content-range', `bytes */${size}`).send();
  const [start, end] = ask.kind === 'range' ? [ask.start, ask.end] : [0, size - 1];
  // An empty object has no byte to read; a HEAD reads none.
  let body: Readable | undefined;
  if (req.method !== 'HEAD' && size > 0) {
    try {
      ({ body } = await storage.getRange(key, start, end));
    } catch (err) {
      throw o.missing(err);
    }
  }
  mediaHeaders(reply, mimeType, o).header('content-length', String(end - start + 1));
  if (ask.kind === 'range') reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`);
  return reply.send(body);
}
