import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { ImageCheck, ImageCostEstimate, ImageProvider, ImageRequest, ImageResult } from '../image.ts';
import { ProviderError } from '../types.ts';
import { MOCK_FAIL_MARKER, MOCK_LABEL, mockId, mockInfo, mockMeta } from './common.ts';

/** 5×7 glyphs for the label drawn into every mock painting (no fonts needed, so it is identical everywhere). */
const GLYPHS: Record<string, string[]> = {
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
};

const MAX_SIDE = 4096;

/**
 * MOCK paintings: a deterministic gradient in the prompt's hash colour with
 * "MOCK" drawn in the corner, as a real PNG of the requested size. A prompt
 * asking for a plain white background (a cast sprite) gets a white canvas
 * with a flat, black-outlined figure in the middle instead, so the key-out
 * and its checks behave as on a real sprite. Same request, same bytes.
 * Nothing is painted and nothing is spent.
 */
export class MockImageProvider implements ImageProvider {
  readonly info = mockInfo('IMAGE');
  readonly defaults = { model: 'mock' };

  estimateCostUsd(): ImageCostEstimate {
    return { usd: 0, source: MOCK_LABEL };
  }

  async generate(req: ImageRequest): Promise<ImageResult> {
    if (req.prompt.includes(MOCK_FAIL_MARKER)) throw new ProviderError('mock', 'Simulated image failure', true);
    if (!req.prompt.trim()) throw new ProviderError('mock', 'Image prompt is empty', false);
    for (const [name, value] of [['width', req.width], ['height', req.height]] as const) {
      if (!Number.isInteger(value) || value < 16 || value > MAX_SIDE) throw new ProviderError('mock', `${name} must be a whole number of pixels from 16 to ${MAX_SIDE} (got ${value})`, false);
    }
    req.signal?.throwIfAborted();
    const bytes = await mockPainting(req.prompt, req.seed, req.width, req.height);
    const model = req.model ?? this.defaults.model;
    return {
      bytes,
      mimeType: 'image/png',
      width: req.width,
      height: req.height,
      seed: req.seed,
      costUsd: 0,
      notes: [],
      meta: { ...mockMeta([{ unit: 'IMAGES', quantity: 1 }], model), providerJobId: mockId('image') },
    };
  }

  async check(): Promise<ImageCheck> {
    return { ok: true, detail: `${MOCK_LABEL}: no image provider to reach` };
  }
}

/** The placeholder painting itself (exported for tests and fixtures). */
export async function mockPainting(prompt: string, seed: number, width: number, height: number): Promise<Uint8Array> {
  if (/white background/i.test(prompt)) return mockSprite(prompt, seed, width, height);
  const h = createHash('sha256').update(prompt).digest();
  const s = createHash('sha256').update(`${prompt}\u0000${seed}`).digest();
  const top = [h[0]!, h[1]!, h[2]!];
  const bottom = top.map((c, i) => Math.round(c * 0.3 + s[i]! * 0.1));
  const px = Buffer.alloc(width * height * 3);
  // A diagonal gradient whose direction follows the seed.
  const tilt = (s[3]! / 255) * 0.6 - 0.3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = Math.min(1, Math.max(0, y / Math.max(1, height - 1) + tilt * (x / Math.max(1, width - 1) - 0.5)));
      const o = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) px[o + c] = Math.round(top[c]! * (1 - t) + bottom[c]! * t);
    }
  }
  drawLabel(px, width, height, MOCK_LABEL);
  return new Uint8Array(await sharp(px, { raw: { width, height, channels: 3 } }).png().toBuffer());
}

/** A flat figure on white: an outlined ellipse "head" over an outlined body, in the prompt's hash colour, a small "MOCK" on the body. */
async function mockSprite(prompt: string, seed: number, width: number, height: number): Promise<Uint8Array> {
  const h = createHash('sha256').update(`${prompt}\u0000${seed}`).digest();
  const fill = [40 + (h[0]! % 160), 40 + (h[1]! % 160), 40 + (h[2]! % 160)];
  const px = Buffer.alloc(width * height * 3, 255);
  const cx = width / 2;
  const line = Math.max(1, Math.round(Math.min(width, height) / 120));
  const head = { cy: height * 0.3, rx: width * 0.18, ry: height * 0.16 };
  const body = { top: height * 0.44, bottom: height * 0.88, half: width * 0.13 };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const e = ((x - cx) / head.rx) ** 2 + ((y - head.cy) / head.ry) ** 2;
      const inHead = e <= 1;
      const inBody = y >= body.top && y <= body.bottom && Math.abs(x - cx) <= body.half;
      if (!inHead && !inBody) continue;
      const edge = inHead ? e > 1 - (2.2 * line) / Math.min(head.rx, head.ry) : y - body.top < line || body.bottom - y < line || body.half - Math.abs(x - cx) < line;
      const o = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) px[o + c] = edge && !(inHead && inBody) ? 20 : fill[c]!;
    }
  }
  drawLabel(px, width, height, MOCK_LABEL, { x: Math.round(cx - body.half + 2 * line), y: Math.round(body.top + 4 * line) }, Math.max(1, Math.floor((body.half * 2 - 4 * line) / 24)));
  return new Uint8Array(await sharp(px, { raw: { width, height, channels: 3 } }).png().toBuffer());
}

function drawLabel(px: Buffer, width: number, height: number, text: string, origin?: { x: number; y: number }, cellSize?: number) {
  const cell = cellSize ?? Math.max(1, Math.floor(Math.min(width, height) / 40));
  const textWidth = (text.length * 6 - 1) * cell;
  if (textWidth + 4 * cell > width || 11 * cell > height) return;
  const set = (x: number, y: number, v: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const o = (y * width + x) * 3;
    px[o] = px[o + 1] = px[o + 2] = v;
  };
  const dots: [number, number][] = [];
  [...text].forEach((ch, n) =>
    GLYPHS[ch]?.forEach((row, gy) => [...row].forEach((bit, gx) => bit === '1' && dots.push([(origin?.x ?? 2 * cell) + (n * 6 + gx) * cell, (origin?.y ?? 2 * cell) + gy * cell]))),
  );
  const shadow = Math.max(1, cell >> 2);
  // Shadows first, so no shadow covers a letter.
  for (const [offset, value] of [[shadow, 16], [0, 240]] as const) {
    for (const [x0, y0] of dots) for (let dy = 0; dy < cell; dy++) for (let dx = 0; dx < cell; dx++) set(x0 + dx + offset, y0 + dy + offset, value);
  }
}
