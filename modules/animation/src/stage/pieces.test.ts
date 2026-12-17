import { RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import { onFloor } from './floors.ts';
import { OBJECTS_MOST, PERSON_SHOWN_LEAST, PIECE_BEHIND, PIECE_HIDES, cutPiece, cutPieces, floorDepth, objectShare, pieceName, pieceSolids, piecesDrawn, pictureToFrame, withPieces, type SetRaster } from './pieces.ts';
import { solidsAtFeet } from './spacing.ts';
import { propIssues, type Floor, type SetPiece, type SetSurfaces, type Solid, type Stand } from './surfaces.ts';

/**
 * KI-787 (KI-708): the furniture standing in front of people's feet is cut from the set's picture and drawn over the
 * people behind it. Story 1's court kept its defendants clear of the dock (KI-709) and had no room left for them; the
 * hand-made cut put the dock's and the table's fronts, cut from the set, over the people behind them.
 */

/** Story 1's court: people stand on the floor at 0.7, 0.4 of the frame tall; the dock and the table come forward of it. */
const COURT: Stand = { y: 0.7, x0: 0.05, x1: 0.95, person: 0.4, label: 'the courtroom floor' };
const BENCH: Floor = { y: 0.56, x0: 0.33, x1: 0.67, person: 0.28, label: "the judge's raised bench" };
const DOCK: Solid = { label: 'the dock', y: 0.83, x0: 0, x1: 0.3 };
const TABLE: Solid = { label: 'the table', y: 0.83, x0: 0.68, x1: 0.97 };
/** At the feet line: someone at it stands in front of it. */
const DESK: Solid = { label: 'the clerk desk', y: 0.71, x0: 0.4, x1: 0.55 };
/** Behind the feet line. */
const RAIL: Solid = { label: 'the rail', y: 0.62, x0: 0.36, x1: 0.64 };
const court: SetSurfaces = { floorY: 0.7, surfaces: [], keepClear: [], stand: COURT, floors: [BENCH], solids: [DOCK, TABLE, DESK, RAIL] };

describe('the solid things worth a piece (KI-787)', () => {
  it('are those at the feet whose front meets the floor at least PIECE_BEHIND of a person in front of the feet line, on each floor', () => {
    expect(pieceSolids(court).map((k) => [k.solid.label, k.floor])).toEqual([
      ['the dock', null],
      ['the table', null],
      // The judge's bench is someone's raised floor: its front is a piece of it (KI-841, owners.test.ts).
      [BENCH.label, BENCH.label],
    ]);
    expect(PIECE_BEHIND * COURT.person).toBeCloseTo(0.032, 9);
    // A floor of its own: a thing standing in front of the bench's feet line is the bench's.
    const lectern: Solid = { label: 'the lectern', y: 0.6, x0: 0.45, x1: 0.55 };
    expect(pieceSolids({ ...court, solids: [lectern] }).map((k) => [k.solid.label, k.floor, k.stand.y])).toEqual([
      ['the lectern', "the judge's raised bench", 0.56],
      [BENCH.label, BENCH.label, 0.56],
    ]);
    // None without a stand or solid things; those already cut are still worth one (the reading is what is cut from).
    expect(pieceSolids({ ...court, stand: null })).toEqual([]);
    expect(pieceSolids({ ...court, solids: [] }).map((k) => k.solid.label)).toEqual([BENCH.label]);
    expect(pieceSolids({ ...court, solids: [], floors: [] })).toEqual([]);
    expect(pieceSolids({ ...court, pieces: [piece(DOCK)] }).map((k) => k.solid.label)).toEqual(['the dock', 'the table', BENCH.label]);
  });

  it('a thing with a piece is no longer kept clear: people may stand behind it (spacing.ts), on its own floor only', () => {
    expect(solidsAtFeet(court).map((k) => k.label)).toEqual(['the dock', 'the table', 'the clerk desk']);
    const cut = { ...court, pieces: [piece(DOCK)] };
    expect(solidsAtFeet(onFloor(cut, null)).map((k) => k.label)).toEqual(['the table', 'the clerk desk']);
    expect(onFloor(cut, BENCH.label)!.pieces).toEqual([]);
    expect(onFloor(cut, null)!.pieces!.map((k) => k.solid.label)).toEqual(['the dock']);
    // A piece of the bench's floor is not the courtroom floor's.
    const benched = { ...court, pieces: [{ ...piece(DOCK), floor: BENCH.label }] };
    expect(solidsAtFeet(onFloor(benched, null)).map((k) => k.label)).toEqual(['the dock', 'the table', 'the clerk desk']);
  });
});

// ── Cutting ──────────────────────────────────────────────────────────────────

const W = 320;
const H = 180;
/** A picture with nothing in it: its floor nearer further down (the depth map's 0–255, near = bright). */
function blank(): SetRaster {
  const r: SetRaster = { width: W, height: H, rgba: new Uint8Array(W * H * 4), object: new Uint8Array(W * H), depth: new Uint8Array(W * H) };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      r.depth[i] = Math.round((255 * y) / H);
      r.rgba.set([x % 256, y, 100, 255], i * 4);
    }
  return r;
}
/** A thing painted in it: the box (shares of the picture), how sure the mask is, how near it is. */
function paint(r: SetRaster, box: { x0: number; y0: number; x1: number; y1: number }, object: number, depth: number) {
  for (let y = Math.round(box.y0 * H); y < Math.round(box.y1 * H); y++)
    for (let x = Math.round(box.x0 * W); x < Math.round(box.x1 * W); x++) {
      r.object[y * W + x] = object;
      r.depth[y * W + x] = depth;
    }
}
const main = (solid: Solid) => ({ solid, floor: null, stand: COURT });
/** The floor at the feet line (0.7) is 178 near. */
const FLOOR_AT_FEET = Math.round((255 * Math.round(0.7 * H)) / H);

