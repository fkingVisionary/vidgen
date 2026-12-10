import type { CameraPose } from '@docengine/render';
import sharp from 'sharp';

/**
 * The set's lines kept off the narrator (KI-743).
 *
 * In his corner the narrator stands over the set's picture, and the camera frames the action, not what lies behind
 * him: story 1's reviewers marked more than 40 shots of the hand-made cut where a table edge, a roof parapet, the glass
 * pyramid's frame or the dock rail ended on one of his antenna balls or ran along the top of his head, so that the line
 * read as part of him. The cut scored those lines frame by frame and moved each run of shots in one place by a few per
 * cent, then let him stand a little lower or further right from one run to the next (narrator.places). This file is
 * that score; lines.ts makes the moves in staging.
 *
 * The score, the cut's: his outline on a working screen of 960 × 540 px, from his drawing as the frame shows him (his
 * pose, nod, antennae and lean: figure.ts); the set's picture as the camera shows it there, its grey blurred by a pixel
 * and its edges taken (a change of more than 20 grey levels a pixel). Counted, per 100 px of his head's width:
 * - antennae: edges in a band of 9 px round his antennae (the top 11% of him: the balls and their stalks);
 * - along: edges within 9 px of the rest of his outline that run along it (within 23° of it);
 * - crown: edges meeting the top of his head at an angle (a pole or a corner standing on it).
 * A frame is over where the antennae's count passes 70, the running count 100 or the crown's 40. His own outline (the
 * pixel round him) is never counted: that edge is his.
 *
 * Only the set's picture is scored: his corner is kept clear of the story's people and things (narrator.ts), so its
 * lines are what lies behind him.
 */
export const LINES = {
  /** The working screen (px): the cut's, where its thresholds were set. */
  screen: { width: 960, height: 540 },
  /** The set's picture at the frame's size (px), as the stage draws it (the frame covered). */
  world: { width: 1920, height: 1080 },
  /** The screen's grey is blurred by this (px, a Gaussian's sigma) before its edges are taken. */
  blur: 1,
  /** An edge: the grey's gradient over this (levels a pixel); one running along him: over `alongEdge`, within `alongCos` of his outline's own direction (his outline's gradient over `outlineGrad`). */
  edge: 20,
  alongEdge: 22,
  alongCos: 0.92,
  outlineGrad: 0.5,
  /** His outline's own edge (px round him, never counted). */
  near: 1,
  /** The bands scored round his antennae and along his outline (px). */
  zone: 9,
  /** His antennae: the top of his drawing, this share of his height on the screen. */
  antennae: 0.11,
  /** His head's width: his widest row in this top share of him; its top: the first row at `crownFrom` of that width, down `crown` of it. */
  headSearch: 0.45,
  crownFrom: 0.6,
  crown: 0.3,
  /** His outline's direction: his drawing blurred by this (px, sigma). */
  outlineBlur: 3,
  /** What a frame may have, per 100 px of his head's width. */
  over: { antennae: 70, along: 100, crown: 40 },
  /** A drawing smaller than this (px) is no outline (he is off the screen). */
  minArea: 200,
} as const;

const SW = LINES.screen.width;
const SH = LINES.screen.height;
const FW = LINES.world.width;
const FH = LINES.world.height;

