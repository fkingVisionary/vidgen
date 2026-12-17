import { RENDER_LIMITS, RenderStageParams, stageIssues, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { MAP_SET_DESCRIPTION, isMapPicture, isMapSet, type PlannedScene } from './plan.ts';
import { FLOOR_Y } from './rules.ts';
import { MAP_STAND, setScaleOf, toSetScale, withMaps } from './set-scale.ts';
import { placesWith } from './set-vehicles.ts';
import type { SetSurfaces } from './surfaces.ts';
import type { CastPlan } from './types.ts';

/**
 * KI-840 (MAP-1): people on a map are drawn on it as small figures. A map set (the land seen from high above) has no
 * floor, so the staging stood its people there at its own size, about half the frame tall: story 1's SH083 drew a man
 * 0.55 of the frame tall and a woman 0.45 over fields and houses about 0.05 tall, giants over the town.
 */

const MAP = 'cast/sets/map-of-the-countryside-north-of-the-city.png';
const ROOM = 'cast/sets/map-room-of-the-police-station.png';
const COURT = 'cast/sets/set-simple-cartoon-courtroom.png';
/** The band Say What?'s captions are burned over (its caption look's block, KI-739). */
const CAPTIONS = { x0: 0.25, x1: 0.75, y0: 0.71, y1: 0.93 };
const MS = 3000;

const actor = (id: string, x: number, height: number): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }],
  x,
  y: FLOOR_Y,
  height,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
});
const pin = (x: number, y: number, id = 'pin'): StageProp => ({ id, sprite: 'cast/props/map-pin.png', height: 0.11, keys: [{ atMs: 0, x, y, rotation: 0 }], arc: 0, landing: 'none', zIndex: 9, placement: 'rests' }) as StageProp;
const stage = (o: Partial<RenderStageParams> = {}, background = MAP): RenderStageParams =>
  RenderStageParams.parse({
    set: { background, colour: '#f2d9a6' },
    actors: [],
    props: [],
    pops: [],
    shapes: [],
    camera: { keys: [{ atMs: 0, zoom: 1.32, x: 0.057, y: 0.085, ease: 'snap' }, { atMs: 1240, zoom: 1.43, x: 0.13, y: 0.117, ease: 'smooth' }] },
    effects: [],
    ...o,
  });
/** SH083 as render 4's choreography staged it: a reader 0.55 tall pointing, a colleague 0.45 tall, a pin by them. */
const sh083 = () => stage({ actors: [actor('newspaper-reader', 0.5, 0.55), actor('newsroom-colleague', 0.82, 0.45)], props: [pin(0.63, 0.895)] });
const valid = (p: RenderStageParams) => RenderStageParams.safeParse(p).success && !stageIssues(p, MS).length;

describe('a map picture (KI-840)', () => {
  it('is a set painted as a map or named one, never a room with a map in it', () => {
    const set = (key: string, name: string, description = 'a place') => ({ key, name, description });
    expect(isMapPicture(set('map-of-the-countryside-north-of-the-city', 'Map of the countryside north of the city'))).toBe(true);
    expect(isMapPicture(set('countryside-north', 'Map of the countryside north of the city'))).toBe(true);
    expect(isMapPicture(set('maps-arninge', 'The country around Arninge'))).toBe(true);
    expect(isMapPicture(set('the-area-around-arninge', 'The area around Arninge', MAP_SET_DESCRIPTION))).toBe(true);
    // A room with a map on its wall is one isMapSet takes (a map shot may be staged there), but people stand in it.
    const ops = set('police-operations-room', 'Police operations room', 'a room with a big map of the city on its wall');
    expect(isMapSet(ops)).toBe(true);
    expect(isMapPicture(ops)).toBe(false);
    expect(isMapPicture(set('hangar', 'The hangar', 'a hangar with a map pinned by the door'))).toBe(false);
    expect(isMapPicture(set('roadmap-office', 'Roadmap office'))).toBe(false);
  });

  it("the plan's maps are known to the builder by their pictures' paths, and only those", () => {
    const plan = {
      source: 'ai',
      period: '2009',
      characters: [],
      props: [],
      sets: [
        { key: 'map-of-the-countryside-north-of-the-city', name: 'Map of the countryside north of the city', description: 'seen from high above', reuse: false, shots: ['SH083'] },
        { key: 'police-operations-room', name: 'Police operations room', description: 'a room with a big map on its wall', reuse: false, shots: ['SH020'] },
      ],
      notes: [],
    } satisfies CastPlan;
    expect([...(placesWith(plan, null, null).maps ?? [])]).toEqual([MAP]);
    expect(placesWith({ ...plan, sets: plan.sets.slice(1) }, null, null).maps).toBeUndefined();
  });
});

