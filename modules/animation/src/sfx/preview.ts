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

/** The record of a sample's sound, from what its mix step planned with. */
export function soundStaging(o: {
  durationMs: number;
  offsetMs: number;
  narrationAssetId: string;
  scenes: readonly SoundStaging['scenes'][number][];
  words: readonly SoundStaging['words'][number][];
  answers: ReadonlyMap<string, SceneSoundOutput>;
  cueScenes: readonly SoundStaging['cueScenes'][number][];
}): SoundStaging {
  const round = (n: number) => Math.round(n);
  return {
    version: SOUND_STAGING_VERSION,
    durationMs: round(o.durationMs),
    offsetMs: round(o.offsetMs),
    narrationAssetId: o.narrationAssetId,
    scenes: o.scenes.map((s) => ({ ...s, startMs: round(s.startMs), endMs: round(s.endMs) })),
    words: o.words.map((w) => ({ ...w, startMs: round(w.startMs), endMs: round(w.endMs) })),
    answers: Object.fromEntries(o.answers),
    cueScenes: o.cueScenes.map((c) => ({ id: c.id, startMs: round(c.startMs), endMs: round(c.endMs), purpose: c.purpose ?? null, mood: c.mood ?? null, sectionKey: c.sectionKey ?? null })),
  };
}
