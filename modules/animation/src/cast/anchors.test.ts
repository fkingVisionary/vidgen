import type { Database } from '@docengine/database';
import { ProviderError, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { loadAnchors } from './anchors.ts';

/**
 * KI-970: every error of a style anchor's read was a note, and the story was then drawn from words only. Only an
 * anchor that is not there may be drawn without.
 */
describe('loadAnchors', () => {
  const anchors = { character: 'asset-figure', set: 'asset-street' };
  const db = (known: string[]) =>
    ({ mediaAsset: { findUnique: async ({ where }: { where: { id: string } }) => (known.includes(where.id) ? { storageKey: `${where.id}.png` } : null) } }) as unknown as Database;
  const storage = (get: (key: string) => Promise<Uint8Array>) => ({ get }) as unknown as StorageProvider;
  const bytes = (key: string) => new TextEncoder().encode(key);

  it('reads both, and leaves out with a note only what is not there: no such asset, or no such file', async () => {
    expect(await loadAnchors(db(['asset-figure', 'asset-street']), storage(async (key) => bytes(key)), anchors)).toEqual({
      character: { assetId: 'asset-figure', bytes: bytes('asset-figure.png') }, set: { assetId: 'asset-street', bytes: bytes('asset-street.png') }, problems: [],
    });
    const gone = storage(async (key) => {
      if (key === 'asset-street.png') throw new ProviderError('mock', `GET ${key}: HTTP 404`, false, { status: 404 });
      return bytes(key);
    });
    expect(await loadAnchors(db(['asset-street']), gone, anchors)).toEqual({
      character: null, set: null,
      problems: ['the character style anchor asset-figure cannot be read (no such asset)', 'the set style anchor asset-street cannot be read ([mock] GET asset-street.png: HTTP 404)'],
    });
    expect(await loadAnchors(db([]), gone, { character: null, set: null })).toEqual({ character: null, set: null, problems: [] });
  });

  it('throws what the storage or the database could not answer, as it is, so that nothing is painted without them', async () => {
    const down = new ProviderError('mock', 'GET: HTTP 503', true, { status: 503 });
    await expect(loadAnchors(db(['asset-figure']), storage(async () => { throw down; }), anchors)).rejects.toBe(down);
    const away = new Error('Connection terminated unexpectedly');
    const noDb = { mediaAsset: { findUnique: async () => { throw away; } } } as unknown as Database;
    await expect(loadAnchors(noDb, storage(async (key) => bytes(key)), anchors)).rejects.toBe(away);
  });
});
