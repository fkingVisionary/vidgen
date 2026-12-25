import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent } from '@docengine/core';
import type { StageContext } from '@docengine/pipeline';
import { StepCheckpoint } from '@docengine/story/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { SceneWithSoundOutput } from '../sfx/prompt.ts';
import { derivedCastPlan } from './direction.ts';
import {
  BASIS_PLAN,
  HELD_ENTRY,
  KEEP_STAGING_DEFAULT,
  KeptStaging,
  KeptTake,
  STAGE_KEEP_VERSION,
  artSetKey,
  basisChanges,
  keptLine,
  keptOutput,
  keptShownOf,
  keptStagingKey,
  keptStagingOfRenderKey,
  loadKeptStaging,
  loadKeptStagingOfRender,
  lostKept,
  planEntryId,
  reasonCounts,
  sameEntry,
  saveKeptStaging,
  sentBack,
  settledOf,
  shotKeyOf,
  stagingBasis,
  takeKept,
  usesOf,
  type KeptShot,
} from './keep-staging.ts';
import { extraPeopleOf, planScenes } from './plan.ts';
import { SceneOutput, type ChoreographyOutput } from './schemas.ts';
import { ownScene, storyTag, tagged } from './story-keys.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, StoryKeys } from './types.ts';

/**
 * STAGEKEEP-1 (KI-896): the pure half of a story's kept staging. Each proof the lead asked for that can be shown
 * without a render is here, under its name; the render job's are in src/stage-keep.int.test.ts.
 */

