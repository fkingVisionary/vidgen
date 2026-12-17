import sharp from 'sharp';

/**
 * Paper gaps (KI-725). A drawing is painted on white paper and keyed out (keyout.ts): the paper reached from the
 * picture's edge goes, but paper the drawing encloses stays, opaque white (between an arm and the body, inside a bag's
 * handle, between legs joined at the feet, between a helicopter's skids) and shows as white patches on a dark set. A
 * white thing drawn in the picture (a shirt and its collar, a sheet of paper, a box's face, a stair's steps, a chair) is
 * near-white too, and clearing one cuts a hole through the drawing, which is worse than the patch. The depth model,
 * reading the drawing back on its paper, tells them apart: paper seen between an arm and the body reads about as far
 * away as the paper round the drawing, a white thing about as near as what is round it. A region is cleared by one of
 * four tests.
 *
 * Far as the paper (version 1's only test), where all of these hold:
 *
 * 1. Nothing transparent lies just across the ink round it. One that has lies against the drawing's outside, as an
 *    object's own edge does (a chair's leg, a sheet held out): kept, with no model run.
 * 2. Hardly anything near-white lies round it (at most RING_WHITE_MAX of the opaque pixels a few pixels off). A white
 *    surface drawn in pieces (a stair's steps, a box's top and front, the two sides of a shirt) has its other pieces
 *    there.
 * 3. The depth model reads it at least as far away as the paper (`threshold` of the way from what is round it to the
 *    paper; 1 by default).
 * 4. It reads further away than nearly everything round it too: measured from the furthest tenth of what is round it,
 *    still FAR_MIN of the way to the paper. A white face of a thing reads about as far as the thing's own far parts.
 * 5. Just under the head, where a white collar or shirt front shows, the depth model reads a collar under a chin almost
 *    as far away as the paper: there the bar of 3 is UNDER_HEAD_FACTOR times as high.
 *
 * Paper-white: the paper the drawings are painted on is the purest white in them (its least channel about 254, its
 * channels within a quarter of a step of each other), where a white thing drawn is a shade off it or a little tinted,
 * and the depth model reads a small or thin gap (a skid's, a strap's, an arm's) short of the paper's own distance. So a
 * region the colour of the paper (its channels at most PAPER_TINT_MAX apart on average, its least channel at least
 * PAPER_LEAST_MIN on average) with nothing transparent across its ink and little near-white round it (at most
 * PAPER_RING_WHITE_MAX) is cleared at a lower bar: PAPER_DEPTH of the way to the paper, PAPER_DEPTH_UNDER_HEAD just
 * under the head, and FAR_MIN from the furthest tenth of what is round it.
 *
 * Thin edge: paper enclosed by ink that is thin in places, so a little of the outside lies just across it (a balance
 * scale's pans and chains, a door pushed open): a region with at most EDGE_OUTSIDE_MAX of the outside across its ink,
 * purer white than the paper-white test asks (EDGE_TINT_MAX, EDGE_LEAST_MIN) and read well past the paper-white bars
 * (EDGE_DEPTH, EDGE_DEPTH_UNDER_HEAD, and EDGE_FAR_MIN from the furthest tenth of what is round it).
 *
 * Row (version 3, KI-826): where bars are many and close, as a ladder's rungs and a cage's bars are, the depth model
 * reads the paper between them almost as near as the bars. But such paper comes as a row of gaps alike in size and
 * evenly spaced, and of the white things drawn in story 1's drawings none that came in rows was both the paper's
 * colour and read past what is round it (a stack of cards is a shade off it and reads level with it; a stair's steps
 * have white close round them; a collar and the two sides of a shirt front lie just under the head). So a region that
 * passes the paper-white test's colour and ring, does not lie just under the head and reads at least ROW_DEPTH of the
 * way to the paper is cleared where it is one of three such regions in a row: each two alike in size (the smaller at
 * least ROW_AREA of the larger's area and ROW_SIDE of its width and of its height), their middles in a line (the middle
 * one at most ROW_LINE of the ends' distance off the line between them) and evenly spaced (the longer step between
 * neighbours at most ROW_STEP times the shorter, and at most ROW_REACH times the longest side among them). A ladder's
 * gaps read 0.09 to 0.13 of the way, a cage's 0.24 to 0.46; the cards, 0.015 at most.
 *
 * Over the 247 drawings of story 1's library with near-white regions (818 regions, each judged by eye, five of the
 * labels put right since by what the readers below saw: 315 paper gaps, 479 white things, 24 too unclear to call),
 * version 1 cleared 137 gaps; version 2, 245 (75% of the gaps' area); version 3 clears 253 (78% of it) and still
 * none of the white things. The nearest white things kept: a shirt front under a chin read 0.86 of the way (the
 * under-head bar is 1), a collar point touching the outside, a map pin's head read past the bars but nearer than its
 * own far parts, and by the row test, a collar and a shirt front's two sides in a row under a chin. The rest of the
 * gaps these tests leave white: a cage's gaps with thin bars between them, the loop under a long bag's strap and an
 * arm raised over the head that the model reads as near as the drawing, and paper a shade off white.
 *
 * A reader (`reader`, a vision model; none by default) is asked about what the tests leave white. It is shown the
 * drawing on white twice, side by side: as drawn, and with the regions asked about filled with flat colours (up to six
 * to a picture, the largest first; only regions of at least `readerMinArea` that do not lie against the outside, and at
 * most `readerMax` of a drawing). It says of each whether it is paper seen through the drawing, a white part of it, or
 * that it is not sure; only a region it calls paper is cleared. Measured on story 1's library as the readers would be
 * asked (163 pictures of 158 drawings), four models read blind: the two strongest called 290 of the 315 gaps paper in
 * all (99% of the gaps' area) and none of the white things; a cheaper one 277 (95%) and none; the cheapest cleared a
 * white thing (a map pin's circle). A drawing drawn with a whole white staircase, its balusters and the air between
 * them, is the hard case: its smaller regions are past `readerMax` and stay as they are.
 *
 * A cleared region is made transparent and the ink's anti-aliased edge round it is un-matted from the white (its colour
 * kept at a lower alpha), so no pale halo is left. Pure pixel work but for the depth model, which is passed in.
 */

