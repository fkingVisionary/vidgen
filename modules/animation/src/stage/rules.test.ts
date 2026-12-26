import { CastCharacterSpec, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  ACTOR_HEIGHT,
  FLOOR_Y,
  MAX_ACTORS,
  MAX_OVERLAP,
  applyStagingRules,
  castAs,
  devicePops,
  drawnAs,
  facesLeft,
  isGroupEntry,
  overlapOf,
  singularOf,
  splitGroup,
} from './rules.ts';
import type { CastPlanCharacter } from './types.ts';

const actor = (id: string, x: number, height: number, o: Partial<StageActor> = {}): StageActor & { sizeGag?: boolean } => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.7, height, enter: { atMs: 0, from: 'left' }, hops: [], talk: [], zIndex: 10, ...o });

/** Revision 2, Q4: the staging rules code enforces on any choreography. */
describe('staging rules', () => {
  it('one floor line, heights in range and within ±10% of each other (a size gag exempt), at most four actors', () => {
    const notes: string[] = [];
    const out = applyStagingRules([actor('a', 0.1, 0.3), actor('b', 0.35, 0.9), actor('c', 0.6, 0.55), actor('d', 0.8, 0.3, { sizeGag: true } as Partial<StageActor>), actor('e', 0.9, 0.5)], notes);
    expect(out).toHaveLength(MAX_ACTORS);
    for (const a of out) expect(a.y).toBe(FLOOR_Y);
    const regular = out.filter((a) => a.id !== 'd').map((a) => a.height);
    for (const h of regular) expect(h).toBeGreaterThanOrEqual(ACTOR_HEIGHT.min);
    expect(Math.max(...regular) / Math.min(...regular)).toBeLessThanOrEqual(1.1 / 0.9 + 1e-6);
    expect(out.find((a) => a.id === 'd')!.height).toBe(0.3);
    expect(out.some((a) => 'sizeGag' in a)).toBe(false);
    expect(notes.join('\n')).toMatch(/only the first 4/);
  });

  it('spreads overlapping actors and turns them toward the action', () => {
    const notes: string[] = [];
    const out = applyStagingRules([actor('a', 0.48, 0.6), actor('b', 0.5, 0.6), actor('c', 0.52, 0.6)], notes);
    const xs = out.map((a) => a.x).sort((p, q) => p - q);
    for (let i = 1; i < out.length; i++) expect(overlapOf({ x: xs[i - 1]!, height: 0.6 }, { x: xs[i]!, height: 0.6 })).toBeLessThanOrEqual(MAX_OVERLAP + 1e-6);
    expect(notes.join('\n')).toMatch(/spread out/);
    // Sprites face right: the leftmost faces right (no flip), the rightmost is flipped toward the others.
    const sorted = [...out].sort((p, q) => p.x - q.x);
    expect(sorted[0]!.flip).toBeUndefined();
    expect(sorted.at(-1)!.flip).toBe(true);
  });

  it('people face the middle of their group, someone alone the middle of the frame: one rule (KI-982)', () => {
    const rows: [number[], boolean[]][] = [
      [[], []],
      [[0.4], [false]],
      [[0.5], [false]],
      [[0.51], [false]],
      [[0.52], [true]],
      [[0.5, 0.8], [false, true]],
      [[0.8, 0.5], [true, false]],
      [[0.2, 0.5, 0.8], [false, false, true]],
    ];
    for (const [xs, left] of rows) {
      expect(facesLeft(xs), JSON.stringify(xs)).toEqual(left);
      // The staging turns them the same way, whatever they were given.
      const apart = xs.map((x, i) => actor(`p${i}`, x, 0.4, { flip: !left[i] }));
      expect(applyStagingRules(apart, []).map((a) => !!a.flip), JSON.stringify(xs)).toEqual(left);
    }
  });

  it('brings a person on and off at the nearer side, never through the top or the bottom (CUT-4)', () => {
    // Story 1's hand-made cut: two robbers dropped in from the top of the frame, through a cage's roof onto a balcony.
    const notes: string[] = [];
    const out = applyStagingRules(
      [actor('a', 0.3, 0.55, { enter: { atMs: 200, from: 'top' }, exit: { atMs: 3000, to: 'bottom' } }), actor('b', 0.7, 0.55, { enter: { atMs: 0, from: 'bottom' }, exit: { atMs: 3000, to: 'top' } }), actor('c', 0.5, 0.55, { enter: { atMs: 0, from: 'here' } })],
      notes,
    );
    const by = (id: string) => out.find((a) => a.id === id)!;
    expect(by('a').enter).toEqual({ atMs: 200, from: 'left' });
    expect(by('a').exit).toEqual({ atMs: 3000, to: 'left' });
    expect(by('b').enter).toEqual({ atMs: 0, from: 'right' });
    expect(by('b').exit).toEqual({ atMs: 3000, to: 'right' });
    // A person already there, or coming on from a side, is left as they are.
    expect(by('c').enter).toEqual({ atMs: 0, from: 'here' });
    expect(notes.join('\n')).toMatch(/never passes through the scenery/);
    const quiet: string[] = [];
    applyStagingRules([actor('d', 0.4, 0.55), actor('e', 0.6, 0.55, { enter: { atMs: 0, from: 'right' }, exit: { atMs: 900, to: 'none' } })], quiet);
    expect(quiet.join('\n')).not.toMatch(/scenery/);
  });

  it('gives a shot without actors its device pops', () => {
    expect(devicePops('legend', 4000).map((p) => p.text)).toContain('THE LEGEND SAYS…');
    expect(devicePops('absence', 4000).every((p) => p.text === '?')).toBe(true);
    expect(devicePops('plain', 4000)).toHaveLength(1);
  });

  it('splits a group into single, visibly different people', () => {
    expect(singularOf('The florists of the tavern colleges')).toBe('florist');
    expect(singularOf('The crowd')).toBe('onlooker');
    const members = splitGroup({ key: 'the-florists-of-the-tavern-colleges', name: 'The florists of the tavern colleges', costume: 'black coats and white collars', features: 'clay pipes', role: 'traders', subjectKey: null, basis: 'GENERIC' });
    expect(members).toHaveLength(3);
    expect(new Set(members.map((m) => m.features)).size).toBe(3);
    for (const m of members) expect(m).toMatchObject({ group: 'the-florists-of-the-tavern-colleges', costume: 'black coats and white collars', name: expect.stringMatching(/^Florist \d$/) });
  });
});