describe("a map's reading (KI-840)", () => {
  const read = (o: Partial<SetSurfaces> = {}): SetSurfaces => ({ floorY: 0.95, surfaces: [{ label: 'the field', y: 0.5, x0: 0.1, x1: 0.9 }], keepClear: [{ label: 'house', x0: 0.4, x1: 0.5 }], stand: null, ...o });

  it('a map read as one nobody stands in, or never read, is read as a map: its figures on one line above the captions', () => {
    const out = withMaps(new Map([[MAP, read({ from: 'k1' })], [COURT, read({ stand: { y: 0.7, x0: 0.05, x1: 0.95, person: 0.39 } })]]), new Set([MAP]));
    expect(out.get(MAP)).toEqual({ floorY: MAP_STAND.y, surfaces: [], keepClear: [], stand: MAP_STAND, floors: [], solids: [], from: 'k1' });
    expect(out.get(COURT)).toEqual(read({ stand: { y: 0.7, x0: 0.05, x1: 0.95, person: 0.39 } }));
    expect(withMaps(new Map(), new Set([MAP])).get(MAP)?.stand).toBe(MAP_STAND);
    expect(MAP_STAND.y).toBeLessThan(CAPTIONS.y0);
  });

  it('a map read with a floor whose person is smaller than a map figure is still a map; one read with people in it keeps its reading', () => {
    const tiny = read({ stand: { y: 0.6, x0: 0.2, x1: 0.8, person: 0.03, label: 'the road' } });
    expect(withMaps(new Map([[MAP, tiny]]), new Set([MAP])).get(MAP)?.stand).toBe(MAP_STAND);
    const room = read({ stand: { y: 0.85, x0: 0.05, x1: 0.95, person: 0.42 } });
    expect(withMaps(new Map([[ROOM, room]]), new Set([ROOM])).get(ROOM)).toBe(room);
  });

  it('with no maps the readings are the same object', () => {
    const surfaces = new Map([[MAP, read()]]);
    expect(withMaps(surfaces, undefined)).toBe(surfaces);
    expect(withMaps(surfaces, new Set())).toBe(surfaces);
  });
});

