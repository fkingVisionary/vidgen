import { RENDER_LIMITS, RenderStageParams, stageIssues, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import { PERSON_HEIGHT, type PlannedScene } from './plan.ts';
import { FLOOR_Y } from './rules.ts';
import { SET_SCALE_STILL, STAGED_ADULT, propScaleOf, setScaleOf, stagedAdult, toSetScale } from './set-scale.ts';
import { spaceActors } from './spacing.ts';
import { MAX_TABLE_RISE, groundedSurfaces, tableRiseOf } from './staging.ts';
import { FLOORS_LINE, KEEP_CLEAR_LINE, SOLIDS_LINE, STAND_LINE, SurfacesOutput, cleanSurfaces, storedSurfaces, surfacesClearSystemPrompt, surfacesSystemPrompt, type SetSurfaces, type Stand } from './surfaces.ts';

/**
 * KI-694: people at the set's own scale. Story 1's fourth render stood its people 0.55 of the frame tall on every set:
 * in a hangar whose painted helicopters are about a third of the frame, on a roof seen from high above and in a depot
 * drawn cut open, where a person is drawn about a seventh of the frame tall. The hand-made cut drew them at each set's
 * scale with the camera in (0.13–0.17 of the frame at zoom 1.6–2).
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar-as-a.png';
const DEPOT = 'cast/sets/set-depot-cutaway-counting-centre-in-the.png';
/** The hangar as its picture has it: the floor's front edge at 0.76, a person 0.13 tall (its helicopters 0.22 to the rotor). */
const HANGAR_STAND: Stand = { y: 0.76, x0: 0.14, x1: 0.86, person: 0.13 };
/** The depot drawn cut open: its main floor between its walls. */
const DEPOT_STAND: Stand = { y: 0.6, x0: 0.3, x1: 0.69, person: 0.16 };
const MS = 4000;

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }],
  x,
  y: FLOOR_Y,
  height: 0.55,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const stage = (o: Partial<RenderStageParams> = {}): RenderStageParams =>
  RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const valid = (p: RenderStageParams) => RenderStageParams.safeParse(p).success && !stageIssues(p, MS).length;
/** Where a point of the set shows on screen under a camera key (0..1 of the picture). */
const onScreen = (p: RenderStageParams, x: number, y: number, k = 0) => {
  const c = p.camera.keys[k]!;
  return { x: 0.5 + (x - (0.5 + c.x)) * c.zoom, y: 0.5 + (y - (0.5 + c.y)) * c.zoom };
};

