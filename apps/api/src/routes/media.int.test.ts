import { randomBytes, randomUUID } from 'node:crypto';
import { get, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { seedAnimationLibrary } from '@docengine/animation';
import type { Prisma } from '@docengine/database';
import { ALL_MOCK, MockStorageProvider, createProviders, type StoredObject, type StoredRange, type TransferOptions } from '@docengine/providers';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer } from '../container.ts';
import { parseEnv } from '../env.ts';
import { mediaUrl } from '../media.ts';

/**
 * The media route (GET and HEAD /api/media/:id) on a real database: a stored file is streamed from storage, never
 * read whole (storage.get is never called): 200 for the whole file, 206 with its Content-Range for the first bytes,
 * a suffix, an open-ended range and the first range of a set, 416 past the end, a HEAD with no byte read; every asset
 * refused before is still refused; a cut's captions are served (the VTT as text/vtt) only beside a master the route
 * serves; the files an episode's views will point at go through it; and a 128 MB file, produced only as it is read,
 * starts to arrive while almost all of it is unread, and the route reads no further than the client takes.
 */

const db = useTestDatabase();
const MiB = 2 ** 20;
/** The size of the file no one holds: produced as it is read. */
const HUGE = 128 * MiB;
const HUGE_KEY = 'test/huge/master.mp4';
/** The huge file's byte at a position. */
const byteAt = (p: number) => p % 251;
const PATTERN = Buffer.from(Array.from({ length: 251 + 64 * 1024 }, (_, i) => byteAt(i)));

/** MOCK storage that records what the route reads, and holds one huge file that exists only as it is read. */
class WatchedStorage extends MockStorageProvider {
  gets: string[] = [];
  heads: string[] = [];
  ranges: { key: string; start: number; end: number }[] = [];
  /** Bytes of the huge file produced so far. */
  produced = 0;

  override async get(key: string): Promise<Uint8Array> {
    this.gets.push(key);
    return super.get(key);
  }

  override async head(key: string): Promise<StoredObject | null> {
    this.heads.push(key);
    return key === HUGE_KEY ? { key, size: HUGE, contentType: 'video/mp4' } : super.head(key);
  }

  override async getRange(key: string, start: number, end: number, opts?: TransferOptions): Promise<StoredRange> {
    this.ranges.push({ key, start, end });
    if (key !== HUGE_KEY) return super.getRange(key, start, end, opts);
    const last = Math.min(end, HUGE - 1);
    const self = this;
    async function* produce() {
      for (let pos = start; pos <= last; pos += 64 * 1024) {
        const n = Math.min(64 * 1024, last - pos + 1);
        self.produced += n;
        yield PATTERN.subarray(pos % 251, (pos % 251) + n);
      }
    }
    return { body: Readable.from(produce(), { objectMode: false }), start, end: last, size: HUGE, contentType: 'video/mp4' };
  }
}

async function start() {
  const storage = new WatchedStorage();
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), storage } });
  return { c, storage, app: await buildApp(c) };
}

const json = (v: unknown) => v as Prisma.InputJsonValue;

/** A stored file and its asset row. */
async function stored(storage: WatchedStorage, data: Omit<Prisma.MediaAssetUncheckedCreateInput, 'storageKey'>, body: Uint8Array | string) {
  const storageKey = `test/media/${randomUUID()}`;
  await storage.put(storageKey, body, { contentType: data.mimeType });
  return db.mediaAsset.create({ data: { ...data, storageKey } });
}

