import { MockStorageProvider } from '@docengine/providers';
import type { DepthReader, GapQuestion, GapReader, GapVerdict } from '@docengine/providers/vision';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { paperGapsNote } from './job.ts';
import { READER_LEAD_FLOOR } from '@docengine/providers/vision';
import { drawingGapsOf, gapsNoteKey, readCastGaps, readerOrder, type DrawingGaps, type DrawingReader, type GapsDrawing, type GapsRead } from './paper-gaps.ts';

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

/** How near the paper the loop's paper reads where the fake depth model reads it at 190 (between the person, 200, and the paper, 30). */
const LOOP_LEAD = Math.round(((200 - 190) / (200 - 30)) * 1000) / 1000;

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
    // Nothing left white for a reader to ask about (SW-091): the note says so.
    expect(again).toEqual({ key: first.key, bytes: null, cleared: 1, stored: true, read: false, reader: null, readBy: null, lead: null });
    expect(calls.n).toBe(1);
    // No reader was asked: the note names none.
    expect(first.reader).toBeNull();
    expect(note.reader).toBeUndefined();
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
    // The loop is left white for a reader: how near the paper it reads is noted, and no reader read it (SW-091).
    expect(first).toMatchObject({ readBy: null, lead: LOOP_LEAD });
    expect(again).toEqual({ key: DRAWING, bytes: null, cleared: 0, stored: true, read: false, reader: null, readBy: null, lead: LOOP_LEAD });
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
    // With a gap reader: what it was asked and said; nothing more where it was asked nothing.
    expect(paperGapsNote({ drawings: 2, regions: 3, read: 6, stored: 0, failed: [], reader: { asked: 9, gaps: 2, unanswered: 0 } })).toBe(
      'white paper cleared inside 2 drawing(s) (3 region(s): between an arm and the body, inside a handle and the like) (6 read now); the gap reader was asked about 9 region(s) the local tests left white and called 2 paper',
    );
    expect(paperGapsNote({ drawings: 0, regions: 0, read: 2, stored: 1, failed: [], reader: { asked: 4, gaps: 0, unanswered: 3 } })).toBe(
      'no white paper cleared inside a drawing (2 read now, 1 from earlier readings); the gap reader was asked about 4 region(s) the local tests left white and called 0 paper, 3 went unanswered and will be asked about by a later render',
    );
    // Where the render had no room left for some of its questions, it says so.
    expect(paperGapsNote({ drawings: 1, regions: 1, read: 3, stored: 0, failed: [], reader: { asked: 14, gaps: 1, unanswered: 8 }, noRoom: 2 })).toBe(
      "white paper cleared inside 1 drawing(s) (1 region(s): between an arm and the body, inside a handle and the like) (3 read now); the gap reader was asked about 14 region(s) the local tests left white and called 1 paper, 8 went unanswered (2 question(s) were not put: no room left for them under this render's limit) and will be asked about by a later render",
    );
    expect(paperGapsNote({ drawings: 0, regions: 0, read: 0, stored: 3, failed: [], reader: { asked: 0, gaps: 0, unanswered: 0 } })).toBe('no white paper cleared inside a drawing (3 from earlier readings)');
    expect(paperGapsNote({ drawings: 0, regions: 0, read: 0, stored: 3, failed: [], reader: null })).toBe('no white paper cleared inside a drawing (3 from earlier readings)');
  });
});

/** A gap reader that answers each question from a list, in turn (null: no answer), and keeps what it was asked. */
function reader(answers: (GapVerdict | null)[], asked: GapQuestion[] = [], version = 1): DrawingReader {
  const ask: GapReader = async (question) => {
    asked.push(question);
    const verdict = answers[asked.length - 1] ?? null;
    return verdict ? { RED: verdict } : null;
  };
  return { version, ask };
}

