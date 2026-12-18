import { RENDER_LIMITS, RenderStageParams, stageIssues, type StageActor, type StageCameraEase, type StageCameraKey, type StageMotion, type StagePop, type StagePose, type StageProp } from '@docengine/core';
import { STAGE_MOTION, actorXAt, cameraAt, facingAt, longestStillMs, poseIndexAt, poseShiftOf } from '@docengine/render';
import { aloftSpans } from './flight.ts';
import type { PlannedScene } from './plan.ts';
import { FRAME_ASPECT, halfWidth, isInsertCard } from './rules.ts';
import { needOfPath, spritePath } from './types.ts';

/**
 * After the cast is ensured: a stage scene keeps only sprites the job has
 * (its simple staging when its own cannot all be had; else what is missing
 * is left out), then R6 — something moves inside the frame at least every
 * maxStaticHoldMs. A scene whose longest still stretch is too long gets
 * camera punch-ins (a quick zoom in or out on a beat) spread through it,
 * or, when the camera has no room for more keys, idle hops of an actor. A
 * calm stage (an illustrated look) gets slow camera moves instead, and never
 * hops: it does not draw them.
 */

/** Every library sprite a stage scene shows. */
export function spritesOf(p: RenderStageParams): string[] {
  return [...new Set([...(p.set.background ? [p.set.background] : []), ...p.actors.flatMap((a) => a.poses.map((x) => x.sprite)), ...p.props.map((x) => x.sprite)])];
}

/**
 * Sprite paths with each pose's character base added: a pose is painted from its character's base drawing, so a
 * character whose base no scene shows (its first pose replaces it from the scene's first frame) is still made for its
 * poses (SW-031, where every shot has its people; other channels look for the paths as they always did).
 */
export function withPoseBases(paths: Iterable<string>): Set<string> {
  const out = new Set(paths);
  for (const path of [...out]) {
    const need = needOfPath(path);
    if (need?.kind === 'pose') out.add(spritePath.base(need.key.split('/')[0]!));
  }
  return out;
}

/** The scene without what it cannot have: the background, poses (a pose falls back to the base), actors and props whose sprites are missing. */
export function withoutMissing(p: RenderStageParams, has: (path: string) => boolean): { params: RenderStageParams; dropped: string[] } {
  const dropped: string[] = [];
  const set = { ...p.set };
  if (set.background && !has(set.background)) {
    dropped.push(`set ${set.background}`);
    delete set.background;
  }
  const actors = p.actors.flatMap((a) => {
    const base = a.poses[0]!;
    if (!has(base.sprite)) {
      dropped.push(`actor ${a.id} (${base.sprite})`);
      return [];
    }
    const poses = a.poses.filter((x, i) => i === 0 || has(x.sprite) || (dropped.push(`pose ${x.sprite}`), false));
    return [{ ...a, poses }];
  });
  const props = p.props.filter((x) => has(x.sprite) || (dropped.push(`prop ${x.id} (${x.sprite})`), false));
  return { params: { ...p, set, actors, props }, dropped };
}

const SNAP_GAP_MS = 450;

/**
 * Camera punch-ins every `step` ms where no camera key is near, toggling the zoom about the camera's pose there (snapped
 * on the beat, or eased slowly into it); looking down as far as the set's carried-down `foot` lets it (KI-783). None in
 * a `busy` stretch (something the shot stages is in the air, KI-802: a cut-in would cut it off, and it moves there
 * itself): the camera is back on its own pose a beat before the stretch, and stays on it until a beat after.
 */
