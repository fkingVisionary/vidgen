import { RENDER_LIMITS, type RenderStageParams, type StageActor, type StagePose, type StageProp, type StagePropKey } from '@docengine/core';
import { actorXAt, poseIndexAt } from '@docengine/render';
import type { SpriteAspect } from './motion.ts';
import { ARRIVE_MS } from './places.ts';
import { SEEN_SCALE, heldBetween, inSet } from './prop-cuts.ts';
import { FRAME_ASPECT } from './rules.ts';
import { WALK_MIN_MS, WALK_PACE, standingPose } from './walking.ts';

// ── Within reach (TAKE-1, KI-861) ────────────────────────────────────────────────────────────────────────────────────
//
// An object someone takes up goes from where it is to nothing as they are first drawn holding one like it (KI-809:
// it is in their hands), and one someone sets down comes on where it is put as they stop holding it (KI-813). Nothing
// checked that it was within their reach: story 1's masked man took up the sack of cash the last shot left on the
// table 2.2 of his own heights away (SH066), the sack vanishing from the table as his drawing changed to one shoving
// cash into a sack. A take or a set-down is measured from the person's middle to the object's near edge, in their own
// heights, and up and down against the span their arms reach; one out of reach is walked to where there is time and a
// walking drawing of theirs, else the object stays where it is and they have their own (a sack of cash, a phone, a
// tray: there are more than one). REACH counts what is left (continuity.ts).

/**
 * No one takes up or sets down a thing further than this many of their own heights from its near edge: a person's arms
 * span about their height, so a hand reaches about half of it from their middle, and a lean or a crouch a little more.
 */
export const TAKE_REACH = 0.6;
/** Nor one wholly above this many of their heights over their feet (arms raised)... */
export const REACH_UP = 1.2;
/** ...nor wholly below this many of their heights under their feet (stooping to a step below them). */
export const REACH_DOWN = 0.2;
/** A walk over to take a thing up goes at this pace (their heights a second) where the time allows; else up to WALK_PACE. */
export const TAKE_WALK_PACE = 1.5;
/** Where a walk over to take a thing up ends: this many of their heights from its near edge, the first that is kept. */
export const TAKE_STAND = [0.25, 0.15, 0.35, 0.45] as const;

/** Someone taking up a thing, or setting one down, in a shot. */
export interface HandsOn {
  /** The prop's place in the shot's props. */
  prop: number;
  /** Its key where it is last seen (taken up) or first seen (set down). */
  key: number;
  /** The person's id. */
  who: string;
  /** When: the frame it goes to nothing (taken up) or comes on (set down). */
  atMs: number;
  way: 'take' | 'set';
  /** Across: their heights from their middle to its near edge. */
  across: number;
  /** Up or down: their heights it is beyond the span their arms reach (0: within it). */
  upDown: number;
  /**
   * Out of their reach: beyond it (beyondReach), and not one of copies they take up or set down together side by side
   * that reach on from one within it (the second of two boxes set down side by side is a box further on).
   */
  out: boolean;
}

/** Whether a thing so far from someone is beyond their reach. */
export const beyondReach = (r: Pick<HandsOn, 'across' | 'upDown'>): boolean => r.across > TAKE_REACH || r.upDown > 0;

const seen = (k: StagePropKey) => (k.scale ?? 1) >= SEEN_SCALE;
const frameMs = 1000 / RENDER_LIMITS.fps;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** How far a thing where `at` has it is from someone at a moment: across, and up or down beyond their arms' span. */
export function reachOf(a: Pick<StageActor, 'x' | 'y' | 'height' | 'walk'>, ms: number, prop: Pick<StageProp, 'height' | 'sprite'>, at: Pick<StagePropKey, 'x' | 'y' | 'scale'>, aspect?: SpriteAspect): Pick<HandsOn, 'across' | 'upDown'> {
  const tall = prop.height * (at.scale ?? 1);
  const wide = aspect ? (tall * (aspect(prop.sprite) ?? 0)) / FRAME_ASPECT : 0;
  const across = (Math.max(0, Math.abs(actorXAt(a, ms) - at.x) - wide / 2) * FRAME_ASPECT) / a.height;
  // A prop's place is its middle (stage.tsx), a person's their feet.
  const over = a.y - REACH_UP * a.height - (at.y + tall / 2);
  const under = at.y - tall / 2 - (a.y + REACH_DOWN * a.height);
  return { across: round4(across), upDown: round4(Math.max(0, over, under) / a.height) };
}

