import { RenderStageParams, type StageActor, type StageCameraKey, type StageProp } from '@docengine/core';
import { cameraAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { EDGE, edgeRuns, edgeTrack, inside, keepEdges, newSlivers, seen, setThings, shiftKeys, sliversOf, sliverWords, type EdgeScene, type EdgeThing } from './edges.ts';
import { plainChange } from './framing.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * KI-748: a thing barely in the frame reads as a mistake. Render 4 rebuilt showed the roof's painted helicopter as a
 * sliver at the top right of three shots (its nose and rotor, 9-19% of it), the court's dock and table as strips at its
 * edges. A thing is at least a fifth inside the frame or wholly out of it; the camera of its run of shots moves a little
 * to make it so.
 */

const ROOF = 'cast/sets/set-flat-depot-roof-with-the-glass.png';
const COURT = 'cast/sets/set-simple-cartoon-courtroom-a-raised-bench.png';
const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar-as-a.png';

const key = (atMs: number, zoom: number, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const actor = (id: string, x: number, height = 0.3, y = 0.78): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }],
  x,
  y,
  height,
  enter: { atMs: 0, from: 'here' },
  hops: [],
  talk: [],
  zIndex: 10,
});
const prop = (id: string, keys: StageProp['keys'], height = 0.1): StageProp => ({ id, sprite: `cast/props/${id}.png`, height, keys, arc: 0, zIndex: 5 });
const stage = (background: string, keys: StageCameraKey[], o: { actors?: StageActor[]; props?: StageProp[] } = {}) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors: o.actors ?? [actor('robber', 0.45)], props: o.props ?? [], pops: [], shapes: [], camera: { keys }, effects: [] });
const scene = (id: string, params: RenderStageParams, startMs: number, endMs: number, transitionIn?: string): EdgeScene => ({ id, template: 'stage', startMs, endMs, params, ...(transitionIn ? { transitionIn } : {}) });

/** The roof's reading: its painted helicopter (a vehicle: no height read) and the glass pyramid (a solid thing: its foot). */
const roof: SetSurfaces = { floorY: 0.78, surfaces: [], keepClear: [{ label: 'helicopter', x0: 0.76, x1: 0.94 }], solids: [{ label: 'glass pyramid', y: 0.71, x0: 0.18, x1: 0.8 }] };
const heli: EdgeThing = { label: 'helicopter', x0: 0.76, x1: 0.94, y0: null, y1: null };

/** The hangar's left helicopter as the reading has it since KI-748: its body across and all of it as drawn (its blades reach 0.418). */
const hangar: SetSurfaces = { floorY: 0.76, surfaces: [], keepClear: [{ label: 'helicopter', x0: 0.183, x1: 0.36, box: { x0: 0.15, y0: 0.505, x1: 0.418, y1: 0.75 } }] };
const hangarHeli: EdgeThing = { label: 'helicopter', x0: 0.15, y0: 0.505, x1: 0.418, y1: 0.75, body: { x0: 0.183, x1: 0.36 } };

describe('how far inside the frame a thing is (KI-748)', () => {
  it('whole: 1; out: 0; cut by an edge: its share inside', () => {
    expect(inside(heli, { zoom: 1, x: 0, y: 0 })).toBe(1);
    // Zoom 2 aimed 0.033 right: the frame's right edge at 0.783 of the set, 0.023 of the helicopter's 0.18 in.
    expect(inside(heli, { zoom: 2, x: 0.033, y: 0 })).toBeCloseTo(0.023 / 0.18, 3);
    expect(inside(heli, { zoom: 2, x: -0.1, y: 0 })).toBe(0);
  });

  it('a thing bigger than the frame counts the frame: half the frame of it is half in', () => {
    const wide: EdgeThing = { label: 'lorry', x0: 0.1, x1: 0.9, y0: 0.2, y1: 0.8 };
    // Zoom 2 aimed 0.15 right: the frame spans 0.4–0.9 of the set across, 0.25–0.75 up and down.
    expect(inside(wide, { zoom: 2, x: 0.15, y: 0 })).toBe(1);
    // Aimed 0.25 right (0.5–1.0): 0.4 of the set in, wider than half the frame.
    expect(inside(wide, { zoom: 2, x: 0.25, y: 0 })).toBe(0.8);
  });

  it("a solid thing counts where its foot is in the frame or just below it; a vehicle's height is never read", () => {
    const pyramid: EdgeThing = { label: 'glass pyramid', x0: 0.18, x1: 0.8, y0: null, y1: 0.71 };
    // Zoom 2 aimed up: the frame spans 0.0–0.5 down; the pyramid's foot at 0.71 is out.
    expect(inside(pyramid, { zoom: 2, x: 0, y: -0.25 })).toBe(0);
    // Aimed 0.18 up: the frame's foot at 0.57; the pyramid's foot 0.14 below it: out.
    expect(inside(pyramid, { zoom: 2, x: 0, y: -0.18 })).toBe(0);
    // Its foot 0.04 below the frame: it shows.
    expect(inside(pyramid, { zoom: 2, x: 0, y: -0.04 })).toBe(1);
    expect(inside(heli, { zoom: 2, x: 0.2, y: -0.25 })).toBe(1);
  });
});

