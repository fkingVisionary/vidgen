import { createHash, randomUUID } from 'node:crypto';
import type { Database, MediaAsset, Prisma } from '@docengine/database';
import { partSaved, transactionMayPass, writeAgain } from '@docengine/pipeline';
import { ProviderError, buildAssetKey, type SoundEffectResult, type StorageProvider, type VoiceProvider } from '@docengine/providers';
import { storeLibraryAsset } from '../assets.ts';
import { isPassing, storageFailed } from '../stage/service-wait.ts';
import { soundRequestText, type PlannedSound } from './plan.ts';

/**
 * The sounds of a render, made with the voice provider's sound effects, each
 * kept with the licence it was made under (`licence`, `licenceUrl`) and the
 * render that made it (`sfxRender`). Where they are kept depends on
 * SFX_REUSE_ACROSS_VIDEOS (KNOWN_ISSUES KI-322: whether keeping them for
 * other videos is within the provider's terms is the owner's to confirm):
 *
 * - Off (the default): a sound is the render's own, a media asset of its
 *   project, found again only by that render (the same bed under two scenes,
 *   the same knock twice, a retried mix). Nothing one render made is found
 *   by another: the next video generates its sounds again.
 * - On: the shared library. A sound is a library media asset (kind AMBIENCE
 *   or SFX, no project, no channel) under its key, generated once and reused
 *   by every later video. The sounds kept while it was off stay with their
 *   renders.
 *
 * Either way a render whose voice provider is real never reuses a MOCK sound.
 *
 * Never fails a render: a sound that cannot be had (no sound effects from the
 * provider, the render's ceiling, the provider refusing it, no credit) is left
 * out and said so; after a refusal that will not change (the key, no credit)
 * nothing more is asked for. An outage ends the try of the render instead: of
 * the file storage, or the database, that does not take what was made (KI-970),
 * and, while the job is tried again by itself, of the voice service (KI-969).
 * Taken for a refusal, a short one left the finished video without its sounds
 * for good: the mix is saved, and no later try asks again.
 */

/** The ledger's operation of a sound effect's generation (the voice slot's call). */
export const SOUND_EFFECT_OPERATION = 'soundEffect';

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

/** Whose sounds a render may find: its own only, or the shared library's (SFX_REUSE_ACROSS_VIDEOS). */
export interface SoundScope {
  acrossVideos: boolean;
  /** The render's project and id (a sample's id for a sample): where its own sounds are kept, and how they are found. */
  projectId: string;
  renderId: string;
}

export interface SoundLibraryDeps {
  db: Database;
  scope: SoundScope;
  storage: StorageProvider;
  voice: VoiceProvider;
  /** The job's ledger: the call, estimated at `usd`, is recorded (and priced) as the render's. */
  call: (fn: () => Promise<SoundEffectResult>, request: unknown, usd: number | null) => Promise<SoundEffectResult>;
  /** Whether a call estimated at `usd` still fits under the render's ceiling (null: no price, never fits). */
  fits: (usd: number | null) => Promise<boolean>;
  signal: AbortSignal;
  /**
   * KI-969: for a job that is tried again: whether it is once more after this try (`triesLeft`), and the wait for the
   * storage, where the job has one (`storing`; the wait for the voice service is `call`'s own). Absent: a sound that
   * gets no answer is left out, and not asked for once more.
   */
  waits?: { triesLeft: boolean; storing?: <T>(store: () => Promise<T>) => Promise<T> };
}

/** After so many asks in a row that got no answer the voice service is down: no more sounds are asked for (KI-969). */
const SILENT_SOUNDS = 2;

/**
 * Whether nothing came of asking for a sound, though nothing refused it: the voice service did not answer, or the
 * database was away as the call was noted down. One that was made, and that cannot be used, has its usage in `meta`:
 * that is an answer, and it is paid for.
 */
const unanswered = (err: unknown) => transactionMayPass(err) || (isPassing(err) && !(err as ProviderError).meta);

const kindOf = (role: PlannedSound['role']) => (role === 'ambience' ? 'AMBIENCE' : 'SFX');

const EXT: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac' };

/** A sound already kept under its key that the render may use: its own (reuse off), or the shared library's (on). A real render never takes a MOCK one. */
export async function findSound(db: Database, sound: Pick<PlannedSound, 'key' | 'role'>, opts: { allowMock: boolean; scope: SoundScope }) {
  const mock = opts.allowMock ? {} : { isMock: false };
  const where: Prisma.MediaAssetWhereInput = opts.scope.acrossVideos
    ? { kind: kindOf(sound.role), projectId: null, channelId: null, metadata: { path: ['sfxKey'], equals: sound.key }, ...mock }
    : { kind: kindOf(sound.role), projectId: opts.scope.projectId, AND: [{ metadata: { path: ['sfxKey'], equals: sound.key } }, { metadata: { path: ['sfxRender'], equals: opts.scope.renderId } }], ...mock };
  return db.mediaAsset.findFirst({ where, orderBy: { createdAt: 'asc' } });
}

