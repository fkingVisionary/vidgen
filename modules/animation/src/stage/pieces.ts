import { RENDER_LIMITS, type RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { onFloor, ownedFloors } from './floors.ts';
import { actorHalfWidth, type SpriteAspect } from './motion.ts';
import { FRAME_ASPECT, flies, isInsertCard } from './rules.ts';
import { solidsAtFeet } from './spacing.ts';
import type { Floor, SetPiece, SetSurfaces, Solid, Stand } from './surfaces.ts';

/**
 * Pieces of a set (KI-787, KI-708): the furniture standing in front of its people's feet, cut from the set's picture
 * and drawn over the people behind it.
 *
 * People are drawn over the set: a set is one flat picture, every person on top of it. A dock, a court's table or a
 * café's tables standing in front of where people stand are painted in that picture, so whoever stands behind one is
 * drawn over it, as if standing in it (KI-709 keeps people clear of such things instead, and a room whose furniture
 * fills its floor then has no room for its people: KI-787). The hand-made cut of story 1 put the court's dock and table
 * fronts, cut from the set, over the people behind them, and the café's tables over its customers.
 *
 * - Which things: of each floor of a set (KI-781), the solid things its reading says stand at its people's feet
 *   (spacing.ts's solidsAtFeet), whose front meets the floor at least PIECE_BEHIND of a standing adult's height in front
 *   of the feet line: someone standing on the floor is behind it. A desk whose front is at the feet line is not cut:
 *   someone at it stands in front of it, drawn over it as they should be.
 * - How it is cut: two local vision models (no call to pay for; packages/providers' vision tools) read the set's
 *   picture: what is a thing in it and what is not (a cut-out mask), and how near each pixel is (a depth map). The piece
 *   is the things joined to the solid's foot (from its front line up), no further back than a depth that steps from
 *   none (the whole thing) to its nearest part: the first that is a thing of its own (it reaches neither side of the
 *   stretch around it nor the top of the picture) and lies in front of the feet line (its far tenth no further than the
 *   floor there) or comes out whole (little of its edge cut through another thing). Its edge where the mask is unsure
 *   keeps the mask's softness.
 * - When it is not cut: a picture the mask reads as mostly things (no reading of it to trust), a thing the mask does
 *   not see at the solid's foot, one joined to the things beside or behind it at every depth, or one so tall it would
 *   hide most of a person behind it (more than PIECE_HIDES of a standing adult). The set is then staged as before (its
 *   people kept clear of the thing, KI-709): a piece is never guessed.
 * - Where it is drawn: exactly where it is in the picture (the picture covers the frame, so each pixel of the piece lands
 *   on its own pixel of the set), at its size, with no shadow and in the set's own light (the renderer grades the
 *   people to the set, never a piece: it is the set).
 * - What it is drawn over (withPieces): a person stood behind it (all of a scene's people stand on one feet line), and a
 *   prop ending on the floor behind it, unless it would hide most of either (a crouching person, a small bag: those stay
 *   drawn over it, seen). What is drawn over it: a prop resting on it or standing in front of it, and one thrown or
 *   dropped past it (drawn over people, as before; a thing held is a pose of its holder). Shapes, and the props riding
 *   on them, are left as they are. A scene nobody stands behind it in has no piece: the set is the same picture without
 *   one.
 * - What it frees: a solid thing with a piece is no longer kept clear (spacing.ts): people may stand behind it. Story
 *   1's court has room for its defendants in the dock.
 */

/** How far in front of a floor's feet line a solid thing's front meets the floor for its people to stand behind it: a share of a standing adult's height there. */
export const PIECE_BEHIND = 0.08;
/** The most of a standing adult's height a piece may stand above the feet line (a person behind it shows their head and shoulders): story 1's dock hides 58%. */
export const PIECE_HIDES = 0.65;
/** A person behind a piece shows at least this share of their figure, or they are drawn over it (a crouching robber behind a dock is seen, as before). */
export const PERSON_SHOWN_LEAST = 0.3;
/** A prop behind a piece is hidden by at most this share of it, or it is drawn over it (a small bag on the floor behind the dock is seen, as before). */
export const PROP_HIDDEN_MOST = 0.5;
/** A mask over more than this share of a picture says everything in it is a thing: no reading of it to cut from. */
export const OBJECTS_MOST = 0.5;
/** How sure the mask is that a pixel is a thing (0–255): at least this. */
const OBJECT = 128;
/** Below this the mask is sure a pixel is not a thing (the floor, a wall). */
const NOT_OBJECT = 64;
/** The band at a solid thing's foot its piece starts from: from this far above its front line (a share of the picture's height)… */
const SEED_UP = 0.06;
/** …to this far below it. */
const SEED_DOWN = 0.03;
/** The band must be at least this share a thing, and this many pixels, for the thing to be seen at its foot. */
const SEED_SHARE = 0.03;
const SEED_PIXELS = 150;
/** The stretch a piece may take: its solid's width and this much either side (a share of the picture's width)… */
const SPREAD = 0.1;
/** …from its foot up to this far above it. */
const MAX_UP = 0.75;
/** The cut's version: a stored cut (set-pieces.ts) made by other code is made again. */
export const PIECES_VERSION = 1;
/** How far behind the near quarter of its foot (in the depth map's 0–255) the piece reaches, from the whole thing to its nearest part. */
export const PIECE_STEPS = [256, 96, 64, 48, 32, 20, 10] as const;
/** A cut whose edge runs through another thing along at most this share of it comes out whole. */
const CUT_MOST = 0.2;
/** The depth map's give (0–255): a piece whose far tenth is this little behind the floor at the feet line is in front of it. */
const DEPTH_SLACK = 10;
/** The least size of a piece (the render's least prop height). */
const LEAST_HEIGHT = 0.02;

/** A set's picture as the vision models read it, each W×H: its pixels (RGBA), how sure the mask is each is a thing (0–255), how near each is (0–255, near = bright). */
export interface SetRaster {
  width: number;
  height: number;
  rgba: Uint8Array;
  object: Uint8Array;
  depth: Uint8Array;
}

/** A piece as cut, before its picture is stored: SetPiece without its path, with its pixels. */
export interface PieceCut extends Omit<SetPiece, 'sprite'> {
  /** Its box in the picture's pixels. */
  px: { x0: number; y0: number; w: number; h: number };
  /** Its pixels, w×h RGBA: the set's own, transparent where the piece is not. */
  rgba: Uint8Array;
  /** How far behind its foot's near quarter it reaches (PIECE_STEPS). */
  step: number;
}

/** A solid thing worth cutting: the floor it stands on, that floor's stand. */
export interface PieceSolid {
  solid: Solid;
  floor: string | null;
  stand: Stand;
  /** The front of a raised floor that is someone's (BENCH-1, KI-841: frontOf), cut by cutFront. */
  front?: true;
}

/**
 * The front of a raised floor that is someone's (BENCH-1, KI-841, floors.ts ownedFloors: the judge's bench), as a solid
 * thing standing on it: what its owner stands behind. Its label is the floor's, its front PIECE_BEHIND of a standing
 * adult there in front of its feet line, across its stretch.
 */
export const frontOf = (f: Floor): Solid => ({ label: f.label, y: f.y + PIECE_BEHIND * f.person, x0: f.x0, x1: f.x1 });

/** Whether a piece is the front of a raised floor that is someone's (frontOf): its floor's own label. */
export const isFront = (k: Pick<SetPiece, 'solid' | 'floor'>): boolean => k.floor !== null && k.solid.label === k.floor;

/**
 * The solid things of a set worth a piece (see above): of each of its floors, those at its people's feet (solidsAtFeet)
 * whose front meets the floor at least PIECE_BEHIND of a standing adult in front of the feet line; and the front of each
 * raised floor that is someone's (frontOf, KI-841). None where the reading says nothing of where people stand.
 */
export function pieceSolids(s: SetSurfaces | null | undefined): PieceSolid[] {
  if (!s?.stand) return [];
  const bare: SetSurfaces = { ...s, pieces: [] };
  const floors: (string | null)[] = [null, ...(s.floors ?? []).map((f) => f.label)];
  const at = floors.flatMap((floor) => {
    const view = onFloor(bare, floor);
    const stand = view?.stand;
    if (!view || !stand) return [];
    return solidsAtFeet(view)
      .filter((k) => k.y >= stand.y + PIECE_BEHIND * stand.person - 1e-9)
      .map((solid) => ({ solid, floor, stand }));
  });
  // The front of each raised floor that is someone's (BENCH-1, KI-841).
  const fronts = ownedFloors(s).map(({ floor }): PieceSolid => ({ solid: frontOf(floor), floor: floor.label, stand: floor, front: true }));
  return [...at, ...fronts];
}

/** The share of a picture the mask reads as things. */
export function objectShare(r: Pick<SetRaster, 'object'>): number {
  let n = 0;
  for (let i = 0; i < r.object.length; i++) if (r.object[i]! >= OBJECT) n++;
  return r.object.length ? n / r.object.length : 0;
}

/** The p-quantile of 0–255 values counted in a histogram of `n` of them. */
function quantile(hist: Uint32Array, n: number, p: number): number {
  const want = Math.min(n - 1, Math.max(0, Math.floor(p * n)));
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += hist[v]!;
    if (seen > want) return v;
  }
  return 255;
}

