import { RENDER_LIMITS, RenderStageParams, narratorZone, type StageProp, type StagePropKey, type StageShape } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { COPIES_GAP, COPIES_HIDDEN, COPIES_SEEN_MS, copiesApart, hiddenShare, type CopiesOptions } from './copies.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import { clearNarratorZone } from './narrator.ts';
import type { PlannedScene } from './plan.ts';
import { FRAME_ASPECT } from './rules.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * KI-808: copies of one drawing side by side. Render 4's choreographer staged two sacks of cash on one spot twice
 * (SH039, SH057): drawn one over the other they were one sack where the story had two, and the place carried the pair
 * on, one over the other, through eight more shots.
 */

const ROOM = 'cast/sets/set-depot-counting-room.png';
const SACK = 'cast/props/sack-of-cash.png';
const BOX = 'cast/props/decoy-plastic-box.png';
const VAN = 'cast/props/van.png';
/** Each picture's shape: a sack half as wide as it is tall. */
const ASPECT = 0.5;
const aspect = () => ASPECT;
/** A sack's width across the frame (its height 0.1), and the gap left beside it. */
const W = (0.1 * ASPECT) / FRAME_ASPECT;
const GAP = COPIES_GAP * W;
/** A key resting on the floor line (0.95) at `x`. */
const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.9, rotation: 0, ...o });
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [key(atMs, x)], arc: 0, zIndex: 9, placement: 'rests', ...o });
const shape = (id: string, kind: StageShape['kind'], x: number, y: number, o: Partial<StageShape> = {}): StageShape => ({ id, kind, x, y, w: 0.3, h: 0.3, atMs: 0, rotationKeys: [], zIndex: 5, ...o });
const scene = (props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: ROOM, colour: '#ffffff' }, actors: [], props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
/** Where each prop comes to rest: its last key's x. */
const xs = (p: RenderStageParams) => p.props.map((y) => y.keys[y.keys.length - 1]!.x);
const apart = (props: StageProp[], o: CopiesOptions = {}, s: Partial<RenderStageParams> = {}) => copiesApart(scene(props, s), { aspect, ...o });
/** Beside a copy at x, on the builder's grid of thousandths: right and left. */
const right = (x: number) => Math.ceil((x + W + GAP) * 1000) / 1000;
const left = (x: number) => Math.floor((x - W - GAP) * 1000) / 1000;

describe('how much of one box another hides (KI-808)', () => {
  it('none apart, all of it on the one spot, half of it half across, the smaller one by the larger', () => {
    const at = (x: number, y = 0.5, w = 0.1, h = 0.1) => ({ x, y, w, h });
    expect(hiddenShare(at(0.2), at(0.5))).toBe(0);
    expect(hiddenShare(at(0.5), at(0.6))).toBe(0);
    expect(hiddenShare(at(0.5), at(0.5))).toBe(1);
    expect(hiddenShare(at(0.5), at(0.55))).toBeCloseTo(0.5, 9);
    expect(hiddenShare(at(0.5), at(0.5, 0.55))).toBeCloseTo(0.5, 9);
    // A small one wholly behind a large one is wholly hidden, whichever is named first.
    expect(hiddenShare(at(0.5, 0.5, 0.05, 0.05), at(0.5, 0.5, 0.3, 0.3))).toBe(1);
    expect(hiddenShare(at(0.5, 0.5, 0.3, 0.3), at(0.5, 0.5, 0.05, 0.05))).toBe(1);
  });
});

