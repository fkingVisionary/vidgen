import type { RenderStageParams, StageActor, StagePose } from '@docengine/core';
import { poseShiftOf } from '@docengine/render';
import sharp from 'sharp';
import { FRAME_ASPECT } from './rules.ts';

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
 *
 * One head place per person, whatever the pose (KI-735): the picture model puts the head in a different place across
 * each pose's picture (an arm flung out or a sack swung aboard widens it on one side), and the stage stands every pose
 * on the actor's one spot, so a change of pose slid the head sideways (story 1's cut measured up to a tenth of the
 * person's height). Each later pose is moved sideways by the difference, so the head stays where the actor's first
 * pose had it; the body moves under it, as a person's does.
 */

/** The top share of a picture its head is looked for in. */
export const HEAD_BAND = 0.3;
/** Alpha above this is the figure. */
const SOLID = 32;
/** The smallest and largest share of the actor's height a pose is drawn at. */
export const POSE_SCALE = { min: 0.5, max: 1.3 } as const;
/** A change smaller than this is measuring noise: the pose is drawn at the actor's height. */
const NOISE = 0.06;
/** A row of the head band counts toward the head's middle when its widest run is at least this share of the widest. */
const HEAD_ROW = 0.85;
/** The widest a pose picture may be against its height for its head to be placed by: a lying or flying figure's head is not at its top. */
const UPRIGHT = 1.2;
/** A pose moved by less than this share of the actor's height stays where it is (a pixel or two). */
const SHIFT_NOISE = 0.005;
/**
 * A pose would be moved by more than this share of the actor's height only on a mis-measure (story 1's cut moved its
 * poses by 0.108 at most; its whole library by 0.17 against the base drawings, its upright poses): it stays where it is.
 */
export const MAX_POSE_SHIFT = 0.25;

/** What a pose picture is measured by: its head width and its opaque area, each against its height (pose-scale.ts). */
export interface FigureSize {
  /** The head's width over the picture's height. */
  head: number;
  /** The opaque pixels over the picture's height squared. */
  area: number;
  /** Where the head's middle is across the picture, a share of its width (KI-735; absent: not measured). */
  headX?: number;
  /** The picture's width over its height. */
  aspect?: number;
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
    if (!head || !solid) return null;
    const headX = headXOfAlpha(data, width, height);
    return { head, area: solid / (height * height), ...(headX === null ? {} : { headX, aspect: width / height }) };
  } catch {
    return null;
  }
}

/** The figure's own top row (the picture is cut to its box, but a faint fringe may sit above the head); null: no figure. */
function figureTop(alpha: Uint8Array, width: number, height: number): number | null {
  for (let top = 0; top < height; top++) for (let x = 0; x < width; x++) if (alpha[top * width + x]! > SOLID) return top;
  return null;
}

/** headShareOf over one alpha channel (a byte per pixel, rows top to bottom). */
export function headShareOfAlpha(alpha: Uint8Array, width: number, height: number): number | null {
  const top = figureTop(alpha, width, height);
  if (top === null) return null;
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
 * Where a picture's head is across it (KI-735), a share of its width: in each row of its head band, the middle of the
 * row's widest solid run; the median of those of the rows at least HEAD_ROW as wide as the widest (a raised hand's or a
 * held object's narrower rows are left out). The measure story 1's hand-made cut placed its poses by. Over one alpha
 * channel (a byte per pixel, rows top to bottom); null: no figure.
 */
export function headXOfAlpha(alpha: Uint8Array, width: number, height: number): number | null {
  const top = figureTop(alpha, width, height);
  if (top === null) return null;
  const band = Math.max(1, Math.round((height - top) * HEAD_BAND));
  const rows: { run: number; mid: number }[] = [];
  for (let y = top; y < Math.min(height, top + band); y++) {
    let best = 0;
    let mid = 0;
    let run = 0;
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x]! > SOLID) {
        run++;
        if (run > best) {
          best = run;
          mid = x + 1 - run / 2;
        }
      } else run = 0;
    }
    if (best) rows.push({ run: best, mid });
  }
  if (!rows.length) return null;
  const widest = Math.max(...rows.map((r) => r.run));
  const mids = rows.filter((r) => r.run >= HEAD_ROW * widest).map((r) => r.mid).sort((a, b) => a - b);
  const k = mids.length;
  return (k % 2 ? mids[(k - 1) / 2]! : (mids[k / 2 - 1]! + mids[k / 2]!) / 2) / width;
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

/** Where a pose picture's head is (KI-735): across it, a share of its width, and the picture's width over its height. */
export interface PoseHead {
  x: number;
  aspect: number;
}

