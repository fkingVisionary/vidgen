import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { visualPolicy } from '../visual-policy.ts';
import { checkCastPlan, type ArtDirectionOutput } from './direction.ts';
import { estimateRender, expectedNeeds, kindDrawingNeeds } from './estimate.ts';
import type { RenderInputs } from './inputs.ts';
import {
  KIND_DRAWINGS_MAX,
  KIND_LEFT_OUT_NOTE,
  KIND_STAND_IN_NOTE,
  drawingThing,
  kindDrawingsAtMost,
  kindDrawingsFor,
  kindsCheck,
  oneOf,
  seenOf,
  standInFor,
  storyThings,
  wrongThing,
  type Particular,
} from './kinds.ts';
import { kindMentions } from './place-words.ts';
import { castKeyOf, checkNewCast, stageFromChoreography } from './plan.ts';
import type { SceneOutput } from './schemas.ts';
import type { CastIndex, CastPlan, ShotInput, StageWord } from './types.ts';

/**
 * KIND-1 (KI-838). Story 1 has two helicopters of its own, the police's two EC135s and the robbers' stolen Bell 206.
 * The plan drew neither; the library had "The abandoned Bell 206 JetRanger" (the robbers' one, where it was found), and
 * the choreographer staged it, brick red, as the police's helicopters at Sörentorp and Panaxia (SH018, SH019, SH020,
 * SH024). Code now knows which particular thing a drawing is, and never stands it in for another of its kind.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));

const palette = (...p: string[]) => ({ palette: p, silhouette: null, props: [] });
// Story 1's own helicopters, as its storyboard has them.
const POLICE = subject('CS04', { name: 'The two police EC135 helicopters', kind: 'VEHICLE', description: "Stockholm's two police helicopters, drawn as flat cartoon EC135s side by side inside the hangar.", visualIdentity: palette('white', 'sky blue') });
const STOLEN = subject('CS06', { name: 'The stolen Bell 206 JetRanger', kind: 'VEHICLE', description: "The robbers' helicopter, stolen overnight from Roslagens helikopterflyg in Norrtälje.", visualIdentity: palette('brick red', 'warm cream') });
const BOXES = subject('CS05', { name: 'The decoy boxes', kind: 'OBJECT', description: 'Two plastic boxes with blinking red lights left at the hangar entrance.' });
const CUP = subject('CS59', { name: 'Coffee cup', kind: 'OBJECT', description: 'Plain paper coffee cup handed over the counter.' });
const CREWS = subject('S-CREWS', { name: 'the helicopter crews', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const SUBJECTS = [CREWS, POLICE, BOXES, STOLEN, CUP];
const THINGS = storyThings(SUBJECTS);
const thing = (key: string): Particular => THINGS.find((t) => t.key === key)!;

const BELL = { key: 'the-abandoned-bell-206-jetranger', name: 'The abandoned Bell 206 JetRanger', description: 'a brick red Bell 206 JetRanger helicopter, abandoned' };
const POLICE_HELI = { key: 'police-ec135-helicopter', name: 'police EC135 helicopter', description: 'a single police EC135 helicopter, white and sky blue' };
const HELI = { key: 'helicopter', name: 'Helicopter', description: 'a single helicopter' };
const CAR = { key: 'police-car', name: 'Police car', description: 'a single police car' };

describe('KIND-1: the words that name a large kind', () => {
  it('each naming: whether it names several, the words that pick it out, and whether it is the thing itself', () => {
    expect(kindMentions('The two police EC135 helicopters')).toEqual([{ kind: 'helicopter', several: true, mods: ['police', 'ec135'], phrase: 'the two police ec135 helicopters', head: true }]);
    expect(kindMentions('police even moved their helicopters to safety at Sörentorp')).toMatchObject([{ kind: 'helicopter', several: true, mods: [], head: true }]);
    expect(kindMentions("the robbers' stolen helicopter lands")).toMatchObject([{ several: false, mods: ['robbers', 'stolen'], head: true }]);
    expect(kindMentions('A police car and a stolen helicopter')).toMatchObject([
      { kind: 'car', mods: ['police'] },
      { kind: 'helicopter', mods: ['stolen'] },
    ]);
    // Read without knowing which words are nouns: a verb after it is still the thing itself.
    expect(kindMentions('Around eight the helicopter turns up')).toMatchObject([{ kind: 'helicopter', mods: [], head: true }]);
    expect(kindMentions('No police helicopter will follow it')).toMatchObject([{ mods: ['police'], head: true }]);
  });

  it('a part of one, its people, a happening, a picture or a place named after it is not the thing itself', () => {
    for (const t of ['a helicopter rotor turns', 'the helicopter crews stood by', 'the police helicopter base', 'The helicopter robbery', 'a helicopter pictogram'])
      expect(kindMentions(t).map((m) => m.head)).toEqual([false]);
    // A thing of the place named after it is no naming at all ("a helicopter pad").
    expect(kindMentions('a helicopter pad')).toEqual([]);
  });
});

describe('KIND-1: which particular thing a drawing is', () => {
  it("the story's own things of a large kind: the words that pick each out, and whether its name names several", () => {
    expect(THINGS.map((t) => [t.key, t.kind, [...t.marks].sort(), t.several])).toEqual([
      ['CS04', 'helicopter', ['ec135', 'police'], true],
      ['CS06', 'helicopter', ['206', 'bell', 'robber', 'stolen'], false],
    ]);
    // Small things (a box, a cup), people and places are not read.
    expect(storyThings([BOXES, CUP, CREWS, subject('L1', { name: 'The cruise ferry', kind: 'LOCATION' })])).toEqual([]);
    // Only a description's first words say what it is: the news helicopter is not picked out by "police".
    const news = subject('CS09', { name: 'The news helicopter', kind: 'VEHICLE', description: "The TV station's helicopter, which filmed the police helicopters overhead." });
    expect([...storyThings([news])[0]!.marks]).not.toContain('police');
    // A name that does not name its kind: the description's first words say whether it is several.
    const air = subject('CS10', { name: 'Air One', kind: 'VEHICLE', description: 'The two helicopters of the air ambulance, red and white.' });
    expect(storyThings([air])).toMatchObject([{ key: 'CS10', kind: 'helicopter', several: true }]);
    expect(storyThings([subject('CS11', { name: 'The air ambulance helicopter', kind: 'VEHICLE', description: 'One of the two helicopters of the air ambulance.' })])).toMatchObject([{ several: false }]);
    expect(thing('CS04').palette).toEqual(['white', 'sky blue']);
  });

  it("a drawing is the story's thing its words pick out; else itself where its name is a particular one; else none", () => {
    expect(drawingThing(BELL, THINGS)?.key).toBe('CS06');
    expect(drawingThing(POLICE_HELI, THINGS)?.key).toBe('CS04');
    // A helicopter that is no particular one may stand for any.
    expect(drawingThing(HELI, THINGS)).toBeNull();
    expect(drawingThing({ key: 'h2', name: 'A helicopter', description: 'a red helicopter' }, THINGS)).toBeNull();
    // Words that say only how it is drawn or where it is pick nothing out.
    expect(drawingThing({ key: 'h3', name: 'The small cartoon helicopter', description: 'a helicopter' }, THINGS)).toBeNull();
    // A particular name of a thing the storyboard does not have: the drawing is that one.
    const coast = drawingThing({ key: 'coastguard', name: "The coastguard's yellow helicopter", description: 'a yellow helicopter' }, THINGS);
    expect(coast).toMatchObject({ key: 'drawing:coastguard', kind: 'helicopter', several: false });
    // Not a large thing at all.
    expect(drawingThing({ key: 'cup', name: 'The coffee cup', description: 'a paper cup' }, THINGS)).toBeNull();
    // Two things pick it out as much as each other: none.
    const both = { key: 'both', name: 'Stolen police helicopter', description: 'a helicopter' };
    expect(drawingThing(both, THINGS)).toBeNull();
  });
});

describe('KIND-1: whether the staged drawing is the wrong thing for a shot', () => {
  const bell = drawingThing(BELL, THINGS)!;
  const police = drawingThing(POLICE_HELI, THINGS)!;

  it("story 1: the robbers' helicopter is never the police's at Sörentorp and Panaxia", () => {
    expect(wrongThing(bell, 'police even moved their helicopters to safety at Sörentorp', '', THINGS)).toEqual({ phrase: 'police even moved their helicopters', meant: thing('CS04') });
    expect(wrongThing(bell, 'The night before the fifteenth helicopters and heavily armed officers waited at Panaxia', '', THINGS)?.meant?.key).toBe('CS04');
    // The words name no helicopter: the storyboard's, of what is seen, do.
    const seen = 'Panaxia yard in a day wash, depot intact, the two helicopters still parked. Show the reported stand-down at Panaxia.';
    expect(wrongThing(bell, 'When nothing happened the operation was reportedly called off', seen, THINGS)).toMatchObject({ phrase: 'the two helicopters still parked', meant: { key: 'CS04' } });
  });

  it('where it is the one named, or may be, it stands', () => {
    expect(wrongThing(bell, 'Around eight the helicopter turns up Abandoned at a forest edge', 'the empty helicopter at the forest edge', THINGS)).toBeNull();
    expect(wrongThing(bell, 'Police found the helicopter abandoned', '', THINGS)).toBeNull();
    expect(wrongThing(bell, 'they flew off in a stolen helicopter', '', THINGS)).toBeNull();
    expect(wrongThing(bell, "the robbers' helicopter and the police helicopters", '', THINGS)).toBeNull();
    // The words that name it by its own marks decide, whatever is seen.
    expect(wrongThing(bell, 'the stolen helicopter took off', 'the two helicopters still parked', THINGS)).toBeNull();
    // One naming that may be it is enough.
    expect(wrongThing(bell, 'police helicopters circled as a helicopter landed', '', THINGS)).toBeNull();
    // The police's drawing where their helicopters are named, and where one of them is.
    expect(wrongThing(police, 'police even moved their helicopters to safety', '', THINGS)).toBeNull();
    expect(wrongThing(police, 'a police helicopter lifts off', '', THINGS)).toBeNull();
    // Words that may be either do not tell: what is seen does.
    expect(wrongThing(bell, 'the helicopter waited', 'the two helicopters still parked', THINGS)?.meant?.key).toBe('CS04');
    // Named in no way, heard or seen: left as staged.
    expect(wrongThing(bell, 'The sun came up on a very unrobbed building', 'A flat round sun climbs behind the depot.', THINGS)).toBeNull();
  });

  it("another thing's words and none of its own, or several where it is one: wrong", () => {
    expect(wrongThing(bell, 'No police helicopter will follow it', '', THINGS)).toMatchObject({ meant: { key: 'CS04' } });
    // The police's drawing where the words name the robbers' one.
    expect(wrongThing(police, "the robbers' stolen helicopter lands on the roof", '', THINGS)).toMatchObject({ meant: { key: 'CS06' } });
    // Several where there is no one thing of several to mean.
    expect(wrongThing(bell, 'helicopters', '', [bell])).toEqual({ phrase: 'helicopters', meant: null });
  });

  it('a part of one is not a naming of it: the rest decides', () => {
    // A rotor alone names no helicopter: what is seen is read instead.
    expect(wrongThing(bell, 'a helicopter rotor turns', 'the parked helicopters', THINGS)?.meant?.key).toBe('CS04');
    expect(wrongThing(bell, 'the police helicopter base', '', THINGS)).toBeNull();
  });
});

describe('KIND-1: the drawing that stands in', () => {
  const bell = drawingThing(BELL, THINGS)!;
  const wrong = wrongThing(bell, 'police even moved their helicopters', '', THINGS)!;

  it("the meant thing's own drawing first, else one of the kind that is no particular thing, else none", () => {
    expect(standInFor(wrong, bell, [HELI, CAR, POLICE_HELI], THINGS)).toBe(POLICE_HELI.key);
    expect(standInFor(wrong, bell, [CAR, HELI], THINGS)).toBe(HELI.key);
    expect(standInFor(wrong, bell, [CAR], THINGS)).toBeNull();
    // Another particular one of the kind never stands in.
    expect(standInFor(wrong, bell, [{ key: 'coastguard', name: "The coastguard's yellow helicopter", description: 'a yellow helicopter' }], THINGS)).toBeNull();
    expect(standInFor({ ...wrong, meant: null }, bell, [POLICE_HELI, HELI], THINGS)).toBe(HELI.key);
  });

  it('one of a thing named as several', () => {
    expect(oneOf(thing('CS04'))).toBe('police EC135 helicopter');
    expect(oneOf(thing('CS06'))).toBe('The stolen Bell 206 JetRanger');
    expect(oneOf({ name: 'Both patrol boxes', several: true })).toBe('patrol box');
    expect(oneOf({ name: 'Two ferries', several: true })).toBe('ferry');
  });
});

/** A story-1 shot: what is seen, and when (the words over it). */
const SHOT = (key: string, startMs: number, description: string, purpose = 'p'): ShotInput => ({
  key,
  sectionKey: 'SC01',
  startMs,
  endMs: startMs + 4000,
  treatment: 'CINEMATIC_RECONSTRUCTION',
  infoClass: 'RECONSTRUCTION',
  spec: {
    purpose,
    description,
    composition: 'c',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: null, intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A helicopter pad' },
    objects: [],
    lighting: 'day',
    mood: 'm',
    transitionIn: 'CUT',
    transitionOut: 'CUT',
    continuity: { subjectKeys: [], notes: [] },
    mustShow: [],
    mustAvoid: [],
    specifics: [],
    overlays: [],
    uncertaintyDevice: 'NONE',
    dataSpec: null,
    depiction: 'RECONSTRUCTED',
    styleOverrides: {},
    notes: [],
  },
  subjects: [{ subjectKey: 'S-CREWS', detail: { role: 'PRIMARY', action: 'acts', interactions: [], likeness: 'PERIOD_GENERIC', speaks: null } }],
  beatFunctions: [],
  beatTitle: null,
  sourcedImage: null,
});

