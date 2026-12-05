import type { ImportTrackInput, MusicTone } from '@docengine/core';

/**
 * Lud and Schlatt's Musical Emporium (Philip Milman / PM Music): the free
 * WAV downloads listed on https://pmmusic.pro/downloads/ (28 files, static
 * wp-content links, read from the page on 2026-11-30), with suggested tags.
 * The classical re-recordings are tagged with the serious / dramatic /
 * melancholy / wonder / tense family and are eligible for history channels;
 * the "Lud and Schlatt Crossing" album and the video-game tracks are cosy
 * game-style music, tagged playful / novelty (R4: never on a history or
 * economics channel). Tags are suggestions made from the pieces, not from
 * listening tests: a person corrects them in the library (tagTrack).
 *
 * Nothing here downloads anything: `pnpm --filter @docengine/animation
 * import:emporium` does, when run by a person.
 */

export const EMPORIUM_PAGE = 'https://pmmusic.pro/downloads/';
export const EMPORIUM_ARTIST = 'Philip Milman (PM Music)';

export const EMPORIUM_LICENCE =
  'Free WAV download from Lud and Schlatt\'s Musical Emporium by Philip Milman (PM Music), https://pmmusic.pro/downloads/. Credit required as given in the attribution. The page states no further terms ("All Rights Reserved" footer): confirm monetised use with PM Music before publishing, and record any Content-ID claim on the track.';

export const emporiumAttribution = (title: string) => `Music: ${title} — Lud and Schlatt's Musical Emporium (Philip Milman / PM Music), https://pmmusic.pro/downloads/`;

export type EmporiumAlbum = 'classical-2026' | 'classical-earlier' | 'lud-and-schlatt-crossing' | 'video-game';

export interface EmporiumTrack {
  /** Stable key; the library's sourceKey is `emporium:<key>`. */
  key: string;
  title: string;
  /** The composer of a classical piece (null: an original by Philip Milman). */
  composer: string | null;
  album: EmporiumAlbum;
  url: string;
  /** The length the page lists (m:ss), checked against the measured file on import. */
  listed: string;
  tones: MusicTone[];
  energy: 1 | 2 | 3 | 4 | 5;
  instrumentation: string[];
}

const U = 'https://pmmusic.pro/wp-content/uploads/';