describe('a vehicle read with all of it as drawn is in by its body (KI-748)', () => {
  it("the tip of its blade alone in the frame: none of its body in (barely in); none of it in: out", () => {
    // Render 4's hangar shots: zoom 2 aimed 0.138 right, the frame from 0.388 of the set: the blade's tip (to 0.418) in, the body (to 0.36) out.
    expect(seen(hangarHeli, { zoom: 2, x: 0.138, y: 0.161 })).toBe(0);
    expect(inside(hangarHeli, { zoom: 2, x: 0.138, y: 0.161 })).toBe(0);
    // Aimed 0.17 right (from 0.42): none of it shows.
    expect(seen(hangarHeli, { zoom: 2, x: 0.17, y: 0.161 })).toBeNull();
    // From 0.316: a quarter of its body in.
    expect(seen(hangarHeli, { zoom: 2, x: 0.066, y: 0.161 })).toBeCloseTo((0.36 - 0.316) / 0.177, 3);
    // A thing without a body is in by its box, as before.
    expect(seen(heli, { zoom: 2, x: 0.033, y: 0 })).toBeCloseTo(0.023 / 0.18, 3);
    expect(seen(heli, { zoom: 2, x: -0.1, y: 0 })).toBeNull();
  });

  it('its body and all of it from the reading; a vehicle read before all of it was asked by its stretch across', () => {
    expect(setThings(hangar)).toEqual([hangarHeli]);
    expect(setThings(roof)[0]).toEqual(heli);
  });

  it("its blade's tip at the edge for the whole shot is barely in", () => {
    const p = stage(HANGAR, [key(0, 2, 0.138, 0.161)], { actors: [actor('robber', 0.64)] });
    const s = sliversOf(edgeTrack(p, 3000, setThings(hangar)));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ label: "the set's helicopter", fromMs: 0, ms: 3000, least: 0 });
  });
});

describe('the set\'s things (KI-748)', () => {
  it('its painted vehicles, its solid things and the pieces cut from it (a solid thing by its piece)', () => {
    const court: SetSurfaces = {
      floorY: 0.7,
      surfaces: [],
      keepClear: [],
      solids: [
        { label: 'the dock', y: 0.83, x0: 0, x1: 0.3 },
        { label: 'the table', y: 0.83, x0: 0.68, x1: 0.97 },
      ],
      pieces: [{ solid: { label: 'the dock', y: 0.83, x0: 0, x1: 0.3 }, floor: null, box: { x0: 0, y0: 0.6, x1: 0.31, y1: 0.85 }, sprite: 'pieces/court/the-dock.png' }],
    };
    expect(setThings(court)).toEqual([
      { label: 'the table', x0: 0.68, x1: 0.97, y0: null, y1: 0.83 },
      { label: 'the dock', x0: 0, x1: 0.31, y0: 0.6, y1: 0.85 },
    ]);
    expect(setThings(null)).toEqual([]);
  });
});

describe('what is barely in a shot (KI-748)', () => {
  it("the roof's painted helicopter a sliver at the frame's edge for the whole shot", () => {
    const p = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
    const s = sliversOf(edgeTrack(p, 3000, setThings(roof)));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ label: "the set's helicopter", fromMs: 0, ms: 3000 });
    expect(s[0]!.least).toBeCloseTo(0.023 / 0.18, 3);
  });

  it('only for half a second or more: a camera passing it on its way is not', () => {
    // A pan right across the helicopter's edge over 1 s: barely in for about a fifth of a second.
    const p = stage(ROOF, [key(0, 2, -0.05, 0.1), key(1000, 2, 0.1, 0.1)]);
    expect(sliversOf(edgeTrack(p, 2000, setThings(roof)))).toEqual([]);
    expect(EDGE.minMs).toBe(500);
  });

  it('a prop at rest at the edge counts; one thrown across it does not', () => {
    // Zoom 1.2: the frame's right edge at 0.917 of the set. The bag (0.045 wide) rests 0.004 of it in; the brick is
    // thrown out past the edge, on its way across it for a moment.
    const bag = prop('the-bag', [{ atMs: 0, x: 0.935, y: 0.7 }]);
    const thrown = prop('the-brick', [{ atMs: 0, x: 0.5, y: 0.7 }, { atMs: 2000, x: 0.98, y: 0.7 }]);
    const p = stage(ROOF, [key(0, 1.2)], { props: [bag, thrown] });
    const s = sliversOf(edgeTrack(p, 2000, []));
    expect(s.map((x) => x.label)).toEqual(['the bag']);
  });
});