describe('the staging laid on the set at its own scale (KI-694)', () => {
  it("render 4's hangar crew: drawn as tall as the set draws a person, on its floor, the camera in as far as it goes", () => {
    const before = stage({ actors: [actor('crew-a', 0.6), actor('crew-b', 0.75)] });
    const { params, notes } = toSetScale(before, HANGAR_STAND);
    expect(valid(params)).toBe(true);
    expect(params.actors.map((a) => [a.height, a.y])).toEqual([
      [0.13, 0.76],
      [0.13, 0.76],
    ]);
    // Shrunk about their middle (0.675), which the floor's stretch has room for.
    const k = 0.13 / 0.55;
    expect(params.actors.map((a) => a.x)).toEqual([0.6, 0.75].map((x) => Math.round((0.675 + (x - 0.675) * k) * 1000) / 1000));
    // As much closer as they shrank, up to the zoom's limit: 1/k is 4.2, the limit 2.
    expect(params.camera.keys[0]!.zoom).toBe(RENDER_LIMITS.maxZoom);
    // On screen they are as the staging composed them, k × 2 as large about the picture's middle (0.26 of it tall).
    for (const [i, a] of params.actors.entries()) {
      const was = onScreen(before, before.actors[i]!.x, before.actors[i]!.y);
      const now = onScreen(params, a.x, a.y);
      expect(now.x - 0.5).toBeCloseTo((was.x - 0.5) * k * 2, 2);
      expect(now.y - 0.5).toBeCloseTo((was.y - 0.5) * k * 2, 2);
    }
    expect(notes).toEqual(["at the set's own scale (KI-694): a standing adult is drawn 0.13 of the frame tall here, the staging drew 0.55: the staging shrunk to 24% and stood on the set's floor (feet at 0.76), the camera 2 times closer"]);
  });

  it('where the zoom has room, the shot looks exactly as composed: the same picture, the set behind it at its scale', () => {
    // A set whose people are drawn 0.4 tall: 0.55 → 0.4 is 1.375 times closer, within the limit.
    const stand: Stand = { y: 0.9, x0: 0, x1: 1, person: 0.4 };
    const before = stage({ actors: [actor('a', 0.4), actor('b', 0.6)], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] } });
    const { params } = toSetScale(before, stand);
    expect(params.camera.keys[0]!.zoom).toBeCloseTo(1.375, 3);
    for (const [i, a] of params.actors.entries()) {
      const was = onScreen(before, before.actors[i]!.x, before.actors[i]!.y);
      const now = onScreen(params, a.x, a.y);
      expect(now.x).toBeCloseTo(was.x, 2);
      expect(now.y).toBeCloseTo(was.y, 2);
      expect(a.height * params.camera.keys[0]!.zoom).toBeCloseTo(0.55, 2);
    }
  });

  it("a moving camera keeps its moves, its zooms in proportion under the limit; its aim stays inside the set", () => {
    const before = stage({
      actors: [actor('a', 0.5)],
      camera: {
        keys: [
          { atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' },
          { atMs: 2000, zoom: 1.5, x: 0.1, y: 0.1, ease: 'smooth' },
        ],
      },
    });
    const { params } = toSetScale(before, HANGAR_STAND);
    const [a, b] = params.camera.keys;
    // 2 / 1.5: the closer key at the limit, the wider one as much closer.
    expect(b!.zoom).toBe(2);
    expect(a!.zoom).toBeCloseTo(4 / 3, 3);
    for (const c of params.camera.keys) {
      const room = 0.5 - 0.5 / c.zoom;
      expect(Math.abs(c.x)).toBeLessThanOrEqual(room + 1e-9);
      expect(Math.abs(c.y)).toBeLessThanOrEqual(room + 1e-9);
    }
    expect(valid(params)).toBe(true);
  });

  it('keeps the people on the stretch of floor they can stand on (a depot drawn cut open has walls either side)', () => {
    const before = stage({ set: { background: DEPOT, colour: '#ffffff' }, actors: [actor('a', 0.1), actor('b', 0.25)] });
    const { params } = toSetScale(before, DEPOT_STAND);
    const half = (0.16 * 0.55) / (16 / 9) / 2;
    for (const a of params.actors) {
      expect(a.x - half).toBeGreaterThanOrEqual(DEPOT_STAND.x0 - 1e-3);
      expect(a.x + half).toBeLessThanOrEqual(DEPOT_STAND.x1 + 1e-3);
    }
    // Their order and their spacing at the set's scale are the staging's.
    const [l, r] = params.actors;
    expect(r!.x - l!.x).toBeCloseTo(0.15 * (0.16 / 0.55), 2);
  });

  it('carries the objects, pops and shapes with the people; a piece of the set and a key off the frame stay put', () => {
    const before = stage({
      actors: [actor('a', 0.5)],
      props: [
        { id: 'box', sprite: 'cast/props/box.png', height: 0.12, keys: [{ atMs: 0, x: 0.6, y: 0.89 }], arc: 0, zIndex: 9, placement: 'rests' },
        { id: 'rock', sprite: 'cast/props/rock.png', height: 0.08, keys: [{ atMs: 0, x: -0.2, y: 0.3 }, { atMs: 900, x: 0.4, y: 0.91 }], arc: 120, zIndex: 31, placement: 'moves' },
        { id: 'counter', sprite: 'cast/cut/counter.png', height: 0.3, keys: [{ atMs: 0, x: 0.2, y: 0.8 }], arc: 0, zIndex: 40, piece: true },
      ],
      pops: [{ atMs: 0, x: 0.5, y: 0.3, text: '!', size: 120, colour: '#ff0000', rotation: 0 }],
      shapes: [{ id: 'bubble', kind: 'bubble', x: 0.7, y: 0.25, w: 0.3, h: 0.2, atMs: 0, rotationKeys: [], zIndex: 50, tail: { x: 0.55, y: 0.45 } }],
    });
    const { params } = toSetScale(before, HANGAR_STAND);
    const k = 0.13 / 0.55;
    const X = (x: number) => 0.5 + (x - 0.5) * k;
    const Y = (y: number) => 0.76 + (y - FLOOR_Y) * k;
    const [box, rock, counter] = params.props;
    expect(box!.height).toBeCloseTo(0.12 * k, 3);
    expect(box!.keys[0]).toMatchObject({ x: Math.round(X(0.6) * 1000) / 1000, y: Math.round(Y(0.89) * 1000) / 1000 });
    // Thrown in from off the left: it still comes from there, and lands where the staging's ground is now.
    expect(rock!.keys[0]!.x).toBe(-0.2);
    expect(rock!.keys[0]!.y).toBe(Math.round(Y(0.3) * 1000) / 1000);
    expect(rock!.keys[1]).toMatchObject({ x: Math.round(X(0.4) * 1000) / 1000, y: Math.round(Y(0.91) * 1000) / 1000 });
    expect(rock!.arc).toBe(Math.round(120 * k));
    expect(counter).toEqual(before.props[2]);
    expect(params.pops[0]).toMatchObject({ x: Math.round(X(0.5) * 1000) / 1000, y: Math.round(Y(0.3) * 1000) / 1000, size: Math.round(120 * k) });
    expect(params.shapes[0]).toMatchObject({ w: Math.round(0.3 * k * 1000) / 1000, h: Math.round(0.2 * k * 1000) / 1000, strokeWidth: Math.round(6 * k * 10) / 10, tail: { x: Math.round(X(0.55) * 1000) / 1000, y: Math.round(Y(0.45) * 1000) / 1000 } });
    expect(valid(params)).toBe(true);
    // A pop never shrinks below the smallest the stage draws.
    const tiny = toSetScale(stage({ actors: [actor('a', 0.5)], pops: [{ atMs: 0, x: 0.5, y: 0.3, text: '?', size: 20, colour: '#000000', rotation: 0 }] }), HANGAR_STAND);
    expect(tiny.params.pops[0]!.size).toBe(RENDER_LIMITS.stage.popSize.min);
  });

  it('a set drawn at the staging scale only stands its people on its floor line; never grows them', () => {
    const before = stage({ actors: [actor('a', 0.4), actor('b', 0.6)] });
    const office: Stand = { y: 0.88, x0: 0, x1: 1, person: 0.7 };
    const { params, notes } = toSetScale(before, office);
    expect(params.actors.map((a) => [a.x, a.y, a.height])).toEqual([
      [0.4, 0.88, 0.55],
      [0.6, 0.88, 0.55],
    ]);
    expect(params.camera.keys[0]!.zoom).toBe(1);
    expect(notes).toEqual(["at the set's own scale (KI-694): a standing adult is drawn 0.7 of the frame tall here, the staging drew 0.55: the people stood on the set's floor (feet at 0.88)"]);
  });

  it('leaves alone what already stands there, an insert card, an empty stage, and keeps the zoom of a shot nobody is in', () => {
    const there = stage({ actors: [actor('a', 0.5)] });
    expect(toSetScale(there, { y: FLOOR_Y, x0: 0, x1: 1, person: 0.55 }).params).toBe(there);
    expect(setScaleOf(there, { y: FLOOR_Y + SET_SCALE_STILL.move / 2, x0: 0, x1: 1, person: 0.6 })).toBeNull();
    const empty = stage();
    expect(toSetScale(empty, HANGAR_STAND).params).toBe(empty);
    const card = RenderStageParams.parse({ set: { colour: '#ffffff', pattern: 'sunburst' }, actors: [], props: [{ id: 'gps', sprite: 'cast/props/gps.png', height: 0.5, keys: [{ atMs: 0, x: 0.5, y: 0.5 }], arc: 0, zIndex: 9 }], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
    expect(toSetScale(card, HANGAR_STAND).params).toBe(card);
    // A helicopter alone in the hangar: drawn to the set's scale (against the staging's adult), the whole place in view.
    const heli = stage({ props: [{ id: 'heli', sprite: 'cast/props/heli.png', height: 0.825, keys: [{ atMs: 0, x: 0.5, y: 0.5375 }], arc: 0, zIndex: 9, placement: 'rests' }] });
    const alone = toSetScale(heli, HANGAR_STAND);
    expect(alone.params.props[0]!.height).toBeCloseTo(0.825 * (0.13 / STAGED_ADULT), 3);
    expect(alone.params.camera.keys[0]!.zoom).toBe(1);
  });

  it("measures the staging's adult by its grown-ups: a child alone in a shot (a size gag) stays a child", () => {
    expect(stagedAdult([])).toBe(STAGED_ADULT);
    expect(stagedAdult([{ height: 0.6 }, { height: 0.3 }, { height: 0.62 }])).toBe(0.61);
    expect(stagedAdult([{ height: 0.3 }])).toBe(STAGED_ADULT);
    const child = toSetScale(stage({ actors: [actor('child', 0.5, { height: 0.3 })] }), HANGAR_STAND).params.actors[0]!;
    expect(child.height).toBeCloseTo(0.3 * (0.13 / STAGED_ADULT), 3);
    const tall = toSetScale(stage({ actors: [actor('a', 0.5, { height: 0.6 })] }), HANGAR_STAND).params.actors[0]!;
    expect(tall.height).toBeCloseTo(0.13, 3);
  });
});

describe('a thing is its size against a person, the same in every shot of a place (KI-804)', () => {
  const HELI = 'cast/props/heli.png';
  /** One and a half people tall as the plan sizes it (0.825 of the frame against the staging's person), standing on the staging's floor. */
  const heli = (o: Partial<StageProp> = {}): StageProp => ({ id: 'heli', sprite: HELI, height: 0.825, keys: [{ atMs: 0, x: 0.7, y: FLOOR_Y - 0.825 / 2 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
  const note = (kp: number, k: number) => `1 thing(s) drawn their size against a person here (${kp}% of the staging's, not ${k}%), the same in every shot of the place (KI-804)`;

  it('the person every prop is sized against is the one the plan sizes it by', () => {
    expect(STAGED_ADULT).toBe(PERSON_HEIGHT);
    expect(propScaleOf(HANGAR_STAND)).toBeCloseTo(0.13 / 0.55, 9);
    // Never grown: on a set that draws its people taller than the staging does, a thing is as staged.
    expect(propScaleOf({ person: 0.7 })).toBe(1);
  });

  it("story 1's helicopter on the roof: the same height however tall its shot staged its people, its foot on the set's floor", () => {
    // The staging draws its people anything from 0.45 to 0.65 of the frame tall; shrunk with them it was 0.24, 0.2 and 0.17.
    const shots = [0.45, 0.55, 0.65].map((height) => toSetScale(stage({ actors: [actor('a', 0.3, { height })], props: [heli()] }), HANGAR_STAND));
    expect(shots.map((r) => r.params.props[0]!.height)).toEqual([0.195, 0.195, 0.195]);
    for (const r of shots) {
      const k = r.params.props[0]!.keys[0]!;
      expect(k.y + 0.195 / 2).toBeCloseTo(HANGAR_STAND.y, 2);
      expect(valid(r.params)).toBe(true);
    }
    // The people are at the set's scale as before, whatever their things are.
    expect(shots.map((r) => r.params.actors[0]!.height)).toEqual([0.13, 0.13, 0.13]);
    // Said where it is not what shrinking with the people gave.
    expect(shots.map((r) => r.notes.filter((n) => n.includes('KI-804')))).toEqual([[note(24, 29)], [], [note(24, 20)]]);
    // Against the people it stands by it is one and a half of them in each.
    for (const r of shots) expect(r.params.props[0]!.height / r.params.actors[0]!.height).toBeCloseTo(1.5, 9);
  });

  it('where the staging puts it stays the staging: beside its people as composed, a throw from off the frame still from there', () => {
    const before = stage({ actors: [actor('a', 0.3, { height: 0.65 })], props: [heli(), { id: 'rock', sprite: 'cast/props/rock.png', height: 0.12, keys: [{ atMs: 0, x: -0.2, y: 0.3 }, { atMs: 900, x: 0.4, y: FLOOR_Y - 0.06 }], arc: 120, zIndex: 31, placement: 'moves' }] });
    const { params } = toSetScale(before, HANGAR_STAND);
    const k = 0.13 / 0.65;
    const kp = 0.13 / 0.55;
    const [h, rock] = params.props;
    // Its middle as far from the people's as composed, at the staging's scale.
    expect(h!.keys[0]!.x).toBeCloseTo(params.actors[0]!.x + (0.7 - 0.3) * k, 3);
    expect(rock!.keys[0]!.x).toBe(-0.2);
    expect(rock!.height).toBeCloseTo(0.12 * kp, 3);
    // Nothing is drawn smaller than the stage draws at all.
    expect(toSetScale(stage({ actors: [actor('a', 0.3)], props: [heli({ height: 0.05 })] }), HANGAR_STAND).params.props[0]!.height).toBe(0.02);
    // It lands on the set's floor: its foot where the staging's foot went.
    expect(rock!.keys[1]!.y + rock!.height / 2).toBeCloseTo(HANGAR_STAND.y, 2);
    expect(rock!.arc).toBe(Math.round(120 * k));
  });

  it('one in the air is that size too, its path left to the flight pass; a piece of the set is as it was cut', () => {
    const path = [{ atMs: 0, x: -0.2, y: 0.2 }, { atMs: 3000, x: 0.6, y: 0.3 }];
    const piece: StageProp = { id: 'counter', sprite: 'cast/cut/counter.png', height: 0.3, keys: [{ atMs: 0, x: 0.2, y: 0.8 }], arc: 0, zIndex: 40, piece: true };
    const { params } = toSetScale(stage({ actors: [actor('a', 0.3, { height: 0.65 })], props: [heli({ placement: 'flies', keys: path }), piece] }), HANGAR_STAND);
    expect(params.props[0]).toMatchObject({ height: 0.195, keys: path });
    expect(params.props[1]).toEqual(piece);
  });

  it('on a set whose people stand as staged its things are still their size against its adult, each on the foot it had', () => {
    // People staged 0.5 tall on a set that draws them 0.5 tall: nothing to lay out, but a prop is sized against 0.55.
    const stand: Stand = { y: FLOOR_Y, x0: 0, x1: 1, person: 0.5 };
    const there = stage({ actors: [actor('a', 0.3, { height: 0.5 })], props: [heli()] });
    expect(setScaleOf(there, stand)).toBeNull();
    const r = toSetScale(there, stand);
    expect(r.params.props[0]!.height).toBe(0.75);
    expect(r.params.props[0]!.keys[0]!.y + 0.75 / 2).toBeCloseTo(FLOOR_Y, 3);
    expect(r.params.props[0]!.keys[0]!.x).toBe(0.7);
    expect(r.params.actors).toBe(there.actors);
    expect(r.notes).toEqual([note(91, 100)]);
    // The same size in a shot of the place staged with taller people.
    const taller = toSetScale(stage({ actors: [actor('a', 0.3, { height: 0.6 })], props: [heli()] }), stand);
    expect(taller.params.props[0]!.height).toBe(0.75);
    // A set at the staging's own scale: as staged, the scene itself.
    const same = stage({ actors: [actor('a', 0.3)], props: [heli()] });
    expect(toSetScale(same, { y: FLOOR_Y, x0: 0, x1: 1, person: 0.55 }).params).toBe(same);
  });

  it('a set that draws its people within a whisker of the staging leaves its things their size, in every shot alike', () => {
    // A coin 0.03 tall on a set whose adult is 0.54 of the frame (the staging's is 0.55): it was 0.029 in a shot whose
    // people were stood on the set's floor and 0.03 in the next, where they stood there already.
    const coin = (): StageProp => ({ id: 'coin', sprite: 'cast/props/coin.png', height: 0.03, keys: [{ atMs: 0, x: 0.6, y: FLOOR_Y - 0.015 }], arc: 0, zIndex: 9, placement: 'rests' });
    const stand: Stand = { y: FLOOR_Y, x0: 0, x1: 1, person: 0.54 };
    const there = stage({ actors: [actor('a', 0.3)], props: [coin()] });
    expect(setScaleOf(there, stand)).toBeNull();
    expect(toSetScale(there, stand).params).toBe(there);
    // The same set with its floor a little higher in its picture: the people are stood on it, the coin with them.
    const moved = toSetScale(there, { ...stand, y: 0.9 });
    expect(moved.params.actors[0]!.y).toBe(0.9);
    expect(moved.params.props[0]!.height).toBe(0.03);
    expect(moved.params.props[0]!.keys[0]!.y + 0.015).toBeCloseTo(0.9, 3);
    // A set that draws its people smaller than that sizes its things, in both kinds of shot alike.
    const smaller: Stand = { ...stand, person: 0.5 };
    expect(toSetScale(stage({ actors: [actor('a', 0.3, { height: 0.5 })], props: [coin()] }), smaller).params.props[0]!.height).toBe(0.027);
    expect(toSetScale(there, smaller).params.props[0]!.height).toBe(0.027);
  });

  it('in the scene builder: two shots of a place staged with people of different heights draw the helicopter the same, on one spot', () => {
    const planned = (id: string, i: number, params: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: { params, needs: [] }, fallbackReasons: [] });
    const shot = (height: number) => stage({ actors: [actor('pilot', 0.3, { height, enter: { atMs: 0, from: 'here' } })], props: [heli()] });
    const built = buildScenes({
      planned: [planned('SH001', 0, shot(0.65)), planned('SH002', 1, shot(0.45))],
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map([[HANGAR, { floorY: 0.76, surfaces: [], keepClear: [], stand: HANGAR_STAND }]]),
      maxHold: 60_000,
      motion: 'calm',
      grounded: true,
      spriteAspect: (path) => (path === HELI ? 2 : 0.5),
      large: { sprites: new Set([HELI]), maxHeight: 0.9 },
      places: { rooms: new Map(), vehicles: new Map([[HELI, 'helicopter']]) },
    });
    const helis = built.final.map((x) => (x.params as RenderStageParams).props.find((y) => y.sprite === HELI)!);
    expect(helis.map((x) => x.height)).toEqual([0.195, 0.195]);
    expect(helis[1]!.keys[0]).toEqual(helis[0]!.keys[0]);
    const checked: ContinuityScene[] = built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }));
    expect(continuityFlags(checked, undefined, undefined, { large: (s) => s === HELI }).filter((f) => f.detail.includes('object'))).toEqual([]);
  });
});

describe("the set's reading says where its people stand (KI-694)", () => {
  it('the cut-out cartoon asks it in one more line, and a set read before is read again once', () => {
    expect(surfacesClearSystemPrompt()).toBe(`${surfacesSystemPrompt()}\n${KEEP_CLEAR_LINE}\n${STAND_LINE}\n${FLOORS_LINE}\n${SOLIDS_LINE}`);
    expect(surfacesSystemPrompt()).not.toContain('stand:');
    expect(STAND_LINE).toMatch(/door is about 1\.15 people tall/);
    expect(SurfacesOutput.safeParse({ floorY: 0.9, surfaces: [], keepClear: [], stand: { y: 0.76, x0: 0.14, x1: 0.86, person: 0.13 } }).success).toBe(true);
    expect(SurfacesOutput.safeParse({ floorY: 0.9, surfaces: [], keepClear: [], stand: null }).success).toBe(true);
    // (and its other floors, KI-781, and its solid things, KI-709: a set read where its people stand but not those is read again once)
    const mapped = { floorY: 0.9, surfaces: [], keepClear: [], floors: [], solids: [] };
    expect(storedSurfaces({ floorY: 0.9, surfaces: [], keepClear: [] }, true)).toBeNull();
    expect(storedSurfaces({ ...mapped, stand: null }, true)).toEqual({ ...mapped, stand: null });
    expect(storedSurfaces({ ...mapped, stand: HANGAR_STAND }, true)).toEqual({ ...mapped, stand: HANGAR_STAND });
    expect(storedSurfaces({ floorY: 0.9, surfaces: [] }, false)).toEqual({ floorY: 0.9, surfaces: [] });
  });

  it('keeps a plausible stand only, and its feet line is the floor objects are set down on', () => {
    const read = (stand: SurfacesOutput['stand']) => cleanSurfaces({ floorY: 0.93, surfaces: [], keepClear: [], stand });
    expect(read({ y: 0.7612, x0: 0.86, x1: 0.14, person: 0.1304 })).toMatchObject({ floorY: 0.761, stand: { y: 0.761, x0: 0.14, x1: 0.86, person: 0.13 } });
    for (const silly of [
      { y: 0.2, x0: 0.1, x1: 0.9, person: 0.1 },
      { y: 0.8, x0: 0.4, x1: 0.5, person: 0.1 },
      { y: 0.8, x0: 0.1, x1: 0.9, person: 0.02 },
      { y: 0.8, x0: 0.1, x1: 0.9, person: 0.95 },
      { y: 0.5, x0: 0.1, x1: 0.9, person: 0.6 },
    ]) {
      expect(read(silly), JSON.stringify(silly)).toMatchObject({ floorY: 0.93, stand: null });
    }
    expect(read(null)).toMatchObject({ floorY: 0.93, stand: null });
    expect('stand' in cleanSurfaces({ floorY: 0.93, surfaces: [] })).toBe(false);
  });
});

describe('the floor and the table tops where props are grounded, with the rest of the reading (KI-780, KI-694)', () => {
  it('keeps the painted vehicles and the stand when a surface is left out', () => {
    const hangar: SetSurfaces = { floorY: 0.76, surfaces: [{ label: 'wall shelf', y: 0.6, x0: 0.1, x1: 0.3 }, { label: 'tool cart', y: 0.71, x0: 0.55, x1: 0.62 }], keepClear: [{ label: 'helicopter', x0: 0.15, x1: 0.42 }], stand: HANGAR_STAND };
    expect(groundedSurfaces(hangar)).toEqual({ ...hangar, surfaces: [hangar.surfaces[1]] });
  });

  it("measures a table's rise against the set's own people and leaves out a surface under their feet (another floor)", () => {
    expect(tableRiseOf({})).toBe(MAX_TABLE_RISE);
    expect(tableRiseOf({ stand: null })).toBe(MAX_TABLE_RISE);
    expect(tableRiseOf({ stand: DEPOT_STAND })).toBeCloseTo(MAX_TABLE_RISE * (0.16 / 0.55), 6);
    const depot: SetSurfaces = {
      floorY: 0.6,
      surfaces: [
        { label: 'table', y: 0.55, x0: 0.4, x1: 0.5 },
        { label: 'crate top', y: 0.45, x0: 0.6, x1: 0.68 },
        { label: 'basement table', y: 0.8, x0: 0.35, x1: 0.45 },
      ],
      stand: DEPOT_STAND,
    };
    expect(groundedSurfaces(depot)!.surfaces.map((s) => s.label)).toEqual(['table']);
    // Without a stand, as before: the rise is MAX_TABLE_RISE, and a surface lower on the picture than the floor line stays.
    const { stand: _stand, ...unread } = depot;
    expect(groundedSurfaces({ ...unread, floorY: 0.78 })!.surfaces.map((s) => s.label)).toEqual(['table', 'basement table']);
  });
});

describe('the spacing keeps people on the stretch of floor (KI-694)', () => {
  it('spreads overlapping people within the stand, never past its ends', () => {
    // Three people bunched near the right end of a cut-open building's main floor.
    const p = stage({ actors: [actor('a', 0.6, { height: 0.16, y: 0.6 }), actor('b', 0.605, { height: 0.16, y: 0.6 }), actor('c', 0.61, { height: 0.16, y: 0.6 })] });
    const free = spaceActors(p, () => 0.9);
    const held = spaceActors(p, () => 0.9, new Set(), [], new Set(), undefined, undefined, false, [0.35, 0.64]);
    expect(held.notes).toHaveLength(1);
    const half = (0.16 * 0.9) / (16 / 9) / 2;
    for (const a of held.params.actors) {
      // (a spot is kept to three places)
      expect(a.x - half).toBeGreaterThanOrEqual(0.35 - 1e-3);
      expect(a.x + half).toBeLessThanOrEqual(0.64 + 0.2 * half + 1e-3);
    }
    // Spread about where they stood without it: the rightmost past the floor's end, over the wall.
    expect(Math.max(...free.params.actors.map((a) => a.x)) + half).toBeGreaterThan(0.64 + 0.2 * half);
    // Without a stretch, the spacing is as it was.
    expect(spaceActors(p, () => 0.9, new Set(), [], new Set(), undefined, undefined, false)).toEqual(free);
  });
});

describe('the build draws a scene at its set scale where the set says where its people stand (KI-694)', () => {
  const planned = (id: string, i: number, background: string, actors: StageActor[]): PlannedScene => {
    const params = stage({ set: { background, colour: '#ffffff' }, actors });
    return { id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: { params, needs: [] }, fallbackReasons: [] };
  };
  const build = (surfaces: Map<string, SetSurfaces | null>) =>
    buildScenes({ planned: [planned('SH001', 0, HANGAR, [actor('pilot', 0.45), actor('crew', 0.62)]), planned('SH002', 1, HANGAR, [actor('pilot', 0.45), actor('crew', 0.62)])], has: () => true, anchorPath: null, ambient: new Map(), surfaces, maxHold: 60_000, motion: 'calm', grounded: true, spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });

  it("stands the hangar's crew at its scale, the camera in, through every shot of the place", () => {
    const built = build(new Map([[HANGAR, { floorY: 0.76, surfaces: [], keepClear: [], stand: HANGAR_STAND }]]));
    for (const x of built.final) {
      const p = x.params as RenderStageParams;
      expect(p.actors.map((a) => [a.height, a.y])).toEqual([
        [0.13, 0.76],
        [0.13, 0.76],
      ]);
      expect(p.camera.keys[0]!.zoom).toBeGreaterThan(1.5);
    }
    expect(built.reports[0]!.notes.some((n) => n.startsWith("at the set's own scale (KI-694)"))).toBe(true);
  });

  it('a set never asked where its people stand is built as before', () => {
    const unread = build(new Map([[HANGAR, { floorY: 0.9, surfaces: [], keepClear: [] }]]));
    for (const x of unread.final) expect((x.params as RenderStageParams).actors.map((a) => a.height)).toEqual([0.55, 0.55]);
    const none = build(new Map([[HANGAR, { floorY: 0.9, surfaces: [], keepClear: [], stand: null }]]));
    expect(none.final.map((x) => x.params)).toEqual(unread.final.map((x) => x.params));
  });
});
