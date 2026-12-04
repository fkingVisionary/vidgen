/**
 * Provider contract test suites.
 *
 * Each `run…Contract(factory)` describes behaviour every implementation of an
 * interface must have. Today they run against the MOCK providers (and the
 * storage contract against the S3 provider too, through a local endpoint);
 * when a real provider is added the same suite runs against it, so swapping
 * vendors cannot silently change behaviour.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderSettingValues } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AIProvider } from '../ai.ts';
import { sniffImage, type ImageProvider } from '../image.ts';
import { audioMetadata } from '../audio.ts';
import type { MusicProvider } from '../music.ts';
import type { PublishingProvider } from '../publishing.ts';
import type { RenderProvider } from '../render.ts';
import type { ResearchProvider } from '../research.ts';
import { fileStorage, type StorageProvider } from '../storage.ts';
import type { CallMeta, ProviderInfo } from '../types.ts';
import { waitForGeneration, type VideoProvider } from '../video.ts';
import type { VoiceProvider } from '../voice.ts';

export { runVisualCatalogContract } from './visual-catalog.ts';

type Factory<T> = () => T | Promise<T>;

function expectInfo(info: ProviderInfo, kind: ProviderInfo['kind']) {
  expect(info.kind).toBe(kind);
  expect(info.name).toMatch(/\S/);
  expect(typeof info.mock).toBe('boolean');
}

function expectMeta(meta: CallMeta, info: ProviderInfo) {
  expect(meta.provider).toBe(info.name);
  expect(meta.mock).toBe(info.mock);
  for (const u of meta.usage) expect(u.quantity).toBeGreaterThanOrEqual(0);
  // What the vendor reported is named and raw (recorded, never priced).
  for (const r of meta.reportedUsage ?? []) {
    expect(r.name).toMatch(/\S/);
    expect(r.quantity).toBeGreaterThanOrEqual(0);
  }
}

export function runStorageContract(name: string, factory: Factory<StorageProvider>) {
  describe(`StorageProvider contract: ${name}`, () => {
    const prefix = `contract-test/${Date.now()}`;

    it('round-trips bytes and metadata', async () => {
      const s = await factory();
      expectInfo(s.info, 'STORAGE');
      const body = new Uint8Array([0, 1, 2, 250, 255]);
      const put = await s.put(`${prefix}/a.bin`, body, { contentType: 'application/octet-stream' });
      expect(put).toMatchObject({ key: `${prefix}/a.bin`, size: 5, contentType: 'application/octet-stream' });
      expect(await s.get(`${prefix}/a.bin`)).toEqual(body);
      expect(await s.head(`${prefix}/a.bin`)).toMatchObject({ size: 5 });
    });

    it('stores strings as UTF-8', async () => {
      const s = await factory();
      await s.put(`${prefix}/t.txt`, 'tulpen € ✓', { contentType: 'text/plain' });
      expect(new TextDecoder().decode(await s.get(`${prefix}/t.txt`))).toBe('tulpen € ✓');
    });

    it('lists by prefix and deletes', async () => {
      const s = await factory();
      await s.put(`${prefix}/list/1`, 'a', { contentType: 'text/plain' });
      await s.put(`${prefix}/list/2`, 'b', { contentType: 'text/plain' });
      expect((await s.list(`${prefix}/list/`)).map((o) => o.key)).toEqual([`${prefix}/list/1`, `${prefix}/list/2`]);
      await s.delete(`${prefix}/list/1`);
      expect(await s.head(`${prefix}/list/1`)).toBeNull();
    });

    it('returns null from head and rejects get for missing keys: a ProviderError with status 404, not retryable', async () => {
      const s = await factory();
      expect(await s.head(`${prefix}/missing`)).toBeNull();
      await expect(s.get(`${prefix}/missing`)).rejects.toMatchObject({ name: 'ProviderError', status: 404, retryable: false });
    });

    it('rejects path traversal and absolute keys', async () => {
      const s = await factory();
      await expect(s.put('../escape', 'x', { contentType: 'text/plain' })).rejects.toThrow(/Invalid storage key/);
      await expect(s.put('/abs', 'x', { contentType: 'text/plain' })).rejects.toThrow(/Invalid storage key/);
      await expect(s.put('a/../b', 'x', { contentType: 'text/plain' })).rejects.toThrow(/Invalid storage key/);
    });

    it('issues signed URLs', async () => {
      const s = await factory();
      await s.put(`${prefix}/signed`, 'x', { contentType: 'text/plain' });
      expect(await s.getSignedUrl(`${prefix}/signed`, { expiresInSec: 60 })).toMatch(/\S/);
    });

    /** A scratch directory for the file transfers, removed afterwards. */
    const withDir = async (run: (dir: string) => Promise<void>) => {
      const dir = await mkdtemp(join(tmpdir(), 'storage-contract-'));
      try {
        await run(dir);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    };
    const partFiles = async (dir: string) => (await readdir(dir, { recursive: true })).filter((f) => f.includes('.part-'));

    it('streams a file up and back down (putFile, getToFile): the same object put, get and head see', async () => {
      const s = fileStorage(await factory());
      await withDir(async (dir) => {
        // Several reads of the file, and bytes no text conversion would survive.
        const bytes = randomBytes(150_000);
        await writeFile(join(dir, 'in.bin'), bytes);
        const key = `${prefix}/streamed/in.bin`;
        // A signal that never fires changes nothing.
        const live = new AbortController();
        expect(await s.putFile(key, join(dir, 'in.bin'), { contentType: 'video/mp4', metadata: { cut: 'c1' }, signal: live.signal })).toMatchObject({ key, size: bytes.length, contentType: 'video/mp4' });
        expect(Buffer.from(await s.get(key)).equals(bytes)).toBe(true);
        expect(await s.head(key)).toMatchObject({ key, size: bytes.length, contentType: 'video/mp4' });
        const out = join(dir, 'a', 'b', 'out.bin');
        expect(await s.getToFile(key, out, { signal: live.signal })).toMatchObject({ key, size: bytes.length, contentType: 'video/mp4' });
        expect((await readFile(out)).equals(bytes)).toBe(true);
        const plain = join(dir, 'plain.bin');
        expect(await s.getToFile(key, plain)).toMatchObject({ size: bytes.length });
        expect((await readFile(plain)).equals(bytes)).toBe(true);

        // An object written whole downloads the same way; an empty file round-trips.
        await s.put(`${prefix}/streamed/small.txt`, 'tulpen € ✓', { contentType: 'text/plain' });
        expect(await s.getToFile(`${prefix}/streamed/small.txt`, join(dir, 'small.txt'))).toMatchObject({ size: 14, contentType: 'text/plain' });
        expect(await readFile(join(dir, 'small.txt'), 'utf8')).toBe('tulpen € ✓');
        await writeFile(join(dir, 'empty.vtt'), '');
        expect(await s.putFile(`${prefix}/streamed/empty.vtt`, join(dir, 'empty.vtt'), { contentType: 'text/vtt' })).toMatchObject({ size: 0 });
        expect(await s.getToFile(`${prefix}/streamed/empty.vtt`, join(dir, 'empty-back.vtt'))).toMatchObject({ size: 0 });
        expect((await readFile(join(dir, 'empty-back.vtt'))).length).toBe(0);
        expect((await s.list(`${prefix}/streamed/`)).map((o) => o.key)).toEqual([`${prefix}/streamed/empty.vtt`, key, `${prefix}/streamed/small.txt`]);
        expect(await partFiles(dir)).toEqual([]);
      });
    });

    it('a transfer cancelled before it starts rejects as cancelled, not retryable, and writes nothing', async () => {
      const s = fileStorage(await factory());
      await withDir(async (dir) => {
        await writeFile(join(dir, 'in.bin'), randomBytes(1000));
        const stop = new AbortController();
        stop.abort();
        const cancelled = { name: 'ProviderError', retryable: false, message: expect.stringContaining('cancelled') };
        const key = `${prefix}/cancelled.bin`;
        await expect(s.putFile(key, join(dir, 'in.bin'), { contentType: 'video/mp4', signal: stop.signal })).rejects.toMatchObject(cancelled);
        expect(await s.head(key)).toBeNull();
        await s.put(key, 'x', { contentType: 'text/plain' });
        const out = join(dir, 'out', 'cancelled.bin');
        await expect(s.getToFile(key, out, { signal: stop.signal })).rejects.toMatchObject(cancelled);
        expect(existsSync(out)).toBe(false);
        expect(await partFiles(dir)).toEqual([]);
      });
    });

    /** Everything a range's body streams, read to its end. */
    const drain = async (body: AsyncIterable<Uint8Array>) => {
      const parts: Uint8Array[] = [];
      for await (const chunk of body) parts.push(chunk);
      return Buffer.concat(parts);
    };

    it('reads a byte range, both ends inclusive, as a stream: the first bytes, the middle, the last byte, the whole; an end past the object reads to its last byte', async () => {
      const s = await factory();
      // Several reads of the stream, and bytes no text conversion would survive.
      const bytes = randomBytes(150_000);
      const key = `${prefix}/ranged/master.mp4`;
      await s.put(key, bytes, { contentType: 'video/mp4' });
      const size = (await s.head(key))!.size;
      expect(size).toBe(bytes.length);
      for (const [start, end] of [
        [0, 1],
        [0, 0],
        [70_000, 120_000],
        [size - 1, size - 1],
        [0, size - 1],
      ] as const) {
        const r = await s.getRange(key, start, end);
        expect([start, end, r.start, r.end, r.size, r.contentType]).toEqual([start, end, start, end, size, 'video/mp4']);
        expect((await drain(r.body)).equals(bytes.subarray(start, end + 1))).toBe(true);
      }
      const clamped = await s.getRange(key, size - 10, size + 1000);
      expect([clamped.start, clamped.end, clamped.size]).toEqual([size - 10, size - 1, size]);
      expect((await drain(clamped.body)).equals(bytes.subarray(size - 10))).toBe(true);
      // A text object reads the same way.
      await s.put(`${prefix}/ranged/captions.vtt`, 'WEBVTT\n\n00:00.000 --> 00:01.000\nTulpen € ✓\n', { contentType: 'text/vtt' });
      const vtt = await s.getRange(`${prefix}/ranged/captions.vtt`, 0, 5);
      expect([new TextDecoder().decode(await drain(vtt.body)), vtt.contentType]).toEqual(['WEBVTT', 'text/vtt']);
    });

    it('refuses a range that starts past the end, any range of an empty object, and one that is no range (status 416), and a missing object as get does (404); none retryable', async () => {
      const s = await factory();
      const key = `${prefix}/ranged/ten.bin`;
      await s.put(key, new Uint8Array(10), { contentType: 'application/octet-stream' });
      await s.put(`${prefix}/ranged/empty.vtt`, '', { contentType: 'text/vtt' });
      const refused = { name: 'ProviderError', status: 416, retryable: false };
      await expect(s.getRange(key, 10, 20)).rejects.toMatchObject(refused);
      await expect(s.getRange(`${prefix}/ranged/empty.vtt`, 0, 0)).rejects.toMatchObject(refused);
      for (const [start, end] of [
        [5, 4],
        [-1, 3],
        [0.5, 3],
        [0, Number.NaN],
      ]) {
        await expect(s.getRange(key, start!, end!)).rejects.toMatchObject(refused);
      }
      await expect(s.getRange(`${prefix}/ranged/missing.bin`, 0, 10)).rejects.toMatchObject({ name: 'ProviderError', status: 404, retryable: false });
      // Cancelled before it starts, as the other transfers.
      const stop = new AbortController();
      stop.abort();
      await expect(s.getRange(key, 0, 9, { signal: stop.signal })).rejects.toMatchObject({ name: 'ProviderError', retryable: false, message: expect.stringContaining('cancelled') });
    });

    it('a reader may stop a range early: destroying its body ends the read, and the store answers the next one', async () => {
      const s = await factory();
      const bytes = randomBytes(150_000);
      const key = `${prefix}/ranged/stopped.mp4`;
      await s.put(key, bytes, { contentType: 'video/mp4' });
      const r = await s.getRange(key, 0, bytes.length - 1);
      const closed = new Promise((resolve) => r.body.once('close', resolve));
      for await (const chunk of r.body) {
        expect(chunk.byteLength).toBeGreaterThan(0);
        break;
      }
      await closed;
      expect(r.body.destroyed).toBe(true);
      const next = await s.getRange(key, 100, 199);
      expect((await drain(next.body)).equals(bytes.subarray(100, 200))).toBe(true);
    });

    it('getToFile of a missing object rejects as get does (status 404, not retryable) and writes nothing', async () => {
      const s = fileStorage(await factory());
      await withDir(async (dir) => {
        const out = join(dir, 'x', 'missing.bin');
        await expect(s.getToFile(`${prefix}/missing`, out)).rejects.toMatchObject({ name: 'ProviderError', status: 404, retryable: false });
        expect(existsSync(out)).toBe(false);
        expect(await partFiles(dir)).toEqual([]);
      });
    });
  });
}

