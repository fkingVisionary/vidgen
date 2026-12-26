import { CAST_BASES, STAGE_CAMERA_EASES, STAGE_SHAPE_KINDS, STAGE_SIDES } from '@docengine/core';
import { mayMend, type Mending } from '@docengine/providers';
import { z } from 'zod';

/**
 * What one choreographer call returns (one call per storyboard section): a
 * stage scene per shot and the library items it needs that the cast index
 * lacks. Every time is a WORD ID from the brief ("w12"), never seconds; code
 * resolves word ids to milliseconds. Numbers are not bounded here: code
 * clamps every position, size and zoom into the stage's limits, so a value
 * slightly out of range never fails the whole call. References (cast keys,
 * pose keys, word ids, subject keys) are plain strings resolved by code;
 * whatever does not resolve is dropped and noted.
 */

const Ref = z.string().trim().min(1).max(64);
const Word = z.string().trim().min(1).max(16);
const Name = z.string().trim().min(1).max(120);
const Description = z.string().trim().min(1).max(600);

export const ActorOutput = z
  .object({
    id: Ref,
    /** A cast character key: from the index, or one of newCast.characters. */
    character: Ref,
    /** The storyboard subject the actor plays (null: an unnamed extra). */
    subjectKey: Ref.nullable(),
    /** Feet position across the frame, 0 (left) … 1 (right). */
    x: z.number(),
    /** Sprite height, fraction of the frame height (about 0.35–0.8). */
    height: z.number(),
    flip: z.boolean(),
    enter: z.object({ at: Word, from: z.enum(STAGE_SIDES) }).strict(),
    exit: z.object({ at: Word, to: z.enum(STAGE_SIDES) }).strict().nullable(),
    /** Pose changes on words ("neutral" is the character's base drawing). */
    poses: z.array(z.object({ at: Word, pose: Ref }).strict()).max(12),
    /** Ranges of words the actor acts out while the narrator speaks (a faster bob). */
    talk: z.array(z.object({ from: Word, to: Word }).strict()).max(8),
    /** Hops on words (word ids); one given as { at } like the other timed lists is read the same (KI-599). */
    hops: z.array(z.union([Word, z.object({ at: Word }).strict()])).max(8),
    /** A deliberate size gag or a child: exempt from the same-height rule. */
    sizeGag: z.boolean(),
  })
  .strict();
export type ActorOutput = z.infer<typeof ActorOutput>;

export const PropOutput = z
  .object({
    id: Ref,
    /** A cast prop key: from the index, or one of newCast.props. */
    prop: Ref,
    height: z.number(),
    /** Path keys (centre of the prop, 0..1 of the frame; may start just outside it). */
    keys: z.array(z.object({ at: Word, x: z.number(), y: z.number(), rotation: z.number() }).strict()).min(1).max(8),
    /** Hop height over each move, design px (0: straight). */
    arc: z.number(),
    landing: z.enum(['bounce', 'none']),
    /**
     * rests: it stands on a table, counter or the floor (code places it on the surface); moves: thrown, dropped or slid
     * (its last key lands on a surface or leaves the frame); flies: an aircraft in the air (KI-802: code keeps it in the
     * set's open sky, and puts anything else, or an aircraft where there is no sky, back on the ground).
     */
    placement: z.enum(['rests', 'moves', 'flies']),
    /**
     * THREAT-1 (KI-835): true where the thing is a danger to the people of the story (a bomb, one they took for a bomb,
     * an explosive, a fire, a gas leak): code keeps everyone not handling it back from it and wary (danger.ts); false
     * where the people in that shot do not know of it. Absent or null: as the rest of the render marks it.
     */
    danger: z.boolean().nullable().optional(),
  })
  .strict();
export type PropOutput = z.infer<typeof PropOutput>;

export const PopOutput = z
  .object({
    at: Word,
    until: Word.nullable(),
    /** Comic text: "!", "?", a date, a short label. */
    text: z.string().trim().min(1).max(24),
    x: z.number(),
    y: z.number(),
    size: z.number(),
    /** "#rrggbb" (null: the accent colour). */
    colour: z.string().trim().max(9).nullable(),
    rotation: z.number(),
  })
  .strict();
