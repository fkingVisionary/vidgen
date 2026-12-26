import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide, type ShotSpec } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { stagingRules, visualPolicy } from '../visual-policy.ts';
import {
  ALSO_PLAYS_RULE,
  ArtDirectionOutput,
  MAX_PLAN_CHARACTERS,
  artDirectionSystemPrompt,
  checkCastPlan,
  unplayedOf,
} from './direction.ts';
import { castKeysFor, checkNewCast, citesSource, objectPropOf, playersOf, shotPeopleOf, simpleStaging, stageFromChoreography, storyPeople, strangerTo, subjectsPlayed, toldThroughAnyone } from './plan.ts';
import { OWN_SHOTS_RULE, choreographySystemPrompt, planBrief } from './prompts.ts';
import type { SceneOutput } from './schemas.ts';
import { castReason, stagingChecks, type StagingProblem } from './staging.ts';
import { spritePath, type CastIndex, type ShotInput, type StageWord } from './types.ts';

/**
 * KI-793. Story 1's fourth render stood its newspaper reader among the robbers on the roof and in the depot, among
 * the depot staff, in the radar room and among the bomb technicians (27 times outside the shots of the reporters it
 * plays), and two masked men in the phone analyst's office. Who played whom was prose in the cast plan ("also
 * plays the robbers"), the choreographer's brief never showed it, and no code checked a shot's people. The art director
 * now lists whom each character also plays, the brief shows it, and code drops a character of the cast from a shot
 * whose people it plays none of: the cast check sends the shot back with the keys it may use.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const v = visualPolicy(sayWhat.profile);

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'p',
    description: 'A shot of the depot robbery (test).',
    composition: 'c',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: null, intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A flat depot roof with a glass pyramid' },
    objects: [],
    lighting: 'night',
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
    ...o,
  };
}
const detail = (role: 'PRIMARY' | 'SECONDARY', action: string) => ({ role, action, interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null });

const MASKED = subject('S-MASKED', { name: 'a masked man', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const ROBBERS = subject('S-ROBBERS', { name: 'the robbers', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const REPORTERS = subject('S-REPORTERS', { name: 'first-day reporters', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const STAFF = subject('S-STAFF', { name: 'the depot staff', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const COURIERS = subject('S-COURIERS', { name: 'the couriers', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const TECHS = subject('S-TECHS', { name: 'the bomb technicians', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const PILOT = subject('S-PILOT', { name: 'the pilot', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const HELI = subject('S-HELI', { name: 'The stolen helicopter', kind: 'VEHICLE', basis: 'RECONSTRUCTION' });
const subjects = [MASKED, ROBBERS, REPORTERS, STAFF, COURIERS, TECHS, PILOT, HELI];
const byKey = new Map(subjects.map((s) => [s.key, s]));

const words: StageWord[] = Array.from({ length: 4 }, (_, i) => ({ id: `w${i + 1}`, text: `word${i + 1}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800 }));
const shot = (key: string, subjectKeys: readonly string[], o: Partial<ShotInput> = {}): ShotInput => ({
  key,
  sectionKey: 'SC01',
  startMs: 0,
  endMs: 4000,
  treatment: 'CINEMATIC_RECONSTRUCTION',
  infoClass: 'RECONSTRUCTION',
  spec: spec(),
  subjects: subjectKeys.map((k) => ({ subjectKey: k, detail: detail('PRIMARY', 'acts') })),
  beatFunctions: [],
  beatTitle: null,
  sourcedImage: null,
  ...o,
});
const ROOF = shot('SH001', ['S-ROBBERS']);
const GATE = shot('SH002', ['S-COURIERS']);
const BOMB = shot('SH003', ['S-TECHS']);
const EMPTY_VAULT = shot('SH004', ['S-STAFF'], { spec: spec({ uncertaintyDevice: 'ABSENCE' }) });
const COCKPIT = shot('SH005', ['S-PILOT']);
const SKY = shot('SH006', ['S-HELI']);
const NEWSROOM = shot('SH007', ['S-REPORTERS']);
const shots = [ROOF, GATE, BOMB, EMPTY_VAULT, COCKPIT, SKY, NEWSROOM];

const person = (key: string, name: string) => ({ key, name, description: name, basis: 'GENERIC' as const, nameLabel: false, poses: [] });
const library: CastIndex = {
  characters: [person('masked-man', 'Masked man'), person('reader', 'Source reader'), person('staff-member', 'Depot staff member'), person('onlooker', 'Onlooker'), person('police-officer', 'Police officer')],
  props: [],
  sets: [{ key: 'depot-roof', name: 'Depot roof', description: 'a flat depot roof with a glass pyramid' }],
};
const empty: CastIndex = { characters: [], props: [], sets: [] };
type AnswerCharacter = ArtDirectionOutput['characters'][number];
const character = (key: string, subjectKey: string | null, alsoPlays: string[], o: Partial<AnswerCharacter> = {}): AnswerCharacter => ({ key, name: key, subjectKey, alsoPlays, basis: 'GENERIC', reuse: true, description: 'a man', costume: 'a grey coat, black trousers, black shoes', features: 'short dark hair', role: key, genericFigure: null, ...o });
const answer = (o: Partial<ArtDirectionOutput> = {}): ArtDirectionOutput => ({
  period: 'Stockholm, 2009',
  characters: [
    character('masked-man', 'S-MASKED', ['S-ROBBERS', 'S-MASKED', 'S-ROBBERS']),
    character('reader', 'S-REPORTERS', []),
    character('staff-member', 'S-STAFF', ['S-COURIERS', 'S-NOBODY', 'S-HELI', 'S-PILOT']),
    character('onlooker', null, []),
  ],
  props: [],
  sets: [{ key: 'depot-roof', name: 'Depot roof', description: 'a flat depot roof with a glass pyramid', reuse: true, shots: shots.map((s) => s.key) }],
  unseen: [{ subjectKey: 'S-PILOT', why: 'a private man convicted as the getaway pilot; his face was never published' }],
  notes: [],
  ...o,
});
const ctx = { shots, subjects, cast: library, visual: v, people: true };
const plan = checkCastPlan(answer(), ctx);
const sctx = { subjects, words, cast: library, guide: sayWhat, plan };
const actor = (id: string, character: string, x: number): SceneOutput['actors'][number] => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at: 'w1', from: 'left' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false });
const scene = (s: ShotInput, actors: SceneOutput['actors']): SceneOutput => ({ shotKey: s.key, set: 'depot-roof', colour: null, actors, props: [], pops: [], shapes: [], camera: [] });
const staged = (s: ShotInput, characters: readonly string[], c: typeof sctx = sctx) => {
  const r = stageFromChoreography(scene(s, characters.map((k, i) => actor(`a${i + 1}`, k, 0.2 + i * 0.2))), s, c, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, { ...c, shots }, []));
  if (!r.ok) throw new Error(r.reasons.join('; '));
  return { on: r.params.actors.map((a) => a.poses[0]!.sprite.split('/').at(-2)!), unknown: r.unknown, notes: r.notes };
};

describe('KI-793: the cast plan says whom each character plays', () => {
  it('keeps the people of the storyboard it also plays, once, never its own subject again, nothing else and no one never shown', () => {
    const of = (key: string) => plan.characters.find((c) => c.key === key)!;
    expect(of('masked-man').alsoPlays).toEqual(['S-ROBBERS']);
    expect(of('staff-member').alsoPlays).toEqual(['S-COURIERS']);
    // None to add: the plan keeps the character as it was (a plan of the archived channel is byte for byte the same).
    expect(of('reader')).not.toHaveProperty('alsoPlays');
    expect(plan.notes).toEqual(
      expect.arrayContaining([
        'character "staff-member" also plays "S-NOBODY": ignored, no person of the storyboard',
        'character "staff-member" also plays "S-HELI": ignored, no person of the storyboard',
        'character "staff-member" also plays S-PILOT (the pilot): ignored, never shown',
      ]),
    );
    expect(subjectsPlayed(of('masked-man'))).toEqual(['S-MASKED', 'S-ROBBERS']);
    expect(subjectsPlayed(of('onlooker'))).toEqual([]);
  });

  it('derives nobody for a subject a character also plays; derives one for a subject nobody plays', () => {
    expect(plan.notes).not.toContain('subject S-COURIERS had no character in the plan: derived from its continuity spec');
    expect(plan.notes).not.toContain('subject S-ROBBERS had no character in the plan: derived from its continuity spec');
    expect(plan.notes).toContain('subject S-TECHS had no character in the plan: derived from its continuity spec');
    expect(playersOf(plan, 'S-ROBBERS').map((c) => c.key)).toEqual(['masked-man']);
    expect(playersOf(plan, 'S-COURIERS').map((c) => c.key)).toEqual(['staff-member']);
    expect(playersOf(plan, 'S-STAFF').map((c) => c.key)).toEqual(['staff-member']);
    expect(playersOf(plan, 'S-PILOT')).toEqual([]);
  });

  it("a group's members each play what the group plays", () => {
    const grouped = checkCastPlan(answer({ characters: [character('robbers', 'S-ROBBERS', ['S-MASKED'], { name: 'The robbers', reuse: false })] }), { ...ctx, shots: [ROOF] });
    const members = grouped.characters.filter((c) => c.subjectKey === 'S-ROBBERS');
    expect(grouped.notes).toContain('"The robbers" is a group: cast as Robber 1, Robber 2, Robber 3 (one person per character)');
    expect(members.length).toBe(3);
    for (const m of members) expect(m.alsoPlays).toEqual(['S-MASKED']);
  });

  it('says which characters the cast cap leaves out (story 1 lost eleven derived people without a word)', () => {
    const many = Array.from({ length: MAX_PLAN_CHARACTERS + 2 }, (_, i) => `extra-${i + 1}`);
    const asked = (reuse: boolean) => answer({ characters: many.map((k) => character(k, null, [], { reuse })) });
    const crowd = checkCastPlan(asked(false), { ...ctx, cast: empty, shots: [] });
    expect(crowd.characters).toHaveLength(MAX_PLAN_CHARACTERS);
    expect(crowd.notes).toContain(`2 character(s) over the cast's ${MAX_PLAN_CHARACTERS} left out: extra-13, extra-14`);
    // KI-978: a person the library has already is never dropped: their drawing costs nothing.
    const kept = checkCastPlan(asked(true), {
      ...ctx,
      cast: { ...library, characters: many.map((k) => person(k, k)) },
      shots: [],
    });
    expect(kept.characters).toHaveLength(MAX_PLAN_CHARACTERS + 2);
    expect(kept.notes.join(' ')).not.toContain('left out');
  });

  it('KI-978: over the cap the groups give up their third and second members before a person of the story goes', () => {
    const group = (key: string, name: string) =>
      subject(key, { name, kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
    const role = (key: string, name: string) =>
      subject(key, { name, kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
    const groups = [group('G1', 'the robbers'), group('G2', 'the police'), group('G3', 'the crews')];
    const roles = ['the judge', 'the reporter', 'the bomb technician', 'the prosecutor', 'the clerk'].map((n, i) =>
      role(`R${i + 1}`, n),
    );
    const all = [...groups, ...roles];
    const three = answer({
      characters: groups.map((g) =>
        character(g.spec.name.replace('the ', ''), g.key, [], { name: g.spec.name, reuse: false }),
      ),
    });
    const keys = all.map((s) => s.key);
    const story = { ...ctx, cast: empty, subjects: all, shots: [shot('SH1', keys)] };
    // Nine members of three groups and five people make 14: two third members go, and all five are drawn.
    const plan = checkCastPlan(three, story);
    expect(plan.characters).toHaveLength(MAX_PLAN_CHARACTERS);
    expect(plan.notes).toContain(
      `2 character(s) over the cast's ${MAX_PLAN_CHARACTERS} left out: police-3 (G2), crews-3 (G3)`,
    );
    for (const r of roles) expect(playersOf(plan, r.key)).toHaveLength(1);
    expect(unplayedOf(plan, story)).toEqual([]);

    // Fourteen people of the story, no group: whoever is seen least goes, and the render can name them.
    const crowd = Array.from({ length: 14 }, (_, i) =>
      role(`P${i + 1}`, i === 4 ? 'The detective' : `person of part ${i + 1}`),
    );
    const once = crowd.map((s) => s.key);
    const often = once.filter((k) => k !== 'P5' && k !== 'P9');
    const shown = { ...story, subjects: crowd, shots: [shot('SH1', once), shot('SH2', often)] };
    const full = checkCastPlan(
      answer({
        characters: crowd.map((s, i) => character(`p-${i + 1}`, s.key, [], { name: s.spec.name, reuse: false })),
      }),
      shown,
    );
    expect(full.notes).toContain(`2 character(s) over the cast's ${MAX_PLAN_CHARACTERS} left out: p-5 (P5), p-9 (P9)`);
    expect(unplayedOf(full, shown)).toEqual(['the detective (P5)', 'person of part 9 (P9)']);
  });

  it('KI-978: a group that plays nobody gives up its third and second members like any other', () => {
    const roles = Array.from({ length: 11 }, (_, i) =>
      subject(`R${i + 1}`, { name: `role ${i + 1}`, kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' }),
    );
    const plan = checkCastPlan(
      answer({
        characters: [
          character('onlookers', null, [], { name: 'Three onlookers', reuse: false }),
          character('neighbour', null, [], { name: 'A neighbour', reuse: false }),
          ...roles
            .slice(0, 10)
            .map((s, i) => character(`role-${i + 1}`, s.key, [], { name: s.spec.name, reuse: false })),
        ],
      }),
      { ...ctx, cast: empty, subjects: roles, shots: [shot('SH1', roles.slice(0, 10).map((s) => s.key))] },
    );
    expect(plan.notes).toContain(
      `2 character(s) over the cast's ${MAX_PLAN_CHARACTERS} left out: onlookers-2, onlookers-3`,
    );
    expect(plan.characters.map((c) => c.key).slice(0, 2)).toEqual(['onlookers-1', 'neighbour']);
  });

  it('KI-978: a group nobody was cast for is one of its people where three would pass the cap', () => {
    const roles = Array.from({ length: 11 }, (_, i) =>
      subject(`R${i + 1}`, { name: `role ${i + 1}`, kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' }),
    );
    const all = [...roles, ROBBERS];
    const shots = [shot('SH1', all.map((s) => s.key))];
    const cast = answer({
      characters: roles.map((s, i) => character(`role-${i + 1}`, s.key, [], { name: s.spec.name, reuse: false })),
    });
    const plan = checkCastPlan(cast, { ...ctx, cast: empty, subjects: all, shots });
    expect(plan.characters).toHaveLength(MAX_PLAN_CHARACTERS);
    expect(playersOf(plan, 'S-ROBBERS').map((c) => c.name)).toEqual(['Robber 1']);
    expect(plan.notes).toContain(
      'subject S-ROBBERS had no character in the plan: derived from its continuity spec, one person of 3 (the cast is full)',
    );
  });

  it('KI-978: a real person keeps their name, and is derived where their character was refused', () => {
    const real = (key: string, name: string) =>
      subject(key, { name, kind: 'CHARACTER', castKind: 'REAL_PERSON', basis: 'DOCUMENTED' });
    const labelled = { basis: 'REAL_LABELLED' as const, reuse: false, genericFigure: 'a generic man in a grey suit' };
    const plan = (person: ReturnType<typeof real>, cast: AnswerCharacter[]) =>
      checkCastPlan(answer({ characters: cast }), {
        ...ctx,
        cast: empty,
        subjects: [person],
        shots: [shot('SH1', [person.key])],
      });
    for (const name of ['The pilot Thomas Andrews', 'The robber Butch Davies', 'The late Mr Hastings']) {
      const words = { name, description: 'a stocky man with a red face' };
      const { characters } = plan(real('P1', name), [character('p1', 'P1', [], { ...labelled, ...words })]);
      expect(characters).toHaveLength(1);
      expect(characters[0]).toMatchObject({ key: 'p1', ...words });
    }
    // Refused (a likeness of a real person), and derived under the same key: it was left out for the one refused.
    const benton = real('P1', 'Harold Benton');
    const generic = character('harold-benton', 'P1', [], { name: 'Harold Benton', reuse: false });
    const again = plan(benton, [generic]);
    expect(again.notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^character "harold-benton" refused: Harold Benton is a real person/),
        'subject P1 had no character in the plan: derived from its continuity spec',
      ]),
    );
    expect(again.characters.map((c) => [c.key, c.subjectKey, c.basis])).toEqual([
      ['harold-benton', 'P1', 'REAL_LABELLED'],
    ]);
    // Where somebody else has the key they take the next one (KI-981): they were left out of the story for it.
    const taken = plan(benton, [character('harold-benton', null, [], { name: 'A neighbour', reuse: false })]);
    expect(taken.characters.map((c) => [c.key, c.name, c.subjectKey])).toEqual([
      ['harold-benton', 'A neighbour', null],
      ['harold-benton-2', 'Harold Benton', 'P1'],
    ]);
    expect(taken.notes).toContain(
      'subject P1 had no character in the plan: derived from its continuity spec, as "harold-benton-2" ' +
        '(another entry of the plan has the key of their name)',
    );
  });

  it("KI-981: no two people of a plan share a key, whoever made them, and a story's tag stays last", () => {
    const TAG = 's0a1b2c';
    const group = (key: string, name: string) =>
      subject(key, { name, kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
    const role = (key: string, name: string) =>
      subject(key, { name, kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
    // Two groups of one name, two people of one name, and a person the art director gave a member's key.
    const guards = [group('G1', 'the guards'), group('G2', 'the guards')];
    const people = [...guards, role('R1', 'The clerk'), role('R2', 'The clerk')];
    const cast = [
      character('the-guards-2', null, [], { name: 'A neighbour', reuse: false }),
      character('the-guards', 'G1', [], { name: 'The guards', reuse: false }),
    ];
    for (const keys of [undefined, { tag: TAG, guarded: true }]) {
      const made = checkCastPlan(answer({ characters: cast }), {
        ...ctx,
        cast: { ...empty, ...(keys ? { keys } : {}) },
        subjects: people,
        shots: [shot('SH1', people.map((s) => s.key))],
      });
      const all = made.characters.map((c) => c.key);
      expect(new Set(all).size).toBe(all.length);
      if (keys) for (const k of all) expect(k).toMatch(new RegExp(`-${TAG}$`));
      for (const s of people) expect(playersOf(made, s.key).length, s.key).toBeGreaterThan(0);
      const plain = all.map((k) => k.replace(`-${TAG}`, ''));
      expect(plain.slice(0, 4)).toEqual([
        'the-guards-2',
        'the-guards-group-2-1',
        'the-guards-group-2-2',
        'the-guards-group-2-3',
      ]);
      expect(plain).toEqual(expect.arrayContaining(['the-clerk', 'the-clerk-2']));
      // A group's name is never another one's member, or the two would be taken for one.
      const groups = new Set(made.characters.map((c) => c.group).filter(Boolean));
      expect(all.filter((k) => groups.has(k))).toEqual([]);
    }
  });

  it('KI-978: a letter the shot is about is the plan\'s letter, where its name alone lost it', () => {
    const things = ['a table', 'A letter'].map((name) => ({ name, basis: 'INVENTED' as const, claimKeys: [] }));
    const post = shot('SH1', [], { spec: spec({ objects: things }) });
    const letter = { key: 'a-letter', name: 'A letter', description: 'a folded blank letter' };
    const plan: Parameters<typeof objectPropOf>[1] = {
      ...checkCastPlan(answer({ characters: [], sets: [] }), { ...ctx, cast: empty, subjects: [], shots: [] }),
      props: [{ ...letter, reuse: false, sizeVsPerson: 0.1 }],
    };
    const need = { kind: 'prop', key: 'a-letter', spec: letter };
    expect(objectPropOf(post, plan, v, null, true)).toEqual(need);
    // Everywhere else its first object is the one asked for, and "letter" is a word that puts text into the picture.
    expect(objectPropOf(post, plan, v)).not.toEqual(need);
    expect(objectPropOf(post, { ...plan, props: [] }, v, null, true)).toBeNull();
  });

  it("KI-981: a shot with nobody in it shows the thing drawn for it, filed without where it lies", () => {
    const TAG = 's0a1b2c';
    const clerk = subject('P1', { name: 'The clerk', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
    const things = [
      ['The old ledger', `old-ledger-${TAG}`, 'the-old-ledger'],
      ['GPS unit on the seat, its screen lit', `gps-unit-${TAG}`, 'gps-unit-on-the-seat-its-screen-lit'],
    ] as const;
    for (const [name, key, before] of things) {
      const objects = [{ name, basis: 'INVENTED' as const, claimKeys: [] }];
      const alone = shot('SH1', [], { spec: spec({ objects }) });
      for (const subjects of [[], [clerk]]) {
        const shots = subjects.length ? [alone, shot('SH2', ['P1'])] : [alone];
        const shown = (cast: CastIndex) => {
          const made = checkCastPlan(answer({ characters: [], sets: [] }), { ...ctx, cast, subjects, shots });
          const r = simpleStaging(alone, { subjects, words: [], cast, plan: made, guide: sayWhat });
          return [r.params.props.map((p) => p.sprite), r.needs.filter((n) => n.kind === 'prop').map((n) => n.key)];
        };
        const keys = { tag: TAG, guarded: true };
        expect(shown({ ...empty, keys }), name).toEqual([[spritePath.prop(key)], [key]]);
        // Story 1's things are filed under their whole names, and found by them.
        expect(shown(empty), name).toEqual([[spritePath.prop(before)], [before]]);
      }
    }
  });

  it('KI-981: a shot with nobody in it shows the plan\'s drawing of its thing under another name, and no other', () => {
    const cast: CastIndex = { ...empty, keys: { tag: 's0a1b2c', guarded: true } };
    const drawn = (object: string, name: string, description: string) => {
      const objects = [{ name: object, basis: 'INVENTED' as const, claimKeys: [] }];
      const alone = shot('SH1', [], { spec: spec({ objects }) });
      const props = [{ key: 'its', name, description, reuse: false, sizeVsPerson: 0.2 }];
      const plans = { ...ctx, cast, subjects: [], shots: [alone] };
      const made = checkCastPlan(answer({ characters: [], sets: [], props }), plans);
      const r = simpleStaging(alone, { subjects: [], words: [], cast, plan: made, guide: sayWhat });
      return r.params.props.map((p) => p.sprite);
    };
    const its = [spritePath.prop('its-s0a1b2c')];
    expect(drawn('The cash box on the step', 'Metal cash box', 'a grey tin')).toEqual(its);
    expect(drawn('Getaway car', 'Dark blue estate car', 'a blue car')).toEqual(its);
    // The plan's getaway van was taken for the police's, and the shot was an empty place.
    expect(drawn('Police van', 'White getaway van', 'a white van')).toEqual([spritePath.prop('police-van-s0a1b2c')]);
  });

  it('the art director must answer it, and is told the rule where code keeps characters to their shots', () => {
    const { alsoPlays: _, ...bare } = answer().characters[0]!;
    expect(ArtDirectionOutput.safeParse({ ...answer(), characters: [bare] }).success).toBe(false);
    expect(artDirectionSystemPrompt(sayWhat, { character: false, set: false })).toContain(`- ${ALSO_PLAYS_RULE}\n- Keep the cast small`);
    expect(artDirectionSystemPrompt(history, { character: false, set: false })).not.toContain('WHO PLAYS WHOM');
    expect(ALSO_PLAYS_RULE).toContain(`within ${MAX_PLAN_CHARACTERS} characters in all`);
  });
});

describe('KI-793: the choreographer is told whom each character plays', () => {
  it('the cast list says it, and the rule is in the system prompt where code enforces it', () => {
    const brief = planBrief(plan, library);
    expect(brief).toContain('- character masked-man — masked-man (plays S-MASKED; also S-ROBBERS) [GENERIC]');
    expect(brief).toContain('- character reader — reader (plays S-REPORTERS) [GENERIC]');
    expect(brief).toContain('- character onlooker — onlooker [GENERIC]');
    expect(choreographySystemPrompt(sayWhat)).toContain(OWN_SHOTS_RULE);
    expect(choreographySystemPrompt(history)).not.toContain('EACH CHARACTER ONLY IN ITS OWN SHOTS');
  });

  it("the cast check's keys name who also plays the shot's people before the extras, and never another subject's person", () => {
    const keys = castKeysFor(ROOF, plan, [], new Set(), v);
    expect(keys.indexOf('masked-man')).toBeGreaterThanOrEqual(0);
    expect(keys.indexOf('masked-man')).toBeLessThan(keys.indexOf('onlooker'));
    expect(keys).not.toContain('reader');
    expect(keys).not.toContain('staff-member');
    expect(castKeysFor(GATE, plan, [], new Set(), v)[0]).toBe('staff-member');
  });

  it('the staging code falls back on casts the one who also plays a subject, rather than deriving someone new', () => {
    const r = simpleStaging(GATE, sctx);
    expect(r.params.actors.map((a) => a.poses[0]!.sprite)).toContain(spritePath.base('staff-member'));
    expect(r.needs.filter((n) => n.kind === 'character')).toEqual([]);
  });
});

describe("KI-793: code keeps each character of the cast to its own shots", () => {
  it('drops one who plays none of the shot\'s people and says whom it plays; keeps who also plays them, and the extras', () => {
    const r = staged(ROOF, ['masked-man', 'reader', 'staff-member', 'onlooker']);
    expect(r.on).toEqual(['masked-man', 'onlooker']);
    expect(r.unknown).toEqual([
      { actor: 'a2', character: 'reader', plays: ['S-REPORTERS'] },
      { actor: 'a3', character: 'staff-member', plays: ['S-STAFF', 'S-COURIERS'] },
    ]);
    expect(r.notes).toEqual(expect.arrayContaining(['actor "a2": "reader" plays S-REPORTERS, none of SH001\'s people (S-ROBBERS); dropped']));
    // A character of the library the plan does not hold is the choreographer's call, as before.
    expect(staged(ROOF, ['masked-man', 'police-officer']).on).toEqual(['masked-man', 'police-officer']);
    // Its own shots: the reader among the reporters, the staff member as a courier.
    expect(staged(NEWSROOM, ['reader']).on).toEqual(['reader']);
    expect(staged(GATE, ['staff-member']).on).toEqual(['staff-member']);
    // A subject nobody plays: whoever stands in is dropped (the bomb technicians are not the reader).
    expect(staged(BOMB, ['reader']).unknown).toEqual([{ actor: 'a1', character: 'reader', plays: ['S-REPORTERS'] }]);
  });

  it('any person of the story may stand in a shot told through anyone: an absence, a legend, competing versions, a document', () => {
    const LEGEND = shot('SH009', ['S-PILOT'], { spec: spec({ uncertaintyDevice: 'LABELLED_LEGEND' }) });
    const TOLD = shot('SH010', [], { spec: spec({ description: 'As the legend has it, the money was never found (test).' }) });
    const VERSIONS = shot('SH011', ['S-HELI'], { spec: spec({ uncertaintyDevice: 'COMPETING_VERSIONS' }) });
    const LEDGER = shot('SH012', ['S-PILOT'], { treatment: 'DOCUMENT_ANIMATION' });
    for (const s of [EMPTY_VAULT, LEGEND, TOLD, VERSIONS, LEDGER]) {
      expect(toldThroughAnyone(s)).toBe(true);
      expect(shotPeopleOf(s, byKey, plan)).toBeNull();
      expect(staged(s, ['reader']).on).toEqual(['reader']);
    }
    expect([...shotPeopleOf(ROOF, byKey, plan)!]).toEqual(['S-ROBBERS']);
    expect(strangerTo(shotPeopleOf(ROOF, byKey, plan), plan, 'reader')).toEqual(['S-REPORTERS']);
    expect(strangerTo(shotPeopleOf(ROOF, byKey, plan), plan, 'onlooker')).toBeNull();
    expect(strangerTo(null, plan, 'reader')).toBeNull();
    // An ABSENCE shot with a person of its own is still one anyone may stand in (the people around what is missing).
    expect(shotPeopleOf(shot('SH013', ['S-STAFF', 'S-REPORTERS'], { spec: spec({ uncertaintyDevice: 'ABSENCE' }) }), byKey, plan)).toBeNull();
  });

  it('SRC-1 (KI-833): a shot about someone never shown, or one naming no person, takes only people who play no one', () => {
    // Story 1's render at 51b55f8 stood its newspaper reader (who plays the reporters and a radio listener) at the
    // coffee counter and by the abandoned helicopter, shots about the pilot it never shows: it read as the pilot.
    const NOBODY = shot('SH014', []);
    for (const s of [COCKPIT, SKY, NOBODY]) {
      expect(toldThroughAnyone(s)).toBe(false);
      expect([...shotPeopleOf(s, byKey, plan)!]).toEqual([]);
      const r = staged(s, ['reader', 'onlooker', 'police-officer']);
      expect(r.on).toEqual(['onlooker', 'police-officer']);
      expect(r.unknown).toEqual([{ actor: 'a1', character: 'reader', plays: ['S-REPORTERS'] }]);
      expect(r.notes).toContain(`actor "a1": "reader" plays S-REPORTERS, and ${s.key} shows no one of the story (only people who play no one stand in it); dropped`);
    }
    // Whoever plays the story's people is dropped, the robbers' masked man as much as the reader.
    expect(staged(COCKPIT, ['masked-man']).unknown).toEqual([{ actor: 'a1', character: 'masked-man', plays: ['S-MASKED', 'S-ROBBERS'] }]);
    expect(strangerTo(shotPeopleOf(COCKPIT, byKey, plan), plan, 'onlooker')).toBeNull();
    // The cast check's keys for such a shot are the extras only.
    expect(castKeysFor(COCKPIT, plan, [], new Set(), v)).toEqual(['onlooker']);
    // The channel's presenter is no person of a story scene: a shot of it alone shows no one of the story.
    const NARRATOR = subject('S-NARRATOR', { name: v.presenter!.name, kind: 'CHARACTER', castKind: null, basis: 'FICTION' });
    const withNarrator = new Map([...byKey, [NARRATOR.key, NARRATOR]]);
    expect([...shotPeopleOf(shot('SH008', ['S-NARRATOR']), withNarrator, plan, v)!]).toEqual([]);
    expect([...shotPeopleOf(shot('SH008', ['S-NARRATOR', 'S-ROBBERS']), withNarrator, plan, v)!]).toEqual(['S-ROBBERS']);
  });

  it('SRC-1 (KI-833): the staging code falls back on no person of the story where the shot is no telling', () => {
    const sprites = (s: ShotInput, c: typeof sctx) => simpleStaging(s, c).params.actors.map((a) => a.poses[0]!.sprite);
    // With an extra in the plan, every shot naming no one of its own takes the extra.
    expect(sprites(COCKPIT, sctx)).toEqual([spritePath.base('onlooker')]);
    // Without one: the story's people tell a legend or stand around an absence, and no one stands in the cockpit.
    const noExtras = checkCastPlan(answer({ characters: answer().characters.filter((c) => c.key !== 'onlooker') }), ctx);
    const bare = { ...sctx, plan: noExtras };
    expect(storyPeople(bare, v, true)).toEqual([]);
    expect(sprites(COCKPIT, bare)).toEqual([]);
    expect(sprites(SKY, bare)).toEqual([]);
    const legend = sprites(shot('SH009', ['S-PILOT'], { spec: spec({ uncertaintyDevice: 'LABELLED_LEGEND' }) }), bare);
    expect(legend.length).toBeGreaterThan(0);
    expect(legend).toEqual(storyPeople(bare, v).map((p) => spritePath.base(p.c.key)));
    // A character for no subject that also plays someone of the story is no extra.
    const playing = checkCastPlan(answer({ characters: [...answer().characters.filter((c) => c.key !== 'onlooker'), character('onlooker', null, ['S-REPORTERS'])] }), ctx);
    expect(playing.characters.find((c) => c.key === 'onlooker')?.alsoPlays).toEqual(['S-REPORTERS']);
    expect(storyPeople({ ...bare, plan: playing }, v, true)).toEqual([]);
    expect(storyPeople(sctx, v, true).map((p) => p.c.key)).toEqual(['onlooker']);
  });

  it('SRC-1 (KI-833): a shot naming no one that presents a source is a telling; one about someone never shown is not', () => {
    // Story 1's split stage: two readers hold up what each paper reported, with no subject of their own (SH121, SH122).
    const SPLIT = shot('SH015', [], { spec: spec({ uncertaintyDevice: 'STYLISED_UNREAL', notes: ['Narration attributes this version to Expressen and TT.'] }) });
    const QUOTED = shot('SH016', [], { spec: spec({ description: "On 'According to Ratliff' the right reader opens his drawn magazine (test)." }) });
    const SHOWN = shot('SH017', [], { spec: spec({ uncertaintyDevice: 'SOURCE_SHOWN' }) });
    for (const s of [SPLIT, QUOTED, SHOWN]) {
      expect(citesSource(s)).toBe(true);
      expect(toldThroughAnyone(s)).toBe(true);
      expect(shotPeopleOf(s, byKey, plan)).toBeNull();
      expect(staged(s, ['reader']).on).toEqual(['reader']);
    }
    // Story 1's coffee counter (SH080): the pilot it never shows, his source held up by a reader in the corner. The
    // reader was taken for the pilot: a source cited is no telling in a shot that names someone never shown.
    const COUNTER = shot('SH018', ['S-PILOT'], { spec: spec({ purpose: "The pilot buys a coffee, attributed to TT's timeline (test)." }) });
    expect(citesSource(COUNTER)).toBe(true);
    expect(toldThroughAnyone(COUNTER, true)).toBe(false);
    expect([...shotPeopleOf(COUNTER, byKey, plan)!]).toEqual([]);
    expect(staged(COUNTER, ['reader', 'onlooker']).on).toEqual(['onlooker']);
    // A word of the record is no source shown (the helicopter reported stolen, found at a forest edge).
    const FOUND = shot('SH019', [], { spec: spec({ description: 'The helicopter, reported stolen, stands at a forest edge (test).' }) });
    expect(citesSource(FOUND)).toBe(false);
    expect([...shotPeopleOf(FOUND, byKey, plan)!]).toEqual([]);
    // The staging code's fallback: the story's people for the source, no one at the counter (no extra in the plan).
    const noExtras = checkCastPlan(answer({ characters: answer().characters.filter((c) => c.key !== 'onlooker') }), ctx);
    const bare = { ...sctx, plan: noExtras };
    const sprites = (s: ShotInput) => simpleStaging(s, bare).params.actors.map((a) => a.poses[0]!.sprite);
    expect(sprites(SPLIT)).toEqual(storyPeople(bare, v).map((p) => spritePath.base(p.c.key)));
    expect(sprites(SPLIT).length).toBeGreaterThan(0);
    expect(sprites(COUNTER)).toEqual([]);
  });

  it('SRC-1 (KI-833): the choreographer is told where anyone of the story may stand, and where only people who play no one', () => {
    expect(OWN_SHOTS_RULE).toContain('only where it is a telling (an ABSENCE shot, a legend, competing versions, a document, or a source the shot presents where it names no one');
    expect(OWN_SHOTS_RULE).toContain('a shot about someone never shown, even one whose source a reader holds up) takes only people who play no one');
    expect(choreographySystemPrompt(sayWhat)).toContain(OWN_SHOTS_RULE);
  });

  it('a channel without staging rules keeps its scenes as they were', () => {
    expect(stagingRules(history.profile)).toBeNull();
    expect(staged(ROOF, ['masked-man', 'reader'], { ...sctx, guide: history }).on).toEqual(['masked-man', 'reader']);
  });
});

describe("KI-793: the cast check's reason and count", () => {
  const extras = { limit: 4, left: 2 };
  it('names whom the dropped character plays, before the keys the shot may use', () => {
    const reason = castReason([{ actor: 'a2', character: 'reader', plays: ['S-REPORTERS'] }], ['masked-man', 'onlooker'], extras);
    expect(reason).toBe(
      '1 actor(s) dropped ("a2"): "reader" plays S-REPORTERS, none of this shot\'s people: give each of them a key of the cast this shot may use (masked-man, onlooker), or ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; 2 of the render\'s 4 extra people left)',
    );
    const both = castReason([{ actor: 'a1', character: 'court-judge' }, { actor: 'a2', character: 'reader', plays: ['S-REPORTERS'] }, { actor: 'a3', character: 'reader', plays: ['S-REPORTERS'] }], [], null);
    expect(both).toBe('3 actor(s) dropped ("a1", "a2", "a3"): no character "court-judge" in the cast; "reader" plays S-REPORTERS, none of this shot\'s people: stage the shot with the cast it has');
    // The unknown-cast reason is unchanged.
    expect(castReason([{ actor: 'a1', character: 'court-judge' }], [], null)).toBe('1 actor(s) dropped ("a1"): no character "court-judge" in the cast: stage the shot with the cast it has');
  });

  it("the render's cast check counts them apart from unknown cast", () => {
    const rules = stagingRules(sayWhat.profile)!;
    const problem = (shotKey: string, dropped: StagingProblem['dropped']): StagingProblem => ({ check: 'cast', sceneId: shotKey, shotKey, reason: castReason(dropped!, [], null), dropped });
    const left = [problem('SH001', [{ actor: 'a2', character: 'reader', plays: ['S-REPORTERS'] }, { actor: 'a3', character: 'court-judge' }])];
    const cast = (ps: StagingProblem[], first: StagingProblem[] = []) => stagingChecks(rules, ps, [], first).find((c) => c.name === 'cast')!;
    expect(cast(left).detail).toBe('1 actor(s) dropped as unknown cast and 1 as people of other shots; 1 shot(s) still break it after the re-staging: SH001 (2 actor(s) dropped ("a2", "a3"))');
    expect(cast([problem('SH003', [{ actor: 'a1', character: 'reader', plays: ['S-REPORTERS'] }])]).detail).toMatch(/^1 actor\(s\) dropped as people of other shots; /);
    expect(cast([], [problem('SH003', [{ actor: 'a1', character: 'reader', plays: ['S-REPORTERS'] }])])).toEqual({
      name: 'cast',
      ok: true,
      detail: "every actor is a character of the cast (the first staging dropped 1 actor(s) as people of other shots in SH003; staged again with the cast's keys)",
    });
  });
});
