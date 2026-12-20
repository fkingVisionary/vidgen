import type { RenderStageParams, StageActor, StagePose } from '@docengine/core';
import { facingAt, poseShiftOf } from '@docengine/render';
import sharp from 'sharp';
import { FRAME_ASPECT } from './rules.ts';

/**
 * One head size per person, whatever the pose (STAGE-1).
 *
 * The picture model draws every pose of a character filling its picture: a judge seated behind his bench, a robber
 * kneeling over two boxes or a man with a gavel raised are each as tall as the standing drawing. The stage shows every
 * pose at the actor's one height, so story 1's fourth render showed a seated judge with a head twice the size of the
 * standing one, and a crouching mechanic as a giant beside the crews (the look judge: "very different sizes").
 *
 * Two measures of a picture, each against the picture's height, say how much larger the person is drawn in a pose than
 * in the base drawing:
 * - its HEAD: the cartoon's people have big round heads at the top of the figure, so the widest solid run of opaque
 *   pixels across its top HEAD_BAND (separate hands and a held object beside the head are other runs);
 * - its BODY: the opaque area (a person drawn larger covers more of a picture of the same height).
 * Each alone misleads: a hunched pose joins head and shoulders in the band (the head reads too wide), a chair or a
 * bench drawn into the pose adds area. So a pose is shrunk (or grown) only as far as BOTH say, by the milder of the
 * two: the seated officer by 0.82, never by his joined shoulders' 0.62. Measured on the sprites the render downloads,
 * so the library needs no new column and every drawing already in it is measured the same way.
 *
 * A third measure, the head's own DISC (KI-726): the two above still let a head change size at a change of pose. The
 * run counts ears in a front view and not in a profile, and headphones, and a pose drawn with a larger head on the
 * same body adds little area, so the pair disagreed and the pose stayed as it was: story 1 rebuilt showed a head swell
 * by a fifth as its person turned to a door, read a paper or took a cap off. The disc is the largest circle that fits
 * inside the head: the widest part of the figure, top down, before it narrows to a neck (ears, a hat's brim, a raised
 * hand and a held thing are too thin to hold it). With it a pose is drawn at the MIDDLE of the three: one measure
 * misled by a bench, by joined shoulders or by a hat moves nothing. Where a picture's head is not told apart from its
 * body, the pair decides as before.
 *
 * A drawing off its person's model (KI-796): the picture model sometimes draws a pose with a far larger head on a far
 * smaller body than the person's base drawing (story 1's review official stamping: a head 1.4 times the size on a
 * smaller body, and another man's hair). No one size is right for it: at its head's size the body is a child's, at its
 * body's the head swells. So a pose both of whose head measures put its head OFF_MODEL times too large for its body is
 * drawn again by the drawing step (cast/service.ts), and until it is, a scene shows in its place a drawing of the same
 * person in the same shot that is on the model and holds them the same way, standing or seated (withoutOffModel); one
 * with no such drawing in its shot is shown as it is, at its head's size, and counted.
 *
 * The person's reference (KI-796): the model is the base drawing, unless most of the drawings a film shows of the
 * person are built unlike it (story 1's judge: a base with a small head on a tall body, and most of his poses with the
 * cartoon's big round head). Then the base is the odd one out: on screen the person is the build most of their
 * drawings share, so one of those, standing, is the reference every drawing of theirs is sized and judged against
 * (referenceOf), and the base drawing, with any pose built like it, is the one not shown: a head too small for its
 * body, the head's own disc plainly smaller against the figure's height as well (a desk drawn into a pose adds area
 * and reads small too, with the head as it was).
 *
 * One head place per person, whatever the pose (KI-735): the picture model puts the head in a different place across
 * each pose's picture (an arm flung out or a sack swung aboard widens it on one side), and the stage stands every pose
 * on the actor's one spot, so a change of pose slid the head sideways (story 1's cut measured up to a tenth of the
 * person's height). Each later pose is moved sideways by the difference, so the head stays where the actor's first
 * pose had it; the body moves under it, as a person's does.
 *
 * How far a drawing departs from its person's base drawing (DANGER-2, KI-850): the picture model sometimes draws a pose
 * as the base drawing again, whatever the pose's name (story 1's hangar crew "peering" and "eyebrows-up" with their
 * arms folded, as in their base drawing). Each picture's outline is fitted to one box (OUTLINE_SIZE) and laid over its
 * person's base drawing's: the share of the two that is not shared is the pose's departure (0: drawn as the base).
 */

