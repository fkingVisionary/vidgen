import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { choreographySchema } from '../sfx/prompt.ts';
import { derivedCastPlan } from './direction.ts';
import { STAGE_KEEP_VERSION, basisChanges, emptyTake, keptCallsOf, keptStagingKey, loadKeptStaging, loadKeptStagingOfRender, planEntryId, saveKeptStaging, sentBack, stagingTold, staleWhy, takeKept, usesOf, type KeptShot, type KeptStaging, type KeptTake } from './keep-staging.ts';
import { choreographyPrompt, choreographySystemPrompt, planBrief } from './prompts.ts';
import { SceneOutput } from './schemas.ts';
import { popFreeSchema } from './staging.ts';
import { storyTag, tagged } from './story-keys.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, StoryKeys } from './types.ts';

/**
 * STAGEKEEP-1 (KI-896), the second engineer's proofs. A kept scene is taken only while what the choreographer is told
 * of its shot is what it was told when the scene was staged, so the key must move with EVERY word a real call says of a
 * shot, and with nothing a call does not say. These tests hold the key (stagingTold, the one function a render keys by)
 * against the text the real prompt builder writes, one changed input at a time, for every input there is.
 */

type Told = Parameters<typeof stagingTold>[0];
const GUIDE = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const FX = SAY_WHAT_FIXTURE;
const NO_CAST: CastIndex = { characters: [], props: [], sets: [] };
const DERIVED = derivedCastPlan({ shots: FX.shots, subjects: FX.subjects, cast: NO_CAST, period: FX.period, people: true });
/** The art director's plan of the story, with a thing in it (the derived plan casts people and places only). */
const PLAN: CastPlan = { ...DERIVED, props: [...DERIVED.props, { key: 'hand-bell', name: 'Hand bell', description: 'a small brass hand bell with a wooden handle', reuse: false, sizeVsPerson: 0.14 }] };
const BASE: Told = { guide: GUIDE, title: FX.title.text, plan: PLAN, shots: FX.shots, words: FX.words, subjects: FX.subjects, versions: ['choreography-1', 'staging-1'], provider: 'a-provider', model: 'a-model', effort: 'medium', maxTokens: 16000 };

/**
 * What a real call of the render tells its choreographer, in the parts the take keys by. `common`: what every call is
 * told whatever its shots (the system prompt, the lines above the cast list, the cast list's heading with the period,
 * and which answer shape it is asked in). `shots`: per shot, the words the call says of that shot alone (the prompt
 * after the cast list, in a call of that one shot) and the art director's sets that list it.
 */
function real(a: Told): { common: string; shots: Map<string, string> } {
  const brief = planBrief(a.plan, NO_CAST);
  const shape = [choreographySchema(a.guide) === choreographySchema(GUIDE) ? 'the base shape' : 'another shape', popFreeSchema(a.guide) === null ? 'pops' : 'no pops'];
  let head = '';
  const shots = new Map<string, string>();
  for (const shot of a.shots) {
    const prompt = choreographyPrompt({ title: a.title, section: 'S', shots: [shot], words: a.words, subjects: a.subjects, cast: NO_CAST, guide: a.guide, plan: a.plan });
    const at = prompt.indexOf(brief);
    if (at < 0) throw new Error('the cast list is not in the call');
    head = prompt.slice(0, at);
    const sets = a.plan.sets.filter((s) => s.shots.includes(shot.key)).map((s) => s.key).sort();
    shots.set(shot.key, JSON.stringify([prompt.slice(at + brief.length), sets]));
  }
  return { common: JSON.stringify([choreographySystemPrompt(a.guide), head, brief.split('\n')[0], shape]), shots };
}

type Leaf = { path: (string | number)[]; value: unknown };
/** Every leaf value of a JSON-like value, with its path. */
function leaves(value: unknown, path: (string | number)[] = []): Leaf[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, [...path, i]));
  if (value !== null && typeof value === 'object') return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => leaves(v, [...path, k]));
  return [{ path, value }];
}
/**
 * A copy of `value` with the leaf at `path` changed: a text gets a word more, a number grows, a flag flips, a null is a
 * text.
 */
function changed<T>(value: T, path: readonly (string | number)[]): T {
  if (!path.length) {
    const v: unknown = value;
    return (typeof v === 'string' ? `${v} zzz` : typeof v === 'number' ? v + 1000 : typeof v === 'boolean' ? !v : 'zzz') as T;
  }
  const [key, ...rest] = path;
  if (Array.isArray(value)) return value.map((v: unknown, i) => (i === key ? changed(v, rest) : v)) as T;
  return { ...(value as Record<string, unknown>), [key!]: changed((value as Record<string, unknown>)[key as string], rest) } as T;
}

