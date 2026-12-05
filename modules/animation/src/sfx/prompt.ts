import type { ChannelProfile, ChannelSfx, ChannelStyleGuideContent } from '@docengine/core';
import { z } from 'zod';
import { ChoreographyOutput, NewCharacterOutput, NewItemOutput, NewPoseOutput, SceneOutput } from '../stage/schemas.ts';
import { ACTION_SPOTS_PER_MINUTE, flairOf } from './flair.ts';

/**
 * The choreographer plans a scene's sound with its action (SW-030,
 * docs/design/SOUND_EFFECTS.md): behind the channel gate. A guide whose
 * profile has no `sfx` gets the prompt and the answer schema it always had,
 * byte for byte; one that has it gets a SOUND paragraph in the system prompt
 * and a `sound` field on each scene (optional: a scene without one has no
 * spot effects and takes the ambience of its set from another scene).
 */

/** Added to the render's checkpoint version when the channel has sound effects (saved answers without sound are not reused). */
export const SFX_PROMPT_VERSION = 'sfx-1';

/** The channel's sound effects setting, or null (off). */
export const sfxOf = (profile: Pick<ChannelProfile, 'sfx'>): ChannelSfx | null => profile.sfx ?? null;

/** Rough lengths the choreographer gives a spot effect; the generation length of each (seconds). */
export const SPOT_LENGTHS = ['short', 'medium', 'long'] as const;
export type SpotLength = (typeof SPOT_LENGTHS)[number];
export const SPOT_SECONDS: Record<SpotLength, number> = { short: 1.5, medium: 3, long: 5 };
/** An ambience bed is generated as a seamless loop of this length and looped under its scenes. */
export const AMBIENCE_LOOP_SECONDS = 20;
/** At most this many spot effects in one scene's answer (the prompt asks for two at most). */
export const MAX_SPOTS_PER_SCENE = 3;

const Word = z.string().trim().min(1).max(16);

export const SpotEffectOutput = z
  .object({
    /** What it sounds like, in a few words ("coins dropped on a wooden table"). */
    what: z.string().trim().min(1).max(80),
    /** The word id where the action happens. */
    at: Word,
    length: z.enum(SPOT_LENGTHS),
  })
  .strict();
export type SpotEffectOutput = z.infer<typeof SpotEffectOutput>;

export const SceneSoundOutput = z
  .object({
    /** The place's sound in a few words ("a busy 1630s Dutch market, murmuring crowd"); null: silence. */
    ambience: z.string().trim().min(1).max(120).nullable(),
    /** Spot effects on the scene's actions (most scenes have none). */
    effects: z.array(SpotEffectOutput).max(MAX_SPOTS_PER_SCENE),
  })
  .strict();
export type SceneSoundOutput = z.infer<typeof SceneSoundOutput>;

/** A scene of a channel with sound effects: the scene, and its sound. */
export const SceneWithSoundOutput = z.object({ ...SceneOutput.shape, sound: SceneSoundOutput.optional() }).strict();

/** The choreographer's answer for a channel with sound effects. */
export const ChoreographyWithSoundOutput = z
  .object({
    scenes: z.array(SceneWithSoundOutput).max(60),
    newCast: z
      .object({
        characters: z.array(NewCharacterOutput).max(12),
        poses: z.array(NewPoseOutput).max(24),
        props: z.array(NewItemOutput).max(16),
        sets: z.array(NewItemOutput).max(12),
      })
      .strict(),
  })
  .strict();
export type ChoreographyWithSoundOutput = z.infer<typeof ChoreographyWithSoundOutput>;

/** The answer schema a guide's choreographer is asked for: the one it always had, or with each scene's sound. */
export function choreographySchema(guide: Pick<ChannelStyleGuideContent, 'profile'>): typeof ChoreographyOutput | typeof ChoreographyWithSoundOutput {
  return sfxOf(guide.profile) ? ChoreographyWithSoundOutput : ChoreographyOutput;
}

/** The system prompt's sound paragraph (empty without sound effects: the prompt is what it was). */
export function soundSection(guide: Pick<ChannelStyleGuideContent, 'profile'>): string {
  const sfx = sfxOf(guide.profile);
  if (!sfx) return '';
  // With flair (flair.ts) the actions keep SW-030's four a minute: code adds the whooshes, impacts and pops.
  const actions = flairOf(sfx) ? Math.min(ACTION_SPOTS_PER_MINUTE, sfx.spot.maxPerMinute) : sfx.spot.maxPerMinute;
  const spots =
    sfx.spot.maxPerMinute > 0
      ? `- effects: at most two in a scene, and only for an action the scene SHOWS: a door, footsteps, a typewriter, coins on a table, paper, a bell, a gavel. "what" in a few words ("coins dropped on a wooden table"); "at": the word id where the action happens (one of the shot's); "length": short (a knock, a coin: about 1.5 s), medium (a door, footsteps: about 3 s) or long (a typewriter run: about 5 s). Never on the section's first words. Most scenes have none: a story has at most ${actions} a minute.`
      : '- effects: always empty (the channel uses ambience only).';
  return `THE SOUND
- Give each scene a "sound": the ambience of its place and the spot effects of its actions. They sit far under the narrator's voice: a background you would only notice if it were gone.
- ambience: the place's sound in a few words, with its period ("a busy 1630s Dutch market, murmuring crowd", "a quiet counting-house, a ticking clock", "rain on a window", "a busy harbour, gulls and creaking ropes"). Scenes in the same set use the same words. null where silence fits (an insert card, an abstract or solemn moment).
${spots}
- Never a voice saying words, singing, music or an instrument (the narration and the score carry those), never a famous recognisable sound.

`;
}