/** The top share of a picture its head is looked for in. */
export const HEAD_BAND = 0.3;
/** Alpha above this is the figure. */
const SOLID = 32;
/** The smallest and largest share of the actor's height a pose is drawn at. */
export const POSE_SCALE = { min: 0.5, max: 1.3 } as const;
/** A change smaller than this is measuring noise: the pose is drawn at the actor's height. */
const NOISE = 0.06;
/** The head's disc is measured on the figure sampled down to this many rows at most: a share of its height, a few hundred rows are plenty. */
const DISC_ROWS = 320;
/** The head ends where the figure narrows to this share of the head's disc: a neck, or a chin over a narrower body. */
const NECK = 0.85;
/** A part smaller than this share of the widest part of the figure's top HEAD_REACH is not the head: a raised hand, a gavel, a hat's bobble. */
const SMALL_PART = 0.5;
/** The top share of a figure its widest part is looked for in, to tell a head from a raised hand. */
const HEAD_REACH = 0.6;
/** A head's middle is no lower than this share of the figure: a disc found lower is the body's (a head joined to it with no neck, or hidden). */
const HEAD_LOW = 0.45;
/** A pose whose head is drawn this many times too large for its body, against its person's base drawing, is off the model (KI-796). */
export const OFF_MODEL = 1.25;
/** A row of the head band counts toward the head's middle when its widest run is at least this share of the widest. */
const HEAD_ROW = 0.85;
/** The widest a pose picture may be against its height for its head to be placed by: a lying or flying figure's head is not at its top. */
const UPRIGHT = 1.2;
/**
 * Paper (KI-857): the paper-gap finder's near-white (providers' vision/gaps.ts): opaque past `alpha`, every channel at
 * least `min`, the channels within `spread` of each other. The cartoon's faces are tinted: paper is never a head.
 */
const PAPER = { alpha: 200, min: 240, spread: 12 } as const;
/** A head's disc more than this share paper is a held thing's, or takes in the paper round the head: it is found again with the paper clear (KI-857). */
export const HEAD_PAPER = 0.05;
/**
 * A disc found again with the paper clear and smaller than this share of the first, or out of the first's rows (a
 * body's), is not the head: the paper was the head's own (a face left unpainted); the first stands (KI-857).
 */
const PAPER_HEAD_LEAST = 0.5;
/** A pose moved by less than this share of the actor's height stays where it is (a pixel or two). */
export const SHIFT_NOISE = 0.005;
/**
 * A pose would be moved by more than this share of the actor's height only on a mis-measure (story 1's cut moved its
 * poses by 0.108 at most; its whole library by 0.17 against the base drawings, its upright poses): it stays where it is.
 */
export const MAX_POSE_SHIFT = 0.25;

/** What a pose picture is measured by: its head width and its opaque area, each against its height (pose-scale.ts). */
export interface FigureSize {
  /** The head's width over the picture's height. */
  head: number;
  /** The opaque pixels over the picture's height squared. */
  area: number;
  /** Where the head's middle is across the picture, a share of its width (KI-735; absent: not measured). */
  headX?: number;
  /** The picture's width over its height. */
  aspect?: number;
  /** The head's own size: the radius of the largest disc inside it, over the picture's height (KI-726; absent: no head told apart from the body). */
  disc?: number;
}

/** A picture's head and area against its height (null: no figure in it, or it could not be read). */
export async function figureSizeOf(bytes: Uint8Array): Promise<FigureSize | null> {
  return (await figureOf(bytes)).size;
}

/** A picture's measures (figureSizeOf), its head's outline (headShapeOfAlpha) and its figure's (outlineOfAlpha), from one reading of it. */
export async function figureOf(bytes: Uint8Array): Promise<{ size: FigureSize | null; shape: HeadShape | null; outline?: Uint8Array | null }> {
  try {
    const { data: rgba, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    if (!width || !height) return { size: null, shape: null };
    const data = new Uint8Array(width * height);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * channels + channels - 1]!;
    const head = headShareOfAlpha(data, width, height);
    let solid = 0;
    for (let i = 0; i < width * height; i++) if (data[i]! > SOLID) solid++;
    if (!head || !solid) return { size: null, shape: null };
    const found = headDiscOfPicture(rgba, channels, data, width, height);
    const at = found?.at ?? null;
    // A head found again off the paper is placed by its disc: the head band's widest runs are the paper's (KI-857).
    const headX = found?.offPaper ? at!.x / width : headXOfAlpha(data, width, height);
    const disc = at?.disc ?? null;
    const size = { head, area: solid / (height * height), ...(headX === null ? {} : { headX, aspect: width / height }), ...(disc === null ? {} : { disc }) };
    return { size, shape: found ? headShapeOf(found.alpha, width, height, found.at) : null, outline: outlineOfAlpha(data, width, height) };
  } catch {
    return { size: null, shape: null };
  }
}

/** The box a figure's outline is fitted to (DANGER-2): across and down, in cells. */
export const OUTLINE_SIZE = { w: 40, h: 80 } as const;

/**
 * A picture's figure fitted to OUTLINE_SIZE (DANGER-2, KI-850): its opaque pixels' bounds stretched to the box, each
 * cell solid where the picture is at the cell's middle. Null where the picture has nothing solid.
 */
export function outlineOfAlpha(alpha: Uint8Array, width: number, height: number): Uint8Array | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (alpha[y * width + x]! > SOLID) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const { w, h } = OUTLINE_SIZE;
  const out = new Uint8Array(w * h);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const x = Math.min(x1, x0 + Math.floor(((i + 0.5) * bw) / w));
      const y = Math.min(y1, y0 + Math.floor(((j + 0.5) * bh) / h));
      out[j * w + i] = alpha[y * width + x]! > SOLID ? 1 : 0;
    }
  return out;
}