function punchIns(keys: readonly StageCameraKey[], sceneMs: number, step: number, ease: StageCameraEase = 'snap', foot = 0, busy: readonly (readonly [number, number])[] = []): StageCameraKey[] {
  const own = keys.slice().sort((a, b) => a.atMs - b.atMs);
  const out = [...keys];
  const spans = busy.map(([from, to]) => [Math.max(0, from - SNAP_GAP_MS), Math.min(sceneMs, to + SNAP_GAP_MS)] as const).sort((a, b) => a[0] - b[0]);
  // The camera's own pose keyed at a time (where no key is).
  const hold = (t: number) => {
    const atMs = Math.round(t);
    if (out.some((k) => k.atMs === atMs)) return;
    const pose = cameraAt(own, atMs);
    out.push({ atMs, zoom: pose.zoom, x: pose.x, y: pose.y, ease });
  };
  let n = 0;
  let last = -1;
  for (let t = step; t < sceneMs - 100; t += step) {
    // Nor within a beat before one: a cut-in the camera must leave at once is a flicker.
    if (spans.some(([from, to]) => t > from - SNAP_GAP_MS && t < to)) continue;
    if (out.some((k) => Math.abs(k.atMs - t) < SNAP_GAP_MS)) continue;
    // Past a busy stretch since the last cut-in: the camera left its own pose before it and comes back to it after.
    const passed = spans.filter(([from, to]) => to <= t && from > last);
    if (passed.length) {
      if (n > 0) hold(passed[0]![0]);
      hold(passed[passed.length - 1]![1]);
      n = 0;
    }
    const pose = cameraAt(out.slice().sort((a, b) => a.atMs - b.atMs), t);
    const zoom = Math.round((pose.zoom >= 1.5 ? pose.zoom - 0.07 : n % 2 === 0 ? pose.zoom + 0.07 : Math.max(1, pose.zoom - 0.07)) * 1000) / 1000;
    const room = Math.max(0, 0.5 - 0.5 / zoom - 0.001);
    out.push({ atMs: Math.round(t), zoom, x: Math.max(-room, Math.min(room, pose.x)), y: Math.max(-room, Math.min(room + foot, pose.y)), ease });
    last = t;
    n++;
  }
  // A cut-in before a busy stretch that nothing follows: the camera is back on its own pose for it all the same.
  const ahead = spans.find(([from]) => from > last);
  if (n > 0 && ahead) hold(ahead[0]);
  return out.sort((a, b) => a.atMs - b.atMs);
}

export interface MotionFix {
  params: RenderStageParams;
  longestStillMs: number;
  /** Beats were added. */
  fixed: boolean;
}

/**
 * R6: the scene with something moving at least every maxHoldMs (beats added only where needed), as the stage acts (the
 * render style's motion). No cut-in while something the shot stages is in the air (KI-802, flight.ts's aloftSpans).
 */
export function ensureMotion(input: RenderStageParams, sceneMs: number, maxHoldMs: number, motion: StageMotion = 'cartoon', aspect?: SpriteAspect): MotionFix {
  const calm = motion === 'calm';
  let params = input;
  let longest = longestStillMs(params, sceneMs, motion);
  if (longest <= maxHoldMs) return { params, longestStillMs: longest, fixed: false };
  const busy = aloftSpans(input, sceneMs, aspect);
  for (const fraction of [0.75, 0.5, 0.35]) {
    const step = Math.max(500, Math.floor(maxHoldMs * fraction));
    const keys = punchIns(params.camera.keys, sceneMs, step, calm ? 'smooth' : 'snap', params.set.foot ?? 0, busy);
    let next: RenderStageParams = { ...params, camera: { keys } };
    if (keys.length > RENDER_LIMITS.stage.maxKeys && params.actors.length && !calm) {
      // No room for more camera keys: idle hops of the first actor on stage instead.
      const a = params.actors[0]!;
      const hops = new Set(a.hops);
      for (let t = Math.max(step, a.enter.atMs + 700); t < sceneMs - 400; t += step) hops.add(Math.round(t));
      next = { ...params, actors: [{ ...a, hops: [...hops].sort((x, y) => x - y).slice(0, RENDER_LIMITS.stage.maxKeys) }, ...params.actors.slice(1)] };
    } else if (keys.length > RENDER_LIMITS.stage.maxKeys) continue;
    const parsed = RenderStageParams.safeParse(next);
    if (!parsed.success || stageIssues(parsed.data, sceneMs).length) continue;
    params = parsed.data;
    longest = longestStillMs(params, sceneMs, motion);
    if (longest <= maxHoldMs) break;
  }
  return { params, longestStillMs: longest, fixed: params !== input };
}

/**
 * The scene's final params once the job knows which sprites it has: its own;
 * without what is missing when that loses no actor; else its simple staging
 * (when that one's sprites are all there); else its own without what is
 * missing all the same.
 */
