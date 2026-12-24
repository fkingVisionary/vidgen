import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, LOOK_BROKEN_MAX, NewChannelGuideContent } from '@docengine/core';
import { NonRetryableError, isRetryable } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';
import { describe, expect, it, vi } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { derivedCastPlan } from './direction.ts';
import { storyCastOfPlan, withStoryCast } from './keep.ts';
import {
  KEPT_LOOK_BROKEN,
  KEPT_NOT_APPLIED,
  KEPT_OLDER,
  KEPT_RULE_BROKEN,
  KEPT_UNREADABLE,
  KEPT_WRITE_CHANGED,
  KEPT_WRITE_UNKNOWN,
  KeptTake,
  STAGE_KEEP_VERSION,
  basisChanges,
  emptyTake,
  KEPT_SHORT,
  flaggedWhy,
  keptBackOf,
  keptCallsOf,
  keptFirstOf,
  keptLine,
  keptOutput,
  keptSafe,
  keptStagingKey,
  keptStagingOfRenderKey,
  keptWriteStop,
  loadKeptStaging,
  namedRenderOf,
  netFailureThrown,
  planEntryId,
  readKeptStaging,
  readKeptStagingOfRender,
  sameEntry,
  sentBack,
  settledByRound,
  settledFirst,
  shortOf,
  shotKeyOf,
  stagingBasis,
  stagingTold,
  takeKept,
  takeOfNothing,
  usesOf,
  type KeptDirectorRead,
  type KeptShot,
  type KeptStaging,
} from './keep-staging.ts';
import { planBrief } from './prompts.ts';
import { SceneOutput } from './schemas.ts';
import { stagingFaults, type StagingProblem } from './staging.ts';
import type { CastIndex, CastPlan, CastPlanCharacter } from './types.ts';

/**
 * STAGEKEEP-1 (KI-896), the audit's faults: what made 'on' unsafe to switch on. Each is held here as the pure decision
 * the render job makes with it (the job's own steps are in src/stage-keep.int.test.ts). In 'report', the mode a render
 * runs in, none of them changes what a render asks, builds or shows: only what its file holds and its lines say.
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
/** The library once the story's first render drew everything. */
const CAST: CastIndex = {
  characters: [
    { key: 'the-judge', name: 'The judge', description: '', basis: 'GENERIC', nameLabel: false, poses: ['point'] },
    { key: 'the-clerk', name: 'The clerk', description: '', basis: 'GENERIC', nameLabel: false, poses: [] },
  ],
  props: [{ key: 'police-car', name: 'Police car', description: '' }],
  sets: [{ key: 'office', name: 'Office', description: '' }, { key: 'street', name: 'Street', description: '' }],
};
const actor = (id: string, character: string, poses: string[] = []) => ({ id, character, subjectKey: null, x: 0.4, height: 0.6, flip: false, enter: { at: 'w0', from: 'none' as const }, exit: null, poses: poses.map((pose) => ({ at: 'w1', pose })), talk: [], hops: [], sizeGag: false });
const scene = (shotKey: string, o: Partial<SceneOutput> = {}): SceneOutput =>
  SceneOutput.parse({ shotKey, set: 'office', colour: '#f2d9a6', actors: [actor('judge', 'the-judge', ['point'])], props: [], pops: [], shapes: [], camera: [], ...o });
