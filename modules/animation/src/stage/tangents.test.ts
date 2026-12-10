import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { BAND_ANTENNAE, blur, blurMask, contactOf, countIn, dilate, EDGE_ALONG, EDGE_ANY, edgeField, largestPart, LINES, maskSums, nearIn, outlineOf, overOf, regionOf, setPictureOf, type RegionMask, type SetPicture } from './tangents.ts';

/**
 * KI-743: the cut's score of the set's lines at the narrator's outline, as production reads it. Story 1's reviewers
 * marked shots where a table edge or a roof line ran into his antennae or along his head; the score counts those lines
 * in bands round his outline on a 960 × 540 working screen, from the set's picture as the camera shows it there.
 */

const SW = LINES.screen.width;
const SH = LINES.screen.height;
const FW = LINES.world.width;
const FH = LINES.world.height;

/** A Gaussian's weights as blur takes them. */
const kernel = (s: number): Float32Array => {
  const r = Math.max(1, Math.ceil(3 * s));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * s * s));
  for (let i = 0; i < k.length; i++) k[i]! /= sum;
  return k;
};

/** The blur as first written: every tap's pixel held inside the image. The fast paths must give its numbers exactly. */
function plainBlur(v: Float32Array, w: number, h: number, s: number): Float32Array {
  const k = kernel(s);
  const r = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += k[i + r]! * v[y * w + Math.min(w - 1, Math.max(0, x + i))]!;
      tmp[y * w + x] = acc;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += k[i + r]! * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x]!;
      out[y * w + x] = acc;
    }
  return out;
}

/** A seeded random number (0..1). */
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

/** A whole-screen mask with these boxes set (px, x1 and y1 past their last). */
const screenMask = (...boxes: [number, number, number, number][]): Uint8Array => {
  const m = new Uint8Array(SW * SH);
  for (const [x0, y0, x1, y1] of boxes) for (let y = y0; y < y1; y++) m.fill(1, y * SW + x0, y * SW + x1);
  return m;
};

/** A figure like his: a body 60 px wide from y 300 to the frame's bottom, two antennae 2 px wide on it from y 270. */
const FIGURE = regionOf(screenMask([100, 300, 160, SH], [114, 270, 116, 300], [144, 270, 146, 300]))!;

/** A set's picture, mid grey, with these rows of the set (px of the picture) drawn dark across it. */
const setWithRows = (y0: number, y1: number): SetPicture => {
  const grey = new Uint8Array(FW * FH).fill(128);
  for (let y = y0; y < y1; y++) grey.fill(20, y * FW, (y + 1) * FW);
  return { grey };
};

/** And with these columns drawn dark down it. */
const setWithColumns = (x0: number, x1: number): SetPicture => {
  const grey = new Uint8Array(FW * FH).fill(128);
  for (let y = 0; y < FH; y++) grey.fill(20, y * FW + x0, y * FW + x1);
  return { grey };
};

const CAMERA = { zoom: 1, x: 0, y: 0 };

