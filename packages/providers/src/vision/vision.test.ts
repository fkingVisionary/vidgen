import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { VisionModelMissingError, cutout, estimateDepth, visionModelPath, visionModelsAvailable } from './index.ts';

/**
 * Real local inference (CPU, free) on a small generated image. The models
 * are files (scripts/fetch-vision-models.sh); without them these tests skip
 * with a message instead of failing.
 */

const available = visionModelsAvailable();
for (const [model, ok] of Object.entries(available)) {
  if (!ok) console.warn(`[vision tests] skipping ${model}: ${visionModelPath(model as 'depth' | 'cutout')} is missing — run scripts/fetch-vision-models.sh`);
}

/** The skip reason, in the suite's name so every reporter shows it. */
const missing = (model: 'depth' | 'cutout') => (available[model] ? '' : ` — SKIPPED: ${visionModelPath(model)} is missing; run scripts/fetch-vision-models.sh`);

/** A near object (a bright disc low in the frame) over a far, hazy backdrop. */
async function scene(width: number, height: number): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9db7d5"/><stop offset="1" stop-color="#d9c9a3"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#sky)"/>
    <rect y="${height * 0.7}" width="100%" height="${height * 0.3}" fill="#6b5a3a"/>
    <circle cx="${width / 2}" cy="${height * 0.62}" r="${height * 0.25}" fill="#b03a2e"/>
  </svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

describe('vision models directory', () => {
  it('names a missing model and how to get it', async () => {
    await expect(estimateDepth(await scene(64, 48), { modelsDir: '/nonexistent/vision' })).rejects.toThrow(VisionModelMissingError);
    await expect(estimateDepth(await scene(64, 48), { modelsDir: '/nonexistent/vision' })).rejects.toThrow(/fetch-vision-models\.sh/);
  });
});

describe.skipIf(!available.depth)(`estimateDepth (Depth Anything V2 Small)${missing('depth')}`, () => {
  it('returns an 8-bit greyscale PNG of the input size, the near object brighter than the sky', async () => {
    const img = await scene(320, 180);
    const depth = await estimateDepth(img);
    const meta = await sharp(depth).metadata();
    expect([meta.format, meta.width, meta.height, meta.channels, meta.depth]).toEqual(['png', 320, 180, 1, 'uchar']);
    // (A one-channel PNG decodes to three channels: read the first.)
    const data = await sharp(depth).extractChannel(0).raw().toBuffer();
    expect(data.length).toBe(320 * 180);
    const at = (x: number, y: number) => data[y * 320 + x]!;
    expect(at(160, 112)).toBeGreaterThan(at(160, 10) + 40); // disc vs sky
    expect(data.reduce((m, v) => Math.max(m, v), 0)).toBeGreaterThan(200);
    // Same input, same map (the session is reused).
    expect(Buffer.from(await estimateDepth(img)).equals(Buffer.from(depth))).toBe(true);
  }, 60_000);

  it('serialises concurrent calls and keeps each input its own size', async () => {
    const [a, b] = await Promise.all([estimateDepth(await scene(96, 64)), estimateDepth(await scene(64, 96))]);
    expect([(await sharp(a).metadata()).width, (await sharp(b).metadata()).width]).toEqual([96, 64]);
  }, 60_000);

  it('refuses bytes that are not an image', async () => {
    await expect(estimateDepth(new TextEncoder().encode('not an image'))).rejects.toThrow(/Not a readable image/);
  });
});

describe.skipIf(!available.cutout)(`cutout (BiRefNet_lite)${missing('cutout')}`, () => {
  it('returns an RGBA PNG of the input size, the subject opaque and the corner transparent', async () => {
    const out = await cutout(await scene(160, 96));
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height, meta.channels, meta.hasAlpha]).toEqual(['png', 160, 96, 4, true]);
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const alpha = (x: number, y: number) => data[(y * 160 + x) * 4 + 3]!;
    expect(alpha(80, 60)).toBeGreaterThan(200); // the disc
    expect(alpha(4, 4)).toBeLessThan(50); // the sky
  }, 120_000);
});
