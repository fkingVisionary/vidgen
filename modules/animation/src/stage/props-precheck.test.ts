import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { beforeTheScenes } from '../../../../test/fixtures/say-what-profile.ts';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIRST_SAMPLE_FIXTURE, SAY_WHAT_FIXTURE, type BenchFixture } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { spritesOf } from './motion.ts';
import { MAX_PROP_HEIGHT, PERSON_HEIGHT, planScenes, plannedPropHeight, simpleStaging } from './plan.ts';
import { FLOOR_Y, droppingProp, insertProp, landingProp } from './rules.ts';
import { groundProps, propIssues, settleProps, type SetSurfaces } from './surfaces.ts';
import type { CastIndex } from './types.ts';

/**
 * A lone object is never pasted in mid-air over a location. The first live
 * look test showed "the legend of the clog" as a clog a third of the frame
 * tall hanging over a street: the simple staging dropped every lone object at
 * a fixed 0.32 of the frame (whatever size the art director gave it) to
 * y 0.62, and the bench rendered that without settling it. These tests hold
 * the planner's fix (the object lands on a surface at its planned size, or is
 * an insert card) and the precheck that catches the old staging. The lone clog
 * is the first sample's (SAY_WHAT_FIRST_SAMPLE_FIXTURE) on the guides before
 * Say What?'s scenes (SW-031), which pinned projects keep: the channel's own
 * fixture now tells the legend with people.
 */

const empty: CastIndex = { characters: [], props: [], sets: [] };
const stage = (params: unknown) => RenderStageParams.parse(params);
const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const before = beforeTheScenes(sayWhat);
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const f = SAY_WHAT_FIRST_SAMPLE_FIXTURE;
const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(sayWhat.profile) });
const ctx = { shots: f.shots, subjects: f.subjects, words: f.words, guide: before, cast: empty, plan };
const STREET = 'cast/sets/set-a-narrow-street-between-half-timbered-houses.png';
const CLOG = 'cast/props/lost-wooden-clog.png';
const street: SetSurfaces = { floorY: 0.9, surfaces: [] };
const tavern: SetSurfaces = { floorY: 0.92, surfaces: [{ label: 'table top', y: 0.7, x0: 0.5, x1: 0.9 }] };
const scene = (props: unknown[], extra: Record<string, unknown> = {}) =>
  stage({ set: { colour: '#dddddd', background: STREET }, actors: [], props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...extra });
/** The failed run's second shot, as it was rendered: the clog dropped at a third of the frame, never settled. */
const failedRun = scene([droppingProp('object', CLOG, 5000, 0.7, 0.32)]);

describe('the planner: a lone object sits on a surface at a plausible size, or is an insert card', () => {
  const clog = f.shots[1]!;

  it("on Say What? the lone object lands on the floor line at the art director's size against a person, not at a fixed third of the frame", () => {
    const staged = simpleStaging(clog, ctx);
    expect(staged.params.set.background).toBe(STREET);
    const size = plan.props.find((p) => p.key === 'lost-wooden-clog')!.sizeVsPerson;
    const height = plannedPropHeight('lost-wooden-clog', plan);
    expect(height).toBeCloseTo(Math.min(MAX_PROP_HEIGHT, size * PERSON_HEIGHT), 3);
    expect(height).toBeLessThan(0.32);
    const [prop] = staged.params.props;
    expect(prop).toMatchObject({ sprite: CLOG, height, placement: 'moves', landing: 'bounce' });
    // It comes in from above the frame and stops with its bottom on the floor line.
    expect(prop!.keys[0]!.y).toBeLessThan(0);
    const last = prop!.keys.at(-1)!;
    expect(last.y + height / 2).toBeCloseTo(FLOOR_Y, 3);
    expect(last.rotation).toBe(0);
    // As planned it already passes the precheck on a set whose surfaces are unknown; settled, it sits in the set it has.
    expect(propIssues(stage(staged.params), null, MAX_PROP_HEIGHT)).toEqual([]);
    const settled = settleProps(stage(staged.params), tavern);
    expect(settled.notes).toEqual(['prop object lands on table top']);
    expect(settled.params.props[0]!.keys.at(-1)!.x).toBe(0.7);
    expect(settled.params.props[0]!.keys.at(-1)!.y + height / 2).toBeCloseTo(0.7, 3);
    expect(propIssues(settled.params, tavern, MAX_PROP_HEIGHT)).toEqual([]);
  });

  it('a prop the plan does not size gets the default size; a huge one is capped', () => {
    expect(plannedPropHeight('nobody-planned-this', plan)).toBeCloseTo(0.2 * PERSON_HEIGHT, 3);
    expect(plannedPropHeight('a-cart', { ...plan, props: [{ ...plan.props[0]!, key: 'a-cart', sizeVsPerson: 0.6 }] })).toBe(MAX_PROP_HEIGHT);
  });

  it('a shot about one object alone is the insert card: the object large on the sunburst, which the precheck allows', () => {
    const product = { ...clog, treatment: 'PRODUCT_OBJECT' as const, spec: { ...clog.spec, uncertaintyDevice: 'NONE' as const, description: 'A wooden clog.' } };
    const card = stage(simpleStaging(product, ctx).params);
    expect(card.set.background).toBeUndefined();
    expect(card.props[0]!.height).toBeGreaterThan(MAX_PROP_HEIGHT);
    expect(propIssues(card, null, MAX_PROP_HEIGHT)).toEqual([]);
  });

  it('History & Economics keeps its own simple staging (its frozen staging file holds it)', () => {
    const staged = simpleStaging(clog, { ...ctx, guide: history, plan: derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period }) });
    expect(staged.params.props.map((p) => [p.sprite, p.keys.at(-1)!.y, p.landing])).toEqual([[CLOG, 0.62, 'bounce']]);
    expect(staged.params.props[0]!.height).toBe(0.32);
    expect(staged.params.props[0]!.placement).toBeUndefined();
  });
});