describe('the pixels', () => {
  it("blur gives the plain sums exactly, at the image's edges and inside it", () => {
    const r = rng(7);
    for (const [w, h, s] of [
      [37, 23, 1],
      [5, 4, 1],
      [64, 48, 3],
    ] as const) {
      const v = Float32Array.from({ length: w * h }, () => r() * 255);
      expect(blur(v, w, h, s)).toEqual(plainBlur(v, w, h, s));
    }
  });

  it("blurMask gives blur's numbers exactly for a mask drawn 0 and 255, and sums only near its edge", () => {
    const r = rng(11);
    for (const [w, h] of [
      [60, 45],
      [12, 9],
    ] as const) {
      const m = new Uint8Array(w * h);
      // Blobs and specks: wide runs inside, single pixels and edges touching the image's sides.
      for (let i = 0; i < 6; i++) {
        const x0 = Math.floor(r() * w);
        const y0 = Math.floor(r() * h);
        const bw = 1 + Math.floor(r() * w * 0.5);
        const bh = 1 + Math.floor(r() * h * 0.5);
        for (let y = y0; y < Math.min(h, y0 + bh); y++) for (let x = x0; x < Math.min(w, x0 + bw); x++) m[y * w + x] = 1;
      }
      const soft = Float32Array.from(m, (b) => (b ? 255 : 0));
      expect(blurMask(m, w, h, 3, 255)).toEqual(plainBlur(soft, w, h, 3));
    }
    // All set and none set.
    expect(blurMask(new Uint8Array(30 * 20).fill(1), 30, 20, 3, 255)).toEqual(plainBlur(new Float32Array(30 * 20).fill(255), 30, 20, 3));
    expect(blurMask(new Uint8Array(30 * 20), 30, 20, 3, 255).every((v) => v === 0)).toBe(true);
  });

  it('dilate grows a mask by a square; largestPart keeps its biggest 8-connected piece', () => {
    const one = new Uint8Array(9 * 9);
    one[4 * 9 + 4] = 1;
    const grown = dilate(one, 9, 9, 2);
    expect(grown.reduce((a, b) => a + b, 0)).toBe(25);
    expect(grown[2 * 9 + 2]).toBe(1);
    expect(grown[1 * 9 + 4]).toBe(0);
    // A 3 × 3 block, a pixel touching its corner (joined), and a pair apart.
    const m: RegionMask = { x0: 10, y0: 20, w: 8, h: 6, data: new Uint8Array(48) };
    for (const [x, y] of [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2], [3, 3], [6, 5], [7, 5]]) m.data[y! * 8 + x!] = 1;
    const kept = largestPart(m);
    expect(kept.data.reduce((a, b) => a + b, 0)).toBe(10);
    expect(kept.data[5 * 8 + 6]).toBe(0);
    expect({ x0: kept.x0, y0: kept.y0, w: kept.w, h: kept.h }).toEqual({ x0: 10, y0: 20, w: 8, h: 6 });
  });

  it("counts a mask's pixels in a box of the screen, moved; and how near a box comes to it", () => {
    const s = maskSums(regionOf(screenMask([100, 100, 110, 110]))!);
    expect(countIn(s, 0, 0, SW, SH)).toBe(100);
    expect(countIn(s, 100, 100, 105, 110)).toBe(50);
    expect(countIn(s, 110, 100, 120, 110, 10, 0)).toBe(100);
    expect(countIn(s, 100, 100, 105, 110, 0, 20)).toBe(0);
    // From x 109, its last column, to 115: six steps.
    expect(nearIn(s, 115, 100, 130, 110, 18)).toBe(6);
    expect(nearIn(s, 104, 104, 106, 106, 18)).toBe(0);
    expect(nearIn(s, 200, 100, 220, 110, 18)).toBe(19);
    // Moved 5 px right it is one step away, 6 px it meets the box; a box past the screen is cut by it.
    expect(nearIn(s, 115, 100, 130, 110, 18, 5, 0)).toBe(1);
    expect(nearIn(s, 115, 100, 130, 110, 18, 6, 0)).toBe(0);
    expect(nearIn(s, -50, 100, 95, 110, 18)).toBe(6);
  });
});

describe('his outline', () => {
  it('counts round him, never his own edge: his antennae are the top 11% of him, his head his widest row near the top', () => {
    const o = outlineOf(FIGURE)!;
    expect(o.top).toBe(270);
    expect(o.k).toBeCloseTo(100 / 60, 9);
    const body = screenMask([100, 300, 160, SH], [114, 270, 116, 300], [144, 270, 146, 300]);
    const near = dilate(body, SW, SH, LINES.near);
    const zone = dilate(body, SW, SH, LINES.zone);
    for (let i = 0; i < o.xs.length; i++) {
      const j = o.ys[i]! * SW + o.xs[i]!;
      expect(near[j]).toBe(0);
      expect(zone[j]).toBe(1);
    }
    // His antennae's band: only round the stalks, from their tips down to the top 11% of him and its band.
    const antEnd = 270 + Math.floor(LINES.antennae * (SH - 1 - 270));
    for (let i = 0; i < o.xs.length; i++) if ((o.kind[i]! & 3) === BAND_ANTENNAE) expect(o.ys[i]!).toBeLessThan(antEnd + LINES.zone);
    expect([...o.kind].some((k) => (k & 3) === BAND_ANTENNAE)).toBe(true);
    // Too little of him on the screen: no outline.
    expect(outlineOf(regionOf(screenMask([0, 0, 10, 10]))!)).toBeNull();
  });
});