/**
 * How near the floor at a stand's feet line is (the depth map's middle there, over its stretch, of the pixels the mask
 * says are not things); a row or two either side where too few are. Null: none to read.
 */
export function floorDepth(r: SetRaster, stand: Stand): number | null {
  const { width: W, height: H } = r;
  const c0 = Math.max(0, Math.round(stand.x0 * W));
  const c1 = Math.min(W - 1, Math.round(stand.x1 * W));
  const hist = new Uint32Array(256);
  let n = 0;
  const rows = new Set<number>();
  for (const dy of [0, 0.01, 0.02]) {
    for (const y of [stand.y - dy, stand.y + dy]) {
      const row = Math.max(0, Math.min(H - 1, Math.round(y * H)));
      if (rows.has(row)) continue;
      rows.add(row);
      for (let x = c0; x <= c1; x++) {
        const i = row * W + x;
        if (r.object[i]! < NOT_OBJECT) {
          hist[r.depth[i]!]!++;
          n++;
        }
      }
    }
    if (n >= 20) return quantile(hist, n, 0.5);
  }
  return null;
}

/**
 * Where a box of the picture's pixels is drawn in the frame, as shares of the frame: the picture covers the frame
 * (the renderer draws a set with objectFit cover, centred), so a picture of the frame's own shape lands pixel for pixel.
 */
