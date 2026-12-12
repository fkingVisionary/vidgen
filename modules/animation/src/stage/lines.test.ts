import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { presenterMascotFilesIn, RenderStageParams, type RenderNarrator, type RenderSpec, type StageCameraKey, type StageProp } from '@docengine/core';
import { cameraAt } from '@docengine/render';
import { beforeAll, describe, expect, it } from 'vitest';
import { figureClock, figureMask, figureState, narratorFigure, poseDrawings, type NarratorFigure } from './figure.ts';
import { plainChange } from './framing.ts';
import { keepLinesOff, LINE_MOVES, shiftKeys, type LinesMemo } from './lines.ts';
import { LINES, outlineOf, type SetPicture } from './tangents.ts';

/**
 * KI-743: the set's lines kept off the narrator in staging. Story 1's reviewers marked more than 40 shots of the
 * hand-made cut where a line of the set ran into his antennae or along his head; the cut moved each run of shots' camera
 * a few per cent and let him stand a little lower or further right. Production now does the same, scored frame by frame
 * from his own drawing, never at the cost of a person or a thing at the frame's edge.
 */

const MASCOT = fileURLToPath(new URL('../../../../brand/say-what/mascot/', import.meta.url));
const SW = LINES.screen.width;
const SH = LINES.screen.height;
const FW = LINES.world.width;
const FH = LINES.world.height;
const SET = 'cast/sets/hangar.png';
const CRATE = 'cast/props/crate.png';
/** Say What?'s caption block (KI-739). */
const BAND = { x0: 0.25, x1: 0.75, y0: 0.7135, y1: 0.9253 };
const ZOOM = 1.2;

const key = (o: Partial<StageCameraKey> = {}): StageCameraKey => ({ atMs: 0, zoom: ZOOM, x: 0, y: 0, ease: 'smooth', ...o });
const stage = (o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: SET, colour: '#ffffff' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [key()] }, effects: [], ...o });
const scene = (id: string, startMs: number, endMs: number, params = stage()) => ({ id, shotKey: null, startMs, endMs, template: 'stage' as const, params, transitionIn: 'cut' as const, transitionOut: 'cut' as const });
const NARRATOR: RenderNarrator = {
  files: presenterMascotFilesIn('mascot'),
  height: 0.42,
  windows: [{ fromMs: 0, toMs: 6000, enter: 'cut', exit: 'cut', halo: false }],
  track: [{ fromMs: 0, expression: 'default', pose: 'front' }],
  mouth: { levels: '' },
};
const specOf = (scenes: ReturnType<typeof scene>[]): RenderSpec =>
  ({ version: 2, fps: 30, width: 1920, height: 1080, durationMs: scenes[scenes.length - 1]!.endMs, transitionMs: 0, scenes, narrator: NARRATOR }) as unknown as RenderSpec;

