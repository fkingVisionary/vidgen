import type { RenderStageParams, StageProp } from '@docengine/core';
import sharp from 'sharp';
import { z } from 'zod';
import { DEFAULT_VISUAL_POLICY, flatLook, type VisualPolicy } from '../visual-policy.ts';
import { FLOOR_Y, isInsertCard } from './rules.ts';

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
 */

export const SURFACES_TASK = 'animation.set-surfaces';
export const SURFACES_PROMPT_VERSION = 'animation-set-surfaces-1.0-2026-12-06';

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
  })
  .strict();
export type SurfacesOutput = z.infer<typeof SurfacesOutput>;

export interface Surface {
  label: string;
  y: number;
  x0: number;
  x1: number;
}
export interface SetSurfaces {
  floorY: number;
  surfaces: Surface[];
}

/** The surfaces call's system prompt; the picture is named as the channel draws its sets (History & Economics: a cartoon background). */
export const surfacesSystemPrompt = (visual: Pick<VisualPolicy, 'lighting' | 'shading'> = DEFAULT_VISUAL_POLICY) =>
  `You map where objects can REST in ${flatLook(visual) ? 'a cartoon' : 'an illustrated'} background picture, so small props are placed on furniture instead of floating in the air.
Give, as fractions of the picture (x 0 left … 1 right, y 0 top … 1 bottom):
- floorY: where a standing person's feet would touch the ground at the front of the picture;
- surfaces: the TOP EDGES of horizontal surfaces a small object could stand on and that are clearly visible: table tops, counters, bars, shelves, benches, barrel tops, window sills. For each: a short label, y of the top edge, and x0–x1 of its usable width. Leave out the floor itself, roofs, walls and anything too small or too far away. None is a valid answer for an outdoor street.`;

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** The model's answer made safe: plausible numbers only, widest first. */
export function cleanSurfaces(out: SurfacesOutput): SetSurfaces {
  const floorY = out.floorY >= 0.6 && out.floorY <= 1 ? round3(out.floorY) : FLOOR_Y;
  const surfaces = out.surfaces
    .map((s) => ({ label: s.label, y: round3(s.y), x0: round3(Math.max(0, Math.min(s.x0, s.x1))), x1: round3(Math.min(1, Math.max(s.x0, s.x1))) }))
    .filter((s) => s.y >= 0.3 && s.y <= 0.95 && s.x1 - s.x0 >= 0.06)
    .sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0))
    .slice(0, 6);
  return { floorY, surfaces };
}

export const SetSurfacesSchema = z.object({ floorY: z.number(), surfaces: z.array(z.object({ label: z.string(), y: z.number(), x0: z.number(), x1: z.number() })) });

/** A prop sprite's width as a share of the frame width, from its height (cut-out objects are about as wide as tall). */
const widthOf = (height: number) => (height * 0.8 * 9) / 16;

/** Inside the frame enough to be seen resting there. */
const inFrame = (x: number, y: number) => x > 0.02 && x < 0.98 && y > 0.02 && y < 0.98;

/** The resting place for a prop near x: on the surface under it (the nearest one), else on the floor. */
export function restingPlace(x: number, height: number, s: SetSurfaces | null): { x: number; y: number; on: string } {
  const half = widthOf(height) / 2;
  const fits = (surf: Surface) => surf.x1 - surf.x0 >= half * 2;
  const candidates = (s?.surfaces ?? []).filter(fits);
  const dist = (surf: Surface) => (x < surf.x0 ? surf.x0 - x : x > surf.x1 ? x - surf.x1 : 0);
  const best = candidates.sort((a, b) => dist(a) - dist(b))[0];
  if (best && dist(best) <= 0.25) {
    const cx = Math.min(best.x1 - half, Math.max(best.x0 + half, x));
    return { x: round3(cx), y: round3(best.y - height / 2), on: best.label };
  }
  const floor = s?.floorY ?? FLOOR_Y;
  return { x: round3(Math.min(1 - half, Math.max(half, x))), y: round3(floor - height / 2), on: 'the floor' };
}

/**
 * Every prop of a scene settled: a resting prop sits on the surface under it,
 * a moving prop that stops inside the frame lands on one. Resting props go
 * behind the actors (they stand in front of the furniture). Returns what moved.
 */
