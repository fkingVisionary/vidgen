import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { READER_LEAD_FLOOR, findPaperGaps, type DepthReader, type GapColour, type GapQuestion, type GapReader, type GapVerdict } from './gaps.ts';

/**
 * KI-725: paper a drawing encloses, told from white things drawn in it, by the far-as-the-paper, paper-white,
 * thin-edge and row (KI-826) tests. The depth model is faked: a map drawn to match the picture (the paper far, the
 * drawing near, each white region read as far as the test says).
 */

const W = 220;
const H = 300;
type RGBA = readonly [number, number, number, number];
const BLUE: RGBA = [34, 85, 170, 255];
const INK: RGBA = [0, 0, 0, 255];
const PAPER: RGBA = [255, 255, 255, 255];
/** Near-white, a shade off the paper (its least channel under the paper-white test's): only the far test can clear it. */
const OFF_WHITE: RGBA = [247, 247, 247, 255];
/** Near-white, tinted (its channels 6 apart): only the far test can clear it. */
const TINTED: RGBA = [255, 252, 249, 255];
const CLEAR: RGBA = [0, 0, 0, 0];

type Box = readonly [x0: number, y0: number, x1: number, y1: number];
/** The paper between the arm and the body. */
const GAP: Box = [150, 104, 176, 226];
/** A white shirt inside the body. */
const SHIRT: Box = [84, 94, 116, 146];
/** A sheet held out: white against the drawing's outside. */
const SHEET: Box = [14, 154, 46, 196];

class Drawing {
  readonly px = new Uint8Array(W * H * 4);
  fill([x0, y0, x1, y1]: Box, c: RGBA): this {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) this.px.set(c, (y * W + x) * 4);
    return this;
  }
  /** A box of colour `c` inside an ink border 4 pixels wide. */
  box([x0, y0, x1, y1]: Box, c: RGBA): this {
    return this.fill([x0, y0, x1, y1], INK).fill([x0 + 4, y0 + 4, x1 - 4, y1 - 4], c);
  }
  async png(): Promise<Uint8Array> {
    return new Uint8Array(await sharp(Buffer.from(this.px), { raw: { width: W, height: H, channels: 4 } }).png().toBuffer());
  }
}

/** A person whose arm makes a loop with the body, paper (or `inside`) inside it; a shirt; a sheet held out. */
function person(inside: RGBA = PAPER): Drawing {
  return new Drawing()
    .box([60, 60, 154, 280], BLUE) // the body
    .box([80, 90, 120, 150], PAPER) // the shirt
    .box([146, 80, 204, 250], inside) // the loop, paper inside (its left ink over the body's edge)
    .box([176, 80, 204, 250], BLUE) // the arm
    .box([146, 80, 204, 104], BLUE) // the shoulder
    .box([146, 226, 204, 250], BLUE) // the hand at the hip
    .box([10, 150, 50, 200], PAPER); // the sheet
}

/** Where person() is drawn. */
const PERSON: Box[] = [
  [60, 60, 204, 280],
  [10, 150, 50, 200],
];

/** A person with a head on top: a white region just under it (where a collar shows) and one lower down. */
function headed(white: RGBA = PAPER): Drawing {
  return new Drawing()
    .box([80, 20, 140, 96], BLUE) // the head
    .box([50, 90, 170, 290], BLUE) // the body
    .box([90, 121, 130, 161], white) // under the chin
    .box([90, 200, 130, 240], white); // lower down
}
const HEADED: Box[] = [
  [80, 20, 140, 96],
  [50, 90, 170, 290],
];
const COLLAR: Box = [94, 125, 126, 157];
const LOWER: Box = [94, 204, 126, 236];

/**
 * The fake depth model: the paper at `paper` (30), the drawing's boxes (`near`: person()'s) at 200, each listed region
 * as given. Counts its calls.
 */
function depth(regions: [Box, number][], calls = { n: 0 }, o: { paper?: number; near?: Box[] } = {}): DepthReader {
  return async (picture) => {
    calls.n++;
    const meta = await sharp(picture).metadata();
    const cw = meta.width!;
    const ch = meta.height!;
    const m = (cw - W) / 2;
    const grey = Buffer.alloc(cw * ch, o.paper ?? 30);
    const put = ([x0, y0, x1, y1]: Box, v: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) grey[(y + m) * cw + x + m] = v;
    };
    for (const b of o.near ?? PERSON) put(b, 200);
    for (const [b, v] of regions) put(b, v);
    return new Uint8Array(await sharp(grey, { raw: { width: cw, height: ch, channels: 1 } }).png().toBuffer());
  };
}