/** Changes to what is cleared change this: a drawing read under another version is read again. */
export const PAPER_GAPS_VERSION = 3;

/** What clears a region (see above): one of the four local tests, or the reader. */
export type PaperTest = 'far' | 'paper-white' | 'thin-edge' | 'row' | 'reader';
/** The tests a region's own reading decides (the row test needs its neighbours too). */
type LocalTest = Exclude<PaperTest, 'row' | 'reader'>;

/** The depth model's reading of a picture: a greyscale PNG of its size, near = bright (vision/index.ts estimateDepth). */
export type DepthReader = (picture: Uint8Array) => Promise<Uint8Array>;

/** The flat colours a reader's picture marks its regions with, in the order they are given out (the largest region first). */
export const GAP_COLOURS = ['RED', 'BLUE', 'GREEN', 'ORANGE', 'MAGENTA', 'CYAN'] as const;
export type GapColour = (typeof GAP_COLOURS)[number];

/** A reader's answer for a region: paper seen through the drawing, a white part of what is drawn, or not sure (kept). */
export type GapVerdict = 'GAP' | 'THING' | 'UNSURE';

/** What a reader is shown. */
export interface GapQuestion {
  /** A JPEG: the drawing on white twice, side by side: as drawn (left), and with the regions asked about filled with flat colours (right). */
  picture: Uint8Array;
  /** The colours used in it. */
  colours: GapColour[];
}

/**
 * A reader of what the local tests leave white (a vision model): its verdict for each colour of the question. Null, or
 * a colour left out: no answer (the region is kept, and the drawing counts as not read through).
 */
export type GapReader = (question: GapQuestion) => Promise<Partial<Record<GapColour, GapVerdict>> | null>;

export interface PaperRegion {
  /** Its box in the drawing (pixels, inclusive). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Its pixels. */
  area: number;
  /** The share of what lies just across the ink round it that is the drawing's outside (transparent). */
  outside: number;
  /** The share of the opaque pixels round it that are near-white; null where it lies against the outside (more of it across its ink than EDGE_OUTSIDE_MAX). */
  ringWhite: number | null;
  /** The mean spread of its pixels' channels (0: neutral). */
  tint: number;
  /** The mean of its pixels' least channel (255: pure white). */
  least: number;
  /** How far the depth model reads it from what is round it (0) towards the paper (1); null where it was not read. */
  depth: number | null;
  /** The same from the furthest tenth of what is round it; null where it was not read. */
  farDepth: number | null;
  /** It lies just under the head, where a white collar shows: the depth bar is higher there. */
  underHead: boolean;
  cleared: boolean;
  /** What cleared it; null where it is kept. */
  clearedBy: PaperTest | null;
  /** The reader's verdict; null where it was not asked about this region, or gave no answer. */
  reader: GapVerdict | null;
}