const person = (key: string, o: Partial<CastPlanCharacter> = {}): CastPlanCharacter => ({ key, name: `A ${key}`, subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a person', costume: 'a grey coat', features: 'a round face', role: 'looks on', genericFigure: null, group: null, ...o });
const PLAN: CastPlan = {
  source: 'ai',
  period: 'Stockholm, 2011',
  characters: [person('the-judge'), person('the-clerk')],
  props: [{ key: 'police-car', name: 'Police car', description: 'a white and blue police car', reuse: false, sizeVsPerson: 0.9 }],
  sets: [
    { key: 'office', name: 'Office', description: 'a plain office', reuse: false, shots: ['SH001', 'SH002'] },
    { key: 'street', name: 'Street', description: 'a street at night', reuse: false, shots: ['SH003'] },
  ],
  notes: [],
};
/** The library once the story's first render drew everything: every plan entry held, the judge with a pointing pose. */
const CAST: CastIndex = {
  characters: [
    { key: 'the-judge', name: 'The judge', description: '', basis: 'GENERIC', nameLabel: false, poses: ['point'] },
    { key: 'the-clerk', name: 'The clerk', description: '', basis: 'GENERIC', nameLabel: false, poses: [] },
    { key: 'onlooker', name: 'An onlooker', description: '', basis: 'GENERIC', nameLabel: false, poses: [] },
  ],
  props: [{ key: 'police-car', name: 'Police car', description: '' }],
  sets: [{ key: 'office', name: 'Office', description: '' }, { key: 'street', name: 'Street', description: '' }],
};
const actor = (id: string, character: string, poses: string[] = []) => ({ id, character, subjectKey: null, x: 0.4, height: 0.6, flip: false, enter: { at: 'w0', from: 'none' as const }, exit: null, poses: poses.map((pose) => ({ at: 'w1', pose })), talk: [], hops: [], sizeGag: false });
const scene = (shotKey: string, o: Partial<SceneOutput> = {}): SceneOutput =>
  SceneOutput.parse({ shotKey, set: 'office', colour: '#f2d9a6', actors: [actor('judge', 'the-judge', ['point'])], props: [], pops: [], shapes: [], camera: [], ...o });
const car = { id: 'car', prop: 'police-car', height: 0.3, keys: [{ at: 'w0', x: 0.5, y: 0.8, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const };
const SCENES = [scene('SH001'), scene('SH002', { actors: [actor('clerk', 'the-clerk')], props: [car] }), scene('SH003', { set: 'street', actors: [actor('judge', 'the-judge')] })];
const idOf = (shotKey: string, brief = `the brief of ${shotKey}`) => shotKeyOf(brief, PLAN.sets.filter((s) => s.shots.includes(shotKey)).map((s) => s.key));
const SHOTS = SCENES.map((s) => ({ key: s.shotKey, id: idOf(s.shotKey) }));
const BASIS = stagingBasis({ versions: 'choreo-1+staging-1', system: 'aaaa', frame: 'bbbb', title: 'The trial', sound: 'off', pops: 'on', model: 'a-model', effort: 'medium' });
const record = (sc: SceneOutput, o: Partial<KeptShot> = {}, extras: CastPlanCharacter[] = [], plan = PLAN, cast = CAST): KeptShot => {
  const uses = usesOf(sc, plan, extras, cast);
  if ('why' in uses) throw new Error(uses.why);
  return { key: idOf(sc.shotKey), scene: sc, uses: uses.uses, poses: [], shown: { people: sc.actors.length, props: sc.props.length, set: sc.set !== null }, from: 'render-a', round: 'first', director: null, left: [], ...o };
};
const fileOf = (records: KeptShot[], extras: CastPlanCharacter[] = []): KeptStaging => ({
  version: STAGE_KEEP_VERSION,
  projectId: 'project-1',
  renderId: 'render-a',
  storyboardVersion: 1,
  guide: { id: 'guide-1', version: 3 },
  basis: BASIS,
  extras: extras as unknown as KeptStaging['extras'],
  shots: Object.fromEntries(records.map((r) => [(r.scene as SceneOutput).shotKey, r])),
  savedAt: '2026-12-23T00:00:00.000Z',
});
const FILE = fileOf(SCENES.map((s) => record(s)));
const NONE = sentBack(undefined, SHOTS.map((s) => s.key));
const take = (o: Partial<Parameters<typeof takeKept>[0]> = {}) =>
  takeKept({ mode: 'on', fresh: false, file: FILE, stale: null, basis: BASIS, shots: SHOTS, sent: NONE, plan: PLAN, cast: CAST, scene: SceneOutput, popsOff: false, keys: null, ...o });

describe('STAGEKEEP-1 (KI-896): the key is what the choreographer is told, never a version number', () => {
  it('the default mode of this build is report', () => {
    expect(KEEP_STAGING_DEFAULT).toBe('report');
  });

  it("a shot's key is its brief and the art director's sets for it, whatever order the sets come in", () => {
    expect(shotKeyOf('brief', ['b', 'a'])).toBe(shotKeyOf('brief', ['a', 'b']));
    expect(shotKeyOf('brief', ['a'])).not.toBe(shotKeyOf('brief!', ['a']));
    expect(shotKeyOf('brief', ['a'])).not.toBe(shotKeyOf('brief', ['a', 'b']));
  });

  it('a basis that differs names the part that changed; the same parts in another order are the same basis', () => {
    expect(basisChanges(BASIS, stagingBasis({ effort: 'medium', model: 'a-model', pops: 'on', sound: 'off', title: 'The trial', frame: 'bbbb', system: 'aaaa', versions: 'choreo-1+staging-1' }))).toEqual([]);
    expect(basisChanges(BASIS, stagingBasis({ ...BASIS.parts, system: 'cccc', model: 'another-model' }))).toEqual(['model', 'system']);
    expect(BASIS.parts.keep).toBe(String(STAGE_KEEP_VERSION));
    expect(BASIS_PLAN.characters).toHaveLength(1);
  });

  it("PLAN ENTRIES (F12): an entry is the same while what it is stays; its words count only where the library holds no drawing of it", () => {
    const judge = PLAN.characters[0]!;
    const reworded = planEntryId('character', { ...judge, costume: 'a black robe' });
    expect(sameEntry(planEntryId('character', judge), reworded, true)).toBe(true);
    expect(sameEntry(planEntryId('character', judge), reworded, false)).toBe(false);
    expect(sameEntry(planEntryId('character', judge), planEntryId('character', { ...judge, subjectKey: 'S1' }), true)).toBe(false);
    // Who else a person plays is left out: the planner checks that on every scene, kept or new.
    expect(planEntryId('character', { ...judge, alsoPlays: ['S2'] } as CastPlanCharacter)).toBe(planEntryId('character', judge));
    const prop = PLAN.props[0]!;
    expect(sameEntry(planEntryId('prop', prop), planEntryId('prop', { ...prop, sizeVsPerson: 1.2 }), true)).toBe(false);
    expect(sameEntry(planEntryId('prop', prop), planEntryId('prop', { ...prop, large: true }), true)).toBe(false);
    const set = PLAN.sets[0]!;
    expect(sameEntry(planEntryId('set', set), planEntryId('set', { ...set, shots: ['SH009'] }), false)).toBe(true);
    expect(sameEntry(planEntryId('set', set), planEntryId('set', { ...set, after: { of: 'street', change: 'its glass broken' } }), true)).toBe(false);
  });
});

describe('STAGEKEEP-1 (KI-896): the take', () => {
  it('ROUND TRIP: nothing changed, so every shot is taken, with its scene as it was kept', () => {
    const t = take();
    expect(Object.keys(t.taken)).toEqual(['SH001', 'SH002', 'SH003']);
    expect([t.wouldKeep, t.of, t.from, t.why, t.fresh]).toEqual([3, 3, 'render-a', [], []]);
    expect(t.taken.SH002!.scene).toEqual(SCENES[1]);
    expect(KeptTake.parse(JSON.parse(JSON.stringify(t)))).toEqual(t);
    expect(keptLine(t)).toBe("Kept staging: 3 of 3 shot(s) taken from the story's kept staging with no model call");
  });

  it('REPORT: the take is counted and nothing is taken (no record leaves the file)', () => {
    const t = take({ mode: 'report' });
    expect([t.mode, t.wouldKeep, t.of]).toEqual(['report', 3, 3]);
    expect([t.taken, t.reserve, t.extras]).toEqual([{}, {}, []]);
    expect(keptLine(t)).toBe("Kept staging (report only: every shot is staged as before): 3 of 3 shot(s) would be taken from the story's kept staging");
  });

  it('ONE SHOT EDITED: only the shot told something new is staged again, and only the shots that use a plan entry that changed', () => {
    const edited = take({ shots: SHOTS.map((s) => (s.key === 'SH002' ? { ...s, id: idOf('SH002', 'another brief') } : s)) });
    expect(Object.keys(edited.taken)).toEqual(['SH001', 'SH003']);
    expect(edited.fresh).toEqual([{ shotKey: 'SH002', why: 'what the choreographer is told of it changed' }]);
    // The police car is now a large object: the one shot that stages it goes back.
    const bigger = take({ plan: { ...PLAN, props: [{ ...PLAN.props[0]!, sizeVsPerson: 1.4 }] } });
    expect(bigger.fresh).toEqual([{ shotKey: 'SH002', why: '"police-car" changed in the plan' }]);
    // The street's words changed: its drawing is in the library, so the shot there is kept; with no drawing it is not.
    const reworded = { ...PLAN, sets: [PLAN.sets[0]!, { ...PLAN.sets[1]!, description: 'a street at dawn' }] };
    expect(take({ plan: reworded }).fresh).toEqual([]);
    expect(take({ plan: reworded, cast: { ...CAST, sets: [CAST.sets[0]!] } }).fresh).toEqual([{ shotKey: 'SH003', why: '"street" changed in the plan' }]);
    // The judge is gone from the plan: both shots that stage them go back, each saying whom it misses (with a drawing
    // of them still in the library, the key no longer means the plan's judge).
    const unplanned = { ...PLAN, characters: [PLAN.characters[1]!] };
    const gone = take({ plan: unplanned, cast: { ...CAST, characters: CAST.characters.filter((c) => c.key !== 'the-judge') } });
    expect(gone.fresh.map((f) => f.shotKey)).toEqual(['SH001', 'SH003']);
    expect(gone.fresh[0]!.why).toBe('it stages "the-judge", who is not in the plan');
    expect(reasonCounts(gone.fresh)).toBe('2 it stages "the-judge", who is not in the plan');
    expect(take({ plan: unplanned }).fresh).toEqual([{ shotKey: 'SH001', why: '"the-judge" changed in the plan' }, { shotKey: 'SH003', why: '"the-judge" changed in the plan' }]);
  });

  it("OWN PLACE (KI-876): a scene the 'ownset' round staged away from what a render could not draw is never taken", () => {
    const file = fileOf([record(SCENES[0]!), record(SCENES[1]!), record(scene('SH003', { set: 'office', actors: [actor('judge', 'the-judge')] }), { round: 'ownset' })]);
    for (const mode of ['on', 'report'] as const) {
      const t = take({ mode, file });
      expect(t.wouldKeep).toBe(2);
      expect(t.fresh).toEqual([{ shotKey: 'SH003', why: 'it was staged around a place or thing an earlier render could not draw' }]);
    }
    expect(Object.keys(take({ file }).taken)).toEqual(['SH001', 'SH002']);
  });

  it('STALE FILE (F6), no file, another basis: nothing is taken, and the one reason is said', () => {
    const stale = take({ stale: 'the kept staging is from render render-a, not from the last finished render: all staged' });
    expect([stale.wouldKeep, stale.taken, stale.reserve]).toEqual([0, {}, {}]);
    expect(stale.why).toEqual(['the kept staging is from render render-a, not from the last finished render: all staged']);
    expect(stale.fresh).toHaveLength(3);
    expect(take({ file: null }).why).toEqual(['the story has no kept staging yet: all staged']);
    const moved = take({ basis: stagingBasis({ ...BASIS.parts, system: 'cccc' }) });
    expect(moved.why).toEqual(['what the choreographer is told of every shot changed (system): all staged again']);
    expect([moved.wouldKeep, moved.fresh.length]).toEqual([0, 3]);
    expect(keptLine(moved)).toContain('0 of 3 shot(s) taken');
  });

  it("POPS-OFF SCHEMA (F1): a kept scene is read with the saved answer's scene shape, then its pops emptied where the channel draws none; never with the call's shape", () => {
    const popped = scene('SH001', { pops: [{ at: 'w1', until: null, text: '!', x: 0.7, y: 0.3, size: 120, colour: null, rotation: -8 }] });
    const file = fileOf([record(popped), record(SCENES[1]!), record(SCENES[2]!)]);
    expect((take({ file }).taken.SH001!.scene as SceneOutput).pops).toHaveLength(1);
    const off = take({ file, popsOff: true });
    expect(Object.keys(off.taken)).toEqual(['SH001', 'SH002', 'SH003']);
    expect((off.taken.SH001!.scene as SceneOutput).pops).toEqual([]);
    // The call's shape on such a channel has no pops field at all: a kept scene (which always has one) would never
    // fit it.
    const callShape = z.object({ ...SceneOutput.shape }).omit({ pops: true }).strict() as unknown as z.ZodType<SceneOutput>;
    expect(take({ file, scene: callShape, popsOff: true }).fresh.map((f) => f.why)).toEqual(Array(3).fill("its kept scene no longer has the answer's shape"));
    // With sound effects the saved scene carries its sound: read with that shape it is kept, sound and all.
    const loud = { ...SCENES[0]!, sound: { ambience: null, effects: [] } };
    expect(SceneWithSoundOutput.safeParse(loud).success).toBe(true);
    const withSound = fileOf([{ ...record(SCENES[0]!), scene: loud }, record(SCENES[1]!), record(SCENES[2]!)]);
    expect((take({ file: withSound, scene: SceneWithSoundOutput as unknown as z.ZodType<SceneOutput> }).taken.SH001!.scene as { sound?: unknown }).sound).toEqual(loud.sound);
    expect(take({ file: withSound }).fresh).toEqual([{ shotKey: 'SH001', why: "its kept scene no longer has the answer's shape" }]);
    // A scene filed under another shot's key is nobody's.
    expect(take({ file: { ...FILE, shots: { ...FILE.shots, SH001: { ...FILE.shots.SH002!, key: idOf('SH001') } } } }).fresh).toEqual([{ shotKey: 'SH001', why: "its kept scene no longer has the answer's shape" }]);
  });

  it('CARRIED EXTRAS (F2): a person the choreographer added comes with the file by key; a scene that names one the file does not have is not taken', () => {
    const onlooker = person('onlooker');
    const crowd = scene('SH001', { actors: [actor('judge', 'the-judge', ['point']), actor('onlooker', 'onlooker')] });
    const file = fileOf([record(crowd, {}, [onlooker]), record(SCENES[1]!), record(SCENES[2]!)], [onlooker, person('never-staged')]);
    const t = take({ file });
    expect(Object.keys(t.taken)).toEqual(['SH001', 'SH002', 'SH003']);
    expect(t.taken.SH001!.uses.extras).toEqual(['onlooker']);
    // Only the people a taken scene still names are carried on.
    expect(t.extras.map((e) => e.key)).toEqual(['onlooker']);
    // Without the file's people the scene is not the one that was kept; and a person nobody has is never guessed at.
    expect(take({ file: { ...file, extras: [] } }).fresh).toEqual([{ shotKey: 'SH001', why: 'the people it stages are not the ones it was kept with' }]);
    const bare = { ...CAST, characters: CAST.characters.filter((c) => c.key !== 'onlooker') };
    expect(take({ file: { ...file, extras: [] }, cast: bare }).fresh).toEqual([{ shotKey: 'SH001', why: 'it stages "onlooker", who is not in the plan' }]);
    expect(usesOf(crowd, PLAN, [], bare)).toEqual({ why: 'it stages "onlooker", who is not in the plan' });
  });

  it("A DRAWING THE LIBRARY HOLDS: a scene that stages a person or a thing the plan does not list and the library holds (a clerk an earlier render added and drew) is kept, and taken for as long as the library holds it", () => {
    const lantern = { id: 'lantern', prop: 'lantern', height: 0.2, keys: [{ at: 'w0', x: 0.2, y: 0.8, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const };
    const crowd = scene('SH001', { actors: [actor('judge', 'the-judge', ['point']), actor('onlooker', 'onlooker', ['wave'])], props: [lantern] });
    const cast: CastIndex = { ...CAST, characters: CAST.characters.map((c) => (c.key === 'onlooker' ? { ...c, poses: ['wave'] } : c)), props: [...CAST.props, { key: 'lantern', name: 'Lantern', description: '' }] };
    const uses = usesOf(crowd, PLAN, [], cast);
    expect(uses).toMatchObject({ uses: { characters: { onlooker: HELD_ENTRY }, props: { lantern: HELD_ENTRY }, extras: [], poses: ['onlooker/wave', 'the-judge/point'] } });
    const file = fileOf([record(crowd, {}, [], PLAN, cast), record(SCENES[1]!), record(SCENES[2]!)]);
    expect(Object.keys(take({ file, cast }).taken)).toEqual(['SH001', 'SH002', 'SH003']);
    expect(take({ file, cast }).extras).toEqual([]);
    // The library no longer holds the person, the thing, or the pose: the shot is staged again, the others are kept.
    expect(take({ file, cast: { ...cast, characters: cast.characters.filter((c) => c.key !== 'onlooker') } }).fresh).toEqual([{ shotKey: 'SH001', why: 'it stages "onlooker", who is not in the plan' }]);
    expect(take({ file, cast: { ...cast, props: CAST.props } }).fresh).toEqual([{ shotKey: 'SH001', why: 'it stages "lantern", which is not in the plan' }]);
    expect(take({ file, cast: { ...cast, characters: cast.characters.map((c) => ({ ...c, poses: c.key === 'onlooker' ? [] : c.poses })) } }).fresh).toEqual([{ shotKey: 'SH001', why: 'a pose it uses is no longer in the library (onlooker/wave)' }]);
    // The plan now has an entry of its own under the key: what the scene staged is no longer what the key means.
    expect(take({ file, cast, plan: { ...PLAN, characters: [...PLAN.characters, person('onlooker')] } }).fresh).toEqual([{ shotKey: 'SH001', why: '"onlooker" changed in the plan' }]);
  });

  it("CARRIED EXTRAS (F2), in the planner: a carried person the library holds by now stays one of the render's extra people; a render that carries nobody is as it was", () => {
    const guide = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
    const fx = SAY_WHAT_FIXTURE;
    const empty: CastIndex = { characters: [], props: [], sets: [] };
    const plan = derivedCastPlan({ shots: fx.shots, subjects: fx.subjects, cast: empty, period: fx.period, people: true });
    const onlooker = person('onlooker');
    const first = fx.direction!.scenes[0]!;
    const staged: ChoreographyOutput = { scenes: [{ ...first, actors: [...first.actors.slice(0, 2), { ...first.actors[0]!, id: 'onlooker', character: 'onlooker', subjectKey: null, x: 0.85, poses: [] }] }], newCast: { characters: [], poses: [], props: [], sets: [] } };
    const held: CastIndex = { ...empty, characters: [{ key: 'onlooker', name: 'An onlooker', description: '', basis: 'GENERIC', nameLabel: false, poses: [] }] };
    const ctx = { shots: fx.shots, subjects: fx.subjects, words: fx.words, guide, cast: held, plan };
    const limit = extraPeopleOf(fx.shots.length);
    const carried = planScenes({ ...ctx, extras: { limit, added: [onlooker] } }, [staged]);
    expect(carried.extras?.map((e) => e.key)).toEqual(['onlooker']);
    expect(JSON.stringify(carried.scenes.find((s) => s.shotKey === first.shotKey))).toContain('cast/characters/onlooker/');
    // Nobody carried: the library's person is no extra of this render (as before the change).
    expect(planScenes({ ...ctx, extras: { limit, added: [] } }, [staged]).extras ?? []).toEqual([]);
  });

  it('POSES (F9): a pose the library held for a kept scene that is gone since is a reason to stage it again; the poses its answer asked for come back with it, each once', () => {
    expect(FILE.shots.SH001!.uses.poses).toEqual(['the-judge/point']);
    const gone = take({ cast: { ...CAST, characters: CAST.characters.map((c) => ({ ...c, poses: [] })) } });
    expect(gone.fresh).toEqual([{ shotKey: 'SH001', why: 'a pose it uses is no longer in the library (the-judge/point)' }]);
    // A pose the answer asked for is asked for again with the scene: it is never a reason on its own.
    const bow = { character: 'the-clerk', pose: 'bow', description: null };
    const bowing = scene('SH002', { actors: [actor('clerk', 'the-clerk', ['bow'])] });
    const file = fileOf([record(SCENES[0]!), record(bowing, { poses: [bow] }), record(scene('SH003', { set: 'street', actors: [actor('clerk', 'the-clerk', ['bow'])] }), { poses: [bow] })]);
    const t = take({ file });
    expect(Object.keys(t.taken)).toHaveLength(3);
    expect(keptOutput(Object.values(t.taken))!.newCast).toEqual({ characters: [], poses: [bow], props: [], sets: [] });
    expect(keptOutput([])).toBeNull();
  });

  it("SENT BACK + RESERVE (F7, F8): a shot's own note sends that shot; a note for every scene that names shot keys is for those shots; each keeps its earlier staging in reserve", () => {
    const sent = sentBack({ SH001: ['the judge is too small'], '*': ['in sh003 the street is empty', 'SH0030 and XSH002 are not shots of this story: SH003!'] }, SHOTS.map((s) => s.key));
    expect(sent.all).toBe(false);
    expect([...sent.byShot.keys()]).toEqual(['SH001', 'SH003']);
    expect(sent.byShot.get('SH003')).toEqual(['in sh003 the street is empty', 'SH0030 and XSH002 are not shots of this story: SH003!']);
    const t = take({ sent });
    expect(Object.keys(t.taken)).toEqual(['SH002']);
    expect(Object.keys(t.reserve)).toEqual(['SH001', 'SH003']);
    expect(t.fresh).toEqual([{ shotKey: 'SH001', why: 'sent back with a note' }, { shotKey: 'SH003', why: 'sent back with a note' }]);
    expect(t.wouldKeep).toBe(1);
    // A sent-back shot whose kept scene no longer fits has no reserve.
    expect(Object.keys(take({ sent, shots: SHOTS.map((s) => (s.key === 'SH001' ? { ...s, id: 'other' } : s)) }).reserve)).toEqual(['SH003']);
    // Eight notes a shot at most, its own first.
    const many = sentBack({ SH001: Array.from({ length: 6 }, (_, i) => `own ${i}`), '*': Array.from({ length: 6 }, (_, i) => `all ${i}`) }, ['SH001']);
    expect(many.byShot.get('SH001')).toEqual([...Array.from({ length: 6 }, (_, i) => `own ${i}`), 'all 0', 'all 1']);
  });

  it("A '*' NOTE WITH NO SHOT KEY: every scene is staged again, the line says so, and every scene keeps its earlier staging in reserve; fresh staging asked for is the same", () => {
    const sent = sentBack({ '*': ['make every scene livelier'] }, SHOTS.map((s) => s.key));
    expect(sent.all).toBe(true);
    expect([...sent.byShot.values()]).toEqual([['make every scene livelier'], ['make every scene livelier'], ['make every scene livelier']]);
    const t = take({ sent });
    expect([t.taken, t.wouldKeep]).toEqual([{}, 0]);
    expect(t.why).toEqual(['the note was for every scene: all staged again']);
    expect(Object.keys(t.reserve)).toEqual(['SH001', 'SH002', 'SH003']);
    expect(keptLine(t)).toBe("Kept staging: 0 of 3 shot(s) taken from the story's kept staging with no model call (the note was for every scene: all staged again)");
    const fresh = take({ fresh: true });
    expect([fresh.taken, fresh.why]).toEqual([{}, ['fresh staging was asked for: all staged again']]);
    expect(fresh.fresh.map((f) => f.why)).toEqual(Array(3).fill('fresh staging was asked for'));
    expect(take({ fresh: true, file: null }).why).toEqual(['fresh staging was asked for: all staged again', 'the story has no kept staging yet: all staged']);
  });

  it("KEYGUARD-1, a guarded story: a kept scene's keys go through the one mapping of an answer's keys; a record under another story's keys does not resolve and is staged afresh", () => {
    const keys: StoryKeys = { tag: storyTag('11111111-2222-3333-4444-555555555555'), guarded: true };
    const own = (k: string) => tagged(keys.tag, k);
    const plan: CastPlan = { ...PLAN, characters: PLAN.characters.map((c) => ({ ...c, key: own(c.key) })), props: PLAN.props.map((p) => ({ ...p, key: own(p.key) })), sets: PLAN.sets.map((s) => ({ ...s, key: own(s.key) })) };
    const cast: CastIndex = { characters: CAST.characters.map((c) => ({ ...c, key: own(c.key) })), props: CAST.props.map((p) => ({ ...p, key: own(p.key) })), sets: CAST.sets.map((s) => ({ ...s, key: own(s.key) })), keys };
    const scenes = SCENES.map((s) => ownScene(keys, s));
    expect(scenes[0]!.actors[0]!.character).toBe(own('the-judge'));
    const file = fileOf(scenes.map((s) => record(s, {}, [], plan, cast)));
    const t = take({ file, plan, cast, keys });
    expect(Object.keys(t.taken)).toEqual(['SH001', 'SH002', 'SH003']);
    expect((t.taken.SH001!.scene as SceneOutput).actors[0]!.character).toBe(own('the-judge'));
    // Records under another story's keys (its tag, its plan): the one mapping files each key as this story's own, which
    // is not the key the record was kept under, so none of them is taken.
    const other: StoryKeys = { tag: storyTag('99999999-2222-3333-4444-555555555555'), guarded: true };
    const theirOwn = (k: string) => tagged(other.tag, k);
    const theirPlan: CastPlan = { ...PLAN, characters: PLAN.characters.map((c) => ({ ...c, key: theirOwn(c.key) })), props: PLAN.props.map((p) => ({ ...p, key: theirOwn(p.key) })), sets: PLAN.sets.map((s) => ({ ...s, key: theirOwn(s.key) })) };
    const theirCast: CastIndex = { characters: CAST.characters.map((c) => ({ ...c, key: theirOwn(c.key) })), props: CAST.props.map((p) => ({ ...p, key: theirOwn(p.key) })), sets: CAST.sets.map((s) => ({ ...s, key: theirOwn(s.key) })), keys: other };
    const theirs = fileOf(SCENES.map((s) => record(ownScene(other, s), {}, [], theirPlan, theirCast)));
    expect(theirOwn('the-judge')).not.toBe(own('the-judge'));
    const none = take({ file: theirs, plan, cast, keys });
    expect([none.wouldKeep, none.taken, none.reserve]).toEqual([0, {}, {}]);
    expect(none.fresh.map((f) => f.why)).toEqual(Array(3).fill('the people it stages are not the ones it was kept with'));
    // A key the mapping cannot give to anyone in the plan: not taken either.
    const stranger = fileOf([{ ...record(scenes[0]!, {}, [], plan, cast), scene: { ...scenes[0]!, actors: [{ ...scenes[0]!.actors[0]!, character: 'a-stranger' }] } }]);
    expect(take({ file: stranger, plan, cast, keys }).fresh[0]).toEqual({ shotKey: 'SH001', why: `it stages "${own('a-stranger')}", who is not in the plan` });
  });

  it('KEYGUARD-1, a story from before the tags: its kept scenes keep their plain keys and are taken as they are', () => {
    const keys: StoryKeys = { tag: storyTag('11111111-2222-3333-4444-555555555555'), guarded: false };
    const t = take({ keys, cast: { ...CAST, keys } });
    expect(Object.keys(t.taken)).toEqual(['SH001', 'SH002', 'SH003']);
    expect((t.taken.SH002!.scene as SceneOutput).props[0]!.prop).toBe('police-car');
  });
});

describe('STAGEKEEP-1 (KI-896): what is kept of a render', () => {
  it("STRAY SCENES (F3): a shot's settled answer is the first scene that stages it; a scene for a shot nobody asked for is nobody's", () => {
    const bow = { character: 'the-clerk', pose: 'bow', description: null };
    const answers: (ChoreographyOutput | null)[] = [
      null,
      { scenes: [SCENES[0]!, scene('SH099'), scene('SH002', { actors: [actor('clerk', 'the-clerk', ['bow'])] })], newCast: { characters: [], poses: [bow, { character: 'the-judge', pose: 'wave', description: null }], props: [], sets: [] } },
      { scenes: [scene('SH001', { set: 'street' }), SCENES[2]!], newCast: { characters: [], poses: [], props: [], sets: [] } },
    ];
    const settled = settledOf(answers, ['SH001', 'SH002', 'SH003', 'SH004']);
    expect([...settled.keys()]).toEqual(['SH001', 'SH002', 'SH003']);
    expect(settled.get('SH001')!.scene.set).toBe('office');
    // Only the poses its own answer asked for that the scene uses.
    expect(settled.get('SH002')!.poses).toEqual([bow]);
    expect(settled.get('SH001')!.poses).toEqual([]);
  });

  it("TWINS / AFTER-KEYS (F4): a scene's place is taken back through every after map and every twin map to the art director's set; never by turning a map round", () => {
    const sets = new Set(['depot-roof', 'office']);
    const afters = [new Map([['depot-roof-after', { of: 'depot-roof-twin' }]]), new Map([['depot-roof-after-2', { of: 'depot-roof-after' }]])];
    const origins = [new Map([['depot-roof-twin', 'depot-roof']])];
    const a = { afters, origins, sets, shown: null };
    expect(artSetKey('depot-roof', a)).toBe('depot-roof');
    expect(artSetKey('depot-roof-twin', a)).toBe('depot-roof');
    expect(artSetKey('depot-roof-after', a)).toBe('depot-roof');
    expect(artSetKey('depot-roof-after-2', a)).toBe('depot-roof');
    expect(artSetKey(null, a)).toBeNull();
    // A key that leads nowhere: the set the final scene shows is tried the same way; else the shot is not kept.
    expect(artSetKey('somewhere-else', { ...a, shown: 'depot-roof-after' })).toBe('depot-roof');
    expect(artSetKey('somewhere-else', a)).toBeUndefined();
    expect(artSetKey('somewhere-else', { ...a, shown: 'nowhere' })).toBeUndefined();
    // A twin of a twin, and a map that loops, both end.
    expect(artSetKey('x', { afters: [new Map([['x', { of: 'y' }], ['y', { of: 'x' }]])], origins: [], sets, shown: null })).toBeUndefined();
  });

  it('NET (F13): a taken shot is lost where the plan stages it simply, shows fewer people or things than its kept scene did, or has no place where it had one', () => {
    const stage = (actors: number, props: unknown[], background: string | null, source = 'choreography') => ({ template: 'stage', source, params: { actors: Array(actors).fill({}), props, set: { background } } });
    const shown = { people: 2, props: 1, set: true };
    expect(lostKept(shown, stage(2, [{}], 'cast/sets/office.png'))).toBeNull();
    expect(lostKept(shown, stage(3, [{}, {}], 'cast/sets/office.png'))).toBeNull();
    expect(lostKept(shown, stage(2, [{}], 'cast/sets/office.png', 'fallback'))).toBe('its kept scene could not be planned');
    expect(lostKept(shown, undefined)).toBe('its kept scene could not be planned');
    expect(lostKept(shown, stage(1, [{}], 'cast/sets/office.png'))).toBe('its kept scene shows fewer people than it did');
    // A piece cut from the set is no thing of the scene's.
    expect(lostKept(shown, stage(2, [{ piece: true }], 'cast/sets/office.png'))).toBe('its kept scene shows fewer things than it did');
    expect(lostKept(shown, stage(2, [{}], null))).toBe('its kept scene has no place where it had one');
    expect(keptShownOf({ template: 'map', params: {} })).toEqual({ people: 0, props: 0, set: false });
    expect(keptShownOf(stage(2, [{}, { piece: {} }], 'x'))).toEqual({ people: 2, props: 1, set: true });
  });

  it('ROUND TRIP, through the planner: the kept scenes of an answer, taken and planned again, give the very scenes the answer gave (people, cameras, timings)', () => {
    const guide = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
    const fx = SAY_WHAT_FIXTURE;
    const cast: CastIndex = { characters: [], props: [], sets: [] };
    const plan = derivedCastPlan({ shots: fx.shots, subjects: fx.subjects, cast, period: fx.period, people: true });
    const ctx = { shots: fx.shots, subjects: fx.subjects, words: fx.words, guide, cast, plan };
    const limit = extraPeopleOf(fx.shots.length);
    const a = planScenes({ ...ctx, extras: { limit, added: [] } }, [fx.direction!]);
    // Render A keeps what it settled on, for the shots whose scene names only what the plan (and its extras) has.
    const extras = a.extras ?? [];
    const basis = stagingBasis({ system: 's' });
    const kept: KeptShot[] = [];
    const idsOf = new Map(fx.shots.map((s) => [s.key, shotKeyOf(`brief ${s.key}`, [])] as const));
    for (const [key, s] of settledOf([fx.direction!], fx.shots.map((x) => x.key))) {
      const uses = usesOf(s.scene, plan, extras, cast);
      if ('uses' in uses) kept.push({ key: idsOf.get(key)!, scene: s.scene, uses: uses.uses, poses: s.poses, shown: keptShownOf(a.scenes.find((p) => p.shotKey === key)), from: 'render-a', round: 'first', director: null, left: [] });
    }
    expect(kept.length).toBeGreaterThan(0);
    const file: KeptStaging = { version: STAGE_KEEP_VERSION, projectId: 'p', renderId: 'render-a', storyboardVersion: 1, guide: { id: 'g', version: 1 }, basis, extras: extras as unknown as KeptStaging['extras'], shots: Object.fromEntries(kept.map((r) => [(r.scene as SceneOutput).shotKey, r])), savedAt: 'now' };
    // Through JSON, as the storage keeps it.
    const read = KeptStaging.parse(JSON.parse(JSON.stringify(file)));
    const t = takeKept({ mode: 'on', fresh: false, file: read, stale: null, basis, shots: fx.shots.map((s) => ({ key: s.key, id: idsOf.get(s.key)! })), sent: sentBack(undefined, []), plan, cast, scene: SceneOutput, popsOff: false, keys: null });
    expect(Object.keys(t.taken).sort()).toEqual(kept.map((r) => (r.scene as SceneOutput).shotKey).sort());
    // Render B: the taken scenes as one answer, and the choreographer asked only about the shots not taken.
    const others: ChoreographyOutput = { ...fx.direction!, scenes: fx.direction!.scenes.filter((s) => !t.taken[s.shotKey]) };
    const b = planScenes({ ...ctx, extras: { limit, added: t.extras as CastPlanCharacter[] } }, [keptOutput(Object.values(t.taken)), ...(others.scenes.length ? [others] : [])]);
    for (const key of Object.keys(t.taken)) {
      expect(b.scenes.find((s) => s.shotKey === key), key).toEqual(a.scenes.find((s) => s.shotKey === key));
      expect(lostKept(t.taken[key]!.shown, b.scenes.find((s) => s.shotKey === key)), key).toBeNull();
    }
  });
});

describe('STAGEKEEP-1 (KI-896): the file and the checkpoint never fail a render', () => {
  const storageOf = (failures = 0) => {
    const objects = new Map<string, string>();
    let left = failures;
    const puts: string[] = [];
    return {
      objects,
      puts,
      storage: {
        put: async (key: string, body: unknown) => {
          puts.push(key);
          if (left-- > 0) throw new Error('the storage is down');
          objects.set(key, String(body));
          return { key } as never;
        },
        head: async (key: string) => (objects.has(key) ? ({ key } as never) : null),
        get: async (key: string) => new TextEncoder().encode(objects.get(key)!),
      },
    };
  };

  it("a kept staging is stored as the story's file and the render's own copy, and read back as it was; another story's, another version's or a broken file is no file", async () => {
    const s = storageOf();
    expect(await saveKeptStaging(s.storage as never, FILE)).toBe(true);
    expect([...s.objects.keys()].sort()).toEqual([keptStagingKey('project-1'), keptStagingOfRenderKey('project-1', 'render-a')].sort());
    expect(keptStagingKey('project-1')).toBe('animation/keep/project-1/staging.json');
    expect(await loadKeptStaging(s.storage as never, 'project-1')).toEqual(FILE);
    expect(await loadKeptStagingOfRender(s.storage as never, 'project-1', 'render-a')).toEqual(FILE);
    expect(await loadKeptStagingOfRender(s.storage as never, 'project-1', 'render-b')).toBeNull();
    expect(await loadKeptStaging(s.storage as never, 'project-2')).toBeNull();
    s.objects.set(keptStagingKey('project-2'), JSON.stringify(FILE));
    expect(await loadKeptStaging(s.storage as never, 'project-2')).toBeNull();
    s.objects.set(keptStagingKey('project-1'), JSON.stringify({ ...FILE, version: 99 }));
    expect(await loadKeptStaging(s.storage as never, 'project-1')).toBeNull();
    s.objects.set(keptStagingKey('project-1'), '{ not json');
    expect(await loadKeptStaging(s.storage as never, 'project-1')).toBeNull();
    const broken = { head: async () => { throw new Error('down'); }, get: async () => { throw new Error('down'); } };
    await expect(loadKeptStaging(broken as never, 'project-1')).rejects.toThrow('down'); // KI-970: that is not 'no file'
  });

  it('WRITE (F6): each write is asked of the storage once, which tries again itself (KI-970); a failure is said', async () => {
    // The render's own copy failed; the story's file, which the next render reads, is asked for all the same.
    const once = storageOf(1);
    expect(await saveKeptStaging(once.storage as never, FILE)).toBe(true);
    expect(once.puts).toEqual([keptStagingOfRenderKey('project-1', 'render-a'), keptStagingKey('project-1')]);
    const down = storageOf(99);
    await expect(saveKeptStaging(down.storage as never, FILE)).resolves.toBe(false);
    expect(down.puts).toHaveLength(2);
    expect(down.objects.size).toBe(0);
  });

  it('A SAVED TAKE STAYS READABLE: a take the first shipped build saved parses with KeptTake as it is (a new REQUIRED field would drop every step a carried-on job saved after its take: add fields as optional)', () => {
    // The take as the first shipped build saved it. Never edit this literal.
    const SHIPPED = { mode: 'report', from: null, of: 2, wouldKeep: 0, why: ['the story has no kept staging yet: all staged'], fresh: [{ shotKey: 'SH001', why: 'the story has no kept staging yet: all staged' }], extras: [], taken: {}, reserve: {} };
    expect(KeptTake.safeParse(SHIPPED).success).toBe(true);
    expect(KeptTake.safeParse(JSON.parse(JSON.stringify(take()))).success).toBe(true);
  });

  it('OLD CHECKPOINT (F5): a job that began before the take step existed is never asked it (asking would drop every step it saved after); has() changes nothing', async () => {
    let checkpoint: unknown = null;
    const ctx = {
      job: { id: 'job-1', type: 'ANIMATION_RENDER' },
      db: { job: { findUnique: async () => ({ checkpoint }), update: async (a: { data: { checkpoint: unknown } }) => { checkpoint = JSON.parse(JSON.stringify(a.data.checkpoint)); } } },
    } as unknown as StageContext;
    const Text = z.object({ text: z.string() });
    // The job as it ran before the deploy: the art director's plan and two sections' answers saved.
    const before = new StepCheckpoint<string>(ctx, ['direct', 'choreograph.a', 'choreograph.b', 'review'], 'v1');
    await before.load();
    for (const step of ['direct', 'choreograph.a', 'choreograph.b']) await before.step(step, Text, async () => ({ text: step }));
    const savedBefore = JSON.stringify(checkpoint);
    // Carried on after the deploy: the same version string, the new step in the order.
    const order = ['direct', 'take', 'choreograph.a', 'choreograph.b', 'kept', 'review'];
    const after = new StepCheckpoint<string>(ctx, order, 'v1');
    expect(await after.load()).toBe(true);
    expect([after.has('take'), after.has('direct'), after.has('choreograph.a'), after.has('review')]).toEqual([false, true, true, false]);
    expect(order.slice(order.indexOf('take') + 1).some((s) => after.has(s))).toBe(true);
    expect(JSON.stringify(checkpoint)).toBe(savedBefore);
    // Not asked the new step, it pays for nothing again.
    let paid = 0;
    for (const step of ['direct', 'choreograph.a', 'choreograph.b']) await after.step(step, Text, async () => { paid++; return { text: 'again' }; });
    expect(paid).toBe(0);
    // Asked it, the same job would have dropped both sections' answers and paid for them again.
    const asked = new StepCheckpoint<string>(ctx, order, 'v1');
    await asked.load();
    await asked.step('direct', Text, async () => ({ text: 'again' }));
    await asked.step('take', Text, async () => ({ text: 'take' }));
    expect(asked.has('choreograph.a')).toBe(false);
    for (const step of ['choreograph.a', 'choreograph.b']) await asked.step(step, Text, async () => { paid++; return { text: 'again' }; });
    expect(paid).toBe(2);
    // A job that saved its take carries on with it: asked again, the saved take is what it gets.
    const retry = new StepCheckpoint<string>(ctx, order, 'v1');
    await retry.load();
    expect(retry.has('take')).toBe(true);
    await retry.step('direct', Text, async () => ({ text: 'x' }));
    expect(await retry.step('take', Text, async () => ({ text: 'a new take' }))).toEqual({ text: 'take' });
  });
});
