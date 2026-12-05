import sharp from 'sharp';
import { HEAD_ANCHOR } from './costumes.ts';
import { rasterFigure } from './figure.ts';

/**
 * The painted designer's pixels (COSTUME-2): the head rendered for the image edit, the edit's costume cut out, and the
 * identity check that keeps him identical. Pure code, no calls.
 *
 * - The head file (600 units: the master placed by translate(-20 -6) scale(0.64)) is rendered at PAINT_SIZE px on a
 *   flat key colour (KEY_COLOUR, a magenta no part of him has): the edit is asked to keep that background.
 * - Identity: inside IDENTITY_REGION (the casing below y 400 and the screen below the brow line, in master units: the
 *   TV body, the screen, the face and their outline) the edit must match the master render within IDENTITY: a mean
 *   difference, a share of changed pixels, and the outline's ink kept. One that does not is refused, whatever it
 *   painted: he never drifts.
 * - The costume: every pixel outside that region that is not the key colour and differs from the master render (or
 *   lies where the master has no ink), with a soft edge where it meets the key; cropped, it is wrapped by code as one
 *   embedded PNG in the master's units (paintedCostumeSvg), drawn over his head ("under": his antennae are not drawn
 *   again over it; where the edit left them alone they show through).
 */

export const PAINT_SIZE = 1024;
const PX = PAINT_SIZE / 600;
export const KEY_COLOUR = { r: 255, g: 0, b: 255, hex: '#FF00FF' } as const;
/** Head-file pixels from master units, and back. */
export const masterToPx = (x: number, y: number) => ({ x: (x * 0.64 - 20) * PX, y: (y * 0.64 - 6) * PX });
export const pxToMaster = (x: number, y: number) => ({ x: (x / PX + 20) / 0.64, y: (y / PX + 6) / 0.64 });

/** What the edit may not change, in master units: the casing below y 400 and the screen below the brow line. */
export const IDENTITY_REGION = [
  { x0: HEAD_ANCHOR.casing.x0, y0: 400, x1: HEAD_ANCHOR.casing.x1, y1: HEAD_ANCHOR.casing.y1 },
  { x0: HEAD_ANCHOR.screen.x0, y0: HEAD_ANCHOR.browLineY, x1: HEAD_ANCHOR.screen.x1, y1: HEAD_ANCHOR.screen.y1 },
] as const;
/**
 * The tolerance: in the region, the mean of each pixel's largest channel difference at most 10 (of 255), at most 2%
 * of its pixels changed by more than 64, and at least 95% of the master's ink (its outline and the face's lines)
 * still ink.
 */
export const IDENTITY = { maxMeanDiff: 10, changedAt: 64, maxChangedShare: 0.02, minInkKept: 0.95 } as const;

export interface HeadRender {
  /** On the key colour, as the edit is sent it (PNG). */
  keyed: Uint8Array;
  /** RGBA, PAINT_SIZE², transparent where he has no ink. */
  rgba: Buffer;
}

