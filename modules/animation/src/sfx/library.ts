import type { Database } from '@docengine/database';
import { ProviderError, type SoundEffectResult, type StorageProvider, type VoiceProvider } from '@docengine/providers';
import { storeLibraryAsset } from '../assets.ts';
import { soundRequestText, type PlannedSound } from './plan.ts';

/**
 * The shared sound library: each sound is generated once, with the voice
 * provider's sound effects, and kept as a library media asset (kind AMBIENCE
 * or SFX, no project, no channel) under its key, with the licence it was
 * made under. Every later video reuses it. A render whose voice provider is
 * real never reuses a MOCK sound.
 *
 * Never fails a render: a sound that cannot be had (no sound effects from the
 * provider, the render's ceiling, the provider down or refusing, no credit)
 * is left out and said so; after a refusal that will not change (the key, no
 * credit) nothing more is asked for.
 */

export interface SoundFile {
  key: string;
  assetId: string;
  storageKey: string;
  mimeType: string;
  durationMs: number;
  /** Already in the library (nothing paid for it in this render). */
  reused: boolean;
}

export interface EnsuredSounds {
  /** By library key. */
  files: Map<string, SoundFile>;
  generated: number;
  reused: number;
  /** Keys that could not be had, with why. */
  missing: { key: string; why: string }[];
  notes: string[];
}

export interface SoundLibraryDeps {
  db: Database;
  storage: StorageProvider;
  voice: VoiceProvider;
  /** The job's ledger: the call is recorded (and priced) as the render's. */
  call: (fn: () => Promise<SoundEffectResult>, request: unknown) => Promise<SoundEffectResult>;
  /** Whether a call estimated at `usd` still fits under the render's ceiling (null: no price, never fits). */
  fits: (usd: number | null) => Promise<boolean>;
  signal: AbortSignal;
}

const kindOf = (role: PlannedSound['role']) => (role === 'ambience' ? 'AMBIENCE' : 'SFX');

/** A sound already in the shared library by its key (a real render never takes a MOCK one). */
export async function findSound(db: Database, sound: Pick<PlannedSound, 'key' | 'role'>, opts: { allowMock: boolean }) {
  return db.mediaAsset.findFirst({
    where: { kind: kindOf(sound.role), projectId: null, channelId: null, metadata: { path: ['sfxKey'], equals: sound.key }, ...(opts.allowMock ? {} : { isMock: false }) },
    orderBy: { createdAt: 'asc' },
  });
}

export async function ensureSounds(deps: SoundLibraryDeps, sounds: readonly PlannedSound[]): Promise<EnsuredSounds> {
  const out: EnsuredSounds = { files: new Map(), generated: 0, reused: 0, missing: [], notes: [] };
  const unique = [...new Map(sounds.map((s) => [s.key, s])).values()];
  let stopped: string | null = null;
  for (const s of unique) {
    deps.signal.throwIfAborted();
    const found = await findSound(deps.db, s, { allowMock: deps.voice.info.mock });
    if (found) {
      out.files.set(s.key, { key: s.key, assetId: found.id, storageKey: found.storageKey, mimeType: found.mimeType, durationMs: found.durationMs ?? Math.round(s.seconds * 1000), reused: true });
      out.reused++;
      continue;
    }
    const why = (reason: string) => out.missing.push({ key: s.key, why: reason });
    if (stopped) {
      why(stopped);
      continue;
    }
    if (!deps.voice.soundEffect) {
      stopped = 'the voice provider makes no sound effects';
      why(stopped);
      continue;
    }
    const usd = deps.voice.soundEffectUsd?.(s.seconds) ?? null;
    if (!(await deps.fits(usd))) {
      why(usd === null ? 'the sound effect has no price' : `generating it (≈ $${usd.toFixed(3)}) would pass the render's ceiling`);
      continue;
    }
    const text = soundRequestText(s.role, s.description);
    let r: SoundEffectResult;
    try {
      r = await deps.call(() => deps.voice.soundEffect!({ description: text, seconds: s.seconds, loop: s.loop, signal: deps.signal }), { task: 'sfx', key: s.key, text, seconds: s.seconds, loop: s.loop });
    } catch (err) {
      if (deps.signal.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      // A refusal that will not change for the next sound (the key, no credit) stops the asking.
      if (err instanceof ProviderError && !err.retryable && (err.status === 401 || err.status === 402 || /credit|API key/i.test(message))) stopped = `the provider refused: ${message.slice(0, 200)}`;
      why(`the provider failed: ${message.slice(0, 200)}`);
      continue;
    }
    try {
      const row = await storeLibraryAsset(deps.db, deps.storage, {
        channelId: null,
        kind: kindOf(s.role),
        bytes: r.bytes,
        mimeType: r.mimeType,
        durationMs: r.durationMs,
        provider: deps.voice.info.name,
        isMock: deps.voice.info.mock || r.meta.mock,
        metadata: { sfxKey: s.key, description: s.description, role: s.role, length: s.length, seconds: s.seconds, loop: s.loop, request: text, licence: r.licence.text, licenceUrl: r.licence.url, origin: 'generated' },
      });
      out.files.set(s.key, { key: s.key, assetId: row.id, storageKey: row.storageKey, mimeType: row.mimeType, durationMs: r.durationMs, reused: false });
      out.generated++;
    } catch (err) {
      if (deps.signal.aborted) throw err;
      why(`it could not be stored: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
    }
  }
  if (stopped) out.notes.push(`no more sounds were asked for: ${stopped}`);
  return out;
}
