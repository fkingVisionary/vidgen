import { sayWhatGuide } from '@docengine/channel';
import { CastKey, ChannelStyleGuideContent, NewChannelGuideContent, type ShotSpec } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { visualPolicy } from '../visual-policy.ts';
import { checkCastPlan, derivedCastPlan, type ArtDirectionOutput } from './direction.ts';
import { estimateRender, expectedNeeds, storyInputs } from './estimate.ts';
import type { RenderInputs } from './inputs.ts';
import { asReused, storyCastOfPlan, withStoryCast } from './keep.ts';
import { planScenes, stageFromChoreography, checkNewCast, secondMembersOf } from './plan.ts';
import type { ChoreographyOutput, SceneOutput } from './schemas.ts';
import { inClearedSets, twinKeyOf } from './set-vehicles.ts';
import { placesAfter } from './state.ts';
import { ownAnswer, ownCast, ownPlan, redirectedIn, storyTag, tagOf, tagged } from './story-keys.ts';
import { needOfPath, type CastIndex, type CastPlan, type ShotInput, type StageWord, type StoryKeys } from './types.ts';

/**
 * KEYGUARD-1 (KI-895): each story keeps its own drawings. A drawing in a channel's library was found by its key alone;
 * a new story whose plan or staging asked for "the-judge", "police-car" or "office" silently got story 1's drawing, and
 * could repaint it in place. Here: a channel's library holding story 1's judge, robbers, police car, office and a
 * labelled real person, and a new story that asks for every one of them by the same plain keys.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const visual = visualPolicy(sayWhat.profile);

const NEW = 'c0ffee00-0000-4000-8000-00000000000b';
const OTHER = 'c0ffee00-0000-4000-8000-00000000000c';
const OLD = 'c0ffee00-0000-4000-8000-00000000000a';
const TAG = storyTag(NEW);
const THEIRS = storyTag(OTHER);
const guarded: StoryKeys = { tag: TAG, guarded: true };
const legacy: StoryKeys = { tag: storyTag(OLD), guarded: false };

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'p',
    description: 'A shot of the trial (test).',
    composition: 'c',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: null, intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A plain office with a desk and a window' },
    objects: [],
    lighting: 'day',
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
const detail = { role: 'PRIMARY' as const, action: 'acts', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null };

const JUDGE = subject('S-JUDGE', { name: 'the judge', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const ROBBER = subject('S-ROBBER', { name: 'a masked robber', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const ROBBERS = subject('S-ROBBERS', { name: 'the robbers', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const ANNA = subject('S-ANNA', { name: 'Anna Lindqvist', kind: 'CHARACTER', castKind: 'REAL_PERSON', basis: 'DOCUMENTED' });
const CAR = subject('S-CAR', { name: 'The police car', kind: 'VEHICLE', basis: 'RECONSTRUCTION' });
const subjects = [JUDGE, ROBBER, ROBBERS, ANNA, CAR];

const words: StageWord[] = Array.from({ length: 12 }, (_, i) => ({ id: `w${i + 1}`, text: `word${i + 1}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800 }));
const shot = (key: string, startMs: number, subjectKeys: readonly string[], o: Partial<ShotInput> = {}): ShotInput => ({
  key,
  sectionKey: 'SC01',
  startMs,
  endMs: startMs + 4000,
  treatment: 'CINEMATIC_RECONSTRUCTION',
  infoClass: 'RECONSTRUCTION',
  spec: spec(),
  subjects: subjectKeys.map((k) => ({ subjectKey: k, detail })),
  beatFunctions: [],
  beatTitle: null,
  sourcedImage: null,
  ...o,
});
const COURT = shot('SH001', 0, ['S-JUDGE', 'S-ANNA'], { spec: spec({ environment: { subjectKey: null, description: 'A courtroom with a raised bench' } }) });
const STREET = shot('SH002', 4000, ['S-ROBBERS'], { spec: spec({ environment: { subjectKey: null, description: 'A street at night' }, objects: [{ name: 'Police car', subjectKey: 'S-CAR', description: 'a police car', importance: 'PRIMARY' } as never] }) });
const DESK = shot('SH003', 8000, ['S-JUDGE']);
const shots = [COURT, STREET, DESK];

const person = (key: string, poses: string[] = [], o: Partial<CastIndex['characters'][number]> = {}) => ({ key, name: key, description: `the library's ${key}`, basis: 'GENERIC' as const, nameLabel: false, poses, ...o });
/** Story 1's drawings, as the channel's library holds them: found by their plain keys. */
const STORY_1: CastIndex = {
  characters: [person('the-judge', ['point', 'talk', 'gavel']), person('robber', ['run', 'talk']), person('robber-2', ['talk']), person('anna-lindqvist', ['talk'], { name: 'Anna Lindqvist', basis: 'REAL_LABELLED', nameLabel: true }), person('onlooker', ['talk'])],
  props: [{ key: 'police-car', name: 'Police car', description: 'a police car' }],
  sets: [
    { key: 'office', name: 'Office', description: 'a plain office with a desk and a window' },
    { key: 'courtroom', name: 'Courtroom', description: 'a courtroom with a raised bench' },
    { key: 'street-at-night', name: 'Street', description: 'a street at night' },
  ],
};
/** Another new story's rows, under its own tag. */
const tagRows = (tag: string): CastIndex => ({
  characters: [person(`the-judge-${tag}`, ['talk']), person(`robber-${tag}`), person(`robber-2-${tag}`)],
  props: [{ key: `police-car-${tag}`, name: 'Police car', description: 'a police car' }],
  sets: [{ key: `office-${tag}`, name: 'Office', description: 'another office' }],
});
const both = (a: CastIndex, b: CastIndex): CastIndex => ({ characters: [...a.characters, ...b.characters], props: [...a.props, ...b.props], sets: [...a.sets, ...b.sets] });
const EMPTY: CastIndex = { characters: [], props: [], sets: [] };

