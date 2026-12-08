import type { RenderStageParams } from '@docengine/core';
import sharp from 'sharp';

/**
 * One head size per person, whatever the pose (STAGE-1).
 *
 * The picture model draws every pose of a character filling its picture: a judge seated behind his bench, a robber
 * kneeling over two boxes or a man with a gavel raised are each as tall as the standing drawing. The stage shows every
 * pose at the actor's one height, so story 1's fourth render showed a seated judge with a head twice the size of the
 * standing one, and a crouching mechanic as a giant beside the crews (the look judge: "very different sizes").
 *
 * Two measures of a picture, each against the picture's height, say how much larger the person is drawn in a pose than
 * in the base drawing:
 * - its HEAD: the cartoon's people have big round heads at the top of the figure, so the widest solid run of opaque
 *   pixels across its top HEAD_BAND (separate hands and a held object beside the head are other runs);
 * - its BODY: the opaque area (a person drawn larger covers more of a picture of the same height).
 * Each alone misleads: a hunched pose joins head and shoulders in the band (the head reads too wide), a chair or a
 * bench drawn into the pose adds area. So a pose is shrunk (or grown) only as far as BOTH say, by the milder of the
 * two: the seated officer by 0.82, never by his joined shoulders' 0.62. Measured on the sprites the render downloads,
 * so the library needs no new column and every drawing already in it is measured the same way.
 */

/** The top share of a picture its head is looked for in. */
export const HEAD_BAND = 0.3;
/** Alpha above this is the figure. */
const SOLID = 32;
/** The smallest and largest share of the actor's height a pose is drawn at. */
export const POSE_SCALE = { min: 0.5, max: 1.3 } as const;
/** A change smaller than this is measuring noise: the pose is drawn at the actor's height. */
const NOISE = 0.06;

/** What a pose picture is measured by: its head width and its opaque area, each against its height (pose-scale.ts). */
export interface FigureSize {
  /** The head's width over the picture's height. */
  head: number;
  /** The opaque pixels over the picture's height squared. */
  area: number;
}

/** A picture's head and area against its height (null: no figure in it, or it could not be read). */
export async function figureSizeOf(bytes: Uint8Array): Promise<FigureSize | null> {
  try {
    const { data, info } = await sharp(bytes).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
    const { width, height } = info;
    if (!width || !height) return null;
    const head = headShareOfAlpha(data, width, height);
    let solid = 0;
    for (let i = 0; i < width * height; i++) if (data[i]! > SOLID) solid++;
    return head && solid ? { head, area: solid / (height * height) } : null;
  } catch {
    return null;
  }
}

/** headShareOf over one alpha channel (a byte per pixel, rows top to bottom). */
export function headShareOfAlpha(alpha: Uint8Array, width: number, height: number): number | null {
  // The figure's own top: the picture is cut to its box, but a faint fringe may sit above the head.
  let top = 0;
  for (; top < height; top++) {
    let any = false;
    for (let x = 0; x < width; x++) if (alpha[top * width + x]! > SOLID) { any = true; break; }
    if (any) break;
  }
  if (top >= height) return null;
  const band = Math.max(1, Math.round((height - top) * HEAD_BAND));
  let widest = 0;
  for (let y = top; y < Math.min(height, top + band); y++) {
    let run = 0;
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x]! > SOLID) {
        run++;
        if (run > widest) widest = run;
      } else run = 0;
    }
  }
  return widest ? widest / (height - top) : null;
}

/**
 * The share of the actor's height a pose is drawn at, from its measures and the base drawing's (1: as the actor's
 * height): as far as both its head and its area say, by the milder of the two; 1 where they disagree.
 */
export function poseScaleOf(base: FigureSize | null, pose: FigureSize | null): number {
  if (!base || !pose) return 1;
  const byHead = base.head / pose.head;
  const byArea = Math.sqrt(base.area / pose.area);
  const raw = byHead < 1 && byArea < 1 ? Math.max(byHead, byArea) : byHead > 1 && byArea > 1 ? Math.min(byHead, byArea) : 1;
  const s = Math.min(POSE_SCALE.max, Math.max(POSE_SCALE.min, raw));
  return Math.abs(s - 1) < NOISE ? 1 : Math.round(s * 100) / 100;
}

/** A character's base drawing, from one of its pose sprites' paths (cast/characters/<key>/<pose>.png). */
export const basePathOf = (sprite: string): string | null => {
  const m = /^cast\/characters\/([^/]+)\/[^/]+\.png$/.exec(sprite);
  return m ? `cast/characters/${m[1]}/base.png` : null;
};

/**
 * The scale of every pose sprite the render has, against its character's base drawing (those of a character whose
 * base was not measured are left out: drawn at the actor's height).
 */
export function poseScales(heads: ReadonlyMap<string, FigureSize | null>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [path, head] of heads) {
    const base = basePathOf(path);
    if (!base || base === path) continue;
    const s = poseScaleOf(heads.get(base) ?? null, head);
    if (s !== 1) out.set(path, s);
  }
  return out;
}

/**
 * A stage scene with each pose drawn at its scale: the pose's own, where the render measured it. A scaled-up pose is
 * kept under the top of the frame. Nothing else changes.
 */
export function withPoseScales(params: RenderStageParams, scaleOf: (sprite: string) => number | undefined): RenderStageParams {
  let changed = false;
  const actors = params.actors.map((a) => {
    const room = (a.y - 0.02) / a.height;
    let mine = false;
    const poses = a.poses.map((p) => {
      const s = scaleOf(p.sprite);
      if (s === undefined || s === 1) return p;
      mine = true;
      return { ...p, scale: Math.round(Math.min(s, Math.max(1, room)) * 100) / 100 };
    });
    if (!mine) return a;
    changed = true;
    return { ...a, poses };
  });
  return changed ? { ...params, actors } : params;
}

/** The pose scales of the character sprites among `paths`, each picture read with `read` (null: not had; left out). */
export async function measurePoseScales(paths: Iterable<string>, read: (path: string) => Promise<Uint8Array | null>): Promise<Map<string, number>> {
  const heads = new Map<string, FigureSize | null>();
  for (const path of paths) {
    if (!basePathOf(path) || heads.has(path)) continue;
    const bytes = await read(path);
    heads.set(path, bytes ? await figureSizeOf(bytes) : null);
  }
  // A character's base drawing is measured even where no scene shows it.
  for (const path of [...heads.keys()]) {
    const base = basePathOf(path)!;
    if (heads.has(base)) continue;
    const bytes = await read(base);
    heads.set(base, bytes ? await figureSizeOf(bytes) : null);
  }
  return poseScales(heads);
}
