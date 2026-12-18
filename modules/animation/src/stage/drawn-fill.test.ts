import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { FILL_CELLS, drawnFill } from './drawn-fill.ts';

/** A picture w × h, opaque where `drawn(x, y)` says, see-through elsewhere. */
async function png(w: number, h: number, drawn: (x: number, y: number) => number): Promise<Uint8Array> {
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.writeUInt32BE(0x20406000 | Math.round(255 * drawn(x, y)), (y * w + x) * 4);
  return new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}

describe('what a picture draws, as a grid of its opacity (CLOSE-2, KI-847)', () => {
  it('a picture drawn on its left half only: those cells full, the rest empty, half the grid in all', async () => {
    const f = await drawnFill(await png(128, 96, (x) => (x < 64 ? 1 : 0)));
    expect([f.cols, f.rows]).toEqual([FILL_CELLS, FILL_CELLS]);
    for (let k = 0; k < FILL_CELLS * FILL_CELLS; k++) expect(f.cells[k]).toBe(k % FILL_CELLS < FILL_CELLS / 2 ? 1 : 0);
    expect(f.total).toBe((FILL_CELLS * FILL_CELLS) / 2);
  });

  it('every pixel counted once, by its opacity, whatever the size; a picture with no alpha is drawn all over', async () => {
    // 50 wide does not divide into 32 cells: the cells still average every pixel; half opacity reads as half.
    const half = await drawnFill(await png(50, 40, () => 128 / 255));
    for (const c of half.cells) expect(c).toBeCloseTo(128 / 255, 9);
    const solid = await drawnFill(new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#808080' } }).jpeg().toBuffer()));
    expect(solid.total).toBe(FILL_CELLS * FILL_CELLS);
  });

  it('a picture smaller than the grid leaves no cell unread: each takes the pixel under its middle', async () => {
    // 16 × 10 pixels, drawn on its top-left quarter: the grid's top-left quarter reads full, the rest empty.
    const f = await drawnFill(await png(16, 10, (x, y) => (x < 8 && y < 5 ? 1 : 0)));
    for (let k = 0; k < FILL_CELLS * FILL_CELLS; k++) {
      const top = Math.floor(k / FILL_CELLS) < FILL_CELLS / 2;
      expect(f.cells[k]).toBe(top && k % FILL_CELLS < FILL_CELLS / 2 ? 1 : 0);
    }
    expect(f.total).toBe((FILL_CELLS * FILL_CELLS) / 4);
  });
});
