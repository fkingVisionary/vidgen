import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { KeyoutEmptyError, keyoutWhite } from './keyout.ts';

/**
 * The white-background keyout on generated line art: a cartoon "head" — a
 * black wobbly-free outline around a white face (enclosed white that must
 * survive) with a red body — on plain white, plus off-white JPEG-like noise
 * in the background that the threshold must still treat as background.
 */

async function drawing(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="160">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <rect x="0" y="0" width="30" height="30" fill="#f0f0ee"/>
    <circle cx="100" cy="60" r="40" fill="#ffffff" stroke="#000000" stroke-width="6"/>
    <circle cx="88" cy="55" r="4" fill="#000000"/>
    <rect x="80" y="103" width="40" height="40" fill="#cc2222" stroke="#000000" stroke-width="4"/>
  </svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

async function alphaAt(png: Uint8Array, x: number, y: number): Promise<number> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  expect(info.channels).toBe(4);
  return data[(y * info.width + x) * 4 + 3]!;
}

describe('keyoutWhite', () => {
  it('removes the border-connected white, keeps enclosed white, softens the edge and trims', async () => {
    const r = await keyoutWhite(await drawing());
    expect(r.source).toEqual({ width: 200, height: 160 });
    // The outline circle spans x 57..143, y 17..103; the body to y 145.
    expect(r.bbox.x).toBeGreaterThanOrEqual(55);
    expect(r.bbox.x).toBeLessThanOrEqual(58);
    expect(r.bbox.y).toBeGreaterThanOrEqual(15);
    expect(r.bbox.y).toBeLessThanOrEqual(18);
    expect(r.bbox.x + r.bbox.width).toBeGreaterThanOrEqual(142);
    expect(r.bbox.x + r.bbox.width).toBeLessThanOrEqual(146);
    expect(r.bbox.y + r.bbox.height).toBeGreaterThanOrEqual(144);
    expect(r.bbox.y + r.bbox.height).toBeLessThanOrEqual(147);

    const meta = await sharp(r.png).metadata();
    expect(meta.format).toBe('png');
    expect([meta.width, meta.height]).toEqual([r.bbox.width, r.bbox.height]);
    expect(meta.channels).toBe(4);

    // The white face inside the outline survives, fully opaque and still white.
    const fx = 110 - r.bbox.x;
    const fy = 70 - r.bbox.y;
    expect(await alphaAt(r.png, fx, fy)).toBe(255);
    const { data, info } = await sharp(r.png).raw().toBuffer({ resolveWithObject: true });
    const o = (fy * info.width + fx) * 4;
    expect([data[o], data[o + 1], data[o + 2]]).toEqual([255, 255, 255]);
    // Background beside the body (inside the bbox, outside the drawing) is transparent.
    expect(await alphaAt(r.png, 60 - r.bbox.x, 140 - r.bbox.y)).toBe(0);
    // The red body is opaque.
    expect(await alphaAt(r.png, 100 - r.bbox.x, 125 - r.bbox.y)).toBe(255);
    // Some edge pixels are softened (neither 0 nor 255).
    let soft = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! > 0 && data[i]! < 255) soft++;
    expect(soft).toBeGreaterThan(0);
  });

  it('treats off-white (above the threshold) as background, and darker as subject', async () => {
    const r = await keyoutWhite(await drawing());
    // The #f0f0ee square in the corner is near-white: keyed out, so the bbox does not start at 0,0.
    expect(r.bbox.x).toBeGreaterThan(30);
    const strict = await keyoutWhite(await drawing(), { threshold: 245 });
    expect(strict.bbox.x).toBe(0);
    expect(strict.bbox.y).toBe(0);
  });

  it('refuses a blank image', async () => {
    const blank = new Uint8Array(await sharp({ create: { width: 32, height: 32, channels: 3, background: '#ffffff' } }).png().toBuffer());
    await expect(keyoutWhite(blank)).rejects.toBeInstanceOf(KeyoutEmptyError);
  });
});