async function pixel(png: Uint8Array, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const o = (y * info.width + x) * 4;
  return [data[o]!, data[o + 1]!, data[o + 2]!, data[o + 3]!];
}

describe('paper gaps in a drawing (KI-725)', () => {
  it('clears the paper between an arm and the body, keeps a white shirt and a sheet held out', async () => {
    const calls = { n: 0 };
    // The gap read as far away as the paper, the shirt about as near as the body round it.
    const r = await findPaperGaps(await person().png(), { depth: depth([[GAP, 30], [SHIRT, 190]], calls) });
    expect(calls.n).toBe(1);
    expect(r.read).toBe(true);
    // No reader was given.
    expect(r.reader).toBeNull();
    expect(r.regions.map((g) => [g.clearedBy, g.reader])).toEqual([[null, null], ['far', null], [null, null]]);
    // In reading order: the shirt (from y 94), the gap (y 104), the sheet (y 154).
    expect(r.regions.map((g) => [g.x0, g.y0, g.x1, g.y1, g.area])).toEqual([
      [84, 94, 115, 145, 32 * 52],
      [150, 104, 175, 225, 26 * 122],
      [14, 154, 45, 195, 32 * 42],
    ]);
    const [shirt, gap, sheet] = r.regions;
    expect(gap!.cleared).toBe(true);
    expect(gap!).toMatchObject({ outside: 0, ringWhite: 0, depth: 1, farDepth: 1, underHead: false });
    expect(shirt!.cleared).toBe(false);
    expect(shirt!.depth).toBeCloseTo((200 - 190) / (200 - 30), 2);
    // The sheet lies against the outside: kept without being read.
    expect(sheet!.outside).toBeGreaterThan(0.5);
    expect([sheet!.ringWhite, sheet!.depth, sheet!.farDepth, sheet!.cleared]).toEqual([null, null, null, false]);

    const png = r.png!;
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height, meta.channels]).toEqual([W, H, 4]);
    expect((await pixel(png, 165, 160))[3]).toBe(0); // the gap
    expect(await pixel(png, 100, 120)).toEqual([...PAPER]); // the shirt
    expect(await pixel(png, 30, 170)).toEqual([...PAPER]); // the sheet
    expect(await pixel(png, 120, 200)).toEqual([...BLUE]); // the body
    expect(await pixel(png, 148, 160)).toEqual([...INK]); // the ink beside the gap, two pixels from it
  });

  it("un-matts the ink's anti-aliased edge round a cleared gap, and only there", async () => {
    // A light grey pixel between the ink and the paper, as an anti-aliased edge is drawn; one beside the shirt too.
    const d = person().fill([149, 150, 150, 151], [200, 200, 200, 255]).fill([83, 120, 84, 121], [200, 200, 200, 255]);
    const r = await findPaperGaps(await d.png(), { depth: depth([[GAP, 30], [SHIRT, 190]]) });
    const [red, green, blue, alpha] = await pixel(r.png!, 149, 150);
    // Its colour is the ink's, at the share of it the grey held: (255 - 200) / (255 - 25) of the alpha.
    expect(alpha).toBe(Math.round(255 * ((255 - 200) / 230)));
    for (const c of [red, green, blue]) expect(c).toBeLessThanOrEqual(30);
    expect(await pixel(r.png!, 83, 120)).toEqual([200, 200, 200, 255]);
  });

  it('keeps paper read as near as what is round it', async () => {
    const r = await findPaperGaps(await person().png(), { depth: depth([[GAP, 190], [SHIRT, 190]]) });
    expect(r.read).toBe(true);
    expect(r.png).toBeNull();
    expect(r.regions.every((g) => !g.cleared)).toBe(true);
  });

  it('keeps everything where the model reads the drawing as flat as its paper', async () => {
    const flat: DepthReader = async (picture) => {
      const meta = await sharp(picture).metadata();
      return new Uint8Array(await sharp(Buffer.alloc(meta.width! * meta.height!, 30), { raw: { width: meta.width!, height: meta.height!, channels: 1 } }).png().toBuffer());
    };
    const r = await findPaperGaps(await person().png(), { depth: flat });
    expect(r.png).toBeNull();
    expect(r.regions.filter((g) => g.depth !== null).map((g) => g.depth)).toEqual([0, 0]);
  });

  it("a kept region's own pixels are never un-matted beside a cleared one", async () => {
    // A small white patch in the loop's top corner, behind lines of ink one pixel wide. The patch has the loop's paper
    // all round it, so it is kept unread; the loop has little white round it, and is read as paper and cleared.
    const d = person().fill([165, 104, 166, 117], INK).fill([165, 116, 176, 117], INK);
    const r = await findPaperGaps(await d.png(), { depth: depth([[GAP, 30], [SHIRT, 190]]) });
    const patch = r.regions.find((g) => g.x0 === 166)!;
    expect(patch).toMatchObject({ y0: 104, area: 10 * 12, depth: null, cleared: false });
    expect(patch.ringWhite).toBeGreaterThan(0.08);
    expect(r.regions.filter((g) => g.cleared).map((g) => g.x0)).toEqual([150]);
    expect((await pixel(r.png!, 158, 110))[3]).toBe(0);
    // Two pixels from the cleared loop, across the line: kept as it was.
    expect(await pixel(r.png!, 166, 110)).toEqual([...PAPER]);
  });

  it('keeps an off-white region read short of the paper by default, and clears it at a lower bar', async () => {
    const at40 = depth([[GAP, 40], [SHIRT, 190]]);
    const r = await findPaperGaps(await person(OFF_WHITE).png(), { depth: at40 });
    expect(r.regions[1]).toMatchObject({ depth: 0.941, tint: 0, least: 247, cleared: false, clearedBy: null });
    expect(r.png).toBeNull();
    const lower = await findPaperGaps(await person(OFF_WHITE).png(), { depth: at40, threshold: 0.9 });
    expect(lower.regions[1]).toMatchObject({ cleared: true, clearedBy: 'far' });
  });

  it('clears a region the colour of the paper at a lower bar (the paper-white test)', async () => {
    // Read 0.6 of the way from what is round it (200) to the paper (30): 98.
    const r = await findPaperGaps(await person().png(), { depth: depth([[GAP, 98], [SHIRT, 190]]) });
    expect(r.regions[1]).toMatchObject({ outside: 0, ringWhite: 0, tint: 0, least: 255, depth: 0.6, farDepth: 0.6, cleared: true, clearedBy: 'paper-white' });
    expect((await pixel(r.png!, 165, 160))[3]).toBe(0);
    // The shirt, the paper's colour too, reads as near as the body: kept.
    expect(r.regions[0]).toMatchObject({ tint: 0, least: 255, cleared: false, clearedBy: null });
    // Read half the way: kept.
    const half = await findPaperGaps(await person().png(), { depth: depth([[GAP, 115], [SHIRT, 190]]) });
    expect(half.regions[1]).toMatchObject({ depth: 0.5, cleared: false });
    // A shade off the paper, or tinted: kept at 0.6 (only the far test, at 1, could clear them).
    for (const [inside, tint, least] of [
      [OFF_WHITE, 0, 247],
      [TINTED, 6, 249],
    ] as const) {
      const off = await findPaperGaps(await person(inside).png(), { depth: depth([[GAP, 98], [SHIRT, 190]]) });
      expect(off.regions[1]).toMatchObject({ tint, least, depth: 0.6, cleared: false, clearedBy: null });
      expect(off.png).toBeNull();
    }
  });

  it('clears paper enclosed by ink thin to the outside in places only when read well past the paper-white bar (the thin-edge test)', async () => {
    // A window through the arm beside the gap: a few of the pixels across the gap's ink are the outside.
    const windowed = (inside: RGBA = PAPER, rows = 10) => person(inside).fill([180, 150, 200, 150 + rows], CLEAR);
    const r = await findPaperGaps(await windowed().png(), { depth: depth([[GAP, 30], [SHIRT, 190]]) });
    const gap = r.regions[1]!;
    expect(gap.outside).toBeGreaterThan(0.02);
    expect(gap.outside).toBeLessThanOrEqual(0.1);
    expect(gap).toMatchObject({ depth: 1, farDepth: 1, cleared: true, clearedBy: 'thin-edge' });
    // Read 0.85 of the way (the paper-white bar, not this one's): kept.
    const short = await findPaperGaps(await windowed().png(), { depth: depth([[GAP, 56], [SHIRT, 190]]) });
    expect(short.regions[1]).toMatchObject({ depth: 0.847, cleared: false });
    // A shade off the paper: no test could clear it, so it is kept unread.
    const off = await findPaperGaps(await windowed(OFF_WHITE).png(), { depth: depth([[GAP, 30], [SHIRT, 190]]) });
    expect(off.regions[1]).toMatchObject({ least: 247, depth: null, cleared: false });
    // Against the outside along a longer stretch: kept, unread.
    const open = await findPaperGaps(await windowed(PAPER, 60).png(), { depth: depth([[GAP, 30], [SHIRT, 190]]) });
    expect(open.regions[1]!.outside).toBeGreaterThan(0.1);
    expect(open.regions[1]).toMatchObject({ ringWhite: null, depth: null, cleared: false });
  });

  it("keeps a white surface drawn in pieces (a stair's steps) without reading it", async () => {
    const calls = { n: 0 };
    // Two white steps on the body, a line of ink two pixels thick between them.
    const d = new Drawing().box([60, 60, 154, 280], BLUE).box([80, 100, 130, 180], PAPER).fill([84, 139, 126, 141], INK);
    const r = await findPaperGaps(await d.png(), { depth: depth([], calls) });
    expect([calls.n, r.read, r.png]).toEqual([0, false, null]);
    expect(r.regions.map((g) => [g.y0, g.y1])).toEqual([
      [104, 138],
      [141, 175],
    ]);
    for (const g of r.regions) {
      expect(g.ringWhite).toBeGreaterThan(0.08);
      expect([g.depth, g.cleared]).toEqual([null, false]);
    }
  });

  it('keeps a region read no further away than the far side of what is round it', async () => {
    // The arm beside the gap read as far away as the paper: a tenth of what is round the gap reads as far as the gap.
    const r = await findPaperGaps(await person().png(), { depth: depth([[[176, 80, 204, 250], 30], [GAP, 30], [SHIRT, 190]]) });
    expect(r.regions[1]).toMatchObject({ depth: 1, farDepth: 0, cleared: false });
  });

  it('holds a region just under the head, where a white collar shows, to a higher bar', async () => {
    // Off-white (the far test only). The paper read at 80, the drawing at 200: each region read at 70 is 130 / 120 of
    // the way to the paper.
    const at = (v: number, lower = 70) => depth([[COLLAR, v], [LOWER, lower]], undefined, { paper: 80, near: HEADED });
    const r = await findPaperGaps(await headed(OFF_WHITE).png(), { depth: at(70) });
    expect(r.regions.map((g) => [g.y0, g.underHead, g.depth, g.cleared])).toEqual([
      [125, true, 1.083, false],
      [204, false, 1.083, true],
    ]);
    // Read further than 1.2 of the way, it is cleared there too.
    const further = await findPaperGaps(await headed(OFF_WHITE).png(), { depth: at(50) });
    expect(further.regions[0]).toMatchObject({ underHead: true, depth: 1.25, cleared: true, clearedBy: 'far' });
    // The paper's colour: under the head the paper-white bar is 1 (0.95 kept, 1 cleared); lower down 0.55.
    const near = await findPaperGaps(await headed().png(), { depth: at(86, 134) });
    expect(near.regions.map((g) => [g.underHead, g.depth, g.clearedBy])).toEqual([
      [true, 0.95, null],
      [false, 0.55, 'paper-white'],
    ]);
    const asFar = await findPaperGaps(await headed().png(), { depth: at(80) });
    expect(asFar.regions[0]).toMatchObject({ underHead: true, depth: 1, clearedBy: 'paper-white' });
  });

  it('runs no model where no near-white region is enclosed', async () => {
    const calls = { n: 0 };
    // Only the sheet held out (against the outside), and a speck of white smaller than a region counts.
    const d = new Drawing().box([60, 60, 154, 280], BLUE).box([10, 150, 50, 200], PAPER).fill([92, 202, 98, 208], PAPER);
    const r = await findPaperGaps(await d.png(), { depth: depth([], calls) });
    expect(calls.n).toBe(0);
    expect(r.read).toBe(false);
    expect(r.png).toBeNull();
    expect(r.regions).toHaveLength(1);
    const none = await findPaperGaps(await new Drawing().box([60, 60, 154, 280], BLUE).png(), { depth: depth([], calls) });
    expect([none.regions, none.read, calls.n]).toEqual([[], false, 0]);
  });

  it('refuses a depth map that is not the size of the picture it read', async () => {
    const wrong: DepthReader = async () => new Uint8Array(await sharp(Buffer.alloc(16 * 16, 30), { raw: { width: 16, height: 16, channels: 1 } }).png().toBuffer());
    await expect(findPaperGaps(await person().png(), { depth: wrong })).rejects.toThrow(/depth map is 16×16/);
  });
});