export type PopOutput = z.infer<typeof PopOutput>;

export const ShapeOutput = z
  .object({
    id: Ref,
    kind: z.enum(STAGE_SHAPE_KINDS),
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
    fill: z.string().trim().max(9).nullable(),
    /** Appears on this word (null: from the start). */
    at: Word.nullable(),
    until: Word.nullable(),
  })
  .strict();
export type ShapeOutput = z.infer<typeof ShapeOutput>;

export const CameraOutput = z.object({ at: Word, zoom: z.number(), x: z.number(), y: z.number(), ease: z.enum(STAGE_CAMERA_EASES) }).strict();
export type CameraOutput = z.infer<typeof CameraOutput>;

export const SceneOutput = z
  .object({
    shotKey: Ref,
    /** A cast set key (index or newCast.sets); null: a plain colour. */
    set: Ref.nullable(),
    colour: z.string().trim().max(9).nullable(),
    actors: z.array(ActorOutput).max(12),
    props: z.array(PropOutput).max(24),
    pops: z.array(PopOutput).max(40),
    shapes: z.array(ShapeOutput).max(24),
    /** Camera beats (cuts, punch-ins, pans) on words; none: a still camera. */
    camera: z.array(CameraOutput).max(40),
    /**
     * KI-781: in a set drawn with several floors (a building cut open, a raised bench), the one the scene's people stand
     * on, named as the set's description names it ("the vault"); null or absent: a set with one floor.
     */
    floor: z.string().trim().max(120).nullable().optional(),
  })
  .strict();
export type SceneOutput = z.infer<typeof SceneOutput>;

export const NewCharacterOutput = z
  .object({
    key: Ref,
    name: Name,
    /** How the character looks (never a real person's likeness; no text on it). */
    description: Description,
    role: z.string().trim().min(1).max(200),
    basis: z.enum(CAST_BASES),
    /** REAL_LABELLED only: the generic figure drawn instead of a likeness (must not name the person). */
    genericFigure: z.string().trim().min(1).max(400).nullable(),
    subjectKey: Ref.nullable(),
    /** The period costume head to toe, with colours (mandatory). */
    costume: z.string().trim().min(1).max(400),
    /** What tells this character apart from the others. */
    features: z.string().trim().min(1).max(300),
  })
  .strict();
export type NewCharacterOutput = z.infer<typeof NewCharacterOutput>;

export const NewPoseOutput = z.object({ character: Ref, pose: Ref, description: z.string().trim().min(1).max(300).nullable() }).strict();
export type NewPoseOutput = z.infer<typeof NewPoseOutput>;

export const NewItemOutput = z.object({ key: Ref, name: Name, description: Description }).strict();
export type NewItemOutput = z.infer<typeof NewItemOutput>;

export const ChoreographyOutput = z
  .object({
    scenes: z.array(SceneOutput).max(60),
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
export type ChoreographyOutput = z.infer<typeof ChoreographyOutput>;

/**
 * KI-998: what may be mended in a choreographer's answer, where one slip cost a section's whole staging. The lists of
 * what happens in a scene are cut to their maximum. Never the scenes, the people and objects in them, those the answer
 * adds to the cast, nor the path of an object, whose last key is where it lands: such an answer is asked for again, as
 * is one that gives a floor, a danger or a sound under a key that is not quite its own.
 *
 * Marked where each choreographer's schema is made (here, sfx/prompt.ts, staging.ts), not where the job asks.
 */
export const CHOREOGRAPHY_MENDING: Mending = {
  cut: [
    'actors.hops', 'actors.poses', 'actors.talk', 'newCast.poses', 'scenes.camera', 'scenes.pops', 'scenes.shapes',
    'sound.effects',
  ],
  loose: true,
};
mayMend(ChoreographyOutput, CHOREOGRAPHY_MENDING);
