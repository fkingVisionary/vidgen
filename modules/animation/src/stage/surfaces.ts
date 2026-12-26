import type { RenderStageParams, StageProp } from '@docengine/core';
import { propMirroredAt } from '@docengine/render';
import sharp from 'sharp';
import { z } from 'zod';
import { DEFAULT_VISUAL_POLICY, flatLook, type VisualPolicy } from '../visual-policy.ts';
import { FLOOR_LABEL_MAX } from './place.ts';
import { aloftAt } from './flight.ts';
import type { SpriteAspect } from './motion.ts';
import { FLOOR_Y, FRAME_ASPECT, flies, isInsertCard, pictured } from './rules.ts';
import { onTheFloor, type LargeProps } from './scale.ts';
import { STAGED_ADULT } from './set-scale.ts';
import { SEEN_SCALE, brought, setOffFrom } from './prop-cuts.ts';

/**
 * Prop physics (2026-12-06, after floating windows, parchments, pipes and
 * chalk in the fifth Tulip render): a prop is never placed freely in the air.
 *
 * - A set's SURFACES (the floor line and the tops of tables, counters,
 *   shelves) are read once from its picture by a vision call and kept on the
 *   set.
 * - A prop either RESTS (its bottom sits on the surface under it, behind the
 *   actors who stand in front of the furniture) or MOVES (a throw, a drop, a
 *   slide: its path is the choreographer's, but where it comes to rest inside
 *   the frame it lands on a surface; it may also leave the frame).
 * - A held object is not a prop at all: it is drawn into the character's pose
 *   ("holding a clay pipe").
 * - A large object (a vehicle, a big piece of furniture: LargeProps, PILOT-FIX-5a)
 *   stands on the floor, never on a table: every key of it on the floor line,
 *   behind the actors, under its own size cap.
 * - The cut-out cartoon's reading also says where the set's people STAND (KI-694):
 *   their feet line, the stretch of floor they can use and how tall a standing
 *   adult is drawn there. The floor line is then that feet line, so what is set
 *   down on the floor stands where the people do (set-scale.ts draws them there).
 * - It also names the picture's OTHER floors its people could stand on (KI-781:
 *   a building drawn cut open, its upper floor and its basement; a raised
 *   bench), each a stand of its own. A scene's people stand on the floor its
 *   staging names, and its props rest there (floors.ts).
 * - And the SOLID things standing at the front of a floor, where its people's feet are (KI-709: crates stacked on the
 *   floor, shelving, stairs, desks, a dock): people drawn over one would stand inside it, since they are drawn over the
 *   set, never behind what is painted in it; the spacing keeps them clear of those at their feet (spacing.ts).
 */

export const SURFACES_TASK = 'animation.set-surfaces';
export const SURFACES_PROMPT_VERSION = 'animation-set-surfaces-1.0-2026-12-06';
/** The call that also maps the large vehicles painted in a set (keepClear, STAGE-1b): the cut-out cartoon's. */
export const SURFACES_CLEAR_PROMPT_VERSION = 'animation-set-surfaces-clear-1.4-2026-12-11';
/**
 * The most the reading may write (KI-869), its thinking included: the model thinks before it answers, and a busy set's
 * answer (a building drawn cut open: its floors, its solid things, its vehicles) is long. At 2,000 one such set was cut
 * off mid-answer in story 1's render 5 and kept no surfaces at all. Only what is written is paid for, so the room costs
 * nothing a smaller set does not use.
 */
export const SURFACES_MAX_TOKENS = 8000;

/** All of a painted vehicle as drawn, its blades, wings and anything sticking out of it included (KI-748). */
const VehicleBox = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }).strict();

/** A large vehicle or machine painted in a set: the stretch across the picture its body takes, and all of it as drawn (KI-748). */
const KeepClearSpan = z.object({ label: z.string().trim().min(1).max(60), x0: z.number(), x1: z.number(), box: VehicleBox.optional() }).strict();

/**
 * Where the story's people stand in a set (KI-694): their feet line, the stretch of it they can use, a standing adult's
 * height there; and what that floor is (KI-781), by what is drawn on it.
 */
const StandOutput = z.object({ label: z.string().trim().max(120).optional(), y: z.number(), x0: z.number(), x1: z.number(), person: z.number() }).strict();

/** A solid thing standing on a floor its people stand on (KI-709): what it is, where its front meets the floor, its width there. */
const SolidOutput = z.object({ label: z.string().trim().min(1).max(60), y: z.number(), x0: z.number(), x1: z.number() }).strict();

/** Another floor or raised level of a set its people could stand on (KI-781): what it is, and where and how tall, as a stand. */
const FloorOutput = z.object({ label: z.string().trim().max(120), y: z.number(), x0: z.number(), x1: z.number(), person: z.number() }).strict();

export const SurfacesOutput = z
  .object({
    /** Where people's feet meet the ground at the front of the picture (0 top … 1 bottom). */
    floorY: z.number(),
    surfaces: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(60),
            /** The y of the surface's top edge, where an object's bottom would sit (0 top … 1 bottom). */
            y: z.number(),
            x0: z.number(),
            x1: z.number(),
          })
          .strict(),
      )
      .max(8),
    /** The large vehicles and machines painted in the picture (asked only with keepClear, STAGE-1b). */
    keepClear: z.array(KeepClearSpan).max(4).optional(),
    /** Where the story's people stand, null where nobody could (asked only with keepClear, KI-694). */
    stand: StandOutput.nullable().optional(),
    /** The picture's other floors its people could stand on (asked only with keepClear, KI-781). */
    floors: z.array(FloorOutput).max(6).optional(),
    /** The solid things standing where its people's feet are (asked only with keepClear, KI-709). */
    solids: z.array(SolidOutput).max(8).optional(),
  })
  .strict();
export type SurfacesOutput = z.infer<typeof SurfacesOutput>;

export interface Surface {
  label: string;
  y: number;
  x0: number;
  x1: number;
}
/**
 * Where a set's people stand (KI-694), as shares of the picture: `y` their feet line, `x0`–`x1` the stretch of floor
 * they can stand on, `person` how tall a standing adult is drawn there (of the picture's height).
 */
