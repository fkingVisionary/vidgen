import sharp from 'sharp';

/**
 * Keys a drawing out of its plain white background (Revision 1 R2): exact
 * for line art, pure pixel work (no model). Near-white pixels (every channel
 * above the threshold) connected to the image's border are background; they
 * are flood-filled from all four edges and made transparent. White inside
 * the drawing (an eye, a collar, a page — anything enclosed by the outline)
 * is never reached by the fill and stays opaque. A foreground pixel touching
 * the background gets a softened alpha (a 1-px anti-aliased edge), and the
 * result is trimmed to the opaque part.
 */

export interface KeyoutBox {
  /** Where the trimmed sprite sat in the input image (pixels). */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface KeyoutResult {
  /** RGBA PNG, trimmed to the sprite. */
  png: Uint8Array;
  bbox: KeyoutBox;
  /** The input's size. */
  source: { width: number; height: number };
}

export interface KeyoutOptions {
  /** A pixel is near-white when every channel is above this (default 225). */
  threshold?: number;
}

export class KeyoutEmptyError extends Error {
  constructor() {
    super('Nothing left after keying out the white background: the image is blank');
    this.name = 'KeyoutEmptyError';
  }
}

/** Alpha lost per background neighbour (of four) on an edge pixel. */
const EDGE_STEP = 40;

export async function keyoutWhite(image: Uint8Array, opts: KeyoutOptions = {}): Promise<KeyoutResult> {
  const threshold = opts.threshold ?? 225;
  const { data, info } = await sharp(image).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const n = W * H;
  const bg = new Uint8Array(n);
  const light = (i: number) => data[i * 3]! > threshold && data[i * 3 + 1]! > threshold && data[i * 3 + 2]! > threshold;
  const stack: number[] = [];
  const push = (i: number) => {
    if (!bg[i] && light(i)) {
      bg[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < W; x++) {
    push(x);
    push((H - 1) * W + x);
  }
  for (let y = 0; y < H; y++) {
    push(y * W);
    push(y * W + W - 1);
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (i >= W) push(i - W);
    if (i < n - W) push(i + W);
  }

  const out = Buffer.alloc(n * 4);
  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < n; i++) {
    out[i * 4] = data[i * 3]!;
    out[i * 4 + 1] = data[i * 3 + 1]!;
    out[i * 4 + 2] = data[i * 3 + 2]!;
    if (bg[i]) continue; // alpha 0
    const x = i % W;
    const y = (i / W) | 0;
    const touching = (x > 0 && bg[i - 1] ? 1 : 0) + (x < W - 1 && bg[i + 1] ? 1 : 0) + (i >= W && bg[i - W] ? 1 : 0) + (i < n - W && bg[i + W] ? 1 : 0);
    out[i * 4 + 3] = 255 - touching * EDGE_STEP;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX < 0) throw new KeyoutEmptyError();
  const bbox = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } })
    .extract({ left: bbox.x, top: bbox.y, width: bbox.width, height: bbox.height })
    .png()
    .toBuffer();
  return { png: new Uint8Array(png), bbox, source: { width: W, height: H } };
}