const SHOTS = [
  SHOT('SH018', 0, 'The task-force base at Sörentorp: the same two helicopters already parked on a pad.'),
  SHOT('SH082', 4000, 'A flat treeline, a jogging track; the empty helicopter at the forest edge.'),
  SHOT('SH090', 8000, 'A courtroom with a judge.'),
  SHOT('SH084', 12000, 'Two helicopters on the pad.'),
];
const say = (startMs: number, text: string): StageWord[] => text.split(' ').map((t, i) => ({ id: `w${startMs / 100 + i + 1}`, text: t, startMs: startMs + i * 300 + 50, endMs: startMs + i * 300 + 250 }));
const WORDS = [...say(0, 'police even moved their helicopters to safety at Sörentorp'), ...say(4000, 'Around eight the helicopter turns up abandoned'), ...say(12000, 'the stolen helicopter lands beside them')];

describe('KIND-1: in the plan', () => {
  const person = (key: string) => ({ key, name: key, description: `the library's ${key}`, basis: 'GENERIC' as const, nameLabel: false, poses: [] });
  const library = (props: CastIndex['props']): CastIndex => ({ characters: [person('crew-1'), person('crew-2')], props, sets: [{ key: 'pad', name: 'Pad', description: 'a helicopter pad' }] });
  type Ctx = Parameters<typeof stageFromChoreography>[2];
  const ctx = (props: CastIndex['props'], plan: CastPlan | null = null): Ctx => ({ subjects: SUBJECTS, words: WORDS, cast: library(props), guide: sayWhat, plan });
  type Actor = SceneOutput['actors'][number];
  /** The first word heard over a shot. */
  const first = (shotKey: string) => `w${SHOTS.find((x) => x.key === shotKey)!.startMs / 100 + 1}`;
  const act = (id: string, character: string, x: number, at: string): Actor => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at, from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGate: null }) as unknown as Actor;
  type Prop = SceneOutput['props'][number];
  const heli = (k: string): Prop => ({ id: 'heli', prop: k, height: 0.4, keys: [{ at: 'FIRST', x: 0.7, y: 0.9, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests' });
  const scene = (shotKey: string, props: Prop[]): SceneOutput => ({
    shotKey,
    set: 'pad',
    colour: null,
    actors: [act('a1', 'crew-1', 0.3, first(shotKey)), act('a2', 'crew-2', 0.42, first(shotKey))],
    props: props.map((p) => ({ ...p, keys: p.keys.map((k) => ({ ...k, at: first(shotKey) })) })),
    pops: [],
    shapes: [],
    camera: [],
  });
  const none = (c: Ctx) => checkNewCast({ characters: [], poses: [], props: [], sets: [] }, c, []);
  const stage = (sc: SceneOutput, shot: ShotInput, c: Ctx) => {
    const r = stageFromChoreography(sc, shot, c, none(c));
    if (!r.ok) throw new Error(r.reasons.join('; '));
    return r;
  };
  const sprites = (r: ReturnType<typeof stage>) => r.params.props.map((p) => p.sprite);

  it("SH018: the police's own drawing stands in for the robbers' one, noted", () => {
    const c = ctx([BELL, POLICE_HELI]);
    const r = stage(scene('SH018', [heli(BELL.key)]), SHOTS[0]!, c);
    expect(sprites(r)).toEqual([`cast/props/${POLICE_HELI.key}.png`]);
    expect(r.notes).toContain(`prop "heli": "${POLICE_HELI.key}" ${KIND_STAND_IN_NOTE}: "${BELL.key}" is The stolen Bell 206 JetRanger, not The two police EC135 helicopters (KIND-1)`);
  });

  it("SH082: the robbers' helicopter where it turns up is kept", () => {
    const r = stage(scene('SH082', [heli(BELL.key)]), SHOTS[1]!, ctx([BELL, POLICE_HELI]));
    expect(sprites(r)).toEqual([`cast/props/${BELL.key}.png`]);
    expect(r.notes.some((n) => n.includes('KIND-1'))).toBe(false);
  });

  it('with no police drawing, a helicopter that is no particular one; with none of the kind, the prop is left out', () => {
    const generic = stage(scene('SH018', [heli(BELL.key)]), SHOTS[0]!, ctx([BELL, HELI]));
    expect(sprites(generic)).toEqual([`cast/props/${HELI.key}.png`]);
    const out = stage(scene('SH018', [heli(BELL.key)]), SHOTS[0]!, ctx([BELL, CAR]));
    expect(out.params.props).toEqual([]);
    expect(out.notes.filter((n) => n.includes('KIND-1'))).toEqual([`prop "heli" ${KIND_LEFT_OUT_NOTE}: "${BELL.key}" is The stolen Bell 206 JetRanger, not The two police EC135 helicopters, and no drawing of that one can stand in (KIND-1)`]);
    // The people of the shot stay.
    expect(out.params.actors.map((a) => a.id)).toEqual(['a1', 'a2']);
  });

  it("the plan's drawing of the police's helicopters stands in, before the library's", () => {
    const plan: CastPlan = {
      source: 'ai',
      period: 'Stockholm, 2009',
      characters: [],
      props: [{ key: 'police-ec135-helicopter', name: 'police EC135 helicopter', description: 'a single police EC135 helicopter', reuse: false, sizeVsPerson: 1.5 }],
      sets: [],
      notes: [],
    };
    // An older drawing of them in the library comes first there: the plan's is chosen.
    const patrol = { key: 'patrol-ec135', name: 'Police EC135 helicopter', description: 'a white and blue police helicopter' };
    const r = stage(scene('SH018', [heli(BELL.key)]), SHOTS[0]!, ctx([BELL, HELI, patrol, POLICE_HELI], plan));
    expect(sprites(r)).toEqual([`cast/props/${POLICE_HELI.key}.png`]);
    expect(sprites(stage(scene('SH018', [heli(BELL.key)]), SHOTS[0]!, ctx([BELL, HELI, patrol, POLICE_HELI])))).toEqual([`cast/props/${patrol.key}.png`]);
  });

  it('the words heard over the shot decide before what the storyboard says is seen', () => {
    const r = stage(scene('SH084', [heli(BELL.key)]), SHOTS[3]!, ctx([BELL, POLICE_HELI]));
    expect(sprites(r)).toEqual([`cast/props/${BELL.key}.png`]);
  });

  it('a drawing of the kind that is no particular one is never swapped', () => {
    const r = stage(scene('SH018', [heli(HELI.key)]), SHOTS[0]!, ctx([BELL, HELI, POLICE_HELI]));
    expect(sprites(r)).toEqual([`cast/props/${HELI.key}.png`]);
  });
});

describe("KIND-1: the plan draws the story's own things another of their kind stands in for", () => {
  const keyOf = (name: string) => castKeyOf(name);
  const plain = (key: string, name: string) => ({ key, name, description: `a single ${name}`, reuse: false, sizeVsPerson: 1.5 });

  it('drawn where the plan draws another of its kind and a staged shot names it: one of it, in its colours, at its size', () => {
    const notes: string[] = [];
    const added = kindDrawingsFor([plain(BELL.key, BELL.name)], { shots: SHOTS, subjects: SUBJECTS, library: [] }, keyOf, notes);
    expect(added).toEqual([{ key: 'police-ec135-helicopter', name: 'police EC135 helicopter', description: 'a single police EC135 helicopter, white and sky blue', reuse: false, sizeVsPerson: 1.5, large: true }]);
    expect(notes).toEqual(['CS04 (The two police EC135 helicopters) is drawn as "police-ec135-helicopter": the plan drew another helicopter of the story and none of it, and a shot would stand that one in for it (KIND-1)']);
  });

  it("the library's drawing of it is reused", () => {
    const notes: string[] = [];
    const lib = { key: 'patrol-ec135', name: 'Police EC135 helicopter', description: 'a white and blue police helicopter' };
    const added = kindDrawingsFor([plain(BELL.key, BELL.name)], { shots: SHOTS, subjects: SUBJECTS, library: [BELL, lib] }, keyOf, notes);
    expect(added).toEqual([{ key: 'patrol-ec135', name: 'Police EC135 helicopter', description: 'a white and blue police helicopter', reuse: true, sizeVsPerson: 1.5, large: true }]);
    expect(notes[0]).toContain('is drawn by the library\'s "patrol-ec135"');
  });

  it('none where the plan draws none of the kind, or both, or no staged shot names it', () => {
    const empty = (props: CastPlan['props'], shots = SHOTS) => kindDrawingsFor(props, { shots, subjects: SUBJECTS, library: [] }, keyOf, []);
    expect(empty([])).toEqual([]);
    expect(empty([plain(BELL.key, BELL.name), plain(POLICE_HELI.key, POLICE_HELI.name)])).toEqual([]);
    // A generic helicopter is neither of the story's.
    expect(empty([plain(HELI.key, HELI.name)])).toEqual([]);
    expect(empty([plain(BELL.key, BELL.name)], [SHOTS[1]!, SHOTS[2]!])).toEqual([]);
  });

  it('a key already taken gets a number', () => {
    const added = kindDrawingsFor([plain(BELL.key, BELL.name), { ...plain('police-ec135-helicopter', 'Police tape'), sizeVsPerson: 0.2 }], { shots: SHOTS, subjects: SUBJECTS, library: [] }, keyOf, []);
    expect(added.map((p) => p.key)).toEqual(['police-ec135-helicopter-2']);
  });

  it(`at most ${KIND_DRAWINGS_MAX} a render, the rest noted`, () => {
    const boat = (k: string, name: string) => subject(k, { name, kind: 'VEHICLE', description: `${name}.` });
    const boats = [boat('B1', 'The harbour police boat'), boat('B2', "The smugglers' speedboat"), boat('B3', "The coastguard's rescue boat"), boat('B4', "The tourists' pleasure boat")];
    const shots = [SHOT('SH001', 0, "The harbour police boat, the smugglers' speedboat, the coastguard's rescue boat and the tourists' pleasure boat in the harbour.")];
    const notes: string[] = [];
    const subjects = [...boats];
    const things = storyThings(subjects);
    expect(things.map((t) => t.key)).toEqual(['B1', 'B2', 'B3', 'B4']);
    const added = kindDrawingsFor([plain('police-boat', 'The harbour police boat')], { shots, subjects, library: [] }, keyOf, notes);
    expect(added).toHaveLength(KIND_DRAWINGS_MAX);
    expect(notes.filter((n) => n.includes(`this plan already adds ${KIND_DRAWINGS_MAX}`))).toHaveLength(things.length - 1 - KIND_DRAWINGS_MAX);
    expect(kindDrawingsAtMost(subjects)).toBe(KIND_DRAWINGS_MAX);
  });

  it("the art director's plan gets the drawing, sized as a large thing", () => {
    const empty: CastIndex = { characters: [], props: [], sets: [] };
    const out: ArtDirectionOutput = { period: 'Stockholm, 2009', characters: [], props: [{ key: BELL.key, name: BELL.name, description: BELL.description, reuse: false, sizeVsPerson: 1.5 }], sets: [], unseen: [], notes: [] } as unknown as ArtDirectionOutput;
    const plan = checkCastPlan(out, { shots: SHOTS, subjects: SUBJECTS, cast: empty, visual: visualPolicy(sayWhat.profile), people: true });
    const police = plan.props.find((p) => p.key === 'police-ec135-helicopter');
    expect(police).toMatchObject({ name: 'police EC135 helicopter', reuse: false });
    expect(police!.sizeVsPerson).toBeGreaterThan(1);
    expect(plan.notes.some((n) => n.startsWith('CS04 (The two police EC135 helicopters) is drawn as'))).toBe(true);
  });
});

describe('KIND-1: counted and reported', () => {
  it("the estimate counts the drawings a render may add: all but one of each kind's own things, at most the cap", () => {
    expect(kindDrawingsAtMost(SUBJECTS)).toBe(1);
    expect(kindDrawingsAtMost([STOLEN])).toBe(0);
    expect(kindDrawingsAtMost([BOXES, CUP])).toBe(0);
    expect(kindDrawingNeeds({ subjects: SUBJECTS })).toEqual([{ kind: 'prop', key: 'own-thing-1', spec: { key: 'own-thing-1', name: "One of the story's own things 1", description: "a drawing of one of the story's own things" } }]);
    expect(kindDrawingNeeds({ subjects: [STOLEN] })).toEqual([]);
    // In the render's estimate: the robbers' helicopter's own picture, and one more for the police's.
    const empty: CastIndex = { characters: [], props: [], sets: [] };
    const inputs = (subjects: typeof SUBJECTS): RenderInputs => ({ shots: SHOTS, subjects, words: WORDS, cast: empty, guide: { channelId: 'channel', channelSlug: 'say-what', guideId: 'guide', version: 1, content: sayWhat }, storyboard: null, sourced: new Map(), notes: [] }) as unknown as RenderInputs;
    const without = SUBJECTS.filter((x) => x !== STOLEN);
    const mock = createProviders(ALL_MOCK);
    const more = estimateRender(inputs(SUBJECTS), mock, 'Test').newImages - estimateRender(inputs(without), mock, 'Test').newImages;
    expect(more).toBe(expectedNeeds(inputs(SUBJECTS)).length - expectedNeeds(inputs(without)).length + 1);
  });

  it("the 'kinds' check counts stand-ins and left-outs, as information", () => {
    const c = kindsCheck([
      { id: 'SH018', notes: [`prop "heli": "x" ${KIND_STAND_IN_NOTE}: …`] },
      { id: 'SH019', notes: [`prop "heli" ${KIND_LEFT_OUT_NOTE}: …`] },
      { id: 'SH082', notes: [] },
    ]);
    expect(c).toEqual({
      name: 'kinds',
      ok: true,
      detail: '1 scene(s) where the drawing of the thing the shot names stands in for another of its kind (SH018); 1 scene(s) where it was left out, with no drawing of the right one (SH019)',
    });
    expect(kindsCheck([]).detail).toBe('0 scene(s) where the drawing of the thing the shot names stands in for another of its kind; 0 scene(s) where it was left out, with no drawing of the right one');
    expect(INFORMATION_CHECKS).toContain('kinds');
  });

  it('what a shot shows, by the storyboard: what is seen, and why', () => {
    expect(seenOf(SHOT('SH001', 0, 'Two helicopters parked.', 'Land the move.'))).toBe('Two helicopters parked. Land the move.');
  });
});

describe("KI-981: a promised thing is added beside the story's own things of a kind (KIND-1)", () => {
  const keys = { tag: 's0a1b2c', guarded: true };
  const prop = (key: string, name: string, description: string, sizeVsPerson = 0.2) => ({
    key,
    name,
    description,
    reuse: false,
    sizeVsPerson,
  });
  const named = (name: string) => ({ name, basis: 'INVENTED' as const, claimKeys: [] });
  const must = (detail: string) => ({ detail, claimKeys: [], origin: 'STORYBOARD' as const });
  const base = SHOT('SH101', 0, 'Two police helicopters wait on the pad.');
  const spec = { ...base.spec, objects: [named('Crowbar')], mustShow: [must('The crowbar on the pad')] };
  const shots = [{ ...base, spec }];
  const cast = { characters: [], props: [], sets: [], keys };
  const plan = (n: number) => {
    const things = Array.from({ length: n }, (_, i) => prop(`thing-${i}`, `Thing ${i}`, 'a thing'));
    const props = [prop(BELL.key, BELL.name, BELL.description, 1.5), ...things];
    return checkCastPlan(
      { period: 'p', characters: [], props, sets: [], unseen: [], notes: [] },
      { shots, subjects: SUBJECTS, cast, visual: visualPolicy(sayWhat.profile), people: true },
    );
  };

  it('both are drawn where there is room; with room for one, the other helicopter is it', () => {
    const roomy = plan(3).props.map((p) => p.key);
    expect(roomy).toEqual(expect.arrayContaining([`crowbar-${keys.tag}`, `police-ec135-helicopter-${keys.tag}`]));
    const full = plan(14);
    expect(full.props).toHaveLength(16);
    expect(full.props.at(-1)!.key).toBe(`police-ec135-helicopter-${keys.tag}`);
    expect(full.notes.some((n) => n.endsWith('left out: Crowbar'))).toBe(true);
  });

  it("where the plan draws neither, the shots bring both, each once and in the story's words and colours", () => {
    const two = [named('Two parked police helicopters')];
    const pad = { ...base, spec: { ...base.spec, objects: two, mustShow: [must('The two helicopters on the pad')] } };
    const roof = SHOT('SH102', 4000, 'The stolen JetRanger idles on the roof.');
    const stolen = { ...roof.spec, objects: [named('Stolen JetRanger')], mustShow: [must('The JetRanger')] };
    const p = checkCastPlan(
      { period: 'p', characters: [], props: [], sets: [], unseen: [], notes: [] },
      {
        shots: [pad, { ...pad, key: 'SH103' }, { ...roof, spec: stolen }],
        subjects: SUBJECTS,
        cast,
        visual: visualPolicy(sayWhat.profile),
        people: true,
      },
    );
    const colours = SUBJECTS.find((s) => s.key === 'CS04')!.spec.visualIdentity?.palette?.slice(0, 3) ?? [];
    expect(p.props).toHaveLength(2);
    expect(p.props[0]).toMatchObject({ key: `police-ec135-helicopter-${keys.tag}`, large: true });
    const drawnFrom = ['a single police EC135 helicopter', ...(colours.length ? [colours.join(' and ')] : [])];
    expect(p.props[0]!.description).toBe(drawnFrom.join(', '));
    expect(p.props[1]!.name).toMatch(/JetRanger/);
  });
});
