import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, type ShotSpec, type VisualTreatment } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { beforeTheScenes } from '../../../../test/fixtures/say-what-profile.ts';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import type { EffectiveGuide } from '../channel/service.ts';
import { nominalLines, sampleRenderInputs } from '../sample/inputs.ts';
import { stagesCharts, stagesMaps, stagingRules, visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { CHART_SET_RULE, artDirectionPrompt, artDirectionSystemPrompt, checkCastPlan, derivedCastPlan, type ArtDirectionOutput } from './direction.ts';
import { extraNeeds } from './estimate.ts';
import { briefOf } from './job.ts';
import { NARRATOR_LOOK_BLEED, NARRATOR_LOOK_LINE, NARRATOR_MARK_SUFFIX, NARRATOR_OWN_MARK, STAGED_CHART_TRANSLATION, STAGED_MAP_TRANSLATION, lookSystemPrompt, narratorLookLine } from './look.ts';
import { spritesOf } from './motion.ts';
import { showMapsPlain } from './never-blank.ts';
import { CAST_KEYS_SHOWN, EXTRA_PEOPLE_MAX, EXTRA_PEOPLE_MIN, STAGED_CHARTS_SUFFIX, addsPeople, castKeysFor, chartItemsOf, chartMarkOf, checkNewCast, choreographed, extraPeopleOf, isChartSet, isChartTreatment, planScenes, routeOf, routeOfShot, stagedChart, type UnknownActor } from './plan.ts';
import { CHART_STAGING_RULE, KNOWN_CAST_RULE, MAP_STAGING_RULE, choreographyPrompt, choreographySystemPrompt, planBrief, shotBrief } from './prompts.ts';
import type { ActorOutput, ChoreographyOutput } from './schemas.ts';
import { castHelpOf, castReason, stagingChecks, stagingFixes, stagingProblems, unknownCastOf, withCastFixes, type CheckedScene } from './staging.ts';
import { spritePath, type CastIndex, type CastPlan, type CastPlanCharacter, type ShotInput } from './types.ts';

/**
 * Story 1's third render (PILOT-FIX-6). Its 45-second courtroom (SH090 to SH097) was staged with judges, a clerk and
 * a prosecutor under keys nobody had ("court-judge", "court-clerk", "court-prosecutor"): code dropped seventeen actors
 * from eight shots with a note each, the look judge saw "the court clerk is missing", and nothing told the
 * choreographer which keys it could have used (KI-649). The render had used both of its two extra people before the
 * courtroom.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const before = beforeTheScenes(sayWhat);
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const fx = SAY_WHAT_FIXTURE;
const empty: CastIndex = { characters: [], props: [], sets: [] };
const stage = (params: unknown) => RenderStageParams.parse(params);
const RULES = stagingRules(sayWhat.profile)!;
const fixturePlan = derivedCastPlan({ shots: fx.shots, subjects: fx.subjects, cast: empty, period: fx.period, people: true });

/** A generic person for no subject, as the choreographer asks for one in newCast.characters. */
const person = (key: string, o: Partial<ChoreographyOutput['newCast']['characters'][number]> = {}): ChoreographyOutput['newCast']['characters'][number] => ({
  key,
  name: `A ${key}`,
  subjectKey: null,
  basis: 'GENERIC',
  description: 'a person of the place',
  costume: 'a plain grey coat',
  features: 'a round face',
  role: 'looks on',
  genericFigure: null,
  ...o,
});
/** The same person as the render keeps it once added (a plan character for no subject). */
const added = (key: string): CastPlanCharacter => ({ key, name: `A ${key}`, subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a person of the place', costume: 'a plain grey coat', features: 'a round face', role: 'looks on', genericFigure: null, group: null });
const answer = (characters: ChoreographyOutput['newCast']['characters'], scenes: ChoreographyOutput['scenes'] = []): ChoreographyOutput => ({ scenes, newCast: { characters, poses: [], props: [], sets: [] } });

/** The fixture's answer with people the shrine shot gives keys nobody has, as story 1's courtroom did. */
const withStrangers = (shotKey: string, strangers: readonly (readonly [id: string, character: string])[]): ChoreographyOutput => ({
  ...fx.direction!,
  scenes: fx.direction!.scenes.map((s) => {
    if (s.shotKey !== shotKey) return s;
    const like = s.actors[0]!;
    return { ...s, actors: [...s.actors, ...strangers.map(([id, character], i): ActorOutput => ({ ...like, id, character, subjectKey: null, x: 0.2 + 0.1 * i }))] };
  }),
});
const COURT_STRANGERS = [
  ['clerk', 'court-clerk'],
  ['judge1', 'court-judge'],
  ['judge2', 'court-judge'],
] as const;

describe('KI-649: an actor whose character nobody has is a staging problem of its shot (the cast check)', () => {
  it('the answer keeps the actors it lost, by id and key, on the scene of a channel with staging rules; the note is as it was', () => {
    const planned = planScenes({ shots: fx.shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan: fixturePlan }, [withStrangers('SH003', COURT_STRANGERS)]);
    const shrine = planned.scenes.find((x) => x.shotKey === 'SH003')!;
    expect(shrine.source).toBe('choreography');
    expect(shrine.unknownCast).toEqual([
      { actor: 'clerk', character: 'court-clerk' },
      { actor: 'judge1', character: 'court-judge' },
      { actor: 'judge2', character: 'court-judge' },
    ]);
    expect(shrine.notes).toContain('actor "judge1": no character "court-judge" in the library or the checked requests; dropped');
    for (const x of planned.scenes.filter((y) => y.shotKey !== 'SH003')) expect(x, x.id).not.toHaveProperty('unknownCast');
    expect(unknownCastOf(planned.scenes)).toEqual(new Map([[shrine.id, shrine.unknownCast]]));
    // A channel without staging rules (History & Economics, Say What? before guide v6): its planned scenes are as they were.
    for (const guide of [before, history]) {
      const old = planScenes({ shots: fx.shots, subjects: fx.subjects, words: fx.words, guide, cast: empty, plan: fixturePlan }, [withStrangers('SH003', COURT_STRANGERS)]);
      for (const x of old.scenes) expect(x, x.id).not.toHaveProperty('unknownCast');
    }
  });

  it('built as a render builds it, the shot fails the cast check with the keys, the cast it may use and the extra people left; no other shot does', () => {
    const planned = planScenes({ shots: fx.shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan: fixturePlan }, [withStrangers('SH003', COURT_STRANGERS)]);
    const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((p) => (p ? spritesOf(stage(p)) : []))));
    const built = buildScenes({ planned: planned.scenes, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: sayWhat.pacing.maxStaticHoldMs, motion: 'cartoon' });
    const cast = castHelpOf({ shots: fx.shots, plan: fixturePlan, extras: { limit: extraPeopleOf(fx.shots.filter(choreographed).length), added: [] }, missing: [], guide: sayWhat });
    const problems = stagingProblems({ rules: RULES, scenes: built.final, shots: fx.shots, caught: built.caught, unknown: unknownCastOf(planned.scenes), cast });
    expect(problems.map((p) => [p.check, p.shotKey])).toEqual([['cast', 'SH003']]);
    expect(problems[0]!.dropped).toHaveLength(3);
    expect(problems[0]!.reason).toBe(
      '3 actor(s) dropped ("clerk", "judge1", "judge2"): no character "court-clerk", "court-judge" in the cast: ' +
        `give each of them a key of the cast this shot may use (${castKeysFor(fx.shots[2], fixturePlan, [], new Set(), visualPolicy(sayWhat.profile)).join(', ')}), ` +
        "or ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; 2 of the render's 2 extra people left)",
    );
    // The shot's own people come first: the priest and the dancers it is about, never the seamstress or the physician.
    expect(castKeysFor(fx.shots[2], fixturePlan, [], new Set(), visualPolicy(sayWhat.profile)).sort()).toEqual(['the-dancers-of-strasbourg-1', 'the-dancers-of-strasbourg-2', 'the-dancers-of-strasbourg-3', 'the-shrine-priest']);
    // Without the dropped actors (a scene whose answer used the cast's keys) nothing fails.
    expect(stagingProblems({ rules: RULES, scenes: built.final, shots: fx.shots, caught: built.caught, unknown: new Map(), cast })).toEqual([]);
  });
});

describe("story 1's third render: the courtroom's judges, clerk and prosecutor (the regression)", () => {
  /** The render's cast plan, as far as the courtroom goes: the robbers in the dock, the court's people, the reader who "plays the court clerk". */
  const COURT = 'CS-COURT';
  const plan: CastPlan = {
    source: 'ai',
    period: 'Stockholm, 2009',
    characters: [
      { ...added('a-masked-man-in-a-balaclava'), subjectKey: 'CS01', reuse: true },
      { ...added('the-robbers-1'), subjectKey: 'CS08', reuse: true },
      { ...added('the-stockholm-district-court-1'), subjectKey: COURT },
      { ...added('the-stockholm-district-court-2'), subjectKey: COURT },
      { ...added('the-stockholm-district-court-3'), subjectKey: COURT },
      { ...added('newspaper-reader'), reuse: true },
    ],
    props: [],
    sets: [],
    notes: ['The source reader plays every reader, the SR radio listener, the cashier, the court clerk and the walker passing the abandoned helicopter.'],
  };
  /** The four people the render had added before its courtroom (each a generic person for no subject). */
  const extras = ['depot-staff-figure', 'hangar-staff', 'magazine-reader', 'second-source-reader'].map(added);
  /** The court person whose picture failed the asset QA (it could not be drawn). */
  const missing = [{ kind: 'character', key: 'the-stockholm-district-court-3' }];
  /** The eight courtroom shots and the actors each answer lost, as the render's scene notes have them. */
  const LOST: [string, [string, string][]][] = [
    ['SH090', [['clerk', 'court-clerk'], ['judge1', 'court-judge'], ['judge2', 'court-judge']]],
    ['SH091', [['clerk', 'court-clerk'], ['judge1', 'court-judge'], ['judge2', 'court-judge']]],
    ['SH092', [['clerk', 'court-clerk'], ['judge1', 'court-judge'], ['judge2', 'court-judge']]],
    ['SH093', [['judge', 'court-judge']]],
    ['SH094', [['judge', 'court-judge']]],
    ['SH095', [['prosecutor', 'court-prosecutor'], ['judge', 'court-judge']]],
    ['SH096', [['judgeA', 'court-judge'], ['judgeB', 'court-judge'], ['judgeC', 'court-judge']]],
    ['SH097', [['justice', 'court-judge']]],
  ];
  const like = fx.shots[2]!;
  const shots: ShotInput[] = LOST.map(([key], i) => ({ ...like, key, startMs: i * 4000, endMs: (i + 1) * 4000, subjects: [{ subjectKey: 'CS08', detail: like.subjects[0]!.detail }, { subjectKey: COURT, detail: like.subjects[1]!.detail }] }));
  const robber = { id: 'robber', poses: [{ atMs: 0, sprite: 'cast/characters/the-robbers-1/base.png' }], x: 0.6, y: 0.95, height: 0.58, enter: { atMs: 0, from: 'left' as const }, hops: [], talk: [], zIndex: 10 };
  const scenes: CheckedScene[] = shots.map((s) => ({
    id: s.key,
    shotKey: s.key,
    startMs: s.startMs,
    endMs: s.endMs,
    template: 'stage',
    params: stage({ set: { colour: '#dddddd', background: 'cast/sets/set-simple-cartoon-courtroom-a-raised-bench.png' }, actors: [robber], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] }),
  }));
  const unknown = new Map(LOST.map(([key, lost]) => [key, lost.map(([actor, character]): UnknownActor => ({ actor, character }))]));
  // 107 shots, all choreographed in the fourth render (its maps are staged too): five extra people, four of them used.
  const cast = castHelpOf({ shots, plan, extras: { limit: extraPeopleOf(107), added: extras }, missing, guide: sayWhat });
  const problems = stagingProblems({ rules: RULES, scenes, shots, unknown, cast });

  it('every courtroom shot is a cast problem; SH090 is told the keys, the cast it may use and the one extra person left', () => {
    expect(problems.map((p) => [p.check, p.shotKey, p.dropped?.length])).toEqual(LOST.map(([key, lost]) => ['cast', key, lost.length]));
    expect(problems[0]!.reason).toBe(
      '3 actor(s) dropped ("clerk", "judge1", "judge2"): no character "court-clerk", "court-judge" in the cast: ' +
        'give each of them a key of the cast this shot may use (the-robbers-1, the-stockholm-district-court-1, the-stockholm-district-court-2, newspaper-reader, depot-staff-figure, hangar-staff), ' +
        "or ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; 1 of the render's 5 extra people left)",
    );
    // Sent back by the Judge to a later render, the whole reason is kept (its fixes keep 500 characters).
    expect(`CAST: ${problems[0]!.reason}`.length).toBeLessThanOrEqual(500);
    // The prosecutor's shot names its own key; the court person who could not be drawn is never offered.
    expect(problems[5]!.reason).toMatch(/^2 actor\(s\) dropped \("prosecutor", "judge"\): no character "court-prosecutor", "court-judge" in the cast: /);
    for (const p of problems) expect(p.reason).not.toContain('the-stockholm-district-court-3');
    // The Judge's card names what is wrong (before the last ": "), the re-staging gets the whole reason.
    expect(problems[0]!.reason.slice(0, problems[0]!.reason.lastIndexOf(': '))).toBe('3 actor(s) dropped ("clerk", "judge1", "judge2"): no character "court-clerk", "court-judge" in the cast');
    expect(stagingFixes(problems).get('SH090')).toEqual([`CAST: ${problems[0]!.reason}`]);
  });

  it("the render's checks count the actors: seventeen dropped in eight shots, before or after the re-staging", () => {
    const checks = stagingChecks(RULES, problems, LOST.map(([key]) => key));
    const castCheck = checks.find((c) => c.name === 'cast')!;
    expect(castCheck.ok).toBe(false);
    expect(castCheck.detail).toBe(
      '17 actor(s) dropped as unknown cast; 8 shot(s) still break it after the re-staging: SH090 (3 actor(s) dropped ("clerk", "judge1", "judge2")); SH091 (3 actor(s) dropped ("clerk", "judge1", "judge2")); SH092 (3 actor(s) dropped ("clerk", "judge1", "judge2")); SH093 (1 actor(s) dropped ("judge")); SH094 (1 actor(s) dropped ("judge")); SH095 (2 actor(s) dropped ("prosecutor", "judge")); SH096 (3 actor(s) dropped ("judgeA", "judgeB", "judgeC")); SH097 (1 actor(s) dropped ("justice"))',
    );
    // Re-staged with the cast's keys before the render: the check passes and says what the first staging dropped.
    const fixed = stagingChecks(RULES, [], LOST.map(([key]) => key), problems).find((c) => c.name === 'cast')!;
    expect(fixed).toEqual({ name: 'cast', ok: true, detail: 'every actor is a character of the cast (the first staging dropped 17 actor(s) as unknown cast in SH090, SH091, SH092, SH093, SH094, SH095, SH096, SH097; staged again with the cast\'s keys)' });
  });

  it("the look round's re-staging of a courtroom shot carries the cast check's reason with the judge's issues", () => {
    const failing = [
      { id: 'SH090', shotKey: 'SH090', score: 3, issues: ['The court clerk is missing: draw him waddling in from the right carrying a tall stack of face-down cards.'] },
      { id: 'SH079', shotKey: 'SH079', score: 3, issues: ['the reader stands too far to the right'] },
    ];
    const restaged = withCastFixes(failing, problems);
    expect(restaged[0]!.issues).toEqual([failing[0]!.issues[0], `CAST: ${problems[0]!.reason}`]);
    expect(restaged[1]).toEqual(failing[1]);
    expect(withCastFixes(failing, problems.filter((p) => p.shotKey !== 'SH090'))).toEqual(failing);
  });
});

