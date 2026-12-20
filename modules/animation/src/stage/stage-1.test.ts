import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, type StageActor } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { borrowedPose, checkNewCast, choreographed, otherMemberOf, stageFromChoreography } from './plan.ts';
import { HEAD_BAND, POSE_SCALE, basePathOf, figureSizeOf, headShareOfAlpha, measurePoseScales, poseScaleOf, withPoseScales } from './pose-scale.ts';
import { EMPTY_HANDED_BASE, ONE_DRAWING_RULE, STAGING_PROMPT_VERSION, choreographySystemPrompt } from './prompts.ts';
import type { SceneOutput } from './schemas.ts';
import { spritePath, type CastIndex } from './types.ts';

/**
 * Story 1's fourth render (STAGE-1): its drawings were right, its staging was not. The same crew member stood twice,
 * side by side, in 52 of its 107 scenes; a seated judge, a kneeling robber and a crouching mechanic were drawn at the
 * standing height (heads up to twice the size); 25 scenes opened on an empty set; the night grade darkened the people.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const fx = SAY_WHAT_FIXTURE;
const shot = fx.shots.find(choreographed)!;
const inShot = fx.words.filter((w) => (w.startMs + w.endMs) / 2 >= shot.startMs && (w.startMs + w.endMs) / 2 < shot.endMs);
const w = (i: number) => inShot[Math.min(i, inShot.length - 1)]!.id;

const library: CastIndex = {
  characters: [
    { key: 'dancer-1', name: 'A dancer', description: 'a townsman dancing', basis: 'GENERIC', nameLabel: false, poses: ['kneel'] },
    { key: 'dancer-2', name: 'A dancer', description: 'a townswoman dancing', basis: 'GENERIC', nameLabel: false, poses: [] },
    { key: 'musician', name: 'The musician', description: 'a fiddler', basis: 'GENERIC', nameLabel: false, poses: [] },
  ],
  props: [],
  sets: [{ key: 'square', name: 'Square', description: 'a town square' }],
};

const actor = (id: string, character: string, o: Partial<SceneOutput['actors'][number]> = {}): SceneOutput['actors'][number] => ({
  id,
  character,
  subjectKey: null,
  x: 0.3,
  height: 0.6,
  flip: false,
  enter: { at: w(0), from: 'left' },
  exit: null,
  poses: [],
  talk: [],
  hops: [],
  sizeGag: false,
  ...o,
});

const scene = (actors: SceneOutput['actors']): SceneOutput => ({ shotKey: shot.key, set: 'square', colour: null, actors, props: [], pops: [], shapes: [], camera: [] });

function stage(actors: SceneOutput['actors'], guide = sayWhat) {
  const ctx = { subjects: fx.subjects, words: fx.words, cast: library, guide };
  const r = stageFromChoreography(scene(actors), shot, ctx, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []));
  if (!r.ok) throw new Error(r.reasons.join('; '));
  return r;
}

const drawingsOf = (actors: readonly StageActor[]) => actors.map((a) => a.poses[0]!.sprite);

describe('never the same drawing twice in a scene', () => {
  it('a crew member asked for twice is played the second time by the other member of the crew', () => {
    const r = stage([actor('a', 'dancer-1', { x: 0.3 }), actor('b', 'dancer-1', { x: 0.6 })]);
    expect(drawingsOf(r.params.actors).sort()).toEqual([spritePath.base('dancer-1'), spritePath.base('dancer-2')]);
    expect(r.notes.some((n) => /"dancer-1" is already on stage: played by "dancer-2"/.test(n))).toBe(true);
  });

  it('a third copy, with no member left, is left out; so is a second copy of one with no other member', () => {
    const three = stage([actor('a', 'dancer-1', { x: 0.2 }), actor('b', 'dancer-1', { x: 0.5 }), actor('c', 'dancer-1', { x: 0.8 })]);
    expect(drawingsOf(three.params.actors).sort()).toEqual([spritePath.base('dancer-1'), spritePath.base('dancer-2')]);
    const two = stage([actor('a', 'musician', { x: 0.3 }), actor('b', 'musician', { x: 0.6 })]);
    expect(drawingsOf(two.params.actors)).toEqual([spritePath.base('musician')]);
    expect(two.notes.some((n) => /"musician" is already on stage and has no other member .* left out/.test(n))).toBe(true);
  });

  it('no two actors of any staged scene show one drawing', () => {
    const r = stage([actor('a', 'dancer-2'), actor('b', 'dancer-1', { x: 0.5 }), actor('c', 'dancer-2', { x: 0.7 }), actor('d', 'musician', { x: 0.8 })]);
    const drawings = drawingsOf(r.params.actors);
    expect(new Set(drawings).size).toBe(drawings.length);
  });

  it("the other member is found by the crew's number or the group it was requested in, never itself or an unknown key", () => {
    const known = (k: string) => ['crew-1', 'crew-2', 'crew-3', 'thief', 'lookout'].includes(k);
    expect(otherMemberOf('crew-1', known, new Map())).toEqual(['crew-2', 'crew-3']);
    expect(otherMemberOf('thief', known, new Map([['robbers', ['thief', 'lookout']]]))).toEqual(['lookout']);
    expect(otherMemberOf('thief', known, new Map())).toEqual([]);
    expect(otherMemberOf('crew-4', (k) => k === 'crew-4', new Map())).toEqual([]);
  });

  it("a pose this render asked for the first member is asked for the one that plays the second", () => {
    const asked = { kind: 'pose' as const, key: 'crew-1/kneel', character: 'crew-1', pose: 'kneel', description: 'kneeling over a box' };
    expect(borrowedPose(asked, 'crew-2')).toEqual({ ...asked, key: 'crew-2/kneel', character: 'crew-2' });
    expect(borrowedPose(undefined, 'crew-2')).toBeUndefined();
  });

  it('the staging prompt tells the choreographer the rule', () => {
    expect(choreographySystemPrompt(sayWhat)).toContain(ONE_DRAWING_RULE);
    expect(ONE_DRAWING_RULE).toMatch(/NEVER THE SAME DRAWING TWICE IN A SCENE/);
    // GROUP-1 (KI-834): a second of a group is staged as the same character twice, never asked for in newCast.
    expect(ONE_DRAWING_RULE).toMatch(/stage that character twice/);
    expect(ONE_DRAWING_RULE).toMatch(/Never ask newCast.characters for a person of the story/);
  });

  it('where people are drawn alone, the choreographer is told a base drawing holds nothing, so a held thing is asked for as a pose (KI-701)', () => {
    expect(choreographySystemPrompt(sayWhat)).toContain(`The pose "neutral" is every character's base drawing${EMPTY_HANDED_BASE}; core poses:`);
    expect(EMPTY_HANDED_BASE).toBe(', standing empty-handed (a person who holds, carries or uses something in a shot needs a pose drawn with it)');
    expect(choreographySystemPrompt(historyEconomicsGuide('2026-12-01T00:00:00.000Z'))).not.toContain('empty-handed');
    expect(STAGING_PROMPT_VERSION).toBe('staging-13');
  });

  it('the choreographer is told a person sits in one seated pose through their time in a place, or stands there (SYS-1g)', () => {
    expect(choreographySystemPrompt(sayWhat)).toMatch(/a person sits in ONE seated pose for their whole time in a place, or stands there throughout/);
  });
});

describe('never an empty set at the cut', () => {
  it('on a channel with people in every shot, the first person on comes on at the scene start', () => {
    const r = stage([actor('a', 'dancer-1', { enter: { at: w(3), from: 'left' } }), actor('b', 'musician', { x: 0.7, enter: { at: w(5), from: 'right' } })]);
    const enters = r.params.actors.map((a) => a.enter.atMs);
    expect(Math.min(...enters)).toBe(0);
    expect(enters.filter((t) => t > 0)).toHaveLength(1);
    expect(r.notes.some((n) => /comes on at the scene's start/.test(n))).toBe(true);
  });

  it('a channel without the people rule keeps a late entrance', () => {
    const r = stage([actor('a', 'dancer-1', { enter: { at: w(3), from: 'left' } })], historyEconomicsGuide('2026-12-01T00:00:00.000Z'));
    expect(r.params.actors[0]!.enter.atMs).toBeGreaterThan(0);
  });
});

/** A figure on a transparent picture: a round head of `head` × height on a body, drawn `w` × `h`. */
async function figure(w: number, h: number, head: number, body = 0.5): Promise<Uint8Array> {
  const r = Math.round((head * h) / 2);
  const bw = Math.round(body * w);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><circle cx="${w / 2}" cy="${r}" r="${r}" fill="#000"/><rect x="${(w - bw) / 2}" y="${2 * r}" width="${bw}" height="${h - 2 * r}" fill="#000"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

describe('one head size per person, whatever the pose', () => {
  it('the head is the widest solid run across the top of the figure, against its height', () => {
    const width = 10;
    const height = 20;
    const alpha = new Uint8Array(width * height);
    // Two empty rows (a faint fringe is not the figure), then a head 4 wide and a hand 1 wide apart from it.
    for (let y = 2; y < height; y++) for (let x = 3; x < 7; x++) alpha[y * width + x] = 255;
    alpha[3 * width + 9] = 255;
    expect(headShareOfAlpha(alpha, width, height)).toBeCloseTo(4 / 18, 5);
    expect(headShareOfAlpha(new Uint8Array(width * height), width, height)).toBeNull();
    expect(HEAD_BAND).toBeGreaterThan(0);
  });

  it('a pose drawn larger than the base is shrunk by the milder of its head and its area', () => {
    const base = { head: 0.2, area: 0.1 };
    expect(poseScaleOf(base, { head: 0.25, area: 0.1 / 0.64 })).toBe(0.8);
    expect(poseScaleOf(base, { head: 0.4, area: 0.1 / 0.64 })).toBe(0.8);
    expect(poseScaleOf(base, { head: 0.25, area: 0.1 / 0.36 })).toBe(0.8);
  });

  it('kept at the height where the two disagree, the change is noise, or a picture could not be read; clamped', () => {
    const base = { head: 0.2, area: 0.1 };
    expect(poseScaleOf(base, { head: 0.25, area: 0.05 })).toBe(1);
    expect(poseScaleOf(base, { head: 0.205, area: 0.102 })).toBe(1);
    expect(poseScaleOf(null, base)).toBe(1);
    expect(poseScaleOf(base, null)).toBe(1);
    expect(poseScaleOf(base, { head: 1, area: 10 })).toBe(POSE_SCALE.min);
    expect(poseScaleOf(base, { head: 0.01, area: 0.001 })).toBe(POSE_SCALE.max);
  });

  it("measures a character's poses against its base drawing, which is read even where no scene shows it", async () => {
    const files = new Map<string, Uint8Array>([
      ['cast/characters/judge/base.png', await figure(100, 200, 0.2)],
      ['cast/characters/judge/seated.png', await figure(100, 200, 0.25, 0.625)],
      ['cast/characters/judge/point.png', await figure(100, 200, 0.2)],
      ['cast/props/gavel.png', await figure(40, 40, 0.5)],
    ]);
    const read: string[] = [];
    const scales = await measurePoseScales(['cast/characters/judge/seated.png', 'cast/characters/judge/point.png', 'cast/props/gavel.png', 'cast/characters/ghost/base.png'], async (p) => {
      read.push(p);
      return files.get(p) ?? null;
    });
    expect(read).toContain('cast/characters/judge/base.png');
    expect(read).not.toContain('cast/props/gavel.png');
    expect([...scales.keys()]).toEqual(['cast/characters/judge/seated.png']);
    // Its head's width and its head's disc both say 0.8, its larger body a milder share: drawn at the middle of the
    // three (KI-726).
    expect(scales.get('cast/characters/judge/seated.png')).toBe(0.8);
    expect(await figureSizeOf(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(basePathOf('cast/characters/judge/seated.png')).toBe('cast/characters/judge/base.png');
    expect(basePathOf('cast/props/gavel.png')).toBeNull();
  });

  it('draws each scaled pose at its share of the height, keeps a grown pose under the top of the frame, and changes nothing else', () => {
    const params = RenderStageParams.parse({
      set: { background: 'cast/sets/court.png', colour: '#ffffff' },
      actors: [
        { id: 'a1', poses: [{ atMs: 0, sprite: 'cast/characters/judge/base.png' }, { atMs: 900, sprite: 'cast/characters/judge/seated.png' }], x: 0.4, y: 0.9, height: 0.6, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10 },
        { id: 'a2', poses: [{ atMs: 0, sprite: 'cast/characters/giant/reach.png' }], x: 0.7, y: 0.9, height: 0.8, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 11 },
        { id: 'a3', poses: [{ atMs: 0, sprite: 'cast/characters/clerk/base.png' }], x: 0.2, y: 0.9, height: 0.6, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 12 },
      ],
      props: [],
      pops: [],
      shapes: [],
      camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] },
      effects: [],
    });
    const scales = new Map([['cast/characters/judge/seated.png', 0.8], ['cast/characters/giant/reach.png', 1.3]]);
    const out = withPoseScales(params, (p) => scales.get(p));
    expect(out.actors[0]!.poses.map((p) => p.scale)).toEqual([undefined, 0.8]);
    // 0.8 high, standing at 0.9: room for 0.88 / 0.8 = 1.1 of its height.
    expect(out.actors[1]!.poses[0]!.scale).toBe(1.1);
    expect(out.actors[2]).toBe(params.actors[2]);
    expect(RenderStageParams.safeParse(out).success).toBe(true);
    expect(withPoseScales(params, () => undefined)).toBe(params);
  });
});