describe('KI-978: who is a group is read from the noun of the name', () => {
  it('one person, whatever they belong to, come from or are numbered', () => {
    for (const name of [
      'the leader of the robbers',
      'Officer 2',
      'a guard from the depot',
      'The boss of the gang',
      'Helicopter crew member',
      'Depot staff member',
      'Police officer 1',
      'Robber no. 2',
      'Robber number 3',
      'Officer (one of the police)',
      'Reporter: the first at the depot',
      'a lanky college student',
      'A stocky family man',
      'One of the robbers',
      "the robbers' leader",
      'Clerk - bank staff',
      'Jury foreman',
      'Ex-soldier',
      'Carmen',
      'Thomas',
      'Thomas Andrews',
      'The boss',
      'The witness',
      'Mrs Jones',
      // A surname in s is no plural for an article before it.
      'The pilot Thomas Andrews',
      'The robber Butch Davies',
      'The late Mr Hastings',
    ]) {
      expect({ name, group: isGroupEntry(name) }).toEqual({ name, group: false });
    }
  });

  it('several people: a count, a plural, one word for many', () => {
    for (const name of [
      'three robbers',
      '3 robbers',
      'the police',
      'The robbers',
      'Bank Robbers',
      'Bystanders',
      'The Smugglers',
      'The wardens',
      'Serbian police officers',
      'Two of the guards',
      'Both guards',
      'Members of the gang',
      'The jury',
      'The policemen',
      'The men in black',
      'passers-by',
      'The Andersson family',
      'The 21 G4S staff in the building',
    ]) {
      expect({ name, group: isGroupEntry(name) }).toEqual({ name, group: true });
    }
  });

  it('the storyboard decides first: a person of it is never split, a real group only by its own name', () => {
    const cast = (name: string, castKind: string | null) =>
      ({ name, castKind }) as unknown as NonNullable<Parameters<typeof castAs>[1]>;
    const table: [string, ReturnType<typeof cast> | null, ReturnType<typeof castAs>, string?][] = [
      ['The student', cast('the student', 'REAL_ROLE'), 'one'],
      ['Harold Benton', cast('Harold Benton', 'REAL_PERSON'), 'one'],
      // A real person is one, however their name is written.
      ['the late mr hastings', cast('the late mr hastings', 'REAL_PERSON'), 'one'],
      // Worded as several, a role is still one person: one of them.
      ['The prosecutors', cast('the prosecutors', 'REAL_ROLE'), 'one of them'],
      ['Two men in grey', cast('the student', 'REAL_ROLE'), 'one of them'],
      // The art director named one of the court's people; the court itself is several.
      ['Judge', cast('the district court', 'REAL_GROUP'), 'one'],
      ['The court', cast('the district court', 'REAL_GROUP'), 'group'],
      ['Air force pilot', cast('the Swedish Air Force', 'REAL_GROUP'), 'one'],
      ['Robber 2', cast('the robbers', 'REAL_GROUP'), 'one'],
      ['The robbers', cast('the robbers', 'REAL_GROUP'), 'group'],
      ['Three onlookers', null, 'group'],
      ['An onlooker', null, 'one'],
      // A name that may be either is settled by whom its description opens with.
      ['Wardens', null, 'group', 'men and women in grey'],
      ['Wardens', null, 'one', 'a stern man in grey'],
      ['The couple next door', null, 'group', 'an elderly couple in dressing gowns'],
      ['Detective', null, 'one', 'two men in grey'],
      ['Wardens', cast('the warden', 'REAL_ROLE'), 'one', 'people in grey'],
    ];
    for (const [name, subject, as, said] of table)
      expect({ name, as: castAs(name, subject, said) }).toEqual({ name, as });
  });

  it('draws a group as three single people, and a role worded as several as one of them under its own key', () => {
    const c = (o: Partial<CastPlanCharacter>): CastPlanCharacter => ({
      key: 'x',
      name: 'X',
      subjectKey: 'S1',
      basis: 'GENERIC',
      reuse: false,
      description: 'people in grey',
      costume: 'a navy peaked cap with a plain round badge, navy trousers',
      features: 'tall',
      role: 'r',
      genericFigure: null,
      group: null,
      ...o,
    });
    const three = drawnAs(c({ key: 'guards', name: 'The guards' }), null, false, true);
    expect(three.map((m) => m.name)).toEqual(['Guard 1', 'Guard 2', 'Guard 3']);
    // Their words are plain already: the cap keeps its badge.
    for (const m of three) expect(m.costume).toBe('a navy peaked cap with a plain round badge, navy trousers');
    const role = { name: 'the prosecutors', castKind: 'REAL_ROLE' } as unknown as Parameters<typeof drawnAs>[1];
    const [one, ...rest] = drawnAs(c({ key: 'prosecutors', name: 'The prosecutors' }), role, false, true);
    expect(rest).toEqual([]);
    expect(one).toMatchObject({ key: 'prosecutors', name: 'Prosecutor 1', group: null });
    // One person whose words open with several: those words go, never the person.
    expect(drawnAs(c({ name: 'A guard', description: 'two men in grey; a tall one' }), null, false, true)).toEqual([
      c({ name: 'A guard', description: 'a tall one' }),
    ]);
    expect(drawnAs(c({ name: 'A guard', description: 'two men in grey' }), null, false, true)[0]!.description).toBe(
      'an ordinary person',
    );
    // A fictional character is one person by definition, and one the painter accepts: it refuses a group's name.
    for (const name of ['The twins', 'The brothers', 'Three soldiers']) {
      const fiction = drawnAs(c({ key: 'they', name, basis: 'FICTION' }), null, false, true);
      expect(fiction).toHaveLength(1);
      expect(fiction[0]).toMatchObject({ key: 'they', basis: 'FICTION', group: null });
      const { key, name: called, description, role, basis, costume, features } = fiction[0]!;
      const spec = { key, name: called, description, role, basis, costume, features };
      expect({ name, ok: CastCharacterSpec.safeParse(spec).success }).toEqual({ name, ok: true });
    }
    // The guide keeps the name the channel gave them.
    expect(drawnAs(c({ name: "The viewer's companion", basis: 'FICTION' }), null, false, true)[0]!.name).toBe(
      "The viewer's companion",
    );
  });
});
