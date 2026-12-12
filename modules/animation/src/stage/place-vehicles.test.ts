import { RenderStageParams, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { buildScenes } from './build.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import type { Flight } from './flight.ts';
import type { PlannedScene } from './plan.ts';
import { INSERT_CARD, insertProp } from './rules.ts';
import { stagingProblems, type CheckedScene } from './staging.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * KI-803 through the scene builder with the sets read (their floors, the large objects, the open sky): the vehicle of
 * a place painted without it is one thing at one spot of that picture. It stands there in every shot of the picture,
 * whichever floor the shot is on and whatever the story showed meanwhile, facing the way it came to rest; one that
 * left has no spot there any more; and what drives off sets off from where it stood.
 */

const ROOF = 'cast/sets/set-depot-roof-no-helicopter.png';
const OFFICE = 'cast/sets/set-office.png';
const YARD = 'cast/sets/set-yard.png';
const HELI = 'cast/props/helicopter.png';
const VAN = 'cast/props/van.png';
const MS = 4000;
const LARGE = new Set([HELI, VAN]);
const isLarge = (sprite: string) => LARGE.has(sprite);

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const key = (atMs: number, x: number, y: number): StagePropKey => ({ atMs, x, y, rotation: 0 });
/** A large object as the choreographer stages it: at its real size, anywhere near the ground. */
const stands = (id: string, sprite: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id, sprite, height: 0.6, keys: [key(0, x, 0.65)], arc: 0, zIndex: 30, placement: 'rests', ...o });
const flyer = (id: string, keys: StagePropKey[]): StageProp => ({ id, sprite: HELI, height: 0.9, keys, arc: 0, zIndex: 30, placement: 'flies', landing: 'none' });
const scene = (actors: StageActor[], props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: ROOF, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const office = (actors = [actor('reporter', 0.5)]) => scene(actors, [], { set: { background: OFFICE, colour: '#ffffff' } });
/** The insert card of the cut-out cartoon: the object alone, large, on a sunburst. */
const card = (sprite: string) => scene([], [insertProp('p1', sprite)], { set: { colour: INSERT_CARD.colour, pattern: 'sunburst' } });

const read = (floorY: number, person: number, o: Partial<SetSurfaces> = {}): SetSurfaces => ({ floorY, surfaces: [], keepClear: [], stand: { y: floorY, x0: 0.05, x1: 0.95, person }, floors: [], solids: [], ...o });
const OFFICE_READ = read(0.95, 0.55);
/** The roof alone in its picture, under an open sky. */
const FLAT = new Map<string, SetSurfaces | null>([[ROOF, read(0.8, 0.2)], [OFFICE, OFFICE_READ]]);
const flight: Flight = { kind: (sprite) => (sprite === HELI ? 'helicopter' : undefined), sky: (bg) => (bg === ROOF ? { bottom: 0.4, open: 1 } : null), front: () => 'left' };
/** The roof set was made without the story's helicopter: there it is the place's own. */
const OWN = new Map([[ROOF, new Set([HELI])]]);

type Options = Partial<Parameters<typeof buildScenes>[0]>;
const build = (scenes: RenderStageParams[], o: Options = {}) =>
  buildScenes({
    planned: scenes.map((p, i): PlannedScene => ({ id: `SH${String(i + 1).padStart(3, '0')}`, shotKey: `SH${String(i + 1).padStart(3, '0')}`, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] })),
    has: () => true,
    anchorPath: null,
    ambient: new Map(),
    surfaces: FLAT,
    maxHold: 60_000,
    motion: 'calm',
    grounded: true,
    large: { sprites: LARGE, maxHeight: 0.9 },
    spriteAspect: (sprite) => (sprite === HELI ? 2.4 : sprite === VAN ? 1.8 : null),
    places: { rooms: new Map(), vehicles: new Map([[HELI, 'helicopter'], [VAN, 'van']]), parked: OWN },
    ...o,
  });
type Built = ReturnType<typeof build>;
const paramsOf = (b: Built, i: number) => b.final[i]!.params as RenderStageParams;
/** Where each copy of a drawing is when shot `i` ends, its size, and the way it faces. */
const seen = (b: Built, i: number, sprite = HELI) =>
  paramsOf(b, i)
    .props.filter((x) => x.sprite === sprite)
    .map((x) => ({ x: x.keys[x.keys.length - 1]!.x, y: x.keys[x.keys.length - 1]!.y, height: x.height, flip: !!x.flip }));
