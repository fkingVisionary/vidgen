import { createHash } from 'node:crypto';
import { CastKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { KEEP_VERSION, KeptCast } from './keep.ts';
import { castKeyOf } from './plan.ts';
import { twinKeyOf } from './set-vehicles.ts';
import {
  CAST_KEYS_CHECK,
  bareKey,
  carriesTag,
  castKeysCheck,
  decideStoryKeys,
  derivedKey,
  guardOfReport,
  heldDrawings,
  isNewStory,
  numberedKey,
  ownCast,
  ownKey,
  ownNeed,
  ownPath,
  ownPlan,
  ownSprites,
  ownsKey,
  redirectedIn,
  storyTag,
  tagOf,
  tagged,
  taggedRows,
  untagged,
} from './story-keys.ts';
import type { CastIndex, CastPlan, StoryKeys } from './types.ts';

/**
 * KEYGUARD-1 (KI-895): each story keeps its own drawings. A drawing in a channel's library was found by its key alone:
 * a new story that asked for "the-judge" or "police-car" was handed story 1's drawing, and could repaint it in place.
 * These are the rules of a story's tag and of a key under it, on their own (the plan and the staging:
 * key-guard.test.ts).
 */

const A = 'a1f0c3d2-1111-4222-8333-444455556666';
const B = 'b2e1d4c3-9999-4888-8777-666655554444';
const TAG = storyTag(A);
const mine: StoryKeys = { tag: TAG, guarded: true };
const before: StoryKeys = { tag: TAG, guarded: false };

describe("KEYGUARD-1: a story's tag", () => {
  it("is 's' and six hex of the hash of the story's id, the same every time, and another story's is another", () => {
    expect(TAG).toMatch(/^s[0-9a-f]{6}$/);
    expect(storyTag(A)).toBe(TAG);
    expect(storyTag(B)).not.toBe(TAG);
    // The first six of the hash, where they hold a digit (997 ids in 1,000); always six that hold one.
    const ids = Array.from({ length: 2000 }, (_, i) => `project-${i}`);
    const first = ids.filter((id) => storyTag(id) === `s${createHash('sha256').update(id).digest('hex').slice(0, 6)}`);
    expect(first.length).toBeGreaterThan(1960);
    for (const id of ids) expect(storyTag(id)).toMatch(/^s(?=[0-9a-f]*[0-9])[0-9a-f]{6}$/);
  });

  it('a key carries a tag where it ends in one; a plain word that only looks like one is no tag', () => {
    expect(carriesTag(`the-judge-${TAG}`)).toBe(true);
    expect(tagOf(`the-judge-${TAG}`)).toBe(TAG);
    expect(carriesTag('the-judge')).toBe(false);
    // 's' and six letters a to f: words. A story made before the tags must never lose such a drawing.
    for (const plain of ['the-states-that-seceded', 'the-miners-who-scabbed', 'a-shop-sfacade', 'set-map-haarlem-amsterdam', 'police-car', 'robber-2', 'crew-s12345x', 'depot-s1234'])
      expect([plain, carriesTag(plain)]).toEqual([plain, false]);
    expect(untagged(`office-${TAG}`)).toBe('office');
    expect(untagged('office')).toBe('office');
  });
});

describe("KEYGUARD-1: a key under a story's tag", () => {
  it('ends in the tag, is a cast key, and is itself when asked twice', () => {
    for (const key of ['the-judge', 'police-car', 'office', 'set-map-haarlem-amsterdam', 'a', 'x1', 'robber-2']) {
      const own = tagged(TAG, key);
      expect(own.endsWith(`-${TAG}`)).toBe(true);
      expect(CastKey.safeParse(own).success).toBe(true);
      expect(tagged(TAG, own)).toBe(own);
      expect(tagged(TAG, tagged(TAG, own))).toBe(own);
    }
    expect(tagged(TAG, 'the-judge')).toBe(`the-judge-${TAG}`);
  });

  it("a member's number stays before the tag, and no number ever follows a tag", () => {
    expect(tagged(TAG, 'robber-2')).toBe(`robber-2-${TAG}`);
    expect(numberedKey(mine, `robber-${TAG}`, 2)).toBe(`robber-2-${TAG}`);
    expect(numberedKey(mine, `robber-2-${TAG}`, 3)).toBe(`robber-3-${TAG}`);
    expect(numberedKey(mine, 'robber', 2)).toBe(`robber-2-${TAG}`);
    // Without story keys, and for a story from before the tags: as it always was.
    expect(numberedKey(undefined, 'robber', 2)).toBe('robber-2');
    expect(numberedKey(before, 'robber-2', 3)).toBe('robber-3');
    for (let n = 1; n <= 99; n++) expect(numberedKey(mine, 'the-masked-robbers-of-the-depot', n)).toMatch(new RegExp(`-${n}-${TAG}$`));
    expect(bareKey(mine, `robber-2-${TAG}`)).toBe('robber-2');
    expect(bareKey(mine, 'robber-2')).toBe('robber-2');
    expect(bareKey(before, `robber-2-${TAG}`)).toBe(`robber-2-${TAG}`);
  });

  it('a long key is cut and carries three hex of its own hash: never over 60, two long keys stay two, a member shares its words', () => {
    const long = (tail: string) => castKeyOf(`The extraordinarily long name of a particular courtroom in the old town of ${tail}`);
    const [one, two] = [long('Stockholm by the water'), long('Stockholm by the park')];
    expect(one).not.toBe(two);
    for (const key of [one, two, 'x'.repeat(60), `${'word-'.repeat(11)}end`, `${'a'.repeat(57)}-2`, `${'a'.repeat(56)}-12`]) {
      const own = tagged(TAG, key);
      expect(own.length).toBeLessThanOrEqual(60);
      expect(CastKey.safeParse(own).success).toBe(true);
      expect(own.endsWith(`-${TAG}`)).toBe(true);
      expect(tagged(TAG, own)).toBe(own);
    }
    expect(tagged(TAG, one)).not.toBe(tagged(TAG, two));
    // The first member and its second: the same words, the number before the tag.
    const first = tagged(TAG, `${'a'.repeat(58)}`);
    const second = numberedKey(mine, first, 2);
    expect(second.length).toBeLessThanOrEqual(60);
    expect(second).toBe(`${bareKey(mine, first)}-2-${TAG}`);
    expect(tagged(TAG, 'x'.repeat(60))).toMatch(new RegExp(`^x{46}-[0-9a-f]{3}-${TAG}$`));
  });

  it("another story's tag never rides along, and a string that is no key is left as it is", () => {
    const theirs = storyTag(B);
    expect(tagged(TAG, `the-judge-${theirs}`)).toBe(`the-judge-${TAG}`);
    expect(tagged(TAG, '')).toBe('');
    expect(tagged(TAG, 'Not A Key')).toBe('Not A Key');
    expect(ownKey(mine, 'none')).toBe(`none-${TAG}`);
  });

  it("a story's own key: under its tag where it keeps its own drawings; as it is before the tags, but for another story's", () => {
    expect(ownKey(mine, 'the-judge')).toBe(`the-judge-${TAG}`);
    expect(ownKey(mine, `the-judge-${TAG}`)).toBe(`the-judge-${TAG}`);
    expect(ownKey(before, 'the-judge')).toBe('the-judge');
    // Before the tags: a key that carries a tag is another story's row, asked for under the key without it.
    expect(ownKey(before, `the-judge-${storyTag(B)}`)).toBe('the-judge');
    expect(ownKey(undefined, 'the-judge')).toBe('the-judge');
    expect(ownKey(null, `the-judge-${TAG}`)).toBe(`the-judge-${TAG}`);
    expect([ownsKey(mine, `office-${TAG}`), ownsKey(mine, 'office'), ownsKey(mine, `office-${storyTag(B)}`)]).toEqual([true, false, false]);
    expect([ownsKey(before, `office-${TAG}`), ownsKey(before, 'office')]).toEqual([false, true]);
    expect(ownsKey(undefined, 'office')).toBe(true);
  });

  it("a place's other picture (without its vehicle, as the story left it) is filed under the place's tag, made from its own words", () => {
    expect(twinKeyOf('depot-roof', ['helicopter'])).toBe(castKeyOf('depot-roof no helicopter'));
    const twin = twinKeyOf(`depot-roof-${TAG}`, ['helicopter']);
    expect(twin).toBe(`${castKeyOf('depot-roof no helicopter')}-${TAG}`);
    expect(ownsKey(mine, twin)).toBe(true);
    // The tag never sits in the middle of the new key (it would be nobody's, and every other story would see it).
    expect(untagged(twin)).not.toContain(TAG);
    expect(derivedKey(`office-${TAG}`, (plain) => castKeyOf(`${plain} after window broken`))).toBe(`office-after-window-broken-${TAG}`);
    expect(derivedKey('office', (plain) => castKeyOf(`${plain} after window broken`))).toBe('office-after-window-broken');
    const long = derivedKey(`${'a'.repeat(48)}-${TAG}`, (plain) => castKeyOf(`${plain} after the glass was broken and the doors blown open`));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(CastKey.safeParse(long).success).toBe(true);
    expect(ownsKey(mine, long)).toBe(true);
  });
});

const person = (key: string, poses: string[] = []) => ({ key, name: key, description: `the library's ${key}`, basis: 'GENERIC' as const, nameLabel: false, poses });
const LIBRARY: CastIndex = {
  characters: [person('the-judge', ['point', 'talk']), person(`the-judge-${TAG}`, ['talk']), person(`the-judge-${storyTag(B)}`), person('the-states-that-seceded')],
  props: [{ key: 'police-car', name: 'Police car', description: 'a police car' }, { key: `police-car-${storyTag(B)}`, name: 'Police car', description: 'a police car' }],
  sets: [{ key: 'office', name: 'Office', description: 'an office' }, { key: `office-${TAG}`, name: 'Office', description: 'an office' }],
};

describe('KEYGUARD-1: the library as one story sees it', () => {
  it('a story that keeps its own drawings sees only the rows under its tag', () => {
    const own = ownCast(mine, LIBRARY);
    expect(own.characters.map((c) => c.key)).toEqual([`the-judge-${TAG}`]);
    expect(own.props).toEqual([]);
    expect(own.sets.map((s) => s.key)).toEqual([`office-${TAG}`]);
    expect(own.keys).toEqual(mine);
    expect(heldDrawings(own)).toBe(3);
  });

  it('a story from before the tags sees every row that carries none, as it always did; the tagged ones are left alone', () => {
    const own = ownCast(before, LIBRARY);
    expect(own.characters.map((c) => c.key)).toEqual(['the-judge', 'the-states-that-seceded']);
    expect(own.props.map((p) => p.key)).toEqual(['police-car']);
    expect(own.sets.map((s) => s.key)).toEqual(['office']);
    expect(taggedRows(LIBRARY)).toBe(4);
  });

  it('without story keys (the switch off): the library itself', () => {
    expect(ownCast(undefined, LIBRARY)).toBe(LIBRARY);
    expect(ownCast(null, LIBRARY)).toBe(LIBRARY);
  });

  it('a plan, a need and a picture path under the story\'s own keys; the same object where nothing changes', () => {
    const plan: CastPlan = {
      source: 'ai',
      period: 'Stockholm, 2009',
      characters: [{ key: 'the-judge', name: 'The judge', subjectKey: 'S1', basis: 'GENERIC', reuse: true, description: 'd', costume: 'c', features: 'f', role: 'r', genericFigure: null, group: 'robber' }],
      props: [{ key: 'police-car', name: 'Police car', description: 'a police car', reuse: true, sizeVsPerson: 1.2 }],
      sets: [{ key: 'office', name: 'Office', description: 'an office', reuse: true, shots: ['SH001'] }, { key: 'office-after', name: 'Office', description: 'an office, its window broken', reuse: false, shots: ['SH002'], after: { of: 'office', change: 'window broken' } as never }],
      unseen: [{ subjectKey: 'S2', name: 'the pilot', why: 'never shown', characters: ['pilot'] }],
      notes: [],
    };
    const own = ownPlan(mine, plan);
    expect(own.characters.map((c) => [c.key, c.group])).toEqual([[`the-judge-${TAG}`, `robber-${TAG}`]]);
    expect(own.props.map((p) => p.key)).toEqual([`police-car-${TAG}`]);
    expect(own.sets.map((s) => [s.key, s.after?.of])).toEqual([[`office-${TAG}`, undefined], [`office-after-${TAG}`, `office-${TAG}`]]);
    expect(own.unseen?.[0]?.characters).toEqual([`pilot-${TAG}`]);
    expect(ownPlan(mine, own)).toEqual(own);
    expect(ownPlan(before, plan)).toEqual(plan);
    expect(ownPlan(undefined, plan)).toBe(plan);
    const need = { kind: 'pose' as const, key: 'the-judge/point', character: 'the-judge', pose: 'point', description: null };
    expect(ownNeed(mine, need)).toEqual({ ...need, key: `the-judge-${TAG}/point`, character: `the-judge-${TAG}` });
    expect(ownNeed(before, need)).toBe(need);
    expect(ownNeed(undefined, need)).toBe(need);
    expect(ownPath(mine, 'cast/characters/the-judge/point.png')).toBe(`cast/characters/the-judge-${TAG}/point.png`);
    expect(ownPath(mine, 'cast/characters/the-judge/base.png')).toBe(`cast/characters/the-judge-${TAG}/base.png`);
    expect(ownPath(mine, 'cast/props/police-car.png')).toBe(`cast/props/police-car-${TAG}.png`);
    expect(ownPath(mine, 'cast/sets/office.png')).toBe(`cast/sets/office-${TAG}.png`);
    // The narrator's own files, a sourced picture, a brand file: no library sprite, never touched.
    for (const other of ['narrator/talk.svg', 'sourced/SH001.jpg', 'brand/mascot/base.svg', 'audio/narration.mp3']) expect(ownPath(mine, other)).toBe(other);
  });
});

describe('KEYGUARD-1: which stories keep their own drawings', () => {
  const decide = (o: Partial<Parameters<typeof decideStoryKeys>[0]> = {}) => decideStoryKeys({ projectId: A, sample: false, kept: null, records: [], ...o });

  it('a story with nothing behind it is new: it files under its tag from its first render', () => {
    expect(decide()).toEqual({ tag: TAG, guarded: true });
  });

  it('a story from before the tags keeps its plain keys: a kept cast plan without the mark, or a finished render without the record', () => {
    expect(decide({ kept: {} })).toEqual({ tag: TAG, guarded: false });
    expect(decide({ records: [null] })).toEqual({ tag: TAG, guarded: false });
    expect(decide({ records: ['legacy', null] })).toEqual({ tag: TAG, guarded: false });
    expect(decide({ kept: {}, records: ['legacy'] })).toEqual({ tag: TAG, guarded: false });
  });

  it('a sample render keeps plain keys, whatever else', () => {
    expect(decide({ sample: true })).toEqual({ tag: TAG, guarded: false });
    expect(decide({ sample: true, kept: { guard: TAG }, records: ['guarded'] })).toEqual({ tag: TAG, guarded: false });
  });

  it('KI-978: a new story is one that files under its tag; never story 1, a sample, or a story while the switch is off', () => {
    expect(isNewStory(decide())).toBe(true);
    // The same on its later renders and a Retry, whose plan was kept with the mark.
    expect(isNewStory(decide({ kept: { guard: TAG } }))).toBe(true);
    expect(isNewStory(decide({ records: ['guarded'] }))).toBe(true);
    // Story 1: kept before the tags, or finished before them.
    expect(isNewStory(decide({ kept: {} }))).toBe(false);
    expect(isNewStory(decide({ records: ['legacy', null] }))).toBe(false);
    expect(isNewStory(decide({ sample: true, kept: { guard: TAG }, records: ['guarded'] }))).toBe(false);
    expect(isNewStory(undefined)).toBe(false);
    expect(isNewStory(null)).toBe(false);
  });

  it('the same answer on every later render, a Retry and after a restart: once under its tag, always', () => {
    // Its first render kept its plan with the mark (a render that failed later still did).
    expect(decide({ kept: { guard: TAG } })).toEqual({ tag: TAG, guarded: true });
    // Its first render derived its plan (nothing kept) and failed: nothing behind it still.
    expect(decide({ kept: null, records: [] })).toEqual({ tag: TAG, guarded: true });
    // Its first render derived its plan and finished: the report recorded the tag.
    expect(decide({ records: ['guarded'] })).toEqual({ tag: TAG, guarded: true });
    // A render made with the switch off in between (no record, a plan kept without the mark) does not turn it back.
    expect(decide({ kept: {}, records: [null, 'guarded'] })).toEqual({ tag: TAG, guarded: true });
    expect(decide({ kept: { guard: TAG }, records: [null] })).toEqual({ tag: TAG, guarded: true });
  });

  it("the render's 'cast-keys' line is information, and the next render reads it back", () => {
    expect(INFORMATION_CHECKS).toContain(CAST_KEYS_CHECK);
    const own = castKeysCheck({ keys: mine, held: 12, filed: 5, redirected: [], others: 0 });
    expect(own).toEqual({ name: 'cast-keys', ok: true, detail: `the story's drawings are its own (tag ${TAG}): 12 held under it when the render started, 5 made under it in this render, 0 redirected` });
    expect(guardOfReport({ checks: [{ name: 'music', ok: true, detail: '' }, own] })).toBe('guarded');
    const moved = castKeysCheck({ keys: mine, held: 0, filed: 2, redirected: ['the-judge', 'the-judge', 'office'], others: 0 });
    expect(moved.ok).toBe(false);
    expect(moved.detail).toContain('2 redirected (the-judge, office)');
    expect(guardOfReport({ checks: [moved] })).toBe('guarded');
    const plain = castKeysCheck({ keys: before, held: 40, filed: 0, redirected: [], others: 7 });
    expect(plain).toEqual({ name: 'cast-keys', ok: true, detail: 'plain keys as before; 7 tagged rows of other stories left alone' });
    expect(guardOfReport({ checks: [plain] })).toBe('legacy');
    // A render from before the tags, one made with the switch off, a report that is not one: no record.
    for (const report of [{ checks: [{ name: 'music', ok: true, detail: '' }] }, { checks: 'x' }, {}, null, undefined, 'report']) expect(guardOfReport(report)).toBeNull();
    expect(redirectedIn([{ notes: ['fine', `"the-judge" is not one of this story's own keys: filed under "the-judge-${TAG}"`] }, { notes: [] }])).toEqual(['the-judge']);
  });

  it('the kept cast plan carries the mark; a plan kept before the tags still reads', () => {
    const kept = { version: KEEP_VERSION, projectId: A, renderId: 'r1', storyboardVersion: 1, shots: ['SH001'], subjects: {}, plan: { source: 'ai', period: 'p', characters: [], props: [], sets: [], notes: [] }, savedAt: '2026-12-01T00:00:00.000Z' };
    const old = KeptCast.safeParse(kept);
    expect(old.success).toBe(true);
    expect(old.success && old.data.guard).toBeUndefined();
    const marked = KeptCast.safeParse({ ...kept, guard: TAG });
    expect(marked.success && marked.data.guard).toBe(TAG);
    expect(decideStoryKeys({ projectId: A, sample: false, kept: old.success ? old.data : null, records: [] }).guarded).toBe(false);
    expect(decideStoryKeys({ projectId: A, sample: false, kept: marked.success ? marked.data : null, records: [] }).guarded).toBe(true);
  });
});

describe("KEYGUARD-1: the last look at what a plan made", () => {
  const B_TAG = storyTag(B);
  const scene = () => ({
    background: 'cast/sets/office.png',
    actors: [{ id: 'a1', sprite: 'cast/characters/the-judge/base.png', poses: [{ atMs: 400, sprite: `cast/characters/the-judge-${TAG}/point.png` }] }],
    props: [{ id: 'p1', sprite: 'cast/props/police-car.png', height: 0.3 }],
    narrator: 'narrator/talk.svg',
    sourced: null,
  });

  it("a picture named under a key that is not the story's own is moved under it and told; every other value is left as it is", () => {
    const moved = new Map<string, string>();
    const own = ownSprites(mine, scene(), moved);
    expect(own).toEqual({
      background: `cast/sets/office-${TAG}.png`,
      actors: [{ id: 'a1', sprite: `cast/characters/the-judge-${TAG}/base.png`, poses: [{ atMs: 400, sprite: `cast/characters/the-judge-${TAG}/point.png` }] }],
      props: [{ id: 'p1', sprite: `cast/props/police-car-${TAG}.png`, height: 0.3 }],
      narrator: 'narrator/talk.svg',
      sourced: null,
    });
    expect([...moved]).toEqual([['office', `office-${TAG}`], ['the-judge', `the-judge-${TAG}`], ['police-car', `police-car-${TAG}`]]);
    // The fields in the order they were written (a render's spec is hashed as written).
    expect(Object.keys(own)).toEqual(Object.keys(scene()));
    // Another story's picture is never shown: its key goes under this story's tag.
    const theirs = new Map<string, string>();
    expect(ownSprites(mine, { background: `cast/sets/office-${B_TAG}.png` }, theirs)).toEqual({ background: `cast/sets/office-${TAG}.png` });
    expect([...theirs]).toEqual([[`office-${B_TAG}`, `office-${TAG}`]]);
  });

  it("where every picture is the story's own already, and for a story from before the tags or with the switch off: the same object, nothing told", () => {
    const told = new Map<string, string>();
    const own = ownSprites(mine, scene(), new Map());
    expect(ownSprites(mine, own, told)).toBe(own);
    const plain = { ...scene(), actors: [{ id: 'a1', sprite: 'cast/characters/the-judge/base.png', poses: [{ atMs: 400, sprite: 'cast/characters/the-judge/point.png' }] }] };
    expect(ownSprites(before, plain, told)).toBe(plain);
    expect(ownSprites(undefined, plain, told)).toBe(plain);
    expect(ownSprites(null, plain, told)).toBe(plain);
    expect(told.size).toBe(0);
    // A story from before the tags never shows a picture filed under a story's tag: it is asked for under the plain key.
    const tagged_ = { background: `cast/sets/office-${B_TAG}.png` };
    expect(ownSprites(before, tagged_, told)).toEqual({ background: 'cast/sets/office.png' });
    expect([...told]).toEqual([[`office-${B_TAG}`, 'office']]);
  });
});