describe('the reason offers what the render can still give', () => {
  const lost: UnknownActor[] = [{ actor: 'judge', character: 'court-judge' }];

  it('the cast keys and an extra person while one is left; the keys alone once none is; an extra person where the shot has no key; else the cast it has', () => {
    const start = '1 actor(s) dropped ("judge"): no character "court-judge" in the cast: ';
    expect(castReason(lost, ['the-judge'], { limit: 5, left: 2 })).toBe(`${start}give each of them a key of the cast this shot may use (the-judge), or ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; 2 of the render's 5 extra people left)`);
    expect(castReason(lost, ['the-judge'], { limit: 5, left: 0 })).toBe(`${start}give each of them a key of the cast this shot may use (the-judge) (none of the render's 5 extra people is left to ask for)`);
    expect(castReason(lost, [], { limit: 2, left: 1 })).toBe(`${start}ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; 1 of the render's 2 extra people left)`);
    // A channel where nobody may be added (a guide in every scene): the cast's keys, or the cast the shot has.
    expect(castReason(lost, ['the-judge'], null)).toBe(`${start}give each of them a key of the cast this shot may use (the-judge)`);
    expect(castReason(lost, [], null)).toBe(`${start}stage the shot with the cast it has`);
    // What an actor's character may be is the system prompt's (KNOWN_CAST_RULE), not repeated in every reason.
    expect(castReason(lost, ['the-judge'], null)).not.toContain('newCast character');
  });

  it("the keys a shot may use: its own subjects' people, then the people for no subject and the render's extra people; never the presenter or one that could not be drawn; at most six", () => {
    const v = visualPolicy(sayWhat.profile);
    const plan: CastPlan = { ...fixturePlan, characters: [...fixturePlan.characters, added('town-crier')] };
    const shrine = fx.shots[2]!;
    const keys = castKeysFor(shrine, plan, [added('onlooker')], new Set(['the-shrine-priest']), v);
    expect(keys.slice(0, 3).sort()).toEqual(['the-dancers-of-strasbourg-1', 'the-dancers-of-strasbourg-2', 'the-dancers-of-strasbourg-3']);
    expect(keys.slice(3)).toEqual(['town-crier', 'onlooker']);
    expect(keys).not.toContain('the-shrine-priest');
    expect(keys).not.toContain('the-seamstress');
    const crowd = Array.from({ length: 12 }, (_, i) => added(`onlooker-${i + 1}`));
    expect(castKeysFor(shrine, plan, crowd, new Set(), v)).toHaveLength(CAST_KEYS_SHOWN);
    expect(castKeysFor(undefined, null, [], new Set(), v)).toEqual([]);
  });

  it('where nobody may be added the reason offers nobody: the extra people are offered only where the choreographer may add them', () => {
    expect(addsPeople(sayWhat)).toBe(true);
    expect(addsPeople(before)).toBe(false);
    expect(addsPeople(history)).toBe(false);
    expect(castHelpOf({ shots: fx.shots, plan: fixturePlan, extras: { limit: 4, added: [added('onlooker')] }, missing: [], guide: sayWhat }).extras).toEqual({ limit: 4, left: 3 });
    expect(castHelpOf({ shots: fx.shots, plan: fixturePlan, extras: { limit: 2, added: [added('onlooker'), added('clerk'), added('teller')] }, missing: [], guide: sayWhat }).extras).toEqual({ limit: 2, left: 0 });
    expect(castHelpOf({ shots: fx.shots, plan: fixturePlan, extras: { limit: 2, added: [] }, missing: [], guide: before }).extras).toBeNull();
  });
});

