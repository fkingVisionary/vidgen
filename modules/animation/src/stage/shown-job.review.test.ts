import { ANIMATION_STAGING_CHECKS, RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { CHOREOGRAPHY_SHOTS_PER_CALL } from './inputs.ts';
import { addShownReasons, answeredLinks, shownOf, shownReasons, type AnsweredActors } from './job.ts';
import { SHOWN_RESTAGE_MAX, shownFlags, type ShownFlag, type ShownInput, type ShownReport, type ShownScene, type ShownShot, type ShownSubject } from './shown.ts';
import { stagingFixes, type StagingProblem } from './staging.ts';
import { storyTag, tagged } from './story-keys.ts';
import type { CastPlanCharacter, StageWord } from './types.ts';

/**
 * Said and shown in the render job, attacked (SHOWN-1, KI-901: the second engineer's cases). Who plays whom where one
 * person is staged twice, as two people in two shots, in a shot built as two scenes, and under a story's own tagged
 * keys; the clock the check must read; and what the fix, which is built and switched off, may add when it is on.
 */

const MS = 8000;
const SET = 'cast/sets/set-depot.png';

const actor = (character: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id: character, poses: [{ atMs: 0, sprite: `cast/characters/${character}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const prop = (name: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id: `p-${name}`, sprite: `cast/props/${name}.png`, height: 0.2, keys: [{ atMs: 0, x, y: 0.8 }], arc: 0, zIndex: 30, ...o });
const stage = (actors: StageActor[], props: StageProp[]) =>
  RenderStageParams.parse({ set: { background: SET, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
/** A built scene of shot `id`, the n-th of the story, `lateMs` after its place on the narration clock (a title). */
const built = (id: string, n: number, params: RenderStageParams, lateMs = 0): ShownScene => ({ id, shotKey: id.replace(/b$/, ''), template: 'stage', startMs: n * MS + lateMs, endMs: (n + 1) * MS + lateMs, params });
const said = (...words: [string, number, number][]): StageWord[] => words.map(([text, startMs, endMs], i) => ({ id: `w${i}`, text, startMs, endMs }));
const shot = (id: string, mustShow: string[], subjects: [string, string][] = []): ShownShot => ({
  key: id,
  spec: { mustShow: mustShow.map((detail) => ({ detail })), objects: [] },
  subjects: subjects.map(([subjectKey, role]) => ({ subjectKey, detail: { role } })),
});
const person = (subjectKey: string, name: string): ShownSubject => ({ key: subjectKey, spec: { kind: 'CHARACTER', name } });
const thing = (name: string) => ({ key: name, name: name.replace(/-/g, ' '), description: '', reuse: false, sizeVsPerson: 0.3 });
const cast = (character: string, subjectKey: string | null): CastPlanCharacter => ({ key: character, name: character.replace(/-/g, ' '), subjectKey, basis: 'GENERIC', reuse: false, description: '', costume: '', features: '', role: '', genericFigure: null, group: null });
const answer = (...actors: [string, string | null][]): AnsweredActors => ({ actors: actors.map(([character, subjectKey]) => ({ character, subjectKey })) });
const plain = (links: Map<string, Map<string, Set<string>>>) => [...links].map(([shotKey, m]) => [shotKey, [...m].map(([character, played]) => [character, [...played]])]);
const flagOf = (shotKey: string, kind: ShownFlag['kind'], what: string, o: Partial<ShownFlag> = {}): ShownFlag => ({ scene: shotKey, shotKey, kind, what, empty: false, detail: `${shotKey}: ${kind} ${what}`, ...o });
const reportOf = (flags: ShownFlag[]): ShownReport => ({ flags, asked: { things: flags.length, people: 0, wordsOnly: 0 }, uncast: 0, guarded: 0, unplanned: 0 });
const seen = (r: ShownReport) => r.flags.map((f) => [f.shotKey, f.kind, f.what, f.detail]);

describe('who plays whom, attacked (answeredLinks, KI-901)', () => {
  it('one person staged twice in a shot, each time as someone else, links both; the check then takes either of the two for either name (its limit: the members of one person are one to it)', () => {
    const answered = new Map([['SH001', answer(['watchman-1', 'CS10'], ['watchman-2', 'CS11'], ['watchman-1', 'CS11'])]]);
    const links = answeredLinks([{ shotKey: 'SH001' }], answered, new WeakMap());
    expect(plain(links)).toEqual([['SH001', [['watchman-1', ['CS10', 'CS11']], ['watchman-2', ['CS11']]]]]);
    // "janitor" is heard, whom watchman-2 plays, and only watchman-1 (the guard) is on stage: not flagged, since a
    // member number is not read (shown.ts personOf). Information only, so a miss here costs nothing; it is a limit.
    const input: ShownInput = {
      scenes: [built('SH001', 0, stage([actor('watchman-1', 0.5)], []))],
      clock: [{ id: 'SH001', startMs: 0, endMs: MS }],
      words: said(['The', 700, 900], ['janitor', 1000, 1400], ['waits.', 1500, 1900]),
      shots: [shot('SH001', [], [['CS10', 'PRIMARY'], ['CS11', 'PRIMARY']])],
      subjects: [person('CS10', 'the security guard'), person('CS11', 'the janitor')],
      plan: { characters: [cast('watchman-1', null), cast('watchman-2', null)], props: [], sets: [], unseen: [] },
      links,
      wordless: true,
    };
    expect(shownFlags(input)).toMatchObject({ flags: [], asked: { people: 1 }, uncast: 0 });
    // With nobody of the two on stage it is flagged, naming the one person both are.
    expect(seen(shownFlags({ ...input, scenes: [built('SH001', 0, stage([actor('robber', 0.5)], []))] }))).toEqual([['SH001', 'PERSON', 'the janitor', 'SH001: "janitor" is heard at 1.0 s and the janitor (watchman) is not in the scene']]);
  });

  it("someone staged as one person in a shot and as another in the next is linked shot by shot: the first shot's answer never speaks for the second", () => {
    const answered = new Map([['SH001', answer(['robber', 'CS10'])], ['SH002', answer(['robber', 'CS11'])]]);
    const links = answeredLinks([{ shotKey: 'SH001' }, { shotKey: 'SH002' }], answered, new WeakMap());
    expect(plain(links)).toEqual([['SH001', [['robber', ['CS10']]]], ['SH002', [['robber', ['CS11']]]]]);
    // Both shots list the guard (CS10) and say his name with the robber in view. In SH001 the robber plays him: judged,
    // and seen. In SH002 the robber plays the janitor: nobody plays the guard there, so he is not judged (never seen).
    const report = shownFlags({
      scenes: [built('SH001', 0, stage([actor('robber', 0.5)], [])), built('SH002', 1, stage([actor('robber', 0.5)], []))],
      clock: [{ id: 'SH001', startMs: 0, endMs: MS }, { id: 'SH002', startMs: MS, endMs: 2 * MS }],
      words: said(['The', 700, 900], ['guard', 1000, 1400], ['waits.', 1500, 1900], ['The', MS + 700, MS + 900], ['guard', MS + 1000, MS + 1400], ['runs.', MS + 1500, MS + 1900]),
      shots: [shot('SH001', [], [['CS10', 'PRIMARY']]), shot('SH002', [], [['CS10', 'PRIMARY']])],
      subjects: [person('CS10', 'the security guard'), person('CS11', 'the janitor')],
      plan: { characters: [cast('robber', null)], props: [], sets: [], unseen: [] },
      links,
      wordless: true,
    });
    expect(report).toMatchObject({ flags: [], asked: { people: 1 }, uncast: 1 });
  });

  it('a shot built as two scenes reads its one answer for both; staged again, only its new scenes read the new answer', () => {
    const stagedBy = new WeakMap<object, AnsweredActors | null>();
    const answered = new Map([['SH004', answer(['clerk', 'CS12'])]]);
    const two = [{ id: 'SH004', shotKey: 'SH004' }, { id: 'SH004b', shotKey: 'SH004' }, { id: 'title', shotKey: null }];
    expect(plain(answeredLinks(two, answered, stagedBy))).toEqual([['SH004', [['clerk', ['CS12']]]]]);
    answered.set('SH004', answer(['bailiff', 'CS12']));
    // The first half staged anew, the second kept as it was: the shot's people are those of both answers staging it.
    const again = [{ id: 'SH004', shotKey: 'SH004' }, two[1]!];
    expect(plain(answeredLinks(again, answered, stagedBy))).toEqual([['SH004', [['bailiff', ['CS12']], ['clerk', ['CS12']]]]]);
    expect(plain(answeredLinks(two, answered, stagedBy))).toEqual([['SH004', [['clerk', ['CS12']]]]]);
  });

  it("the same story under plain keys, under its own tagged keys, and tagged with its answers naming the cast plainly (as a choreographer may) is flagged word for word the same, through the job's own call", () => {
    const tag = storyTag('a-project-id');
    const story = (key: (k: string) => string, answeredAs: (k: string) => string): ShownReport | null => {
      const answered = new Map([['SH003', answer([answeredAs('night-watchman-2'), 'CS10'])]]);
      return shownOf(
        () => ({
          scenes: [built('SH001', 0, stage([actor(key('robber'), 0.5)], [])), built('SH003', 1, stage([actor(key('robber'), 0.5)], []))],
          clock: [{ id: 'SH001', startMs: 0, endMs: MS }, { id: 'SH003', startMs: MS, endMs: 2 * MS }],
          words: said(['The', MS + 700, MS + 900], ['guard', MS + 1000, MS + 1400], ['waits.', MS + 1500, MS + 1900]),
          shots: [shot('SH001', ['A sack of cash on the floor']), shot('SH003', [], [['CS10', 'PRIMARY']])],
          subjects: [person('CS10', 'the security guard')],
          plan: { characters: [cast(key('robber'), null), cast(key('night-watchman-2'), null)], props: [thing(key('sack-of-cash'))], sets: [], unseen: [] },
          links: answeredLinks([{ shotKey: 'SH001' }, { shotKey: 'SH003' }], answered, new WeakMap()),
          wordless: true,
        }),
        (err) => {
          throw err;
        },
      );
    };
    const own = (k: string) => tagged(tag, k);
    const asPlain = story((k) => k, (k) => k);
    expect(seen(asPlain!)).toEqual([
      ['SH001', 'ABSENT', 'sack-of-cash', 'SH001: must show "A sack of cash on the floor" and sack-of-cash is never in the picture'],
      ['SH003', 'PERSON', 'the security guard', 'SH003: "guard" is heard at 1.0 s and the security guard (night-watchman) is not in the scene'],
    ]);
    expect(own('night-watchman-2')).toBe(`night-watchman-2-${tag}`);
    expect(story(own, own)).toEqual(asPlain);
    expect(story(own, (k) => k)).toEqual(asPlain);
    expect(JSON.stringify(story(own, own))).not.toContain(tag);
  });
});

describe('the clock the check reads (KI-901)', () => {
  /** "ladder" is heard 1 s into SH002, the ladder comes into the picture 6 s in; built scenes start `lateMs` late. */
  const story = (lateMs: number, clock: ShownInput['clock']): ShownInput => ({
    scenes: [built('SH001', 0, stage([actor('robber', 0.5)], []), lateMs), built('SH002', 1, stage([actor('robber', 0.5)], [prop('rope-ladder', 0.4, { keys: [{ atMs: 6000, x: 0.4, y: 0.8 }] })]), lateMs)],
    clock,
    words: said(['Up', MS + 600, MS + 900], ['the', MS + 920, MS + 980], ['ladder.', MS + 1000, MS + 1400]),
    shots: [shot('SH001', []), shot('SH002', ['The rope ladder down the wall'])],
    subjects: [],
    plan: { characters: [cast('robber', null)], props: [thing('rope-ladder')], sets: [], unseen: [] },
    links: new Map(),
    wordless: true,
  });
  const planned = [{ id: 'SH001', startMs: 0, endMs: MS }, { id: 'SH002', startMs: MS, endMs: 2 * MS }];

  it("is the planned scenes' (the narration's): with a title scene first, the same flag as with none; read on the built scenes' own times the word falls in the shot before and its flag is lost", () => {
    const TITLE = 3000;
    const off = [['SH002', 'OFF-WORD', 'rope-ladder', 'SH002: "ladder" is heard at 1.0 s and rope-ladder is in the scene but not in the picture then (seen at 6.0 s)']];
    expect(seen(shownFlags(story(0, planned)))).toEqual(off);
    // What the job hands over: the scenes as built (a title scene put first moved them), the clock as planned.
    expect(seen(shownFlags(story(TITLE, planned)))).toEqual(off);
    // What it must never hand over: the built scenes' own times as the clock.
    const wrong = shownFlags(story(TITLE, planned.map((p) => ({ ...p, startMs: p.startMs + TITLE, endMs: p.endMs + TITLE }))));
    expect(seen(wrong).filter(([, kind]) => kind === 'OFF-WORD')).toEqual([]);
  });
});

describe('the fix switched on: what it may add (shownReasons, addShownReasons; KI-901)', () => {
  const order = Array.from({ length: 40 }, (_, i) => `SH${String(i + 1).padStart(3, '0')}`);
  const rule = (shotKey: string): StagingProblem => ({ check: 'people', sceneId: shotKey, shotKey, reason: 'nobody is on screen of its 3.5 s: stage the story\'s people in it' });

  it('however many shots are flagged and however many go back for a rule, at most SHOWN_RESTAGE_MAX more go back, which is at most one more staging call in the round', () => {
    // One staging call holds as many shots as the fix may add: that is what keeps it to one more call.
    expect(SHOWN_RESTAGE_MAX).toBeLessThanOrEqual(CHOREOGRAPHY_SHOTS_PER_CALL);
    const ask = shownReasons(reportOf(order.map((k) => flagOf(k, 'ABSENT', 'sack-of-cash'))), (k) => k);
    const calls = (shots: number) => Math.ceil(shots / CHOREOGRAPHY_SHOTS_PER_CALL);
    for (let broken = 0; broken <= 12; broken++) {
      const rules = order.slice(0, broken).map(rule);
      const fixes = stagingFixes(rules);
      const before = new Map([...fixes].map(([k, lines]) => [k, [...lines]]));
      const { joined, told } = addShownReasons(fixes, ask, order);
      expect(told).toEqual(order.slice(0, broken));
      expect(joined).toEqual(order.slice(broken, broken + SHOWN_RESTAGE_MAX));
      expect(fixes.size).toBe(broken + SHOWN_RESTAGE_MAX);
      // A shot going back for a rule keeps its rule's lines, word for word and first; the shown reason comes after.
      for (const [k, lines] of before) expect(fixes.get(k)!.slice(0, lines.length)).toEqual(lines);
      for (const k of told) expect(fixes.get(k)!.at(-1)).toMatch(/^SHOWN: the shot must show sack of cash and it is never in the picture: put prop sack-of-cash on stage /);
      expect(calls(fixes.size) - calls(broken)).toBe(1);
    }
    // Fewer flagged than the most: no more than are flagged, and never more than one more call.
    for (let flagged = 0; flagged <= SHOWN_RESTAGE_MAX; flagged++) {
      for (let broken = 0; broken <= 12; broken++) {
        const fixes = stagingFixes(order.slice(0, broken).map(rule));
        const few = shownReasons(reportOf(order.slice(20, 20 + flagged).map((k) => flagOf(k, 'ABSENT', 'sack-of-cash'))), (k) => k);
        expect(addShownReasons(fixes, few, order).joined).toHaveLength(flagged);
        expect(calls(fixes.size) - calls(broken)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('a shot flagged only for a person not in view, or one left empty for the narrator, asks for nothing: with no other flag there is no round at all', () => {
    const ask = shownReasons(reportOf([flagOf('SH001', 'PERSON', 'the security guard'), flagOf('SH002', 'ABSENT', 'sack-of-cash', { empty: true }), flagOf('SH003', 'OFF-WORD', 'rope-ladder', { empty: true, word: 'ladder', ms: 1000 })]), (k) => k);
    expect(ask.lines.size).toBe(0);
    const fixes = stagingFixes([]);
    expect(addShownReasons(fixes, ask, order)).toEqual({ joined: [], told: [] });
    expect(fixes.size).toBe(0);
  });

  it('at most three reasons a shot, and a reason names a key only where it asks for a prop: that key alone is written as the story\'s own', () => {
    const tag = storyTag('a-project-id');
    const flags = [
      flagOf('SH001', 'ABSENT', 'sack-of-cash/cash-box'),
      flagOf('SH001', 'OFF-WORD', 'rope-ladder', { word: 'ladder', ms: 1000 }),
      flagOf('SH001', 'WORDS', '"05:08"'),
      flagOf('SH001', 'ABSENT', 'crowbar'),
    ];
    const lines = shownReasons(reportOf(flags), (k) => tagged(tag, k)).lines.get('SH001')!;
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(`SHOWN: the shot must show sack of cash and it is never in the picture: put prop sack-of-cash-${tag} on stage where the camera shows it`);
    expect(lines.slice(1).join('\n')).not.toContain(tag);
    expect(lines.join('\n')).not.toContain('crowbar');
  });
});

describe("'shown' is in the lists an information check must be in, and in none a counted one is (KI-901)", () => {
  it('is an information check and no staging rule', () => {
    expect(INFORMATION_CHECKS).toContain('shown');
    expect(ANIMATION_STAGING_CHECKS as readonly string[]).not.toContain('shown');
  });
});
