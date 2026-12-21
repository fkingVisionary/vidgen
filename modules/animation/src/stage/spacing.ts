import type { RenderStageParams, StageActor, StagePose, StageProp } from '@docengine/core';
import { bySide, facingAt, poseIndexAt } from '@docengine/render';
import { actorHalfWidth, poseShift, type SpriteAspect } from './motion.ts';
import type { HeadPlace } from './places.ts';
import { FRAME_ASPECT, MAX_OVERLAP, flies } from './rules.ts';
import type { SetSurfaces, Solid } from './surfaces.ts';

/**
 * People spaced by their drawings' real widths, and beside a large object, never in front of its middle (STAGE-1b).
 *
 * The staging rules spread people by a standing figure's nominal width (0.55 of its height); the pictures are wider
 * (arms out, a box held, a briefcase). Story 1's fourth render showed people overlapping each other and standing in
 * front of the helicopter they were looking at: 37 of the look judge's 284 notes were about something covered ("the
 * second helicopter is mostly hidden behind the crew", "the two crew figures overlap in frame 2").
 *
 * With the pictures' shapes known (`aspect`), a scene whose people overlap by more than MAX_OVERLAP of the narrower
 * of two, or stand with more than BODY_IN_FRONT of their width in front of the middle half of a large object that
 * stands still or of a vehicle painted in the set (its keepClear: most of render 4's helicopters were painted in the
 * hangar), is laid out again: each person goes to the free stretch of floor nearest to where the choreographer put
 * them (left to right order kept), as near where they stood as their real widths allow, with a little air between
 * them where there is room. Where there is not room for them all, they are squeezed evenly a little past the rule
 * (`squeeze`, KI-774: two may overlap up to the least share of the narrower that lets them all in, never more than
 * MOST_OVERLAP); where even that leaves no room, two of them standing in each other stand in front of the large
 * objects (`inFront`, KI-892: their very middles kept clear first, then none of them), squeezed the same way; where
 * even that leaves no room, the scene is left as it was (a note says so). A vehicle driving across is not an obstacle:
 * it passes.
 *
 * The people already standing here at the cut (`hold`: still standing in this place when the shot before it ended)
 * keep their spot and the way they face, and the newcomers make room (KI-740): moving them all alike moved a person who
 * stood still across the cut, so render 4's phone analyst jumped a third of the frame when two robbers came on beside
 * him, and turning one round moved his head by the width of his face.
 *
 * With the channel's narrator on screen (`corner`: his reserved corner's right edge), no one stands in his corner
 * either (KI-760): the choreographer is told to keep it clear, and a person whose drawing reaches into it is laid out
 * again with the rest, the free floor starting at its edge. Clearing the corner later, shot by shot, moved the same
 * person by a different amount in each shot of a place, so they jumped at the cuts.
 *
 * Only people on stage at the same time are kept apart (KI-771): two who are never on together (one gone before the
 * other comes on) may stand on the same spot. Spacing everyone as if all were on at once left no room in a shot where
 * two robbers leave a basement before a member of staff comes in (render 4's SH058), so none of them was spaced and a
 * robber stood 9% of the frame further into the staff member beside him than the overlap rule allows.
 *
 * Where the set says which stretch of its floor people can stand on (`floor`, KI-694: a depot drawn cut open has
 * walls either side of its main floor), the free floor is within it.
 *
 * Nor does anyone stand in the solid things standing at their feet (`solids`, KI-709: crates stacked on the floor,
 * shelving, stairs, a desk, a dock): people are drawn over the set, never behind what is painted in it, so one drawn
 * over a stack of crates whose front comes to their feet stands inside it (render 4 rebuilt with the depot's floors
 * stood a robber over the counting room's crates). The whole of such a thing is taken floor, a person leaning into it
 * as into a large object's middle. One that someone already standing here at the cut reaches into gave way for them in
 * an earlier shot of the place: moving them out of it would be a jump at the cut, so it gives way where they stand, and
 * only there (KI-815): the rest of it is kept clear of the others. Render 4's depot kept a member of staff at a cut
 * where they had stood sorting bundles, their later poses reaching a little into the crates on the right; the crates
 * gave way whole for them, and a newcomer was stood in the middle of the crates.
 *
 * Someone already standing here at the cut is measured as drawn (KI-819): the way they face is kept, so each of their
 * drawings reaches as far to each side as it is drawn, and a pose they take in a later shot of the place is drawn about
 * their head, which a cut within the place keeps where it is. Measured as reaching as far to both sides of where they
 * stand, a person whose drawing sat to one side of their spot (moved to keep the head in place through a turn or a
 * change of pose) was found overlapping a neighbour they were clear of, and both were pushed apart at the cut. A
 * newcomer, who may yet be turned round, is measured both ways round, as before: each of their later poses as far
 * either way as it is drawn from where they stand, the head and the pose's place from it turned round together.
 */

/** The share of a large object's width, about its middle, people do not stand in front of. */
export const LARGE_MIDDLE = 0.5;
/**
 * The share of a large object's width people keep clear of where the floor has room for them all beside it (FRONT-1,
 * KI-888): all of it but its tips. Kept off only its middle, story 1's ninth render stood a robber in front of a
 * helicopter's cockpit and its crews in front of its tail rotor, and the look judge marked eleven such shots.
 */
export const LARGE_WHOLE = 0.9;
/** The share of a person's width that may be in front of that middle (an elbow, a heel). */
export const BODY_IN_FRONT = 0.2;
/**
 * The shares of a large object's width, about its middle, people keep clear of in turn where there is no room for them
 * all beside its middle even squeezed and two of them stand in each other (SQUEEZE-1, KI-892): its very middle, then
 * none of it. Left where they stood, they stayed in each other (415 of 3,000 random crowded stagings: two people more
 * than MOST_OVERLAP over each other for half a second or more, past the staging rules' check); someone standing in
 * front of a vehicle reads as nearer the camera, two people in each other as one muddle.
 */
export const IN_FRONT_SHARES = [LARGE_MIDDLE / 2, 0] as const;
/** The edge of the frame people keep clear of (a share of its width). */
export const EDGE = 0.04;
/**
 * How much more a person already standing here at the cut weighs against a newcomer when the people are spread
 * (KI-740): the layout moves the newcomers and leaves the person held where they stood unless the room leaves nothing
 * else. A newcomer pulled far from their own place drags a held person by that distance over this weight (KI-774: at
 * 100 that was up to a per cent of the frame, a jump at the cut; at this weight it is well under a pixel).
 */
export const HOLD_WEIGHT = 10_000;

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * How far behind the people's feet line a solid thing's front may meet the floor and still be at their feet (KI-709),
 * as a share of a standing adult's height there (room for the reading's error): one further back stands behind them,
 * and they stand in front of it, drawn over it as they should be (a court's raised bench, a little behind the feet line
 * of the lawyers standing before it).
 */
export const SOLID_BEHIND = 0.1;
/** A solid thing over more than this share of its floor's stretch is not kept clear (KI-709): it is the floor itself, or misread. */
export const SOLID_MOST = 0.6;

/**
 * The solid things a scene's people are kept clear of (KI-709): of the floor they stand on (`s` as seen from it,
 * floors.ts), those whose front comes forward to within SOLID_BEHIND of a standing adult's height behind its feet line,
 * or in front of it, over its stretch of floor but no more than SOLID_MOST of it; the one standing furthest forward
 * first. None where the set says nothing of where its people stand. One cut from the set as a piece (KI-787,
 * pieces.ts) is not among them: it is drawn over whoever stands behind it, so they may.
 */
