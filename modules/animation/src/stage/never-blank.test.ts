import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIXTURE, type BenchFixture } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { ANCHOR_SET_PATH, bareScenes, spritesOf } from './motion.ts';
import { NeverBlankError, assertShowable, unshowableShots, type RejectedSet } from './never-blank.ts';
import { planScenes } from './plan.ts';
import { needOfPath, type CastIndex } from './types.ts';

/**
 * Never blank: the check a render and the look bench both make before
 * anything is rendered. The first live look test showed a shot as a blank
 * card with a small "Illustration" label because its set had failed the
 * asset QA; these tests hold that a rejected set, a bare stage or a MOCK
 * placeholder can never get past the check in a run that is not a mock.
 */

const empty: CastIndex = { characters: [], props: [], sets: [] };
const stage = (params: unknown) => RenderStageParams.parse(params);

function planned(f: BenchFixture, guide: ChannelStyleGuideContent) {
  const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(guide.profile) });
  const scenes = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide, cast: empty, plan }, f.direction ? [f.direction] : []).scenes;
  const all = new Set(scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((p) => (p ? spritesOf(stage(p)) : []))));
  const build = (has: (path: string) => boolean, anchorPath: string | null = null) => buildScenes({ planned: scenes, has, anchorPath, ambient: new Map(), surfaces: new Map(), maxHold: guide.pacing.maxStaticHoldMs, motion: 'cartoon' });
  return { scenes, all, build };
}

const sayWhat = planned(SAY_WHAT_FIXTURE, ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide())));
const history = planned(HISTORY_ECONOMICS_FIXTURE, historyEconomicsGuide('2026-12-01T00:00:00.000Z'));
const STUDY = 'cast/sets/set-a-physician-s-study.png';
const rejected = (key: string, reasons: string[] = ['the walls are house fronts from the reference street']): Map<string, RejectedSet> => new Map([[key, { attempts: 3, reasons }]]);

describe('never blank: the shots a run cannot show', () => {
  it('nothing is unshowable when every picture was had', () => {
    for (const f of [sayWhat, history]) expect(unshowableShots({ planned: f.scenes, built: f.build((p) => f.all.has(p)), rejectedSets: new Map() })).toEqual([]);
  });

  it("a shot whose own set failed the asset QA fails with the QA's reasons, though the build would have stood it in another shot's place", () => {
    const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== STUDY);
    // The build itself leaves no bare stage: the physician would stand in the chapel.
    expect(bareScenes(built.final)).toEqual([]);
    expect(stage(built.final[3]!.params).set.background).toBe('cast/sets/set-the-empty-chapel-of-a-saint-s.png');
    const shots = unshowableShots({ planned: sayWhat.scenes, built, rejectedSets: rejected('set-a-physician-s-study') });
    expect(shots).toEqual([{ id: 'SH004', shotKey: 'SH004', why: 'its set set-a-physician-s-study failed the asset QA after 3 attempt(s), each told what the one before was rejected for (the walls are house fronts from the reference street)' }]);
    expect(() => assertShowable(shots, { mock: false })).toThrow(NeverBlankError);
    expect(() => assertShowable(shots, { mock: false })).toThrow(/1 shot\(s\) cannot be shown, so nothing was rendered .*SH004: its set set-a-physician-s-study failed the asset QA after 3 attempt\(s\).*house fronts/);
    // A mock run's pictures are placeholders anyway: it carries on (and reports the list).
    expect(() => assertShowable(shots, { mock: true })).not.toThrow();
    expect(() => assertShowable([], { mock: false })).not.toThrow();
  });

  it('a set that is missing for another reason (over the ceiling, a provider failure) is not a failed shot: the scene stands in the nearest set', () => {
    const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== STUDY);
    expect(unshowableShots({ planned: sayWhat.scenes, built, rejectedSets: new Map() })).toEqual([]);
  });

  it('a stage scene left with no set at all is a blank card: unshowable, whatever the reason', () => {
    const noSets = (p: string) => sayWhat.all.has(p) && needOfPath(p)?.kind !== 'set';
    const shots = unshowableShots({ planned: sayWhat.scenes, built: sayWhat.build(noSets), rejectedSets: new Map() });
    // The insert card (SH002) holds its object: it needs no set and is not blank.
    expect(shots.map((s) => s.id)).toEqual(['SH001', 'SH003', 'SH004', 'SH005']);
    expect(shots.every((s) => s.why === 'no set could be had for it and there was none to stand in: it would be a blank card')).toBe(true);
    // An insert card that lost its object is the blank card again.
    const nothing = unshowableShots({ planned: sayWhat.scenes, built: sayWhat.build((p) => noSets(p) && !p.includes('lost-wooden-clog')), rejectedSets: new Map() });
    expect(nothing.map((s) => s.id)).toEqual(['SH001', 'SH002', 'SH003', 'SH004', 'SH005']);
    // With the channel's set anchor as the last resort nothing is bare (History & Economics).
    const anchored = history.build((p) => p === ANCHOR_SET_PATH || (history.all.has(p) && needOfPath(p)?.kind !== 'set'), ANCHOR_SET_PATH);
    expect(unshowableShots({ planned: history.scenes, built: anchored, rejectedSets: new Map() })).toEqual([]);
  });

  it('a MOCK placeholder picture is never shown by a run that paints for real', () => {
    const built = sayWhat.build((p) => sayWhat.all.has(p));
    const shots = unshowableShots({ planned: sayWhat.scenes, built, rejectedSets: new Map(), mockPictures: new Set(['cast/characters/the-physician/base.png', 'cast/props/lost-wooden-clog.png']) });
    expect(shots.map((s) => [s.id, s.why])).toEqual([
      ['SH002', 'it would show MOCK placeholder picture(s) painted by an earlier mock run (cast/props/lost-wooden-clog.png): retire them so they are painted for real'],
      ['SH004', 'it would show MOCK placeholder picture(s) painted by an earlier mock run (cast/characters/the-physician/base.png): retire them so they are painted for real'],
    ]);
  });

  it('the staging that is rendered decides: a scene shown with its simple staging fails on that staging\'s set, not on the one it lost', () => {
    // The choreographed dusk scene loses an actor's base drawing, so its simple staging is rendered instead.
    const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== 'cast/characters/the-town-musician/base.png');
    const dusk = sayWhat.scenes[4]!;
    const report = built.reports.find((r) => r.id === 'SH005')!;
    const own = needOfPath(stage(dusk.params).set.background!)!.key;
    const used = report.source === 'fallback' ? needOfPath(stage(dusk.fallback!.params).set.background!)!.key : own;
    expect(unshowableShots({ planned: sayWhat.scenes, built, rejectedSets: rejected(used) }).map((s) => s.id)).toContain('SH005');
  });

  it('regression lock: whichever set of either fixture the QA rejects, every shot staged in it is reported and none slips through', () => {
    for (const f of [sayWhat, history]) {
      const sets = [...f.all].filter((p) => needOfPath(p)?.kind === 'set');
      expect(sets.length).toBeGreaterThan(1);
      for (const path of sets) {
        const key = needOfPath(path)!.key;
        const built = f.build((p) => f.all.has(p) && p !== path);
        const staged = f.scenes.filter((s) => s.template === 'stage' && stage(s.params).set.background === path).map((s) => s.id);
        expect(staged.length, key).toBeGreaterThan(0);
        const shots = unshowableShots({ planned: f.scenes, built, rejectedSets: rejected(key) });
        expect(shots.map((s) => s.id), key).toEqual(staged);
        expect(() => assertShowable(shots, { mock: false })).toThrow(NeverBlankError);
      }
    }
  });
});
