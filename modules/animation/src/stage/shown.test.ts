import { RenderStageParams, type StageActor, type StagePose, type StageProp, type StagePropKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SEEN_SCALE } from './prop-cuts.ts';
import { storyTag, untagged } from './story-keys.ts';
import { SHOWN_GRACE_MS, SHOWN_HEAD_AT, SHOWN_NAMED, SHOWN_RESTAGE_MAX, SHOWN_SHOT_STEP_MS, SHOWN_WORD_STEP_MS, shownCheck, shownFixes, shownFlags, wordsAsked, type ShownFlag, type ShownInput, type ShownReport, type ShownScene, type ShownShot, type ShownSubject } from './shown.ts';
import type { CastPlanCharacter, StageWord } from './types.ts';

/**
 * Said and shown (SHOWN-1, KI-901): what a shot's words name and what its brief asks for is in the picture. Story 1's
 * owner heard "billion" over a shot with no cash in it: the brief asked for a tag reading the depot's total, the
 * channel draws no words, and nothing was drawn in the tag's place. No coded check flagged a named thing that is
 * absent.
 */

const MS = 8000;
const SET = 'cast/sets/set-depot.png';
const CASH = 'sack-of-cash';

const pose = (character: string, name: string, atMs = 0): StagePose => ({ atMs, sprite: `cast/characters/${character}/${name}.png` });
const actor = (character: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id: character, poses: [pose(character, 'base')], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.8, ...o });
const prop = (name: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id: `p-${name}`, sprite: `cast/props/${name}.png`, height: 0.2, keys: [key(0, x)], arc: 0, zIndex: 30, ...o });
const stage = (actors: StageActor[], props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: SET, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const built = (id: string, params: RenderStageParams, o: Partial<ShownScene> = {}): ShownScene => ({ id, shotKey: id, template: 'stage', startMs: 0, endMs: MS, params, ...o });
/** Narration words, each as [text, start, end] on the narration clock. */
const said = (...words: [string, number, number][]): StageWord[] => words.map(([text, startMs, endMs], i) => ({ id: `w${i}`, text, startMs, endMs }));
const shot = (id: string, mustShow: string[], o: { objects?: string[]; subjects?: [string, string][] } = {}): ShownShot => ({
  key: id,
  spec: { mustShow: mustShow.map((detail) => ({ detail })), objects: (o.objects ?? []).map((name) => ({ name })) },
  subjects: (o.subjects ?? []).map(([subjectKey, role]) => ({ subjectKey, detail: { role } })),
});
const person = (subjectKey: string, name: string): ShownSubject => ({ key: subjectKey, spec: { kind: 'CHARACTER', name } });
const thing = (name: string, description = '') => ({ key: name, name: name.replace(/-/g, ' '), description, reuse: false, sizeVsPerson: 0.3 });
const place = (name: string, description = '') => ({ key: name, name: name.replace(/-/g, ' '), description, reuse: false, shots: [] });
const cast = (character: string, subjectKey: string | null, o: Partial<CastPlanCharacter> = {}): CastPlanCharacter => ({ key: character, name: character.replace(/-/g, ' '), subjectKey, basis: 'GENERIC', reuse: false, description: '', costume: '', features: '', role: '', genericFigure: null, group: null, ...o });
const plan = (o: Partial<ShownInput['plan']> = {}): ShownInput['plan'] => ({ characters: [], props: [], sets: [], ...o });
/** The check over scenes timed as the narration is, on a channel that draws no words, unless told otherwise. */
const check = (o: Partial<ShownInput> & Pick<ShownInput, 'scenes' | 'shots'>): ShownReport =>
  shownFlags({ clock: o.scenes.map((s) => ({ id: s.id, startMs: s.startMs, endMs: s.endMs })), words: [], subjects: [], plan: plan(), links: new Map(), wordless: true, ...o });
const kinds = (r: ShownReport) => r.flags.map((f) => f.kind);

describe('the founding case: an amount asked for in written words (KI-901)', () => {
  // Story 1's SH063 as its fourth render staged it: the brief asks for a tag, the narration says "billion", and the
  // robbers stare up with open sacks at nothing.
  const robbers = actor('robber', 0.5, { poses: [pose('robber', 'crane-up-open-sack'), pose('robber', 'staring-up-sack', 1500)] });
  const words = said(['And', 0, 200], ['look', 250, 450], ['at', 500, 600], ['that', 650, 850], ['billion.', 900, 1400]);
  const shots = [shot('SH063', ['Tag reading depot total, not haul'])];
  const cashPlan = plan({ props: [thing(CASH)] });

  it('a shot asked only in written words, on a channel that draws none, with nothing drawn in their place: WORDS', () => {
    const r = check({ scenes: [built('SH063', stage([robbers], []))], shots, words, plan: cashPlan });
    expect(r.flags).toEqual([
      {
        scene: 'SH063',
        shotKey: 'SH063',
        kind: 'WORDS',
        what: '"Tag reading depot total, not haul"',
        empty: false,
        detail: 'SH063: asked only in written words ("Tag reading depot total, not haul"), which this channel does not draw, and nothing is drawn in their place',
      },
    ]);
    expect(r.asked).toEqual({ things: 0, people: 0, wordsOnly: 1 });
  });

  it('the same with a sack of cash in view: something stands in for the words', () => {
    const r = check({ scenes: [built('SH063', stage([robbers], [prop(CASH, 0.3)]))], shots, words, plan: cashPlan });
    expect(r.flags).toEqual([]);
    expect(r.asked.wordsOnly).toBe(1);
  });

  it('a piece cut from the set is the set, not something drawn in the words\' place', () => {
    const r = check({ scenes: [built('SH063', stage([robbers], [prop('cash-cage-door', 0.3, { piece: true })]))], shots, words, plan: cashPlan });
    expect(kinds(r)).toEqual(['WORDS']);
  });

  it('the same on a channel that draws words: not asked', () => {
    const r = check({ scenes: [built('SH063', stage([robbers], []))], shots, words, plan: cashPlan, wordless: false });
    expect(r.flags).toEqual([]);
    expect(r.asked.wordsOnly).toBe(0);
  });

  it('a pose drawing that carries a word of the brief stands in too; the neutral drawing and any other pose do not', () => {
    const holding = actor('robber', 0.5, { poses: [pose('robber', 'base'), pose('robber', 'holding-price-tag', 1500)] });
    expect(check({ scenes: [built('SH063', stage([holding], []))], shots, words, plan: cashPlan }).flags).toEqual([]);
    expect(kinds(check({ scenes: [built('SH063', stage([actor('robber', 0.5)], []))], shots, words, plan: cashPlan }))).toEqual(['WORDS']);
  });
});

describe('a person the words name', () => {
  const GUARD = person('CS10', 'the security guard');
  const guardPlan = plan({ characters: [cast('security-guard', 'CS10')] });
  const words = said(['The', 700, 900], ['guard', 1000, 1400], ['waits.', 1500, 1900]);
  const listed = [shot('SH010', [], { subjects: [['CS10', 'PRIMARY']] })];
  const empty = built('SH010', stage([], []));

  it('named in passing, not listed for the shot: not asked', () => {
    const r = check({ scenes: [empty], shots: [shot('SH010', [])], subjects: [GUARD], words, plan: guardPlan });
    expect([r.flags, r.asked.people, r.uncast]).toEqual([[], 0, 0]);
  });

  it('listed as BACKGROUND: not asked', () => {
    const r = check({ scenes: [empty], shots: [shot('SH010', [], { subjects: [['CS10', 'BACKGROUND']] })], subjects: [GUARD], words, plan: guardPlan });
    expect([r.flags, r.asked.people, r.uncast]).toEqual([[], 0, 0]);
  });

  it('someone the video never shows: not asked', () => {
    const r = check({ scenes: [empty], shots: listed, subjects: [GUARD], words, plan: { ...guardPlan, unseen: [{ subjectKey: 'CS10', name: 'the security guard', why: 'a private person', characters: [] }] } });
    expect([r.flags, r.asked.people, r.uncast]).toEqual([[], 0, 0]);
  });

  it('listed, with no player in the plan or the answer: counted uncast, never flagged', () => {
    const r = check({ scenes: [empty], shots: listed, subjects: [GUARD], words });
    expect([r.flags, r.asked.people, r.uncast]).toEqual([[], 0, 1]);
  });

  it('listed and on stage on the word: in the picture', () => {
    const r = check({ scenes: [built('SH010', stage([actor('security-guard', 0.5)], []))], shots: listed, subjects: [GUARD], words, plan: guardPlan });
    expect([r.flags, r.asked.people, r.uncast]).toEqual([[], 1, 0]);
  });

  it('their player comes on after the word: PERSON past the grace, in the picture inside it', () => {
    const entering = (atMs: number) => built('SH010', stage([actor('security-guard', 0.5, { enter: { atMs, from: 'left' } })], []));
    const late = check({ scenes: [entering(1400 + SHOWN_GRACE_MS + 100)], shots: listed, subjects: [GUARD], words, plan: guardPlan });
    expect(late.flags).toEqual([
      { scene: 'SH010', shotKey: 'SH010', kind: 'PERSON', what: 'the security guard', word: 'guard', ms: 1000, empty: false, detail: 'SH010: "guard" is heard at 1.0 s and the security guard (security-guard) is in the scene but not in the picture then' },
    ]);
    expect(check({ scenes: [entering(1400 + SHOWN_GRACE_MS - 100)], shots: listed, subjects: [GUARD], words, plan: guardPlan }).flags).toEqual([]);
  });

  it('their player is not in the scene at all, or has left before the word: PERSON', () => {
    const absent = check({ scenes: [empty], shots: listed, subjects: [GUARD], words, plan: guardPlan });
    expect(absent.flags.map((f) => f.detail)).toEqual(['SH010: "guard" is heard at 1.0 s and the security guard (security-guard) is not in the scene']);
    const gone = built('SH010', stage([actor('security-guard', 0.5, { exit: { atMs: 800, to: 'left' } })], []));
    expect(kinds(check({ scenes: [gone], shots: listed, subjects: [GUARD], words, plan: guardPlan }))).toEqual(['PERSON']);
  });

  it('their player stands outside what the camera shows on the word: PERSON', () => {
    const pushedIn = { camera: { keys: [{ atMs: 0, zoom: 2, x: 0.25, y: 0, ease: 'smooth' as const }] } };
    const off = built('SH010', stage([actor('security-guard', 0.1)], [], pushedIn));
    const on = built('SH010', stage([actor('security-guard', 0.8)], [], pushedIn));
    expect(kinds(check({ scenes: [off], shots: listed, subjects: [GUARD], words, plan: guardPlan }))).toEqual(['PERSON']);
    expect(check({ scenes: [on], shots: listed, subjects: [GUARD], words, plan: guardPlan }).flags).toEqual([]);
  });

  it('any member of the cast for them is a player, and someone who also plays them is where no one is cast for them', () => {
    const second = built('SH010', stage([actor('security-guard-2', 0.5)], []));
    expect(check({ scenes: [second], shots: listed, subjects: [GUARD], words, plan: plan({ characters: [cast('security-guard-1', 'CS10')] }) }).flags).toEqual([]);
    const doubling = plan({ characters: [cast('night-porter', 'CS11', { alsoPlays: ['CS10'] })] });
    const r = check({ scenes: [built('SH010', stage([actor('night-porter', 0.5)], []))], shots: listed, subjects: [GUARD], words, plan: doubling });
    expect([r.flags, r.asked.people, r.uncast]).toEqual([[], 1, 0]);
  });

  it("who plays whom comes from the choreographer's answer too: a person with no player in the plan is judged, not uncast", () => {
    const officers = person('CS20', 'Task-force officers');
    const shots = [shot('SH019', [], { subjects: [['CS20', 'SECONDARY']] })];
    const heard = said(['Task-force', 300, 800], ['officers', 1000, 1400]);
    const links = new Map([['SH019', new Map([['rkp-officer-2', new Set(['CS20'])]])]]);
    const staged = check({ scenes: [built('SH019', stage([actor('rkp-officer-2', 0.5)], []))], shots, subjects: [officers], words: heard, links });
    expect([staged.flags, staged.asked.people, staged.uncast]).toEqual([[], 1, 0]);
    // The same answer in another shot says nothing of this one.
    const elsewhere = check({ scenes: [built('SH019', stage([actor('rkp-officer-2', 0.5)], []))], shots, subjects: [officers], words: heard, links: new Map([['SH020', links.get('SH019')!]]) });
    expect([elsewhere.flags, elsewhere.asked.people, elsewhere.uncast]).toEqual([[], 0, 1]);
    const late = check({ scenes: [built('SH019', stage([actor('rkp-officer-2', 0.5, { enter: { atMs: 2000, from: 'right' } })], []))], shots, subjects: [officers], words: heard, links });
    expect(kinds(late)).toEqual(['PERSON']);
  });

  it('the words are timed on the narration clock, not by where a title scene pushed the built scene', () => {
    const scenes = [built('SH010', stage([actor('security-guard', 0.5, { enter: { atMs: 2000, from: 'left' } })], []), { startMs: 3000, endMs: 3000 + MS })];
    const r = check({ scenes, clock: [{ id: 'SH010', startMs: 0, endMs: MS }], shots: listed, subjects: [GUARD], words, plan: guardPlan });
    expect(r.flags.map((f) => [f.kind, f.word, f.ms])).toEqual([['PERSON', 'guard', 1000]]);
  });
});

describe('a thing the words name', () => {
  const HELI = 'the-abandoned-helicopter';
  const CREWS = person('CS02', 'the police helicopter crews at Myttinge');
  const crewPlan = plan({ props: [thing(HELI)], characters: [cast('the-police-helicopter-crews-at-myttinge-1', 'CS02')] });

  it("a word inside a listed person's longer name is theirs, not the thing's: guarded, no flag", () => {
    const words = said(['The', 0, 150], ['police', 200, 500], ['helicopter', 550, 1000], ['crews', 1050, 1400], ['wait.', 1450, 1800]);
    const shots = [shot('SH001', ['The abandoned helicopter at the forest edge'], { subjects: [['CS02', 'PRIMARY']] })];
    const scenes = [built('SH001', stage([actor('the-police-helicopter-crews-at-myttinge-1', 0.5)], [prop(HELI, 0.3)]))];
    const r = check({ scenes, shots, subjects: [CREWS], words, plan: crewPlan });
    expect([r.flags, r.guarded, r.asked.people]).toEqual([[], 1, 1]);
    // Without the longer name round it, the same word asks for the thing.
    const plain = said(['The', 0, 150], ['helicopter', 550, 1000], ['waits.', 1450, 1800]);
    const gone = check({ scenes: [built('SH001', stage([actor('the-police-helicopter-crews-at-myttinge-1', 0.5)], []))], shots, subjects: [CREWS], words: plain, plan: crewPlan });
    expect([kinds(gone), gone.guarded]).toEqual([['ABSENT'], 0]);
    expect(gone.flags[0]).toMatchObject({ what: HELI, word: 'helicopter', ms: 550, detail: `SH001: "helicopter" is heard at 0.6 s and ${HELI} is not in the scene` });
  });

  it("a brief's item that names the person by their longer name does not plan the thing either", () => {
    const shots = [shot('SH001', ['The police helicopter crews by the shut door'])];
    const r = check({ scenes: [built('SH001', stage([], []))], shots, subjects: [CREWS], plan: crewPlan });
    expect([r.flags, r.asked.things]).toEqual([[], 0]);
  });

  it("a thing heard that the shot's must-show and objects do not name: unplanned, no flag", () => {
    const words = said(['Then', 0, 300], ['the', 350, 450], ['sledgehammer.', 500, 1200]);
    const scenes = [built('SH030', stage([], []))];
    const r = check({ scenes, shots: [shot('SH030', ['Two robbers on the roof'])], words, plan: plan({ props: [thing('sledgehammer')] }) });
    expect([r.flags, r.unplanned, r.asked.things]).toEqual([[], 1, 0]);
    // Named by the shot's objects, it is planned: asked on its word.
    const planned = check({ scenes, shots: [shot('SH030', ['Two robbers on the roof'], { objects: ['A sledgehammer'] })], words, plan: plan({ props: [thing('sledgehammer')] }) });
    expect([kinds(planned), planned.unplanned, planned.asked.things]).toEqual([['ABSENT'], 0, 1]);
  });

  it("a thing the set's own words name is shown by the set, with no prop", () => {
    const words = said(['Down', 0, 300], ['the', 350, 450], ['ladder.', 500, 1000]);
    const shots = [shot('SH034', ['A ladder down through the skylight'])];
    const sets = [place('set-depot', 'A flat roof with a glass skylight and a long ladder against the wall')];
    const r = check({ scenes: [built('SH034', stage([], []))], shots, words, plan: plan({ props: [thing('long-ladder')], sets }) });
    expect([r.flags, r.asked.things]).toEqual([[], 1]);
    expect(kinds(check({ scenes: [built('SH034', stage([], []))], shots, words, plan: plan({ props: [thing('long-ladder')], sets: [place('set-depot', 'A flat roof')] }) }))).toEqual(['ABSENT']);
  });

  it('the set shows what it names all through the shot, whatever pose came and went before the word', () => {
    const words = said(['the', 6000, 6200], ['ladder.', 6300, 6700]);
    const shots = [shot('SH034', ['A ladder down through the skylight'])];
    const climbing = actor('robber', 0.5, { poses: [pose('robber', 'base'), pose('robber', 'climbing-ladder', 400), pose('robber', 'crouching', 2000)] });
    const painted = plan({ props: [thing('long-ladder')], sets: [place('set-depot', 'A flat roof with a long ladder against the wall')] });
    expect(check({ scenes: [built('SH034', stage([climbing], []))], shots, words, plan: painted }).flags).toEqual([]);
    // Without the set's ladder the same staging is off its word.
    expect(kinds(check({ scenes: [built('SH034', stage([climbing], []))], shots, words, plan: plan({ props: [thing('long-ladder')] }) }))).toEqual(['OFF-WORD']);
  });

  it('a word that ends a joined word is the same word: a hammer is asked of a sledgehammer pose', () => {
    const words = said(['One', 0, 300], ['hammer', 400, 900], ['blow.', 950, 1300]);
    const shots = [shot('SH031', ['A hammer swung at the glass'])];
    const swinging = actor('robber', 0.5, { poses: [pose('robber', 'base'), pose('robber', 'swinging-sledgehammer', 200)] });
    expect(check({ scenes: [built('SH031', stage([swinging], []))], shots, words, plan: plan({ props: [thing('claw-hammer')] }) }).flags).toEqual([]);
  });

  it('a doing word that ends like a thing, or a word that only rhymes with it, is not the thing', () => {
    // Most pose drawings are named for what someone does: "walking" is no king, "entering" no ring. And "sprocket"
    // is no rocket.
    const asked = (name: string, item: string, poseName: string) =>
      kinds(check({ scenes: [built('SH020', stage([actor('herald', 0.5, { poses: [pose('herald', 'base'), pose('herald', poseName, 200)] })], []))], shots: [shot('SH020', [item])], plan: plan({ props: [thing(name)] }) }));
    expect(asked('king-crown', "The king's crown on a cushion", 'walking')).toEqual(['ABSENT']);
    expect(asked('signet-ring', 'A signet ring pressed into wax', 'entering')).toEqual(['ABSENT']);
    expect(asked('rocket', 'The rocket on the pad', 'holding-sprocket')).toEqual(['ABSENT']);
    expect(asked('desk-lamp', 'A lamp on the desk', 'holding-clamp')).toEqual(['ABSENT']);
    // An ending of three letters joins nothing: too many words end in one.
    expect(asked('cash-box', 'The cash box on the counter', 'holding-toolbox')).toEqual(['ABSENT']);
    // The thing's own word in the pose's name still shows it.
    expect(asked('king-crown', "The king's crown on a cushion", 'lifting-crown')).toEqual([]);
    expect(asked('signet-ring', 'A signet ring pressed into wax', 'pressing-ring')).toEqual([]);
  });

  it('a large thing is shown by another drawing of its kind', () => {
    const words = said(['The', 0, 150], ['JetRanger', 200, 900], ['lifts.', 950, 1400]);
    const shots = [shot('SH006', ['The stolen Bell 206 JetRanger flying over the city'])];
    const things = plan({ props: [thing('the-abandoned-bell-206-jetranger'), thing('police-helicopter')] });
    expect(check({ scenes: [built('SH006', stage([], [prop('police-helicopter', 0.5)]))], shots, words, plan: things }).flags).toEqual([]);
    expect(kinds(check({ scenes: [built('SH006', stage([], [prop('sack-of-cash', 0.5)]))], shots, words, plan: things }))).toEqual(['ABSENT']);
  });

  it("riding in a thought bubble or a close-up's circle, in view on the word: in the picture", () => {
    const words = said(['A', 0, 100], ['sack', 200, 600], ['of', 650, 750], ['cash.', 800, 1300]);
    const shots = [shot('SH060', ['A sack of cash in his thoughts'])];
    const bubble = { id: 'bubble', kind: 'bubble' as const, x: 0.6, y: 0.3, w: 0.3, h: 0.3, atMs: 0, rotationKeys: [], zIndex: 20 };
    const scenes = [built('SH060', stage([actor('robber', 0.4)], [prop(CASH, 0.6, { keys: [key(0, 0.6, { y: 0.3 })], attachTo: 'bubble' })], { shapes: [bubble] }))];
    expect(check({ scenes, shots, words, plan: plan({ props: [thing(CASH)] }) }).flags).toEqual([]);
  });

  it('what rides in a bubble is drawn only while the bubble shows: one that opens after the word, or has closed, is OFF-WORD', () => {
    // The renderer draws a prop riding on a shape only from the shape's start to its end (KI-806).
    const words = said(['A', 0, 100], ['sack', 200, 600], ['of', 650, 750], ['cash.', 800, 1300]);
    const shots = [shot('SH060', ['A sack of cash in his thoughts'])];
    const riding = prop(CASH, 0.6, { keys: [key(0, 0.6, { y: 0.3 })], attachTo: 'bubble' });
    const bubble = (atMs: number, untilMs?: number) => ({ id: 'bubble', kind: 'bubble' as const, x: 0.6, y: 0.3, w: 0.3, h: 0.3, atMs, ...(untilMs !== undefined ? { untilMs } : {}), rotationKeys: [], zIndex: 20 });
    const staged = (atMs: number, untilMs?: number) => check({ scenes: [built('SH060', stage([actor('robber', 0.4)], [riding], { shapes: [bubble(atMs, untilMs)] }))], shots, words, plan: plan({ props: [thing(CASH)] }) });
    expect(staged(3000).flags.map((f) => f.detail)).toEqual(['SH060: "sack" is heard at 0.2 s and sack-of-cash is in the scene but not in the picture then (seen at 3.0 s)']);
    expect(kinds(staged(0, 150))).toEqual(['OFF-WORD']);
    // Open inside the word's grace, it is on its word.
    expect(staged(600 + SHOWN_GRACE_MS - 100).flags).toEqual([]);
  });

  it('a picture in a bubble stands in for written words only if its bubble opens inside the shot', () => {
    const shots = [shot('SH063', ['Tag reading depot total, not haul'])];
    const riding = prop(CASH, 0.6, { keys: [key(0, 0.6, { y: 0.3 })], attachTo: 'bubble' });
    const bubble = (atMs: number, untilMs?: number) => ({ id: 'bubble', kind: 'bubble' as const, x: 0.6, y: 0.3, w: 0.3, h: 0.3, atMs, ...(untilMs !== undefined ? { untilMs } : {}), rotationKeys: [], zIndex: 20 });
    const staged = (sceneMs: number, atMs: number) => check({ scenes: [built('SH063', stage([], [riding], { shapes: [bubble(atMs)] }), { endMs: sceneMs })], shots, plan: plan({ props: [thing(CASH)] }) });
    // Its bubble opens inside the shot: something is drawn in the words' place. It would open after the shot's
    // end: nothing is.
    expect(staged(MS, 3000).flags).toEqual([]);
    expect(kinds(staged(2000, 3000))).toEqual(['WORDS']);
  });

  it('two drawings that share a name word: the word that names one of them asks for that one, in either order', () => {
    // "launch" names the tower and the button; a pose named for the button answers "launch", never "tower".
    const things = plan({ props: [thing('launch-tower'), thing('launch-button')] });
    const pressing = built('SH070', stage([actor('engineer', 0.5, { poses: [pose('engineer', 'base'), pose('engineer', 'pressing-button', 200)] })], []));
    for (const item of ['The launch tower at dawn', 'The tower, hours before launch']) {
      const r = check({ scenes: [pressing], shots: [shot('SH070', [item])], plan: things });
      expect([r.flags.map((f) => f.detail), r.asked.things]).toEqual([[`SH070: must show "${item}" and launch-tower is never in the picture`], 1]);
    }
    // Heard too: "launch" is answered on its word, and "tower" is still asked on its own.
    const words = said(['The', 0, 200], ['launch', 1000, 1400], ['tower', 2000, 2400], ['waits.', 2500, 2900]);
    const heard = check({ scenes: [pressing], shots: [shot('SH070', ['The launch tower at dawn'])], words, plan: things });
    expect(heard.flags.map((f) => [f.kind, f.what, f.word])).toEqual([['ABSENT', 'launch-tower', 'tower']]);
    // With the tower itself in the picture both questions are answered: the general word's, then the tower's own.
    const there = check({ scenes: [built('SH070', stage([], [prop('launch-tower', 0.5)]))], shots: [shot('SH070', ['The launch tower at dawn'])], words, plan: things });
    expect([there.flags, there.asked.things]).toEqual([[], 2]);
  });

  it('a piece cut from the set is never the thing', () => {
    const words = said(['The', 0, 150], ['counter.', 200, 800]);
    const shots = [shot('SH050', ['The counter where he ordered'])];
    const scenes = [built('SH050', stage([], [prop('fast-food-counter', 0.5, { piece: true })]))];
    const r = check({ scenes, shots, words, plan: plan({ props: [thing('fast-food-counter')] }) });
    expect(r.flags.map((f) => f.detail)).toEqual(['SH050: "counter" is heard at 0.2 s and fast-food-counter is not in the scene']);
  });

  it('drawn too small to see, or outside what the camera shows, on the word: OFF-WORD', () => {
    const words = said(['The', 0, 150], ['cash.', 1000, 1400]);
    const shots = [shot('SH061', ['A sack of cash on the floor'])];
    const things = plan({ props: [thing(CASH)] });
    const tiny = built('SH061', stage([], [prop(CASH, 0.5, { keys: [key(0, 0.5, { scale: SEEN_SCALE / 2 })] })]));
    expect(check({ scenes: [tiny], shots, words, plan: things }).flags.map((f) => [f.kind, f.detail])).toEqual([
      ['OFF-WORD', 'SH061: "cash" is heard at 1.0 s and sack-of-cash is in the scene but not in the picture then (it is never in the picture)'],
    ]);
    const pushedIn = { camera: { keys: [{ atMs: 0, zoom: 2, x: 0.25, y: 0, ease: 'smooth' as const }] } };
    // Pushed in twice on the right half, the camera shows x 0.5 to 1 and y 0.25 to 0.75 of the set.
    const sackAt = (x: number) => prop(CASH, x, { keys: [key(0, x, { y: 0.6 })] });
    expect(kinds(check({ scenes: [built('SH061', stage([], [sackAt(0.1)], pushedIn))], shots, words, plan: things }))).toEqual(['OFF-WORD']);
    expect(check({ scenes: [built('SH061', stage([], [sackAt(0.8)], pushedIn))], shots, words, plan: things }).flags).toEqual([]);
  });

  it("LIMIT, not tested in this version: a thing in view where the narrator's large cut-in stands still counts as shown", () => {
    // The check reads the stage, not the narrator's plan: whether his cut-in covers the thing is not asked.
    const words = said(['The', 0, 150], ['cash.', 1000, 1400]);
    const scenes = [built('SH061', stage([], [prop(CASH, 0.2)]))];
    expect(check({ scenes, shots: [shot('SH061', ['A sack of cash on the floor'])], words, plan: plan({ props: [thing(CASH)] }) }).flags).toEqual([]);
  });

  it('once a drawing a shot: a thing named twice is asked on its first word only', () => {
    const words = said(['Cash,', 1000, 1400], ['more', 3000, 3300], ['cash.', 5000, 5400]);
    const shots = [shot('SH061', ['A sack of cash on the floor'])];
    const leaving = built('SH061', stage([], [prop(CASH, 0.5, { keys: [key(0, 0.5), key(2500, 0.5), key(2600, 0.5, { scale: 0 })] })]));
    const r = check({ scenes: [leaving], shots, words, plan: plan({ props: [thing(CASH)] }) });
    expect([r.flags, r.asked.things]).toEqual([[], 1]);
  });
});

describe('a thing the brief asks for that no word names (a pronoun)', () => {
  const words = said(['They', 0, 300], ['haul', 350, 700], ['it', 750, 850], ['out.', 900, 1300]);
  const shots = [shot('SH064', ['Sacks of cash hauled up the ladder'])];
  const things = plan({ props: [thing(CASH)] });

  it('in the picture at any time in the shot: shown', () => {
    const lateOn = built('SH064', stage([], [prop(CASH, 0.5, { keys: [key(5000, 0.5)] })]));
    const r = check({ scenes: [lateOn], shots, words, plan: things });
    expect([r.flags, r.asked.things]).toEqual([[], 1]);
  });

  it('a pose drawing named for it shows it', () => {
    const hauling = actor('robber', 0.5, { poses: [pose('robber', 'base'), pose('robber', 'hauling-sack', 400)] });
    expect(check({ scenes: [built('SH064', stage([hauling], []))], shots, words, plan: things }).flags).toEqual([]);
  });

  it('not in it: ABSENT, with no word and no time', () => {
    const r = check({ scenes: [built('SH064', stage([actor('robber', 0.5)], []))], shots, words, plan: things });
    expect(r.flags).toEqual([{ scene: 'SH064', shotKey: 'SH064', kind: 'ABSENT', what: CASH, empty: false, detail: 'SH064: must show "Sacks of cash hauled up the ladder" and sack-of-cash is never in the picture' }]);
    expect(r.flags[0]).not.toHaveProperty('word');
    expect(r.flags[0]).not.toHaveProperty('ms');
  });

  it('a scene the clock does not know has no heard words: only its brief is asked', () => {
    const r = check({ scenes: [built('SH064', stage([actor('robber', 0.5)], []))], clock: [], shots, words: said(['cash.', 1000, 1400]), plan: things });
    expect(r.flags.map((f) => [f.kind, f.word])).toEqual([['ABSENT', undefined]]);
  });

  it('the neutral drawing is a file name, not a word for a thing', () => {
    const shotsOfBase = [shot('SH070', ['The airbase map on the table'])];
    const r = check({ scenes: [built('SH070', stage([actor('officer', 0.5)], []))], shots: shotsOfBase, plan: plan({ props: [thing('airbase-map')] }) });
    expect(kinds(r)).toEqual(['ABSENT']);
  });

  it('only stage scenes of a storyboard shot are read', () => {
    const scenes = [built('title', stage([], []), { shotKey: null }), built('SH064', {} as RenderStageParams, { template: 'map' }), built('SH999', stage([], []))];
    const r = check({ scenes, shots, words, plan: things });
    expect([r.flags, r.asked.things]).toEqual([[], 0]);
  });

  it('a shot left empty is marked: the narrator presents it', () => {
    const r = check({ scenes: [built('SH064', stage([], []))], shots, words, plan: things });
    expect(r.flags.map((f) => [f.kind, f.empty])).toEqual([['ABSENT', true]]);
  });
});

describe('on its word: OFF-WORD', () => {
  const shots = [shot('SH109', ['Sacks of cash hauled to the helicopter'])];
  const things = plan({ props: [thing(CASH)] });

  it('a pose named for the thing early in the shot, another by the time the word is heard', () => {
    // Story 1's SH109: the sack is hauled as the shot opens and "cash" is heard six seconds later, aboard.
    const robber = actor('robber', 0.5, { poses: [pose('robber', 'base'), pose('robber', 'hauling-sack', 400), pose('robber', 'climbing-aboard', 2000)] });
    const r = check({ scenes: [built('SH109', stage([robber], []))], shots, words: said(['the', 6000, 6200], ['cash.', 6300, 6700]), plan: things });
    expect(r.flags).toEqual([
      { scene: 'SH109', shotKey: 'SH109', kind: 'OFF-WORD', what: CASH, word: 'cash', ms: 6300, empty: false, detail: 'SH109: "cash" is heard at 6.3 s and sack-of-cash is in the scene but not in the picture then (seen at 0.4 s)' },
    ]);
    // Still hauling it on the word: in the picture.
    const still = actor('robber', 0.5, { poses: [pose('robber', 'base'), pose('robber', 'hauling-sack', 400)] });
    expect(check({ scenes: [built('SH109', stage([still], []))], shots, words: said(['cash.', 6300, 6700]), plan: things }).flags).toEqual([]);
  });

  it('a prop that comes on after the word ends: in the picture inside the grace, OFF-WORD past it', () => {
    const words = said(['the', 700, 900], ['cash.', 1000, 1400]);
    const comingOn = (atMs: number) => built('SH109', stage([], [prop(CASH, 0.5, { keys: [key(atMs, 0.5)] })]));
    expect(check({ scenes: [comingOn(1400 + SHOWN_GRACE_MS - 100)], shots, words, plan: things }).flags).toEqual([]);
    const late = check({ scenes: [comingOn(1400 + SHOWN_GRACE_MS + 100)], shots, words, plan: things });
    expect(late.flags.map((f) => [f.kind, f.detail])).toEqual([['OFF-WORD', 'SH109: "cash" is heard at 1.0 s and sack-of-cash is in the scene but not in the picture then (seen at 2.0 s)']]);
  });

  it("a word at the very end of a shot is asked inside the shot: the grace does not reach into the next", () => {
    const short = built('SH109', stage([], [prop(CASH, 0.5)]), { endMs: 1500 });
    expect(check({ scenes: [short], shots, words: said(['cash.', 1000, 1900]), plan: things }).flags).toEqual([]);
  });

  it("what comes into view only after the shot's end does not answer a word inside it", () => {
    // The grace is cut at the shot's end: a sack that grows into view in the 100 ms after it is no answer.
    const late = prop(CASH, 0.5, { keys: [key(0, 0.5, { scale: 0 }), key(1500, 0.5, { scale: 0 }), key(1600, 0.5)] });
    const short = built('SH109', stage([], [late]), { endMs: 1500 });
    expect(kinds(check({ scenes: [short], shots, words: said(['cash.', 1000, 1400]), plan: things }))).toEqual(['OFF-WORD']);
  });

  it("a word the narration clock puts after the built scene's end is asked at the scene's last moment", () => {
    // The scene was built shorter than planned: the word has no moment of its own left in it.
    const short = built('SH109', stage([], [prop(CASH, 0.5)]), { endMs: 1500 });
    const clock = [{ id: 'SH109', startMs: 0, endMs: MS }];
    expect(check({ scenes: [short], clock, shots, words: said(['cash.', 2000, 2400]), plan: things }).flags).toEqual([]);
    const gone = built('SH109', stage([], [prop(CASH, 0.5, { keys: [key(0, 0.5), key(1000, 0.5), key(1100, 0.5, { scale: 0 })] })]), { endMs: 1500 });
    expect(kinds(check({ scenes: [gone], clock, shots, words: said(['cash.', 2000, 2400]), plan: things }))).toEqual(['OFF-WORD']);
  });
});

describe('what asks for written words', () => {
  it('a quotation, a clock time, a verb of reading, a thing that carries words', () => {
    for (const text of ['Tag reading depot total, not haul', 'Clock hands landing on 05:08', "Scoreboard row 'Explosives: real, but inside'", 'A waypoint pin labelled Grusgropen on the GPS screen', 'A sentence stamp reading seven'])
      expect(wordsAsked(text), text).toBe(true);
  });

  it('not a look, a blank carrier or a plain thing', () => {
    for (const text of ['Poster-coloured legend scene of a skylight blast', 'named people as blank tags', 'Balance scale: blinking boxes against the jet-fuel tank and the hangar doors', 'A water cannon blasting the boxes at the hangar door'])
      expect(wordsAsked(text), text).toBe(false);
  });

  it("the renderer's own honesty label is no quotation, and named as a label it asks for nothing", () => {
    expect(wordsAsked("An 'Illustration' mark in the corner")).toBe(false);
    expect(wordsAsked('A reconstruction label in the corner')).toBe(false);
    expect(wordsAsked("An 'Illustration' mark on a magazine titled Atavist")).toBe(true);
  });

  it('the quoted label followed by "label" is the renderer\'s own label too, and asks for nothing', () => {
    // The quoted word and the "label" that follows it are taken out together: left alone, "label" would read as a thing
    // that carries words and a shot would count as asked in written words for a label the renderer writes itself.
    expect(wordsAsked("'Illustration' label on the drawn magazine")).toBe(false);
    expect(wordsAsked("'Reconstruction' labels on both panels")).toBe(false);
    expect(wordsAsked("A name label on the folder")).toBe(true);
  });
});

describe('a written item that names a thing', () => {
  const things = plan({ props: [thing('rubber-stamp')] });
  const judge = (...poses: string[]) => actor('judge', 0.5, { poses: [pose('judge', 'base'), ...poses.map((name, i) => pose('judge', name, 500 * (i + 1)))] });

  it('no prop and no pose of it: ABSENT, and WORDS where it is all the brief asks and nothing else is drawn', () => {
    const r = check({ scenes: [built('SH094', stage([judge('gavel-down')], []))], shots: [shot('SH094', ['A sentence stamp reading seven'])], plan: things });
    expect(r.flags.map((f) => [f.kind, f.what])).toEqual([
      ['ABSENT', 'rubber-stamp'],
      ['WORDS', '"A sentence stamp reading seven"'],
    ]);
    const more = check({ scenes: [built('SH094', stage([judge('gavel-down')], []))], shots: [shot('SH094', ['A sentence stamp reading seven', 'The judge at the raised bench'])], plan: things });
    expect(kinds(more)).toEqual(['ABSENT']);
  });

  it('a pose drawing named for it: neither', () => {
    const r = check({ scenes: [built('SH094', stage([judge('stamp-raised-overhead')], []))], shots: [shot('SH094', ['A sentence stamp reading seven'])], plan: things });
    expect([r.flags, r.asked]).toEqual([[], { things: 1, people: 0, wordsOnly: 1 }]);
  });
});

describe('whose word it is, and what the render has a drawing for', () => {
  const things = plan({ props: [thing(CASH)] });
  const nothing = (id: string) => built(id, stage([], []));

  it("an object the shot lists by a person's longer name does not plan the thing", () => {
    // "The police helicopter crews" among a shot's objects names the crews; "helicopter" heard alone is then unplanned.
    const crews: ShownSubject = person('CS02', 'the police helicopter crews at Myttinge');
    const heli = plan({ props: [thing('the-abandoned-helicopter')] });
    const words = said(['The', 0, 150], ['helicopter', 550, 1000], ['waits.', 1450, 1800]);
    const r = check({ scenes: [nothing('SH001')], shots: [shot('SH001', [], { objects: ['The police helicopter crews'] })], subjects: [crews], words, plan: heli });
    expect([r.flags, r.unplanned, r.asked.things]).toEqual([[], 1, 0]);
  });

  it("a place's, a set's or a cast member's longer name claims a word; a thing's own listed name claims nothing", () => {
    const shots = [shot('SH008', [], { objects: ['A sack of cash'] })];
    const heard = (...texts: string[]) => said(...texts.map((text, i): [string, number, number] => [text, 500 * i, 500 * i + 400]));
    const asked = (o: Partial<ShownInput>, ...texts: string[]) => {
      const r = check({ scenes: [nothing('SH008')], shots, words: heard(...texts), plan: things, ...o });
      return [kinds(r), r.guarded];
    };
    const depot: ShownSubject = { key: 'CS10', spec: { kind: 'BUILDING', name: 'The cash depot' } };
    expect(asked({ subjects: [depot] }, 'Inside', 'the', 'cash', 'depot.')).toEqual([[], 1]);
    expect(asked({ plan: { ...things, sets: [place('cash-depot-yard')] } }, 'Inside', 'the', 'cash', 'depot.')).toEqual([[], 1]);
    expect(asked({ plan: { ...things, characters: [cast('cash-courier', null)] } }, 'A', 'cash', 'courier', 'waits.')).toEqual([[], 1]);
    // An OBJECT's name is the thing's own: it claims nothing, however long.
    const sack: ShownSubject = { key: 'CS46', spec: { kind: 'OBJECT', name: 'The getaway cash sack' } };
    expect(asked({ subjects: [sack] }, 'The', 'getaway', 'cash', 'sack.')).toEqual([['ABSENT'], 0]);
    // A name no longer than the thing's own run of words does not claim them: "cash box" is the cash box.
    const firm: ShownSubject = { key: 'CS30', spec: { kind: 'BUILDING', name: 'The Cash Box company' } };
    const box = check({ scenes: [nothing('SH008')], shots: [shot('SH008', ['The cash box on the counter'])], subjects: [firm], plan: plan({ props: [thing('cash-box')] }) });
    expect(box.flags.map((f) => f.detail)).toEqual(['SH008: must show "The cash box on the counter" and cash-box is never in the picture']);
  });

  it('a drawing some scene stages is a thing the render has, though the plan never listed it', () => {
    const scenes = [built('SH001', stage([], [prop('fire-axe', 0.5)])), built('SH002', stage([], []), { startMs: MS, endMs: 2 * MS })];
    const r = check({ scenes, shots: [shot('SH001', []), shot('SH002', ['A fire axe by the door'])] });
    expect(r.flags.map((f) => [f.scene, f.kind, f.what])).toEqual([['SH002', 'ABSENT', 'fire-axe']]);
  });

  it('a large thing is shown by a pose or a set that names its kind, whatever the drawing itself is called', () => {
    const shots = [shot('SH006', ['The stolen Bell 206 JetRanger flying over the city'])];
    const jet = plan({ props: [thing('the-abandoned-bell-206-jetranger')] });
    const pilot = (name: string) => built('SH006', stage([actor('pilot', 0.5, { poses: [pose('pilot', 'base'), pose('pilot', name, 200)] })], []));
    expect(check({ scenes: [pilot('flying-helicopter')], shots, plan: jet }).flags).toEqual([]);
    expect(kinds(check({ scenes: [pilot('running')], shots, plan: jet }))).toEqual(['ABSENT']);
    const pad = { ...jet, sets: [place('set-depot', 'A concrete pad with a parked helicopter')] };
    expect(check({ scenes: [pilot('running')], shots, plan: pad }).flags).toEqual([]);
  });

  it("one word of a set's description shared with a drawing's longer name is not the thing; its name there is", () => {
    // Story 1's hangar: "water all round the island" is no water cannon, and "a cork pin board" no map pin.
    const shots = [shot('SH101', ['A water cannon blasting the boxes at the hangar door'], { objects: ['Water cannon'] })];
    const words = said(['The', 0, 150], ['water', 1000, 1300], ['cannon', 1350, 1800], ['fires.', 1900, 2300]);
    const hangar = (description: string) => plan({ props: [thing('water-cannon')], sets: [place('set-depot', description)] });
    const island = check({ scenes: [built('SH101', stage([], []))], shots, words, plan: hangar('A hangar on an island, water all round the island') });
    expect(island.flags.map((f) => f.detail)).toEqual(['SH101: "water" is heard at 1.0 s and water-cannon is not in the scene']);
    expect(check({ scenes: [built('SH101', stage([], []))], shots, words, plan: hangar('A hangar with a water cannon parked by the door') }).flags).toEqual([]);
    // Both words somewhere in the paragraph are still not its name: side by side, in the name's order.
    expect(kinds(check({ scenes: [built('SH101', stage([], []))], shots, words, plan: hangar('An old cannon on the quay, water all round') }))).toEqual(['ABSENT']);
    // Two of a longer name's words side by side are enough ("jet-fuel tank" of the jet-fuel tank model).
    const tank = plan({ props: [thing('jet-fuel-tank-model')], sets: [place('set-depot', 'A big cream jet-fuel tank on legs behind the hangar')] });
    expect(check({ scenes: [built('SH045', stage([], []))], shots: [shot('SH045', ['Jet-fuel tank behind the hangar'])], plan: tank }).flags).toEqual([]);
    const pin = plan({ props: [thing('map-pin-at-arninge')], sets: [place('set-depot', 'An office with a plain cork pin board')] });
    expect(kinds(check({ scenes: [built('SH087', stage([], []))], shots: [shot('SH087', ['A waypoint pin on the screen'])], plan: pin }))).toEqual(['ABSENT']);
  });

  it("the set's name in the plan shows a thing as its description does", () => {
    const shots = [shot('SH034', ['A ladder down through the skylight'])];
    const named = { ...place('set-depot'), name: 'The roof with the long ladder' };
    expect(check({ scenes: [nothing('SH034')], shots, plan: plan({ props: [thing('long-ladder')], sets: [named] }) }).flags).toEqual([]);
  });
});

describe('which scene a word is heard over, and which word is a person\'s cue', () => {
  it('a word is heard over the scene its middle lies in, from that scene\'s start at the earliest', () => {
    // "cash." starts 100 ms before the cut and ends 300 ms after it: it is the second scene's, heard from its start.
    const scenes = [built('SH001', stage([], []), { startMs: 0, endMs: 2000 }), built('SH002', stage([], []), { startMs: 2000, endMs: 4000 })];
    const shots = [shot('SH001', [], { objects: ['A sack of cash'] }), shot('SH002', ['A sack of cash on the floor'])];
    const r = check({ scenes, shots, words: said(['cash.', 1900, 2300]), plan: plan({ props: [thing(CASH)] }) });
    expect(r.flags.map((f) => [f.scene, f.kind, f.word, f.ms, f.detail])).toEqual([['SH002', 'ABSENT', 'cash', 0, 'SH002: "cash" is heard at 0.0 s and sack-of-cash is not in the scene']]);
  });

  it("a person named twice is asked on the first word that names them", () => {
    const guard = person('CS10', 'the security guard');
    const guardPlan = plan({ characters: [cast('security-guard', 'CS10')] });
    const shots = [shot('SH010', [], { subjects: [['CS10', 'PRIMARY']] })];
    const words = said(['The', 700, 900], ['guard', 1000, 1400], ['waits,', 1500, 1900], ['the', 4800, 4950], ['guard', 5000, 5400], ['leaves.', 5500, 5900]);
    const leaves = built('SH010', stage([actor('security-guard', 0.5, { exit: { atMs: 3000, to: 'left' } })], []));
    expect(check({ scenes: [leaves], shots, subjects: [guard], words, plan: guardPlan }).flags).toEqual([]);
    const late = built('SH010', stage([actor('security-guard', 0.5, { enter: { atMs: 4000, from: 'left' } })], []));
    expect(check({ scenes: [late], shots, subjects: [guard], words, plan: guardPlan }).flags.map((f) => [f.kind, f.ms])).toEqual([['PERSON', 1000]]);
  });
});

describe('story tags (KI-895)', () => {
  /** One story's scenes, every cast key ending in `tag` ("" for a story from before the tags). */
  const story = (tag: string): ShownReport => {
    const k = (name: string) => `${name}${tag}`;
    const words = said(['The', 0, 150], ['pilot', 200, 600], ['lands.', 650, 1000], ['The', 8000, 8150], ['cash.', 9000, 9400], ['The', 16000, 16150], ['police', 16200, 16500], ['helicopter', 16550, 17000], ['crews', 17050, 17400], ['The', 24000, 24150], ['vehicle.', 24200, 24900]);
    const scenes = [
      // The pilot's second drawing is cast for him and his first is staged: one person.
      built('SH001', stage([actor(k('the-pilot-1'), 0.5)], [])),
      // The cash comes on too late, and the stamp the brief asks for is not there.
      built('SH002', stage([], [prop(k(CASH), 0.5, { keys: [key(2000, 0.5)] })]), { startMs: MS, endMs: 2 * MS }),
      // The crews' name claims "helicopter"; the set names the ladder; the judge never comes.
      built('SH003', stage([actor(k('the-police-helicopter-crews-at-myttinge-2'), 0.5)], [], { set: { background: `cast/sets/${k('set-depot-roof')}.png`, colour: '#ffffff' } }), { startMs: 2 * MS, endMs: 3 * MS }),
      // A car of another name stands in for the getaway vehicle: one large kind.
      built('SH004', stage([], [prop(k('dark-blue-estate-car'), 0.5)]), { startMs: 3 * MS, endMs: 4 * MS }),
    ];
    const shots = [
      shot('SH001', [], { subjects: [['CS07', 'PRIMARY']] }),
      shot('SH002', ['A sack of cash', 'A sentence stamp on the desk']),
      shot('SH003', ['The abandoned helicopter by a ladder'], { subjects: [['CS02', 'PRIMARY']] }),
      shot('SH004', ['The getaway vehicle waiting by the fence']),
    ];
    const subjects = [person('CS07', 'the pilot'), person('CS02', 'the police helicopter crews at Myttinge')];
    const cp = plan({
      props: [thing(k(CASH)), thing(k('rubber-stamp')), thing(k('the-abandoned-helicopter')), thing(k('long-ladder')), thing(k('getaway-vehicle')), thing(k('dark-blue-estate-car'))],
      sets: [place(k('set-depot-roof'), 'A flat roof with a long ladder')],
      characters: [cast(k('the-pilot-2'), 'CS07'), cast(k('the-police-helicopter-crews-at-myttinge-1'), 'CS02')],
    });
    return check({ scenes, shots, subjects, words, plan: cp });
  };

  it('every key under a story tag gives the same flags and counts as the plain keys', () => {
    const plain = story('');
    expect(plain.flags.map((f) => [f.scene, f.kind, f.what])).toEqual([
      ['SH002', 'OFF-WORD', CASH],
      ['SH002', 'ABSENT', 'rubber-stamp'],
      ['SH003', 'ABSENT', 'the-abandoned-helicopter'],
    ]);
    expect([plain.asked, plain.guarded, plain.uncast]).toEqual([{ things: 5, people: 2, wordsOnly: 0 }, 1, 0]);
    // A tag is 's' and six hex (story-keys.ts): a made-up one, and a story's own.
    expect(untagged('sack-of-cash-s1a2b3c')).toBe(CASH);
    expect(story('-s1a2b3c')).toEqual(plain);
    expect(story(`-${storyTag('a-second-story')}`)).toEqual(plain);
  });
});

describe("the 'shown' check line and the re-staging reasons", () => {
  const flagOf = (scene: string, kind: ShownFlag['kind'], o: Partial<ShownFlag> = {}): ShownFlag => ({ scene, shotKey: scene, kind, what: CASH, empty: false, detail: `${scene}: ${kind}`, ...o });
  const reportOf = (flags: ShownFlag[]): ShownReport => ({ flags, asked: { things: 48, people: 22, wordsOnly: 11 }, uncast: 14, guarded: 5, unplanned: 1 });

  it('no flags: passes, with what was asked and what could not be judged', () => {
    expect(shownCheck(reportOf([]))).toEqual({
      name: 'shown',
      ok: true,
      detail:
        "of the things the cast has a drawing for, every one a shot's words name is in the picture on its word and every one its brief asks for is in it; every listed person whose name is heard is in view; no shot asked only in written words is left with nothing drawn (48 thing(s), 22 person(s), 11 words-only shot(s) asked; 14 named with no drawing in the cast, not judged; a thing with no drawing of its own is not asked for)",
    });
  });

  it('flags: shots counted once, the kinds in their order and in words (none with no flag: KI-911), the first details and then an ellipsis', () => {
    const flags = [
      flagOf('SH042', 'ABSENT'),
      flagOf('SH042', 'WORDS'),
      flagOf('SH109', 'OFF-WORD'),
      flagOf('SH010', 'PERSON'),
      flagOf('SH079', 'ABSENT', { empty: true }),
      flagOf('SH079', 'WORDS', { empty: true }),
      flagOf('SH096', 'ABSENT'),
    ];
    expect(flags.length).toBeGreaterThan(SHOWN_NAMED);
    expect(shownCheck(reportOf(flags))).toEqual({
      name: 'shown',
      ok: false,
      detail:
        '5 shot(s) do not show what their words name or their brief asks (named but not in the scene: 3, in the scene but not on screen when it is said: 1, a person named but not on screen: 1, asked for in the brief but not shown: 2; 1 in shots left empty): SH042: ABSENT; SH042: WORDS; SH109: OFF-WORD; SH010: PERSON; SH079: ABSENT; … (48 thing(s), 22 person(s), 11 words-only shot(s) asked; 14 not judged)',
    });
    const few = shownCheck(reportOf(flags.slice(0, 2)));
    expect(few.detail).toBe('1 shot(s) do not show what their words name or their brief asks (named but not in the scene: 1, asked for in the brief but not shown: 1; 0 in shots left empty): SH042: ABSENT; SH042: WORDS (48 thing(s), 22 person(s), 11 words-only shot(s) asked; 14 not judged)');
  });

  it('a reason for each ABSENT, OFF-WORD and WORDS flag, in the form the counted rules take', () => {
    const fixes = shownFixes(
      reportOf([
        flagOf('SH047', 'ABSENT', { what: 'balance-scale' }),
        flagOf('SH103', 'ABSENT', { what: 'decoy-plastic-box/toolbox', word: 'plastic', ms: 2040 }),
        flagOf('SH109', 'OFF-WORD', { word: 'cash', ms: 6305 }),
        flagOf('SH063', 'WORDS', { what: '"Tag reading depot total, not haul"' }),
      ]),
    );
    expect([...fixes]).toEqual([
      ['SH047', ['SHOWN: the shot must show balance scale and it is never in the picture: put prop balance-scale on stage where the camera shows it']],
      ['SH103', ['SHOWN: the shot must show decoy plastic box and it is never in the picture: put prop decoy-plastic-box on stage where the camera shows it, there when "plastic" is heard (2.0 s)']],
      ['SH109', ['SHOWN: "cash" is heard at 6.3 s and sack of cash is not in the picture then: have it in view from 6.3 s until the word ends']],
      ['SH063', ['SHOWN: the brief asks for written words ("Tag reading depot total, not haul") and this channel draws none: show the thing those words are about as an object on stage, in view while it is talked about']],
    ]);
  });

  it('none for a PERSON flag or a shot left empty, and at most three a shot', () => {
    expect(shownFixes(reportOf([flagOf('SH010', 'PERSON', { what: 'the security guard', word: 'guard', ms: 1000 }), flagOf('SH079', 'ABSENT', { empty: true }), flagOf('SH079', 'WORDS', { empty: true })])).size).toBe(0);
    const many = shownFixes(reportOf(['a', 'b', 'c', 'd'].map((name) => flagOf('SH050', 'ABSENT', { what: name }))));
    expect(many.get('SH050')).toHaveLength(3);
    // Two flags of one shot that ask for the same drawing give one reason.
    expect(shownFixes(reportOf([flagOf('SH003', 'ABSENT', { what: 'helicopter' }), flagOf('SH003', 'ABSENT', { what: 'helicopter/police-helicopter' })])).get('SH003')).toHaveLength(1);
    expect([...many.values()].flat().every((line) => line.startsWith('SHOWN: '))).toBe(true);
    expect(shownFixes(reportOf([])).size).toBe(0);
  });

  it('from the scenes to the line: a flagged shot reads in plain words', () => {
    const r = shownFlags({
      scenes: [built('SH047', stage([actor('crew', 0.5)], []))],
      clock: [{ id: 'SH047', startMs: 0, endMs: MS }],
      words: [],
      shots: [shot('SH047', ['Balance scale: blinking boxes against the jet-fuel tank and the hangar doors'])],
      subjects: [],
      plan: plan({ props: [thing('balance-scale')] }),
      links: new Map(),
      wordless: true,
    });
    expect(shownCheck(r).detail).toBe(
      '1 shot(s) do not show what their words name or their brief asks (named but not in the scene: 1; 0 in shots left empty): SH047: must show "Balance scale: blinking boxes against the jet-fuel tank and the hangar doors" and balance-scale is never in the picture (1 thing(s), 0 person(s), 0 words-only shot(s) asked; 0 not judged)',
    );
    expect(shownFixes(r).get('SH047')).toEqual(['SHOWN: the shot must show balance scale and it is never in the picture: put prop balance-scale on stage where the camera shows it']);
  });
});

describe('the numbers the measurement was made with', () => {
  it('half a second of grace, a look every 40 ms of a word and every 100 ms of a shot, five named, five sent back', () => {
    expect([SHOWN_GRACE_MS, SHOWN_WORD_STEP_MS, SHOWN_SHOT_STEP_MS, SHOWN_HEAD_AT, SHOWN_NAMED, SHOWN_RESTAGE_MAX]).toEqual([500, 40, 100, 0.11, 5, 5]);
  });
});