export interface Stand {
  y: number;
  x0: number;
  x1: number;
  person: number;
  /** What the floor is, by what is drawn on it (KI-781: "the counting room with the tables"); absent: not said. */
  label?: string;
  /**
   * A map's (KI-840, set-scale.ts MAP_STAND): nobody stands in the picture, its people are drawn on it as small
   * figures and the camera is never taken in to them. Never read from a picture; absent: a floor people stand on.
   */
  map?: boolean;
}
/**
 * Another floor of a set its people can stand on (KI-781): an upper floor or a basement of a building drawn cut open, a
 * raised bench. Its label names it by what is drawn on it ("the basement with the vault door"); a scene's floor is
 * matched to it by that name (floors.ts).
 */
export interface Floor extends Stand {
  label: string;
}
/**
 * A solid thing standing on a floor of a set (KI-709): crates or shelving, stairs, a desk, a dock, a cage. `y` is where
 * its front meets the floor (its lowest point there), `x0`–`x1` its width there; a person drawn over it at a feet line it
 * comes forward to would stand inside it (spacing.ts keeps them clear).
 */
export interface Solid {
  label: string;
  y: number;
  x0: number;
  x1: number;
}
/**
 * A piece of a set's picture (KI-787): a solid thing standing in front of its floor's feet line (a dock, a table),
 * cut from the picture so it is drawn over the people standing behind it (pieces.ts). Never stored with the reading:
 * it is cut from the picture the set has now.
 */
export interface SetPiece {
  /** The solid thing it is, as the set's reading has it. */
  solid: Solid;
  /** The label of the floor it stands on (KI-781); null: the main floor. */
  floor: string | null;
  /** Where it is drawn, as shares of the frame (the set's picture covering it). */
  box: { x0: number; y0: number; x1: number; y1: number };
  /** Its picture: a path in the render's public directory. */
  sprite: string;
}
export interface SetSurfaces {
  floorY: number;
  surfaces: Surface[];
  /**
   * The stretches of the picture its large painted vehicles and machines take (STAGE-1b; their bodies, KI-748): people
   * are not stood in front of their middles (spacing.ts). Each with all of it as drawn, its blades and wings included
   * (KI-748: none is left barely in a frame, edges.ts); its stretch across and the picture's whole height where that was
   * not read. Absent: never asked of this set.
   */
  keepClear?: { label: string; x0: number; x1: number; box?: { x0: number; y0: number; x1: number; y1: number } }[];
  /**
   * Where its people stand and how tall they are drawn there (KI-694, set-scale.ts); its floorY is then the stand's
   * feet line. Null: asked, and nobody could stand in it (a map, an object close up). Absent: never asked of this set.
   */
  stand?: Stand | null;
  /**
   * Its other floors its people can stand on (KI-781), each a stand of its own; its surfaces stand on whichever floor is
   * under them (floors.ts). Empty: the stand is its only floor. Absent: never asked of this set.
   */
  floors?: Floor[];
  /**
   * The solid things standing on its floors (KI-709), each on the floor whose feet line its front is nearest
   * (floors.ts); people are kept clear of those standing at or in front of their feet (spacing.ts). Empty: none (or no
   * stand). Absent: never asked of this set.
   */
  solids?: Solid[];
  /**
   * The pieces cut from its picture (KI-787), each a solid thing people stand behind and are drawn under (pieces.ts);
   * such a thing is not kept clear (spacing.ts). Never stored (SetSurfacesSchema leaves it out): the render cuts them
   * from the picture the set has. Absent: none.
   */
  pieces?: SetPiece[];
  /**
   * The stored picture it was read from (its storage key, KI-788): a set painted again since is read again, never staged
   * by the reading of the picture it had. Absent: read before this was kept (read again once).
   */
  from?: string;
}

/** The surfaces call's system prompt; the picture is named as the channel draws its sets (History & Economics: a cartoon background). */
export const surfacesSystemPrompt = (visual: Pick<VisualPolicy, 'lighting' | 'shading'> = DEFAULT_VISUAL_POLICY) =>
  `You map where objects can REST in ${flatLook(visual) ? 'a cartoon' : 'an illustrated'} background picture, so small props are placed on furniture instead of floating in the air.
Give, as fractions of the picture (x 0 left … 1 right, y 0 top … 1 bottom):
- floorY: where a standing person's feet would touch the ground at the front of the picture;
- surfaces: the TOP EDGES of horizontal surfaces a small object could stand on and that are clearly visible: table tops, counters, bars, shelves, benches, barrel tops, window sills. For each: a short label, y of the top edge, and x0–x1 of its usable width. Leave out the floor itself, roofs, walls and anything too small or too far away. None is a valid answer for an outdoor street.`;

/** What the keepClear call adds to the surfaces call (STAGE-1b: story 1's crew stood in front of the hangar's painted helicopters). */
export const KEEP_CLEAR_LINE =
  '- keepClear: the large VEHICLES and MACHINES painted in the picture that a person standing in front of them would hide: cars, vans, lorries, helicopters, aircraft, boats, a big machine. For each: a short label, x0–x1 of its body across (its rotor blades, wings and anything else sticking out of it left out), and box: x0, y0, x1, y1 around all of it as drawn, its rotor blades, wings and anything else sticking out of it included. Leave out buildings, walls, doors, windows, furniture, desks, benches and anything small. None is a valid answer.';

/**
 * What the keepClear call also asks (KI-694: story 1's fourth render stood its people half the frame tall in a hangar
 * whose helicopters were drawn a third of it, on a roof seen from high above and in a depot drawn cut open): where the
 * story's people stand, and how tall one is drawn there, judged against what is painted beside it.
 */
export const STAND_LINE =
  "- stand: where the story's people would stand in this picture: the floor they walk on (a room's, a hangar's or a roof's; in a building drawn cut open, its main floor). label: what it is, by what is drawn on it (\"the hangar floor\", \"the counting room with the tables\"); y: where a standing adult's feet touch it, near the front of it; x0–x1: the stretch of it a person can stand on; person: how tall a standing adult would be drawn standing there, as a share of the picture's height. Judge the person from what is drawn beside them: a door is about 1.15 people tall, a table top about half a person, a car about 0.85, a light helicopter to the top of its rotor about 1.7, a stair step about 0.1, a railing about 0.6. null when nobody could stand anywhere in the picture (a map, an object seen close up).";

/**
 * What the keepClear call also asks (KI-781: story 1's depot is drawn cut open, its cash cages on the upper floor, its
 * vault in the basement, and at least ten of its twenty shots there happen on a floor other than the counting room's):
 * the picture's other floors its people could stand on, each as a stand, named by what is drawn on it.
 */