const flagsOf = (b: Built) => continuityFlags(b.final.map((s): ContinuityScene => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })), undefined, undefined, { large: isLarge }).map((f) => f.detail);
const notesOf = (b: Built, i: number) => b.reports[i]!.notes.join(' | ');

describe("a place's own vehicle on the floors of its picture (KI-803)", () => {
  /** A roof with the yard below it in one picture: the roof is the set's main floor, the yard a floor of its own. */
  const surfaces = new Map<string, SetSurfaces | null>([
    [ROOF, read(0.6, 0.2, { stand: { y: 0.6, x0: 0.1, x1: 0.9, person: 0.2, label: 'the roof' }, floors: [{ label: 'the yard below', y: 0.92, x0: 0.1, x1: 0.9, person: 0.3 }] })],
    [OFFICE, OFFICE_READ],
  ]);
  const BELOW = { set: { background: ROOF, colour: '#ffffff', floor: 'the yard below' } };
  const crew = (x = 0.3) => actor('crew', x, { enter: { atMs: 0, from: 'here' } });
  const roof = () => scene([crew()], [stands('p1', HELI, 0.7)]);
  const roofAlone = () => scene([crew()], []);
  const below = () => scene([crew(0.4)], [], BELOW);
  /** The brief asks for the prop in every shot of the set: here the choreographer staged it down in the yard too. */
  const belowWith = () => scene([crew(0.4)], [stands('p1', HELI, 0.7)], BELOW);
  const checked = (b: Built): CheckedScene[] => b.final.map((s) => ({ id: s.id, shotKey: s.id, startMs: s.startMs, endMs: s.endMs, template: s.template, params: s.params }));
  const ungrounded = (b: Built) =>
    stagingProblems({ rules: { people: true, pops: false, grounded: true }, scenes: checked(b), shots: SAY_WHAT_FIXTURE.shots.map((s) => ({ ...s })), surfaces, large: { sprites: LARGE, maxHeight: 0.9 } }).filter((x) => x.check === 'props-grounded');

  it.each([
    ['a shot on the yard floor that stages it too', [roof, belowWith, roofAlone], [0, 1, 2]],
    ['a shot on the yard floor without it', [roof, below, roofAlone], [0, 1, 2]],
    ['a longer stay on the yard floor', [roof, below, below, below, roofAlone], [0, 1, 2, 3, 4]],
    ['a visit that starts on the yard floor', [below, roof, roofAlone], [1, 2]],
    ['a cutaway, then the yard floor, then the roof', [roof, office, office, office, below, roofAlone], [0, 4, 5]],
  ] as const)('stands on the roof, at one spot and one size, through %s', (_name, shots, withIt) => {
    const b = build(
      shots.map((s) => s()),
      { surfaces },
    );
    const spots = b.final.map((_, i) => seen(b, i));
    // One helicopter in each shot of the picture after it is first seen, none anywhere else.
    expect(spots.map((s) => s.length)).toEqual(shots.map((_, i) => ((withIt as readonly number[]).includes(i) ? 1 : 0)));
    const all = spots.flat();
    expect(new Set(all.map((s) => JSON.stringify(s))).size).toBe(1);
    // On the roof's line (its bottom at 0.6), at the roof's scale (a person there is 0.2 of the frame).
    expect(all[0]!.height).toBe(0.218);
    expect(all[0]!.y + all[0]!.height / 2).toBeCloseTo(0.6, 2);
    expect(flagsOf(b)).toEqual([]);
    // The check on the built scenes agrees with the builder: nothing floats, nothing to stage again.
    expect(ungrounded(b)).toEqual([]);
  });

  it('says so where the shot staged it standing somewhere else in the picture', () => {
    const b = build([roof(), belowWith(), roofAlone()], { surfaces });
    expect(notesOf(b, 1)).toContain('1 vehicle(s) of this place standing where its picture has them, not where the shot staged them: helicopter (KI-803)');
    expect(paramsOf(b, 1).props.map((x) => x.id)).toEqual(['p1']);
  });
});