export function pictureToFrame(px: { x0: number; y0: number; w: number; h: number }, W: number, H: number, aspect: number = FRAME_ASPECT): SetPiece['box'] {
  // In frame heights: the picture scaled by c, centred (a picture of the frame's shape exactly over it).
  const c = Math.max(aspect / W, 1 / H);
  const ox = (aspect - W * c) / 2;
  const oy = (1 - H * c) / 2;
  // Rounded to a millionth of a millionth of the frame: the float dust of the sums off (a picture of the frame's shape is exactly it).
  const tidy = (v: number) => Math.round(v * 1e12) / 1e12 + 0;
  return { x0: tidy((ox + px.x0 * c) / aspect), y0: tidy(oy + px.y0 * c), x1: tidy((ox + (px.x0 + px.w) * c) / aspect), y1: tidy(oy + (px.y0 + px.h) * c) };
}

/** Why a solid thing has no piece, or its piece. */
export type PieceResult = { ok: true; cut: PieceCut } | { ok: false; why: string };

/** One solid thing's piece (see above), or why it has none. */
export function cutPiece(r: SetRaster, k: PieceSolid, aspect: number = FRAME_ASPECT): PieceResult {
  const { width: W, height: H, object, depth } = r;
  const { solid: s, stand } = k;
  const col = (x: number) => Math.max(0, Math.min(W - 1, Math.round(x * W)));
  const row = (y: number) => Math.max(0, Math.min(H - 1, Math.round(y * H)));
  // The band at its foot.
  const b = { c0: col(s.x0), c1: col(s.x1), r0: row(s.y - SEED_UP), r1: row(s.y + SEED_DOWN) };
  const seed = new Uint32Array(256);
  let seeds = 0;
  for (let y = b.r0; y <= b.r1; y++)
    for (let x = b.c0; x <= b.c1; x++) {
      const i = y * W + x;
      if (object[i]! >= OBJECT) {
        seed[depth[i]!]!++;
        seeds++;
      }
    }
  const share = seeds / ((b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1));
  if (share < SEED_SHARE || seeds < SEED_PIXELS) return { ok: false, why: `not seen at its foot (${Math.round(share * 100)}% of the band there is a thing)` };
  const near = quantile(seed, seeds, 0.25);
  const floor = floorDepth(r, stand);
  // The stretch it may take, from its foot up.
  const R = { c0: col(s.x0 - SPREAD), c1: col(s.x1 + SPREAD), r0: row(s.y - MAX_UP), r1: b.r1 };
  const w = R.c1 - R.c0 + 1;
  const h = R.r1 - R.r0 + 1;
  const minSize = Math.max(400, 0.0004 * W * H);
  const comp = new Int32Array(w * h);
  const stack: number[] = [];
  let why = 'joined to the things beside or behind it at every depth';
  for (const step of PIECE_STEPS) {
    const dMin = near - step;
    comp.fill(-1);
    const isThing = (x: number, y: number) => {
      const i = (y + R.r0) * W + (x + R.c0);
      return object[i]! >= OBJECT && depth[i]! >= dMin;
    };
    const sizes: number[] = [];
    const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [];
    // The things joined to its foot at this depth (eight ways round), each a part.
    for (let y = b.r0 - R.r0; y <= b.r1 - R.r0; y++)
      for (let x = b.c0 - R.c0; x <= b.c1 - R.c0; x++) {
        const i = y * w + x;
        if (comp[i] !== -1 || !isThing(x, y)) continue;
        const n = sizes.length;
        comp[i] = n;
        stack.push(i);
        let size = 0;
        const bx = { x0: x, x1: x, y0: y, y1: y };
        while (stack.length) {
          const j = stack.pop()!;
          size++;
          const yy = (j / w) | 0;
          const xx = j % w;
          if (xx < bx.x0) bx.x0 = xx;
          if (xx > bx.x1) bx.x1 = xx;
          if (yy < bx.y0) bx.y0 = yy;
          if (yy > bx.y1) bx.y1 = yy;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const ny = yy + dy;
              const nx = xx + dx;
              if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue;
              const m = ny * w + nx;
              if (comp[m] === -1 && isThing(nx, ny)) {
                comp[m] = n;
                stack.push(m);
              }
            }
        }
        sizes.push(size);
        boxes.push(bx);
      }
    // Its parts big enough to be part of a thing (crumbs left out).
    const keep = new Uint8Array(sizes.length);
    let kept = 0;
    for (let c = 0; c < sizes.length; c++) if (sizes[c]! >= minSize) (keep[c] = 1), kept++;
    if (!kept) return { ok: false, why: 'nothing big enough at its foot' };
    const parts = boxes.filter((_, c) => keep[c]);
    const box = { x0: Math.min(...parts.map((p) => p.x0)), x1: Math.max(...parts.map((p) => p.x1)), y0: Math.min(...parts.map((p) => p.y0)), y1: Math.max(...parts.map((p) => p.y1)) };
    // Run into the stretch's sides (not the picture's edge) or its top: joined to something beyond it. Nearer, then.
    if ((R.c0 > 0 && box.x0 <= 0) || (R.c1 < W - 1 && box.x1 >= w - 1) || (R.r0 > 0 && box.y0 <= 0)) {
      why = 'joined to the things beside or behind it at every depth';
      continue;
    }
    // Too tall: it would hide most of whoever stands behind it.
    if (stand.y - (box.y0 + R.r0) / H > PIECE_HIDES * stand.person + 1e-9) {
      why = `taller than ${Math.round(PIECE_HIDES * 100)}% of a person behind it at every depth`;
      continue;
    }
    const isKept = (i: number) => comp[i]! >= 0 && keep[comp[i]!] === 1;
    // How far back it reaches (its far tenth), and how much of its edge runs through another thing.
    const reach = new Uint32Array(256);
    let area = 0;
    let edge = 0;
    let through = 0;
    for (let y = box.y0; y <= box.y1; y++)
      for (let x = box.x0; x <= box.x1; x++) {
        const i = y * w + x;
        if (!isKept(i)) continue;
        const g = (y + R.r0) * W + (x + R.c0);
        reach[depth[g]!]!++;
        area++;
        let isEdge = false;
        let isThrough = false;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          if (isKept(ny * w + nx)) continue;
          isEdge = true;
          if (object[(ny + R.r0) * W + (nx + R.c0)]! >= OBJECT) isThrough = true;
        }
        if (isEdge) edge++;
        if (isThrough) through++;
      }
    const far = quantile(reach, area, 0.1);
    const cut = edge ? through / edge : 0;
    const inFront = floor !== null && far >= floor - DEPTH_SLACK;
    if (!inFront && cut > CUT_MOST) {
      why = floor === null ? 'the floor at the feet line could not be read, and it does not come out whole at any depth' : 'lies behind the feet line and does not come out whole at any depth';
      continue;
    }
    // The piece: its parts at full strength, its soft edge where the mask is unsure.
    const pw = box.x1 - box.x0 + 1;
    const ph = box.y1 - box.y0 + 1;
    if (ph / H < LEAST_HEIGHT) return { ok: false, why: 'too small to draw' };
    const out = new Uint8Array(pw * ph * 4);
    for (let y = 0; y < ph; y++)
      for (let x = 0; x < pw; x++) {
        const lx = x + box.x0;
        const ly = y + box.y0;
        const g = (ly + R.r0) * W + (lx + R.c0);
        let a = 0;
        if (isKept(ly * w + lx)) a = 255;
        else if (object[g]! > 0 && depth[g]! >= dMin) {
          for (let dy = -1; dy <= 1 && !a; dy++)
            for (let dx = -1; dx <= 1 && !a; dx++) {
              const ny = ly + dy;
              const nx = lx + dx;
              if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue;
              if (isKept(ny * w + nx)) a = object[g]!;
            }
        }
        const o = (y * pw + x) * 4;
        out[o] = r.rgba[g * 4]!;
        out[o + 1] = r.rgba[g * 4 + 1]!;
        out[o + 2] = r.rgba[g * 4 + 2]!;
        out[o + 3] = a;
      }
    const px = { x0: box.x0 + R.c0, y0: box.y0 + R.r0, w: pw, h: ph };
    return { ok: true, cut: { solid: s, floor: k.floor, box: pictureToFrame(px, W, H, aspect), px, rgba: out, step } };
  }
  return { ok: false, why };
}

