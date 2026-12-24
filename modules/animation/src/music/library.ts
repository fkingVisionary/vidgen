import { ImportTrackInput, TagTrackInput, type MusicTone, type MusicToneProfile } from '@docengine/core';
import type { Database, MusicTrack } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { StorageProvider } from '@docengine/providers';
import { storeLibraryAsset } from '../assets.ts';
import { trackEligible } from '../channel/guide.ts';
import type { EffectiveGuide } from '../channel/service.ts';
import { AudioMeasureError, measureAudio } from './measure.ts';

/**
 * The shared music library (A6, R4). A track is imported once — from bytes
 * (an upload) or a URL — with its licence fields and tags; its duration and
 * integrated loudness are measured with ffmpeg and the file is stored as a
 * library media asset (kind MUSIC). A channel's guide decides which tracks
 * are eligible: enabled, not under a Content-ID claim, at least one allowed
 * tone and no banned tone.
 */

export interface MusicLibraryDeps {
  db: Database;
  storage: StorageProvider;
  /** Injected for URL imports (tests never reach the network). */
  fetch?: typeof fetch;
}

export type TrackSource = { bytes: Uint8Array } | { url: string };

const MIME: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg' };
/** Largest file an import takes (a 10-minute 48 kHz stereo 24-bit WAV is ≈ 173 MB). */
export const MAX_TRACK_BYTES = 250 * 1024 * 1024;

export class TrackImportError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TrackImportError';
  }
}

/**
 * The answers that mean the site would not hand the file to the server (a bot check, a login, a rate limit, a legal
 * block), not that the link is broken: a person's browser usually still gets it, so the way round is a download in the
 * browser and an upload (SOUND-2).
 */
export const REFUSED_STATUSES: readonly number[] = [401, 403, 429, 451];

/** The site refused the server's download (one of REFUSED_STATUSES). */
export class DownloadRefusedError extends TrackImportError {
  readonly refused = true;
  constructor(
    readonly status: number,
    readonly url: string,
  ) {
    super(`The site refused the server's download (HTTP ${status}) of ${url}`);
    this.name = 'DownloadRefusedError';
  }
}

async function download(url: string, f: typeof fetch): Promise<Uint8Array> {
  const res = await f(url, { redirect: 'follow' });
  if (REFUSED_STATUSES.includes(res.status)) throw new DownloadRefusedError(res.status, url);
  if (!res.ok) throw new TrackImportError(`Download failed: HTTP ${res.status} for ${url}`);
  // KI-923: the size used to be checked only once the whole body was in memory. A declared length over the cap is
  // refused unread, and the bytes are counted as they arrive, since the length can be absent or wrong.
  const tooLarge = () => new TrackImportError(`The file is larger than ${MAX_TRACK_BYTES} bytes`);
  if (Number(res.headers.get('content-length')) > MAX_TRACK_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_TRACK_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** Imports a track (idempotent by `sourceKey`: a second import of the same key returns the first, downloading nothing). */
export async function importTrack(deps: MusicLibraryDeps, source: TrackSource, input: ImportTrackInput, actor: string): Promise<{ track: MusicTrack; created: boolean }> {
  const v = ImportTrackInput.parse(input);
  const { db } = deps;
  if (v.sourceKey) {
    const existing = await db.musicTrack.findUnique({ where: { sourceKey: v.sourceKey } });
    if (existing) return { track: existing, created: false };
  }
  const bytes = 'bytes' in source ? source.bytes : await download(source.url, deps.fetch ?? fetch);
  if (bytes.byteLength === 0) throw new TrackImportError('The file is empty');
  if (bytes.byteLength > MAX_TRACK_BYTES) throw new TrackImportError(`The file is larger than ${MAX_TRACK_BYTES} bytes`);
  let measured;
  try {
    measured = await measureAudio(bytes);
  } catch (err) {
    throw new TrackImportError(err instanceof AudioMeasureError ? err.message : `Could not measure the audio: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  const mimeType = MIME[measured.format];
  if (!mimeType) throw new TrackImportError(`Unsupported audio format "${measured.format}" (WAV, MP3, FLAC or Ogg only)`);
  const asset = await storeLibraryAsset(db, deps.storage, {
    channelId: null,
    kind: 'MUSIC',
    bytes,
    mimeType,
    durationMs: measured.durationMs,
    provider: v.source.toLowerCase(),
    isMock: deps.storage.info.mock,
    metadata: { title: v.title, licence: v.licence, attribution: v.attribution, originUrl: v.originUrl, sampleRate: measured.sampleRate, channels: measured.channels, loudnessLufs: measured.loudnessLufs },
  });
  try {
    const track = await db.musicTrack.create({
      data: {
        source: v.source,
        sourceKey: v.sourceKey,
        title: v.title,
        artist: v.artist,
        licence: v.licence,
        attribution: v.attribution,
        originUrl: v.originUrl ?? ('url' in source ? source.url : null),
        tones: v.tags.tones,
        energy: v.tags.energy,
        instrumentation: v.tags.instrumentation,
        durationMs: measured.durationMs,
        loudnessLufs: measured.loudnessLufs,
        assetId: asset.id,
        enabled: v.enabled,
        createdBy: actor,
      },
    });
    return { track, created: true };
  } catch (err) {
    if (v.sourceKey && !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002') {
      // Imported at the same time by someone else: theirs stands.
      await db.mediaAsset.delete({ where: { id: asset.id } }).catch(() => undefined);
      await deps.storage.delete(asset.storageKey).catch(() => undefined);
      return { track: await db.musicTrack.findUniqueOrThrow({ where: { sourceKey: v.sourceKey } }), created: false };
    }
    throw err;
  }
}

/** Corrects a track's tags or state (tones, energy, instrumentation, enabled, claim status). */
export async function tagTrack(db: Database, trackId: string, input: TagTrackInput): Promise<MusicTrack> {
  const v = TagTrackInput.parse(input);
  if (Object.values(v).every((x) => x === undefined)) throw new ConflictError('Nothing to change');
  const found = await db.musicTrack.findUnique({ where: { id: trackId }, select: { id: true } });
  if (!found) throw new NotFoundError('Music track', trackId);
  return db.musicTrack.update({ where: { id: trackId }, data: v });
}

type ToneProfile = Pick<MusicToneProfile, 'allowedTones' | 'bannedTones'>;
const profileOf = (g: EffectiveGuide | ToneProfile): ToneProfile => ('content' in g ? g.content.musicTone : g);

/** The library tracks a channel's guide allows (optionally of one tone), in a stable order (title, then id). */
export async function eligibleTracks(db: Database, guide: EffectiveGuide | ToneProfile, tone?: MusicTone): Promise<MusicTrack[]> {
  const profile = profileOf(guide);
  if (tone !== undefined && !profile.allowedTones.includes(tone)) return [];
  const tracks = await db.musicTrack.findMany({
    where: { enabled: true, claimStatus: { not: 'CLAIMED' }, tones: { hasSome: [...profile.allowedTones] }, ...(profile.bannedTones.length ? { NOT: { tones: { hasSome: [...profile.bannedTones] } } } : {}) },
    orderBy: [{ title: 'asc' }, { id: 'asc' }],
  });
  return tracks.filter((t) => trackEligible(t, profile, tone));
}
