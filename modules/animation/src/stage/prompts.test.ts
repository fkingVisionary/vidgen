import { createHash } from 'node:crypto';
import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide, type ShotSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { derivedCastPlan } from './direction.ts';
import { directReviewPrompt, directReviewSystemPrompt, redirectStep } from './direct-review.ts';
import { restageWhy, runStep } from './job.ts';
import { stagingTold } from './keep-staging.ts';
import {
  CARRY_ON_RULE,
  POSE_REQUEST_RULE,
  RESTAGED_CHARS_PER_SHOT,
  STRESS_RULE,
  TABLES_RULE,
  askedLine,
  choreographyPrompt,
  choreographySystemPrompt,
  shotBrief,
  stagingShown,
  stressedOver,
  toldAsNew,
  type RestageWhy,
} from './prompts.ts';
import { NEW_STORY_SUFFIX, type CastIndex, type ShotInput } from './types.ts';

/**
 * KI-982: what a new story's choreographer is told besides, and that nobody else is told a word more: story 1's kept
 * drawings and staging are held under the words it was made with.
 */
const GUIDE = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const OTHER = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const FX = SAY_WHAT_FIXTURE;
const NO_CAST: CastIndex = { characters: [], props: [], sets: [] };
const PLAN = derivedCastPlan({
  shots: FX.shots,
  subjects: FX.subjects,
  cast: NO_CAST,
  period: FX.period,
  people: true,
});
const ASK = {
  title: 'T',
  section: 'SC01',
  shots: FX.shots,
  words: FX.words,
  subjects: FX.subjects,
  cast: NO_CAST,
  guide: GUIDE,
  plan: PLAN,
};
const FIXES = new Map([['SH001', ['closer', 'the bell']], ['SH999', ['x']]]);
const NOW = new Map([['SH001', { shotKey: 'SH001', set: 'market-square', colour: null, actors: [], floor: null }]]);
const TOLD = {
  guide: GUIDE,
  title: 'T',
  plan: PLAN,
  shots: FX.shots,
  words: FX.words,
  subjects: FX.subjects,
  versions: ['choreography-2', 'staging-2'],
  provider: 'p',
  model: 'm',
  effort: 'medium',
  maxTokens: 1000,
};

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const keyed = (t: ReturnType<typeof stagingTold>) => JSON.stringify([t.basis, [...t.ids]]);
const times = (text: string, part: string) => text.split(part).length - 1;

const shot = (o: Partial<Omit<ShotInput, 'spec'>> & { spec?: Partial<ShotSpec> } = {}): ShotInput => {
  const first = FX.shots[0]!;
  return { ...first, ...o, spec: { ...first.spec, movement: { motion: null, intensity: 'LOW', note: '' }, ...o.spec } };
};
const heard = 'The glass gives way under the ladder.'.split(' ').map((text) => ({ text }));

describe('KI-982: every story but a new one is told what it was told, byte for byte', () => {
  it('story 1 (Say What?), the whole of each prompt and the keys its staging is kept under', () => {
    // Taken from the code as it was before a new story was told more. A difference here is a change to what story 1 is
    // staged with: its kept staging and its saved progress would no longer be taken. Never written anew to pass.
    const reads = FX.direction!.scenes.map(
      (scene) => ({ shot: FX.shots.find((s) => s.key === scene.shotKey)!, brief: 'b', scene })
    );
    const read = {
      title: 'T',
      shots: reads.filter((r) => r.shot),
      words: FX.words,
      names: new Map<string,
      string>(),
      total: 3,
    };
    const was = {
      system: '6e830c118a1d0edd',
      ask: '19234cb46d9d8206',
      fixes: '20ce30407f4917b3',
      plain: 'ac348cac7a356dad',
      directorSystem: '1a59687e9543ee4b',
      director: 'f71d40020e0dc91d',
      kept: '7d1f534457256d74',
    };
    const now = (newStory: { newStory?: boolean }) => ({
      system: sha(choreographySystemPrompt(GUIDE, newStory.newStory)),
      ask: sha(choreographyPrompt({ ...ASK, ...newStory })),
      fixes: sha(choreographyPrompt({ ...ASK, fixes: FIXES, again: { why: 'rule', now: NOW }, ...newStory })),
      plain: sha(choreographyPrompt({ ...ASK, plan: null, ...newStory })),
      directorSystem: sha(directReviewSystemPrompt(newStory.newStory)),
      director: sha(directReviewPrompt({ ...read, ...newStory })),
      kept: sha(keyed(stagingTold({ ...TOLD, ...newStory }))),
    });
    expect(now({})).toEqual(was);
    expect(now({ newStory: false })).toEqual(was);
  });

  it('a channel without staging rules is told the same for a new story too', () => {
    expect([
      toldAsNew(OTHER, true),
      toldAsNew(GUIDE, true),
      toldAsNew(GUIDE, false),
      toldAsNew(GUIDE, undefined),
    ]).toEqual([false, true, false, false]);
    expect(choreographySystemPrompt(OTHER, true)).toBe(choreographySystemPrompt(OTHER));
    const ask = { ...ASK, guide: OTHER, fixes: FIXES };
    expect(
      choreographyPrompt({ ...ask, newStory: true, again: { why: 'rule', now: NOW } })
    ).toBe(choreographyPrompt(ask));
    const other = { ...TOLD, guide: OTHER };
    expect(keyed(stagingTold({ ...other, newStory: true }))).toBe(keyed(stagingTold(other)));
  });

  it("the suffix a new story's saved progress is under is the one story 2 is made with", () => {
    // Not to be raised once story 2 has rendered: its staging would be asked, and paid for, again.
    expect(NEW_STORY_SUFFIX).toBe('new-story-1');
  });
});