const car = { id: 'car', prop: 'police-car', height: 0.3, keys: [{ at: 'w0', x: 0.5, y: 0.8, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const };
const SCENES = [scene('SH001'), scene('SH002', { actors: [actor('clerk', 'the-clerk')], props: [car] }), scene('SH003', { set: 'street', actors: [actor('judge', 'the-judge')] })];
const ORDER = SCENES.map((s) => s.shotKey);
const idOf = (shotKey: string, brief = `the brief of ${shotKey}`) => shotKeyOf(brief, PLAN.sets.filter((s) => s.shots.includes(shotKey)).map((s) => s.key));
const SHOTS = ORDER.map((key) => ({ key, id: idOf(key) }));
const IDS = Object.fromEntries(SHOTS.map((s) => [s.key, s.id]));
const BASIS = stagingBasis({ versions: 'choreo-1+staging-1', system: 'aaaa', frame: 'bbbb', title: 'The trial', sound: 'off', pops: 'on', model: 'a-model', effort: 'medium' });
const record = (sc: SceneOutput, o: Partial<KeptShot> = {}): KeptShot => {
  const uses = usesOf(sc, PLAN, [], CAST);
  if ('why' in uses) throw new Error(uses.why);
  return { key: idOf(sc.shotKey), scene: sc, uses: uses.uses, poses: [], shown: { people: sc.actors.length, props: sc.props.length, set: sc.set !== null }, from: 'render-a', round: 'first', director: null, left: [], ...o };
};
const fileOf = (records: KeptShot[]): KeptStaging => ({
  version: STAGE_KEEP_VERSION,
  projectId: 'project-1',
  renderId: 'render-a',
  storyboardVersion: 1,
  guide: { id: 'guide-1', version: 3 },
  basis: BASIS,
  extras: [],
  shots: Object.fromEntries(records.map((r) => [(r.scene as SceneOutput).shotKey, r])),
  savedAt: '2026-12-23T00:00:00.000Z',
});
const FILE = fileOf(SCENES.map((s) => record(s)));
const NONE = sentBack(undefined, ORDER);
const take = (o: Partial<Parameters<typeof takeKept>[0]> = {}) =>
  takeKept({ mode: 'on', fresh: false, file: FILE, stale: null, basis: BASIS, shots: SHOTS, sent: NONE, plan: PLAN, cast: CAST, scene: SceneOutput, popsOff: false, keys: null, ...o });
/** What today's attempt of a job is told, as the write at the end holds it. */
const NOW = { basis: BASIS, ids: new Map(SHOTS.map((s) => [s.key, s.id] as const)) };
/** A take as the version before this one saved it: it notes nothing of what the choreographer was told. */
const SHIPPED = { mode: 'report', from: null, of: 2, wouldKeep: 0, why: ['the story has no kept staging yet: all staged'], fresh: [{ shotKey: 'SH001', why: 'the story has no kept staging yet: all staged' }], extras: [], taken: {}, reserve: {} };

/** A real story (the bench fixture), told as a render tells it. */
const GUIDE = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const FX = SAY_WHAT_FIXTURE;
const NO_CAST: CastIndex = { characters: [], props: [], sets: [] };
const DERIVED = derivedCastPlan({ shots: FX.shots, subjects: FX.subjects, cast: NO_CAST, period: FX.period, people: true });
const STORY_PLAN: CastPlan = { ...DERIVED, source: 'ai', props: [...DERIVED.props, { key: 'hand-bell', name: 'Hand bell', description: 'a small brass hand bell with a wooden handle', reuse: false, sizeVsPerson: 0.14 }] };
type Told = Parameters<typeof stagingTold>[0];
const TOLD: Told = { guide: GUIDE, title: FX.title.text, plan: STORY_PLAN, shots: FX.shots, words: FX.words, subjects: FX.subjects, versions: ['choreography-1', 'staging-1'], provider: 'a-provider', model: 'a-model', effort: 'medium', maxTokens: 16000 };

const storageOf = (objects: Record<string, string>) => ({
  head: async (key: string) => (key in objects ? ({ key } as never) : null),
  get: async (key: string) => new TextEncoder().encode(objects[key]!),
});

describe('KI-896, K-1: a job carried on keeps nothing under words its answers were not asked with', () => {
  it("every take that is decided notes what the choreographer is told today: the basis and each staged shot's key", () => {
    const other = stagingBasis({ ...BASIS.parts, model: 'another-model' });
    const decided = [take(), take({ mode: 'report' }), take({ file: null }), take({ stale: KEPT_UNREADABLE }), take({ fresh: true }), take({ sent: sentBack({ '*': ['livelier'] }, ORDER) })];
    for (const t of decided) expect([t.basis, t.ids]).toEqual([BASIS.key, IDS]);
    // The file's basis is another: nothing is taken, and the take still notes today's.
    const changed = take({ basis: other });
    expect([changed.wouldKeep, changed.basis, changed.ids]).toEqual([0, other.key, IDS]);
  });

  it('a take that was never decided notes neither, and a take saved before they were noted is still read', () => {
    const never = emptyTake('on', 3, 'this job began before the staging was kept: all staged as before');
    expect([never.basis, never.ids]).toEqual([undefined, undefined]);
    const old = KeptTake.parse(SHIPPED);
    expect(old).toEqual(SHIPPED);
    expect([old.basis, old.ids]).toEqual([undefined, undefined]);
  });

  it("the write goes ahead only where the saved take holds today's basis and every shot's key", () => {
    // As the job's saved progress holds it: through JSON, and read back with the take's schema.
    const saved = KeptTake.parse(JSON.parse(JSON.stringify(take({ mode: 'report' }))));
    expect(keptWriteStop(saved, NOW)).toBeNull();
    expect(keptWriteStop(KeptTake.parse(JSON.parse(JSON.stringify(take()))), NOW)).toBeNull();
    // Every call is told something else today (another model): the answers the job saved were asked of the first.
    expect(keptWriteStop(saved, { ...NOW, basis: stagingBasis({ ...BASIS.parts, model: 'another-model' }) })).toBe(KEPT_WRITE_CHANGED);
    // One shot is told something else today.
    expect(keptWriteStop(saved, { ...NOW, ids: new Map([...NOW.ids, ['SH002', idOf('SH002', 'another brief')]]) })).toBe(KEPT_WRITE_CHANGED);
    // The story has a shot more, or a shot fewer, than when the take was decided.
    expect(keptWriteStop(saved, { ...NOW, ids: new Map([...NOW.ids, ['SH004', idOf('SH004')]]) })).toBe(KEPT_WRITE_CHANGED);
    expect(keptWriteStop(saved, { ...NOW, ids: new Map([...NOW.ids].slice(1)) })).toBe(KEPT_WRITE_CHANGED);
    expect(keptWriteStop(saved, { ...NOW, ids: new Map([...[...NOW.ids].slice(1), ['SH009', IDS.SH001!]]) })).toBe(KEPT_WRITE_CHANGED);
  });

  it('nothing is written for a take that does not say what was told: one never decided, one saved before it was noted', () => {
    expect(keptWriteStop(emptyTake('on', 3, 'this job began before the staging was kept: all staged as before'), NOW)).toBe(KEPT_WRITE_UNKNOWN);
    expect(keptWriteStop(emptyTake('report', 3, 'the kept staging could not be taken: all staged'), NOW)).toBe(KEPT_WRITE_UNKNOWN);
    expect(keptWriteStop(KeptTake.parse(SHIPPED), NOW)).toBe(KEPT_WRITE_UNKNOWN);
    expect(keptWriteStop({ basis: BASIS.key }, NOW)).toBe(KEPT_WRITE_UNKNOWN);
    expect(keptWriteStop({ ids: IDS }, NOW)).toBe(KEPT_WRITE_UNKNOWN);
    expect([KEPT_WRITE_UNKNOWN, KEPT_WRITE_CHANGED]).toEqual(['this job did not note what its choreographer was told when it began', 'what the choreographer is told changed while this job was carried on']);
  });

  it('a real story carried on: told the same, its answers are kept; told anything else by its second attempt, none is', () => {
    const first = stagingTold(TOLD);
    const keys = FX.shots.map((s) => s.key);
    const saved = KeptTake.parse(JSON.parse(JSON.stringify(takeKept({ mode: 'report', fresh: false, file: null, stale: null, basis: first.basis, shots: keys.map((key) => ({ key, id: first.ids.get(key)! })), sent: sentBack(undefined, keys), plan: STORY_PLAN, cast: NO_CAST, scene: SceneOutput, popsOff: first.popsOff, keys: null }))));
    // The second attempt loads the same story: what it is told is what the first was.
    expect(keptWriteStop(saved, stagingTold({ ...TOLD }))).toBeNull();
    // The model, the title, the plan's period or the prompt versions changed between the attempts: every call differs.
    for (const now of [{ ...TOLD, model: 'another-model' }, { ...TOLD, title: `${TOLD.title}, again` }, { ...TOLD, plan: { ...STORY_PLAN, period: 'another period' } }, { ...TOLD, versions: ['choreography-2', 'staging-1'] }]) {
      expect(keptWriteStop(saved, stagingTold(now))).toBe(KEPT_WRITE_CHANGED);
    }
    // Only one place's key changed: every call is told the same, the shots set there are not.
    const moved = stagingTold({ ...TOLD, plan: { ...STORY_PLAN, sets: STORY_PLAN.sets.map((s, i) => (i === 0 ? { ...s, key: `${s.key}-again` } : s)) } });
    expect(STORY_PLAN.sets[0]!.shots.length).toBeGreaterThan(0);
    expect(moved.basis.key).toBe(first.basis.key);
    expect(keptWriteStop(saved, moved)).toBe(KEPT_WRITE_CHANGED);
  });

  it('the format is version 2, a part of every basis: nothing kept by version 1 is taken', () => {
    expect(STAGE_KEEP_VERSION).toBe(2);
    expect(stagingBasis({}).parts.keep).toBe('2');
    expect(stagingBasis({}).key).not.toBe(stagingBasis({ keep: '1' }).key);
  });
});

describe('KI-896, K-1: a file kept by an older version is said as an older format, never as one that could not be read', () => {
  const KEY = keptStagingKey('project-1');
  const read = (body: string) => readKeptStaging(storageOf({ [KEY]: body }) as never, 'project-1');
  const OLDER = `the file is of an older format (version ${STAGE_KEEP_VERSION - 1}; this version keeps and reads version ${STAGE_KEEP_VERSION})`;

  it('a file of a lower version is no file, marked as older, with both versions said', async () => {
    expect(await read(JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION - 1 }))).toEqual({ file: null, problem: OLDER, older: true });
    // Whatever else of it this version would not read: the format is the reason.
    expect(await read(JSON.stringify({ version: STAGE_KEEP_VERSION - 1, projectId: 'project-1' }))).toEqual({ file: null, problem: OLDER, older: true });
    expect(await read(JSON.stringify({ ...FILE, version: 0 }))).toMatchObject({ file: null, older: true });
    expect(await loadKeptStaging(storageOf({ [KEY]: JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION - 1 }) }) as never, 'project-1')).toBeNull();
  });

  it("a named render's copy of an older format is said the same way", async () => {
    const OF = keptStagingOfRenderKey('project-1', 'render-a');
    expect(await readKeptStagingOfRender(storageOf({ [OF]: JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION - 1 }) }) as never, 'project-1', 'render-a')).toEqual({ file: null, problem: OLDER, older: true });
  });

  it('every other file that cannot be used is not marked: a newer format, another shape, a cut-off file, another story', async () => {
    const others = [JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION + 1 }), JSON.stringify({ version: STAGE_KEEP_VERSION, projectId: 'project-1' }), JSON.stringify({ ...FILE, version: '1' }), JSON.stringify(FILE).slice(0, 40), 'null', '[]', JSON.stringify({ ...FILE, projectId: 'project-2' })];
    for (const body of others) {
      const got = await read(body);
      expect([got.file, typeof got.problem, got.older]).toEqual([null, 'string', undefined]);
    }
    expect((await read(JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION + 1 }))).problem).toBe('the file is not a kept staging this version reads');
    expect(await read(JSON.stringify(FILE))).toEqual({ file: FILE, problem: null });
  });

  it("the render's reason for it is its own, in both modes, and the line says it", () => {
    expect(KEPT_OLDER).toBe('the kept staging is of an older format: all staged');
    expect(KEPT_OLDER).not.toBe(KEPT_UNREADABLE);
    for (const mode of ['report', 'on'] as const) {
      const t = take({ mode, file: null, stale: KEPT_OLDER });
      expect([t.wouldKeep, t.why, t.taken, t.reserve]).toEqual([0, [KEPT_OLDER], {}, {}]);
    }
    const line = keptLine(take({ mode: 'report', file: null, stale: KEPT_OLDER }));
    expect(line).toBe("Kept staging (report only: every shot is staged as before): 0 of 3 shot(s) would be taken from the story's kept staging (the kept staging is of an older format: all staged)");
    expect(line).not.toContain('could not be read');
  });
});

