import { RenderStageParams, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { bareMaps } from './off-map.ts';
import type { PlannedScene } from './plan.ts';
import { FLOOR_Y } from './rules.ts';
import { mapsKeptNote, mendable, type StagingProblem } from './staging.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * KI-891: a map with nobody on it is the narrator's to present. Story 1's ninth render showed its countryside map
 * (SH083) with only its pin, the jogger left off it (MAP-2, KI-864) and the narrator small in his corner: the look judge
 * scored it 3, "EMPTY: no one is acting on the map". The pin kept it from counting as a shot left empty (KI-799), so
 * nobody presented it; and the people rule sent SH083 and SH087 back to the choreographer twice, with nothing to gain.
 */

const MAP = 'cast/sets/map-of-the-countryside-north-of-the-city.png';
const ROOM = 'cast/sets/map-room-of-the-police-station.png';
const FOREST = 'cast/sets/set-forest-edge-by-the-skavlo-ten-jogging.png';
const MS = 3000;

const actor = (id: string, x: number): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: FLOOR_Y, height: 0.45, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10 });
const key = (atMs: number, x: number, y = 0.6): StagePropKey => ({ atMs, x, y, rotation: 0 });
const pin = (): StageProp => ({ id: 'p1', sprite: 'cast/props/map-pin-at-arninge.png', height: 0.11, keys: [key(0, 0.63, 0.5)], arc: 0, landing: 'none', zIndex: 9, placement: 'rests' }) as StageProp;
const stage = (o: Partial<RenderStageParams> = {}, background = MAP): RenderStageParams =>
  RenderStageParams.parse({ set: { background, colour: '#f2d9a6' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] }, effects: [], ...o });
const planned = (id: string, i: number, params: RenderStageParams): PlannedScene =>
  ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: { params, needs: [] }, fallbackReasons: [] }) as unknown as PlannedScene;
const room: SetSurfaces = { floorY: 0.85, surfaces: [], keepClear: [], stand: { y: 0.85, x0: 0.05, x1: 0.95, person: 0.42 } };
const surfaces = (): Map<string, SetSurfaces | null> => new Map([[MAP, { floorY: 0.95, surfaces: [], keepClear: [], stand: null }], [ROOM, room]]);
const build = (scenes: PlannedScene[], maps: ReadonlySet<string> | undefined) =>
  buildScenes({ planned: scenes, has: () => true, anchorPath: null, ambient: new Map(), surfaces: surfaces(), maxHold: 60_000, motion: 'cartoon', grounded: true, spriteAspect: () => 0.45, places: { rooms: new Map(), vehicles: new Map(), ...(maps ? { maps } : {}) } });

describe('the scene builder names the shots shown on a map (KI-891)', () => {
  it("story 1's SH082 to SH084: only the map shot is one, its jogger left off it", () => {
    const forest = () => stage({ actors: [actor('jogger', 0.4)] }, FOREST);
    const built = build([planned('SH082', 0, forest()), planned('SH083', 1, stage({ actors: [actor('jogger', 0.78)], props: [pin()] })), planned('SH084', 2, forest())], new Set([MAP]));
    expect([...(built.maps ?? [])]).toEqual(['SH083']);
    expect([...bareMaps(built.final, built.maps)]).toEqual(['SH083']);
  });

  it('a map room, read with a floor its people stand on, is no map shot: they stay, and it is not his to present', () => {
    const built = build([planned('SH020', 0, stage({ actors: [actor('officer', 0.5)], props: [pin()] }, ROOM))], new Set([ROOM]));
    expect(built.maps).toBeUndefined();
    expect(bareMaps(built.final, built.maps).size).toBe(0);
  });

  it('without the plan saying it is a map, none is (as before)', () => {
    const built = build([planned('SH083', 0, stage({ actors: [actor('jogger', 0.78)], props: [pin()] }))], undefined);
    expect(built.maps).toBeUndefined();
  });
});

describe('bareMaps (KI-891)', () => {
  const scene = (id: string, params: RenderStageParams, template = 'stage') => ({ id, template, params });
  it('a map shot with nobody on it, its pin or nothing at all; not one with someone still on it, nor any other', () => {
    const scenes = [scene('SH083', stage({ props: [pin()] })), scene('SH087', stage()), scene('SH088', stage({ actors: [actor('a', 0.5)] })), scene('SH089', stage({}, FOREST)), scene('SH090', stage(), 'timeline')];
    expect([...bareMaps(scenes, new Set(['SH083', 'SH087', 'SH088', 'SH090']))]).toEqual(['SH083', 'SH087']);
    expect(bareMaps(scenes, undefined).size).toBe(0);
  });
});

describe('mendable: a map shot is not staged again for the people rule (KI-891)', () => {
  const problem = (sceneId: string, check: StagingProblem['check']): StagingProblem => ({ sceneId, shotKey: sceneId, check, reason: 'r' });
  it('its people rule is left as it is; its other rules and every other shot are staged again', () => {
    const problems = [problem('SH004', 'people'), problem('SH083', 'people'), problem('SH083', 'captions'), problem('SH087', 'people')];
    const r = mendable(problems, new Set(['SH083', 'SH087']));
    expect(r.restage.map((p) => `${p.sceneId} ${p.check}`)).toEqual(['SH004 people', 'SH083 captions']);
    expect(r.maps).toEqual(['SH083', 'SH087']);
    expect(mapsKeptNote(r.maps)).toBe(
      '2 map shot(s) not staged again for the people rule (SH083, SH087): people are left off a map (MAP-2), so no staging can put them on it; the narrator presents a map with nobody on it (KI-891)',
    );
  });

  it('with no maps, everything is staged again (as before)', () => {
    const problems = [problem('SH083', 'people')];
    expect(mendable(problems, null)).toEqual({ restage: problems, maps: [] });
  });
});
