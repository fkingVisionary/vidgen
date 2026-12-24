import { RenderStageParams, type AnimationRenderReport, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it, vi } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { DEFAULT_ANIMATION_RENDER_CONFIG, addShownReasons, answeredLinks, shownFirstLine, shownOf, shownReasons, summaryOf, type AnsweredActors } from './job.ts';
import { SHOWN_RESTAGE_MAX, shownCheck, shownFixes, shownFlags, type ShownFlag, type ShownInput, type ShownReport, type ShownScene, type ShownShot, type ShownSubject } from './shown.ts';
import { STAGING_CHECKS, STILL_BROKEN_NOTE, againFixes, stagingFixes, type StagingProblem } from './staging.ts';
import { ownKey, storyTag } from './story-keys.ts';
import type { CastPlanCharacter, StageWord, StoryKeys } from './types.ts';

/**
 * Said and shown in the render job (SHOWN-1, KI-901): the pieces the job reads the 'shown' check through. Who plays
 * whom from the choreographer's answers, the check made safe to read on every build, its first line, and its fix, which
 * is built and switched off: what it would add to a re-staging round, and that it adds nothing while it is off.
 */

const MS = 8000;
const SET = 'cast/sets/set-depot.png';

const actor = (character: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id: character, poses: [{ atMs: 0, sprite: `cast/characters/${character}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const prop = (name: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id: `p-${name}`, sprite: `cast/props/${name}.png`, height: 0.2, keys: [{ atMs: 0, x, y: 0.8 }], arc: 0, zIndex: 30, ...o });
const stage = (actors: StageActor[], props: StageProp[]) =>
  RenderStageParams.parse({ set: { background: SET, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
/** A built scene of shot `id`, the n-th of the story (each MS long, one after another on the narration clock). */
const built = (id: string, n: number, params: RenderStageParams): ShownScene => ({ id, shotKey: id, template: 'stage', startMs: n * MS, endMs: (n + 1) * MS, params });
const said = (...words: [string, number, number][]): StageWord[] => words.map(([text, startMs, endMs], i) => ({ id: `w${i}`, text, startMs, endMs }));
const shot = (id: string, mustShow: string[], subjects: [string, string][] = []): ShownShot => ({
  key: id,
  spec: { mustShow: mustShow.map((detail) => ({ detail })), objects: [] },
  subjects: subjects.map(([subjectKey, role]) => ({ subjectKey, detail: { role } })),
});
const person = (subjectKey: string, name: string): ShownSubject => ({ key: subjectKey, spec: { kind: 'CHARACTER', name } });
const thing = (name: string) => ({ key: name, name: name.replace(/-/g, ' '), description: '', reuse: false, sizeVsPerson: 0.3 });
const cast = (character: string, subjectKey: string | null): CastPlanCharacter => ({ key: character, name: character.replace(/-/g, ' '), subjectKey, basis: 'GENERIC', reuse: false, description: '', costume: '', features: '', role: '', genericFigure: null, group: null });
const flagOf = (shotKey: string, kind: ShownFlag['kind'], what: string, o: Partial<ShownFlag> = {}): ShownFlag => ({ scene: shotKey, shotKey, kind, what, empty: false, detail: `${shotKey}: ${kind} ${what}`, ...o });
const reportOf = (flags: ShownFlag[]): ShownReport => ({ flags, asked: { things: flags.length, people: 0, wordsOnly: 0 }, uncast: 0, guarded: 0, unplanned: 0 });
const answer = (...actors: [string, string | null][]): AnsweredActors => ({ actors: actors.map(([character, subjectKey]) => ({ character, subjectKey })) });
const plain = (links: Map<string, Map<string, Set<string>>>) => [...links].map(([shotKey, m]) => [shotKey, [...m].map(([character, played]) => [character, [...played]])]);

describe('who plays whom, from the answers (answeredLinks, KI-901)', () => {
  it('links each shot\'s characters to the subjects they were staged as; an actor who plays nobody links nobody', () => {
    const answered = new Map<string, AnsweredActors>([
      ['SH001', answer(['night-watchman', 'CS10'], ['robber', null], ['night-watchman', 'CS11'], ['clerk', 'CS12'])],
      ['SH002', answer(['robber', null])],
      ['SH003', {}],
    ]);
    const planned = [{ shotKey: 'SH001' }, { shotKey: 'SH002' }, { shotKey: 'SH003' }, { shotKey: 'SH004' }, { shotKey: null }];
    expect(plain(answeredLinks(planned, answered, new WeakMap()))).toEqual([['SH001', [['night-watchman', ['CS10', 'CS11']], ['clerk', ['CS12']]]]]);
  });

  it('a scene keeps the answer it was staged by: a round\'s new answer is not read for a shot that kept its staging', () => {
    // The order a re-staging round works in: the new answers are written, the scenes built, and only then are the
    // shots that keep the staging they had given their old answers back.
    const stagedBy = new WeakMap<object, AnsweredActors | null>();
    const answered = new Map<string, AnsweredActors>([['SH001', answer(['night-watchman', 'CS10'])], ['SH002', answer(['clerk', 'CS12'])]]);
    const first = [{ shotKey: 'SH001' }, { shotKey: 'SH002' }];
    expect(plain(answeredLinks(first, answered, stagedBy))).toEqual([['SH001', [['night-watchman', ['CS10']]]], ['SH002', [['clerk', ['CS12']]]]]);
    // The round answers both shots anew.
    answered.set('SH001', answer(['janitor', 'CS10']));
    answered.set('SH002', answer(['bailiff', 'CS12']));
    // SH001 is staged by its new answer (a new planned scene); SH002's new staging was not kept (its old scene).
    const restagedOne = { shotKey: 'SH001' };
    expect(plain(answeredLinks([restagedOne, first[1]!], answered, stagedBy))).toEqual([['SH001', [['janitor', ['CS10']]]], ['SH002', [['clerk', ['CS12']]]]]);
    // And had SH001's not been kept either, its old scene reads its old answer, whatever the newest one says.
    expect(plain(answeredLinks(first, answered, stagedBy))).toEqual([['SH001', [['night-watchman', ['CS10']]]], ['SH002', [['clerk', ['CS12']]]]]);
    // The round over (the old answer given back), a later build reads the same.
    answered.set('SH002', answer(['clerk', 'CS12']));
    expect(plain(answeredLinks([restagedOne, first[1]!], answered, stagedBy))).toEqual([['SH001', [['janitor', ['CS10']]]], ['SH002', [['clerk', ['CS12']]]]]);
  });

  it('a scene first built before its shot had an answer links nobody until it is planned anew', () => {
    const stagedBy = new WeakMap<object, AnsweredActors | null>();
    const answered = new Map<string, AnsweredActors>();
    const simple = { shotKey: 'SH001' };
    expect(plain(answeredLinks([simple], answered, stagedBy))).toEqual([]);
    answered.set('SH001', answer(['clerk', 'CS12']));
    expect(plain(answeredLinks([simple], answered, stagedBy))).toEqual([]);
    expect(plain(answeredLinks([{ shotKey: 'SH001' }], answered, stagedBy))).toEqual([['SH001', [['clerk', ['CS12']]]]]);
  });

  it('gives the check its players: a listed person the plan casts nobody as is judged by who the answer staged as them', () => {
    const input = (links: ShownInput['links'], actors: StageActor[]): ShownInput => ({
      scenes: [built('SH010', 0, stage(actors, []))],
      clock: [{ id: 'SH010', startMs: 0, endMs: MS }],
      words: said(['The', 700, 900], ['guard', 1000, 1400], ['waits.', 1500, 1900]),
      shots: [shot('SH010', [], [['CS10', 'PRIMARY']])],
      subjects: [person('CS10', 'the security guard')],
      plan: { characters: [cast('night-watchman', null)], props: [], sets: [] },
      links,
      wordless: true,
    });
    const links = answeredLinks([{ shotKey: 'SH010' }], new Map([['SH010', answer(['night-watchman', 'CS10'])]]), new WeakMap());
    // With no link nobody plays the guard: not judged. With the answer's link he is: in the picture, or flagged.
    expect(shownFlags(input(new Map(), [actor('night-watchman', 0.5)]))).toMatchObject({ flags: [], uncast: 1, asked: { people: 0 } });
    expect(shownFlags(input(links, [actor('night-watchman', 0.5)]))).toMatchObject({ flags: [], uncast: 0, asked: { people: 1 } });
    expect(shownFlags(input(links, [])).flags.map((f) => [f.kind, f.what])).toEqual([['PERSON', 'the security guard']]);
  });
});

/** A small story with one flag of each kind a staging can mend, and a person: as the render job hands it over. */
function story(key: (plainKey: string) => string, links: ShownInput['links']): ShownInput {
  return {
    scenes: [
      // The brief asks for the sack of cash, and nothing of it is staged.
      built('SH001', 0, stage([actor(key('robber'), 0.5)], [])),
      // "ladder" is heard at 1 s and the ladder comes into the picture at 6 s.
      built('SH002', 1, stage([actor(key('robber'), 0.5)], [prop(key('rope-ladder'), 0.4, { keys: [{ atMs: 6000, x: 0.4, y: 0.8 }] })])),
      // The guard's name is heard and whoever plays him is not there.
      built('SH003', 2, stage([actor(key('robber'), 0.5)], [])),
      // The brief asks for the cash and it is there.
      built('SH004', 3, stage([], [prop(key('sack-of-cash'), 0.5)])),
    ],
    clock: ['SH001', 'SH002', 'SH003', 'SH004'].map((id, n) => ({ id, startMs: n * MS, endMs: (n + 1) * MS })),
    words: said(['Up', MS + 600, MS + 900], ['the', MS + 920, MS + 980], ['ladder.', MS + 1000, MS + 1400], ['The', 2 * MS + 700, 2 * MS + 900], ['guard', 2 * MS + 1000, 2 * MS + 1400], ['waits.', 2 * MS + 1500, 2 * MS + 1900]),
    shots: [shot('SH001', ['A sack of cash on the floor']), shot('SH002', ['The rope ladder down the wall']), shot('SH003', [], [['CS10', 'PRIMARY']]), shot('SH004', ['A sack of cash on the floor'])],
    subjects: [person('CS10', 'the security guard')],
    plan: { characters: [cast(key('robber'), null), cast(key('night-watchman'), null)], props: [thing(key('sack-of-cash')), thing(key('rope-ladder'))], sets: [] },
    links,
    wordless: true,
  };
}

describe("the check as the job reads it (shownOf, KI-901)", () => {
  const answered = new Map([['SH003', answer(['night-watchman', 'CS10'])]]);
  const linksOf = () => answeredLinks([{ shotKey: 'SH001' }, { shotKey: 'SH002' }, { shotKey: 'SH003' }, { shotKey: 'SH004' }], answered, new WeakMap());

  it('is the check itself where nothing throws', () => {
    const failed = vi.fn();
    const input = story((k) => k, linksOf());
    const report = shownOf(() => input, failed);
    expect(report).toEqual(shownFlags(input));
    expect(report!.flags.map((f) => [f.shotKey, f.kind, f.what])).toEqual([['SH001', 'ABSENT', 'sack-of-cash'], ['SH002', 'OFF-WORD', 'rope-ladder'], ['SH003', 'PERSON', 'the security guard']]);
    expect(failed).not.toHaveBeenCalled();
  });

  it('a throw in the check never leaves it: no check, and the caller is told why', () => {
    const failed = vi.fn();
    const broken = { ...story((k) => k, linksOf()), scenes: null as unknown as ShownInput['scenes'] };
    expect(() => shownFlags(broken)).toThrow();
    expect(shownOf(() => broken, failed)).toBeNull();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0]![0]).toBeInstanceOf(Error);
  });

  it('nor does a throw in putting together what it reads', () => {
    const failed = vi.fn();
    const report = shownOf(() => {
      throw new Error('no cast plan to read');
    }, failed);
    expect(report).toBeNull();
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: 'no cast plan to read' }));
  });

  it("KEYGUARD-1 (KI-895): the same story under its own tagged keys and under plain keys gives the same flags", () => {
    const keys: StoryKeys = { tag: storyTag('project-of-a-new-story'), guarded: true };
    const own = (k: string) => ownKey(keys, k);
    expect(own('sack-of-cash')).toBe(`sack-of-cash-${keys.tag}`);
    const untaggedStory = shownOf(() => story((k) => k, linksOf()), () => undefined)!;
    // The plan, the drawings on stage and the people under the story's own keys; the answers name people by the keys
    // the choreographer wrote, which may be either.
    const taggedStory = shownOf(() => story(own, linksOf()), () => undefined)!;
    const taggedAnswers = shownOf(() => story(own, answeredLinks([{ shotKey: 'SH003' }], new Map([['SH003', answer([own('night-watchman'), 'CS10'])]]), new WeakMap())), () => undefined)!;
    expect(untaggedStory.flags).toHaveLength(3);
    // The person's flag names who plays them by key, which the check reads without its tag: all three are the same.
    expect(taggedStory).toEqual(untaggedStory);
    expect(taggedAnswers).toEqual(untaggedStory);
    expect(shownCheck(taggedStory)).toEqual(shownCheck(untaggedStory));
    expect(JSON.stringify(taggedStory)).not.toContain(keys.tag);
  });
});

describe("the first staging's line (shownFirstLine, KI-901)", () => {
  it('counts the shots once, and the shots of each kind', () => {
    const report = reportOf([flagOf('SH001', 'ABSENT', 'sack-of-cash'), flagOf('SH001', 'WORDS', '"a tag"'), flagOf('SH002', 'ABSENT', 'rope-ladder'), flagOf('SH002', 'ABSENT', 'crowbar'), flagOf('SH005', 'PERSON', 'the guard')]);
    expect(shownFirstLine(report)).toBe('Said and shown: 3 shot(s) as first staged do not show what their words name or their brief asks: 2 ABSENT, 1 PERSON, 1 WORDS (information)');
    expect(shownFirstLine(reportOf([flagOf('SH009', 'OFF-WORD', 'rope-ladder')]))).toBe('Said and shown: 1 shot(s) as first staged do not show what their words name or their brief asks: 1 OFF-WORD (information)');
  });
});

describe('the fix, built and switched off (KI-901)', () => {
  const keys: StoryKeys = { tag: storyTag('project-of-a-new-story'), guarded: true };
  const report = shownFlags(story((k) => ownKey(keys, k), new Map([['SH003', new Map([['night-watchman', new Set(['CS10'])]])]])));

  it('is off unless the render is told otherwise', () => {
    expect(DEFAULT_ANIMATION_RENDER_CONFIG.shownRestage).toBe(false);
  });

  it("a legacy story's reasons are the check's own, word for word", () => {
    const ask = shownReasons(report, (k) => ownKey(null, k));
    expect([...ask.lines]).toEqual([...shownFixes(report)]);
    expect([...ask.lines.keys()]).toEqual(['SH001', 'SH002']);
    expect([...ask.flags]).toEqual([['SH001', 1], ['SH002', 1]]);
  });

  it("a story with its own keys is told a prop by the story's own key; its words, and every other reason, are as they were", () => {
    const ask = shownReasons(report, (k) => ownKey(keys, k));
    expect(ask.lines.get('SH001')).toEqual([`SHOWN: the shot must show sack of cash and it is never in the picture: put prop sack-of-cash-${keys.tag} on stage where the camera shows it`]);
    // A thing in the scene but not on its word is asked for in words, with no key to write.
    expect(ask.lines.get('SH002')).toEqual(shownFixes(report).get('SH002'));
    expect(ask.lines.get('SH002')![0]).toMatch(/^SHOWN: "ladder" is heard at 1\.0 s and rope ladder is not in the picture then/);
    // A person nobody on stage plays is not a staging's to mend: no reason, and the shot is not counted.
    expect(ask.lines.has('SH003')).toBe(false);
    expect(ask.flags.has('SH003')).toBe(false);
    // Asked twice, the key is the same key.
    expect(shownReasons(report, (k) => ownKey(keys, ownKey(keys, k))).lines).toEqual(ask.lines);
  });

  it('a shot left empty and a person give no reason, so they send no shot back', () => {
    const ask = shownReasons(reportOf([flagOf('SH001', 'ABSENT', 'sack-of-cash', { empty: true }), flagOf('SH002', 'PERSON', 'the guard')]), (k) => k);
    expect([ask.lines.size, ask.flags.size]).toEqual([0, 0]);
    const fixes = new Map<string, string[]>();
    expect(addShownReasons(fixes, ask, ['SH001', 'SH002'])).toEqual({ joined: [], told: [] });
    expect(fixes.size).toBe(0);
  });

  const problem = (shotKey: string, reason: string, check = STAGING_CHECKS[0]!): StagingProblem => ({ check, sceneId: shotKey, shotKey, reason });

  it("with nothing asked, the round's fixes are the staging rules' own: the same shots, lines and order", () => {
    const problems = [problem('SH007', 'nobody is on stage'), problem('SH002', 'two people overlap'), problem('SH007', 'a prop floats', STAGING_CHECKS[1]!)];
    const fixes = stagingFixes(problems);
    const before = JSON.stringify([...fixes]);
    expect(addShownReasons(fixes, shownReasons(reportOf([]), (k) => k), ['SH001', 'SH002', 'SH007'])).toEqual({ joined: [], told: [] });
    expect(JSON.stringify([...fixes])).toBe(before);
    expect(JSON.stringify([...fixes])).toBe(JSON.stringify([...stagingFixes(problems)]));
  });

  it('a shot going back for a rule is told what it does not show too, after its rules; the other shots of the round are untouched', () => {
    const problems = [problem('SH002', 'two people overlap'), problem('SH009', 'nobody is on stage')];
    const fixes = stagingFixes(problems);
    const ask = shownReasons(report, (k) => k);
    expect(addShownReasons(fixes, ask, ['SH001', 'SH002', 'SH003', 'SH004', 'SH009'])).toEqual({ joined: ['SH001'], told: ['SH002'] });
    expect(fixes.get('SH002')).toEqual([...stagingFixes(problems).get('SH002')!, ...shownFixes(report).get('SH002')!]);
    expect(fixes.get('SH009')).toEqual(stagingFixes(problems).get('SH009'));
    expect(fixes.get('SH001')).toEqual(shownFixes(report).get('SH001'));
    // The round's shots: those of the rules first, as they were, then the one that joins.
    expect([...fixes.keys()]).toEqual(['SH002', 'SH009', 'SH001']);
  });

  it(`at most ${SHOWN_RESTAGE_MAX} shots join for this alone: those with most to mend first, and of equals the earliest in the story`, () => {
    const order = ['SH001', 'SH002', 'SH003', 'SH004', 'SH005', 'SH006', 'SH007', 'SH008'];
    // SH006 has three things to mend, SH003 and SH008 two, the rest one; SH004 already goes back for a rule.
    const flags = [
      ...order.map((k) => flagOf(k, 'ABSENT', `thing-of-${k.toLowerCase()}`)),
      flagOf('SH006', 'ABSENT', 'a-second-thing'),
      flagOf('SH006', 'WORDS', '"a tag"'),
      flagOf('SH003', 'ABSENT', 'a-second-thing'),
      flagOf('SH008', 'ABSENT', 'a-second-thing'),
      // A person's flag is nothing a staging mends: it does not move a shot up.
      flagOf('SH001', 'PERSON', 'the guard'),
      flagOf('SH001', 'PERSON', 'the clerk'),
    ];
    const ask = shownReasons(reportOf(flags), (k) => k);
    expect(ask.lines.size).toBe(8);
    const fixes = stagingFixes([problem('SH004', 'nobody is on stage')]);
    const { joined, told } = addShownReasons(fixes, ask, order);
    expect(told).toEqual(['SH004']);
    expect(joined).toEqual(['SH006', 'SH003', 'SH008', 'SH001', 'SH002']);
    expect(joined).toHaveLength(SHOWN_RESTAGE_MAX);
    expect([...fixes.keys()].sort()).toEqual(['SH001', 'SH002', 'SH003', 'SH004', 'SH006', 'SH008']);
    // The shots left out keep the staging they have: nothing of them is in the round.
    expect(fixes.has('SH005') || fixes.has('SH007')).toBe(false);
    // A shot's reasons are the check's own, at most three a shot.
    expect(fixes.get('SH006')).toEqual(shownFixes(reportOf(flags)).get('SH006'));
    expect(fixes.get('SH006')).toHaveLength(3);
  });

  it('the second round reads the rules only: nothing of this check is in its fixes', () => {
    // The job gathers the second round from the staging rules' problems alone (againFixes); the first round's map is
    // read there only for which shots went back.
    const fixes = stagingFixes([problem('SH002', 'two people overlap')]);
    addShownReasons(fixes, shownReasons(report, (k) => k), ['SH001', 'SH002']);
    expect([...fixes.values()].flat().filter((l) => l.startsWith('SHOWN: '))).toHaveLength(2);
    // As job.ts gathers it: the rules still broken, and the first round's map for its keys alone.
    const left = [problem('SH002', 'two people overlap'), problem('SH003', 'nobody is on stage')];
    const again = againFixes(left, new Set(fixes.keys()));
    expect([...again.keys()]).toEqual(['SH002', 'SH003']);
    expect([...again.values()].flat().some((l) => l.startsWith('SHOWN'))).toBe(false);
    expect(again.get('SH002')).toEqual([STILL_BROKEN_NOTE, ...stagingFixes(left).get('SH002')!]);
    expect(again.get('SH003')).toEqual(stagingFixes(left).get('SH003'));
  });
});

describe("information only (KI-901): 'shown' never counts", () => {
  const flagged = shownCheck(reportOf([flagOf('SH001', 'ABSENT', 'sack-of-cash')]));
  /** A render's report, cut down to what its pass and its summary read (as summary.test.ts). */
  const report = (checks: AnimationRenderReport['checks']): AnimationRenderReport =>
    ({
      durationMs: 312_400,
      width: 1920,
      height: 1080,
      scenes: { total: 24, byTemplate: { stage: 24 } },
      fallbacks: [],
      newCast: [],
      missingCast: [],
      music: { narrationOnly: true, cues: [], coverage: 0 },
      render: { framesPerSecond: 31 },
      costs: { spentUsd: 1.5, ceilingUsd: 15 },
      checks,
      // The job's own line for it.
      checksPassed: checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok),
    }) as unknown as AnimationRenderReport;

  it("is an information check by name, and a flagged one is not ok", () => {
    expect(flagged).toMatchObject({ name: 'shown', ok: false });
    expect(INFORMATION_CHECKS).toContain(flagged.name);
    expect(INFORMATION_CHECKS).toContain(shownCheck(reportOf([])).name);
  });

  it("a render whose only check not ok is 'shown' passes, and its summary flags nothing", () => {
    const r = report([{ name: 'duration', ok: true, detail: 'as planned' }, flagged]);
    expect(r.checksPassed).toBe(true);
    const s = summaryOf(r, { renderId: 'r1', version: 3 });
    expect(s.line).toMatch(/; checks passed$/);
    expect(s.data).toMatchObject({ checksPassed: true, failedChecks: [] });
  });

  it("and it hides no other check: one that counts still fails the render beside it", () => {
    const r = report([{ name: 'duration', ok: false, detail: 'short' }, flagged]);
    expect(r.checksPassed).toBe(false);
    expect(summaryOf(r, { renderId: 'r1', version: 3 }).data).toMatchObject({ checksPassed: false, failedChecks: ['duration'] });
  });
});
