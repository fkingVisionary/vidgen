import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, HISTORY_ECONOMICS_PROFILE, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { beforeTheScenes } from '../../../../test/fixtures/say-what-profile.ts';
import { SAY_WHAT_FIRST_SAMPLE_FIXTURE, SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { sfxOf } from '../sfx/prompt.ts';
import { onScreenTextOf, stagingRules } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { spritesOf, withPoseBases } from './motion.ts';
import { checkNewCast, choreographed, extraPeopleOf, planScenes } from './plan.ts';
import { ChoreographyOutput } from './schemas.ts';
import { MAX_TABLE_RISE, PEOPLE_MIN_SHARE, STAGING_CHECKS, STILL_BROKEN_NOTE, againFixes, brokenMore, groundedSurfaces, peopleShare, placesGone, popFreeSchema, rulesBroken, stagedNow, stagingChecks, stagingFixes, stagingProblems, surfacesFor, withEarlierNotes, withEmptyPops, type CheckedScene } from './staging.ts';
import { restingPlace, type SetSurfaces } from './surfaces.ts';
import type { CastIndex } from './types.ts';

/**
 * Say What?'s scenes (SW-031), as the owner put it on the first sample:
 * "mostly empty images without characters or anything going on and also the
 * floating words", and a clog stuck on a window ledge. The channel gate (the
 * profile's visual.staging), the three checks a render makes before anything
 * is rendered (people, no-pops, props-grounded), the re-staging they ask for
 * and the checks list they leave.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const before = beforeTheScenes(sayWhat);
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const empty: CastIndex = { characters: [], props: [], sets: [] };
const stage = (params: unknown) => RenderStageParams.parse(params);
const ALL = { people: true, pops: false, grounded: true };
const STREET = 'cast/sets/set-a-narrow-street-between-half-timbered-houses.png';
const CLOG = 'cast/props/lost-wooden-clog.png';
const actor = (id: string, enterMs: number, exitMs?: number) => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x: 0.5, y: 0.95, height: 0.58, enter: { atMs: enterMs, from: 'left' as const }, ...(exitMs === undefined ? {} : { exit: { atMs: exitMs, to: 'right' as const } }), hops: [], talk: [], zIndex: 10 });
const params = (o: Record<string, unknown> = {}) =>
  stage({ set: { colour: '#dddddd', background: STREET }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const scene = (id: string, p: RenderStageParams, ms = 4000): CheckedScene => ({ id, shotKey: id, startMs: 0, endMs: ms, template: 'stage', params: p });
const shots = SAY_WHAT_FIXTURE.shots.map((s) => ({ ...s }));
const pop = (text: string) => ({ id: `p-${text}`, atMs: 500, text, x: 0.5, y: 0.2, size: 80, colour: '#ffffff', rotation: 0, zIndex: 40 });

describe('the channel gate (visual.staging)', () => {
  it("is Say What?'s since guide v6, and nobody else's: History & Economics and the guides before keep everything as it was", () => {
    expect(stagingRules(sayWhat.profile)).toEqual(ALL);
    expect(stagingRules(before.profile)).toBeNull();
    expect(stagingRules(HISTORY_ECONOMICS_PROFILE)).toBeNull();
    expect(stagingRules(history.profile)).toBeNull();
    // Pops off is "none" on the picture whatever the pacing says; without the gate the pacing stands.
    expect(onScreenTextOf(sayWhat)).toBe('none');
    expect(onScreenTextOf({ ...sayWhat, pacing: { ...sayWhat.pacing, onScreenText: 'words' } })).toBe('none');
    expect(onScreenTextOf(before)).toBe('words');
    expect(onScreenTextOf(history)).toBe(history.pacing.onScreenText);
    // The cast check (PILOT-FIX-6, KI-649), then the captions check (KI-739), then the room-apart check (APART-1,
    // KI-885), come last: a report written before them never names them.
    expect(STAGING_CHECKS).toEqual(['people', 'no-pops', 'props-grounded', 'cast', 'captions', 'apart']);
  });

  it("the choreographer's answer has no pops field when the channel turns them off; otherwise its schema is the guide's own", () => {
    expect(popFreeSchema(history)).toBeNull();
    expect(popFreeSchema(before)).toBeNull();
    const schema = popFreeSchema(sayWhat)!;
    expect(sfxOf(sayWhat.profile)).not.toBeNull();
    const [one] = SAY_WHAT_FIXTURE.direction!.scenes;
    const { pops: _pops, ...answer } = one!;
    expect(schema.safeParse({ scenes: [answer], newCast: SAY_WHAT_FIXTURE.direction!.newCast }).success).toBe(true);
    // An answer that brings pops anyway is not read (the schema is strict); nor is a pop list of any length.
    expect(schema.safeParse({ scenes: [{ ...answer, pops: [] }], newCast: SAY_WHAT_FIXTURE.direction!.newCast }).success).toBe(false);
    // Read without pops, each scene gets an empty pops list for every later step.
    const read = withEmptyPops({ scenes: [answer], newCast: SAY_WHAT_FIXTURE.direction!.newCast });
    expect(read.scenes[0]!.pops).toEqual([]);
    expect(ChoreographyOutput.safeParse(read).success).toBe(true);
  });

  it('the renderer draws no words from any answer: a direction full of pops and a bubble with words is planned without them', () => {
    const f = SAY_WHAT_FIRST_SAMPLE_FIXTURE;
    const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, people: true });
    const loud = { ...f.direction!, scenes: f.direction!.scenes.map((s) => ({ ...s, pops: [{ at: s.actors[0]?.enter.at ?? 'w12', until: null, text: 'MORE DANCING!', x: 0.5, y: 0.2, size: 90, colour: null, rotation: 0 }], shapes: [{ id: 'think', kind: 'bubble' as const, x: 0.6, y: 0.25, w: 0.2, h: 0.2, fill: '#ffffff', at: s.actors[0]?.enter.at ?? 'w12', until: null }] })) };
    const now = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat, cast: empty, plan }, [loud]);
    for (const s of now.scenes) {
      const p = stage(s.params);
      expect(p.pops, s.id).toEqual([]);
      expect(p.shapes.filter((x) => x.kind === 'bubble'), s.id).toEqual([]);
    }
    // The guides before (pinned projects) still draw them.
    const then = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: before, cast: empty, plan }, [loud]);
    expect(then.scenes.some((s) => stage(s.params).pops.some((x) => x.text === 'MORE DANCING!'))).toBe(true);
  });

  it('the choreographer may add a person a shot needs (a teller, an onlooker): one generic person each, at most two, never a group or a named one', () => {
    const f = SAY_WHAT_FIXTURE;
    const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, people: true });
    const person = (key: string, o: Record<string, unknown> = {}) => ({ key, name: `A ${key}`, subjectKey: null, basis: 'GENERIC' as const, description: 'an onlooker of the period', costume: 'a linen shirt, a brown jerkin', features: 'a round face', role: 'stares at the shoes', genericFigure: null, ...o });
    const out = { characters: [person('onlooker'), person('clerk'), person('third'), person('crowd', { name: 'A crowd of townsfolk', description: 'a crowd of townsfolk' }), person('named', { basis: 'REAL_LABELLED' })], poses: [], props: [], sets: [] } as ChoreographyOutput['newCast'];
    const notes: string[] = [];
    const req = checkNewCast(out, { subjects: f.subjects, cast: empty, plan, guide: sayWhat }, notes);
    // A sample's few shots: the least a render may add (PILOT-FIX-6 scales it with the render's length).
    expect(extraPeopleOf(f.shots.filter(choreographed).length)).toBe(2);
    expect(req.characters.has('onlooker')).toBe(true);
    expect(req.characters.has('clerk')).toBe(true);
    for (const k of ['third', 'crowd', 'named']) expect(req.characters.has(k), k).toBe(false);
    expect(notes.filter((n) => n.includes('added to the plan'))).toEqual([
      'new character "onlooker" added to the plan: a person the shot needs (people in every shot)',
      'new character "clerk" added to the plan: a person the shot needs (people in every shot)',
    ]);
    expect(notes.filter((n) => n.includes('refused'))).toHaveLength(3);
    // Without the gate the choreographer stages the planned cast only, as before.
    const off: string[] = [];
    const old = checkNewCast(out, { subjects: f.subjects, cast: empty, plan, guide: before }, off);
    expect([...old.characters.keys()].some((k) => ['onlooker', 'clerk'].includes(k))).toBe(false);
    expect(off).toContain(`new character "onlooker" refused: not in the art director's cast plan (the choreographer stages the planned cast only)`);
  });
});

describe('props-grounded: a prop rests on the floor, the ground or a table top, or is held', () => {
  const room: SetSurfaces = {
    floorY: 0.92,
    surfaces: [
      { label: 'window ledge', y: 0.55, x0: 0.6, x1: 0.9 },
      { label: 'table top', y: 0.72, x0: 0.2, x1: 0.5 },
      { label: 'high shelf', y: 0.4, x0: 0.1, x1: 0.4 },
      { label: 'bench', y: 0.8, x0: 0.55, x1: 0.95 },
      { label: 'barrel top', y: 0.5, x0: 0.05, x1: 0.15 },
    ],
  };

  it('leaves out every sill, window, ledge, shelf and wall, and anything higher than a table stands above the floor', () => {
    expect(groundedSurfaces(room)).toEqual({ floorY: 0.92, surfaces: [room.surfaces[1], room.surfaces[3]] });
    expect(0.92 - MAX_TABLE_RISE).toBeCloseTo(0.62, 5);
    for (const label of ['window sill', 'windowsill', 'stone ledge', 'mantelpiece', 'wall shelf', 'shelves', 'balcony rail', 'roof edge']) {
      expect(groundedSurfaces({ floorY: 0.9, surfaces: [{ label, y: 0.8, x0: 0.1, x1: 0.5 }] })!.surfaces, label).toEqual([]);
    }
    // Nothing to leave out: the same object back; no surfaces read: nothing.
    const plain: SetSurfaces = { floorY: 0.9, surfaces: [{ label: 'counter', y: 0.7, x0: 0.1, x1: 0.5 }] };
    expect(groundedSurfaces(plain)).toBe(plain);
    expect(groundedSurfaces(null)).toBeNull();
  });

  it('the clog on the window ledge never again: under the gate it lands on the floor, without it on the ledge as before', () => {
    // The first sample's street: shuttered shop fronts, a window ledge, and the clog's x under it.
    const street: SetSurfaces = { floorY: 0.9, surfaces: [{ label: 'window ledge', y: 0.55, x0: 0.6, x1: 0.9 }] };
    const map = new Map([[STREET, street]]);
    expect(restingPlace(0.75, 0.08, map.get(STREET)!).on).toBe('window ledge');
    expect(restingPlace(0.75, 0.08, surfacesFor(map, ALL).get(STREET)!)).toEqual({ x: 0.75, y: 0.86, on: 'the floor' });
    // In a room with a bench under it, it rests on the bench (a low seat stands on the floor), never on the ledge above.
    expect(restingPlace(0.75, 0.08, groundedSurfaces(room))).toMatchObject({ on: 'bench' });
    expect(surfacesFor(map, null)).toBe(map);
    expect(surfacesFor(map, { ...ALL, grounded: false })).toBe(map);
  });

  it('a prop in mid-air, or one the build had to leave out, fails the check with the reason; one on the floor or held passes', () => {
    const floating = params({ actors: [actor('a', 0)], props: [{ id: 'clog', sprite: CLOG, height: 0.08, keys: [{ atMs: 0, x: 0.75, y: 0.5, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' }] });
    const problems = stagingProblems({ rules: ALL, scenes: [scene('SH002', floating)], shots });
    expect(problems.map((p) => [p.check, p.shotKey])).toEqual([['props-grounded', 'SH002']]);
    expect(problems[0]!.reason).toMatch(/^prop clog: it would hang in mid-air.*: a prop rests on the floor or a table top \(placement "rests"\), or is held by a character \(a pose\), never on a wall, a window sill or a shelf, never in the air$/);
    const left = stagingProblems({ rules: ALL, scenes: [scene('SH002', params({ actors: [actor('a', 0)] }))], shots, caught: [{ id: 'SH002', shotKey: 'SH002', notes: ['prop clog left out: it would hang in mid-air'] }] });
    expect(left.map((p) => p.check)).toEqual(['props-grounded']);
    const onFloor = params({ actors: [actor('a', 0)], props: [{ id: 'clog', sprite: CLOG, height: 0.08, keys: [{ atMs: 0, x: 0.75, y: 0.95 - 0.04, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' }] });
    expect(stagingProblems({ rules: ALL, scenes: [scene('SH002', onFloor)], shots })).toEqual([]);
    // Off for a channel that does not ask for it.
    expect(stagingProblems({ rules: { ...ALL, grounded: false }, scenes: [scene('SH002', floating)], shots })).toEqual([]);
  });
});

describe('people: every staged shot shows people for most of it', () => {
  it('measures the share of the scene some actor is on screen for, overlaps counted once', () => {
    expect(peopleShare([], 4000)).toBe(0);
    expect(peopleShare([{ enter: { atMs: 0, from: 'left' } }], 4000)).toBe(1);
    expect(peopleShare([{ enter: { atMs: 1000, from: 'left' }, exit: { atMs: 2000, to: 'right' } }, { enter: { atMs: 1500, from: 'left' }, exit: { atMs: 3000, to: 'right' } }], 4000)).toBe(0.5);
    expect(peopleShare([{ enter: { atMs: 3000, from: 'left' } }], 4000)).toBe(0.25);
    expect(peopleShare([{ enter: { atMs: 0, from: 'left' } }], 0)).toBe(0);
    expect(PEOPLE_MIN_SHARE).toBe(0.5);
  });

  it('an empty set, or people for under half of it, fails with what to stage; a map or a chart is not checked', () => {
    const problems = stagingProblems({ rules: ALL, scenes: [scene('SH002', params()), scene('SH003', params({ actors: [actor('late', 3000)] })), scene('SH001', params({ actors: [actor('a', 0)] }))], shots });
    expect(problems.map((p) => [p.check, p.shotKey])).toEqual([
      ['people', 'SH002'],
      ['people', 'SH003'],
    ]);
    expect(problems[0]!.reason).toBe(
      "nobody is on screen of its 4.0 s: stage the story's people in it for most of the shot, doing what the narration says (an absence through onlookers at what is missing, a legend through a teller and listeners, a record through the event it tells of, by the story's own people where it happened)",
    );
    expect(problems[1]!.reason).toMatch(/^people are on screen for only 1\.0 s of its 4\.0 s: /);
    // Another template, a scene with no shot, or a shot the choreographer does not stage: not a scene with people.
    const other: CheckedScene = { ...scene('SH002', params()), template: 'map' };
    const title: CheckedScene = { ...scene('SH002', params()), shotKey: null };
    const mapped = [{ ...shots[1]!, treatment: 'MAP_ANIMATION' as const }];
    expect(stagingProblems({ rules: ALL, scenes: [other, title], shots })).toEqual([]);
    expect(stagingProblems({ rules: ALL, scenes: [scene('SH002', params())], shots: mapped })).toEqual([]);
    expect(stagingProblems({ rules: { ...ALL, people: false }, scenes: [scene('SH002', params())], shots })).toEqual([]);
  });
});

describe('no-pops: no words float on the picture', () => {
  it('a pop in the answer (code dropped it) or on the scene fails, words and marks alike; none passes', () => {
    const answered = new Map([['SH002', { pops: [{ text: 'RECORDS: SILENT' }, { text: '15 A DAY?' }, { text: '?' }] }]]);
    const problems = stagingProblems({ rules: ALL, scenes: [scene('SH002', params({ actors: [actor('a', 0)] })), scene('SH005', params({ actors: [actor('b', 0)], pops: [pop('MORE DANCING!')] }))], shots, answered });
    expect(problems.map((p) => [p.check, p.shotKey])).toEqual([
      ['no-pops', 'SH002'],
      ['no-pops', 'SH005'],
    ]);
    expect(problems[0]!.reason).toBe('floating text on the picture ("RECORDS: SILENT", "15 A DAY?", "?"): the channel draws no words, no "?" and no "!" on the picture; tell it with what the people do');
    expect(problems[1]!.reason).toContain('"MORE DANCING!"');
    expect(stagingProblems({ rules: { ...ALL, pops: true }, scenes: [scene('SH005', params({ actors: [actor('b', 0)], pops: [pop('MORE DANCING!')] }))], shots, answered })).toEqual([]);
  });
});

describe('what a failing shot is sent back with, and what the render says', () => {
  const problems = stagingProblems({
    rules: ALL,
    scenes: [scene('SH002', params({ pops: [pop('?')] })), scene('SH003', params())],
    shots,
  });

  it('each failing shot goes back to the choreographer once with every reason, in check order', () => {
    expect(problems.map((p) => [p.check, p.shotKey])).toEqual([
      ['people', 'SH002'],
      ['no-pops', 'SH002'],
      ['people', 'SH003'],
    ]);
    const fixes = stagingFixes(problems);
    expect([...fixes.keys()]).toEqual(['SH002', 'SH003']);
    expect(fixes.get('SH002')!.map((x) => x.split(':')[0])).toEqual(['PEOPLE', 'NO-POPS']);
  });

  it('the checks list has one line per rule the channel asks for: failing visibly, never passing silently', () => {
    const checks = stagingChecks(ALL, problems, ['SH002', 'SH003']);
    expect(checks.map((c) => [c.name, c.ok])).toEqual([
      ['people', false],
      ['no-pops', false],
      ['props-grounded', true],
      ['cast', true],
      ['apart', true],
    ]);
    expect(checks[0]!.detail).toBe('2 shot(s) still break it after the re-staging: SH002 (nobody is on screen of its 4.0 s); SH003 (nobody is on screen of its 4.0 s)');
    expect(checks[2]!.detail).toBe('every prop rests on the floor or a table, or is held (SH002, SH003 re-staged before the render)');
    expect(stagingChecks(ALL, [], []).map((c) => [c.ok, c.detail])).toEqual([
      [true, 'every staged shot shows people for most of it'],
      [true, 'no words floating on the picture'],
      [true, 'every prop rests on the floor or a table, or is held'],
      [true, 'every actor is a character of the cast (none dropped as unknown cast)'],
      [true, "no two of the story's people stand over each other"],
    ]);
    // No rules (History & Economics, the guides before): no lines at all, the checks list is what it was.
    expect(stagingChecks(null, problems, [])).toEqual([]);
    // The cast check is every staging channel's: an answer's keys are checked wherever there are staging rules.
    // So is the room-apart check (APART-1, KI-885): no two of the story's people stand over each other on any channel.
    expect(stagingChecks({ people: true, pops: true, grounded: false }, [], []).map((c) => c.name)).toEqual(['people', 'cast', 'apart']);
    // The captions check (KI-739) only where the channel's look burns captions over the picture.
    const captioned = stagingChecks(ALL, [], ['SH002'], [], { captions: true });
    expect(captioned.map((c) => [c.name, c.ok, c.detail]).find(([name]) => name === 'captions')).toEqual(['captions', true, 'no object, face or hands of the story under the burned captions (SH002 re-staged before the render)']);
  });
});

/**
 * JUDGE-1 (KI-882), the owner on story 1's seventh render: "check fails after the render for empty scenes etc etc
 * surely we can run a judge pass before and after the render". What the first re-staging round leaves is staged once
 * more before the video, told the last staging broke it; a round never keeps a staging that breaks more of the rules
 * than the one it replaces; and a shot the narrator steps in large to present is not empty to a viewer.
 */
describe('JUDGE-1: a second round before the video, never worse, and the people check as a viewer sees it', () => {
  const problems = stagingProblems({
    rules: ALL,
    scenes: [scene('SH002', params({ pops: [pop('?')] })), scene('SH003', params()), scene('SH004', params())],
    shots,
  });

  it('the second round leads a shot the first round re-staged with what its last staging broke; a new failure is sent as the first round sends it', () => {
    const fixes = againFixes(problems, new Set(['SH002', 'SH003']));
    expect([...fixes.keys()]).toEqual(['SH002', 'SH003', 'SH004']);
    expect(fixes.get('SH002')!.map((x) => x.split(':')[0])).toEqual(['STILL BROKEN', 'PEOPLE', 'NO-POPS']);
    expect(fixes.get('SH003')![0]).toBe(STILL_BROKEN_NOTE);
    expect(fixes.get('SH004')).toEqual(stagingFixes(problems).get('SH004'));
    expect(STILL_BROKEN_NOTE).toMatch(/stage it another way/);
  });

  it('a re-staging that breaks more of the rules than the staging it replaces is found; one that mends one, or breaks as many, is not', () => {
    const before = rulesBroken(problems);
    expect([...before]).toEqual([
      ['SH002', 2],
      ['SH003', 1],
      ['SH004', 1],
    ]);
    // SH002 mended both; SH003 still has nobody; SH004 now has nobody and a floating "!".
    const after = stagingProblems({ rules: ALL, scenes: [scene('SH002', params({ actors: [actor('a', 0)] })), scene('SH003', params()), scene('SH004', params({ pops: [pop('!')] }))], shots });
    expect([...brokenMore(before, after)]).toEqual(['SH004']);
    // A shot with no problem before that breaks one after is worse too.
    expect([...brokenMore(new Map(), after)].sort()).toEqual(['SH003', 'SH004']);
  });

  it('a shot with nobody of the story in it that the narrator presents passes the people check, and the check says he presents it', () => {
    const people = problems.filter((p) => p.check === 'people');
    const all = stagingChecks(ALL, people, ['SH003'], [], { presented: new Set(['SH002', 'SH003', 'SH004']) });
    expect(all[0]).toEqual({ name: 'people', ok: true, detail: 'every staged shot shows people for most of it, or the narrator presents it (SH003 re-staged before the render); SH002, SH003, SH004 show no one of the story for most of it, and the narrator steps in large to present them' });
    // One he does not present still fails, by name; the one he does is named apart.
    const one = stagingChecks(ALL, people, [], [], { presented: new Set(['SH003']) });
    expect(one[0]!.ok).toBe(false);
    expect(one[0]!.detail).toBe('2 shot(s) still break it after the re-staging: SH002 (nobody is on screen of its 4.0 s); SH004 (nobody is on screen of its 4.0 s); SH003 shows no one of the story for most of it, and the narrator steps in large to present it');
    // Only the people check: a floating word in a shot he presents still fails its own check.
    expect(stagingChecks(ALL, problems, [], [], { presented: new Set(['SH002']) })[1]).toMatchObject({ name: 'no-pops', ok: false });
    // Without the narrator's list, the check is what it was.
    expect(stagingChecks(ALL, people, [])[0]!.ok).toBe(false);
  });
});

describe("the fixture's own plan obeys the people rule (SW-031)", () => {
  it('directed or not, built as a render builds it, no shot fails a check', () => {
    const f = SAY_WHAT_FIXTURE;
    const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, people: true });
    for (const directions of [[f.direction!], []]) {
      const planned = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat, cast: empty, plan }, directions);
      const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((p) => (p ? spritesOf(stage(p)) : []))));
      const built = buildScenes({ planned: planned.scenes, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: sayWhat.pacing.maxStaticHoldMs, motion: 'cartoon' });
      expect(stagingProblems({ rules: ALL, scenes: built.final, shots: f.shots, caught: built.caught }), String(directions.length)).toEqual([]);
      for (const s of built.final) expect(stage(s.params).actors.length, s.id).toBeGreaterThan(0);
    }
  });

  it('the first sample, staged as it was, fails every rule the owner named', () => {
    const f = SAY_WHAT_FIRST_SAMPLE_FIXTURE;
    const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period });
    const planned = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: before, cast: empty, plan }, [f.direction!]);
    const answered = new Map(f.direction!.scenes.map((s) => [s.shotKey, s]));
    const problems = stagingProblems({ rules: ALL, scenes: planned.scenes, shots: f.shots, answered });
    expect(problems.filter((p) => p.check === 'people').map((p) => p.shotKey)).toEqual(['SH002', 'SH003']);
    expect(problems.filter((p) => p.check === 'no-pops').map((p) => p.shotKey)).toEqual(['SH002', 'SH003']);
  });
});