export const EMPORIUM_TRACKS: readonly EmporiumTrack[] = [
  // Classical Music Recordings (2026)
  { key: 'sugar-plum-fairy', title: 'Dance of the Sugar Plum Fairy', composer: 'Pyotr Ilyich Tchaikovsky', album: 'classical-2026', url: `${U}2026/11/Dance-of-the-Sugar-Plum-Fairy-PM-Music.wav`, listed: '1:53', tones: ['curious', 'wonder'], energy: 2, instrumentation: ['celesta', 'strings', 'woodwinds'] },
  { key: 'bach-prelude-in-c', title: 'Prelude 1 in C Major', composer: 'Johann Sebastian Bach', album: 'classical-2026', url: `${U}2026/11/JS-Bach-Prelude-in-C-Major-Lud-Version-PM-Music.wav`, listed: '2:48', tones: ['curious', 'wonder', 'serious'], energy: 1, instrumentation: ['piano'] },
  { key: 'the-swan', title: 'The Swan', composer: 'Camille Saint-Saëns', album: 'classical-2026', url: `${U}2026/11/The-Swan-Cello-PM-Music.wav`, listed: '3:31', tones: ['melancholy', 'wonder'], energy: 1, instrumentation: ['cello', 'piano'] },
  { key: 'moonlight-sonata-1', title: 'Moonlight Sonata Mvt 1', composer: 'Ludwig van Beethoven', album: 'classical-2026', url: `${U}2026/11/Moonlight-Sonata-Mvt1-PM-Music.wav`, listed: '5:53', tones: ['melancholy', 'serious', 'tense'], energy: 1, instrumentation: ['piano'] },
  { key: 'clair-de-lune', title: 'Clair de Lune', composer: 'Claude Debussy', album: 'classical-2026', url: `${U}2026/11/Clair-de-Lune-PM-Music.wav`, listed: '5:19', tones: ['wonder', 'melancholy'], energy: 1, instrumentation: ['piano'] },
  { key: 'toccata-and-fugue', title: 'Toccata and Fugue in D Minor', composer: 'Johann Sebastian Bach', album: 'classical-2026', url: `${U}2026/11/Toccata-and-Fugue-in-D-Minor-PM-Music.wav`, listed: '10:46', tones: ['dramatic', 'tense', 'dark'], energy: 4, instrumentation: ['organ'] },
  // Lud and Schlatt Crossing (album)
  { key: 'grand-opening', title: 'Grand Opening', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Grand-Opening-PM-Music.wav`, listed: '1:45', tones: ['playful', 'novelty'], energy: 3, instrumentation: ['marimba', 'pizzicato strings', 'woodwinds'] },
  { key: '10am', title: '10AM', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/10AM-PM-Music.wav`, listed: '1:29', tones: ['playful', 'novelty'], energy: 2, instrumentation: ['piano', 'woodwinds'] },
  { key: 'tax-office-day', title: 'Tax Office (Day)', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Tax-Office-Day-PM-Music.wav`, listed: '1:04', tones: ['playful', 'novelty'], energy: 2, instrumentation: ['piano', 'pizzicato strings'] },
  { key: 'dentists-office', title: "Dentist's Office", composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Dentists-Office-PM-Music.wav`, listed: '2:04', tones: ['playful', 'novelty'], energy: 2, instrumentation: ['piano', 'woodwinds'] },
  { key: '2pm', title: '2PM', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/2PM-PM-Music.wav`, listed: '2:01', tones: ['playful', 'novelty'], energy: 3, instrumentation: ['marimba', 'piano'] },
  { key: 'financial-obligations', title: 'Financial Obligations', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Financial-Obligations-PM-Music.wav`, listed: '1:30', tones: ['playful', 'novelty'], energy: 2, instrumentation: ['piano', 'pizzicato strings'] },
  { key: 'sunset-pier', title: 'Sunset Pier', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Sunset-Pier-PM-Music.wav`, listed: '2:40', tones: ['playful', 'novelty'], energy: 1, instrumentation: ['guitar', 'piano'] },
  { key: 'tax-office-night', title: 'Tax Office (Night)', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Tax-Office-Night-PM-Music.wav`, listed: '1:35', tones: ['playful', 'novelty'], energy: 1, instrumentation: ['piano', 'pizzicato strings'] },
  { key: '10pm', title: '10PM', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/10PM-PM-Music.wav`, listed: '1:19', tones: ['playful', 'novelty'], energy: 1, instrumentation: ['piano'] },
  { key: 'schlatts-basement', title: "Schlatt's Basement", composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Schlatts-Basement-PM-Music.wav`, listed: '1:28', tones: ['playful', 'novelty'], energy: 2, instrumentation: ['synth', 'bass'] },
  { key: 'ludwigs-lullaby', title: "Ludwig's Lullaby", composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/Ludwigs-Lullaby-PM-Music.wav`, listed: '2:11', tones: ['playful', 'novelty'], energy: 1, instrumentation: ['music box', 'piano'] },
  { key: '2am', title: '2AM', composer: null, album: 'lud-and-schlatt-crossing', url: `${U}2023/09/2AM-PM-Music.wav`, listed: '1:51', tones: ['playful', 'novelty'], energy: 1, instrumentation: ['piano'] },
  // Classical Music Recordings (earlier)
  { key: 'also-sprach-zarathustra', title: 'Also Sprach Zarathustra', composer: 'Richard Strauss', album: 'classical-earlier', url: `${U}2023/09/Also-Sprach-Zarathustra-PM-Music.wav`, listed: '1:48', tones: ['dramatic', 'wonder'], energy: 4, instrumentation: ['orchestra', 'brass', 'timpani', 'organ'] },
  { key: 'bach-cello-suite-1', title: 'Cello Suite No. 1 in G Major', composer: 'Johann Sebastian Bach', album: 'classical-earlier', url: `${U}2023/09/Bach-Cello-Suite-No.-1-G-Major-PM-Music.wav`, listed: '2:18', tones: ['serious', 'curious'], energy: 2, instrumentation: ['cello'] },
  { key: 'flower-duet', title: 'The Flower Duet', composer: 'Léo Delibes', album: 'classical-earlier', url: `${U}2023/09/The-Flower-Duet-PM-Music.wav`, listed: '1:27', tones: ['wonder', 'melancholy'], energy: 2, instrumentation: ['orchestra', 'strings', 'harp'] },
  { key: 'ride-of-the-valkyries', title: 'Ride of the Valkyries', composer: 'Richard Wagner', album: 'classical-earlier', url: `${U}2023/09/Ride-of-the-Valkyries-PM-Music.wav`, listed: '2:19', tones: ['dramatic', 'tense'], energy: 5, instrumentation: ['orchestra', 'brass', 'strings'] },
  { key: 'romeo-and-juliet', title: 'Romeo and Juliet', composer: 'Pyotr Ilyich Tchaikovsky', album: 'classical-earlier', url: `${U}2023/09/Romeo-and-Juliet-PM-Music.wav`, listed: '1:42', tones: ['dramatic', 'melancholy', 'tense'], energy: 3, instrumentation: ['orchestra', 'strings', 'brass'] },
  { key: 'vivaldi-winter', title: 'Winter', composer: 'Antonio Vivaldi', album: 'classical-earlier', url: `${U}2023/09/Winter-Vivaldi-PM-Music.wav`, listed: '3:44', tones: ['tense', 'dramatic'], energy: 4, instrumentation: ['strings', 'violin', 'harpsichord'] },
  { key: 'blue-danube', title: 'The Blue Danube', composer: 'Johann Strauss II', album: 'classical-earlier', url: `${U}2023/09/Blue-Danube-PM-Music.wav`, listed: '0:42', tones: ['wonder', 'uplifting'], energy: 2, instrumentation: ['orchestra', 'strings'] },
  { key: 'russian-dance', title: 'Russian Dance (Trepak)', composer: 'Pyotr Ilyich Tchaikovsky', album: 'classical-earlier', url: `${U}2023/09/Russian-Dance-PM-Music.wav`, listed: '1:14', tones: ['dramatic', 'uplifting'], energy: 5, instrumentation: ['orchestra', 'strings', 'tambourine'] },
  // Video Game Music Recordings
  { key: 'we-shop-song', title: 'We Shop Song', composer: null, album: 'video-game', url: `${U}2023/09/We-Shop-Song-PM-Music.wav`, listed: '2:12', tones: ['playful', 'novelty'], energy: 3, instrumentation: ['synth', 'piano'] },
  { key: 'the-25th-hour', title: 'The 25th Hour (Schlatt Crossing)', composer: null, album: 'video-game', url: `${U}2023/09/The-25th-Hour-Schlatt-Crossing-PM-Music.wav`, listed: '1:23', tones: ['playful', 'novelty'], energy: 2, instrumentation: ['piano', 'synth'] },
];

/** The listed length in ms ("5:19" → 319 000). */
export const listedMs = (t: Pick<EmporiumTrack, 'listed'>): number => {
  const [m, s] = t.listed.split(':').map(Number);
  return ((m ?? 0) * 60 + (s ?? 0)) * 1000;
};

/** The library import of one manifest track. */
export function emporiumImport(t: EmporiumTrack): ImportTrackInput {
  const surname = t.composer?.split(' ').filter((w) => !/^[IVX]+$/.test(w)).pop();
  const title = surname ? `${t.title} (${surname})` : t.title;
  return {
    source: 'EMPORIUM',
    sourceKey: `emporium:${t.key}`,
    title,
    artist: t.composer ? `${EMPORIUM_ARTIST}, after ${t.composer}` : EMPORIUM_ARTIST,
    licence: EMPORIUM_LICENCE,
    attribution: emporiumAttribution(title),
    originUrl: t.url,
    tags: { tones: t.tones, energy: t.energy, instrumentation: t.instrumentation },
  };
}

/** The album names the downloads page uses. */
export const EMPORIUM_ALBUM_NAMES: Record<EmporiumAlbum, string> = {
  'classical-2026': 'Classical Music Recordings (2026)',
  'classical-earlier': 'Classical Music Recordings',
  'lud-and-schlatt-crossing': 'Lud and Schlatt Crossing',
  'video-game': 'Video Game Music Recordings',
};

/**
 * The Emporium's WAVs are 24-bit 48 kHz stereo: 288 000 bytes a second. Checked on 2026-12-05 with one HEAD
 * request (SOUND-2): The Blue Danube (0:42) is 12 158 718 bytes. So the longest, the Toccata (10:46), is about
 * 186 MB, under MAX_TRACK_BYTES (250 MB); the others are 12 to 102 MB.
 */
export const EMPORIUM_WAV_BYTES_PER_SECOND = 288_000;

/** A track's file size, estimated from the length the page lists. */
export const emporiumBytes = (t: Pick<EmporiumTrack, 'listed'>): number => Math.round((listedMs(t) / 1000) * EMPORIUM_WAV_BYTES_PER_SECOND);

/** The file's name as a browser saves it ("Blue-Danube-PM-Music.wav"). */
export const emporiumFileName = (t: Pick<EmporiumTrack, 'url'>): string => decodeURIComponent(t.url.split('/').pop() ?? '');