describe("the set's lines at him", () => {
  it('a line across his antennae is counted there; the same line high above him is not', () => {
    const o = outlineOf(FIGURE)!;
    // Screen row 285 at zoom 1 is the picture's row 570.
    const across = contactOf(edgeField(setWithRows(566, 576), CAMERA, o.box), o);
    expect(across.antennae).toBeGreaterThan(LINES.over.antennae);
    expect(overOf(across)).toBeGreaterThan(0);
    const above = contactOf(edgeField(setWithRows(100, 110), CAMERA, o.box), o);
    expect(above).toEqual({ antennae: 0, along: 0, crown: 0 });
    expect(overOf(above)).toBe(0);
  });

  it('a line running down beside him is counted along him; moved by the camera or with him it is not', () => {
    const o = outlineOf(FIGURE)!;
    // Screen column 165, 5 px right of his side, is the picture's 330.
    const beside = contactOf(edgeField(setWithColumns(328, 334), CAMERA, o.box), o);
    expect(beside.along).toBeGreaterThan(LINES.over.along);
    expect(beside.antennae).toBe(0);
    // The camera aimed 20 px further right (the line 20 px further left on the screen) reads the field 20 px on.
    const wide = { x0: o.box.x0 - 40, y0: o.box.y0, x1: o.box.x1 + 40, y1: o.box.y1 };
    const f = edgeField(setWithColumns(328, 334), CAMERA, wide);
    expect(contactOf(f, o, 0, 0, 0, 0)).toEqual(beside);
    expect(contactOf(f, o, 0, 0, 30, 0).along).toBe(0);
    // He moved 30 px right stands across it instead.
    expect(contactOf(f, o, 30, 0).along).toBeLessThan(beside.along);
  });

  it("the camera's zoom and aim: an edge of the set lands where the stage draws it, and runs the way it does", () => {
    const grey = new Uint8Array(FW * FH);
    for (let y = 0; y < FH; y++) grey.fill(50, y * FW, y * FW + 1152).fill(200, y * FW + 1152, (y + 1) * FW);
    const set = { grey };
    const box = { x0: 0, y0: 260, x1: SW, y1: 280 };
    const edgeAt = (cam: { zoom: number; x: number; y: number }) => {
      const f = edgeField(set, cam, box);
      const row = (270 - f.y0) * f.w;
      const xs: number[] = [];
      for (let x = 0; x < f.w; x++) if (f.code[row + x]! & EDGE_ANY) xs.push(x + f.x0);
      return { xs, along: (f.code[row + xs[0]! - f.x0]! & EDGE_ALONG) !== 0, ang: f.ang[row + xs[0]! - f.x0]! };
    };
    // The picture's x 0.6 is the screen's 576 at zoom 1; aimed 0.05 right, 528; at zoom 2, 0.5 + 2 × 0.1: 672.
    for (const [cam, at] of [
      [CAMERA, 576],
      [{ zoom: 1, x: 0.05, y: 0 }, 528],
      [{ zoom: 2, x: 0, y: 0 }, 672],
    ] as const) {
      const e = edgeAt(cam);
      expect(Math.min(...e.xs)).toBeGreaterThanOrEqual(at - 2);
      expect(Math.max(...e.xs)).toBeLessThanOrEqual(at + 1);
      expect(e.along).toBe(true);
      // A change across x runs up and down: its direction is a gradient along x, 0 of a half-turn.
      expect(Math.min(e.ang, 256 - e.ang)).toBeLessThanOrEqual(1);
    }
  });

  it("reads a set's picture as the stage draws it: covering the frame, centred, grey by ITU-R 601", async () => {
    const half = Buffer.alloc(400 * 300 * 3);
    for (let i = 0; i < 400 * 300; i++) half.set(i % 400 < 200 ? [255, 0, 0] : [0, 0, 255], i * 3);
    const png = await sharp(half, { raw: { width: 400, height: 300, channels: 3 } }).png().toBuffer();
    const { grey } = await setPictureOf(png);
    expect(grey.length).toBe(FW * FH);
    expect(grey[540 * FW + 100]).toBe(76);
    expect(grey[540 * FW + 1800]).toBe(29);
  });
});