export function runVoiceContract(name: string, factory: Factory<VoiceProvider>, voiceId?: string) {
  describe(`VoiceProvider contract: ${name}`, () => {
    it('lists voices', async () => {
      const v = await factory();
      expectInfo(v.info, 'VOICE');
      const voices = await v.getVoices();
      expect(voices.length).toBeGreaterThan(0);
      for (const voice of voices) expect(voice.id).toMatch(/\S/);
    });

    it('generates narration whose reported duration matches the audio', async () => {
      const v = await factory();
      const id = voiceId ?? (await v.getVoices())[0]!.id;
      const text = 'In the winter of 1636, a single tulip bulb could change hands several times in one day.';
      const r = await v.generateNarration({
        text,
        language: 'en',
        withTimestamps: true,
        settings: { voiceId: id, model: 'default', stability: 0.5, similarity: 0.75, style: 0, speed: 1 },
      });
      expectMeta(r.meta, v.info);
      expect(r.audio.byteLength).toBeGreaterThan(0);
      expect(r.durationMs).toBeGreaterThan(0);
      const meta = await v.getAudioMetadata(r.audio, r.mimeType);
      expect(Math.abs(meta.durationMs - r.durationMs)).toBeLessThanOrEqual(50);

      // Word timings, when returned, are ordered and inside the audio.
      if (r.alignment) {
        expect(r.alignment.length).toBeGreaterThan(0);
        for (let i = 0; i < r.alignment.length; i++) {
          const w = r.alignment[i]!;
          expect(w.endMs).toBeGreaterThan(w.startMs);
          if (i > 0) expect(w.startMs).toBeGreaterThanOrEqual(r.alignment[i - 1]!.startMs);
        }
        expect(r.alignment.at(-1)!.endMs).toBeLessThanOrEqual(r.durationMs + 50);
      }
    });

    it('describes its settings: normalising nothing gives their defaults, and the defaults fit', async () => {
      const v = await factory();
      const keys = v.settings.map((d) => d.key);
      expect(new Set(keys).size).toBe(keys.length);
      const defaults = Object.fromEntries(v.settings.map((d) => [d.key, d.default]));
      expect(v.normalizeSettings({})).toEqual({ settings: defaults, problems: [] });
      expect(v.normalizeSettings(defaults)).toEqual({ settings: defaults, problems: [] });
    });

    it('sends a model a subset of the settings, and names every key it does not send', async () => {
      const v = await factory();
      const { settings } = v.normalizeSettings({});
      const extra: ProviderSettingValues = { ...settings, notASetting: 1 };
      for (const model of new Set([...v.models, v.defaults.model, 'not-a-model'])) {
        const { sent, ignored } = v.sentSettings(extra, model);
        for (const [key, value] of Object.entries(sent)) expect(extra[key]).toBe(value);
        expect([...Object.keys(sent), ...ignored].sort()).toEqual(Object.keys(extra).sort());
        expect(ignored).toContain('notASetting');
      }
    });

    it('generates narration from provider settings', async () => {
      const v = await factory();
      const id = voiceId ?? (await v.getVoices())[0]!.id;
      const r = await v.generateNarration({ text: 'The bulbs were never planted.', language: 'en', withTimestamps: true, settings: { voiceId: id, model: v.defaults.model, provider: v.normalizeSettings({}).settings } });
      expectMeta(r.meta, v.info);
      expect(r.audio.byteLength).toBeGreaterThan(0);
      expect(r.durationMs).toBeGreaterThan(0);
    });
  });
}