export const FLOORS_LINE =
  '- floors: the OTHER floors or raised levels in this picture the story\'s people could also stand on, up to 3: in a building drawn cut open, the floors above and below the stand\'s (an upper floor, a basement); a raised bench, a stage, a gallery. One for each stretch a person could walk along: an upper floor drawn in two parts with a room between them is two. For each: label: what it is, by where it is and what is drawn on it ("the upper floor with the cash cages", "the basement with the vault door", "the judge\'s raised bench"), no two alike; y, x0–x1 and person as for stand. Leave out stairs, ladders, roofs, shelves and table tops, and anything nobody could stand on. An empty list when there are none (most pictures).';

/**
 * What the keepClear call also asks (KI-709: story 1's cut first stood the robbers inside the roof's glass pyramid, a
 * robber inside a locked cage and an armed officer under the basement stairs, and render 4 rebuilt with the depot's
 * floors stood a robber over the counting room's painted crates): the solid things standing where the people's feet are,
 * whose front comes forward to the feet line or past it, since a person drawn over one stands inside it.
 */
export const SOLIDS_LINE =
  "- solids: the SOLID things standing on a floor the story's people stand on (the stand's, or one of the floors) whose front comes forward to where their feet are, or in front of it, so that a person standing there would be drawn inside or behind them: furniture (a table, a desk, a counter, chairs, a dock, a bench), crates and boxes, shelving, a cage, stairs, a glass structure. Up to 6. For each: label: what it is (\"the crates on the left\", \"the stairs down\"); y: where its front meets the floor, at its lowest point; x0–x1: its width there. Leave out what stands well behind the people's feet line (they stand in front of it), the vehicles and machines of keepClear, walls, doors and windows, and anything lying flat on the floor. An empty list when there are none.";

/** The surfaces call's system prompt with the keepClear, stand, floors and solids lines (the cut-out cartoon, whose large objects and people stand on its floors). */
export const surfacesClearSystemPrompt = (visual: Pick<VisualPolicy, 'lighting' | 'shading'> = DEFAULT_VISUAL_POLICY) => `${surfacesSystemPrompt(visual)}\n${KEEP_CLEAR_LINE}\n${STAND_LINE}\n${FLOORS_LINE}\n${SOLIDS_LINE}`;

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** What a plausible stand is (KI-694): its feet line on the picture, its stretch of floor, a standing adult's height there. */
export const STAND_LIMITS = { y: [0.25, 0.99], minWidth: 0.15, person: [0.05, 0.9] } as const;

/** Up to this many other floors of a set are kept (KI-781). */
export const MAX_FLOORS = 3;
/** A floor this near another's feet line (a share of the picture) and over most of the same stretch is the same floor read twice. */
const SAME_FLOOR_Y = 0.03;

const cleanLabel = (label: string | undefined): string => (label ?? '').replace(/\s+/g, ' ').trim().slice(0, FLOOR_LABEL_MAX).trim();

/** A stand made safe: plausible numbers only (an adult drawn there fits under the top of the picture), else none. */
function cleanStand(s: SurfacesOutput['stand']): Stand | null {
  if (!s) return null;
  const x0 = round3(Math.max(0, Math.min(s.x0, s.x1)));
  const x1 = round3(Math.min(1, Math.max(s.x0, s.x1)));
  const y = round3(s.y);
  const person = round3(s.person);
  const plausible = y >= STAND_LIMITS.y[0] && y <= STAND_LIMITS.y[1] && x1 - x0 >= STAND_LIMITS.minWidth && person >= STAND_LIMITS.person[0] && person <= STAND_LIMITS.person[1] && person <= y;
  const label = cleanLabel(s.label);
  return plausible ? { y, x0, x1, person, ...(label ? { label } : {}) } : null;
}

/** Two readings of one floor: their feet lines this near, and most of the narrower stretch shared. */
const sameFloor = (a: Stand, b: Stand): boolean => Math.abs(a.y - b.y) < SAME_FLOOR_Y && Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > Math.min(a.x1 - a.x0, b.x1 - b.x0) / 2;

/**
 * A set's other floors made safe (KI-781): each a plausible stand with a name, never the stand read again nor one read
 * twice, at most MAX_FLOORS. None without a stand: a floor is only ever another than the people's main one.
 */
function cleanFloors(floors: NonNullable<SurfacesOutput['floors']>, stand: Stand | null): Floor[] {
  if (!stand) return [];
  const out: Floor[] = [];
  for (const f of floors) {
    const s = cleanStand(f);
    const label = cleanLabel(f.label);
    if (!s || !label) continue;
    const floor: Floor = { ...s, label };
    if (sameFloor(floor, stand) || out.some((o) => sameFloor(o, floor) || o.label === label)) continue;
    out.push(floor);
    if (out.length === MAX_FLOORS) break;
  }
  return out;
}

/** Up to this many solid things of a set are kept (KI-709). */
export const MAX_SOLIDS = 6;
/** A solid thing narrower than this (a share of the picture's width) is too small to keep anyone clear of (a post, a lamp). */
const SOLID_MIN_WIDTH = 0.03;

/**
 * A set's solid things made safe (KI-709): plausible numbers only, each at least SOLID_MIN_WIDTH and at most 0.9 of the
 * picture wide (wider is the floor itself), its front below the picture's top fifth; at most MAX_SOLIDS. None without a
 * stand: nobody stands in the picture.
 */