describe('KI-982 (LOOK-2): what a later round is told and shown of a new story', () => {
  it('a shot keeps the notes it was staged by before, after the reasons it comes back for', () => {
    const fixes = new Map([
      ['SH001', ['PEOPLE: nobody']],
      ['SH002', ['CAST: no such person']],
      ['SH003', ['PEOPLE: nobody']],
    ]);
    const earlier = new Map([['SH001', ['closer', 'the bell']], ['SH002', []], ['SH009', ['x']]]);
    expect([...withEarlierNotes(fixes, earlier)]).toEqual([
      ['SH001', ['PEOPLE: nobody', 'ALREADY ASKED OF THIS SHOT, still to be kept: closer; the bell']],
      ['SH002', ['CAST: no such person']],
      ['SH003', ['PEOPLE: nobody']],
    ]);
    // A note that is the reason itself is not said twice.
    expect(
      withEarlierNotes(new Map([['SH001', ['closer']]]), earlier).get('SH001')
    ).toEqual(['closer', 'ALREADY ASKED OF THIS SHOT, still to be kept: the bell']);
    // The second round's lead stays first, and the notes are still there.
    const again = withEarlierNotes(
      againFixes([{ check: 'people', shotKey: 'SH001', sceneId: 'SH001', reason: 'nobody' }], new Set(['SH001'])),
      earlier,
    ).get('SH001')!;
    expect(again[0]).toBe(STILL_BROKEN_NOTE);
    expect(again.at(-1)).toContain('closer; the bell');
  });

  it('a shot is shown what it was answered with, but no place the plan no longer has, nor one simply staged', () => {
    const said = (key: string, set: string | null) => ({
      ...SAY_WHAT_FIXTURE.direction!.scenes[0]!,
      shotKey: key,
      set,
    });
    const planned = (
      shotKey: string,
      background: string | null,
      source: 'choreography' | 'fallback' = 'choreography',
    ) => ({ shotKey, source, params: { set: { colour: '#ffffff', background } } });
    const answered = new Map([
      ['SH001', said('SH001', 'street')],
      ['SH002', said('SH002', 'yard-with-van')],
      ['SH003', said('SH003', 'quay')],
      ['SH004', said('SH004', 'street')],
      ['SH005', said('SH005', null)],
    ]);
    const all = {
      shots: ['SH001', 'SH002', 'SH003', 'SH004', 'SH005', 'SH006'],
      answered,
      sets: new Set(['street', 'yard']),
      planned: [
        planned('SH001', 'cast/sets/street.png'),
        planned('SH002', 'cast/sets/yard.png'),
        planned('SH003', 'cast/sets/quay.png'),
        planned('SH004', 'cast/sets/street.png', 'fallback'),
        planned('SH005', null),
      ],
    };
    const now = stagedNow(all);
    expect([...now].map(([k, s]) => [k, s.set])).toEqual([
      ['SH001', 'street'],
      ['SH002', 'yard'],
      ['SH003', null],
      ['SH005', null],
    ]);
    expect(now.get('SH001')).toBe(answered.get('SH001'));
    // Before anything is planned (the director's round): the answers as they are.
    expect([...stagedNow({ shots: all.shots, answered, sets: all.sets })].map(([k, s]) => [k, s.set])).toEqual([
      ['SH001', 'street'],
      ['SH002', null],
      ['SH003', null],
      ['SH004', 'street'],
      ['SH005', null],
    ]);
    // A shot whose place is gone is known, to be told so; one that never had a place, or keeps it, is not one of them.
    expect([...placesGone(answered, now)]).toEqual(['SH003']);
    expect([...placesGone(answered, answered)]).toEqual([]);
    expect([...placesGone(new Map(), now)]).toEqual([]);
  });
});

describe('a character the shot needs is made', () => {
  it("even when no scene shows its base drawing (its first pose stands from the scene's first frame)", () => {
    const paths = ['cast/sets/set-a-market-corner-of-a-later.png', 'cast/characters/the-listeners-at-the-market-3/listening.png', 'cast/characters/the-listeners-at-the-market-3/doubtful.png', 'cast/characters/the-pamphlet-seller/base.png', 'cast/props/red-shoes.png'];
    expect([...withPoseBases(paths)].sort()).toEqual([...paths, 'cast/characters/the-listeners-at-the-market-3/base.png'].sort());
    expect(withPoseBases(['cast/characters/the-pamphlet-seller/base.png'])).toEqual(new Set(['cast/characters/the-pamphlet-seller/base.png']));
  });
});
