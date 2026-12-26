import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_NARRATOR, SAY_WHAT_NARRATOR_LIVING } from '@docengine/channel';
import { RenderStageParams, captionBlock, type StageActor, type StageProp, type StageShape } from '@docengine/core';
import { facingAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { continuityFlags } from './continuity.ts';
import { AT_THE_CUT_MS, SPOT_MOVED, VEHICLE_KINDS, alreadyHere, blockingAfter, copiesMatched, copiesNew, faceTheAction, facedInTheEnd, facingThings, heldAtCut, isRoom, keepBlocking, movedHere, placesOf, standWhereNeeded, standingAfter, standingByPlaceAfter, standingIn, vehicleInPicture, vehiclesThatFit } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { headPlaceOf } from './pose-scale.ts';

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

  it('the bank of a river or a canal is no bank with a counter, wherever its words put it', () => {
    // Out in the open, by the river it names.
    for (const words of [
      'Left bank. The left bank of the river with stone steps and willow trees',
      'The banks of the lake. Reeds and a wooden jetty',
      'The river. The bank of a wide river',
      'Far bank. Trees on the far bank, the lake in front of it',
      'A grassy river bank',
    ])
      expect([words, isRoom(words)]).toEqual([words, false]);
    // No word of a place a vehicle stands in ("canal" is none): nothing is said of it, so nothing is left out of it.
    for (const words of ['Canal. A canal bank with a stone path at night', 'A muddy bank. Mud and reeds', 'The right bank']) {
      expect([words, isRoom(words)]).toEqual([words, null]);
    }
    // The bank with money in it is a room as it was, beside a river too, and what else is named still counts.
    for (const words of [
      "The bank's front hall. Marble pillars and a long counter",
      'Bank. The bank by the river, its front hall',
      'A savings bank. Tellers behind glass',
      'Bank of the North. Oak panels',
      'Savings bank. The bank of a small town by the river',
      'The old bar. A bar on the left bank of the river',
      'Two banks. Their vaults',
    ])
      expect([words, isRoom(words)]).toEqual([words, true]);
    expect(isRoom('A street outside a bank. Parked cars')).toBe(false);
    expect(isRoom('The street. The bank across the road')).toBe(false);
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

  it('a picture has the vehicles its reading found in it, the thing its words name of the kind, and where it was not read, what its words have standing in it (KI-803)', () => {
    const words = new Map([['helicopter', 'helicopter']]);
    // Read for its vehicles: what it found is in the picture, whatever the words asked for.
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: new Set(['helicopter']), described: words })).toBe(true);
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: new Set(['helicopter']), described: new Map([['car', 'car']]) })).toBe(true);
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: new Set(['helicopter']) })).toBe(true);
    expect(vehicleInPicture('helicopter', undefined, { painted: new Set(['helicopter']), described: words })).toBe(true);
    // Read, and none found: the painter left it out, or its words were read wrong ("the roof after the helicopter left").
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: new Set(), described: words })).toBe(false);
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: new Set() })).toBe(false);
    // Another thing of the kind is not the one in the picture, though the reading names the kind.
    expect(vehicleInPicture('bus or lorry', 'fire engine', { painted: new Set(['bus or lorry']), described: new Map([['bus or lorry', 'train']]) })).toBe(false);
    expect(vehicleInPicture('bus or lorry', 'fire engine', { painted: undefined, described: new Map([['bus or lorry', 'train']]) })).toBe(false);
    // Words that name any of its kind ("a boat"), or a prop named so: not another thing; the reading decides, else the words.
    const anyBoat = new Map([['boat', 'boat']]);
    expect(vehicleInPicture('boat', 'lifeboat', { painted: new Set(['boat']), described: anyBoat })).toBe(true);
    expect(vehicleInPicture('boat', 'lifeboat', { painted: new Set(), described: anyBoat })).toBe(false);
    expect(vehicleInPicture('boat', 'lifeboat', { painted: undefined, described: anyBoat })).toBe(true);
    expect(vehicleInPicture('boat', 'boat', { painted: new Set(['boat']), described: new Map([['boat', 'lifeboat']]) })).toBe(true);
    expect(vehicleInPicture('boat', 'barge', { painted: new Set(['boat']), described: new Map([['boat', 'lifeboat']]) })).toBe(false);
    // Not read for its vehicles: its words say, for the very thing they name.
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: undefined, described: words })).toBe(true);
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: undefined, described: new Map([['car', 'car']]) })).toBe(false);
    expect(vehicleInPicture('helicopter', 'helicopter', { painted: undefined })).toBe(false);
    expect(vehicleInPicture('helicopter', undefined, { painted: undefined, described: words })).toBe(false);
    // The roof painted with its helicopter, read before it was asked for its vehicles: the story's own is not drawn beside the painted one.
    const things = new Map([[BELL, 'helicopter']]);
    const p = scene(ROOF, [], [prop('p1', BELL, 0.58), prop('p2', SACK, 0.3, 0.08)]);
    const r = vehiclesThatFit(p, { room: false, painted: undefined, vehicles: places.vehicles, things, described: words });
    expect(r.params.props.map((x) => x.id)).toEqual(['p2']);
    expect(r.notes).toEqual(['prop p1 left out: the set already has its helicopter painted in']);
    // Read, with only its glass pyramid found: the story's own stands there.
    expect(vehiclesThatFit(p, { room: false, painted: ['glass pyramid'], vehicles: places.vehicles, things, described: words }).params).toBe(p);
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
    expect(blockingAfter(r.params, before).get('bomb-tech')).toEqual([{ x: 0.8, head: 0.8 }]);
  });

  it('changes nothing in a place seen for the first time', () => {
    const p = scene(HANGAR, [actor('a1', 'crews-1', 0.3)]);
    expect(keepBlocking(p, undefined)).toEqual({ params: p, notes: [] });
  });
});