export interface PaperGaps {
  /** The drawing with its paper gaps cleared (an RGBA PNG of its size); null where none was cleared. */
  png: Uint8Array | null;
  /** Every near-white region of the drawing of at least the least size, cleared or kept. */
  regions: PaperRegion[];
  /** Whether the depth model was run (only where a region is one a test could clear). */
  read: boolean;
  /**
   * The reader's part: the regions it was asked about, those it called paper (cleared) and those it gave no answer for;
   * null where no reader was given.
   */
  reader: { asked: number; gaps: number; unanswered: number } | null;
  /**
   * How near the paper the likeliest of the regions a reader would be asked about reads, before any is asked (with or
   * without a reader): the highest `depth` among them, at least READER_LEAD_FLOOR, a region the depth model did not
   * read counting as that floor; null where there is none a reader would be asked about. Of story 1's library, the 29
   * drawings with paper the local tests left white held 39 of the 369 regions a reader would be asked about, in 30 of
   * its 164 questions: asked in order of this, 28 of the 29 drawings were asked about within the first 100 questions
   * and all 29 within 118; in the library's alphabetical order, 10 within 100 (in a random order, 18 on average). So a
   * render whose reader may not be paid for every question asks about the likeliest first (modules/animation's
   * paper-gaps.ts, readCastGaps).
   */
  lead: number | null;
}

export interface PaperGapsOptions {
  depth: DepthReader;
  /** Least size of a region, in pixels of a drawing 950 pixels on its longer side (scaled with its square). Default 250. */
  minArea?: number;
  /**
   * How far a region must read from what is round it (0) towards the paper (1) to be cleared by the far-as-the-paper
   * test; under the head, UNDER_HEAD_FACTOR times this. Default 1: as far as the paper. (The other tests' bars are
   * their own.)
   */
  threshold?: number;
  /** Asked about what the tests above leave white (see above). None: only the tests clear. */
  reader?: GapReader;
  /** The least size of a region the reader is asked about, in pixels of a drawing 950 pixels on its longer side. Default 600. */
  readerMinArea?: number;
  /** The most regions of one drawing the reader is asked about, the largest first (six to a picture). Default 12. */
  readerMax?: number;
}

/** A near-white pixel: opaque, every channel at least this, the channels within WHITE_SPREAD of each other. */
const WHITE_MIN = 240;
const WHITE_SPREAD = 12;
const WHITE_ALPHA = 200;
/** Ink: opaque and dark (its brightest channel under this). */
const INK_MAX = 110;
/** How far through ink "just across" reaches (pixels). */
const ACROSS_REACH = 10;
/** A region with more than this share of transparent pixels just across its ink lies against the outside. */
const OUTSIDE_MAX = 0.02;
/** What is round a region, for its depth: the opaque, not near-white pixels further than RING_IN and at most RING_OUT from it. */
const RING_IN = 2;
const RING_OUT = 10;
/** A region with more than this share of near-white pixels among the opaque ones round it is part of a white surface. */
const RING_WHITE_MAX = 0.08;
/** The furthest share of what is round a region, and the least a region must read from there towards the paper. */
const FAR_SHARE = 0.1;
const FAR_MIN = 0.3;
/** The paper put back round the drawing for the depth model, as a share of its longer side. */
const MARGIN = 0.08;
/**
 * The least depth (of 255) a region's reading is measured against: where what is round it reads within this of the
 * paper, the model has hardly told the drawing from its paper there, and a region is cleared only if it reads clearly
 * further away than what is round it (at least `threshold` of this).
 */
const MIN_SEPARATION = 12;
/** The un-matted edge: pixels within this distance of a cleared region (Euclidean, squared distance at most r² + 1). */
const EDGE_RADIUS = 2;
/** The ink's own lightness, for un-matting (a pixel this dark is all ink). */
const INK_LIGHTNESS = 25;
/**
 * The head, as modules/animation's pose-scale.ts measures it: the widest solid run (alpha above SOLID) across the
 * figure's top HEAD_BAND (in these big-headed cartoons, the head, or the head and shoulders together), its middle the
 * median of the middles of the rows at least HEAD_ROW as wide.
 */
const HEAD_BAND = 0.3;
const SOLID = 32;
const HEAD_ROW = 0.85;
/**
 * Under the head: a region whose top lies UNDER_HEAD_TOP head widths below the figure's top, its middle at most
 * UNDER_HEAD_ACROSS head widths across from the head's (every collar of story 1's library: 0.89 to 1.07 down, 0.28
 * across at most). There a region must read UNDER_HEAD_FACTOR times as far to be cleared.
 */
