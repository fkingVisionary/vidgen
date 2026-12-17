import { RenderStageParams, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { lightOf, lightOfTint, namedLight, tintOf, tintOfLight, type NamedLight } from '../cast/prompts.ts';
import { buildScenes } from './build.ts';
import { LIGHT_CUTAWAY, lightsKept, sameTime } from './light.ts';
import { gradedLight } from './look.ts';
import type { PlannedScene } from './plan.ts';
import { assembleSpec, type SpecScene } from './spec.ts';
import type { ShotInput } from './types.ts';

/**
 * KI-765: a place keeps one light through a visit. Story 1's hangar was lit warm in SH001, night blue in SH002 and
 * SH003 and warm again from SH004: each shot's tint came from its own words, its storyboard's "pre-dawn blue wash"
 * read as dawn and some of its shots' words as night. A move in time within one place is lit as its words say, and
 * the cut into it dips through black.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const OFFICE = 'cast/sets/set-simple-rkp-office-desk.png';
const BOXES = 'cast/props/decoy-plastic-box.png';
const MS = 4000;

const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${who}/base.png` }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
/** A stage in a place, tinted as the planner tints a shot that names `light` (the grade; daylight and none: no tint). */
const stage = (background: string, light: NamedLight | null, o: Partial<RenderStageParams> = {}): RenderStageParams => {
  const tint = tintOfLight(light, true);
  return RenderStageParams.parse({ set: { background, colour: '#ffffff', ...(tint ? { tint } : {}) }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
};
/** A planned stage scene of a channel that keeps a place's light (the planner gave it the light its shot names). */
const shot = (id: string, i: number, background: string, light: NamedLight | null, o: Partial<RenderStageParams> = {}, withLight = true): PlannedScene => ({
  id,
  shotKey: id,
  startMs: i * MS,
  endMs: (i + 1) * MS,
  template: 'stage',
  params: stage(background, light, o),
  source: 'choreography',
  notes: [],
  needs: [],
  fallback: { params: stage(background, light, o), needs: [] },
  fallbackReasons: [],
  ...(withLight ? { light: { named: light, graded: true } } : {}),
});
const tintIn = (x: PlannedScene | SpecScene) => (x.params as RenderStageParams).set.tint ?? null;
const litAs = (scenes: readonly PlannedScene[]) => scenes.map((x) => lightOfTint(tintIn(x)) ?? '-');
const dipsOf = (scenes: readonly PlannedScene[]) => scenes.filter((x) => x.transitionIn === 'dip').map((x) => x.id);

describe('the light a shot names (KI-765)', () => {
  it("reads story 1's storyboard words for the light they mean", () => {
    // The dark before sunrise is not sunrise: its "pre-dawn blue wash" was read as dawn.
    expect(namedLight('Flat even light; a pre-dawn blue colour wash over the stage, no painted shadows.')).toBe('pre-dawn');
    expect(namedLight('Flat even light, pre-dawn blue wash.')).toBe('pre-dawn');
    expect(namedLight('Ordinary work before dawn')).toBe('pre-dawn');
    expect(namedLight('Flat even light; early-morning colour wash.')).toBe('dawn');
    expect(namedLight('Flat even light, dawn wash')).toBe('dawn');
    expect(namedLight('Flat even light; night as a blue colour wash, no shadows.')).toBe('night');
    expect(namedLight('Flat even light, late-day warm wash.')).toBe('dusk');
    expect(namedLight('A hall lit by lanterns')).toBe('candlelight');
    // Daylight named as such: a shot that names it keeps it.
    expect(namedLight('Flat even light, daytime cream wash.')).toBe('day');
    expect(namedLight('Flat even light, neutral daytime wash')).toBe('day');
    expect(namedLight('Flat even light, midday wash')).toBe('day');
    expect(namedLight('Flat even light; morning wash.')).toBe('day');
    // Words inside a longer light's are that light's: the "dawn" of "pre-dawn" is not where this change settles.
    expect(namedLight('Flat even light; a wash moving from pre-dawn to midday')).toBe('day');
    // A wash named by its colour alone names no light: the storyboard gives it to shots of every time.
    expect(namedLight('Flat even light, warm cream wash.')).toBeNull();
    expect(namedLight('Flat even light; muted cream wash.')).toBeNull();
    expect(namedLight('Flat even light; plain cream wash.')).toBeNull();
    expect(namedLight('Flat even light, no shadows')).toBeNull();
  });

  it('a change of light named settles where it ends, unless that is all it names', () => {
    expect(namedLight('Flat even light, wash shifting dawn to midday')).toBe('day');
    expect(namedLight('Flat even light; the wash shifts from night blue to warm cream as the sun rises at sunrise.')).toBe('dawn');
    expect(namedLight('time of day as a colour wash moving from warm cream to pre-dawn blue, no shadows.')).toBe('pre-dawn');
    expect(namedLight('a wash from night to')).toBe('night');
  });

  it('"early morning" the same words call dark blue is the dark before sunrise (GRADE-1, KI-845)', () => {
    // Story 1's roof at five twenty-one in the morning, graded as a warm dawn half an hour before the hangar's pre-dawn.
    expect(namedLight('Flat even light; dark blue early-morning wash, red light flashing flat on and off. G4S cash depot building with a flat roof and a glass pyramid, under an early-morning dark blue colour wash.')).toBe('pre-dawn');
    expect(namedLight('Wide flat stage at early morning under a deep-blue colour wash')).toBe('pre-dawn');
    expect(namedLight('early morning, the sky navy blue and blue-black')).toBe('pre-dawn');
    // No dark blue named: early morning is still dawn.
    expect(namedLight('Flat even light; early-morning colour wash.')).toBe('dawn');
    expect(namedLight('Flat even light; early-morning cream wash.')).toBe('dawn');
    expect(namedLight('Deadpan; a dark comedy in the early morning.')).toBe('dawn');
    expect(namedLight('early morning, a pale blue sky')).toBe('dawn');
    // Dawn and sunrise named outright keep their light, dark blue or not.
    expect(namedLight('Flat even light; dark blue dawn wash.')).toBe('dawn');
    expect(namedLight('a dark-blue sky at sunrise')).toBe('dawn');
    // A dark blue the light changes from is not where it settles.
    expect(namedLight('the wash shifts from night blue to warm cream in the early morning')).toBe('dawn');
    expect(namedLight('early morning, the sky going from dark blue to gold')).toBe('dawn');
    expect(namedLight('early morning, the sky going dark blue to gold')).toBe('dawn');
  });

  it('a visit opened under a dark blue early-morning wash stays in the dark before sunrise (GRADE-1)', () => {
    const roof = 'cast/sets/set-flat-depot-roof.png';
    const words = ['Flat even light; dark blue early-morning wash.', 'Flat even light; early-morning colour wash.', 'Flat even light; early-morning colour wash.'];
    const scenes = words.map((w, i) => shot(`SH${i + 1}`, i, roof, namedLight(w)));
    const { scenes: out } = lightsKept(scenes);
    expect(litAs(out)).toEqual(['pre-dawn', 'pre-dawn', 'pre-dawn']);
    expect(dipsOf(out)).toEqual([]);
  });

  it("the time-of-day light and its tints: pre-dawn's grade is the hand-made cut's", () => {
    expect(lightOf('a pre-dawn wash')).toBe('pre-dawn');
    expect(lightOf('a midday wash')).toBeNull();
    expect(tintOf('a pre-dawn blue wash', true)).toEqual({ colour: '#3d4f9e', opacity: 0.55, keepPops: true });
    expect(tintOf('a pre-dawn blue wash')).toEqual({ colour: '#1d2b5c', opacity: 0.3 });
    // Lighter than the night's grade, so the people still read.
    expect(tintOf('pre-dawn', true)!.opacity).toBeLessThan(tintOf('night', true)!.opacity);
    expect(tintOfLight('day', true)).toBeNull();
    expect(tintOfLight(null, true)).toBeNull();
    for (const light of ['pre-dawn', 'night', 'dusk', 'candlelight', 'dawn'] as const) {
      expect(lightOfTint(tintOfLight(light, true))).toBe(light);
      expect(lightOfTint(tintOfLight(light))).toBe(light);
    }
    expect(lightOfTint({ colour: '#123456', opacity: 0.5 })).toBeNull();
    expect(lightOfTint(null)).toBeNull();
  });

  it('lights of the same time: never a move in time between them', () => {
    expect(sameTime('night', 'pre-dawn')).toBe(true);
    expect(sameTime('pre-dawn', 'night')).toBe(true);
    expect(sameTime('candlelight', 'night')).toBe(true);
    expect(sameTime('pre-dawn', 'dawn')).toBe(true);
    expect(sameTime('dawn', 'day')).toBe(true);
    expect(sameTime('dusk', 'dusk')).toBe(true);
    expect(sameTime('night', 'dawn')).toBe(false);
    expect(sameTime('pre-dawn', 'day')).toBe(false);
    expect(sameTime('dusk', 'night')).toBe(false);
  });
});

describe('a place keeps one light through a visit (KI-765)', () => {
  it("story 1's hangar: pre-dawn through the visit, whatever light each shot's words named", () => {
    const story = [shot('SH001', 0, HANGAR, 'pre-dawn'), shot('SH002', 1, HANGAR, 'night'), shot('SH003', 2, HANGAR, 'night'), shot('SH004', 3, HANGAR, null), shot('SH005', 4, HANGAR, 'pre-dawn')];
    const r = lightsKept(story);
    expect(litAs(r.scenes)).toEqual(['pre-dawn', 'pre-dawn', 'pre-dawn', 'pre-dawn', 'pre-dawn']);
    expect(dipsOf(r.scenes)).toEqual([]);
    expect(r.scenes[1]!.notes).toEqual(['lit as its place through the visit: pre-dawn (its own words name night) (KI-765)']);
    expect(r.scenes[3]!.notes).toEqual(['lit as its place through the visit: pre-dawn (its own words name none) (KI-765)']);
    // A scene lit as it was is left as it was.
    expect(r.scenes[0]).toBe(story[0]);
    expect(r.scenes[4]).toBe(story[4]);
    expect(r.notes).toEqual([]);
  });

  it('a shot that names no light takes the light its visit names, before it or after it', () => {
    const r = lightsKept([shot('SH001', 0, HANGAR, null), shot('SH002', 1, HANGAR, null), shot('SH003', 2, HANGAR, 'dusk'), shot('SH004', 3, HANGAR, null)]);
    expect(litAs(r.scenes)).toEqual(['dusk', 'dusk', 'dusk', 'dusk']);
    // A visit that names none stays as it was: daylight.
    expect(litAs(lightsKept([shot('SH001', 0, OFFICE, null), shot('SH002', 1, OFFICE, null)]).scenes)).toEqual(['-', '-']);
  });

  it(`first back after a cutaway of at most ${LIGHT_CUTAWAY} shots, a place is lit as it was left`, () => {
    const back = (cutaways: number, light: NamedLight | null) => {
      const between = Array.from({ length: cutaways }, (_, k) => shot(`SH1${k}`, 1 + k, OFFICE, 'day'));
      return litAs(lightsKept([shot('SH001', 0, HANGAR, 'pre-dawn'), ...between, shot('SH002', cutaways + 1, HANGAR, light), shot('SH003', cutaways + 2, HANGAR, null)]).scenes).slice(cutaways + 1);
    };
    expect(back(1, null)).toEqual(['pre-dawn', 'pre-dawn']);
    expect(back(LIGHT_CUTAWAY, null)).toEqual(['pre-dawn', 'pre-dawn']);
    // A light of the same time named: still the place's light as it was left.
    expect(back(1, 'dawn')).toEqual(['pre-dawn', 'pre-dawn']);
    // Longer away, the place is lit as its own words say (none: daylight).
    expect(back(LIGHT_CUTAWAY + 1, null)).toEqual(['-', '-']);
    // Another time named: its own light, and no dip (the cutaway marks the move).
    const r = lightsKept([shot('SH001', 0, HANGAR, 'pre-dawn'), shot('SH002', 1, OFFICE, 'day'), shot('SH003', 2, HANGAR, 'day')]);
    expect(litAs(r.scenes)).toEqual(['pre-dawn', '-', '-']);
    expect(dipsOf(r.scenes)).toEqual([]);
  });

  it('a move in time within one place is lit as its words say, and the cut into it dips through black', () => {
    // Story 1's hangar: the pre-dawn of the robbery, then the water cannon "around one in the afternoon".
    const r = lightsKept([shot('SH100', 0, HANGAR, 'pre-dawn'), shot('SH101', 1, HANGAR, 'day'), shot('SH102', 2, HANGAR, null), shot('SH103', 3, HANGAR, 'day')]);
    expect(litAs(r.scenes)).toEqual(['pre-dawn', '-', '-', '-']);
    expect(dipsOf(r.scenes)).toEqual(['SH101']);
    expect(r.scenes[1]!.notes).toEqual(['a move in time within one place, pre-dawn to daylight: the cut into it dips through black (KI-765)']);
    expect(r.notes).toEqual(['SH101: a move in time within one place (pre-dawn to daylight), marked with a dip']);
    // Night to sunrise, and a rewind from sunrise to the night before.
    expect(dipsOf(lightsKept([shot('SH019', 0, HANGAR, 'night'), shot('SH020', 1, HANGAR, 'dawn')]).scenes)).toEqual(['SH020']);
    expect(dipsOf(lightsKept([shot('SH075', 0, HANGAR, 'dawn'), shot('SH076', 1, HANGAR, 'night')]).scenes)).toEqual(['SH076']);
    // Lights of one time are never a move: the visit keeps its first.
    const same = lightsKept([shot('SH080', 0, HANGAR, 'dawn'), shot('SH081', 1, HANGAR, 'day')]);
    expect(litAs(same.scenes)).toEqual(['dawn', 'dawn']);
    expect(dipsOf(same.scenes)).toEqual([]);
    // Each light is the same time as the visit's own or not: the dark before sunrise, sunrise, then the day.
    const on = lightsKept([shot('SH001', 0, HANGAR, 'pre-dawn'), shot('SH002', 1, HANGAR, 'dawn'), shot('SH003', 2, HANGAR, 'day')]);
    expect(litAs(on.scenes)).toEqual(['pre-dawn', 'pre-dawn', '-']);
    expect(dipsOf(on.scenes)).toEqual(['SH003']);
  });

  it('the simple staging kept behind a scene is lit the same', () => {
    const r = lightsKept([shot('SH001', 0, HANGAR, 'pre-dawn'), shot('SH002', 1, HANGAR, 'night')]);
    expect(r.scenes[1]!.fallback!.params.set.tint).toEqual({ colour: '#3d4f9e', opacity: 0.55, keepPops: true });
    expect(r.scenes[1]!.fallback!.params.set.tint).toEqual(tintIn(r.scenes[1]!));
  });

  it('only scenes the planner gave a light take part: every other channel is lit as it was', () => {
    const plain = [shot('SH001', 0, HANGAR, 'pre-dawn', {}, false), shot('SH002', 1, HANGAR, 'night', {}, false), shot('SH003', 2, HANGAR, 'day', {}, false)];
    const r = lightsKept(plain);
    expect(r.scenes).toEqual(plain);
    expect(r.notes).toEqual([]);
    // A scene with no place (an insert card) ends a visit, as a cutaway does.
    const card = { ...shot('SH002', 1, HANGAR, null), params: RenderStageParams.parse({ ...stage(HANGAR, null), set: { colour: '#f6c453', pattern: 'sunburst' } }) };
    const around = lightsKept([shot('SH001', 0, HANGAR, 'pre-dawn'), card, shot('SH003', 2, HANGAR, null)]);
    expect(litAs(around.scenes)).toEqual(['pre-dawn', '-', 'pre-dawn']);
    expect(around.scenes[1]).toBe(card);
  });
});

describe('a dip in the scene builder and the render spec (KI-765)', () => {
  const build = (planned: PlannedScene[]) => buildScenes({ planned, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', grounded: true, spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });
  const props = (p: RenderStageParams) => p.props.map((x) => x.sprite);
  // A crewman and a reader by the boxes; the next shot of the hangar, a little tighter, opens on the crewman alone.
  const first = { actors: [actor('c1', 'crew-1', 0.3), actor('r1', 'reader', 0.7)], props: [{ id: 'p1', sprite: BOXES, height: 0.1, keys: [{ atMs: 0, x: 0.55, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' as const }] };
  const second = { actors: [actor('c1', 'crew-1', 0.3)], camera: { keys: [{ atMs: 0, zoom: 1.1, x: 0.04, y: 0, ease: 'smooth' as const }] } };
  const story = (later: NamedLight) => [shot('SH100', 0, HANGAR, 'pre-dawn', first), shot('SH101', 1, HANGAR, later, second)];

  it('at a straight cut within one place the camera, the people and the objects carry on', () => {
    const built = build(story('pre-dawn'));
    const [a, b] = built.final.map((x) => x.params as RenderStageParams);
    expect(built.final.map((x) => x.transitionIn)).toEqual([undefined, undefined]);
    expect(a!.actors.find((x) => x.id === 'r1')!.exit).toBeDefined();
    expect(b!.camera.keys[0]).toMatchObject({ zoom: 1, x: 0 });
    expect(props(b!)).toEqual([BOXES]);
  });

  it('at a move in time within one place: a dip, the camera and the people free at it, the objects left there still there', () => {
    const built = build(story('day'));
    const [a, b] = built.final.map((x) => x.params as RenderStageParams);
    expect(built.final.map((x) => x.transitionIn)).toEqual([undefined, 'dip']);
    // No one need walk off before a dip.
    expect(a!.actors.find((x) => x.id === 'r1')!.exit).toBeUndefined();
    // The next shot opens on its own framing, the objects the shot before left lying about still there.
    expect(b!.camera.keys[0]).toMatchObject({ zoom: 1.1, x: 0.04 });
    expect(props(b!)).toEqual([BOXES]);
    expect(a!.set.tint).toEqual({ colour: '#3d4f9e', opacity: 0.55, keepPops: true });
    expect(b!.set.tint).toBeUndefined();
    expect(built.notes).toEqual(expect.arrayContaining(['SH101: a move in time within one place (pre-dawn to daylight), marked with a dip']));
  });

  it('the render spec dips out of the shot before it and into it; every other cut stays a cut', () => {
    const scene = (id: string, i: number, dip = false): SpecScene => ({ id, shotKey: id, startMs: 1000 + i * MS, endMs: 1000 + (i + 1) * MS, template: 'stage', params: stage(HANGAR, null), ...(dip ? { transitionIn: 'dip' as const } : {}) });
    const words = [{ id: 'w0', text: 'Back', startMs: 1000, endMs: 1400 }];
    const assemble = (titleMs: number) => assembleSpec({ scenes: [scene('SH100', 0), scene('SH101', 1, true), scene('SH102', 2)], shots: [], words, title: { text: 'T', subtitle: null }, width: 640, height: 360, titleMs }).spec.scenes.filter((x) => x.shotKey).map((x) => [x.id, x.transitionIn, x.transitionOut]);
    expect(assemble(1000)).toEqual([['SH100', 'cut', 'dip'], ['SH101', 'dip', 'cut'], ['SH102', 'cut', 'fade']]);
    // Without a title card the first shot still fades in from black.
    expect(assemble(0)[0]).toEqual(['SH100', 'fade', 'dip']);
  });
});

describe('the look judge is told the light a scene is graded for (KI-765)', () => {
  const words = (lighting: string): ShotInput => ({ key: 'SH001', spec: { lighting, environment: { description: 'The hangar' }, mood: 'Still' } }) as unknown as ShotInput;
  it('from the grade the scene carries: its place\'s light through the visit, not its own words', () => {
    expect(gradedLight({ template: 'stage', params: stage(HANGAR, 'pre-dawn') }, words('pre-dawn blue wash'))).toBe('pre-dawn');
    // Its words name night; the visit lit it pre-dawn.
    expect(gradedLight({ template: 'stage', params: stage(HANGAR, 'pre-dawn') }, words('night'))).toBe('pre-dawn');
    // Its words name daylight; the visit lit it at dusk.
    expect(gradedLight({ template: 'stage', params: stage(HANGAR, 'dusk') }, words('midday wash'))).toBe('dusk');
    expect(gradedLight({ template: 'stage', params: stage(HANGAR, null) }, words('night'))).toBeNull();
    expect(gradedLight({ template: 'stage', params: stage(HANGAR, 'night') }, undefined)).toBeNull();
  });
});