/** The share of a raised floor's stretch its front covers along the floor's edge, at least (cutFront). */
const FRONT_SHARE = 0.5;
/** How low a front may be, at least, for anyone to stand behind it: a share of a standing adult's height there. */
const FRONT_LEAST = 0.2;
/** How much nearer than the front's foot a pixel of it may be, at most, on the depth map's 0–255 scale (the chair behind a bench is further). */
const FRONT_SLACK = 12;

/**
 * The front of a raised floor that is someone's (BENCH-1, KI-841): what its owner stands behind, cut from the set's
 * picture, or why it has none. The general cut (cutPiece) finds no front of story 1's raised bench: the bench meets the
 * dock and the table at every depth along its foot. This one is cut within the floor's own stretch: from its feet line up
 * to PIECE_HIDES of a standing adult there, the things the mask sees no further back than the front's foot (the band
 * just above the feet line) less FRONT_SLACK, so the judge's chair behind the bench is left out.
 * Not cut: a floor whose edge is mostly not a thing (a bare stage: nothing to stand behind), a front lower than
 * FRONT_LEAST of a standing adult (it hides nothing), and one whose top row is still mostly the front (a wall or a tall
 * cabinet: it would hide most of whoever stands there).
 */
export function cutFront(r: SetRaster, k: PieceSolid, aspect: number = FRAME_ASPECT): PieceResult {
  const { width: W, height: H, object, depth } = r;
  const { stand } = k;
  const col = (x: number) => Math.max(0, Math.min(W - 1, Math.round(x * W)));
  const row = (y: number) => Math.max(0, Math.min(H - 1, Math.round(y * H)));
  const c0 = col(stand.x0);
  const c1 = col(stand.x1);
  const r1 = row(stand.y);
  const r0 = row(stand.y - PIECE_HIDES * stand.person);
  const w = c1 - c0 + 1;
  // Its foot: the band just above the feet line.
  const seed = new Uint32Array(256);
  let seeds = 0;
  const b0 = row(stand.y - SEED_UP);
  for (let y = b0; y <= r1; y++)
    for (let x = c0; x <= c1; x++) {
      const i = y * W + x;
      if (object[i]! >= OBJECT) {
        seed[depth[i]!]!++;
        seeds++;
      }
    }
  const share = seeds / ((r1 - b0 + 1) * w);
  if (share < FRONT_SHARE || seeds < SEED_PIXELS) return { ok: false, why: `nothing stands along its edge (${Math.round(share * 100)}% of the band there is a thing)` };
  const dMin = quantile(seed, seeds, 0.5) - FRONT_SLACK;
  const isFrontPx = (i: number) => object[i]! >= OBJECT && depth[i]! >= dMin;
  // Its rows, each the share of the stretch that is the front, and its top: the highest row with any of it.
  const least = Math.max(2, Math.round(0.02 * w));
  let top = -1;
  let x0 = c1;
  let x1 = c0;
  for (let y = r0; y <= r1; y++) {
    let n = 0;
    for (let x = c0; x <= c1; x++)
      if (isFrontPx(y * W + x)) {
        n++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
      }
    if (top < 0 && n >= least) top = y;
    if (y === r0 && n / w >= FRONT_SHARE) return { ok: false, why: `taller than ${Math.round(PIECE_HIDES * 100)}% of a person standing on it` };
  }
  if (top < 0 || (r1 - top) / H < FRONT_LEAST * stand.person) return { ok: false, why: `lower than ${Math.round(FRONT_LEAST * 100)}% of a person standing on it` };
  const pw = x1 - x0 + 1;
  const ph = r1 - top + 1;
  const out = new Uint8Array(pw * ph * 4);
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++) {
      const g = (y + top) * W + (x + x0);
      let a = 0;
      if (isFrontPx(g)) a = 255;
      else if (object[g]! > 0 && depth[g]! >= dMin) {
        // Its soft edge where the mask is unsure, beside the front.
        for (let dy = -1; dy <= 1 && !a; dy++)
          for (let dx = -1; dx <= 1 && !a; dx++) {
            const ny = y + top + dy;
            const nx = x + x0 + dx;
            if (ny < top || ny > r1 || nx < x0 || nx > x1) continue;
            if (isFrontPx(ny * W + nx)) a = object[g]!;
          }
      }
      const o = (y * pw + x) * 4;
      out[o] = r.rgba[g * 4]!;
      out[o + 1] = r.rgba[g * 4 + 1]!;
      out[o + 2] = r.rgba[g * 4 + 2]!;
      out[o + 3] = a;
    }
  const px = { x0, y0: top, w: pw, h: ph };
  return { ok: true, cut: { solid: k.solid, floor: k.floor, box: pictureToFrame(px, W, H, aspect), px, rgba: out, step: 0 } };
}