describe('the way a vehicle faces where it came to rest (KI-803)', () => {
  const crew = () => actor('crew', 0.3);
  /** Drawn nose to the left, it comes in from the left: mirrored to go nose first, and it lands that way round. */
  const lands = () => flyer('p1', [key(0, -0.2, 0.1), key(3000, 0.65, 0.85)]);
  const standing = () => stands('p1', HELI, 0.65, { height: 0.9, keys: [key(0, 0.65, 0.5)] });

  it('stays as it landed in the shots that stage it standing and in those that carry it', () => {
    const b = build([scene([crew()], [lands()]), scene([crew()], [standing()]), scene([crew()], []), scene([crew()], [standing()])], { flight });
    const all = b.final.map((_, i) => seen(b, i));
    expect(all.map((s) => s.length)).toEqual([1, 1, 1, 1]);
    expect(all.flat().map((s) => s.flip)).toEqual([true, true, true, true]);
    expect(new Set(all.flat().map((s) => `${s.x},${s.y},${s.height}`)).size).toBe(1);
    expect(flagsOf(b)).toEqual([]);
  });

  it('stays as it landed when the story comes back to the place', () => {
    const b = build([scene([crew()], [lands()]), scene([crew()], []), office(), office(), office(), scene([crew()], [standing()]), scene([crew()], [])], { flight });
    expect([0, 1, 5, 6].map((i) => seen(b, i).map((s) => s.flip))).toEqual([[true], [true], [true], [true]]);
    expect(flagsOf(b)).toEqual([]);
  });
});

describe('where an aircraft comes down in a place that has had one (KI-803)', () => {
  const crew = (x = 0.5) => actor('crew', x);
  const standing = (id: string, x: number) => stands(id, HELI, x, { height: 0.9, keys: [key(0, x, 0.5)] });
  const landsRight = (id: string) => flyer(id, [key(0, 1.2, 0.1), key(3000, 0.78, 0.85)]);
  const leaves = (id: string, x: number) => flyer(id, [key(0, x, 0.85), key(3000, -0.2, 0.1)]);

  it('a second one of the same drawing lands where it was staged, never on the one standing there', () => {
    for (const between of [[], [office()]]) {
      const b = build([scene([crew()], [standing('p1', 0.25)]), ...between, scene([crew()], [standing('p1', 0.25), landsRight('p2')]), scene([crew()], [])], { flight });
      const first = seen(b, 0)[0]!;
      const n = between.length;
      // The one that stood there stands there still; the other comes down well clear of it, and both are carried on.
      const [stood, landed] = seen(b, n + 1);
      expect(stood).toEqual(first);
      expect(landed!.x).toBeGreaterThan(first.x + 0.3);
      expect(seen(b, n + 2)).toEqual([stood, landed]);
      expect(flagsOf(b)).toEqual([]);
      expect([...b.flights]).toEqual([]);
    }
  });

  it('one that left has no spot there: coming back, it lands where its shot stages it, and whoever stands on the old spot is not in its way', () => {
    const visit = [scene([actor('crew', 0.9)], [standing('p1', 0.5)]), scene([actor('crew', 0.9)], [leaves('p1', 0.5)])];
    const pad = seen(build(visit, { flight }), 0)[0]!.x;
    const b = build([...visit, office(), office(), office(), scene([actor('guard', pad)], [landsRight('p1')]), scene([actor('guard', pad)], [])], { flight });
    const down = seen(b, 5)[0]!;
    expect(Math.abs(down.x - pad)).toBeGreaterThan(0.03);
    expect(down.x).toBeCloseTo(0.78, 1);
    expect(seen(b, 6)).toEqual([down]);
    expect(flagsOf(b)).toEqual([]);
  });

  it('one flying in while the place still has one standing (never shown leaving) is that one coming back: it lands on its spot', () => {
    const b = build([scene([crew()], [standing('p1', 0.25)]), office(), office(), office(), scene([crew()], [landsRight('p2')]), scene([crew()], [])], { flight });
    const first = seen(b, 0)[0]!;
    expect(seen(b, 4).map((s) => s.x)).toEqual([first.x]);
    expect(seen(b, 5).map((s) => s.x)).toEqual([first.x]);
    expect(flagsOf(b)).toEqual([]);
  });
});