const BASE_REAL = real(BASE);
const BASE_TOLD = stagingTold(BASE);

/**
 * One changed input, held against the real call: the shots whose words in a call changed are exactly the shots whose
 * key changed, and what every call is told changed exactly where the basis did. An input the prompt builder cannot
 * word any more (a kind it does not know) is no render's input: skipped, and counted.
 */
function held(now: Told): 'skipped' | { shots: string[]; basis: string[] } {
  let told: ReturnType<typeof real>;
  try {
    told = real(now);
  } catch {
    return 'skipped';
  }
  const key = stagingTold(now);
  const moved = [...BASE_REAL.shots.keys()].filter((k) => told.shots.get(k) !== BASE_REAL.shots.get(k));
  const keyed = [...BASE_TOLD.ids.keys()].filter((k) => key.ids.get(k) !== BASE_TOLD.ids.get(k));
  expect(keyed).toEqual(moved);
  const basis = basisChanges(BASE_TOLD.basis, key.basis);
  expect(basis.length > 0).toBe(told.common !== BASE_REAL.common);
  return { shots: keyed, basis };
}

describe('STAGEKEEP-1 (KI-896), reviewed: the key covers every word a real call says of a shot, and nothing else', () => {
  it('the same inputs give the same key, in whatever order the shots, words and subjects come', () => {
    const again = stagingTold({ ...BASE, shots: [...BASE.shots].reverse(), subjects: [...BASE.subjects].reverse() });
    expect(basisChanges(BASE_TOLD.basis, again.basis)).toEqual([]);
    expect([...again.ids].sort()).toEqual([...BASE_TOLD.ids].sort());
    expect(BASE_TOLD.ids.size).toBe(FX.shots.length);
    expect(new Set(BASE_TOLD.ids.values()).size).toBe(FX.shots.length);
  });

  it("EVERY INPUT OF A SHOT: each value of each shot (its storyboard text, its timing, its subjects), changed alone, moves that shot's key exactly when a real call's words of that shot move", () => {
    let told = 0;
    let silent = 0;
    let skipped = 0;
    FX.shots.forEach((shot, i) => {
      for (const leaf of leaves(shot)) {
        const r = held({ ...BASE, shots: BASE.shots.map((s, j) => (j === i ? changed(s, leaf.path) : s)) });
        if (r === 'skipped') skipped++;
        else if (leaf.path[0] === 'key') {
          // Another key is another shot: the old one is gone from the call, so its key is too.
          expect(r.shots).toContain(shot.key);
        } else if (r.shots.length) {
          // One shot's input moves that shot alone, and never what every call is told.
          expect(r.shots).toEqual([shot.key]);
          expect(r.basis).toEqual([]);
          told++;
        } else silent++;
      }
    });
    // The fixture is rich enough for the proof to mean something: many inputs are told, some are not, few are skipped.
    expect(told).toBeGreaterThan(40);
    expect(silent).toBeGreaterThan(5);
    expect(skipped).toBeLessThan(told / 4);
  });

  it("EVERY WORD AND SUBJECT: a narration word or a subject's description, changed alone, moves the keys of exactly the shots whose words in a call move (the shots it is heard over, the shots that show the subject)", () => {
    let told = 0;
    FX.words.forEach((_, i) => {
      for (const leaf of leaves(FX.words[i])) {
        const r = held({ ...BASE, words: BASE.words.map((w, j) => (j === i ? changed(w, leaf.path) : w)) });
        if (r !== 'skipped' && r.shots.length) {
          expect(r.basis).toEqual([]);
          told++;
        }
      }
    });
    FX.subjects.forEach((_, i) => {
      for (const leaf of leaves(FX.subjects[i])) {
        const r = held({ ...BASE, subjects: BASE.subjects.map((s, j) => (j === i ? changed(s, leaf.path) : s)) });
        if (r !== 'skipped' && r.shots.length) {
          expect(r.basis).toEqual([]);
          told++;
        }
      }
    });
    expect(told).toBeGreaterThan(FX.words.length);
    // One word heard over one shot: that shot alone.
    const first = FX.shots[0]!;
    const word = FX.words.findIndex((w) => w.startMs >= first.startMs && w.endMs <= first.endMs);
    expect(word).toBeGreaterThanOrEqual(0);
    expect(held({ ...BASE, words: BASE.words.map((w, j) => (j === word ? { ...w, text: 'otherwise' } : w)) })).toEqual({ shots: [first.key], basis: [] });
  });

  it('EVERY VALUE OF THE GUIDE: each value of the channel guide, changed alone, moves the basis exactly when what every call is told moves (the system prompt, the pacing line, the answer shape), and a shot key exactly when that shot is worded otherwise', () => {
    let basis = 0;
    let silent = 0;
    let skipped = 0;
    const parts = new Set<string>();
    for (const leaf of leaves(GUIDE)) {
      const r = held({ ...BASE, guide: changed(GUIDE, leaf.path) });
      if (r === 'skipped') skipped++;
      else if (r.basis.length) {
        basis++;
        for (const part of r.basis) parts.add(part);
      } else silent++;
    }
    expect(basis).toBeGreaterThan(10);
    expect(silent).toBeGreaterThan(0);
    // Both halves of what every call is told are reached by the guide: the system prompt and the call's own frame.
    expect([...parts]).toEqual(expect.arrayContaining(['system', 'frame']));
    expect(skipped).toBeLessThan(basis + silent);
    // Named ones: a rule of the channel is in the system prompt; the pacing is in every call's own text.
    expect(held({ ...BASE, guide: { ...GUIDE, rules: [...GUIDE.rules, { ...GUIDE.rules[0]!, text: 'Nobody ever waves.' }] } })).toEqual({ shots: [], basis: ['system'] });
    const pace = held({ ...BASE, guide: { ...GUIDE, pacing: { ...GUIDE.pacing, maxShotMs: GUIDE.pacing.maxShotMs + 1000 } } });
    expect(pace).not.toBe('skipped');
    expect((pace as { basis: string[] }).basis).toContain('frame');
  });

  it("THE STORY'S OWN: the title, the period, the people never shown and the sets a shot is listed in each move what they are told in", () => {
    expect(held({ ...BASE, title: `${BASE.title} again` })).toEqual({ shots: [], basis: expect.arrayContaining(['title', 'frame']) });
    expect(held({ ...BASE, plan: { ...PLAN, period: 'Paris, 1789' } })).toEqual({ shots: [], basis: expect.arrayContaining(['period', 'frame']) });
    // A person the story may no longer show: every shot that lists the subject is told so in its own lines.
    const subject = FX.shots.flatMap((s) => s.subjects.map((x) => x.subjectKey))[0]!;
    const hidden = held({ ...BASE, plan: { ...PLAN, unseen: [{ subjectKey: subject, name: 'Someone', why: 'a private person', characters: [] }] } });
    expect(hidden).not.toBe('skipped');
    expect((hidden as { shots: string[] }).shots).toEqual(FX.shots.filter((s) => s.subjects.some((x) => x.subjectKey === subject)).map((s) => s.key));
    // A shot moved to another place of the plan: that shot alone.
    const from = PLAN.sets.find((s) => s.shots.length > 0)!;
    const shot = from.shots[0]!;
    const moved: CastPlan = { ...PLAN, sets: [...PLAN.sets.map((s) => (s.key === from.key ? { ...s, shots: s.shots.filter((k) => k !== shot) } : s)), { key: 'another-place', name: 'Another place', description: 'a bare room', reuse: false, shots: [shot] }] };
    expect(held({ ...BASE, plan: moved })).toEqual({ shots: [shot], basis: [] });
  });

  it('THE MODEL AND ITS SETTINGS: the provider, the model, the effort, the answer length and each prompt version are part of the basis, each under its own name', () => {
    const part = (now: Partial<Told>) => basisChanges(BASE_TOLD.basis, stagingTold({ ...BASE, ...now }).basis);
    expect(part({ provider: 'another-provider' })).toEqual(['provider']);
    expect(part({ model: 'another-model' })).toEqual(['model']);
    expect(part({ effort: 'high' })).toEqual(['effort']);
    expect(part({ maxTokens: 8000 })).toEqual(['maxTokens']);
    expect(part({ versions: ['choreography-2', 'staging-1'] })).toEqual(['versions']);
    expect(part({ versions: ['choreography-1'] })).toEqual(['versions']);
    expect(part({})).toEqual([]);
  });

  it("EVERY VALUE OF A PLAN ENTRY: a person's, a thing's or a place's line in the cast list moves only with a value its entry's id holds, but for the three the design leaves out on purpose (who else a person plays, whether the library held them, the shots a place lists: a shot's own key holds its places)", () => {
    const line = (plan: CastPlan, key: string) => planBrief(plan, NO_CAST).split('\n').find((l) => l.includes(` ${key} — `)) ?? '';
    const unkeyed = new Set<string>();
    const kinds = [
      { kind: 'character' as const, list: 'characters' as const },
      { kind: 'prop' as const, list: 'props' as const },
      { kind: 'set' as const, list: 'sets' as const },
    ];
    let keyed = 0;
    for (const { kind, list } of kinds) {
      const rich: CastPlan = { ...PLAN, characters: PLAN.characters.map((c) => ({ ...c, alsoPlays: c.alsoPlays ?? [] })) };
      const entries = rich[list] as { key: string }[];
      expect(entries.length).toBeGreaterThan(0);
      const entry = entries[0]!;
      for (const leaf of [...leaves(entry), ...(kind === 'character' ? [{ path: ['alsoPlays', 0], value: undefined }] : [])]) {
        if (leaf.path[0] === 'key') continue;
        const now = leaf.path[0] === 'alsoPlays' ? { ...entry, alsoPlays: ['another-subject'] } : changed(entry, leaf.path);
        const plan = { ...rich, [list]: entries.map((e) => (e === entry ? now : e)) } as CastPlan;
        let told: boolean;
        try {
          told = line(plan, entry.key) !== line(rich, entry.key);
        } catch {
          continue;
        }
        const id = (e: unknown) => planEntryId(kind as 'character', e as never);
        if (id(now) !== id(entry)) keyed++;
        else if (told) unkeyed.add(`${kind}.${String(leaf.path[0])}`);
      }
    }
    expect(keyed).toBeGreaterThan(8);
    expect([...unkeyed].sort()).toEqual(['character.alsoPlays', 'character.reuse', 'set.shots']);
  });
});