describe("the render's extra people scale with its length and are counted once across its stagings", () => {
  it('one for every 25 choreographed shots, at least two and at most six', () => {
    expect([EXTRA_PEOPLE_MIN, EXTRA_PEOPLE_MAX]).toEqual([2, 6]);
    expect([0, 5, 25, 50, 51, 75, 76, 100, 107, 125, 126, 150, 151, 400].map(extraPeopleOf)).toEqual([2, 2, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6, 6]);
  });

  it("read from the shots when the render does not say: a sample's few shots may add two", () => {
    const notes: string[] = [];
    const req = checkNewCast(answer(['a', 'b', 'c'].map((k) => person(k))).newCast, { subjects: fx.subjects, cast: empty, plan: fixturePlan, guide: sayWhat, shots: fx.shots }, notes);
    expect(req.extras.map((c) => c.key)).toEqual(['a', 'b']);
    expect(notes).toContain(`new character "c" refused: not in the art director's cast plan (only 2 generic person(s) for no subject may be added in this render: subjectKey null, basis GENERIC, one person)`);
  });

  it("a long render's limit is its own: five of six asked for are added", () => {
    const notes: string[] = [];
    const req = checkNewCast(answer(['a', 'b', 'c', 'd', 'e', 'f'].map((k) => person(k))).newCast, { subjects: fx.subjects, cast: empty, plan: fixturePlan, guide: sayWhat, extras: { limit: extraPeopleOf(107), added: [] } }, notes);
    expect(req.extras.map((c) => c.key)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(notes.filter((n) => n.includes('added to the plan'))).toHaveLength(5);
    expect(notes).toContain(`new character "f" refused: not in the art director's cast plan (only 5 generic person(s) for no subject may be added in this render: subjectKey null, basis GENERIC, one person)`);
  });

  it("two sections' calls asking for the same person add it once; a third person past the limit is refused", () => {
    const ctx = { shots: fx.shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan: fixturePlan, extras: { limit: 2, added: [] } };
    const planned = planScenes(ctx, [answer([person('onlooker')]), answer([person('onlooker'), person('clerk')]), answer([person('teller')])]);
    expect(planned.extras?.map((c) => c.key)).toEqual(['onlooker', 'clerk']);
    expect(planned.notes.filter((n) => n.includes('added to the plan'))).toEqual([
      'new character "onlooker" added to the plan: a person the shot needs (people in every shot)',
      'new character "clerk" added to the plan: a person the shot needs (people in every shot)',
    ]);
    expect(planned.notes.some((n) => n.startsWith('new character "teller" refused'))).toBe(true);
  });

  it('a re-staging knows the people added before it by key and never counts them again; whoever it adds is counted against what is left', () => {
    const ctx = { shots: fx.shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan: fixturePlan };
    const first = planScenes({ ...ctx, extras: { limit: 3, added: [] } }, [answer([person('onlooker'), person('clerk')])]);
    expect(first.extras?.map((c) => c.key)).toEqual(['onlooker', 'clerk']);
    // The re-staging asks for the clerk again (it was told to use the key) and for a teller and a judge: one is left.
    const again = planScenes({ ...ctx, extras: { limit: 3, added: first.extras! } }, [answer([person('clerk'), person('teller'), person('judge')])]);
    expect(again.extras?.map((c) => c.key)).toEqual(['onlooker', 'clerk', 'teller']);
    expect(again.notes.filter((n) => n.includes('added to the plan'))).toEqual(['new character "teller" added to the plan: a person the shot needs (people in every shot)']);
    expect(again.notes.some((n) => n.startsWith('new character "clerk"'))).toBe(false);
    expect(again.notes).toContain(`new character "judge" refused: not in the art director's cast plan (only 3 generic person(s) for no subject may be added in this render: subjectKey null, basis GENERIC, one person)`);
    // A scene of the re-staging may stage a person added before it: the key is known, its picture asked for as any other.
    const req = checkNewCast(answer([]).newCast, { ...ctx, extras: { limit: 3, added: first.extras! } }, []);
    expect([...req.characters.keys()]).toEqual(expect.arrayContaining(['onlooker', 'clerk']));
  });

  it('a re-plan of the same answers (a map shown plain) keeps the people they added', () => {
    const ctx = { shots: fx.shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan: fixturePlan, extras: { limit: 2, added: [] } };
    const outputs = [answer([person('onlooker')])];
    expect(showMapsPlain(ctx, outputs, []).planned.extras?.map((c) => c.key)).toEqual(['onlooker']);
  });

  it('History & Economics and the guides before v6: nobody is added and the plan says nothing of extra people', () => {
    for (const guide of [before, history]) {
      const planned = planScenes({ shots: fx.shots, subjects: fx.subjects, words: fx.words, guide, cast: empty, plan: fixturePlan }, [answer([person('onlooker')])]);
      expect(planned).not.toHaveProperty('extras');
      expect(planned.notes).toContain(`new character "onlooker" refused: not in the art director's cast plan (the choreographer stages the planned cast only)`);
    }
  });
});

describe('the choreographer is told what an actor may be, and a re-staging the people the render added', () => {
  it("Say What?'s system prompt says it plainly; History & Economics' and the guides before v6 are as they were", () => {
    expect(KNOWN_CAST_RULE).toContain("AN ACTOR'S CHARACTER IS A KEY FROM THE CAST LIST, or a newCast character asked for in the same answer");
    expect(KNOWN_CAST_RULE).toContain('Any other key is dropped by code and the shot loses that person');
    expect(choreographySystemPrompt(sayWhat)).toContain(KNOWN_CAST_RULE);
    expect(choreographySystemPrompt(before)).not.toContain(KNOWN_CAST_RULE);
    expect(choreographySystemPrompt(history)).not.toContain(KNOWN_CAST_RULE);
  });

  it('a re-staging lists the people added before it, by key, and how many more it may add; a first staging is asked as it was', () => {
    const extras = { added: [added('onlooker')], left: 3, limit: 4 };
    const brief = planBrief(fixturePlan, empty, extras);
    // The plan's own lines are as they were, the person added after its characters, the count last.
    expect(brief.split('\n').filter((l) => !l.startsWith('- character onlooker ') && !l.startsWith('EXTRA PEOPLE: ')).join('\n')).toBe(planBrief(fixturePlan, empty));
    expect(brief).toContain('- character onlooker — A onlooker [GENERIC]: a plain grey coat; a round face; poses: neutral (added in this video for a shot that needed a person: use this key, never ask for it again; ask for other poses in newCast.poses)');
    expect(brief.split('\n').at(-1)).toBe("EXTRA PEOPLE: 3 of this video's 4 left. A shot that needs a person the cast lacks may ask newCast.characters for one (subjectKey null, basis GENERIC, one person), under the key its actor uses; one person several shots need is asked for once, under one key.");
    expect(planBrief(fixturePlan, empty, { added: [added('onlooker'), added('clerk')], left: 0, limit: 2 }).split('\n').at(-1)).toBe("EXTRA PEOPLE: 0 of this video's 2 left. None is left: stage every shot with the cast above.");
    // Without extras (a first staging, or a channel that adds nobody) the brief is what it was.
    expect(planBrief(fixturePlan, empty, null)).toBe(planBrief(fixturePlan, empty));
    const prompt = (e?: typeof extras) => choreographyPrompt({ title: 'T', section: 'restage', shots: fx.shots.slice(2, 3), words: fx.words, subjects: fx.subjects, cast: empty, guide: sayWhat, plan: fixturePlan, ...(e ? { extras: e } : {}) });
    expect(prompt(extras)).toContain('EXTRA PEOPLE: 3 of');
    expect(prompt()).not.toContain('EXTRA PEOPLE');
  });
});

describe('the estimate counts the extra people the render may add', () => {
  const many = (n: number): ShotInput[] => Array.from({ length: n }, (_, i) => ({ ...fx.shots[2]!, key: `SH${String(i + 1).padStart(3, '0')}`, opener: false }));

  it('each a generic person and a pose (with their asset QA), up to six on a long story; none where nobody may be added', () => {
    const sample = extraNeeds({ shots: fx.shots, guide: { content: sayWhat } });
    expect(sample.map((n) => `${n.kind}:${n.key}`)).toEqual(['character:extra-person-1', 'pose:extra-person-1/talk', 'character:extra-person-2', 'pose:extra-person-2/talk']);
    expect(extraNeeds({ shots: many(107), guide: { content: sayWhat } }).filter((n) => n.kind === 'character')).toHaveLength(5);
    expect(extraNeeds({ shots: many(400), guide: { content: sayWhat } }).filter((n) => n.kind === 'character')).toHaveLength(6);
    expect(extraNeeds({ shots: fx.shots, guide: { content: before } })).toEqual([]);
    expect(extraNeeds({ shots: fx.shots, guide: { content: history } })).toEqual([]);
  });
});

describe("the narrator's own red question mark is his art, never floating words (the third render scored SH079 3 and SH081 4 for it)", () => {
  const { narrator: _narrator, ...plain } = sayWhat.profile.visual;
  const unnarrated = { ...sayWhat, profile: { ...sayWhat.profile, visual: plain } };

  it("Say What?'s look judge is told so in his line, before the floating-words rule; his art and design are as they were", () => {
    expect(NARRATOR_OWN_MARK).toContain('His red question mark (beside his antenna in his reading pose, and on his hoodie) is his own, part of his approved art');
    expect(NARRATOR_OWN_MARK).toContain("never floating words (never a 'WORDS:' issue)");
    expect(NARRATOR_OWN_MARK).toContain('never a reason to mark a scene down');
    expect(NARRATOR_OWN_MARK).toContain('never ask to remove or move it');
    const look = lookSystemPrompt(sayWhat, true);
    const line = narratorLookLine(sayWhat.profile.visual.narrator!);
    expect(line.endsWith(` ${NARRATOR_OWN_MARK}`)).toBe(true);
    expect(look).toContain(`- ${line} ${NARRATOR_LOOK_BLEED}\n`);
    expect(look.indexOf(NARRATOR_OWN_MARK)).toBeLessThan(look.indexOf('- FLOATING WORDS are a defect on this channel'));
    // A narrator without a scale or a bleed (a guide before v6) is told the same in his fixed line.
    expect(NARRATOR_LOOK_LINE.endsWith(` ${NARRATOR_OWN_MARK}`)).toBe(true);
    expect(narratorLookLine({ height: 0.42 })).toBe(NARRATOR_LOOK_LINE);
  });

  it("a guide without a narrator, and History & Economics' judge, are asked what they always were; a render with him records its own version", () => {
    expect(lookSystemPrompt(unnarrated, true)).not.toContain('question mark');
    expect(lookSystemPrompt(history, true)).not.toContain('question mark');
    expect(lookSystemPrompt(sayWhat, true).replace(` ${NARRATOR_OWN_MARK}`, '')).not.toContain('question mark');
    expect(NARRATOR_MARK_SUFFIX).toBe('narrator-mark-1');
  });
});

/**
 * KI-646: the chart and timeline templates draw a heading, labels, figures, dates and a source note, with nobody in the
 * shot. On Say What?, which draws no words on the picture and shows people in every shot, a chart, an infographic, a
 * diagram or a timeline shot is staged like any other: in a place of the story, its people acting out what it shows.
 */
describe('KI-646: a chart, a diagram or a timeline on a channel that draws no words is a scene with its people', () => {
  const sw = visualPolicy(sayWhat.profile);
  const CHART = {
    chartType: 'BAR_CHART',
    title: 'Dancers in the square',
    items: [
      { label: 'Mid-July', figure: '34 dancers', date: null, place: null, claimKey: 'C1' },
      { label: 'End of August', figure: '400 dancers', date: null, place: null, claimKey: 'C2' },
    ],
  } as unknown as ShotSpec['dataSpec'];
  const TIMELINE = {
    chartType: 'TIMELINE',
    title: 'The summer of the dancing',
    items: [
      { label: 'The seamstress starts to dance', figure: null, date: '14 July 1518', place: null, claimKey: 'C1' },
      { label: 'The dancers are taken to the shrine', figure: null, date: 'September 1518', place: null, claimKey: 'C2' },
    ],
  } as unknown as ShotSpec['dataSpec'];
  const as = (s: ShotInput, treatment: VisualTreatment, dataSpec: ShotSpec['dataSpec'], charts?: boolean): ShotInput => ({ ...s, treatment, spec: { ...s.spec, dataSpec }, ...(charts === undefined ? {} : { charts }) });
  // As loadRenderInputs flags Say What?'s shots (stagesCharts); History & Economics' are never flagged.
  const shots = fx.shots.map((s, i) => (i === 1 ? as(s, 'DATA_VISUALIZATION', CHART, false) : i === 4 ? as(s, 'TIMELINE', TIMELINE, false) : s));
  const chartShot = shots[1]!;
  const timelineShot = shots[4]!;
  const h = HISTORY_ECONOMICS_FIXTURE;
  const hShots = h.shots.map((s, i) => (i === 1 ? as(s, 'DATA_VISUALIZATION', CHART) : i === 2 ? as(s, 'TIMELINE', TIMELINE) : s));
  const ad = (sets: ArtDirectionOutput['sets'], over: readonly ShotInput[] = shots): CastPlan => checkCastPlan({ period: 'Strasbourg, 1518', characters: [], props: [], sets, unseen: [], notes: [] }, { shots: over, subjects: fx.subjects, cast: empty, visual: sw, people: true });

  it('Say What? stages its charts, infographics, diagrams and timelines; History & Economics and Say What? before its scenes keep their templates', () => {
    expect(stagesCharts(sayWhat)).toBe(true);
    expect(stagesCharts(history)).toBe(false);
    expect(stagesCharts(before)).toBe(false);
    // The same channels as its maps (PILOT-FIX-5a).
    for (const guide of [sayWhat, history, before]) expect(stagesCharts(guide)).toBe(stagesMaps(guide));
    for (const t of ['DATA_VISUALIZATION', 'INFOGRAPHIC', 'DIAGRAM', 'TIMELINE'] as const) {
      expect(isChartTreatment(t), t).toBe(true);
      expect(routeOf(t, false, false, false, false), t).toBe('stage');
      expect(routeOf(t, true, false, false, false), t).toBe('stage');
    }
    // Everywhere else each is the template it was; every other treatment is routed as it was.
    for (const t of ['DATA_VISUALIZATION', 'INFOGRAPHIC', 'DIAGRAM'] as const) {
      expect(routeOf(t), t).toBe('chart');
      expect(routeOf(t, false, false, false), t).toBe('chart');
    }
    expect(routeOf('TIMELINE')).toBe('timeline');
    expect(routeOf('TIMELINE', false, false, false)).toBe('timeline');
    expect(routeOf('MAP_ANIMATION', false, true, true, false)).toBe('map');
    expect(routeOf('TRANSITION', false, true, true, false)).toBe('motion');
    expect(routeOf('TEXT_ON_SCREEN', true, true, true, false)).toBe('motion');
    expect(routeOf('ARCHIVAL_IMAGE', false, true, true, false)).toBe('document');
    for (const t of ['MAP_ANIMATION', 'TRANSITION', 'DOCUMENT_ANIMATION', 'CINEMATIC_RECONSTRUCTION', null] as const) expect(isChartTreatment(t), String(t)).toBe(false);
    for (const s of [chartShot, timelineShot]) {
      expect(routeOfShot(s), s.key).toBe('stage');
      expect(stagedChart(s), s.key).toBe(true);
      expect(choreographed(s), s.key).toBe(true);
    }
    expect(routeOfShot(hShots[1]!)).toBe('chart');
    expect(routeOfShot(hShots[2]!)).toBe('timeline');
    for (const s of [hShots[1]!, hShots[2]!, ...shots.filter((x) => x !== chartShot && x !== timelineShot)]) expect(stagedChart(s), s.key).toBe(false);
    expect(choreographed(hShots[1]!)).toBe(false);
    expect(chartMarkOf(chartShot)).toBe('CHART');
    expect(chartMarkOf(timelineShot)).toBe('TIMELINE');
    expect(chartMarkOf(as(fx.shots[1]!, 'DIAGRAM', null, false))).toBe('CHART');
  });

  it("a sample's shots are flagged as a render's are: Say What?'s where it has a chart, History & Economics' never", () => {
    const unflagged = { ...fx, shots: fx.shots.map((s, i) => (i === 1 ? as(s, 'INFOGRAPHIC', CHART) : s)) };
    const guide = (content: ChannelStyleGuideContent) => ({ channelId: 'c', content }) as unknown as EffectiveGuide;
    const flagged = sampleRenderInputs({ fixture: unflagged, lines: nominalLines(unflagged), guide: guide(sayWhat), cast: empty });
    expect(flagged.shots.map((s) => s.charts)).toEqual(flagged.shots.map(() => false));
    expect(flagged.shots.filter(stagedChart).map((s) => s.treatment)).toEqual(['INFOGRAPHIC']);
    for (const content of [history, before]) expect(sampleRenderInputs({ fixture: unflagged, lines: nominalLines(unflagged), guide: guide(content), cast: empty }).shots.some((s) => 'charts' in s)).toBe(false);
    // A fixture without a chart has nothing to flag.
    expect(sampleRenderInputs({ fixture: fx, lines: nominalLines(fx), guide: guide(sayWhat), cast: empty }).shots.some((s) => 'charts' in s)).toBe(false);
  });

  it("Say What?'s chart plays in the place of the shots before it, with the story's people and no words; History & Economics' is the template it was", () => {
    const plan = derivedCastPlan({ shots, subjects: fx.subjects, cast: empty, period: fx.period, visual: sw, people: true });
    const square = plan.sets.find((x) => x.shots.includes(shots[0]!.key))!;
    const study = plan.sets.find((x) => x.shots.includes(shots[3]!.key))!;
    expect(plan.sets.find((x) => x.shots.includes(chartShot.key))).toBe(square);
    expect(plan.sets.find((x) => x.shots.includes(timelineShot.key))).toBe(study);
    expect(plan.notes).toContain(`${chartShot.key} is a chart: staged in set "${square.key}", a place of the story`);
    expect(plan.notes).toContain(`${timelineShot.key} is a timeline: staged in set "${study.key}", a place of the story`);
    // No set is painted from a chart's own backdrop.
    expect(plan.sets.map((x) => x.shots)).toEqual([[shots[0]!.key, chartShot.key], [shots[2]!.key], [shots[3]!.key, timelineShot.key]]);
    const planned = planScenes({ shots, subjects: fx.subjects, words: fx.words, guide: sayWhat, cast: empty, plan }, []);
    for (const [shot, set] of [[chartShot, square], [timelineShot, study]] as const) {
      const scene = planned.scenes.find((x) => x.shotKey === shot.key)!;
      expect(scene.template, shot.key).toBe('stage');
      const params = stage(scene.params);
      expect(params.set.background, shot.key).toBe(spritePath.set(set.key));
      expect(params.actors.length, shot.key).toBeGreaterThan(0);
      expect(params.pops, shot.key).toEqual([]);
      expect(params.shapes, shot.key).toEqual([]);
    }
    const hPlan = derivedCastPlan({ shots: hShots, subjects: h.subjects, cast: empty, period: h.period });
    expect(hPlan.sets.some((x) => x.shots.includes(hShots[1]!.key) || x.shots.includes(hShots[2]!.key))).toBe(false);
    expect(hPlan.notes.some((n) => / is a (chart|timeline):/.test(n))).toBe(false);
    const hScenes = planScenes({ shots: hShots, subjects: h.subjects, words: h.words, guide: history, cast: empty, plan: hPlan }, []).scenes;
    expect(hScenes.find((x) => x.shotKey === hShots[1]!.key)).toMatchObject({ template: 'chart', source: 'mapped' });
    expect(hScenes.find((x) => x.shotKey === hShots[2]!.key)).toMatchObject({ template: 'timeline', source: 'mapped' });
  });

  it("the art director's chart in a set that is a chart is moved to the place of the story; one in a place stays; one before any place waits for the next", () => {
    const moved = ad([
      { key: 'set-the-square', name: 'The town square', description: 'a cobbled town square of half-timbered houses', reuse: false, shots: [shots[0]!.key] },
      { key: 'set-bar-chart-of-the-dancers', name: 'Bar chart of the dancers', description: 'a big bar chart of coloured bars on a white wall', reuse: false, shots: [chartShot.key] },
    ]);
    expect(moved.sets.some((x) => x.key === 'set-bar-chart-of-the-dancers')).toBe(false);
    expect(moved.sets.find((x) => x.key === 'set-the-square')!.shots).toEqual([shots[0]!.key, chartShot.key]);
    expect(moved.notes).toContain(`${chartShot.key} is a chart: staged in a place of the story, not in set "set-bar-chart-of-the-dancers" (a set that is a chart is painted with its lettering)`);
    expect(moved.notes).toContain(`${chartShot.key} is a chart: staged in set "set-the-square", a place of the story`);
    // A set that is a chart and serves another shot too keeps that shot; only the chart leaves it.
    const shared = ad([
      { key: 'set-the-square', name: 'The town square', description: 'a cobbled town square of half-timbered houses', reuse: false, shots: [shots[0]!.key] },
      { key: 'set-timeline-wall', name: 'Timeline wall', description: 'a long plain wall in a hall', reuse: false, shots: [chartShot.key, shots[2]!.key] },
    ]);
    expect(shared.sets.find((x) => x.key === 'set-timeline-wall')!.shots).toEqual([shots[2]!.key]);
    expect(shared.sets.find((x) => x.key === 'set-the-square')!.shots).toEqual([shots[0]!.key, chartShot.key]);
    // A chart the art director put in a place of the story stays there, with no note.
    const kept = ad([{ key: 'set-the-market', name: 'The market corner', description: 'a market corner under a striped awning', reuse: false, shots: [chartShot.key] }]);
    expect(kept.sets.find((x) => x.key === 'set-the-market')!.shots).toEqual([chartShot.key]);
    expect(kept.notes.some((n) => n.startsWith(`${chartShot.key} is a chart`))).toBe(false);
    // A timeline that opens the render waits for the first place the story reaches: the market of the next shot.
    const first = fx.shots.map((s, i) => (i === 0 ? as(s, 'TIMELINE', TIMELINE, false) : s));
    const waited = derivedCastPlan({ shots: first, subjects: fx.subjects, cast: empty, period: fx.period, visual: sw, people: true });
    const market = waited.sets.find((x) => x.shots.includes(first[1]!.key))!;
    expect(market.shots).toEqual([first[1]!.key, first[0]!.key]);
    expect(waited.notes).toContain(`${first[0]!.key} is a timeline: staged in set "${market.key}", a place of the story`);
    // A render with no place at all: the chart gets the set of its own environment, as any shot would.
    const only = [as(fx.shots[0]!, 'DIAGRAM', CHART, false)];
    const alone = derivedCastPlan({ shots: only, subjects: fx.subjects, cast: empty, period: fx.period, visual: sw, people: true });
    expect(alone.sets.map((x) => x.shots)).toEqual([[only[0]!.key]]);
  });

  it('a set that is a chart is known by its key or its name; a place is not', () => {
    for (const [key, name] of [
      ['set-bar-chart-of-the-dancers', 'Bar chart of the dancers'],
      ['set-wall', 'Timeline of the summer'],
      ['set-price-graph', 'The rising prices'],
      ['set-backdrop', 'An infographic backdrop'],
      ['set-flow-diagram', 'How the money moved'],
      ['set-data-dashboard', 'The numbers'],
    ] as const)
      expect(isChartSet({ key, name }), name).toBe(true);
    for (const [key, name] of [
      ['set-the-square', 'The town square'],
      ['set-the-bank-vault', 'The bank vault'],
      ['set-the-statistics-office', 'The statistics office'],
      ['set-chartres-cathedral', 'Chartres cathedral'],
    ] as const)
      expect(isChartSet({ key, name }), name).toBe(false);
  });

  it("the art director, the choreographer and the judge are told it is a chart or a timeline acted out; History & Economics' prompts are as they were", () => {
    const sys = artDirectionSystemPrompt(sayWhat, { character: true, set: true });
    expect(sys).toContain(CHART_SET_RULE);
    for (const guide of [history, before]) expect(artDirectionSystemPrompt(guide, { character: true, set: true })).not.toContain('A CHART OR TIMELINE SHOT');
    const brief = artDirectionPrompt({ title: 'T', period: 'P', shots, words: fx.words, subjects: fx.subjects, cast: empty, people: true });
    expect(brief).toContain(' | CHART of Dancers in the square: a scene in a place of the story, its people acting it out');
    expect(brief).toContain(' | TIMELINE of The summer of the dancing: a scene in a place of the story, its people acting it out');
    expect(artDirectionPrompt({ title: 'T', period: 'P', shots: [as(fx.shots[1]!, 'DIAGRAM', null, false)], words: fx.words, subjects: fx.subjects, cast: empty, people: true })).toContain(' | CHART of what the narration says: a scene in a place of the story');
    expect(choreographySystemPrompt(sayWhat)).toContain(`${MAP_STAGING_RULE}\n${CHART_STAGING_RULE}\n`);
    for (const guide of [history, before]) expect(choreographySystemPrompt(guide)).not.toContain('A CHART OR TIMELINE SHOT');
    const subjects = new Map(fx.subjects.map((x) => [x.key, x]));
    const chart = shotBrief(chartShot, fx.words, subjects, true);
    expect(chart).toContain(', DATA_VISUALIZATION (a CHART: a scene in its set, its people acting out what it shows), class ');
    expect(chart).toContain('\n  what it shows (the narration says it, nothing is written): Dancers in the square; Mid-July, 34 dancers; End of August, 400 dancers\n');
    const timeline = shotBrief(timelineShot, fx.words, subjects, true);
    expect(timeline).toContain(', TIMELINE (a TIMELINE: a scene in its set, its people acting out what it shows), class ');
    expect(timeline).toContain('\n  what it shows (the narration says it, nothing is written): The summer of the dancing; 14 July 1518: The seamstress starts to dance; September 1518: The dancers are taken to the shrine\n');
    expect(shotBrief(as(fx.shots[1]!, 'DIAGRAM', null, false), fx.words, subjects, true)).toContain('  what it shows (the narration says it, nothing is written): as the narration says it');
    // The same shot unflagged (a channel that keeps its templates) is briefed as it was.
    for (const s of [as(fx.shots[1]!, 'DATA_VISUALIZATION', CHART), as(fx.shots[4]!, 'TIMELINE', TIMELINE)]) {
      const plain = shotBrief(s, fx.words, subjects, true);
      expect(plain).not.toContain('a scene in its set');
      expect(plain).not.toContain('what it shows');
    }
    const look = lookSystemPrompt(sayWhat, true);
    expect(look).toContain(`${STAGED_MAP_TRANSLATION}${STAGED_CHART_TRANSLATION}`);
    expect(STAGED_CHART_TRANSLATION).toContain('never ask for a chart, a label or a number');
    for (const guide of [history, before]) {
      expect(lookSystemPrompt(guide, true)).not.toContain(STAGED_CHART_TRANSLATION);
      expect(lookSystemPrompt(guide, false)).not.toContain(STAGED_CHART_TRANSLATION);
    }
    expect(briefOf(chartShot)).toContain(' | a chart shot: staged as a scene in a place of the story, its people acting out what it shows, with no chart and no words on it (the narration says the figures and the dates)');
    expect(briefOf(timelineShot)).toContain(' | a timeline shot: staged as a scene in a place of the story');
    expect(briefOf(hShots[1]!)).not.toContain('a chart shot');
    expect(briefOf(hShots[2]!)).not.toContain('a timeline shot');
    // A render that stages them records its own version (job.ts); every other render's version is what it was.
    expect(STAGED_CHARTS_SUFFIX).toBe('charts-1');
  });

  it("what a staged chart shows is its title and up to eight items, a timeline's by date, as the brief says it", () => {
    expect(chartItemsOf(chartShot)).toEqual(['Mid-July, 34 dancers', 'End of August, 400 dancers']);
    expect(chartItemsOf(timelineShot)).toEqual(['14 July 1518: The seamstress starts to dance', 'September 1518: The dancers are taken to the shrine']);
    const many = { ...CHART!, items: Array.from({ length: 12 }, (_, i) => ({ label: `Week ${i + 1}`, figure: `${i * 10} dancers`, date: null, place: null, claimKey: 'C1' })) } as unknown as ShotSpec['dataSpec'];
    expect(chartItemsOf(as(fx.shots[1]!, 'DATA_VISUALIZATION', many, false))).toHaveLength(8);
    // A timeline item without a date is told by its label.
    const undated = { ...TIMELINE!, items: [{ label: 'Then the dancing stops', figure: null, date: null, place: null, claimKey: 'C1' }] } as unknown as ShotSpec['dataSpec'];
    expect(chartItemsOf(as(fx.shots[1]!, 'TIMELINE', undated, false))).toEqual(['Then the dancing stops']);
    expect(chartItemsOf(as(fx.shots[1]!, 'INFOGRAPHIC', null, false))).toEqual([]);
  });
});
