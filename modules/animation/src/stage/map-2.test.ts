import { RenderStageParams, stageIssues, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { OFF_MAP_NOTE, offTheMap } from './off-map.ts';
import type { PlannedScene } from './plan.ts';
import { FLOOR_Y } from './rules.ts';
import { MAP_STAND } from './set-scale.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * KI-864 (MAP-2): nobody on a map. MAP-1 (KI-840) drew a map's people as small figures, a fifth of the frame tall, and
 * still two independent reviews of story 1 read SH083's jogger waving on the countryside map as "as big as a whole
 * district" (about 0.2 of the frame tall over houses about 0.02). A map marks a place with a pin, a ring or a route:
 * the scene builder leaves people off a map, with the thought bubbles trailing to them and what they carry; what marks
 * the place stays where the staging put it.
 */

const MAP = 'cast/sets/map-of-the-countryside-north-of-the-city.png';
const ROOM = 'cast/sets/map-room-of-the-police-station.png';
const FOREST = 'cast/sets/set-forest-edge-by-the-skavlo-ten-jogging.png';
const CAPTIONS = { x0: 0.25, x1: 0.75, y0: 0.71, y1: 0.93 };
const MS = 3000;

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }],
  x,
  y: FLOOR_Y,
  height: 0.45,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const key = (atMs: number, x: number, y = 0.6): StagePropKey => ({ atMs, x, y, rotation: 0 });
const prop = (id: string, what: string, keys: StagePropKey[], o: Partial<StageProp> = {}): StageProp => ({ id, sprite: `cast/props/${what}.png`, height: 0.11, keys, arc: 0, landing: 'none', zIndex: 9, placement: 'rests', ...o }) as StageProp;
type Shape = RenderStageParams['shapes'][number];
const bubble = (id: string, x: number, tail = true): Shape =>
  ({ id, kind: 'bubble', x, y: 0.25, w: 0.15, h: 0.15, atMs: 0, rotationKeys: [], zIndex: 30, ...(tail ? { tail: { x, y: 0.5 } } : {}) }) as Shape;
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
/** Story 1's SH083 as planned: the jogger from SH082 on the countryside map, waving, a pin at Arninge by her. */
const pin = () => prop('p1', 'map-pin-at-arninge', [key(0, 0.63, 0.5)]);
const sh083 = () => stage({ actors: [actor('jogger', 0.78)], props: [pin()] });
const valid = (p: RenderStageParams) => RenderStageParams.safeParse(p).success && !stageIssues(p, MS).length;

describe('offTheMap (KI-864)', () => {
  it("story 1's SH083: the jogger is left off the map, the pin at Arninge kept where the staging put it", () => {
    const before = sh083();
    const r = offTheMap(before, MS);
    expect(r.params.actors).toEqual([]);
    expect(r.params.props).toEqual(before.props);
    expect(r.params.camera).toBe(before.camera);
    expect(r.out).toEqual(['jogger']);
    expect(r.notes).toEqual([`1 person (jogger) ${OFF_MAP_NOTE}`]);
    expect(valid(r.params)).toBe(true);
  });

  it('a thought bubble trailing to someone goes with them, and what it holds; a bubble with no tail stays', () => {
    const held = prop('p2', 'helicopter', [key(0, 0.4, 0.25)], { attachTo: 's1' });
    const r = offTheMap(stage({ actors: [actor('a1', 0.4)], props: [pin(), held], shapes: [bubble('s1', 0.4), bubble('s2', 0.8, false)] }), MS);
    expect(r.params.shapes.map((s) => s.id)).toEqual(['s2']);
    expect(r.params.props.map((x) => x.id)).toEqual(['p1']);
    expect(r.notes).toContain('1 thought bubble(s) of theirs left off with them');
    expect(valid(r.params)).toBe(true);
  });

  it('what someone carries across the map goes with them; an aircraft flying over it and a thing at rest stay', () => {
    const walker = actor('a1', 0.3);
    const bag = prop('bag', 'cash-bag', [key(0, 0.32, 0.62), key(2000, 0.68, 0.62)], { placement: 'moves' });
    // The aircraft flies over right above the walker at its first key: it is no thing they carry.
    const heli = prop('heli', 'helicopter', [key(0, 0.3, 0.2), key(2000, 0.9, 0.2)], { placement: 'flies' });
    const far = prop('car', 'getaway-car', [key(0, 0.95, 0.62), key(2000, 0.95, 0.4)], { placement: 'moves' });
    const r = offTheMap(stage({ actors: [walker], props: [pin(), bag, heli, far] }), MS);
    expect(r.params.props.map((x) => x.id)).toEqual(['p1', 'heli', 'car']);
    expect(r.notes).toContain('what they carried (bag) left off with them');
  });

  it('two people are both left off, and the note names them', () => {
    const r = offTheMap(stage({ actors: [actor('reader', 0.5), actor('colleague', 0.82)], props: [pin()] }), MS);
    expect(r.out).toEqual(['reader', 'colleague']);
    expect(r.notes[0]).toBe(`2 people (reader, colleague) ${OFF_MAP_NOTE}`);
  });

  it('a map with nobody on it is the same object', () => {
    const p = stage({ props: [pin()] });
    expect(offTheMap(p, MS).params).toBe(p);
    expect(offTheMap(p, MS).notes).toEqual([]);
  });
});