/** An episode's frame project and an episode with one cut, as assembly leaves them (a master, its SRT and its VTT). */
async function episodeCut(storage: WatchedStorage, o: { master?: { kind: 'RENDER' | 'DOCUMENT'; mimeType: string } | null } = {}) {
  const { channelId } = await seedAnimationLibrary(db);
  const guide = await db.channelStyleGuide.findFirstOrThrow({ where: { channelId } });
  const frame = await db.project.create({ data: { slug: `frame-${randomUUID().slice(0, 8)}`, title: 'An episode frame', topic: 'A test', channelId } });
  const episode = await db.episode.create({ data: { channelId, channelGuideId: guide.id, frameProjectId: frame.id, status: 'AWAITING_APPROVAL', storyCapUsd: 1, episodeCapUsd: 5, createdBy: 'test' } });
  const master = o.master === null ? null : await stored(storage, { projectId: frame.id, kind: o.master?.kind ?? 'RENDER', mimeType: o.master?.mimeType ?? 'video/mp4', isMock: true }, randomBytes(4096));
  const vttText = 'WEBVTT\n\n00:00.000 --> 00:02.000\nIn the winter of 1636…\n';
  const vtt = await stored(storage, { projectId: frame.id, kind: 'SUBTITLE', mimeType: 'text/vtt', isMock: true, metadata: json({ episodeId: episode.id, format: 'vtt' }) }, vttText);
  const srt = await stored(storage, { projectId: frame.id, kind: 'SUBTITLE', mimeType: 'application/x-subrip', isMock: true, metadata: json({ episodeId: episode.id, format: 'srt' }) }, '1\n00:00:00,000 --> 00:00:02,000\nIn the winter of 1636…\n');
  const cut = await db.episodeCut.create({ data: { episodeId: episode.id, version: 1, orderVersion: 1, status: 'READY', manifest: {}, manifestHash: `test-${randomUUID()}`, assetId: master?.id ?? null, srtAssetId: srt.id, vttAssetId: vtt.id, chapters: [] } });
  return { frame, episode, cut, master, vtt, srt, vttText };
}

