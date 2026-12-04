import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { signHeaders } from './s3.ts';

/** What the fake endpoint saw of one PUT. */
export interface ReceivedPut {
  key: string;
  headers: IncomingHttpHeaders;
  bytes: number;
  /** Reads of the request body as it arrived. */
  chunks: number;
  sha256: string;
}

export interface FakeS3Options {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** The signing date every request must carry (give the provider the same `now`). */
  date: Date;
}

const xmlError = (res: ServerResponse, status: number, code: string, message: string) => {
  res.writeHead(status, { 'content-type': 'application/xml' }).end(`<Error><Code>${code}</Code><Message>${message}</Message></Error>`);
};

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A local S3 endpoint for tests (path style, bucket "media"). It checks each
 * request's signature against the headers it received, keeps uploads as
 * files (streamed through, never held whole), and serves them back streamed,
 * a Range header answered as S3 does (206, or 416 past the end); HEAD,
 * DELETE and listing (ListObjectsV2, one page) work as on S3.
 * On cue it refuses a key, breaks a download off halfway, or stalls one
 * (a download: half the body, then quiet; an upload: never read, never answered).
 */
export async function startFakeS3(opts: FakeS3Options) {
  const dir = await mkdtemp(join(tmpdir(), 'fake-s3-'));
  const objects = new Map<string, { file: string; size: number; type: string; etag: string }>();
  const puts: ReceivedPut[] = [];
  const refuse = new Set<string>();
  const cutOff = new Set<string>();
  const stall = new Set<string>();
  /** The Range header of every GET that sent one, in order. */
  const ranges: { key: string; range: string }[] = [];

  const signatureOk = (req: IncomingMessage, path: string, query: Record<string, string>) => {
    const auth = req.headers.authorization ?? '';
    const names = /SignedHeaders=([^,]+)/.exec(auth)?.[1]?.split(';') ?? [];
    const headers: Record<string, string> = {};
    for (const n of names) if (!['host', 'x-amz-date', 'x-amz-content-sha256'].includes(n)) headers[n] = String(req.headers[n] ?? '');
    const expected = signHeaders({ ...opts, method: req.method ?? '', host: req.headers.host ?? '', path, query, headers, payloadHash: String(req.headers['x-amz-content-sha256'] ?? '') });
    return expected.authorization === auth;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://fake');
    const key = decodeURIComponent(url.pathname.replace(/^\/media\//, ''));
    if (!signatureOk(req, url.pathname, Object.fromEntries(url.searchParams))) {
      req.resume();
      return xmlError(res, 403, 'SignatureDoesNotMatch', 'The request signature does not match.');
    }
    if (refuse.has(key)) {
      for await (const _ of req);
      return xmlError(res, 403, 'AccessDenied', 'Access Denied');
    }
    if (req.method === 'PUT') {
      if (stall.has(key)) return req.pause();
      const hash = createHash('sha256');
      const file = join(dir, randomUUID());
      const put: ReceivedPut = { key, headers: req.headers, bytes: 0, chunks: 0, sha256: '' };
      await pipeline(
        req,
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            hash.update(chunk);
            put.bytes += chunk.length;
            put.chunks++;
            yield chunk;
          }
        },
        createWriteStream(file),
      );
      put.sha256 = hash.digest('hex');
      puts.push(put);
      const etag = put.sha256.slice(0, 32);
      objects.set(key, { file, size: put.bytes, type: req.headers['content-type'] ?? 'application/octet-stream', etag });
      return res.writeHead(200, { etag: `"${etag}"` }).end();
    }
    if (req.method === 'GET' && key === '' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const items = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, o]) => `<Contents><Key>${escapeXml(k)}</Key><LastModified>${opts.date.toISOString()}</LastModified><ETag>&quot;${o.etag}&quot;</ETag><Size>${o.size}</Size></Contents>`);
      return res.writeHead(200, { 'content-type': 'application/xml' }).end(`<ListBucketResult><Name>media</Name><Prefix>${escapeXml(prefix)}</Prefix><KeyCount>${items.length}</KeyCount><IsTruncated>false</IsTruncated>${items.join('')}</ListBucketResult>`);
    }
    if (req.method === 'HEAD') {
      const o = objects.get(key);
      if (!o) return res.writeHead(404).end();
      return res.writeHead(200, { 'content-type': o.type, 'content-length': String(o.size), etag: `"${o.etag}"`, 'last-modified': opts.date.toUTCString() }).end();
    }
    if (req.method === 'DELETE') {
      const o = objects.get(key);
      objects.delete(key);
      if (o) await rm(o.file, { force: true });
      return res.writeHead(204).end();
    }
    if (req.method === 'GET') {
      const o = objects.get(key);
      if (!o) return xmlError(res, 404, 'NoSuchKey', 'The specified key does not exist.');
      // A Range header as S3 reads one: a single range (first-last, first-, or -suffix), its end clamped to the object;
      // a header that is not one is ignored (the whole object, 200).
      let first = 0;
      let last = o.size - 1;
      let ranged = false;
      if (req.headers.range !== undefined) {
        const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
        ranges.push({ key, range: req.headers.range });
        if (r && (r[1] || r[2])) {
          ranged = true;
          first = r[1] ? Number(r[1]) : Math.max(0, o.size - Number(r[2]));
          last = r[1] && r[2] ? Math.min(Number(r[2]), o.size - 1) : o.size - 1;
          if (first >= o.size || first > last || (!r[1] && Number(r[2]) === 0)) {
            res.setHeader('content-range', `bytes */${o.size}`);
            return xmlError(res, 416, 'InvalidRange', 'The requested range is not satisfiable');
          }
        }
      }
      res.writeHead(ranged ? 206 : 200, {
        'content-type': o.type,
        'content-length': String(last - first + 1),
        ...(ranged ? { 'content-range': `bytes ${first}-${last}/${o.size}` } : {}),
        etag: `"${o.etag}"`,
        'last-modified': opts.date.toUTCString(),
      });
      if (o.size === 0) return res.end();
      if (cutOff.has(key) || stall.has(key)) {
        const half = Buffer.alloc(Math.floor((last - first + 1) / 2));
        const fh = await open(o.file);
        await fh.read(half, 0, half.length, first).finally(() => fh.close());
        // Half the body, then the connection drops (or just goes quiet).
        res.write(half, () => (cutOff.has(key) ? res.destroy() : undefined));
        return;
      }
      return pipeline(createReadStream(o.file, { start: first, end: last }), res);
    }
    xmlError(res, 405, 'MethodNotAllowed', 'The specified method is not allowed.');
  };

  const server = createServer((req, res) => void handle(req, res).catch((err: unknown) => res.destroy(err instanceof Error ? err : new Error(String(err)))));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bucket: 'media',
    puts,
    ranges,
    refuse,
    cutOff,
    stall,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
