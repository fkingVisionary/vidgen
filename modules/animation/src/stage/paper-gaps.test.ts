import { MockStorageProvider } from '@docengine/providers';
import type { DepthReader } from '@docengine/providers/vision';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { paperGapsNote } from './job.ts';
import { drawingGapsOf, gapsNoteKey } from './paper-gaps.ts';

/**
 * KI-725: a drawing's paper gaps cleared once and kept in the library. The depth model is faked (a map drawn to match
 * the picture: the paper far, the person near, the loop's paper read as given); storage is MOCK (in memory).
 */

const W = 220;
const H = 300;
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
const INK = [0, 0, 0, 255] as const;
const BLUE = [34, 85, 170, 255] as const;
const PAPER = [255, 255, 255, 255] as const;
/** The paper inside the loop of the arm. */
const LOOP: Box = [150, 104, 176, 226];
const CHANNEL = 'ch-1';
const DRAWING = 'library/channels/ch-1/cast/robber/base.png';

/** A person whose arm makes a loop with the body, paper inside it. */
async function person(): Promise<Uint8Array> {
  const px = new Uint8Array(W * H * 4);
  const fill = ([x0, y0, x1, y1]: Box, c: readonly number[]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.set(c, (y * W + x) * 4);
  };
  const box = ([x0, y0, x1, y1]: Box, c: readonly number[]) => {
    fill([x0, y0, x1, y1], INK);
    fill([x0 + 4, y0 + 4, x1 - 4, y1 - 4], c);
  };
  box([60, 60, 154, 280], BLUE); // the body
  box([146, 80, 204, 250], PAPER); // the loop
  box([176, 80, 204, 250], BLUE); // the arm
  box([146, 80, 204, 104], BLUE); // the shoulder
  box([146, 226, 204, 250], BLUE); // the hand
  return new Uint8Array(await sharp(Buffer.from(px), { raw: { width: W, height: H, channels: 4 } }).png().toBuffer());
}

/** The fake depth model: the paper at 30, the person at 200, the loop's paper at `loop`. Counts its calls. */
function depth(loop: number, calls = { n: 0 }): DepthReader {
  return async (picture) => {
    calls.n++;
    const meta = await sharp(picture).metadata();
    const cw = meta.width!;
    const ch = meta.height!;
    const m = (cw - W) / 2;
    const grey = Buffer.alloc(cw * ch, 30);
    const put = ([x0, y0, x1, y1]: Box, v: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) grey[(y + m) * cw + x + m] = v;
    };
    put([60, 60, 204, 280], 200);
    put(LOOP, loop);
    return new Uint8Array(await sharp(grey, { raw: { width: cw, height: ch, channels: 1 } }).png().toBuffer());
  };
}

const never = async (): Promise<Uint8Array> => {
  throw new Error('the drawing was fetched');
};

describe('a drawing with its paper gaps cleared, kept in the library (KI-725)', () => {
  it('reads a drawing once: the cleared copy and a note are stored, and the next render reads the note', async () => {
    const storage = new MockStorageProvider();
    const puts = vi.spyOn(storage, 'put');
    const bytes = await person();
    const calls = { n: 0 };
    const first = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(30, calls) });
    expect(first).toMatchObject({ cleared: 1, stored: false, read: true });
    expect(first.key).toMatch(/^library\/channels\/ch-1\/gaps\/[0-9a-f]{32}\.png$/);
    expect(calls.n).toBe(1);
    // The copy stored is the one returned, the loop cleared in it.
    const stored = await storage.get(first.key);
    expect(Buffer.from(stored).equals(Buffer.from(first.bytes!))).toBe(true);
    const { data } = await sharp(stored).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(data[(160 * W + 160) * 4 + 3]).toBe(0);
    // Both kept in the channel's library.
    expect(puts.mock.calls.map(([key, , o]) => [key, o.metadata])).toEqual([
      [first.key, { library: CHANNEL, kind: 'paper-gaps' }],
      [gapsNoteKey(CHANNEL, DRAWING), { library: CHANNEL, kind: 'paper-gaps' }],
    ]);
    const note = JSON.parse(Buffer.from(await storage.get(gapsNoteKey(CHANNEL, DRAWING))).toString('utf8'));
    expect(note).toMatchObject({ from: DRAWING, key: first.key, cleared: [{ x0: 150, y0: 104, x1: 175, y1: 225, area: 26 * 122 }], regions: 1 });

    const again = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: never, storage, depth: depth(30, calls) });
    expect(again).toEqual({ key: first.key, bytes: null, cleared: 1, stored: true, read: false });
    expect(calls.n).toBe(1);
  });

  it('draws a drawing as it is where nothing was cleared, and notes that too', async () => {
    const storage = new MockStorageProvider();
    const bytes = await person();
    // The loop's paper read about as near as the arm round it: kept.
    const first = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190) });
    expect(first).toMatchObject({ key: DRAWING, cleared: 0, stored: false, read: true });
    expect(first.bytes).toBe(bytes);
    expect(await storage.list(`library/channels/${CHANNEL}/gaps/`)).toHaveLength(1);
    const again = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: never, storage, depth: depth(190) });
    expect(again).toEqual({ key: DRAWING, bytes: null, cleared: 0, stored: true, read: false });
  });

  it('reads a drawing again where its cleared copy is gone or its note cannot be read', async () => {
    const storage = new MockStorageProvider();
    const bytes = await person();
    const calls = { n: 0 };
    const first = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(30, calls) });
    await storage.delete(first.key);
    const gone = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(30, calls) });
    expect(gone).toMatchObject({ key: first.key, cleared: 1, stored: false, read: true });
    expect(await storage.head(first.key)).not.toBeNull();
    expect(calls.n).toBe(2);

    await storage.put(gapsNoteKey(CHANNEL, DRAWING), 'not a note', { contentType: 'application/json' });
    const unreadable = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(30, calls) });
    expect(unreadable).toMatchObject({ key: first.key, cleared: 1, stored: false });
    expect(calls.n).toBe(3);
    // The note is written again, and read the next time.
    const next = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: never, storage, depth: depth(30, calls) });
    expect(next.stored).toBe(true);
  });

  it("names a drawing's note from the drawing, per channel", () => {
    expect(gapsNoteKey(CHANNEL, DRAWING)).toMatch(/^library\/channels\/ch-1\/gaps\/read-[0-9a-f]{32}\.json$/);
    expect(gapsNoteKey(CHANNEL, DRAWING)).not.toBe(gapsNoteKey(CHANNEL, 'library/channels/ch-1/cast/robber/run.png'));
    expect(gapsNoteKey('ch-2', DRAWING).startsWith('library/channels/ch-2/gaps/')).toBe(true);
  });

  it("says what the render's paper-gap step did", () => {
    expect(paperGapsNote({ drawings: 2, regions: 3, read: 1, stored: 4, failed: [] })).toBe(
      'white paper cleared inside 2 drawing(s) (3 region(s): between an arm and the body, inside a handle and the like) (1 read now, 4 from earlier readings)',
    );
    expect(paperGapsNote({ drawings: 0, regions: 0, read: 5, stored: 0, failed: ['cast/a.png'] })).toBe('no white paper cleared inside a drawing (5 read now); 1 could not be read and are drawn as they are');
  });
});