/** The head file rendered at PAINT_SIZE px: on the key colour (what the edit gets) and with its transparency. */
export async function renderHeadForPaint(headSvg: string): Promise<HeadRender> {
  const r = await rasterFigure(headSvg, PX);
  const rgba = await sharp(r.png).resize(PAINT_SIZE, PAINT_SIZE, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  const keyed = await sharp(rgba, { raw: { width: PAINT_SIZE, height: PAINT_SIZE, channels: 4 } }).flatten({ background: KEY_COLOUR.hex }).png().toBuffer();
  return { keyed: new Uint8Array(keyed), rgba };
}

const inRegion = (px: number, py: number) => {
  const m = pxToMaster(px + 0.5, py + 0.5);
  return IDENTITY_REGION.some((r) => m.x >= r.x0 && m.x <= r.x1 && m.y >= r.y0 && m.y <= r.y1);
};

export interface IdentityCheck {
  ok: boolean;
  meanDiff: number;
  changedShare: number;
  inkKept: number;
  problems: string[];
}

export interface PaintedCut {
  identity: IdentityCheck;
  /** The costume as a file (null: nothing to cut, or he changed). */
  svg: string | null;
  problems: string[];
}

/** The edit's picture as RGB at PAINT_SIZE² (another size is scaled to it: the check then fails if he moved). */
async function rgbOf(bytes: Uint8Array): Promise<Buffer> {
  return sharp(bytes).resize(PAINT_SIZE, PAINT_SIZE, { fit: 'fill' }).flatten({ background: KEY_COLOUR.hex }).removeAlpha().raw().toBuffer();
}

/** Checks the edit kept him identical (IDENTITY) and cuts the costume out of it (see the module's comment). */
export async function cutPaintedCostume(master: HeadRender, edited: Uint8Array, key: string, name: string): Promise<PaintedCut> {
  const e = await rgbOf(edited);
  const m = master.rgba;
  const N = PAINT_SIZE * PAINT_SIZE;
  let sum = 0;
  let count = 0;
  let changed = 0;
  let ink = 0;
  let inkKept = 0;
  const alpha = Buffer.alloc(N);
  const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
  for (let i = 0; i < N; i++) {
    const px = i % PAINT_SIZE;
    const py = Math.floor(i / PAINT_SIZE);
    const ma = m[i * 4 + 3]! / 255;
    // The master over the key colour, as the edit was sent it.
    const mr = m[i * 4]! * ma + KEY_COLOUR.r * (1 - ma);
    const mg = m[i * 4 + 1]! * ma + KEY_COLOUR.g * (1 - ma);
    const mb = m[i * 4 + 2]! * ma + KEY_COLOUR.b * (1 - ma);
    const er = e[i * 3]!;
    const eg = e[i * 3 + 1]!;
    const eb = e[i * 3 + 2]!;
    const diff = Math.max(Math.abs(er - mr), Math.abs(eg - mg), Math.abs(eb - mb));
    if (inRegion(px, py)) {
      sum += diff;
      count++;
      if (diff > IDENTITY.changedAt) changed++;
      if (ma > 0.5 && luma(mr, mg, mb) < 60) {
        ink++;
        if (luma(er, eg, eb) < 110) inkKept++;
      }
      continue;
    }
    const keyDist = Math.max(Math.abs(er - KEY_COLOUR.r), Math.abs(eg - KEY_COLOUR.g), Math.abs(eb - KEY_COLOUR.b));
    if (ma < 0.5) {
      // Where he has no ink: the costume, softly, by how far it is from the key.
      alpha[i] = Math.round(255 * Math.min(1, Math.max(0, (keyDist - 90) / 110)));
    } else if (diff > 48) {
      alpha[i] = 255;
    }
  }
  const meanDiff = count ? sum / count : 0;
  const changedShare = count ? changed / count : 0;
  const kept = ink ? inkKept / ink : 1;
  const problems: string[] = [];
  if (meanDiff > IDENTITY.maxMeanDiff) problems.push(`he changed: his body, screen and face differ from the master by ${meanDiff.toFixed(1)} on average (at most ${IDENTITY.maxMeanDiff})`);
  if (changedShare > IDENTITY.maxChangedShare) problems.push(`he changed: ${(changedShare * 100).toFixed(1)}% of his body, screen and face changed (at most ${IDENTITY.maxChangedShare * 100}%)`);
  if (kept < IDENTITY.minInkKept) problems.push(`he changed: only ${(kept * 100).toFixed(1)}% of his outline and face lines are where they were (at least ${IDENTITY.minInkKept * 100}%)`);
  const identity: IdentityCheck = { ok: problems.length === 0, meanDiff: Math.round(meanDiff * 100) / 100, changedShare: Math.round(changedShare * 10000) / 10000, inkKept: Math.round(kept * 10000) / 10000, problems };
  if (!identity.ok) return { identity, svg: null, problems };
  // The costume's box.
  let x0 = PAINT_SIZE;
  let y0 = PAINT_SIZE;
  let x1 = -1;
  let y1 = -1;
  let painted = 0;
  for (let i = 0; i < N; i++) {
    if (alpha[i]! < 16) continue;
    painted++;
    const px = i % PAINT_SIZE;
    const py = Math.floor(i / PAINT_SIZE);
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
  }
  if (painted < N * 0.01) return { identity, svg: null, problems: ['the edit added no costume (under 1% of the picture changed outside his body and face)'] };
  x0 = Math.max(0, x0 - 2);
  y0 = Math.max(0, y0 - 2);
  x1 = Math.min(PAINT_SIZE - 1, x1 + 2);
  y1 = Math.min(PAINT_SIZE - 1, y1 + 2);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y0 + y) * PAINT_SIZE + (x0 + x);
      const o = (y * w + x) * 4;
      rgba[o] = e[i * 3]!;
      rgba[o + 1] = e[i * 3 + 1]!;
      rgba[o + 2] = e[i * 3 + 2]!;
      rgba[o + 3] = alpha[i]!;
    }
  }
  const png = await sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
  return { identity, svg: paintedCostumeSvg(png, { x0, y0, w, h }, key, name), problems: [] };
}

const n1 = (v: number) => Math.round(v * 10) / 10;

/** The painted costume as a costume file: its PNG placed in the master's units inside <g id="costume">. */
export function paintedCostumeSvg(png: Uint8Array, box: { x0: number; y0: number; w: number; h: number }, key: string, name: string): string {
  const at = pxToMaster(box.x0, box.y0);
  const size = { w: box.w / PX / 0.64, h: box.h / PX / 0.64 };
  const title = name.replace(/[<>&"]/g, '').slice(0, 80);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1400" data-costume="${key}" data-antennae="under">`,
    `  <title>${title} (painted)</title>`,
    `  <g id="costume"><image x="${n1(at.x)}" y="${n1(at.y)}" width="${n1(size.w)}" height="${n1(size.h)}" preserveAspectRatio="none" href="data:image/png;base64,${Buffer.from(png).toString('base64')}"/></g>`,
    '</svg>',
  ].join('\n');
}