/** A sound kept for the render that made it only: a media asset of its project (storage first: a row never names a missing object). */
async function storeRenderSound(db: Database, storage: StorageProvider, scope: SoundScope, a: { kind: 'AMBIENCE' | 'SFX'; bytes: Uint8Array; mimeType: string; durationMs: number; provider: string; isMock: boolean; metadata: Record<string, unknown> }): Promise<MediaAsset> {
  const id = randomUUID();
  const storageKey = buildAssetKey({ projectId: scope.projectId, kind: a.kind, assetId: id, ext: EXT[a.mimeType] ?? 'bin' });
  await storage.put(storageKey, a.bytes, { contentType: a.mimeType, metadata: { render: scope.renderId } });
  return db.mediaAsset.create({
    data: {
      id,
      projectId: scope.projectId,
      channelId: null,
      kind: a.kind,
      storageKey,
      mimeType: a.mimeType,
      sizeBytes: BigInt(a.bytes.byteLength),
      durationMs: a.durationMs,
      checksumSha256: createHash('sha256').update(a.bytes).digest('hex'),
      provider: a.provider,
      isMock: a.isMock,
      metadata: a.metadata as Prisma.InputJsonValue,
    },
  });
}

/**
 * true when the voice account's plan lets its sounds go in a public video, or the plan could not be told (the request
 * itself then says what is wrong); else why none are made. A mock voice is never asked (KI-867).
 */
async function commercialPlan(voice: VoiceProvider): Promise<true | string> {
  if (voice.info.mock || !voice.licence) return true;
  const licence = await voice.licence();
  return licence.commercial === false ? `the voice account's plan does not allow its sounds in a public video (${licence.detail}); nothing was spent` : true;
}

export async function ensureSounds(deps: SoundLibraryDeps, sounds: readonly PlannedSound[]): Promise<EnsuredSounds> {
  const out: EnsuredSounds = { files: new Map(), generated: 0, reused: 0, missing: [], notes: [] };
  const unique = [...new Map(sounds.map((s) => [s.key, s])).values()];
  const storing = deps.waits?.storing ?? (<T>(store: () => Promise<T>) => store());
  let stopped: string | null = null;
  let licensed: true | string | undefined;
  // How many asks in a row, up to now, got no answer. A sound that got none is asked for once more after the rest
  // (`asks` grows while it is read), whatever came of the next one: an outage as short as one sound's own waiting ended
  // between two sounds, and the first was left out of the finished video for good (KI-969).
  let silent = 0;
  const asks = [...unique];
  const again = new Set<string>();
  for (const s of asks) {
    deps.signal.throwIfAborted();
    const found = await findSound(deps.db, s, { allowMock: deps.voice.info.mock, scope: deps.scope });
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
    // Asked once, before the first sound is bought: a plan whose sounds may not go in a public video makes none (KI-867).
    if (licensed === undefined) licensed = await commercialPlan(deps.voice);
    if (licensed !== true) {
      stopped = licensed;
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
      const { seconds, loop } = s;
      const make = () => deps.voice.soundEffect!({ description: text, seconds, loop, signal: deps.signal });
      r = await deps.call(make, { task: 'sfx', key: s.key, text, seconds, loop }, usd);
      silent = 0;
    } catch (err) {
      if (deps.signal.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      silent = unanswered(err) ? silent + 1 : 0;
      if (deps.waits && silent) {
        const twice = again.has(s.key);
        // The sounds made so far are found again by the next try, which asks for the missing ones only.
        if (deps.waits.triesLeft && (twice || silent >= SILENT_SOUNDS)) throw err;
        if (silent >= SILENT_SOUNDS) {
          const down = transactionMayPass(err) ? 'the database' : 'the voice service';
          stopped = `${down} is not answering: ${message.slice(0, 200)}`;
        } else if (!twice) {
          again.add(s.key);
          asks.push(s);
          continue;
        }
      }
      // A refusal that will not change for the next sound (the key, no credit) stops the asking.
      if (err instanceof ProviderError && !err.retryable && (err.status === 401 || err.status === 402 || /credit|API key/i.test(message))) stopped = `the provider refused: ${message.slice(0, 200)}`;
      why(`the provider failed: ${message.slice(0, 200)}`);
      continue;
    }
    try {
      const kept = {
        kind: kindOf(s.role),
        bytes: r.bytes,
        mimeType: r.mimeType,
        durationMs: r.durationMs,
        provider: deps.voice.info.name,
        isMock: deps.voice.info.mock || r.meta.mock,
        metadata: { sfxKey: s.key, description: s.description, role: s.role, length: s.length, seconds: s.seconds, loop: s.loop, request: text, licence: r.licence.text, licenceUrl: r.licence.url, origin: 'generated', sfxRender: deps.scope.renderId, reuse: deps.scope.acrossVideos ? 'across-videos' : 'this-render' },
      } as const;
      const { db, storage, scope } = deps;
      const store = () =>
        scope.acrossVideos
          ? storeLibraryAsset(db, storage, { channelId: null, ...kept })
          : storeRenderSound(db, storage, scope, kept);
      // KI-970: stored again while the database is away: the sound is paid for. Where only the answer to a row that was
      // saved got lost, there are two of the sound: findSound takes the older one.
      const row = await writeAgain(() => storing(store), { signal: deps.signal });
      partSaved();
      out.files.set(s.key, { key: s.key, assetId: row.id, storageKey: row.storageKey, mimeType: row.mimeType, durationMs: r.durationMs, reused: false });
      out.generated++;
    } catch (err) {
      // KI-970: nor is the next sound bought for a storage, or a database, that is away: it could not be kept either.
      if (deps.signal.aborted || storageFailed(err, deps.storage) || transactionMayPass(err)) throw err;
      why(`it could not be stored: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
    }
  }
  if (stopped) out.notes.push(`no more sounds were asked for: ${stopped}`);
  return out;
}