/**
 * A set's pieces (see above), each solid thing worth one cut from its picture, with a note for each that has none (and
 * none where the mask reads most of the picture as things).
 */
export function cutPieces(r: SetRaster, s: SetSurfaces | null | undefined, aspect: number = FRAME_ASPECT): { cuts: PieceCut[]; notes: string[] } {
  const solids = pieceSolids(s);
  if (!solids.length) return { cuts: [], notes: [] };
  const share = objectShare(r);
  if (share > OBJECTS_MOST) return { cuts: [], notes: [`no pieces: the mask reads ${Math.round(share * 100)}% of the picture as things`] };
  const cuts: PieceCut[] = [];
  const notes: string[] = [];
  for (const k of solids) {
    const got = k.front ? cutFront(r, k, aspect) : cutPiece(r, k, aspect);
    if (got.ok) cuts.push(got.cut);
    else notes.push(`${k.solid.label}: no piece, ${got.why}`);
  }
  return { cuts, notes };
}

// ── Drawn over the people behind them ────────────────────────────────────────

const L = RENDER_LIMITS.stage;
/** How far above a floor a prop's foot may be and still stand on it (the reading's rounding). */
const ON_FLOOR = 0.02;
/** A prop sprite's width against its height where its picture's shape is unknown (cut-out objects are about as wide as tall). */
const PROP_SHAPE = 0.8;
/** Points looked at along each move of a prop (a throw across a piece meets it between its keys). */
const PATH_SAMPLES = 8;