describe("STAGEKEEP-1 (KI-896), reviewed: the first staging's calls", () => {
  const shots = (...keys: string[]) => keys.map((key) => ({ key }));
  const record = { key: 'k', scene: {}, uses: { characters: {}, props: {}, set: null, extras: [], poses: [] } } as unknown as KeptShot;
  const take = (o: Partial<KeptTake>): KeptTake => ({ ...emptyTake('on', 4, 'x'), ...o });
  // The calls as the render makes them today: every shot told its own notes and every note for every scene.
  const fixes = { SH002: ['the judge is cut off'], '*': ['SH003 stands in the caption', 'too dark'] };
  const callsOf = (judged: Record<string, string[]>) =>
    [shots('SH001', 'SH002'), shots('SH003', 'SH004')].map((part, i) => {
      const told = new Map(part.map((s) => [s.key, [...(judged[s.key] ?? []), ...(judged['*'] ?? [])].slice(0, 8)] as const).filter(([, f]) => f.length));
      return { section: `S${i + 1}`, shots: part, ...(told.size ? { fixes: told } : {}) };
    });

  it("NOTHING TO TAKE IS TODAY'S RENDER: with the switch off, in report, with no take, and on with nothing taken or in reserve (no file, a stale or unreadable one, another basis, a job from before the take step), the calls are the very ones given: the same shots, and the same notes", () => {
    const calls = callsOf(fixes);
    expect(keptCallsOf(calls, null, fixes)).toBe(calls);
    expect(keptCallsOf(calls, emptyTake('report', 4, 'x'), fixes)).toBe(calls);
    expect(keptCallsOf(calls, take({ mode: 'report', taken: { SH001: record } }), fixes)).toBe(calls);
    // On, and nothing to take: before the fix a note for every scene that named a shot was told to that shot alone
    // here, so the render asked other requests than the same render with the switch off (and than its own earlier
    // attempt, whose batch it then could not find).
    for (const why of ['the story has no kept staging yet: all staged', 'the kept staging could not be read: all staged', 'this job began before the staging was kept: all staged as before']) {
      const same = keptCallsOf(calls, emptyTake('on', 4, why), fixes);
      expect(same).toBe(calls);
      expect(same[0]!.fixes?.get('SH001')).toEqual(['SH003 stands in the caption', 'too dark']);
    }
  });

  it('ON, WITH SHOTS TAKEN: a taken shot is asked of nobody, a call with none left is not made, and a note for every scene that names a shot is told to that shot alone', () => {
    const named = { SH002: ['the judge is cut off'], '*': ['SH003 stands in the caption'] };
    const calls = callsOf(named);
    const sent = sentBack(named, ['SH001', 'SH002', 'SH003', 'SH004']);
    expect([sent.all, [...sent.byShot.keys()]]).toEqual([false, ['SH002', 'SH003']]);
    const asked = keptCallsOf(calls, take({ taken: { SH001: record, SH004: record }, reserve: { SH002: record, SH003: record } }), named);
    expect(asked.map((c) => [c.section, c.shots.map((s) => s.key), [...(c.fixes ?? new Map())]])).toEqual([
      ['S1', ['SH002'], [['SH002', ['the judge is cut off']]]],
      ['S2', ['SH003'], [['SH003', ['SH003 stands in the caption']]]],
    ]);
    // Every shot of a section taken: the section is not asked.
    const one = keptCallsOf(callsOf({}), take({ taken: { SH001: record, SH002: record, SH003: record } }), undefined);
    expect(one.map((c) => [c.section, c.shots.map((s) => s.key), c.fixes])).toEqual([['S2', ['SH004'], undefined]]);
    // Nothing taken, every shot in reserve (a note for every scene): every shot is asked, with its notes.
    const every = { '*': ['too dark'] };
    const all = keptCallsOf(callsOf(every), take({ reserve: { SH001: record, SH002: record, SH003: record, SH004: record } }), every);
    expect(all.map((c) => [c.shots.map((s) => s.key), [...(c.fixes ?? new Map()).values()]])).toEqual([
      [['SH001', 'SH002'], [['too dark'], ['too dark']]],
      [['SH003', 'SH004'], [['too dark'], ['too dark']]],
    ]);
    // The calls given are never changed in place.
    expect(calls.map((c) => c.shots.length)).toEqual([2, 2]);
  });
});