/** Whether someone is drawn holding one like the thing over [from, to): heldBetween for them alone. */
const holds = (a: StageActor, sprite: string, from: number, to: number, large?: (sprite: string) => boolean) => heldBetween({ actors: [a] }, sprite, from, to, large);

/**
 * Everyone taking up a thing, or setting one down, in a shot (KI-861): a prop of the stage (not riding on a shape, not
 * a piece of the set, not a large object, which no one holds) going from a size a viewer sees to none within two
 * frames while someone is drawn holding one like it from then (taken up: the nearest of those not holding one just
 * before, else of all), or coming on so (its first key later than the first frame, or from none) while someone drawn
 * holding one until then is not from then (set down: the nearest such, else of all holding one until then). Each with
 * how far it is from them then.
 */
export function handsOn(p: Pick<RenderStageParams, 'actors' | 'props'>, sceneMs: number, o: { large?: ((sprite: string) => boolean) | undefined; aspect?: SpriteAspect | undefined } = {}): HandsOn[] {
  const out: HandsOn[] = [];
  p.props.forEach((prop, n) => {
    if (prop.attachTo !== undefined || prop.piece || o.large?.(prop.sprite)) return;
    const nearest = (who: readonly StageActor[], ms: number, at: StagePropKey) =>
      who.map((a) => ({ a, r: reachOf(a, ms, prop, at, o.aspect) })).sort((u, v) => u.r.across + u.r.upDown - (v.r.across + v.r.upDown))[0];
    const keys = prop.keys;
    const ons: { key: number; ms: number }[] = [];
    if (keys[0]!.atMs > 0 && seen(keys[0]!)) ons.push({ key: 0, ms: keys[0]!.atMs });
    for (let k = 1; k < keys.length; k++) {
      const [u, v] = [keys[k - 1]!, keys[k]!];
      if (v.atMs >= sceneMs || v.atMs - u.atMs > 2 * frameMs) continue;
      if (seen(u) && !seen(v) && inSet(u.x, u.y)) {
        const holding = p.actors.filter((a) => holds(a, prop.sprite, v.atMs, v.atMs + 1, o.large));
        const fresh = holding.filter((a) => !holds(a, prop.sprite, v.atMs - 1, v.atMs, o.large));
        const by = nearest(fresh.length ? fresh : holding, v.atMs, u);
        if (by) out.push({ prop: n, key: k - 1, who: by.a.id, atMs: v.atMs, way: 'take', ...by.r, out: beyondReach(by.r) });
      }
      if (!seen(u) && seen(v)) ons.push({ key: k, ms: v.atMs });
    }
    for (const on of ons) {
      const at = keys[on.key]!;
      if (on.ms >= sceneMs || !inSet(at.x, at.y)) continue;
      const holding = p.actors.filter((a) => holds(a, prop.sprite, on.ms - 1, on.ms, o.large));
      const done = holding.filter((a) => !holds(a, prop.sprite, on.ms, on.ms + 1, o.large));
      const by = nearest(done.length ? done : holding, on.ms, at);
      if (by) out.push({ prop: n, key: on.key, who: by.a.id, atMs: on.ms, way: 'set', ...by.r, out: beyondReach(by.r) });
    }
  });
  // Copies one person takes up or sets down at once, the nearest first: each further one within reach of the one before
  // (by how much further off it is) is within reach where that one is.
  out.sort((u, v) => u.across + u.upDown - (v.across + v.upDown));
  const groups = new Map<string, HandsOn[]>();
  for (const h of out) {
    const key = `${h.who}|${h.way}|${h.atMs}|${p.props[h.prop]!.sprite}`;
    groups.set(key, [...(groups.get(key) ?? []), h]);
  }
  for (const g of groups.values()) for (let k = 1; k < g.length; k++) if (!g[k - 1]!.out && g[k]!.upDown === 0 && g[k]!.across - g[k - 1]!.across <= TAKE_REACH) g[k]!.out = false;
  return out;
}