/** How far two outlines (outlineOfAlpha) depart: the share of the cells either fills that only one fills (0: the same figure). */
export function outlinesApart(a: Uint8Array, b: Uint8Array): number {
  let either = 0;
  let one = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] || b[i]) either++;
    if (a[i] !== b[i]) one++;
  }
  return either ? one / either : 0;
}

/**
 * A drawing's head as the set's lines are checked against it (KI-829, heads.ts): the middle of its disc (headDiscOfAlpha)
 * and the figure's outline round it, along HEAD_RAYS.count rays fanned from straight up to HEAD_RAYS.reach either side.
 */
export interface HeadShape {
  /** The disc's middle: across (a share of the picture's width) and down (a share of its height). */
  x: number;
  y: number;
  /** The disc's radius, a share of the picture's height. */
  r: number;
  /** Along each ray (from the left round over the top to the right): where the figure ends, a share of the picture's height from the middle. */
  out: Float32Array;
  /** And where the figure starts again further out (an arm raised beside the head, a shoulder); Infinity: not within a radius of the end. */
  back: Float32Array;
}

/** The head's rays (HeadShape): how many, and how far round from straight up they reach either side (radians). */
export const HEAD_RAYS = { count: 41, reach: (2 * Math.PI) / 3 } as const;

/** A ray's angle from straight up, toward the picture's right (radians). */
export const headRayAngle = (k: number): number => -HEAD_RAYS.reach + (2 * HEAD_RAYS.reach * k) / (HEAD_RAYS.count - 1);

/** The head's outline round its disc's middle (HeadShape), over one alpha channel; the picture's edge ends the figure. */
export function headShapeOf(alpha: Uint8Array, width: number, height: number, at: { x: number; y: number; r: number }): HeadShape {
  const inside = (x: number, y: number) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    return ix >= 0 && iy >= 0 && ix < width && iy < height && alpha[iy * width + ix]! > SOLID;
  };
  const out = new Float32Array(HEAD_RAYS.count);
  const back = new Float32Array(HEAD_RAYS.count);
  const step = 0.5;
  // A ray's end is looked for out to as far again as the picture is tall; its figure again a radius past the end.
  const far = Math.max(width, height);
  for (let k = 0; k < HEAD_RAYS.count; k++) {
    const t = headRayAngle(k);
    const dx = Math.sin(t);
    const dy = -Math.cos(t);
    let d = 0;
    while (d < far && inside(at.x + dx * d, at.y + dy * d)) d += step;
    out[k] = d / height;
    let e = d + step;
    const until = d + Math.max(at.r, 2);
    while (e <= until && !inside(at.x + dx * e, at.y + dy * e)) e += step;
    back[k] = e <= until ? e / height : Number.POSITIVE_INFINITY;
  }
  return { x: at.x / width, y: at.y / height, r: at.r / height, out, back };
}

/** The figure's own top row (the picture is cut to its box, but a faint fringe may sit above the head); null: no figure. */
function figureTop(alpha: Uint8Array, width: number, height: number): number | null {
  for (let top = 0; top < height; top++) for (let x = 0; x < width; x++) if (alpha[top * width + x]! > SOLID) return top;
  return null;
}

/** headShareOf over one alpha channel (a byte per pixel, rows top to bottom). */
export function headShareOfAlpha(alpha: Uint8Array, width: number, height: number): number | null {
  const top = figureTop(alpha, width, height);
  if (top === null) return null;
  const band = Math.max(1, Math.round((height - top) * HEAD_BAND));
  let widest = 0;
  for (let y = top; y < Math.min(height, top + band); y++) {
    let run = 0;
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x]! > SOLID) {
        run++;
        if (run > widest) widest = run;
      } else run = 0;
    }
  }
  return widest ? widest / (height - top) : null;
}

/**
 * Where a picture's head is across it (KI-735), a share of its width: in each row of its head band, the middle of the
 * row's widest solid run; the median of those of the rows at least HEAD_ROW as wide as the widest (a raised hand's or a
 * held object's narrower rows are left out). The measure story 1's hand-made cut placed its poses by. Over one alpha
 * channel (a byte per pixel, rows top to bottom); null: no figure.
 */
export function headXOfAlpha(alpha: Uint8Array, width: number, height: number): number | null {
  const top = figureTop(alpha, width, height);
  if (top === null) return null;
  const band = Math.max(1, Math.round((height - top) * HEAD_BAND));
  const rows: { run: number; mid: number }[] = [];
  for (let y = top; y < Math.min(height, top + band); y++) {
    let best = 0;
    let mid = 0;
    let run = 0;
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x]! > SOLID) {
        run++;
        if (run > best) {
          best = run;
          mid = x + 1 - run / 2;
        }
      } else run = 0;
    }
    if (best) rows.push({ run: best, mid });
  }
  if (!rows.length) return null;
  const widest = Math.max(...rows.map((r) => r.run));
  const mids = rows.filter((r) => r.run >= HEAD_ROW * widest).map((r) => r.mid).sort((a, b) => a - b);
  const k = mids.length;
  return (k % 2 ? mids[(k - 1) / 2]! : (mids[k / 2 - 1]! + mids[k / 2]!) / 2) / width;
}