export function finalizeStage(scene: PlannedScene, has: (path: string) => boolean): { params: RenderStageParams; source: PlannedScene['source']; notes: string[]; fallbackReasons: string[] } {
  const own = RenderStageParams.parse(scene.params);
  const missing = spritesOf(own).filter((s) => !has(s));
  if (!missing.length) return { params: own, source: scene.source, notes: [], fallbackReasons: scene.fallbackReasons };
  const what = missing.map((m) => needOfPath(m)?.key ?? m).join(', ');
  const stripped = withoutMissing(own, has);
  const lostActor = stripped.params.actors.length < own.actors.length;
  if (lostActor && scene.fallback && spritesOf(scene.fallback.params).every(has)) {
    return { params: scene.fallback.params, source: 'fallback', notes: [], fallbackReasons: [...scene.fallbackReasons, `library items its actors need could not be had (${what})`] };
  }
  return { params: stripped.params, source: scene.source, notes: [`left out (not in the library): ${stripped.dropped.join(', ')}`], fallbackReasons: scene.fallbackReasons };
}

/** The public-dir path the channel's set style anchor is written to (the last resort of a scene without a set). */
export const ANCHOR_SET_PATH = 'cast/anchor/set.png';

/**
 * No bare stage (the grey and tan scenes of the first quality render): every
 * stage scene stands in a set. A scene whose set could not be had, or that has
 * none (a sunburst included: mid-story it read as a blank card), borrows the set of the nearest scene that
 * has one (the place it most likely shares), else the channel's set anchor. The one scene left without a set is
 * the insert card that holds its object (one prop, large, on a sunburst).
 * Its simple staging gets the same. Returns the scenes and a note per change.
 */
export function withSets(scenes: readonly PlannedScene[], has: (path: string) => boolean, anchorPath: string | null): { scenes: PlannedScene[]; notes: string[] } {
  const notes: string[] = [];
  const bgOf = (p: unknown): string | null => {
    const parsed = RenderStageParams.safeParse(p);
    if (!parsed.success) return null;
    const bg = parsed.data.set.background;
    return bg && has(bg) ? bg : null;
  };
  const bare = (p: unknown): boolean => {
    const parsed = RenderStageParams.safeParse(p);
    // A sunburst is a title-card look: in the middle of the story it read as a blank white card. Stage scenes always stand in a set,
    // but for the insert card, and only while its object can be shown (an empty sunburst is the blank card again).
    return parsed.success && !bgOf(p) && !(isInsertCard(parsed.data) && parsed.data.props.every((x) => has(x.sprite)));
  };
  const own = scenes.map((x) => (x.template === 'stage' ? bgOf(x.params) : null));
  const nearest = (i: number): string | null => {
    for (let d = 1; d < scenes.length; d++) {
      for (const j of [i - d, i + d]) if (j >= 0 && j < scenes.length && own[j]) return own[j]!;
    }
    return anchorPath && has(anchorPath) ? anchorPath : null;
  };
  const dress = (p: unknown, bg: string): RenderStageParams => {
    const parsed = RenderStageParams.parse(p);
    return { ...parsed, set: { ...parsed.set, background: bg, pattern: 'none' } };
  };
  const out = scenes.map((x, i) => {
    if (x.template !== 'stage') return x;
    const ownBare = bare(x.params);
    const fbBare = x.fallback ? bare(x.fallback.params) : false;
    if (!ownBare && !fbBare) return x;
    const bg = nearest(i);
    if (!bg) return x;
    if (ownBare) notes.push(`${x.id}: no set of its own could be had: stands in ${bg}`);
    return {
      ...x,
      params: ownBare ? dress(x.params, bg) : x.params,
      fallback: x.fallback ? { ...x.fallback, params: fbBare ? dress(x.fallback.params, bg) : x.fallback.params } : null,
      notes: ownBare ? [...x.notes, `borrowed set ${bg} (its own could not be had)`] : x.notes,
    };
  });
  return { scenes: out, notes };
}

/** The stage scenes that still have no set (the "sets" check); an insert card that holds its object is not one. */
export function bareScenes(scenes: readonly { id: string; template: string; params: unknown }[]): string[] {
  return scenes
    .filter((x) => x.template === 'stage')
    .filter((x) => {
      const p = RenderStageParams.safeParse(x.params);
      return p.success && !p.data.set.background && !isInsertCard(p.data);
    })
    .map((x) => x.id);
}

/** Room left on each side of the outermost figure when the camera frames the actors. */
const FRAME_MARGIN = 0.03;
/** Room left over the heads and under the feet. */
const FRAME_MARGIN_Y = 0.02;
/** A name label over an actor's head takes about this much of the frame's height. */
const LABEL_ROOM = 0.06;

