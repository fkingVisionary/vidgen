import type { StorageProvider } from '@docengine/providers';
import { z } from 'zod';
import { SceneSoundOutput } from './prompt.ts';

/**
 * What a sample keeps of its sound for the Sample page's "Sound preview" (SOUND-3): the narration it was mixed with
 * and where it sits on the output timeline, the scenes and words as the sound plan read them, the choreographer's
 * sound answers, and the scenes as the music cue plan read them. Stored in the sample's job result (`sound`), small
 * (a 30 s sample: a few dozen words), so the preview can mix the same story again with real sounds without staging
 * it again.
 */

export const SOUND_STAGING_VERSION = 1;

const Ms = z.number().int();

export const SoundStaging = z.object({
  version: z.literal(SOUND_STAGING_VERSION),
  durationMs: Ms.positive(),
  /** The narration's offset on the output timeline (the title card before it). */
  offsetMs: Ms,
  /** The narration as one audio file (the sample's media asset). */
  narrationAssetId: z.string().min(1),
  scenes: z.array(
    z.object({
      id: z.string(),
      shotKey: z.string().nullable(),
      startMs: Ms,
      endMs: Ms,
      sectionKey: z.string().nullable(),
      place: z.string().nullable(),
      action: z.string().optional(),
      purpose: z.string().nullable().optional(),
      beat: z.string().nullable().optional(),
    }),
  ),
  words: z.array(z.object({ id: z.string(), startMs: Ms, endMs: Ms, text: z.string().optional() })),
  /** The choreographer's sound per shot. */
  answers: z.record(z.string(), SceneSoundOutput),
  /** The scenes as the music cue plan reads them (purpose, mood, section). */
  cueScenes: z.array(z.object({ id: z.string(), startMs: Ms, endMs: Ms, purpose: z.string().nullable().optional(), mood: z.string().nullable().optional(), sectionKey: z.string().nullable().optional() })),
});
export type SoundStaging = z.infer<typeof SoundStaging>;

/** What a mix step planned its sound with. */
interface Planned {
  durationMs: number;
  offsetMs: number;
  scenes: readonly SoundStaging['scenes'][number][];
  words: readonly SoundStaging['words'][number][];
  answers: ReadonlyMap<string, SceneSoundOutput>;
  cueScenes: readonly SoundStaging['cueScenes'][number][];
}

/** Every part of a sound record but the narration it is timed to, its times in whole milliseconds. */
function planned(o: Planned): Omit<SoundStaging, 'version' | 'narrationAssetId'> {
  const round = (n: number) => Math.round(n);
  return {
    durationMs: round(o.durationMs),
    offsetMs: round(o.offsetMs),
    scenes: o.scenes.map((s) => ({ ...s, startMs: round(s.startMs), endMs: round(s.endMs) })),
    words: o.words.map((w) => ({ ...w, startMs: round(w.startMs), endMs: round(w.endMs) })),
    answers: Object.fromEntries(o.answers),
    cueScenes: o.cueScenes.map((c) => ({ id: c.id, startMs: round(c.startMs), endMs: round(c.endMs), purpose: c.purpose ?? null, mood: c.mood ?? null, sectionKey: c.sectionKey ?? null })),
  };
}

/** The record of a sample's sound, from what its mix step planned with. */
export function soundStaging(o: Planned & { narrationAssetId: string }): SoundStaging {
  return { version: SOUND_STAGING_VERSION, narrationAssetId: o.narrationAssetId, ...planned(o) };
}

/**
 * KI-982 (SOUND-1): the same record of a story's render, kept in storage beside it. A finished story could only be
 * given the sound effects it lacks by making its video again: what its sound was planned from went with the render's
 * saved steps. It names the voice assembly it is timed to (a story's narration is that assembly's, not one file).
 * Written by every story render of a channel with sound effects; nothing reads it yet.
 */
export const STORY_SOUND_VERSION = 1;

export const StorySoundStaging = SoundStaging.omit({ version: true, narrationAssetId: true }).extend({
  version: z.literal(STORY_SOUND_VERSION),
  projectId: z.string().min(1),
  renderId: z.string().min(1),
  storyboardId: z.string().min(1),
  storyboardVersion: z.number().int(),
  voiceAssemblyId: z.string().min(1),
  /** Whether any of the render was made by MOCK providers. */
  mock: z.boolean(),
  savedAt: z.iso.datetime(),
});
export type StorySoundStaging = z.infer<typeof StorySoundStaging>;

/** Where a render's record of its sound is kept. */
export const storySoundKey = (projectId: string, renderId: string): string =>
  `animation/keep/${projectId}/sound/${renderId}.json`;

/** The record of a story's sound, from what its mix step planned with. */
export function storySoundStaging(
  o: Planned & Omit<StorySoundStaging, 'version' | keyof ReturnType<typeof planned>>,
): StorySoundStaging {
  const { projectId, renderId, storyboardId, storyboardVersion, voiceAssemblyId, mock, savedAt } = o;
  const of = { projectId, renderId, storyboardId, storyboardVersion, voiceAssemblyId, mock, savedAt };
  return { version: STORY_SOUND_VERSION, ...of, ...planned(o) };
}

/** Keeps it. Throws what the storage throws: the render says so and goes on. */
export async function saveStorySound(storage: Pick<StorageProvider, 'put'>, kept: StorySoundStaging): Promise<string> {
  const key = storySoundKey(kept.projectId, kept.renderId);
  await storage.put(key, JSON.stringify(kept), {
    contentType: 'application/json',
    metadata: { render: kept.renderId },
  });
  return key;
}
