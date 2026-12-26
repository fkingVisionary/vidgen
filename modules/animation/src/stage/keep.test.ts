import { ProviderError } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { MAX_PLAN_CHARACTERS } from './direction.ts';
import { setNeedOfRow } from './plan.ts';
import { KEEP_VERSION, asReused, drawingStands, itemsShown, keptCastKey, keptFits, loadKeptCast, saveKeptCast, stagedKeys, stagedSubjects, storyCastBrief, storyCastOfPlan, storyCastOfRender, withStoryCast, type KeptCast, type StoryCast } from './keep.ts';
import type { CastIndex, CastPlan, CastPlanCharacter } from './types.ts';

/**
 * KEEP-1 (KI-886), the owner after story 1's eighth render: "the cast and crew should not have to be re made between
 * renders? We have basically been happy with the characters for ages but we keep re genning shit it's a waste". The
 * eighth render ran the art director again (a finished render cleared its saved steps), cast the story anew and drew
 * 47 new pictures. A story now keeps its cast: taken as it is for the same shots, and held to for other shots.
 */

const shots = SAY_WHAT_FIXTURE.shots;
const person = (key: string, subjectKey: string | null, o: Partial<CastPlanCharacter> = {}): CastPlanCharacter => ({ key, name: key.replace(/-/g, ' '), subjectKey, basis: 'GENERIC', reuse: false, description: `${key}, a person`, costume: 'a coat', features: 'a hat', role: 'a part', genericFigure: null, group: null, ...o });
const plan = (o: Partial<CastPlan> = {}): CastPlan => ({ source: 'ai', period: 'today', characters: [], unseen: [], props: [], sets: [], notes: [], ...o });
const library = (o: { characters?: string[]; sets?: [string, string][]; props?: [string, string][] }): CastIndex => ({
  characters: (o.characters ?? []).map((key) => ({ key, name: key, description: key, basis: 'GENERIC', nameLabel: false, poses: [] })),
  sets: (o.sets ?? []).map(([key, name]) => ({ key, name, description: `${name}, empty` })),
  props: (o.props ?? []).map(([key, name]) => ({ key, name, description: `a ${name}` })),
});

