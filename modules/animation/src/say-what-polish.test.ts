import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, type ShotSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_BENCH_DIRECTION, SAY_WHAT_FIXTURE } from './bench/fixtures.ts';
import { tintOf } from './cast/prompts.ts';
import { buildScenes } from './stage/build.ts';
import { derivedCastPlan } from './stage/direction.ts';
import { gradedLight, lookPrompt, lookSystemPrompt } from './stage/look.ts';
import { spritesOf } from './stage/motion.ts';
import { planScenes, simpleStaging, thoughtBubbles } from './stage/plan.ts';
import { choreographySystemPrompt } from './stage/prompts.ts';
import type { ChoreographyOutput } from './stage/schemas.ts';
import type { CastIndex, ShotInput } from './stage/types.ts';
import { visualPolicy } from './visual-policy.ts';

/**
 * The polish after the second live look test of Say What? (scores 7, 8, 6, 5,
 * 5 against a bar of 6). What the judge and the owner saw, and what answers
 * each here: "night" and "dusk" rendered as plain daylight (a grade seen at a
 * glance, under the pops, and the judge told the time of day); a thought
 * bubble in an empty chapel (a bubble needs a thinker, and trails to one);
 * the honesty label called a watermark (the judge is told it is required; it
 * is drawn as a tag that reads on a phone); figures cut off (the camera holds
 * heads, feet, pops and bubbles). History & Economics gets none of it: its
 * tint, its label and its judge are what its golden files hold.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const f = SAY_WHAT_FIXTURE;
const empty: CastIndex = { characters: [], props: [], sets: [] };
const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(sayWhat.profile) });
const ctx = { shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat, cast: empty, plan };
const stage = (params: unknown) => RenderStageParams.parse(params);
const planned = planScenes(ctx, [SAY_WHAT_BENCH_DIRECTION]);
const scene = (key: string) => planned.scenes.find((s) => s.id === key)!;
const shot = (key: string) => f.shots.find((s) => s.key === key)!;

describe('time of day is a grade seen at a glance', () => {
  it('night and dusk multiply the picture well down, under the pops; the plain tint is what it was', () => {
    // The live run's dusk multiplied the picture by 0.81 to 0.87: daylight to any eye.
    const gain = (t: { colour: string; opacity: number }) => [1, 3, 5].map((i) => 1 - t.opacity + (t.opacity * parseInt(t.colour.slice(i, i + 2), 16)) / 255);
    expect(tintOf('dusk')).toEqual({ colour: '#8a4f7d', opacity: 0.28 });
    expect(tintOf('moonlit night')).toEqual({ colour: '#1d2b5c', opacity: 0.42 });
    expect(Math.min(...gain(tintOf('dusk')!))).toBeGreaterThan(0.8);
    const night = tintOf('moonlit night', true)!;
    const dusk = tintOf('dusk', true)!;
    expect(night.keepPops).toBe(true);
    expect(dusk.keepPops).toBe(true);
    // Night: every channel well down, the blue least (a blue dark). Dusk: the red kept, green and blue down (a low red sun).
    const [nr, ng, nb] = gain(night);
    expect(nr!).toBeLessThan(0.5);
    expect(ng!).toBeLessThan(0.55);
    expect(nb!).toBeGreaterThan(nr! + 0.2);
    const [dr, dg, db] = gain(dusk);
    expect(dr!).toBeGreaterThan(0.85);
    expect(dg!).toBeLessThan(0.7);
    expect(db!).toBeLessThan(0.7);
    for (const light of ['candlelit back room', 'at dawn']) expect(tintOf(light, true)!.opacity).toBeGreaterThan(tintOf(light)!.opacity);
    expect(tintOf('bright noon', true)).toBeNull();
    // Every grade is a tint the stage's schema takes (opacity at most 0.8).
    for (const light of ['night', 'dusk', 'candlelight', 'dawn']) expect(tintOf(light, true)!.opacity).toBeLessThanOrEqual(0.8);
  });

  it("Say What?'s night chapel and dusk stage are graded; the insert card and the daylight scenes are not", () => {
    expect(stage(scene('SH003').params).set.tint).toEqual({ colour: '#3d4f9e', opacity: 0.8, keepPops: true });
    expect(stage(scene('SH005').params).set.tint).toEqual({ colour: '#d9705f', opacity: 0.62, keepPops: true });
    for (const key of ['SH001', 'SH002', 'SH004']) expect(stage(scene(key).params).set.tint).toBeUndefined();
    // The simple staging kept behind a scene is graded the same.
    expect(stage(simpleStaging(shot('SH005'), ctx).params).set.tint).toEqual({ colour: '#d9705f', opacity: 0.62, keepPops: true });
  });

  it('History & Economics keeps its plain tint over the whole stage', () => {
    const night: ShotInput = { ...shot('SH003'), spec: { ...shot('SH003').spec, lighting: 'Moonlit night' } as ShotSpec };
    const he = simpleStaging(night, { subjects: f.subjects, words: f.words, cast: empty, plan: null, guide: history });
    expect(stage(he.params).set.tint).toEqual({ colour: '#1d2b5c', opacity: 0.42 });
  });

  it('the look judge is told the time of day of each graded scene, and what a grade is', () => {
    const light = (key: string) => gradedLight({ template: 'stage', params: scene(key).params }, shot(key));
    expect(light('SH003')).toBe('night');
    expect(light('SH005')).toBe('dusk');
    expect(light('SH001')).toBeNull();
    // A scene with the plain tint (History & Economics) says nothing: its judge is asked what it always was.
    expect(gradedLight({ template: 'stage', params: { set: { tint: { colour: '#1d2b5c', opacity: 0.42 } } } }, shot('SH003'))).toBeNull();
    expect(gradedLight({ template: 'motion', params: {} }, shot('SH003'))).toBeNull();
    const line = (key: string) => lookPrompt([{ id: key, shotKey: key, startMs: 0, endMs: 4000, brief: 'the brief', light: light(key) }]).split('\n')[1];
    expect(line('SH005')).toBe('- SH005 (shot SH005): the brief | time of day: dusk (a colour grade over the scene)');
    expect(line('SH001')).toBe('- SH001 (shot SH001): the brief');
    const p = lookSystemPrompt(sayWhat, true);
    expect(p).toContain('- TIME OF DAY: a scene whose line names a time of day (night, dusk, candlelight, dawn) is shown under a colour grade the renderer lays over the whole scene');
    expect(p).toContain('never ask for a painted moon, lanterns, a low sun or a repainted sky');
    expect(lookSystemPrompt(history, true)).not.toContain('TIME OF DAY');
  });
});

describe('a thought bubble needs a thinker', () => {
  const bubble = { id: 's1', kind: 'bubble' as const, x: 0.66, y: 0.3, w: 0.2, h: 0.24, fill: '#ffffff', atMs: 1000, rotationKeys: [], zIndex: 5 };

  it('in a scene with nobody it is not drawn, and what it held stays (the live run hung one in the empty chapel)', () => {
    // The live run's direction: a "?" in a thought bubble over the shoes, nobody in the chapel.
    const direction: ChoreographyOutput = {
      ...SAY_WHAT_BENCH_DIRECTION,
      scenes: SAY_WHAT_BENCH_DIRECTION.scenes.map((s) => (s.shotKey === 'SH003' ? { ...s, shapes: [{ id: 'think', kind: 'bubble' as const, x: 0.66, y: 0.3, w: 0.2, h: 0.24, fill: '#ffffff', at: 'w24', until: null }] } : s)),
    };
    const chapel = planScenes(ctx, [direction]).scenes.find((s) => s.id === 'SH003')!;
    expect(chapel.source).toBe('choreography');
    const p = stage(chapel.params);
    expect(p.shapes).toEqual([]);
    expect(p.pops.map((x) => x.text)).toEqual(['?']);
    expect(p.props).toHaveLength(1);
    expect(chapel.notes).toContain('shape "s1" dropped: a thought bubble with nobody on stage to think it (what it held stays)');
  });

  it('with people on stage its tail trails to just over the head of the one nearest to it', () => {
    const notes: string[] = [];
    const actor = (id: string, x: number) => ({ id, poses: [{ atMs: 0, sprite: 'cast/characters/x/base.png' }], x, y: 0.95, height: 0.58, enter: { atMs: 0, from: 'left' as const }, hops: [], talk: [], zIndex: 10 });
    const [b] = thoughtBubbles([bubble], [actor('a1', 0.3), actor('a2', 0.72)], notes);
    expect(b!.tail).toEqual({ x: 0.72, y: 0.358 });
    expect(notes).toEqual([]);
    // Any other shape is left alone.
    const plank = { ...bubble, id: 's2', kind: 'line' as const };
    expect(thoughtBubbles([plank], [], notes)).toEqual([plank]);
  });

  it("the fixture's one bubble is the physician's thought: it holds his diagnosis and trails to his head, whole in every camera key", () => {
    const study = stage(scene('SH004').params);
    const physician = study.actors[0]!;
    expect(study.shapes).toHaveLength(1);
    const think = study.shapes[0]!;
    expect(think.kind).toBe('bubble');
    expect(think.tail).toEqual({ x: physician.x, y: Math.round((physician.y - physician.height * 1.02) * 1000) / 1000 });
    const held = study.pops.find((x) => x.text === 'HOT BLOOD?')!;
    expect(Math.abs(held.x - think.x)).toBeLessThan(think.w / 2);
    expect(Math.abs(held.y - think.y)).toBeLessThan(think.h / 2);
    for (const key of ['SH001', 'SH002', 'SH003', 'SH005']) expect(stage(scene(key).params).shapes).toEqual([]);
    // As a render builds it: at every camera key the bubble's top and sides and the physician's feet are in the window.
    const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((x) => (x ? spritesOf(stage(x)) : []))));
    const built = buildScenes({ planned: planned.scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: sayWhat.pacing.maxStaticHoldMs, motion: 'cartoon' });
    const final = stage(built.final.find((s) => s.id === 'SH004')!.params);
    expect(final.camera.keys.some((k) => k.zoom > 1)).toBe(true);
    for (const k of final.camera.keys) {
      const half = 0.5 / k.zoom;
      expect(0.5 + k.y - half).toBeLessThanOrEqual(think.y - think.h / 2);
      expect(0.5 + k.y + half).toBeGreaterThanOrEqual(0.95 + 0.015);
      expect(0.5 + k.x + half).toBeGreaterThanOrEqual(think.x + think.w / 2);
    }
  });

  it('the choreographer is told so', () => {
    const p = choreographySystemPrompt(sayWhat);
    expect(p).toContain('a thought bubble holding the thing, over the head of the person who thinks it (code draws its tail to them; never a bubble in a scene with nobody: there a pop alone)');
    expect(choreographySystemPrompt(history)).not.toContain('code draws its tail');
  });
});

describe('the honesty label stays, and reads', () => {
  it('the look judge is told the corner label is required and never an issue', () => {
    const p = lookSystemPrompt(sayWhat, true);
    expect(p).toContain("- THE CORNER LABEL: the small tag in the top-left corner (\"Illustration\", or the label of an invented character or a reconstruction) is this channel's honesty label. It is REQUIRED: never ask to remove, move, shrink or restyle it, never call it a watermark, and never mark a scene down for it.");
    // History & Economics is told about its corner label where it always was (its golden prompts).
    expect(lookSystemPrompt(history, true)).not.toContain('THE CORNER LABEL');
  });

  it("Say What?'s label is drawn as a tag (larger, on a dark backdrop); History & Economics' stays plain", () => {
    const study = stage(scene('SH004').params);
    expect([study.label, study.labelStyle]).toEqual(['Illustration', 'tag']);
    expect(stage(simpleStaging(shot('SH004'), ctx).params)).toMatchObject({ label: 'Illustration', labelStyle: 'tag' });
    const he = stage(simpleStaging(shot('SH004'), { subjects: f.subjects, words: f.words, cast: empty, plan: null, guide: history }).params);
    expect(he.label).toBe('Illustration');
    expect(he.labelStyle).toBeUndefined();
    // A scene without a label has no style either.
    expect(stage(scene('SH001').params).labelStyle).toBeUndefined();
  });
});