describe('the precheck: no object in mid-air over a place, none larger than a prop can be', () => {
  it("catches the failed run's clog: a third of the frame tall, its bottom at 0.78 over a street whose floor is at 0.9", () => {
    expect(propIssues(failedRun, street, MAX_PROP_HEIGHT)).toEqual([
      { prop: 'object', kind: 'too-large', why: 'it is 0.32 of the frame tall (a prop in a place is at most 0.3; a standing person is about 0.55)' },
      { prop: 'object', kind: 'floats', why: 'it would hang in mid-air: its bottom is at y 0.78, on no surface of the set (the floor line is at 0.9)' },
    ]);
    // Without a size limit (the first channel) the floating alone is caught.
    expect(propIssues(failedRun, street).map((i) => i.kind)).toEqual(['floats']);
    expect(propIssues(failedRun, null).map((i) => i.kind)).toEqual(['floats']);
  });

  it('applied, the clog is brought down to size and set on the floor; nothing is left to catch', () => {
    const g = groundProps(failedRun, street, MAX_PROP_HEIGHT);
    expect(g.caught.map((i) => i.kind)).toEqual(['too-large', 'floats']);
    expect(g.notes).toEqual(['prop object made smaller and set down: it is 0.32 of the frame tall (a prop in a place is at most 0.3; a standing person is about 0.55)']);
    expect(g.params.props).toHaveLength(1);
    expect(g.params.props[0]).toMatchObject({ height: MAX_PROP_HEIGHT, keys: [{ atMs: 0, x: 0.7, y: 0.9 - MAX_PROP_HEIGHT / 2, rotation: 0 }] });
    expect(propIssues(g.params, street, MAX_PROP_HEIGHT)).toEqual([]);
  });

  it('a prop that floats and cannot be set down is left out of the scene, with the reason', () => {
    // A resting prop in mid-air, on a scene nobody settled (the size is in order: nothing re-settles it).
    const floating = scene([{ id: 'p1', sprite: CLOG, height: 0.1, keys: [{ atMs: 0, x: 0.3, y: 0.4, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' }, landingProp('p2', CLOG, 4000, 0.7, 0.1)]);
    const g = groundProps(floating, null, MAX_PROP_HEIGHT);
    expect(g.notes).toEqual(['prop p1 left out: it would hang in mid-air: its bottom is at y 0.45, on no surface of the set (the floor line is at 0.95)']);
    expect(g.params.props.map((p) => p.id)).toEqual(['p2']);
    // Nothing to catch: the scene comes back as it was.
    const fine = scene([landingProp('p2', CLOG, 4000, 0.7, 0.1)]);
    expect(groundProps(fine, null, MAX_PROP_HEIGHT)).toEqual({ params: fine, notes: [], caught: [] });
  });

  it('a prop on the floor line or on a table under it is in order; one beside the table at table height is not', () => {
    const on = (x: number, bottom: number) => scene([{ id: 'p1', sprite: CLOG, height: 0.1, keys: [{ atMs: 0, x, y: bottom - 0.05, rotation: 0 }], arc: 0, zIndex: 9 }]);
    expect(propIssues(on(0.7, 0.7), tavern)).toEqual([]);
    expect(propIssues(on(0.2, 0.92), tavern)).toEqual([]);
    expect(propIssues(on(0.2, 0.7), tavern).map((i) => i.kind)).toEqual(['floats']);
    expect(propIssues(on(0.7, 0.5), tavern).map((i) => i.kind)).toEqual(['floats']);
  });

  it('allowed: the insert card, a prop in a thought bubble, a prop riding a shape, a prop that leaves the frame', () => {
    const card = stage({ set: { colour: '#f6c453', pattern: 'sunburst' }, actors: [], props: [insertProp('object', CLOG)], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
    expect(propIssues(card, null, MAX_PROP_HEIGHT)).toEqual([]);
    const air = { id: 'p1', sprite: CLOG, height: 0.1, arc: 0, zIndex: 30 };
    const bubble = { id: 'b1', kind: 'bubble', x: 0.7, y: 0.25, w: 0.2, h: 0.25, atMs: 0, rotationKeys: [], zIndex: 20 };
    expect(propIssues(scene([{ ...air, keys: [{ atMs: 0, x: 0.7, y: 0.25, rotation: 0 }] }], { shapes: [bubble] }), null, MAX_PROP_HEIGHT)).toEqual([]);
    expect(propIssues(scene([{ ...air, keys: [{ atMs: 0, x: 0.3, y: 0.25, rotation: 0 }] }], { shapes: [bubble] }), null, MAX_PROP_HEIGHT).map((i) => i.kind)).toEqual(['floats']);
    const plank = { id: 's1', kind: 'rect', x: 0.5, y: 0.6, w: 0.05, h: 0.02, atMs: 0, rotationKeys: [], zIndex: 20 };
    expect(propIssues(scene([{ ...air, attachTo: 's1', keys: [{ atMs: 0, x: 0.5, y: 0.5, rotation: 0 }] }], { shapes: [plank] }), null, MAX_PROP_HEIGHT)).toEqual([]);
    expect(propIssues(scene([{ ...air, placement: 'moves', keys: [{ atMs: 0, x: 0.5, y: 0.5, rotation: 0 }, { atMs: 800, x: 1.2, y: 0.3, rotation: 90 }] }]), null, MAX_PROP_HEIGHT)).toEqual([]);
  });
});

describe('the shared build runs the precheck on every scene (a render and the look bench alike)', () => {
  function built(fx: BenchFixture, guide: ChannelStyleGuideContent, directed: boolean, maxPropHeight?: number) {
    const p = derivedCastPlan({ shots: fx.shots, subjects: fx.subjects, cast: empty, period: fx.period, visual: visualPolicy(guide.profile) });
    const scenes = planScenes({ shots: fx.shots, subjects: fx.subjects, words: fx.words, guide, cast: empty, plan: p }, directed && fx.direction ? [fx.direction] : []).scenes;
    const all = new Set(scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((x) => (x ? spritesOf(stage(x)) : []))));
    return buildScenes({ planned: scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: guide.pacing.maxStaticHoldMs, motion: 'cartoon', ...(maxPropHeight === undefined ? {} : { maxPropHeight }) });
  }

  it('regression lock: on both fixtures, directed or not, nothing is caught and no built scene has a prop in mid-air or too large', () => {
    const runs = [
      built(SAY_WHAT_FIXTURE, sayWhat, true, MAX_PROP_HEIGHT),
      built(SAY_WHAT_FIXTURE, sayWhat, false, MAX_PROP_HEIGHT),
      built(HISTORY_ECONOMICS_FIXTURE, history, false),
      built(f, before, true, MAX_PROP_HEIGHT),
      built(f, before, false, MAX_PROP_HEIGHT),
    ];
    for (const [i, run] of runs.entries()) {
      expect(run.caught, String(i)).toEqual([]);
      for (const s of run.final) if (s.template === 'stage') expect(propIssues(stage(s.params), null, i !== 2 ? MAX_PROP_HEIGHT : undefined), `${i} ${s.id}`).toEqual([]);
    }
    // The undirected first-sample run is the failed run's planning: its clog now rests on the floor at its planned size.
    const clog = stage(runs[4]!.final[1]!.params);
    expect(clog.set.background).toBe(STREET);
    expect(clog.props).toHaveLength(1);
    const height = plannedPropHeight('lost-wooden-clog', plan);
    expect(clog.props[0]).toMatchObject({ sprite: CLOG, height });
    expect(clog.props[0]!.keys.at(-1)!.y + height / 2).toBeCloseTo(FLOOR_Y, 3);
  });

  it('a planned scene with an oversized object is caught by the build: made smaller, set down, and reported', () => {
    const p = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(sayWhat.profile) });
    const scenes = planScenes({ ...ctx, plan: p }, []).scenes.map((s, i) => (i === 1 ? { ...s, params: { ...stage(s.params), props: [droppingProp('object', CLOG, 5000, 0.7, 0.32)] } } : s));
    const all = new Set(scenes.flatMap((s) => spritesOf(stage(s.params))));
    const run = buildScenes({ planned: scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: sayWhat.pacing.maxStaticHoldMs, motion: 'cartoon', maxPropHeight: MAX_PROP_HEIGHT });
    expect(run.caught).toEqual([{ id: 'SH002', shotKey: 'SH002', notes: ['prop object made smaller and set down: it is 0.32 of the frame tall (a prop in a place is at most 0.3; a standing person is about 0.55)'] }]);
    expect(run.reports.find((r) => r.id === 'SH002')!.notes).toContain(run.caught[0]!.notes[0]);
    expect(stage(run.final[1]!.params).props[0]).toMatchObject({ height: MAX_PROP_HEIGHT });
    expect(propIssues(stage(run.final[1]!.params), null, MAX_PROP_HEIGHT)).toEqual([]);
  });
});
