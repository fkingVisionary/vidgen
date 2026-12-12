import { MockStorageProvider } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { SKY_VERSION, drawnFront, setSkyOf, skyRead } from './set-sky.ts';

/**
 * KI-802 (SW-066): what flight reads from the cast's pictures. The depth model's reading is faked here (a depth map
 * drawn to be a roof under a sky, or a room); flight.test.ts tests the measure itself.
 */

const W = 320;
const H = 180;

/** A depth map as the model returns it (a PNG at the picture's size, near = bright): the far plane from the top edge down `sky` of its height. */
async function depthMap(sky: number, channels: 1 | 3 = 1): Promise<Uint8Array> {
  const px = Buffer.alloc(W * H * channels);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.fill(y < Math.round(sky * H) ? 0 : 60 + Math.round((150 * y) / H), (y * W + x) * channels, (y * W + x + 1) * channels);
  return new Uint8Array(await sharp(px, { raw: { width: W, height: H, channels } }).png().toBuffer());
}

/** A drawing on clear paper: boxes of paint ([x0, y0, x1, y1), px). */
async function drawing(boxes: readonly (readonly [number, number, number, number])[]): Promise<Uint8Array> {
  const rgba = Buffer.alloc(200 * 120 * 4);
  for (const [x0, y0, x1, y1] of boxes) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgba.set([200, 30, 30, 255], (y * 200 + x) * 4);
  return new Uint8Array(await sharp(rgba, { raw: { width: 200, height: 120, channels: 4 } }).png().toBuffer());
}

const setup = (sky: number) => {
  const storage = new MockStorageProvider();
  let read = 0;
  let ran = 0;
  const picture = new Uint8Array([1, 2, 3]);
  const args = {
    channelId: 'ch1',
    set: 'set-depot-roof',
    pictureKey: 'library/channels/ch1/set/a.png',
    picture: async () => (read++, picture),
    storage,
    depth: async (p: Uint8Array) => {
      expect(p).toBe(picture);
      ran++;
      return depthMap(sky);
    },
  };
  const notes = async () => (await storage.list('library/channels/ch1/sky/')).map((o) => o.key);
  return { storage, args, reads: () => read, runs: () => ran, notes };
};

describe("a set's open sky, read from its picture (KI-802)", () => {
  it("is measured on the depth model's reading of the picture, whatever the map's own form", async () => {
    expect(await skyRead(new Uint8Array(), () => depthMap(1 / 3))).toEqual({ bottom: 0.333, open: 1 });
    expect(await skyRead(new Uint8Array(), () => depthMap(1 / 3, 3))).toEqual({ bottom: 0.333, open: 1 });
    // A room: nothing at its top edge is the far plane.
    expect(await skyRead(new Uint8Array(), () => depthMap(0))).toBeNull();
  });

  it('is measured once: the measure is a note in the library, and the next render reads the note', async () => {
    const { storage, args, reads, runs, notes } = setup(1 / 3);
    expect(await setSkyOf(args)).toEqual({ sky: { bottom: 0.333, open: 1 }, stored: false });
    expect([reads(), runs()]).toEqual([1, 1]);
    const [note, ...more] = await notes();
    expect(more).toEqual([]);
    expect(note).toMatch(/^library\/channels\/ch1\/sky\/sky-[0-9a-f]{32}\.json$/);
    expect(JSON.parse(Buffer.from(await storage.get(note!)).toString('utf8'))).toEqual({ v: SKY_VERSION, sky: { bottom: 0.333, open: 1 } });
    // The next render: no model run, the picture not read.
    expect(await setSkyOf(args)).toEqual({ sky: { bottom: 0.333, open: 1 }, stored: true });
    expect([reads(), runs()]).toEqual([1, 1]);
  });

  it('a picture that shows no sky is noted too: it is not measured at every render', async () => {
    const { args, runs, notes } = setup(0);
    expect(await setSkyOf(args)).toEqual({ sky: null, stored: false });
    expect(await setSkyOf(args)).toEqual({ sky: null, stored: true });
    expect(runs()).toBe(1);
    expect(await notes()).toHaveLength(1);
  });

  it('is measured again for a picture drawn again, and where its note cannot be read', async () => {
    const { storage, args, runs, notes } = setup(1 / 3);
    await setSkyOf(args);
    expect((await setSkyOf({ ...args, pictureKey: 'library/channels/ch1/set/b.png' })).stored).toBe(false);
    expect(runs()).toBe(2);
    expect(await notes()).toHaveLength(2);
    // Another channel's library is its own.
    expect((await setSkyOf({ ...args, channelId: 'ch2' })).stored).toBe(false);
    expect(runs()).toBe(3);
    for (const key of await notes()) await storage.put(key, '{"v":', { contentType: 'application/json' });
    expect(await setSkyOf(args)).toEqual({ sky: { bottom: 0.333, open: 1 }, stored: false });
    expect(runs()).toBe(4);
    // The note is whole again.
    expect((await setSkyOf(args)).stored).toBe(true);
    expect(runs()).toBe(4);
  });

  it('a note that cannot be written costs the next render its measuring again, never this one its measure', async () => {
    const { storage, args, runs, notes } = setup(1 / 3);
    const put = vi.spyOn(storage, 'put').mockRejectedValueOnce(new Error('the library cannot be written'));
    expect(await setSkyOf(args)).toEqual({ sky: { bottom: 0.333, open: 1 }, stored: false });
    expect(put).toHaveBeenCalledTimes(1);
    expect(await notes()).toEqual([]);
    // The next render measures again, and its note is written.
    expect(await setSkyOf(args)).toEqual({ sky: { bottom: 0.333, open: 1 }, stored: false });
    expect(runs()).toBe(2);
    expect(await notes()).toHaveLength(1);
    expect((await setSkyOf(args)).stored).toBe(true);
    expect(runs()).toBe(2);
  });

  it('a measure that fails stores nothing: the next render measures', async () => {
    const { args, notes } = setup(1 / 3);
    await expect(setSkyOf({ ...args, depth: async () => Promise.reject(new Error('the model could not be opened')) })).rejects.toThrow('the model could not be opened');
    expect(await notes()).toEqual([]);
    expect((await setSkyOf(args)).stored).toBe(false);
  });
});

describe("which way a helicopter's drawing faces, read from its picture (KI-802)", () => {
  it("is its shape's, on the picture's own paint (its alpha): the nose away from the tail", async () => {
    // A cabin at the left, a rotor over it, a boom, a fin: its nose points left.
    const heli = await drawing([
      [20, 40, 100, 110],
      [5, 28, 150, 32],
      [100, 60, 180, 70],
      [170, 35, 185, 80],
    ]);
    expect(await drawnFront(heli)).toBe('left');
    expect(await drawnFront(new Uint8Array(await sharp(heli).flop().png().toBuffer()))).toBe('right');
    // A shape that does not say, and a picture with no clear paper (all of it "drawn"): nothing is said.
    expect(await drawnFront(await drawing([[60, 30, 140, 110]]))).toBeUndefined();
    expect(await drawnFront(new Uint8Array(await sharp(heli).flatten({ background: '#ffffff' }).png().toBuffer()))).toBeUndefined();
  });
});
