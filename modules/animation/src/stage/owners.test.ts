import { RenderStageParams, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { floorOwner, namedAs, ownedFloors } from './floors.ts';
import { breaths } from './camera-pace.ts';
import { continuityFlags } from './continuity.ts';
import { actorHalfWidth } from './motion.ts';
import { FEET_HIDDEN, HEAD_CLEAR, OWNER_SHOWN, feetBehind, ownersAt, ownersAtTheirFloors } from './owners.ts';
import { PIECE_BEHIND, PIECE_HIDES, cutFront, cutPiece, cutPieces, frontOf, isFront, pieceSolids, piecesDrawn, type PieceSolid, type SetRaster } from './pieces.ts';
import type { HeadShape } from './pose-scale.ts';
import type { Floor, SetPiece, SetSurfaces, Solid, Stand } from './surfaces.ts';

/**
 * KI-841 (BENCH-1): a judge stands behind the raised bench, not in the well. Story 1's court scenes (SH090 to SH097)
 * stood the judge on the courtroom floor by the dock and the table, 0.4 of the frame tall, the bench behind them empty:
 * every reviewer of the SYS-7 cut said so. A raised floor whose label is someone's ("the judge's raised bench") has its
 * front cut from the set's picture, and its owners stand on it behind that front, at its scale.
 */

/** Story 1's court as its set reading has it: the courtroom floor, the judge's bench raised above it, the dock and the table. */
const COURT: Stand = { y: 0.7, x0: 0.05, x1: 0.95, person: 0.4, label: 'the courtroom floor' };
const BENCH: Floor = { y: 0.56, x0: 0.33, x1: 0.67, person: 0.28, label: "the judge's raised bench" };
const DOCK: Solid = { label: 'the dock', y: 0.83, x0: 0, x1: 0.3 };
const TABLE: Solid = { label: 'the table', y: 0.83, x0: 0.68, x1: 0.97 };
const court: SetSurfaces = { floorY: 0.7, surfaces: [], keepClear: [], stand: COURT, floors: [BENCH], solids: [DOCK, TABLE] };
/** The bench's front as cut from story 1's court picture. */
const FRONT: SetPiece = { solid: frontOf(BENCH), floor: BENCH.label, box: { x0: 0.33, y0: 0.381, x1: 0.67, y1: 0.561 }, sprite: 'pieces/court/3-the-judge-s-raised-bench.png' };
const read: SetSurfaces = { ...court, pieces: [FRONT] };
const NAMES = new Map([
  ['judge', 'Judge'],
  ['clerk', 'Court clerk'],
  ['appeal-judges', 'Appeal court judges'],
]);
const aspect = () => 0.5;
const MS = 3000;

const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${who}/base.png` }],
  x,
  y: COURT.y,
  height: COURT.person,
  enter: { atMs: 0, from: 'here' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const stage = (actors: StageActor[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/court.png', colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const at = (p: RenderStageParams, id: string) => p.actors.find((a) => a.id === id)!;

describe('a raised floor that is someone’s (KI-841)', () => {
  it('is named so by its label: the word before ’s, singular; not a floor that names no one', () => {
    expect(floorOwner("the judge's raised bench")).toBe('judge');
    expect(floorOwner('the captain’s bridge')).toBe('captain');
    expect(floorOwner("the judges' bench")).toBe('judge');
    expect(floorOwner('The Speaker’s platform')).toBe('speaker');
    expect(floorOwner('the upper floor with the cash cages')).toBeNull();
    expect(floorOwner("the floor's edge")).toBeNull();
    expect(floorOwner(null)).toBeNull();
  });

  it('is one raised above the main floor; a floor at its level, or a set with one floor, has none', () => {
    expect(ownedFloors(court)).toEqual([{ floor: BENCH, owner: 'judge' }]);
    expect(ownedFloors({ ...court, floors: [{ ...BENCH, y: 0.69 }] })).toEqual([]);
    expect(ownedFloors({ ...court, floors: [{ ...BENCH, label: 'the raised platform' }] })).toEqual([]);
    expect(ownedFloors({ ...court, stand: null })).toEqual([]);
    expect(ownedFloors({ ...court, floors: [] })).toEqual([]);
  });

  it('is the floor of whoever’s name has its owner’s word', () => {
    expect(namedAs('Judge', 'judge')).toBe(true);
    expect(namedAs('Appeal court judges', 'judge')).toBe(true);
    expect(namedAs('Judgement day crowd', 'judge')).toBe(false);
    expect(namedAs('Court clerk', 'judge')).toBe(false);
  });

  it('has its front cut as a piece of its own floor, a solid thing PIECE_BEHIND of a person there in front of its feet line', () => {
    const fronts = pieceSolids(court).filter((k) => k.front);
    expect(fronts).toEqual([{ solid: { label: BENCH.label, y: BENCH.y + PIECE_BEHIND * BENCH.person, x0: BENCH.x0, x1: BENCH.x1 }, floor: BENCH.label, stand: BENCH, front: true }]);
    expect(isFront(FRONT)).toBe(true);
    expect(isFront({ solid: DOCK, floor: null })).toBe(false);
    expect(isFront({ solid: DOCK, floor: BENCH.label })).toBe(false);
  });
});

// ── Cutting the front ────────────────────────────────────────────────────────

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
function paint(r: SetRaster, box: { x0: number; y0: number; x1: number; y1: number }, object: number, depth: number) {
  for (let y = Math.round(box.y0 * H); y < Math.round(box.y1 * H); y++)
    for (let x = Math.round(box.x0 * W); x < Math.round(box.x1 * W); x++) {
      r.object[y * W + x] = object;
      r.depth[y * W + x] = depth;
    }
}
const front: PieceSolid = { solid: frontOf(BENCH), floor: BENCH.label, stand: BENCH, front: true };

describe('the front of a raised floor is cut from the picture (KI-841)', () => {
  it('within the floor’s stretch, its things up from the feet line, the chair further behind it left out', () => {
    const r = blank();
    // The judge's chair behind the bench, further back; the bench joined to the dock and the table along its foot.
    paint(r, { x0: 0.45, y0: 0.3, x1: 0.55, y1: 0.45 }, 255, 150);
    paint(r, { x0: 0.1, y0: 0.42, x1: 0.9, y1: 0.56 }, 255, 200);
    // The general cut finds no front: the bench is one thing with what is beside it.
    expect(cutPiece(r, front).ok).toBe(false);
    const got = cutFront(r, front);
    if (!got.ok) throw new Error(got.why);
    const { px, rgba, box, step, solid, floor } = got.cut;
    // From the floor's first column to its last, the bench's top row to the feet line; the chair's rows above it not.
    expect(px).toEqual({ x0: 106, y0: 76, w: 109, h: 26 });
    expect(box.y0).toBeCloseTo(76 / H, 9);
    expect([step, solid.label, floor]).toEqual([0, BENCH.label, BENCH.label]);
    // The bench's pixels the set's own, opaque; the feet line's row (floor, not bench) transparent.
    const o = (10 * px.w + 20) * 4;
    const g = ((10 + px.y0) * W + (20 + px.x0)) * 4;
    expect([...rgba.slice(o, o + 4)]).toEqual([...r.rgba.slice(g, g + 3), 255]);
    expect(rgba[((px.h - 1) * px.w + 20) * 4 + 3]).toBe(0);
  });

  it('is not cut where nothing stands along its edge, where it hides nothing, or where it would hide most of whoever stands there', () => {
    expect(cutFront(blank(), front)).toEqual({ ok: false, why: 'nothing stands along its edge (0% of the band there is a thing)' });
    const low = blank();
    paint(low, { x0: 0.33, y0: 0.52, x1: 0.67, y1: 0.56 }, 255, 200);
    expect(cutFront(low, front)).toEqual({ ok: false, why: 'lower than 20% of a person standing on it' });
    const tall = blank();
    paint(tall, { x0: 0.33, y0: 0.3, x1: 0.67, y1: 0.56 }, 255, 200);
    expect(cutFront(tall, front)).toEqual({ ok: false, why: `taller than ${Math.round(PIECE_HIDES * 100)}% of a person standing on it` });
  });

  it('is cut with the set’s other pieces, by its own cut', () => {
    const r = blank();
    paint(r, { x0: 0, y0: 0.47, x1: 0.3, y1: 0.85 }, 255, 220);
    paint(r, { x0: 0.33, y0: 0.42, x1: 0.67, y1: 0.56 }, 255, 200);
    const got = cutPieces(r, court);
    expect(got.cuts.map((c) => [c.solid.label, c.floor])).toEqual([
      ['the dock', null],
      [BENCH.label, BENCH.label],
    ]);
    expect(got.notes).toEqual(['the table: no piece, not seen at its foot (0% of the band there is a thing)']);
  });
});

// ── Standing behind it ───────────────────────────────────────────────────────

describe('a floor’s owners stand behind its front (KI-841)', () => {
  it('from the main floor: up on their floor, at its scale, in its middle, at least OWNER_SHOWN of them over its front', () => {
    const p = stage([actor('a1', 'judge', 0.637), actor('a2', 'clerk', 0.83)]);
    const got = ownersAt(p, MS, read, NAMES, { aspect });
    const judge = at(got.params, 'a1');
    const height = Math.round(COURT.person * (BENCH.person / COURT.person) * 1000) / 1000;
    expect(judge.height).toBe(height);
    expect(judge.x).toBe(0.5);
    // A bench drawn taller than a person's waist: they stand higher than its feet line, half of them over it.
    expect(judge.y).toBe(Math.round((FRONT.box.y0 + OWNER_SHOWN * height) * 1000) / 1000);
    expect(judge.y).toBeLessThan(BENCH.y);
    // Nobody else moves.
    expect(at(got.params, 'a2')).toEqual(p.actors[1]);
    expect(got.notes).toEqual([`at their floor (KI-841): a1 stand behind ${BENCH.label}, at its scale`]);
    // Under a front no taller than half of them, on its feet line.
    const lowFront = { ...read, pieces: [{ ...FRONT, box: { ...FRONT.box, y0: 0.5 } }] };
    expect(at(ownersAt(p, MS, lowFront, NAMES, { aspect }).params, 'a1').y).toBe(BENCH.y);
  });

  it('every shot of the set alike: their spacing, and a head held in place across a change of drawing, kept as staged', () => {
    // SH094 ends with the judge at 0.637; SH095 starts with them at 0.662 (a drawing whose head is drawn further left).
    const sh094 = stage([actor('a1', 'judge', 0.637)]);
    const sh095 = stage([actor('a2', 'judge', 0.662)]);
    const scenes = [sh094, sh095].map((params, i) => ({ id: `SH09${4 + i}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS }));
    const got = ownersAtTheirFloors(scenes, new Map([['cast/sets/court.png', read]]), NAMES, { aspect });
    const xs = got.scenes.map((sc) => (sc.params as RenderStageParams).actors[0]!.x);
    expect(xs).toEqual([0.491, 0.509]);
    // The move between the shots drawn at the floor's scale; the two about its middle.
    expect(xs[1]! - xs[0]!).toBeCloseTo((0.662 - 0.637) * (BENCH.person / COURT.person), 2);
    expect((xs[0]! + xs[1]!) / 2).toBeCloseTo((BENCH.x0 + BENCH.x1) / 2, 9);
  });

  it('high enough for their whole head over the front in every drawing they are in, one height in every shot of the set', () => {
    // A drawing with its arm raised over its head (a gavel, a stamp): the head lower in the picture, its chin at 0.55.
    const shapes: Record<string, Pick<HeadShape, 'y' | 'r'>> = { 'cast/characters/judge/gavel.png': { y: 0.45, r: 0.1 }, 'cast/characters/judge/base.png': { y: 0.12, r: 0.1 } };
    const shape = (sprite: string) => shapes[sprite] as HeadShape | undefined;
    const h = BENCH.person;
    const gavel = [{ sprite: 'cast/characters/judge/gavel.png' }];
    const got = feetBehind(BENCH, FRONT, h, gavel, shape);
    expect(got).toEqual({ y: Math.round((FRONT.box.y0 + h * (1 - 0.45 - 0.1 * (1 + HEAD_CLEAR))) * 1000) / 1000, whole: true });
    // Their head above the front's top, the chin HEAD_CLEAR of its radius over it.
    const chin = got.y - h * (1 - 0.45 - 0.1);
    expect(chin).toBeLessThan(FRONT.box.y0);
    // At its scale, the same picture is drawn taller: they stand lower.
    expect(feetBehind(BENCH, FRONT, h, [{ ...gavel[0]!, scale: 1.2 }], shape).y).toBeGreaterThan(got.y);
    // The base drawing's head is high: OWNER_SHOWN decides.
    expect(feetBehind(BENCH, FRONT, h, [{ sprite: 'cast/characters/judge/base.png' }], shape).y).toBe(Math.round((FRONT.box.y0 + OWNER_SHOWN * h) * 1000) / 1000);
    // A head drawn so low that showing it would show their feet over the front: as high as FEET_HIDDEN leaves them, and said.
    const low = (sprite: string) => (sprite.endsWith('gavel.png') ? ({ y: 0.8, r: 0.1 } as HeadShape) : undefined);
    expect(feetBehind(BENCH, FRONT, h, gavel, low)).toEqual({ y: Math.round((FRONT.box.y0 + FEET_HIDDEN * h) * 1000) / 1000, whole: false });
    // Every shot of the set alike: the judge with the gavel in one shot stands as high in the next, where they do not lift it.
    const scenes = [
      stage([actor('a1', 'judge', 0.637, { poses: [{ atMs: 0, sprite: 'cast/characters/judge/base.png' }] })]),
      stage([actor('a1', 'judge', 0.637, { poses: [{ atMs: 0, sprite: 'cast/characters/judge/base.png' }, { atMs: 1000, sprite: 'cast/characters/judge/gavel.png' }] })]),
    ].map((params, i) => ({ id: `s${i}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS }));
    const both = ownersAtTheirFloors(scenes, new Map([['cast/sets/court.png', read]]), NAMES, { aspect, shape });
    const ys = both.scenes.map((sc) => (sc.params as RenderStageParams).actors[0]!.y);
    expect(ys).toEqual([got.y, got.y]);
  });

  it('a camera that ran on across a cut within the place runs on still, eased alike on both sides', () => {
    const shared = { zoom: 2, x: 0, y: 0.2, ease: 'smooth' as const };
    // The shot after the cut has the judge lift a taller drawing: the framing holds it from its first key.
    const a = stage([actor('a1', 'judge', 0.5)], { camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, ...shared }] } });
    const tall = actor('a1', 'judge', 0.5, { poses: [{ atMs: 0, sprite: 'cast/characters/judge/base.png' }, { atMs: 1500, sprite: 'cast/characters/judge/stamp.png', scale: 1.25 }] });
    const b = stage([tall], { camera: { keys: [{ atMs: 0, ...shared }, { atMs: 2500, zoom: 1, x: 0, y: 0, ease: 'smooth' }] } });
    const scenes = [a, b].map((params, i) => ({ id: `SH0${i + 1}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS }));
    const got = ownersAtTheirFloors(scenes, new Map([['cast/sets/court.png', read]]), NAMES, { aspect });
    const [pa, pb] = got.scenes.map((sc) => sc.params as RenderStageParams);
    const end = pa!.camera.keys.at(-1)!;
    const start = pb!.camera.keys[0]!;
    expect([end.zoom, end.x, end.y]).toEqual([start.zoom, start.x, start.y]);
    expect(end.y).toBeLessThan(0.2);
    expect([end.atMs, start.atMs]).toEqual([2000, 0]);
    expect(got.notes.get('SH01')).toContain('at their floor (KI-841): the camera across the cut SH01 to SH02 runs on, eased alike on both sides');
    // Keys one rounding apart are shared too (KI-849): 0.135 less 0.134 is a hair over a thousandth in floating point,
    // and story 1's court (SH091 to SH092) was left with the picture moving 0.5% of the frame at its cut.
    const at134 = { ...shared, x: 0.134 };
    const rounded = [
      stage([actor('a1', 'judge', 0.5)], { camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, ...at134 }] } }),
      stage([tall], { camera: { keys: [{ atMs: 0, ...at134, x: 0.135 }, { atMs: 2500, zoom: 1, x: 0, y: 0, ease: 'smooth' }] } }),
    ].map((params, i) => ({ id: `SH0${i + 1}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS }));
    const ran = ownersAtTheirFloors(rounded, new Map([['cast/sets/court.png', read]]), NAMES, { aspect });
    const [ra, rb] = ran.scenes.map((sc) => (sc.params as RenderStageParams).camera.keys);
    expect([ra!.at(-1)!.zoom, ra!.at(-1)!.x, ra!.at(-1)!.y]).toEqual([rb![0]!.zoom, rb![0]!.x, rb![0]!.y]);
    expect(ran.notes.get('SH01')).toContain('at their floor (KI-841): the camera across the cut SH01 to SH02 runs on, eased alike on both sides');
    // A cut where the camera changed framing (no shared key): each side as its own move left it.
    const apart = [a, { ...b, camera: { keys: [{ atMs: 0, zoom: 1.5, x: 0, y: 0.1, ease: 'smooth' as const }] } }].map((params, i) => ({ id: `SH0${i + 1}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS }));
    const own = ownersAtTheirFloors(apart, new Map([['cast/sets/court.png', read]]), NAMES, { aspect });
    expect([...own.notes.values()].flat().some((n) => n.includes('runs on'))).toBe(false);
  });

  it('easing that leaves the camera moving in and straight back out is mended, the key the cut runs on from kept (KI-855)', () => {
    // Two clerks either side of the judge at the end of the first shot; the second holds the judge alone, then pulls out.
    const shared = { zoom: 2, x: 0, y: 0, ease: 'smooth' as const };
    const a = stage([actor('a1', 'judge', 0.5), actor('a2', 'clerk', 0.8), actor('a3', 'clerk', 0.2)], { camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, ...shared }] } });
    const b = stage([actor('a1', 'judge', 0.5)], { camera: { keys: [{ atMs: 0, ...shared }, { atMs: 1000, ...shared }, { atMs: 2500, zoom: 1, x: 0, y: 0, ease: 'smooth' }] } });
    const scenes = [a, b].map((params, i) => ({ id: `SH0${i + 1}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS }));
    const got = ownersAtTheirFloors(scenes, new Map([['cast/sets/court.png', read]]), NAMES, { aspect });
    const [pa, pb] = got.scenes.map((sc) => (sc.params as RenderStageParams).camera.keys);
    // The cut runs on from a framing eased out to hold both shots' people (1.276): the second shot's own 2.0 key, kept,
    // would push in 57% and straight back out. It eases out from the shared key to where it ends instead.
    expect(pa!.at(-1)).toMatchObject({ zoom: 1.276, x: 0, y: 0 });
    expect(pb).toEqual([{ atMs: 0, zoom: 1.276, x: 0, y: 0, ease: 'smooth' }, { atMs: 2500, zoom: 1, x: 0, y: 0, ease: 'smooth' }]);
    expect(breaths(pb!)).toEqual([]);
    expect(got.notes.get('SH02')!.at(-1)).toBe('at their floor (KI-841, KI-855): the camera moved in 57% and straight back out 50% with 0 ms between, which reads as the picture breathing: the move in it would undo left out: one move out to where the camera ends (KI-825)');
    // A camera that breathed as staged is left to the scene builder: only a breath this step makes is mended here.
    const staged = [a, stage([actor('a1', 'judge', 0.5)], { camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 1000, ...shared }, { atMs: 2500, zoom: 1, x: 0, y: 0, ease: 'smooth' }] } })].map((params, i) => ({ id: `SH0${i + 1}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS }));
    const own = ownersAtTheirFloors(staged, new Map([['cast/sets/court.png', read]]), NAMES, { aspect });
    expect([...own.notes.values()].flat().some((n) => n.includes('KI-855'))).toBe(false);
  });

  it('owners side by side about the middle where as they stood runs off the floor; left where staged with no room', () => {
    const p = stage([actor('a1', 'appeal-judges', 0.2), actor('a2', 'appeal-judges', 0.8)]);
    const got = ownersAt(p, MS, read, NAMES, { aspect });
    const [l, r] = [at(got.params, 'a1'), at(got.params, 'a2')];
    const half = actorHalfWidth(l, aspect);
    expect(l.x - half).toBeGreaterThanOrEqual(BENCH.x0);
    expect(r.x + half).toBeLessThanOrEqual(BENCH.x1);
    expect(r.x - l.x).toBeGreaterThanOrEqual(2 * half);
    expect(got.notes[0]).toBe(`at their floor (KI-841): a1, a2 side by side on ${BENCH.label}: as they stood runs off it`);
    // A bench too narrow for two side by side: both where staged.
    const narrow: Floor = { ...BENCH, x0: 0.48, x1: 0.52 };
    const cramped: SetSurfaces = { ...court, floors: [narrow], pieces: [{ ...FRONT, solid: frontOf(narrow) }] };
    const left = ownersAt(p, MS, cramped, NAMES, { aspect });
    expect(left.params).toBe(p);
    expect(left.notes).toEqual([`at their floor (KI-841): no room for a1, a2 side by side on ${BENCH.label}: left where staged`]);
  });

  it('an owner walking on later in the shot, or off, is left where staged, and said', () => {
    const later = stage([actor('a1', 'judge', 0.637, { enter: { atMs: 1500, from: 'left' } })]);
    const off = stage([actor('a1', 'judge', 0.637, { enter: { atMs: 0, from: 'left' }, exit: { atMs: 2500, to: 'right' } })]);
    for (const p of [later, off]) {
      const got = ownersAt(p, MS, read, NAMES, { aspect });
      expect(got.params).toBe(p);
      expect(got.notes).toEqual([`at their floor (KI-841): a1 walk on or off across the floor: left where staged, not behind ${BENCH.label}`]);
      expect(got.atTheCut).toEqual([]);
    }
  });

  it('an owner coming on as a shot of the main floor opens is there from its first frame, behind their floor (KI-856)', () => {
    // Story 1's SH090: the judge to come on at the bench 320 ms in, walked on across the courtroom floor instead (KI-827)
    // and left there by the dock; the next shot had them behind the bench.
    const still = at(ownersAt(stage([actor('a1', 'judge', 0.637)]), MS, read, NAMES, { aspect }).params, 'a1');
    const p = stage([actor('a1', 'judge', 0.637, { enter: { atMs: 320, from: 'left' }, hops: [100, 1120] })]);
    const got = ownersAt(p, MS, read, NAMES, { aspect });
    const judge = at(got.params, 'a1');
    expect(judge.enter).toEqual({ atMs: 0, from: 'here' });
    expect([judge.x, judge.y, judge.height]).toEqual([still.x, still.y, still.height]);
    // A hop before they came on was never seen (places.ts onFromTheCut).
    expect(judge.hops).toEqual([1120]);
    expect(got.atTheCut).toEqual(['a1']);
    expect(got.notes.at(-1)).toBe('at their floor (KI-841, KI-856): a1 came on as the shot opens: there from its first frame, not walking on across the floor');
    // Popping up as it opens, alike.
    const pop = ownersAt(stage([actor('a1', 'judge', 0.637, { enter: { atMs: 320, from: 'none' } })]), MS, read, NAMES, { aspect });
    expect(at(pop.params, 'a1')).toMatchObject({ enter: { atMs: 0, from: 'here' }, x: still.x, y: still.y });
    // Walking on in a walking drawing: in their first drawing standing; in none, left where staged.
    const gavel = { atMs: 900, sprite: 'cast/characters/judge/gavel-down.png' };
    const walking = { atMs: 0, sprite: 'cast/characters/judge/walking.png' };
    const walker = ownersAt(stage([actor('a1', 'judge', 0.637, { enter: { atMs: 200, from: 'left' }, poses: [walking, gavel] })]), MS, read, NAMES, { aspect });
    expect(at(walker.params, 'a1').poses).toEqual([{ ...gavel, atMs: 0 }]);
    const onlyWalking = stage([actor('a1', 'judge', 0.637, { enter: { atMs: 200, from: 'left' }, poses: [walking] })]);
    expect(ownersAt(onlyWalking, MS, read, NAMES, { aspect }).params).toBe(onlyWalking);
    // Told not to (ownersAtTheirFloors, where they would appear at the cut): left where staged.
    expect(ownersAt(p, MS, read, NAMES, { aspect, atTheCut: false }).params).toBe(p);
    // Staged on the owned floor itself: a walk along it is as staged.
    const onBench = { ...p, set: { ...p.set, floor: BENCH.label } };
    expect(at(ownersAt(onBench, MS, read, NAMES, { aspect }).params, 'a1').enter).toEqual({ atMs: 320, from: 'left' });
  });

  it('the cut into them dips where the place’s shot before showed their floor without them, after shots elsewhere too (KI-856, KI-884)', () => {
    const surfaces = new Map([['cast/sets/court.png', read]]);
    const empty = stage([]);
    const comesOn = stage([actor('a1', 'judge', 0.637, { enter: { atMs: 320, from: 'left' } })]);
    const sat = stage([actor('a1', 'judge', 0.637)]);
    const street = stage([actor('a1', 'clerk', 0.5)], { set: { background: 'cast/sets/street.png', colour: '#ffffff' } });
    const run = (ps: RenderStageParams[]) => {
      const scenes = ps.map((params, i) => ({ id: `SH0${i + 1}`, template: 'stage', params, startMs: i * MS, endMs: (i + 1) * MS, transitionIn: undefined as string | undefined }));
      return { scenes, got: ownersAtTheirFloors(scenes, surfaces, NAMES, { aspect }) };
    };
    // The empty court, then the judge at the bench from the first frame: a move in time, the cut dipped.
    const { got } = run([empty, comesOn, sat]);
    const [, b, c] = got.scenes;
    expect(b!.transitionIn).toBe('dip');
    expect(at(b!.params as RenderStageParams, 'a1')).toMatchObject({ enter: { atMs: 0, from: 'here' }, x: at(c!.params as RenderStageParams, 'a1').x, y: at(c!.params as RenderStageParams, 'a1').y });
    expect(got.notes.get('SH02')).toContain("at their floor (KI-856): judge there from the first frame, where SH01's last frame showed where they stand without them: the cut dips, a move in time");
    expect(continuityFlags(got.scenes).filter((f) => f.kind === 'APPEAR' || f.kind === 'MOVE' || f.kind === 'SIZE')).toEqual([]);
    // The first shot of the place, or one whose shot before held the judge or did not show their floor: no dip.
    const lowLeft = stage([], { camera: { keys: [{ atMs: 0, zoom: 2, x: -0.25, y: 0.25, ease: 'smooth' }] } });
    for (const ps of [[street, comesOn], [sat, comesOn], [lowLeft, comesOn]]) {
      const own = run(ps).got;
      expect(own.scenes[1]!.transitionIn).toBeUndefined();
      expect(at(own.scenes[1]!.params as RenderStageParams, 'a1').enter).toEqual({ atMs: 0, from: 'here' });
    }
    // Where they come on counts with where they stand in the set's other shots: the two about the floor's middle.
    const apart = run([stage([actor('a1', 'judge', 0.7)]), stage([actor('a1', 'judge', 0.6, { enter: { atMs: 320, from: 'left' } })])]).got;
    const xs = apart.scenes.map((sc) => at(sc.params as RenderStageParams, 'a1').x);
    expect((xs[0]! + xs[1]!) / 2).toBeCloseTo((BENCH.x0 + BENCH.x1) / 2, 2);
    // After a shot of another place too: a dip there is a move in time as well, which the check no longer holds them to
    // (KI-884).
    const after = run([empty, street, comesOn]);
    expect(after.got.scenes[2]!.transitionIn).toBe('dip');
    expect(at(after.got.scenes[2]!.params as RenderStageParams, 'a1').enter).toEqual({ atMs: 0, from: 'here' });
    expect(after.got.notes.get('SH03')).toContain("at their floor (KI-856): judge there from the first frame, where SH01's last frame showed where they stand without them: the cut dips, a move in time");
    expect(continuityFlags(after.got.scenes).filter((f) => f.kind === 'APPEAR' || f.kind === 'MOVE' || f.kind === 'SIZE')).toEqual([]);
  });

  it('staged on their floor already: where staged, as high as its front leaves half of them seen', () => {
    const p = stage([actor('a1', 'judge', 0.45, { y: BENCH.y, height: BENCH.person })]);
    const onBench = { ...p, set: { ...p.set, floor: BENCH.label } };
    const got = ownersAt(onBench, MS, read, NAMES, { aspect });
    const judge = at(got.params, 'a1');
    expect([judge.x, judge.height]).toEqual([0.45, BENCH.person]);
    expect(judge.y).toBe(Math.round((FRONT.box.y0 + OWNER_SHOWN * BENCH.person) * 1000) / 1000);
    expect(got.notes).toEqual([`at their floor (KI-841): a1 stand behind ${BENCH.label}`]);
  });

  it('the camera eased where it would cut them off; a key it would only round is kept as it was', () => {
    // Close on the courtroom floor: the judge's head up on the bench would be out of the top of the frame.
    const close = stage([actor('a1', 'judge', 0.5)], {
      camera: {
        keys: [
          { atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' },
          { atMs: 1500, zoom: 2, x: 0, y: 0.2, ease: 'smooth' },
        ],
      },
    });
    const got = ownersAt(close, MS, read, NAMES, { aspect });
    const keys = got.params.camera.keys;
    expect(keys[0]).toEqual(close.camera.keys[0]);
    expect(keys[1]!.y).toBeLessThan(0.2);
    expect(got.notes).toEqual([`at their floor (KI-841): a1 stand behind ${BENCH.label}, at its scale; 1 camera key(s) eased so no one is cut off`]);
    // A key the move needs nothing of, off by a hair of rounding: the very same key.
    const hair = stage([actor('a1', 'judge', 0.5)], { camera: { keys: [{ atMs: 0, zoom: 1.2, x: 0.016999999999999998, y: -0.05, ease: 'smooth' }] } });
    const kept = ownersAt(hair, MS, read, NAMES, { aspect });
    expect(kept.params.camera.keys[0]).toEqual(hair.camera.keys[0]);
    expect(kept.params.camera.keys[0]!.x).toBe(0.016999999999999998);
  });

  it('nobody moves in a set with no front cut, an insert card, a Short’s band, another template', () => {
    const p = stage([actor('a1', 'judge', 0.637)]);
    expect(ownersAt(p, MS, court, NAMES, { aspect })).toEqual({ params: p, notes: [], atTheCut: [] });
    // Nobody whose name has the owner's word (a character's key read as their name where it has none).
    const official = stage([actor('a1', 'court-official', 0.637)]);
    expect(ownersAt(official, MS, read, new Map(), { aspect }).params).toBe(official);
    expect(ownersAt(p, MS, read, new Map(), { aspect }).params).not.toBe(p);
    const band = { ...p, set: { ...p.set, band: { x: -100, y: 0, scale: 1 } } };
    const office = { ...p, set: { ...p.set, background: 'cast/sets/office.png' } };
    const scenes = [band, office].map((params, i) => ({ id: `s${i}`, template: 'stage', params, startMs: 0, endMs: MS }));
    const surfaces = new Map<string, SetSurfaces | null>([
      ['cast/sets/court.png', read],
      ['cast/sets/office.png', null],
    ]);
    const got = ownersAtTheirFloors([...scenes, { id: 'title', template: 'motion', params: {}, startMs: 0, endMs: MS }], surfaces, NAMES, { aspect });
    expect(got.changed).toBe(false);
    expect(got.notes.size).toBe(0);
  });

  it('the front is drawn over them from the main floor; over nobody where nobody stands behind it', () => {
    const p = stage([actor('a1', 'judge', 0.637), actor('a2', 'clerk', 0.83)]);
    const owned = ownersAt(p, MS, read, NAMES, { aspect }).params;
    const surfaces = new Map([['cast/sets/court.png', read]]);
    const sc = (id: string, params: RenderStageParams) => ({ id, template: 'stage', params });
    const got = piecesDrawn([sc('s1', owned), sc('s2', stage([actor('a2', 'clerk', 0.83)]))], surfaces, aspect);
    expect((got.scenes[0]!.params as RenderStageParams).props.map((x) => x.sprite)).toEqual([FRONT.sprite]);
    expect(got.notes.get('s1')).toEqual([`set piece (KI-787): ${BENCH.label} (sp1) drawn over a1 behind it`]);
    expect(got.scenes[1]!.params).toBe(got.scenes[1]!.params);
    expect(got.notes.has('s2')).toBe(false);
  });
});
