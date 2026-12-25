import { join } from 'node:path';
import {
  PRESENTER_CAST_ROLE,
  SOUND_ASKS,
  ServiceWait,
  ensureSounds,
  sfxCacheKey,
  storageFailed,
  type PlannedSound,
  type SoundScope,
} from '@docengine/animation';
import { CastPlanReport, type ChannelSfx, type OpeningStyle } from '@docengine/core';
import type { Database } from '@docengine/database';
import type { StageContext } from '@docengine/pipeline';
import { fileStorage, type SoundEffectResult } from '@docengine/providers';
import type { EffectCue, EffectLevelRule } from '@docengine/render';
import { z } from 'zod';
import type { FlashCharacter, FlashProp, FlashSound } from './title-flash.ts';

/**
 * What the frame render reads for a title flash (title-flash.ts builds it): the episode's opening style, and the
 * people and props of its stories' casts as the library holds them.
 */

/** Where a flash's sprites sit in the render's public directory. */
export const FLASH_PUBLIC = {
  pose: (characterKey: string, pose: string) => `flash/cast/${characterKey}/${pose}.png`,
  prop: (propKey: string) => `flash/props/${propKey}.png`,
  sound: (name: string, ext: string) => `flash/sounds/${name}.${ext}`,
} as const;

const SettingsParts = z.looseObject({ format: z.looseObject({ parts: z.array(z.looseObject({ part: z.string(), style: z.string().optional() })) }) });

/**
 * How the episode opens: its COLD_OPEN part's style in the format it was pitched with (episodes.settings, the
 * snapshot no later guide version changes). Absent, unreadable, or a style this code does not know: TEASER, the cold
 * open as it always was.
 */
export function openingStyleOf(settings: unknown): OpeningStyle {
  const parsed = SettingsParts.safeParse(settings);
  const style = parsed.success ? parsed.data.format.parts.find((p) => p.part === 'COLD_OPEN')?.style : undefined;
  return style === 'TITLE_FLASH' ? 'TITLE_FLASH' : 'TEASER';
}

/** A stored file a flash reads, by its path in the public directory. */
export interface FlashFile {
  storageKey: string;
  /** Its checksum (its asset id when none is stored): what the segment's hash records of it. */
  checksum: string;
}

export interface FlashCastGroup {
  /** A story's key (or, for a preview, the library's). */
  key: string;
  characters: FlashCharacter[];
  props: FlashProp[];
}

const RenderReportCast = z.looseObject({ castPlan: CastPlanReport.pick({ characters: true, props: true }).loose() });

/**
 * The cast of each story as its render's report planned it (castPlan: its people and props, in the plan's order),
 * each person with the poses the channel's library has approved (the base sprite as `neutral`), each prop approved.
 * Nothing is made: a person or prop the library has not approved is left out of the choice (a person keeps no pose).
 */
export async function storyCastOf(db: Database, channelId: string, stories: readonly { key: string; renderId: string }[]): Promise<{ groups: FlashCastGroup[]; files: Map<string, FlashFile> }> {
  const files = new Map<string, FlashFile>();
  const groups: FlashCastGroup[] = [];
  for (const s of stories) {
    const render = await db.animationRender.findUnique({ where: { id: s.renderId }, select: { report: true } });
    const plan = RenderReportCast.safeParse(render?.report).data?.castPlan;
    if (!plan) {
      groups.push({ key: s.key, characters: [], props: [] });
      continue;
    }
    groups.push(await castGroupOf(db, channelId, s.key, { characterKeys: plan.characters.map((c) => c.key), propKeys: plan.props.map((p) => p.key) }, files));
  }
  return { groups, files };
}

/**
 * A preview's cast: the channel library's approved people (never its presenter) and props, as one group (a preview
 * has no episode). The people in the library's order of age (the first the channel made first), at most `limit` of
 * each read.
 */
export async function libraryCastOf(db: Database, channelId: string, limit = 24): Promise<{ groups: FlashCastGroup[]; files: Map<string, FlashFile> }> {
  const files = new Map<string, FlashFile>();
  // Never the channel's presenter (the narrator mascot imported from the brand files): the flash casts story people.
  const characters = await db.castCharacter.findMany({ where: { channelId, status: 'APPROVED', role: { not: PRESENTER_CAST_ROLE } }, orderBy: [{ createdAt: 'asc' }, { key: 'asc' }], select: { key: true }, take: limit });
  const props = await db.castProp.findMany({ where: { channelId, status: 'APPROVED' }, orderBy: [{ createdAt: 'asc' }, { key: 'asc' }], select: { key: true }, take: limit });
  const group = await castGroupOf(db, channelId, 'library', { characterKeys: characters.map((c) => c.key), propKeys: props.map((p) => p.key) }, files);
  return { groups: [group], files };
}

