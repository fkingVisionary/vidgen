import { RenderStageParams, narratorZone, stageIssues, type StageActor, type StagePop, type StageProp, type StagePropKey, type StageShape } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { ARRIVE_MS } from './places.ts';
import { continuityCheck, continuityFlags, type ContinuityScene } from './continuity.ts';
import { thoughtBubbles, type PlannedScene } from './plan.ts';
import { overHead } from './rules.ts';
import type { SetSurfaces } from './surfaces.ts';
import { THOUGHT_MIN_MS, overHeadAt, thinkersOf, thoughtFaultAt, thoughtsFollow } from './thoughts.ts';

/**
 * KI-806: a thought bubble stays with its thinker. The plan trails a bubble's tail to just over its thinker's head; the
 * scene builder then moved people (where they stood before, spacing, the narrator's corner, walking on and off) and
 * left the bubble where it was: trailing to someone else or to no one, up before its thinker came on and after they
 * had gone.
 */

const OFFICE = 'cast/sets/set-office.png';
const BULB = 'cast/props/bulb.png';
const MS = 4000;

const key = (atMs: number, x: number, y: number): StagePropKey => ({ atMs, x, y, rotation: 0 });
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
/** A bubble over its thinker: its tail just over their head, as the plan trails it. */
const bubble = (over: StageActor | null, o: Partial<StageShape> = {}): StageShape => ({ id: 's1', kind: 'bubble', x: 0.45, y: 0.25, w: 0.2, h: 0.2, atMs: 0, rotationKeys: [], zIndex: 5, ...(over ? { tail: overHead(over) } : {}), ...o });
const picture = (sh: StageShape, atMs = sh.atMs): StageProp => ({ id: 'p1', sprite: BULB, height: 0.12, keys: [key(atMs, sh.x, sh.y)], arc: 0, zIndex: 30, placement: 'rests', attachTo: sh.id });
const pop = (x: number, y: number, o: Partial<StagePop> = {}): StagePop => ({ atMs: 0, x, y, text: 'Hmm', size: 60, colour: '#111111', rotation: 0, ...o });
const scene = (actors: StageActor[], o: { shapes?: StageShape[]; props?: StageProp[]; pops?: StagePop[]; zoom?: number } = {}) =>
  RenderStageParams.parse({ set: { background: OFFICE, colour: '#ffffff' }, actors, props: o.props ?? [], pops: o.pops ?? [], shapes: o.shapes ?? [], camera: { keys: [{ atMs: 0, zoom: o.zoom ?? 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const follow = (p: RenderStageParams, o: { avoid?: Parameters<typeof thoughtsFollow>[1]['avoid'] } = {}) => thoughtsFollow(p, { thinkers: new Map([['s1', 'ann']]), sceneMs: MS, ...o });
const narr = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };
const CORNER = narratorZone(narr, 16 / 9).reserved;
const meets = (sh: StageShape, b: { x0: number; x1: number; y0: number; y1: number }) => sh.x - sh.w / 2 < b.x1 && sh.x + sh.w / 2 > b.x0 && sh.y - sh.h / 2 < b.y1 && sh.y + sh.h / 2 > b.y0;

describe("a thought bubble's thinker (thinkersOf)", () => {
  it('is the person whose head its tail ends at, the nearest within reach; none out of reach; only a bubble with a tail has one', () => {
    const ann = actor('ann', 0.3);
    const bob = actor('bob', 0.36);
    expect(thinkersOf({ shapes: [bubble(ann)], actors: [bob, ann] })).toEqual(new Map([['s1', 'ann']]));
    expect(thinkersOf({ shapes: [bubble(ann)], actors: [actor('bob', 0.5)] })).toEqual(new Map());
    expect(thinkersOf({ shapes: [bubble(null), { ...bubble(ann, { id: 's2' }), kind: 'ellipse' }], actors: [ann] })).toEqual(new Map());
  });
});

describe('a thought bubble stays with its thinker (thoughtsFollow)', () => {
  it('moves as far as its thinker did, its picture and the pop in it with it, its tail on their head', () => {
    const sh = bubble(actor('ann', 0.3));
    const r = follow(scene([actor('ann', 0.5)], { shapes: [sh], props: [picture(sh)], pops: [pop(0.45, 0.25), pop(0.8, 0.6)] }));
    expect(r.changed).toBe(true);
    expect(r.params.shapes[0]).toMatchObject({ x: 0.65, y: 0.25, atMs: 0, tail: { x: 0.5, y: 0.44 } });
    expect(r.params.shapes[0]!.untilMs).toBeUndefined();
    expect(r.params.props[0]!.keys).toEqual([key(0, 0.65, 0.25)]);
    // The pop in it goes with it; one elsewhere stays.
    expect(r.params.pops.map((x) => [x.x, x.y])).toEqual([[0.65, 0.25], [0.8, 0.6]]);
    expect(r.notes).toEqual(['thought bubble "s1" moved 0.2 across, 0 down with its thinker "ann"; its tail on "ann"\'s head (KI-806)']);
  });

  it('trails to the head as drawn: a seated pose lower, the highest of the poses while it shows', () => {
    const seated = actor('ann', 0.3, { poses: [{ atMs: 0, sprite: 'cast/characters/ann/sit.png', scale: 0.7 }] });
    const r = follow(scene([seated], { shapes: [bubble(actor('ann', 0.3))] }));
    expect(r.params.shapes[0]).toMatchObject({ x: 0.45, y: 0.25, tail: { x: 0.3, y: 0.593 } });
    expect(r.notes).toEqual(['thought bubble "s1" its tail on "ann"\'s head (KI-806)']);
    // Seated, then standing while it shows: over the standing head, which the tail would otherwise run into.
    const stands = actor('ann', 0.3, { poses: [{ atMs: 0, sprite: 'cast/characters/ann/sit.png', scale: 0.7 }, { atMs: 2000, sprite: 'cast/characters/ann/base.png' }] });
    const p = scene([stands], { shapes: [bubble(actor('ann', 0.3))] });
    expect(follow(p)).toEqual({ params: p, notes: [], changed: false });
    // Up only while seated: over the seated head.
    expect(follow(scene([stands], { shapes: [bubble(actor('ann', 0.3), { untilMs: 1500 })] })).params.shapes[0]!.tail).toEqual({ x: 0.3, y: 0.593 });
    expect(overHeadAt(stands, 2500)).toEqual({ x: 0.3, y: 0.44 });
  });

  it('stays inside the picture, as near its thinker as it can be', () => {
    const sh = bubble(actor('ann', 0.7), { x: 0.85 });
    const r = follow(scene([actor('ann', 0.92)], { shapes: [sh] }));
    expect(r.params.shapes[0]).toMatchObject({ x: 0.9, y: 0.25, tail: { x: 0.92, y: 0.44 } });
    expect(r.notes[0]).toMatch(/moved 0\.05 across, 0 down \(its thinker "ann" moved 0\.22 across, 0 down\): as near them as the camera's view and what it keeps clear allow/);
  });

  it("is kept clear of the narrator's corner on screen, as near its thinker as that allows, its tail still on them", () => {
    // A short thinker, their bubble low over them.
    const short = (x: number) => actor('ann', x, { height: 0.3 });
    const sh = bubble(short(0.3), { x: 0.45, y: 0.5 });
    const p = scene([short(0.1)], { shapes: [sh] });
    const r = follow(p, { avoid: [CORNER, null] });
    const now = r.params.shapes[0]!;
    expect(meets(sh, CORNER)).toBe(false);
    expect(now).toMatchObject({ x: 0.35, y: 0.5, tail: { x: 0.1, y: 0.644 } });
    expect(meets(now, CORNER)).toBe(false);
    expect(r.notes).toEqual(['thought bubble "s1" moved -0.1 across, 0 down (its thinker "ann" moved -0.2 across, 0 down): as near them as the camera\'s view and what it keeps clear allow; its tail on "ann"\'s head (KI-806)']);
    // Without the corner to keep clear it goes all the way, into it.
    const all = follow(p).params.shapes[0]!;
    expect(all).toMatchObject({ x: 0.25, y: 0.5 });
    expect(meets(all, CORNER)).toBe(true);
  });

  it('never comes down over its own tail: it stops short of where its trail would be inside it', () => {
    // Beside the head and as low as it: taken all the way to the frame's edge, it would sit on its thinker's head.
    const sh = bubble(actor('ann', 0.5), { x: 0.35, y: 0.5 });
    const now = follow(scene([actor('ann', 0.15)], { shapes: [sh] })).params.shapes[0]!;
    expect(now).toMatchObject({ x: 0.262, y: 0.5, tail: { x: 0.15, y: 0.44 } });
    expect(Math.abs(now.tail!.x - now.x) > now.w / 2 || Math.abs(now.tail!.y - now.y) > now.h / 2).toBe(true);
  });

  it("is brought into the camera's view where the camera crops it, though its thinker did not move", () => {
    const ann = actor('ann', 0.7);
    const r = follow(scene([ann], { shapes: [bubble(ann, { x: 0.85 })], zoom: 1.25 }));
    expect(r.params.shapes[0]).toMatchObject({ x: 0.8, y: 0.25, tail: { x: 0.7, y: 0.44 } });
    expect(r.notes).toEqual(['thought bubble "s1" moved -0.05 across, 0 down: into the camera\'s view, clear of what it keeps clear (KI-806)']);
  });

  it('opens once its thinker has walked on, what it holds once it has opened', () => {
    const sh = bubble(actor('ann', 0.3));
    const late = actor('ann', 0.3, { enter: { atMs: 800, from: 'left' } });
    const r = follow(scene([late], { shapes: [sh], props: [picture(sh)], pops: [pop(0.45, 0.25, { untilMs: 300 })] }));
    // On once their walk on is over (ARRIVE_MS: 700 ms, at a walking pace, KI-862).
    const on = 800 + ARRIVE_MS;
    expect(on).toBe(1500);
    expect(r.params.shapes[0]).toMatchObject({ atMs: on, x: 0.45, y: 0.25 });
    expect(r.params.props[0]!.keys).toEqual([key(on + 400, 0.45, 0.25)]);
    expect(r.params.pops[0]).toMatchObject({ atMs: on + 400, untilMs: on + 700 });
    expect(r.notes).toEqual([`thought bubble "s1" opens at ${on} ms, once its thinker "ann" is on (was 0 ms) (KI-806)`]);
    // Popping in where they stand, at once.
    expect(follow(scene([actor('ann', 0.3, { enter: { atMs: 800, from: 'none' } })], { shapes: [sh] })).params.shapes[0]!.atMs).toBe(800);
  });

  it('ends as its thinker sets off, the pops in it with it', () => {
    const sh = bubble(actor('ann', 0.3));
    const leaves = actor('ann', 0.3, { exit: { atMs: 3000, to: 'right' } });
    const r = follow(scene([leaves], { shapes: [sh], pops: [pop(0.45, 0.25, { atMs: 500 }), pop(0.45, 0.25, { atMs: 3200 })] }));
    expect(r.params.shapes[0]).toMatchObject({ atMs: 0, untilMs: 3000 });
    expect(r.params.pops.map((x) => [x.atMs, x.untilMs])).toEqual([[500, 3000], [3200, undefined]]);
    expect(r.notes).toEqual(['thought bubble "s1" ends at 3000 ms, as its thinker "ann" sets off (was the scene\'s end) (KI-806)']);
    // An earlier end of its own is kept.
    expect(follow(scene([leaves], { shapes: [bubble(actor('ann', 0.3), { untilMs: 2500 })] })).changed).toBe(false);
  });

  it(`keeps its times where its thinker would be on for less than ${THOUGHT_MIN_MS} ms of it, and says so`, () => {
    // On for 200 ms of it: walking on at 3300 ms, on at 3800 ms, the scene over at 4000 ms.
    const r = follow(scene([actor('ann', 0.3, { enter: { atMs: 3300, from: 'left' } })], { shapes: [bubble(actor('ann', 0.3))] }));
    expect(r.params.shapes[0]).toMatchObject({ atMs: 0 });
    expect(r.notes).toEqual([`thought bubble "s1" its times kept: its thinker "ann" is on stage for less than ${THOUGHT_MIN_MS} ms of it (KI-806)`]);
  });

  it('changes nothing where its thinker is under it and it is in view', () => {
    const ann = actor('ann', 0.3);
    const p = scene([ann, actor('bob', 0.7)], { shapes: [bubble(ann)] });
    expect(follow(p)).toEqual({ params: p, notes: [], changed: false });
    expect(thoughtsFollow(p, { thinkers: new Map(), sceneMs: MS }).params).toBe(p);
  });
});

describe('the continuity check sees a bubble trailing to no one (THOUGHT)', () => {
  const shot = (p: RenderStageParams, id = 'SH001'): ContinuityScene => ({ id, template: 'stage', startMs: 0, endMs: MS, params: p });
  const thoughts = (p: RenderStageParams) => continuityFlags([shot(p)]).filter((f) => f.kind === 'THOUGHT');

  it('flags a tail off every head on stage, and a bubble up with no one on stage; not one on its thinker', () => {
    const ann = actor('ann', 0.3);
    expect(thoughts(scene([ann], { shapes: [bubble(ann)] }))).toEqual([]);
    const off = thoughts(scene([ann], { shapes: [bubble(ann, { tail: { x: 0.9, y: 0.1 } })] }));
    expect(off.map((f) => f.detail)).toEqual(['THOUGHT SH001 bubble s1: its tail trails to no one: 0.6 across from the nearest head on stage ("ann"), for 4000 ms from 0 ms']);
    const gone = thoughts(scene([actor('ann', 0.3, { exit: { atMs: 1000, to: 'right' } })], { shapes: [bubble(ann)] }));
    expect(gone.map((f) => f.detail)).toEqual(['THOUGHT SH001 bubble s1: no one on stage to think it, for 3000 ms from 1000 ms']);
    // Far over a head, or down into one.
    expect(thoughts(scene([ann], { shapes: [bubble(ann, { tail: { x: 0.3, y: 0.1 } })] })).map((f) => f.detail)).toEqual(['THOUGHT SH001 bubble s1: its tail trails to no one: 0.34 above the nearest head on stage ("ann"), for 4000 ms from 0 ms']);
    expect(thoughts(scene([ann], { shapes: [bubble(ann, { tail: { x: 0.3, y: 0.6 } })] })).map((f) => f.detail)).toEqual(['THOUGHT SH001 bubble s1: its tail trails to no one: 0.16 down into the nearest head on stage ("ann"), for 4000 ms from 0 ms']);
    // Ended as its thinker sets off: the one frame of both is not seen.
    expect(thoughts(scene([actor('ann', 0.3, { exit: { atMs: 2000, to: 'right' } })], { shapes: [bubble(ann, { untilMs: 2000 })] }))).toEqual([]);
    // Seated under it while it shows: still theirs.
    const seated = actor('ann', 0.3, { poses: [{ atMs: 0, sprite: 'cast/characters/ann/base.png' }, { atMs: 2000, sprite: 'cast/characters/ann/sit.png', scale: 0.7 }] });
    expect(thoughts(scene([seated], { shapes: [bubble(ann)] }))).toEqual([]);
    expect(thoughtFaultAt(scene([ann]), bubble(ann, { atMs: 1000 }), 500)).toBeNull();
  });

  it('is named in the check', () => {
    expect(continuityCheck([]).detail).toMatch(/no thought bubble trails to no one/);
    const off = thoughts(scene([actor('ann', 0.3)], { shapes: [bubble(actor('ann', 0.3), { tail: { x: 0.9, y: 0.1 } })] }));
    expect(continuityCheck(off).detail).toMatch(/^1 fault\(s\) at cuts within one place and within shots \(1 THOUGHT\)/);
  });
});

describe('through the scene builder (KI-806)', () => {
  const read = (floorY: number, person: number): SetSurfaces => ({ floorY, surfaces: [], keepClear: [], stand: { y: floorY, x0: 0.05, x1: 0.95, person }, floors: [], solids: [] });
  const build = (scenes: RenderStageParams[], o: Partial<Parameters<typeof buildScenes>[0]> = {}) =>
    buildScenes({
      planned: scenes.map((p, i): PlannedScene => ({ id: `SH00${i + 1}`, shotKey: `SH00${i + 1}`, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] })),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map([[OFFICE, read(0.95, 0.55)]]),
      maxHold: 60_000,
      motion: 'calm',
      grounded: true,
      places: { rooms: new Map([[OFFICE, true]]), vehicles: new Map() },
      ...o,
    });
  type Built = ReturnType<typeof build>;
  const valid = (b: Built) =>
    b.final.flatMap((s, i) => {
      const parsed = RenderStageParams.safeParse(s.params);
      return !parsed.success ? [`#${i} does not parse`] : stageIssues(parsed.data, s.endMs - s.startMs).map((issue) => `#${i} ${JSON.stringify(issue)}`);
    });
  const thoughtFlags = (b: Built) => continuityFlags(b.final.map((s): ContinuityScene => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }))).filter((f) => f.kind === 'THOUGHT');
  /** A thought as the plan leaves it: the bubble's tail on the head of the person nearest it. */
  const thinking = (actors: StageActor[], sh: Partial<StageShape> = {}) => scene(actors, { shapes: thoughtBubbles([bubble(null, sh)], actors, []) });

  it("a thinker moved clear of the narrator's corner takes their bubble with them", () => {
    const b = build([thinking([actor('ann', 0.1)], { x: 0.3 })], { narrator: { ...narr, aspect: 16 / 9 } });
    expect(valid(b)).toEqual([]);
    const p = b.final[0]!.params as RenderStageParams;
    const ann = p.actors.find((a) => a.id === 'ann')!;
    const sh = p.shapes[0]!;
    expect(ann.x).toBeGreaterThan(0.2);
    expect(sh.x - 0.3).toBeCloseTo(ann.x - 0.1, 2);
    expect(sh.tail!.x).toBeCloseTo(overHeadAt(ann, sh.atMs).x, 2);
    expect(sh.tail!.y).toBeCloseTo(overHeadAt(ann, sh.atMs).y, 2);
    expect(b.reports[0]!.notes.join(' | ')).toMatch(/thought bubble "s1" moved .* with its thinker "ann".*\(KI-806\)/);
    expect(thoughtFlags(b)).toEqual([]);
  });

  it("a bubble staged over the narrator's corner is moved clear of it, its tail still on its thinker", () => {
    const b = build([thinking([actor('ann', 0.35)], { x: 0.2, y: 0.5, w: 0.2, h: 0.15 })], { narrator: { ...narr, aspect: 16 / 9 } });
    expect(valid(b)).toEqual([]);
    const p = b.final[0]!.params as RenderStageParams;
    const ann = p.actors.find((a) => a.id === 'ann')!;
    const sh = p.shapes[0]!;
    expect(meets(sh, CORNER)).toBe(false);
    expect(sh.tail!.x).toBeCloseTo(overHeadAt(ann, sh.atMs).x, 2);
    expect(sh.tail!.y).toBeCloseTo(overHeadAt(ann, sh.atMs).y, 2);
    expect(b.reports[0]!.notes.join(' | ')).toMatch(/thought bubble "s1" moved .*clear of what it keeps clear.*\(KI-806\)/);
    expect(thoughtFlags(b)).toEqual([]);
  });

  it('a thinker walking on is thought of once they are on, not before', () => {
    const b = build([thinking([actor('ann', 0.5, { enter: { atMs: 800, from: 'left' } })], { x: 0.65 })]);
    expect(valid(b)).toEqual([]);
    const p = b.final[0]!.params as RenderStageParams;
    const ann = p.actors.find((a) => a.id === 'ann')!;
    expect(p.shapes[0]!.atMs).toBeGreaterThanOrEqual(ann.enter.atMs + (ann.enter.from === 'none' || ann.enter.from === 'here' ? 0 : 500));
    expect(thoughtFlags(b)).toEqual([]);
  });

  it('a scene with no bubble is as it was', () => {
    const p = scene([actor('ann', 0.5)]);
    const b = build([p]);
    expect(b.reports[0]!.notes.join(' | ')).not.toMatch(/KI-806/);
  });
});
