import { RENDER_LIMITS, RenderStageParams, stageIssues, type StageCameraEase, type StageCameraKey, type StageMotion } from '@docengine/core';
import { cameraAt, longestStillMs } from '@docengine/render';
import type { PlannedScene } from './plan.ts';
import { halfWidth, isInsertCard } from './rules.ts';
import { needOfPath } from './types.ts';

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

/** Camera punch-ins every `step` ms where no camera key is near, toggling the zoom about the camera's pose there (snapped on the beat, or eased slowly into it). */
function punchIns(keys: readonly StageCameraKey[], sceneMs: number, step: number, ease: StageCameraEase = 'snap'): StageCameraKey[] {
  const out = [...keys];
  let n = 0;
  for (let t = step; t < sceneMs - 100; t += step) {
    if (out.some((k) => Math.abs(k.atMs - t) < SNAP_GAP_MS)) continue;
    const pose = cameraAt(out.slice().sort((a, b) => a.atMs - b.atMs), t);
    const zoom = Math.round((pose.zoom >= 1.5 ? pose.zoom - 0.07 : n % 2 === 0 ? pose.zoom + 0.07 : Math.max(1, pose.zoom - 0.07)) * 1000) / 1000;
    const room = Math.max(0, 0.5 - 0.5 / zoom - 0.001);
    out.push({ atMs: Math.round(t), zoom, x: Math.max(-room, Math.min(room, pose.x)), y: Math.max(-room, Math.min(room, pose.y)), ease });
    n++;
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

export interface MotionFix {
  params: RenderStageParams;
  longestStillMs: number;
  /** Beats were added. */
  fixed: boolean;
}

/** R6: the scene with something moving at least every maxHoldMs (beats added only where needed), as the stage acts (the render style's motion). */
export function ensureMotion(input: RenderStageParams, sceneMs: number, maxHoldMs: number, motion: StageMotion = 'cartoon'): MotionFix {
  const calm = motion === 'calm';
  let params = input;
  let longest = longestStillMs(params, sceneMs, motion);
  if (longest <= maxHoldMs) return { params, longestStillMs: longest, fixed: false };
  for (const fraction of [0.75, 0.5, 0.35]) {
    const step = Math.max(500, Math.floor(maxHoldMs * fraction));
    const keys = punchIns(params.camera.keys, sceneMs, step, calm ? 'smooth' : 'snap');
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

/**
 * Nobody is cut off by the camera (figures clipped at the frame edge in every
 * render so far): at each camera key, the visible window (centre 0.5 + x,
 * width 1/zoom) must hold every actor's figure with a margin. Where it cannot,
 * the zoom is lowered until it does (never below 1), then the window is slid to
 * cover the actors and kept inside the set.
 */
export function keepActorsInFrame(p: RenderStageParams): { params: RenderStageParams; changed: number } {
  if (!p.actors.length) return { params: p, changed: 0 };
  const lo = Math.max(0, Math.min(...p.actors.map((a) => a.x - halfWidth(a))) - FRAME_MARGIN);
  const hi = Math.min(1, Math.max(...p.actors.map((a) => a.x + halfWidth(a))) + FRAME_MARGIN);
  let changed = 0;
  const keys = p.camera.keys.map((k) => {
    const zoom = Math.max(1, Math.min(k.zoom, 1 / Math.max(hi - lo, 1e-6)));
    const half = 0.5 / zoom;
    let centre = 0.5 + k.x;
    centre = Math.min(centre, lo + half);
    centre = Math.max(centre, hi - half);
    centre = Math.max(half, Math.min(1 - half, centre));
    const z = Math.round(zoom * 1000) / 1000;
    // Rounded toward the centre, inside the room the zoom leaves (rounding up once looked 0.0001 past the set).
    const room = Math.max(0, Math.floor((0.5 - 0.5 / z) * 1000) / 1000);
    const x = Math.max(-room, Math.min(room, Math.trunc((centre - 0.5) * 1000) / 1000));
    const y = Math.max(-room, Math.min(room, k.y));
    if (z === k.zoom && x === k.x && y === k.y) return k;
    changed++;
    return { ...k, zoom: z, x, y };
  });
  return { params: changed ? { ...p, camera: { keys } } : p, changed };
}