describe('KI-896, K-3: a staging the render itself flagged is not kept for the next render, and never taken', () => {
  const look = (o: Partial<{ id: string; shotKey: string | null; score: number; ok: boolean }> = {}) => ({ id: 'sc-001', shotKey: 'SH001' as string | null, score: 8, ok: true, ...o });

  it('a shot that still breaks a staging rule at the end of its render is not kept', () => {
    expect(flaggedWhy({ key: 'SH001' }, { left: [], look: [] })).toBeNull();
    expect(flaggedWhy({ key: 'SH001' }, { left: [{ shotKey: 'SH001' }], look: [] })).toBe(KEPT_RULE_BROKEN);
    expect(flaggedWhy({ key: 'SH001' }, { left: [{ shotKey: 'SH002' }, { shotKey: 'SH001' }], look: [look()] })).toBe(KEPT_RULE_BROKEN);
    // Another shot's broken rule is not this shot's.
    expect(flaggedWhy({ key: 'SH001' }, { left: [{ shotKey: 'SH002' }], look: [look()] })).toBeNull();
  });

  it('a shot whose scene the look check scored broken is not kept; one short of the bar, at it or not scored is', () => {
    expect(flaggedWhy({ key: 'SH001' }, { left: [], look: [look({ score: LOOK_BROKEN_MAX, ok: false })] })).toBe(KEPT_LOOK_BROKEN);
    expect(flaggedWhy({ key: 'SH001' }, { left: [], look: [look({ score: 0, ok: false })] })).toBe(KEPT_LOOK_BROKEN);
    // Under the bar and over LOOK_BROKEN_MAX: short of the bar, as the report's tiers have it.
    expect(flaggedWhy({ key: 'SH001' }, { left: [], look: [look({ score: LOOK_BROKEN_MAX + 1, ok: false })] })).toBeNull();
    expect(flaggedWhy({ key: 'SH001' }, { left: [], look: [look({ score: 9, ok: true })] })).toBeNull();
    // Another shot's scene, and a render whose look check scored nothing.
    expect(flaggedWhy({ key: 'SH002' }, { left: [], look: [look({ score: 1, ok: false })] })).toBeNull();
    expect(flaggedWhy({ key: 'SH001' }, { left: [], look: [] })).toBeNull();
    // A score that names no shot is its scene's.
    const unnamed = [look({ shotKey: null, score: 2, ok: false })];
    expect(flaggedWhy({ key: 'SH001', scene: 'sc-001' }, { left: [], look: unnamed })).toBe(KEPT_LOOK_BROKEN);
    expect(flaggedWhy({ key: 'SH001', scene: 'sc-002' }, { left: [], look: unnamed })).toBeNull();
    expect(flaggedWhy({ key: 'SH001' }, { left: [], look: unnamed })).toBeNull();
    expect([KEPT_RULE_BROKEN, KEPT_LOOK_BROKEN]).toEqual(['it still breaks a staging rule', 'the look check scored its scene broken']);
  });

  it('a kept scene that still broke a rule when it was kept is staged afresh: not taken, not counted, not held in reserve', () => {
    const flagged = fileOf([record(SCENES[0]!, { left: ['captions'] }), record(SCENES[1]!), record(SCENES[2]!)]);
    const t = take({ file: flagged });
    expect(Object.keys(t.taken)).toEqual(['SH002', 'SH003']);
    expect(t.fresh).toEqual([{ shotKey: 'SH001', why: 'it still broke a staging rule when it was kept' }]);
    expect(take({ file: flagged, mode: 'report' }).wouldKeep).toBe(2);
    // Sent back with a note, its earlier staging is no reserve to fall back on.
    const sent = take({ file: flagged, sent: sentBack({ SH001: ['bring the judge closer'] }, ORDER) });
    expect(sent.reserve).toEqual({});
    expect(sent.fresh).toEqual([{ shotKey: 'SH001', why: 'it still broke a staging rule when it was kept' }]);
    // Its call is asked for it.
    const calls = [{ section: 'one', shots: ORDER.map((key) => ({ key })) }];
    expect(keptCallsOf(calls, t, undefined).map((c) => c.shots.map((s) => s.key))).toEqual([['SH001']]);
  });
});