describe('a thing of the set named as its reading names it (KI-748)', () => {
  it('"the table" as it is, "helicopter" as the set\'s', () => {
    const court: SetSurfaces = { floorY: 0.7, surfaces: [], keepClear: [{ label: 'helicopter', x0: 0.02, x1: 0.095 }], solids: [{ label: 'The table', y: 0.83, x0: 0.9, x1: 0.99 }] };
    // Zoom 1.2: the frame spans 0.083–0.917 of the set across: 0.012 of the helicopter's 0.075 in, 0.017 of the table's 0.09.
    const s = sliversOf(edgeTrack(stage(COURT, [key(0, 1.2)]), 2000, setThings(court)));
    expect(s.map((x) => x.label)).toEqual(["the set's helicopter", 'the table']);
    expect(sliverWords(s)).toBe("the set's helicopter (16% in), the table (19% in)");
  });
});

describe('what a restaged shot leaves barely in that it did not (KI-750)', () => {
  const things = setThings(roof);
  const out = stage(ROOF, [key(0, 2, -0.1, 0.1)]);
  const sliver = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
  /** The helicopter a sliver for the shot's first second only, then the camera turns away from it. */
  const brief = stage(ROOF, [key(0, 2, 0.033, 0.1), key(1000, 2, 0.033, 0.1), key(1300, 2, -0.1, 0.1)]);

  it('a thing barely in that was out, or barely in for longer than it was', () => {
    expect(newSlivers(out, sliver, 3000, things).map((x) => [x.label, x.fromMs, x.ms])).toEqual([["the set's helicopter", 0, 3000]]);
    expect(newSlivers(brief, sliver, 3000, things)).toHaveLength(1);
  });

  it('never one barely in as long as it was, or for less: the restaging did not leave it so', () => {
    expect(newSlivers(sliver, sliver, 3000, things)).toEqual([]);
    expect(newSlivers(sliver, brief, 3000, things)).toEqual([]);
    expect(newSlivers(sliver, out, 3000, things)).toEqual([]);
    expect(newSlivers(out, sliver, 3000, [])).toEqual([]);
  });

  it('a prop set down at the edge counts; one moved clear of it does not', () => {
    // Zoom 1.2: the frame's right edge at 0.917 of the set; the bag (0.045 wide) set down 0.004 of it in.
    const at = (x: number) => stage(ROOF, [key(0, 1.2)], { props: [prop('the-bag', [{ atMs: 0, x, y: 0.7 }])] });
    expect(newSlivers(at(0.6), at(0.935), 2000, []).map((x) => x.label)).toEqual(['the bag']);
    expect(newSlivers(at(0.935), at(0.6), 2000, [])).toEqual([]);
  });
});