type Box = { x0: number; y0: number; x1: number; y1: number };
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const area = (a: Box) => Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);

/** Where an actor's figure goes in a scene: across the frame from where it comes on or goes off, from its feet up to its head (hops and all). */
function actorReach(a: StageActor, aspect?: SpriteAspect): Box {
  const hw = actorHalfWidth(a, aspect);
  const sides = [a.enter.from, a.exit?.to];
  return {
    x0: sides.includes('left') ? -1 : a.x - hw,
    x1: sides.includes('right') ? 2 : a.x + hw,
    y0: sides.includes('top') ? -1 : a.y - a.height * 1.2,
    y1: sides.includes('bottom') ? 2 : a.y,
  };
}

/** The most of an actor's figure a piece hides, of its poses: the share of each pose's box under the piece's. */
function actorHidden(a: StageActor, piece: Box, aspect?: SpriteAspect): number {
  const hw = actorHalfWidth(a, aspect);
  return Math.max(
    0,
    ...a.poses.map((p) => {
      const h = a.height * (p.scale ?? 1);
      const box = { x0: a.x - hw, x1: a.x + hw, y0: a.y - h, y1: a.y };
      return area(box) ? overlap(box, piece) / area(box) : 0;
    }),
  );
}

/** A prop's box where it is (its centre and scale). */
function propBox(p: StageProp, at: { x: number; y: number; scale?: number }, aspect?: SpriteAspect): Box {
  const h = p.height * (at.scale ?? 1);
  const w = (h * (aspect?.(p.sprite) ?? PROP_SHAPE)) / FRAME_ASPECT;
  return { x0: at.x - w / 2, x1: at.x + w / 2, y0: at.y - h / 2, y1: at.y + h / 2 };
}

/** Where a prop goes: its keys and points along each move between them, up over its hop (the renderer's arc, design px of a 1080 frame). */
function propPath(p: StageProp): { x: number; y: number; scale?: number }[] {
  const out: { x: number; y: number; scale?: number }[] = [p.keys[0]!];
  for (let i = 1; i < p.keys.length; i++) {
    const a = p.keys[i - 1]!;
    const b = p.keys[i]!;
    const moved = a.x !== b.x || a.y !== b.y;
    for (let n = 1; n <= PATH_SAMPLES; n++) {
      const t = n / PATH_SAMPLES;
      const lift = moved ? (Math.sin(t * Math.PI) * p.arc) / 1080 : 0;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t - lift, scale: (a.scale ?? 1) + ((b.scale ?? 1) - (a.scale ?? 1)) * t });
    }
  }
  return out;
}