describe('KI-896, K-4: a storyboard change no longer discards every kept scene for a reworded period or a resized thing', () => {
  it('a thing is keyed by the size the choreographer is told (a whole percent), never by the fraction behind it', () => {
    const prop = PLAN.props[0]!;
    const sized = (sizeVsPerson: number) => ({ ...prop, sizeVsPerson });
    const told = (sizeVsPerson: number) => planBrief({ ...PLAN, props: [sized(sizeVsPerson)] }, CAST).split('\n').find((l) => l.startsWith('- prop police-car'));
    // 0.33 and 0.334 are told as the same size, word for word: the same entry.
    expect(told(0.33)).toContain("about 33% of a person's height");
    expect(told(0.334)).toBe(told(0.33));
    expect(planEntryId('prop', sized(0.334))).toBe(planEntryId('prop', sized(0.33)));
    // 0.35 is told as another size: another entry, whatever the library holds.
    expect(told(0.35)).not.toBe(told(0.33));
    expect(sameEntry(planEntryId('prop', sized(0.33)), planEntryId('prop', sized(0.35)), true)).toBe(false);
    expect(sameEntry(planEntryId('prop', prop), planEntryId('prop', { ...prop, large: true }), true)).toBe(false);
  });

  it('a kept scene with a thing in it is still taken when the art director sizes the thing a hair apart', () => {
    const hair = take({ plan: { ...PLAN, props: [{ ...PLAN.props[0]!, sizeVsPerson: 0.9049 }] } });
    expect(Object.keys(hair.taken)).toEqual(['SH001', 'SH002', 'SH003']);
    const apart = take({ plan: { ...PLAN, props: [{ ...PLAN.props[0]!, sizeVsPerson: 0.45 }] } });
    expect(apart.fresh).toEqual([{ shotKey: 'SH002', why: '"police-car" changed in the plan' }]);
  });

  it("asked again, the art director words the period another way and sizes a thing anew: held to the story's, every call is told what it was", () => {
    const kept = stagingTold(TOLD);
    const again: CastPlan = { ...STORY_PLAN, period: `${STORY_PLAN.period}, in the summer`, props: STORY_PLAN.props.map((p) => ({ ...p, sizeVsPerson: p.sizeVsPerson + 0.05 })) };
    const story = storyCastOfPlan(STORY_PLAN, 'the cast kept for this story');
    const library: CastIndex = { ...NO_CAST, props: STORY_PLAN.props.map((p) => ({ key: p.key, name: p.name, description: p.description })) };
    // As it always was (the switch off, or on 'report'): the new plan's period and sizes stand, and the basis moves.
    const plain = withStoryCast(again, story, { cast: library, shots: FX.shots }).plan;
    expect(plain.period).toBe(again.period);
    expect(basisChanges(kept.basis, stagingTold({ ...TOLD, plan: plain }).basis)).toEqual(['frame', 'period']);
    expect(planEntryId('prop', plain.props.find((p) => p.key === 'hand-bell')!)).not.toBe(planEntryId('prop', STORY_PLAN.props.find((p) => p.key === 'hand-bell')!));
    // Held ('on'): the story's period and sizes, so the basis and every shot's key are the ones the staging was kept with.
    const held = withStoryCast(again, story, { cast: library, shots: FX.shots, hold: true }).plan;
    const now = stagingTold({ ...TOLD, plan: held });
    expect(basisChanges(kept.basis, now.basis)).toEqual([]);
    expect([...now.ids]).toEqual([...kept.ids]);
    expect(planEntryId('prop', held.props.find((p) => p.key === 'hand-bell')!)).toBe(planEntryId('prop', STORY_PLAN.props.find((p) => p.key === 'hand-bell')!));
  });
});