const UNDER_HEAD_TOP = [0.85, 1.1] as const;
const UNDER_HEAD_ACROSS = 0.3;
const UNDER_HEAD_FACTOR = 1.2;
/**
 * The paper-white test. Story 1's paper: least channel 253.96 and channel spread 0.27 (medians, round each drawing);
 * its paper gaps 253.4 and 0.25. Its white things: a spread of 0.63 and a least channel of 252.4 (medians), the purest
 * a shade under the paper.
 */
const PAPER_TINT_MAX = 0.4;
const PAPER_LEAST_MIN = 252.8;
const PAPER_RING_WHITE_MAX = 0.2;
/** Its bars: of story 1's paper-white regions, the gaps read from 0.5 up, the white things up to 0.53 (under a chin 0.86). */
const PAPER_DEPTH = 0.55;
const PAPER_DEPTH_UNDER_HEAD = 1;
/** The thin-edge test (story 1: a balance scale's gaps, the outside 2 to 9% of what lies across, read 0.94 to 1.22). */
const EDGE_OUTSIDE_MAX = 0.1;
const EDGE_TINT_MAX = 0.3;
const EDGE_LEAST_MIN = 253;
const EDGE_DEPTH = 0.9;
const EDGE_DEPTH_UNDER_HEAD = 1.1;
const EDGE_FAR_MIN = 0.75;
/** The row test (KI-826): alike in size (area, then width and height), in a line, evenly spaced, read a little past what is round it. */
const ROW_AREA = 0.5;
const ROW_SIDE = 0.4;
const ROW_LINE = 0.15;
const ROW_STEP = 1.35;
const ROW_REACH = 2.2;
const ROW_DEPTH = 0.05;
const DEFAULT_MIN_AREA = 250;
const REFERENCE_SIDE = 950;
const DEFAULT_THRESHOLD = 1;
/**
 * The reader's picture: each colour as it is painted, the white margin round each copy of the drawing, the grey strip
 * between the two, and the longer side it is shrunk to where it is larger (the size the models were measured at).
 */
const COLOUR_RGB: Record<GapColour, readonly [number, number, number]> = {
  RED: [230, 25, 25],
  BLUE: [30, 80, 235],
  GREEN: [20, 170, 60],
  ORANGE: [245, 140, 10],
  MAGENTA: [225, 30, 200],
  CYAN: [0, 190, 215],
};
const QUESTION_MARGIN = 20;
const QUESTION_GUTTER = 16;
const QUESTION_SIDE = 1568;
const QUESTION_QUALITY = 90;
const DEFAULT_READER_MIN_AREA = 600;
const DEFAULT_READER_MAX = 12;
/** The least a lead counts (see PaperGaps.lead): a region read nearer than this, or not read, counts as this. */
export const READER_LEAD_FLOOR = -1;