function cleanSolids(solids: NonNullable<SurfacesOutput['solids']>, stand: Stand | null): Solid[] {
  if (!stand) return [];
  return solids
    .map((x) => ({ label: x.label.replace(/\s+/g, ' ').trim(), y: round3(x.y), x0: round3(Math.max(0, Math.min(x.x0, x.x1))), x1: round3(Math.min(1, Math.max(x.x0, x.x1))) }))
    .filter((x) => x.label && x.y >= 0.2 && x.y <= 1 && x.x1 - x.x0 >= SOLID_MIN_WIDTH && x.x1 - x.x0 <= 0.9)
    .slice(0, MAX_SOLIDS);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * All of a painted vehicle as drawn (KI-748), made safe: inside the picture, ordered, more than a speck, and holding its
 * stretch across (within a little); else its stretch across and the picture's whole height (its height not read).
 */
function vehicleBox(b: z.infer<typeof VehicleBox> | undefined, x0: number, x1: number): { x0: number; y0: number; x1: number; y1: number } {
  if (b) {
    const bx0 = round3(clamp01(Math.min(b.x0, b.x1)));
    const bx1 = round3(clamp01(Math.max(b.x0, b.x1)));
    const by0 = round3(clamp01(Math.min(b.y0, b.y1)));
    const by1 = round3(clamp01(Math.max(b.y0, b.y1)));
    if (bx1 - bx0 >= 0.02 && by1 - by0 >= 0.02 && bx0 <= x0 + 0.05 && bx1 >= x1 - 0.05) return { x0: Math.min(bx0, x0), y0: by0, x1: Math.max(bx1, x1), y1: by1 };
  }
  return { x0, y0: 0, x1, y1: 1 };
}

/** The model's answer made safe: plausible numbers only, widest first; with a stand, the floor is its feet line (KI-694). */
export function cleanSurfaces(out: SurfacesOutput): SetSurfaces {
  const stand = out.stand === undefined ? undefined : cleanStand(out.stand);
  // Asked of a set (KI-781): its other floors, none where it has no stand.
  const floored = out.floors === undefined ? {} : { floors: cleanFloors(out.floors, stand ?? null) };
  // Asked of a set (KI-709): its solid things, none where it has no stand.
  const solid = out.solids === undefined ? {} : { solids: cleanSolids(out.solids, stand ?? null) };
  const floorY = stand ? stand.y : out.floorY >= 0.6 && out.floorY <= 1 ? round3(out.floorY) : FLOOR_Y;
  const surfaces = out.surfaces
    .map((s) => ({ label: s.label, y: round3(s.y), x0: round3(Math.max(0, Math.min(s.x0, s.x1))), x1: round3(Math.min(1, Math.max(s.x0, s.x1))) }))
    .filter((s) => s.y >= 0.3 && s.y <= 0.95 && s.x1 - s.x0 >= 0.06)
    .sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0))
    .slice(0, 6);
  const standing = stand === undefined ? {} : { stand };
  if (!out.keepClear) return { floorY, surfaces, ...standing, ...floored, ...solid };
  // A span over most of the picture is the place itself, not something in it.
  const keepClear = out.keepClear
    .map((k) => {
      const x0 = round3(Math.max(0, Math.min(k.x0, k.x1)));
      const x1 = round3(Math.min(1, Math.max(k.x0, k.x1)));
      return { label: k.label, x0, x1, box: vehicleBox(k.box, x0, x1) };
    })
    .filter((k) => k.x1 - k.x0 >= 0.06 && k.x1 - k.x0 <= 0.8)
    .slice(0, 4);
  return { floorY, surfaces, keepClear, ...standing, ...floored, ...solid };
}

export const SetSurfacesSchema = z.object({
  floorY: z.number(),
  surfaces: z.array(z.object({ label: z.string(), y: z.number(), x0: z.number(), x1: z.number() })),
  keepClear: z.array(z.object({ label: z.string(), x0: z.number(), x1: z.number(), box: z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }).optional() })).optional(),
  stand: z.object({ y: z.number(), x0: z.number(), x1: z.number(), person: z.number(), label: z.string().optional() }).nullable().optional(),
  floors: z.array(z.object({ label: z.string(), y: z.number(), x0: z.number(), x1: z.number(), person: z.number() })).optional(),
  solids: z.array(z.object({ label: z.string(), y: z.number(), x0: z.number(), x1: z.number() })).optional(),
  from: z.string().optional(),
});

/**
 * A set's stored surfaces, where they answer what this render asks (with `keepClear`: only those that mapped it, all of
 * each of its vehicles, where its people stand, its other floors and its solid things, KI-694, KI-748, KI-781 and
 * KI-709: a set read before is read again once) of the picture it has (`picture`, its storage key: a set painted again
 * since it was read is read again, KI-788; absent: not asked).
 */
export const storedSurfaces = (stored: unknown, keepClear: boolean, picture?: string): SetSurfaces | null => {
  const r = SetSurfacesSchema.safeParse(stored ?? null);
  if (!r.success || (picture !== undefined && r.data.from !== picture)) return null;
  return !keepClear || (r.data.keepClear && r.data.keepClear.every((k) => k.box) && r.data.stand !== undefined && r.data.floors !== undefined && r.data.solids !== undefined) ? r.data : null;
};

/** A prop sprite's width as a share of the frame width, from its height (cut-out objects are about as wide as tall). */
const widthOf = (height: number) => (height * 0.8 * 9) / 16;

/** Inside the frame enough to be seen resting there. */
const inFrame = (x: number, y: number) => x > 0.02 && x < 0.98 && y > 0.02 && y < 0.98;

/**
 * How far to the side of where it was staged a thing may be set down on a table top (a share of the frame's width), in
 * a place whose people are drawn as tall as the staging's.
 */
const SETTLE_REACH = 0.25;

/** How tall a standing adult is drawn in a place, never more than the staging's. */
const adultIn = (s: SetSurfaces | null) => Math.min(STAGED_ADULT, s?.stand?.person ?? STAGED_ADULT);

/**
 * How far to the side a thing may be moved onto a table in a place (KI-983): SETTLE_REACH at the staging's scale, less
 * by as much as the place's people are drawn smaller (as staging.ts's tableRiseOf has a table's height). A quarter of
 * the frame is about a person's height in a room and more than two on a wide place, where a bag dropped beside a man
 * went to a desk across it.
 */
export const settleReachOf = (s: SetSurfaces | null): number => (SETTLE_REACH * adultIn(s)) / STAGED_ADULT;

/**
 * The resting place for a prop near x: on the surface under it (the nearest one within settleReachOf), else on the
 * floor; `floorOnly` (a large object): the floor. `width`: how wide it is drawn, a share of the frame's width, where
 * that is known (KI-983: a wide thing hung over the table's edge). A narrow one still needs as wide a table as any
 * thing of its height: a ladder does not stand on a stool.
 */