/** A crate standing with its box's centre at (x, y) of the set. */
const crate = (id: string, x: number, y: number): StageProp => ({ id, sprite: CRATE, height: 0.1, keys: [{ atMs: 0, x, y, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' });
const aspect = (p: string) => (p === CRATE ? 1 : null);

let fig: NarratorFigure;
/** The set mid grey with a dark line across it through his antennae (the camera at ZOOM, aimed at the set's centre). */
let lined: SetPicture;
const plain: SetPicture = { grey: new Uint8Array(FW * FH).fill(128) };

beforeAll(async () => {
  const files = presenterMascotFilesIn(MASCOT);
  fig = await narratorFigure(poseDrawings((k) => readFileSync(k === 'master' ? files.master : files.poses[k], 'utf8')), { height: NARRATOR.height });
  const o = outlineOf(figureMask(fig, figureState(figureClock(specOf([scene('s1', 0, 6000)]))!, 30)!)!)!;
  // The screen's row through his antenna balls, on the set's picture through the camera.
  const wy = Math.round(FH * ((o.top + 4 + 0.5) / SH - 0.5) / ZOOM + FH / 2);
  const grey = new Uint8Array(FW * FH).fill(128);
  for (let y = wy - 4; y < wy + 4; y++) grey.fill(20, y * FW, (y + 1) * FW);
  lined = { grey };
}, 60_000);

describe('a cut between two framings of one place', () => {
  it('is a plain change at 1.3 times wider or tighter, or aimed a quarter of the frame elsewhere', () => {
    const at = (zoom: number, x = 0, y = 0) => ({ zoom, x, y });
    expect(plainChange(at(1), at(1.3))).toBe(true);
    expect(plainChange(at(1.3), at(1))).toBe(true);
    expect(plainChange(at(1), at(1.1))).toBe(false);
    expect(plainChange(at(1), at(1, 0.25))).toBe(true);
    expect(plainChange(at(1.25, 0, 0.1), at(1.25, 0, -0.1))).toBe(true);
    expect(plainChange(at(1, 0.2), at(1, 0))).toBe(false);
  });
});

describe("a shot's camera moved", () => {
  it("moves every key alike, and never past the render's zoom or the set's edges", () => {
    const moved = shiftKeys([key({ x: 0.07 }), key({ atMs: 2000, zoom: 1.5 })], { dx: 0.006, dy: -0.006, zf: 1.05 })!;
    expect(moved).toHaveLength(2);
    expect(moved[0]!.zoom).toBeCloseTo(1.26, 9);
    expect(moved[0]!.x).toBeCloseTo(0.076, 9);
    expect(moved[0]!.y).toBeCloseTo(-0.006, 9);
    expect(moved[1]!.zoom).toBeCloseTo(1.575, 9);
    expect(moved[1]!.atMs).toBe(2000);
    expect(moved[1]!.ease).toBe('smooth');
    // Not closer: the zoom is the key's own.
    expect(shiftKeys([key()], { dx: 0.006, dy: 0, zf: 1 })![0]!.zoom).toBe(ZOOM);
    expect(shiftKeys([key({ zoom: 1.9 })], { dx: 0, dy: 0, zf: 1.1 })).toBeNull();
    // At 1.2 the camera may aim 0.083 of the set off its centre.
    expect(shiftKeys([key({ x: 0.08 })], { dx: 0.006, dy: 0, zf: 1 })).toBeNull();
    expect(shiftKeys([key({ y: -0.08 })], { dx: 0, dy: -0.006, zf: 1 })).toBeNull();
  });
});

describe("the set's lines kept off him (KI-743)", () => {
  it('a line through his antennae: the camera aims a little elsewhere, and the score falls', () => {
    const out = keepLinesOff(specOf([scene('s1', 0, 6000)]), { figure: fig, sets: new Map([[SET, lined]]) }, { band: BAND });
    // Each tenth frame of 6 s.
    expect(out.scored).toBe(18);
    expect(out.before).toBeGreaterThan(10);
    expect(out.after).toBeLessThan(out.before / 2);
    const keys = out.cameras.get('s1')!;
    expect(keys).toHaveLength(1);
    const k = keys[0]!;
    // A small move: within the cap of the frame, at most 1.1 times closer.
    expect(Math.max(Math.abs(k.x), Math.abs(k.y)) * k.zoom).toBeLessThanOrEqual(LINE_MOVES.nudge.cap + 1e-9);
    expect(k.zoom / ZOOM).toBeLessThanOrEqual(1.1 + 1e-9);
    expect(k.x !== 0 || k.y !== 0 || k.zoom !== ZOOM).toBe(true);
    expect(out.notes.get('s1')!.join(' ')).toMatch(/the camera .*KI-743/);
  });

  it('a plain set, or none read: nothing moves', () => {
    const spec = specOf([scene('s1', 0, 6000)]);
    const out = keepLinesOff(spec, { figure: fig, sets: new Map([[SET, plain]]) }, { band: BAND });
    expect(out.scored).toBe(18);
    expect(out.before).toBe(0);
    expect(out.cameras.size).toBe(0);
    expect(out.places).toEqual([]);
    expect(out.notes.size).toBe(0);
    const none = keepLinesOff(spec, { figure: fig, sets: new Map() }, { band: BAND });
    expect(none.scored).toBe(0);
    expect(none.cameras.size).toBe(0);
  });

  it('a shot that stages a flight keeps its camera (KI-802): no move of it for a line of the set; what hangs on from the shot before is no bar', () => {
    const hover = (id: string): StageProp => ({ id, sprite: 'cast/props/helicopter.png', height: 0.3, keys: [{ atMs: 0, x: 0.6, y: 0.25, scale: 0.5 }], arc: 0, zIndex: 9, placement: 'flies', landing: 'none', flight: { bob: 0.03 } });
    const sets = new Map([[SET, lined]]);
    const of = (prop: StageProp) => keepLinesOff(specOf([scene('s1', 0, 6000, stage({ props: [prop] }))]), { figure: fig, sets }, { band: BAND, aspect });
    // The line through his antennae is there as in the first test, and the camera is left alone.
    const flown = of(hover('p1'));
    expect(flown.before).toBeGreaterThan(10);
    expect(flown.cameras.size).toBe(0);
    // Carried on from the shot before, it is framed as the shot frames its own staging: the camera moves as in any shot.
    const carried = of(hover('kept1'));
    expect(carried.cameras.get('s1')).toHaveLength(1);
    expect(carried.after).toBeLessThan(carried.before / 2);
  });

  it('things held at every edge of the frame: no move of the camera may crowd them, so he stands a little elsewhere', () => {
    // At 1.2 a crate 0.09 of the set from an edge stands 0.008 of the frame from it, inside the frame's 3% room.
    const edges = [crate('left', 0.118, 0.3), crate('right', 0.882, 0.3), crate('top', 0.6, 0.14), crate('bottom', 0.85, 0.85)];
    const out = keepLinesOff(specOf([scene('s1', 0, 6000, stage({ props: edges }))]), { figure: fig, sets: new Map([[SET, lined]]) }, { band: BAND, aspect });
    expect(out.before).toBeGreaterThan(10);
    expect(out.cameras.size).toBe(0);
    expect(out.places).toHaveLength(1);
    const p = out.places[0]!;
    expect(p.fromMs).toBe(0);
    expect(p.x !== 0 || p.y !== 0).toBe(true);
    expect(LINE_MOVES.place.xs).toContain(p.x);
    expect(LINE_MOVES.place.ys).toContain(p.y);
    expect(out.notes.get('s1')!.join(' ')).toMatch(/the narrator stands .* in his corner, where the set's lines touch him least/);
  });

  it('shots of one place joined by a cut that keeps the framing move as one, so the cut stays as it was', () => {
    const out = keepLinesOff(specOf([scene('s1', 0, 3000), scene('s2', 3000, 6000)]), { figure: fig, sets: new Map([[SET, lined]]) }, { band: BAND });
    const a = out.cameras.get('s1')!;
    const b = out.cameras.get('s2')!;
    expect(a).toBeDefined();
    expect(b).toEqual(a);
    expect(plainChange(cameraAt(a, 2999), cameraAt(b, 0))).toBe(false);
    expect(out.notes.get('s1')!.join(' ')).toMatch(/through this shot and the next 1 of the place/);
  });

  it("a later build takes what a run came to while its shots are what they were; a shot changed is worked again", () => {
    const memo: LinesMemo = new Map();
    const spec = specOf([scene('s1', 0, 6000)]);
    const input = { figure: fig, sets: new Map([[SET, lined]]), memo };
    const first = keepLinesOff(spec, input, { band: BAND });
    expect(memo.size).toBe(1);
    expect(keepLinesOff(spec, input, { band: BAND })).toEqual(first);
    expect(memo.size).toBe(1);
    expect(keepLinesOff(spec, { figure: fig, sets: new Map([[SET, lined]]) }, { band: BAND })).toEqual(first);
    keepLinesOff(specOf([scene('s1', 0, 6000, stage({ camera: { keys: [key({ y: 0.01 })] } }))]), input, { band: BAND });
    expect(memo.size).toBe(2);
    // A set's picture read again (a set drawn again) is another run's work too.
    keepLinesOff(spec, { ...input, sets: new Map([[SET, { grey: lined.grey.slice() }]]) }, { band: BAND });
    expect(memo.size).toBe(3);
  });
});
