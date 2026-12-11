import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { beforeTheScenes } from '../../../../test/fixtures/say-what-profile.ts';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIRST_SAMPLE_FIXTURE, SAY_WHAT_FIXTURE, type BenchFixture } from '../bench/fixtures.ts';
import { anchorIsStyleOnly, visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { ANCHOR_SET_PATH, bareScenes, spritesOf } from './motion.ts';
import { NeverBlankError, assertShowable, unshowableShots, type RejectedSet } from './never-blank.ts';
import { planScenes } from './plan.ts';
import { isInsertCard } from './rules.ts';
import { needOfPath, type CastIndex } from './types.ts';

/**
 * Never blank: the check a render and the look bench both make before
 * anything is rendered. The first live look test showed a shot as a blank
 * card with a small "Illustration" label because its set had failed the
 * asset QA. These tests hold that a bare stage or a MOCK placeholder can
 * never get past the check in a run that is not a mock, on any channel; and
 * that on a channel whose places change with each story (its anchors are
 * style only: Say What?) a shot is shown in its own place or not at all,
 * while History & Economics keeps borrowing a nearby set as it always did.
 */

const empty: CastIndex = { characters: [], props: [], sets: [] };
const stage = (params: unknown) => RenderStageParams.parse(params);

function planned(f: BenchFixture, guide: ChannelStyleGuideContent) {
  const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(guide.profile) });
  const scenes = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide, cast: empty, plan }, f.direction ? [f.direction] : []).scenes;
  const all = new Set(scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((p) => (p ? spritesOf(stage(p)) : []))));
  const build = (has: (path: string) => boolean, anchorPath: string | null = null) => buildScenes({ planned: scenes, has, anchorPath, ambient: new Map(), surfaces: new Map(), maxHold: guide.pacing.maxStaticHoldMs, motion: 'cartoon' });
  // What the channel's own policy says: a shot in its own place or not at all (Say What?), or a borrowed set (History & Economics).
  const ownPlaceOnly = anchorIsStyleOnly(visualPolicy(guide.profile));
  const check = (built: ReturnType<typeof build>, o: { rejectedSets?: Map<string, RejectedSet>; missing?: Map<string, string>; mockPictures?: Set<string> } = {}) =>
    unshowableShots({ planned: scenes, built, ownPlaceOnly, rejectedSets: o.rejectedSets ?? new Map(), ...(o.missing ? { missing: o.missing } : {}), ...(o.mockPictures ? { mockPictures: o.mockPictures } : {}) });
  return { scenes, all, build, check, ownPlaceOnly };
}

const sayWhatGuideNow = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const sayWhat = planned(SAY_WHAT_FIXTURE, sayWhatGuideNow);
// The insert card: the first sample's clog on the guides before its scenes (SW-031: the channel now has no cards).
const first = planned(SAY_WHAT_FIRST_SAMPLE_FIXTURE, beforeTheScenes(sayWhatGuideNow));
const history = planned(HISTORY_ECONOMICS_FIXTURE, historyEconomicsGuide('2026-12-01T00:00:00.000Z'));
const STUDY = 'cast/sets/set-a-physician-s-study.png';
const CLOG = 'cast/props/lost-wooden-clog.png';
const rejected = (key: string, reasons: string[] = ['the walls are house fronts from the reference street']): Map<string, RejectedSet> => new Map([[key, { attempts: 3, reasons }]]);