/** A box of the working screen (px; x1 and y1 past its last pixel). */
export interface PxBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A set's picture at the frame's size, grey (ITU-R 601 luma, as the cut's), row-major. */
export interface SetPicture {
  grey: Uint8Array;
}

/** A mask over a box of the working screen (px): row-major, 1 where it is set; x0, y0 its box's corner on the screen. */
export interface RegionMask {
  x0: number;
  y0: number;
  w: number;
  h: number;
  data: Uint8Array;
}

/**
 * His outline on the working screen, as the scorer reads it: the pixels counted round him (never his own edge), each
 * with its band and, along his outline, its direction; and his drawing itself, for what he stands over (lines.ts).
 */
export interface NarratorOutline {
  /** His drawing. */
  body: RegionMask;
  /** The pixels counted (screen px). */
  xs: Int16Array;
  ys: Int16Array;
  /** Each pixel's band (BAND_*), and OUTLINE_SHARP where his outline's direction is plain there (its gradient over `outlineGrad`). */
  kind: Uint8Array;
  /** His outline's direction at each pixel: the angle of his blurred drawing's gradient, half-turns in 256ths. */
  ang: Uint8Array;
  /** The pixels' box. */
  box: PxBox;
  /** 100 over his head's width (px): counts per 100 px of it. */
  k: number;
  /** The top of his drawing (px). */
  top: number;
}

/** A pixel's band: round his antennae, along the rest of his outline, along it at the top of his head (the crown's T-junctions counted there too). */
export const BAND_ANTENNAE = 0;
export const BAND_ALONG = 1;
export const BAND_CROWN = 2;
export const OUTLINE_SHARP = 4;

/** What a frame's lines do at his outline (per 100 px of his head's width). */
export interface Contact {
  antennae: number;
  along: number;
  crown: number;
}

/** How far a frame's contact is over what it may have (0: none over). */
export const overOf = (c: Contact): number => {
  const O = LINES.over;
  return Math.max(0, c.antennae - O.antennae) / O.antennae + Math.max(0, c.along - O.along) / O.along + Math.max(0, c.crown - O.crown) / O.crown;
};

// ── Pixels ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A mask grown by a square of side 2r + 1 (every pixel within r, chessboard). */
export function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const out = new Uint8Array(w * h);
  if (r <= 0) {
    out.set(m);
    return out;
  }
  const rows = new Uint8Array(w * h);
  const pre = new Int32Array(Math.max(w, h) + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) pre[x + 1] = pre[x]! + (m[o + x] ? 1 : 0);
    for (let x = 0; x < w; x++) if (pre[Math.min(w, x + r + 1)]! - pre[Math.max(0, x - r)]! > 0) rows[o + x] = 1;
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) pre[y + 1] = pre[y]! + rows[y * w + x]!;
    for (let y = 0; y < h; y++) if (pre[Math.min(h, y + r + 1)]! - pre[Math.max(0, y - r)]! > 0) out[y * w + x] = 1;
  }
  return out;
}

/** A Gaussian's weights, sigma `s`, out to three sigmas. */
const kernel = (s: number): Float32Array => {
  const r = Math.max(1, Math.ceil(3 * s));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * s * s));
  for (let i = 0; i < k.length; i++) k[i]! /= sum;
  return k;
};

/** A w × h image blurred by a Gaussian (sigma `s`), its edges extended. */
export function blur(v: Float32Array, w: number, h: number, s: number): Float32Array {
  const k = kernel(s);
  const r = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) tmp[o + x] = across(k, r, v, o, x, w);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = down(k, r, tmp, x, y, w, h);
  return out;
}

/** blur's sum along a row at (x, row `o`): the edge pixel stands in past the row's ends; the same sums in the same order inside. */
function across(k: Float32Array, r: number, v: Float32Array, o: number, x: number, w: number): number {
  let acc = 0;
  if (x >= r && x < w - r) for (let i = 0, j = o + x - r; i < k.length; i++, j++) acc += k[i]! * v[j]!;
  else for (let i = -r; i <= r; i++) acc += k[i + r]! * v[o + Math.min(w - 1, Math.max(0, x + i))]!;
  return acc;
}

/** blur's sum down a column at (x, y). */
function down(k: Float32Array, r: number, v: Float32Array, x: number, y: number, w: number, h: number): number {
  let acc = 0;
  if (y >= r && y < h - r) for (let i = 0, j = (y - r) * w + x; i < k.length; i++, j += w) acc += k[i]! * v[j]!;
  else for (let i = -r; i <= r; i++) acc += k[i + r]! * v[Math.min(h - 1, Math.max(0, y + i)) * w + x]!;
  return acc;
}

/**
 * blur() of a mask drawn 0 and `hi`, the very same numbers, faster: a pixel whose kernel reaches only one of the two
 * takes what blur's sums give there at once (0, or its sums of `hi` in their order); only the pixels near the mask's
 * edge are summed.
 */
