import { NARRATOR_LIMITS, PRESENTER_POSES, type NarratorSize, type PresenterPose, type RenderSpec } from '@docengine/core';
import {
  bodyLimits,
  type BodyLimits,
  FIGURE_BOX,
  HALO,
  isElement,
  type LivingTimeline,
  MASCOT_CANVAS,
  modeFrames,
  type ModeFrame,
  modeLimits,
  type NarratorCanvas,
  narratorBody,
  narratorBox,
  narratorLife,
  narratorTimeline,
  type NarratorWindowFrames,
  narratorWindowFrames,
  parseSvg,
  placedCorners,
  posesOver,
  presenterFrame,
  type PresenterTimeline,
  readPivots,
  RIG_MOVING_IDS,
  type RigPivots,
  rigTransforms,
  specFrames,
  type SvgElement,
  type SvgNode,
} from '@docengine/render';
import sharp from 'sharp';
import { largestPart, LINES, type RegionMask } from './tangents.ts';

/**
 * The narrator's drawing at any frame of a video, on the line check's working screen (KI-743), without the renderer.
 *
 * The rendered frames of story 1's hand-made cut showed how much his outline moves: his living motion leans him about
 * his soles, nods his head and swings his antennae, and the score of a frame read from his drawing at rest missed the
 * antennae's count by up to 90 per 100 px of head width. So the check draws him as the renderer does, frame by frame:
 * - once, each pose's drawing (its SVG) cut into its rigid pieces, each the shapes inside the same moving groups of the
 *   rig (RIG_MOVING_IDS: the head, each antenna inside it, each arm, the breathing torso...), each piece rasterised on
 *   its own at twice the screen's resolution and kept as points (master units);
 * - at a frame, the rig's own transforms for that frame (rigTransforms, from the narrator's timeline as the overlay
 *   reads it: narratorTimeline, narratorLife), a pose change's squash, his body's lean and lift (narratorBody) and a
 *   mode's move (modeFrames) carry every point onto the screen; a pixel is his where at least half of its samples land.
 * Against story 1's rendered frames this drawing matched the renderer's (overlap 0.99 of his pixels; the score within
 * about one point).
 *
 * His '?' (the reading pose's mark) is left out: it stands apart from him, and the cut's outline left it out too.
 */

/** A 2-D affine map (SVG's matrix(a b c d e f)): x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Affine = readonly [number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** m·n: n first, then m. */
export const compose = (m: Affine, n: Affine): Affine => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
const scale = (x: number, y: number): Affine => [x, 0, 0, y, 0, 0];
const rotate = (deg: number): Affine => {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, s, -s, c, 0, 0];
};
/** A map about a point: there, `m`, and back. */
const about = (x: number, y: number, m: Affine): Affine => compose(translate(x, y), compose(m, translate(-x, -y)));

/** An SVG transform attribute as one map (translate, rotate with or without its centre, scale, matrix). */
export function parseTransform(t: string): Affine {
  let out = IDENTITY;
  for (const [, fn, args] of t.matchAll(/(translate|rotate|scale|matrix)\s*\(([^)]*)\)/g)) {
    const v = args!
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    const m: Affine =
      fn === 'translate'
        ? translate(v[0] ?? 0, v[1] ?? 0)
        : fn === 'scale'
          ? scale(v[0] ?? 1, v[1] ?? v[0] ?? 1)
          : fn === 'rotate'
            ? v.length >= 3
              ? about(v[1]!, v[2]!, rotate(v[0]!))
              : rotate(v[0] ?? 0)
            : [v[0] ?? 1, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1, v[4] ?? 0, v[5] ?? 0];
    out = compose(out, m);
  }
  return out;
}

// ── The pieces ────────────────────────────────────────────────────────────────