export async function findPaperGaps(drawing: Uint8Array, opts: PaperGapsOptions): Promise<PaperGaps> {
  const { data, info } = await sharp(drawing).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`the drawing reads as ${info.channels} channels, not 4`);
  const W = info.width;
  const H = info.height;
  const n = W * H;
  const px = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const minArea = Math.max(60, Math.round((opts.minArea ?? DEFAULT_MIN_AREA) * (Math.max(W, H) / REFERENCE_SIDE) ** 2));
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;

  const white = new Uint8Array(n);
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = px[o]!;
    const g = px[o + 1]!;
    const b = px[o + 2]!;
    const a = px[o + 3]!;
    const lo = Math.min(r, g, b);
    const hi = Math.max(r, g, b);
    white[i] = a > WHITE_ALPHA && lo >= WHITE_MIN && hi - lo <= WHITE_SPREAD ? 1 : 0;
    ink[i] = a > 128 && hi < INK_MAX ? 1 : 0;
  }

  // The near-white regions (4-connected), in reading order.
  const label = new Int32Array(n);
  const queue = new Int32Array(n);
  const found: { id: number; pixels: Int32Array; x0: number; y0: number; x1: number; y1: number }[] = [];
  let id = 0;
  for (let s = 0; s < n; s++) {
    if (!white[s] || label[s]) continue;
    id++;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    label[s] = id;
    let x0 = W;
    let y0 = H;
    let x1 = -1;
    let y1 = -1;
    while (head < tail) {
      const i = queue[head++]!;
      const x = i % W;
      const y = (i - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && white[i - 1] && !label[i - 1]) (label[i - 1] = id), (queue[tail++] = i - 1);
      if (x < W - 1 && white[i + 1] && !label[i + 1]) (label[i + 1] = id), (queue[tail++] = i + 1);
      if (y > 0 && white[i - W] && !label[i - W]) (label[i - W] = id), (queue[tail++] = i - W);
      if (y < H - 1 && white[i + W] && !label[i + W]) (label[i + W] = id), (queue[tail++] = i + W);
    }
    if (tail >= minArea) found.push({ id, pixels: queue.slice(0, tail), x0, y0, x1, y1 });
  }
  if (!found.length) return { png: null, regions: [], read: false, reader: opts.reader ? { asked: 0, gaps: 0, unanswered: 0 } : null, lead: null };

  // Visits stamped per search, so no array is cleared between them.
  const stamp = new Int32Array(n);
  const dist = new Int32Array(n);
  let search = 0;
  const neighbours = (i: number, visit: (j: number) => void) => {
    const x = i % W;
    if (x > 0) visit(i - 1);
    if (x < W - 1) visit(i + 1);
    if (i >= W) visit(i - W);
    if (i < n - W) visit(i + W);
  };

  /** The share of what lies just across the ink round a region that is transparent. */
  const outsideOf = (pixels: Int32Array): number => {
    search++;
    let head = 0;
    let tail = 0;
    for (const i of pixels) {
      stamp[i] = search;
      dist[i] = 0;
      queue[tail++] = i;
    }
    let across = 0;
    let outside = 0;
    while (head < tail) {
      const i = queue[head++]!;
      const d = dist[i]!;
      neighbours(i, (j) => {
        if (stamp[j] === search) return;
        stamp[j] = search;
        dist[j] = d + 1;
        if (ink[j]) {
          if (d + 1 < ACROSS_REACH) queue[tail++] = j;
        } else {
          across++;
          if (px[j * 4 + 3]! < 128) outside++;
        }
      });
    }
    return across ? outside / across : 0;
  };

  /** The opaque pixels round a region (further than RING_IN, at most RING_OUT): those not near-white, and the count of those that are. */
  const ringOf = (pixels: Int32Array): { ring: number[]; white: number } => {
    search++;
    let head = 0;
    let tail = 0;
    for (const i of pixels) {
      stamp[i] = search;
      dist[i] = 0;
      queue[tail++] = i;
    }
    const ring: number[] = [];
    let whites = 0;
    while (head < tail) {
      const i = queue[head++]!;
      const d = dist[i]!;
      if (d >= RING_OUT) continue;
      neighbours(i, (j) => {
        if (stamp[j] === search) return;
        stamp[j] = search;
        dist[j] = d + 1;
        queue[tail++] = j;
        if (d + 1 > RING_IN && px[j * 4 + 3]! > WHITE_ALPHA) {
          if (white[j]) whites++;
          else ring.push(j);
        }
      });
    }
    return { ring, white: whites };
  };

  const head = headOf(px, W, H);
  const underHead = (f: { pixels: Int32Array; y0: number }): boolean => {
    if (!head) return false;
    const down = (f.y0 - head.top) / head.width;
    if (down < UNDER_HEAD_TOP[0] || down > UNDER_HEAD_TOP[1]) return false;
    let sx = 0;
    for (const i of f.pixels) sx += i % W;
    return Math.abs(sx / f.pixels.length - head.x) / head.width <= UNDER_HEAD_ACROSS;
  };

  /** A region's colour: the mean spread of its pixels' channels and the mean of their least channel. */
  const colourOf = (pixels: Int32Array): { tint: number; least: number } => {
    let spread = 0;
    let least = 0;
    for (const i of pixels) {
      const o = i * 4;
      const lo = Math.min(px[o]!, px[o + 1]!, px[o + 2]!);
      spread += Math.max(px[o]!, px[o + 1]!, px[o + 2]!) - lo;
      least += lo;
    }
    return { tint: round3(spread / pixels.length), least: Math.round((least / pixels.length) * 100) / 100 };
  };

  type Region = PaperRegion & { pixels: Int32Array; id: number; ring: number[]; tests: LocalTest[] };
  const regions: Region[] = found.map((f) => ({
    x0: f.x0,
    y0: f.y0,
    x1: f.x1,
    y1: f.y1,
    area: f.pixels.length,
    outside: outsideOf(f.pixels),
    ringWhite: null,
    ...colourOf(f.pixels),
    depth: null,
    farDepth: null,
    underHead: underHead(f),
    cleared: false,
    clearedBy: null,
    reader: null,
    pixels: f.pixels,
    id: f.id,
    ring: [],
    tests: [],
  }));
  // The tests that could clear each region before its depth is read; those with any, the depth model reads.
  const toRead: Region[] = [];
  for (const r of regions) {
    if (r.outside > Math.max(OUTSIDE_MAX, EDGE_OUTSIDE_MAX)) continue;
    const { ring, white: whites } = ringOf(r.pixels);
    const share = whites + ring.length ? whites / (whites + ring.length) : 0;
    r.ringWhite = round3(share);
    r.ring = ring;
    if (!ring.length) continue;
    if (r.outside <= OUTSIDE_MAX && share <= RING_WHITE_MAX) r.tests.push('far');
    if (r.outside === 0 && share <= PAPER_RING_WHITE_MAX && r.tint <= PAPER_TINT_MAX && r.least >= PAPER_LEAST_MIN) r.tests.push('paper-white');
    if (r.outside > 0 && r.outside <= EDGE_OUTSIDE_MAX && share <= PAPER_RING_WHITE_MAX && r.tint <= EDGE_TINT_MAX && r.least >= EDGE_LEAST_MIN) r.tests.push('thin-edge');
    if (r.tests.length) toRead.push(r);
  }
  let asked: PaperGaps['reader'] = null;
  let lead: number | null = null;
  const result = (png: Uint8Array | null, read: boolean): PaperGaps => ({
    png,
    regions: regions.map(({ pixels: _p, id: _i, ring: _r, tests: _t, ...r }) => r),
    read,
    reader: asked,
    lead,
  });

  if (toRead.length) {
    // The depth model reads the drawing back on its paper; its map is cropped back to the drawing.
    const m = Math.round(Math.max(W, H) * MARGIN);
    const CW = W + 2 * m;
    const onPaper = await sharp({ create: { width: CW, height: H + 2 * m, channels: 3, background: '#ffffff' } })
      .composite([{ input: Buffer.from(px.buffer, px.byteOffset, px.byteLength), raw: { width: W, height: H, channels: 4 }, left: m, top: m }])
      .png()
      .toBuffer();
    const map = await opts.depth(new Uint8Array(onPaper));
    const { data: dd, info: di } = await sharp(map).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    if (di.width !== CW || di.height !== H + 2 * m) throw new Error(`the depth map is ${di.width}×${di.height}, not the picture's ${CW}×${H + 2 * m}`);
    const depthAt = (i: number) => dd[(Math.floor(i / W) + m) * CW + (i % W) + m]!;
    // The paper's depth: the drawing's own transparent pixels (the margin where it has almost none).
    const paper: number[] = [];
    for (let i = 0; i < n; i++) if (px[i * 4 + 3]! < 128) paper.push(depthAt(i));
    if (paper.length < 100) {
      for (let y = 0; y < H + 2 * m; y++)
        for (let x = 0; x < CW; x++) if (y < m || y >= H + m || x < m || x >= W + m) paper.push(dd[y * CW + x]!);
    }
    const dPaper = quantile(paper, 0.5);
    for (const r of toRead) {
      const round = r.ring.map(depthAt);
      const dHere = quantile(Array.from(r.pixels, depthAt), 0.5);
      const from = (dRound: number) => round3((dRound - dHere) / Math.max(MIN_SEPARATION, dRound - dPaper));
      const depth = from(quantile(round, 0.5));
      const far = from(quantile(round, FAR_SHARE));
      r.depth = depth;
      r.farDepth = far;
      const passes: Record<LocalTest, () => boolean> = {
        far: () => depth >= (r.underHead ? threshold * UNDER_HEAD_FACTOR : threshold) && far >= FAR_MIN,
        'paper-white': () => depth >= (r.underHead ? PAPER_DEPTH_UNDER_HEAD : PAPER_DEPTH) && far >= FAR_MIN,
        'thin-edge': () => depth >= (r.underHead ? EDGE_DEPTH_UNDER_HEAD : EDGE_DEPTH) && far >= EDGE_FAR_MIN,
      };
      r.clearedBy = r.tests.find((t) => passes[t]()) ?? null;
      r.cleared = r.clearedBy !== null;
    }
    // The row test: paper-white regions, not just under the head, read a little past what is round them, three or more
    // alike in a row (a ladder's rungs, a cage's bars). One a test above cleared counts towards a row too.
    const inRows = toRead.filter((r) => r.tests.includes('paper-white') && !r.underHead && r.depth !== null && r.depth >= ROW_DEPTH);
    for (let i = 0; i < inRows.length; i++)
      for (let j = i + 1; j < inRows.length; j++)
        for (let k = j + 1; k < inRows.length; k++) {
          const three = [inRows[i]!, inRows[j]!, inRows[k]!] as const;
          if (!inARow(three)) continue;
          for (const r of three) {
            if (r.cleared) continue;
            r.cleared = true;
            r.clearedBy = 'row';
          }
        }
  }

  // What the tests left white, a reader is asked about: the largest first, six to a picture.
  const least = Math.round((opts.readerMinArea ?? DEFAULT_READER_MIN_AREA) * (Math.max(W, H) / REFERENCE_SIDE) ** 2);
  const ask = regions
    .filter((r) => !r.cleared && r.outside <= EDGE_OUTSIDE_MAX && r.area >= least)
    .sort((a, b) => b.area - a.area)
    .slice(0, Math.max(0, opts.readerMax ?? DEFAULT_READER_MAX));
  if (ask.length) lead = Math.max(...ask.map((r) => Math.max(READER_LEAD_FLOOR, r.depth ?? READER_LEAD_FLOOR)));
  if (opts.reader) {
    const tally = { asked: ask.length, gaps: 0, unanswered: 0 };
    asked = tally;
    for (let at = 0; at < ask.length; at += GAP_COLOURS.length) {
      const batch = ask.slice(at, at + GAP_COLOURS.length);
      const colours = GAP_COLOURS.slice(0, batch.length);
      const answer = await opts.reader({ picture: await questionPicture(px, W, H, batch), colours });
      batch.forEach((r, k) => {
        const verdict = answer?.[colours[k]!];
        if (verdict !== 'GAP' && verdict !== 'THING' && verdict !== 'UNSURE') {
          tally.unanswered++;
          return;
        }
        r.reader = verdict;
        if (verdict !== 'GAP') return;
        r.cleared = true;
        r.clearedBy = 'reader';
        tally.gaps++;
      });
    }
  }
  const cleared = regions.filter((r) => r.cleared);
  if (!cleared.length) return result(null, toRead.length > 0);

  const out = new Uint8Array(px);
  const gone = new Uint8Array(n);
  for (const r of cleared) for (const i of r.pixels) {
    gone[i] = 1;
    out[i * 4 + 3] = 0;
  }
  // A kept region's own pixels are never un-matted.
  const kept = new Set(regions.filter((r) => !r.cleared).map((r) => r.id));
  const offsets: [number, number][] = [];
  for (let dy = -EDGE_RADIUS; dy <= EDGE_RADIUS; dy++)
    for (let dx = -EDGE_RADIUS; dx <= EDGE_RADIUS; dx++) if ((dx || dy) && dx * dx + dy * dy <= EDGE_RADIUS * EDGE_RADIUS + 1) offsets.push([dx, dy]);
  const edge = new Uint8Array(n);
  for (const r of cleared)
    for (const i of r.pixels) {
      const x = i % W;
      const y = (i - x) / W;
      for (const [dx, dy] of offsets) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (gone[j] || edge[j] || kept.has(label[j]!) || out[j * 4 + 3] === 0) continue;
        edge[j] = 1;
        const o = j * 4;
        const lightness = (out[o]! + out[o + 1]! + out[o + 2]!) / 3;
        const a = Math.min(1, Math.max(0, (255 - lightness) / (255 - INK_LIGHTNESS)));
        if (a >= 0.98) continue;
        const k = Math.max(a, 1e-3);
        for (let c = 0; c < 3; c++) out[o + c] = Math.round(Math.min(255, Math.max(0, (out[o + c]! - (1 - a) * 255) / k)));
        out[o + 3] = Math.round(out[o + 3]! * a);
      }
    }
  const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  return result(new Uint8Array(png), toRead.length > 0);
}

