import type { ChannelProfile, ChannelSfx, ChannelStyleGuideContent } from '@docengine/core';
import { mayMend } from '@docengine/providers';
import { z } from 'zod';
import { CHOREOGRAPHY_MENDING, ChoreographyOutput, NewCharacterOutput, NewItemOutput, NewPoseOutput, SceneOutput } from '../stage/schemas.ts';

/**
 * The choreographer plans a scene's sound with its action (SW-030,
 * docs/design/SOUND_EFFECTS.md): behind the channel gate. A guide whose
 * profile has no `sfx` gets the prompt and the answer schema it always had,
 * byte for byte; one that has it gets a SOUND paragraph in the system prompt
 * and a `sound` field on each scene (optional: a scene without one has no
 * spot effects and takes the ambience of its set from another scene).
 */

/**
 * Added to the render's checkpoint version when the channel has sound effects (saved answers without sound are not
 * reused). 'sfx-2' (SOUND-3): each effect carries its `cue` and the sound paragraph asks for meaning first, so a saved
 * answer of 'sfx-1' (no cues) is asked for again.
 */
export const SFX_PROMPT_VERSION = 'sfx-2';
/**
 * Added last to the render checkpoint's version for a guide with an era policy (ERA-1, SW-036): its sound paragraph's
 * examples are modern and historic side by side, and its figures wear the story's own time and place (periodCostume
 * false). A guide without one keeps its version word for word, so a render saved under it is read as before.
 */
export const ERA_RENDER_PROMPT_SUFFIX = 'era-1';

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
    /** The words it illustrates, quoted from the shot ("a chalk mark on a slate"), or the on-screen action it goes with (SOUND-3). */
    cue: z.string().trim().min(1).max(80),
    /** What it sounds like, in a few words, concretely for its period and place ("chalk squeaking on a slate"). */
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
mayMend(ChoreographyWithSoundOutput, CHOREOGRAPHY_MENDING);

/** The answer schema a guide's choreographer is asked for: the one it always had, or with each scene's sound. */
export function choreographySchema(guide: Pick<ChannelStyleGuideContent, 'profile'>): typeof ChoreographyOutput | typeof ChoreographyWithSoundOutput {
  return sfxOf(guide.profile) ? ChoreographyWithSoundOutput : ChoreographyOutput;
}

/** The sound paragraph's examples: as always (period), modern and historic side by side (mixed), or modern (ERA-1). */
const SOUND_WORDS = {
  period: {
    things: 'chalk written with, a coin paid, rats, a quill, a door, a gavel',
    period: 'for its period and place',
    whats: '"chalk squeaking on a slate", "coins clinking into a wooden box", "small claws scurrying across stone", "a quill scratching on parchment", "a hammer striking a coin die"',
    places: '"a busy 1630s Dutch market, murmuring crowd", "a quiet counting-house, a ticking clock", "rain on a window", "a busy harbour, gulls and creaking ropes"',
  },
  mixed: {
    things: 'a coin paid, a phone buzzing, rats, a keyboard, a door, a gavel',
    period: "for the story's own time and place, modern or old",
    whats: '"coins clinking into a wooden box", "a phone vibrating on a desk", "small claws scurrying across stone", "a quill scratching on parchment", "fingers clattering on a laptop keyboard"',
    places: '"a busy 1630s Dutch market, murmuring crowd", "an open-plan office in the 2010s, keyboards and a printer", "rain on a window", "a modern airport terminal, rolling suitcases and a distant hum"',
  },
  modern: {
    things: 'a coin paid, a phone buzzing, a keyboard, a door, a car horn, a gavel',
    period: "for the story's own time and place",
    whats: '"a phone vibrating on a desk", "fingers clattering on a laptop keyboard", "a camera shutter clicking", "a car door slamming", "coins dropping into a vending machine"',
    places: '"an open-plan office in the 2010s, keyboards and a printer", "a modern airport terminal, rolling suitcases and a distant hum", "rain on a window", "a busy city street, traffic and footsteps"',
  },
} as const;

/** The system prompt's sound paragraph (empty without sound effects: the prompt is what it was). Meaning first (SOUND-3). */
export function soundSection(guide: Pick<ChannelStyleGuideContent, 'profile'>): string {
  const sfx = sfxOf(guide.profile);
  if (!sfx) return '';
  // A channel with an era policy (ERA-1): mixed, the story's own time and place, modern examples beside historic ones;
  // modern only, modern examples; history only (and no policy), the paragraph as it always was.
  const mix = guide.profile.editorial.commissioning.era?.mix ?? null;
  const words = mix === 'mixed' ? SOUND_WORDS.mixed : mix === 'modern' ? SOUND_WORDS.modern : SOUND_WORDS.period;
  const { things, period, whats, places } = words;
  const spots =
    sfx.spot.maxPerMinute > 0
      ? `- effects: only for a thing the narration names or the scene shows: ${things}. Never for an abstract idea (a price, a law, a feeling, a number, a mood). Specific beats generic: never a whoosh, pop, impact, thud or sting (code adds the few that belong on the cuts). When in doubt, nothing: most scenes have none.
  - "cue": the words it illustrates, quoted from the shot ("a chalk mark on a slate"), or the on-screen action it goes with ("the clerk stamps the deed"). An effect whose cue is not in its shot is left out.
  - "what": that thing's sound, concretely, ${period} (${whats}).
  - "at": the word id where it is named or happens (one of the shot's), never the section's first words.
  - "length": short (a knock, a coin: about 1.5 s), medium (a door, footsteps: about 3 s) or long (a typewriter run: about 5 s).
  At most two in a scene and ${sfx.spot.maxPerMinute} a minute when the words have things to hear; none when they have not.`
      : '- effects: always empty (the channel uses ambience only).';
  return `THE SOUND
- Give each scene a "sound": the ambience of its place and the spot effects of what it names or shows. They play quietly under the narrator's voice: a background you would only notice if it were gone.
- ambience: the place's sound in a few words, ${period} (${places}). Scenes in the same set use the same words. null where silence fits (an insert card, an abstract or solemn moment).
${spots}
- Never a voice saying words, singing, music or an instrument (the narration and the score carry those), never a famous recognisable sound.

`;
}