describe("KI-896, K-5: the net's model calls fail as every other choreographer call's do", () => {
  const timeout = new ProviderError('a-provider', 'the request timed out', true);
  const refused = new ProviderError('a-provider', 'the request was refused', false);
  const thrown = (err: unknown, o: Partial<Parameters<typeof netFailureThrown>[0]> = {}) => netFailureThrown({ calling: true, retryable: isRetryable(err), attempts: 1, maxAttempts: 3, ...o });

  it('a failure a retry may fix is thrown on while the job has an attempt left: the job runs again', () => {
    expect(thrown(timeout)).toBe(true);
    expect(thrown(timeout, { attempts: 2 })).toBe(true);
    // Any failure of the call the runner would retry (a connection lost while its answer is saved).
    expect(thrown(new Error('connection reset'))).toBe(true);
  });

  it("on the job's last attempt the render goes on with the kept scenes as planned, as it did", () => {
    expect(thrown(timeout, { attempts: 3 })).toBe(false);
    expect(thrown(timeout, { attempts: 4 })).toBe(false);
    expect(thrown(timeout, { attempts: 1, maxAttempts: 1 })).toBe(false);
  });

  it("a failure no retry fixes, and a fault in the net's own bookkeeping, are never thrown on", () => {
    expect(thrown(refused)).toBe(false);
    expect(thrown(new NonRetryableError('the input cannot be read'))).toBe(false);
    expect(thrown(timeout, { calling: false })).toBe(false);
    expect(thrown(new TypeError('cannot read a kept record'), { calling: false })).toBe(false);
  });
});