describe("a drawing's white read by a gap reader too, once (KI-725, SW-065)", () => {
  const LOOP_BOX = { x0: 150, y0: 104, x1: 175, y1: 225, area: 26 * 122 };
  const noteOf = async (storage: MockStorageProvider) => JSON.parse(Buffer.from(await storage.get(gapsNoteKey(CHANNEL, DRAWING))).toString('utf8'));

  it('asks about what the depth model leaves white, clears what the reader calls paper, and notes that the reader read the drawing through', async () => {
    const storage = new MockStorageProvider();
    const bytes = await person();
    const asked: GapQuestion[] = [];
    // The loop's paper read about as near as the arm round it: the depth model keeps it. The reader calls it paper.
    const first = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190), reader: reader(['GAP'], asked) });
    expect(asked.map((q) => q.colours)).toEqual([['RED']]);
    expect(first).toMatchObject({ cleared: 1, stored: false, read: true, reader: { asked: 1, gaps: 1, unanswered: 0, verdicts: [{ ...LOOP_BOX, verdict: 'GAP' }] } });
    expect(first.key).toMatch(/^library\/channels\/ch-1\/gaps\/[0-9a-f]{32}\.png$/);
    const { data } = await sharp(await storage.get(first.key)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(data[(160 * W + 160) * 4 + 3]).toBe(0);
    expect(await noteOf(storage)).toMatchObject({ from: DRAWING, key: first.key, cleared: [LOOP_BOX], regions: 1, reader: { v: 1, asked: 1, gaps: 1 } });

    // The next render, reader and all: the note, and nothing asked.
    const again = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: never, storage, depth: depth(190), reader: reader(['THING'], asked) });
    expect(again).toEqual({ key: first.key, bytes: null, cleared: 1, stored: true, read: false, reader: null, readBy: 1, lead: LOOP_LEAD });
    expect(asked).toHaveLength(1);
    // With no reader, the note is used as it is, whatever cleared its paper.
    const off = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: never, storage, depth: depth(190) });
    expect(off).toEqual({ key: first.key, bytes: null, cleared: 1, stored: true, read: false, reader: null, readBy: 1, lead: LOOP_LEAD });
  });

  it('reads a drawing again, once, whose note no reader read through; a drawing with nothing to ask about is noted as read through too', async () => {
    const storage = new MockStorageProvider();
    const bytes = await person();
    const calls = { n: 0 };
    // Read before the reader was on: nothing cleared.
    const before = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190, calls) });
    expect(before).toMatchObject({ key: DRAWING, cleared: 0, reader: null });
    const asked: GapQuestion[] = [];
    const on = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190, calls), reader: reader(['THING'], asked) });
    expect(on).toMatchObject({ key: DRAWING, cleared: 0, stored: false, reader: { asked: 1, gaps: 0, unanswered: 0, verdicts: [{ ...LOOP_BOX, verdict: 'THING' }] } });
    expect([calls.n, asked.length]).toEqual([2, 1]);
    expect((await noteOf(storage)).reader).toEqual({ v: 1, asked: 1, gaps: 0 });
    const next = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: never, storage, depth: depth(190, calls), reader: reader(['GAP'], asked) });
    expect([next.stored, calls.n, asked.length]).toEqual([true, 2, 1]);

    // The depth model clears the loop: the reader has nothing to ask about, and the note says it read the drawing through.
    const other = 'library/channels/ch-1/cast/robber/run.png';
    const none = await drawingGapsOf({ channelId: CHANNEL, drawingKey: other, drawing: async () => bytes, storage, depth: depth(30), reader: reader([], asked) });
    expect(none).toMatchObject({ cleared: 1, reader: { asked: 0, gaps: 0, unanswered: 0, verdicts: [] } });
    expect(asked).toHaveLength(1);
    expect(JSON.parse(Buffer.from(await storage.get(gapsNoteKey(CHANNEL, other))).toString('utf8')).reader).toEqual({ v: 1, asked: 0, gaps: 0 });
  });

  it('asks again, another time, about a drawing the reader gave no answer for, or read under another version of its question', async () => {
    const storage = new MockStorageProvider();
    const bytes = await person();
    const asked: GapQuestion[] = [];
    // No answer (no room under the ceiling, a failed call): what the depth model did is kept, and the note names no reader.
    const silent = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190), reader: reader([null], asked) });
    expect(silent).toMatchObject({ key: DRAWING, cleared: 0, stored: false, reader: { asked: 1, gaps: 0, unanswered: 1, verdicts: [] } });
    expect((await noteOf(storage)).reader).toBeUndefined();
    const answered = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190), reader: reader([null, 'GAP'], asked) });
    expect(answered).toMatchObject({ cleared: 1, stored: false, reader: { asked: 1, gaps: 1, unanswered: 0 } });
    expect(asked).toHaveLength(2);
    expect((await noteOf(storage)).reader).toEqual({ v: 1, asked: 1, gaps: 1 });

    // The question changed (version 2): asked again, and what it says now stands.
    const again: GapQuestion[] = [];
    const changed = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190), reader: reader(['UNSURE'], again, 2) });
    expect(changed).toMatchObject({ key: DRAWING, cleared: 0, stored: false, reader: { asked: 1, gaps: 0, unanswered: 0, verdicts: [{ ...LOOP_BOX, verdict: 'UNSURE' }] } });
    expect((await noteOf(storage)).reader).toEqual({ v: 2, asked: 1, gaps: 0 });
  });
});