describe('copies of one drawing side by side (KI-808)', () => {
  it('two on one spot: the first stays, the second is set beside it on the floor, a small gap between, and it is said', () => {
    const r = apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)]);
    expect(xs(r.params)).toEqual([0.5, right(0.5)]);
    expect(right(0.5) - W - 0.5).toBeGreaterThanOrEqual(GAP - 1e-9);
    expect(r.params.props[1]!.keys[0]!.y).toBe(0.9);
    expect(r.notes).toEqual([`prop p2 set beside the other sack-of-cash on the floor, from x 0.5 to ${right(0.5)}: two copies of one drawing on one spot are drawn as one (KI-808)`]);
  });

  it('the nearer side first: one staged a little to the left of the other goes to its left', () => {
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.495)]).params)).toEqual([0.5, left(0.5)]);
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.505)]).params)).toEqual([0.5, right(0.5)]);
  });

  it('three on one spot stand in a row about it: the second to the right of the first, the third to its left', () => {
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), prop('p3', SACK, 0.5)]).params)).toEqual([0.5, right(0.5), left(0.5)]);
  });

  it('copies no more than half over each other are left as the plan has them (a pile reads as two)', () => {
    const x = Math.round((0.5 + W * (1 - COPIES_HIDDEN) + 0.001) * 1000) / 1000;
    const r = apart([prop('p1', SACK, 0.5), prop('p2', SACK, x)]);
    expect(xs(r.params)).toEqual([0.5, x]);
    expect(r.notes).toEqual([]);
    // One a whisker further over is set beside it.
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5 + W * (1 - COPIES_HIDDEN) - 0.002)]).params)).toEqual([0.5, right(0.5)]);
  });

  it('not touched: two drawings on one spot, nor what rides on a shape, is part of the set, flies, leaves the picture, is a thought or a large object; nor an insert card', () => {
    const none = (props: StageProp[], o: CopiesOptions = {}, s: Partial<RenderStageParams> = {}) => {
      const r = apart(props, o, s);
      expect(r.notes).toEqual([]);
      return xs(r.params);
    };
    expect(none([prop('p1', SACK, 0.5), prop('p2', BOX, 0.5)])).toEqual([0.5, 0.5]);
    expect(none([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5, 0, { attachTo: 's1' })], {}, { shapes: [shape('s1', 'rect', 0.5, 0.5)] })).toEqual([0.5, 0.5]);
    expect(none([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5, 0, { piece: true })])).toEqual([0.5, 0.5]);
    expect(none([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5, 0, { placement: 'flies' })])).toEqual([0.5, 0.5]);
    expect(none([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5, 0, { placement: 'moves', keys: [key(0, 0.5), key(1000, 1.2)] })])).toEqual([0.5, 1.2]);
    expect(none([prop('p1', SACK, 0.5, 0, { keys: [key(0, 0.5, { y: 0.5 })] }), prop('p2', SACK, 0.5, 0, { keys: [key(0, 0.5, { y: 0.5 })] })], {}, { shapes: [shape('b1', 'bubble', 0.5, 0.5)] })).toEqual([0.5, 0.5]);
    expect(none([prop('p1', VAN, 0.5), prop('p2', VAN, 0.5)], { large: (s) => s === VAN })).toEqual([0.5, 0.5]);
    expect(none([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], {}, { set: { pattern: 'sunburst', colour: '#ffffff' } })).toEqual([0.5, 0.5]);
  });

  it('one riding into the picture and coming to rest on another stops beside it on the side it comes from; its way there is as staged', () => {
    const rider = prop('p2', SACK, 0.1, 0, { placement: 'moves', keys: [key(0, 0.1), key(1000, 0.5), key(3000, 0.5)] });
    const r = apart([prop('p1', SACK, 0.5), rider]);
    expect(r.params.props[1]!.keys.map((k) => [k.atMs, k.x])).toEqual([
      [0, 0.1],
      [1000, left(0.5)],
      [3000, left(0.5)],
    ]);
  });

  it('on a table: kept wholly on its top; where it has no room for both side by side, left as it was, and said', () => {
    const top = (x0: number, x1: number): SetSurfaces => ({ floorY: 0.95, surfaces: [{ label: 'counting table', y: 0.6, x0, x1 }] });
    const onTable = (id: string, x: number) => prop(id, SACK, x, 0, { keys: [key(0, x, { y: 0.55 })] });
    const roomy = apart([onTable('p1', 0.5), onTable('p2', 0.5)], { surfaces: top(0.4, 0.6) });
    expect(xs(roomy.params)).toEqual([0.5, right(0.5)]);
    expect(roomy.notes[0]).toContain('on the top of the counting table');
    // Its right end leaves no room on that side: it goes to the left.
    expect(xs(apart([onTable('p1', 0.5), onTable('p2', 0.5)], { surfaces: top(0.4, 0.5 + W / 2 + 0.01) }).params)).toEqual([0.5, left(0.5)]);
    const narrow = apart([onTable('p1', 0.5), onTable('p2', 0.5)], { surfaces: top(0.49, 0.51) });
    expect(xs(narrow.params)).toEqual([0.5, 0.5]);
    expect(narrow.notes).toEqual(['prop p2 left over another sack-of-cash: no room beside it on the top of the counting table where the shot is as good in all else (KI-808)']);
  });

  it('kept in the picture: one at its right edge goes to the left of the other', () => {
    expect(xs(apart([prop('p1', SACK, 0.98), prop('p2', SACK, 0.98)]).params)).toEqual([0.98, left(0.98)]);
  });

  it("the side the camera shows first: a close shot whose picture ends just right of the two sets the copy to the left", () => {
    const cam = (keys: { atMs: number; x: number }[]) => ({ camera: { keys: keys.map((k) => ({ atMs: k.atMs, zoom: 2, x: k.x, y: 0.25, ease: 'smooth' as const })) } });
    const close = cam([{ atMs: 0, x: -0.22 }]);
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], { sceneMs: 4000 }, close).params)).toEqual([0.5, left(0.5)]);
    // The shot's length not given, the camera is not weighed.
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], {}, close).params)).toEqual([0.5, right(0.5)]);
    // Staged a little right of the other, it would go right; but the camera pans off that side in the last second, and
    // the left side is in the picture all along.
    const pans = cam([{ atMs: 0, x: -0.2 }, { atMs: 3000, x: -0.2 }, { atMs: 4000, x: -0.24 }]);
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.505)], { sceneMs: 4000 }, pans).params)).toEqual([0.5, left(0.5)]);
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.505)], { sceneMs: 4000 }).params)).toEqual([0.5, right(0.5)]);
  });

  it('a copy the close shot cannot show beside the other is still set beside it: the wider shots of the place show the two', () => {
    const BENCH = 'cast/props/bench.png';
    const wide = (s: string) => (s === BENCH ? 5.4 : ASPECT);
    const w = (0.1 * 5.4) / FRAME_ASPECT;
    const r = copiesApart(scene([prop('p1', BENCH, 0.3), prop('p2', BENCH, 0.3)], { camera: { keys: [{ atMs: 0, zoom: 2, x: -0.2, y: 0.25, ease: 'smooth' }] } }), { aspect: wide, sceneMs: 4000 });
    expect(xs(r.params)).toEqual([0.3, Math.ceil((0.3 + w + COPIES_GAP * w) * 1000) / 1000]);
    expect(r.notes[0]).toContain('prop p2 set beside the other bench on the floor');
  });

  it('what the place carried on stays where it was left: the shot\'s own copy is set beside it', () => {
    const kept = prop('kept1', SACK, 0.5);
    const p = scene([prop('p1', SACK, 0.5), kept]);
    const r = copiesApart(p, { aspect, fixed: new Set([p.props[1]!]) });
    expect(xs(r.params)).toEqual([right(0.5), 0.5]);
    // Two carried on over each other stay so: the cut shows them as they were left.
    const both = scene([prop('kept1', SACK, 0.5), prop('kept2', SACK, 0.5)]);
    expect(xs(copiesApart(both, { aspect, fixed: new Set(both.props) }).params)).toEqual([0.5, 0.5]);
  });

  it('two the place carried on over each other are said to be left so, with the reason the caller gives (nothing said without one)', () => {
    const both = scene([prop('kept1', SACK, 0.5), prop('kept2', SACK, 0.5)]);
    const r = copiesApart(both, { aspect, fixed: new Set(both.props), fixedWhy: 'the two are where the place left them at the cut' });
    expect(xs(r.params)).toEqual([0.5, 0.5]);
    expect(r.notes).toEqual(['prop kept2 left over another sack-of-cash: the two are where the place left them at the cut (KI-808)']);
    expect(copiesApart(both, { aspect, fixed: new Set(both.props) }).notes).toEqual([]);
  });

  it('never onto a copy still to come that stays where it is; one still to come that is over one placed keeps no spot from it', () => {
    // The third sack is no more than half over the first: it stays, and the first's right side would put the second on it.
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), prop('p3', SACK, 0.515)]).params)).toEqual([0.5, left(0.5), 0.515]);
    // The third sack is mostly over the first: it is set beside the others in its turn, so the second takes the first's
    // right side (the box drawn over the sacks leaves none to its left), and the third the next one along.
    const box = prop('p4', BOX, left(0.5), 0, { zIndex: 10 });
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), prop('p3', SACK, 0.508), box]).params)).toEqual([0.5, right(0.5), right(right(0.5)), left(0.5)]);
  });

  it('never even partly over a copy already placed: the spot nearest, between two of them, is passed over', () => {
    // The second stands clear of the first; the third, on the first, would be nearest between them, a little over each.
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.55), prop('p3', SACK, 0.5)]).params)).toEqual([0.5, 0.55, left(0.5)]);
  });

  it('of two at one height, the render draws the later in the props over the earlier: a copy after a box stands in front of it, one before it does not', () => {
    // A box three times a sack's height, just right of the sacks, at the sacks' height.
    const box = prop('b1', BOX, 0.55, 0, { height: 0.3 });
    expect(xs(apart([box, prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)]).params)).toEqual([0.55, 0.5, right(0.5)]);
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), box]).params)).toEqual([0.5, left(0.5), 0.55]);
  });

  it('a small copy stands in front of a large thing the render draws under it, never behind one it draws over it', () => {
    const shapes = (s: string) => (s === VAN ? 1.8 : ASPECT);
    const van = (zIndex: number) => prop('v1', VAN, 0.5, 0, { height: 0.3, zIndex, keys: [key(0, 0.5, { y: 0.8 })] });
    const o = { aspect: shapes, large: (s: string) => s === VAN };
    expect(xs(copiesApart(scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), van(5)]), o).params)).toEqual([0.5, right(0.5), 0.5]);
    const behind = copiesApart(scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), van(12)]), o);
    expect(xs(behind.params)).toEqual([0.5, 0.5, 0.5]);
    expect(behind.notes).toEqual(['prop p2 left over another sack-of-cash: no room beside it on the floor where the shot is as good in all else (KI-808)']);
  });

  it("never set down in what it is told to keep clear (the narrator's corner): the other side, else left as it was", () => {
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], { avoid: { x0: 0.5 + W / 2, x1: 1, y0: 0, y1: 1 } }).params)).toEqual([0.5, left(0.5)]);
    const low = apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], { avoid: { x0: 0, x1: 1, y0: 0.88, y1: 1 } });
    expect(xs(low.params)).toEqual([0.5, 0.5]);
    expect(low.notes[0]).toContain('prop p2 left over another sack-of-cash');
    // A box below the copies is not in their way.
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], { avoid: { x0: 0, x1: 1, y0: 0.96, y1: 1 } }).params)).toEqual([0.5, right(0.5)]);
  });

  it('never over anything else resting there, nor where it would not rest or the shot would be worse in other ways', () => {
    // A box just to the right of the sacks: the right side would hide it, so the copy goes to the left.
    const box = prop('p3', BOX, right(0.5));
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), box]).params)).toEqual([0.5, left(0.5), right(0.5)]);
    // What rides on a shape is drawn with the shape, not resting there: not in the way.
    const rider = prop('r1', BOX, right(0.5), 0, { attachTo: 's1' });
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5), rider], {}, { shapes: [shape('s1', 'rect', 0.5, 0.5)] }).params)).toEqual([0.5, right(0.5), right(0.5)]);
    // Not where it would not rest, nor where the shot would be worse.
    expect(xs(apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], { rests: (y) => y.keys[0]!.x <= 0.5 }).params)).toEqual([0.5, left(0.5)]);
    const worse = apart([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)], { ok: () => false });
    expect(xs(worse.params)).toEqual([0.5, 0.5]);
    expect(worse.notes).toEqual(['prop p2 left over another sack-of-cash: no room beside it on the floor where the shot is as good in all else (KI-808)']);
  });
});