async function castGroupOf(db: Database, channelId: string, groupKey: string, keys: { characterKeys: readonly string[]; propKeys: readonly string[] }, files: Map<string, FlashFile>): Promise<FlashCastGroup> {
  const characters: FlashCharacter[] = [];
  for (const key of [...new Set(keys.characterKeys)]) {
    const row = await db.castCharacter.findUnique({
      where: { channelId_key: { channelId, key } },
      select: {
        key: true,
        name: true,
        basis: true,
        role: true,
        status: true,
        baseAsset: { select: { id: true, storageKey: true, checksumSha256: true } },
        poses: { where: { status: 'APPROVED' }, orderBy: { poseKey: 'asc' }, select: { poseKey: true, spriteAsset: { select: { id: true, storageKey: true, checksumSha256: true } } } },
      },
    });
    if (!row || row.role === PRESENTER_CAST_ROLE) continue;
    const poses: Record<string, string> = {};
    if (row.status === 'APPROVED') {
      const add = (pose: string, asset: { id: string; storageKey: string; checksumSha256: string | null }) => {
        const path = FLASH_PUBLIC.pose(row.key, pose);
        poses[pose] = path;
        files.set(path, { storageKey: asset.storageKey, checksum: asset.checksumSha256 ?? asset.id });
      };
      add('neutral', row.baseAsset);
      for (const p of row.poses) if (p.poseKey !== 'neutral') add(p.poseKey, p.spriteAsset);
    }
    characters.push({ key: row.key, name: row.name, basis: row.basis, storyKey: groupKey, poses });
  }
  const props: FlashProp[] = [];
  for (const key of [...new Set(keys.propKeys)]) {
    const row = await db.castProp.findUnique({ where: { channelId_key: { channelId, key } }, select: { key: true, name: true, description: true, status: true, spriteAsset: { select: { id: true, storageKey: true, checksumSha256: true } } } });
    if (!row || row.status !== 'APPROVED') continue;
    const path = FLASH_PUBLIC.prop(row.key);
    files.set(path, { storageKey: row.spriteAsset.storageKey, checksum: row.spriteAsset.checksumSha256 ?? row.spriteAsset.id });
    props.push({ key: row.key, name: row.name, description: row.description, storyKey: groupKey, file: path });
  }
  return { key: groupKey, characters, props };
}

// ── The sounds ───────────────────────────────────────────────────────────────

/**
 * What one flash's sounds may cost (USD), a job's own ceiling under the frame project's cap: three sounds (a whoosh
 * and an impact of 0.6 s, a sting of 1.5 s) cost about $0.006 at the sound effects' price, and nothing when they are
 * found again (the same frame project's, or the shared library's with SFX_REUSE_ACROSS_VIDEOS).
 */
export const TITLE_FLASH_SOUND_CAP_USD = 0.05;

/**
 * The flash's level rule when the channel's profile has no `sfx`: each sound 12 dB under the voice (a spot effect's
 * loudest the profile allows is 10). With a profile's `sfx`, its own figures.
 */
export const TITLE_FLASH_EFFECT_RULE: EffectLevelRule = { ambience: { underSpeechDbBelowVoice: 24, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 12 }, toleranceDb: 2 };

export const flashEffectRule = (sfx: ChannelSfx | undefined | null): EffectLevelRule =>
  sfx ? { ambience: { ...sfx.ambience }, spot: { dbBelowVoice: sfx.spot.dbBelowVoice }, toleranceDb: sfx.toleranceDb } : TITLE_FLASH_EFFECT_RULE;

/** A flash sound's fades: its attack kept, a short tail (never longer than half of it). */
const FADE_IN_MS = 10;
const FADE_OUT_MS = 120;

/** The flash's sounds as the library plans them: one spot effect each, keyed by its description (one key, one file, every flash). */
export function flashPlannedSounds(sounds: readonly FlashSound[], segmentKey: string): PlannedSound[] {
  return sounds.map((s, i) => ({
    id: `${segmentKey}-${s.kind}-${i + 1}`,
    role: 'spot',
    length: 'short',
    description: s.description,
    key: sfxCacheKey('spot', 'short', s.description),
    seconds: s.seconds,
    loop: false,
    startMs: s.startMs,
    endMs: s.endMs,
    fadeInMs: FADE_IN_MS,
    fadeOutMs: Math.min(FADE_OUT_MS, Math.floor((s.endMs - s.startMs) / 2)),
    sectionKey: null,
    scenes: [segmentKey],
    word: null,
  }));
}

