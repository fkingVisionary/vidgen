import type { Database } from '@docengine/database';
import type { StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { EMPORIUM_TRACKS, emporiumImport } from './emporium.ts';
import { DownloadRefusedError, REFUSED_STATUSES, TrackImportError, importTrack } from './library.ts';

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