describe("KI-896, K-7: ANIMATION_KEEP_STAGING_FROM names one story's render; every other story reads its own kept staging", () => {
  it("only the named render's own story reads its copy", () => {
    expect(namedRenderOf('render-x', 'project-1', 'project-1', true)).toBe('render-x');
    // A render of another story, a render that does not exist, and no render named: the story's own file.
    expect(namedRenderOf('render-x', 'project-2', 'project-1', true)).toBeNull();
    expect(namedRenderOf('render-x', null, 'project-1', false)).toBeNull();
    expect(namedRenderOf(undefined, null, 'project-1', false)).toBeNull();
    expect(namedRenderOf(undefined, 'project-1', 'project-1', true)).toBeNull();
    expect(namedRenderOf('', 'project-1', 'project-1', true)).toBeNull();
    // The story's own render that failed or was cancelled (its copy is written just before it is recorded as
    // finished): not one to take from.
    expect(namedRenderOf('render-x', 'project-1', 'project-1', false)).toBeNull();
  });

  it("another story's render takes its own kept staging, where it was told the named render has none of this story", async () => {
    // Story 1's render-x is named; story 2 (project-2) has its own kept staging from its render-b.
    const own: KeptStaging = { ...FILE, projectId: 'project-2', renderId: 'render-b' };
    const storage = storageOf({ [keptStagingOfRenderKey('project-1', 'render-x')]: JSON.stringify({ ...FILE, renderId: 'render-x' }), [keptStagingKey('project-2')]: JSON.stringify(own) });
    // What it read before: the named render's copy under its own story, which is not there.
    expect(await readKeptStagingOfRender(storage as never, 'project-2', 'render-x')).toEqual({ file: null, problem: null });
    // What it reads now.
    const named = namedRenderOf('render-x', 'project-1', 'project-2', true);
    const read = named ? await readKeptStagingOfRender(storage as never, 'project-2', named) : await readKeptStaging(storage as never, 'project-2');
    expect(read).toEqual({ file: own, problem: null });
    expect(take({ file: read.file }).wouldKeep).toBe(3);
    // Story 1's own render still reads the named copy.
    const mine = namedRenderOf('render-x', 'project-1', 'project-1', true);
    expect(mine && (await readKeptStagingOfRender(storage as never, 'project-1', mine)).file?.renderId).toBe('render-x');
  });
});

describe("KI-896, K-8: a scene staged again is kept with no director's read (it was kept with the read of the scene it replaced)", () => {
  const read = (o: Partial<KeptDirectorRead> = {}): KeptDirectorRead => ({ version: 'direct-review-2', score: 5, issues: ['the room is empty'], sentBack: true, ...o });

  it('the director sent the shot back and the choreographer staged it again: the new scene was read by nobody', () => {
    // This render's read (5, sent back) is of the first scene, not of the one the shot is settled on.
    expect(settledFirst({ renderId: 'render-b', redirected: true, netted: false, record: undefined, mine: read() })).toEqual({ from: 'render-b', round: 'director', director: null });
    // A kept scene read again and sent back: its earlier read is not the new scene's either.
    expect(settledFirst({ renderId: 'render-b', redirected: true, netted: false, record: { from: 'render-a', round: 'first', director: read({ score: 6 }) }, mine: null })).toEqual({ from: 'render-b', round: 'director', director: null });
    expect(settledFirst({ renderId: 'render-b', redirected: true, netted: true, record: undefined, mine: read() }).director).toBeNull();
  });

  it('a scene that was not staged again keeps the read of that very scene', () => {
    const mine = read({ score: 8, issues: [], sentBack: false });
    // The first staging's own scene, read this render.
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: false, record: undefined, mine })).toEqual({ from: 'render-b', round: 'first', director: mine });
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: false, record: undefined, mine: null })).toEqual({ from: 'render-b', round: 'first', director: null });
    // A kept scene taken as it was: the render and round it is of, and its earlier read where it was not read again.
    const earlier = read({ score: 7, sentBack: false });
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: false, record: { from: 'render-a', round: 'net', director: earlier }, mine: null })).toEqual({ from: 'render-a', round: 'net', director: earlier });
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: false, record: { from: 'render-a', round: 'first', director: null }, mine })).toEqual({ from: 'render-a', round: 'first', director: mine });
    // Read again this render (its kept read is of another version of the review): the new read is the one kept, so
    // the next render does not pay to read it once more.
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: false, record: { from: 'render-a', round: 'net', director: read({ version: 'direct-review-1' }) }, mine })).toEqual({ from: 'render-a', round: 'net', director: mine });
    // The net put its earlier staging back after the director read the answer that could not be staged: that read is
    // of a scene thrown away, and the scene put back keeps its own read, or none.
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: false, record: { from: 'render-a', round: 'first', director: earlier }, mine, netBack: true })).toEqual({ from: 'render-a', round: 'first', director: earlier });
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: false, record: { from: 'render-a', round: 'first', director: null }, mine, netBack: true })).toEqual({ from: 'render-a', round: 'first', director: null });
    // The net staged it afresh: read by no director.
    expect(settledFirst({ renderId: 'render-b', redirected: false, netted: true, record: { from: 'render-a', round: 'first', director: earlier }, mine })).toEqual({ from: 'render-b', round: 'net', director: null });
  });

  it("a re-staging round's scene is this render's, of that round, with no read", () => {
    expect(settledByRound({ renderId: 'render-b', round: 'precheck', away: false })).toEqual({ from: 'render-b', round: 'precheck', director: null });
    expect(settledByRound({ renderId: 'render-b', round: 'restage', away: false })).toEqual({ from: 'render-b', round: 'restage', director: null });
    // Staged again for want of its own place or thing (KI-876): the 'ownset' round's, whatever round it ends on.
    expect(settledByRound({ renderId: 'render-b', round: 'restage', away: true })).toEqual({ from: 'render-b', round: 'ownset', director: null });
  });
});