/** A sprite's width against its height (the picture's own shape) by its public-dir path; null: unknown. */
export type SpriteAspect = (path: string) => number | null | undefined;

/**
 * Half of an actor's width across the frame. With the pictures' own shapes it is that of its widest pose (a dancer
 * with both arms flung wide is as wide as tall, nearly twice the standing figure the staging rules reckon with),
 * never less than the standing figure's; without them, the standing figure's. A pose moved sideways to keep the head
 * in place (KI-735) reaches as much further out: each pose measured as poseHalf has it (never narrower than the
 * standing figure, at its scale) before its move, so this is never less than drawnReach on either side (KI-820: a
 * narrow pose moved sideways was floored after its move here and before it there, and the framing held less than the
 * check of what it must hold asked for: story 1's SH015, 0.4% of the set).
 */
export function actorHalfWidth(a: Pick<StageActor, 'height' | 'poses'>, aspect?: SpriteAspect): number {
  return Math.max(halfWidth(a), ...a.poses.map((p) => poseHalfWidth(a, p, aspect)));
}

/**
 * How far an actor's drawings reach to their left (`l`) and right (`r`) of where they stand, as they are drawn (KI-819):
 * each pose as wide as its drawing at its own size or at its scale, never narrower than the standing figure, moved the
 * way the actor faces then (a pose they turn round in counts both ways round). actorHalfWidth reckons each pose's move
 * both ways: someone the spacing kept on their spot at a cut, measured as drawn, was moved again by that wider measure
 * (the narrator's corner moved them up to 2.5% of the frame's width in the stress tests' same-place cuts).
 */
export function drawnReach(a: Pick<StageActor, 'height' | 'poses' | 'flip' | 'turns'>, aspect?: SpriteAspect): { l: number; r: number } {
  if (!a.poses.length) return { l: halfWidth(a), r: halfWidth(a) };
  let l = 0;
  let r = 0;
  for (const [i, p] of a.poses.entries()) {
    const half = poseHalf(a, p, aspect);
    const until = a.poses[i + 1]?.atMs ?? Number.POSITIVE_INFINITY;
    const ways = new Set([facingAt(a, p.atMs), ...(a.turns ?? []).filter((t) => t > p.atMs && t < until).map((t) => facingAt(a, t))]);
    for (const flip of ways) {
      const c = poseShiftOf(p, a.height, flip) / FRAME_ASPECT;
      l = Math.max(l, half - c);
      r = Math.max(r, half + c);
    }
  }
  return { l, r };
}

/**
 * Half of the width one pose of an actor is drawn across the frame, about where it is drawn (KI-820): as wide as its
 * drawing at its scale (never less than at its own size), never narrower than the standing figure. The one measure of a
 * pose's width: the framing (actorHalfWidth), the spacing as drawn (drawnReach) and what the camera must hold
 * (boxToHoldAt) all reckon each pose so.
 */
function poseHalf(a: Pick<StageActor, 'height'>, p: Pick<StagePose, 'sprite' | 'scale'>, aspect?: SpriteAspect): number {
  const shape = aspect?.(p.sprite);
  return Math.max(halfWidth(a), shape ? (a.height * shape * Math.max(1, p.scale ?? 1)) / FRAME_ASPECT / 2 : 0);
}

/** Half of the width one pose of an actor takes across the frame, its sideways move reckoned both ways (see actorHalfWidth). */
function poseHalfWidth(a: Pick<StageActor, 'height'>, p: Pick<StagePose, 'sprite' | 'dx' | 'scale'>, aspect?: SpriteAspect): number {
  return poseHalf(a, p, aspect) + (Math.abs(p.dx ?? 0) * a.height) / FRAME_ASPECT;
}

/**
 * How far a pose is drawn to the side of where its actor stands (KI-735), a share of the frame's width: its sideways
 * move, mirrored with the actor (0 for a pose drawn where the actor stands).
 */
export const poseShift = (a: Pick<StageActor, 'height' | 'flip'>, pose: Pick<StagePose, 'dx'>): number => poseShiftOf(pose, a.height, a.flip) / FRAME_ASPECT;

/**
 * The top of an actor's figure (0..1 of the frame): its head, the height of its hops over it, its name label. Its
 * drawing as tall as the pose shown (`pose`; else its tallest) is drawn at its scale (KI-820: a pose scaled up to keep
 * its head the size of the others' is drawn that much taller, which the framing did not reckon with).
 */