type Boxed = Pick<PaperRegion, 'x0' | 'y0' | 'x1' | 'y1' | 'area'>;

/** Two regions alike in size for the row test: area, width and height each within its share of the larger's. */
function alike(a: Boxed, b: Boxed): boolean {
  const within = (p: number, q: number, share: number) => Math.min(p, q) >= share * Math.max(p, q);
  return within(a.area, b.area, ROW_AREA) && within(a.x1 - a.x0 + 1, b.x1 - b.x0 + 1, ROW_SIDE) && within(a.y1 - a.y0 + 1, b.y1 - b.y0 + 1, ROW_SIDE);
}

/** Three regions in a row (the row test): alike in size, their middles in a line and evenly spaced. */
function inARow(three: readonly [Boxed, Boxed, Boxed]): boolean {
  const [a, b, c] = three;
  if (!alike(a, b) || !alike(b, c) || !alike(a, c)) return false;
  const mid = three.map((r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2] as const);
  const apart = (p: number, q: number) => Math.hypot(mid[p]![0] - mid[q]![0], mid[p]![1] - mid[q]![1]);
  // The ends: the two furthest apart. The third lies between them.
  let [m, n] = [0, 1];
  for (const [p, q] of [[0, 2], [1, 2]] as const) if (apart(p, q) > apart(m, n)) [m, n] = [p, q];
  const k = 3 - m - n;
  const ends = apart(m, n);
  const [s1, s2] = [apart(m, k), apart(k, n)];
  const longest = Math.max(...three.map((r) => Math.max(r.x1 - r.x0 + 1, r.y1 - r.y0 + 1)));
  if (Math.min(s1, s2) <= 0 || Math.max(s1, s2) > ROW_STEP * Math.min(s1, s2) || Math.max(s1, s2) > ROW_REACH * longest) return false;
  const [[x0, y0], [x1, y1], [x2, y2]] = [mid[m]!, mid[k]!, mid[n]!];
  return Math.abs((x2 - x0) * (y0 - y1) - (x0 - x1) * (y2 - y0)) / ends <= ROW_LINE * ends;
}