describe("copies moved out of the narrator's corner (KI-808)", () => {
  const corner = narratorZone(0.4).reserved;
  const clear = (props: StageProp[]) => clearNarratorZone(scene(props), 4000, corner, { fps: RENDER_LIMITS.fps, aspect });

  it('stand side by side clear of it, not one over the other at its edge, and it is said', () => {
    const c = clear([prop('p1', SACK, 0.1), prop('p2', SACK, 0.1)]);
    expect(c.cleared).toBe(true);
    const [a, b] = xs(c.params);
    expect(a! - W / 2).toBeGreaterThanOrEqual(corner.x1);
    expect(b! - a!).toBeGreaterThanOrEqual(W + GAP - 1e-9);
    expect(c.notes).toEqual(expect.arrayContaining([expect.stringContaining('prop p2 set beside the other sack-of-cash on the floor')]));
  });

  it('one already clear of it stays where it is, even after the one moved out to its edge in the plan\'s order; that one is set beside it, away from the corner', () => {
    const edge = Math.ceil((corner.x1 + W / 2 + 0.003) * 1000) / 1000;
    const c = clear([prop('p1', SACK, 0.1), prop('p2', SACK, edge)]);
    expect(c.cleared).toBe(true);
    expect(xs(c.params)[1]).toBe(edge);
    expect(xs(c.params)[0]! - edge).toBeGreaterThanOrEqual(W + GAP - 1e-9);
  });
});