describe('people on a map (KI-840)', () => {
  it("story 1's SH083: the reader and their colleague drawn as small figures above the captions, the camera never taken in", () => {
    const before = sh083();
    expect(setScaleOf(before, MAP_STAND)?.zoom).toBe(1);
    const { params, notes } = toSetScale(before, MAP_STAND);
    expect(valid(params)).toBe(true);
    // The staging's adult is 0.5 (the middle of 0.55 and 0.45): each drawn 0.36 of their staged height.
    expect(params.actors.map((a) => a.height)).toEqual([0.198, 0.162]);
    expect(params.actors.map((a) => a.y)).toEqual([0.66, 0.66]);
    for (const a of params.actors) expect(a.y).toBeLessThan(CAPTIONS.y0);
    // Shrunk about their middle (0.66): the reader still on the left of the colleague, closer together.
    expect(params.actors[0]!.x).toBeLessThan(params.actors[1]!.x);
    expect(params.actors[1]!.x - params.actors[0]!.x).toBeCloseTo(0.32 * 0.36, 2);
    // The camera's zooms are as composed; it looks where the staging went.
    expect(params.camera.keys.map((k) => k.zoom)).toEqual([1.32, 1.43]);
    // The pin by them is its size against a figure on the map (KI-804: against the staging's person), by the reader's
    // pointing hand as before.
    expect(params.props[0]!.height).toBe(0.036);
    expect(params.props[0]!.keys[0]!.x).toBeGreaterThan(params.actors[0]!.x);
    expect(params.props[0]!.keys[0]!.x).toBeLessThan(params.actors[1]!.x);
    expect(notes[0]).toBe('on the map (KI-840): a standing adult is drawn 0.18 of the frame tall here, the staging drew 0.5: the staging shrunk to 36%, its people small figures on the map (feet at 0.66, above the captions), the camera as composed, never taken in to them');
  });

  it('every person a map shows is on screen whole under every camera key', () => {
    const { params } = toSetScale(sh083(), MAP_STAND);
    for (const c of params.camera.keys)
      for (const a of params.actors) {
        const head = 0.5 + (a.y - a.height - (0.5 + c.y)) * c.zoom;
        const feet = 0.5 + (a.y - (0.5 + c.y)) * c.zoom;
        const x = 0.5 + (a.x - (0.5 + c.x)) * c.zoom;
        expect(head).toBeGreaterThan(0);
        expect(feet).toBeLessThan(1);
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(1);
      }
  });

  it('a map with nobody on it is left as staged: its things where the staging put them on the map', () => {
    const pins = stage({ props: [pin(0.42, 0.465, 'pin-1'), pin(0.7, 0.565, 'pin-2')] });
    expect(toSetScale(pins, MAP_STAND)).toEqual({ params: pins, notes: [], past: 0 });
  });

  it('a set people stand in is as before: taken in to its people (KI-694)', () => {
    const { params } = toSetScale(sh083(), { y: 0.76, x0: 0.14, x1: 0.86, person: 0.13 });
    expect(params.camera.keys[0]!.zoom).toBeGreaterThan(1.32);
  });
});

describe('in the scene builder (KI-840)', () => {
  const planned = (id: string, params: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: 0, endMs: MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: { params, needs: [] }, fallbackReasons: [] });
  const build = (maps?: ReadonlySet<string>) =>
    buildScenes({
      planned: [planned('SH083', sh083())],
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      // As production read the map: nobody could stand in it.
      surfaces: new Map([[MAP, { floorY: 0.95, surfaces: [], keepClear: [], stand: null }]]),
      maxHold: 60_000,
      motion: 'cartoon',
      grounded: true,
      spriteAspect: () => 0.45,
      captions: CAPTIONS,
      places: { rooms: new Map(), vehicles: new Map(), ...(maps ? { maps } : {}) },
    });
  const people = (b: ReturnType<typeof build>) => (b.final[0]!.params as RenderStageParams).actors;

  it("the map shot's people are small figures, feet above the captions, the whole of them on screen", () => {
    const built = build(new Set([MAP]));
    const actors = people(built);
    expect(actors).toHaveLength(2);
    for (const a of actors) {
      expect(a.height).toBeLessThanOrEqual(MAP_STAND.person * 1.15);
      expect(a.y).toBeLessThan(CAPTIONS.y0);
    }
    const p = built.final[0]!.params as RenderStageParams;
    for (const c of p.camera.keys) expect(c.zoom).toBeLessThanOrEqual(1.43 + 1e-9);
    expect(built.reports[0]!.notes.some((n) => n.startsWith('on the map (KI-840)'))).toBe(true);
  });

  it('without the plan saying it is a map, as before: giants over the town', () => {
    const actors = people(build());
    expect(Math.max(...actors.map((a) => a.height))).toBeGreaterThan(0.4);
  });

  it('the limits of a figure on a map are within the stage limits', () => {
    expect(MAP_STAND.person).toBeGreaterThan(RENDER_LIMITS.stage.actorHeight.min);
    expect(MAP_STAND.y).toBeLessThanOrEqual(RENDER_LIMITS.stage.actorY.max);
    expect(MAP_STAND.y).toBeGreaterThanOrEqual(RENDER_LIMITS.stage.actorY.min);
  });
});