const topOf = (a: StageActor, pose?: Pick<StagePose, 'scale'>): number => {
  const tall = Math.max(1, ...(pose ? [pose] : a.poses).map((q) => q.scale ?? 1));
  return a.y - a.height * tall * (1 + (a.hops.length ? STAGE_MOTION.hopLift : 0)) - (a.label ? LABEL_ROOM : 0);
};
/** The top of a pop's text: its size is in px of a 1080-line frame, its y its middle (a little more for its outline and wobble). */
const popTop = (p: StagePop): number => p.y - (p.size / 1080) * 0.6;

/** A part of the set a camera's window is asked to hold: from `lo` to `hi` across, from `top` to `bottom` down (0..1 of the set). */
export interface HeldBox {
  lo: number;
  hi: number;
  top: number;
  bottom: number;
  /** The figures themselves, without the margin and not cut to the set: from the left of the leftmost to the right of the rightmost, the top of the highest to the feet of the lowest (KI-820). */
  figures: { lo: number; hi: number; top: number; bottom: number };
}

/**
 * What a camera must show at a moment to hold whoever is on stage then the way keepActorsInFrame holds everyone at its
 * keys (KI-760): each figure on (the pose it shows then, from its head, hops and label down to its feet, drawn where it
 * is: moved sideways the way they face then, KI-819), and the pops and thought bubbles shown over them, with the same
 * margins (up to the set's edge where the set ends sooner). Someone coming on or going off counts from where they
 * stand. Null: nobody is on. (A pose's move reckoned both ways held room on the side it is not drawn: someone kept
 * through a shot and redrawn where the next shot draws them lying was turned down as cut off, and popped up instead.)
 * Each pose is as wide and as tall as poseHalf and topOf draw it (KI-820).
 */
export function boxToHoldAt(p: RenderStageParams, ms: number, aspect?: SpriteAspect): HeldBox | null {
  const on = p.actors.filter((a) => onStageAt(a, ms));
  if (!on.length) return null;
  const shown = (x: { atMs: number; untilMs?: number | undefined }) => ms >= x.atMs && ms <= (x.untilMs ?? Infinity);
  const drawn = (a: StageActor): [number, number] => {
    const pose = a.poses[poseIndexAt(a.poses, ms)]!;
    const half = poseHalf(a, pose, aspect);
    const c = actorXAt(a, ms) + poseShiftOf(pose, a.height, facingAt(a, ms)) / FRAME_ASPECT;
    return [c - half, c + half];
  };
  const figures = {
    lo: Math.min(...on.map((a) => drawn(a)[0])),
    hi: Math.max(...on.map((a) => drawn(a)[1])),
    top: Math.min(...on.map((a) => topOf(a, a.poses[poseIndexAt(a.poses, ms)]))),
    bottom: Math.max(...on.map((a) => a.y)),
  };
  const overhead = [...p.pops.filter(shown).map(popTop), ...p.shapes.filter((sh) => sh.kind === 'bubble' && shown(sh)).map((sh) => sh.y - sh.h / 2)];
  return {
    lo: Math.max(0, figures.lo - FRAME_MARGIN),
    hi: Math.min(1, figures.hi + FRAME_MARGIN),
    top: Math.max(0, Math.min(figures.top, ...overhead) - FRAME_MARGIN_Y),
    bottom: Math.min(1 + (p.set.foot ?? 0), figures.bottom + FRAME_MARGIN_Y),
    figures,
  };
}

/**
 * How far the camera at a moment falls short of holding whoever is on stage then (boxToHoldAt), a share of the set, on
 * each side: [left, right, top, bottom], 0 where it holds them. A side that leaves them barely in the picture or out of
 * it (under a fifth of them inside: edges' EDGE.least) is as short as that: nothing more is lost past it.
 */
export function heldShortSides(p: RenderStageParams, ms: number, aspect?: SpriteAspect): readonly [number, number, number, number] {
  const box = boxToHoldAt(p, ms, aspect);
  if (!box) return [0, 0, 0, 0];
  const { lo, hi, top, bottom, figures: f } = box;
  const c = cameraAt(p.camera.keys, ms);
  const half = 0.5 / c.zoom;
  const [w, h] = [(f.hi - f.lo) * BARELY_IN, (f.bottom - f.top) * BARELY_IN];
  // keepActorsInFrame rounds a window's centre to three decimals, toward the middle.
  const side = (short: number, out: number) => (short > HELD_TOLERANCE ? Math.min(short, Math.max(HELD_TOLERANCE, out)) : 0);
  return [
    side(0.5 + c.x - half - lo, f.hi - w - lo),
    side(hi - (0.5 + c.x + half), hi - (f.lo + w)),
    side(0.5 + c.y - half - top, f.bottom - h - top),
    side(bottom - (0.5 + c.y + half), bottom - (f.top + h)),
  ];
}