/**
 * One pass of the exact squared Euclidean distance transform (Felzenszwalb and Huttenlocher): for each of `n` cells in
 * a line, the least of (its distance to a cell)² + that cell's value `f`. `d` takes the result; `v` and `z` are scratch.
 */
function distancePass(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    d[q] = (q - v[k]!) * (q - v[k]!) + f[v[k]!]!;
  }
}

/**
 * The head's own size in a picture (KI-726): the radius of the largest disc that fits inside the head, over the
 * figure's height. Row by row from the figure's top, the largest disc inside the figure centred on the row (its
 * distance from the figure's edge) grows through the head and falls at the neck: the head's disc is the first such
 * peak that the figure then narrows from (to NECK of it). A peak under SMALL_PART of the widest part of the figure's top
 * (a raised hand, a gavel, a hat's bobble) is passed over. null where no peak narrows (a head joined to the body), or
 * where it sits lower than a head does (HEAD_LOW). Over one alpha channel (a byte per pixel, rows top to bottom).
 */
export function headDiscOfAlpha(alpha: Uint8Array, width: number, height: number): number | null {
  return headDiscAtOfAlpha(alpha, width, height)?.disc ?? null;
}

/**
 * The head's disc in a picture, its paper told from it (KI-857): the disc over its alpha channel (headDiscAtOfAlpha),
 * unless more than HEAD_PAPER of it is paper. That disc may not be the head's: story 1's district court judge raising a
 * stamp over their head had the paper the picture model left between their arms and their head read as head (the head
 * a third larger than it is: the drawing passed as on the judge's model and their head dropped at the change of pose),
 * and a clerk carrying a stack of paper had the stack read as their head. Then it is found again over the figure with
 * its paper clear. One smaller than PAPER_HEAD_LEAST of the first, or none, or one with its middle out of the first's
 * rows (a white face cleared leaves the body below to be read as a head), means the paper was the head's own (a face
 * left unpainted): the first stands. `rgba`: the picture's pixels, `channels` to a pixel, the last its alpha; `alpha`:
 * that channel. With the disc, the alpha it was found over (the head's outline is read over it) and whether it was
 * found again off the paper. null: no head told apart.
 */
export function headDiscOfPicture(
  rgba: Uint8Array,
  channels: number,
  alpha: Uint8Array,
  width: number,
  height: number,
): { at: { disc: number; x: number; y: number; r: number }; alpha: Uint8Array; offPaper: boolean } | null {
  const at = headDiscAtOfAlpha(alpha, width, height);
  if (!at) return null;
  // Its colour channels: three, or one grey (a grey picture's alpha is its second).
  const colours = channels >= 4 ? 3 : 1;
  const paper = (i: number): boolean => {
    if (alpha[i]! <= PAPER.alpha) return false;
    let lo = 255;
    let hi = 0;
    for (let c = 0; c < colours; c++) {
      const v = rgba[i * channels + c]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return lo >= PAPER.min && hi - lo <= PAPER.spread;
  };
  let inside = 0;
  let white = 0;
  for (let y = Math.max(0, Math.floor(at.y - at.r)); y <= Math.min(height - 1, Math.ceil(at.y + at.r)); y++)
    for (let x = Math.max(0, Math.floor(at.x - at.r)); x <= Math.min(width - 1, Math.ceil(at.x + at.r)); x++) {
      if ((x + 0.5 - at.x) ** 2 + (y + 0.5 - at.y) ** 2 > at.r * at.r || alpha[y * width + x]! <= SOLID) continue;
      inside++;
      if (paper(y * width + x)) white++;
    }
  if (!inside || white / inside <= HEAD_PAPER) return { at, alpha, offPaper: false };
  const clear = new Uint8Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) clear[i] = paper(i) ? 0 : alpha[i]!;
  const again = headDiscAtOfAlpha(clear, width, height);
  const head = again && again.disc >= PAPER_HEAD_LEAST * at.disc && Math.abs(again.y - at.y) <= at.r;
  return head ? { at: again, alpha: clear, offPaper: true } : { at, alpha, offPaper: false };
}