export function blurMask(m: Uint8Array, w: number, h: number, s: number, hi: number): Float32Array {
  const k = kernel(s);
  const r = (k.length - 1) / 2;
  let full = 0;
  for (let i = 0; i < k.length; i++) full += k[i]! * hi;
  const row = Math.fround(full);
  let col = 0;
  for (let i = 0; i < k.length; i++) col += k[i]! * row;
  const W = w + 1;
  const sat = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x < w; x++) {
      run += m[y * w + x] ? 1 : 0;
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1]! + run;
    }
  }
  const ones = (x0: number, y0: number, x1: number, y1: number) => sat[y1 * W + x1]! - sat[y0 * W + x1]! - sat[y1 * W + x0]! + sat[y0 * W + x0]!;
  const v = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) v[i] = m[i] ? hi : 0;
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, x - r);
      const b = Math.min(w, x + r + 1);
      const n = ones(a, y, b, y + 1);
      if (n === 0) continue;
      tmp[o + x] = n === b - a ? row : across(k, r, v, o, x, w);
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const c = Math.max(0, y - r);
    const d = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, x - r);
      const b = Math.min(w, x + r + 1);
      const n = ones(a, c, b, d);
      if (n === 0) continue;
      out[y * w + x] = n === (b - a) * (d - c) ? col : down(k, r, tmp, x, y, w, h);
    }
  }
  return out;
}

/** An image's gradient (numpy's: central differences inside, one-sided at its edges). */
export function gradient(v: Float32Array, w: number, h: number): { gx: Float32Array; gy: Float32Array } {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const i = o + x;
      gx[i] = w < 2 ? 0 : x === 0 ? v[i + 1]! - v[i]! : x === w - 1 ? v[i]! - v[i - 1]! : (v[i + 1]! - v[i - 1]!) / 2;
      gy[i] = h < 2 ? 0 : y === 0 ? v[i + w]! - v[i]! : y === h - 1 ? v[i]! - v[i - w]! : (v[i + w]! - v[i - w]!) / 2;
    }
  }
  return { gx, gy };
}

// ── His outline ────────────────────────────────────────────────────────────────────────────────────────────────────

/** An angle in half-turns, 256ths (mod a half-turn): an edge's direction, either way along it. */
const halfTurn = (x: number, y: number): number => {
  let a = Math.atan2(y, x);
  if (a < 0) a += Math.PI;
  return Math.round((a / Math.PI) * 256) & 255;
};

/** Whether two directions (halfTurn's) run together: within `alongCos` of each other. */
const RUNS = (() => {
  const out = new Uint8Array(256);
  for (let d = 0; d < 256; d++) out[d] = Math.abs(Math.cos((d / 256) * Math.PI)) > LINES.alongCos ? 1 : 0;
  return out;
})();

/** How far round a mask the outline's own work reaches (px): the bands (`zone`) and his outline's blur and gradient. */
const REACH = LINES.zone + Math.ceil(3 * LINES.outlineBlur) + 2;

/**
 * His outline from his drawing on the working screen, as the cut read it from its frames: his antennae are the top 11%
 * of him, his head's width his widest row in his top 45%, its top the first row at 60% of that width. Null when too
 * little of him is on the screen. Worked over his drawing's box and the bands' reach only (the screen's edges kept).
 */