describe('a piece is cut from the picture (KI-787)', () => {
  it('the thing at the solid thing’s foot, exactly where it is: its pixels the set’s own, transparent round it', () => {
    const r = blank();
    paint(r, { x0: 0.1, y0: 0.55, x1: 0.4, y1: 0.9 }, 255, 220);
    expect(floorDepth(r, COURT)).toBe(FLOOR_AT_FEET);
    const got = cutPiece(r, main({ label: 'the table', y: 0.9, x0: 0.1, x1: 0.4 }));
    if (!got.ok) throw new Error(got.why);
    const { px, rgba, box, step } = got.cut;
    expect(px).toEqual({ x0: 32, y0: 99, w: 96, h: 63 });
    expect(step).toBe(256);
    // The picture is the frame's shape: it lands pixel for pixel.
    expect(box).toEqual({ x0: 32 / W, y0: 99 / H, x1: 128 / W, y1: 162 / H });
    for (let y = 0; y < px.h; y++)
      for (let x = 0; x < px.w; x++) {
        const o = (y * px.w + x) * 4;
        const g = ((y + px.y0) * W + (x + px.x0)) * 4;
        expect([...rgba.slice(o, o + 4)]).toEqual([...r.rgba.slice(g, g + 3), 255]);
      }
    expect(pieceName(got.cut, 0)).toBe('1-the-table');
  });

  it('keeps the mask’s soft edge where it is unsure, and leaves out the floor round it', () => {
    const r = blank();
    paint(r, { x0: 0.1, y0: 0.55, x1: 0.4, y1: 0.9 }, 255, 220);
    // A soft rim on its right, one pixel wide: kept at the mask's strength.
    paint(r, { x0: 0.4, y0: 0.55, x1: 0.4 + 1 / W, y1: 0.9 }, 90, 215);
    const got = cutPiece(r, main({ label: 'the table', y: 0.9, x0: 0.1, x1: 0.4 }));
    if (!got.ok) throw new Error(got.why);
    const { px, rgba } = got.cut;
    expect(px.w).toBe(96);
    // The rim is outside the kept box (the box is the sure part); inside it every pixel is sure.
    expect(rgba[(10 * px.w + 95) * 4 + 3]).toBe(255);
    // Widened by a sure pixel through the rim and one past it, the rim's other pixels keep the mask's 90.
    paint(r, { x0: 0.4, y0: 0.6, x1: 0.4 + 2 / W, y1: 0.6 + 1 / H }, 255, 215);
    const wider = cutPiece(r, main({ label: 'the table', y: 0.9, x0: 0.1, x1: 0.4 }));
    if (!wider.ok) throw new Error(wider.why);
    expect(wider.cut.px.w).toBe(98);
    expect(wider.cut.rgba[(20 * 98 + 96) * 4 + 3]).toBe(90);
    // A floor pixel in the box (not a thing) is left out.
    expect(wider.cut.rgba[(0 * 98 + 97) * 4 + 3]).toBe(0);
  });

  it('steps nearer until it is a thing of its own: a wall behind it, joined to it, is left out', () => {
    const r = blank();
    // The back wall from the top of the picture down to the table, further back than the floor at the feet line.
    paint(r, { x0: 0, y0: 0, x1: 1, y1: 0.56 }, 255, 100);
    paint(r, { x0: 0.1, y0: 0.55, x1: 0.4, y1: 0.9 }, 255, 220);
    const got = cutPiece(r, main({ label: 'the table', y: 0.9, x0: 0.1, x1: 0.4 }));
    if (!got.ok) throw new Error(got.why);
    expect(got.cut.step).toBe(96);
    expect(got.cut.px).toEqual({ x0: 32, y0: 99, w: 96, h: 63 });
  });

  it('is not cut where it is not seen, joined to what is beside it, too tall, or behind the feet line and cut from things', () => {
    // Nothing at its foot.
    expect(cutPiece(blank(), main(DOCK))).toEqual({ ok: false, why: 'not seen at its foot (0% of the band there is a thing)' });
    // One thing with the shelving beside it at every depth, past the stretch it may take.
    const joined = blank();
    paint(joined, { x0: 0.1, y0: 0.55, x1: 0.9, y1: 0.9 }, 255, 220);
    expect(cutPiece(joined, main({ label: 'the table', y: 0.9, x0: 0.1, x1: 0.4 }))).toEqual({ ok: false, why: 'joined to the things beside or behind it at every depth' });
    // A cabinet up to the top of the picture's middle: it would hide most of a person behind it.
    const tall = blank();
    paint(tall, { x0: 0.1, y0: 0.2, x1: 0.4, y1: 0.9 }, 255, 220);
    expect(cutPiece(tall, main({ label: 'the cabinet', y: 0.9, x0: 0.1, x1: 0.4 }))).toEqual({ ok: false, why: `taller than ${PIECE_HIDES * 100}% of a person behind it at every depth` });
    // Further back than the floor at the feet line, and joined above to a wall it cannot be told from but by a cut.
    const behind = blank();
    paint(behind, { x0: 0, y0: 0, x1: 1, y1: 0.56 }, 255, 100);
    paint(behind, { x0: 0.1, y0: 0.55, x1: 0.4, y1: 0.9 }, 255, 150);
    expect(cutPiece(behind, main({ label: 'the table', y: 0.9, x0: 0.1, x1: 0.4 }))).toEqual({ ok: false, why: 'lies behind the feet line and does not come out whole at any depth' });
  });

  it('a thing that comes out whole is cut even where the floor cannot be read at the feet line', () => {
    const r = blank();
    // The floor at the feet line all things (a rug the mask reads as one): no floor to compare with.
    paint(r, { x0: 0, y0: 0.66, x1: 1, y1: 0.74 }, 255, 90);
    paint(r, { x0: 0.1, y0: 0.76, x1: 0.4, y1: 0.9 }, 255, 220);
    expect(floorDepth(r, COURT)).toBeNull();
    const got = cutPiece(r, main({ label: 'the table', y: 0.9, x0: 0.1, x1: 0.4 }));
    expect(got.ok && got.cut.px).toEqual({ x0: 32, y0: 137, w: 96, h: 25 });
  });

  it('cuts nothing from a picture the mask reads as mostly things, and says why each solid thing has none', () => {
    const busy = blank();
    paint(busy, { x0: 0, y0: 0, x1: 1, y1: 0.6 }, 255, 30);
    expect(objectShare(busy)).toBeGreaterThan(OBJECTS_MOST);
    expect(cutPieces(busy, court)).toEqual({ cuts: [], notes: ['no pieces: the mask reads 60% of the picture as things'] });
    const r = blank();
    paint(r, { x0: 0, y0: 0.47, x1: 0.3, y1: 0.85 }, 255, 220);
    const got = cutPieces(r, court);
    expect(got.cuts.map((c) => c.solid.label)).toEqual(['the dock']);
    expect(got.notes).toEqual(['the table: no piece, not seen at its foot (0% of the band there is a thing)', `${BENCH.label}: no piece, nothing stands along its edge (0% of the band there is a thing)`]);
    // Nothing worth a piece: no reading of the picture needed.
    expect(cutPieces(busy, { ...court, solids: [DESK], floors: [] })).toEqual({ cuts: [], notes: [] });
  });

  it('lands where the picture is drawn: covering the frame, centred (a picture of another shape is cropped)', () => {
    expect(pictureToFrame({ x0: 0, y0: 0, w: 1920, h: 1080 }, 1920, 1080)).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 });
    // 4:3 covering 16:9: as wide as the frame, its top and bottom sixth cropped.
    const b = pictureToFrame({ x0: 0, y0: 540, w: 1440, h: 135 }, 1440, 1080);
    expect(b.x0).toBe(0);
    expect(b.x1).toBeCloseTo(1, 12);
    expect(b.y0).toBeCloseTo(0.5, 12);
    expect(b.y1).toBeCloseTo(0.5 + 135 / 810, 12);
  });
});