describe('KI-982: a new story', () => {
  const system = choreographySystemPrompt(GUIDE, true);

  it('each new rule is said once, and nothing else of the system prompt changed', () => {
    const rules = [STRESS_RULE, CARRY_ON_RULE, TABLES_RULE, POSE_REQUEST_RULE];
    for (const rule of rules) expect(times(system, rule)).toBe(1);
    const without = rules.reduce(
      (s, rule) => s.replace(`${rule}\n`, ''),
      system,
    );
    expect(without).toBe(choreographySystemPrompt(GUIDE));
    // A reveal is never a reason for a new, paid drawing.
    expect(STRESS_RULE).toContain('reacts with a pose they already have');
    // KI-983: the choreographer is told of a table what the art director, the painter and the builder have.
    expect(TABLES_RULE).toContain('code lays it on top');
    expect(TABLES_RULE).toContain('is drawn together with that table: say in their pose what lies on it');
    expect(TABLES_RULE).toContain('neither a table prop beside them nor a second copy');
  });

  it("what is stressed is the script's own words, where they are heard over the shot", () => {
    const e = (text: string) => ({ text, level: 'STRONG' as const });
    const rows: [string[], string[]][] = [
      [['glass', 'ladder'], ['glass', 'ladder']],
      [['gives way', 'Glass'], ['gives way', 'Glass']],
      // Heard over the block's other shot; not in this order; said twice; nothing to say.
      [['toolboxes', 'way gives', 'glass', 'glass', ' ', '...'], ['glass']],
      [[], []],
    ];
    for (const [emphasis, want] of rows) expect(stressedOver({ emphasis: emphasis.map(e) }, heard)).toEqual(want);
    expect(stressedOver({}, heard)).toEqual([]);
    expect(stressedOver({ emphasis: [e('glass')] }, [])).toEqual([]);
  });

  it('the camera, the stress and the voice are one line; an empty part leaves no label', () => {
    const glass = [{ text: 'glass', level: 'STRONG' as const }, { text: 'ladder', level: 'LIGHT' as const }];
    type Movement = ShotSpec['movement'];
    const m = (motion: Movement['motion'], note = '', intensity: Movement['intensity'] = 'LOW') => ({
      spec: { movement: { motion, intensity, note } },
    });
    const rows: [Parameters<typeof shot>[0], string | null][] = [
      [
        { ...m('PUSH_IN'), emphasis: glass, emotion: 'TENSE' },
        '  camera asked: push in; stressed: "glass", "ladder"; said: tense',
      ],
      [
        { ...m('PUSH_IN', 'quick punch-in on "sets down".', 'HIGH') },
        '  camera asked: push in, high: quick punch-in on "sets down"',
      ],
      [
        { ...m('STATIC', 'Locked frame; the shrug lands on dummy') },
        '  camera asked: Locked frame, the shrug lands on dummy',
      ],
      [{ ...m('STATIC'), emotion: 'SOMBER' }, '  said: somber'],
      [{ ...m(null), emphasis: glass }, '  stressed: "glass", "ladder"'],
      [{ ...m('STATIC'), emotion: 'NEUTRAL', emphasis: [] }, null],
      [{ ...m(null), emotion: null }, null],
      // Another picture is nothing the stage can show: the move stands, the note goes.
      ...[
        'Cutaway to the van',
        'cut away to the van',
        'Split screen: roof and street',
        'split-screen',
        'intercut with the van',
      ].map(
        (note): [Parameters<typeof shot>[0], string | null] => [m('PUSH_IN', note), '  camera asked: push in'],
      ),
      [m('STATIC', 'a split screen'), null],
    ];
    for (const [o, want] of rows) expect(askedLine(shot(o), heard), JSON.stringify(o)).toBe(want);
  });

  it('the line stands in the brief once, before the words heard; no other story has it', () => {
    const s = shot({ spec: { movement: { motion: 'PUSH_IN', intensity: 'LOW', note: '' } }, emotion: 'TENSE' });
    const subjects = new Map(FX.subjects.map((x) => [x.key, x]));
    const brief = shotBrief(s, FX.words, subjects, true, new Set(), true);
    expect(times(brief, 'camera asked:')).toBe(1);
    expect(brief.replace('  camera asked: push in; said: tense\n', '')).toBe(shotBrief(s, FX.words, subjects, true));
    expect(brief.indexOf('camera asked:')).toBeLessThan(brief.indexOf('words heard'));
  });

  it("a shot's key moves with its camera, stress, voice and purpose, and is of the brief the call is given", () => {
    const base = shot({ key: 'SH001' });
    const word = FX.words.find((w) => w.startMs >= base.startMs && w.endMs <= base.endMs)!.text;
    const keyOf = (s: ShotInput, newStory = true) => stagingTold({ ...TOLD, shots: [s], newStory }).ids.get('SH001')!;
    const asked = [
      shot({ key: 'SH001', spec: { movement: { motion: 'PUSH_IN', intensity: 'LOW', note: '' } } }),
      shot({ key: 'SH001', emphasis: [{ text: word, level: 'STRONG' }] }),
      shot({ key: 'SH001', emotion: 'TENSE' }),
    ];
    const keys = [base, ...asked].map((s) => keyOf(s));
    expect(new Set(keys).size).toBe(4);
    // Story 1's keys do not know of them.
    expect(new Set([base, ...asked].map((s) => keyOf(s, false))).size).toBe(1);
    expect(keyOf(shot({ key: 'SH001', spec: { purpose: 'Reveal the decoys' } }))).not.toBe(keys[0]);
    // What the key is made of is what the call says: the call holds each shot's brief whole.
    const subjects = new Map(FX.subjects.map((x) => [x.key, x]));
    const call = choreographyPrompt({ ...ASK, shots: asked.slice(0, 1), newStory: true });
    expect(call).toContain(shotBrief(asked[0]!, FX.words, subjects, true, new Set(), true));
    expect(call).toContain('camera asked: push in');
  });
});

