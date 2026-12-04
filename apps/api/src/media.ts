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

/** A Range header longer than this is ignored (answered whole): no player sends one, and parsing stays cheap. */
export const RANGE_HEADER_MAX = 1024;
const RANGE_UNIT = /^bytes[ \t]*=/i;
// Digits and blanks are disjoint and the dash is fixed, so this cannot backtrack.
const RANGE_SPEC = /^(\d*)[ \t]*-[ \t]*(\d*)$/;

export function parseRange(header: string | undefined, size: number): RangeAsk {
  if (header === undefined || header.length > RANGE_HEADER_MAX) return { kind: 'whole' };
  const unit = RANGE_UNIT.exec(header.trim());
  if (!unit) return { kind: 'whole' };
  // The set is split on its commas and each spec matched alone (no pattern runs over the whole set). Empty list
  // elements ("0-1,,2-3", a trailing comma) are ignored, as RFC 9110 §5.6.1 asks.
  const parts = header.trim().slice(unit[0].length).split(',').map((p) => p.trim()).filter((p) => p !== '');
  const specs = parts.map((p) => RANGE_SPEC.exec(p));
  // No spec, one that is not a range spec, or "bytes=-" (neither end): not a byte-range set at all.
  if (specs.length === 0 || specs.some((m) => !m || (!m[1] && !m[2]))) return { kind: 'whole' };
  for (const m of specs) {
    const [, first, last] = m!;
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
  // A client that hangs up before the bytes flow stops the work: the ranged read is aborted, or never sent.
  const gone = new AbortController();
  const onClose = () => { if (!reply.raw.writableFinished) gone.abort(); };
  reply.raw.once('close', onClose);
  let size: number;
  try {
    const head = await storage.head(key);
    if (!head) throw new Error(`${key}: no such object`);
    size = head.size;
  } catch (err) {
    throw o.missing(err);
  }
  if (gone.signal.aborted) return reply;
  const ask = parseRange(req.headers.range, size);
  if (ask.kind === 'unsatisfiable') return mediaHeaders(reply, mimeType, o).code(416).header('content-range', `bytes */${size}`).header('content-length', '0').send();
  const [start, end] = ask.kind === 'range' ? [ask.start, ask.end] : [0, size - 1];
  // An empty object has no byte to read; a HEAD reads none.
  let body: Readable | undefined;
  if (req.method !== 'HEAD' && size > 0) {
    try {
      ({ body } = await storage.getRange(key, start, end, { signal: gone.signal }));
    } catch (err) {
      if (gone.signal.aborted) return reply;
      throw o.missing(err);
    }
    if (gone.signal.aborted) {
      body.destroy();
      return reply;
    }
    // Fastify logs nothing for a stream that fails mid-body (request logging is off): say so here.
    body.on('error', (err) => { if (!gone.signal.aborted) req.log.warn({ err, key, start, end }, 'a stored media read failed mid-stream'); });
  }
  mediaHeaders(reply, mimeType, o).header('content-length', String(end - start + 1));
  if (ask.kind === 'range') reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`);
  return reply.send(body);
}