describe('the drawings a render asks its gap reader about, the likeliest paper first (SW-091)', () => {
  it('takes those left white and not read through under this version, highest lead first, ties in the order given', () => {
    const drawings: [string, { readBy: number | null; lead: number | null }][] = [
      ['a', { readBy: null, lead: 0.2 }],
      ['b', { readBy: null, lead: null }], // nothing left white to ask about
      ['c', { readBy: 1, lead: 0.9 }], // read through by this version
      ['d', { readBy: null, lead: 0.7 }],
      ['e', { readBy: 0, lead: 0.2 }], // read through by another version: asked again
      ['f', { readBy: null, lead: READER_LEAD_FLOOR }], // left white, unread by the depth model: asked about last
      ['g', { readBy: null, lead: -0.4 }],
    ];
    expect(readerOrder(drawings, 1)).toEqual(['d', 'a', 'e', 'g', 'f']);
    expect(readerOrder(drawings, 2)).toEqual(['c', 'd', 'a', 'e', 'g', 'f']);
    expect(readerOrder(new Map(drawings), 1)).toEqual(['d', 'a', 'e', 'g', 'f']);
    expect(readerOrder([], 1)).toEqual([]);
  });

  it('notes how near the paper the likeliest white left reads; an older note, which does not say, is asked about last', async () => {
    const storage = new MockStorageProvider();
    const bytes = await person();
    await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: async () => bytes, storage, depth: depth(190) });
    const noteKey = gapsNoteKey(CHANNEL, DRAWING);
    const note = JSON.parse(Buffer.from(await storage.get(noteKey)).toString('utf8'));
    expect(note.lead).toBe(LOOP_LEAD);
    // A note from before leads were noted: still used as it is, its lead the floor.
    const { lead: _lead, ...older } = note;
    await storage.put(noteKey, JSON.stringify(older), { contentType: 'application/json' });
    const old = await drawingGapsOf({ channelId: CHANNEL, drawingKey: DRAWING, drawing: never, storage, depth: depth(190) });
    expect(old).toMatchObject({ stored: true, readBy: null, lead: READER_LEAD_FLOOR });
    expect(readerOrder([['old', old], ['new', { readBy: null, lead: LOOP_LEAD }]], 1)).toEqual(['new', 'old']);
  });
});

