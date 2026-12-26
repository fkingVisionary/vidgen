import { RENDER_LIMITS, type RenderStageParams, type StageProp } from '@docengine/core';
import { inView } from './arrivals.ts';
import type { SpriteAspect } from './motion.ts';
import { inSet, thingItself } from './prop-cuts.ts';
import { FLOOR_Y, FRAME_ASPECT, flies, isInsertCard } from './rules.ts';
import { REST_TOLERANCE, restacked, withTops, type SetSurfaces } from './surfaces.ts';

/**
 * Copies of one drawing side by side (KI-808). The plan can stage two copies of one object on one spot: render 4's
 * choreographer put two sacks of cash on one spot of the counting room's table twice (SH039, SH057). Drawn one over the
 * other they are one sack where the story has two, and the place carried the pair on, one over the other, through
 * eight more shots. Large objects are stood side by side already (scale.ts largeApart, KI-790); this is the same rule
 * for everything else that rests in a shot.
 *
 * Where more than COPIES_HIDDEN of a copy would be hidden behind another copy of its drawing where both come to rest,
 * the later one is set beside the others, a small gap between them: on the line it rests on (the floor, or the top of
 * the table it is on, wholly on it), in the picture, the nearer side first, touching no other copy that stays where it
 * is, hiding no more than COPIES_HIDDEN of anything else that rests there that it is drawn over and with no more than
 * COPIES_HIDDEN of it hidden behind one drawn over it (a small copy stands in front of a large thing), out of the
 * narrator's corner (`avoid`: what rests in it is moved out to its edge, onto the others), where it still rests
 * (`rests`, the precheck) and the shot is as good as before in all else (`ok`: his corner on screen, the captions'
 * band). Of those spots, one the camera shows whole for as long as the spot it was staged on comes first, then one it
 * shows whole for COPIES_SEEN_MS (or as long), then the rest: in a close shot a copy set beside the other out of the
 * camera's picture is still one the next wider shot of the place shows beside it, where left over it the place would
 * carry the two on as one. What the place carried on (`fixed`) stays where it was left, and the shot's own copies keep
 * their order: the first stays where the plan (or the place, keepInPlace) has it. Where no such spot is found it is
 * left as it was, and said. A copy that comes to rest out of the picture, flies, rides on a shape, is part of the set
 * or is a picture in a thought bubble is not one; nor is a large object (largeApart's).
 */

/** More than this share of a copy hidden behind another copy of its drawing, and the two read as one (KI-808). */
export const COPIES_HIDDEN = 0.5;
/** The gap left between two copies set side by side, as a share of the copy's width. */
export const COPIES_GAP = 0.2;
/** Two copies drawn one over the other this long are seen as one; a spot beside them the camera shows whole this long (or as long as the staged one) is taken before one it does not. */
export const COPIES_SEEN_MS = 500;

/** A box in the set: its centre and its width and height, shares of the frame. */
interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The area two boxes share (0: apart, or only touching). */
function overlapOf(a: Spot, b: Spot): number {
  const ox = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2);
  const oy = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2);
  return ox <= 1e-9 || oy <= 1e-9 ? 0 : ox * oy;
}

/** The share of the smaller of two boxes that the other covers (0: apart, or only touching). */
export function hiddenShare(a: Spot, b: Spot): number {
  return Math.min(1, overlapOf(a, b) / Math.min(a.w * a.h, b.w * b.h));
}

/** Where a prop comes to rest in its shot (its last key, inside the picture), as a box; null where it does not. */
function restSpot(prop: StageProp, aspect: SpriteAspect | undefined): Spot | null {
  const last = prop.keys[prop.keys.length - 1]!;
  if (!inSet(last.x, last.y)) return null;
  const h = prop.height * (last.scale ?? 1);
  if (!(h > 0)) return null;
  return { x: last.x, y: last.y, w: (h * (aspect?.(prop.sprite) ?? 1)) / FRAME_ASPECT, h };
}

/** The keys from which the prop stays where it comes to rest (a resting prop: all of them). */
function restingFrom(prop: StageProp): number {
  const last = prop.keys[prop.keys.length - 1]!;
  let n = prop.keys.length - 1;
  while (n > 0 && Math.abs(prop.keys[n - 1]!.x - last.x) < 1e-6 && Math.abs(prop.keys[n - 1]!.y - last.y) < 1e-6) n--;
  return (prop.placement ?? 'rests') === 'rests' ? 0 : n;
}

/** The prop resting at x instead (the keys that hold it there move with it; the way there is as staged). */
function restingAt(prop: StageProp, x: number): StageProp {
  const from = restingFrom(prop);
  return { ...prop, keys: prop.keys.map((k, n) => (n >= from ? { ...k, x } : k)) };
}