export function restingPlace(
  x: number,
  height: number,
  s: SetSurfaces | null,
  floorOnly = false,
  width: number = widthOf(height),
): { x: number; y: number; on: string } {
  const half = Math.min(1, width) / 2;
  const fits = (surf: Surface) => surf.x1 - surf.x0 >= Math.max(width, widthOf(height));
  const candidates = floorOnly ? [] : (s?.surfaces ?? []).filter(fits);
  const dist = (surf: Surface) => (x < surf.x0 ? surf.x0 - x : x > surf.x1 ? x - surf.x1 : 0);
  const best = candidates.sort((a, b) => dist(a) - dist(b))[0];
  if (best) {
    const cx = Math.min(best.x1 - half, Math.max(best.x0 + half, x));
    // Under it, or no further aside than the place's reach, all the way to where it lies.
    const near = dist(best) === 0 || Math.abs(cx - x) <= settleReachOf(s);
    if (near) return { x: round3(cx), y: round3(best.y - height / 2), on: best.label };
  }
  const floor = s?.floorY ?? FLOOR_Y;
  return { x: round3(Math.min(1 - half, Math.max(half, x))), y: round3(floor - height / 2), on: 'the floor' };
}

/** What a settled thing's note adds where it was moved aside by more than half a person's height there (KI-983). */
const farAside = (from: number, to: number, s: SetSurfaces | null): string => {
  const moved = Math.abs(to - from);
  if (moved <= adultIn(s) / 2 / FRAME_ASPECT) return '';
  return `, ${round3(moved)} of the frame to the side of where it was staged (more than half a person)`;
};

/**
 * Every prop of a scene settled: a resting prop sits on the surface under it,
 * a moving prop that stops inside the frame lands on one. Resting props go
 * behind the actors (they stand in front of the furniture). A large object
 * (`large`) stands on the floor all the way, behind the actors, wherever it
 * rests or drives. A thing in the air (KI-802) is the flight pass's, as placed,
 * and a thought bubble's picture of a thing (KI-805) is the bubble's, where it is
 * in it. `aspect`: the drawings' own shapes, for how wide each thing is (KI-983).
 * Returns what moved.
 */
export function settleProps(p: RenderStageParams, s: SetSurfaces | null, travel = false, large?: Pick<LargeProps, 'sprites'>, aspect?: SpriteAspect): { params: RenderStageParams; notes: string[] } {
  // An insert card has no floor and no furniture: its object is shown in the middle of the card.
  if (isInsertCard(p)) return { params: p, notes: [] };
  const notes: string[] = [];
  // How wide a thing is drawn across the frame, where its drawing's shape is known (else about as wide as it is tall).
  const spotFor = (prop: StageProp, x: number) => {
    const shape = aspect?.(prop.sprite);
    return restingPlace(x, prop.height, s, false, shape ? (prop.height * shape) / FRAME_ASPECT : undefined);
  };
  const props: StageProp[] = p.props.map((prop) => {
    if (flies(prop) || pictured(p, prop)) return prop;
    if (large?.sprites.has(prop.sprite)) {
      const floored = onTheFloor(prop, s?.floorY ?? FLOOR_Y);
      const last = floored.keys[floored.keys.length - 1]!;
      // Where it stops inside the frame it is wholly in the picture, on the floor (never on a table).
      if (inFrame(last.x, last.y)) {
        const spot = restingPlace(last.x, prop.height, s, true);
        floored.keys[floored.keys.length - 1] = { ...last, x: spot.x, y: spot.y };
      }
      if (JSON.stringify(floored) !== JSON.stringify(prop)) notes.push(`prop ${prop.id} stands on the floor (a large object)`);
      return floored;
    }
    const placement = prop.placement ?? 'rests';
    const keys = [...prop.keys];
    if (placement === 'rests') {
      const last = keys[keys.length - 1]!;
      const spot = spotFor(prop, last.x);
      if (Math.abs(spot.y - last.y) > 0.01 || Math.abs(spot.x - last.x) > 0.01) notes.push(`prop ${prop.id} rests on ${spot.on}${farAside(last.x, spot.x, s)}`);
      return { ...prop, keys: [{ atMs: keys[0]!.atMs, x: spot.x, y: spot.y, rotation: 0 }], arc: 0, zIndex: Math.min(prop.zIndex, 9) };
    }
    const last = keys[keys.length - 1]!;
    const lands = inFrame(last.x, last.y);
    // A straight path travels on something (PILOT-FIX-4): its keys near the floor or a table top are set on it.
    let along = false;
    if (travel && travels(prop)) {
      for (let i = 0; i < keys.length - (lands ? 1 : 0); i++) {
        const k = keys[i]!;
        if (k.y < 0) continue;
        const line = nearestLine(k.x, k.y, prop.height, s);
        if (line !== null && Math.min(Math.abs(line - k.y), Math.abs(line + prop.height / 2 - k.y)) <= ON_LINE && Math.abs(line - k.y) > 0.001) {
          keys[i] = { ...k, y: line };
          along = true;
        }
      }
      if (along) notes.push(`prop ${prop.id} moves along the floor or a table top`);
    }
    if (!lands) return along ? { ...prop, keys } : prop;
    const spot = spotFor(prop, last.x);
    keys[keys.length - 1] = { ...last, x: spot.x, y: spot.y, rotation: Math.round((last.rotation ?? 0) / 180) * 180 };
    notes.push(`prop ${prop.id} lands on ${spot.on}${farAside(last.x, spot.x, s)}`);
    return { ...prop, keys, landing: prop.landing ?? 'bounce' };
  });
  return { params: { ...p, props }, notes };
}

/** How near a key of a straight path may be to the floor or a table top to be set on it (a share of the frame). */
const ON_LINE = 0.1;

/**
 * A moving prop on a straight path (no arc, nothing it rides on): it travels on something, a car driven or a box slid,
 * never through the air (PILOT-FIX-4: story 1's second render drove a car across the sky over a hangar, and carried
 * boxes beside a man's hand). A thrown or tossed object has an arc.
 */
const travels = (prop: StageProp) => (prop.placement ?? 'rests') === 'moves' && !(prop.arc > 0) && prop.attachTo === undefined;

/** The centre y of a prop resting on each line under x (the floor, the top of each surface over x). */
function linesAt(x: number, height: number, s: SetSurfaces | null): number[] {
  const floor = s?.floorY ?? FLOOR_Y;
  const tops = (s?.surfaces ?? []).filter((u) => x >= u.x0 - 0.02 && x <= u.x1 + 0.02).map((u) => u.y);
  return [floor, ...tops].map((y) => round3(y - height / 2));
}