// ── Drawn over the people behind it ──────────────────────────────────────────

/** The dock's piece as cut from story 1's court. */
function piece(solid: Solid, box = { x0: 0, y0: 0.462, x1: 0.305, y1: 0.85 }): SetPiece {
  return { solid, floor: null, box, sprite: `pieces/court/${pieceName({ solid }, 0)}.png` };
}
const DOCK_PIECE = piece(DOCK);
const TABLE_PIECE = piece(TABLE, { x0: 0.681, y0: 0.532, x1: 0.967, y1: 0.86 });
const aspect = () => 0.5;
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: COURT.y, height: COURT.person, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const prop = (id: string, x: number, foot: number, height: number, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: `cast/props/${id}.png`, height, keys: [{ atMs: 0, x, y: foot - height / 2 }], arc: 0, zIndex: 9, ...o });
const stage = (actors: StageActor[], props: StageProp[] = []) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/court.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });

describe('a piece is drawn over the people and things behind it (KI-787)', () => {
  it('over someone behind it: at the place it is cut from, its size, over every person, under what is drawn over people', () => {
    const p = stage([actor('a1', 0.15), actor('a2', 0.5, { zIndex: 11 })], [prop('mug', 0.5, 0.2, 0.05, { zIndex: 30 })]);
    const got = withPieces(p, [DOCK_PIECE, TABLE_PIECE], COURT, aspect);
    expect(RenderStageParams.parse(got.params)).toEqual(got.params);
    const added = got.params.props.filter((x) => x.piece);
    expect(added).toEqual([{ id: 'sp1', sprite: 'pieces/court/1-the-dock.png', height: 0.85 - 0.462, keys: [{ atMs: 0, x: 0.1525, y: (0.462 + 0.85) / 2 }], arc: 0, zIndex: 12, piece: true }]);
    // Nobody behind the table: no piece of it. The people and the mug as they were.
    expect(got.params.actors).toEqual(p.actors);
    expect(got.params.props.filter((x) => !x.piece)).toEqual(p.props);
    expect(got.notes).toEqual(['set piece (KI-787): the dock (sp1) drawn over a1 behind it']);
  });

  it('nobody behind a piece, an insert card, no pieces: the scene as it was', () => {
    const p = stage([actor('a1', 0.5)]);
    expect(withPieces(p, [DOCK_PIECE], COURT, aspect)).toEqual({ params: p, notes: [] });
    expect(withPieces(stage([actor('a1', 0.15)]), [], COURT, aspect).params.props).toEqual([]);
    const card = RenderStageParams.parse({ ...stage([]), set: { colour: '#ffffff' }, props: [prop('card', 0.5, 0.75, 0.5, { id: 'insert' })] });
    expect(withPieces(card, [DOCK_PIECE], COURT, aspect).params).toBe(card);
  });

  it('over someone walking on or off behind it, though they stand clear of it', () => {
    const on = withPieces(stage([actor('a1', 0.5, { enter: { atMs: 0, from: 'left' } })]), [DOCK_PIECE, TABLE_PIECE], COURT, aspect);
    expect(on.params.props.map((x) => x.id)).toEqual(['sp1']);
    const off = withPieces(stage([actor('a1', 0.5, { exit: { atMs: 2000, to: 'right' } })]), [DOCK_PIECE, TABLE_PIECE], COURT, aspect);
    expect(off.params.props.map((x) => x.sprite)).toEqual(['pieces/court/1-the-table.png']);
  });

  it('nearer pieces over further ones; people standing in front of a piece, or mostly hidden by it, drawn over it as before', () => {
    const near = piece({ label: 'the chairs', y: 0.95, x0: 0, x1: 0.2 }, { x0: 0, y0: 0.6, x1: 0.2, y1: 0.97 });
    const got = withPieces(stage([actor('a1', 0.1)]), [near, DOCK_PIECE], COURT, aspect);
    expect(got.params.props.map((x) => [x.sprite, x.zIndex])).toEqual([
      ['pieces/court/1-the-dock.png', 11],
      ['pieces/court/1-the-chairs.png', 12],
    ]);
    // Crouching behind the dock (a pose two-fifths of their height): mostly hidden, so drawn over it, and no piece is needed.
    const crouch = actor('a1', 0.15, { poses: [{ atMs: 0, sprite: 'cast/characters/a1/crouch.png', scale: 0.4 }] });
    expect(withPieces(stage([crouch]), [DOCK_PIECE], COURT, aspect)).toEqual({ params: stage([crouch]), notes: [] });
    // Beside someone behind it: the crouching one is drawn over it.
    const both = withPieces(stage([crouch, actor('a2', 0.25, { zIndex: 11 })]), [DOCK_PIECE], COURT, aspect);
    expect(both.params.actors.map((a) => [a.id, a.zIndex])).toEqual([
      ['a1', 13],
      ['a2', 11],
    ]);
    expect(both.params.props.map((x) => [x.id, x.zIndex])).toEqual([['sp1', 12]]);
    expect(both.notes).toEqual(['set piece (KI-787): a1 drawn over the dock as before (in front of it, or it would hide most of them)', 'set piece (KI-787): the dock (sp1) drawn over a2 behind it']);
    expect(1 - PERSON_SHOWN_LEAST).toBeCloseTo(0.7, 9);
    // Standing in front of it (on a floor line in front of its front): over it.
    const front = withPieces(stage([actor('a1', 0.15, { y: 0.84 }), actor('a2', 0.2, { zIndex: 11 })]), [DOCK_PIECE], COURT, aspect);
    expect(front.params.actors.map((a) => [a.id, a.zIndex])).toEqual([
      ['a1', 13],
      ['a2', 11],
    ]);
  });

  it('a prop resting on it or in front of it is drawn over it; one on the floor behind it under it, unless it would hide most of it', () => {
    const p = stage(
      [actor('a1', 0.15)],
      [
        // On the dock's rail.
        prop('papers', 0.1, 0.47, 0.04),
        // On the floor in front of it.
        prop('bag', 0.2, 0.9, 0.08),
        // A big crate on the floor behind it, mostly seen over it.
        prop('crate', 0.3, 0.7, 0.4, { zIndex: 8 }),
        // A small box on the floor behind it: hidden by it, so drawn over it as before.
        prop('box', 0.15, 0.7, 0.05, { zIndex: 7 }),
        // A sack dropped from above, landing on the floor behind its end, less than half hidden.
        prop('sack', 0.31, 0.7, 0.2, { zIndex: 29, keys: [{ atMs: 0, x: 0.31, y: -0.2 }, { atMs: 600, x: 0.31, y: 0.6 }] }),
        // Thrown across in front of everyone.
        prop('ball', 0.5, 0.5, 0.05, { zIndex: 30, keys: [{ atMs: 0, x: -0.1, y: 0.5 }, { atMs: 900, x: 0.5, y: 0.6 }] }),
      ],
    );
    const got = withPieces(p, [DOCK_PIECE], COURT, aspect);
    expect(RenderStageParams.parse(got.params)).toEqual(got.params);
    const z = Object.fromEntries(got.params.props.map((x) => [x.id, x.zIndex]));
    expect(z).toEqual({ sp1: 12, sack: 11, crate: 8, box: 13, papers: 14, bag: 15, ball: 30 });
    expect(got.notes).toEqual(['set piece (KI-787): the dock (sp1) drawn over a1, crate, sack behind it']);
  });

  it('a prop thrown across it is drawn over it, unless it lands on the floor behind it', () => {
    // Thrown low across the dock from the left, under the people (z 9), landing clear of it: met between its keys.
    const brick = prop('brick', 0.5, 0.7, 0.05, { keys: [{ atMs: 0, x: -0.1, y: 0.65 }, { atMs: 800, x: 0.5, y: 0.675 }], placement: 'moves' });
    // Lobbed over from the right, landing on the floor behind the dock's end, less than half hidden.
    const bag = prop('bag', 0.31, 0.7, 0.15, { zIndex: 30, keys: [{ atMs: 0, x: 0.9, y: 0.5 }, { atMs: 800, x: 0.31, y: 0.625 }], arc: 200, placement: 'moves' });
    const got = withPieces(stage([actor('a1', 0.15)], [brick, bag]), [DOCK_PIECE], COURT, aspect);
    expect(Object.fromEntries(got.params.props.map((x) => [x.id, x.zIndex]))).toEqual({ sp1: 12, bag: 11, brick: 13 });
    // Thrown high over it: it never meets it, so it is as it was.
    const high = prop('high', 0.6, 0.7, 0.05, { keys: [{ atMs: 0, x: -0.1, y: 0.2 }, { atMs: 800, x: 0.6, y: 0.675 }], arc: 300, placement: 'moves' });
    expect(withPieces(stage([actor('a1', 0.15)], [high]), [DOCK_PIECE], COURT, aspect).params.props.find((x) => x.id === 'high')!.zIndex).toBe(9);
  });

  it('past the band under what is drawn over people, that band moves up as far', () => {
    const p = stage([actor('a1', 0.15, { zIndex: 27 })], [prop('papers', 0.1, 0.47, 0.04, { zIndex: 5 }), prop('drop', 0.8, 0.7, 0.05, { zIndex: 29 }), prop('held', 0.8, 0.3, 0.05, { zIndex: 30 })]);
    const got = withPieces(p, [DOCK_PIECE], COURT, aspect);
    expect(Object.fromEntries(got.params.props.map((x) => [x.id, x.zIndex]))).toEqual({ sp1: 28, papers: 29, drop: 30, held: 31 });
  });

  it('no piece past the most props a scene may have', () => {
    const many = Array.from({ length: 24 }, (_, i) => prop(`p${i}`, 0.6, 0.7, 0.05, { keys: [{ atMs: 0, x: 0.5 + i * 0.01, y: 0.675 }] }));
    const got = withPieces(stage([actor('a1', 0.15)], many), [DOCK_PIECE], COURT, aspect);
    expect(got.params.props).toHaveLength(24);
    expect(got.notes).toEqual(['set piece (KI-787): the dock not drawn over a1: the scene has 24 props already']);
  });

  it('is the set itself: never a floating prop to the precheck, never an object appearing at a cut', () => {
    const p = withPieces(stage([actor('a1', 0.15)]), [DOCK_PIECE], COURT, aspect).params;
    expect(propIssues(p, court)).toEqual([]);
    const shot = (id: string, i: number, params: RenderStageParams): ContinuityScene => ({ id, template: 'stage', startMs: i * 4000, endMs: (i + 1) * 4000, params });
    const here = (a: StageActor): StageActor => ({ ...a, enter: { atMs: 0, from: 'here' } });
    // The shot before had nobody behind the dock (no piece); this one has.
    expect(continuityFlags([shot('SH001', 0, stage([actor('a1', 0.15)].map(here))), shot('SH002', 1, { ...p, actors: p.actors.map(here) })])).toEqual([]);
  });

  it('each scene by the pieces of the floor its people stand on; a Short’s band, a set without pieces and another template as they were', () => {
    const lectern: Solid = { label: 'the lectern', y: 0.6, x0: 0.45, x1: 0.55 };
    const LECTERN_PIECE: SetPiece = { ...piece(lectern, { x0: 0.44, y0: 0.4, x1: 0.56, y1: 0.62 }), floor: BENCH.label };
    const surfaces = new Map<string, SetSurfaces | null>([
      ['cast/sets/court.png', { ...court, pieces: [DOCK_PIECE, LECTERN_PIECE] }],
      ['cast/sets/office.png', null],
    ]);
    const sc = (id: string, params: unknown, template = 'stage') => ({ id, template, params });
    const floor = stage([actor('a1', 0.15)]);
    const judged = stage([actor('judge', 0.5, { y: BENCH.y, height: BENCH.person })]);
    const bench = { ...judged, set: { ...judged.set, floor: BENCH.label } };
    const band = { ...floor, set: { ...floor.set, band: { x: -100, y: 0, scale: 1 } } };
    const office = { ...floor, set: { ...floor.set, background: 'cast/sets/office.png' } };
    const scenes = [sc('s1', floor), sc('s2', bench), sc('s3', band), sc('s4', office), sc('title', {}, 'motion')];
    const got = piecesDrawn(scenes, surfaces, aspect);
    expect(got.changed).toBe(true);
    const sprites = (i: number) => (got.scenes[i]!.params as RenderStageParams).props.map((x) => x.sprite);
    expect(sprites(0)).toEqual([DOCK_PIECE.sprite]);
    // The judge behind the lectern on the bench: the bench's own piece over them (the dock is the courtroom floor's).
    expect(sprites(1)).toEqual([LECTERN_PIECE.sprite]);
    for (const i of [2, 3, 4]) expect(got.scenes[i]).toBe(scenes[i]);
    expect([...got.notes]).toEqual([
      ['s1', ['set piece (KI-787): the dock (sp1) drawn over a1 behind it']],
      ['s2', ['set piece (KI-787): the lectern (sp1) drawn over judge behind it']],
    ]);
    // Nobody behind any piece: the same scenes.
    const none = piecesDrawn([sc('s1', stage([actor('a1', 0.5)]))], surfaces, aspect);
    expect(none.changed).toBe(false);
  });
});