export function solidsAtFeet(s: SetSurfaces | null | undefined): Solid[] {
  const stand = s?.stand;
  if (!stand || !s?.solids?.length) return [];
  const over = (x: Solid) => Math.min(x.x1, stand.x1) - Math.max(x.x0, stand.x0);
  const pieced = (x: Solid) => !!s.pieces?.some((k) => k.solid.label === x.label && k.solid.y === x.y && k.solid.x0 === x.x0 && k.solid.x1 === x.x1);
  return s.solids.filter((x) => x.y >= stand.y - SOLID_BEHIND * stand.person - 1e-9 && over(x) > 0 && over(x) <= SOLID_MOST * (stand.x1 - stand.x0) + 1e-9 && !pieced(x)).sort((a, b) => b.y - a.y);
}

/**
 * The solid things at their feet (KI-709) a step that moves people put someone into: standing in it once moved (more
 * than BODY_IN_FRONT of their width over it), not before. The narrator's presenter beat makes room by moving people
 * (narrator.ts's presenterRoom) and is not to stand anyone in a desk to do it: render 4 rebuilt with the newsroom's desks
 * kept clear had a reporter moved back into the desk on the right for the beat.
 */
export function movedIntoSolids(before: Pick<RenderStageParams, 'actors'>, after: Pick<RenderStageParams, 'actors'>, s: SetSurfaces | null | undefined, aspect: SpriteAspect): Solid[] {
  const solids = solidsAtFeet(s);
  if (!solids.length) return [];
  const was = new Map(before.actors.map((a) => [a.id, a.x]));
  const reach = reachesBoth(after.actors, aspect);
  const into = new Set<Solid>();
  after.actors.forEach((a, i) => {
    const x = was.get(a.id);
    if (x !== undefined && Math.abs(x - a.x) < 1e-9) return;
    for (const k of solids) if (standsIn(a.x, reach[i]!, k) && !(x !== undefined && standsIn(x, reach[i]!, k))) into.add(k);
  });
  return [...into];
}

/**
 * The people a step that moves them put in front of the middle of a large object or of a vehicle painted in the set
 * (KI-696) who were not before (their ids), by the spacing's own measure: the narrator's presenter beat makes room by
 * moving people right of it (narrator.ts presenterRoom), past where the spacing kept them off those middles (KI-750).
 */
export function movedInFront(before: Pick<RenderStageParams, 'actors' | 'props'>, after: Pick<RenderStageParams, 'actors' | 'props'>, aspect: SpriteAspect, large: ReadonlySet<string> = new Set(), painted: readonly PaintedSpan[] = []): string[] {
  const inFront = (p: Pick<RenderStageParams, 'actors' | 'props'>): Set<string> => {
    const middles = obstaclesOf(p, aspect, large, painted);
    if (!middles.length) return new Set();
    const reach = reachesBoth(p.actors, aspect);
    return new Set(p.actors.filter((a, i) => middles.reduce((n, m) => n + overSpan(a.x, reach[i]!, m), 0) > BODY_IN_FRONT * 2 * halfOf(reach[i]!)).map((a) => a.id));
  };
  const was = inFront(before);
  return [...inFront(after)].filter((id) => !was.has(id));
}

/** The solid things at their feet (KI-709) someone stands in: more than BODY_IN_FRONT of their width over it. */
export function solidsStoodIn(p: Pick<RenderStageParams, 'actors'>, s: SetSurfaces | null | undefined, aspect: SpriteAspect): Solid[] {
  const solids = solidsAtFeet(s);
  if (!solids.length) return [];
  const reach = reachesBoth(p.actors, aspect);
  return solids.filter((k) => p.actors.some((a, i) => standsIn(a.x, reach[i]!, k)));
}

/**
 * Who stands in a solid thing at their feet (KI-709), by the spacing's own measure: more than BODY_IN_FRONT of their
 * width (their widest drawing here) over it. Each with the one they stand furthest into and how much of their width is
 * over it (KI-816: the render's 'solids' check counts what the spacing could not keep clear).
 */
export function peopleInSolids(p: Pick<RenderStageParams, 'actors'>, s: SetSurfaces | null | undefined, aspect: SpriteAspect): { id: string; solid: Solid; share: number }[] {
  const solids = solidsAtFeet(s);
  if (!solids.length) return [];
  const reach = reachesBoth(p.actors, aspect);
  return p.actors.flatMap((a, i) => {
    const q = reach[i]!;
    let deepest: Solid | null = null;
    let most = 0;
    for (const k of solids) {
      const over = overSpan(a.x, q, [k.x0, k.x1]);
      if (over > most) [deepest, most] = [k, over];
    }
    return deepest && standsIn(a.x, q, deepest) ? [{ id: a.id, solid: deepest, share: Math.min(1, most / (2 * halfOf(q))) }] : [];
  });
}

/**
 * The stretch of floor across the middle of each large object that stands still in the scene: one in the air (KI-802)
 * stands on none, nor does one riding on a shape (a thought bubble's picture of a helicopter, KI-805).
 */
export function largeMiddles(p: Pick<RenderStageParams, 'props'>, large: ReadonlySet<string>, aspect: SpriteAspect, share = LARGE_MIDDLE): [number, number][] {
  const out: [number, number][] = [];
  for (const prop of p.props) {
    if (!large.has(prop.sprite) || !standsStill(prop) || flies(prop) || prop.attachTo !== undefined) continue;
    const a = aspect(prop.sprite);
    if (!a) continue;
    const half = (prop.height * a) / FRAME_ASPECT / 2;
    const x = prop.keys[prop.keys.length - 1]!.x;
    out.push([x - half * share, x + half * share]);
  }
  return merge(out);
}

/** A painted vehicle or machine's stretch of the picture (a set's keepClear, surfaces.ts). */
export interface PaintedSpan {
  x0: number;
  x1: number;
}

/**
 * The middles people keep off: those of the large props standing still and of the vehicles painted in the set (`share`
 * of each: LARGE_WHOLE for all of it but its tips).
 */
export function obstaclesOf(p: Pick<RenderStageParams, 'props'>, aspect: SpriteAspect, large: ReadonlySet<string>, painted: readonly PaintedSpan[] = [], share = LARGE_MIDDLE): [number, number][] {
  const own = painted.map((k): [number, number] => {
    const c = (k.x0 + k.x1) / 2;
    const half = ((k.x1 - k.x0) / 2) * share;
    return [c - half, c + half];
  });
  return merge([...largeMiddles(p, large, aspect, share), ...own]);
}

const standsStill = (prop: StageProp) => prop.keys.every((k) => Math.abs(k.x - prop.keys[0]!.x) < 0.001);

