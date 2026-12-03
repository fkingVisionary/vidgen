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

/**
 * A local S3 endpoint for tests (path style, bucket "media"). It checks each
 * request's signature against the headers it received, keeps uploads as
 * files (streamed through, never held whole), and serves them back streamed.
 * On cue it refuses a key, breaks a download off halfway, or stalls one.
 */
export async function startFakeS3(opts: FakeS3Options) {
  const dir = await mkdtemp(join(tmpdir(), 'fake-s3-'));
  const objects = new Map<string, { file: string; size: number; type: string; etag: string }>();
  const puts: ReceivedPut[] = [];
  const refuse = new Set<string>();
  const cutOff = new Set<string>();
  const stall = new Set<string>();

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
    if (req.method === 'GET') {
      const o = objects.get(key);
      if (!o) return xmlError(res, 404, 'NoSuchKey', 'The specified key does not exist.');
      res.writeHead(200, { 'content-type': o.type, 'content-length': String(o.size), etag: `"${o.etag}"`, 'last-modified': opts.date.toUTCString() });
      if (cutOff.has(key) || stall.has(key)) {
        const half = Buffer.alloc(Math.floor(o.size / 2));
        const fh = await open(o.file);
        await fh.read(half, 0, half.length, 0).finally(() => fh.close());
        // Half the body, then the connection drops (or just goes quiet).
        res.write(half, () => (cutOff.has(key) ? res.destroy() : undefined));
        return;
      }
      return pipeline(createReadStream(o.file), res);
    }
    xmlError(res, 405, 'MethodNotAllowed', 'The specified method is not allowed.');
  };

  const server = createServer((req, res) => void handle(req, res).catch((err: unknown) => res.destroy(err instanceof Error ? err : new Error(String(err)))));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bucket: 'media',
    puts,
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