export function settleProps(p: RenderStageParams, s: SetSurfaces | null): { params: RenderStageParams; notes: string[] } {
  // An insert card has no floor and no furniture: its object is shown in the middle of the card.
  if (isInsertCard(p)) return { params: p, notes: [] };
  const notes: string[] = [];
  const props: StageProp[] = p.props.map((prop) => {
    const placement = prop.placement ?? 'rests';
    const keys = [...prop.keys];
    if (placement === 'rests') {
      const last = keys[keys.length - 1]!;
      const spot = restingPlace(last.x, prop.height, s);
      if (Math.abs(spot.y - last.y) > 0.01 || Math.abs(spot.x - last.x) > 0.01) notes.push(`prop ${prop.id} rests on ${spot.on}`);
      return { ...prop, keys: [{ atMs: keys[0]!.atMs, x: spot.x, y: spot.y, rotation: 0 }], arc: 0, zIndex: Math.min(prop.zIndex, 9) };
    }
    const last = keys[keys.length - 1]!;
    if (!inFrame(last.x, last.y)) return prop;
    const spot = restingPlace(last.x, prop.height, s);
    keys[keys.length - 1] = { ...last, x: spot.x, y: spot.y, rotation: Math.round((last.rotation ?? 0) / 180) * 180 };
    notes.push(`prop ${prop.id} lands on ${spot.on}`);
    return { ...prop, keys, landing: prop.landing ?? 'bounce' };
  });
  return { params: { ...p, props }, notes };
}

/** A prop that would not look placed in its scene, and why. */
export interface PropIssue {
  prop: string;
  kind: 'floats' | 'too-large';
  why: string;
}

/** How far a prop's bottom may be from the line it rests on and still read as resting there. */
const REST_TOLERANCE = 0.012;

/**
 * The precheck on a scene as it will be rendered: no object is pasted in
 * mid-air over a place, and (with `maxHeight`) none is larger than a prop
 * can plausibly be. A prop is in order when, where it comes to rest (its
 * last key), its bottom is on the floor line or on the top of a surface of
 * the set under it; or it ends outside the frame; or it sits in a thought
 * bubble or rides on a shape. An insert card has no floor: its one object is
 * shown large in the middle of the card, which is the other allowed way to
 * show a lone object.
 */
export function propIssues(p: RenderStageParams, s: SetSurfaces | null, maxHeight?: number): PropIssue[] {
  if (isInsertCard(p)) return [];
  const floor = s?.floorY ?? FLOOR_Y;
  const issues: PropIssue[] = [];
  for (const prop of p.props) {
    if (maxHeight !== undefined && prop.height > maxHeight + 1e-9) {
      issues.push({ prop: prop.id, kind: 'too-large', why: `it is ${round3(prop.height)} of the frame tall (a prop in a place is at most ${maxHeight}; a standing person is about 0.55)` });
    }
    const last = prop.keys[prop.keys.length - 1]!;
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
 * The precheck applied: an oversized prop is brought down to `maxHeight` and
 * settled again; a prop that still floats is taken out of the scene (the
 * place without the object is a picture; the object pasted over it is not).
 */
export function groundProps(p: RenderStageParams, s: SetSurfaces | null, maxHeight?: number): { params: RenderStageParams; notes: string[]; caught: PropIssue[] } {
  const caught = propIssues(p, s, maxHeight);
  if (!caught.length) return { params: p, notes: [], caught };
  const notes: string[] = [];
  let params = p;
  if (maxHeight !== undefined && caught.some((i) => i.kind === 'too-large')) {
    const large = new Set(caught.filter((i) => i.kind === 'too-large').map((i) => i.prop));
    params = settleProps({ ...p, props: p.props.map((x) => (large.has(x.id) ? { ...x, height: maxHeight } : x)) }, s).params;
    for (const i of caught.filter((x) => x.kind === 'too-large')) notes.push(`prop ${i.prop} made smaller and set down: ${i.why}`);
  }
  const left = propIssues(params, s, maxHeight);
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

/** A background's light: the mean colour of where the characters stand (its lower two thirds). */
export async function ambientOf(bytes: Uint8Array): Promise<Ambient | null> {
  const img = sharp(bytes);
  const meta = await img.metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) return null;
  const top = Math.floor(h / 3);
  const stats = await sharp(bytes).extract({ left: 0, top, width: w, height: h - top }).removeAlpha().stats();
  const [r, g, b] = stats.channels.map((c) => c.mean / 255);
  return ambientFromMean({ r: r!, g: g!, b: b! });
}