/** The art director's answer for the new story: every item under story 1's plain key, each claimed as already drawn. */
const direction = (): ArtDirectionOutput => ({
  period: 'Stockholm, 2011',
  characters: [
    { key: 'the-judge', name: 'The judge', subjectKey: 'S-JUDGE', alsoPlays: [], basis: 'GENERIC', reuse: true, description: 'A woman, a generic judge at the bench', costume: 'Plain black robe over a white shirt, small round glasses', features: 'Woman in her fifties, grey hair in a bun', role: 'the judge', genericFigure: null },
    { key: 'robber', name: 'A robber', subjectKey: 'S-ROBBER', alsoPlays: ['S-ROBBERS'], basis: 'GENERIC', reuse: true, description: 'A man, an unidentified robber', costume: 'Dark grey hooded jacket, black trousers, black gloves', features: 'Man, tall and thin, short brown hair', role: 'a robber', genericFigure: null },
    { key: 'anna-lindqvist', name: 'Anna Lindqvist', subjectKey: 'S-ANNA', alsoPlays: [], basis: 'REAL_LABELLED', reuse: true, description: 'A woman, a generic prosecutor', costume: 'Navy trouser suit, white blouse', features: 'Woman in her forties, short dark hair', role: 'the prosecutor', genericFigure: 'a generic prosecutor in a navy suit' },
  ],
  props: [{ key: 'police-car', name: 'Police car', description: 'a single white and blue police car', reuse: true, sizeVsPerson: 0.9 }],
  sets: [
    { key: 'courtroom', name: 'Courtroom', description: 'a courtroom with a raised bench', reuse: true, shots: ['SH001'] },
    { key: 'street-at-night', name: 'Street', description: 'a street at night', reuse: true, shots: ['SH002'] },
    { key: 'office', name: 'Office', description: 'a plain office with a desk and a window', reuse: true, shots: ['SH003'] },
  ],
  unseen: [],
  notes: [],
}) as ArtDirectionOutput;

type Actor = SceneOutput['actors'][number];
const actor = (id: string, character: string, x: number, poses: string[] = []): Actor => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at: 'w1', from: 'left' }, exit: null, poses: poses.map((pose, i) => ({ pose, at: `w${Math.min(12, i + 2)}` })), talk: [], hops: [], sizeGag: false });
const at = (s: ShotInput, n: number) => `w${Math.round(s.startMs / 1000) + n}`;
const inShot = (s: ShotInput, a: Actor): Actor => ({ ...a, enter: { at: at(s, 1), from: 'left' }, poses: a.poses.map((p, i) => ({ ...p, at: at(s, Math.min(4, i + 2)) })) });
const scene = (s: ShotInput, set: string, actors: Actor[], props: SceneOutput['props'] = []): SceneOutput => ({ shotKey: s.key, set, colour: null, actors: actors.map((a) => inShot(s, a)), props, pops: [], shapes: [], camera: [] });
/**
 * The choreographer's answer, every key a plain one: the judge and the labelled person in court, two robbers and the
 * car in the street, an onlooker added.
 */
