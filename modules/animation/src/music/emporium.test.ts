import { ImportTrackInput, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { tonesAllowed } from '../channel/guide.ts';
import { EMPORIUM_TRACKS, emporiumImport, listedMs } from './emporium.ts';

describe('the Emporium manifest', () => {
  it('lists the 28 WAVs of the downloads page, each once', () => {
    expect(EMPORIUM_TRACKS).toHaveLength(28);
    expect(new Set(EMPORIUM_TRACKS.map((t) => t.key)).size).toBe(28);
    expect(new Set(EMPORIUM_TRACKS.map((t) => t.url)).size).toBe(28);
    for (const t of EMPORIUM_TRACKS) expect(t.url).toMatch(/^https:\/\/pmmusic\.pro\/wp-content\/uploads\/\d{4}\/\d{2}\/[^/]+\.wav$/);
    expect(listedMs({ listed: '5:19' })).toBe(319_000);
  });

  it('makes valid imports with the Emporium attribution', () => {
    for (const t of EMPORIUM_TRACKS) {
      const input = ImportTrackInput.parse(emporiumImport(t));
      expect(input.attribution).toBe(`Music: ${input.title} — Lud and Schlatt's Musical Emporium (Philip Milman / PM Music), https://pmmusic.pro/downloads/`);
      expect(input.sourceKey).toBe(`emporium:${t.key}`);
    }
    expect(emporiumImport(EMPORIUM_TRACKS.find((t) => t.key === 'blue-danube')!).title).toBe('The Blue Danube (Strauss)');
  });

  it('classical recordings are eligible for history & economics; the cosy album and game tracks never are', () => {
    const profile = historyEconomicsGuide('2026-11-30T00:00:00.000Z').musicTone;
    const classical = EMPORIUM_TRACKS.filter((t) => t.album.startsWith('classical'));
    const cosy = EMPORIUM_TRACKS.filter((t) => !t.album.startsWith('classical'));
    expect(classical).toHaveLength(14);
    expect(cosy).toHaveLength(14);
    for (const t of classical) expect(tonesAllowed(profile, t.tones), t.title).toBe(true);
    for (const t of cosy) {
      expect(t.tones).toEqual(['playful', 'novelty']);
      expect(tonesAllowed(profile, t.tones), t.title).toBe(false);
    }
  });
});
