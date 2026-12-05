import sharp from 'sharp';

/**
 * The presenter's presentation on a picture (moved here from packaging.ts by THUMB-1, unchanged): his vector file
 * rasterised at a size, the sticker halo of SW-013 under him, and the box of his ink.
 */

/**
 * The sticker halo (SW-013) as the presenter's renders draw it (the mascot rig's HALO): the art's alpha blurred by 0.6
 * of the halo width, the halo width being 1/85 of the art's canvas width, cut at 6/255 with a steep ramp, flooded
 * white, under the art; drawn only when the backdrop behind the figure is near-black (mean Rec. 709 luma ≤ 40).
 * A presentation effect: the vector file itself is never changed.
 */
export const STICKER_HALO = { canvasWidthsPerHalo: 85, blurOfWidth: 0.6, cut: 6 / 255, slope: 30, nearBlackLuma: 40 } as const;

/** The mean Rec. 709 luma (0..255) of RGBA pixels, weighted by their alpha over black (as the presenter's renders measure a backdrop). */
export function meanLuma(rgba: ArrayLike<number>): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    sum += ((0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!) * rgba[i + 3]!) / 255;
    n++;
  }
  return n ? sum / n : 0;
}

/** The vector file rasterised at a canvas height (its whole canvas, transparent around the figure): never generated, redrawn or edited. */
export async function rasterisedVector(svg: Uint8Array, canvasHeight: number): Promise<{ data: Buffer; width: number; height: number }> {
  const intrinsic = (await sharp(svg).metadata()).height ?? canvasHeight;
  const { data, info } = await sharp(svg, { density: (72 * canvasHeight) / intrinsic }).png().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * The art with the sticker halo under it, on the same canvas. Each step is its own pass: sharp runs a pipeline's
 * operations in its own fixed order (a cut before a blur), and the halo needs the blur first.
 */
export async function haloed(png: Buffer, width: number, height: number): Promise<Buffer> {
  const sigma = Math.max(0.3, (width / STICKER_HALO.canvasWidthsPerHalo) * STICKER_HALO.blurOfWidth);
  const alpha = await sharp(png).ensureAlpha().extractChannel(3).toColourspace('b-w').raw().toBuffer();
  const grown = await sharp(alpha, { raw: { width, height, channels: 1 } }).blur(sigma).toColourspace('b-w').raw().toBuffer();
  if (grown.length !== width * height) throw new Error(`the halo's mask has ${grown.length} bytes for ${width}×${height}`);
  const cut = STICKER_HALO.cut * 255;
  for (let i = 0; i < grown.length; i++) grown[i] = Math.max(0, Math.min(255, Math.round(STICKER_HALO.slope * (grown[i]! - cut))));
  const white = await sharp({ create: { width, height, channels: 3, background: '#FFFFFF' } }).joinChannel(grown, { raw: { width, height, channels: 1 } }).png().toBuffer();
  return sharp(white).composite([{ input: png }]).png().toBuffer();
}

/** The box of the pixels that are not transparent. */
export async function opaqueBox(png: Buffer): Promise<{ left: number; top: number; width: number; height: number }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let [x0, y0, x1, y1] = [info.width, info.height, -1, -1];
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3]! > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? { left: 0, top: 0, width: info.width, height: info.height } : { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

