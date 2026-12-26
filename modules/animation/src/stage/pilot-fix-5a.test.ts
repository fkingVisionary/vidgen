import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RENDER_LIMITS, RenderStageParams, historyEconomicsGuide, narratorZone, type ShotSpec, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { EMPTY_OF_PEOPLE_AND_WORDS, setPrompt } from '../cast/prompts.ts';
import { promptStyleOf } from '../cast/service.ts';
import { stagesMaps, stagingRules, visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { LARGE_OBJECTS_RULE, MAP_SET_RULE, PROP_KIND_REVIEW_RULE, artDirectionPrompt, artDirectionSystemPrompt, castReviewPrompt, castReviewSystemPrompt, checkCastPlan, derivedCastPlan, type ArtDirectionOutput, type ReviewProp, type SheetItem } from './direction.ts';
import { briefOf } from './job.ts';
import { SCALE_LOOK_LINE, STAGED_MAP_TRANSLATION, lookSystemPrompt } from './look.ts';
import { clearNarratorZone } from './narrator.ts';
import { plainMapNote, plainMapsDecided, plainMapsOf, plainMapsProgress, showMapsPlain, showUnshowableMapsPlain, unshowableShots, type PlainMap, type UnshowableShot } from './never-blank.ts';
import { LETTERING_WORDS, MAP_SET_DESCRIPTION, MAX_PROP_HEIGHT, PERSON_HEIGHT, checkNewCast, choreographed, isMapSet, planScenes, plannedPropHeight, routeOf, routeOfShot, stageFromChoreography, type PlannedScene } from './plan.ts';
import { LARGE_STAGING_RULE, MAP_STAGING_RULE, choreographySystemPrompt, planBrief, shotBrief } from './prompts.ts';
import { FLOOR_Y } from './rules.ts';
import { MAX_LARGE_PROP_HEIGHT, drawnAsOf, largeKindOf, largePropNote, largeSprites, onTheFloor, type LargeProps } from './scale.ts';
import type { SceneOutput } from './schemas.ts';
import { stagingProblems } from './staging.ts';
import { groundProps, propIssues, settleProps, type SetSurfaces } from './surfaces.ts';
import { spritePath, type CastIndex, type CastPlan, type ShotInput } from './types.ts';

/**
 * Story 1's third render (PILOT-FIX-5a). Its cars and its helicopter were drawn as toys at the people's feet: the
 * library's one car picture was planned for a shot with nobody in it at the default size of a hand-held object, every
 * prop was capped at hand size, and nothing told the art director or the look judge how big a vehicle is. Its two
 * map shots were the schematic map template (a white grid with a heading, named pins and a note, nobody in it) on a
 * channel that draws no words and shows people in every shot.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const sw = visualPolicy(sayWhat.profile);
const fx = SAY_WHAT_FIXTURE;
const empty: CastIndex = { characters: [], props: [], sets: [] };
const anchored = { character: true, set: true };
const ad = (props: ArtDirectionOutput['props'], sets: ArtDirectionOutput['sets'] = []): ArtDirectionOutput => ({ period: 'today', characters: [], props, sets, unseen: [], notes: [] });
const swPlan = (out: ArtDirectionOutput, cast: CastIndex = empty, shots: readonly ShotInput[] = fx.shots) => checkCastPlan(out, { shots, subjects: fx.subjects, cast, visual: sw, people: true });

describe('a vehicle or another large object is known by its name and sized against an adult', () => {
  it('by what its name or its description calls it', () => {
    expect(largeKindOf('The abandoned Bell 206 JetRanger')).toEqual({ kind: 'helicopter', size: 1.5 });
    expect(largeKindOf('police helicopter')).toEqual({ kind: 'helicopter', size: 1.5 });
    expect(largeKindOf('Getaway vehicle', 'a dark blue estate car parked by the fence')).toEqual({ kind: 'car', size: 0.8 });
    expect(largeKindOf('white transit van')).toEqual({ kind: 'van', size: 1.1 });
    expect(largeKindOf('red double-decker bus')).toEqual({ kind: 'bus or lorry', size: 1.6 });
    expect(largeKindOf('a removal lorry')).toEqual({ kind: 'bus or lorry', size: 1.6 });
    expect(largeKindOf("a postman's bicycle")).toEqual({ kind: 'bicycle', size: 0.6 });
    expect(largeKindOf('motorbike')).toEqual({ kind: 'motorbike', size: 0.6 });
    expect(largeKindOf('a cart full of apples')).toEqual({ kind: 'cart', size: 0.6 });
    // What it carries or wears does not make it small.
    for (const name of ['a car with a logo on the door', 'a car full of paper', 'a late-model sedan']) expect(largeKindOf(name), name).toEqual({ kind: 'car', size: 0.8 });
  });

  it('a part of one, a thing near one or a small copy of one is no large object', () => {
    for (const name of ['car keys', 'a bus ticket', "a helicopter's rotor blade", 'a GPS unit from the getaway car', 'a toy car', 'a model of a bus', 'a ship in a bottle', 'a photo of the getaway car', 'a paper boat', 'a car-shaped cake', 'a tulip bulb', 'a wooden clog']) expect(largeKindOf(name), name).toBeNull();
    // A text that calls it small ends the search: a description cannot make a toy life-size.
    expect(largeKindOf('a toy car', 'a red car')).toBeNull();
  });

  it('a "vehicle" is car-sized where nothing else says what it is; vehicle keys and a vehicle registration stay hand-held', () => {
    for (const name of ['getaway vehicle', 'Police vehicle', 'a battered police vehicle', 'the vehicle']) expect(largeKindOf(name), name).toEqual({ kind: 'car', size: 0.8 });
    // A later text that says what it is wins over the bare word; one that says nothing leaves it a car.
    expect(largeKindOf('Getaway vehicle', 'a white transit van with a dented door')).toEqual({ kind: 'van', size: 1.1 });
    expect(largeKindOf('Getaway vehicle', 'battered and dark blue, its boot open')).toEqual({ kind: 'car', size: 0.8 });
    for (const name of ['vehicle keys', 'vehicle registration', 'a vehicle registration document', 'the keys of the getaway vehicle', 'a toy police vehicle']) expect(largeKindOf(name), name).toBeNull();
    const p = swPlan(ad([{ key: 'getaway-vehicle', name: 'Getaway vehicle', description: 'a battered getaway vehicle', reuse: false, sizeVsPerson: 0.2 }]));
    expect(p.props.find((x) => x.key === 'getaway-vehicle')).toMatchObject({ sizeVsPerson: 0.8, large: true });
  });

  it('a make or a model is drawn as its plain kind: the JetRanger is a helicopter, and a redraw of it is told so', () => {
    expect(drawnAsOf('The abandoned Bell 206 JetRanger')).toBe('helicopter');
    expect(drawnAsOf('The wreck', 'a Bell 206 JetRanger on its side')).toBe('helicopter');
    // Where its words say what it is, or it is no large object, there is nothing to add.
    for (const name of ['Crashed helicopter', 'a police helicopter', 'an estate car', 'a fridge', 'a toy JetRanger', 'a tulip bulb']) expect(drawnAsOf(name), name).toBeNull();
    // The redraw's note: its name, and the plain word for a make or a model (its picture is painted from its description alone).
    expect(largePropNote('The abandoned Bell 206 JetRanger', 'a single the abandoned Bell 206 JetRanger')).toBe('the object is "The abandoned Bell 206 JetRanger", a helicopter');
    expect(largePropNote('Removal lorry', 'a big white removal lorry')).toBe('the object is "Removal lorry"');
    expect(largePropNote('Tulip bulb', 'a single brown tulip bulb')).toBeNull();
    // KI-980: one with its owner's note on it is told their words alone ("make it a van" and "a helicopter" was both).
    expect(largePropNote('The abandoned Bell 206 JetRanger', 'a wreck', 'make it a van')).toBeNull();
    expect(largePropNote('Removal lorry', 'a big white removal lorry', null)).toBe('the object is "Removal lorry"');
  });

  it("its height is its kind's against a person, under its own cap above the hand-held one", () => {
    const plan = (sizeVsPerson: number, large?: boolean): CastPlan => ({ source: 'ai', period: 'now', characters: [], props: [{ key: 'thing', name: 'thing', description: 'a thing', reuse: false, sizeVsPerson, ...(large ? { large } : {}) }], sets: [], notes: [] });
    expect(plannedPropHeight('thing', plan(0.8, true))).toBeCloseTo(0.8 * PERSON_HEIGHT, 3);
    expect(plannedPropHeight('thing', plan(1.6, true))).toBeCloseTo(1.6 * PERSON_HEIGHT, 3);
    expect(plannedPropHeight('thing', plan(2.5, true))).toBe(MAX_LARGE_PROP_HEIGHT);
    // A hand-held object keeps the hand-held cap.
    expect(plannedPropHeight('thing', plan(0.8))).toBe(MAX_PROP_HEIGHT);
    expect(MAX_LARGE_PROP_HEIGHT).toBeGreaterThan(MAX_PROP_HEIGHT);
  });

  it("the art director's vehicle is its kind's size on Say What?; History & Economics' plan is as it was", () => {
    const out = ad([
      { key: 'police-car', name: 'Police car', description: 'a white police car with a blue stripe', reuse: false, sizeVsPerson: 0.2 },
      { key: 'removal-van', name: 'Removal van', description: 'a plain white van', reuse: false, sizeVsPerson: 1.1 },
      { key: 'tulip-bulb', name: 'Tulip bulb', description: 'a brown tulip bulb', reuse: false, sizeVsPerson: 0.1 },
    ]);
    const mine = (p: CastPlan) => p.props.filter((x) => ['police-car', 'removal-van', 'tulip-bulb'].includes(x.key));
    const p = swPlan(out);
    expect(mine(p).map((x) => [x.key, x.sizeVsPerson, x.large])).toEqual([
      ['police-car', 0.8, true],
      ['removal-van', 1.1, true],
      ['tulip-bulb', 0.1, undefined],
    ]);
    expect(p.notes).toContain(`prop "police-car" is a car: 0.8 of a person's height (not 0.2), on the floor behind the people`);
    expect(largeSprites(p)).toEqual(new Set([spritePath.prop('police-car'), spritePath.prop('removal-van')]));
    const h = checkCastPlan(out, { shots: HISTORY_ECONOMICS_FIXTURE.shots, subjects: HISTORY_ECONOMICS_FIXTURE.subjects, cast: empty, visual: visualPolicy(history.profile) });
    expect(mine(h).map((x) => [x.key, x.sizeVsPerson])).toEqual([
      ['police-car', 0.2],
      ['removal-van', 0.6],
      ['tulip-bulb', 0.1],
    ]);
    expect(h.props.some((x) => 'large' in x)).toBe(false);
    expect(largeSprites(h).size).toBe(0);
  });
});

describe('a reused library prop keeps the size it was planned with', () => {
  // The library keeps no size for a prop (CastProp has no column for one): its kind travels with its name and description.
  const library: CastIndex = {
    characters: [],
    props: [
      { key: 'the-abandoned-bell-206-jetranger', name: 'The abandoned Bell 206 JetRanger', description: 'a single the abandoned Bell 206 JetRanger' },
      { key: 'police-car', name: 'Police car', description: 'a white police car' },
    ],
    sets: [{ key: 'set-a-field', name: 'A field', description: 'an open field' }],
  };
  const heli = 'the-abandoned-bell-206-jetranger';

  it('whatever size and name the art director gives it in a later render', () => {
    for (const [name, size] of [['Crashed helicopter', 0.2], ['The wreck in the field', 0.9], ['Abandoned getaway vehicle', 0.05]] as const) {
      const p = swPlan(ad([{ key: heli, name, description: 'the abandoned aircraft in the field', reuse: true, sizeVsPerson: size }]), library);
      expect(p.props.find((x) => x.key === heli), name).toMatchObject({ reuse: true, sizeVsPerson: 1.5, large: true });
      expect(plannedPropHeight(heli, p)).toBeCloseTo(1.5 * PERSON_HEIGHT, 3);
    }
  });

  it("the library's own words come first: a police car called a patrol vehicle is still a car", () => {
    const p = swPlan(ad([{ key: 'police-car', name: 'Patrol vehicle', description: 'a big patrol vehicle', reuse: true, sizeVsPerson: 1.2 }]), library);
    expect(p.props.find((x) => x.key === 'police-car')).toMatchObject({ sizeVsPerson: 0.8, large: true });
  });

  it("derived for a shot with nobody in it (the third render's case), it is sized the same, not at a hand-held default", () => {
    const shot = fx.shots.find(choreographed)!;
    const lone: ShotInput = { ...shot, subjects: [], spec: { ...shot.spec, uncertaintyDevice: 'ABSENCE', objects: [{ name: 'the abandoned Bell 206 JetRanger', basis: 'PERIOD_GENERIC', claimKeys: [] }] } };
    const p = derivedCastPlan({ shots: [lone], subjects: fx.subjects, cast: library, period: 'today', visual: sw, people: true });
    expect(p.props.find((x) => x.key === heli)).toMatchObject({ reuse: true, sizeVsPerson: 1.5, large: true });
  });

  it('staged without a plan, the library helicopter is drawn at its size on the floor, whatever height the choreographer gave it', () => {
    const shot = fx.shots.find(choreographed)!;
    const [w0, w1] = fx.words.filter((w) => (w.startMs + w.endMs) / 2 >= shot.startMs && (w.startMs + w.endMs) / 2 < shot.endMs);
    const scene: SceneOutput = {
      shotKey: shot.key,
      set: 'set-a-field',
      colour: null,
      actors: [],
      props: [{ id: 'heli', prop: heli, height: 0.1, keys: [{ at: w0!.id, x: 0.3, y: 0.2, rotation: 20 }, { at: w1!.id, x: 0.6, y: 0.4, rotation: 0 }], arc: 60, landing: 'bounce', placement: 'moves' }],
      pops: [],
      shapes: [],
      camera: [],
    };
    const ctx = { subjects: fx.subjects, words: fx.words, cast: library, guide: sayWhat };
    const r = stageFromChoreography(scene, shot, ctx, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []));
    if (!r.ok) throw new Error(r.reasons.join('; '));
    const height = Math.round(1.5 * PERSON_HEIGHT * 1000) / 1000;
    expect(r.params.props[0]).toMatchObject({ sprite: spritePath.prop(heli), height, arc: 0, landing: 'none', placement: 'moves' });
    // Its centre is rounded to a thousandth: its bottom is on the floor line within that.
    for (const k of r.params.props[0]!.keys) expect(Math.abs(k.y + height / 2 - FLOOR_Y)).toBeLessThanOrEqual(0.001);
    expect(r.notes).toContain(`prop "heli": a large object at its real size (${height} of the frame tall), on the floor behind the people`);
  });
});

describe('a vehicle always rests on the floor, behind the people', () => {
  const SET = 'cast/sets/set-a-yard.png';
  const CAR = spritePath.prop('dark-blue-estate-car');
  const JUG = spritePath.prop('jug');
  const large: LargeProps = { sprites: new Set([CAR]), maxHeight: MAX_LARGE_PROP_HEIGHT };
  const yard: SetSurfaces = { floorY: 0.9, surfaces: [{ label: 'table top', y: 0.6, x0: 0.55, x1: 0.95 }] };
  const prop = (id: string, sprite: string, keys: { atMs: number; x: number; y: number }[], o: Record<string, unknown> = {}) => ({ id, sprite, height: 0.44, keys: keys.map((k) => ({ ...k, rotation: 0 })), arc: 0, zIndex: 31, placement: 'rests', ...o });
  const man: StageActor = { id: 'man', poses: [{ atMs: 0, sprite: 'cast/characters/man/base.png' }], x: 0.4, y: 0.9, height: 0.55, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10 } as unknown as StageActor;
  const scene = (props: unknown[], actors: StageActor[] = []) =>
    RenderStageParams.parse({ set: { colour: '#dddddd', background: SET }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });

  it('thrown, carried on a plank or shrunk by a key, it is set on the floor at its full size, upright, behind the actors', () => {
    const thrown = { id: 'car', sprite: CAR, height: 0.44, keys: [{ atMs: 0, x: 0.2, y: 0.3, rotation: 30, scale: 0.4 }, { atMs: 900, x: 0.6, y: 0.5, rotation: 90 }], arc: 120, landing: 'bounce' as const, zIndex: 31, attachTo: 's1', placement: 'moves' as const };
    expect(onTheFloor(thrown, 0.9)).toEqual({ id: 'car', sprite: CAR, height: 0.44, keys: [{ atMs: 0, x: 0.2, y: 0.68, rotation: 0 }, { atMs: 900, x: 0.6, y: 0.68, rotation: 0 }], arc: 0, landing: 'none', zIndex: 9, placement: 'moves' });
    // Resting: where its last key puts it, from its first key's time.
    expect(onTheFloor({ ...thrown, placement: 'rests' }, 0.9)).toMatchObject({ keys: [{ atMs: 0, x: 0.6, y: 0.68, rotation: 0 }], placement: 'rests' });
  });

  it('the choreographer cannot throw it or drop it from the sky: staged on the floor at its size, with a note', () => {
    const shot = fx.shots.find(choreographed)!;
    const [w0, w1] = fx.words.filter((w) => (w.startMs + w.endMs) / 2 >= shot.startMs && (w.startMs + w.endMs) / 2 < shot.endMs);
    const cast: CastIndex = { characters: [], props: [{ key: 'police-car', name: 'Police car', description: 'a white police car' }], sets: [{ key: 'set-a-yard', name: 'A yard', description: 'a yard' }] };
    const plan = swPlan(ad([{ key: 'police-car', name: 'Police car', description: 'a white police car', reuse: true, sizeVsPerson: 0.8 }]), cast);
    const scene: SceneOutput = {
      shotKey: shot.key,
      set: 'set-a-yard',
      colour: null,
      actors: [],
      props: [{ id: 'car', prop: 'police-car', height: 0.1, keys: [{ at: w0!.id, x: 0.2, y: -0.2, rotation: 0 }, { at: w1!.id, x: 0.7, y: 0.5, rotation: 180 }], arc: 80, landing: 'bounce', placement: 'moves' }],
      pops: [],
      shapes: [],
      camera: [],
    };
    const ctx = { subjects: fx.subjects, words: fx.words, cast, guide: sayWhat, plan };
    const r = stageFromChoreography(scene, shot, ctx, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []));
    if (!r.ok) throw new Error(r.reasons.join('; '));
    const car = r.params.props[0]!;
    expect(car).toMatchObject({ height: 0.44, arc: 0, landing: 'none', zIndex: 9, placement: 'moves' });
    expect(car.keys.map((k) => [k.x, k.y, k.rotation])).toEqual([
      [0.2, 0.73, 0],
      [0.7, 0.73, 0],
    ]);
    expect(r.notes).toContain('prop "car": a large object at its real size (0.44 of the frame tall), on the floor behind the people');
  });

  it('settled, it stands on the floor even where a table is under it; a hand-held object lands on the table', () => {
    const car = prop('p1', CAR, [{ atMs: 0, x: 0.75, y: 0.4 }]);
    const jug = prop('p2', JUG, [{ atMs: 0, x: 0.75, y: 0.4 }], { height: 0.15 });
    const settled = settleProps(scene([car, jug]), yard, true, large).params.props;
    expect(settled[0]).toMatchObject({ keys: [{ atMs: 0, x: 0.75, y: 0.68, rotation: 0 }], zIndex: 9 });
    expect(settled[1]!.keys[0]!.y).toBeCloseTo(0.6 - 0.075, 3);
    // Without the large objects (every other channel), the car is set on the table like any prop.
    expect(settleProps(scene([car]), yard, true).params.props[0]!.keys[0]!.y).toBeCloseTo(0.6 - 0.22, 3);
  });

  it('the precheck holds it to its own cap and to the floor line: never cut down to hand size, never off the floor', () => {
    const onFloor = scene([prop('p1', CAR, [{ atMs: 0, x: 0.3, y: 0.68 }], { zIndex: 9 })]);
    expect(propIssues(onFloor, yard, MAX_PROP_HEIGHT, true, large)).toEqual([]);
    // Held to the hand-held cap it would be "too large" (the toy-sized cars of the third render).
    expect(propIssues(onFloor, yard, MAX_PROP_HEIGHT, true).map((i) => i.kind)).toEqual(['too-large']);
    // On the table: off the floor.
    const onTable = scene([prop('p1', CAR, [{ atMs: 0, x: 0.75, y: 0.38 }])]);
    expect(propIssues(onTable, yard, MAX_PROP_HEIGHT, true, large)).toEqual([{ prop: 'p1', kind: 'floats', why: expect.stringMatching(/^a large object off the floor: at x 0\.75 its bottom is at y 0\.6/) }]);
    // Applied: set on the floor (never left out for it); one larger than its cap brought down to the cap.
    const set = groundProps(onTable, yard, MAX_PROP_HEIGHT, true, large);
    expect(set.params.props[0]!.keys).toEqual([{ atMs: 0, x: 0.75, y: 0.68, rotation: 0 }]);
    expect(propIssues(set.params, yard, MAX_PROP_HEIGHT, true, large)).toEqual([]);
    const huge = groundProps(scene([prop('p1', CAR, [{ atMs: 0, x: 0.5, y: 0.4 }], { height: 1.2 })]), yard, MAX_PROP_HEIGHT, true, large);
    expect(huge.caught.map((i) => i.kind)).toEqual(['too-large', 'floats']);
    expect(huge.params.props[0]).toMatchObject({ height: MAX_LARGE_PROP_HEIGHT, keys: [{ atMs: 0, x: 0.5, y: 0.45, rotation: 0 }] });
  });

  it('built, the car keeps its real size on the floor behind the man while an oversized hand-held prop is cut down to the hand-held cap', () => {
    const planned: PlannedScene = {
      id: 'SH001',
      shotKey: 'SH001',
      startMs: 0,
      endMs: 5000,
      template: 'stage',
      params: scene([prop('p1', CAR, [{ atMs: 0, x: 0.75, y: 0.3 }]), prop('p2', JUG, [{ atMs: 0, x: 0.15, y: 0.3 }], { height: 0.32 })], [man]),
      source: 'choreography',
      notes: [],
      needs: [],
      fallback: null,
      fallbackReasons: [],
    };
    const run = (l?: LargeProps) => buildScenes({ planned: [planned], has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map([[SET, yard]]), maxHold: 3000, motion: 'cartoon', maxPropHeight: MAX_PROP_HEIGHT, grounded: true, ...(l ? { large: l } : {}) });
    const built = run(large);
    const p = RenderStageParams.parse(built.final[0]!.params);
    const car = p.props.find((x) => x.sprite === CAR)!;
    expect(car.height).toBe(0.44);
    for (const k of car.keys) expect(k.y + car.height / 2).toBeCloseTo(0.9, 3);
    expect(car.zIndex).toBeLessThan(Math.min(...p.actors.map((a) => a.zIndex)));
    expect(p.props.find((x) => x.sprite === JUG)!.height).toBe(MAX_PROP_HEIGHT);
    expect(built.caught).toEqual([{ id: 'SH001', shotKey: 'SH001', notes: ['prop p2 made smaller and set down: it is 0.32 of the frame tall (a prop in a place is at most 0.3; a standing person is about 0.55)'] }]);
    // Without them (as before, and on every other channel): the car is cut down to a hand-held prop's size.
    const before = RenderStageParams.parse(run().final[0]!.params);
    expect(before.props.find((x) => x.sprite === CAR)!.height).toBe(MAX_PROP_HEIGHT);
  });

  it('the props-grounded precheck holds a large object to the floor line all the way (a car driven along a table top is not grounded)', () => {
    const rules = stagingRules(sayWhat.profile)!;
    const shot = fx.shots.find(choreographed)!;
    const driven = scene([prop('p1', CAR, [{ atMs: 0, x: 0.6, y: 0.38 }, { atMs: 2000, x: 0.9, y: 0.38 }], { placement: 'moves' })], [man]);
    const problems = (l?: LargeProps) => stagingProblems({ rules, scenes: [{ id: shot.key, shotKey: shot.key, startMs: 0, endMs: 5000, template: 'stage', params: driven }], shots: [shot], surfaces: new Map([[SET, yard]]), ...(l ? { large: l } : {}) }).filter((x) => x.check === 'props-grounded');
    expect(problems()).toEqual([]);
    expect(problems(large).map((x) => x.reason)).toEqual([expect.stringMatching(/^prop p1: a large object off the floor/)]);
  });

  it("the narrator's corner moves it along the floor, never up onto a table", () => {
    const corner = narratorZone(0.42).reserved;
    const room: SetSurfaces = { floorY: FLOOR_Y, surfaces: [{ label: 'table top', y: 0.62, x0: 0.25, x1: 0.95 }] };
    const p = scene([prop('p1', CAR, [{ atMs: 0, x: 0.1, y: 0.73 }], { zIndex: 9 })]);
    const kept = clearNarratorZone(p, 5000, corner, { fps: RENDER_LIMITS.fps, surfaces: room, large: large.sprites });
    expect(kept.cleared).toBe(true);
    const k = kept.params.props[0]!.keys[0]!;
    expect(k.x).toBeGreaterThan(corner.x1);
    expect(k.y + 0.22).toBeCloseTo(FLOOR_Y, 3);
    // Without the large objects it goes onto the table top, as any prop does.
    const plain = clearNarratorZone(p, 5000, corner, { fps: RENDER_LIMITS.fps, surfaces: room });
    expect(plain.params.props[0]!.keys[0]!.y + 0.22).toBeCloseTo(0.62, 3);
  });
});

describe('the art director, the choreographer and the look judge are told about scale (Say What? only)', () => {
  it('the art director sizes vehicles and large objects against an adult and puts them on the floor', () => {
    const p = artDirectionSystemPrompt(sayWhat, anchored);
    expect(p).toContain(LARGE_OBJECTS_RULE);
    expect(LARGE_OBJECTS_RULE).toMatch(/a car 0\.8 \(chest to shoulder high\), a van 1\.1, a bus or a lorry 1\.6, a helicopter 1\.5,.* a bicycle or a motorbike 0\.6, a cart/);
    expect(LARGE_OBJECTS_RULE).toContain('It always rests on the floor or the ground, behind or beside the people: never held, carried, thrown or flying.');
    expect(artDirectionSystemPrompt(history, anchored)).not.toContain('VEHICLES AND LARGE OBJECTS');
  });

  it('the choreographer is told to keep it on the floor beside the people, and the cast list marks it LARGE', () => {
    expect(choreographySystemPrompt(sayWhat)).toContain(LARGE_STAGING_RULE);
    expect(choreographySystemPrompt(history)).not.toContain('A VEHICLE OR A LARGE OBJECT');
    const plan = swPlan(ad([{ key: 'police-car', name: 'Police car', description: 'a white police car', reuse: false, sizeVsPerson: 0.8 }]));
    expect(planBrief(plan, empty)).toContain("- prop police-car — Police car (about 80% of a person's height; LARGE: it stands on the floor behind or beside the people, never held): a white police car");
  });

  it("the look judge checks scale against the people and writes 'SCALE:'; History & Economics' judge is asked what it always was", () => {
    const p = lookSystemPrompt(sayWhat, true);
    expect(p).toContain(SCALE_LOOK_LINE);
    expect(SCALE_LOOK_LINE).toContain("write the issue starting with 'SCALE:'");
    for (const x of ['chest to shoulder high on an adult', 'a door taller than a person', 'toy-sized', 'giant', 'never in front of a face and never in the air']) expect(SCALE_LOOK_LINE).toContain(x);
    // A vehicle drawn as another kind (the third render's "helicopter" was a picture of a car) is the picture's defect, drawn again.
    expect(SCALE_LOOK_LINE).toContain('a drawing defect of that picture: name it in castDefects');
    expect(p).toContain('CAST DEFECTS (castDefects)');
    const h = lookSystemPrompt(history, true);
    expect(h).not.toContain('SCALE AGAINST THE PEOPLE');
    expect(h).not.toContain("'SCALE:'");
  });
});

describe('a map shot on a channel that draws no words is a scene in a painted map set, with people', () => {
  const MAP = {
    kind: 'MAP',
    title: 'Haarlem to Amsterdam',
    items: [
      { label: 'Haarlem', place: 'Haarlem', claimKey: 'C1', figure: null, date: null },
      { label: 'Amsterdam', place: 'Amsterdam', claimKey: 'C2', figure: null, date: null },
    ],
  } as unknown as ShotSpec['dataSpec'];
  const asMap = (s: ShotInput, maps?: boolean): ShotInput => ({ ...s, treatment: 'MAP_ANIMATION', spec: { ...s.spec, dataSpec: MAP }, ...(maps === undefined ? {} : { maps }) });
  // As loadRenderInputs flags Say What?'s shots (stagesMaps); History & Economics' are never flagged.
  const shots = fx.shots.map((s, i) => (i === 1 ? asMap(s, false) : s));
  const mapShot = shots[1]!;
  const h = HISTORY_ECONOMICS_FIXTURE;
  const hShots = h.shots.map((s, i) => (i === 1 ? asMap(s) : s));

  it('Say What? stages its maps; History & Economics keeps its map template', () => {
    expect(stagesMaps(sayWhat)).toBe(true);
    expect(stagesMaps(history)).toBe(false);
    expect(routeOf('MAP_ANIMATION', false, false, false)).toBe('stage');
    expect(routeOf('MAP_ANIMATION', false, false)).toBe('map');
    expect(routeOfShot(mapShot)).toBe('stage');
    expect(routeOfShot(hShots[1]!)).toBe('map');
    expect(choreographed(mapShot)).toBe(true);
    expect(choreographed(hShots[1]!)).toBe(false);
  });

  it("Say What?'s map shot plays in its painted map set with the story's people and no words; History & Economics' is the map template it was", () => {
    const plan = derivedCastPlan({ shots, subjects: fx.subjects, cast: empty, period: fx.period, visual: sw, people: true });
    const set = plan.sets.find((x) => x.shots.includes(mapShot.key))!;
    expect(isMapSet(set)).toBe(true);
    expect(set.name).toBe('Map of the area around Haarlem and Amsterdam');
    // Painted from words that name no place: an image model letters the names it is given.
    expect(set.description).toBe(MAP_SET_DESCRIPTION);
    expect(set.description).not.toMatch(/Haarlem|Amsterdam/);
    const scene = planScenes({ shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan }, []).scenes.find((x) => x.shotKey === mapShot.key)!;
    expect(scene.template).toBe('stage');
    const params = RenderStageParams.parse(scene.params);
    expect(params.set.background).toBe(spritePath.set(set.key));
    expect(params.actors.length).toBeGreaterThan(0);
    expect(params.pops).toEqual([]);
    expect(scene.needs).toContainEqual(expect.objectContaining({ kind: 'set', key: set.key }));
    const hPlan = derivedCastPlan({ shots: hShots, subjects: h.subjects, cast: empty, period: h.period });
    const hScene = planScenes({ shots: hShots, subjects: h.subjects, words: h.words, guide: history, cast: empty, plan: hPlan }, []).scenes.find((x) => x.shotKey === hShots[1]!.key)!;
    expect(hScene.template).toBe('map');
    expect(hPlan.sets.some((x) => x.shots.includes(hShots[1]!.key))).toBe(false);
  });

  it("the art director's map shot put in the place of the shots around it is moved to a painted map set; its own map set is kept", () => {
    const moved = swPlan(ad([], [{ key: 'set-the-square', name: 'The town square', description: 'a town square', reuse: false, shots: [shots[0]!.key, mapShot.key] }]), empty, shots);
    expect(moved.sets.find((x) => x.key === 'set-the-square')!.shots).toEqual([shots[0]!.key]);
    expect(isMapSet(moved.sets.find((x) => x.shots.includes(mapShot.key))!)).toBe(true);
    expect(moved.notes).toContain(`${mapShot.key} is a map: staged in its painted map set, not in set "set-the-square"`);
    // A set the art director planned for the map alone, not a map, is not painted at all.
    const aerial = swPlan(ad([], [{ key: 'set-the-valley-from-above', name: 'The valley from above', description: 'the valley seen from a hill', reuse: false, shots: [mapShot.key] }]), empty, shots);
    expect(aerial.sets.some((x) => x.key === 'set-the-valley-from-above')).toBe(false);
    expect(isMapSet(aerial.sets.find((x) => x.shots.includes(mapShot.key))!)).toBe(true);
    // Its own map set is kept; painted from words that ask for a map (what draws a map's lettering), it is painted as the
    // land seen from high above instead.
    const own = swPlan(ad([], [{ key: 'set-map-of-the-coast', name: 'Map of the coast', description: 'a flat cartoon map of the coast, unlabelled', reuse: false, shots: [mapShot.key] }]), empty, shots);
    expect(own.sets.find((x) => x.shots.includes(mapShot.key))).toMatchObject({ key: 'set-map-of-the-coast', name: 'Map of the coast', description: MAP_SET_DESCRIPTION });
    expect(own.notes).toContain('set "set-map-of-the-coast" is painted as the land seen from high above, not from words that invite lettering ("map")');
    const land = 'the coast seen from high above: green fields, a winding river and the grey sea';
    const kept = swPlan(ad([], [{ key: 'set-map-of-the-coast', name: 'Map of the coast', description: land, reuse: false, shots: [mapShot.key] }]), empty, shots);
    expect(kept.sets.find((x) => x.shots.includes(mapShot.key))).toMatchObject({ key: 'set-map-of-the-coast', description: land });
    // Two map shots sharing a set that only its words called a map still share it once those words are gone.
    const both = shots.map((s, i) => (i === 2 ? asMap(s, false) : s));
    const second = both[2]!;
    expect(choreographed(second)).toBe(true);
    const shared = swPlan(ad([], [{ key: 'set-the-coast-from-above', name: 'The coast from above', description: 'a map of the coast', reuse: false, shots: [mapShot.key, second.key] }]), empty, both);
    expect(shared.sets.find((x) => x.key === 'set-the-coast-from-above')).toMatchObject({ description: MAP_SET_DESCRIPTION, shots: [mapShot.key, second.key] });
    expect(shared.sets.filter((x) => isMapSet(x)).map((x) => x.key)).toEqual(['set-the-coast-from-above']);
    // One whose description names its places is painted from words without them; its name keeps them.
    const named = swPlan(ad([], [{ key: 'set-map-of-the-coast', name: 'Map from Haarlem to Amsterdam', description: 'a flat cartoon map of the coast from Haarlem to Amsterdam', reuse: false, shots: [mapShot.key] }]), empty, shots);
    expect(named.sets.find((x) => x.shots.includes(mapShot.key))).toMatchObject({ name: 'Map from Haarlem to Amsterdam', description: MAP_SET_DESCRIPTION });
    expect(named.notes).toContain('set "set-map-of-the-coast" is painted without its place names (Haarlem, Amsterdam): a map writes the names it is given');
  });

  it("the art director, the choreographer and the judge are told it is a map shot; History & Economics' prompts are as they were", () => {
    expect(artDirectionSystemPrompt(sayWhat, anchored)).toContain(MAP_SET_RULE);
    expect(artDirectionSystemPrompt(history, anchored)).not.toContain('A MAP SHOT');
    expect(artDirectionPrompt({ title: 'T', period: 'P', shots, words: fx.words, subjects: fx.subjects, cast: empty, people: true })).toContain(' | MAP of Haarlem, Amsterdam: a scene in its map set');
    expect(choreographySystemPrompt(sayWhat)).toContain(MAP_STAGING_RULE);
    expect(choreographySystemPrompt(history)).not.toContain('A MAP SHOT');
    const subjects = new Map(fx.subjects.map((x) => [x.key, x]));
    const brief = shotBrief(mapShot, fx.words, subjects, true);
    expect(brief).toContain('MAP_ANIMATION (a MAP: a scene in its painted map set, its people pointing out the places)');
    expect(brief).toContain('  places (in the order named; the narration names them, nothing is written): Haarlem, Amsterdam');
    expect(shotBrief(asMap(fx.shots[1]!), fx.words, subjects, true)).not.toContain('a MAP');
    expect(lookSystemPrompt(sayWhat, true)).toContain(STAGED_MAP_TRANSLATION);
    expect(lookSystemPrompt(history, true)).not.toContain(STAGED_MAP_TRANSLATION);
    expect(briefOf(mapShot)).toContain('a map shot: staged in a painted cartoon map set with no words on it');
    expect(briefOf(hShots[1]!)).not.toContain('a map shot');
  });

  it('its set is painted as the land seen from high above: no "map", no place, nothing that invites lettering; the set prompt keeps people and words out', () => {
    expect(MAP_SET_DESCRIPTION).not.toMatch(LETTERING_WORDS);
    expect(MAP_SET_DESCRIPTION).toMatch(/^a wide stretch of country seen from high above, looking straight down, painted as a flat-colour picture-book landscape/);
    expect(MAP_SET_RULE).toContain('The description never says "map" and never names a place');
    // The image model runs at guidance 1, where a negative prompt does nothing (KI-51): the set prompt itself says that
    // the place is empty of people and that every sign or label in it is blank.
    const p = setPrompt(promptStyleOf({ content: sayWhat }, true), MAP_SET_DESCRIPTION).prompt;
    expect(p).toMatch(/^background scene of ONE place: a wide stretch of country seen from high above, looking straight down/);
    expect(p.endsWith(EMPTY_OF_PEOPLE_AND_WORDS)).toBe(true);
    expect(p).not.toMatch(/\bmaps?\b/i);
  });

  describe('a staged map whose painted map set cannot be shown is shown as the plain map, and the render goes on', () => {
    const plan = derivedCastPlan({ shots, subjects: fx.subjects, cast: empty, period: fx.period, visual: sw, people: true });
    const mapSet = plan.sets.find((x) => x.shots.includes(mapShot.key))!;
    const ctx = { shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan };
    const planned = planScenes(ctx, []);
    const lettered = { attempts: 3, reasons: ['has text in it', 'the river is lettered "AMSTEL"'] };
    type Rejected = ReadonlyMap<string, { attempts: number; reasons: string[] }>;
    // Never blank as the render asks it (Say What?: a shot is shown in its own place or not at all): every picture is
    // had but the sets the asset QA rejected.
    const check = (scenes: readonly PlannedScene[], rejected: Rejected): UnshowableShot[] => {
      const lost = new Set([...rejected.keys()].map((k) => spritePath.set(k)));
      const built = buildScenes({ planned: scenes, has: (path) => !lost.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 3000, motion: 'cartoon', maxPropHeight: MAX_PROP_HEIGHT, grounded: true });
      return unshowableShots({ planned: scenes, built, ownPlaceOnly: true, rejectedSets: rejected });
    };

    it('the map shot alone goes to the map template, told why; never blank asked again is satisfied, and every other scene is as planned', () => {
      const rejected: Rejected = new Map([[mapSet.key, lettered]]);
      const before = check(planned.scenes, rejected);
      expect(before.map((u) => u.shotKey)).toEqual([mapShot.key]);
      const plain = plainMapsOf(before, shots);
      expect(plain).toEqual([{ shotKey: mapShot.key, why: `its set ${mapSet.key} failed the asset QA after 3 attempt(s), each told what the one before was rejected for (has text in it; the river is lettered "AMSTEL")` }]);
      const again = showMapsPlain(ctx, [], plain);
      expect(again.shown).toEqual(plain);
      const scene = again.planned.scenes.find((x) => x.shotKey === mapShot.key)!;
      expect(scene).toMatchObject({ template: 'map', source: 'mapped', needs: [] });
      expect(scene.notes).toContain(`shown as the plain map (the map template) instead of its scene in the painted map set, which could not be shown: ${plain[0]!.why}`);
      expect(scene.notes).toContain(plainMapNote(plain[0]!));
      expect(check(again.planned.scenes, rejected)).toEqual([]);
      expect(again.planned.scenes.filter((x) => x.shotKey !== mapShot.key)).toEqual(planned.scenes.filter((x) => x.shotKey !== mapShot.key));
      // Everything after never blank sees it as the map template: no longer staged (no re-staging, no staging checks),
      // and the look judge is not told it plays in a painted map set.
      const shot = again.shots.find((x) => x.key === mapShot.key)!;
      expect([shot.maps, routeOfShot(shot), choreographed(shot)]).toEqual([true, 'map', false]);
      expect(briefOf(shot)).not.toContain('a map shot');
      expect(again.shots.filter((x) => x.key !== mapShot.key)).toEqual(shots.filter((x) => x.key !== mapShot.key));
    });

    it('a shot that is not a map is still unshowable after the maps step (the render stages it again, KI-876), and so is a map the template cannot draw (it names no place)', () => {
      const other = shots[2]!;
      const otherSet = plan.sets.find((x) => x.shots.includes(other.key))!;
      const rejected: Rejected = new Map([
        [mapSet.key, lettered],
        [otherSet.key, { attempts: 3, reasons: ['has people in it'] }],
      ]);
      const before = check(planned.scenes, rejected);
      expect(before.map((u) => u.shotKey)).toEqual(expect.arrayContaining([mapShot.key, other.key]));
      const plain = plainMapsOf(before, shots);
      expect(plain.map((p) => p.shotKey)).toEqual([mapShot.key]);
      const after = check(showMapsPlain(ctx, [], plain).planned.scenes, rejected).map((u) => u.shotKey);
      expect(after).toContain(other.key);
      expect(after).not.toContain(mapShot.key);
      const lost: UnshowableShot = { id: mapShot.key, shotKey: mapShot.key, why: `its set ${mapSet.key} could not be had`, kind: 'own-place', lost: [`set:${mapSet.key}`], standsIn: true };
      const nameless = shots.map((s) => (s.key === mapShot.key ? { ...s, spec: { ...s.spec, dataSpec: { ...MAP!, items: MAP!.items.map((x) => ({ ...x, place: null })) } } } : s));
      expect(plainMapsOf([lost], nameless)).toEqual([]);
      // History & Economics' maps are never staged: its render never re-routes one (nor asks).
      expect(plainMapsOf([{ ...lost, id: hShots[1]!.key, shotKey: hShots[1]!.key }], hShots)).toEqual([]);
    });

    it("the render's step decides once and saves it: a resumed render shows the same shots plain whatever its cast has by then", async () => {
      let saved: readonly PlainMap[] | null = null;
      const decide = async (now: PlainMap[]) => (saved ??= now);
      const step = (rejected: Rejected) => showUnshowableMapsPlain({ ctx, outputs: [], planned, unshowable: check(planned.scenes, rejected), decide, recheck: (scenes) => check(scenes, rejected) });
      // 1. The first attempt: the map set failed its asset QA.
      const first = await step(new Map([[mapSet.key, lettered]]));
      expect(first.shown.map((p) => p.shotKey)).toEqual([mapShot.key]);
      expect(first.unshowable).toEqual([]);
      expect(first.planned.scenes.find((x) => x.shotKey === mapShot.key)!.template).toBe('map');
      expect(saved).toEqual(first.shown);
      expect(plainMapsProgress(first.shown)).toBe(`Never blank: 1 map shot(s) shown as the plain map (the map template) instead of their scene in the painted map set, which could not be shown: ${mapShot.key}: ${first.shown[0]!.why}`);
      // 2. Resumed after the set passed a repaint: the saved decision stands, with the first attempt's plan and shots.
      const resumed = await step(new Map());
      expect(resumed.shown).toEqual(first.shown);
      expect(resumed.planned).toEqual(first.planned);
      expect(resumed.shots).toEqual(first.shots);
      // 3. A render that can show every shot changes nothing; its decision (none) is saved all the same.
      saved = null;
      const fine = await step(new Map());
      expect(fine).toMatchObject({ shown: [], unshowable: [] });
      expect(fine.planned).toBe(planned);
      expect(fine.shots).toBe(shots);
      expect(saved).toEqual([]);
    });

    it('a resumed render keeps the saved decision and adds a map it cannot show now', () => {
      const a: PlainMap = { shotKey: 'SH002', why: 'the first attempt' };
      const b: PlainMap = { shotKey: 'SH002', why: 'now' };
      const c: PlainMap = { shotKey: 'SH005', why: 'new' };
      expect(plainMapsDecided([a], [])).toEqual([a]);
      expect(plainMapsDecided([a], [b, c])).toEqual([a, c]);
      expect(plainMapsDecided([], [b])).toEqual([b]);
    });
  });
});

describe("the contact-sheet review checks Say What?'s props against their names (story 1's JetRanger was drawn as a car)", () => {
  const bytes = new Uint8Array();
  const items: SheetItem[] = [
    { kind: 'set', key: 'set-the-square', bytes },
    { kind: 'character', key: 'pieter', bytes },
  ];
  const props: ReviewProp[] = [
    { key: 'the-abandoned-bell-206-jetranger', name: 'The abandoned Bell 206 JetRanger', description: 'a single the abandoned Bell 206 JetRanger', drawnAs: drawnAsOf('The abandoned Bell 206 JetRanger', 'a single the abandoned Bell 206 JetRanger') },
    { key: 'getaway-vehicle', name: 'Getaway vehicle', description: 'a battered dark blue estate car', drawnAs: drawnAsOf('Getaway vehicle', 'a battered dark blue estate car') },
  ];

  it('Say What? is told to flag a prop drawn as another thing, starting with what it must be; History & Economics is asked what it always was', () => {
    expect(castReviewSystemPrompt(sayWhat)).toContain(`\n${PROP_KIND_REVIEW_RULE}`);
    expect(PROP_KIND_REVIEW_RULE).toContain('flag it with an issue that starts "draw it as"');
    expect(castReviewSystemPrompt(history)).not.toContain(PROP_KIND_REVIEW_RULE);
    expect(castReviewSystemPrompt(history)).not.toContain('PROPS SHEET');
  });

  it('its props are on a PROPS SHEET numbered on from the contact sheet, each listed with its name; without one the message is what it was', () => {
    expect(castReviewPrompt({ period: 'today', items, anchored: true, props })).toBe(
      [
        'PERIOD: today',
        'Images: STYLE ANCHOR, then CONTACT SHEET (items 1 to 2), then PROPS SHEET (items 3 to 4).',
        'ITEMS:',
        '1. set set-the-square',
        '2. character pieter',
        '3. prop the-abandoned-bell-206-jetranger',
        '4. prop getaway-vehicle',
        'PROPS (each must be the thing its name says):',
        '- prop the-abandoned-bell-206-jetranger: The abandoned Bell 206 JetRanger (a helicopter)',
        '- prop getaway-vehicle: Getaway vehicle: a battered dark blue estate car',
      ].join('\n'),
    );
    expect(castReviewPrompt({ period: 'today', items: [], anchored: false, props: props.slice(0, 1) }).split('\n').slice(1, 4)).toEqual(['Images: PROPS SHEET (items 1 to 1) (no style anchor set).', 'ITEMS:', '1. prop the-abandoned-bell-206-jetranger']);
    const was = ['PERIOD: today', 'Images: STYLE ANCHOR, then CONTACT SHEET.', 'ITEMS:', '1. set set-the-square', '2. character pieter'].join('\n');
    expect(castReviewPrompt({ period: 'today', items, anchored: true })).toBe(was);
    expect(castReviewPrompt({ period: 'today', items, anchored: true, props: [] })).toBe(was);
  });
});