/** The head's disc (headDiscOfAlpha) and where its middle is in the picture (px: across, down). */
export function headDiscAtOfAlpha(alpha: Uint8Array, width: number, height: number): { disc: number; x: number; y: number; r: number } | null {
  if (!width || !height) return null;
  // The figure sampled down: the measure is a share of its height.
  const step = Math.max(1, height / DISC_ROWS);
  const w = Math.max(1, Math.round(width / step));
  const h = Math.max(1, Math.round(height / step));
  const FAR = 1e12;
  const g = new Float64Array(w * h);
  let top = -1;
  for (let y = 0; y < h; y++) {
    const row = Math.min(height - 1, Math.floor((y + 0.5) * step)) * width;
    for (let x = 0; x < w; x++) {
      if (alpha[row + Math.min(width - 1, Math.floor((x + 0.5) * step))]! > SOLID) {
        g[y * w + x] = FAR;
        if (top < 0) top = y;
      }
    }
  }
  if (top < 0) return null;
  // Each cell's squared distance to the nearest clear one, the picture's outside clear (a cell of margin each side).
  const n = Math.max(w, h) + 2;
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    f[0] = 0;
    f[h + 1] = 0;
    for (let y = 0; y < h; y++) f[y + 1] = g[y * w + x]!;
    distancePass(f, h + 2, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y + 1]!;
  }
  for (let y = 0; y < h; y++) {
    f[0] = 0;
    f[w + 1] = 0;
    for (let x = 0; x < w; x++) f[x + 1] = g[y * w + x]!;
    distancePass(f, w + 2, d, v, z);
    for (let x = 0; x < w; x++) g[y * w + x] = d[x + 1]!;
  }
  const rows = h - top;
  const widest = new Float64Array(rows);
  let big = 0;
  for (let i = 0; i < rows; i++) {
    let best = 0;
    for (let x = 0; x < w; x++) if (g[(top + i) * w + x]! > best) best = g[(top + i) * w + x]!;
    widest[i] = Math.sqrt(best);
    if (i < rows * HEAD_REACH && widest[i]! > big) big = widest[i]!;
  }
  let peak = 0;
  let at = 0;
  for (let i = 0; i < rows; i++) {
    if (widest[i]! > peak) {
      peak = widest[i]!;
      at = i;
    } else if (widest[i]! < NECK * peak) {
      if (peak >= SMALL_PART * big) {
        if (at > rows * HEAD_LOW) return null;
        // The disc's middle: the deepest cells of its row (their mean, where a ridge has several), in the picture's pixels.
        const deepest = peak * peak;
        let sum = 0;
        let n = 0;
        for (let x = 0; x < w; x++) if (g[(top + at) * w + x]! >= deepest - 0.5) (sum += x), n++;
        return { disc: peak / rows, x: (sum / Math.max(1, n) + 0.5) * step, y: (top + at + 0.5) * step, r: peak * step };
      }
      // A small part above the head: the climb starts again from here.
      peak = widest[i]!;
      at = i;
    }
  }
  return null;
}

/** The middle of three numbers. */
const middle = (a: number, b: number, c: number): number => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

/**
 * The share of the actor's height a pose is drawn at, from its measures and the base drawing's (1: as the actor's
 * height): the middle of what its head's width, its head's disc and its area say (KI-726). Where either picture's head
 * was not told apart from its body: as far as both its head's width and its area say, by the milder of the two; 1 where
 * they disagree.
 */
export function poseScaleOf(base: FigureSize | null, pose: FigureSize | null): number {
  if (!base || !pose) return 1;
  const byHead = base.head / pose.head;
  const byArea = Math.sqrt(base.area / pose.area);
  const raw = base.disc && pose.disc ? middle(byHead, base.disc / pose.disc, byArea) : byHead < 1 && byArea < 1 ? Math.max(byHead, byArea) : byHead > 1 && byArea > 1 ? Math.min(byHead, byArea) : 1;
  const s = Math.min(POSE_SCALE.max, Math.max(POSE_SCALE.min, raw));
  return Math.abs(s - 1) < NOISE ? 1 : Math.round(s * 100) / 100;
}

/**
 * How many times too large a pose's head is drawn for its body, against its person's base drawing (1: built as the
 * base; KI-796): what its area says its scale is over what its head says, by the milder of the head's two measures
 * (both must put the head too large). A prop drawn into the pose (a desk, a flight of stairs) adds area and so reads
 * the other way, under 1. null where either picture's head was not told apart from its body, or either is not upright
 * (a lying or flying figure's head is not at its top).
 */
export function headForBodyOf(base: FigureSize | null, pose: FigureSize | null): number | null {
  if (!base?.disc || !pose?.disc || !base.aspect || !pose.aspect || base.aspect > UPRIGHT || pose.aspect > UPRIGHT) return null;
  return Math.sqrt(base.area / pose.area) / Math.max(base.head / pose.head, base.disc / pose.disc);
}

/** Whether a pose is drawn off its person's model (KI-796): its head OFF_MODEL times too large for its body, or more. */
export const offModel = (base: FigureSize | null, pose: FigureSize | null): boolean => (headForBodyOf(base, pose) ?? 1) >= OFF_MODEL;

/** A character's base drawing, from one of its pose sprites' paths (cast/characters/<key>/<pose>.png). */
export const basePathOf = (sprite: string): string | null => {
  const m = /^cast\/characters\/([^/]+)\/[^/]+\.png$/.exec(sprite);
  return m ? `cast/characters/${m[1]}/base.png` : null;
};