describe('the camera moved so nothing is barely in (KI-748)', () => {
  const ok = (_i: number, _before: RenderStageParams, after: RenderStageParams) => after;

  it('the roof shot moves a little (aims aside or draws back, the cheaper): the helicopter a quarter in, not a sliver', () => {
    const p = stage(ROOF, [key(0, 2, 0.033, 0.1), key(3000, 2, 0.05, 0.1)]);
    const r = keepEdges({ scenes: [scene('SH124', p, 0, 3000)], thingsOf: () => setThings(roof), ok });
    const moved = r.moved.get(0)!;
    expect(moved).toBeDefined();
    // Both keys moved alike.
    const [a, b] = moved.camera.keys as [StageCameraKey, StageCameraKey];
    expect(b.x - 0.05).toBeCloseTo(a.x - 0.033, 9);
    expect(b.zoom).toBeCloseTo(a.zoom, 9);
    expect(sliversOf(edgeTrack(moved, 3000, setThings(roof)))).toEqual([]);
    // A quarter in from the start, less a hair the camera's own pan makes up within half a second.
    expect(inside(heli, cameraAt(moved.camera.keys, 0))).toBeGreaterThanOrEqual(EDGE.least);
    expect(inside(heli, cameraAt(moved.camera.keys, EDGE.minMs))).toBeGreaterThanOrEqual(EDGE.aim - 1e-9);
    expect(r.notes.get(0)!.join(' ')).toMatch(/the camera (aims|draws|comes) .*the set's helicopter \(13% in\) is no longer barely in the frame.*KI-748/);
    // Barely in while the camera aims less than 0.046 right (the first 2 s or so).
    expect(r.before).toBeGreaterThan(1500);
    expect(r.after).toBe(0);
  });

  it("the hangar shot moves its blade's tip out of the frame, or a quarter of its body in", () => {
    const p = stage(HANGAR, [key(0, 2, 0.138, 0.161)], { actors: [actor('robber', 0.64)] });
    const r = keepEdges({ scenes: [scene('SH009', p, 0, 3000)], thingsOf: () => setThings(hangar), ok });
    const moved = r.moved.get(0)!;
    expect(moved).toBeDefined();
    const k = moved.camera.keys[0]!;
    const share = seen(hangarHeli, { zoom: k.zoom, x: k.x, y: k.y });
    expect(share === null || share >= EDGE.aim).toBe(true);
    expect(r.notes.get(0)!.join(' ')).toMatch(/the set's helicopter \(none of its body in\) is no longer barely in the frame/);
    expect(r.after).toBe(0);
  });

  it('draws back where aiming aside is refused (someone cut off, the corner filled)', () => {
    const p = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
    const still = (_i: number, before: RenderStageParams, after: RenderStageParams) => (after.camera.keys.every((k, j) => k.x === before.camera.keys[j]!.x) ? after : null);
    const r = keepEdges({ scenes: [scene('SH124', p, 0, 3000)], thingsOf: () => setThings(roof), ok: still });
    const moved = r.moved.get(0)!;
    // 8% back leaves it just short of a quarter in (24.9%); 12% back, the next, a third in.
    expect(moved.camera.keys[0]!.zoom).toBeCloseTo(1.76, 9);
    expect(moved.camera.keys[0]!.x).toBe(0.033);
    expect(inside(heli, cameraAt(moved.camera.keys, 0))).toBeGreaterThanOrEqual(EDGE.aim);
    expect(r.notes.get(0)!.join(' ')).toMatch(/the camera draws 12% back so the set's helicopter \(13% in\) is no longer barely in/);
    expect(r.after).toBe(0);
  });

  it('moves only the keys around it where the whole shot cannot move, never turning the camera back', () => {
    // A pan right that ends with the helicopter 13% in from about 1.7 s; the shot's opening framing is kept (say, a cut before it).
    const p = stage(ROOF, [key(0, 2, -0.1, 0.1), key(1000, 2, -0.05, 0.1), key(2000, 2, 0.033, 0.1), key(5000, 2, 0.033, 0.1)]);
    const pinned = (_i: number, before: RenderStageParams, after: RenderStageParams) => (after.camera.keys[0]!.x === before.camera.keys[0]!.x && after.camera.keys[0]!.zoom === before.camera.keys[0]!.zoom ? after : null);
    const r = keepEdges({ scenes: [scene('SH124', p, 0, 5000)], thingsOf: () => setThings(roof), ok: pinned });
    const moved = r.moved.get(0)!;
    expect(moved.camera.keys[0]).toEqual(p.camera.keys[0]);
    const xs = moved.camera.keys.map((k) => k.x);
    expect(xs.every((x, j) => j === 0 || x >= xs[j - 1]!)).toBe(true);
    expect(sliversOf(edgeTrack(moved, 5000, setThings(roof)))).toEqual([]);
    expect(r.notes.get(0)!.join(' ')).toMatch(/from 1\.0 s to 5\.0 s of the shot so the set's helicopter/);
  });

  it('a run of shots joined at their cuts moves as one: the cut between them stays as it was', () => {
    const a = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
    const b = stage(ROOF, [key(0, 2, 0.033, 0.1), key(2000, 1.9, 0.02, 0.1)]);
    expect(edgeRuns([scene('A', a, 0, 2000), scene('B', b, 2000, 4000)])).toEqual([[0, 1]]);
    const r = keepEdges({ scenes: [scene('A', a, 0, 2000), scene('B', b, 2000, 4000)], thingsOf: () => setThings(roof), ok });
    const ma = r.moved.get(0)!;
    const mb = r.moved.get(1)!;
    expect(ma.camera.keys[0]!.x).toBeCloseTo(mb.camera.keys[0]!.x, 9);
    expect(ma.camera.keys[0]!.zoom).toBeCloseTo(mb.camera.keys[0]!.zoom, 9);
  });

  it('two runs of one place either side of a plain cut, each moved, keep that cut plain (DANGER-4, KI-863)', () => {
    // A at zoom 2 (the helicopter 13% in) draws back 12%; B, 1.54 times wider across a plain cut, has the helicopter a
    // sliver at its right edge and would come 8% closer to put it out. Each move alone keeps the cut plain against the
    // other shot as it was; both together would make it a change of 1.25 times, a jump. B is held to A as moved.
    const a = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
    const b = stage(ROOF, [key(0, 1.3, -0.105, 0.1)]);
    const shots = [scene('A', a, 0, 3000), scene('B', b, 3000, 6000)];
    expect(edgeRuns(shots)).toEqual([[0], [1]]);
    // The moves let: the shot at `back` draws back, any other comes closer (neither aims aside).
    const only = (back: number) => (i: number, before: RenderStageParams, after: RenderStageParams) => {
      const [k0, k1] = [before.camera.keys[0]!, after.camera.keys[0]!];
      if (k1.x !== k0.x || k1.y !== k0.y) return null;
      return (i === back ? k1.zoom < k0.zoom : k1.zoom > k0.zoom) ? after : null;
    };
    // B alone comes 8% closer.
    const alone = keepEdges({ scenes: [shots[1]!], thingsOf: () => setThings(roof), ok: only(-1) });
    expect(alone.moved.get(0)!.camera.keys[0]!.zoom).toBeCloseTo(1.404, 9);
    const r = keepEdges({ scenes: shots, thingsOf: () => setThings(roof), ok: only(0) });
    const ma = r.moved.get(0)!;
    expect(ma.camera.keys[0]!.zoom).toBeCloseTo(1.76, 9);
    const mb = r.moved.get(1) ?? b;
    expect(plainChange(cameraAt(ma.camera.keys, 2999), cameraAt(mb.camera.keys, 0))).toBe(true);
    expect(r.moved.has(1)).toBe(false);
  });

  it('a dip between two shots of one place does not join them (KI-765)', () => {
    const a = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
    expect(edgeRuns([scene('A', a, 0, 2000), scene('B', a, 2000, 4000, 'dip')])).toEqual([[0], [1]]);
  });

  it('where every move is refused (someone cut off, the corner or the captions filled), the shot stays as it was, with a note', () => {
    const p = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
    const r = keepEdges({ scenes: [scene('SH124', p, 0, 3000)], thingsOf: () => setThings(roof), ok: () => null });
    expect(r.moved.size).toBe(0);
    expect(r.notes.get(0)!.join(' ')).toMatch(/barely in the frame at its edge: the set's helicopter \(13% in\): no small move of the camera brings it in or out.*KI-748/);
    expect(r.after).toBe(r.before);
  });

  it('a move never makes another thing barely in', () => {
    // A crate at rest just inside the left edge: aiming right would cut it to a sliver; the move found keeps it whole or out.
    const crate = prop('the-crate', [{ atMs: 0, x: 0.3, y: 0.7 }], 0.12);
    const p = stage(ROOF, [key(0, 2, 0.033, 0.1)], { props: [crate] });
    const r = keepEdges({ scenes: [scene('SH124', p, 0, 3000)], thingsOf: () => setThings(roof), ok });
    const moved = r.moved.get(0) ?? p;
    expect(sliversOf(edgeTrack(moved, 3000, setThings(roof))).filter((s) => s.label === 'the crate')).toEqual([]);
  });

  it('nothing barely in: nothing moves, no note', () => {
    const p = stage(ROOF, [key(0, 1)]);
    const r = keepEdges({ scenes: [scene('SH001', p, 0, 3000)], thingsOf: () => setThings(roof), ok });
    expect(r.moved.size).toBe(0);
    expect(r.notes.size).toBe(0);
  });

  it('a straight cut to the same place that changed the framing plainly still does', () => {
    const wide = stage(COURT, [key(0, 1)]);
    const close = stage(ROOF, [key(0, 2, 0.033, 0.1)]);
    // Different places either side: each its own run, the wide one untouched.
    const r = keepEdges({ scenes: [scene('W', wide, 0, 2000), scene('C', close, 2000, 5000)], thingsOf: (p) => (p.set.background === ROOF ? setThings(roof) : []), ok });
    expect(r.moved.has(0)).toBe(false);
    expect(r.moved.has(1)).toBe(true);
  });
});

describe('shiftKeys (moved here from lines.ts)', () => {
  it('moves every key alike and refuses past the set or the render\'s zoom', () => {
    expect(shiftKeys([key(0, 2, 0.1)], { dx: 0.01, dy: 0, zf: 1 })![0]!.x).toBeCloseTo(0.11, 9);
    expect(shiftKeys([key(0, 2, 0.245)], { dx: 0.01, dy: 0, zf: 1 })).toBeNull();
  });
});