/** How far the camera at a moment falls short of holding whoever is on stage then: the most of heldShortSides. */
export function heldShortAt(p: RenderStageParams, ms: number, aspect?: SpriteAspect): number {
  return Math.max(...heldShortSides(p, ms, aspect));
}

/** Whether someone is on stage at a moment (boxToHoldAt): come on, and not yet gone off. */
const onStageAt = (a: StageActor, ms: number): boolean => ms >= a.enter.atMs && !(a.exit && ms >= a.exit.atMs);

/**
 * Whether `after` (a shot's staging changed) leaves anyone at a moment further out of the picture than `before` does,
 * on any side, by more than HELD_SLACK (KI-820): each person on stage in both by themself (by id), so that someone
 * already cut excuses no one else; someone on stage only in `after` (staying where `before` walks them off) no further
 * than `before` falls short of holding those it has on stage then. Only no worse than before, not only holding where
 * it held: a framing 0.15% short of its margin once let a later one through that left someone out of the picture
 * altogether for 3.6 s of a random story. Someone `before` leaves barely in or out (heldShortSides) is lost no further
 * by leaving them out.
 */
export function heldWorseAt(before: RenderStageParams, after: RenderStageParams, ms: number, aspect?: SpriteAspect): boolean {
  // Nor what the shot is about (FRAME-1, KI-837): a thing it holds whole cut off further than before, as it stood there.
  for (const { prop, box } of heldThings(after, aspect)) {
    const now = thingCutAt(after, box, ms)?.by ?? 0;
    if (now <= HELD_SLACK) continue;
    const was = before.props.find((q) => q.id === prop.id);
    const wasBox = was ? heldBox(was, aspect) : null;
    if (now > (wasBox ? (thingCutAt(before, wasBox, ms)?.by ?? 0) : 0) + HELD_SLACK) return true;
  }
  let shot: readonly number[] | undefined;
  for (const a of after.actors) {
    const now = heldShortSides({ ...after, actors: [a] }, ms, aspect);
    if (!now.some((s) => s > HELD_SLACK)) continue;
    const was = before.actors.find((b) => b.id === a.id);
    const then = was && onStageAt(was, ms) ? heldShortSides({ ...before, actors: [was] }, ms, aspect) : (shot ??= heldShortSides(before, ms, aspect));
    if (now.some((s, i) => s > then[i]! + HELD_SLACK)) return true;
  }
  return false;
}

/** keepActorsInFrame's rounding of a window's centre (heldShortSides). */
const HELD_TOLERANCE = 0.002;
/** How much further short of holding someone (heldShortSides) a change of camera may leave them (heldWorseAt). */
const HELD_SLACK = 0.001;
/** Under this share inside the frame across the edge that cuts it, a figure is barely in (edges' EDGE.least). */
const BARELY_IN = 0.2;

/** Whether the camera at a moment holds whoever is on stage then (boxToHoldAt) inside the picture. */
export function holdsEveryoneAt(p: RenderStageParams, ms: number, aspect?: SpriteAspect): boolean {
  return heldShortAt(p, ms, aspect) === 0;
}

/**
 * How far past the picture's edge someone standing on stage is drawn at a moment (KI-801), a share of the frame, and at
 * which edge: the pose they show then as it is drawn (at its own size, moved sideways with the head kept, by its
 * picture's shape where known, else a standing figure's), from where they stand (someone coming on or going off is
 * measured there too), with no margin. Null: not on stage then, or drawn whole inside the picture.
 */
export function cutOffAt(p: RenderStageParams, a: StageActor, ms: number, aspect?: SpriteAspect): { by: number; side: 'left' | 'right' | 'top' | 'bottom' } | null {
  if (ms < a.enter.atMs || (a.exit && ms >= a.exit.atMs)) return null;
  const pose = a.poses[poseIndexAt(a.poses, ms)]!;
  const scale = pose.scale ?? 1;
  const shape = aspect?.(pose.sprite);
  const hw = shape ? (a.height * scale * shape) / FRAME_ASPECT / 2 : halfWidth(a);
  const x = actorXAt(a, ms) + poseShiftOf(pose, a.height, facingAt(a, ms)) / FRAME_ASPECT;
  return pastFrameEdge(cameraAt(p.camera.keys, ms), { l: x - hw, r: x + hw, t: a.y - a.height * scale, b: a.y });
}

