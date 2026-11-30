import { z } from 'zod';

/**
 * The cast library (Animation Engine, Revision 1 R2): per channel, reused
 * across videos. A character has a base sprite and poses, each a sprite
 * generated with the base as reference image and keyed out of its plain
 * white background; props and sets (backgrounds) likewise. A video only
 * generates what the library lacks. Real historical people are never given
 * an invented likeness: they appear as clearly generic cartoon figures
 * labelled by name (REAL_LABELLED), or not at all.
 */

/** What a character stands for. */
export const CAST_BASES = ['FICTION', 'RECONSTRUCTION', 'GENERIC', 'REAL_LABELLED'] as const;
export type CastBasis = (typeof CAST_BASES)[number];

/** Review state of a library item (characters, poses, props, sets). */
export const CAST_ASSET_STATUSES = ['DRAFT', 'APPROVED', 'RETIRED'] as const;
export type CastAssetStatus = (typeof CAST_ASSET_STATUSES)[number];

/** The core pose vocabulary; other keys are allowed (free-form, same spelling rules). */
export const CAST_POSE_KEYS = ['neutral', 'point', 'hold', 'hand-over', 'talk', 'shocked', 'laugh', 'sad', 'think', 'walk', 'cheer'] as const;
export type CastPoseKey = (typeof CAST_POSE_KEYS)[number];

/** How each core pose is described in its prompt. */
export const CAST_POSE_DESCRIPTIONS: Readonly<Record<CastPoseKey, string>> = {
  neutral: 'standing relaxed, arms at the sides, facing the viewer',
  point: 'pointing to the side with one arm fully outstretched',
  hold: 'holding an object up in front of the chest with both hands',
  'hand-over': 'reaching forward with one arm, handing something over',
  talk: 'talking with the mouth wide open, one hand raised in a gesture',
  shocked: 'shocked, eyes wide, mouth a big O, hands up beside the face',
  laugh: 'laughing with head tilted back, mouth wide open',
  sad: 'sad, head down, shoulders slumped, mouth turned down',
  think: 'thinking, one hand on the chin, looking upward',
  walk: 'walking to the side in mid-stride, side view',
  cheer: 'cheering with both arms raised high, big smile',
};

export const CastKey = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60);
export const PoseKey = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(40);

const Text = (max: number) => z.string().trim().min(1).max(max);

/** The likeness rule every REAL_LABELLED character carries. */
export const REAL_LIKENESS_RULE = 'Never a likeness of the real person: a clearly generic cartoon figure, always labelled by name on screen.';

/** What `ensureCharacter` is asked for. */
export const CastCharacterSpec = z
  .object({
    key: CastKey,
    name: Text(120),
    /** How the character looks (prompted, except for REAL_LABELLED). */
    description: Text(800),
    role: Text(200),
    basis: z.enum(CAST_BASES),
    /**
     * REAL_LABELLED only: the generic figure drawn instead of a likeness ("a 17th-century Dutch merchant in a black
     * coat and white collar"). It must not name the person.
     */
    genericFigure: Text(400).optional(),
    likenessRule: Text(500).optional(),
  })
  .refine((s) => s.basis !== 'REAL_LABELLED' || !!s.genericFigure, { message: 'a real person needs a generic figure to be drawn as (never a likeness)', path: ['genericFigure'] });
export type CastCharacterSpec = z.input<typeof CastCharacterSpec>;

export const CastPropSpec = z.object({ key: CastKey, name: Text(120), description: Text(800) });
export type CastPropSpec = z.infer<typeof CastPropSpec>;

export const CastSetSpec = z.object({ key: CastKey, name: Text(120), description: Text(800) });
export type CastSetSpec = z.infer<typeof CastSetSpec>;

/** Where the opaque part of a keyed sprite sat in the generated image (pixels). */
export const SpriteBox = z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), width: z.number().int().positive(), height: z.number().int().positive() });
export type SpriteBox = z.infer<typeof SpriteBox>;

/** The size every generated sprite and set is painted at. */
export const CAST_SPRITE_SIZE = { width: 1024, height: 1024 } as const;
/** Sets are painted at the model's 16-multiple size, then cropped to the frame. */
export const CAST_SET_PAINT_SIZE = { width: 1920, height: 1088 } as const;
export const CAST_SET_SIZE = { width: 1920, height: 1080 } as const;