/** Elements that are not drawn where they stand: definitions, clips and paints, read by reference. */
const UNDRAWN = new Set(['defs', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'pattern', 'filter', 'symbol', 'marker', 'title', 'desc', 'metadata', 'style']);
/** The shapes that draw. */
const DRAWN = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'use', 'text']);
const MOVING = new Set<string>(RIG_MOVING_IDS);
/** Moving groups drawn apart from him: not his outline. */
const APART = new Set(['question-mark']);

/** A rigid piece of a pose: the moving groups it sits in (outermost first), its points and their box (master units). */
export interface FigurePiece {
  chain: readonly string[];
  xs: Float32Array;
  ys: Float32Array;
  box: { x0: number; y0: number; x1: number; y1: number };
}

/** His drawing in pieces, every pose's, and the rig's pivots; `density`: points per master unit along each axis. */
export interface NarratorFigure {
  pivots: RigPivots;
  poses: Record<PresenterPose, FigurePiece[]>;
  density: number;
}

const escText = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const escAttr = (v: string) => escText(v).replace(/"/g, '&quot;');

/** An SVG tree as text again. */
export function svgText(n: SvgNode): string {
  if ('comment' in n) return '';
  if ('text' in n) return escText(n.text);
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('');
  return `<${n.tag}${attrs}>${n.children.map(svgText).join('')}</${n.tag}>`;
}

/** A pose's drawn shapes by the chain of moving groups they sit in. */
function shapesByChain(root: SvgElement): Map<string, { chain: string[]; shapes: Set<SvgElement> }> {
  const out = new Map<string, { chain: string[]; shapes: Set<SvgElement> }>();
  const walk = (el: SvgElement, chain: string[]) => {
    if (UNDRAWN.has(el.tag)) return;
    const id = el.attrs.id;
    const c = id && MOVING.has(id) ? [...chain, id] : chain;
    if (c.some((g) => APART.has(g))) return;
    if (DRAWN.has(el.tag)) {
      const key = c.join('/');
      let entry = out.get(key);
      if (!entry) out.set(key, (entry = { chain: c, shapes: new Set() }));
      entry.shapes.add(el);
    }
    for (const k of el.children) if (isElement(k)) walk(k, c);
  };
  walk(root, []);
  return out;
}

/** The tree with every drawn shape but `keep` hidden. */
function only(n: SvgNode, keep: ReadonlySet<SvgElement>): SvgNode {
  if (!isElement(n) || UNDRAWN.has(n.tag)) return n;
  if (DRAWN.has(n.tag)) return keep.has(n) ? n : { ...n, attrs: { ...n.attrs, display: 'none' } };
  return { ...n, children: n.children.map((c) => only(c, keep)) };
}

/** A drawing's points at `density` per master unit: the centre of every pixel at least half covered. */
async function pointsOf(svg: string, density: number): Promise<Omit<FigurePiece, 'chain'>> {
  const w = Math.max(1, Math.round(MASCOT_CANVAS.width * density));
  const h = Math.max(1, Math.round(MASCOT_CANVAS.height * density));
  const { data } = await sharp(Buffer.from(svg), { density: Math.min(2400, 72 * density) })
    .resize(w, h, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! >= 128) n++;
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  const kx = MASCOT_CANVAS.width / w;
  const ky = MASCOT_CANVAS.height / h;
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let i = 0, k = 0; i < w * h; i++) {
    if (data[i * 4 + 3]! < 128) continue;
    const x = i % w;
    const X = (x + 0.5) * kx;
    const Y = ((i - x) / w + 0.5) * ky;
    xs[k] = X;
    ys[k++] = Y;
    box.x0 = Math.min(box.x0, X);
    box.y0 = Math.min(box.y0, Y);
    box.x1 = Math.max(box.x1, X);
    box.y1 = Math.max(box.y1, Y);
  }
  return { xs, ys, box };
}

/**
 * His drawing in pieces from the vector set's pose drawings (the master for 'front'), sampled at `samples` points a
 * screen pixel along each axis of the working screen for a figure as tall as the frame (his corner's size if larger):
 * finer still in his corner, and fine enough for a moment's larger figure.
 */