/**
 * The scale of every pose sprite the render has, against its character's reference: the base drawing, or the drawing
 * `references` names for it (base path → reference path, KI-796: the base drawing is then sized against it as a pose
 * is). Those of a character whose reference was not measured are left out: drawn at the actor's height.
 */
export function poseScales(heads: ReadonlyMap<string, FigureSize | null>, references?: ReadonlyMap<string, string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [path, head] of heads) {
    const base = basePathOf(path);
    if (!base) continue;
    const reference = references?.get(base) ?? base;
    if (reference === path) continue;
    const s = poseScaleOf(heads.get(reference) ?? null, head);
    if (s !== 1) out.set(path, s);
  }
  return out;
}

/** The least drawings of a person built unlike their base drawing for one of them to be the person's reference. */
const REFERENCE_MIN = 2;

/**
 * The drawing a person's drawings are sized and judged against where it is not their base drawing (KI-796), or null:
 * the base is the reference. Where most of the drawings a film shows of a person (`poses`, at least REFERENCE_MIN of
 * them) are built unlike the base, a head OFF_MODEL times too large for the body or more, the base is the odd one out:
 * the reference is one of those drawings, standing (`low`: seated or low ones are not it), the one in the middle of
 * them by its build (of an even number, the one nearer the base's). None standing: the base stays.
 */
export function referenceOf(base: FigureSize | null, poses: readonly (readonly [string, FigureSize])[], low: (sprite: string) => boolean = () => false): string | null {
  const known = poses.map(([path, size]) => ({ path, size, by: headForBodyOf(base, size) })).filter((x) => x.by !== null);
  const unlike = known.filter((x) => x.by! >= OFF_MODEL);
  if (unlike.length < REFERENCE_MIN || unlike.length * 2 <= known.length) return null;
  const standing = unlike.filter((x) => !low(x.path)).sort((x, y) => x.by! - y.by! || x.path.localeCompare(y.path));
  return standing.length ? standing[Math.floor((standing.length - 1) / 2)]!.path : null;
}

/**
 * A stage scene with each pose drawn at its scale: the pose's own, where the render measured it. A scaled-up pose is
 * kept under the top of the frame. Nothing else changes.
 */
export function withPoseScales(params: RenderStageParams, scaleOf: (sprite: string) => number | undefined): RenderStageParams {
  let changed = false;
  const actors = params.actors.map((a) => {
    const room = (a.y - 0.02) / a.height;
    let mine = false;
    const poses = a.poses.map((p) => {
      const s = scaleOf(p.sprite);
      if (s === undefined || s === 1) return p;
      mine = true;
      return { ...p, scale: Math.round(Math.min(s, Math.max(1, room)) * 100) / 100 };
    });
    if (!mine) return a;
    changed = true;
    return { ...a, poses };
  });
  return changed ? { ...params, actors } : params;
}

/** What withoutOffModel needs to know of the drawings beyond which are off the model. */
export interface OffModelOptions {
  /** Whether a drawing shows its person seated or low (kneeling, crouching): a stand-in holds the person the same way. Absent: none does. */
  low?: (sprite: string) => boolean;
  /** The person's reference drawing, standing and on the model, where the run has it (null: none): what stands in for a standing pose with no stand-in in its shot. */
  reference?: (sprite: string) => string | null;
}

/**
 * A stage scene without its drawings off their person's model (KI-796): a pose drawn with a head far too large (or,
 * against a reference that is not the base, too small) for its body (`off`) is not shown where another drawing can
 * stand in for it. In its place the person holds a drawing on the model that holds them the same way (standing, or
 * seated or low: a seated person is never stood up): the one they show before it in the shot, else the one after it,
 * else, for a standing pose, their reference drawing. One with none of those keeps the pose (`kept`): it is shown as
 * it is drawn. A stand-in that is the drawing already showing is folded into it (a turn's start kept: the stage needs a
 * pose there). The stand-in is sized and placed as its own drawing (the build sizes and places every pose after this).
 * `swapped`: the drawings not shown, once each time.
 */