/**
 * The picture a reader is shown: the drawing on white twice, side by side, a grey strip between: as drawn, and with each
 * region asked about filled with its colour (in the order of GAP_COLOURS). A JPEG, at most QUESTION_SIDE on its longer side.
 */
async function questionPicture(px: Uint8Array, W: number, H: number, batch: { pixels: Int32Array }[]): Promise<Uint8Array> {
  const marked = new Uint8Array(px);
  batch.forEach((r, k) => {
    const [red, green, blue] = COLOUR_RGB[GAP_COLOURS[k]!];
    for (const i of r.pixels) {
      marked[i * 4] = red;
      marked[i * 4 + 1] = green;
      marked[i * 4 + 2] = blue;
    }
  });
  const onWhite = (raw: Uint8Array) =>
    sharp(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength), { raw: { width: W, height: H, channels: 4 } })
      .flatten({ background: '#ffffff' })
      .extend({ top: QUESTION_MARGIN, bottom: QUESTION_MARGIN, left: QUESTION_MARGIN, right: QUESTION_MARGIN, background: '#ffffff' })
      .png()
      .toBuffer();
  const [drawn, filled] = await Promise.all([onWhite(px), onWhite(marked)]);
  const w = W + 2 * QUESTION_MARGIN;
  const h = H + 2 * QUESTION_MARGIN;
  const { data, info } = await sharp({ create: { width: 2 * w + QUESTION_GUTTER, height: h, channels: 3, background: '#707070' } })
    .composite([
      { input: drawn, left: 0, top: 0 },
      { input: filled, left: w + QUESTION_GUTTER, top: 0 },
    ])
    .raw()
    .toBuffer({ resolveWithObject: true });
  const jpeg = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
    .resize({ width: QUESTION_SIDE, height: QUESTION_SIDE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: QUESTION_QUALITY })
    .toBuffer();
  return new Uint8Array(jpeg);
}

