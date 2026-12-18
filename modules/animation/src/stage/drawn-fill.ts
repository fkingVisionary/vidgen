import sharp from 'sharp';
import type { DrawnFill } from './closeups.ts';

/** A picture's fill is kept as a grid of this many cells each way (CLOSE-2, KI-847). */
export const FILL_CELLS = 32;

/**
 * What a picture draws (CLOSE-2, KI-847, closeups.ts): its opacity averaged over each of FILL_CELLS × FILL_CELLS cells
 * of the whole picture, as the stage draws it (stretched to the prop's box), every pixel counted once; a cell of a
 * picture smaller than the grid that no pixel starts in reads the pixel under its middle.
 */
export async function drawnFill(bytes: Uint8Array): Promise<DrawnFill> {
  const { data, info } = await sharp(bytes).ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const sums = new Float64Array(FILL_CELLS * FILL_CELLS);
  const counts = new Float64Array(FILL_CELLS * FILL_CELLS);
  for (let y = 0; y < height; y++) {
    const r = Math.min(FILL_CELLS - 1, Math.floor((y * FILL_CELLS) / height));
    for (let x = 0; x < width; x++) {
      const k = r * FILL_CELLS + Math.min(FILL_CELLS - 1, Math.floor((x * FILL_CELLS) / width));
      sums[k] = sums[k]! + data[y * width + x]! / 255;
      counts[k] = counts[k]! + 1;
    }
  }
  // A picture smaller than the grid: a cell no pixel starts in takes the one its middle falls in.
  const at = (k: number) => {
    const x = Math.min(width - 1, Math.floor((((k % FILL_CELLS) + 0.5) * width) / FILL_CELLS));
    const y = Math.min(height - 1, Math.floor(((Math.floor(k / FILL_CELLS) + 0.5) * height) / FILL_CELLS));
    return data[y * width + x]! / 255;
  };
  const cells = Array.from(sums, (v, k) => (counts[k] ? v / counts[k]! : at(k)));
  return { cols: FILL_CELLS, rows: FILL_CELLS, cells, total: cells.reduce((a, b) => a + b, 0) };
}