function merge(spans: [number, number][]): [number, number][] {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

/**
 * How far a person's drawings reach to the left (`l`) and to the right (`r`) of where they stand, shares of the frame's
 * width (KI-819): as far each way for someone who may yet be turned round.
 */
interface Reach {
  l: number;
  r: number;
}

/**
 * Half the width the overlap rule and the leaning room share out for a person: their further reach. Measured both ways
 * round, it is as far as the poses reach; measured as drawn (KI-819), as far as the same poses reach the way they face,
 * the same: so someone kept on at a cut is allowed the same overlap there as in the shot before, where they were new and
 * measured both ways round (half of the whole width, less for them, moved a clerk 0.4% of the frame at a cut).
 */
const halfOf = (q: Reach) => Math.max(q.l, q.r);

/**
 * The nearest two people may stand, centre to centre, the one on the left (`a`) reaching right into the one on the
 * right (`b`) reaching left, so neither covers more than `overlap` (MAX_OVERLAP) of the narrower.
 */
const apart = (a: Reach, b: Reach, overlap = MAX_OVERLAP) => a.r + b.l - 2 * overlap * Math.min(halfOf(a), halfOf(b));

/**
 * The most two people may overlap (a share of the narrower drawing's width) where there is no room for them all within
 * MAX_OVERLAP and they are squeezed (KI-774): past it, the scene is too crowded for any layout to read, and its people
 * are left where they stand.
 */
export const MOST_OVERLAP = 0.35;

/**
 * How long after setting off someone walking on is most of the way to their spot, and someone going off most of the
 * way gone (ms), on or off the top or bottom: the arrive and exit springs are nearly two thirds of the way or more by
 * then, calm or not (stage-motion.ts), and someone shrinking away is a third of their size or less.
 */
export const NEAR_SPOT_MS = 200;

/**
 * The same of a walk on or off by a side (KI-862: at a walking pace, stage-motion.ts): one walking on is 88% of the way
 * to their spot by then, one walking off 64% of the way gone.
 */
export const NEAR_SPOT_WALK_MS = 500;

/** How long after setting off on or off this way someone is most of the way there or gone (NEAR_SPOT_MS, NEAR_SPOT_WALK_MS). */
export const nearSpotMs = (way: StageActor['enter']['from']): number => (bySide(way) ? NEAR_SPOT_WALK_MS : NEAR_SPOT_MS);

/** When a person stands at (or about) their spot: from coming on, once there if they walk on, until a little after they set off. */
const atSpot = (a: Pick<StageActor, 'enter' | 'exit'>): [number, number] => [
  a.enter.atMs + (a.enter.from === 'none' || a.enter.from === 'here' ? 0 : nearSpotMs(a.enter.from)),
  a.exit ? a.exit.atMs + nearSpotMs(a.exit.to) : Number.POSITIVE_INFINITY,
];

/** Whether two people are ever on stage together, each at their spot (KI-771): one gone before the other comes on are not. */
export function onTogether(a: Pick<StageActor, 'enter' | 'exit'>, b: Pick<StageActor, 'enter' | 'exit'>): boolean {
  const [a0, a1] = atSpot(a);
  const [b0, b1] = atSpot(b);
  return Math.max(a0, b0) < Math.min(a1, b1);
}

/**
 * The pairs (left, right: indices into `order`, by where they stand) the overlap rule holds between: those on stage
 * together with no one between them who is on with both (that one keeps them apart: the rule beside each of them is
 * wider than between the two). With everyone on together, each person and the next, as before KI-771.
 */
function neighbours(order: readonly Pick<StageActor, 'enter' | 'exit'>[]): [number, number][] {
  const out: [number, number][] = [];
  for (let j = 1; j < order.length; j++) {
    for (let i = j - 1; i >= 0; i--) {
      if (!onTogether(order[i]!, order[j]!)) continue;
      let between = false;
      for (let m = i + 1; m < j && !between; m++) between = onTogether(order[m]!, order[i]!) && onTogether(order[m]!, order[j]!);
      if (!between) out.push([i, j]);
    }
  }
  return out;
}

/** The poses each actor takes in the later shots of their place while they stay there (actor id → poses, KI-764: places.ts's posesAhead). */
export type LaterPoses = ReadonlyMap<string, readonly StagePose[]>;

/**
 * How far each actor's drawings reach to each side of where they stand (KI-819), by their poses here and later in the
 * place (KI-764): each pose's half width (`half`) as far again as it is moved sideways (KI-735), at least `floor` either
 * way. Someone among `known` (already standing here at the cut: they keep the way they face) reaches as each pose is
 * drawn, the way they face as it starts (a turn the staging adds later is kept clear by turnsKeptClear, at worst
 * turning the drawing where it is); anyone else as far both ways. A later pose (where it is drawn from the head here,
 * places.ts's posesAhead with `headAt`) is drawn about where the head is here (see laterReach).
 */
function reachesOf(actors: readonly StageActor[], half: (a: StageActor, p: StagePose) => number, later?: LaterPoses, known: ReadonlySet<string> = new Set(), headAt?: HeadPlace, floor: (a: StageActor) => number = () => 0): Reach[] {
  return actors.map((a) => {
    const move = (p: StagePose) => (Math.abs(p.dx ?? 0) * a.height) / FRAME_ASPECT;
    const facing = known.has(a.id);
    let l = floor(a);
    let r = l;
    const take = (lo: number, hi: number) => {
      l = Math.max(l, lo);
      r = Math.max(r, hi);
    };
    for (const p of a.poses) {
      if (!facing) {
        take(half(a, p) + move(p), half(a, p) + move(p));
        continue;
      }
      const c = poseShift({ height: a.height, flip: facingAt(a, p.atMs) }, p);
      take(half(a, p) - c, half(a, p) + c);
    }
    const more = later?.get(a.id) ?? [];
    if (more.length) {
      const q = laterReach(a, half, more, facing, headAt);
      take(q.l, q.r);
    }
    return { l, r };
  });
}

/**
 * How far the poses someone takes in the place's later shots (`more`, KI-764) reach to their left and right of where
 * they stand (see reachesOf). With `headAt`, each later pose's `dx` is where its middle is drawn from the head here, as
 * a pose's own move is, toward the way they face at the end of this shot, which the place's later shots carry on from,
 * each as the staging will face them in its shot (places.ts's posesAhead: a pose shown across a turn there is in it
 * both ways round about its head): it is drawn there, from wherever a pose here has the head (a lying figure's middle), for
 * someone who keeps the way they face (`facing`); for anyone else, the spacing may yet turn them round, and the whole
 * of it with them, so as far either way. A later pose drawn where a pose here is drawn reaches no further than it.
 * Without `headAt`, each later pose as far as its own move either way.
 */
function laterReach(a: StageActor, half: (a: StageActor, p: StagePose) => number, more: readonly StagePose[], facing: boolean, headAt?: HeadPlace): Reach {
  let l = 0;
  let r = 0;
  const take = (lo: number, hi: number) => {
    l = Math.max(l, lo);
    r = Math.max(r, hi);
  };
  if (!headAt) {
    for (const p of more) take(half(a, p) + (Math.abs(p.dx ?? 0) * a.height) / FRAME_ASPECT, half(a, p) + (Math.abs(p.dx ?? 0) * a.height) / FRAME_ASPECT);
    return { l, r };
  }
  // The way they face at the end of this shot (to the left: -1), and where the head is here from where they stand,
  // toward it (every upright pose keeps it where the first had it, KI-735).
  const end = facingAt(a, Number.POSITIVE_INFINITY) ? -1 : 1;
  const heads = a.poses.map((p) => end * headAt({ height: a.height, flip: facingAt(a, p.atMs) }, p));
  for (const p of more) {
    const w = half(a, p);
    for (const head of heads) {
      const c = head + ((p.dx ?? 0) * a.height) / FRAME_ASPECT;
      if (facing) take(w - end * c, w + end * c);
      else take(w + Math.abs(c), w + Math.abs(c));
    }
  }
  return { l, r };
}

/** A pose's half width in the spacing's measure: its drawing's at its scale; a standing figure's where its shape is not known. */
const spacedHalf = (aspect: SpriteAspect) => (a: StageActor, p: StagePose) => {
  const shape = aspect(p.sprite);
  return shape ? (a.height * shape * (p.scale ?? 1)) / FRAME_ASPECT / 2 : actorHalfWidth({ height: a.height, poses: [] });
};

/** Each actor's reach in the spacing's measure, as far both ways (see reachesOf). */
const reachesBoth = (actors: readonly StageActor[], aspect: SpriteAspect): Reach[] => reachesOf(actors, spacedHalf(aspect));

/**
 * How far a person's drawings reach to the left of where they stand, for the narrator's corner: the wider of the
 * spacing's measure and the corner's own (narrator.ts clears the corner by drawnReach: each drawing at its own size,
 * never less than a standing figure, where it is drawn), here or later in the place. Someone already standing here at the cut, as drawn
 * (KI-819): each of their drawings never narrower than a standing figure, where it is drawn.
 */
function cornerReaches(actors: readonly StageActor[], aspect: SpriteAspect, later?: LaterPoses, known: ReadonlySet<string> = new Set(), headAt?: HeadPlace): number[] {
  const standing = (a: StageActor) => actorHalfWidth({ height: a.height, poses: [] });
  const half = (a: StageActor, p: StagePose) => {
    const shape = aspect(p.sprite);
    const own = Math.max(spacedHalf(aspect)(a, p), shape ? (a.height * shape) / FRAME_ASPECT / 2 : standing(a));
    return known.has(a.id) ? Math.max(own, standing(a)) : own;
  };
  return reachesOf(actors, half, later, known, headAt, (a) => (known.has(a.id) ? 0 : standing(a))).map((q) => q.l);
}

/**
 * What is left of a solid thing at people's feet (KI-709) outside the stretches given (where those already standing here
 * at the cut stand, KI-815): the parts either side of them, each as wide as it is, named as the whole is.
 */
function outside<K extends PaintedSpan>(k: K, taken: readonly (readonly [number, number])[]): K[] {
  let parts: [number, number][] = [[k.x0, k.x1]];
  for (const [l, r] of taken) parts = parts.flatMap(([a, b]): [number, number][] => (r <= a || l >= b ? [[a, b]] : [...(l > a ? [[a, l] as [number, number]] : []), ...(r < b ? [[r, b] as [number, number]] : [])]));
  return parts.length === 1 && parts[0]![0] === k.x0 && parts[0]![1] === k.x1 ? [k] : parts.filter(([a, b]) => b - a > 1e-9).map(([x0, x1]) => ({ ...k, x0, x1 }));
}

/** How much of a person's drawings (standing at `x`, reaching `q`) is over a stretch of the picture. */
const overSpan = (x: number, q: Reach, [l, r]: readonly [number, number]) => Math.max(0, Math.min(r, x + q.r) - Math.max(l, x - q.l));
/** Whether a person (standing at `x`, reaching `q`) stands in a solid thing: more than BODY_IN_FRONT of their width over it (KI-709). */
const standsIn = (x: number, q: Reach, k: PaintedSpan) => overSpan(x, q, [k.x0, k.x1]) > BODY_IN_FRONT * 2 * halfOf(q);

/**
 * What is left of each thing kept clear once it gives way for whom it does (`except`, KI-860: a danger's clearance gives
 * way for whoever handles it), where they stand and as far as their drawings reach there: the parts either side.
 */
function givenWay<K extends PaintedSpan & { except?: ReadonlySet<string> }>(solids: readonly K[], order: readonly StageActor[], reach: readonly Reach[]): K[] {
  return solids.flatMap((k) => (k.except?.size ? outside(k, order.flatMap((a, i) => (k.except!.has(a.id) ? [[a.x - reach[i]!.l, a.x + reach[i]!.r] as const] : []))) : [k]));
}

/**
 * What is wrong with where the people stand: overlapping pairs (of people on stage together, KI-771), people in front
 * of a large object's middle, people in the narrator's corner (left of `corner`), people in the solid things at their
 * feet (`solids`, KI-709), with the poses they take later in the place (`later`, KI-764) as well. Those among `known`
 * (already standing here at the cut) are measured as drawn, their later poses about their head (`headAt`, KI-819).
 * And people in front of all of a large object but its tips (`atEnds`, FRONT-1, KI-888), its ends giving way where those
 * among `known` stood at the cut (as `cut` has them; else as `p` does).
 */
export function spacingFaults(p: Pick<RenderStageParams, 'actors' | 'props'>, aspect: SpriteAspect, large: ReadonlySet<string> = new Set(), painted: readonly PaintedSpan[] = [], corner?: number, later?: LaterPoses, solids: readonly (PaintedSpan & { except?: ReadonlySet<string> })[] = [], known: ReadonlySet<string> = new Set(), headAt?: HeadPlace, cut?: Pick<RenderStageParams, 'actors'>): { overlaps: number; inFront: number; inCorner: number; inSolid: number; atEnds: number } {
  const order = [...p.actors].sort((a, b) => a.x - b.x);
  const reach = reachesOf(order, spacedHalf(aspect), later, known, headAt);
  const left = cornerReaches(order, aspect, later, known, headAt);
  const inCorner = corner === undefined ? 0 : order.filter((a, i) => a.x - left[i]! < corner - 1e-6).length;
  let overlaps = 0;
  for (const [i, j] of neighbours(order)) if (order[j]!.x - order[i]!.x < apart(reach[i]!, reach[j]!) - 0.002) overlaps++;
  const middles = obstaclesOf(p, aspect, large, painted);
  let inFront = 0;
  for (const [i, a] of order.entries()) {
    const q = reach[i]!;
    const covered = middles.reduce((n, m) => n + overSpan(a.x, q, m), 0);
    if (covered > BODY_IN_FRONT * 2 * halfOf(q)) inFront++;
  }
  const kept = givenWay(solids, order, reach);
  const inSolid = order.filter((a, i) => kept.some((k) => standsIn(a.x, reach[i]!, k))).length;
  const at = cut ? [...cut.actors].sort((a, b) => a.x - b.x) : order;
  const wholes = wholesOf(p, aspect, large, painted, heldSpans(at, cut ? reachesOf(at, spacedHalf(aspect), later, known, headAt) : reach, known));
  const atEnds = order.filter((a, i) => wholes.reduce((n, m) => n + overSpan(a.x, reach[i]!, m), 0) > BODY_IN_FRONT * 2 * halfOf(reach[i]!)).length;
  return { overlaps, inFront, inCorner, inSolid, atEnds };
}

/** Where those among `known` stand, as far as their drawings reach there. */
const heldSpans = (order: readonly StageActor[], reach: readonly Reach[], known: ReadonlySet<string>) => order.flatMap((a, i) => (known.has(a.id) ? [[a.x - reach[i]!.l, a.x + reach[i]!.r] as const] : []));

/**
 * All of each large object but its tips (LARGE_WHOLE) and its middle (FRONT-1, KI-888): its ends give way where someone
 * already standing here at the cut stands (`held`: moving them would be a jump at the cut), as a solid thing does (KI-815).
 */
function wholesOf(p: Pick<RenderStageParams, 'props'>, aspect: SpriteAspect, large: ReadonlySet<string>, painted: readonly PaintedSpan[], held: readonly (readonly [number, number])[]): [number, number][] {
  const ends = obstaclesOf(p, aspect, large, painted, LARGE_WHOLE).flatMap(([x0, x1]) => outside({ x0, x1 }, held).map((k): [number, number] => [k.x0, k.x1]));
  return merge([...obstaclesOf(p, aspect, large, painted), ...ends]);
}

/**
 * The people of a scene spaced by their real widths and kept off the middle of its large objects (see above). Nothing
 * else changes; flips are set again by who stands left or right of the group's centre, as the staging rules do.
 */
export function spaceActors(p: RenderStageParams, aspect: SpriteAspect, large: ReadonlySet<string> = new Set(), painted: readonly PaintedSpan[] = [], hold: ReadonlySet<string> = new Set(), corner?: number, later?: LaterPoses, squeeze = false, floor?: readonly [number, number], solids: readonly (PaintedSpan & { label?: string; except?: ReadonlySet<string> })[] = [], headAt?: HeadPlace, inFront = false): { params: RenderStageParams; notes: string[] } {
  if (p.actors.length === 0) return { params: p, notes: [] };
  const order = [...p.actors].sort((a, b) => a.x - b.x);
  const reach = reachesOf(order, spacedHalf(aspect), later, hold, headAt);
  // A solid thing someone already standing here at the cut reaches into gave way for them in an earlier shot of the
  // place (KI-709): it gives way where they stand, and only there (KI-815).
  const heldAt = heldSpans(order, reach, hold);
  const clearOf = givenWay(solids, order, reach).flatMap((k) => outside(k, heldAt));
  const faults = spacingFaults(p, aspect, large, painted, corner, later, clearOf, hold, headAt);
  if (!faults.overlaps && !faults.inFront && !faults.inCorner && !faults.inSolid && !faults.atEnds) return { params: p, notes: [] };
  // Where the floor has room for them all, people keep clear of all of a large object but its tips (FRONT-1, KI-888),
  // not only its middle.
  const middleSpans = obstaclesOf(p, aspect, large, painted);
  const wholeSpans = wholesOf(p, aspect, large, painted, heldAt);
  // The free stretches of floor: the frame (or the set's stretch of floor) without the large objects' middles (or all
  // of them but their tips) and the solid things at the people's feet (a person may lean BODY_IN_FRONT in), from the
  // narrator's corner where he is on screen (no one leans into it: the stretch starts at its edge).
  const solidSpans = clearOf.map((k): [number, number] => [k.x0, k.x1]);
  const left = Math.max(EDGE, corner ?? EDGE, floor?.[0] ?? EDGE);
  const right = floor ? Math.min(1 - EDGE, floor[1]) : 1 - EDGE;
  const freeOf = (spans: readonly [number, number][]): [number, number][] => {
    const free: [number, number][] = [];
    let from = left;
    for (const [l, r] of merge([...spans, ...solidSpans])) {
      if (l > from && (!floor || from < right)) free.push([from, floor ? Math.min(l, right) : l]);
      from = Math.max(from, r);
    }
    if (from < right) free.push([from, right]);
    return free;
  };
  const edge = { at: left, l: cornerReaches(order, aspect, later, hold, headAt) };
  const together = order.map((a) => order.map((b) => onTogether(a, b)));
  const xs = order.map((a) => a.x);
  const weights = order.map((a) => (hold.has(a.id) ? HOLD_WEIGHT : 1));
  const on = (i: number, j: number) => together[i]![j]!;
  // Clear of all of the large objects but their tips, within the overlap rule (never squeezed into each other for it),
  // whoever is moved and for whatever reason (story 1 rebuilt on render 4's sets: a mechanic coming on beside a crewman
  // already standing there was spread in front of a helicopter); where that has no room for them all, clear of their
  // middles, as before.
  const wide = bestLayout(xs, reach, freeOf(wholeSpans), weights, edge, on);
  // No room for that, and nothing else wrong: left as it is, with no note (a note on an unchanged scene is the caller's
  // sign that there was no room for them within the rules, which there is).
  if (!wide && !faults.overlaps && !faults.inFront && !faults.inCorner && !faults.inSolid) return { params: p, notes: [] };
  const free = freeOf(middleSpans);
  // No room for them all within the overlap rule: with `squeeze`, the least overlap past it that lets them all in
  // (to a quarter of a per cent of the narrower drawing), every pair held to that alike (KI-774).
  const squeezedIn = (room: readonly [number, number][]): { xs: number[]; overlap: number } | null => {
    if (!bestLayout(xs, reach, room, weights, edge, on, MOST_OVERLAP)) return null;
    let lo = MAX_OVERLAP;
    let hi = MOST_OVERLAP;
    while (hi - lo > 0.0025) {
      const mid = (lo + hi) / 2;
      if (bestLayout(xs, reach, room, weights, edge, on, mid)) hi = mid;
      else lo = mid;
    }
    return { xs: bestLayout(xs, reach, room, weights, edge, on, hi)!, overlap: hi };
  };
  let overlap = MAX_OVERLAP;
  let placed = wide ?? bestLayout(xs, reach, free, weights, edge, on);
  if (!placed && squeeze) {
    const fit = squeezedIn(free);
    if (fit) [placed, overlap] = [fit.xs, fit.overlap];
  }
  // Still no room, and two of them standing in each other: with `inFront`, in front of the large objects' very
  // middles, then of all of them, within the overlap rule or squeezed as above, rather than left in each other (KI-892).
  let fronted: number | null = null;
  if (!placed && squeeze && inFront && faults.overlaps) {
    for (const share of IN_FRONT_SHARES) {
      const room = freeOf(obstaclesOf(p, aspect, large, painted, share));
      const plain = bestLayout(xs, reach, room, weights, edge, on);
      const fit = plain ? { xs: plain, overlap: MAX_OVERLAP } : squeezedIn(room);
      if (!fit) continue;
      [placed, overlap, fronted] = [fit.xs, fit.overlap, share];
      break;
    }
  }
  if (!placed) {
    const what = [faults.overlaps ? `${faults.overlaps} overlapping pair(s)` : null, faults.inFront ? `${faults.inFront} in front of a large object` : null, faults.inCorner ? `${faults.inCorner} in the narrator's corner` : null, faults.inSolid ? `${faults.inSolid} in the set's solid things` : null].filter(Boolean).join(', ');
    return { params: p, notes: [`people not spaced again: no room for them all beside each other (${what})`] };
  }
  const moved = new Map(order.map((a, i) => [a.id, round3(placed[i]!)]));
  const centre = order.length > 1 ? [...moved.values()].reduce((n, x) => n + x, 0) / order.length : 0.5;
  const actors = p.actors.map((a) => {
    const x = moved.get(a.id)!;
    // Someone held at the cut keeps the way they face: they were put with their head where it was, facing that way.
    if (hold.has(a.id)) return { ...a, x };
    const { flip: _flip, ...rest } = a;
    return x > centre + 0.01 ? { ...rest, x, flip: true } : { ...rest, x };
  });
  const inWhat = [...new Set(clearOf.filter((k) => order.some((a, i) => standsIn(a.x, reach[i]!, k))).map((k) => k.label?.trim() || 'a solid thing in the set'))];
  const said = [faults.overlaps ? 'spread by their drawings’ real widths' : null, fronted === null && (faults.inFront || (wide && faults.atEnds)) ? 'moved beside the vehicle or large object, not in front of it' : null, faults.inCorner ? 'kept clear of the narrator’s corner' : null, faults.inSolid ? `moved out of ${inWhat.join(', ')} (KI-709)` : null].filter(Boolean).join(' and ');
  const kept = order.filter((a) => hold.has(a.id)).length;
  const squeezed = overlap > MAX_OVERLAP ? [`no room for them all within the overlap rule: squeezed evenly, two overlapping by up to ${Math.round(overlap * 100)}% of the narrower drawing, not ${Math.round(MAX_OVERLAP * 100)}% (KI-774)`] : [];
  const front = fronted === null ? [] : [`no room for them all beside the vehicles or large objects, even squeezed: standing in front of ${fronted > 0 ? 'them, clear of their very middles,' : 'them'} rather than in each other (KI-892)`];
  return { params: { ...p, actors }, notes: [`people ${said}${kept ? ` (the ${kept} already standing here at the cut kept their spot where the room allowed)` : ''}`, ...squeezed, ...front] };
}

/** A move of a head by less than this share of the frame's width is no move (a pose's sideways move is kept to 3 places). */
const HEAD_STILL = 1e-4;

/** Where a person's drawing is across the frame at a time, in a pose: its edges, middle and width (shares of the frame's width). */
function drawnAt(a: StageActor, pose: StagePose, ms: number, aspect: SpriteAspect): { l: number; r: number; c: number; w: number } {
  const shape = aspect(pose.sprite);
  const w = shape ? (a.height * shape * (pose.scale ?? 1)) / FRAME_ASPECT : 2 * actorHalfWidth({ height: a.height, poses: [] });
  const c = a.x + poseShift({ height: a.height, flip: facingAt(a, ms) }, pose);
  return { l: c - w / 2, r: c + w / 2, c, w };
}

/** On stage at a time (walking on or off included, at the spot they stand on). */
const onAt = (a: StageActor, ms: number) => a.enter.atMs <= ms && (!a.exit || ms <= a.exit.atMs);

/**
 * Turns kept clear of the people beside them (KI-768). Everyone faces the action once they stand where they finally do
 * (places.ts's faceTheAction, after the spacing), and a turn keeps the head where it was (KI-735): the mirrored drawing
 * swings sideways under it, which the spacing did not measure. Render 4's officer in a wide shrug, turning to the
 * newspaper reader beside him, reached 1.2% of the frame further into him than the overlap rule allows.
 *
 * So each turn pivots somewhere between the head (kept where it was) and the drawing's middle (a plain flip): where the
 * drawing, from the turn to the next, stays within the overlap rule beside everyone on with it at the same time (each
 * drawing as drawn then: pose, size, sideways move and facing), as near the head as that allows; where nowhere does
 * (no room for them all), wherever it reaches least past the rule. So a turn is never worse beside anyone than either,
 * and one with room beside it keeps the head where it was, as before. The poses after the turn keep the head where it
 * now is, and a later turn starts from there. Two passes, so that two people turning near each other each see the
 * other as turned. Nothing else changes.
 *
 * Beside the room the spacing keeps for the poses each of the others takes in the place's later shots (`later`, about
 * their head as drawn: `headAt`, KI-819), too: a turn that swung a drawing into it left the two standing closer than the
 * next shot of the place allows, whose spacing moved both at its cut (1.8% of the frame, after a cutaway, in 600
 * random stories).
 */
export function turnsKeptClear(p: RenderStageParams, aspect: SpriteAspect, later?: LaterPoses, headAt?: HeadPlace): { params: RenderStageParams; notes: string[] } {
  if (p.actors.length < 2 || !p.actors.some((a) => a.turns?.length)) return { params: p, notes: [] };
  const at = (a: StageActor, ms: number) => drawnAt(a, a.poses[poseIndexAt(a.poses, ms)]!, ms, aspect);
  const ahead = new Map(p.actors.flatMap((b) => (later?.get(b.id)?.length ? [[b.id, laterReach(b, spacedHalf(aspect), later.get(b.id)!, true, headAt)] as const] : [])));
  // One person's turns pivoted, beside the others as they now are; whether any head moved.
  const pivoted = (base: StageActor, others: readonly StageActor[]): { actor: StageActor; moved: boolean } => {
    const turns = base.turns ?? [];
    let poses = [...base.poses];
    // How far the head is from where the turns would keep it (a share of the frame's width; to the right: more).
    let head = 0;
    let moved = false;
    turns.forEach((t, k) => {
      const until = turns[k + 1] ?? Number.POSITIVE_INFINITY;
      // A turn starts a pose (faceTheAction puts one there); one showing across it cannot be pivoted.
      const first = poses.find((q) => q.atMs === t);
      if (!first) {
        head = 0;
        return;
      }
      const self = { ...base, poses };
      const span = poses.filter((q) => q.atMs >= t && q.atMs < until);
      // From the head kept (`head`) to the drawing's middle kept where it was just before the turn.
      const flat = at(self, t - 1).c - drawnAt(self, first, t, aspect).c;
      const lo = Math.min(head, flat);
      const hi = Math.max(head, flat);
      // The moves that keep it within the rule: at each change of pose, facing or who is on, beside each person on then.
      const times = new Set<number>(span.map((q) => q.atMs));
      for (const b of others) for (const u of [...b.poses.map((q) => q.atMs), ...(b.turns ?? []), b.enter.atMs]) if (u > t && u < until) times.add(u);
      let least = Number.NEGATIVE_INFINITY;
      let most = Number.POSITIVE_INFINITY;
      for (const ms of times) {
        if (!onAt(base, ms)) continue;
        const mine = at(self, ms);
        for (const b of others) {
          if (!onAt(b, ms) || Math.abs(b.x - base.x) < 1e-9) continue;
          const them = at(b, ms);
          const give = MAX_OVERLAP * Math.min(mine.w, them.w);
          const far = ahead.get(b.id);
          if (b.x < base.x) least = Math.max(least, Math.max(them.r, far ? b.x + far.r : them.r) - give - mine.l);
          else most = Math.min(most, Math.min(them.l, far ? b.x - far.l : them.l) + give - mine.r);
        }
      }
      // Within the rule as near the head as can be; or, with no room, the least past it either way.
      const want = least <= most ? Math.min(most, Math.max(least, head)) : (least + most) / 2;
      const pivot = Math.min(hi, Math.max(lo, want));
      head = Math.abs(pivot) < HEAD_STILL ? 0 : pivot;
      if (!head) return;
      moved = true;
      poses = poses.map((q) => {
        if (q.atMs < t || q.atMs >= until) return q;
        const dx = Math.round(Math.min(0.5, Math.max(-0.5, (q.dx ?? 0) + ((facingAt(base, q.atMs) ? -1 : 1) * head * FRAME_ASPECT) / base.height)) * 1000) / 1000;
        if (dx) return { ...q, dx };
        const { dx: _gone, ...kept } = q;
        return kept;
      });
    });
    return { actor: moved ? { ...base, poses } : base, moved };
  };
  const now = [...p.actors];
  const moved = new Set<string>();
  for (let pass = 0; pass < 2; pass++) {
    p.actors.forEach((base, i) => {
      if (!base.turns?.length) return;
      const r = pivoted(base, now.filter((_, j) => j !== i));
      now[i] = r.actor;
      if (r.moved) moved.add(base.id);
      else moved.delete(base.id);
    });
  }
  if (!moved.size) return { params: p, notes: [] };
  return { params: { ...p, actors: now }, notes: [`${moved.size} person(s) turning round moved their head a little, not to reach into the person beside them (KI-768)`] };
}

/**
 * The people's new centres (in the order given), or null where they do not fit: each run of neighbours in one free
 * stretch, packed by real width about where they stood; of every order-keeping way to share them out among the
 * stretches, the one that moves them least, each move counted by its person's weight (a person held at the cut
 * weighs more than 1, anyone else 1). With people held, a newcomer may also stand on the other side of one of them
 * (the held keep their order among themselves and the newcomers theirs): two robbers coming on beside a phone analyst
 * who stood in the middle of the room go one each side of him, where both to his right would have pushed him across
 * the room. The order as given wins a tie.
 */
function bestLayout(xs: readonly number[], reach: readonly Reach[], free: readonly [number, number][], weight: readonly number[], edge: LeftEdge, together: Together, overlap = MAX_OVERLAP): number[] | null {
  const n = xs.length;
  let best: { xs: number[]; cost: number } | null = null;
  for (const order of mergedOrders(weight.map((w) => w > 1))) {
    const ox = order.map((i) => xs[i]!);
    const oh = order.map((i) => reach[i]!);
    const ow = order.map((i) => weight[i]!);
    const oe = { at: edge.at, l: order.map((i) => edge.l[i]!) };
    const on = (i: number, j: number) => together(order[i]!, order[j]!);
    // Every non-decreasing assignment of people to stretches (n ≤ 4 and a few stretches: a handful of ways).
    const assign = (i: number, from: number, picks: number[]) => {
      if (i === n) {
        const out = layoutIn(ox, oh, free, picks, ow, oe, on, overlap);
        if (!out) return;
        const cost = out.reduce((c, x, k) => c + ow[k]! * Math.abs(x - ox[k]!), 0);
        if (best && cost >= best.cost - 1e-9) return;
        const back = new Array<number>(n);
        order.forEach((i, k) => (back[i] = out[k]!));
        best = { xs: back, cost };
        return;
      }
      for (let s = from; s < free.length; s++) assign(i + 1, s, [...picks, s]);
    };
    assign(0, 0, []);
  }
  return (best as { xs: number[] } | null)?.xs ?? null;
}

/**
 * The left-to-right orders the layout tries (indices into the people as given): the given order first, then, where
 * some are held and some are not, every other interleaving of the held (in their order) with the rest (in theirs).
 */
function mergedOrders(held: readonly boolean[]): number[][] {
  const given = held.map((_, i) => i);
  const kept = given.filter((i) => held[i]);
  const rest = given.filter((i) => !held[i]);
  if (!kept.length || !rest.length) return [given];
  const out: number[][] = [given];
  const walk = (a: number, b: number, acc: number[]) => {
    if (a === kept.length && b === rest.length) {
      if (acc.some((v, k) => v !== given[k])) out.push(acc);
      return;
    }
    if (a < kept.length) walk(a + 1, b, [...acc, kept[a]!]);
    if (b < rest.length) walk(a, b + 1, [...acc, rest[b]!]);
  };
  walk(0, 0, []);
  return out;
}

/** The air left between two neighbours where the floor allows it (a share of the frame's width). */
export const AIR = 0.015;

/** Where the free floor starts on the left (the frame's edge, or the narrator's corner's), and each person's reach to their left there. */
interface LeftEdge {
  at: number;
  l: readonly number[];
}

/** Whether two people (indices into those being laid out) are ever on stage together (KI-771). */
type Together = (i: number, j: number) => boolean;

function layoutIn(xs: readonly number[], reach: readonly Reach[], free: readonly [number, number][], picks: readonly number[], weight: readonly number[], edge: LeftEdge, together: Together, overlap = MAX_OVERLAP): number[] | null {
  const out = new Array<number>(xs.length);
  for (let s = 0; s < free.length; s++) {
    const idx = picks.flatMap((p, i) => (p === s ? [i] : []));
    if (!idx.length) continue;
    const [l, r] = free[s]!;
    // At an end that is a large object's middle a person may lean half of BODY_IN_FRONT of their width into it; at
    // the frame's edge, none.
    const lean = (i: number, atEdge: boolean) => (atEdge ? 0 : BODY_IN_FRONT * halfOf(reach[i]!));
    // At the narrator's corner, a person's whole reach stays out of it.
    const loOf = (i: number) => (Math.abs(l - edge.at) < 1e-9 && edge.at > EDGE ? l + edge.l[i]! : l + reach[i]!.l - lean(i, l <= EDGE + 1e-9));
    const hiOf = (i: number) => r - reach[i]!.r + lean(i, r >= 1 - EDGE - 1e-9);
    const lo = loOf(idx[0]!);
    const hi = hiOf(idx[idx.length - 1]!);
    // Neighbours side by side with a little air where the stretch allows it, else as close as the overlap rule allows.
    // Two people held at the cut stand no further apart than they do where they do not overlap (KI-764), and where
    // they do, only as far apart as the overlap rule asks and that little air (a turn the staging adds later moves a
    // drawing to keep its head in place): the air is for the people being placed, and adding all of it moved a person
    // who stood still across the cut (KI-767: render 4's pilot in the dock, 3% of the frame, for a judge's gavel a few
    // shots on).
    const gapOf = (j: number, i: number, tight: boolean) => {
      const least = apart(reach[j]!, reach[i]!, overlap);
      const gap = tight ? least : reach[j]!.r + reach[i]!.l + AIR;
      if (weight[j]! <= 1 || weight[i]! <= 1) return gap;
      const stand = xs[i]! - xs[j]!;
      return stand >= least ? Math.min(gap, stand) : Math.min(gap, least + AIR);
    };
    const held = (i: number) => weight[i]! > 1;
    const want = idx.map((i) => xs[i]!);
    const weights = idx.map((i) => weight[i]!);
    // Laid out with the air where the stretch allows (`tight` says which pairs go without it): with everyone on stage
    // together at some time, each by the gap to the one before; else (KI-771) each pair on together by its gap, in
    // the order given, and each person within the stretch by their own reach (one may stand where another stood).
    const allOn = idx.every((i, a) => idx.every((j, b) => b <= a || together(i, j)));
    const solve = (tight: (j: number, i: number) => boolean): number[] | null => {
      if (allOn) return nearest(want, idx.slice(1).map((i, k) => gapOf(idx[k]!, i, tight(idx[k]!, i))), lo, hi, weights);
      const pairs: Apart[] = [];
      idx.forEach((j, a) => idx.forEach((i, b) => {
        if (b > a && together(j, i)) pairs.push({ i: a, j: b, gap: gapOf(j, i, tight(j, i)) });
      }));
      return nearestApart(want, weights, idx.map(loOf), idx.map(hiOf), pairs);
    };
    let placed = solve(() => false) ?? solve(() => true);
    if (!placed) return null;
    // A newcomer's air beside someone held at the cut is given up where it would move them (KI-767): render 4's officer
    // stepped 3% of the frame aside at a cut for a second helicopter crewman coming on between him and the first.
    const heldMoved = (at: readonly number[]) => at.reduce((n, x, k) => n + (held(idx[k]!) ? Math.abs(x - want[k]!) : 0), 0);
    if (heldMoved(placed) > 1e-6) {
      const near = solve((j, i) => held(j) !== held(i));
      if (near && heldMoved(near) < heldMoved(placed) - 1e-6) placed = near;
    }
    idx.forEach((i, k) => (out[i] = placed![k]!));
  }
  return out;
}

/**
 * Positions as near the wanted ones as can be (least squares, each position's miss counted by its weight: 1 when
 * none is given), each at least its gap after the one before, all within [lo, hi]; null where the gaps do not fit.
 * With y = x − (the gaps before it), the gaps become "y never decreases": weighted pool-adjacent-violators gives the
 * nearest such y, and clipping it to the room keeps it the nearest.
 */
export function nearest(want: readonly number[], gap: readonly number[], lo: number, hi: number, weight?: readonly number[]): number[] | null {
  const before = [0];
  for (const g of gap) before.push(before[before.length - 1]! + g);
  const span = before[before.length - 1]!;
  if (span > hi - lo + 1e-9) return null;
  // Each block: its members' weighted sum, their weight and how many they are; its value is the weighted mean.
  const blocks: { sum: number; w: number; n: number }[] = [];
  for (const [k, x] of want.entries()) {
    const w = weight?.[k] ?? 1;
    blocks.push({ sum: w * (x - before[k]!), w, n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2]!.sum / blocks[blocks.length - 2]!.w > blocks[blocks.length - 1]!.sum / blocks[blocks.length - 1]!.w) {
      const last = blocks.pop()!;
      const prev = blocks[blocks.length - 1]!;
      prev.sum += last.sum;
      prev.w += last.w;
      prev.n += last.n;
    }
  }
  const y = blocks.flatMap((b) => Array<number>(b.n).fill(b.sum / b.w));
  return y.map((v, k) => Math.min(hi - span, Math.max(lo, v)) + before[k]!);
}

/** Two people (indices into those being laid out, left before right) kept at least `gap` apart, centre to centre. */
export interface Apart {
  i: number;
  j: number;
  gap: number;
}

/**
 * Positions as near the wanted ones as can be (least squares, each miss counted by its weight), in the order given,
 * each within its own [lo, hi], and each pair in `pairs` at least its gap apart; null where they do not fit (KI-771).
 * Where some people are never on stage together their gaps no longer make one chain (`nearest`): two robbers who
 * leave before a member of staff comes in are kept apart from each other and from the staff member who stays, not from
 * the one who comes in, who may stand where a robber stood. Found by a small active-set search (Nocedal and Wright,
 * 16.3: a handful of steps for the four people a shot has at most), from the leftmost layout that keeps every gap.
 */
export function nearestApart(want: readonly number[], weight: readonly number[], lo: readonly number[], hi: readonly number[], pairs: readonly Apart[]): number[] | null {
  const n = want.length;
  // Each condition as a row: a · x ≥ b. The order (a pair side by side given its gap where it has one), the other
  // pairs, then each person's own room.
  const rows: { a: number[]; b: number }[] = [];
  const row = (terms: [number, number][], b: number) => {
    const a = new Array<number>(n).fill(0);
    for (const [k, c] of terms) a[k] = c;
    rows.push({ a, b });
  };
  const next = new Array<number>(Math.max(0, n - 1)).fill(0);
  for (const q of pairs) if (q.j === q.i + 1) next[q.i] = Math.max(next[q.i]!, q.gap);
  next.forEach((g, k) => row([[k, -1], [k + 1, 1]], g));
  for (const q of pairs) if (q.j > q.i + 1) row([[q.i, -1], [q.j, 1]], q.gap);
  for (let k = 0; k < n; k++) {
    row([[k, 1]], lo[k]!);
    row([[k, -1]], -hi[k]!);
  }
  // The leftmost layout that keeps every gap: where it leaves someone past their room, nothing fits.
  const x = new Array<number>(n);
  for (let k = 0; k < n; k++) {
    let at = Math.max(lo[k]!, k ? x[k - 1]! + next[k - 1]! : Number.NEGATIVE_INFINITY);
    for (const q of pairs) if (q.j === k) at = Math.max(at, x[q.i]! + q.gap);
    if (at > hi[k]! + 1e-9) return null;
    x[k] = at;
  }
  const dot = (a: readonly number[], v: readonly number[]) => a.reduce((t, c, k) => t + c * v[k]!, 0);
  // The conditions held as equalities (the working set): independent of each other, as each joins only when the step
  // it blocks moves along all the others.
  const work: number[] = [];
  for (let step = 0; step < 100; step++) {
    const grad = x.map((v, k) => weight[k]! * (v - want[k]!));
    // The best move keeping the working set: p = W⁻¹(Aᵀμ − grad), with (A W⁻¹ Aᵀ) μ = A W⁻¹ grad.
    const m = work.map((r) => work.map((t) => rows[r]!.a.reduce((sum, c, k) => sum + (c * rows[t]!.a[k]!) / weight[k]!, 0)));
    const mu = solveLinear(m, work.map((r) => rows[r]!.a.reduce((sum, c, k) => sum + (c * grad[k]!) / weight[k]!, 0)));
    if (!mu) break;
    const p = x.map((_, k) => (work.reduce((sum, r, t) => sum + rows[r]!.a[k]! * mu[t]!, 0) - grad[k]!) / weight[k]!);
    if (p.every((v) => Math.abs(v) < 1e-12)) {
      // Nowhere better along the working set: done unless one of them pulls the wrong way, which is let go.
      let worst = -1;
      mu.forEach((v, t) => {
        if (v < -1e-12 && (worst < 0 || v < mu[worst]!)) worst = t;
      });
      if (worst < 0) break;
      work.splice(worst, 1);
      continue;
    }
    // As far along the move as no other condition stops it; the one that stops it joins the working set.
    let len = 1;
    let stop = -1;
    rows.forEach((rw, r) => {
      if (work.includes(r)) return;
      const ap = dot(rw.a, p);
      if (ap >= -1e-15) return;
      const t = Math.max(0, (rw.b - dot(rw.a, x)) / ap);
      if (t < len) {
        len = t;
        stop = r;
      }
    });
    for (let k = 0; k < n; k++) x[k] = x[k]! + len * p[k]!;
    if (stop >= 0) work.push(stop);
  }
  return x;
}

/** The solution of a small square system (Gaussian elimination with partial pivoting); null where it is singular. */
function solveLinear(m: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const n = b.length;
  const a = m.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
    if (Math.abs(a[piv]![c]!) < 1e-14) return null;
    [a[c], a[piv]] = [a[piv]!, a[c]!];
    for (let r = c + 1; r < n; r++) {
      const f = a[r]![c]! / a[c]![c]!;
      for (let k = c; k <= n; k++) a[r]![k] = a[r]![k]! - f * a[c]![k]!;
    }
  }
  const out = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = a[r]![n]!;
    for (let k = r + 1; k < n; k++) v -= a[r]![k]! * out[k]!;
    out[r] = v / a[r]![r]!;
  }
  return out;
}