/**
 * The resting line under x nearest to y, as the centre y a prop resting on it has; y may be given as the prop's centre
 * or as the line itself (where its bottom is, as an actor's feet are).
 */
function nearestLine(x: number, y: number, height: number, s: SetSurfaces | null): number | null {
  const off = (c: number) => Math.min(Math.abs(c - y), Math.abs(c + height / 2 - y));
  return linesAt(x, height, s).sort((a, b) => off(a) - off(b))[0] ?? null;
}

/** Where each object came to rest in a place: sprite → the x of each copy, in the order of the scene's props. */
export type Placed = Map<string, number[]>;

/** The way each of them faced there (mirrored or not), copy by copy as Placed has their spots. */
export type Faced = Map<string, boolean[]>;

/** Whether a moving prop is a large object setting off from inside the picture (a van that stood here driving away). */
const setsOff = (prop: StageProp, large: ((sprite: string) => boolean) | undefined): boolean =>
  !!large?.(prop.sprite) && prop.placement === 'moves' && prop.keys.length > 1 && inFrame(prop.keys[0]!.x, prop.keys[0]!.y);

/**
 * A prop set down stays where it was put (PILOT-FIX-4): in a later shot in the same place, a resting prop of a sprite
 * that came to rest there before is given that spot again (copy by copy, in order), so a box put down at the hangar door
 * does not jump about from shot to shot. A prop on the move is left as staged; where it stops is remembered. One staged
 * within a whisker of where it was put is exactly there (KI-804: a large object 0.007 of the frame aside at a cut
 * twitched), and nothing is said of it.
 *
 * It faces the way it faced there too (`faced`, KI-803: a helicopter that landed nose to the left stood nose to the
 * right in the next shot, and turned round again in the one after). And a large object that moves off from inside the
 * picture (`large`: a vehicle, a machine) sets off from where the place has it, not from where its shot staged it
 * standing: a van left at the gate drove away from the middle of the yard.
 *
 * One someone brought on in their hands and sets down is theirs, not the place's (prop-cuts.ts brought, KI-809: the
 * mechanic crouching with the decoy boxes set his own two down beside the two left at the hangar door, and they were
 * moved onto the spots of those left, which vanished at the cut): it goes where its shot puts it, and the place's own
 * copies of its drawing are given the place's spots.
 */
export function keepInPlace(p: RenderStageParams, before: Placed | undefined, o: { faced?: Faced | undefined; large?: ((sprite: string) => boolean) | undefined } = {}): { params: RenderStageParams; notes: string[] } {
  if (!before?.size || isInsertCard(p)) return { params: p, notes: [] };
  const seen = new Map<string, number>();
  const notes: string[] = [];
  let kept = false;
  const props = p.props.map((prop): StageProp => {
    if (prop.attachTo !== undefined) return prop;
    const rests = (prop.placement ?? 'rests') === 'rests';
    if (!rests && !setsOff(prop, o.large)) return prop;
    if (!o.large?.(prop.sprite) && brought(p, prop)) return prop;
    const n = seen.get(prop.sprite) ?? 0;
    seen.set(prop.sprite, n + 1);
    const x = before.get(prop.sprite)?.[n];
    if (x === undefined) return prop;
    const flip = o.faced?.get(prop.sprite)?.[n];
    if (!rests) {
      // The keys that hold it where it starts move with it, facing the way it faced; the rest of its way is as staged,
      // nose first (it turns round as it sets off where its way now runs the other way).
      const off = setOffFrom(prop, { x, ...(flip !== undefined ? { flip } : {}) });
      if (JSON.stringify(off) === JSON.stringify(prop)) return prop;
      if (Math.abs(prop.keys[0]!.x - x) > 0.01) notes.push(`prop ${prop.id} sets off from where it stood in this place`);
      if (!!off.flip !== !!prop.flip || JSON.stringify(off.turns ?? []) !== JSON.stringify(prop.turns ?? [])) notes.push(`prop ${prop.id} faces the way it faced in this place as it sets off${off.turns?.length !== (prop.turns?.length ?? 0) ? ', and turns round to go nose first' : ''}`);
      kept = true;
      return off;
    }
    const turned = flip !== undefined && !prop.turns?.length && !!prop.flip !== flip;
    if (!turned && prop.keys.every((k) => k.x === x)) return prop;
    if (!prop.keys.every((k) => Math.abs(k.x - x) <= 0.01)) notes.push(`prop ${prop.id} kept where it was put in this place before`);
    if (turned) notes.push(`prop ${prop.id} faces the way it faced in this place before`);
    kept = true;
    const { flip: _flip, ...rest } = prop;
    return { ...(turned ? rest : prop), ...(turned && flip ? { flip: true } : {}), keys: prop.keys.map((k) => ({ ...k, x })) };
  });
  return kept ? { params: { ...p, props }, notes } : { params: p, notes };
}

/**
 * A scene's objects that came to rest in it (a resting prop, or a moving one that stops inside the frame), and the
 * drawings it showed that did not. One drawn at no size a viewer sees when the scene ends was taken up (KI-809: in
 * someone's hands) or went: it did not come to rest there.
 */
function restedIn(p: RenderStageParams): { rested: StageProp[]; gone: Set<string> } {
  const rested: StageProp[] = [];
  const on = new Set<string>();
  for (const prop of p.props) {
    if (prop.attachTo !== undefined || prop.piece) continue;
    on.add(prop.sprite);
    const last = prop.keys[prop.keys.length - 1]!;
    if (!(flies(prop) && prop.flight) && (last.scale ?? 1) < SEEN_SCALE) continue;
    if ((prop.placement ?? 'rests') === 'moves' && !inFrame(last.x, last.y)) continue;
    // A thing that flies came to rest here only where it landed (KI-802).
    if (flies(prop) && (aloftAt(prop, last.y) || !inFrame(last.x, last.y))) continue;
    rested.push(prop);
  }
  for (const prop of rested) on.delete(prop.sprite);
  return { rested, gone: on };
}

/**
 * The spots a scene's objects came to rest on (a resting prop, or a moving one that stops inside the frame), merged over
 * `before`. A drawing the scene showed that did not come to rest in it has left the place (it drove out of the picture,
 * or flew off): the place no longer has a spot for it, so one that comes back is put down where its shot stages it
 * (KI-803: a helicopter coming back landed on its old spot, where someone now stood, and they were moved aside).
 */
