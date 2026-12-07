import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { beforeTheScenes } from '../../../../test/fixtures/say-what-profile.ts';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { stagingRules, visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { extraNeeds } from './estimate.ts';
import { NARRATOR_LOOK_BLEED, NARRATOR_LOOK_LINE, NARRATOR_MARK_SUFFIX, NARRATOR_OWN_MARK, lookSystemPrompt, narratorLookLine } from './look.ts';
import { spritesOf } from './motion.ts';
import { showMapsPlain } from './never-blank.ts';
import { CAST_KEYS_SHOWN, EXTRA_PEOPLE_MAX, EXTRA_PEOPLE_MIN, addsPeople, castKeysFor, checkNewCast, choreographed, extraPeopleOf, planScenes, type UnknownActor } from './plan.ts';
import { KNOWN_CAST_RULE, choreographyPrompt, choreographySystemPrompt, planBrief } from './prompts.ts';
import type { ActorOutput, ChoreographyOutput } from './schemas.ts';
import { castHelpOf, castReason, stagingChecks, stagingFixes, stagingProblems, unknownCastOf, withCastFixes, type CheckedScene } from './staging.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, ShotInput } from './types.ts';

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