export function runVideoContract(name: string, factory: Factory<VideoProvider>) {
  describe(`VideoProvider contract: ${name}`, () => {
    it('creates an image and follows it to completion', async () => {
      const p = await factory();
      expectInfo(p.info, 'VIDEO');
      const ticket = await p.createImage({ prompt: 'Haarlem tavern interior, 1636, candlelight', aspectRatio: '16:9' });
      expectMeta(ticket.meta, p.info);
      expect(ticket.providerJobId).toMatch(/\S/);
      const status = await waitForGeneration(p, ticket.providerJobId, { intervalMs: 1, timeoutMs: 60_000 });
      expect(status.state).toBe('SUCCEEDED');
      const asset = await p.downloadAsset(ticket.providerJobId);
      expect(asset.data.byteLength).toBeGreaterThan(0);
      expect(asset.mimeType).toMatch(/\//);
    });

    it('creates a video generation', async () => {
      const p = await factory();
      const ticket = await p.createVideo({ prompt: 'Slow push-in on a striped tulip', aspectRatio: '16:9', durationSec: 5 });
      expect(['QUEUED', 'RUNNING', 'SUCCEEDED']).toContain(ticket.state);
    });
  });
}

export function runAIContract(name: string, factory: Factory<AIProvider>) {
  describe(`AIProvider contract: ${name}`, () => {
    it('generates text with usage metadata', async () => {
      const ai = await factory();
      expectInfo(ai.info, 'AI');
      const r = await ai.generateText({ task: 'contract.text', messages: [{ role: 'user', content: 'Say hello.' }] });
      expect(r.text).toMatch(/\S/);
      expectMeta(r.meta, ai.info);
    });

    it('never returns structured output that fails its schema', async () => {
      const ai = await factory();
      const schema = z.object({ answer: z.string() });
      try {
        const r = await ai.generateObject({ task: 'contract.object', schemaName: 'Answer', schema, messages: [{ role: 'user', content: 'Answer.' }] });
        expect(schema.safeParse(r.object).success).toBe(true);
      } catch (err) {
        // Refusing is acceptable; returning invalid data is not.
        expect(err).toBeInstanceOf(Error);
      }
    });
  });
}

export function runResearchContract(name: string, factory: Factory<ResearchProvider>) {
  describe(`ResearchProvider contract: ${name}`, () => {
    it('returns search results with absolute URLs, within maxResults', async () => {
      const r = await factory();
      expectInfo(r.info, 'RESEARCH');
      const res = await r.search({ query: 'Dutch tulip market 1637 notarial records', maxResults: 3, depth: 'basic' });
      expectMeta(res.meta, r.info);
      expect(res.results.length).toBeGreaterThan(0);
      expect(res.results.length).toBeLessThanOrEqual(3);
      for (const hit of res.results) {
        expect(['http:', 'https:']).toContain(new URL(hit.url).protocol);
        expect(hit.title).toMatch(/\S/);
      }
    });

    it('accounts for every requested URL as retrieved or failed', async () => {
      const r = await factory();
      expect(r.maxBatchSize).toBeGreaterThan(0);
      const hits = (await r.search({ query: 'tulip mania historiography', maxResults: 2, depth: 'basic' })).results;
      const urls = hits.map((h) => h.url);
      const res = await r.fetchDocuments(urls);
      expectMeta(res.meta, r.info);
      const seen = [...res.documents.map((d) => d.url), ...res.failed.map((f) => f.url)];
      expect(seen.sort()).toEqual([...urls].sort());
      for (const d of res.documents) expect(d.text.length).toBeGreaterThan(0);
    });
  });
}

export function runRenderContract(name: string, factory: Factory<RenderProvider>) {
  describe(`RenderProvider contract: ${name}`, () => {
    it('renders a graphic and reports its status', async () => {
      const r = await factory();
      expectInfo(r.info, 'RENDER');
      const ticket = await r.renderGraphic({
        language: 'en',
        outputKey: 'contract-test/graphic.mp4',
        output: { width: 1920, height: 1080, fps: 30, container: 'mp4' },
        spec: {
          chartType: 'NUMBER_COUNTER',
          title: 'Counter',
          durationSec: 3,
          value: 100,
          from: 0,
          decimals: 0,
          approximate: false,
          annotations: [],
          animation: 'COUNT_UP',
          source: { citation: 'Contract test fixture', sourceIds: [] },
        },
      });
      const status = await r.getRenderStatus(ticket.renderId);
      expect(status.renderId).toBe(ticket.renderId);
      expect(['QUEUED', 'RUNNING', 'SUCCEEDED']).toContain(status.state);
    });
  });
}

export function runPublishingContract(name: string, factory: Factory<PublishingProvider>) {
  describe(`PublishingProvider contract: ${name}`, () => {
    it('reports published=true only together with a platform id and URL', async () => {
      const p = await factory();
      expectInfo(p.info, 'PUBLISHING');
      const r = await p.uploadVideo({
        videoKey: 'contract-test/final.mp4',
        title: 'Contract test (private)',
        description: 'Automated contract test upload',
        tags: [],
        language: 'en',
        privacy: 'private',
        madeForKids: false,
        containsSyntheticMedia: true,
      });
      expectMeta(r.meta, p.info);
      if (r.published) {
        expect(r.platformVideoId).toMatch(/\S/);
        expect(r.url).toMatch(/^https:\/\//);
      }
    });
  });
}

export function runImageContract(name: string, factory: Factory<ImageProvider>) {
  describe(`ImageProvider contract: ${name}`, () => {
    it('paints one image of exactly the requested size, with the seed and IMAGES usage recorded', async () => {
      const p = await factory();
      expectInfo(p.info, 'IMAGE');
      const r = await p.generate({ prompt: 'A tulip trader at a candle-lit table, oil painting', negativePrompt: 'text, watermark', width: 256, height: 144, seed: 42 });
      expectMeta(r.meta, p.info);
      expect(r.meta.usage).toEqual([{ unit: 'IMAGES', quantity: 1 }]);
      expect(sniffImage(r.bytes)).toEqual({ mimeType: r.mimeType, width: 256, height: 144 });
      expect([r.width, r.height, typeof r.seed]).toEqual([256, 144, 'number']);
      expect(r.costUsd === null || r.costUsd >= 0).toBe(true);
      expect(Array.isArray(r.notes)).toBe(true);
    });

    it('estimates before buying and checks without spending or throwing', async () => {
      const p = await factory();
      const e = p.estimateCostUsd({ width: 1920, height: 1088 });
      expect(e.usd === null || e.usd >= 0).toBe(true);
      expect(e.source).toMatch(/\S/);
      const c = await p.check();
      expect(typeof c.ok).toBe('boolean');
      expect(c.detail).toMatch(/\S/);
    });
  });
}

export function runMusicContract(name: string, factory: Factory<MusicProvider>) {
  describe(`MusicProvider contract: ${name}`, () => {
    it('composes a cue whose measured length matches the request, with AUDIO_SECONDS usage', async () => {
      const p = await factory();
      expectInfo(p.info, 'MUSIC');
      expect(p.disabled).toBeNull();
      const r = await p.compose({ prompt: 'Quiet baroque strings, tense, slow', lengthMs: 4_000, instrumental: true });
      expectMeta(r.meta, p.info);
      expect(r.meta.usage).toEqual([{ unit: 'AUDIO_SECONDS', quantity: 4 }]);
      expect(Math.abs(audioMetadata(r.bytes, r.mimeType).durationMs - r.durationMs)).toBeLessThanOrEqual(50);
      expect(Math.abs(r.durationMs - 4_000)).toBeLessThanOrEqual(100);
    });

    it('refuses lengths outside 3 s – 5 min before sending anything', async () => {
      const p = await factory();
      await expect(p.compose({ prompt: 'x', lengthMs: 1_000, instrumental: true })).rejects.toMatchObject({ retryable: false });
      await expect(p.compose({ prompt: 'x', lengthMs: 400_000, instrumental: true })).rejects.toMatchObject({ retryable: false });
    });
  });
}