/**
 * Whether a prop meeting a piece is drawn over it or under it (see above): standing in front of its front, over; ending
 * on it, resting on it (its foot above the floor at the feet line) over, on the floor behind it under, unless it would
 * be mostly hidden; only passing it (a throw or a drop ending elsewhere) over, as it is drawn over people.
 */
function propSide(p: StageProp, piece: SetPiece, stand: Stand, aspect?: SpriteAspect): 'over' | 'under' {
  const box = propBox(p, p.keys[p.keys.length - 1]!, aspect);
  const foot = box.y1;
  if (foot >= piece.solid.y - (PIECE_BEHIND * stand.person) / 2) return 'over';
  const hidden = area(box) ? overlap(box, piece.box) / area(box) : 0;
  if (!hidden) return 'over';
  if (foot < stand.y - ON_FLOOR) return 'over';
  return hidden > PROP_HIDDEN_MOST ? 'over' : 'under';
}

/**
 * A scene with its set's pieces (see above), on the floor its people stand on (`pieces` and `stand` are that floor's):
 * each piece someone or something stands behind in it is drawn over them, at the place it is cut from. Its people,
 * all on the floor's feet line, are behind every piece of it; one a piece would hide most of (PERSON_SHOWN_LEAST), and
 * a prop it would hide most of, is drawn over it as before. As it was where nothing stands behind a piece, on an insert
 * card, and with no pieces.
 */
export function withPieces(p: RenderStageParams, pieces: readonly SetPiece[], stand: Stand, aspect?: SpriteAspect): { params: RenderStageParams; notes: string[] } {
  if (!pieces.length || isInsertCard(p)) return { params: p, notes: [] };
  // Nearer pieces over further ones.
  const order = [...pieces].sort((a, b) => a.solid.y - b.solid.y);
  // Who and what each piece stands in front of: drawn under it where it is behind it and seen; over it (as before) where
  // it is in front of it, or would be mostly hidden by it. Over one piece is over all of them.
  const actorSide = new Map<string, 'over' | 'under'>();
  const propSides = new Map<string, 'over' | 'under'>();
  const meets = order.map((piece) => {
    const actors = p.actors.filter((a) => overlap(actorReach(a, aspect), piece.box) > 0);
    for (const a of actors) {
      const behind = a.y < piece.solid.y - (PIECE_BEHIND * stand.person) / 2;
      const side = behind && actorHidden(a, piece.box, aspect) <= 1 - PERSON_SHOWN_LEAST + 1e-9 ? 'under' : 'over';
      if (actorSide.get(a.id) !== 'over') actorSide.set(a.id, side);
    }
    // (A thing in the air, KI-802, stands behind nothing: it is drawn as the flight pass has it.)
    const props = p.props.filter((q) => !q.piece && q.attachTo === undefined && !flies(q) && propPath(q).some((at) => overlap(propBox(q, at, aspect), piece.box) > 0));
    for (const q of props) if (propSides.get(q.id) !== 'over') propSides.set(q.id, propSide(q, piece, stand, aspect));
    return { piece, actors, props };
  });
  const used: { piece: SetPiece; behind: string[] }[] = [];
  const notes: string[] = [];
  for (const { piece, actors, props } of meets) {
    const behind = [...actors.filter((a) => actorSide.get(a.id) === 'under').map((a) => a.id), ...props.filter((q) => propSides.get(q.id) === 'under').map((q) => q.id)];
    const before = actors.filter((a) => actorSide.get(a.id) === 'over').map((a) => a.id);
    // Nobody and nothing behind it: the set is the same picture without it.
    if (!behind.length) continue;
    if (p.props.length + used.length >= L.maxProps) {
      notes.push(`set piece (KI-787): ${piece.solid.label} not drawn over ${behind.join(', ')}: the scene has ${L.maxProps} props already`);
      continue;
    }
    used.push({ piece, behind });
    if (before.length) notes.push(`set piece (KI-787): ${before.join(', ')} drawn over ${piece.solid.label} as before (in front of it, or it would hide most of them)`);
  }
  if (!used.length) return { params: p, notes };

  // The order drawn: everything as it was, then (over every person) the props landing behind a piece, the pieces
  // (nearer over further), then the people and props drawn over them; what is drawn over people stays over all of it.
  const high = (z: number) => z >= 29;
  const lowZ = Math.max(9, ...p.actors.map((a) => a.zIndex), ...p.props.filter((q) => !high(q.zIndex)).map((q) => q.zIndex));
  let z = lowZ + 1;
  const zOf = new Map<string, number>();
  for (const q of p.props.filter((x) => propSides.get(x.id) === 'under' && x.zIndex > lowZ).sort((a, b) => a.zIndex - b.zIndex)) zOf.set(`prop:${q.id}`, z++);
  const pieceZ = used.map(() => z++);
  const top = z;
  for (const a of p.actors.filter((x) => actorSide.get(x.id) === 'over' && x.zIndex < top).sort((a, b) => a.zIndex - b.zIndex)) zOf.set(`actor:${a.id}`, z++);
  for (const q of p.props.filter((x) => propSides.get(x.id) === 'over' && x.zIndex < top).sort((a, b) => a.zIndex - b.zIndex)) zOf.set(`prop:${q.id}`, z++);
  // Past the band drawn under what is over people: that band moves up as far.
  const lift = Math.max(0, z - 29);
  const actors = p.actors.map((a) => {
    const nz = zOf.get(`actor:${a.id}`);
    return nz !== undefined ? { ...a, zIndex: nz } : a;
  });
  const props = p.props.map((q) => {
    const nz = zOf.get(`prop:${q.id}`);
    if (nz !== undefined) return { ...q, zIndex: nz };
    return lift && high(q.zIndex) ? { ...q, zIndex: Math.min(100, q.zIndex + lift) } : q;
  });
  const ids = new Set(p.props.map((q) => q.id));
  let n = 0;
  const nextId = () => {
    do n++;
    while (ids.has(`sp${n}`));
    ids.add(`sp${n}`);
    return `sp${n}`;
  };
  const added: StageProp[] = used.map(({ piece }, i) => ({
    id: nextId(),
    sprite: piece.sprite,
    height: piece.box.y1 - piece.box.y0,
    keys: [{ atMs: 0, x: (piece.box.x0 + piece.box.x1) / 2, y: (piece.box.y0 + piece.box.y1) / 2 }],
    arc: 0,
    zIndex: pieceZ[i]!,
    piece: true,
  }));
  for (const [i, { piece, behind }] of used.entries()) notes.push(`set piece (KI-787): ${piece.solid.label} (${added[i]!.id}) drawn over ${behind.join(', ')} behind it`);
  return { params: { ...p, actors, props: [...props, ...added] }, notes };
}