describe('copies drawn one over the other, counted (KI-808)', () => {
  const MS = 4000;
  const shot = (id: string, i: number, p: RenderStageParams, ms = MS): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: i * MS + ms, params: p });
  const stacks = (p: RenderStageParams, ms = MS) => continuityFlags([shot('SH001', 0, p, ms)], undefined, undefined, { aspect }).filter((f) => f.kind === 'STACK');

  it('two copies on one spot the whole shot: one flag, the drawing named, how much hidden and for how long', () => {
    expect(stacks(scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)])).map((f) => f.detail)).toEqual(['STACK SH001 sack-of-cash: two copies drawn one over the other, 100.0% of one hidden, for 4000 ms from 0 ms (a viewer sees one)']);
  });

  it('none side by side, half over each other or less, nor for less than a beat, nor passing one another, nor of two drawings', () => {
    expect(stacks(scene([prop('p1', SACK, 0.5), prop('p2', SACK, right(0.5))]))).toEqual([]);
    expect(stacks(scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5 + W * (1 - COPIES_HIDDEN) + 0.001)]))).toEqual([]);
    // Drawn still from the frame after it comes on: a frame either side of the beat.
    const frame = Math.ceil(1000 / RENDER_LIMITS.fps);
    expect(stacks(scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5, MS - COPIES_SEEN_MS + frame)]))).toEqual([]);
    expect(stacks(scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5, MS - COPIES_SEEN_MS - frame)])).length).toBe(1);
    expect(stacks(scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.1, 0, { placement: 'moves', keys: [key(0, 0.1), key(MS, 0.9)] })]))).toEqual([]);
    expect(stacks(scene([prop('p1', SACK, 0.5), prop('p2', BOX, 0.5)]))).toEqual([]);
  });

  it("not where the camera's picture does not show them", () => {
    const close = { camera: { keys: [{ atMs: 0, zoom: 2, x: -0.25, y: 0.25, ease: 'smooth' as const }] } };
    expect(stacks(scene([prop('p1', SACK, 0.9), prop('p2', SACK, 0.9)], close))).toEqual([]);
    expect(stacks(scene([prop('p1', SACK, 0.3), prop('p2', SACK, 0.3)], close)).length).toBe(1);
  });
});

