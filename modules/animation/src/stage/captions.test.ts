import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { CAPTIONS_CLEAR, captionHits, captionsClearX, captionsReason, captionsRule, clearCaptionBand } from './captions.ts';
import { choreographySystemPrompt } from './prompts.ts';
import { choreographed } from './plan.ts';
import { captionsBandOf } from './spec.ts';
import { stagingProblems } from './staging.ts';

/**
 * KI-739: story 1's fourth render left the fake bombs, the burner phones, the calendar, the cash sacks and the zip ties
 * under the burned captions in 22 of its 107 scenes. Nothing the story needs seen is left under them: the
 * choreographer is told where they are, code moves a prop clear where there is room, and the rest is the staging rule.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-01-01T00:00:00.000Z');
const BAND = captionsBandOf(sayWhat)!;
/** Say What?'s narrator corner (narratorZone's reserved box for his height at 16:9). */
const CORNER = { x0: 0, x1: 0.242, y0: 0.45, y1: 1 };

const BOX = 'cast/props/decoy-box.png';
const aspects = new Map<string, number>([
  [BOX, 1],
  ['cast/characters/guard/base.png', 0.45],
  ['cast/characters/guard/arms-wide.png', 1.4],
  ['cast/characters/clerk/seated.png', 0.8],
]);
const aspect = (p: string) => aspects.get(p) ?? null;

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: 'cast/characters/guard/base.png' }], x, y: 0.95, height: 0.55, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
/** A box resting on the floor line `floor` (its centre half its height above it). */
const box = (id: string, x: number, floor = 0.85, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: BOX, height: 0.1, keys: [{ atMs: 0, x, y: floor - 0.05, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
const scene = (actors: StageActor[], props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const MS = 4000;
const floor = { floorY: 0.85, surfaces: [] };

describe("the captions' band (KI-739)", () => {
  it("is the channel's caption block where its look burns captions, none where it burns none", () => {
    expect(BAND.x0).toBeCloseTo(0.25, 2);
    expect(BAND.x1).toBeCloseTo(0.75, 2);
    expect(BAND.y0).toBeCloseTo(0.7135, 3);
    expect(BAND.y1).toBeCloseTo(0.9253, 3);
    expect(captionsBandOf(history)).toBeNull();
    // Right of the band and a little more: a box at its very edge is half under it once the camera punches in.
    expect(captionsClearX(BAND)).toBe(0.8);
  });
});

describe('what is under the captions', () => {
  it('a prop resting on the floor in the bottom middle is; at the side, riding a shape or a piece of the set it is not', () => {
    expect(captionHits(scene([actor('a1', 0.4)], [box('p1', 0.55)]), MS, BAND, { aspect })).toEqual([{ kind: 'prop', id: 'p1', share: 1 }]);
    expect(captionHits(scene([actor('a1', 0.4)], [box('p1', 0.9)]), MS, BAND, { aspect })).toEqual([]);
    expect(captionHits(scene([], [box('p1', 0.55, 0.85, { piece: true })]), MS, BAND, { aspect })).toEqual([]);
    // A large object (a vehicle) is not checked: it is the place's, behind the people.
    expect(captionHits(scene([], [box('p1', 0.55)]), MS, BAND, { aspect, large: new Set([BOX]) })).toEqual([]);
  });

  it('as the camera shows it: under them for less than a quarter of its time on screen is clear', () => {
    // Under the captions until a punch-in looking left takes it to the right of the picture, clear of them.
    const aside = (atMs: number) => scene([], [box('p1', 0.55)], { camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs, zoom: 1.5, x: -0.16, y: 0, ease: 'snap' }] } });
    expect(captionHits(aside(800), MS, BAND, { aspect })).toEqual([]);
    // Under them until the camera has eased aside, a little before the key: about half its time.
    const [hit] = captionHits(aside(2000), MS, BAND, { aspect });
    expect(hit).toMatchObject({ kind: 'prop', id: 'p1' });
    expect(hit!.share).toBeGreaterThanOrEqual(0.4);
    expect(hit!.share).toBeLessThanOrEqual(0.5);
  });

  it("a standing person's face and hands are above them; a seated person's hands in the middle are under them", () => {
    expect(captionHits(scene([actor('a1', 0.5)], []), MS, BAND, { aspect })).toEqual([]);
    const seated = actor('a1', 0.5, { poses: [{ atMs: 0, sprite: 'cast/characters/clerk/seated.png', scale: 0.6 }] });
    expect(captionHits(scene([seated], []), MS, BAND, { aspect })).toEqual([{ kind: 'hands', id: 'a1', share: 1 }]);
    // At the side, clear of them.
    expect(captionHits(scene([{ ...seated, x: 0.88 }], []), MS, BAND, { aspect })).toEqual([]);
  });
});

describe('a prop moved out from under the captions', () => {
  it('rests at the nearest spot along its floor clear of them, never in the narrator\'s corner', () => {
    const p = scene([actor('a1', 0.4)], [box('p1', 0.35)]);
    // Without a corner the nearest clear spot is left of the band.
    const free = clearCaptionBand(p, MS, BAND, { aspect, surfaces: floor });
    expect(free.moved).toBe(1);
    expect(free.params.props[0]!.keys[0]!.x).toBeLessThan(BAND.x0);
    // With the narrator's corner on the left, the right of the band.
    const r = clearCaptionBand(p, MS, BAND, { aspect, surfaces: floor, avoid: CORNER });
    const k = r.params.props[0]!.keys[0]!;
    expect(k.x).toBeGreaterThan(BAND.x1);
    expect(k.x).toBeLessThan(0.8);
    // Still on its floor line, at the height it had.
    expect(k.y).toBe(p.props[0]!.keys[0]!.y);
    expect(r.left).toEqual([]);
    expect(r.notes).toEqual([`prop p1 moved out from under the captions along the floor, x 0.35 to ${k.x} (it was under them for 100% of its time, KI-739)`]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('is never set behind a person: with the right side taken it rests on a table top of the set', () => {
    const wide = actor('a2', 0.85, { poses: [{ atMs: 0, sprite: 'cast/characters/guard/arms-wide.png' }] });
    const p = scene([wide], [box('p1', 0.6)]);
    expect(clearCaptionBand(p, MS, BAND, { aspect, surfaces: floor, avoid: CORNER })).toMatchObject({ moved: 0, left: [{ kind: 'prop', id: 'p1' }] });
    const desk = { floorY: 0.85, surfaces: [{ label: 'the desk', y: 0.62, x0: 0.3, x1: 0.62 }] };
    const r = clearCaptionBand(p, MS, BAND, { aspect, surfaces: desk, avoid: CORNER });
    expect(r.moved).toBe(1);
    const k = r.params.props[0]!.keys[0]!;
    // On the desk top (its bottom on it) and at its right end, the nearest to where it stood.
    expect(k).toMatchObject({ x: 0.588, y: 0.57 });
    expect(r.notes[0]).toMatch(/^prop p1 moved out from under the captions onto the desk, x 0\.6 to 0\.588 /);
    expect(r.left).toEqual([]);
  });

  it('keeps clear of the other props', () => {
    const p = scene([actor('a1', 0.4)], [box('p1', 0.6), box('p2', 0.82)]);
    const r = clearCaptionBand(p, MS, BAND, { aspect, surfaces: floor, avoid: CORNER });
    const [a, b] = r.params.props.map((x) => x.keys[0]!.x);
    expect(b).toBe(0.82);
    const hw = (0.1 * 1) / (16 / 9) / 2;
    expect(Math.abs(a! - b!)).toBeGreaterThanOrEqual(2 * hw * (1 - CAPTIONS_CLEAR.onProps) - 1e-9);
    expect(r.left).toEqual([]);
  });

  it('a short slide along its line or a drop from above is moved whole; a toss, a long slide, a thought bubble\'s and a person are left to the staging rule', () => {
    const slide = box('p1', 0.5, 0.85, { placement: 'moves', keys: [{ atMs: 0, x: 0.5, y: 0.8, rotation: 0 }, { atMs: 1000, x: 0.56, y: 0.8, rotation: 0 }] });
    const r = clearCaptionBand(scene([actor('a1', 0.4)], [slide]), MS, BAND, { aspect, surfaces: floor, avoid: CORNER });
    expect(r.moved).toBe(1);
    const [k0, k1] = r.params.props[0]!.keys;
    expect(k1!.x - k0!.x).toBeCloseTo(0.06, 6);
    expect(k0!.x).toBeGreaterThan(BAND.x1);
    expect(r.left).toEqual([]);
    // A drop from above the picture onto the floor: moved whole along the floor, still falling from above.
    const drop = box('p1', 0.5, 0.85, { placement: 'moves', keys: [{ atMs: 0, x: 0.5, y: -0.2, rotation: 0 }, { atMs: 1000, x: 0.52, y: 0.8, rotation: 90 }] });
    const dropped = clearCaptionBand(scene([actor('a1', 0.4)], [drop]), MS, BAND, { aspect, surfaces: floor, avoid: CORNER });
    expect(dropped.moved).toBe(1);
    const [d0, d1] = dropped.params.props[0]!.keys;
    expect(d0!.y).toBe(-0.2);
    expect(d1!.y).toBe(drop.keys[1]!.y);
    expect(d1!.x - d0!.x).toBeCloseTo(0.02, 6);
    expect(d1!.x).toBeGreaterThan(BAND.x1);
    expect(dropped.left).toEqual([]);
    // A toss from a hand inside the picture keeps its path.
    const toss = box('p1', 0.5, 0.85, { placement: 'moves', keys: [{ atMs: 0, x: 0.45, y: 0.55, rotation: 0 }, { atMs: 1000, x: 0.52, y: 0.8, rotation: 0 }] });
    expect(clearCaptionBand(scene([actor('a1', 0.4)], [toss]), MS, BAND, { aspect, surfaces: floor, avoid: CORNER }).moved).toBe(0);
    const long = box('p1', 0.3, 0.85, { placement: 'moves', keys: [{ atMs: 0, x: 0.3, y: 0.8, rotation: 0 }, { atMs: 1000, x: 0.6, y: 0.8, rotation: 0 }] });
    expect(clearCaptionBand(scene([], [long]), MS, BAND, { aspect, surfaces: floor, avoid: CORNER }).moved).toBe(0);
    const bubble = { id: 'b1', kind: 'bubble' as const, x: 0.55, y: 0.8, w: 0.3, h: 0.2, atMs: 0, rotationKeys: [], zIndex: 8 };
    const dreamt = scene([actor('a1', 0.4)], [box('p1', 0.55)], { shapes: [bubble] });
    expect(clearCaptionBand(dreamt, MS, BAND, { aspect, surfaces: floor, avoid: CORNER }).moved).toBe(0);
    const seated = scene([actor('a1', 0.5, { poses: [{ atMs: 0, sprite: 'cast/characters/clerk/seated.png', scale: 0.6 }] })], []);
    const left = clearCaptionBand(seated, MS, BAND, { aspect, surfaces: floor, avoid: CORNER });
    expect(left).toMatchObject({ moved: 0, left: [{ kind: 'hands', id: 'a1' }] });
    expect(left.params).toBe(seated);
  });

  it('a scene with nothing under them is left exactly as it is', () => {
    const p = scene([actor('a1', 0.4)], [box('p1', 0.9)]);
    expect(clearCaptionBand(p, MS, BAND, { aspect, surfaces: floor, avoid: CORNER })).toEqual({ params: p, moved: 0, notes: [], left: [] });
  });
});

describe('the staging rule and the choreographer', () => {
  const p = scene([actor('a1', 0.5, { label: 'the guard' }), actor('a2', 0.85, { poses: [{ atMs: 0, sprite: 'cast/characters/guard/arms-wide.png' }] })], [box('p1', 0.6)]);

  it("names what is under them and says where it goes instead, with nothing the Judge would cut short (one colon, after what)", () => {
    const hits = captionHits(p, MS, BAND, { aspect });
    const reason = captionsReason(hits, p, BAND);
    expect(reason).toBe(
      "prop p1 (decoy box) under the captions for 100% of its time: the captions are burned over the bottom middle of the picture (x 0.25–0.75, y 0.71–0.93), so keep the story's objects, faces and hands out of it (an object rests on a table top or on the floor right of x 0.80 with the people to its left, or is held in a pose; a seated, kneeling or crouching person is staged right of x 0.80 too, so their hands stay above the captions)",
    );
    expect(reason.split(':')).toHaveLength(2);
    const seated = scene([actor('a1', 0.5, { label: 'the clerk', poses: [{ atMs: 0, sprite: 'cast/characters/clerk/seated.png', scale: 0.6 }] })], []);
    expect(captionsReason(captionHits(seated, MS, BAND, { aspect }), seated, BAND)).toMatch(/^the hands of the clerk \(a1\) under the captions for 100% of its time: /);
  });

  it('is checked before the render where the channel burns captions, with the scene as built', () => {
    const shots = [{ ...SAY_WHAT_FIXTURE.shots.find((s) => choreographed(s))!, key: 'SH001' }];
    const scenes = [{ id: 'SH001', shotKey: 'SH001', template: 'stage' as const, startMs: 0, endMs: MS, params: p }];
    const rules = { people: true, pops: false, grounded: false };
    const problems = stagingProblems({ rules, scenes, shots, band: BAND, aspect });
    expect(problems).toEqual([{ sceneId: 'SH001', shotKey: 'SH001', check: 'captions', reason: captionsReason(captionHits(p, MS, BAND, { aspect }), p, BAND) }]);
    expect(stagingProblems({ rules, scenes, shots, aspect })).toEqual([]);
  });

  it("is in the choreographer's rules where the channel's look burns captions, and nowhere else", () => {
    const rule = captionsRule(BAND);
    expect(rule).toMatch(/^- THE CAPTIONS ARE BURNED OVER THE BOTTOM MIDDLE OF THE PICTURE \(x 0\.25–0\.75, y 0\.71–0\.93\): /);
    expect(rule).toContain('on the floor right of x 0.80 with the people to its left');
    expect(choreographySystemPrompt(sayWhat)).toContain(`\n${rule}\n`);
    expect(choreographySystemPrompt(history)).not.toContain('THE CAPTIONS ARE BURNED');
    // A Say What? guide whose look burns none: no line.
    const plain = { ...sayWhat, profile: { ...sayWhat.profile, visual: { ...sayWhat.profile.visual, burnInCaptions: false } } };
    expect(captionsBandOf(plain)).toBeNull();
    expect(choreographySystemPrompt(plain)).not.toContain('THE CAPTIONS ARE BURNED');
  });
});