describe('in the scene builder (KI-864)', () => {
  const planned = (id: string, i: number, params: RenderStageParams): PlannedScene => ({
    id,
    shotKey: id,
    startMs: i * MS,
    endMs: (i + 1) * MS,
    template: 'stage',
    params,
    source: 'choreography',
    notes: [],
    needs: [],
    fallback: { params, needs: [] },
    fallbackReasons: [],
  }) as unknown as PlannedScene;
  const room: SetSurfaces = { floorY: 0.85, surfaces: [], keepClear: [], stand: { y: 0.85, x0: 0.05, x1: 0.95, person: 0.42 } };
  const build = (scenes: PlannedScene[], maps: ReadonlySet<string> | undefined, surfaces: Map<string, SetSurfaces | null>) =>
    buildScenes({
      planned: scenes,
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces,
      maxHold: 60_000,
      motion: 'cartoon',
      grounded: true,
      spriteAspect: () => 0.45,
      captions: CAPTIONS,
      places: { rooms: new Map(), vehicles: new Map(), ...(maps ? { maps } : {}) },
    });
  const nobodyCould = (): Map<string, SetSurfaces | null> => new Map([[MAP, { floorY: 0.95, surfaces: [], keepClear: [], stand: null }]]);
  const paramsOf = (b: ReturnType<typeof build>, i = 0) => b.final[i]!.params as RenderStageParams;

  it('a map shot shows nobody on the map, its pin at its staged size and place across it, and says so', () => {
    const built = build([planned('SH083', 0, sh083())], new Set([MAP]), nobodyCould());
    const p = paramsOf(built);
    expect(p.actors).toEqual([]);
    // Not shrunk about anyone (MAP-1 drew it 0.036 tall beside a figure): as staged, resting on the map's one line.
    expect(p.props.map((x) => [x.id, x.height, x.keys[0]!.x])).toEqual([['p1', 0.11, 0.63]]);
    expect(p.props[0]!.keys[0]!.y + p.props[0]!.height / 2).toBeCloseTo(MAP_STAND.y, 3);
    expect(valid(p)).toBe(true);
    expect(built.reports[0]!.notes).toContain(`1 person (jogger) ${OFF_MAP_NOTE}`);
  });

  it('the shot before and after it, in a place people stand in, keep the jogger', () => {
    const forest = () => stage({ actors: [actor('jogger', 0.4)] }, FOREST);
    const surfaces = nobodyCould();
    const built = build([planned('SH082', 0, forest()), planned('SH083', 1, sh083()), planned('SH084', 2, forest())], new Set([MAP]), surfaces);
    expect(paramsOf(built, 0).actors.map((a) => a.id)).toEqual(['jogger']);
    expect(paramsOf(built, 1).actors).toEqual([]);
    expect(paramsOf(built, 2).actors.map((a) => a.id)).toEqual(['jogger']);
  });

  it('a map room, read with a floor its people stand on, keeps them', () => {
    const p = stage({ actors: [actor('officer', 0.5)], props: [pin()] }, ROOM);
    const built = build([planned('SH020', 0, p)], new Set([ROOM]), new Map([[ROOM, room]]));
    expect(paramsOf(built).actors.map((a) => a.id)).toEqual(['officer']);
    expect(built.reports[0]!.notes.some((n) => n.includes('MAP-2'))).toBe(false);
  });

  it('without the plan saying it is a map, the people stay (as before)', () => {
    const built = build([planned('SH083', 0, sh083())], undefined, nobodyCould());
    expect(paramsOf(built).actors.map((a) => a.id)).toEqual(['jogger']);
  });

  it("a map figure's reading stays the map's: one line above the captions (KI-840)", () => {
    expect(MAP_STAND.map).toBe(true);
    expect(MAP_STAND.y).toBeLessThan(CAPTIONS.y0);
  });
});