export function outlineOf(m: RegionMask): NarratorOutline | null {
  const L = LINES;
  const rows = new Int32Array(SH);
  let total = 0;
  for (let y = 0; y < m.h; y++) {
    let n = 0;
    for (let x = 0; x < m.w; x++) n += m.data[y * m.w + x] ? 1 : 0;
    rows[m.y0 + y] = n;
    total += n;
  }
  if (total < L.minArea) return null;
  const top = rows.findIndex((n) => n > 0);
  const tall = SH - 1 - top;
  // Presenting, his head through the top edge: no antennae in the frame.
  const antEnd = top <= 2 ? top : top + Math.floor(L.antennae * tall);
  let head = 20;
  for (let y = top; y < top + Math.max(1, Math.floor(L.headSearch * tall)) && y < SH; y++) head = Math.max(head, rows[y]!);
  let headTop = top;
  if (top <= 2) headTop = 0;
  else {
    const at = rows.findIndex((n, y) => y >= top && n > L.crownFrom * head);
    if (at >= 0) headTop = at;
  }
  const crownFrom = Math.max(0, headTop - 2);
  const crownTo = Math.floor(headTop + L.crown * head);
  // The work: his box and the reach of his bands, inside the screen.
  const ax0 = Math.max(0, m.x0 - REACH);
  const ay0 = Math.max(0, m.y0 - REACH);
  const w = Math.min(SW, m.x0 + m.w + REACH) - ax0;
  const h = Math.min(SH, m.y0 + m.h + REACH) - ay0;
  const body = new Uint8Array(w * h);
  const ant = new Uint8Array(w * h);
  const crown = new Uint8Array(w * h);
  for (let y = 0; y < m.h; y++) {
    const sy = m.y0 + y;
    const isAnt = sy >= top && sy < antEnd;
    const isCrown = sy >= crownFrom && sy < crownTo;
    for (let x = 0; x < m.w; x++) {
      if (!m.data[y * m.w + x]) continue;
      const i = (sy - ay0) * w + (m.x0 + x - ax0);
      body[i] = 1;
      if (isAnt) ant[i] = 1;
      if (isCrown) crown[i] = 1;
    }
  }
  const near = dilate(body, w, h, L.near);
  const antZone = dilate(ant, w, h, L.zone);
  const bodyZone = dilate(body, w, h, L.zone);
  const crownZone = dilate(crown, w, h, L.zone);
  // His outline's direction: his drawing blurred, its gradient.
  const { gx, gy } = gradient(blurMask(body, w, h, L.outlineBlur, 255), w, h);
  let n = 0;
  for (let i = 0; i < w * h; i++) if (!near[i] && (antZone[i] || bodyZone[i])) n++;
  const xs = new Int16Array(n);
  const ys = new Int16Array(n);
  const kind = new Uint8Array(n);
  const ang = new Uint8Array(n);
  const box: PxBox = { x0: SW, y0: SH, x1: 0, y1: 0 };
  for (let i = 0, j = 0; i < w * h; i++) {
    if (near[i] || !(antZone[i] || bodyZone[i])) continue;
    const x = (i % w) + ax0;
    const y = Math.floor(i / w) + ay0;
    xs[j] = x;
    ys[j] = y;
    kind[j] = (antZone[i] ? BAND_ANTENNAE : crownZone[i] ? BAND_CROWN : BAND_ALONG) | (gx[i]! * gx[i]! + gy[i]! * gy[i]! > L.outlineGrad ** 2 ? OUTLINE_SHARP : 0);
    ang[j++] = halfTurn(gx[i]!, gy[i]!);
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x + 1);
    box.y1 = Math.max(box.y1, y + 1);
  }
  if (!n) return null;
  return { body: m, xs, ys, kind, ang, box, k: 100 / head, top };
}

/** The largest 8-connected part of a mask: his body, not a part drawn apart from him (a held book, a pose's '?'), as the cut's outline read him. */
export function largestPart(m: RegionMask): RegionMask {
  const { w, h, data } = m;
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  for (let s = 0; s < w * h; s++) {
    if (!data[s] || label[s]) continue;
    const id = ++next;
    let size = 0;
    let top = 0;
    stack[top++] = s;
    label[s] = id;
    while (top) {
      const i = stack[--top]!;
      size++;
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const Y = y + dy;
        if (Y < 0 || Y >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx;
          if (X < 0 || X >= w) continue;
          const j = Y * w + X;
          if (data[j] && !label[j]) {
            label[j] = id;
            stack[top++] = j;
          }
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = id;
    }
  }
  if (next <= 1) return m;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (label[i] === best) out[i] = 1;
  return { ...m, data: out };
}

/** A whole-screen mask (1: set) as a region of the screen: its set pixels' box. */
export function regionOf(full: Uint8Array, w = SW, h = SH): RegionMask | null {
  let x0: number = w;
  let y0: number = h;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!full[y * w + x]) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  if (x1 <= x0) return null;
  const rw = x1 - x0;
  const data = new Uint8Array(rw * (y1 - y0));
  for (let y = y0; y < y1; y++) data.set(full.subarray(y * w + x0, y * w + x1), (y - y0) * rw);
  return { x0, y0, w: rw, h: y1 - y0, data };
}