/** How far a box (set units) is drawn past the edge of a camera's picture, a share of the frame as seen; null: inside. */
function pastFrameEdge(c: { zoom: number; x: number; y: number }, box: FrameBox): { by: number; side: 'left' | 'right' | 'top' | 'bottom' } | null {
  const half = 0.5 / c.zoom;
  const past = [
    { side: 'left' as const, by: 0.5 + c.x - half - box.l },
    { side: 'right' as const, by: box.r - (0.5 + c.x + half) },
    { side: 'top' as const, by: 0.5 + c.y - half - box.t },
    { side: 'bottom' as const, by: box.b - (0.5 + c.y + half) },
  ].reduce((m, v) => (v.by > m.by ? v : m));
  return past.by > 1e-9 ? { side: past.side, by: past.by * c.zoom } : null;
}

/**
 * A camera window's centre along one axis, as a key's offset: slid as little as covers [from, to] (the far end, the
 * feet, where the window is too small for both), kept inside the set (`beyond` past its far edge: the carried-down
 * foot, down), inside the room its zoom leaves (`half` the window, `room` the offset's reach).
 */
export function slideToHold(offset: number, from: number, to: number, half: number, room: number, beyond = 0): number {
  let centre = 0.5 + offset;
  centre = Math.min(centre, from + half);
  centre = Math.max(centre, to - half);
  centre = Math.max(half, Math.min(1 + beyond - half, centre));
  // Rounded toward the centre, inside the room the zoom leaves (rounding up once looked 0.0001 past the set); a hair
  // of floating-point error is not rounded away (0.5 + 0.299 − 0.5 is 0.29899…, once moving a key that held everyone: KI-785).
  const v = (centre - 0.5) * 1000;
  return Math.max(-room, Math.min(room + beyond, Math.trunc(v + Math.sign(v) * 1e-6) / 1000));
}

/** A box in the frame: its left, right, top and bottom edges (shares of the frame). */
export interface FrameBox {
  l: number;
  r: number;
  t: number;
  b: number;
}

/**
 * The box a large thing is drawn in (FRAME-1, KI-837), where the camera can hold it whole: one standing still all
 * through the shot (every key at one spot; what flies or drives keeps its own path and leaves the frame on it), not
 * riding on a shape and not a piece cut from the set, at the largest size a key gives it, by its picture's shape where
 * known (else as wide as tall). Only what lies inside the set: a part past its edge is never on screen. Null for
 * anything else.
 */
export function heldBox(prop: StageProp, aspect?: SpriteAspect): FrameBox | null {
  const k0 = prop.keys[0]!;
  if (prop.placement === 'flies' || prop.attachTo !== undefined || prop.piece) return null;
  if (!prop.keys.every((k) => Math.abs(k.x - k0.x) < 1e-6 && Math.abs(k.y - k0.y) < 1e-6)) return null;
  const scale = Math.max(...prop.keys.map((k) => k.scale ?? 1));
  if (!(scale > 0)) return null;
  const h = prop.height * scale;
  const w = (h * (aspect?.(prop.sprite) ?? 1)) / FRAME_ASPECT;
  const box = { l: Math.max(0, k0.x - w / 2), r: Math.min(1, k0.x + w / 2), t: Math.max(0, k0.y - h / 2), b: k0.y + h / 2 };
  return box.r > box.l && box.b > box.t ? box : null;
}

/** The props the shot is about (marked `held`, FRAME-1) that the camera can hold whole, each with its box (heldBox). */
export function heldThings(p: RenderStageParams, aspect?: SpriteAspect): { prop: StageProp; box: FrameBox }[] {
  return p.props.flatMap((prop) => {
    const box = prop.held ? heldBox(prop, aspect) : null;
    return box ? [{ prop, box }] : [];
  });
}

/**
 * How far past the picture's edge a large thing the shot is about (heldBox) is drawn at a moment, a share of the frame
 * as seen, and at which edge; null where it is drawn whole inside the picture (FRAME-1, KI-837).
 */