/**
 * Each stage scene's set pieces (KI-787) drawn over whoever stands behind them (withPieces): the pieces of the floor its
 * people stand on (KI-781) and, on the main floor, the fronts of its raised floors that are someone's (KI-841), from its
 * set's reading (`surfaces`, by background path, each with the pieces cut from its picture). A scene of a set without
 * pieces, an insert card and a Short's band (its painting drawn elsewhere in the frame) are as they were; `notes` by
 * scene.
 */
export function piecesDrawn<S extends { id: string; template: string; params: unknown }>(
  scenes: readonly S[],
  surfaces: ReadonlyMap<string, SetSurfaces | null>,
  aspect?: SpriteAspect,
): { scenes: S[]; changed: boolean; notes: Map<string, string[]> } {
  const notes = new Map<string, string[]>();
  let changed = false;
  const out = scenes.map((sc) => {
    if (sc.template !== 'stage') return sc;
    const p = sc.params as RenderStageParams;
    if (!p.set.background || p.set.band) return sc;
    const full = surfaces.get(p.set.background) ?? null;
    const view = onFloor(full, p.set.floor);
    // On the main floor, the fronts of its raised floors that are someone's too (BENCH-1, KI-841: owners.ts stands them
    // behind it); nobody on the main floor stands behind one.
    const onMain = !full?.floors?.some((f) => f.label === p.set.floor);
    const pieces = [...(view?.pieces ?? []), ...(onMain ? (full?.pieces ?? []).filter(isFront) : [])];
    if (!view?.stand || !pieces.length) return sc;
    const r = withPieces(p, pieces, view.stand, aspect);
    if (r.notes.length) notes.set(sc.id, r.notes);
    if (r.params === p) return sc;
    changed = true;
    return { ...sc, params: r.params };
  });
  return { scenes: out, changed, notes };
}

/** A piece's picture name: the solid thing's label, safe in a path. */
export const pieceName = (k: Pick<SetPiece, 'solid'>, i: number) =>
  `${i + 1}-${
    k.solid.label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'piece'
  }`;

