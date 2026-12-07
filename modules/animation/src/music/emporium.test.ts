import { ImportTrackInput, historyEconomicsGuide } from '@docengine/core';
import { sayWhatGuide } from '@docengine/channel';
import { describe, expect, it } from 'vitest';
import { tonesAllowed, trackEligible } from '../channel/guide.ts';
import { EMPORIUM_ALBUM_NAMES, EMPORIUM_TRACKS, EMPORIUM_WAV_BYTES_PER_SECOND, emporiumBytes, emporiumFileName, emporiumImport, listedMs } from './emporium.ts';
import { MAX_TRACK_BYTES } from './library.ts';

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

describe('the Emporium for the upload (SOUND-2)', () => {
  it('estimates each file from its listed length: the largest (the Toccata, about 186 MB) is under the upload limit', () => {
    // One HEAD request on 2026-12-05: The Blue Danube (0:42) is 12 158 718 bytes, 24-bit 48 kHz stereo.
    expect(EMPORIUM_WAV_BYTES_PER_SECOND).toBe(48_000 * 3 * 2);
    const danube = EMPORIUM_TRACKS.find((t) => t.key === 'blue-danube')!;
    expect(Math.abs(emporiumBytes(danube) - 12_158_718) / 12_158_718).toBeLessThan(0.01);
    const sizes = EMPORIUM_TRACKS.map((t) => ({ key: t.key, mb: Math.round(emporiumBytes(t) / 1e6) }));
    expect(sizes.toSorted((a, b) => b.mb - a.mb).slice(0, 3)).toEqual([
      { key: 'toccata-and-fugue', mb: 186 },
      { key: 'moonlight-sonata-1', mb: 102 },
      { key: 'clair-de-lune', mb: 92 },
    ]);
    for (const t of EMPORIUM_TRACKS) expect(emporiumBytes(t), t.key).toBeLessThan(MAX_TRACK_BYTES);
  });

  it('names the file as a browser saves it, and the album as the page does', () => {
    expect(emporiumFileName(EMPORIUM_TRACKS.find((t) => t.key === 'the-swan')!)).toBe('The-Swan-Cello-PM-Music.wav');
    expect(new Set(EMPORIUM_TRACKS.map(emporiumFileName)).size).toBe(28);
    expect(Object.keys(EMPORIUM_ALBUM_NAMES).sort()).toEqual([...new Set(EMPORIUM_TRACKS.map((t) => t.album))].sort());
  });

  it('prefills the upload: title, artist, licence, credit line and tags, with the import\'s source key', () => {
    const swan = emporiumImport(EMPORIUM_TRACKS.find((t) => t.key === 'the-swan')!);
    expect(swan).toEqual({
      source: 'EMPORIUM',
      sourceKey: 'emporium:the-swan',
      title: 'The Swan (Saint-Saëns)',
      artist: 'Philip Milman (PM Music), after Camille Saint-Saëns',
      licence: expect.stringContaining('Free WAV download from Lud and Schlatt\'s Musical Emporium'),
      attribution: "Music: The Swan (Saint-Saëns) — Lud and Schlatt's Musical Emporium (Philip Milman / PM Music), https://pmmusic.pro/downloads/",
      originUrl: 'https://pmmusic.pro/wp-content/uploads/2026/11/The-Swan-Cello-PM-Music.wav',
      tags: { tones: ['melancholy', 'wonder'], energy: 1, instrumentation: ['cello', 'piano'] },
    });
  });

  it("Say What?'s tone profile allows the whole Emporium since SW-045: the 14 classical recordings and the 14 cosy album and game tracks", () => {
    const profile = sayWhatGuide().musicTone;
    const eligible = EMPORIUM_TRACKS.filter((t) => trackEligible({ enabled: true, claimStatus: 'NONE', tones: t.tones }, profile)).map((t) => t.key);
    expect(eligible).toEqual(EMPORIUM_TRACKS.map((t) => t.key));
    expect(eligible).toHaveLength(28);
    // Before SW-045 'novelty' was banned, so only the classical pieces could play; these are the ones that now can too.
    expect(EMPORIUM_TRACKS.filter((t) => !t.album.startsWith('classical')).map((t) => t.key).sort()).toEqual(
      [
        'grand-opening',
        '10am',
        'tax-office-day',
        'dentists-office',
        '2pm',
        'financial-obligations',
        'sunset-pier',
        'tax-office-night',
        '10pm',
        'schlatts-basement',
        'ludwigs-lullaby',
        '2am',
        'we-shop-song',
        'the-25th-hour',
      ].sort(),
    );
  });
});