describe('never blank: the shots a run cannot show', () => {
  it('the own-place rule follows the channel: Say What? (style-only anchors) has it, History & Economics does not', () => {
    expect([sayWhat.ownPlaceOnly, history.ownPlaceOnly]).toEqual([true, false]);
  });

  it('nothing is unshowable when every picture was had', () => {
    for (const f of [sayWhat, history]) expect(f.check(f.build((p) => f.all.has(p)))).toEqual([]);
  });

  it("Say What?: a shot whose own set failed the asset QA fails with the QA's reasons, though the build would have stood it in another shot's place", () => {
    const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== STUDY);
    // The build itself leaves no bare stage: the physician would stand in the chapel.
    expect(bareScenes(built.final)).toEqual([]);
    expect(stage(built.final[3]!.params).set.background).toBe('cast/sets/set-the-chapel-of-a-saint-s-shrine.png');
    const shots = sayWhat.check(built, { rejectedSets: rejected('set-a-physician-s-study') });
    expect(shots).toEqual([{ id: 'SH004', shotKey: 'SH004', why: 'its set set-a-physician-s-study failed the asset QA after 3 attempt(s), each told what the one before was rejected for (the walls are house fronts from the reference street)' }]);
    expect(() => assertShowable(shots, { mock: false })).toThrow(NeverBlankError);
    expect(() => assertShowable(shots, { mock: false })).toThrow(/1 shot\(s\) cannot be shown, so nothing was rendered .*SH004: its set set-a-physician-s-study failed the asset QA after 3 attempt\(s\).*house fronts/);
    // A mock run's pictures are placeholders anyway: it carries on (and reports the list).
    expect(() => assertShowable(shots, { mock: true })).not.toThrow();
    expect(() => assertShowable([], { mock: false })).not.toThrow();
  });

  it("Say What?: a set that is missing for any other reason (over the ceiling, a provider failure, never checked) fails its shot too, with that reason: never another shot's place", () => {
    const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== STUDY);
    expect(stage(built.final[3]!.params).set.background).not.toBe(STUDY);
    expect(sayWhat.check(built, { missing: new Map([['set:set-a-physician-s-study', "over the render's ceiling of $2"]]) })).toEqual([
      { id: 'SH004', shotKey: 'SH004', why: "its set set-a-physician-s-study could not be had (over the render's ceiling of $2), and a shot is never shown in another shot's place" },
    ]);
    // No reason on record: still a failed shot.
    expect(sayWhat.check(built)).toEqual([{ id: 'SH004', shotKey: 'SH004', why: "its set set-a-physician-s-study could not be had (no picture of it is in this run), and a shot is never shown in another shot's place" }]);
  });

  it("Say What?: an insert card whose object could not be had fails its shot: the card is never turned into another shot's place with its pops and no object", () => {
    expect(isInsertCard(stage(first.scenes[1]!.params))).toBe(true);
    expect(sayWhat.scenes.some((s) => s.template === 'stage' && isInsertCard(stage(s.params)))).toBe(false);
    const built = first.build((p) => first.all.has(p) && p !== CLOG);
    // What the build would have shown: the nearest scene's set, the clog gone.
    const shown = stage(built.final[1]!.params);
    expect(shown.set.background).toMatch(/^cast\/sets\/set-/);
    expect(shown.props).toEqual([]);
    expect(bareScenes(built.final)).toEqual([]);
    expect(first.check(built, { missing: new Map([['prop:lost-wooden-clog', 'failed the asset QA (not a single figure)']]) })).toEqual([
      { id: 'SH002', shotKey: 'SH002', why: "the object of its insert card (lost-wooden-clog) could not be had (failed the asset QA (not a single figure)), and a shot is never shown in another shot's place" },
    ]);
  });

  it('History & Economics keeps borrowing: a set the QA rejected, or one missing for any other reason, is not a failed shot (the scene stands in the nearest set, as before)', () => {
    const sets = [...history.all].filter((p) => needOfPath(p)?.kind === 'set');
    expect(sets.length).toBeGreaterThan(1);
    for (const path of sets) {
      const key = needOfPath(path)!.key;
      const built = history.build((p) => history.all.has(p) && p !== path);
      const moved = history.scenes.filter((s, i) => s.template === 'stage' && stage(s.params).set.background === path && stage(built.final[i]!.params).set.background !== path);
      expect(moved.length, key).toBeGreaterThan(0);
      expect(bareScenes(built.final), key).toEqual([]);
      expect(history.check(built, { rejectedSets: rejected(key) }), key).toEqual([]);
      expect(history.check(built, { missing: new Map([[`set:${key}`, "over the render's ceiling of $2"]]) }), key).toEqual([]);
    }
  });

  it('a stage scene left with no set at all is a blank card: unshowable on every channel, whatever the reason', () => {
    const noSets = (f: typeof sayWhat) => (p: string) => f.all.has(p) && needOfPath(p)?.kind !== 'set';
    // History & Economics without its set anchor to fall back on: every scene is bare, and reported once.
    const bare = history.check(history.build(noSets(history)));
    expect(bare.map((s) => s.id)).toEqual(history.scenes.filter((s) => s.template === 'stage').map((s) => s.id));
    expect(bare.every((s) => s.why === 'no set could be had for it and there was none to stand in: it would be a blank card')).toBe(true);
    // With the channel's set anchor as the last resort nothing is bare (History & Economics).
    const anchored = history.build((p) => p === ANCHOR_SET_PATH || (history.all.has(p) && needOfPath(p)?.kind !== 'set'), ANCHOR_SET_PATH);
    expect(history.check(anchored)).toEqual([]);
    // Say What?: each shot is reported once, for its own set (every shot has its place and its people).
    const shots = sayWhat.check(sayWhat.build(noSets(sayWhat)));
    expect(shots.map((s) => s.id)).toEqual(['SH001', 'SH002', 'SH003', 'SH004', 'SH005']);
    expect(shots.every((s) => / could not be had \(no picture of it is in this run\)/.test(s.why))).toBe(true);
    // The guides before its scenes: the insert card holds its object, it needs no set.
    expect(first.check(first.build(noSets(first))).map((s) => s.id)).toEqual(['SH001', 'SH003', 'SH004', 'SH005']);
    // Without the own-place rule the same build is caught as blank cards (the free check, on every channel).
    const blank = unshowableShots({ planned: first.scenes, built: first.build(noSets(first)), ownPlaceOnly: false, rejectedSets: new Map() });
    expect(blank.map((s) => [s.id, s.why])).toEqual(['SH001', 'SH003', 'SH004', 'SH005'].map((id) => [id, 'no set could be had for it and there was none to stand in: it would be a blank card']));
    // An insert card that lost its object with nowhere to stand is the blank card again.
    const nothing = unshowableShots({ planned: first.scenes, built: first.build((p) => noSets(first)(p) && p !== CLOG), ownPlaceOnly: false, rejectedSets: new Map() });
    expect(nothing.map((s) => s.id)).toEqual(['SH001', 'SH002', 'SH003', 'SH004', 'SH005']);
  });

  it('a MOCK placeholder picture is never shown by a run that paints for real, on every channel', () => {
    // The pictures the two come on in (a pose a beat in is the first one shown, KI-761).
    const shots = sayWhat.check(sayWhat.build((p) => sayWhat.all.has(p)), { mockPictures: new Set(['cast/characters/the-physician/holding-paper.png', 'cast/characters/the-pamphlet-seller/telling-tale.png']) });
    expect(shots.map((s) => [s.id, s.why])).toEqual([
      ['SH002', 'it would show MOCK placeholder picture(s) painted by an earlier mock run (cast/characters/the-pamphlet-seller/telling-tale.png): retire them so they are painted for real'],
      ['SH004', 'it would show MOCK placeholder picture(s) painted by an earlier mock run (cast/characters/the-physician/holding-paper.png): retire them so they are painted for real'],
    ]);
    // A base drawing no frame shows is no reason to hold a shot back.
    expect(sayWhat.check(sayWhat.build((p) => sayWhat.all.has(p)), { mockPictures: new Set(['cast/characters/the-physician/base.png']) })).toEqual([]);
    const anySprite = [...history.all].find((p) => needOfPath(p)?.kind === 'character')!;
    expect(history.check(history.build((p) => history.all.has(p)), { mockPictures: new Set([anySprite]) }).length).toBeGreaterThan(0);
  });

  it("the staging that is rendered decides: a scene shown with its simple staging fails on that staging's set, not on the one it lost", () => {
    // The choreographed dusk scene loses an actor's base drawing, so its simple staging is rendered instead.
    const dusk = sayWhat.scenes[4]!;
    const lost = (p: string) => p !== 'cast/characters/the-town-musician/base.png';
    const report = sayWhat.build((p) => sayWhat.all.has(p) && lost(p)).reports.find((r) => r.id === 'SH005')!;
    const used = stage(report.source === 'fallback' ? dusk.fallback!.params : dusk.params).set.background!;
    // In the set that staging asked for, it is shown; without that set, it fails.
    expect(sayWhat.check(sayWhat.build((p) => sayWhat.all.has(p) && lost(p))).map((s) => s.id)).not.toContain('SH005');
    const shots = sayWhat.check(sayWhat.build((p) => sayWhat.all.has(p) && lost(p) && p !== used), { rejectedSets: rejected(needOfPath(used)!.key) });
    expect(shots.map((s) => s.id)).toContain('SH005');
  });

  it('regression lock (Say What?): whichever set or insert-card object cannot be had, every shot that asked for it is reported and none slips through', () => {
    const sets = [...sayWhat.all].filter((p) => needOfPath(p)?.kind === 'set');
    expect(sets.length).toBeGreaterThan(1);
    for (const path of sets) {
      const key = needOfPath(path)!.key;
      const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== path);
      const staged = sayWhat.scenes.filter((s) => s.template === 'stage' && stage(s.params).set.background === path).map((s) => s.id);
      expect(staged.length, key).toBeGreaterThan(0);
      for (const o of [{ rejectedSets: rejected(key) }, { missing: new Map([[`set:${key}`, 'the provider failed (503)']]) }, {}]) {
        const shots = sayWhat.check(built, o);
        expect(shots.map((s) => s.id), key).toEqual(staged);
        expect(() => assertShowable(shots, { mock: false })).toThrow(NeverBlankError);
      }
    }
    // The insert cards of the guides before its scenes.
    const cards = first.scenes.filter((s) => s.template === 'stage' && isInsertCard(stage(s.params)));
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      for (const sprite of stage(card.params).props.map((p) => p.sprite)) {
        expect(first.check(first.build((p) => first.all.has(p) && p !== sprite)).map((s) => s.id), sprite).toEqual([card.id]);
      }
    }
  });
});