// ── What he stands over ────────────────────────────────────────────────────────────────────────────────────────────

/** A mask's pixel counts over boxes of the screen (a summed-area table of its region). */
export interface MaskSums {
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** (w + 1) × (h + 1): the count above and left of each corner. */
  sat: Int32Array;
}

export function maskSums(m: RegionMask): MaskSums {
  const W = m.w + 1;
  const sat = new Int32Array(W * (m.h + 1));
  for (let y = 0; y < m.h; y++) {
    let row = 0;
    for (let x = 0; x < m.w; x++) {
      row += m.data[y * m.w + x] ? 1 : 0;
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1]! + row;
    }
  }
  return { x0: m.x0, y0: m.y0, w: m.w, h: m.h, sat };
}

/** The mask's pixels in a box of the screen (px, x1 and y1 past its last), the mask moved by (dx, dy) px. */
export function countIn(s: MaskSums, x0: number, y0: number, x1: number, y1: number, dx = 0, dy = 0): number {
  const a = Math.max(0, x0 - dx - s.x0);
  const b = Math.max(0, y0 - dy - s.y0);
  const c = Math.min(s.w, x1 - dx - s.x0);
  const d = Math.min(s.h, y1 - dy - s.y0);
  if (c <= a || d <= b) return 0;
  const W = s.w + 1;
  return s.sat[d * W + c]! - s.sat[b * W + c]! - s.sat[d * W + a]! + s.sat[b * W + a]!;
}

/**
 * How near a box of the screen comes to the mask (moved by dx, dy): the fewest steps (chessboard) from any pixel of
 * the box to one of the mask's, 0 where they meet; `cap` + 1 when further than `cap`. The box is cut by the screen.
 */
export function nearIn(s: MaskSums, x0: number, y0: number, x1: number, y1: number, cap: number, dx = 0, dy = 0): number {
  const ix0 = Math.trunc(Math.max(0, x0));
  const iy0 = Math.trunc(Math.max(0, y0));
  const ix1 = Math.trunc(Math.min(SW, x1));
  const iy1 = Math.trunc(Math.min(SH, y1));
  if (ix1 <= ix0 || iy1 <= iy0) return cap + 1;
  for (let d = 0; d <= cap; d++) if (countIn(s, ix0 - d, iy0 - d, ix1 + d, iy1 + d, dx, dy) > 0) return d;
  return cap + 1;
}

// ── The set's picture ──────────────────────────────────────────────────────────────────────────────────────────────