export function placedAfter(p: RenderStageParams, before: Placed | undefined): Placed {
  const out: Placed = new Map(before ?? []);
  if (isInsertCard(p)) return out;
  const { rested, gone } = restedIn(p);
  const here = new Map<string, number[]>();
  for (const prop of rested) here.set(prop.sprite, [...(here.get(prop.sprite) ?? []), prop.keys[prop.keys.length - 1]!.x]);
  for (const sprite of gone) out.delete(sprite);
  for (const [sprite, xs] of here) out.set(sprite, xs);
  return out;
}

/** The way each of them faced when the scene ended (`sceneMs`), merged over `before` as placedAfter merges their spots. */
export function facedAfter(p: RenderStageParams, sceneMs: number, before: Faced | undefined): Faced {
  const out: Faced = new Map(before ?? []);
  if (isInsertCard(p)) return out;
  const { rested, gone } = restedIn(p);
  const here = new Map<string, boolean[]>();
  for (const prop of rested) here.set(prop.sprite, [...(here.get(prop.sprite) ?? []), propMirroredAt(prop, Math.max(0, sceneMs - 1))]);
  for (const sprite of gone) out.delete(sprite);
  for (const [sprite, flips] of here) out.set(sprite, flips);
  return out;
}

/** A prop that would not look placed in its scene, and why. */
export interface PropIssue {
  prop: string;
  kind: 'floats' | 'too-large';
  why: string;
}

/** How far a prop's bottom may be from the line it rests on and still read as resting there. */
export const REST_TOLERANCE = 0.012;

/**
 * The precheck on a scene as it will be rendered: no object is pasted in
 * mid-air over a place, and (with `maxHeight`) none is larger than a prop
 * can plausibly be. A prop is in order when, where it comes to rest (its
 * last key), its bottom is on the floor line or on the top of a surface of
 * the set under it; or it ends outside the frame; or it sits in a thought
 * bubble or rides on a shape. An insert card has no floor: its one object is
 * shown large in the middle of the card, which is the other allowed way to
 * show a lone object. A large object (`large`, PILOT-FIX-5a) is held to its
 * own cap instead, and is in order only with every key on the floor line. A
 * piece of the set (KI-787) is the set itself, where it is in the picture, and
 * a thing in the air (KI-802) is where the flight pass put it: in the open sky
 * of its set's picture, or standing on the ground where it takes off or lands.
 * A thought bubble's picture of a thing (KI-805) is the bubble's, at the
 * bubble's size: a helicopter someone thinks of is in order there.
 */
export function propIssues(p: RenderStageParams, s: SetSurfaces | null, maxHeight?: number, travel = false, large?: LargeProps): PropIssue[] {
  if (isInsertCard(p)) return [];
  const floor = s?.floorY ?? FLOOR_Y;
  const issues: PropIssue[] = [];
  for (const prop of p.props) {
    if (prop.piece || flies(prop) || pictured(p, prop)) continue;
    if (large?.sprites.has(prop.sprite)) {
      if (prop.height > large.maxHeight + 1e-9) {
        issues.push({ prop: prop.id, kind: 'too-large', why: `it is ${round3(prop.height)} of the frame tall (a large object is at most ${large.maxHeight}; a standing person is about 0.55)` });
      }
      const off = prop.keys.find((k) => Math.abs(k.y + prop.height / 2 - floor) > REST_TOLERANCE);
      if (off || prop.attachTo !== undefined) {
        issues.push({ prop: prop.id, kind: 'floats', why: off ? `a large object off the floor: at x ${round3(off.x)} its bottom is at y ${round3(off.y + prop.height / 2)}, not on the floor line at ${round3(floor)} (a vehicle or a big piece of furniture stands on the floor, never on a table, carried or flying)` : 'a large object riding on a shape (a vehicle or a big piece of furniture is never carried)' });
      }
      continue;
    }
    if (maxHeight !== undefined && prop.height > maxHeight + 1e-9) {
      issues.push({ prop: prop.id, kind: 'too-large', why: `it is ${round3(prop.height)} of the frame tall (a prop in a place is at most ${maxHeight}; a standing person is about 0.55)` });
    }
    const last = prop.keys[prop.keys.length - 1]!;
    // A straight path (travel: the channel grounds its props) is on a floor or a table top all the way, the key it
    // lands on aside; a key above the frame is where a drop starts.
    if (travel && travels(prop)) {
      const way = inFrame(last.x, last.y) ? prop.keys.slice(0, -1) : prop.keys;
      const air = way.find((k) => k.y >= 0 && !linesAt(k.x, prop.height, s).some((y) => Math.abs(y - k.y) <= REST_TOLERANCE));
      if (air) {
        issues.push({ prop: prop.id, kind: 'floats', why: `it would travel through the air: on its way it is at x ${round3(air.x)}, y ${round3(air.y)}, on no floor or table top (a car, a cart, a box or a bag moves along the floor, or is carried in a pose; only a thrown object arcs)` });
        continue;
      }
    }
    if (!inFrame(last.x, last.y) || prop.attachTo) continue;
    if (p.shapes.some((sh) => sh.kind === 'bubble' && Math.abs(last.x - sh.x) <= sh.w / 2 && Math.abs(last.y - sh.y) <= sh.h / 2)) continue;
    const bottom = last.y + prop.height / 2;
    const onFloor = Math.abs(bottom - floor) <= REST_TOLERANCE;
    const onSurface = (s?.surfaces ?? []).some((surf) => Math.abs(bottom - surf.y) <= REST_TOLERANCE && last.x >= surf.x0 - 0.02 && last.x <= surf.x1 + 0.02);
    if (!onFloor && !onSurface) {
      issues.push({ prop: prop.id, kind: 'floats', why: `it would hang in mid-air: its bottom is at y ${round3(bottom)}, on no surface of the set (the floor line is at ${round3(floor)})` });
    }
  }
  return issues;
}

/**
 * The precheck applied: an oversized prop is brought down to `maxHeight` (a
 * large object to its own cap) and settled again; a prop that still floats is
 * taken out of the scene (the place without the object is a picture; the
 * object pasted over it is not).
 */