export async function narratorFigure(drawings: Readonly<Record<PresenterPose, string>>, size: NarratorSize, samples = 2): Promise<NarratorFigure> {
  const { width: W, height: H } = LINES.screen;
  const density = samples * Math.max(narratorBox(size, W, H).unit, H / (FIGURE_BOX.y1 - FIGURE_BOX.y0));
  const pivots = readPivots(parseSvg(drawings.front, 'The mascot master'));
  const poses = {} as Record<PresenterPose, FigurePiece[]>;
  for (const pose of PRESENTER_POSES) {
    const root = parseSvg(drawings[pose], `The pose "${pose}"`);
    const pieces: FigurePiece[] = [];
    for (const { chain, shapes } of shapesByChain(root).values()) {
      const piece = await pointsOf(svgText(only(root, shapes)), density);
      if (piece.xs.length) pieces.push({ chain, ...piece });
    }
    poses[pose] = pieces;
  }
  return { pivots, poses, density };
}

// ── His clock ─────────────────────────────────────────────────────────────────

/** What draws him at each frame of a spec, on the working screen: his timeline, his windows, his modes, his corner. */
export interface FigureClock {
  fps: number;
  frames: number;
  size: NarratorSize;
  tl: PresenterTimeline;
  life: LivingTimeline | null;
  windows: NarratorWindowFrames[];
  /** Each frame's mode (his modes), or null: his corner throughout. */
  modes: ModeFrame[] | null;
  /** His corner, and each frame's where the spec has places (narrator.places; the line check scores him without them and moves him by places itself). */
  corner: NarratorCanvas;
  corners: NarratorCanvas[] | null;
  /** His living motion's bounds where he stands (bodyLimits), once per canvas. */
  limitsAt: (box: NarratorCanvas) => BodyLimits;
}

/** His clock for a spec with a narrator (null: none, or no window). */
export function figureClock(spec: Pick<RenderSpec, 'narrator' | 'durationMs' | 'fps'>): FigureClock | null {
  const n = spec.narrator;
  if (!n?.windows.length) return null;
  const { width: W, height: H } = LINES.screen;
  const frames = specFrames(spec);
  const windows = narratorWindowFrames(n.windows, spec.fps);
  const tl = narratorTimeline(n, windows, frames, spec.fps);
  const life = n.motion ? narratorLife(n.motion, tl) : null;
  const corner = narratorBox(n, W, H);
  const corners = placedCorners(corner, n.places, n, W, H, spec.fps, frames);
  const modes = n.modes ? modeFrames({ modes: n.modes, windows, corner, corners, width: W, height: H, fps: spec.fps, frames, band: n.modes.band, posesIn: (from, to) => posesOver(tl.beats, from, to) }) : null;
  const memo = new Map<NarratorCanvas, BodyLimits>();
  const limitsAt = (box: NarratorCanvas): BodyLimits => {
    let l = memo.get(box);
    if (!l) memo.set(box, (l = bodyLimits(box, n, W, H)));
    return l;
  };
  return { fps: spec.fps, frames, size: n, tl, life, windows, modes, corner, corners, limitsAt };
}

/** How he stands at a frame: the mode's kind and canvas, his pose and the rig's motion, and the map from his master canvas to the working screen. */
export interface FigureState {
  kind: ModeFrame['kind'];
  box: NarratorCanvas;
  pose: PresenterPose;
  motion: PresenterTimeline['motion'][number];
  /** Seconds into the video (the arms' swing). */
  t: number;
  /** Master units → working screen px: a mode's move, his body's lean and lift, a squash. */
  root: Affine;
  halo: boolean;
}

/**
 * His state at a frame (null: he is away; or a punch scales the whole frame, which the check leaves; or, without
 * modes, a window's slide edge moves him in or out).
 */