/** The mix's cues of the sounds that could be had (each no longer than its file). */
export function flashEffectCues(planned: readonly PlannedSound[], files: ReadonlyMap<string, { file: string; durationMs: number }>): EffectCue[] {
  return planned.flatMap((s) => {
    const f = files.get(s.key);
    if (!f) return [];
    const endMs = Math.min(s.endMs, s.startMs + f.durationMs);
    if (endMs - s.startMs < 80) return [];
    return [{ id: s.id, file: f.file, startMs: s.startMs, endMs, role: 'spot' as const, loop: false, fadeInMs: s.fadeInMs, fadeOutMs: Math.min(s.fadeOutMs, Math.floor((endMs - s.startMs) / 2)) }];
  });
}

/** The provider operation a sound effect is recorded under (as a story render's). */
const SOUND_EFFECT_OPERATION = 'soundEffect';
const AUDIO_EXT: Record<string, string> = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/ogg': 'ogg' };

/** A flash's sounds as the mix places them, and what the report says of them. */
export interface FlashSounds {
  cues: EffectCue[];
  placed: { id: string; key: string; startMs: number; endMs: number; assetId: string | null }[];
  generated: number;
  reused: number;
  missing: { key: string; why: string }[];
  notes: string[];
  /** What the sounds generated in this call were estimated at (USD). */
  costUsd: number;
}

/**
 * A flash's sounds, through the sound effects library (ensureSounds): each found again in `scope` (the shared
 * library with SFX_REUSE_ACROSS_VIDEOS), else generated when `fits` allows its price (each call through the job's
 * ledger), then fetched into `dir`. A sound that cannot be had is left out and said so. A voice service that does not
 * answer is asked a few times over some minutes, as for a story's render, and after that fails it while the job is
 * tried again by itself (KI-969). A file storage or a database that is away fails it in the last try too (KI-970). The
 * parts already made are kept, and the opening is not finished for good without its sounds.
 */
export async function flashSoundsFor(ctx: StageContext, a: { sounds: readonly FlashSound[]; segmentKey: string; scope: SoundScope; fits: (usd: number) => Promise<boolean>; dir: string }): Promise<FlashSounds> {
  const planned = flashPlannedSounds(a.sounds, a.segmentKey);
  const { name } = ctx.providers.voice.info;
  const wait = new ServiceWait({
    signal: ctx.signal,
    service: () => 'voice service',
    say: (line, data) => ctx.progress(line, { ...data, segmentKey: a.segmentKey }),
  });
  let madeUsd = 0;
  const ensured = await ensureSounds(
    {
      db: ctx.db,
      scope: a.scope,
      storage: ctx.providers.storage,
      voice: ctx.providers.voice,
      call: async (fn, request, usd) => {
        const summarize = (x: SoundEffectResult) => ({ durationMs: x.durationMs, mimeType: x.mimeType });
        const ask = () => ctx.callProvider('voice', SOUND_EFFECT_OPERATION, fn, { request, summarize });
        const fits = async () => usd !== null && a.fits(usd);
        const made = await wait.outlast(ask, { usd, sound: { by: name, asks: SOUND_ASKS }, fits });
        madeUsd += usd ?? 0;
        return made;
      },
      fits: async (usd) => usd !== null && a.fits(usd),
      signal: ctx.signal,
      waits: { triesLeft: ctx.job.attempts < ctx.job.maxAttempts },
    },
    planned,
  );
  const storage = fileStorage(ctx.providers.storage);
  const files = new Map<string, { file: string; durationMs: number }>();
  for (const f of ensured.files.values()) {
    const file = join(a.dir, `${f.assetId}.${AUDIO_EXT[f.mimeType] ?? 'bin'}`);
    try {
      await storage.getToFile(f.storageKey, file, { signal: ctx.signal });
      files.set(f.key, { file, durationMs: f.durationMs });
    } catch (err) {
      ctx.signal.throwIfAborted();
      // The sound was made, and paid for: the next try mixes it in (KI-970).
      if (storageFailed(err, storage)) throw err;
      ensured.missing.push({ key: f.key, why: `its file could not be read from storage: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` });
    }
  }
  const cues = flashEffectCues(planned, files);
  const keyOf = new Map(planned.map((p) => [p.id, p.key]));
  const placed = cues.map((c) => ({ id: c.id!, key: keyOf.get(c.id!)!, startMs: c.startMs, endMs: c.endMs, assetId: ensured.files.get(keyOf.get(c.id!)!)?.assetId ?? null }));
  return { cues, placed, generated: ensured.generated, reused: ensured.reused, missing: ensured.missing, notes: ensured.notes, costUsd: +madeUsd.toFixed(6) };
}
