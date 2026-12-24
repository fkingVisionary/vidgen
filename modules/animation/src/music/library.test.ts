import type { Database } from '@docengine/database';
import { encodeWav, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { EMPORIUM_TRACKS, emporiumImport } from './emporium.ts';
import { DownloadRefusedError, MAX_TRACK_BYTES, REFUSED_STATUSES, TrackImportError, importTrack } from './library.ts';

/**
 * A refused download (SOUND-2): the site answers the server with a refusal (a bot check's 403, a rate limit's 429),
 * not a broken link, and the error says so in plain words. Nothing reaches the network: fetch is a scripted fake.
 */

const danube = EMPORIUM_TRACKS.find((t) => t.key === 'blue-danube')!;
const noTrackYet = { musicTrack: { findUnique: async () => null } } as unknown as Database;
const storage = { info: { mock: true } } as unknown as StorageProvider;
const answering = (status: number) => (async () => new Response(null, { status })) as unknown as typeof fetch;

describe('a refused download', () => {
  it('a 403, 401, 429 or 451 is the site refusing the server, in plain words', async () => {
    expect(REFUSED_STATUSES).toEqual([401, 403, 429, 451]);
    const err = await importTrack({ db: noTrackYet, storage, fetch: answering(403) }, { url: danube.url }, emporiumImport(danube), 'test').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DownloadRefusedError);
    expect(err).toBeInstanceOf(TrackImportError);
    expect((err as DownloadRefusedError).message).toBe(`The site refused the server's download (HTTP 403) of ${danube.url}`);
    expect((err as DownloadRefusedError).refused).toBe(true);
    for (const status of [401, 429, 451]) {
      await expect(importTrack({ db: noTrackYet, storage, fetch: answering(status) }, { url: danube.url }, emporiumImport(danube), 'test')).rejects.toBeInstanceOf(DownloadRefusedError);
    }
  });

  it('a missing file or a server error is a failed download, not a refusal', async () => {
    for (const status of [404, 500]) {
      const err = await importTrack({ db: noTrackYet, storage, fetch: answering(status) }, { url: danube.url }, emporiumImport(danube), 'test').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(TrackImportError);
      expect(err).not.toBeInstanceOf(DownloadRefusedError);
      expect((err as Error).message).toBe(`Download failed: HTTP ${status} for ${danube.url}`);
    }
  });
});

/**
 * A download's size (KI-923): the cap is applied to the declared length before anything is read and to the bytes as
 * they arrive, so a missing or wrong length cannot get a larger file into memory. The bodies here are streams that
 * hand out one small block again and again: nothing of the cap's size is ever allocated.
 */
describe('a download larger than the cap', () => {
  const BLOCK = new Uint8Array(4 * 1024 * 1024);
  const tooLarge = `The file is larger than ${MAX_TRACK_BYTES} bytes`;

  /** A body of `blocks` blocks, counting what was asked of it. */
  function body(blocks: number, block: Uint8Array = BLOCK) {
    const seen = { sent: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (seen.sent >= blocks) controller.close();
          else {
            seen.sent++;
            controller.enqueue(block);
          }
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { stream, seen };
  }
  const serving = (stream: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) => (async () => new Response(stream, { status: 200, headers })) as unknown as typeof fetch;
  const importFrom = (fetch: typeof globalThis.fetch, db: Database = noTrackYet) => importTrack({ db, storage, fetch }, { url: danube.url }, emporiumImport(danube), 'test').catch((e: unknown) => e);

  it('is refused by its declared length, before any of it is read', async () => {
    const b = body(1);
    const err = await importFrom(serving(b.stream, { 'content-length': String(MAX_TRACK_BYTES + 1) }));
    expect(err).toBeInstanceOf(TrackImportError);
    expect(err).not.toBeInstanceOf(DownloadRefusedError);
    expect((err as Error).message).toBe(tooLarge);
    expect(b.seen).toEqual({ sent: 0, cancelled: true });
  });

  it('is refused while it arrives when no length is declared, and the rest is not read', async () => {
    const over = Math.floor(MAX_TRACK_BYTES / BLOCK.byteLength) + 1;
    const b = body(over + 50);
    const err = await importFrom(serving(b.stream));
    expect(err).toBeInstanceOf(TrackImportError);
    expect((err as Error).message).toBe(tooLarge);
    // Stopped at the block that crossed the cap.
    expect(b.seen).toEqual({ sent: over, cancelled: true });
  });

  it('is refused while it arrives when the declared length is a lie', async () => {
    const over = Math.floor(MAX_TRACK_BYTES / BLOCK.byteLength) + 1;
    for (const declared of ['1024', '0', 'not-a-number', '-5']) {
      const b = body(over + 50);
      const err = await importFrom(serving(b.stream, { 'content-length': declared }));
      expect(err, declared).toBeInstanceOf(TrackImportError);
      expect((err as Error).message, declared).toBe(tooLarge);
      expect(b.seen, declared).toEqual({ sent: over, cancelled: true });
    }
  });

  it('a declared length of exactly the cap is not refused for its size', async () => {
    const b = body(1, new TextEncoder().encode('not audio at all'));
    const err = await importFrom(serving(b.stream, { 'content-length': String(MAX_TRACK_BYTES) }));
    expect(err).toBeInstanceOf(TrackImportError);
    expect((err as Error).message).toMatch(/^Not a readable audio file/);
    expect(b.seen.sent).toBe(1);
  });

  it('a track under the cap arrives whole, whatever blocks it comes in and whether or not its length is declared', async () => {
    const rate = 22_050;
    const samples = new Int16Array(rate);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8_000);
    const wav = encodeWav(samples, rate);
    for (const declared of [true, false]) {
      // Served in uneven blocks.
      const blocks: Uint8Array[] = [];
      for (let at = 0, n = 1; at < wav.byteLength; at += n, n = n * 3 + 7) blocks.push(wav.subarray(at, Math.min(wav.byteLength, at + n)));
      let next = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (next >= blocks.length) controller.close();
          else controller.enqueue(blocks[next++]!);
        },
      });
      const stored: Uint8Array[] = [];
      const store = { info: { mock: true }, put: async (_key: string, bytes: Uint8Array) => void stored.push(bytes) } as unknown as StorageProvider;
      const db = {
        musicTrack: { findUnique: async () => null, create: async ({ data }: { data: Record<string, unknown> }) => ({ id: 'track-1', ...data }) },
        mediaAsset: { create: async ({ data }: { data: Record<string, unknown> }) => data },
      } as unknown as Database;
      const fetch = serving(stream, declared ? { 'content-length': String(wav.byteLength) } : {});
      const r = await importTrack({ db, storage: store, fetch }, { url: danube.url }, emporiumImport(danube), 'test');
      expect(r.created).toBe(true);
      expect(r.track.durationMs).toBeGreaterThanOrEqual(990);
      expect(r.track.durationMs).toBeLessThanOrEqual(1010);
      expect(blocks.length).toBeGreaterThan(3);
      expect(stored).toHaveLength(1);
      expect(stored[0]!.constructor).toBe(Uint8Array);
      expect(Buffer.from(stored[0]!).equals(Buffer.from(wav))).toBe(true);
    }
  });

  it('an empty answer is still an empty file', async () => {
    const err = await importFrom(answering(200));
    expect(err).toBeInstanceOf(TrackImportError);
    expect((err as Error).message).toBe('The file is empty');
    expect(((await importFrom(serving(body(0).stream))) as Error).message).toBe('The file is empty');
  });
});