describe('in the scene builder (KI-808)', () => {
  const MS = 4000;
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (shots: RenderStageParams[], o: { narrator?: { height: number } } = {}) =>
    buildScenes({
      planned: shots.map((p, i) => planned(`SH00${i + 1}`, i, p)),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'calm',
      spriteAspect: aspect,
      places: { rooms: new Map(), vehicles: new Map() },
      ...(o.narrator ? { narrator: o.narrator } : {}),
    });
  const restsOf = (built: ReturnType<typeof build>, i: number) => xs(built.final[i]!.params as RenderStageParams);

  it("story 1's two sacks on one spot: set side by side, carried on so at the next cut, and the check finds no copies drawn as one", () => {
    const built = build([scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)]), scene([])]);
    expect(restsOf(built, 0)).toEqual([0.5, right(0.5)]);
    expect(restsOf(built, 1)).toEqual([0.5, right(0.5)]);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining([expect.stringContaining('prop p2 set beside the other sack-of-cash on the floor')]));
    const flags = continuityFlags(built.final, undefined, undefined, { aspect });
    expect(flags.filter((f) => f.kind === 'STACK' || f.kind === 'VANISH' || f.kind === 'MOVE')).toEqual([]);
  });

  it('a later shot of the place staging the two on one spot again finds them where the place has them', () => {
    const built = build([scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)]), scene([prop('p1', SACK, 0.5), prop('p2', SACK, 0.5)])]);
    expect(restsOf(built, 1)).toEqual([0.5, right(0.5)]);
    expect(continuityFlags(built.final, undefined, undefined, { aspect }).filter((f) => f.kind === 'STACK' || f.kind === 'MOVE')).toEqual([]);
  });

  it('two the place carried on one over the other stay so at the next cut, the reason said, though it now has room beside them', () => {
    // The first shot has no room for the second sack: the frame's edge to its right, a box drawn over the sacks to its left.
    const built = build([
      scene([prop('p1', SACK, 0.96), prop('p2', SACK, 0.96), prop('b1', BOX, left(0.96), 0, { zIndex: 10 })]),
      // The next shot stages the box elsewhere: there is room to the left of the sacks now, but the cut shows them as left.
      scene([prop('b2', BOX, 0.2)]),
    ]);
    expect(restsOf(built, 0)).toEqual([0.96, 0.96, left(0.96)]);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['prop p2 left over another sack-of-cash: no room beside it on the floor where the shot is as good in all else (KI-808)']));
    expect(restsOf(built, 1)).toEqual([0.2, 0.96, 0.96]);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining(['prop kept2 left over another sack-of-cash: the two are where the place left them at the cut (KI-808)']));
  });

  it('with the narrator on screen, never into his corner: a copy on one spot by its edge goes to the other side', () => {
    const narrator = { height: 0.4 };
    const corner = narratorZone(narrator).reserved;
    // On the builder's grid of thousandths, just clear of his corner.
    const x = Math.ceil((corner.x1 + W / 2 + 0.002) * 1000) / 1000;
    const built = build([scene([prop('p1', SACK, x), prop('p2', SACK, x - 0.001)])], { narrator });
    expect(restsOf(built, 0)).toEqual([x, right(x)]);
    // A close shot of the set's left half shows the spot to their left clear of his corner on screen; it is in his
    // corner of the set all the same, which the corner's clearing would move it back out of: it goes to the right at once.
    const close = { camera: { keys: [{ atMs: 0, zoom: 2, x: -0.25, y: 0.25, ease: 'smooth' as const }] } };
    const zoomed = build([scene([prop('p1', SACK, x), prop('p2', SACK, x - 0.001)], close)], { narrator });
    expect(restsOf(zoomed, 0)).toEqual([x, right(x)]);
    expect(zoomed.reports[0]!.notes.filter((n) => n.includes("moved right of the narrator's corner"))).toEqual([]);
  });
});
