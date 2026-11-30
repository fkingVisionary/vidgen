import { RENDER_LIMITS, RenderStageParams, stageIssues, type StageCameraKey } from '@docengine/core';
import { cameraAt, longestStillMs } from '@docengine/render';
import type { PlannedScene } from './plan.ts';
import { needOfPath } from './types.ts';

/**
 * After the cast is ensured: a stage scene keeps only sprites the job has
 * (its simple staging when its own cannot all be had; else what is missing
 * is left out), then R6 — something moves inside the frame at least every
 * maxStaticHoldMs. A scene whose longest still stretch is too long gets
 * camera punch-ins (a quick zoom in or out on a beat) spread through it,
 * or, when the camera has no room for more keys, idle hops of an actor.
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

/** Camera punch-ins every `step` ms where no camera key is near, toggling the zoom about the camera's pose there. */
function punchIns(keys: readonly StageCameraKey[], sceneMs: number, step: number): StageCameraKey[] {
  const out = [...keys];
  let n = 0;
  for (let t = step; t < sceneMs - 100; t += step) {
    if (out.some((k) => Math.abs(k.atMs - t) < SNAP_GAP_MS)) continue;
    const pose = cameraAt(out.slice().sort((a, b) => a.atMs - b.atMs), t);
    const zoom = Math.round((pose.zoom >= 1.5 ? pose.zoom - 0.07 : n % 2 === 0 ? pose.zoom + 0.07 : Math.max(1, pose.zoom - 0.07)) * 1000) / 1000;
    const room = Math.max(0, 0.5 - 0.5 / zoom - 0.001);
    out.push({ atMs: Math.round(t), zoom, x: Math.max(-room, Math.min(room, pose.x)), y: Math.max(-room, Math.min(room, pose.y)), ease: 'snap' });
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

/** R6: the scene with something moving at least every maxHoldMs (beats added only where needed). */
export function ensureMotion(input: RenderStageParams, sceneMs: number, maxHoldMs: number): MotionFix {
  let params = input;
  let longest = longestStillMs(params, sceneMs);
  if (longest <= maxHoldMs) return { params, longestStillMs: longest, fixed: false };
  for (const fraction of [0.75, 0.5, 0.35]) {
    const step = Math.max(500, Math.floor(maxHoldMs * fraction));
    const keys = punchIns(params.camera.keys, sceneMs, step);
    let next: RenderStageParams = { ...params, camera: { keys } };
    if (keys.length > RENDER_LIMITS.stage.maxKeys && params.actors.length) {
      // No room for more camera keys: idle hops of the first actor on stage instead.
      const a = params.actors[0]!;
      const hops = new Set(a.hops);
      for (let t = Math.max(step, a.enter.atMs + 700); t < sceneMs - 400; t += step) hops.add(Math.round(t));
      next = { ...params, actors: [{ ...a, hops: [...hops].sort((x, y) => x - y).slice(0, RENDER_LIMITS.stage.maxKeys) }, ...params.actors.slice(1)] };
    } else if (keys.length > RENDER_LIMITS.stage.maxKeys) continue;
    const parsed = RenderStageParams.safeParse(next);
    if (!parsed.success || stageIssues(parsed.data, sceneMs).length) continue;
    params = parsed.data;
    longest = longestStillMs(params, sceneMs);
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