export function thingCutAt(p: RenderStageParams, box: FrameBox, ms: number): { by: number; side: 'left' | 'right' | 'top' | 'bottom' } | null {
  return pastFrameEdge(cameraAt(p.camera.keys, ms), box);
}

/**
 * Nobody is cut off (figures clipped at the frame edge in every render so far; in the second live look test a
 * dancer's flung arm at the left edge and a seamstress's legs under the bottom one).
 *
 * - An actor whose widest pose would reach past the set's edge stands further in (only when the pictures' shapes are
 *   known: `aspect`), each pose as drawn (drawnReach, KI-819).
 * - At each camera key the visible window (centre 0.5 + x, 0.5 + y; 1/zoom wide and tall) holds every actor's
 *   figure with a margin, across and from head to feet. Where it cannot, the zoom is lowered until it does (never
 *   below 1), then the window is slid to cover the actors and kept inside the set. The feet stand near the bottom of
 *   the set, so a camera that pushes in also looks down: before, only the width was kept and any zoom cut the feet.
 * - Looking down must not push what is drawn over the actors out at the top: the window's height also holds the
 *   scene's pops and thought bubbles.
 * - The large things the shot is about (a prop marked `held`, FRAME-1, KI-837) are held whole too (heldBox), so a
 *   push-in on the people never cuts off the helicopter the narration names.
 */
export function keepActorsInFrame(p: RenderStageParams, aspect?: SpriteAspect): { params: RenderStageParams; changed: number; moved: number } {
  // The large things the shot is about, held whole as its people are (FRAME-1, KI-837).
  const things = heldThings(p, aspect).map((x) => x.box);
  if (!p.actors.length && !things.length) return { params: p, changed: 0, moved: 0 };
  let moved = 0;
  const actors = aspect
    ? p.actors.map((a) => {
        // As drawn (KI-819): a pose moved sideways to keep the head in place reaches that way only.
        const q = drawnReach(a, aspect);
        const [lo, hi] = [q.l + FRAME_MARGIN, 1 - q.r - FRAME_MARGIN];
        // A figure wider than the set has nowhere to stand whole: it is left where it is.
        const x = lo <= hi ? Math.round(Math.max(lo, Math.min(hi, a.x)) * 1000) / 1000 : a.x;
        if (x === a.x) return a;
        moved++;
        return { ...a, x };
      })
    : p.actors;
  // Someone walking across the floor (KI-844) from where they set off to where they stop.
  const lo = Math.max(0, Math.min(...actors.map((a) => Math.min(a.x, a.walk?.from ?? a.x) - actorHalfWidth(a, aspect)), ...things.map((b) => b.l)) - FRAME_MARGIN);
  const hi = Math.min(1, Math.max(...actors.map((a) => Math.max(a.x, a.walk?.from ?? a.x) + actorHalfWidth(a, aspect)), ...things.map((b) => b.r)) + FRAME_MARGIN);
  const overhead = [...p.pops.map(popTop), ...p.shapes.filter((sh) => sh.kind === 'bubble').map((sh) => sh.y - sh.h / 2)];
  // The set's foot carried down under its picture: the window may look that far below it (KI-783).
  const foot = p.set.foot ?? 0;
  // Each actor as tall as its tallest pose is drawn (KI-820).
  const top = Math.max(0, Math.min(...actors.map((a) => topOf(a)), ...things.map((b) => b.t), ...overhead) - FRAME_MARGIN_Y);
  const bottom = Math.min(1 + foot, Math.max(...actors.map((a) => a.y), ...things.map((b) => b.b)) + FRAME_MARGIN_Y);
  let changed = 0;
  const keys = p.camera.keys.map((k) => {
    const zoom = Math.max(1, Math.min(k.zoom, 1 / Math.max(hi - lo, 1e-6), 1 / Math.max(bottom - top, 1e-6)));
    const half = 0.5 / zoom;
    const z = Math.round(zoom * 1000) / 1000;
    const room = Math.max(0, Math.floor((0.5 - 0.5 / z) * 1000) / 1000);
    const x = slideToHold(k.x, lo, hi, half, room);
    const y = slideToHold(k.y, top, bottom, half, room, foot);
    if (z === k.zoom && x === k.x && y === k.y) return k;
    changed++;
    return { ...k, zoom: z, x, y };
  });
  return { params: changed || moved ? { ...p, actors, camera: { keys } } : p, changed, moved };
}