describe("a render's cast files drawn with their drawings' paper gaps cleared, the reader asked last (SW-091)", () => {
  type Call = { path: string; key: string; asks: boolean };
  /**
   * A fake reading per drawing key: the lead and readBy its first reading gives, and what its reader's reading gives
   * (null: it failed). The depth function given is called once per reading, as the depth model would be.
   */
  function fake(drawings: Record<string, { lead: number | null; readBy?: number | null; asked?: DrawingGaps['cleared'] | null; fails?: boolean }>, calls: Call[], depthCalls: string[]) {
    const gapsOf = (key: string, o: { cleared: number; readBy: number | null; lead: number | null }): DrawingGaps => ({ key: `cleared/${key}`, bytes: null, cleared: o.cleared, stored: false, read: true, reader: null, readBy: o.readBy, lead: o.lead });
    return async (path: string, key: string, o: { asks: boolean; depth: (p: Uint8Array) => Promise<Uint8Array> }): Promise<GapsRead> => {
      calls.push({ path, key, asks: o.asks });
      const d = drawings[key]!;
      if (d.fails && !o.asks) throw new Error('the file cannot be fetched');
      await o.depth(new Uint8Array([key.length]));
      if (!o.asks) return { key: `cleared/${key}`, bytes: null, gaps: gapsOf(key, { cleared: 0, readBy: d.readBy ?? null, lead: d.lead }), failed: false, ran: true };
      if (d.asked === null) return { key, bytes: null, gaps: null, failed: true, ran: true };
      return { key: `read/${key}`, bytes: null, gaps: gapsOf(key, { cleared: d.asked ?? 1, readBy: 1, lead: d.lead }), failed: false, ran: true };
    };
  }
  const counting = (depthCalls: string[]) => async (p: Uint8Array) => {
    depthCalls.push(String(p[0]));
    return p;
  };

  it('reads each drawing once for all its files, then asks the reader about those left, the likeliest paper first, keeping each map for the second reading', async () => {
    const calls: Call[] = [];
    const depthCalls: string[] = [];
    const placed: [string, string][] = [];
    const drawings = new Map<string, GapsDrawing>();
    const files = [
      ['a/1.png', 'low'],
      ['b/1.png', 'high'],
      ['a/2.png', 'low'],
      ['c/1.png', 'none'],
      ['d/1.png', 'done'],
      ['e/1.png', 'mid'],
      ['b/1.png', 'high'],
    ] as const;
    const read = fake({ low: { lead: 0.1 }, high: { lead: 0.8 }, none: { lead: null }, done: { lead: 0.9, readBy: 1 }, mid: { lead: 0.4 } }, calls, depthCalls);
    await readCastGaps({ files, read, place: async (path, _key, got) => void placed.push([path, got.key]), reader: { version: 1, pool: 1 }, drawings, depth: counting(depthCalls) });
    // Every drawing read once as the local tests leave it, in the files' order; then the reader asked, highest lead first.
    expect(calls).toEqual([
      { path: 'a/1.png', key: 'low', asks: false },
      { path: 'b/1.png', key: 'high', asks: false },
      { path: 'c/1.png', key: 'none', asks: false },
      { path: 'd/1.png', key: 'done', asks: false },
      { path: 'e/1.png', key: 'mid', asks: false },
      { path: 'b/1.png', key: 'high', asks: true },
      { path: 'e/1.png', key: 'mid', asks: true },
      { path: 'a/1.png', key: 'low', asks: true },
    ]);
    // The depth model ran once per drawing: the reader's reading used the first reading's map.
    expect(depthCalls).toHaveLength(5);
    // Every file placed as first read, and placed again as the reader read it, each file of a drawing alike.
    expect(placed).toEqual([
      ['a/1.png', 'cleared/low'],
      ['b/1.png', 'cleared/high'],
      ['a/2.png', 'cleared/low'],
      ['c/1.png', 'cleared/none'],
      ['d/1.png', 'cleared/done'],
      ['e/1.png', 'cleared/mid'],
      ['b/1.png', 'read/high'],
      ['e/1.png', 'read/mid'],
      ['a/1.png', 'read/low'],
      ['a/2.png', 'read/low'],
    ]);
    expect(drawings.get('low')).toMatchObject({ paths: ['a/1.png', 'a/2.png'], got: { key: 'read/low', gaps: { readBy: 1 } }, ran: true });
    expect(drawings.get('none')!.got.key).toBe('cleared/none');
  });

  it('with no reader, reads each drawing once and asks nothing', async () => {
    const calls: Call[] = [];
    const depthCalls: string[] = [];
    const drawings = new Map<string, GapsDrawing>();
    const read = fake({ low: { lead: 0.1 }, high: { lead: 0.8 } }, calls, depthCalls);
    await readCastGaps({ files: [['a', 'low'], ['b', 'high']], read, place: async () => {}, reader: null, drawings, depth: counting(depthCalls) });
    expect(calls.map((c) => [c.key, c.asks])).toEqual([['low', false], ['high', false]]);
    expect([...drawings.keys()]).toEqual(['low', 'high']);
  });

  it("leaves a drawing as the local tests left it where the reader's reading fails, and a failed first reading stops the rest", async () => {
    const calls: Call[] = [];
    const depthCalls: string[] = [];
    const placed: [string, string][] = [];
    const drawings = new Map<string, GapsDrawing>();
    const read = fake({ flaky: { lead: 0.5, asked: null }, fine: { lead: 0.2 } }, calls, depthCalls);
    await readCastGaps({ files: [['a', 'flaky'], ['b', 'fine']], read, place: async (path, _key, got) => void placed.push([path, got.key]), reader: { version: 1, pool: 4 }, drawings, depth: counting(depthCalls) });
    expect(placed).toEqual([['a', 'cleared/flaky'], ['b', 'cleared/fine'], ['b', 'read/fine']]);
    expect(drawings.get('flaky')!.got).toMatchObject({ key: 'cleared/flaky', failed: false, gaps: { readBy: null } });

    // The first reading's error is the call's; what was read before it is in the map, the reader asked nothing.
    const after: Call[] = [];
    const seen = new Map<string, GapsDrawing>();
    const broken = fake({ ok: { lead: 0.5 }, bad: { lead: 0.5, fails: true }, never: { lead: 0.5 } }, after, []);
    await expect(readCastGaps({ files: [['a', 'ok'], ['b', 'bad'], ['c', 'never']], read: broken, place: async () => {}, reader: { version: 1, pool: 4 }, drawings: seen, depth: counting([]) })).rejects.toThrow('cannot be fetched');
    expect(after.map((c) => [c.key, c.asks])).toEqual([['ok', false], ['bad', false]]);
    expect([...seen.keys()]).toEqual(['ok']);
  });
});