export function figureState(c: FigureClock, frame: number): FigureState | null {
  const w = c.windows.find((x) => frame >= x.from && frame < x.to);
  if (!w) return null;
  if (!c.modes) {
    const n = NARRATOR_LIMITS.slideFrames;
    if ((w.window.enter === 'slide' && frame - w.from < n) || (w.window.exit === 'slide' && w.to - 1 - frame < n)) return null;
  }
  const here = c.corners?.[frame] ?? c.corner;
  const m: ModeFrame = c.modes?.[frame] ?? { kind: 'corner', box: here, squash: { x: 1, y: 1 }, eyes: 0, dx: 0, dy: 0, deg: 0, pivotY: null };
  if (m.kind === 'punch') return null;
  const shown = presenterFrame(c.tl, frame);
  const box = m.box;
  // In his corner his bounds are measured where he stands; in a moment's box, his own corner's scaled (the overlay's).
  const inCorner = box === here;
  const body = c.life ? narratorBody(c.life, c.tl, frame, inCorner ? c.limitsAt(here) : modeLimits(c.limitsAt(c.corner), c.corner, box), inCorner ? shown.squash : undefined) : { deg: 0, y: 0 };
  // The renderer's layers, outermost first (narrator-overlay.tsx): the move about his soles' x (or an action's pivot),
  // his body's lift and lean with a move's own squash about his soles, his canvas, and inside it the rig's squash.
  const ox = box.left + ((FIGURE_BOX.x0 + FIGURE_BOX.x1) / 2) * box.unit;
  const oy = box.top + FIGURE_BOX.y1 * box.unit;
  const rigSquashes = shown.squash.x !== 1 || shown.squash.y !== 1;
  const sq = rigSquashes ? { x: 1, y: 1 } : m.squash;
  const move = m.dx || m.dy || m.deg ? about(ox, m.pivotY ?? oy, compose(translate(m.dx, m.dy), rotate(m.deg))) : IDENTITY;
  const lean = about(ox, oy, compose(translate(0, body.y), compose(rotate(body.deg), scale(sq.x, sq.y))));
  const canvas: Affine = [box.unit, 0, 0, box.unit, box.left, box.top];
  const squash = rigSquashes ? about((FIGURE_BOX.x0 + FIGURE_BOX.x1) / 2, FIGURE_BOX.y1, scale(shown.squash.x, shown.squash.y)) : IDENTITY;
  const root = compose(move, compose(lean, compose(canvas, squash)));
  return { kind: m.kind, box, pose: shown.pose, motion: shown.motion, t: frame / c.fps, root, halo: w.window.halo };
}

/**
 * His drawing at a state on the working screen, cut by its edges: a pixel is his where at least half of its samples
 * land (two of the four at the default sampling), grown by the sticker halo where the window has one.
 */