/** How long the whole of a box is in the picture the camera shows, from `from` to `to` ms (frame by frame). */
function seenMs(p: Pick<RenderStageParams, 'camera'>, b: Spot, from: number, to: number): number {
  const frame = 1000 / RENDER_LIMITS.fps;
  let ms = 0;
  for (let t = from; t < to; t += frame) {
    if (inView(p, t, b.x - b.w / 2, b.y - b.h / 2) && inView(p, t, b.x + b.w / 2, b.y + b.h / 2)) ms += Math.min(frame, to - t);
  }
  return ms;
}

/** The stretch of the line a box rests on (the floor across the frame, a table's top from end to end); the frame where it is on no line the set has. */
function lineOf(spot: Spot, s: SetSurfaces | null | undefined): { x0: number; x1: number; on: string } {
  const bottom = spot.y + spot.h / 2;
  const top = s?.surfaces.find((u) => Math.abs(bottom - u.y) <= REST_TOLERANCE && spot.x >= u.x0 - 0.02 && spot.x <= u.x1 + 0.02);
  if (top) return { x0: top.x0, x1: top.x1, on: `the top of the ${top.label.replace(/^(the|an?)\s+/i, '') || 'table'}` };
  return { x0: 0, x1: 1, on: Math.abs(bottom - (s?.floorY ?? FLOOR_Y)) <= REST_TOLERANCE ? 'the floor' : 'its line' };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
/** A drawing's name, for the notes. */
const nameOf = (sprite: string) => (/([^/]+)\.png$/.exec(sprite)?.[1] ?? sprite).toLowerCase();

export interface CopiesOptions {
  /** Each picture's shape, its width against its height (absent: as wide as tall). */
  aspect?: SpriteAspect | undefined;
  /** The set's floor and tables (absent: the copy keeps its height anywhere across the frame). */
  surfaces?: SetSurfaces | null | undefined;
  /** Whether a prop's drawing is a large object (a vehicle, a machine: largeApart's, not these). */
  large?: ((sprite: string) => boolean) | undefined;
  /** The props the place carried on: they stay where they were left. */
  fixed?: ReadonlySet<StageProp> | undefined;
  /** Why the `fixed` stay, for the note on two of them left one over the other (absent: no note). */
  fixedWhy?: string | undefined;
  /** The shot's length, for how long each spot is in the camera's picture (absent: not weighed). */
  sceneMs?: number | undefined;
  /** Whether a prop rests where it is put (the precheck). */
  rests?: ((prop: StageProp) => boolean) | undefined;
  /** Whether the shot is as good as before in all else (his corner, the captions' band). */
  ok?: ((before: RenderStageParams, after: RenderStageParams) => boolean) | undefined;
  /**
   * Where in the set no copy is set down (the narrator's corner: what rests in it is moved out to its edge, onto the
   * others; absent or null: nowhere).
   */
  avoid?: { x0: number; x1: number; y0: number; y1: number } | null | undefined;
}

/** The shot's copies that count, by drawing (their indexes in its props): at rest in the picture, not riding a shape, not part of the set, not in the air, not large, not a picture in a thought bubble. */
function copiesOf(p: RenderStageParams, aspect: SpriteAspect | undefined, large: ((sprite: string) => boolean) | undefined): Map<string, number[]> {
  const bySprite = new Map<string, number[]>();
  if (isInsertCard(p)) return bySprite;
  p.props.forEach((prop, n) => {
    if (prop.attachTo === undefined && !prop.piece && !flies(prop) && !large?.(prop.sprite) && thingItself(p, prop) && restSpot(prop, aspect)) bySprite.set(prop.sprite, [...(bySprite.get(prop.sprite) ?? []), n]);
  });
  return bySprite;
}

/** Copies of one drawing that would be drawn one over the other where they rest, set side by side (see the file's comment). */
export function copiesApart(p: RenderStageParams, o: CopiesOptions = {}): { params: RenderStageParams; notes: string[] } {
  if (isInsertCard(p)) return { params: p, notes: [] };
  const bySprite = copiesOf(p, o.aspect, o.large);
  let params = p;
  const notes: string[] = [];
  for (const [sprite, ns] of bySprite) {
    if (ns.length < 2) continue;
    // What the place carried on first (it stays), then the shot's own copies in the plan's order.
    const order = [...ns].sort((u, v) => Number(!o.fixed?.has(p.props[u]!)) - Number(!o.fixed?.has(p.props[v]!)) || u - v);
    const placed: Spot[] = [];
    for (const [k, n] of order.entries()) {
      const prop = params.props[n]!;
      const at = restSpot(prop, o.aspect)!;
      const over = placed.some((q) => hiddenShare(at, q) > COPIES_HIDDEN);
      if (!over || o.fixed?.has(p.props[n]!)) {
        if (over && o.fixedWhy) notes.push(`prop ${prop.id} left over another ${nameOf(sprite)}: ${o.fixedWhy} (KI-808)`);
        placed.push(at);
        continue;
      }
      // The copies still to come that stay where they are (not over one already placed): a spot on one of them would
      // only stack the two the other way round. One that is over one placed is set beside the others in its turn.
      const waiting = order
        .slice(k + 1)
        .map((m) => restSpot(params.props[m]!, o.aspect)!)
        .filter((b) => !placed.some((q) => hiddenShare(b, q) > COPIES_HIDDEN));
      // On the tops of the props standing there too (KI-983): two letters on a table lie side by side on it.
      const line = lineOf(at, withTops(o.surfaces ?? null, params));
      const gap = COPIES_GAP * at.w;
      // How long it is seen whole where it was staged, from when it comes to rest there to the shot's end.
      const from = prop.keys[restingFrom(prop)]!.atMs;
      const seen = (b: Spot) => (o.sceneMs === undefined ? 0 : seenMs(params, b, from, o.sceneMs));
      const staged = seen(at);
      // Everything else that rests in the shot, as the render draws it over or under the copy (by zIndex, then the props'
      // order): a copy set down beside the others hides no more than COPIES_HIDDEN of one it is drawn over, and no more
      // than COPIES_HIDDEN of it is hidden behind one drawn over it. A small copy stands in front of a large thing.
      const others = params.props.flatMap((y, m) => {
        const spot = m !== n && y.sprite !== sprite && y.attachTo === undefined && !y.piece && !flies(y) ? restSpot(y, o.aspect) : null;
        return spot ? [{ spot, over: prop.zIndex > y.zIndex || (prop.zIndex === y.zIndex && n > m) }] : [];
      });
      const hides = (b: Spot) => others.some((q) => overlapOf(b, q.spot) / (q.over ? q.spot.w * q.spot.h : b.w * b.h) > COPIES_HIDDEN);
      // Beside each copy already placed, either side (rounded away from it): a spot the camera shows as long as the
      // staged one first, then one it shows for COPIES_SEEN_MS (or as long), then the rest; of those, the nearer to where
      // the plan put it, and of two as near, the side it comes from (one riding in stops short of the other rather than
      // passing through it), else the right (after the one it is beside).
      const off = (u: number) => Math.round(Math.abs(u - at.x) * 1e6);
      const fromLeft = restingFrom(prop) > 0 && prop.keys[0]!.x < at.x - 1e-6;
      const tier = (ms: number) => (ms >= staged ? 0 : ms >= Math.min(staged, COPIES_SEEN_MS) ? 1 : 2);
      const xs = placed
        .flatMap((q) => [Math.floor((q.x - q.w / 2 - gap - at.w / 2) * 1000) / 1000, Math.ceil((q.x + q.w / 2 + gap + at.w / 2) * 1000) / 1000])
        .map((x) => ({ x, tier: tier(seen({ ...at, x })) }))
        .sort((u, v) => u.tier - v.tier || off(u.x) - off(v.x) || (fromLeft ? u.x - v.x : v.x - u.x));
      let done = false;
      for (const { x } of xs) {
        const there = { ...at, x };
        if (x - at.w / 2 < Math.max(0, line.x0) - 1e-9 || x + at.w / 2 > Math.min(1, line.x1) + 1e-9) continue;
        if (o.avoid && x - at.w / 2 < o.avoid.x1 && x + at.w / 2 > o.avoid.x0 && at.y - at.h / 2 < o.avoid.y1 && at.y + at.h / 2 > o.avoid.y0) continue;
        if (placed.some((q) => hiddenShare(there, q) > 1e-6) || waiting.some((q) => hiddenShare(there, q) > 1e-6)) continue;
        if (hides(there)) continue;
        const moved = restingAt(prop, x);
        if (o.rests && !o.rests(moved)) continue;
        const after = { ...params, props: params.props.map((y, m) => (m === n ? moved : y)) };
        if (o.ok && !o.ok(params, after)) continue;
        params = after;
        placed.push(there);
        notes.push(`prop ${prop.id} set beside the other ${nameOf(sprite)} on ${line.on}, from x ${round3(at.x)} to ${x}: two copies of one drawing on one spot are drawn as one (KI-808)`);
        done = true;
        break;
      }
      if (!done) {
        placed.push(at);
        notes.push(`prop ${prop.id} left over another ${nameOf(sprite)}: no room beside it on ${line.on} where the shot is as good in all else (KI-808)`);
      }
    }
  }
  // What lies on a copy set aside goes with it.
  const together = restacked(p, params, o.surfaces ?? null);
  return { params: together.params, notes: [...notes, ...together.notes] };
}