describe('someone stands from their first shot of a place where a later shot of it needs them (KI-774)', () => {
  const OFFICE = 'cast/sets/set-simple-rkp-office-desk.png';
  const before = blockingAfter(scene(OFFICE, [actor('a1', 'analyst', 0.5), actor('m1', 'masked-man', 0.2), actor('m2', 'masked-man', 0.8)]), undefined);

  it('a shot moved someone standing here at the cut: whoever was held, drawn once and remembered by one spot', () => {
    const next = scene(OFFICE, [actor('b1', 'analyst', 0.36), actor('b2', 'masked-man', 0.75), actor('b3', 'officer', 0.9)]);
    expect([...movedHere(next, before, new Set(['b1', 'b3']))]).toEqual([['analyst', 0.36]]);
    // Not standing here at the cut (walked off earlier, or on later in the shot): anywhere is theirs.
    expect(movedHere(next, before, new Set(['b3'])).size).toBe(0);
    expect(movedHere(next, before, new Set()).size).toBe(0);
    // Moved by less than SPOT_MOVED: not moved.
    expect(movedHere(scene(OFFICE, [actor('b1', 'analyst', 0.5 + SPOT_MOVED / 2)]), before, new Set(['b1'])).size).toBe(0);
    // Two of one drawing remembered by two spots, or drawn twice now: told apart by where they stand (KI-767), never moved here.
    const twice = scene(OFFICE, [actor('b1', 'analyst', 0.3), actor('b2', 'analyst', 0.6)]);
    expect(movedHere(twice, before, new Set(['b1', 'b2'])).size).toBe(0);
    expect(movedHere(scene(OFFICE, [actor('b2', 'masked-man', 0.6)]), before, new Set(['b2'])).size).toBe(0);
    expect(movedHere(next, undefined, new Set(['b1'])).size).toBe(0);
  });

  it('someone new to the place has their first pose\'s head put on the spot; anyone seen here before, or drawn twice, as staged', () => {
    const first = scene(OFFICE, [actor('a1', 'analyst', 0.5), actor('o1', 'officer', 0.8)]);
    const r = standWhereNeeded(first, undefined, new Map([['analyst', 0.36]]));
    expect(r.params.actors.map((a) => a.x)).toEqual([0.36, 0.8]);
    expect(r.notes).toEqual(['1 person(s) stand where a later shot of this place needs them, so it does not move them at its cut (KI-774)']);
    // The head, not the feet: a pose that moves the drawing sideways puts the feet that much the other way.
    const shifted = scene(OFFICE, [{ ...actor('a1', 'analyst', 0.5), poses: [{ atMs: 0, sprite: 'cast/characters/analyst/base.png', dx: 0.1 }] }]);
    const head = standWhereNeeded(shifted, undefined, new Map([['analyst', 0.36]]), (a, q) => ((q.dx ?? 0) * a.height) / 2);
    expect(head.params.actors[0]!.x).toBeCloseTo(0.36 - 0.025, 9);
    // Seen here before: keepBlocking stands them where they stood.
    expect(standWhereNeeded(first, before, new Map([['analyst', 0.36]]))).toEqual({ params: first, notes: [] });
    const twice = scene(OFFICE, [actor('a1', 'analyst', 0.3), actor('a2', 'analyst', 0.7)]);
    expect(standWhereNeeded(twice, undefined, new Map([['analyst', 0.36]]))).toEqual({ params: twice, notes: [] });
    // Already there: nothing to say.
    expect(standWhereNeeded(scene(OFFICE, [actor('a1', 'analyst', 0.36)]), undefined, new Map([['analyst', 0.36]])).notes).toEqual([]);
  });
});