describe('a vehicle that drives off from a place it stood in (KI-803)', () => {
  const surfaces = new Map<string, SetSurfaces | null>([[YARD, read(0.9, 0.3)], [OFFICE, OFFICE_READ]]);
  const IN_YARD = { set: { background: YARD, colour: '#ffffff' } };
  const crew = () => actor('crew', 0.7);
  const parked = (x: number) => stands('p1', VAN, x);
  const drivesOff = (x: number) => stands('p1', VAN, x, { keys: [key(0, x, 0.65), key(3000, 1.3, 0.65)], placement: 'moves', landing: 'none' });
  const story = () => [scene([crew()], [parked(0.25)], IN_YARD), office(), office(), office(), scene([crew()], [], IN_YARD), scene([crew()], [drivesOff(0.55)], IN_YARD)];

  it.each([
    ['a place made without it', new Map([[YARD, new Set([VAN])]])],
    ['any other place', undefined],
  ] as const)('sets off from where it stood, not from where its shot staged it: %s', (_name, own) => {
    const b = build(story(), { surfaces, places: { rooms: new Map(), vehicles: new Map([[VAN, 'van']]), ...(own ? { parked: own } : {}) } });
    const stood = seen(b, 0, VAN)[0]!;
    expect(seen(b, 4, VAN)).toEqual([stood]);
    const van = paramsOf(b, 5).props.find((x) => x.sprite === VAN)!;
    expect(van.placement).toBe('moves');
    expect({ x: van.keys[0]!.x, y: van.keys[0]!.y }).toEqual({ x: stood.x, y: stood.y });
    expect(van.keys[van.keys.length - 1]!.x).toBe(1.3);
    expect(flagsOf(b)).toEqual([]);
  });

  it('is not picked up: someone in a pose named for it, at a straight cut in any place, leaves it standing there', () => {
    const boarding = () => scene([actor('crew', 0.7, { poses: [{ atMs: 0, sprite: 'cast/characters/crew/base.png' }, { atMs: 1500, sprite: 'cast/characters/crew/climbing-into-van.png' }] })], [], IN_YARD);
    const b = build([scene([crew()], [parked(0.25)], IN_YARD), boarding(), scene([crew()], [], IN_YARD)], { surfaces, places: { rooms: new Map(), vehicles: new Map([[VAN, 'van']]) } });
    const stood = seen(b, 0, VAN)[0]!;
    expect([1, 2].map((i) => seen(b, i, VAN))).toEqual([[stood], [stood]]);
    expect(flagsOf(b)).toEqual([]);
  });
});

describe("what the story showed meanwhile, and a place's own vehicle (KI-803)", () => {
  const crew = (o: Partial<StageActor> = {}) => actor('crew', 0.3, o);
  const roof = () => scene([crew()], [stands('p1', HELI, 0.7)]);
  const back = () => scene([crew()], []);
  const pose = (name: string) => `cast/characters/reporter/${name}.png`;

  it.each([
    ['other places', () => office()],
    ['its insert card', () => card(HELI)],
    ['someone elsewhere in a pose named for it', () => office([actor('reporter', 0.5, { poses: [{ atMs: 0, sprite: pose('pointing-at-helicopter') }] })])],
  ] as const)('is still there when the story comes back after %s', (_name, shown) => {
    const b = build([roof(), office(), shown(), office(), back(), back()]);
    const stood = seen(b, 0)[0]!;
    expect(seen(b, 4)).toEqual([stood]);
    expect(seen(b, 5)).toEqual([stood]);
    expect(flagsOf(b)).toEqual([]);
  });

  it('is still there after someone on the roof takes a pose named for it', () => {
    const climbing = () => scene([crew({ poses: [{ atMs: 0, sprite: 'cast/characters/crew/base.png' }, { atMs: 1500, sprite: 'cast/characters/crew/climbing-into-helicopter.png' }] })], []);
    const b = build([roof(), climbing(), back(), office(), office(), office(), back()]);
    const stood = seen(b, 0)[0]!;
    expect([1, 2, 6].map((i) => seen(b, i))).toEqual([[stood], [stood], [stood]]);
    expect(flagsOf(b)).toEqual([]);
  });

  it('is gone from the place once the story has shown it itself somewhere else', () => {
    const elsewhere = () => scene([actor('reporter', 0.5)], [stands('p1', HELI, 0.6)], { set: { background: YARD, colour: '#ffffff' } });
    const b = build([roof(), office(), elsewhere(), office(), back(), back()], { surfaces: new Map([...FLAT, [YARD, read(0.9, 0.3)]]) });
    expect(seen(b, 2).length).toBe(1);
    expect(seen(b, 4)).toEqual([]);
    expect(seen(b, 5)).toEqual([]);
  });
});