describe('the media route streams a stored file with byte ranges', () => {
  it('answers 200 for the whole file and 206 for the first bytes, a suffix, an open-ended range and the first range of a set; 416 past the end; never reading the file whole', async () => {
    const { c, app, storage } = await start();
    try {
      const bytes = randomBytes(3 * MiB + 17);
      const size = bytes.length;
      const render = await stored(storage, { kind: 'RENDER', mimeType: 'video/mp4', isMock: true }, bytes);
      const url = mediaUrl(render.id);

      const whole = await app.inject({ method: 'GET', url });
      expect(whole.statusCode).toBe(200);
      expect(whole.headers).toMatchObject({ 'content-type': 'video/mp4', 'content-length': String(size), 'accept-ranges': 'bytes', 'x-media-mock': 'true', 'cache-control': 'private, max-age=3600' });
      expect(whole.headers['content-range']).toBeUndefined();
      expect(whole.rawPayload.equals(bytes)).toBe(true);

      const asked: [string, number, number][] = [
        ['bytes=0-1', 0, 1],
        ['bytes=-500', size - 500, size - 1],
        ['bytes=1000000-', 1_000_000, size - 1],
        ['bytes=2000000-2999999', 2_000_000, 2_999_999],
        ['bytes=10-19, 100-199', 10, 19],
        ['bytes=0-99999999', 0, size - 1],
      ];
      for (const [range, first, last] of asked) {
        const r = await app.inject({ method: 'GET', url, headers: { range } });
        expect([range, r.statusCode, r.headers['content-range'], r.headers['content-length'], r.headers['content-type'], r.headers['accept-ranges']]).toEqual([range, 206, `bytes ${first}-${last}/${size}`, String(last - first + 1), 'video/mp4', 'bytes']);
        expect(r.rawPayload.equals(bytes.subarray(first, last + 1))).toBe(true);
      }

      for (const range of [`bytes=${size}-`, `bytes=${size + 10}-${size + 20}`, 'bytes=-0', 'bytes=20-10']) {
        const r = await app.inject({ method: 'GET', url, headers: { range } });
        expect([range, r.statusCode, r.headers['content-range'], r.rawPayload.length]).toEqual([range, 416, `bytes */${size}`, 0]);
      }
      // A header that is not a byte range is ignored: the whole file.
      expect((await app.inject({ method: 'GET', url, headers: { range: 'items=0-1' } })).statusCode).toBe(200);

      // A HEAD says what a GET would send, and reads no byte.
      const reads = storage.ranges.length;
      const head = await app.inject({ method: 'HEAD', url });
      expect([head.statusCode, head.headers['content-length'], head.headers['content-type'], head.headers['accept-ranges'], head.rawPayload.length]).toEqual([200, String(size), 'video/mp4', 'bytes', 0]);
      const headPart = await app.inject({ method: 'HEAD', url, headers: { range: 'bytes=0-1' } });
      expect([headPart.statusCode, headPart.headers['content-range'], headPart.headers['content-length'], headPart.rawPayload.length]).toEqual([206, `bytes 0-1/${size}`, '2', 0]);
      expect(storage.ranges.length).toBe(reads);

      // Each answer read exactly its bytes from storage, through a ranged read; the file was never read whole.
      expect(storage.ranges.filter((r) => r.key === render.storageKey).map((r) => [r.start, r.end])).toEqual([[0, size - 1], ...asked.map(([, first, last]) => [first, last]), [0, size - 1]]);
      expect(storage.gets).toEqual([]);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('serves an empty file as empty; a file that is not in storage is a 409 as before', async () => {
    const { c, app, storage } = await start();
    try {
      const empty = await stored(storage, { kind: 'IMAGE', mimeType: 'image/png', isMock: true }, new Uint8Array(0));
      const whole = await app.inject({ method: 'GET', url: mediaUrl(empty.id) });
      expect([whole.statusCode, whole.headers['content-length'], whole.rawPayload.length]).toEqual([200, '0', 0]);
      const part = await app.inject({ method: 'GET', url: mediaUrl(empty.id), headers: { range: 'bytes=0-' } });
      expect([part.statusCode, part.headers['content-range']]).toEqual([416, 'bytes */0']);

      const lost = await db.mediaAsset.create({ data: { kind: 'RENDER', storageKey: 'test/media/lost.mp4', mimeType: 'video/mp4' } });
      const r = await app.inject({ method: 'GET', url: mediaUrl(lost.id), headers: { range: 'bytes=0-1' } });
      expect(r.statusCode).toBe(409);
      expect(r.headers['content-type']).toMatch(/^application\/json/);
      expect(r.headers['content-range']).toBeUndefined();
      expect(r.json().message).toMatch(/^The file is not in storage \(.*\): MOCK storage is in memory and was emptied by a restart$/);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('starts a 128 MB file while almost all of it is unread, reads no further than the client takes, and never holds it', { timeout: 60_000 }, async () => {
    const { c, app, storage } = await start();
    try {
      const asset = await db.mediaAsset.create({ data: { kind: 'RENDER', storageKey: HUGE_KEY, mimeType: 'video/mp4', sizeBytes: HUGE } });
      await app.listen({ port: 0, host: '127.0.0.1' });
      const { port } = app.server.address() as AddressInfo;
      const request = (range?: string) => new Promise<IncomingMessage>((resolve, reject) => get({ host: '127.0.0.1', port, path: mediaUrl(asset.id), headers: range ? { range } : {} }, resolve).on('error', reject));

      const baseline = process.memoryUsage().rss;
      let peak = baseline;
      const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
      try {
        const res = await request();
        expect([res.statusCode, res.headers['content-length'], res.headers['content-type']]).toEqual([200, String(HUGE), 'video/mp4']);
        const first = (await new Promise((resolve) => res.once('data', resolve))) as Buffer;
        res.pause();
        // The answer started with almost all of the file still unread.
        expect(first[0]).toBe(byteAt(0));
        expect(storage.produced).toBeLessThan(16 * MiB);
        // A client that stops reading stops the route reading: no more than the sockets' buffers hold.
        await sleep(300);
        const whilePaused = storage.produced;
        await sleep(300);
        expect(storage.produced).toBe(whilePaused);
        expect(whilePaused).toBeLessThan(32 * MiB);

        let received = first.length;
        res.resume();
        for await (const chunk of res as AsyncIterable<Buffer>) {
          // Spot checks: each chunk's first and last bytes are where they belong.
          expect([chunk[0], chunk[chunk.length - 1]]).toEqual([byteAt(received), byteAt(received + chunk.length - 1)]);
          received += chunk.length;
        }
        expect([received, storage.produced]).toEqual([HUGE, HUGE]);

        // A range deep in the file reads only that range.
        const part = await request('bytes=100000000-100000099');
        const body = Buffer.concat(await part.toArray());
        expect([part.statusCode, part.headers['content-range'], body.length, body[0]]).toEqual([206, `bytes 100000000-100000099/${HUGE}`, 100, byteAt(100_000_000)]);
        expect(storage.produced).toBe(HUGE + 100);
      } finally {
        clearInterval(sampler);
      }
      // Holding the file once would take 128 MB (about 30 MB of garbage is usual here, the client's chunks included).
      expect(peak - baseline).toBeLessThan(96 * MiB);
      expect(storage.gets).toEqual([]);
    } finally {
      await app.close();
      await c.close();
    }
  });
});

describe('what the media route serves, and to whom', () => {
  it('still refuses every asset it refused before, reading nothing from storage', async () => {
    const { c, app, storage } = await start();
    try {
      const refused: [string, Omit<Prisma.MediaAssetUncheckedCreateInput, 'storageKey'>][] = [
        ['narration (its own route)', { kind: 'NARRATION_AUDIO', mimeType: 'audio/wav' }],
        ['a document', { kind: 'DOCUMENT', mimeType: 'application/pdf' }],
        ['an infographic', { kind: 'INFOGRAPHIC', mimeType: 'image/svg+xml' }],
        ['a sound effect', { kind: 'SFX', mimeType: 'audio/wav' }],
        ['an ambience', { kind: 'AMBIENCE', mimeType: 'audio/wav' }],
        ['another file', { kind: 'OTHER', mimeType: 'application/octet-stream' }],
        ['a vector that is no brand file', { kind: 'VECTOR', mimeType: 'image/svg+xml' }],
        ['a font that is no brand file', { kind: 'FONT', mimeType: 'font/ttf' }],
        ['subtitles that belong to no cut', { kind: 'SUBTITLE', mimeType: 'text/vtt' }],
      ];
      for (const [what, data] of refused) {
        const asset = await stored(storage, data, 'x');
        const before = [storage.heads.length, storage.ranges.length];
        for (const range of [undefined, 'bytes=0-0']) {
          const r = await app.inject({ method: 'GET', url: mediaUrl(asset.id), headers: range ? { range } : {} });
          expect([what, range, r.statusCode, r.headers['content-type']]).toEqual([what, range, 404, expect.stringMatching(/^application\/json/)]);
        }
        expect([what, storage.heads.length, storage.ranges.length]).toEqual([what, ...before]);
      }
      expect((await app.inject({ method: 'GET', url: mediaUrl(randomUUID()) })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/media/not-an-id' })).statusCode).toBe(400);
      expect(storage.gets).toEqual([]);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it("serves a cut's captions beside its master: the VTT as text/vtt (a <track> loads it), with ranges, and the SRT as stored", async () => {
    const { c, app, storage } = await start();
    try {
      const e = await episodeCut(storage);
      const vtt = await app.inject({ method: 'GET', url: mediaUrl(e.vtt.id) });
      expect([vtt.statusCode, vtt.headers['content-type'], vtt.headers['x-content-type-options'], vtt.body]).toEqual([200, 'text/vtt', 'nosniff', e.vttText]);
      const part = await app.inject({ method: 'GET', url: mediaUrl(e.vtt.id), headers: { range: 'bytes=0-5' } });
      expect([part.statusCode, part.body, part.headers['content-range']]).toEqual([206, 'WEBVTT', `bytes 0-5/${Buffer.byteLength(e.vttText)}`]);
      const srt = await app.inject({ method: 'GET', url: mediaUrl(e.srt.id) });
      expect([srt.statusCode, srt.headers['content-type']]).toEqual([200, 'application/x-subrip']);
      expect(srt.body).toMatch(/^1\n00:00:00,000 --> 00:00:02,000\n/);
      // The master and the captions are one cut's files, each from the same route.
      expect((await app.inject({ method: 'GET', url: mediaUrl(e.master!.id), headers: { range: 'bytes=0-1' } })).statusCode).toBe(206);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('refuses captions that are not the sidecar of a served master: no master, a master it refuses, the wrong column or type, a page', async () => {
    const { c, app, storage } = await start();
    try {
      const noMaster = await episodeCut(storage, { master: null });
      const refusedMaster = await episodeCut(storage, { master: { kind: 'DOCUMENT', mimeType: 'video/mp4' } });
      const served = await episodeCut(storage);
      // A page typed as captions and named as the cut's VTT, and the SRT named in the VTT's place.
      const page = await stored(storage, { projectId: served.frame.id, kind: 'SUBTITLE', mimeType: 'text/html' }, '<script>alert(1)</script>');
      const swapped = await db.episodeCut.create({ data: { episodeId: served.episode.id, version: 2, orderVersion: 1, status: 'READY', manifest: {}, manifestHash: `test-${randomUUID()}`, assetId: served.master!.id, srtAssetId: served.vtt.id, vttAssetId: page.id, chapters: [] } });
      const srtAsVtt = await stored(storage, { projectId: served.frame.id, kind: 'SUBTITLE', mimeType: 'application/x-subrip' }, '1\n');
      await db.episodeCut.update({ where: { id: swapped.id }, data: { vttAssetId: srtAsVtt.id } });
      for (const [what, id] of [
        ['the VTT of a cut with no master', noMaster.vtt.id],
        ['the SRT of a cut with no master', noMaster.srt.id],
        ['the VTT of a cut whose master the route refuses', refusedMaster.vtt.id],
        ['a page typed as captions', page.id],
        ['an SRT named as a VTT', srtAsVtt.id],
      ] as const) {
        const r = await app.inject({ method: 'GET', url: mediaUrl(id) });
        expect([what, r.statusCode]).toEqual([what, 404]);
      }
      // The served cut's own captions are still served (a VTT named in another cut's SRT place does not unserve it).
      expect((await app.inject({ method: 'GET', url: mediaUrl(served.vtt.id) })).statusCode).toBe(200);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it("serves every file an episode's views point at: a cut's master and captions, a connective segment, a story segment's render", async () => {
    const { c, app, storage } = await start();
    try {
      const e = await episodeCut(storage);
      // A connective segment (the frame render's output) and a story segment (its film render's MP4), as B5 stores them.
      const connective = await stored(storage, { projectId: e.frame.id, kind: 'VIDEO_CLIP', mimeType: 'video/mp4', isMock: true }, randomBytes(2048));
      const story = await stored(storage, { kind: 'RENDER', mimeType: 'video/mp4', isMock: true }, randomBytes(2048));
      for (const id of [e.master!.id, connective.id, story.id]) {
        const r = await app.inject({ method: 'GET', url: mediaUrl(id), headers: { range: 'bytes=0-1023' } });
        expect([r.statusCode, r.headers['content-type'], r.headers['content-range']]).toEqual([206, 'video/mp4', expect.stringMatching(/^bytes 0-1023\//)]);
      }
      for (const [id, type] of [
        [e.vtt.id, 'text/vtt'],
        [e.srt.id, 'application/x-subrip'],
      ] as const) {
        expect((await app.inject({ method: 'GET', url: mediaUrl(id) })).headers['content-type']).toBe(type);
      }
    } finally {
      await app.close();
      await c.close();
    }
  });
});
