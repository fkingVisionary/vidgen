import { MockStorageProvider } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { setPiecesOf, setRasterOf, type SetVision } from './set-pieces.ts';
import type { SetSurfaces, Solid, Stand } from './surfaces.ts';

/**
 * KI-787: a set's pieces for a render, cut once per picture. The models' reading is faked here (a mask and a depth map
 * drawn to match the picture); pieces.test.ts tests the cut itself.
 */

const W = 320;
const H = 180;
const COURT: Stand = { y: 0.7, x0: 0.05, x1: 0.95, person: 0.4 };
const DOCK: Solid = { label: 'the dock', y: 0.9, x0: 0.1, x1: 0.4 };
const court: SetSurfaces = { floorY: 0.7, surfaces: [], keepClear: [], stand: COURT, floors: [], solids: [DOCK] };
/** The dock in the picture's pixels. */
const BOX = { x0: 32, y0: 99, x1: 128, y1: 162 };
const inBox = (x: number, y: number) => x >= BOX.x0 && x < BOX.x1 && y >= BOX.y0 && y < BOX.y1;

/** The set's picture: a different colour at every pixel. */
async function picture(): Promise<Uint8Array> {
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgb.set([x % 256, y, (x * 7 + y * 3) % 256], (y * W + x) * 3);
  return new Uint8Array(await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer());
}

/** The models' reading of it: the dock a thing (in the mask's alpha) and near; the floor nearer further down. */
function vision(calls: string[]): SetVision {
  return {
    mask: async () => {
      calls.push('mask');
      const rgba = Buffer.alloc(W * H * 4);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgba.set([0, 0, 0, inBox(x, y) ? 255 : 0], (y * W + x) * 4);
      return new Uint8Array(await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer());
    },
    depth: async () => {
      calls.push('depth');
      const grey = Buffer.alloc(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) grey[y * W + x] = inBox(x, y) ? 220 : Math.round((255 * y) / H);
      return new Uint8Array(await sharp(grey, { raw: { width: W, height: H, channels: 1 } }).png().toBuffer());
    },
  };
}

const setup = async () => {
  const storage = new MockStorageProvider();
  const pic = await picture();
  const calls: string[] = [];
  let read = 0;
  const args = { channelId: 'ch1', set: 'court', pictureKey: 'library/channels/ch1/set/a.png', picture: async () => (read++, pic), surfaces: court, storage, aspect: 16 / 9, vision: vision(calls) };
  return { storage, pic, calls, reads: () => read, args };
};

describe("a set's pieces for a render (KI-787)", () => {
  it('reads the picture as the cut does: its pixels, the mask and the depth map at its size', async () => {
    const { pic } = await setup();
    const r = await setRasterOf(pic, vision([]));
    expect([r.width, r.height, r.rgba.length, r.object.length, r.depth.length]).toEqual([W, H, W * H * 4, W * H, W * H]);
    expect([r.object[100 * W + 40], r.object[10 * W + 40], r.depth[100 * W + 40], r.depth[10 * W + 40]]).toEqual([255, 0, 220, 14]);
    expect([...r.rgba.slice((100 * W + 40) * 4, (100 * W + 40) * 4 + 4)]).toEqual([40, 100, (40 * 7 + 300) % 256, 255]);
  });

  it('is cut once: its picture in the library, where it is in the frame, the set’s own pixels; the next render reads the note', async () => {
    const { storage, pic, calls, reads, args } = await setup();
    const got = await setPiecesOf(args);
    expect(got.stored).toBe(false);
    expect(got.notes).toEqual([]);
    expect(calls).toEqual(['mask', 'depth']);
    expect(got.pieces).toHaveLength(1);
    const [p] = got.pieces;
    expect(p!.sprite).toMatch(/^pieces\/court\/1-the-dock-[0-9a-f]{8}\.png$/);
    expect(p!.solid).toEqual(DOCK);
    expect(p!.floor).toBeNull();
    expect(p!.box).toEqual({ x0: BOX.x0 / W, y0: BOX.y0 / H, x1: BOX.x1 / W, y1: BOX.y1 / H });
    const key = got.files.get(p!.sprite)!;
    expect(key).toMatch(/^library\/channels\/ch1\/pieces\/[0-9a-f]{32}\.png$/);
    // Its picture: the set's pixels in the box, all of them the dock's.
    const { data, info } = await sharp(await storage.get(key)).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([BOX.x1 - BOX.x0, BOX.y1 - BOX.y0, 4]);
    const set = await sharp(pic).ensureAlpha().raw().toBuffer();
    for (let y = 0; y < info.height; y++)
      for (let x = 0; x < info.width; x++) {
        const o = (y * info.width + x) * 4;
        const g = ((y + BOX.y0) * W + (x + BOX.x0)) * 4;
        expect([...data.subarray(o, o + 4)]).toEqual([...set.subarray(g, g + 3), 255]);
      }
    // The next render: the note read, no model run, the picture not read, the same pieces.
    const again = await setPiecesOf(args);
    expect(again.stored).toBe(true);
    expect(calls).toHaveLength(2);
    expect(reads()).toBe(1);
    expect(again.pieces).toEqual(got.pieces);
    expect(again.files).toEqual(got.files);
  });

  it('is cut again for a picture drawn again, a set read again, or a note that cannot be read', async () => {
    const { storage, calls, args } = await setup();
    await setPiecesOf(args);
    await setPiecesOf({ ...args, pictureKey: 'library/channels/ch1/set/b.png' });
    expect(calls).toHaveLength(4);
    await setPiecesOf({ ...args, surfaces: { ...court, solids: [{ ...DOCK, x1: 0.39 }] } });
    expect(calls).toHaveLength(6);
    const notes = (await storage.list('library/channels/ch1/pieces/')).filter((o) => o.key.endsWith('.json'));
    expect(notes).toHaveLength(3);
    for (const n of notes) await storage.put(n.key, '{"v":', { contentType: 'application/json' });
    const got = await setPiecesOf(args);
    expect(got.stored).toBe(false);
    expect(got.pieces).toHaveLength(1);
    expect(calls).toHaveLength(8);
  });

  it('runs no model and stores nothing where no solid thing is worth a piece', async () => {
    const { storage, calls, reads, args } = await setup();
    const got = await setPiecesOf({ ...args, surfaces: { ...court, solids: [{ label: 'the desk', y: 0.71, x0: 0.4, x1: 0.5 }] } });
    expect(got).toEqual({ pieces: [], files: new Map(), notes: [], stored: false });
    expect(await setPiecesOf({ ...args, surfaces: null })).toEqual(got);
    expect([calls, reads(), await storage.list('library/')]).toEqual([[], 0, []]);
  });

  it('says why a solid thing has no piece, and keeps that too', async () => {
    const { calls, args } = await setup();
    const table: Solid = { label: 'the table', y: 0.9, x0: 0.6, x1: 0.9 };
    const got = await setPiecesOf({ ...args, surfaces: { ...court, solids: [DOCK, table] } });
    expect(got.pieces.map((p) => p.solid.label)).toEqual(['the dock']);
    expect(got.notes).toEqual(['the table: no piece, not seen at its foot (0% of the band there is a thing)']);
    const again = await setPiecesOf({ ...args, surfaces: { ...court, solids: [DOCK, table] } });
    expect([again.stored, again.notes, calls.length]).toEqual([true, got.notes, 2]);
  });
});