const nameOf = (sprite: string) => /([^/]+)\.png$/.exec(sprite)?.[1] ?? sprite;
const fmt = (h: Pick<HandsOn, 'across' | 'upDown'>) => `${h.across.toFixed(2)} of their heights off${h.upDown > 0 ? `, ${h.upDown.toFixed(2)} beyond their arms up or down` : ''}`;

/** What walking someone over to a thing before they take it up needs of the shot (build.ts gives what KI-844's walks use). */
export interface TakeWalk {
  /** A walking drawing of theirs holding what a standing one holds (walking.ts walkFor); null: none. */
  walking: (sprite: string) => string | null;
  /** The shot as good with the walk as without (no one more overlapping, in the narrator's corner and so on, all on the floor). */
  ok: (before: RenderStageParams, after: RenderStageParams) => boolean;
  /** Those the walker passes on the way. */
  passes: (a: StageActor, all: readonly StageActor[]) => readonly StageActor[];
  poseScale?: ((sprite: string) => number | undefined) | undefined;
}

/**
 * Someone taking up a thing out of reach walks over to it first (KI-861), where they stand still from coming on (or
 * the cut) in a standing drawing until they take it up, with no walk of their own, and there is time: from where they
 * stand to TAKE_STAND of their heights from its near edge on their side (the first spot kept), at TAKE_WALK_PACE (up to
 * WALK_PACE, no quicker than WALK_MIN_MS), arriving as they take it up, in a walking drawing of theirs holding what the
 * standing one holds (`o.walking`). Kept where it passes no one and the shot is as good with it (`o.ok`), and within
 * RENDER_LIMITS' poses. Out of reach up or down, no walk helps (it changes how far across only). Each spot is short of
 * TAKE_REACH, so one kept is within reach, and the walking pose takes the standing one's place in order.
 */