export function withoutOffModel(params: RenderStageParams, off: (sprite: string) => boolean, o: OffModelOptions = {}): { params: RenderStageParams; swapped: string[]; kept: string[] } {
  const swapped: string[] = [];
  const kept: string[] = [];
  const low = (sprite: string): boolean => !!o.low?.(sprite);
  const actors = params.actors.map((a) => {
    if (!a.poses.some((p) => off(p.sprite))) return a;
    const standIn = (i: number): string | null => {
      const mine = low(a.poses[i]!.sprite);
      const fits = (sprite: string): boolean => !off(sprite) && low(sprite) === mine;
      for (let j = i - 1; j >= 0; j--) if (fits(a.poses[j]!.sprite)) return a.poses[j]!.sprite;
      for (let j = i + 1; j < a.poses.length; j++) if (fits(a.poses[j]!.sprite)) return a.poses[j]!.sprite;
      const reference = mine ? null : (o.reference?.(a.poses[i]!.sprite) ?? null);
      return reference && fits(reference) ? reference : null;
    };
    const turns = a.turns ?? [];
    const poses: StagePose[] = [];
    // Whether the drawing now showing stands in for one not shown: a pose showing the same drawing right after folds into it too.
    let stoodIn = false;
    let mine = false;
    a.poses.forEach((p, i) => {
      const sprite = off(p.sprite) ? standIn(i) : null;
      const last = poses.at(-1);
      if (sprite === null) {
        if (off(p.sprite)) kept.push(p.sprite);
        if (stoodIn && last && last.sprite === p.sprite && !turns.includes(p.atMs)) return;
        poses.push(p);
        stoodIn = false;
        return;
      }
      mine = true;
      swapped.push(p.sprite);
      stoodIn = true;
      if (last && last.sprite === sprite && !turns.includes(p.atMs)) return;
      const { scale: _scale, dx: _dx, ...rest } = p;
      poses.push({ ...rest, sprite });
    });
    return mine ? { ...a, poses } : a;
  });
  return swapped.length ? { params: { ...params, actors }, swapped, kept } : { params, swapped, kept };
}

/** Where a pose picture's head is (KI-735): across it, a share of its width, and the picture's width over its height. */
export interface PoseHead {
  x: number;
  aspect: number;
}

/** A pose's head off its picture's middle, a share of the actor's height (the picture drawn at the pose's scale). */
const headOffset = (head: PoseHead, scale = 1): number => (head.x - 0.5) * head.aspect * scale;

/** A sprite's head where it is measured and the picture is upright (a lying or flying figure's head is not at its top). */
const uprightHead = (headOf: (sprite: string) => PoseHead | undefined, sprite: string): PoseHead | undefined => {
  const h = headOf(sprite);
  return h && h.aspect > 0 && h.aspect <= UPRIGHT ? h : undefined;
};

/**
 * Where a pose's head is drawn from the spot its actor stands on (KI-735), a share of the frame's width: its head off
 * its picture's middle plus its sideways move, mirrored with the actor (the picture's middle where the head is not
 * measured or the pose is not upright). What a place remembers a person by between its shots (places.ts).
 */
export const headPlaceOf =
  (headOf: (sprite: string) => PoseHead | undefined) =>
  (a: Pick<StageActor, 'height' | 'flip'>, pose: Pick<StagePose, 'sprite' | 'scale' | 'dx'>): number => {
    const head = uprightHead(headOf, pose.sprite);
    return poseShiftOf({ dx: (head ? headOffset(head, pose.scale) : 0) + (pose.dx ?? 0) }, a.height, a.flip) / FRAME_ASPECT;
  };

/**
 * A stage scene with each person's head kept where their first pose had it through their changes of pose (KI-735):
 * each later pose moved sideways (`dx`, mirrored with the actor) by the difference between its head's place and the
 * first pose's, at their scales (withPoseScales first). The first upright measured pose is the anchor; a pose not
 * measured, lying or flying (wider than UPRIGHT), or that would move by more than MAX_POSE_SHIFT stays where it stands.
 * A pose drawn after the actor turns round (KI-740) is mirrored, so it is moved to put its mirrored head on the same
 * place (a turn starts a pose: places.ts puts one there). The pose the actor opens in is never moved (KI-817): a
 * sideways move left on it (its head kept on a pose since taken off before it: someone kept on from the cut opens in
 * the pose they came on in, KI-815) is folded into where they stand, since every step before this one stood them by
 * where that pose is drawn: taken off, story 1's newspaper reader moved 2% of the frame at a cut. Nothing else changes.
 */
export function withHeadsKept(params: RenderStageParams, headOf: (sprite: string) => PoseHead | undefined): RenderStageParams {
  const upright = (sprite: string) => uprightHead(headOf, sprite);
  let changed = false;
  const actors = params.actors.map((a) => {
    // The opening pose drawn where it is: its own move is where they stand (every pose's move is set again below).
    const opening = a.poses[0]?.dx ?? 0;
    const x = opening ? a.x + poseShiftOf({ dx: opening }, a.height, facingAt(a, a.poses[0]!.atMs)) / FRAME_ASPECT : a.x;
    const anchor = a.poses.findIndex((p) => upright(p.sprite));
    const at = anchor < 0 ? 0 : headOffset(upright(a.poses[anchor]!.sprite)!, a.poses[anchor]!.scale);
    // Turned round from the anchor's way (an odd number of turns between them): the head's offset is mirrored.
    const turnedAt = (ms: number) => (a.turns ?? []).filter((t) => t <= ms).length % 2 === 1;
    const anchorTurned = anchor < 0 ? false : turnedAt(a.poses[anchor]!.atMs);
    let mine = false;
    const poses = a.poses.map((p, i) => {
      const head = anchor < 0 || i === anchor ? undefined : upright(p.sprite);
      const raw = head ? (turnedAt(p.atMs) === anchorTurned ? at : -at) - headOffset(head, p.scale) : 0;
      const dx = Math.abs(raw) >= SHIFT_NOISE && Math.abs(raw) <= MAX_POSE_SHIFT ? Math.round(raw * 1000) / 1000 : 0;
      if ((p.dx ?? 0) === dx) return p;
      mine = true;
      if (dx) return { ...p, dx };
      const { dx: _gone, ...kept } = p;
      return kept;
    });
    if (!mine) return a;
    changed = true;
    return { ...a, x, poses };
  });
  return changed ? { ...params, actors } : params;
}