describe('two of one drawing keep their own spots (KI-767)', () => {
  const spots = (...xs: number[]) => xs.map((x) => ({ x }));
  const match = (copies: number[], at: number[]) => {
    const p = scene(HANGAR, copies.map((x, i) => actor(`m${i}`, 'masked-man', x)));
    const m = copiesMatched(p, new Map([['masked-man', spots(...at)]]));
    return copies.map((_, i) => m.get(`m${i}`) ?? null);
  };

  it('matches each copy to the spot of the copy it is: in order, the least moved; one copy and one spot always', () => {
    expect(match([0.9], [0.1])).toEqual([0]);
    expect(match([0.75, 0.25], [0.3, 0.7])).toEqual([1, 0]);
    // One more than stood here: the one furthest from both spots is new. One fewer: the spot nearer is theirs.
    expect(match([0.1, 0.32, 0.68], [0.3, 0.7])).toEqual([null, 0, 1]);
    expect(match([0.6], [0.3, 0.7])).toEqual([1]);
    // No spots for them, or none of them: nothing.
    expect(copiesMatched(scene(HANGAR, [actor('c1', 'crews-1', 0.5)]), new Map([['masked-man', spots(0.3)]])).size).toBe(0);
    expect(copiesMatched(scene(HANGAR, [actor('c1', 'crews-1', 0.5)]), undefined).size).toBe(0);
  });

  it("a cut back to the place stands each copy where it stood, not both on one spot (render 4's SH040 and SH058)", () => {
    const first = scene(HANGAR, [actor('m1', 'masked-man', 0.3), actor('m2', 'masked-man', 0.7), actor('c1', 'crews-1', 0.5)]);
    const before = blockingAfter(first, undefined);
    expect(before.get('masked-man')).toEqual([
      { x: 0.3, head: 0.3 },
      { x: 0.7, head: 0.7 },
    ]);
    const again = scene(HANGAR, [actor('n1', 'masked-man', 0.75), actor('n2', 'masked-man', 0.25), actor('n3', 'crews-1', 0.45)]);
    const r = keepBlocking(again, before);
    expect(r.params.actors.map((a) => a.x)).toEqual([0.7, 0.3, 0.5]);
    expect(r.notes).toEqual(['3 person(s) kept where they stood when the story was last in this place']);
    // A third masked man is new to the place: he keeps the spot staged for him, and comes on as a newcomer does.
    const three = scene(HANGAR, [
      { ...actor('n1', 'masked-man', 0.1), enter: { atMs: 200, from: 'none' } },
      { ...actor('n2', 'masked-man', 0.32), enter: { atMs: 200, from: 'none' } },
      { ...actor('n3', 'masked-man', 0.68), enter: { atMs: 200, from: 'none' } },
    ]);
    expect(keepBlocking(three, before).params.actors.map((a) => a.x)).toEqual([0.1, 0.3, 0.7]);
    const fresh = copiesNew(three, before);
    expect([...fresh]).toEqual(['n1']);
    const standing = standingIn(standingByPlaceAfter(new Map(), first, HANGAR), HANGAR);
    const stayed = alreadyHere(three, standing, HANGAR, fresh);
    expect(stayed.params.actors.map((a) => a.enter)).toEqual([
      { atMs: 200, from: 'none' },
      { atMs: 0, from: 'here' },
      { atMs: 0, from: 'here' },
    ]);
    expect([...heldAtCut(stayed.params, standing, HANGAR, fresh)]).toEqual(['n2', 'n3']);
  });

  it('the scene builder: back on the roof, the two masked men each on his own spot, not both on one beside the pilot (render 4, SH031 to SH040)', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + 3000, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const scenes = [
      planned('SH030', 0, scene(ROOF, [actor('a1', 'the-pilot', 0.66), actor('a2', 'masked-man', 0.85)])),
      planned('SH031', 3000, scene(ROOF, [actor('b1', 'masked-man', 0.38), actor('b2', 'masked-man', 0.58), actor('b3', 'the-pilot', 0.8)])),
      planned('SH040', 6000, scene(ROOF, [actor('c1', 'masked-man', 0.38), actor('c2', 'masked-man', 0.53), actor('c3', 'the-pilot', 0.82)])),
    ];
    const all = new Set(scenes.flatMap((s) => [(s.params as RenderStageParams).set.background!, ...(s.params as RenderStageParams).actors.map((a) => a.poses[0]!.sprite)]));
    const built = buildScenes({ planned: scenes, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', places: { rooms: new Map([[ROOF, false]]), vehicles: new Map() } });
    const at = (i: number) => (built.final[i]!.params as RenderStageParams).actors.map((a) => [a.poses[0]!.sprite.split('/')[2], a.x]).sort((u, v) => (u[1] as number) - (v[1] as number));
    // The one masked man of SH030 is the one nearer his spot; the other is new to the roof and keeps his own.
    expect(at(1)).toEqual([
      ['masked-man', 0.38],
      ['the-pilot', 0.66],
      ['masked-man', 0.85],
    ]);
    expect(at(2)).toEqual(at(1));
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
  it('someone who left keeps their entrance, popping up or walking on later; another place keeps everyone\'s', () => {
    const before = standingAfter(scene(HANGAR, [exiting(actor('a1', 'crew-1', 0.4)), exiting(actor('a2', 'crew-2', 0.6)), actor('a3', 'mechanic', 0.8)]), HANGAR);
    const walk = { ...actor('b2', 'crew-2', 0.6), enter: { atMs: AT_THE_CUT_MS, from: 'left' as const } };
    expect(alreadyHere(scene(HANGAR, [actor('b1', 'crew-1', 0.4), walk]), before, HANGAR).params.actors.map((a) => a.enter)).toEqual([
      { atMs: 0, from: 'none' },
      { atMs: AT_THE_CUT_MS, from: 'left' },
    ]);
    expect(alreadyHere(scene(BASE, [actor('b1', 'mechanic', 0.8)]), before, BASE).notes).toEqual([]);
    expect(alreadyHere(scene(HANGAR, [actor('b1', 'mechanic', 0.8)]), null, HANGAR).notes).toEqual([]);
  });
  it('someone still standing at the cut whom the shot walks on later had no time to walk off: there from the first frame (KI-815)', () => {
    const before = standingAfter(scene(HANGAR, [actor('a1', 'crew-1', 0.4), actor('a2', 'crew-2', 0.6)]), HANGAR);
    const walk = { ...actor('b1', 'crew-1', 0.4), enter: { atMs: AT_THE_CUT_MS, from: 'left' as const } };
    const latest = { ...actor('b2', 'crew-2', 0.6), enter: { atMs: 2400, from: 'right' as const } };
    const newcomer = { ...actor('b3', 'mechanic', 0.8), enter: { atMs: 1200, from: 'left' as const } };
    const r = alreadyHere(scene(HANGAR, [walk, latest, newcomer]), before, HANGAR);
    expect(r.params.actors.map((a) => a.enter)).toEqual([{ atMs: 0, from: 'here' }, { atMs: 0, from: 'here' }, { atMs: 1200, from: 'left' }]);
    expect(r.notes).toEqual([
      '2 person(s) already standing here at the cut, as in the shot before',
      `2 of them staged to come on ${AT_THE_CUT_MS} ms or more into the shot: still standing here at the cut (no time to walk off in the shot before), so there from its first frame (KI-815)`,
    ]);
  });
  it('someone kept on from the first frame opens as they came on: what the shot staged for them before their entrance was never seen (KI-815)', () => {
    const before = standingAfter(scene(HANGAR, [actor('a1', 'crew-1', 0.4)]), HANGAR);
    const pose = (key: string) => `cast/characters/crew-1/${key}.png`;
    const walk: StageActor = {
      ...actor('b1', 'crew-1', 0.4),
      enter: { atMs: 1100, from: 'left' },
      poses: [
        { atMs: 0, sprite: pose('holding-the-phone') },
        { atMs: 400, sprite: pose('base') },
        { atMs: 1100, sprite: pose('shrug') },
        { atMs: 2000, sprite: pose('pointing') },
      ],
      flip: true,
      turns: [500, 1500],
      hops: [200, 1100, 1800],
      talk: [[300, 900]],
    };
    const [r] = alreadyHere(scene(HANGAR, [walk]), before, HANGAR).params.actors;
    // In the pose they came on in from the first frame, those after it as staged.
    expect(r!.poses).toEqual([
      { atMs: 0, sprite: pose('shrug') },
      { atMs: 2000, sprite: pose('pointing') },
    ]);
    // Facing as they came on (turned once by then), turning later as staged.
    expect([r!.flip, r!.turns]).toEqual([undefined, [1500]]);
    expect([0, 1499, 1500].map((t) => facingAt(r!, t))).toEqual([facingAt(walk, 1100), facingAt(walk, 1100), facingAt(walk, 1500)]);
    // No hop from before they came on; their line stays: they are here, talking.
    expect([r!.hops, r!.talk, r!.enter]).toEqual([[1100, 1800], [[300, 900]], { atMs: 0, from: 'here' }]);
    // Facing the other way by then: flipped from the first frame.
    expect(alreadyHere(scene(HANGAR, [{ ...walk, flip: false }]), before, HANGAR).params.actors[0]!.flip).toBe(true);
    // Nothing staged before their entrance that a viewer would have missed: all as staged.
    const plain: StageActor = { ...walk, poses: [{ atMs: 0, sprite: pose('shrug') }, { atMs: 2000, sprite: pose('pointing') }], turns: [1500], hops: [1100] };
    expect(alreadyHere(scene(HANGAR, [plain]), before, HANGAR).params.actors[0]).toEqual({ ...plain, enter: { atMs: 0, from: 'here' } });
  });
  it('says when the shot has each of those it keeps on come on, for keepPosing to time the pose they come on in by (KI-818)', () => {
    const before = standingAfter(scene(HANGAR, [actor('a1', 'crew-1', 0.4), actor('a2', 'crew-2', 0.6), actor('a3', 'mechanic', 0.8), actor('a4', 'pilot', 0.2)]), HANGAR);
    const pops = { ...actor('b1', 'crew-1', 0.4), enter: { atMs: 1750, from: 'none' as const } };
    const walks = { ...actor('b2', 'crew-2', 0.6), enter: { atMs: 40, from: 'right' as const } };
    const fromTheCut = actor('b3', 'mechanic', 0.8);
    const there = { ...actor('b4', 'pilot', 0.2), enter: { atMs: 0, from: 'here' as const } };
    const newcomer = { ...actor('b5', 'guard', 0.9), enter: { atMs: 900, from: 'left' as const } };
    const r = alreadyHere(scene(HANGAR, [pops, walks, fromTheCut, there, newcomer]), before, HANGAR);
    // Each kept on from after the first frame, at their entrance's time; no one on from the cut, already here, or new.
    expect([...r.cues]).toEqual([
      ['b1', 1750],
      ['b2', 40],
    ]);
    // A copy of a person new to the place keeps its entrance; another place, or no one standing here: no cues.
    expect([...alreadyHere(scene(HANGAR, [pops]), before, HANGAR, new Set(['b1'])).cues]).toEqual([]);
    expect([...alreadyHere(scene(BASE, [pops]), before, BASE).cues]).toEqual([]);
    expect([...alreadyHere(scene(HANGAR, [pops]), null, HANGAR).cues]).toEqual([]);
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

describe('someone looking at a thing or pointing to it faces it (KI-983)', () => {
  const PHONE = 'cast/props/orange-mobile-phone.png';
  const DOMINO = 'cast/props/domino-tile.png';
  const SCREEN = 'cast/props/computer-screen.png';
  const MS = 4000;
  /** How each person faces at the end of the scene once everyone faces the action: true is to the left (drawings face right). */
  const facing = (p: RenderStageParams, o: { about?: ReadonlySet<string>; danger?: ReadonlyMap<string, number>; held?: ReadonlySet<string>; seated?: (sprite: string) => boolean } = {}) =>
    faceTheAction(p, MS, o.held ?? new Set(), o.seated, new Map([...facingThings(p, o.about), ...(o.danger ?? [])])).params.actors.map((a) => facingAt(a, MS));
  const without = (p: RenderStageParams) => faceTheAction(p, MS, new Set()).params.actors.map((a) => facingAt(a, MS));

  it('a man drawn tapping, two phones on his right: alone, he faced the middle of the frame, with his back to them', () => {
    const p = scene(BASE, [actor('a1', 'technician', 0.52, 'tapping')], [prop('p1', PHONE, 0.75, 0.1), prop('p2', PHONE, 0.81, 0.1)]);
    expect(without(p)).toEqual([true]);
    expect([...facingThings(p)]).toEqual([['a1', 0.75]]);
    expect(facing(p)).toEqual([false]);
    // The things on the left: he faces left, from the left of the middle too.
    const left = scene(BASE, [actor('a1', 'technician', 0.45, 'looking-down')], [prop('p1', PHONE, 0.2, 0.1)]);
    expect(without(left)).toEqual([false]);
    expect(facing(left)).toEqual([true]);
  });

  it('things on both sides, one at their feet, or none: nobody turns', () => {
    const both = scene(BASE, [actor('a1', 'technician', 0.52, 'pointing')], [prop('p1', PHONE, 0.2, 0.1), prop('p2', PHONE, 0.8, 0.1)]);
    const feet = scene(BASE, [actor('a1', 'technician', 0.52, 'pointing')], [prop('p1', PHONE, 0.58, 0.1), prop('p2', PHONE, 0.8, 0.1)]);
    const none = scene(BASE, [actor('a1', 'technician', 0.52, 'pointing')]);
    for (const p of [both, feet, none]) {
      expect([...facingThings(p)]).toEqual([]);
      expect(facing(p)).toEqual(without(p));
    }
  });

  it('someone who talks in the shot, or whose drawings name no such thing, faces as before', () => {
    const things = [prop('p1', PHONE, 0.8, 0.1)];
    const talker: StageActor = { ...actor('a1', 'technician', 0.52, 'pointing'), talk: [[500, 1500]] };
    for (const who of [talker, actor('a1', 'technician', 0.52), actor('a1', 'technician', 0.52, 'looking-around'), actor('a1', 'technician', 0.52, 'looking-away')]) {
      const p = scene(BASE, [who], things);
      expect(facingThings(p).size, who.poses[0]!.sprite).toBe(0);
      expect(facing(p)).toEqual(without(p));
    }
  });

  it('only what stands in the picture counts: not a thing in a thought bubble, on a shape, in the air, out of the frame, gone small, or in hand somewhere in the shot', () => {
    const who = [actor('a1', 'technician', 0.52, 'looking-at-it')];
    const bubble: StageShape = { id: 's1', kind: 'bubble', x: 0.8, y: 0.3, w: 0.3, h: 0.3, atMs: 0, rotationKeys: [], zIndex: 5 };
    const thing = prop('p1', PHONE, 0.8, 0.1);
    const cases: [string, RenderStageParams][] = [
      ['in a bubble', { ...scene(BASE, who, [{ ...thing, keys: [{ atMs: 0, x: 0.8, y: 0.3 }] }]), shapes: [bubble] }],
      ['on a shape', { ...scene(BASE, who), props: [{ ...thing, attachTo: 's1' }], shapes: [{ ...bubble, x: 0.3 }] }],
      ['in the air', scene(BASE, who, [{ ...thing, placement: 'flies', keys: [{ atMs: 0, x: 0.8, y: 0.2 }] }])],
      ['out of the frame', scene(BASE, who, [{ ...thing, placement: 'moves', keys: [{ atMs: 0, x: 0.8, y: 0.9 }, { atMs: 900, x: 1.2, y: 0.9 }] }])],
      ['gone small', scene(BASE, who, [{ ...thing, placement: 'moves', keys: [{ atMs: 0, x: 0.8, y: 0.9 }, { atMs: 900, x: 0.8, y: 0.9, scale: 0 }] }])],
      ['in hand', scene(BASE, [actor('a1', 'technician', 0.52, 'looking'), { ...actor('a2', 'officer', 0.3, 'holding-phone') }], [thing])],
    ];
    for (const [why, p] of cases) expect(facingThings(p, new Set([PHONE])).size, why).toBe(0);
    expect(facingThings(scene(BASE, who, [thing])).size).toBe(1);
  });

  it('among others a look that names nothing turns no one from the group; one that names the thing, or in a shot about it, does', () => {
    const two = (pose: string) => scene(BASE, [actor('a1', 'technician', 0.52, pose), actor('a2', 'officer', 0.2)], [prop('p1', DOMINO, 0.8, 0.1)]);
    expect(facingThings(two('looking')).size).toBe(0);
    expect(facing(two('looking'))).toEqual([true, false]);
    expect([...facingThings(two('looking-at-domino'))]).toEqual([['a1', 0.8]]);
    expect(facing(two('looking-at-domino'))).toEqual([false, false]);
    expect([...facingThings(two('looking'), new Set([DOMINO]))]).toEqual([['a1', 0.8]]);
    // A thing drawn in their hands is not looked for on the floor.
    expect(facingThings(two('tapping-domino')).size).toBe(0);
    // The thing their own drawing names, before the one the shot is about.
    const named = scene(BASE, [actor('a1', 'technician', 0.5, 'pointing-at-domino')], [prop('p1', DOMINO, 0.8, 0.1), prop('p2', PHONE, 0.2, 0.1)]);
    expect([...facingThings(named, new Set([PHONE]))]).toEqual([['a1', 0.8]]);
  });

  it('someone drawn turned to a person, or to something that is not standing there, is not turned to what is', () => {
    // The words name the helicopter: the guard pointing at the robber turned his back on him for it.
    const JET = 'cast/props/police-helicopter.png';
    const about = new Set([JET]);
    const two = (pose: string) =>
      scene(HANGAR, [actor('a1', 'guard', 0.5, pose), actor('a2', 'robber', 0.22)], [prop('p1', JET, 0.8)]);
    for (const pose of ['pointing-at-robber', 'staring-at-robber', 'looking-at-robber', 'point-with-stick-at-robber']) {
      expect(facingThings(two(pose), about).size, pose).toBe(0);
      expect(facing(two(pose), { about }), pose).toEqual([true, false]);
    }
    expect(facing(two('pointing'), { about })).toEqual([false, false]);
    // One look at the robber among looks that name nothing is as much.
    const both = two('pointing');
    both.actors[0]!.poses.push({ atMs: 2000, sprite: 'cast/characters/guard/looking-at-robber.png' });
    expect(facingThings(both, about).size).toBe(0);
    // Alone beside a box: his watch, the camera, the sky and a side are not the box.
    const BOX = 'cast/props/cash-box.png';
    const alone = (pose: string) => scene(BASE, [actor('a1', 'guard', 0.35, pose)], [prop('p1', BOX, 0.15, 0.1)]);
    const elsewhere = 'looking-at-watch looking-at-camera looking-up-at-sky pointing-up pointing-right facing-camera';
    for (const pose of elsewhere.split(' ')) {
      expect(facingThings(alone(pose)).size, pose).toBe(0);
      expect(facing(alone(pose)), pose).toEqual([false]);
    }
    expect(facing(alone('looking-down'))).toEqual([true]);
  });

  it('a danger beside them wins', () => {
    const p = scene(BASE, [actor('a1', 'technician', 0.52, 'pointing')], [prop('p1', PHONE, 0.8, 0.1)]);
    expect(facing(p)).toEqual([false]);
    expect(facing(p, { danger: new Map([['a1', 0.1]]) })).toEqual([true]);
  });

  /** A man at 0.6 beside an officer at 0.35, a thing at 0.85, and the man's drawings. */
  const beside = (poses: [number, string][], man: Partial<StageActor> = {}) => {
    const drawn = poses.map(([atMs, pose]) => ({ atMs, sprite: `cast/characters/technician/${pose}.png` }));
    const them = [{ ...actor('a1', 'technician', 0.6), poses: drawn, ...man }, actor('a2', 'officer', 0.35)];
    return scene(BASE, them, [prop('p1', DOMINO, 0.85, 0.1)]);
  };

  it('someone who looks at it only later in the shot faces the group until then, and turns to it with that drawing', () => {
    const end = beside([[0, 'base'], [3400, 'pointing-at-domino']]);
    expect([...facingThings(end)]).toEqual([['a1', { x: 0.85, fromMs: 3400 }]]);
    const man = (p: RenderStageParams, held: string[] = []) => faceTheAction(p, MS, new Set(held), undefined, facingThings(p)).params.actors[0]!;
    // He stood with his back to the officer from the first frame for a gesture of the last 0.6 s.
    expect([0, 3399, 3400, MS].map((t) => facingAt(man(end), t))).toEqual([true, true, false, false]);
    expect(man(end).turns).toEqual([3400]);
    expect(man(end).poses).toEqual(end.actors[0]!.poses);
    // It is the drawing he opens in: from the first frame, as ever.
    const opens = beside([[0, 'pointing-at-domino'], [2000, 'base']]);
    expect([...facingThings(opens)]).toEqual([['a1', 0.85]]);
    expect([0, MS].map((t) => facingAt(man(opens), t))).toEqual([false, false]);
    // Alone he turns his back on nobody: from the first frame too.
    const alone = { ...end, actors: [end.actors[0]!] };
    expect([...facingThings(alone)]).toEqual([['a1', 0.85]]);
    expect([0, MS].map((t) => facingAt(man(alone), t))).toEqual([false, false]);
  });

  it('such a turn waits until they stand where they will, takes the place of one to the group just before it, and is left out just before the end', () => {
    const turns = (p: RenderStageParams, held: string[] = []) => {
      const a = faceTheAction(p, MS, new Set(held), undefined, facingThings(p)).params.actors[0]!;
      return { opens: facingAt(a, 0) ? 'left' : 'right', turns: a.turns ?? [] };
    };
    const at = (ms: number): [number, string][] => [[0, 'base'], [ms, 'pointing-at-domino']];
    // Still facing right from the shot before: to the officer a moment in, back to the thing as he points.
    const here: Partial<StageActor> = { enter: { atMs: 0, from: 'here' } };
    expect(turns(beside(at(2400), here), ['a1'])).toEqual({ opens: 'right', turns: [300, 2400] });
    // The two turns too near each other: he stays facing the thing.
    expect(turns(beside(at(900), here), ['a1'])).toEqual({ opens: 'right', turns: [] });
    // Walking on from the right he faces left, and points before he has arrived: he turns as he does.
    const arrives = turns(beside(at(500), { enter: { atMs: 0, from: 'right' } }));
    expect(arrives.opens).toBe('left');
    expect(arrives.turns).toHaveLength(1);
    expect(arrives.turns[0]).toBeGreaterThan(500);
    // In the last moment of the shot, or as he sets off to walk off by the left: he stays as he was.
    expect(turns(beside(at(3800)))).toEqual({ opens: 'left', turns: [] });
    expect(turns(beside(at(2900), { exit: { atMs: 3000, to: 'left' } }))).toEqual({ opens: 'left', turns: [] });
  });

  it('a danger he is kept back from is faced from the first frame, whatever he looks at later', () => {
    const p = beside([[0, 'base'], [2000, 'pointing-at-domino']]);
    const toward = new Map([...facingThings(p), ['a1', 0.1] as const]);
    const a = faceTheAction(p, MS, new Set(), undefined, toward).params.actors[0]!;
    expect([0, 2000, MS].map((t) => facingAt(a, t))).toEqual([true, true, true]);
  });

  it('where everything lies in the end tells whom it did turn, who has the thing at their back, and whom to face again', () => {
    const at = (x: number, flip: boolean, o: Partial<StageActor> = {}) =>
      scene(BASE, [{ ...actor('a1', 'technician', 0.5, 'pointing-at-domino'), flip, ...o }, actor('a2', 'officer', 0.3)], [prop('p1', DOMINO, x, 0.1)]);
    const did = (to: number | null, turned: boolean, danger = false) => ({
      people: new Set(['a1', 'a2']),
      toward: new Map(to === null ? [] : [['a1', to] as const]),
      turned: new Set(turned ? ['a1'] : []),
      dangers: new Map(danger ? [['a1', 0.1] as const] : []),
    });
    const told = (p: RenderStageParams, d: ReturnType<typeof did>) => {
      const { right, back, astray } = facedInTheEnd(p, MS, d);
      return { right: right.length, back: back.length, astray: astray.length };
    };
    // Faced left to where it was staged; it lies on his right.
    expect(told(at(0.75, true), did(0.4, true))).toEqual({ right: 0, back: 1, astray: 1 });
    expect([...facedInTheEnd(at(0.75, true), MS, did(0.4, true)).toward]).toEqual([['a1', 0.75]]);
    // Where he was faced to, turned for it or facing it with the group.
    expect(told(at(0.75, false), did(0.7, true))).toEqual({ right: 1, back: 0, astray: 0 });
    expect(told(at(0.75, false), did(0.7, false))).toEqual({ right: 0, back: 0, astray: 0 });
    // On neither side of him as staged, on his right now: astray only where he faces away.
    expect(told(at(0.75, true), did(null, false))).toEqual({ right: 0, back: 1, astray: 1 });
    expect(told(at(0.75, false), did(null, false))).toEqual({ right: 0, back: 0, astray: 0 });
    // At his feet now: he turned from the group for nothing.
    expect(told(at(0.55, false), did(0.75, true))).toEqual({ right: 0, back: 0, astray: 1 });
    expect(told(at(0.55, false), did(0.75, false))).toEqual({ right: 0, back: 0, astray: 0 });
    // Told of it already and with no time to turn: said, but facing him again would change nothing.
    expect(told(at(0.75, true), did(0.75, false))).toEqual({ right: 0, back: 1, astray: 0 });
    // Before he walks off the other way he faced it.
    expect(told(at(0.75, false, { exit: { atMs: 3000, to: 'left' }, turns: [3000] }), did(0.75, true))).toEqual({ right: 1, back: 0, astray: 0 });
    // A danger turned him: nothing is said of the thing.
    expect(told(at(0.75, true), did(0.4, false, true))).toEqual({ right: 0, back: 0, astray: 0 });
    // Someone added since, to walk off after the cut, is not asked about, and he is still alone.
    const p = at(0.75, true);
    p.actors[0]!.poses[0]!.sprite = 'cast/characters/technician/pointing.png';
    expect(told(p, did(0.4, true))).toEqual({ right: 0, back: 0, astray: 1 });
    expect(told(p, { ...did(0.4, true), people: new Set(['a1']) })).toEqual({ right: 0, back: 1, astray: 1 });
  });

  it('someone seated since the shot before does not turn on their chair for it; one standing there turns a moment in', () => {
    const sitter = actor('a1', 'technician', 0.52, 'seated-looking-at-screen');
    const at = (flip: boolean) =>
      scene(BASE, [{ ...sitter, enter: { atMs: 0, from: 'here' }, flip }], [prop('p1', SCREEN, 0.8, 0.1)]);
    const turns = (p: RenderStageParams, seated: (sprite: string) => boolean) => faceTheAction(p, MS, new Set(['a1']), seated, facingThings(p)).params.actors[0]!.turns ?? [];
    expect(facingThings(at(true)).size).toBe(1);
    expect(turns(at(true), () => true)).toEqual([]);
    expect(turns(at(true), () => false)).toHaveLength(1);
    // Drawn on a seat at any time of the shot, they are not turned to it at all.
    const isSeated = (sprite: string) => sprite.includes('seated');
    expect(facingThings(at(true), undefined, isSeated).size).toBe(0);
    const sits = at(true);
    sits.actors[0]!.poses.unshift({ atMs: 0, sprite: 'cast/characters/technician/looking-at-screen.png' });
    sits.actors[0]!.poses[1]!.atMs = 2000;
    expect(facingThings(sits, undefined, isSeated).size).toBe(0);
    expect(facingThings(sits, undefined, () => false).size).toBe(1);
  });

  const NOTE = "1 person(s) face the thing they look at or point to, not the group's middle (KI-983)";
  const AT_THEIR_BACK = '1 person(s) have their back to the thing they look at or point to (KI-983)';
  /** "Say What?"'s captions and narrator: the captions over x 0.25 to 0.75 at the feet, he in the corner left of them. */
  const LIVING = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING };
  const ON_SCREEN = { captions: captionBlock(SAY_WHAT_CAPTION_LOOK), narrator: { height: LIVING.height, scale: LIVING.scale, bleed: LIVING.bleed } };
  /** Shots of 4 s in one place through the scene builder. */
  const build = (shots: RenderStageParams[], seated?: (sprite: string) => boolean, more: Partial<Parameters<typeof buildScenes>[0]> = {}) => {
    const plain = { template: 'stage' as const, source: 'choreography' as const, notes: [], needs: [], fallback: null };
    const planned = shots.map((params, i): PlannedScene => {
      const id = `SH00${i + 1}`;
      return { ...plain, id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, params, fallbackReasons: [] };
    });
    const run = { has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000 };
    const places = { rooms: new Map(), vehicles: new Map() };
    return buildScenes({ planned, ...run, motion: 'cartoon', places, ...(seated ? { seated } : {}), ...more });
  };
  /** What a shot shows of a man pointing at a thing in it: where he and it end, the way he faces then, and its notes. */
  const shown = (built: ReturnType<typeof build>, i = 0) => {
    const p = built.final[i]!.params as RenderStageParams;
    const man = p.actors.find((a) => a.id === 'a1')!;
    return { x: man.x, thing: p.props[0]!.keys.at(-1)!.x, faces: facingAt(man, MS) ? 'left' : 'right', notes: built.reports[i]!.notes };
  };

  it('in the scene builder, with a note', () => {
    const phones = [prop('p1', PHONE, 0.75, 0.1), prop('p2', PHONE, 0.81, 0.1)];
    const built = build([scene(BASE, [actor('a1', 'technician', 0.52, 'tapping')], phones)]);
    expect(facingAt((built.final[0]!.params as RenderStageParams).actors[0]!, MS)).toBe(false);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining([NOTE]));
  });

  /** Which way the man of a shot faces, from its first frame to its last, and whether a note tells of the thing. */
  const turning = (built: ReturnType<typeof build>, i = 0) => {
    const man = (built.final[i]!.params as RenderStageParams).actors.find((a) => a.id === 'a1')!;
    const told = built.reports[i]!.notes.some((n) => n === NOTE || n === AT_THEIR_BACK);
    return { ways: [0, MS].map((ms) => (facingAt(man, ms) ? 'mirrored' : 'as drawn')), told };
  };
  const known = (...poses: string[]) => ({ facingKnown: (sprite: string) => poses.some((pose) => sprite.endsWith(`/${pose}.png`)) });
  const MIRRORED = { ways: ['mirrored', 'mirrored'], told: false };

  it("story 1's man is drawn looking left, and nothing says so: he is left as he was, looking at his phones on his right", () => {
    // SH044: his drawing (tapping-domino) looks left, with no record of it. The group's rule mirrors him, past the
    // middle of the frame, and so he looks right, at the phones. Turned to them as if drawn looking right, he stood the
    // whole shot with his back to them.
    const phones = [prop('p1', PHONE, 0.75, 0.1), prop('p2', PHONE, 0.81, 0.1)];
    const shot = (...poses: string[]) => {
      const drawn = poses.map((pose, k) => ({ atMs: k * 1500, sprite: `cast/characters/technician/${pose}.png` }));
      return [scene(BASE, [{ ...actor('a1', 'technician', 0.52), poses: drawn }], phones)];
    };
    expect(turning(build(shot('tapping'), undefined, known()))).toEqual(MIRRORED);
    // Its check recorded the way it looks (it is mirrored to look right as it is fetched, KI-982), or the story is a
    // new one: he is turned to them.
    const turned = { ways: ['as drawn', 'as drawn'], told: true };
    expect(turning(build(shot('tapping'), undefined, known('tapping')))).toEqual(turned);
    expect(turning(build(shot('tapping')))).toEqual(turned);
    // Every drawing he looks at something in has to be known: one that is not would show his back.
    expect(turning(build(shot('tapping', 'pointing'), undefined, known('tapping')))).toEqual(MIRRORED);
    expect(turning(build(shot('tapping', 'pointing'), undefined, known('tapping', 'pointing')))).toEqual(turned);
    // One he looks at nothing in is asked nothing of.
    expect(turning(build(shot('base', 'pointing'), undefined, known('pointing')))).toEqual(turned);
  });

  it('nor beside others, seated, or once the captions have moved the thing; what else turns people still does', () => {
    const officer = actor('a2', 'officer', 0.35);
    const points = (o: Partial<StageActor> = {}) => ({ ...actor('a1', 'technician', 0.6, 'pointing-at-domino'), ...o });
    const [unknown, knows] = [known(), known('pointing-at-domino')];
    const beside = [scene(BASE, [points(), officer], [prop('p1', DOMINO, 0.85, 0.1)])];
    expect(turning(build(beside, undefined, unknown))).toEqual(MIRRORED);
    expect(turning(build(beside, undefined, knows))).toEqual({ ways: ['as drawn', 'as drawn'], told: true });
    // The captions put it on his other side after everyone was faced: no second look turns him, and no note says he
    // has his back to it, which nobody knows.
    const moved = [scene(BASE, [points(), officer], [prop('p1', DOMINO, 0.5, 0.1)])];
    expect(turning(build(moved, undefined, { ...ON_SCREEN, ...unknown }))).toEqual(MIRRORED);
    expect(turning(build(moved, undefined, { ...ON_SCREEN, ...knows })).ways).toEqual(['as drawn', 'as drawn']);
    // Seated, he stays as he sits though his drawing is known.
    expect(turning(build(beside, (sprite) => sprite.includes('pointing'), knows))).toEqual(MIRRORED);
    // He faces the officer on his other side, and turns the way he walks off, whatever is known of his drawing.
    const right = [scene(BASE, [points({ x: 0.3 }), { ...officer, x: 0.6 }], [prop('p1', DOMINO, 0.12, 0.1)])];
    expect(turning(build(right, undefined, unknown))).toEqual({ ways: ['as drawn', 'as drawn'], told: false });
    const leaves = [scene(BASE, [points({ exit: { atMs: 2500, to: 'right' } }), officer], [prop('p1', DOMINO, 0.85, 0.1)])];
    expect(turning(build(leaves, undefined, unknown)).ways).toEqual(['mirrored', 'as drawn']);
  });

  it('the note is only for someone the thing turned another way than they faced already', () => {
    const built = build([scene(BASE, [actor('a1', 'technician', 0.3, 'pointing')], [prop('p1', PHONE, 0.8, 0.1)])]);
    expect(facingAt((built.final[0]!.params as RenderStageParams).actors[0]!, MS)).toBe(false);
    expect(built.reports[0]!.notes).not.toEqual(expect.arrayContaining([NOTE]));
  });

  it('faces it where it lies in the end: on "Say What?" the captions step moves it to his other side after he was faced to it', () => {
    const points = (x: number) => actor('a1', 'technician', x, 'pointing-at-domino');
    const alone = shown(build([scene(BASE, [points(0.5)], [prop('p1', DOMINO, 0.4, 0.1)])], undefined, ON_SCREEN));
    const officer = actor('a2', 'officer', 0.35);
    const two = shown(build([scene(BASE, [points(0.6), officer], [prop('p1', DOMINO, 0.5, 0.1)])], undefined, ON_SCREEN));
    for (const s of [alone, two]) {
      expect(s.thing).toBeGreaterThan(s.x + 0.08);
      expect(s.faces).toBe('right');
      expect(s.notes).not.toContain(AT_THEIR_BACK);
      expect(s.notes.filter((n) => n.includes('moved out from under the captions'))).toHaveLength(1);
    }
    // The note tells what the rule did there: alone at the middle he faced right without it, beside the officer left.
    expect(alone.notes).not.toContain(NOTE);
    expect(two.notes).toContain(NOTE);
  });

  it('wherever he stands and it is staged, with the captions and the narrator or without, alone or not', () => {
    const wrong: string[] = [];
    for (const screen of [{}, ON_SCREEN]) {
      for (const man of [0.35, 0.45, 0.55, 0.65, 0.75]) {
        for (const thing of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
          for (const officer of [[], [actor('a2', 'officer', man > 0.5 ? man - 0.25 : man + 0.25)]]) {
            const them = [actor('a1', 'technician', man, 'pointing-at-domino'), ...officer];
            const s = shown(build([scene(BASE, them, [prop('p1', DOMINO, thing, 0.1)])], undefined, screen));
            const off = Math.abs(s.thing - s.x) > 0.08 && s.faces !== (s.thing < s.x ? 'left' : 'right');
            if (off || s.notes.includes(AT_THEIR_BACK)) wrong.push(`${man} ${thing} ${them.length} ${s.faces}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('and where the shot the thing rests ahead of has it from its first frame (KI-880)', () => {
    // The next shot of the place opens on a thing its own captions step moves: the place's copy goes with it.
    const man = actor('a1', 'technician', 0.5, 'pointing-at-domino');
    const built = build([scene(BASE, [man]), scene(BASE, [man], [prop('p1', DOMINO, 0.4, 0.1)])], undefined, ON_SCREEN);
    for (const s of [shown(built, 0), shown(built, 1)]) {
      expect(s.thing).toBeGreaterThan(s.x + 0.08);
      expect(s.faces).toBe('right');
    }
    expect(shown(built, 0).thing).toBe(shown(built, 1).thing);
  });

  it('not where turning him to it would have someone pop up from nothing: he keeps his back to it, and the note says so', () => {
    // Drawn pointing, he reaches out to one side of his head: turned round, he takes the room the officer came on by.
    const aspect = (sprite: string) => (sprite.includes('pointing') ? 0.62 : sprite.includes('characters') ? 0.4 : 1);
    const poseHead = (sprite: string) => (sprite.includes('characters') ? { x: sprite.includes('pointing') ? 0.35 : 0.5, aspect: aspect(sprite) } : undefined);
    const officer = (x: number) => actor('a2', 'officer', x);
    const two = [officer(0.237), actor('a1', 'technician', 0.504, 'pointing-at-domino')];
    const built = build([scene(BASE, [officer(0.55)]), scene(BASE, two, [prop('p1', DOMINO, 0.222, 0.1)])], undefined, { ...ON_SCREEN, spriteAspect: aspect, poseHead });
    expect(continuityFlags(built.final, headPlaceOf(poseHead)).filter((f) => f.kind === 'POP')).toEqual([]);
    const s = shown(built, 1);
    expect(s.thing).toBeGreaterThan(s.x + 0.08);
    expect(s.faces).toBe('left');
    expect(s.notes).toContain(AT_THEIR_BACK);
  });

  it('someone seated from the first shot of a place faces whom they talk to in it, not the screen', () => {
    const talks: StageActor['talk'] = [[500, 1500]];
    const shot = (colleague: Partial<StageActor>, editor: Partial<StageActor>) => {
      const sitter = { ...actor('a1', 'colleague', 0.55, 'seated-looking-at-screen'), ...colleague };
      return scene(BASE, [sitter, { ...actor('a2', 'editor', 0.25), ...editor }], [prop('p1', SCREEN, 0.85, 0.1)]);
    };
    const shots = [shot({}, {}), shot({ talk: talks }, {}), shot({}, { talk: talks })];
    const built = build(shots, (sprite) => sprite.includes('seated'));
    const colleague = built.final.map((x) => (x.params as RenderStageParams).actors.find((a) => a.id === 'a1')!);
    expect(colleague.map((a) => [facingAt(a, 0), facingAt(a, MS)])).toEqual([[true, true], [true, true], [true, true]]);
    expect(built.reports[0]!.notes).not.toEqual(expect.arrayContaining([NOTE]));
  });
});