describe('STAGEKEEP-1 (KI-896), reviewed: a file that cannot be used is no file, and a storage fault is not one (KI-970)', () => {
  const FILE: KeptStaging = { version: STAGE_KEEP_VERSION, projectId: 'project-1', renderId: 'render-a', storyboardVersion: 1, guide: { id: 'guide-1', version: 1 }, savedAt: '2026-12-23T00:00:00.000Z', basis: BASE_TOLD.basis, extras: [], shots: {} };
  const storageOf = (body: string | null, o: { head?: () => Promise<unknown>; get?: () => Promise<Uint8Array> } = {}) => ({
    head: o.head ?? (async () => (body === null ? null : { key: 'k' })),
    get: o.get ?? (async () => new TextEncoder().encode(body ?? '')),
    put: async () => {
      throw new Error('the storage is read-only');
    },
  });
  const load = (s: unknown, project = 'project-1') => loadKeptStaging(s as never, project);

  it('each way a file can be wrong gives no file, and a read that throws at either step throws: nothing there, a cut-off file, no JSON, JSON of another shape, another story, an older and a newer format', async () => {
    const good = JSON.stringify(FILE);
    expect(await load(storageOf(good))).not.toBeNull();
    expect(await load(storageOf(null))).toBeNull();
    await expect(load(storageOf(good, { head: async () => { throw new Error('down'); } }))).rejects.toThrow('down');
    await expect(load(storageOf(good, { get: async () => { throw new Error('down'); } }))).rejects.toThrow('down');
    expect(await load(storageOf(good.slice(0, good.length - 9)))).toBeNull();
    expect(await load(storageOf(''))).toBeNull();
    expect(await load(storageOf('null'))).toBeNull();
    expect(await load(storageOf('[]'))).toBeNull();
    expect(await load(storageOf(JSON.stringify({ ...FILE, shots: { SH001: { scene: 'not a record' } } })))).toBeNull();
    expect(await load(storageOf(good), 'project-2')).toBeNull();
    expect(await load(storageOf(JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION - 1 })))).toBeNull();
    expect(await load(storageOf(JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION + 1 })))).toBeNull();
    // A render's own copy under another render's name is not that render's.
    expect(await loadKeptStagingOfRender(storageOf(good) as never, 'project-1', 'render-b')).toBeNull();
    expect(await loadKeptStagingOfRender(storageOf(good) as never, 'project-1', 'render-a')).not.toBeNull();
    expect(keptStagingKey('project-1')).toContain('project-1');
  });

  it('a write that throws every time is said, never thrown', async () => {
    await expect(saveKeptStaging(storageOf(null) as never, FILE)).resolves.toBe(false);
  });

  it("STALE FILE (F6): only the file of the story's last finished render is taken; any other render's, and a file where the story has no finished render, is said to be stale", () => {
    expect(staleWhy(FILE, 'render-a')).toBeNull();
    expect(staleWhy(FILE, 'render-b')).toBe('the kept staging is from render render-a, not from the last finished render: all staged');
    expect(staleWhy(FILE, null)).toBe('the kept staging is from render render-a, not from the last finished render: all staged');
    // Said so, the take has nothing of the file, whatever the file holds.
    const stale = takeKept({ mode: 'on', fresh: false, file: FILE, stale: staleWhy(FILE, 'render-b'), basis: BASE_TOLD.basis, shots: [{ key: 'SH001', id: 'k' }], sent: sentBack(undefined, ['SH001']), plan: PLAN, cast: NO_CAST, scene: SceneOutput, popsOff: false, keys: null });
    expect([stale.wouldKeep, stale.taken, stale.reserve, stale.why]).toEqual([0, {}, {}, ['the kept staging is from render render-a, not from the last finished render: all staged']]);
  });

  it("KEYS THAT DO NOT RESOLVE TODAY (KEYGUARD-1), in a story from before the tags and in a guarded one: a kept scene that stages someone, something or a place today's plan and library do not have is not taken and the reason names the key; the scene beside it is taken", () => {
    const person = (key: string): CastPlanCharacter => ({ key, name: `A ${key}`, subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a person', costume: 'a grey coat', features: 'a round face', role: 'looks on', genericFigure: null, group: null });
    const actor = (character: string) => ({ id: 'a', character, subjectKey: null, x: 0.4, height: 0.6, flip: false, enter: { at: 'w0', from: 'none' as const }, exit: null, poses: [], talk: [], hops: [], sizeGag: false });
    const thing = (prop: string) => ({ id: 'thing', prop, height: 0.3, keys: [{ at: 'w0', x: 0.5, y: 0.8, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const });
    const order = ['SH001', 'SH002', 'SH003', 'SH004'];
    for (const guarded of [false, true]) {
      const keys: StoryKeys = { tag: storyTag('11111111-2222-3333-4444-555555555555'), guarded };
      const own = (k: string) => (guarded ? tagged(keys.tag, k) : k);
      const plan: CastPlan = {
        source: 'ai',
        period: 'Stockholm, 2011',
        characters: [person(own('the-judge'))],
        props: [{ key: own('police-car'), name: 'Police car', description: 'a white and blue police car', reuse: false, sizeVsPerson: 0.9 }],
        sets: [{ key: own('office'), name: 'Office', description: 'a plain office', reuse: false, shots: order }],
        notes: [],
      };
      const cast: CastIndex = {
        characters: [{ key: own('the-judge'), name: 'The judge', description: '', basis: 'GENERIC', nameLabel: false, poses: [] }],
        props: [{ key: own('police-car'), name: 'Police car', description: '' }],
        sets: [{ key: own('office'), name: 'Office', description: '' }],
        keys,
      };
      const scene = (shotKey: string, o: Partial<SceneOutput> = {}): SceneOutput =>
        SceneOutput.parse({ shotKey, set: own('office'), colour: '#f2d9a6', actors: [actor(own('the-judge'))], props: [], pops: [], shapes: [], camera: [], ...o });
      const kept = scene('SH001');
      const uses = usesOf(kept, plan, [], cast);
      if ('why' in uses) throw new Error(uses.why);
      const record = (sc: SceneOutput): KeptShot => ({ key: 'k', scene: sc, uses: uses.uses, poses: [], shown: { people: 1, props: 0, set: true }, from: 'render-a', round: 'first', director: null, left: [] });
      const file: KeptStaging = {
        ...FILE,
        shots: { SH001: record(kept), SH002: record(scene('SH002', { actors: [actor('a-stranger')] })), SH003: record(scene('SH003', { props: [thing('a-cart')] })), SH004: record(scene('SH004', { set: 'a-cellar' })) },
      };
      const shots = order.map((key) => ({ key, id: 'k' }));
      const t = takeKept({ mode: 'on', fresh: false, file, stale: null, basis: BASE_TOLD.basis, shots, sent: sentBack(undefined, order), plan, cast, scene: SceneOutput, popsOff: false, keys });
      expect(Object.keys(t.taken)).toEqual(['SH001']);
      expect(t.fresh).toEqual([
        { shotKey: 'SH002', why: `it stages "${own('a-stranger')}", who is not in the plan` },
        { shotKey: 'SH003', why: `it stages "${own('a-cart')}", which is not in the plan` },
        { shotKey: 'SH004', why: `its place "${own('a-cellar')}" is not in the plan` },
      ]);
    }
  });
});