describe('KI-896, K-9: a fault in reading or applying the kept staging never fails or changes the render', () => {
  const calls = [{ section: 'one', shots: [{ key: 'SH001' }, { key: 'SH002' }] }, { section: 'two', shots: [{ key: 'SH003' }] }];
  const fixes = { SH003: ['bring the judge closer'] };
  /** SH001 and SH002 are taken; SH003 was sent back with a note, its kept scene held in reserve. */
  const noted = () => take({ sent: sentBack(fixes, ORDER) });

  it('a step made safe gives its result; where it faults, what the render goes on with, once the fault was told', () => {
    const failed = vi.fn();
    expect(keptSafe(() => 7, 0, failed)).toBe(7);
    expect(failed).not.toHaveBeenCalled();
    const fault = new TypeError('cannot read a kept record');
    expect(keptSafe(() => { throw fault; }, 0, failed)).toBe(0);
    expect(failed).toHaveBeenCalledExactlyOnceWith(fault);
    // Saying it failed is no reason to fail the render either.
    expect(keptSafe<string>(() => { throw fault; }, 'as if nothing was kept', () => { throw new Error('the log is down'); })).toBe('as if nothing was kept');
  });

  it("the first staging's part of a take is read whole before any call: the calls still to ask, the taken scenes as one answer", () => {
    const t = noted();
    expect([Object.keys(t.taken), Object.keys(t.reserve)]).toEqual([['SH001', 'SH002'], ['SH003']]);
    const first = keptFirstOf(calls, t, fixes, ORDER);
    expect(first.asked).toEqual(keptCallsOf(calls, t, fixes));
    expect(first.asked.map((c) => c.shots.map((s) => s.key))).toEqual([['SH003']]);
    expect(first.taken).toEqual(keptOutput([t.taken.SH001!, t.taken.SH002!]));
    // In the story's order, whatever order the take holds them in.
    const turned = { ...t, taken: { SH002: t.taken.SH002!, SH001: t.taken.SH001! } };
    expect(keptFirstOf(calls, turned, fixes, ORDER).taken!.scenes.map((s) => s.shotKey)).toEqual(['SH001', 'SH002']);
  });

  it('in every other mode, and with nothing taken, the calls are the ones given and there is no answer', () => {
    for (const none of [take({ mode: 'report' }), null, emptyTake('on', 3, KEPT_UNREADABLE), emptyTake('report', 3, KEPT_UNREADABLE), take({ file: null })]) {
      const first = keptFirstOf(calls, none, { '*': ['livelier'] }, ORDER);
      expect(first.asked).toBe(calls);
      expect(first.taken).toBeNull();
    }
  });

  it('a taken or reserved record that cannot be read is found before a shot is left out of a call', () => {
    const t = noted();
    for (const bad of [null, undefined, 'not a scene', 7, {}, { ...SCENES[1]!, shotKey: 'SH009' }]) {
      expect(() => keptFirstOf(calls, { ...t, taken: { ...t.taken, SH002: { ...t.taken.SH002!, scene: bad } } }, fixes, ORDER)).toThrow('the kept record of SH002 holds no scene of that shot');
      expect(() => keptFirstOf(calls, { ...t, reserve: { SH003: { ...t.reserve.SH003!, scene: bad } } }, fixes, ORDER)).toThrow('the kept record of SH003 holds no scene of that shot');
    }
    // A record whose poses cannot be read.
    expect(() => keptFirstOf(calls, { ...t, taken: { ...t.taken, SH001: { ...t.taken.SH001!, poses: null as never } } }, fixes, ORDER)).toThrow();
  });

  it('as the render applies it: the fault lets go of the take, every shot is asked as with nothing kept, and nothing is thrown', () => {
    const t = noted();
    let kept = KeptTake.parse(JSON.parse(JSON.stringify({ ...t, taken: { ...t.taken, SH002: { ...t.taken.SH002!, scene: null } } })));
    const told: unknown[] = [];
    const first = keptSafe(() => keptFirstOf(calls, kept, fixes, ORDER), { asked: calls, taken: null }, (err) => {
      told.push(err);
      kept = takeOfNothing(kept);
    });
    // The calls as they were given (every shot, with the notes they came with), and no kept scene among the answers.
    expect(first.asked).toBe(calls);
    expect(first.taken).toBeNull();
    expect(told).toHaveLength(1);
    // The take let go of: nothing taken, nothing in reserve, the reason said, each taken shot listed as staged again.
    expect([kept.mode, kept.from, kept.of, kept.wouldKeep, kept.taken, kept.reserve, kept.extras]).toEqual(['on', 'render-a', 3, 0, {}, {}, []]);
    expect(kept.why).toEqual([KEPT_NOT_APPLIED]);
    expect(kept.fresh).toEqual([
      { shotKey: 'SH003', why: 'sent back with a note' },
      { shotKey: 'SH001', why: 'its kept staging could not be applied' },
      { shotKey: 'SH002', why: 'its kept staging could not be applied' },
    ]);
    expect(KEPT_NOT_APPLIED).toBe('the kept staging could not be applied: all staged');
    // Every later step finds nothing kept: no call is cut, no reserve is put back.
    expect(keptFirstOf(calls, kept, fixes, ORDER)).toEqual({ asked: calls, taken: null });
    expect(keptCallsOf(calls, kept, fixes)).toBe(calls);
    expect(keptBackOf(kept, ORDER)).toEqual({ back: [], answer: null });
    // What the take says of what was told stays: this render's own answers are still kept for the next.
    expect(keptWriteStop(kept, NOW)).toBeNull();
    expect(keptLine(kept)).toBe("Kept staging: 0 of 3 shot(s) taken from the story's kept staging with no model call (the kept staging could not be applied: all staged)");
  });

  it('a reserve is put back whole or not at all: a record that cannot be read throws before any shot is noted', () => {
    const t = take({ sent: sentBack({ SH002: ['closer'], SH003: ['closer'] }, ORDER) });
    expect(keptBackOf(t, ORDER)).toEqual({ back: ['SH002', 'SH003'], answer: keptOutput([t.reserve.SH002!, t.reserve.SH003!]) });
    expect(keptBackOf(t, ['SH003']).answer!.scenes.map((s) => s.shotKey)).toEqual(['SH003']);
    expect(keptBackOf(t, [])).toEqual({ back: [], answer: null });
    expect(keptBackOf(t, ['SH001'])).toEqual({ back: [], answer: null });
    expect(keptBackOf(null, ['SH002'])).toEqual({ back: [], answer: null });
    const broken = { ...t, reserve: { ...t.reserve, SH003: { ...t.reserve.SH003!, scene: null } } };
    expect(() => keptBackOf(broken, ['SH002', 'SH003'])).toThrow('the kept record of SH003 holds no scene of that shot');
    // As the render applies it: none is put back, and the shots stay as their call left them.
    expect(keptSafe(() => keptBackOf(broken, ['SH002', 'SH003']).answer, null, () => undefined)).toBeNull();
    // The shot whose record reads is put back when asked alone.
    expect(keptBackOf(broken, ['SH002']).back).toEqual(['SH002']);
  });
});