export function figureMask(fig: NarratorFigure, s: FigureState): RegionMask | null {
  const { width: SW, height: SH } = LINES.screen;
  const transforms = rigTransforms(fig.pivots, s.pose, s.motion, s.t) as Record<string, string>;
  const own = new Map<string, Affine>();
  const mapOf = (chain: readonly string[]): Affine => {
    let m = s.root;
    for (const id of chain) {
      let g = own.get(id);
      if (!g) own.set(id, (g = transforms[id] ? parseTransform(transforms[id]) : IDENTITY));
      m = compose(m, g);
    }
    return m;
  };
  const maps = fig.poses[s.pose].map((p) => ({ p, m: mapOf(p.chain) }));
  // The screen box his points land in: each piece's box, turned.
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { p, m } of maps)
    for (const [ux, uy] of [
      [p.box.x0, p.box.y0],
      [p.box.x1, p.box.y0],
      [p.box.x0, p.box.y1],
      [p.box.x1, p.box.y1],
    ] as const) {
      const X = m[0] * ux + m[2] * uy + m[4];
      const Y = m[1] * ux + m[3] * uy + m[5];
      x0 = Math.min(x0, X);
      y0 = Math.min(y0, Y);
      x1 = Math.max(x1, X);
      y1 = Math.max(y1, Y);
    }
  const rx0 = Math.max(0, Math.floor(x0));
  const ry0 = Math.max(0, Math.floor(y0));
  const w = Math.min(SW, Math.ceil(x1) + 1) - rx0;
  const h = Math.min(SH, Math.ceil(y1) + 1) - ry0;
  if (w <= 0 || h <= 0) return null;
  // Samples a pixel along each axis; where a point lands on fewer than one a pixel, it marks the pixels round it too.
  const per = fig.density / s.box.unit;
  const reach = per < 1 ? Math.ceil(0.5 / per) : 0;
  const counts = new Uint8Array(w * h);
  for (const { p, m } of maps) {
    const { xs, ys } = p;
    if (reach === 0) {
      const [a, b, c, d, e, f] = m;
      for (let i = 0; i < xs.length; i++) {
        const X = Math.floor(a * xs[i]! + c * ys[i]! + e) - rx0;
        const Y = Math.floor(b * xs[i]! + d * ys[i]! + f) - ry0;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = Y * w + X;
        if (counts[j]! < 255) counts[j]!++;
      }
      continue;
    }
    for (let i = 0; i < xs.length; i++) {
      const X = Math.floor(m[0] * xs[i]! + m[2] * ys[i]! + m[4]) - rx0;
      const Y = Math.floor(m[1] * xs[i]! + m[3] * ys[i]! + m[5]) - ry0;
      for (let yy = Y - reach; yy <= Y + reach; yy++) {
        if (yy < 0 || yy >= h) continue;
        for (let xx = X - reach; xx <= X + reach; xx++) {
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (counts[j]! < 255) counts[j]!++;
        }
      }
    }
  }
  // At least half of a pixel's samples.
  const need = Math.max(1, Math.round((per * per) / 2));
  const data = new Uint8Array(w * h);
  let any = false;
  for (let j = 0; j < w * h; j++)
    if (counts[j]! >= need) {
      data[j] = 1;
      any = true;
    }
  if (!any) return null;
  // His body: a part drawn apart from it (a held book clear of his hand) is not his outline, as the cut read him.
  const body = largestPart({ x0: rx0, y0: ry0, w, h, data });
  const halo = s.halo ? Math.round(HALO.widthUnits * s.box.unit) : 0;
  return halo > 0 ? grown(body, halo) : body;
}

/** A region grown by `r` px every way (chessboard), within the screen. */
function grown(m: RegionMask, r: number): RegionMask {
  const { width: SW, height: SH } = LINES.screen;
  const x0 = Math.max(0, m.x0 - r);
  const y0 = Math.max(0, m.y0 - r);
  const w = Math.min(SW, m.x0 + m.w + r) - x0;
  const h = Math.min(SH, m.y0 + m.h + r) - y0;
  const data = new Uint8Array(w * h);
  for (let y = 0; y < m.h; y++)
    for (let x = 0; x < m.w; x++) {
      if (!m.data[y * m.w + x]) continue;
      for (let yy = Math.max(0, y + m.y0 - r - y0); yy <= Math.min(h - 1, y + m.y0 + r - y0); yy++) data.fill(1, yy * w + Math.max(0, x + m.x0 - r - x0), yy * w + Math.min(w, x + m.x0 + r - x0 + 1));
    }
  return { x0, y0, w, h, data };
}

/** The pose drawings of a vector set read as text, by pose ('front': the master). */
export const poseDrawings = (read: (key: 'master' | Exclude<PresenterPose, 'front'>) => string): Record<PresenterPose, string> =>
  Object.fromEntries(PRESENTER_POSES.map((p) => [p, p === 'front' ? read('master') : read(p as Exclude<PresenterPose, 'front'>)])) as Record<PresenterPose, string>;
