import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { beforeTheScenes } from '../../../../test/fixtures/say-what-profile.ts';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIRST_SAMPLE_FIXTURE, SAY_WHAT_FIXTURE, type BenchFixture } from '../bench/fixtures.ts';
import { anchorIsStyleOnly, visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { ANCHOR_SET_PATH, bareScenes, spritesOf } from './motion.ts';
import { NeverBlankError, askedSet, assertShowable, lostItsSet, ownPlaceProgress, ownPlaceRestaging, standsInNote, standsInProgress, unshowableShots, type RejectedSet, type UnshowableShot } from './never-blank.ts';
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
 * style only: Say What?) a shot that cannot be shown in its own place is
 * caught, with what it lost, for the render's round that stages it again
 * (KI-876: the render goes on, the look bench stops), while History &
 * Economics keeps borrowing a nearby set as it always did.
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

  it("Say What?: a shot whose own set failed the asset QA is caught with the QA's reasons, and the build stands it in a nearby scene's place", () => {
    const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== STUDY);
    // The build itself leaves no bare stage: the physician would stand in the chapel.
    expect(bareScenes(built.final)).toEqual([]);
    expect(stage(built.final[3]!.params).set.background).toBe('cast/sets/set-the-chapel-of-a-saint-s-shrine.png');
    const shots = sayWhat.check(built, { rejectedSets: rejected('set-a-physician-s-study') });
    expect(shots).toEqual([
      { id: 'SH004', shotKey: 'SH004', why: 'its set set-a-physician-s-study failed the asset QA after 3 attempt(s), each told what the one before was rejected for (the walls are house fronts from the reference street)', kind: 'own-place', lost: ['set:set-a-physician-s-study'], standsIn: true },
    ]);
    expect(() => assertShowable(shots, { mock: false })).toThrow(NeverBlankError);
    expect(() => assertShowable(shots, { mock: false })).toThrow(/1 shot\(s\) cannot be shown, so nothing was rendered .*SH004: its set set-a-physician-s-study failed the asset QA after 3 attempt\(s\).*house fronts/);
    // A mock run's pictures are placeholders anyway: it carries on (and reports the list).
    expect(() => assertShowable(shots, { mock: true })).not.toThrow();
    expect(() => assertShowable([], { mock: false })).not.toThrow();
  });

  it('Say What?: a set that is missing for any other reason (over the ceiling, a provider failure, never checked) is caught too, with that reason', () => {
    const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== STUDY);
    expect(stage(built.final[3]!.params).set.background).not.toBe(STUDY);
    expect(sayWhat.check(built, { missing: new Map([['set:set-a-physician-s-study', "over the render's ceiling of $2"]]) })).toEqual([
      { id: 'SH004', shotKey: 'SH004', why: "its set set-a-physician-s-study could not be had (over the render's ceiling of $2)", kind: 'own-place', lost: ['set:set-a-physician-s-study'], standsIn: true },
    ]);
    // No reason on record: still caught.
    expect(sayWhat.check(built)).toEqual([{ id: 'SH004', shotKey: 'SH004', why: 'its set set-a-physician-s-study could not be had (no picture of it is in this run)', kind: 'own-place', lost: ['set:set-a-physician-s-study'], standsIn: true }]);
  });

  it("Say What?: an insert card whose object could not be had is caught, with the object it lost: the card is not quietly turned into another shot's place with its pops and no object", () => {
    expect(isInsertCard(stage(first.scenes[1]!.params))).toBe(true);
    expect(sayWhat.scenes.some((s) => s.template === 'stage' && isInsertCard(stage(s.params)))).toBe(false);
    const built = first.build((p) => first.all.has(p) && p !== CLOG);
    // What the build would have shown: the nearest scene's set, the clog gone.
    const shown = stage(built.final[1]!.params);
    expect(shown.set.background).toMatch(/^cast\/sets\/set-/);
    expect(shown.props).toEqual([]);
    expect(bareScenes(built.final)).toEqual([]);
    expect(first.check(built, { missing: new Map([['prop:lost-wooden-clog', 'failed the asset QA (not a single figure)']]) })).toEqual([
      { id: 'SH002', shotKey: 'SH002', why: 'the object of its insert card (lost-wooden-clog) could not be had (failed the asset QA (not a single figure))', kind: 'own-place', lost: ['prop:lost-wooden-clog'], standsIn: true },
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
    expect(bare.every((s) => s.why === 'no set could be had for it and there was none to stand in: it would be a blank card' && s.kind === 'blank' && !s.standsIn)).toBe(true);
    // With the channel's set anchor as the last resort nothing is bare (History & Economics).
    const anchored = history.build((p) => p === ANCHOR_SET_PATH || (history.all.has(p) && needOfPath(p)?.kind !== 'set'), ANCHOR_SET_PATH);
    expect(history.check(anchored)).toEqual([]);
    // Say What?: each shot is reported once, for its own set (every shot has its place and its people).
    const shots = sayWhat.check(sayWhat.build(noSets(sayWhat)));
    expect(shots.map((s) => s.id)).toEqual(['SH001', 'SH002', 'SH003', 'SH004', 'SH005']);
    expect(shots.every((s) => / could not be had \(no picture of it is in this run\)/.test(s.why))).toBe(true);
    // With nothing to stand in, a render's round cannot show them anywhere (KI-876): each is a blank card, and stops it.
    expect(shots.every((s) => s.kind === 'own-place' && !s.standsIn)).toBe(true);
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
    expect(shots.every((s) => s.kind === 'mock' && !s.standsIn)).toBe(true);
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

describe('a shot that cannot be shown in its own place never stops a render (KI-876)', () => {
  const plan = {
    sets: [
      { key: 'set-depot-cutaway-counting-centre', name: 'The depot cut away, its counting centre', description: 'a cutaway of the cash depot', reuse: false, shots: ['SH056'] },
      { key: 'set-counting-centre-in-the-cutaway', name: 'The counting centre', description: 'the counting room with its tables', reuse: false, shots: ['SH057'] },
    ],
    props: [
      { key: 'lost-wooden-clog', name: 'A wooden clog', description: 'a clog', reuse: false, sizeVsPerson: 0.2 },
      { key: 'tulip-bulb', name: 'Tulip bulb', description: 'a bulb', reuse: false, sizeVsPerson: 0.12 },
    ],
  };
  const lostSet: UnshowableShot = {
    id: 'SH056',
    shotKey: 'SH056',
    why: 'its set set-depot-cutaway-counting-centre failed the asset QA after 3 attempt(s), each told what the one before was rejected for (has text in it; the place is a cutaway block on a beige ground rather than a full-bleed scene to every edge)',
    kind: 'own-place',
    lost: ['set:set-depot-cutaway-counting-centre'],
    standsIn: true,
  };
  const lostObject: UnshowableShot = { id: 'SH002', shotKey: 'SH002', why: 'the object of its insert card (lost-wooden-clog) could not be had (over the ceiling)', kind: 'own-place', lost: ['prop:lost-wooden-clog'], standsIn: true };

  it("each such shot is staged again, told what was lost and why, from the plan without it: never the lost set, a new one only as a full scene", () => {
    const round = ownPlaceRestaging([lostSet, lostObject], plan);
    expect(round.plan.sets.map((s) => s.key)).toEqual(['set-counting-centre-in-the-cutaway']);
    expect(round.plan.props.map((p) => p.key)).toEqual(['tulip-bulb']);
    expect(round.fixes.map((f) => f.shotKey)).toEqual(['SH056', 'SH002']);
    const [set, card] = round.fixes.map((f) => f.issues);
    expect(set).toHaveLength(1);
    expect(set![0]).toContain('failed the asset QA after 3 attempt(s)');
    expect(set![0]).toContain('cutaway block on a beige ground');
    expect(set![0]).toContain('never set-depot-cutaway-counting-centre (The depot cut away, its counting centre)');
    expect(set![0]).toMatch(/a set of the cast list that shows the same place/);
    expect(set![0]).toMatch(/not as a cutaway or a block standing on a ground: a full scene to every edge$/);
    expect(card![0]).toMatch(/stage it without lost-wooden-clog: as a scene in its place with its people, not as an insert card of that object$/);
    // The rest of the plan is untouched.
    expect(round.plan).toMatchObject({ sets: [plan.sets[1]], props: [plan.props[1]] });
  });

  it('only shots that lost their own place are staged again; a blank card or a MOCK picture is not (those stop the render)', () => {
    const blank: UnshowableShot = { id: 'SH001', shotKey: 'SH001', why: 'no set could be had for it and there was none to stand in: it would be a blank card', kind: 'blank', lost: [], standsIn: false };
    const mock: UnshowableShot = { id: 'SH003', shotKey: 'SH003', why: 'it would show MOCK placeholder picture(s)', kind: 'mock', lost: [], standsIn: false };
    const round = ownPlaceRestaging([blank, mock, lostSet], plan);
    expect(round.fixes.map((f) => f.shotKey)).toEqual(['SH056']);
    expect(ownPlaceRestaging([blank, mock], plan)).toEqual({ fixes: [], plan: { ...plan } });
  });

  it('a very long reason is cut, and one shot that lost two things is told both, once each', () => {
    const long: UnshowableShot = { ...lostSet, why: `its set x failed (${'a'.repeat(2000)})` };
    const round = ownPlaceRestaging([long, { ...lostSet, why: 'its set y could not be had (the provider failed)', lost: ['set:set-y'] }, long], plan);
    expect(round.fixes).toHaveLength(1);
    expect(round.fixes[0]!.issues).toHaveLength(2);
    expect(round.fixes[0]!.issues[0]!.length).toBeLessThan(1100);
    expect(round.fixes[0]!.issues[0]).toContain('…, so it cannot be shown as it was staged');
  });

  it('the render says what it did: the shots it stages again, and those it shows in a nearby scene\'s place', () => {
    expect(ownPlaceProgress([lostSet])).toMatch(/^Never blank: 1 shot\(s\) cannot be shown in their own place, so they are staged again in a place the render has \(the render goes on\): SH056: its set set-depot-cutaway-counting-centre failed the asset QA/);
    expect(standsInNote(lostSet, 'cast/sets/set-counting-centre-in-the-cutaway.png')).toMatch(/^shown in cast\/sets\/set-counting-centre-in-the-cutaway\.png, a nearby scene's place: it could not be shown in its own \(its set set-depot-cutaway-counting-centre failed/);
    expect(standsInProgress([{ shot: lostSet, set: 'cast/sets/set-counting-centre-in-the-cutaway.png' }])).toBe("Never blank: 1 shot(s) shown in a nearby scene's place, as no place of their own could be had: SH056 in cast/sets/set-counting-centre-in-the-cutaway.png");
  });

  it("a re-staging that moves a scene from its set onto a plain colour (its answer named a set the render does not have) is caught: it keeps the staging it had", () => {
    const scene = sayWhat.scenes.find((x) => x.template === 'stage' && !!stage(x.params).set.background)!;
    const set = stage(scene.params).set.background!;
    expect(askedSet(scene)).toBe(set);
    const plain = { ...scene, params: { ...stage(scene.params), set: { ...stage(scene.params).set, background: undefined } } };
    expect(askedSet(plain)).toBeNull();
    expect(lostItsSet(scene, plain)).toBe(true);
    // Not for a scene that had no set to lose, nor one that keeps a set, nor one that is new to the build.
    expect(lostItsSet(plain, plain)).toBe(false);
    expect(lostItsSet(plain, scene)).toBe(false);
    expect(lostItsSet(undefined, plain)).toBe(false);
    // An insert card asks no set, and a scene of another template none either.
    const card = first.scenes.find((x) => x.template === 'stage' && isInsertCard(stage(x.params)))!;
    expect(askedSet(card)).toBeUndefined();
    expect(lostItsSet(scene, card)).toBe(false);
    expect(askedSet({ template: 'motion', params: {} })).toBeUndefined();
  });

  it("the stopping message says 'another shot's place' only where a shot would stand in one (the bench); a render stops for a blank card or a placeholder", () => {
    const blank: UnshowableShot = { id: 'SH001', shotKey: 'SH001', why: 'no set could be had for it and there was none to stand in: it would be a blank card', kind: 'blank', lost: [], standsIn: false };
    expect(new NeverBlankError([blank]).message).toBe('1 shot(s) cannot be shown, so nothing was rendered (a blank card or a placeholder never reaches a video): SH001: no set could be had for it and there was none to stand in: it would be a blank card');
    expect(new NeverBlankError([blank, lostSet]).message).toMatch(/^2 shot\(s\) cannot be shown, so nothing was rendered \(a blank card, a placeholder or another shot's place never reaches a video\): SH001: .* \| SH056: /);
  });

  it("regression lock (Say What?): whichever set is lost, every shot that asked for it is caught, the build stands each in a nearby scene's place, and the round leaves that set out of the plan", () => {
    const sets = [...sayWhat.all].filter((p) => needOfPath(p)?.kind === 'set');
    for (const path of sets) {
      const key = needOfPath(path)!.key;
      const built = sayWhat.build((p) => sayWhat.all.has(p) && p !== path);
      const shots = sayWhat.check(built, { rejectedSets: rejected(key) });
      expect(shots.length, key).toBeGreaterThan(0);
      for (const s of shots) {
        expect(s, key).toMatchObject({ kind: 'own-place', lost: [`set:${key}`], standsIn: true });
        const shown = stage(built.final.find((x) => x.id === s.id)!.params).set.background;
        expect(shown, key).toMatch(/^cast\/sets\//);
        expect(shown, key).not.toBe(path);
      }
      const round = ownPlaceRestaging(shots, { sets: [{ key, name: key, description: '', reuse: false, shots: [] }], props: [] });
      expect(round.plan.sets, key).toEqual([]);
      expect(round.fixes.map((f) => f.shotKey), key).toEqual(shots.map((s) => s.shotKey));
    }
  });
});