export function groundProps(p: RenderStageParams, s: SetSurfaces | null, maxHeight?: number, travel = false, large?: LargeProps, aspect?: SpriteAspect): { params: RenderStageParams; notes: string[]; caught: PropIssue[] } {
  const caught = propIssues(p, s, maxHeight, travel, large);
  if (!caught.length) return { params: p, notes: [], caught };
  const notes: string[] = [];
  let params = p;
  const isLarge = (x: StageProp) => !!large?.sprites.has(x.sprite);
  const cap = (x: StageProp) => (isLarge(x) ? large!.maxHeight : maxHeight);
  if (caught.some((i) => i.kind === 'too-large')) {
    const tooLarge = new Set(caught.filter((i) => i.kind === 'too-large').map((i) => i.prop));
    params = settleProps({ ...p, props: p.props.map((x) => (tooLarge.has(x.id) && cap(x) !== undefined ? { ...x, height: cap(x)! } : x)) }, s, travel, large, aspect).params;
    for (const i of caught.filter((x) => x.kind === 'too-large')) notes.push(`prop ${i.prop} made smaller and set down: ${i.why}`);
  } else if (caught.some((i) => isLarge(p.props.find((x) => x.id === i.prop)!))) {
    // A large object off the floor is set on it before anything is left out.
    params = settleProps(p, s, travel, large, aspect).params;
  }
  const left = propIssues(params, s, maxHeight, travel, large);
  if (left.length) {
    const out = new Set(left.map((i) => i.prop));
    params = { ...params, props: params.props.filter((x) => !out.has(x.id)) };
    for (const id of out) notes.push(`prop ${id} left out: ${left.find((i) => i.prop === id)!.why}`);
  }
  return { params, notes, caught };
}

/** The set's own light as channel gains for the sprites (absent: a neutral, bright set needs none). */
export interface Ambient {
  r: number;
  g: number;
  b: number;
}

/** A daylight set's mean luminance: sets darker than this dim the sprites in proportion. */
const DAYLIGHT_LUMA = 0.5;
/** How much of the set's colour cast the sprites take (0: none, 1: all of it). */
const CAST_STRENGTH = 0.35;

/** Gains from a set's mean colour (0..1 per channel): darker and tinted like the set, never below 0.55 of daylight. */
export function ambientFromMean(mean: { r: number; g: number; b: number }): Ambient | null {
  const luma = 0.2126 * mean.r + 0.7152 * mean.g + 0.0722 * mean.b;
  const brightness = Math.min(1, Math.max(0.6, luma / DAYLIGHT_LUMA));
  const avg = (mean.r + mean.g + mean.b) / 3 || 1;
  const gain = (c: number) => Math.round(Math.min(1.1, Math.max(0.35, brightness * (1 - CAST_STRENGTH + CAST_STRENGTH * (c / avg)))) * 1000) / 1000;
  const a = { r: gain(mean.r), g: gain(mean.g), b: gain(mean.b) };
  return Math.max(Math.abs(1 - a.r), Math.abs(1 - a.g), Math.abs(1 - a.b)) < 0.04 ? null : a;
}

/** How wide a set's picture is read for its light and its foot (its rows are read whole, at the frame's shape). */
const MEASURE_WIDTH = 960;

/** A set's picture as the stage shows it with a still camera: cover-fitted to a frame of `aspect`, MEASURE_WIDTH wide. */
interface Shown {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

const shownOf = async (bytes: Uint8Array, aspect: number): Promise<Shown> => {
  const width = MEASURE_WIDTH;
  const height = Math.max(1, Math.round(width / aspect));
  const { data, info } = await sharp(bytes).resize(width, height, { fit: 'cover', position: 'centre' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width, height, channels: info.channels };
};

/** Per channel (0..255), the mean and standard deviation of a band of rows of a picture. */
export interface RowsStats {
  mean: [number, number, number];
  sd: [number, number, number];
}

/**
 * The rows from `top` to `bottom` (shares of its height, at least one row) of a picture as shown.
 *
 * Read from the pixels themselves: sharp's stats() reads the whole picture whatever was cut from it, so a set's light
 * was once the whole picture's, not its floor's (KI-784).
 */
function rowsStats(img: Shown, top: number, bottom: number): RowsStats {
  const { data, width, height, channels: c } = img;
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(top * height + 1e-9)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil(bottom * height - 1e-9)));
  const sum = [0, 0, 0];
  const sq = [0, 0, 0];
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * c;
      for (let k = 0; k < 3; k++) {
        const v = data[i + Math.min(k, c - 1)]!;
        sum[k]! += v;
        sq[k]! += v * v;
      }
    }
  }
  const n = (y1 - y0) * width;
  const mean = sum.map((v) => v / n) as [number, number, number];
  const sd = sq.map((v, k) => Math.sqrt(Math.max(0, v / n - mean[k]! ** 2))) as [number, number, number];
  return { mean, sd };
}

/** A background's light: the mean colour of where the characters stand (its lower two thirds, as the stage shows it). */
export async function ambientOf(bytes: Uint8Array, aspect = 16 / 9): Promise<Ambient | null> {
  const [r, g, b] = rowsStats(await shownOf(bytes, aspect), 1 / 3, 1).mean.map((v) => v / 255);
  return ambientFromMean({ r: r!, g: g!, b: b! });
}

/** The share of a picture's height at its foot that footOf reads, and the share at its very edge whose colour it gives. */
export const FOOT_STRIP = 0.02;
const FOOT_EDGE = 0.005;
/**
 * At most this standard deviation, in any channel (0..255), across the strip at a picture's foot for it to be plain.
 * Story 1's depot drawn cut open on white paper reads 1.4 there; its courtroom's floor 2.3, its offices' 2.5–3.1, its
 * hangars' 2.8–5.5, and a road, a roof or a forest drawn to the edge 7 and up: a floor carried down shows a seam.
 */
export const FOOT_PLAIN = 2;

/**
 * The colour of a set picture's foot where it is plain (KI-783): the strip at its foot as the stage shows it is one
 * flat colour (story 1's depot is drawn cut open on white paper), and the colour is its very edge's; null where
 * something is drawn to the picture's edge (a floor, a road, a forest). A plain foot can be carried down under the
 * picture, so that the camera may look below it at a floor drawn near its foot.
 */
export async function footOf(bytes: Uint8Array, aspect = 16 / 9): Promise<string | null> {
  const img = await shownOf(bytes, aspect);
  if (Math.max(...rowsStats(img, 1 - FOOT_STRIP, 1).sd) > FOOT_PLAIN) return null;
  return `#${rowsStats(img, 1 - FOOT_EDGE, 1).mean.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}