const answer = (): ChoreographyOutput => ({
  scenes: [
    scene(COURT, 'courtroom', [actor('judge', 'the-judge', 0.3, ['gavel']), actor('anna', 'anna-lindqvist', 0.6), actor('watcher', 'onlooker', 0.8)]),
    scene(STREET, 'street-at-night', [actor('r1', 'robber', 0.3, ['run']), actor('r2', 'robber', 0.55)], [{ id: 'car', prop: 'police-car', height: 0.5, keys: [{ at: at(STREET, 1), x: 0.8, y: 0.7, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests' }]),
    scene(DESK, 'office', [actor('judge', 'the-judge', 0.4, ['point'])]),
  ],
  newCast: {
    characters: [{ key: 'onlooker', name: 'An onlooker', subjectKey: null, basis: 'GENERIC', description: 'A man, a generic onlooker in the public gallery', costume: 'Brown corduroy jacket, grey trousers', features: 'Man in his sixties, bald, white moustache', role: 'an onlooker' } as never],
    poses: [{ character: 'the-judge', pose: 'gavel', description: null }, { character: 'the-judge', pose: 'point', description: null }, { character: 'robber', pose: 'run', description: null }],
    props: [],
    sets: [],
  },
});

const ctxPlan = (cast: CastIndex) => ({ shots, subjects, cast, visual, people: true });
const planned = (cast: CastIndex, out: ArtDirectionOutput = direction()) => checkCastPlan(out, ctxPlan(cast));
const staged = (cast: CastIndex, plan: CastPlan | null, outputs: (ChoreographyOutput | null)[] = [answer()]) => planScenes({ shots, subjects, words, guide: sayWhat, cast, plan, extras: { limit: 2, added: [] } }, outputs);

/** Every key a value names: its people, things and places, and every library picture it shows. */
function keysIn(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    const need = needOfPath(value);
    if (need) out.add(need.key.split('/')[0]!);
  } else if (Array.isArray(value)) for (const x of value) keysIn(x, out);
  else if (value && typeof value === 'object') for (const x of Object.values(value)) keysIn(x, out);
  return out;
}
const needKeys = (scenes: ReturnType<typeof staged>['scenes']) => [...new Set(scenes.flatMap((x) => [...x.needs, ...(x.fallback?.needs ?? [])]).map((n) => (n.kind === 'pose' ? n.character : n.key)))].sort();
const planKeys = (p: CastPlan) => [...p.characters, ...p.props, ...p.sets].map((x) => x.key).sort();
/**
 * A value with the story's tag taken off every string: what it would be were its keys plain. Without the wide view of a
 * place too, which a new story's plan asks for and no other has (KI-981).
 */
const plain = <T>(value: T, tag = TAG): T =>
  JSON.parse(JSON.stringify(value).split(`-${tag}`).join('').replaceAll(',"view":"WIDE"', '')) as T;
const actorsOf = (scenes: ReturnType<typeof staged>['scenes']) => scenes.map((x) => ((x.params as { actors?: unknown[] }).actors ?? []).length);

describe('KEYGUARD-1: a new story on a library that holds another story under the same plain keys', () => {
  const mine = ownCast(guarded, STORY_1);

  it('sees none of them: its index is empty, and it is told of none', () => {
    expect(mine).toEqual({ ...EMPTY, keys: guarded });
  });

  it("the art director's plan: every item is filed under the story's tag, a claim on a plain key is a new item, nobody is dropped", () => {
    const plan = planned(mine);
    expect(planKeys(plan).every((k) => k.endsWith(`-${TAG}`))).toBe(true);
    for (const k of planKeys(plan)) expect(CastKey.safeParse(k).success).toBe(true);
    expect([...plan.characters, ...plan.props, ...plan.sets].map((x) => x.reuse)).not.toContain(true);
    // The same plan, but for the tag, as the story would get on a channel with no drawings at all: through the normal
    // checks.
    expect(plain(plan)).toEqual(planned(EMPTY));
    expect(plan.characters.map((c) => c.key)).toEqual(expect.arrayContaining([`the-judge-${TAG}`, `robber-${TAG}`, `anna-lindqvist-${TAG}`]));
    expect(plan.props.map((p) => p.key)).toEqual([`police-car-${TAG}`]);
    expect(plan.sets.map((s) => s.key).sort()).toEqual([`courtroom-${TAG}`, `office-${TAG}`, `street-at-night-${TAG}`]);
    // Asked again (a Retry): the same keys.
    expect(planned(mine)).toEqual(plan);
  });

  it("code's derived plan (no art director): every person, place and thing under the tag, the same on a Retry", () => {
    const plan = derivedCastPlan({ ...ctxPlan(mine), period: 'Stockholm, 2011' });
    expect(planKeys(plan).length).toBeGreaterThan(4);
    expect(planKeys(plan).every((k) => k.endsWith(`-${TAG}`))).toBe(true);
    expect(plain(plan)).toEqual(derivedCastPlan({ ...ctxPlan(EMPTY), period: 'Stockholm, 2011' }));
    expect(derivedCastPlan({ ...ctxPlan(mine), period: 'Stockholm, 2011' })).toEqual(plan);
  });

  it('the staging: every request and every picture is under the tag, though the answer names plain keys; nobody is dropped as unknown; nothing redirected', () => {
    const plan = planned(mine);
    const built = staged(mine, plan);
    const requested = needKeys(built.scenes);
    expect(requested.length).toBeGreaterThan(5);
    expect(requested.filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
    const shown = [...keysIn(built.scenes.map((x) => [x.params, x.fallback?.params]))];
    expect(shown.length).toBeGreaterThan(5);
    expect(shown.filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
    // No plain row is read: not one key of story 1's is asked for.
    const theirs = new Set([...STORY_1.characters, ...STORY_1.props, ...STORY_1.sets].map((x) => x.key));
    expect([...requested, ...shown].filter((k) => theirs.has(k))).toEqual([]);
    expect(redirectedIn(built.scenes)).toEqual([]);
    const notes = [...built.notes, ...built.scenes.flatMap((x) => x.notes)];
    expect(notes.filter((n) => /unknown|not in the library|not one of this story/.test(n))).toEqual([]);
    // Everyone the answer staged is on stage: the judge, the labelled person and the added onlooker; two robbers; the
    // judge.
    expect(actorsOf(built.scenes)).toEqual([3, 2, 1]);
    // The repeat of the one robber is a second member, numbered before the tag.
    expect(requested).toContain(`robber-2-${TAG}`);
    expect(requested).toEqual(expect.arrayContaining([`the-judge-${TAG}`, `anna-lindqvist-${TAG}`, `onlooker-${TAG}`, `police-car-${TAG}`, `office-${TAG}`, `courtroom-${TAG}`, `street-at-night-${TAG}`]));
  });

  it('the same scenes, but for the tag, as the story would get on a channel with no drawings at all', () => {
    const built = staged(mine, planned(mine));
    const bare = staged(EMPTY, planned(EMPTY));
    expect(actorsOf(built.scenes)).toEqual(actorsOf(bare.scenes));
    expect(plain(needKeys(built.scenes)).sort()).toEqual(needKeys(bare.scenes));
    expect(plain(built.scenes.map((x) => x.needs))).toEqual(bare.scenes.map((x) => x.needs));
    expect(plain([...keysIn(built.scenes.map((x) => x.params))]).sort()).toEqual([...keysIn(bare.scenes.map((x) => x.params))].sort());
    expect(plain(built.scenes)).toEqual(bare.scenes);
  });

  it('a Retry after a failure with a derived plan: the same keys, the same scenes, nobody dropped', () => {
    const run = () => {
      const plan = derivedCastPlan({ ...ctxPlan(ownCast(guarded, STORY_1)), period: 'Stockholm, 2011' });
      return { plan, built: staged(ownCast(guarded, STORY_1), plan) };
    };
    const [first, again] = [run(), run()];
    expect(again).toEqual(first);
    expect(needKeys(first.built.scenes).filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
    expect(actorsOf(first.built.scenes)).toEqual(actorsOf(staged(EMPTY, derivedCastPlan({ ...ctxPlan(EMPTY), period: 'Stockholm, 2011' })).scenes));
    expect(first.built.scenes.flatMap((x) => x.notes).filter((n) => /unknown/.test(n))).toEqual([]);
  });

  it('an answer read back after a restart, one from the batch service and a fixes round that names plain keys: read as the story\'s own, nobody dropped', () => {
    const plan = planned(mine);
    const first = staged(mine, plan);
    // As it is saved and read back (JSON), and as the choreographer would answer it shown only the story's own keys.
    const saved = JSON.parse(JSON.stringify(answer())) as ChoreographyOutput;
    const own = JSON.parse(JSON.stringify(answer()).replace(/"(the-judge|robber|anna-lindqvist|onlooker|police-car|office|courtroom|street-at-night)"/g, `"$1-${TAG}"`)) as ChoreographyOutput;
    expect(own.scenes[0]!.set).toBe(`courtroom-${TAG}`);
    expect(staged(mine, plan, [saved])).toEqual(first);
    expect(staged(mine, plan, [own])).toEqual(first);
    expect(ownAnswer(guarded, saved)).toEqual(own);
    expect(ownAnswer(guarded, own)).toBe(own);
    // A fixes round's answer for one shot (plain keys again) beside the first staging of the others.
    const fixes: ChoreographyOutput = { scenes: [answer().scenes[2]!], newCast: { characters: [], poses: [{ character: 'the-judge', pose: 'point', description: null }], props: [], sets: [] } };
    const mixed = staged(mine, plan, [{ ...own, scenes: own.scenes.slice(0, 2) }, fixes]);
    expect(actorsOf(mixed.scenes)).toEqual([3, 2, 1]);
    expect(needKeys(mixed.scenes).filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
    // One scene of it, straight through the stager.
    const notes: string[] = [];
    const req = checkNewCast(fixes.newCast, { subjects, cast: mine, plan, guide: sayWhat, shots }, notes);
    secondMembersOf(fixes.scenes, { subjects, cast: mine, plan, guide: sayWhat, shots }, req, notes);
    const one = stageFromChoreography(fixes.scenes[0]!, DESK, { subjects, words, guide: sayWhat, cast: mine, plan }, req);
    expect(one).not.toBeNull();
    expect([...keysIn(one)].filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
    expect(notes.filter((n) => /unknown/.test(n))).toEqual([]);
  });

  it("the story's second render: its own drawings are found under its tag and nothing is asked again", () => {
    const plan = planned(mine);
    const first = staged(mine, plan);
    // What the first render drew, as the library holds it now: story 1's rows and this story's, side by side.
    const drawn: CastIndex = {
      characters: [...new Set(first.scenes.flatMap((x) => x.needs).flatMap((n) => (n.kind === 'character' ? [n.key] : n.kind === 'pose' ? [n.character] : [])))].map((key) =>
        person(key, first.scenes.flatMap((x) => x.needs).flatMap((n) => (n.kind === 'pose' && n.character === key ? [n.pose] : [])), key.startsWith('anna') ? { basis: 'REAL_LABELLED', nameLabel: true, name: 'Anna Lindqvist' } : {}),
      ),
      props: plan.props.map((p) => ({ key: p.key, name: p.name, description: p.description })),
      sets: plan.sets.map((s) => ({ key: s.key, name: s.name, description: s.description })),
    };
    const library = both(STORY_1, drawn);
    const second = ownCast(guarded, library);
    expect(second.characters.map((c) => c.key).sort()).toEqual(drawn.characters.map((c) => c.key).sort());
    // The kept plan, read against the story's own rows: every item already drawn.
    const kept = asReused(plan, second);
    expect([...kept.characters, ...kept.props, ...kept.sets].map((x) => x.reuse)).not.toContain(false);
    const again = staged(second, kept);
    expect(needKeys(again.scenes)).toEqual([]);
    expect(actorsOf(again.scenes)).toEqual([3, 2, 1]);
    expect([...keysIn(again.scenes.map((x) => x.params))].filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
    // And the art director asked again with the story's cast so far: held to its own keys.
    const held = withStoryCast(planned(second), storyCastOfPlan(kept, 'the cast kept for this story'), { cast: second, shots });
    expect(planKeys(held.plan).filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
  });

  it('second members, a place as the story left it, long keys: all under the tag, the number before it', () => {
    const plan = planned(mine);
    const built = staged(mine, plan);
    const second = built.scenes.flatMap((x) => x.needs).find((n) => n.kind === 'character' && n.key === `robber-2-${TAG}`);
    expect(second).toBeDefined();
    // The second member this story drew is found again, and a third is numbered after it.
    const withSecond = ownCast(guarded, both(STORY_1, { characters: [person(`robber-${TAG}`, ['run']), person(`robber-2-${TAG}`)], props: [], sets: [] }));
    const three: ChoreographyOutput = { scenes: [scene(STREET, 'street-at-night', [actor('r1', 'robber', 0.2), actor('r2', 'robber', 0.5), actor('r3', 'robber', 0.8)])], newCast: { characters: [], poses: [], props: [], sets: [] } };
    const crowd = staged(withSecond, asReused(plan, withSecond), [three]);
    const people = needKeys(crowd.scenes).filter((k) => k.startsWith('robber'));
    expect(people.filter((k) => !/^robber(-\d)?-s[0-9a-f]{6}$/.test(k))).toEqual([]);
    expect(people).not.toContain(`robber-2-${TAG}`);
    // A place the story changes for good: its picture after is the story's own too, under the same words as a plain
    // place's (the tag at the end), and a vehicle's twin of a story's own set likewise.
    const four = Array.from({ length: 4 }, (_, k) => ({ key: `SH${k + 1}`, startMs: k * 4000, endMs: (k + 1) * 4000 }) as ShotInput);
    const heard = { SH1: 'The robbers climb onto the depot roof with a sledgehammer.', SH2: 'Six swings later the glass gives way and a ladder goes twenty feet down.', SH3: 'Inside, the robbers find the counting centre.', SH4: 'Up top, a lookout waits by the hole.' } as Record<string, string>;
    const told: StageWord[] = four.flatMap((sh) => {
      const ws = heard[sh.key]!.split(/\s+/);
      const d = (sh.endMs - sh.startMs) / ws.length;
      return ws.map((w, k) => ({ id: `${sh.key}-${k}`, text: w.replace(/[^\w'’-]/g, ''), written: w, startMs: sh.startMs + d * k, endMs: sh.startMs + d * (k + 1) }));
    });
    const roofs = (roof: string, depot: string): CastPlan => ({ source: 'ai', period: 'today', characters: [], props: [], notes: [], sets: [{ key: roof, name: 'Depot roof', reuse: true, description: 'a flat depot roof at night with a glass pyramid skylight and two beacons', shots: ['SH1', 'SH2', 'SH4'] }, { key: depot, name: 'Counting centre', reuse: true, description: 'a cash depot cut away like a doll house', shots: ['SH3'] }] });
    const today = placesAfter(roofs('roof', 'depot'), four, told);
    const own = placesAfter(roofs(`roof-${TAG}`, `depot-${TAG}`), four, told, mine);
    expect([...today.after.keys()]).toEqual(['roof-after-glass-broken']);
    expect([...own.after.keys()]).toEqual([`roof-after-glass-broken-${TAG}`]);
    expect(plain(own.plan)).toEqual(today.plan);
    expect(plain([...own.moved])).toEqual([...today.moved]);
    for (const x of own.plan.sets) expect(tagOf(x.key)).toBe(TAG);
    expect(twinKeyOf(`roof-${TAG}`, ['helicopter'])).toBe(`${twinKeyOf('roof', ['helicopter'])}-${TAG}`);
    // A very long name: cut, still a key, still the story's, and two long names stay two.
    const long = (tail: string) => ({ ...direction().sets[2]!, key: 'Not A Key', name: `The extraordinarily long name of a particular office on the upper floor of the old courthouse by the ${tail}`, shots: ['SH003'] });
    const [one, two] = [planned(mine, { ...direction(), sets: [...direction().sets.slice(0, 2), long('water')] }), planned(mine, { ...direction(), sets: [...direction().sets.slice(0, 2), long('park')] })];
    const [a, b] = [one.sets.find((s) => s.shots.includes('SH003'))!.key, two.sets.find((s) => s.shots.includes('SH003'))!.key];
    for (const k of [a, b]) expect([k.length <= 60, CastKey.safeParse(k).success, tagOf(k)]).toEqual([true, true, TAG]);
    expect(a).not.toBe(b);
  });

  it('two new stories that ask for the same keys: two sets of rows, none shared', () => {
    const theirs: StoryKeys = { tag: THEIRS, guarded: true };
    const library = both(STORY_1, tagRows(THEIRS));
    const [a, b] = [ownCast(guarded, library), ownCast(theirs, library)];
    const [mineKeys, theirKeys] = [needKeys(staged(a, planned(a)).scenes), needKeys(staged(b, planned(b)).scenes)];
    expect(mineKeys.filter((k) => theirKeys.includes(k))).toEqual([]);
    expect(mineKeys.every((k) => k.endsWith(`-${TAG}`))).toBe(true);
    expect(theirKeys.every((k) => k.endsWith(`-${THEIRS}`))).toBe(true);
    // The other story's rows are already drawn for it, and are nothing to this one.
    const drawn = (cast: CastIndex) => staged(cast, planned(cast)).scenes.flatMap((x) => x.needs).flatMap((n) => (n.kind === 'pose' ? [] : [n.key]));
    expect(drawn(b)).not.toContain(`the-judge-${THEIRS}`);
    expect(drawn(b)).not.toContain(`office-${THEIRS}`);
    expect(drawn(a)).toEqual(expect.arrayContaining([`the-judge-${TAG}`, `office-${TAG}`, `police-car-${TAG}`]));
  });
});

describe('KEYGUARD-1: a story from before the tags is as it was', () => {
  const library = both(STORY_1, tagRows(THEIRS));
  const mine = ownCast(legacy, library);
  const { keys: _keys, ...index } = mine;

  it("its index is every row that carries no tag: with another story's tagged rows in the library, the library as if they were absent", () => {
    expect(index).toEqual(STORY_1);
    expect(mine.keys).toEqual(legacy);
  });

  it('its plan, its requests and its scenes are what they are today with those rows absent', () => {
    expect(planned(mine)).toEqual(planned(STORY_1));
    expect(derivedCastPlan({ ...ctxPlan(mine), period: 'Stockholm, 2011' })).toEqual(derivedCastPlan({ ...ctxPlan(STORY_1), period: 'Stockholm, 2011' }));
    const plan = planned(STORY_1);
    expect(planKeys(plan)).toEqual(['anna-lindqvist', 'courtroom', 'office', 'police-car', 'robber', 'street-at-night', 'the-judge']);
    const [now, today] = [staged(mine, plan), staged(STORY_1, plan)];
    expect(now).toEqual(today);
    expect(now.scenes.map((x) => x.needs)).toEqual(today.scenes.map((x) => x.needs));
    expect(staged(mine, null)).toEqual(staged(STORY_1, null));
    expect(expectedNeeds({ shots, subjects, words, cast: mine, guide: { content: sayWhat } })).toEqual(expectedNeeds({ shots, subjects, words, cast: STORY_1, guide: { content: sayWhat } }));
    // And nothing of it carries a tag.
    expect([...keysIn(now.scenes.map((x) => [x.params, x.needs]))].filter((k) => tagOf(k))).toEqual([]);
  });

  it("another story's tagged row is never used: a key that carries a tag is asked for under the key without it", () => {
    const plan = planned(STORY_1);
    const named = JSON.parse(JSON.stringify(answer()).replace(/"the-judge"/g, `"the-judge-${THEIRS}"`).replace(/"office"/g, `"office-${THEIRS}"`)) as ChoreographyOutput;
    expect(staged(mine, plan, [named])).toEqual(staged(STORY_1, plan));
  });
});

describe('KEYGUARD-1: the estimate counts what the render will draw', () => {
  const mock = createProviders(ALL_MOCK);
  const inputs = (cast: CastIndex, story?: RenderInputs['story']): RenderInputs =>
    ({ shots, subjects, words, cast, guide: { channelId: 'channel', channelSlug: 'say-what', guideId: 'guide', version: 1, content: sayWhat }, sourced: new Map(), emotions: [], notes: [], ...(story ? { story } : {}) }) as unknown as RenderInputs;

  it("a new story's people, places and things are new pictures, whatever the library holds under their plain keys", () => {
    const today = estimateRender(inputs(STORY_1), mock, 'Test');
    const none = estimateRender(inputs(EMPTY), mock, 'Test');
    expect(none.newImages).toBeGreaterThan(today.newImages);
    const fresh = estimateRender(inputs(STORY_1, { projectId: NEW, records: [] }), mock, 'Test');
    expect(fresh.newImages).toBe(none.newImages);
    const scoped = storyInputs(inputs(STORY_1, { projectId: NEW, records: [] }));
    expect(scoped.cast).toEqual({ ...EMPTY, keys: guarded });
    expect(expectedNeeds(scoped).map((n) => (n.kind === 'pose' ? n.character : n.key)).filter((k) => !k.endsWith(`-${TAG}`))).toEqual([]);
    expect(plain(expectedNeeds(scoped))).toEqual(expectedNeeds(inputs(EMPTY)));
  });

  it("the drawings asked for again (KI-966): each is one more picture, a story counts its own only, and one it already owes is not counted twice", () => {
    const today = estimateRender(inputs(STORY_1), mock, 'Test');
    const asked: NonNullable<CastIndex['asked']> = [{ kind: 'character', key: 'the-judge' }, { kind: 'pose', key: 'the-judge/point' }, { kind: 'prop', key: 'police-car' }, { kind: 'set', key: 'office' }];
    const again = estimateRender(inputs({ ...STORY_1, asked }), mock, 'Test');
    expect([again.newImages, again.newSets]).toEqual([today.newImages + 4, today.newSets + 1]);
    const theirs = asked.map((x) => ({ ...x, key: x.key.replace(/^[^/]+/, (k) => tagged(THEIRS, k)) }));
    const mixed = { ...EMPTY, asked: [...theirs, { kind: 'pose' as const, key: `${tagged(TAG, 'the-judge')}/point` }] };
    expect(ownCast(guarded, mixed).asked).toEqual([{ kind: 'pose', key: `${tagged(TAG, 'the-judge')}/point` }]);
    expect(ownCast(guarded, { ...EMPTY, asked: theirs })).toEqual({ ...EMPTY, keys: guarded });
  });

  it('a story from before the tags, the switch off, and inputs that carry no story: as today', () => {
    const today = estimateRender(inputs(STORY_1), mock, 'Test');
    expect(estimateRender(inputs(STORY_1, { projectId: OLD, records: [null] }), mock, 'Test')).toEqual(today);
    expect(estimateRender(inputs(STORY_1, { projectId: OLD, records: ['legacy'] }), mock, 'Test')).toEqual(today);
    expect(estimateRender(inputs(STORY_1, { projectId: NEW, records: [] }), mock, 'Test', { kept: {} })).toEqual(today);
    expect(estimateRender(inputs(STORY_1, { projectId: NEW, records: [] }), mock, 'Test', { keyGuard: 'off' })).toEqual(today);
    expect(storyInputs(inputs(STORY_1)).cast).toBe(STORY_1);
    // Tagged rows of another story are no drawings of an old story's.
    expect(estimateRender(inputs(both(STORY_1, tagRows(THEIRS)), { projectId: OLD, records: [null] }), mock, 'Test').newImages).toBe(today.newImages);
  });

  it("a new story's second estimate: what it drew under its tag is counted as drawn", () => {
    const first = expectedNeeds(storyInputs(inputs(STORY_1, { projectId: NEW, records: [] })));
    const drawn: CastIndex = {
      characters: first.flatMap((n) => (n.kind === 'character' ? [person(n.key, first.flatMap((p) => (p.kind === 'pose' && p.character === n.key ? [p.pose] : [])))] : [])),
      props: first.flatMap((n) => (n.kind === 'prop' ? [{ key: n.key, name: n.spec.name, description: n.spec.description }] : [])),
      sets: first.flatMap((n) => (n.kind === 'set' ? [{ key: n.key, name: n.spec.name, description: n.spec.description }] : [])),
    };
    expect(expectedNeeds(storyInputs(inputs(both(STORY_1, drawn), { projectId: NEW, records: ['guarded'] })))).toEqual([]);
  });
});

describe("KEYGUARD-1: the channel's presenter under a story's tag", () => {
  // A channel whose presenter is known by one word. The presenter is matched on its key's words (isPresenter): under a
  // story's tag the key reads "mascot <tag>", which is no longer the presenter's word on its own.
  const presenter = { ...sayWhat.profile.identity.presenter!, castKey: 'mascot', name: 'Mascot', aliases: [] };
  const oneWord = ChannelStyleGuideContent.parse({ ...sayWhat, profile: { ...sayWhat.profile, identity: { ...sayWhat.profile.identity, presenter } } });
  const policy = visualPolicy(oneWord.profile);
  const mine = ownCast(guarded, STORY_1);
  const helper = { key: 'mascot', name: 'A helper', subjectKey: null, basis: 'GENERIC', description: 'A man, a generic helper at the desk', costume: 'Green overalls, brown boots', features: 'Man in his thirties, short black hair', role: 'a helper' };
  const asked = (): ChoreographyOutput => ({
    scenes: [scene(DESK, 'office', [actor('judge', 'the-judge', 0.3), actor('host', 'mascot', 0.7, ['wave'])])],
    newCast: { characters: [helper as never], poses: [{ character: 'mascot', pose: 'wave', description: null }], props: [], sets: [] },
  });
  const stagedBy = (cast: CastIndex) => planScenes({ shots, subjects, words, guide: oneWord, cast, plan: checkCastPlan(direction(), { shots, subjects, cast, visual: policy, people: true }), extras: { limit: 2, added: [] } }, [asked()]);

  it('a new person asked for under the presenter\'s one-word key is refused and never drawn, as on a channel with plain keys', () => {
    const today = stagedBy(EMPTY);
    expect(needKeys(today.scenes).filter((k) => k.startsWith('mascot'))).toEqual([]);
    expect([...today.notes, ...today.scenes.flatMap((x) => x.notes)].join('\n')).toContain("it is the channel's presenter");
    const own = stagedBy(mine);
    expect(needKeys(own.scenes).filter((k) => k.startsWith('mascot'))).toEqual([]);
    expect([...keysIn(own.scenes.map((x) => x.params))].filter((k) => k.startsWith('mascot'))).toEqual([]);
    expect(actorsOf(own.scenes)).toEqual(actorsOf(today.scenes));
    expect(plain(needKeys(own.scenes)).sort()).toEqual(needKeys(today.scenes));
  });

  it("the art director's own claim on the presenter's key is refused under either keys", () => {
    const out = { ...direction(), characters: [...direction().characters, { ...direction().characters[0]!, key: 'mascot', name: 'A helper', subjectKey: null }] } as ArtDirectionOutput;
    const [today, own] = [checkCastPlan(out, { shots, subjects, cast: EMPTY, visual: policy, people: true }), checkCastPlan(out, { shots, subjects, cast: mine, visual: policy, people: true })];
    expect(planKeys(today).filter((k) => k.startsWith('mascot'))).toEqual([]);
    expect(planKeys(own).filter((k) => k.startsWith('mascot'))).toEqual([]);
    expect(plain(planKeys(own)).sort()).toEqual(planKeys(today));
  });
});

describe("KEYGUARD-1: what the render job does with a story's keys, held to the rules it relies on", () => {
  it("a fixes round that names a place by its plain key is staged in the story's own other picture of it, as one that names the story's own", () => {
    // The story's office was painted with a van in it, and the story casts its own van: its shots are staged in the
    // office's picture without one. That picture is found by the office's key as the story files it, so the round's
    // answer is given the story's own keys first (the first staging's answers are; a round's were not).
    const twin = twinKeyOf(`office-${TAG}`, ['van']);
    const twins = new Map([[`office-${TAG}`, twin]]);
    const round: ChoreographyOutput = { scenes: [scene(DESK, 'office', [actor('judge', 'the-judge', 0.4)])], newCast: { characters: [], poses: [], props: [], sets: [] } };
    const named = ownAnswer(guarded, round);
    expect(tagOf(twin)).toBe(TAG);
    expect(inClearedSets(round, twins).scenes[0]!.set).toBe('office');
    expect(inClearedSets(named, twins).scenes[0]!.set).toBe(twin);
    expect(inClearedSets(ownAnswer(guarded, named), twins)).toEqual(inClearedSets(named, twins));
    // A story from before the tags, and the switch off: the answer itself, so its rounds are read as they always were.
    expect(ownAnswer(legacy, round)).toBe(round);
    expect(ownAnswer(undefined, round)).toBe(round);
  });

  it('a story from before the tags: its kept plan, its staging answers and its scenes are the same to the letter', () => {
    const library = both(STORY_1, tagRows(THEIRS));
    const mine = ownCast(legacy, library);
    const plan = planned(STORY_1);
    // The kept plan as it is read back from storage: the same text when written again (what a report and a kept file hold).
    const kept = JSON.parse(JSON.stringify(plan)) as CastPlan;
    expect(JSON.stringify(ownPlan(legacy, kept))).toBe(JSON.stringify(plan));
    expect(JSON.stringify(asReused(ownPlan(legacy, kept), mine))).toBe(JSON.stringify(asReused(plan, STORY_1)));
    // Every item of it is found drawn, as today: nothing is asked for again.
    expect([...asReused(ownPlan(legacy, kept), mine).characters, ...asReused(ownPlan(legacy, kept), mine).props, ...asReused(ownPlan(legacy, kept), mine).sets].map((x) => x.reuse)).not.toContain(false);
    expect(ownAnswer(legacy, answer())).toEqual(answer());
    const [now, today] = [staged(mine, asReused(ownPlan(legacy, kept), mine)), staged(STORY_1, asReused(plan, STORY_1))];
    // The same text: the scenes' order of fields too (a render's spec is hashed as written).
    expect(JSON.stringify(now)).toBe(JSON.stringify(today));
    expect(redirectedIn(now.scenes)).toEqual([]);
  });
});