/** The value a share `q` of 8-bit values lies under (0.5: the middle one, the upper of the two middle ones). */
function quantile(values: ArrayLike<number>, q: number): number {
  const counts = new Uint32Array(256);
  for (let i = 0; i < values.length; i++) counts[values[i]!]!++;
  let seen = 0;
  const k = Math.floor(values.length * q);
  for (let v = 0; v < 256; v++) {
    seen += counts[v]!;
    if (seen > k) return v;
  }
  return 255;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** The figure's head (HEAD_BAND): its top row, its width and its middle across; null where nothing is solid. */
function headOf(px: Uint8Array, W: number, H: number): { top: number; width: number; x: number } | null {
  let top = -1;
  for (let i = 0; i < W * H; i++) {
    if (px[i * 4 + 3]! > SOLID) {
      top = Math.floor(i / W);
      break;
    }
  }
  if (top < 0) return null;
  const band = Math.max(1, Math.round((H - top) * HEAD_BAND));
  const rows: { run: number; mid: number }[] = [];
  for (let y = top; y < Math.min(H, top + band); y++) {
    let best = 0;
    let mid = 0;
    let run = 0;
    for (let x = 0; x < W; x++) {
      if (px[(y * W + x) * 4 + 3]! > SOLID) {
        run++;
        if (run > best) {
          best = run;
          mid = x + 1 - run / 2;
        }
      } else run = 0;
    }
    if (best) rows.push({ run: best, mid });
  }
  const width = rows.reduce((w, r) => Math.max(w, r.run), 0);
  const mids = rows.filter((r) => r.run >= HEAD_ROW * width).map((r) => r.mid).sort((a, b) => a - b);
  const k = mids.length;
  return { top, width, x: k % 2 ? mids[(k - 1) / 2]! : (mids[k / 2 - 1]! + mids[k / 2]!) / 2 };
}