describe('KI-896 (second reading): what the render itself excuses is not held against a staging, and a shot left short is not kept', () => {
  const problem = (shotKey: string, check: string, sceneId = `scene-${shotKey}`): StagingProblem => ({ check, sceneId, shotKey, reason: `${check}: (test)` }) as StagingProblem;

  it("a map shot's people rule and a presented scene's are not faults of the staging: such a shot is kept", () => {
    const left = [problem('SH010', 'people'), problem('SH020', 'people'), problem('SH030', 'people'), problem('SH010', 'captions'), problem('SH040', 'apart')];
    const faults = stagingFaults(left, { maps: new Set(['scene-SH010']), presented: new Set(['scene-SH020']) });
    // The map shot keeps its other problem; the presented scene has none left; an ordinary empty shot is still one.
    expect(faults.map((p) => `${p.shotKey}:${p.check}`)).toEqual(['SH030:people', 'SH010:captions', 'SH040:apart']);
    expect(flaggedWhy({ key: 'SH020' }, { left: faults, look: [] })).toBeNull();
    expect(flaggedWhy({ key: 'SH030' }, { left: faults, look: [] })).toBe(KEPT_RULE_BROKEN);
    // Held against it as before, it was never kept, and every later render paid to stage it again.
    expect(flaggedWhy({ key: 'SH020' }, { left, look: [] })).toBe(KEPT_RULE_BROKEN);
    // Nothing excused: the list as it is; another check on a map or a presented scene still counts.
    expect(stagingFaults(left, {})).toEqual(left);
    expect(stagingFaults([problem('SH010', 'apart')], { maps: new Set(['scene-SH010']), presented: new Set(['scene-SH010']) })).toHaveLength(1);
  });

  it('a taken shot the net found short and could not stage afresh is not written back as it is now', () => {
    expect(shortOf(['SH001', 'SH002', 'SH003'], new Set(['SH002']))).toEqual(['SH001', 'SH003']);
    expect(shortOf(['SH001'], new Set(['SH001']))).toEqual([]);
    expect(shortOf([], new Set(['SH001']))).toEqual([]);
    expect(KEPT_SHORT).toMatch(/could not be staged afresh/);
  });
});