/**
 * What the render measures of its character sprites: each pose's scale (STAGE-1), where each picture's head is
 * (KI-735), each drawing off its person's model with how many times too large its head is for its body (KI-796; under
 * 1: too small, against a reference that is not the base), every picture's measures (the check of a head's size
 * through a change of pose reads them, continuity.ts), and the people whose reference is not their base drawing (base
 * path → reference path, KI-796).
 */
export interface MeasuredPoses {
  scales: Map<string, number>;
  heads: Map<string, PoseHead>;
  offModel: Map<string, number>;
  sizes: Map<string, FigureSize>;
  references: Map<string, string>;
  /** Each picture's head outline, where its head is told apart from its body (KI-829, heads.ts). */
  shapes: Map<string, HeadShape>;
  /** Each pose picture's departure from its person's base drawing (DANGER-2, KI-850: outlinesApart; 0, drawn as the base), where both were read. */
  apart: Map<string, number>;
}

/** The pose scales of the character sprites among `paths`, each picture read with `read` (null: not had; left out). */
export async function measurePoseScales(paths: Iterable<string>, read: (path: string) => Promise<Uint8Array | null>): Promise<Map<string, number>> {
  return (await measurePoses(paths, read)).scales;
}

/**
 * The pose scales and head places of the character sprites among `paths`, each picture read with `read` (null: not
 * had; left out). `low`: whether a drawing shows its person seated or low (never a person's reference, referenceOf).
 */
export async function measurePoses(paths: Iterable<string>, read: (path: string) => Promise<Uint8Array | null>, o: { low?: (sprite: string) => boolean } = {}): Promise<MeasuredPoses> {
  const heads = new Map<string, FigureSize | null>();
  const shapes = new Map<string, HeadShape>();
  const outlines = new Map<string, Uint8Array>();
  const measureOne = async (path: string) => {
    const bytes = await read(path);
    const { size, shape, outline } = bytes ? await figureOf(bytes) : { size: null, shape: null, outline: null };
    heads.set(path, size);
    if (shape) shapes.set(path, shape);
    if (outline) outlines.set(path, outline);
  };
  for (const path of paths) {
    if (!basePathOf(path) || heads.has(path)) continue;
    await measureOne(path);
  }
  // A character's base drawing is measured even where no scene shows it.
  for (const path of [...heads.keys()]) {
    const base = basePathOf(path)!;
    if (heads.has(base)) continue;
    await measureOne(base);
  }
  const places = new Map<string, PoseHead>();
  const offModel = new Map<string, number>();
  const sizes = new Map<string, FigureSize>();
  // Each person's poses, by their base drawing's path.
  const byPerson = new Map<string, [string, FigureSize][]>();
  for (const [path, size] of heads) {
    if (!size) continue;
    sizes.set(path, size);
    if (size.headX !== undefined && size.aspect) places.set(path, { x: size.headX, aspect: size.aspect });
    const base = basePathOf(path)!;
    if (base !== path) byPerson.set(base, [...(byPerson.get(base) ?? []), [path, size]]);
  }
  // The person's reference: their base drawing, or one of the drawings most of theirs are built like (KI-796).
  const references = new Map<string, string>();
  for (const [base, poses] of byPerson) {
    const reference = referenceOf(heads.get(base) ?? null, poses, o.low);
    if (reference) references.set(base, reference);
  }
  for (const [path, size] of sizes) {
    const base = basePathOf(path)!;
    const reference = references.get(base);
    if (path === (reference ?? base)) continue;
    const model = heads.get(reference ?? base) ?? null;
    const by = headForBodyOf(model, size);
    if (by === null) continue;
    // Against the base, only a head too large tells. Against a reference that is not the base, the base and the
    // drawings built like it read too small: there the head's own disc is plainly smaller against the figure's height
    // as well (a desk or a flight of stairs drawn into a pose adds area and reads small too, with the head as it was).
    const small = reference !== undefined && by <= 1 / OFF_MODEL && model!.disc! / size.disc! >= OFF_MODEL;
    if (by >= OFF_MODEL || small) offModel.set(path, Math.round(by * 100) / 100);
  }
  // Each pose's departure from its person's base drawing (DANGER-2).
  const apart = new Map<string, number>();
  for (const [path, outline] of outlines) {
    const base = basePathOf(path)!;
    const of = outlines.get(base);
    if (path !== base && of) apart.set(path, Math.round(outlinesApart(outline, of) * 1000) / 1000);
  }
  return { scales: poseScales(heads, references), heads: places, offModel, sizes, references, shapes, apart };
}
