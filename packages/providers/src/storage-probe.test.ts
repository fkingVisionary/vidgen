import { readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { MockStorageProvider } from './mock/storage.ts';
import { S3StorageProvider } from './s3/s3.ts';
import { PROBE_PREFIX, probeStorage, type StorageProvider } from './storage.ts';

/** The storage probe against the MOCK, a fake S3 endpoint and stores that fail at each step. No network. */

/**
 * A fake S3 bucket; `refuse` answers a method with an S3 error instead, and
 * `refuseStreamed` answers so an upload streamed with an unsigned payload
 * (what putFile sends) while accepting the rest.
 */
function fakeS3(refuse: Record<string, [number, string]> = {}, refuseStreamed?: [number, string]) {
  const objects = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const headers: Headers[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const method = init?.method ?? 'GET';
    const key = decodeURIComponent(new URL(String(input)).pathname.slice(1));
    calls.push(`${method} ${key}`);
    headers.push(new Headers(init?.headers));
    const refused = refuse[method] ?? (refuseStreamed && headers.at(-1)!.get('x-amz-content-sha256') === 'UNSIGNED-PAYLOAD' ? refuseStreamed : undefined);
    if (refused) return new Response(`<Error><Code>${refused[1]}</Code><Message>Refused by the fake</Message></Error>`, { status: refused[0] });
    if (method === 'PUT') {
      // The body whole, or as streamed.
      objects.set(key, new Uint8Array(await new Response(init!.body).arrayBuffer()));
      return new Response(null, { status: 200, headers: { etag: '"e"' } });
    }
    if (method === 'DELETE') {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    const o = objects.get(key);
    if (!o) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    return new Response(method === 'HEAD' ? null : o, { status: 200, headers: { 'content-length': String(o.byteLength), 'content-type': 'text/plain' } });
  };
  const s3 = new S3StorageProvider({ endpoint: 'https://t3.storageapi.dev', region: 'auto', bucket: 'media-abc', accessKeyId: 'AKID', secretAccessKey: 'SECRET-never-shown', fetch: fetchImpl, retryPausesMs: [] });
  return { s3, objects, calls, headers };
}

/** Wraps a store so one operation behaves differently. */
const tamper = (base: StorageProvider, override: Partial<Pick<StorageProvider, 'put' | 'head' | 'get' | 'delete' | 'putFile' | 'getToFile'>>): StorageProvider =>
  Object.assign(Object.create(base) as StorageProvider, override);

/** The probe's local scratch directories left in the temporary directory. */
const scratch = async () => (await readdir(tmpdir())).filter((f) => f.startsWith('storage-probe-'));

describe('probeStorage', () => {
  it('writes, reads back, compares and deletes one tiny object, then streams a few KB up and back, all under healthchecks/ (MOCK)', async () => {
    const storage = new MockStorageProvider();
    const before = await scratch();
    const probe = await probeStorage(storage);
    expect(probe.ok).toBe(true);
    expect(probe.detail).toMatch(/^wrote, read back and deleted healthchecks\/probe-([0-9a-f-]{36})\.txt, then streamed 4096 bytes up and back as healthchecks\/probe-\1\.bin and deleted it, in \d+ ms$/);
    expect(await storage.list(PROBE_PREFIX)).toEqual([]);
    expect(await scratch()).toEqual(before);
  });

  it('goes through a real S3 provider in order: PUT, HEAD, GET, DELETE, then the streamed PUT (unsigned payload), GET, DELETE; nothing left behind', async () => {
    const { s3, objects, calls, headers } = fakeS3();
    expect((await probeStorage(s3)).ok).toBe(true);
    expect(calls.map((c) => c.split(' ')[0])).toEqual(['PUT', 'HEAD', 'GET', 'DELETE', 'PUT', 'GET', 'DELETE']);
    expect(calls.every((c) => c.split(' ')[1]!.startsWith(PROBE_PREFIX))).toBe(true);
    expect(calls.slice(4).every((c) => c.endsWith('.bin'))).toBe(true);
    // The second upload is the one the episode pipeline makes: streamed, its length signed, its payload unsigned.
    expect(headers[0]!.get('x-amz-content-sha256')).toMatch(/^[0-9a-f]{64}$/);
    expect(headers[4]!.get('x-amz-content-sha256')).toBe('UNSIGNED-PAYLOAD');
    expect(headers[4]!.get('content-length')).toBe('4096');
    expect(objects.size).toBe(0);
  });

  it('reports a bucket that refuses the streamed upload at putFile, saying why, and deletes the small object', async () => {
    const bucket = fakeS3({}, [501, 'NotImplemented']);
    const before = await scratch();
    const probe = await probeStorage(bucket.s3);
    expect(probe).toEqual({ ok: false, detail: expect.stringMatching(/^putFile failed: \[s3\] PUT healthchecks\/probe-[0-9a-f-]{36}\.bin: HTTP 501 NotImplemented: Refused by the fake$/) });
    expect(bucket.objects.size).toBe(0);
    expect(bucket.calls.at(-1)).toMatch(/^DELETE healthchecks\/probe-.*\.bin$/);
    expect(await scratch()).toEqual(before);
  });

  it('reports a store that cannot stream files, or streams back different bytes, and cleans up after it', async () => {
    const base = new MockStorageProvider();
    expect((await probeStorage(tamper(base, { putFile: undefined, getToFile: undefined }))).detail).toBe('putFile failed: [mock] this storage cannot stream files (putFile and getToFile)');
    const garbled = tamper(base, {
      getToFile: async (key, path) => {
        await writeFile(path, 'something else');
        return { key, size: 14, contentType: 'application/octet-stream' };
      },
    });
    expect((await probeStorage(garbled)).detail).toBe('getToFile failed: read back different bytes');
    expect(await base.list(PROBE_PREFIX)).toEqual([]);
  });

  it('fails cleanly, saying which step failed and why, and never shows a secret', async () => {
    const denied = fakeS3({ PUT: [403, 'AccessDenied'] });
    const probe = await probeStorage(denied.s3);
    expect(probe.ok).toBe(false);
    expect(probe.detail).toMatch(/^put failed: \[s3\] PUT healthchecks\/probe-[0-9a-f-]{36}\.txt: HTTP 403 AccessDenied: Refused by the fake$/);
    expect(probe.detail).not.toContain('SECRET');

    const unreadable = fakeS3({ GET: [500, 'InternalError'] });
    expect((await probeStorage(unreadable.s3)).detail).toMatch(/^get failed: .*HTTP 500 InternalError/);
    // The object is still deleted.
    expect(unreadable.objects.size).toBe(0);

    const offline = new S3StorageProvider({ endpoint: 'https://t3.storageapi.dev', region: 'auto', bucket: 'b', accessKeyId: 'a', secretAccessKey: 's', retryPausesMs: [], fetch: async () => Promise.reject(new TypeError('fetch failed')) });
    expect(await probeStorage(offline)).toEqual({ ok: false, detail: expect.stringMatching(/^put failed: \[s3\] PUT healthchecks\/.*: fetch failed$/) });
  });

  it('catches a store that loses or changes what it was given, and cleans up after it', async () => {
    const base = new MockStorageProvider();
    expect((await probeStorage(tamper(base, { head: async () => null }))).detail).toBe('head failed: the object just written is not there');
    expect((await probeStorage(tamper(base, { get: async () => new TextEncoder().encode('something else') }))).detail).toBe('get failed: read back different bytes');
    expect(await base.list(PROBE_PREFIX)).toEqual([]);
    // Even a delete that throws is reported, not thrown.
    expect((await probeStorage(tamper(base, { delete: async () => Promise.reject(new Error('no delete permission')) }))).detail).toBe('delete failed: no delete permission');
  });
});