/** A set's picture as the stage draws it (covering the frame, centred), grey, at the frame's size. */
export async function setPictureOf(bytes: Uint8Array): Promise<SetPicture> {
  const { data } = await sharp(bytes).resize(FW, FH, { fit: 'cover', position: 'centre' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const grey = new Uint8Array(FW * FH);
  for (let i = 0, j = 0; i < grey.length; i++, j += 3) grey[i] = (data[j]! * 19595 + data[j + 1]! * 38470 + data[j + 2]! * 7471 + 0x8000) >> 16;
  return { grey };
}

/**
 * The set's edges as a camera shows them over a box of the working screen (px; the box may pass the screen's edges,
 * where the camera moved would show more of the set): per pixel, EDGE_ANY and EDGE_ALONG where the edge is strong
 * enough for each count, and its direction (halfTurn's).
 */
export interface EdgeField {
  x0: number;
  y0: number;
  w: number;
  h: number;
  code: Uint8Array;
  ang: Uint8Array;
}

export const EDGE_ANY = 1;
export const EDGE_ALONG = 2;

/**
 * The set's picture as the camera shows it on the working screen over `box` (and a margin for the blur), grey, blurred
 * and its edges taken. The camera: zoom about the view centre (0.5 + x, 0.5 + y) of the set, as the stage draws it.
 */
export function edgeField(set: SetPicture, cam: CameraPose, box: PxBox, margin = 4): EdgeField {
  const x0 = Math.floor(box.x0) - margin;
  const y0 = Math.floor(box.y0) - margin;
  const w = Math.max(1, Math.ceil(box.x1) + margin - x0);
  const h = Math.max(1, Math.ceil(box.y1) + margin - y0);
  const grey = new Float32Array(w * h);
  // Screen pixel centre → the picture's pixel (centres at whole numbers), bilinear, held at the picture's edges; the
  // camera turns nothing, so each column's pixel and each row's are worked out once.
  const a = FW / SW / cam.zoom;
  const c = FW / 2 + cam.x * FW - FW / 2 / cam.zoom - 0.5;
  const e = FH / SH / cam.zoom;
  const f = FH / 2 + cam.y * FH - FH / 2 / cam.zoom - 0.5;
  const g = set.grey;
  const ixs = new Int32Array(w);
  const txs = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    const wx = Math.min(FW - 1, Math.max(0, a * (x0 + x + 0.5) + c));
    ixs[x] = Math.min(FW - 2, Math.floor(wx));
    txs[x] = wx - ixs[x]!;
  }
  for (let y = 0; y < h; y++) {
    const wy = Math.min(FH - 1, Math.max(0, e * (y0 + y + 0.5) + f));
    const iy = Math.min(FH - 2, Math.floor(wy));
    const ty = wy - iy;
    const o = iy * FW;
    for (let x = 0; x < w; x++) {
      const p = o + ixs[x]!;
      const tx = txs[x]!;
      const top = g[p]! + (g[p + 1]! - g[p]!) * tx;
      const bot = g[p + FW]! + (g[p + FW + 1]! - g[p + FW]!) * tx;
      grey[y * w + x] = top + (bot - top) * ty;
    }
  }
  const { gx, gy } = gradient(blur(grey, w, h, LINES.blur), w, h);
  const code = new Uint8Array(w * h);
  const ang = new Uint8Array(w * h);
  const edge2 = LINES.edge ** 2;
  const along2 = LINES.alongEdge ** 2;
  for (let i = 0; i < w * h; i++) {
    const m2 = gx[i]! * gx[i]! + gy[i]! * gy[i]!;
    if (m2 <= edge2) continue;
    code[i] = EDGE_ANY | (m2 > along2 ? EDGE_ALONG : 0);
    ang[i] = halfTurn(gx[i]!, gy[i]!);
  }
  return { x0, y0, w, h, code, ang };
}

/**
 * What the set's lines do at his outline: his outline moved by (px, py) on the screen (a place, narrator.places; what
 * it moves off the screen is not counted), the set's edges read (ox, oy) px further on (a camera moved by that much).
 * The field must cover where the counted pixels land.
 */
export function contactOf(f: EdgeField, o: NarratorOutline, px = 0, py = 0, ox = 0, oy = 0): Contact {
  let a = 0;
  let p = 0;
  let t = 0;
  for (let i = 0; i < o.xs.length; i++) {
    const X = o.xs[i]! + px;
    const Y = o.ys[i]! + py;
    if (X < 0 || Y < 0 || X >= SW || Y >= SH) continue;
    const fx = X + ox - f.x0;
    const fy = Y + oy - f.y0;
    if (fx < 0 || fy < 0 || fx >= f.w || fy >= f.h) continue;
    const j = fy * f.w + fx;
    const code = f.code[j]!;
    if (!code) continue;
    const k = o.kind[i]!;
    const band = k & 3;
    if (band === BAND_ANTENNAE) {
      a++;
      continue;
    }
    const runs = (k & OUTLINE_SHARP) !== 0 && RUNS[(f.ang[j]! - o.ang[i]!) & 255] === 1;
    if (runs && code & EDGE_ALONG) p++;
    if (band === BAND_CROWN && !runs) t++;
  }
  return { antennae: a * o.k, along: p * o.k, crown: t * o.k };
}