/** A pose's head off its picture's middle, a share of the actor's height (the picture drawn at the pose's scale). */
const headOffset = (head: PoseHead, scale = 1): number => (head.x - 0.5) * head.aspect * scale;

/** A sprite's head where it is measured and the picture is upright (a lying or flying figure's head is not at its top). */
const uprightHead = (headOf: (sprite: string) => PoseHead | undefined, sprite: string): PoseHead | undefined => {
  const h = headOf(sprite);
  return h && h.aspect > 0 && h.aspect <= UPRIGHT ? h : undefined;
};

/**
 * Where a pose's head is drawn from the spot its actor stands on (KI-735), a share of the frame's width: its head off
 * its picture's middle plus its sideways move, mirrored with the actor (the picture's middle where the head is not
 * measured or the pose is not upright). What a place remembers a person by between its shots (places.ts).
 */
export const headPlaceOf =
  (headOf: (sprite: string) => PoseHead | undefined) =>
  (a: Pick<StageActor, 'height' | 'flip'>, pose: Pick<StagePose, 'sprite' | 'scale' | 'dx'>): number => {
    const head = uprightHead(headOf, pose.sprite);
    return poseShiftOf({ dx: (head ? headOffset(head, pose.scale) : 0) + (pose.dx ?? 0) }, a.height, a.flip) / FRAME_ASPECT;
  };

/**
 * A stage scene with each person's head kept where their first pose had it through their changes of pose (KI-735):
 * each later pose moved sideways (`dx`, mirrored with the actor) by the difference between its head's place and the
 * first pose's, at their scales (withPoseScales first). The first upright measured pose is the anchor; a pose not
 * measured, lying or flying (wider than UPRIGHT), or that would move by more than MAX_POSE_SHIFT stays where it stands.
 * A pose drawn after the actor turns round (KI-740) is mirrored, so it is moved to put its mirrored head on the same
 * place (a turn starts a pose: places.ts puts one there). Nothing else changes.
 */
export function withHeadsKept(params: RenderStageParams, headOf: (sprite: string) => PoseHead | undefined): RenderStageParams {
  const upright = (sprite: string) => uprightHead(headOf, sprite);
  let changed = false;
  const actors = params.actors.map((a) => {
    const anchor = a.poses.findIndex((p) => upright(p.sprite));
    const at = anchor < 0 ? 0 : headOffset(upright(a.poses[anchor]!.sprite)!, a.poses[anchor]!.scale);
    // Turned round from the anchor's way (an odd number of turns between them): the head's offset is mirrored.
    const turnedAt = (ms: number) => (a.turns ?? []).filter((t) => t <= ms).length % 2 === 1;
    const anchorTurned = anchor < 0 ? false : turnedAt(a.poses[anchor]!.atMs);
    let mine = false;
    const poses = a.poses.map((p, i) => {
      const head = anchor < 0 || i === anchor ? undefined : upright(p.sprite);
      const raw = head ? (turnedAt(p.atMs) === anchorTurned ? at : -at) - headOffset(head, p.scale) : 0;
      const dx = Math.abs(raw) >= SHIFT_NOISE && Math.abs(raw) <= MAX_POSE_SHIFT ? Math.round(raw * 1000) / 1000 : 0;
      if ((p.dx ?? 0) === dx) return p;
      mine = true;
      if (dx) return { ...p, dx };
      const { dx: _gone, ...kept } = p;
      return kept;
    });
    if (!mine) return a;
    changed = true;
    return { ...a, poses };
  });
  return changed ? { ...params, actors } : params;
}

/** What the render measures of its character sprites: each pose's scale (STAGE-1) and where each picture's head is (KI-735). */
export interface MeasuredPoses {
  scales: Map<string, number>;
  heads: Map<string, PoseHead>;
}

/** The pose scales of the character sprites among `paths`, each picture read with `read` (null: not had; left out). */
export async function measurePoseScales(paths: Iterable<string>, read: (path: string) => Promise<Uint8Array | null>): Promise<Map<string, number>> {
  return (await measurePoses(paths, read)).scales;
}

/** The pose scales and head places of the character sprites among `paths`, each picture read with `read` (null: not had; left out). */
export async function measurePoses(paths: Iterable<string>, read: (path: string) => Promise<Uint8Array | null>): Promise<MeasuredPoses> {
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
  const places = new Map<string, PoseHead>();
  for (const [path, size] of heads) if (size?.headX !== undefined && size.aspect) places.set(path, { x: size.headX, aspect: size.aspect });
  return { scales: poseScales(heads), heads: places };
}