/**
 * The reader (a vision model) is faked: it answers each question from a list, in turn, and keeps what it was shown.
 */
function reader(answers: (Partial<Record<GapColour, GapVerdict>> | null)[], asked: GapQuestion[] = []): GapReader {
  return async (question) => {
    asked.push(question);
    return answers[asked.length - 1] ?? null;
  };
}

/** A pixel of a reader's picture (a JPEG: its colours are near what was painted, not exact). */
async function shown(picture: Uint8Array, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(picture).raw().toBuffer({ resolveWithObject: true });
  const o = (y * info.width + x) * info.channels;
  return [data[o]!, data[o + 1]!, data[o + 2]!];
}
const near = (got: number[], want: readonly number[]) => got.every((v, i) => Math.abs(v - want[i]!) <= 14);

describe('a reader for what the tests leave white (KI-725)', () => {
  // The gap read about as near as the arm round it: no test clears it.
  const kept = () => depth([[GAP, 190], [SHIRT, 190]]);

  it('is shown the drawing twice, the regions left white filled with colours, and only what it calls paper is cleared', async () => {
    const asked: GapQuestion[] = [];
    const r = await findPaperGaps(await person().png(), { depth: kept(), reader: reader([{ RED: 'GAP', BLUE: 'THING' }], asked) });
    // The larger region first: the gap is RED, the shirt BLUE. The sheet lies against the outside: not asked about.
    expect(asked.map((q) => q.colours)).toEqual([['RED', 'BLUE']]);
    expect(r.reader).toEqual({ asked: 2, gaps: 1, unanswered: 0 });
    const [shirt, gap, sheet] = r.regions;
    expect(gap).toMatchObject({ cleared: true, clearedBy: 'reader', reader: 'GAP' });
    expect(shirt).toMatchObject({ cleared: false, clearedBy: null, reader: 'THING' });
    expect(sheet).toMatchObject({ cleared: false, reader: null });
    expect((await pixel(r.png!, 165, 160))[3]).toBe(0); // the gap
    expect(await pixel(r.png!, 100, 120)).toEqual([...PAPER]); // the shirt
    expect(await pixel(r.png!, 30, 170)).toEqual([...PAPER]); // the sheet

    // The picture: a JPEG, each copy of the drawing with 20 pixels of white round it, 16 of grey between the two.
    const picture = asked[0]!.picture;
    const meta = await sharp(picture).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 2 * (W + 40) + 16, H + 40]);
    const right = W + 40 + 16;
    expect(near(await shown(picture, 20 + 165, 20 + 160), [255, 255, 255])).toBe(true); // the gap as drawn
    expect(near(await shown(picture, right + 20 + 165, 20 + 160), [230, 25, 25])).toBe(true); // the gap, RED
    expect(near(await shown(picture, 20 + 100, 20 + 120), [255, 255, 255])).toBe(true); // the shirt as drawn
    expect(near(await shown(picture, right + 20 + 100, 20 + 120), [30, 80, 235])).toBe(true); // the shirt, BLUE
    expect(near(await shown(picture, right + 20 + 30, 20 + 170), [255, 255, 255])).toBe(true); // the sheet, not asked about
    expect(near(await shown(picture, right + 20 + 120, 20 + 200), [...BLUE].slice(0, 3))).toBe(true); // the body
    expect(near(await shown(picture, W + 40 + 8, 100), [112, 112, 112])).toBe(true); // the grey between
    expect(near(await shown(picture, 5, 5), [255, 255, 255])).toBe(true); // the white round the drawing
  });

  it('is not asked about what a test cleared, and is asked nothing where nothing is left', async () => {
    const asked: GapQuestion[] = [];
    // The gap read as far as the paper: cleared by the far test. Only the shirt is left.
    const r = await findPaperGaps(await person().png(), { depth: depth([[GAP, 30], [SHIRT, 190]]), reader: reader([{ RED: 'THING' }], asked) });
    expect(asked.map((q) => q.colours)).toEqual([['RED']]);
    expect(r.reader).toEqual({ asked: 1, gaps: 0, unanswered: 0 });
    expect(r.regions.map((g) => [g.clearedBy, g.reader])).toEqual([[null, 'THING'], ['far', null], [null, null]]);
    expect((await pixel(r.png!, 165, 160))[3]).toBe(0);

    // Regions under the reader's least size (here 20,000 pixels of a drawing 950 pixels long: 1,994 of this one) are left be.
    const few: GapQuestion[] = [];
    const big = await findPaperGaps(await person().png(), { depth: kept(), reader: reader([{ RED: 'GAP' }], few), readerMinArea: 20_000 });
    expect(few.map((q) => q.colours)).toEqual([['RED']]);
    expect(big.regions.map((g) => g.reader)).toEqual([null, 'GAP', null]);
    const none: GapQuestion[] = [];
    const least = await findPaperGaps(await person().png(), { depth: kept(), reader: reader([], none), readerMinArea: 40_000 });
    expect(none).toEqual([]);
    expect([least.png, least.reader]).toEqual([null, { asked: 0, gaps: 0, unanswered: 0 }]);
    // A drawing with no near-white region at all.
    const plain = await findPaperGaps(await new Drawing().box([60, 60, 154, 280], BLUE).png(), { depth: kept(), reader: reader([], none) });
    expect([plain.regions, plain.reader, none]).toEqual([[], { asked: 0, gaps: 0, unanswered: 0 }, []]);
  });

  it('keeps what the reader is not sure of, and counts what it gave no answer for', async () => {
    // Not sure of the gap, no word on the shirt.
    const unsure = await findPaperGaps(await person().png(), { depth: kept(), reader: reader([{ RED: 'UNSURE' }]) });
    expect(unsure.png).toBeNull();
    expect(unsure.reader).toEqual({ asked: 2, gaps: 0, unanswered: 1 });
    expect(unsure.regions.map((g) => [g.cleared, g.reader])).toEqual([[false, null], [false, 'UNSURE'], [false, null]]);
    // The question could not be asked.
    const silent = await findPaperGaps(await person().png(), { depth: kept(), reader: reader([null]) });
    expect([silent.png, silent.reader]).toEqual([null, { asked: 2, gaps: 0, unanswered: 2 }]);
    // An answer that is none of the three is no answer.
    const odd = await findPaperGaps(await person().png(), { depth: kept(), reader: reader([{ RED: 'PAPER' as GapVerdict, BLUE: 'THING' }]) });
    expect([odd.png, odd.reader]).toEqual([null, { asked: 2, gaps: 0, unanswered: 1 }]);
  });

  it('is asked about the largest regions first, six to a picture, and about no more than its most', async () => {
    // Eight white panels on a body, each taller than the one before.
    const panel = (k: number): Box => [20 + (k % 4) * 46, 20 + Math.floor(k / 4) * 130, 60 + (k % 4) * 46, 50 + Math.floor(k / 4) * 130 + 8 * k];
    const d = new Drawing().box([10, 10, 210, 290], BLUE);
    for (let k = 0; k < 8; k++) d.box(panel(k), PAPER);
    const flat = depth([], undefined, { near: [[10, 10, 210, 290]] });
    const asked: GapQuestion[] = [];
    // Paper: the first colour of the first picture (the largest panel) and of the second (the seventh largest).
    const r = await findPaperGaps(await d.png(), { depth: flat, reader: reader([{ RED: 'GAP', BLUE: 'THING', GREEN: 'THING', ORANGE: 'THING', MAGENTA: 'THING', CYAN: 'THING' }, { RED: 'GAP' }], asked), readerMax: 7 });
    expect(asked.map((q) => q.colours)).toEqual([['RED', 'BLUE', 'GREEN', 'ORANGE', 'MAGENTA', 'CYAN'], ['RED']]);
    expect(r.reader).toEqual({ asked: 7, gaps: 2, unanswered: 0 });
    // In reading order the panels are 0 to 7: the largest is the last, the seventh largest the second; the smallest was not asked about.
    expect(r.regions.map((g) => g.reader)).toEqual([null, 'GAP', 'THING', 'THING', 'THING', 'THING', 'THING', 'GAP']);
    const [x0, y0] = panel(7);
    expect((await pixel(r.png!, x0 + 20, y0 + 20))[3]).toBe(0);
    // The second picture marks only its own region: the largest panel is white in it again.
    expect(near(await shown(asked[1]!.picture, W + 40 + 16 + 20 + x0 + 20, 20 + y0 + 20), [255, 255, 255])).toBe(true);
  });

  it("is asked about a white surface drawn in pieces too, which no test reads (a stair's steps)", async () => {
    const calls = { n: 0 };
    const d = new Drawing().box([60, 60, 154, 280], BLUE).box([80, 100, 130, 180], PAPER).fill([84, 139, 126, 141], INK);
    const asked: GapQuestion[] = [];
    const r = await findPaperGaps(await d.png(), { depth: depth([], calls), reader: reader([{ RED: 'THING', BLUE: 'THING' }], asked) });
    expect([calls.n, r.read, r.png]).toEqual([0, false, null]);
    expect(asked).toHaveLength(1);
    expect(r.reader).toEqual({ asked: 2, gaps: 0, unanswered: 0 });
    // Called paper by the reader, a region is cleared with no depth read at all.
    const cleared = await findPaperGaps(await d.png(), { depth: depth([], calls), reader: reader([{ RED: 'GAP', BLUE: 'THING' }]) });
    expect([calls.n, cleared.read]).toEqual([0, false]);
    expect(cleared.regions.map((g) => g.clearedBy)).toEqual(['reader', null]);
    expect((await pixel(cleared.png!, 100, 120))[3]).toBe(0);
    expect(await pixel(cleared.png!, 100, 160)).toEqual([...PAPER]);
  });

  it('says, before any is asked and with no reader at all, how near the paper the likeliest region it would be asked about reads (SW-091)', async () => {
    // The gap read half way to the paper, the shirt about as near as the body: the gap leads, reader or none.
    const half = depth([[GAP, 115], [SHIRT, 190]]);
    const alone = await findPaperGaps(await person().png(), { depth: half });
    expect([alone.reader, alone.lead]).toEqual([null, 0.5]);
    const asked: GapQuestion[] = [];
    const read = await findPaperGaps(await person().png(), { depth: half, reader: reader([{ RED: 'GAP', BLUE: 'THING' }], asked) });
    expect([read.lead, asked.length, read.reader!.gaps]).toEqual([0.5, 1, 1]);
    // What a test cleared does not count: the gap read as far as the paper is cleared, the shirt is left.
    const far = await findPaperGaps(await person().png(), { depth: depth([[GAP, 30], [SHIRT, 190]]) });
    expect(far.lead).toBeCloseTo((200 - 190) / (200 - 30), 3);
    // Nor what is under the least size, past the most asked about, or against the outside (the sheet).
    expect((await findPaperGaps(await person().png(), { depth: half, readerMinArea: 40_000 })).lead).toBeNull();
    expect((await findPaperGaps(await person().png(), { depth: half, readerMax: 0 })).lead).toBeNull();
    expect((await findPaperGaps(await person().png(), { depth: half, readerMax: 1 })).lead).toBe(0.5);
    // Nothing near-white enclosed: nothing to ask about.
    expect((await findPaperGaps(await new Drawing().box([60, 60, 154, 280], BLUE).png(), { depth: half })).lead).toBeNull();
    // A region the depth model did not read (a stair's steps) counts as the floor: asked about, last.
    const calls = { n: 0 };
    const steps = new Drawing().box([60, 60, 154, 280], BLUE).box([80, 100, 130, 180], PAPER).fill([84, 139, 126, 141], INK);
    const unread = await findPaperGaps(await steps.png(), { depth: depth([], calls) });
    expect([calls.n, unread.lead]).toEqual([0, READER_LEAD_FLOOR]);
  });
});


