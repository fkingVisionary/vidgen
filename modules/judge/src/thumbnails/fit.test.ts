import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { THUMBNAIL_MAX_BYTES, fitThumbnail } from './fit.ts';

/** A 1280×720 PNG of noise: heavier than any painted scene (noise does not compress), so well over the limit. */
async function heavyPng(): Promise<Uint8Array> {
  const width = 1280;
  const height = 720;
  const raw = randomBytes(width * height * 4);
  for (let i = 3; i < raw.length; i += 4) raw[i] = 255;
  return new Uint8Array(await sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer());
}

describe('a thumbnail the platform takes (KI-931)', () => {
  it('leaves a thumbnail within the limit as it is, byte for byte', async () => {
    const png = new Uint8Array(await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#224466' } }).png().toBuffer());
    const fitted = await fitThumbnail(png);
    expect(fitted.bytes).toBe(png);
    expect(fitted).toMatchObject({ mimeType: 'image/png', ext: 'png' });
    expect(await fitThumbnail(png, 'image/jpeg')).toMatchObject({ mimeType: 'image/jpeg', ext: 'jpg' });
  });

  it('makes a 3 MB PNG a JPEG under the limit, the same picture size', async () => {
    const png = await heavyPng();
    expect(png.byteLength).toBeGreaterThan(3_000_000);
    const fitted = await fitThumbnail(png);
    expect(fitted).toMatchObject({ mimeType: 'image/jpeg', ext: 'jpg' });
    expect(fitted.bytes.byteLength).toBeLessThanOrEqual(THUMBNAIL_MAX_BYTES);
    expect(THUMBNAIL_MAX_BYTES).toBeLessThan(2 * 1024 * 1024);
    const meta = await sharp(fitted.bytes).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 1280, height: 720 });
  });

  it('steps down to quality 80 when quality 90 is still too heavy', async () => {
    const png = await heavyPng();
    const at90 = (await sharp(png).jpeg({ quality: 90, mozjpeg: true }).toBuffer()).byteLength;
    const at80 = (await sharp(png).jpeg({ quality: 80, mozjpeg: true }).toBuffer()).byteLength;
    expect(at80).toBeLessThan(at90);
    // A limit between the two: quality 90 does not fit it, quality 80 does.
    const fitted = await fitThumbnail(png, 'image/png', Math.round((at80 + at90) / 2));
    expect(fitted.bytes.byteLength).toBe(at80);
    expect(fitted.mimeType).toBe('image/jpeg');
  });

  it('fails on bytes that are no picture, so the caller can say so', async () => {
    await expect(fitThumbnail(new Uint8Array(randomBytes(64)), 'image/png', 10)).rejects.toThrow();
  });
});
