import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Media with byte ranges (players seek with Range requests: 206 with the
 * range asked, 416 for one outside the file). Same-origin, behind the
 * dashboard's auth. `mockHeader` names the header that says whether the
 * bytes are a MOCK placeholder ("x-audio-mock" for narration).
 */
export function sendRanged(req: FastifyRequest, reply: FastifyReply, bytes: Uint8Array, mimeType: string, o: { mock: boolean; mockHeader?: string }) {
  reply.header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600').header(o.mockHeader ?? 'x-media-mock', o.mock ? 'true' : 'false').type(mimeType);
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    const size = bytes.length;
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return reply.code(416).header('content-range', `bytes */${size}`).send();
    return reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`).send(Buffer.from(bytes.subarray(start, end + 1)));
  }
  return reply.send(Buffer.from(bytes));
}