export function walksToTake(p: RenderStageParams, sceneMs: number, o: TakeWalk & { large?: ((sprite: string) => boolean) | undefined; aspect?: SpriteAspect | undefined }): { params: RenderStageParams; notes: string[] } {
  let q = p;
  const walked: string[] = [];
  for (const h of handsOn(p, sceneMs, o)) {
    if (h.way !== 'take') continue;
    const a = q.actors.find((y) => y.id === h.who);
    const prop = q.props[h.prop]!;
    const at = prop.keys[h.key]!;
    if (!a || a.walk) continue;
    const now = reachOf(a, h.atMs, prop, at, o.aspect);
    if (!h.out || !beyondReach(now) || now.upDown > 0) continue;
    const on = a.enter.from === 'here' ? 0 : a.enter.from === 'none' ? a.enter.atMs : a.enter.atMs + ARRIVE_MS;
    const poses = [...a.poses].sort((u, v) => u.atMs - v.atMs);
    const i = poseIndexAt(poses, h.atMs - 1);
    const showing = poses[i]!;
    if (!standingPose(showing.sprite, o.poseScale)) continue;
    const from = Math.max(on, i === 0 ? 0 : showing.atMs);
    const walk = o.walking(showing.sprite);
    if (!walk || poses.length + 1 > RENDER_LIMITS.stage.maxPoses) continue;
    const tall = prop.height * (at.scale ?? 1);
    const wide = o.aspect ? (tall * (o.aspect(prop.sprite) ?? 0)) / FRAME_ASPECT : 0;
    const side = Math.sign(at.x - a.x) || 1;
    for (const d of TAKE_STAND) {
      const x = Math.round((at.x - side * (wide / 2 + (d * a.height) / FRAME_ASPECT)) * 1000) / 1000;
      const heights = (Math.abs(x - a.x) * FRAME_ASPECT) / a.height;
      let ms = Math.round(Math.max(WALK_MIN_MS, (heights / TAKE_WALK_PACE) * 1000));
      if (h.atMs - ms < from) ms = Math.round(Math.max(WALK_MIN_MS, (heights / WALK_PACE) * 1000));
      if (h.atMs - ms < from) continue;
      const start = h.atMs - ms;
      const stepped: StagePose[] = poses.flatMap((y, k) => (k === i && y.atMs >= start ? [{ ...y, sprite: walk }] : k === i ? [y, { atMs: start, sprite: walk }] : [y]));
      const walker: StageActor = { ...a, x, walk: { atMs: start, ms, from: a.x }, poses: stepped };
      const next = { ...q, actors: q.actors.map((y) => (y.id === a.id ? walker : y)) };
      if (o.passes(walker, next.actors).length || !o.ok(q, next)) continue;
      q = next;
      walked.push(`${a.id} to the ${nameOf(prop.sprite)} (${now.across.toFixed(2)} of their heights off) over ${ms} ms`);
      break;
    }
  }
  if (!walked.length) return { params: p, notes: [] };
  return { params: q, notes: [`${walked.length} walk(s) over to a thing before taking it up rather than take it out of reach: ${walked.join(', ')} (KI-861)`] };
}

/**
 * A thing someone takes up out of reach stays where it is (KI-861): they have their own (they are drawn holding one
 * like it), and the one where it was is not theirs to take. Its keys from going to nothing until it is seen again are
 * dropped, where it is seen again where it was (taken up and set down there, KI-809) or never; one set down elsewhere
 * later is left as it is (REACH counts it). A set-down out of reach is counted, not moved: where a thing comes on is
 * the shot's staging.
 */
export function leftOutOfReach(p: RenderStageParams, sceneMs: number, o: { large?: ((sprite: string) => boolean) | undefined; aspect?: SpriteAspect | undefined } = {}): { params: RenderStageParams; notes: string[] } {
  const far = handsOn(p, sceneMs, o).filter((h) => h.way === 'take' && h.out);
  if (!far.length) return { params: p, notes: [] };
  const props = [...p.props];
  const left: string[] = [];
  for (const h of far) {
    const prop = props[h.prop]!;
    const at = prop.keys[h.key]!;
    const again = prop.keys.findIndex((k, j) => j > h.key && seen(k));
    const back = again < 0 ? undefined : prop.keys[again]!;
    if (back && (back.x !== at.x || back.y !== at.y || (back.rotation ?? 0) !== (at.rotation ?? 0) || (back.scale ?? 1) !== (at.scale ?? 1))) continue;
    const kept = [...prop.keys.slice(0, h.key + 1), ...(again < 0 ? [] : prop.keys.slice(again))];
    // Holding it where it is only (the key before it went, and where it is seen again): one key.
    const still = kept.every((k) => k.x === at.x && k.y === at.y && (k.rotation ?? 0) === (at.rotation ?? 0) && (k.scale ?? 1) === (at.scale ?? 1));
    props[h.prop] = { ...prop, keys: still ? [{ ...kept[0]! }] : kept };
    left.push(`${h.who}'s ${nameOf(prop.sprite)} at ${h.atMs} ms (${fmt(h)})`);
  }
  if (!left.length) return { params: p, notes: [] };
  return { params: { ...p, props }, notes: [`${left.length} thing(s) out of reach stay where they are, the taker having their own: ${left.join(', ')} (KI-861)`] };
}