describe('KI-982 (LOOK-2): a new story staged again', () => {
  const ask = (why: RestageWhy, now: ReadonlyMap<string, object> = NOW) => choreographyPrompt({
    ...ASK,
    fixes: FIXES,
    newStory: true,
    again: { why, now },
  });
  const head = (text: string) => text.slice(0, text.indexOf('\nVIDEO: '));

  it("each round's steps are asked for the round's own reason, whichever run of it a call is", () => {
    const rounds: [string, RestageWhy][] = [
      ['precheck', 'rule'],
      ['precheck2', 'rule-again'],
      ['ownset', 'not-drawn'],
      ['restage', 'look'],
    ];
    for (const [round, why] of rounds) expect([
      restageWhy(runStep(round, 0)),
      restageWhy(runStep(round, 3)),
    ]).toEqual([why, why]);
    expect([restageWhy(redirectStep(0)), restageWhy(redirectStep(2))]).toEqual(['director', 'director']);
    // A section's first staging: its shots were sent back with the last video.
    expect(restageWhy(undefined)).toBe('sent-back');
  });

  it('says truly why each round asks, and only a round whose scenes were drawn says they were', () => {
    const rows: [RestageWhy, RegExp][] = [
      ['sent-back', /^RE-STAGING: these shots of the last video were sent back with the notes below\./],
      ['director', /^RE-STAGING: the director read these shots as staged, before anything was drawn/],
      ['rule', /^RE-STAGING: as staged, and before anything is rendered, these shots break a rule of the stage/],
      ['rule-again', /^RE-STAGING: this staging broke the rule, do not repeat it\./],
      ['not-drawn', /^RE-STAGING: a place or a thing these shots were staged with could not be drawn/],
      ['look', /^RE-STAGING: pictures of these shots were judged below the bar/],
    ];
    for (const [why, first] of rows) expect(ask(why)).toMatch(first);
    for (const [why] of rows) expect(ask(why)).not.toContain('these shots were rendered and judged below the bar');
  });

  it('shows each shot the staging it has; asks for what the notes need alone, or (again) for another way', () => {
    for (const why of ['sent-back', 'director', 'rule', 'not-drawn', 'look'] as const) {
      const said = head(ask(why));
      expect(said).toContain('- SH001: closer; the bell\n  staged now: {"set":"market-square"}');
      expect(times(said, 'Change only what the notes need and keep everything else as it is')).toBe(1);
      expect(said).not.toContain('Stage the shot another way');
    }
    const again = head(ask('rule-again'));
    expect(again).toContain('staged now: {"set":"market-square"}');
    expect(again).toContain('Stage the shot another way');
    expect(again).not.toMatch(/keep everything else/i);
  });

  it('the rounds that read the scenes as built say so of their figures; the director does not', () => {
    const note = 'Code moves people a little for spacing';
    expect((['rule', 'rule-again', 'look'] as const).map((w) => times(ask(w), note))).toEqual([1, 1, 1]);
    expect((['sent-back', 'director', 'not-drawn'] as const).map((w) => times(ask(w), note))).toEqual([0, 0, 0]);
  });

  it("a call is told its own shots' notes alone; a shot with no staging to show is staged from its brief", () => {
    expect(head(ask('rule'))).not.toContain('SH999');
    const none = head(ask('sent-back', new Map()));
    expect(none).toContain('Stage them so that each note is met.\n- SH001: closer; the bell');
    for (const said of [
      'staged now',
      'the staging it has now',
      'keep everything else',
    ]) expect(none).not.toContain(said);
    // No notes for its shots, no head.
    expect(choreographyPrompt({ ...ASK, newStory: true, fixes: new Map([['SH999', ['x']]]) })).toMatch(/^VIDEO: /);
    expect(choreographyPrompt({ ...ASK, newStory: true, fixes: new Map() })).toMatch(/^VIDEO: /);
  });

  it('a shot whose place cannot be used is told to take another, once; the round that says why says it itself', () => {
    const placeless = new Set(['SH001', 'SH999']);
    const said = (why: RestageWhy, gone?: ReadonlySet<string>) => {
      const again = { why, now: NOW, ...(gone ? { placeless: gone } : {}) };
      return head(choreographyPrompt({ ...ASK, fixes: FIXES, newStory: true, again }));
    };
    const line = 'its set is left out of that: it cannot be used now. Choose a set of the cast list for it';
    for (const why of ['director', 'rule', 'rule-again', 'look'] as const) {
      expect(said(why, placeless)).toContain(`staged now: {"set":"market-square"}\n  ${line}`);
      expect(times(said(why, placeless), line)).toBe(1);
      expect(said(why)).not.toContain(line);
    }
    expect(said('not-drawn', placeless)).not.toContain(line);
  });

  it("what a shot staged again adds is inside the estimate's allowance, and not far under it", () => {
    const now = new Map(FX.direction!.scenes.map((s) => [s.shotKey, s]));
    const fixes = new Map(FX.shots.map((s) => [
      s.key,
      [
        'PEOPLE: nobody is on screen for most of the shot: put a person of the story in it, doing what is told',
        'ALREADY ASKED OF THIS SHOT, still to be kept: the baker turns to the square on "danced" and the camera ' +
          'comes in on her; the onlookers stand on one side of the dancer, not in a row with her',
      ],
    ]));
    const plain = choreographyPrompt({ ...ASK, newStory: true }).length;
    const again = choreographyPrompt({ ...ASK, newStory: true, fixes, again: { why: 'rule', now } }).length;
    const each = (again - plain) / FX.shots.length;
    expect(each).toBeLessThanOrEqual(RESTAGED_CHARS_PER_SHOT);
    expect(each).toBeGreaterThan(RESTAGED_CHARS_PER_SHOT * 0.7);
  });

  it('a staging is shown whole but for what says nothing; that a danger is not known of is said', () => {
    const actor = {
      id: 'a1',
      character: 'the-clerk',
      subjectKey: null,
      x: 0.5,
      height: 0.6,
      flip: false,
      exit: null,
      poses: [{ pose: 'neutral', at: 'w1' }],
      talk: [],
      hops: [],
    };
    const scene = {
      shotKey: 'SH001',
      set: null,
      colour: null,
      actors: [actor],
      props: [{ id: 'p1', prop: 'bomb', danger: false, x: 0 }],
      camera: [],
      sound: { ambience: 'room', effects: [] },
    };
    expect(JSON.parse(stagingShown(scene))).toEqual({
      actors: [{ id: 'a1', character: 'the-clerk', x: 0.5, height: 0.6, poses: [{ pose: 'neutral', at: 'w1' }] }],
      props: [{ id: 'p1', prop: 'bomb', danger: false, x: 0 }],
      sound: { ambience: 'room' },
    });
    expect(stagingShown({})).toBe('{}');
  });
});