describe('KEEP-1: a story keeps its cast from one render to the next', () => {
  it('a kept cast is taken as it is only for the same staged shots, each showing the same people', () => {
    const staged = stagedKeys(shots);
    expect(staged).toEqual(['SH001', 'SH002', 'SH003', 'SH004', 'SH005']);
    const subjects = stagedSubjects(shots);
    expect(subjects.SH003).toEqual(['CS02', 'CS07']);
    expect(keptFits({ shots: [...staged].reverse(), subjects }, shots)).toBe(true);
    expect(keptFits({ shots: staged.slice(1), subjects }, shots)).toBe(false);
    expect(keptFits({ shots: [...staged.slice(1), 'SH009'], subjects }, shots)).toBe(false);
    // The storyboard changed who is in a shot (same keys): the art director is asked, held to the kept cast.
    expect(keptFits({ shots: staged, subjects: { ...subjects, SH004: ['CS04', 'CS06'] } }, shots)).toBe(false);
  });

  it('a kept plan reuses every picture the library now holds, and only those: none is drawn again, a lost one is', () => {
    const kept = plan({ characters: [person('guard', 'CS01'), person('clerk', 'CS02', { reuse: true })], props: [{ key: 'jug', name: 'jug', description: 'a jug', reuse: false, sizeVsPerson: 0.2 }], sets: [{ key: 'set-yard', name: 'yard', description: 'a yard', reuse: false, shots: ['SH001'] }] });
    const now = asReused(kept, library({ characters: ['guard'], sets: [['set-yard', 'yard']], props: [['jug', 'jug']] }));
    expect(now.characters.map((c) => [c.key, c.reuse])).toEqual([['guard', true], ['clerk', false]]);
    expect(now.props[0]!.reuse).toBe(true);
    expect(now.sets[0]!.reuse).toBe(true);
  });

  it('the same subjects are played by the same people: a new person for one of them is dropped, and the subject from his other parts', () => {
    const story: StoryCast = { from: 'render r7', characters: [{ ...person('masked-man', 'CS01'), alsoPlays: [] }, { ...person('old-clerk', 'CS02'), alsoPlays: ['CS03'] }], sets: [], props: [] };
    const answer = plan({ characters: [person('robber-anew', 'CS01'), person('teller', 'CS05', { alsoPlays: ['CS03', 'CS06'] }), person('banker', 'CS04')] });
    const { plan: held, notes } = withStoryCast(answer, story, { cast: library({ characters: ['masked-man', 'old-clerk'] }), shots });
    expect(held.characters.map((c) => [c.key, c.subjectKey, c.reuse, c.alsoPlays ?? []])).toEqual([
      ['masked-man', 'CS01', true, []],
      ['old-clerk', 'CS02', true, ['CS03']],
      ['teller', 'CS05', false, ['CS06']],
      ['banker', 'CS04', false, []],
    ]);
    // The plan's words for the part stay with the story's person.
    expect(held.characters[0]!.role).toBe('a part');
    expect(notes).toEqual([
      "1 person(s) of the new plan replaced by the story's own (render r7): the same subjects are played by the same people",
      "new people for subjects the story's cast does not play: teller, banker",
    ]);
  });

  it('a person whose picture the library no longer holds, or whom the story now leaves unseen, is not kept', () => {
    const story: StoryCast = { from: 'render r7', characters: [{ ...person('masked-man', 'CS01'), alsoPlays: [] }, { ...person('pilot', 'CS07'), alsoPlays: [] }], sets: [], props: [] };
    const answer = plan({ characters: [person('robber-anew', 'CS01')], unseen: [{ subjectKey: 'CS07', name: 'the pilot', why: 'never published', characters: [] }] });
    const { plan: held } = withStoryCast(answer, story, { cast: library({ characters: ['pilot'] }), shots });
    expect(held.characters.map((c) => c.key)).toEqual(['robber-anew']);
  });

  it('each staged shot keeps its place; the new plan keeps only the shots the story never set', () => {
    const story: StoryCast = { from: 'render r7', characters: [], sets: [{ key: 'set-depot-yard', name: 'depot yard', description: 'a yard', shots: ['SH001', 'SH002', 'SH099'] }, { key: 'set-gone', name: 'gone', description: 'x', shots: ['SH003'] }], props: [] };
    const answer = plan({ sets: [{ key: 'set-yard-anew', name: 'yard', description: 'a yard', reuse: false, shots: ['SH001', 'SH002', 'SH003'] }, { key: 'set-office', name: 'office', description: 'an office', reuse: false, shots: ['SH004', 'SH005'] }, { key: 'set-car-park', name: 'car park', description: 'a car park', reuse: false, shots: ['SH002'] }] });
    const { plan: held, notes } = withStoryCast(answer, story, { cast: library({ sets: [['set-depot-yard', 'depot yard']] }), shots });
    expect(held.sets.map((s) => [s.key, s.reuse, s.shots])).toEqual([
      ['set-depot-yard', true, ['SH001', 'SH002']],
      ['set-yard-anew', false, ['SH003']],
      ['set-office', false, ['SH004', 'SH005']],
    ]);
    expect(notes).toEqual(["places of the new plan not used, its shots kept in the story's own places: set-car-park"]);
  });

  it('KI-981: a place of the story planned as one wide view is still one when its drawing is made again', () => {
    const place = (key: string, shots: string[], o: Partial<CastPlan['sets'][number]> = {}) => ({
      key,
      name: key,
      description: `a ${key}`,
      reuse: false,
      shots,
      ...o,
    });
    const wide = { view: 'WIDE' as const };
    const kept = plan({
      sets: [place('roof', ['SH001'], wide), place('vault', ['SH002']), place('yard', ['SH003'])],
    });
    const story = storyCastOfPlan(kept, 'the cast kept for this story');
    // The storyboard changed: the art director is asked again. The yard has a vehicle now; the roof goes unnamed.
    const answer = plan({ sets: [place('yard', ['SH003'], wide), place('office', ['SH004', 'SH005'])] });
    const inUse = library({ sets: [['roof', 'roof'], ['vault', 'vault'], ['yard', 'yard']] });
    const { plan: held } = withStoryCast(answer, story, { cast: inUse, shots });
    // A redraw is asked for from the library's row, which has no view: the plan says it (setNeedOfRow).
    const again = (of: CastPlan, key: string) => setNeedOfRow({ key, name: key, description: `a ${key}` }, of).spec;
    expect(held.sets.map((s) => [s.key, s.reuse, again(held, s.key).view])).toEqual([
      ['roof', true, 'WIDE'],
      ['vault', true, undefined],
      ['yard', true, 'WIDE'],
      ['office', false, undefined],
    ]);
    // A plan taken as it is keeps it too; a place that had none is given no field.
    expect(again(asReused(kept, inUse), 'roof').view).toBe('WIDE');
    expect(held.sets[1]).not.toHaveProperty('view');
    expect(story.sets[1]).not.toHaveProperty('view');
  });

  it("a new thing named as one of the story's things is that thing", () => {
    const story: StoryCast = { from: 'render r7', characters: [], sets: [], props: [{ key: 'white-van', name: 'White van', description: 'a white van' }] };
    const answer = plan({ props: [{ key: 'a-white-van-2', name: 'A white van', description: 'a van, white', reuse: false, sizeVsPerson: 1.1, large: true }, { key: 'jug', name: 'jug', description: 'a jug', reuse: false, sizeVsPerson: 0.2 }] });
    const { plan: held } = withStoryCast(answer, story, { cast: library({ props: [['white-van', 'White van']] }), shots });
    expect(held.props.map((p) => [p.key, p.reuse, p.sizeVsPerson, p.large ?? false])).toEqual([
      ['white-van', true, 1.1, true],
      ['jug', false, 0.2, false],
    ]);
  });

  it("KI-896: held, the plan keeps the story's period and its things the size the story has them at; not held, it is the plan it always was", () => {
    const kept = plan({
      period: 'Haarlem and Amsterdam, 1634–1637',
      props: [
        { key: 'white-van', name: 'White van', description: 'a white van', reuse: true, sizeVsPerson: 1.4, large: true },
        { key: 'jug', name: 'jug', description: 'a jug', reuse: true, sizeVsPerson: 0.2 },
        { key: 'crate', name: 'crate', description: 'a crate', reuse: false, sizeVsPerson: 0.5 },
      ],
    });
    const story = storyCastOfPlan(kept, 'the cast kept for this story');
    expect(story.period).toBe('Haarlem and Amsterdam, 1634–1637');
    // Asked again: the same story's period in other words, the van named anew and smaller, the jug by its key and
    // larger, the crate (never drawn: not in the library) and a ladder the story did not have.
    const answer = plan({
      period: 'Amsterdam, 1634–1637',
      props: [
        { key: 'a-white-van-2', name: 'A white van', description: 'a van, white', reuse: false, sizeVsPerson: 1.1 },
        { key: 'jug', name: 'jug', description: 'a jug', reuse: true, sizeVsPerson: 0.23, large: true },
        { key: 'crate', name: 'crate', description: 'a crate', reuse: false, sizeVsPerson: 0.6 },
        { key: 'ladder', name: 'ladder', description: 'a ladder', reuse: false, sizeVsPerson: 0.8 },
      ],
    });
    const cast = library({ props: [['white-van', 'White van'], ['jug', 'jug']] });
    const sized = (p: CastPlan) => p.props.map((x) => [x.key, x.reuse, x.sizeVsPerson, x.large ?? false]);

    const held = withStoryCast(answer, story, { cast, shots, hold: true });
    expect(held.plan.period).toBe('Haarlem and Amsterdam, 1634–1637');
    expect(sized(held.plan)).toEqual([
      ['white-van', true, 1.4, true],
      ['jug', true, 0.2, false],
      ['crate', false, 0.6, false],
      ['ladder', false, 0.8, false],
    ]);
    expect(held.notes).toEqual([
      '2 thing(s) of the story kept at the size the story has them at (the cast kept for this story): white-van, jug',
      'the story\'s period kept as it was (the cast kept for this story): "Haarlem and Amsterdam, 1634–1637", where the new plan said "Amsterdam, 1634–1637"',
    ]);
    expect(held.plan.notes).toEqual(held.notes);

    // Not held (the default, and what a render is made with unless it takes the story's kept staging).
    for (const a of [{ cast, shots }, { cast, shots, hold: false }]) {
      const plain = withStoryCast(answer, story, a);
      expect(plain.plan.period).toBe('Amsterdam, 1634–1637');
      expect(sized(plain.plan)).toEqual([
        ['white-van', true, 1.1, false],
        ['jug', true, 0.23, true],
        ['crate', false, 0.6, false],
        ['ladder', false, 0.8, false],
      ]);
      expect(plain.notes).toEqual([]);
    }

    // The plan already as the story has it: held, nothing is said and nothing moves.
    const same = withStoryCast(plan({ period: kept.period, props: kept.props }), story, { cast, shots, hold: true });
    expect([same.plan.period, sized(same.plan), same.notes]).toEqual([kept.period, [['white-van', true, 1.4, true], ['jug', true, 0.2, false], ['crate', false, 0.5, false]], []]);

    // A story's cast read from a render's report holds no period and no sizes: the plan's own stand.
    const fromReport: StoryCast = { from: 'render r7', characters: [], sets: [], props: [{ key: 'white-van', name: 'White van', description: 'a white van' }] };
    const read = withStoryCast(answer, fromReport, { cast, shots, hold: true });
    expect([read.plan.period, sized(read.plan)[0], read.notes]).toEqual(['Amsterdam, 1634–1637', ['white-van', true, 1.1, false], []]);
  });

  it('the cast stays within its limit: the story-subject players first, extras last', () => {
    const story: StoryCast = { from: 'render r7', characters: Array.from({ length: 4 }, (_, i) => ({ ...person(`crowd-${i}`, null), alsoPlays: [] })), sets: [], props: [] };
    const answer = plan({ characters: Array.from({ length: 10 }, (_, i) => person(`p-${i}`, `CS0${(i % 7) + 1}`)) });
    const { plan: held, notes } = withStoryCast(answer, story, { cast: library({ characters: story.characters.map((c) => c.key) }), shots });
    expect(held.characters).toHaveLength(MAX_PLAN_CHARACTERS);
    expect(held.characters.slice(0, 10).map((c) => c.key)).toEqual(answer.characters.map((c) => c.key));
    expect(held.characters.slice(10).map((c) => c.key)).toEqual(['crowd-0', 'crowd-1']);
    expect(notes).toContain(`2 character(s) over the cast's ${MAX_PLAN_CHARACTERS} left out: crowd-2, crowd-3`);
  });

  it("an earlier render's cast: who played each subject (its report), each shot's place and the things its scenes showed", () => {
    const report = { castPlan: { source: 'ai', period: 'today', characters: [{ key: 'masked-man', name: 'masked man', reuse: true, basis: 'GENERIC', subjectKey: 'CS01', alsoPlays: ['CS03'], costume: 'black', features: 'mask', description: 'a man' }, { key: 'lost-one', name: 'lost', reuse: false, basis: 'GENERIC', subjectKey: 'CS02', costume: 'c', features: 'f', description: 'd' }], props: [], sets: [], notes: [] } };
    const stage = (shotKey: string, set: string, props: string[] = []) => ({ shotKey, template: 'stage', params: { set: { background: `cast/sets/${set}.png` }, props: props.map((p) => ({ sprite: `cast/props/${p}.png` })) } });
    const spec = { scenes: [stage('SH001', 'set-yard', ['white-van']), stage('SH002', 'set-yard'), stage('SH003', 'set-roof', ['rope']), { shotKey: null, template: 'title-flash', params: {} }] };
    const story = storyCastOfRender({ id: 'r7', report, spec }, library({ characters: ['masked-man'], sets: [['set-yard', 'depot yard']], props: [['white-van', 'white van']] }))!;
    expect(story.from).toBe('render r7');
    expect(story.characters.map((c) => [c.key, c.subjectKey, c.alsoPlays])).toEqual([['masked-man', 'CS01', ['CS03']]]);
    expect(story.sets).toEqual([{ key: 'set-yard', name: 'depot yard', description: 'depot yard, empty', shots: ['SH001', 'SH002'] }]);
    expect(story.props).toEqual([{ key: 'white-van', name: 'white van', description: 'a white van' }]);
    expect(storyCastOfRender({ id: 'r1', report: {}, spec }, library({}))).toBeNull();
    const brief = storyCastBrief(story);
    expect(brief).toMatch(/^THE STORY'S CAST SO FAR/);
    expect(brief).toContain('- masked-man — masked man plays CS01, also CS03: a man; costume: black; features: mask');
    expect(brief).toContain('- set-yard — depot yard: shots SH001, SH002');
    expect(brief).toContain('- white-van — white van');
  });

  describe('a drawing a finished video shows is not drawn again for what the cast review says of it (KI-965)', () => {
    const spec = {
      scenes: [
        { shotKey: 'SH001', template: 'stage', params: { set: { background: 'cast/sets/set-yard.png' }, actors: [{ poses: [{ sprite: 'cast/characters/guard/points.png' }] }], props: [{ sprite: 'cast/props/white-van.png' }] } },
        { shotKey: null, template: 'title-flash', params: { text: 'cast' } },
      ],
      captions: null,
    };
    const at = (hour: number) => new Date(Date.UTC(2026, 11, 20, hour));
    const video = (o: { hour?: number; flagged?: object[]; spec?: unknown } = {}) => ({ finishedAt: at(o.hour ?? 12), shown: itemsShown(o.spec ?? spec), report: { castReview: { ran: true, flagged: o.flagged ?? [] } } });
    const guard = { kind: 'character', key: 'guard', madeAt: at(9) };

    it('reads what a video shows from its pictures: a person is shown in any of their poses', () => {
      expect([...itemsShown(spec)].sort()).toEqual(['character:guard', 'pose:guard/points', 'prop:white-van', 'set:set-yard']);
      expect(itemsShown(null).size).toBe(0);
    });

    it('stands once a video finished after it was made; one never shown, or drawn since, does not', () => {
      expect(drawingStands(guard, [video()])).toBe(true);
      expect(drawingStands({ kind: 'prop', key: 'white-van', madeAt: at(11) }, [video()])).toBe(true);
      expect(drawingStands({ kind: 'pose', key: 'guard/runs', madeAt: at(9) }, [video()])).toBe(false);
      expect(drawingStands({ ...guard, madeAt: at(13) }, [video()])).toBe(false);
      expect(drawingStands({ ...guard, madeAt: null }, [video()])).toBe(false);
      expect(drawingStands(guard, [])).toBe(false);
      expect(drawingStands(guard, [{ ...video(), finishedAt: null }])).toBe(false);
    });

    it('a fault its last video was left with is still owed a try; one left on purpose is not', () => {
      const flag = (o: object) => ({ kind: 'character', key: 'guard', issue: 'two left hands', regenerated: true, fixed: false, ...o });
      expect(drawingStands(guard, [video({ flagged: [flag({})] })])).toBe(false);
      expect(drawingStands(guard, [video({ flagged: [flag({ fixed: true })] })])).toBe(true);
      expect(drawingStands(guard, [video({ flagged: [flag({ regenerated: false, kept: true })] })])).toBe(true);
      expect(drawingStands(guard, [video({ flagged: [flag({ key: 'judge' })] })])).toBe(true);
      // The newest video that shows it decides, past one that does not show it.
      const without = video({ hour: 20, spec: { scenes: [] } });
      expect(drawingStands(guard, [without, video(), video({ hour: 10, flagged: [flag({})] })])).toBe(true);
      expect(drawingStands(guard, [without, video({ flagged: [flag({})] }), video({ hour: 10 })])).toBe(false);
      // A report from before the review had one, or that cannot be read, holds nothing against it.
      expect(drawingStands(guard, [{ ...video(), report: null }])).toBe(true);
    });
  });

  it('a kept plan read back for other shots is the story so far, as it was', () => {
    const kept = plan({ characters: [person('guard', 'CS01', { alsoPlays: ['CS03'] })], sets: [{ key: 'set-yard', name: 'yard', description: 'a yard', reuse: true, shots: ['SH001'] }], props: [{ key: 'van', name: 'van', description: 'a van', reuse: true, sizeVsPerson: 1.1, large: true }] });
    const story = storyCastOfPlan(kept, 'the cast kept for this story');
    expect(story.characters[0]).toMatchObject({ key: 'guard', subjectKey: 'CS01', alsoPlays: ['CS03'], role: 'a part', genericFigure: null, group: null });
    expect(story.sets).toEqual([{ key: 'set-yard', name: 'yard', description: 'a yard', shots: ['SH001'] }]);
    expect(story.props).toEqual([{ key: 'van', name: 'van', description: 'a van', sizeVsPerson: 1.1, large: true }]);
  });

  it('kept in storage per story; one that cannot be read, or is of another story, is no kept cast', async () => {
    const files = new Map<string, Uint8Array>();
    const storage = {
      put: async (key: string, body: Uint8Array | string) => {
        files.set(key, typeof body === 'string' ? new TextEncoder().encode(body) : body);
        return { key, size: 0 } as never;
      },
      get: async (key: string) => files.get(key)!,
      head: async (key: string) => (files.has(key) ? ({ key, size: files.get(key)!.length } as never) : null),
    };
    expect(await loadKeptCast(storage, 'p1')).toBeNull();
    const kept: KeptCast = { version: KEEP_VERSION, projectId: 'p1', renderId: 'r9', storyboardVersion: 3, shots: ['SH001'], subjects: { SH001: ['CS01', 'CS02'] }, plan: plan({ characters: [person('guard', 'CS01')] }) as unknown as KeptCast['plan'], savedAt: '2026-12-21T01:00:00.000Z' };
    await saveKeptCast(storage, kept);
    expect([...files.keys()]).toEqual([keptCastKey('p1')]);
    expect(keptCastKey('p1')).toBe('animation/keep/p1/cast.json');
    expect(await loadKeptCast(storage, 'p1')).toEqual(kept);
    files.set(keptCastKey('p2'), files.get(keptCastKey('p1'))!);
    expect(await loadKeptCast(storage, 'p2')).toBeNull();
    files.set(keptCastKey('p1'), new TextEncoder().encode('{"version":1'));
    expect(await loadKeptCast(storage, 'p1')).toBeNull();
  });

  it('KI-970: a storage that does not answer is an error, thrown as it is; an object that is not there is no kept cast', async () => {
    const down = new ProviderError('mock', 'HEAD: HTTP 503', true, { status: 503 });
    const refused = new ProviderError('mock', 'HEAD: HTTP 403', false, { status: 403 });
    const gone = new ProviderError('mock', 'GET: HTTP 404', false, { status: 404 });
    const there = async () => ({ key: 'k' }) as never;
    const storage = (head: () => Promise<never>, get: () => Promise<never>) => ({ head, get });
    const fails = (err: Error) => async (): Promise<never> => { throw err; };
    await expect(loadKeptCast(storage(fails(down), fails(down)), 'p1')).rejects.toBe(down);
    await expect(loadKeptCast(storage(there, fails(down)), 'p1')).rejects.toBe(down);
    await expect(loadKeptCast(storage(fails(refused), fails(refused)), 'p1')).rejects.toBe(refused);
    // Taken away between the look and the read.
    expect(await loadKeptCast(storage(there, fails(gone)), 'p1')).toBeNull();
    expect(await loadKeptCast(storage(async () => null as never, fails(down)), 'p1')).toBeNull();
  });
});