describe('a place whose picture has the vehicle in it: by its reading, or by its words where it was not read (KI-803)', () => {
  /** The library's roof, painted with its helicopter standing on it. */
  const PAINTED = 'cast/sets/set-depot-roof.png';
  const reading = (o: Partial<SetSurfaces>) => new Map<string, SetSurfaces | null>([[PAINTED, read(0.8, 0.2, o)], [OFFICE, OFFICE_READ]]);
  /** Read for its vehicles, and the helicopter found. */
  const labelled = reading({ keepClear: [{ label: 'parked helicopter', x0: 0.5, x1: 0.8 }] });
  /** Not read for its vehicles (the reading failed, or did not ask for them): its words say. */
  const unread = (() => {
    const { keepClear: _none, ...roof } = read(0.8, 0.2);
    return new Map<string, SetSurfaces | null>([[PAINTED, roof], [OFFICE, OFFICE_READ]]);
  })();
  /** Read for its vehicles, and none found: the painter left the helicopter out, or its words were read wrong. */
  const none = reading({});
  const sky: Flight = { ...flight, sky: (bg) => (bg === PAINTED ? { bottom: 0.4, open: 1 } : null) };
  const things = new Map([[HELI, 'helicopter'], [VAN, 'van']]);
  const places = (described: boolean) => ({ rooms: new Map(), vehicles: new Map([[HELI, 'helicopter'], [VAN, 'van']]), things, ...(described ? { described: new Map([[PAINTED, new Map([['helicopter', 'helicopter']])]]) } : {}) });
  const onRoof = (props: StageProp[]) => scene([actor('pilot', 0.2)], props, { set: { background: PAINTED, colour: '#ffffff' } });
  const landing = flyer('p1', [key(0, 0.9, 0.15), key(3000, 0.6, 0.72)]);

  it("the story's own is never drawn beside the painted one: standing, flying in, or carried on from another shot", () => {
    for (const surfaces of [labelled, unread]) {
      const b = build([onRoof([stands('p1', HELI, 0.6)]), onRoof([landing]), onRoof([])], { surfaces, flight: sky, places: places(true) });
      for (const i of [0, 1, 2]) expect(seen(b, i)).toEqual([]);
      expect(notesOf(b, 0)).toContain('prop p1 left out: the set already has its helicopter painted in');
      expect(notesOf(b, 1)).toContain('left out: the set already has its helicopter painted in');
      // Another thing of the story's may stand there: its van is not the helicopter in the picture.
      const van = build([onRoof([stands('p1', VAN, 0.6, { height: 0.5 })])], { surfaces, flight: sky, places: places(true) });
      expect(seen(van, 0, VAN)).toHaveLength(1);
    }
  });

  it("a picture read with no vehicle of the kind in it has none, whatever its words say: the story's own stands there and lands there", () => {
    expect(seen(build([onRoof([stands('p1', HELI, 0.6)])], { surfaces: none, flight: sky, places: places(true) }), 0)).toHaveLength(1);
    const landed = build([onRoof([landing])], { surfaces: none, flight: sky, places: places(true) });
    expect(paramsOf(landed, 0).props.map((x) => x.sprite)).toEqual([HELI]);
  });

  it('a picture nothing is said of in its words is as its reading has it: with no vehicle named, or none read, the prop stands there', () => {
    for (const surfaces of [none, unread]) expect(seen(build([onRoof([stands('p1', HELI, 0.6)])], { surfaces, flight: sky, places: places(false) }), 0)).toHaveLength(1);
    // And named by its reading, it is left out, as before.
    expect(seen(build([onRoof([stands('p1', HELI, 0.6)])], { surfaces: labelled, flight: sky, places: places(false) }), 0)).toEqual([]);
  });
});