describe('a row of paper gaps the depth model reads near the drawing (KI-826)', () => {
  /** A ladder: rails and rungs (BLUE, ink-bordered) round paper gaps 68 by 40 inside 4 pixels of ink, at the tops given. */
  const LADDER: Box = [60, 20, 160, 290];
  const rung = (top: number, right = 148): Box => [72, top, right, top + 48];
  const gapOf = ([x0, y0, x1, y1]: Box): Box => [x0 + 4, y0 + 4, x1 - 4, y1 - 4];
  const ladder = (rungs: Box[], inside: RGBA = PAPER) => rungs.reduce((d, b) => d.box(b, inside), new Drawing().box(LADDER, BLUE));
  /** The rungs' gaps read `v` (the ladder 200, the paper 30): 183 is a tenth of the way to the paper. */
  const read = (rungs: Box[], v = 183) => depth(rungs.map((b) => [gapOf(b), v] as [Box, number]), undefined, { near: [LADDER] });
  const FOUR = [32, 92, 152, 212].map((t) => rung(t));

  it("clears paper-white gaps alike and evenly spaced in a row, read a little past the bars (a ladder's rungs), and asks the reader nothing", async () => {
    const asked: GapQuestion[] = [];
    const r = await findPaperGaps(await ladder(FOUR).png(), { depth: read(FOUR), reader: reader([], asked) });
    expect(r.regions.map((g) => [g.depth, g.clearedBy])).toEqual(FOUR.map(() => [0.1, 'row']));
    expect([asked, r.reader]).toEqual([[], { asked: 0, gaps: 0, unanswered: 0 }]);
    for (const t of [32, 92, 152, 212]) expect((await pixel(r.png!, 110, t + 24))[3]).toBe(0);
    expect(await pixel(r.png!, 66, 60)).toEqual([...BLUE]); // a rail
    expect(await pixel(r.png!, 110, 86)).toEqual([...BLUE]); // a rung
  });

  it('counts a gap another test cleared towards a row', async () => {
    const three = FOUR.slice(0, 3);
    const d = depth([[gapOf(three[0]!), 30], [gapOf(three[1]!), 183], [gapOf(three[2]!), 183]], undefined, { near: [LADDER] });
    const r = await findPaperGaps(await ladder(three).png(), { depth: d });
    expect(r.regions.map((g) => g.clearedBy)).toEqual(['far', 'row', 'row']);
  });

  it('keeps fewer than three, a row read level with the bars, and a row a shade off the paper', async () => {
    const two = FOUR.slice(0, 2);
    expect((await findPaperGaps(await ladder(two).png(), { depth: read(two) })).regions.map((g) => g.clearedBy)).toEqual([null, null]);
    // 197: under a fiftieth of the way to the paper.
    const level = await findPaperGaps(await ladder(FOUR).png(), { depth: read(FOUR, 197) });
    expect(level.regions.map((g) => [g.depth, g.clearedBy])).toEqual(FOUR.map(() => [0.018, null]));
    expect(level.png).toBeNull();
    const off = await findPaperGaps(await ladder(FOUR, OFF_WHITE).png(), { depth: read(FOUR) });
    expect(off.regions.map((g) => g.clearedBy)).toEqual(FOUR.map(() => null));
  });

  it('keeps three unalike in size, unevenly spaced, or not in a line', async () => {
    // The third a gap 20 wide, not 68.
    const narrow = [rung(32), rung(92), rung(152, 100)];
    expect((await findPaperGaps(await ladder(narrow).png(), { depth: read(narrow) })).regions.map((g) => g.clearedBy)).toEqual([null, null, null]);
    // Steps of 60 and 120.
    const uneven = [rung(32), rung(92), rung(212)];
    expect((await findPaperGaps(await ladder(uneven).png(), { depth: read(uneven) })).regions.map((g) => g.clearedBy)).toEqual([null, null, null]);
    // Two one above the other, the third beside the second (on a wider body).
    const BODY: Box = [20, 20, 200, 290];
    const bent: Box[] = [[28, 32, 96, 80], [28, 92, 96, 140], [104, 92, 172, 140]];
    const d = bent.reduce((dr, b) => dr.box(b, PAPER), new Drawing().box(BODY, BLUE));
    const r = await findPaperGaps(await d.png(), { depth: depth(bent.map((b) => [gapOf(b), 183] as [Box, number]), undefined, { near: [BODY] }) });
    expect(r.regions.map((g) => [g.depth, g.clearedBy])).toEqual([[0.1, null], [0.1, null], [0.1, null]]);
  });

  it('keeps a row just under the head, where a collar and the two sides of a shirt front show, and clears the same row lower down', async () => {
    const row = (top: number): Box[] => [62, 95, 128].map((x) => [x, top, x + 30, top + 30] as Box);
    const drawn = (boxes: Box[]) => boxes.reduce((d, b) => d.box(b, PAPER), new Drawing().box([80, 20, 140, 96], BLUE).box([50, 90, 170, 290], BLUE));
    const reads = (boxes: Box[]) => depth(boxes.map((b) => [gapOf(b), 183] as [Box, number]), undefined, { near: HEADED });
    const under = await findPaperGaps(await drawn(row(121)).png(), { depth: reads(row(121)) });
    expect(under.regions.map((g) => [g.underHead, g.depth, g.clearedBy])).toEqual([0, 1, 2].map(() => [true, 0.1, null]));
    const lower = await findPaperGaps(await drawn(row(201)).png(), { depth: reads(row(201)) });
    expect(lower.regions.map((g) => [g.underHead, g.clearedBy])).toEqual([0, 1, 2].map(() => [false, 'row']));
  });
});
