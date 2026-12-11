import { RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { AT_THE_CUT_MS, VEHICLE_KINDS, alreadyHere, blockingAfter, isRoom, keepBlocking, placesOf, standingAfter, standingByPlaceAfter, standingIn, vehiclesThatFit } from './places.ts';
import type { PlannedScene } from './plan.ts';

/**
 * CUT-2 (SW-052): what the hand-directed cut of story 1 did that the system did not. Render 4 parked the robbers'
 * helicopter in the task force's meeting room (SH018), stood it in front of the hangar that already had the police's
 * two helicopters painted in (SH017 to SH020), and moved the crews to new spots every time the story came back to the
 * hangar. The cut kept every vehicle where one can be and everyone where they stood in a place.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const BASE = 'cast/sets/set-task-force-base-at-sorentorp.png';
const ROOF = 'cast/sets/set-flat-depot-roof-with-the-glass.png';
const BELL = 'cast/props/the-abandoned-bell-206-jetranger.png';
const SACK = 'cast/props/sack-of-cash.png';

const actor = (id: string, character: string, x: number, pose = 'base'): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${character}/${pose}.png` }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
});
const prop = (id: string, sprite: string, x: number, height = 0.3): StageProp => ({ id, sprite, height, keys: [{ atMs: 0, x, y: 0.95 - height / 2, rotation: 0 }], arc: 0, zIndex: 5, placement: 'rests' });
const scene = (background: string, actors: StageActor[], props: StageProp[] = []) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });

describe('a room by its name: the first place word decides', () => {
  it("reads render 4's twelve places as rooms or not", () => {
    expect(isRoom('RKP office. A simple office with a desk and a pin board')).toBe(true);
    expect(isRoom('Task force base at Sörentorp. A plain meeting room with a table, chairs and an open door to the yard')).toBe(true);
    expect(isRoom('Simple 2009 newsroom. Two desks with screens')).toBe(true);
    expect(isRoom('Simple cartoon courtroom. A raised bench, a dock and a clerk’s table')).toBe(true);
    expect(isRoom('Depot cutaway. The counting centre in the depot on three floors')).toBe(true);
    expect(isRoom('Generic fast food counter. A plain counter with tables')).toBe(true);
    expect(isRoom('Myttinge police helicopter hangar. A hangar with its doors open')).toBe(false);
    expect(isRoom("Panaxia's depot in Bromma. A flat yard with floodlights")).toBe(false);
    expect(isRoom('Flat depot roof. The roof with the glass pyramid')).toBe(false);
    expect(isRoom('Hangar of Roslagens Helikopterflyg in Norrtälje')).toBe(false);
    expect(isRoom('Forest edge by the jogging track. A road and a bench')).toBe(false);
    expect(isRoom('Map of the countryside north of the city')).toBe(false);
  });

  it('says nothing of a place it cannot read', () => {
    expect(isRoom('A plain blue backdrop')).toBeNull();
  });
});

describe('a vehicle only where one can be', () => {
  const places = placesOf({
    sets: [
      { key: 'set-task-force-base-at-sorentorp', name: 'Task force base at Sörentorp', description: 'a plain meeting room with an open door to the yard', shots: [] },
      { key: 'set-myttinge-police-helicopter-hangar', name: 'Myttinge police helicopter hangar', description: 'a hangar with its doors open', shots: [] },
    ],
    props: [
      { key: 'the-abandoned-bell-206-jetranger', name: 'The abandoned Bell 206 JetRanger', description: 'the orange and cream helicopter', large: true },
      { key: 'sack-of-cash', name: 'Sack of cash', description: 'a canvas sack with money' },
    ],
  } as never);

  it('knows the plan’s rooms and its vehicles by their sprites', () => {
    expect(places.rooms.get(BASE)).toBe(true);
    expect(places.rooms.get(HANGAR)).toBe(false);
    expect(places.vehicles.get(BELL)).toBe('helicopter');
    expect(places.vehicles.has(SACK)).toBe(false);
    expect([...VEHICLE_KINDS]).toContain('helicopter');
  });

  it('leaves a helicopter out of a meeting room (render 4, SH018) and keeps the sack', () => {
    const r = vehiclesThatFit(scene(BASE, [actor('a1', 'crew-1', 0.4)], [prop('p1', BELL, 0.7), prop('p2', SACK, 0.3, 0.08)]), { room: true, painted: [], vehicles: places.vehicles });
    expect(r.params.props.map((p) => p.id)).toEqual(['p2']);
    expect(r.notes).toEqual(['prop p1 left out: a helicopter cannot be inside a room']);
  });

  it('adds no helicopter to a hangar whose helicopters are painted in (render 4, SH017)', () => {
    const r = vehiclesThatFit(scene(HANGAR, [], [prop('p1', BELL, 0.5)]), { room: false, painted: ['police helicopter', 'second police helicopter'], vehicles: places.vehicles });
    expect(r.params.props).toEqual([]);
    expect(r.notes[0]).toMatch(/already has its helicopter painted in/);
  });

  it('keeps the helicopter where it belongs: on a roof with nothing painted', () => {
    const p = scene(ROOF, [], [prop('p1', BELL, 0.58)]);
    expect(vehiclesThatFit(p, { room: false, painted: [], vehicles: places.vehicles })).toEqual({ params: p, notes: [] });
    expect(vehiclesThatFit(p, { room: undefined, painted: ['a crane'], vehicles: places.vehicles }).params.props).toHaveLength(1);
  });
});

describe('people keep their spot in a place', () => {
  it('a cut back to the hangar stands the crews where they stood, a newcomer where staged', () => {
    const first = scene(HANGAR, [actor('a1', 'crews-1', 0.445), actor('a2', 'crews-2', 0.555)]);
    const before = blockingAfter(first, undefined);
    const again = scene(HANGAR, [actor('a1', 'crews-2', 0.3, 'shrug'), actor('a2', 'crews-1', 0.62, 'think'), actor('a3', 'bomb-tech', 0.8)]);
    const r = keepBlocking(again, before);
    expect(r.params.actors.map((a) => [a.poses[0]!.sprite.split('/')[2], a.x])).toEqual([
      ['crews-2', 0.555],
      ['crews-1', 0.445],
      ['bomb-tech', 0.8],
    ]);
    expect(r.notes).toEqual(['2 person(s) kept where they stood when the story was last in this place']);
    expect(blockingAfter(r.params, before).get('bomb-tech')).toBe(0.8);
  });

  it('changes nothing in a place seen for the first time', () => {
    const p = scene(HANGAR, [actor('a1', 'crews-1', 0.3)]);
    expect(keepBlocking(p, undefined)).toEqual({ params: p, notes: [] });
  });
});

describe('the scene builder applies both (with places)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + 3000, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const scenes = [
    planned('SH001', 0, scene(HANGAR, [actor('a1', 'crews-1', 0.3), actor('a2', 'crews-2', 0.7)])),
    planned('SH018', 3000, scene(BASE, [actor('a1', 'crews-1', 0.4)], [prop('p1', BELL, 0.75)])),
    planned('SH025', 6000, scene(HANGAR, [actor('a1', 'crews-2', 0.35), actor('a2', 'crews-1', 0.65)])),
  ];
  const all = new Set(scenes.flatMap((s) => [(s.params as RenderStageParams).set.background!, ...(s.params as RenderStageParams).actors.map((a) => a.poses[0]!.sprite), ...(s.params as RenderStageParams).props.map((p) => p.sprite)]));
  const places = { rooms: new Map([[BASE, true], [HANGAR, false]]), vehicles: new Map([[BELL, 'helicopter']]) };
  const build = (withPlaces: boolean) => buildScenes({ planned: scenes, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', ...(withPlaces ? { places } : {}) });

  it('no helicopter in the meeting room, and the crews back on their own sides of the hangar', () => {
    const built = build(true);
    const base = built.final[1]!.params as RenderStageParams;
    expect(base.props).toEqual([]);
    const back = built.final[2]!.params as RenderStageParams;
    const at = Object.fromEntries(back.actors.map((a) => [a.poses[0]!.sprite.split('/')[2], a.x]));
    expect(at['crews-1']).toBeLessThan(at['crews-2']!);
    expect(built.reports[1]!.notes.join(' ')).toMatch(/cannot be inside a room/);
  });

  it('without places, everything is as before', () => {
    const built = build(false);
    expect((built.final[1]!.params as RenderStageParams).props).toHaveLength(1);
    const back = built.final[2]!.params as RenderStageParams;
    const at = Object.fromEntries(back.actors.map((a) => [a.poses[0]!.sprite.split('/')[2], a.x]));
    expect(at['crews-1']).toBeGreaterThan(at['crews-2']!);
  });
});

describe('no one pops up again at a cut (CUT-3)', () => {
  const exiting = (a: StageActor): StageActor => ({ ...a, exit: { atMs: 900, to: 'right' } });
  it('the crews still standing in the hangar are already there when the next hangar shot cuts in; a newcomer pops in', () => {
    const before = standingAfter(scene(HANGAR, [actor('a1', 'crew-1', 0.4), actor('a2', 'crew-2', 0.6)]), HANGAR);
    const r = alreadyHere(scene(HANGAR, [actor('b1', 'crew-1', 0.4, 'point'), actor('b2', 'crew-2', 0.6, 'shrug'), actor('b3', 'mechanic', 0.8)]), before, HANGAR);
    expect(r.params.actors.map((a) => a.enter.from)).toEqual(['here', 'here', 'none']);
    expect(r.notes).toEqual(['2 person(s) already standing here at the cut, as in the shot before']);
  });
  it('someone who left, a walk-on later in the shot and another place keep their entrance', () => {
    const before = standingAfter(scene(HANGAR, [exiting(actor('a1', 'crew-1', 0.4)), actor('a2', 'crew-2', 0.6)]), HANGAR);
    const walk = { ...actor('b3', 'crew-2', 0.6), enter: { atMs: AT_THE_CUT_MS, from: 'left' as const } };
    expect(alreadyHere(scene(HANGAR, [actor('b1', 'crew-1', 0.4), walk]), before, HANGAR).params.actors.map((a) => a.enter)).toEqual([
      { atMs: 0, from: 'none' },
      { atMs: AT_THE_CUT_MS, from: 'left' },
    ]);
    expect(alreadyHere(scene(BASE, [actor('b1', 'crew-2', 0.6)]), before, BASE).notes).toEqual([]);
    expect(alreadyHere(scene(HANGAR, [actor('b1', 'crew-2', 0.6)]), null, HANGAR).notes).toEqual([]);
  });
  it('someone still standing who walks on at the cut, timed by the first word, is there from the first frame (KI-740)', () => {
    const before = standingAfter(scene(HANGAR, [actor('a1', 'crew-1', 0.4), actor('a2', 'crew-2', 0.6)]), HANGAR);
    const r = alreadyHere(scene(HANGAR, [{ ...actor('b1', 'crew-1', 0.4), enter: { atMs: 40, from: 'right' } }, { ...actor('b2', 'crew-2', 0.6), enter: { atMs: AT_THE_CUT_MS - 1, from: 'left' } }]), before, HANGAR);
    expect(r.params.actors.map((a) => a.enter)).toEqual([{ atMs: 0, from: 'here' }, { atMs: 0, from: 'here' }]);
  });
  it('someone still standing who pops up at the first word, 300 ms in, is there from the first frame (KI-740)', () => {
    const before = standingAfter(scene(HANGAR, [actor('a1', 'crew-1', 0.4), actor('a2', 'crew-2', 0.6)]), HANGAR);
    const late = { ...actor('b2', 'crew-2', 0.6), enter: { atMs: 300, from: 'none' as const } };
    const later = { ...actor('b1', 'crew-1', 0.4), enter: { atMs: 2400, from: 'none' as const } };
    const newcomer = { ...actor('b3', 'mechanic', 0.8), enter: { atMs: 300, from: 'none' as const } };
    const r = alreadyHere(scene(HANGAR, [later, late, newcomer]), before, HANGAR);
    expect(r.params.actors.map((a) => a.enter)).toEqual([{ atMs: 0, from: 'here' }, { atMs: 0, from: 'here' }, { atMs: 300, from: 'none' }]);
    expect(r.notes).toEqual(['2 person(s) already standing here at the cut, as in the shot before']);
  });
  it('a cutaway forgets no one (CUT-4): back in the hangar after a shot of the base, the crews are already there', () => {
    let by = standingByPlaceAfter(new Map(), scene(HANGAR, [actor('a1', 'crew-1', 0.4), actor('a2', 'crew-2', 0.6)]), HANGAR);
    by = standingByPlaceAfter(by, scene(BASE, [actor('c1', 'mechanic', 0.5)]), BASE);
    const r = alreadyHere(scene(HANGAR, [actor('b1', 'crew-1', 0.4), actor('b2', 'crew-2', 0.6)]), standingIn(by, HANGAR), HANGAR);
    expect(r.params.actors.map((a) => a.enter.from)).toEqual(['here', 'here']);
  });
  it('someone seen in another place since has left this one; a place no one stands in is forgotten', () => {
    let by = standingByPlaceAfter(new Map(), scene(HANGAR, [actor('a1', 'crew-1', 0.4), actor('a2', 'crew-2', 0.6)]), HANGAR);
    by = standingByPlaceAfter(by, scene(BASE, [actor('c1', 'crew-2', 0.5)]), BASE);
    expect([...(standingIn(by, HANGAR)?.people ?? [])]).toEqual(['crew-1']);
    expect([...(standingIn(by, BASE)?.people ?? [])]).toEqual(['crew-2']);
    by = standingByPlaceAfter(by, scene(HANGAR, [{ ...actor('a1', 'crew-1', 0.4), exit: { atMs: 900, to: 'right' } }]), HANGAR);
    expect(standingIn(by, HANGAR)).toBeNull();
  });
  it('the contract takes "here" for an entrance only', () => {
    const p = scene(HANGAR, [{ ...actor('a1', 'crew-1', 0.4), enter: { atMs: 0, from: 'here' } }]);
    expect(p.actors[0]!.enter.from).toBe('here');
    expect(() => scene(HANGAR, [{ ...actor('a1', 'crew-1', 0.4), exit: { atMs: 10, to: 'here' as never } }])).toThrow();
  });
});
