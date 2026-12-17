import sharp from 'sharp';

/**
 * Whether a picture is the very place another picture shows (KI-836): a place the story changes (its glass broken,
 * its doors blown open) is painted again from its own picture, and the new picture must keep the view, the layout and
 * the light, changed only where the story changed it. Both pictures are read in grey at SAME_PLACE_GRID cells (a cell
 * the mean of its pixels) and compared by their correlation, the best of the shifts of up to SAME_PLACE_SHIFT cells
 * (an edit may move the view a little). A local change (a pane broken, a door blown open) or a new grade keeps the
 * likeness high; a picture painted afresh (another view, another layout) does not.
 *
 * Calibrated on story 1's sets (2026-12-17): the roof against its night and beacon copies 0.97; against itself with
 * 5–20% of the frame painted over, regraded, moved 2–4% and scaled 4–8%: 0.53–0.95; any two of its 12 other places at
 * most 0.46 (median 0.15). The bar lies between: SAME_PLACE_MIN.
 */
export const SAME_PLACE_GRID = { width: 48, height: 27 } as const;
export const SAME_PLACE_SHIFT = 2;
export const SAME_PLACE_MIN = 0.5;

/** A picture in grey at the grid's cells, each the mean of the pixels it covers. */
export async function placeCells(bytes: Uint8Array): Promise<Float64Array> {
  const { data, info } = await sharp(bytes).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = SAME_PLACE_GRID;
  const sum = new Float64Array(W * H);
  const count = new Float64Array(W * H);
  const ch = info.channels;
  for (let y = 0; y < info.height; y++) {
    const cy = Math.min(H - 1, Math.floor((y * H) / info.height));
    for (let x = 0; x < info.width; x++) {
      const c = cy * W + Math.min(W - 1, Math.floor((x * W) / info.width));
      sum[c]! += data[(y * info.width + x) * ch]!;
      count[c]! += 1;
    }
  }
  for (let k = 0; k < sum.length; k++) sum[k] = count[k] ? sum[k]! / count[k]! : 0;
  return sum;
}

/** The correlation of two grids where `b` is moved by (dx, dy) cells (their overlap only). */
function correlation(a: Float64Array, b: Float64Array, dx: number, dy: number): number {
  const { width: W, height: H } = SAME_PLACE_GRID;
  let n = 0;
  let sa = 0;
  let sb = 0;
  for (let y = Math.max(0, dy); y < H + Math.min(0, dy); y++) {
    for (let x = Math.max(0, dx); x < W + Math.min(0, dx); x++) {
      sa += a[y * W + x]!;
      sb += b[(y - dy) * W + (x - dx)]!;
      n++;
    }
  }
  if (!n) return 0;
  const ma = sa / n;
  const mb = sb / n;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let y = Math.max(0, dy); y < H + Math.min(0, dy); y++) {
    for (let x = Math.max(0, dx); x < W + Math.min(0, dx); x++) {
      const va = a[y * W + x]! - ma;
      const vb = b[(y - dy) * W + (x - dx)]! - mb;
      ab += va * vb;
      aa += va * va;
      bb += vb * vb;
    }
  }
  const d = Math.sqrt(aa * bb);
  return d > 0 ? ab / d : 0;
}

/** How alike two pictures of a place are (1: the same picture; see SAME_PLACE_MIN). */
export async function placeLikeness(picture: Uint8Array, before: Uint8Array): Promise<number> {
  const [a, b] = await Promise.all([placeCells(picture), placeCells(before)]);
  let best = -1;
  for (let dy = -SAME_PLACE_SHIFT; dy <= SAME_PLACE_SHIFT; dy++) for (let dx = -SAME_PLACE_SHIFT; dx <= SAME_PLACE_SHIFT; dx++) best = Math.max(best, correlation(a, b, dx, dy));
  return Math.round(best * 1000) / 1000;
}

/** The reason a picture painted from a place's own picture fails, or none. */
export async function samePlaceChecks(picture: Uint8Array, before: Uint8Array): Promise<{ likeness: number; problems: string[] }> {
  const likeness = await placeLikeness(picture, before);
  return {
    likeness,
    problems: likeness < SAME_PLACE_MIN ? [`the picture is not the place in the reference picture (likeness ${likeness.toFixed(2)}, at least ${SAME_PLACE_MIN} wanted): paint the very same view, layout, colours and light again, changed only as told`] : [],
  };
}
