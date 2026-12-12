import { RenderStageParams, type StageActor, type StagePose } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import type { PlannedScene } from './plan.ts';
import { OFF_MODEL, POSE_SCALE, figureSizeOf, headDiscOfAlpha, headForBodyOf, headShareOfAlpha, measurePoses, offModel, poseScaleOf, poseScales, referenceOf, withoutOffModel, type FigureSize } from './pose-scale.ts';

/**
 * KI-726 and KI-796: one head size per person through every change of pose, and no drawing off its person's model.
 * Story 1 rebuilt showed a head swell by a fifth as its person turned to a door, read a paper or took a cap off (the
 * head's width counts ears and headphones, and a larger head on the same body adds little area, so the two old measures
 * disagreed and the pose kept its size), a review official stamping with a head 1.4 times the size on a smaller body
 * (and another man's hair), and a judge whose base drawing has a small head on a tall body while most of his poses
 * have the cartoon's big round head.
 */

type Part = { disc: [cx: number, cy: number, r: number] } | { bar: [x0: number, y0: number, x1: number, y1: number] };

/** An alpha channel (a byte per pixel, rows top to bottom) with a figure made of discs and bars. */
function alphaOf(width: number, height: number, parts: readonly Part[]): Uint8Array {
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = parts.some((p) => ('disc' in p ? (x + 0.5 - p.disc[0]) ** 2 + (y + 0.5 - p.disc[1]) ** 2 <= p.disc[2] ** 2 : x >= p.bar[0] && x < p.bar[2] && y >= p.bar[1] && y < p.bar[3]));
      if (inside) alpha[y * width + x] = 255;
    }
  }
  return alpha;
}

/** A cartoon figure 120 × 240: a round head 80 across on a neck 20 wide and a body 80 wide. */
const HEAD: Part = { disc: [60, 40, 40] };
const NECK: Part = { bar: [50, 78, 70, 100] };
const BODY: Part = { bar: [20, 100, 100, 240] };

describe("the head's own size: the largest disc inside it (KI-726)", () => {
  it('is the widest part of the figure, top down, before it narrows to a neck', () => {
    const disc = headDiscOfAlpha(alphaOf(120, 240, [HEAD, NECK, BODY]), 120, 240)!;
    expect(disc * 240).toBeGreaterThan(39);
    expect(disc * 240).toBeLessThan(41.5);
  });

  it('ears, a hat’s brim or headphones widen the head’s run across the picture, not its disc', () => {
    const plain = alphaOf(120, 240, [HEAD, NECK, BODY]);
    const ears = alphaOf(120, 240, [HEAD, NECK, BODY, { bar: [10, 34, 22, 46] }, { bar: [98, 34, 110, 46] }]);
    expect(headShareOfAlpha(plain, 120, 240)).toBeCloseTo(80 / 240, 2);
    expect(headShareOfAlpha(ears, 120, 240)).toBeCloseTo(100 / 240, 2);
    expect(headDiscOfAlpha(ears, 120, 240)).toBeCloseTo(headDiscOfAlpha(plain, 120, 240)!, 3);
  });

  it('a small part raised above the head (a hand, a gavel) is passed over', () => {
    // A gavel's head 16 across held up beside a head 80 across, whose top is 30 rows lower.
    const raised = alphaOf(140, 270, [{ disc: [125, 10, 8] }, { bar: [118, 18, 122, 70] }, { disc: [60, 70, 40] }, { bar: [50, 108, 70, 130] }, { bar: [20, 130, 100, 270] }]);
    const disc = headDiscOfAlpha(raised, 140, 270)!;
    const rows = 270 - 2;
    expect(disc * rows).toBeGreaterThan(39);
    expect(disc * rows).toBeLessThan(41.5);
  });

  it('null where no head is told apart: nothing in the picture, a figure that only widens, or a wide part lower than a head sits', () => {
    expect(headDiscOfAlpha(new Uint8Array(120 * 240), 120, 240)).toBeNull();
    expect(headDiscOfAlpha(new Uint8Array(0), 0, 0)).toBeNull();
    // A cone: wider row by row to the floor.
    const cone = new Uint8Array(120 * 240);
    for (let y = 0; y < 240; y++) for (let x = 0; x < 120; x++) if (Math.abs(x + 0.5 - 60) <= (y + 1) / 4) cone[y * 120 + x] = 255;
    expect(headDiscOfAlpha(cone, 120, 240)).toBeNull();
    // A thin pole on a wide block: the block is the body, and no head stands on it.
    expect(headDiscOfAlpha(alphaOf(120, 240, [{ bar: [57, 0, 63, 130] }, { bar: [10, 130, 110, 240] }]), 120, 240)).toBeNull();
  });

  it('is measured on a picture sampled down, as a share of its height: the same for a picture four times the size', () => {
    const small = headDiscOfAlpha(alphaOf(120, 240, [HEAD, NECK, BODY]), 120, 240)!;
    const large = headDiscOfAlpha(alphaOf(480, 960, [{ disc: [240, 160, 160] }, { bar: [200, 312, 280, 400] }, { bar: [80, 400, 400, 960] }]), 480, 960)!;
    expect(large).toBeCloseTo(small, 2);
  });
});

describe('a pose is drawn at the middle of what its head’s width, its head’s disc and its area say (KI-726)', () => {
  const base: FigureSize = { head: 0.3, area: 0.2, disc: 0.15 };

  it('one measure misled moves nothing: joined shoulders, a bench drawn in, a hat', () => {
    // The head's run twice as wide (shoulders joined in the band), the disc and the area as the base's.
    expect(poseScaleOf(base, { head: 0.6, area: 0.2, disc: 0.15 })).toBe(1);
    // A bench doubles the area.
    expect(poseScaleOf(base, { head: 0.3, area: 0.4, disc: 0.15 })).toBe(1);
    // A hat's crown holds a larger disc.
    expect(poseScaleOf(base, { head: 0.3, area: 0.2, disc: 0.2 })).toBe(1);
  });

  it('a head drawn larger is shrunk to its size though the body adds little area: the swelling head of story 1', () => {
    // A head a quarter larger by its run and its disc on the same body: by the milder of its run and its area, the old
    // pair of measures, it kept its size.
    const swollen = { head: 0.375, area: 0.21, disc: 0.1875 };
    expect(poseScaleOf(base, swollen)).toBe(0.8);
    expect(poseScaleOf({ head: 0.3, area: 0.2 }, { head: 0.375, area: 0.21 })).toBe(1);
    expect(poseScaleOf({ head: 0.3, area: 0.2 }, { head: 0.375, area: 0.19 })).toBe(1);
    // The run counts the ears in a front view (a quarter wider): the disc and the area say the head is the size it was.
    expect(poseScaleOf(base, { head: 0.375, area: 0.2, disc: 0.15 })).toBe(1);
    // The three disagreeing, the middle one decides.
    expect(poseScaleOf(base, { head: 0.375, area: 0.2, disc: 0.15 / 0.9 })).toBe(0.9);
  });

  it('where either picture’s head is not told apart from its body, the old pair decides; noise and the clamps as before', () => {
    expect(poseScaleOf(base, { head: 0.375, area: 0.2 / 0.81 })).toBe(0.9);
    expect(poseScaleOf({ head: 0.3, area: 0.2 }, { head: 0.375, area: 0.2 / 0.81, disc: 0.5 })).toBe(0.9);
    expect(poseScaleOf(base, { head: 0.31, area: 0.205, disc: 0.155 })).toBe(1);
    expect(poseScaleOf(base, { head: 1.2, area: 3, disc: 0.6 })).toBe(POSE_SCALE.min);
    expect(poseScaleOf(base, { head: 0.1, area: 0.02, disc: 0.05 })).toBe(POSE_SCALE.max);
  });
});

describe('a drawing off its person’s model: a head far too large for its body (KI-796)', () => {
  const base: FigureSize = { head: 0.3, area: 0.2, disc: 0.15, aspect: 0.5 };

  it(`is one whose head is ${OFF_MODEL} times too large for its body or more, by the milder of the head’s two measures`, () => {
    // Story 1's review official stamping: a head half as large again on a body no larger.
    const big = { head: 0.45, area: 0.2, disc: 0.225, aspect: 0.5 };
    expect(headForBodyOf(base, big)).toBeCloseTo(1.5, 9);
    expect(offModel(base, big)).toBe(true);
    // Both measures of the head must say so: a run widened by ears on a head whose disc is the base's is on the model.
    expect(headForBodyOf(base, { ...big, disc: 0.15 })).toBeCloseTo(1, 9);
    expect(offModel(base, { ...big, disc: 0.15 })).toBe(false);
    expect(offModel(base, { head: 0.36, area: 0.2, disc: 0.18, aspect: 0.5 })).toBe(false);
    expect(offModel(base, { head: 0.375, area: 0.2, disc: 0.1875, aspect: 0.5 })).toBe(true);
  });

  it('a pose drawn larger all over is on the model: seated or kneeling, the figure fills its picture', () => {
    // Everything a quarter larger: the head by its run and its disc, the body by its area.
    const seated = { head: 0.375, area: 0.2 * 1.25 * 1.25, disc: 0.1875, aspect: 0.7 };
    expect(headForBodyOf(base, seated)).toBeCloseTo(1, 9);
    expect(poseScaleOf(base, seated)).toBe(0.8);
  });

  it('a desk or a flight of stairs drawn into a pose adds area: it reads the other way, never too large', () => {
    expect(headForBodyOf(base, { head: 0.3, area: 0.4, disc: 0.15, aspect: 0.9 })).toBeCloseTo(Math.SQRT1_2, 9);
    expect(offModel(base, { head: 0.3, area: 0.4, disc: 0.15, aspect: 0.9 })).toBe(false);
  });

  it('not judged where a head is not told apart from its body, or a figure is lying or flying', () => {
    const big = { head: 0.45, area: 0.2, disc: 0.225, aspect: 0.5 };
    const { disc: _disc, ...noDisc } = big;
    const { aspect: _aspect, ...noAspect } = big;
    expect(headForBodyOf(base, noDisc)).toBeNull();
    expect(headForBodyOf(base, noAspect)).toBeNull();
    expect(headForBodyOf({ head: 0.3, area: 0.2, aspect: 0.5 }, big)).toBeNull();
    expect(headForBodyOf(base, { ...big, aspect: 1.5 })).toBeNull();
    expect(headForBodyOf({ ...base, aspect: 1.5 }, big)).toBeNull();
    expect(headForBodyOf(null, big)).toBeNull();
    expect(headForBodyOf(base, null)).toBeNull();
    expect(offModel(base, noDisc)).toBe(false);
  });
});

const JUDGE = (pose: string) => `cast/characters/judge/${pose}.png`;

describe('the person’s reference: the build most of their drawings share (KI-796)', () => {
  // The same body throughout, so a drawing's build is its head's size against the base's.
  const built = (by: number): FigureSize => ({ head: 0.2 * by, area: 0.15, disc: 0.1 * by, aspect: 0.5 });
  const base = built(1);
  const drawn = (...poses: [string, number][]): [string, FigureSize][] => poses.map(([pose, by]) => [JUDGE(pose), built(by)]);

  it('is the base drawing (null) while most of the drawings a film shows are built like it', () => {
    expect(referenceOf(base, drawn(['nod', 1], ['point', 1.05], ['stamp', 1.4]))).toBeNull();
    // Half of them is not most of them.
    expect(referenceOf(base, drawn(['nod', 1], ['point', 1.1], ['stamp', 1.4], ['gavel', 1.5]))).toBeNull();
    // One drawing unlike the base is that drawing's fault, however few the others.
    expect(referenceOf(base, drawn(['stamp', 1.4]))).toBeNull();
    expect(referenceOf(base, [])).toBeNull();
    expect(referenceOf(null, drawn(['stamp', 1.4], ['gavel', 1.5]))).toBeNull();
  });

  it('where most are built unlike the base, one of those, standing: the one in the middle of them by its build', () => {
    // Story 1's judge: a base with a small head on a tall body, and poses with the cartoon's big round head.
    const poses = drawn(['nodding', 1.53], ['gavel-down', 1.42], ['crumpling-card', 1.31], ['stamp-down-on-bench', 0.95]);
    expect(referenceOf(base, poses)).toBe(JUDGE('gavel-down'));
    // Whatever order they come in.
    expect(referenceOf(base, [...poses].reverse())).toBe(JUDGE('gavel-down'));
    // Of an even number, the one nearer the base's build.
    expect(referenceOf(base, drawn(['nodding', 1.53], ['crumpling-card', 1.31]))).toBe(JUDGE('crumpling-card'));
    // Two built alike: the first by name.
    expect(referenceOf(base, drawn(['nodding', 1.4], ['gavel-down', 1.4]))).toBe(JUDGE('gavel-down'));
  });

  it('a seated or low drawing is never the reference; with none standing the base stays', () => {
    const poses = drawn(['seated-at-bench', 1.42], ['gavel-down', 1.31], ['nodding', 1.53], ['seated-straighten', 1.45]);
    const low = (sprite: string) => /seated/.test(sprite);
    // Without the word of who sits, the middle of the four is a seated one.
    expect(referenceOf(base, poses)).toBe(JUDGE('seated-at-bench'));
    expect(referenceOf(base, poses, low)).toBe(JUDGE('gavel-down'));
    expect(referenceOf(base, drawn(['seated-at-bench', 1.42], ['seated-straighten', 1.45]), low)).toBeNull();
  });

  it('a drawing that could not be judged (no head told apart, lying) counts neither way', () => {
    const lying: FigureSize = { head: 0.4, area: 0.15, disc: 0.2, aspect: 1.6 };
    const noHead: FigureSize = { head: 0.4, area: 0.15, aspect: 0.5 };
    expect(referenceOf(base, [...drawn(['gavel-down', 1.42], ['nodding', 1.53], ['nod', 1]), [JUDGE('lying'), lying], [JUDGE('blur'), noHead]])).toBe(JUDGE('gavel-down'));
  });

  it('every drawing of the person is then sized against it, the base drawing as well', () => {
    const heads = new Map<string, FigureSize | null>([[JUDGE('base'), base], ...drawn(['gavel-down', 1.42], ['nodding', 1.53], ['crumpling-card', 1.31]), ['cast/characters/clerk/base.png', base], ['cast/characters/clerk/point.png', built(1.25)]]);
    expect([...poseScales(heads)]).toEqual([
      [JUDGE('gavel-down'), 0.7],
      [JUDGE('nodding'), 0.65],
      [JUDGE('crumpling-card'), 0.76],
      ['cast/characters/clerk/point.png', 0.8],
    ]);
    expect([...poseScales(heads, new Map([[JUDGE('base'), JUDGE('gavel-down')]]))]).toEqual([
      [JUDGE('base'), POSE_SCALE.max],
      [JUDGE('nodding'), 0.93],
      [JUDGE('crumpling-card'), 1.08],
      ['cast/characters/clerk/point.png', 0.8],
    ]);
  });
});

/** A figure on a transparent picture `w` × 200: a round head `head` × the height across, on a body `body` × `w` wide. */
async function figure(head: number, body: number, w = 100): Promise<Uint8Array> {
  const h = 200;
  const r = Math.round((head * h) / 2);
  const bw = Math.round(body * w);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><circle cx="${w / 2}" cy="${r}" r="${r}" fill="#000"/><rect x="${(w - bw) / 2}" y="${2 * r}" width="${bw}" height="${h - 2 * r}" fill="#000"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

describe('what a render measures of its drawings (KI-796)', () => {
  const CLERK = (pose: string) => `cast/characters/clerk/${pose}.png`;
  const reader = (files: Map<string, Uint8Array>) => async (p: string) => files.get(p) ?? null;

  it('a picture’s head is measured three ways', async () => {
    const size = (await figureSizeOf(await figure(0.3, 0.4)))!;
    expect(size.head).toBeCloseTo(0.3, 2);
    expect(size.disc).toBeCloseTo(0.15, 2);
    expect(size.area).toBeCloseTo((Math.PI * 900 + 40 * 140) / 40000, 2);
    expect(size.aspect).toBe(0.5);
  });

  it('a pose with a head far too large for its body is off the model, with how many times too large; a seated one filling its picture and one with a desk are not', async () => {
    const files = new Map([
      [CLERK('base'), await figure(0.3, 0.4)],
      // A head half as large again on a slighter body.
      [CLERK('stamp'), await figure(0.45, 0.3)],
      // Drawn larger all over: head and body a quarter wider.
      [CLERK('seated-at-desk'), await figure(0.38, 0.5)],
      // The base's figure with a desk as wide as the picture drawn in.
      [CLERK('sliding-paper'), await figure(0.3, 0.9)],
    ]);
    const measured = await measurePoses([CLERK('stamp'), CLERK('seated-at-desk'), CLERK('sliding-paper')], reader(files));
    expect([...measured.offModel.keys()]).toEqual([CLERK('stamp')]);
    expect(measured.offModel.get(CLERK('stamp'))).toBeGreaterThan(1.3);
    expect(measured.offModel.get(CLERK('stamp'))).toBeLessThan(1.5);
    expect(measured.references.size).toBe(0);
    // Each is still sized by its head: the stand-in rule decides whether it is shown.
    expect(measured.scales.get(CLERK('stamp'))).toBeCloseTo(0.67, 1);
    expect(measured.scales.get(CLERK('seated-at-desk'))).toBeCloseTo(0.79, 1);
    expect(measured.scales.has(CLERK('sliding-paper'))).toBe(false);
    expect([...measured.sizes.keys()].sort()).toEqual([CLERK('base'), CLERK('seated-at-desk'), CLERK('sliding-paper'), CLERK('stamp')]);
    expect(measured.sizes.get(CLERK('base'))!.disc).toBeCloseTo(0.15, 2);
  });

  it('a person most of whose drawings are built unlike the base is measured against one of those: the base and a pose built like it are then the ones off the model', async () => {
    const files = new Map([
      // A small head on a tall body...
      [JUDGE('base'), await figure(0.2, 0.4)],
      [JUDGE('stamp-down'), await figure(0.2, 0.4)],
      // ...and the cartoon's big round head, four times, one of them seated.
      [JUDGE('crumpling-card'), await figure(0.29, 0.4)],
      [JUDGE('seated-at-bench'), await figure(0.31, 0.4)],
      [JUDGE('gavel-down'), await figure(0.33, 0.4)],
      [JUDGE('nodding'), await figure(0.36, 0.4)],
      // One of those with a bench as wide as the picture drawn in: its area says small, its head does not.
      [JUDGE('sliding-folder'), await figure(0.33, 0.9)],
    ]);
    const paths = ['stamp-down', 'crumpling-card', 'gavel-down', 'seated-at-bench', 'nodding', 'sliding-folder'].map(JUDGE);
    const measured = await measurePoses(paths, reader(files), { low: (sprite) => /seated/.test(sprite) });
    // Four of the six built unlike the base; of the three standing, the middle by build.
    expect([...measured.references]).toEqual([[JUDGE('base'), JUDGE('gavel-down')]]);
    expect([...measured.offModel.keys()].sort()).toEqual([JUDGE('base'), JUDGE('stamp-down')]);
    expect(measured.offModel.get(JUDGE('base'))).toBeLessThan(1 / OFF_MODEL);
    // Sized against the reference: the base grown to its head's size, the others by a little.
    expect(measured.scales.get(JUDGE('base'))).toBe(POSE_SCALE.max);
    expect(measured.scales.has(JUDGE('gavel-down'))).toBe(false);
    expect(measured.scales.get(JUDGE('crumpling-card'))).toBeCloseTo(1.14, 1);
    expect(measured.scales.get(JUDGE('nodding'))).toBeCloseTo(0.92, 1);
    expect(measured.scales.has(JUDGE('sliding-folder'))).toBe(false);
    // The one with the bench reads small by its area alone: its head is the reference's, and it is on the model.
    expect(measured.sizes.get(JUDGE('sliding-folder'))!.area).toBeGreaterThan(1.5 * measured.sizes.get(JUDGE('gavel-down'))!.area);
    // Without the word of who sits, a seated drawing may be picked: the job passes it.
    const blind = await measurePoses(paths, reader(files));
    expect([...blind.references.values()]).toEqual([JUDGE('seated-at-bench')]);
  });

  it('with most drawings built like the base, the one unlike it is off the model and the base stays the reference', async () => {
    const files = new Map([
      [JUDGE('base'), await figure(0.3, 0.4)],
      [JUDGE('nod'), await figure(0.3, 0.4)],
      [JUDGE('point'), await figure(0.31, 0.4)],
      [JUDGE('stamp'), await figure(0.45, 0.3)],
    ]);
    const measured = await measurePoses(['nod', 'point', 'stamp'].map(JUDGE), reader(files));
    expect(measured.references.size).toBe(0);
    expect([...measured.offModel.keys()]).toEqual([JUDGE('stamp')]);
  });
});

const pose = (atMs: number, name: string, extra: Partial<StagePose> = {}): StagePose => ({ atMs, sprite: JUDGE(name), ...extra });
const actor = (id: string, poses: StagePose[], extra: Partial<StageActor> = {}): StageActor => ({ id, poses, x: 0.5, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...extra });
const scene = (actors: StageActor[]) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/court.png', colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });

describe('a scene without its drawings off the model (KI-796)', () => {
  const OFF = new Set([JUDGE('stamp'), JUDGE('stamp-raised'), JUDGE('seated-stamping')]);
  const off = (sprite: string) => OFF.has(sprite);
  const low = (sprite: string) => /seated/.test(sprite);
  const shown = (p: RenderStageParams) => p.actors[0]!.poses.map((x) => [x.atMs, x.sprite.split('/').pop()!.replace(/\.png$/, '')]);

  it('the person holds the drawing they show before it in the shot, else the one after it', () => {
    const before = scene([actor('a1', [pose(0, 'base'), pose(1000, 'stamp'), pose(2000, 'point')])]);
    const r = withoutOffModel(before, off);
    expect(shown(r.params)).toEqual([[0, 'base'], [2000, 'point']]);
    expect(r.swapped).toEqual([JUDGE('stamp')]);
    expect(r.kept).toEqual([]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    const after = withoutOffModel(scene([actor('a1', [pose(0, 'stamp'), pose(1000, 'point'), pose(2000, 'nod')])]), off);
    expect(shown(after.params)).toEqual([[0, 'point'], [2000, 'nod']]);
    // Several in a row hold the same drawing: one pose, each drawing not shown counted.
    const row = withoutOffModel(scene([actor('a1', [pose(0, 'stamp'), pose(800, 'stamp-raised'), pose(1600, 'point')])]), off);
    expect(shown(row.params)).toEqual([[0, 'point']]);
    expect(row.swapped).toEqual([JUDGE('stamp'), JUDGE('stamp-raised')]);
  });

  it('a stand-in is sized and placed as its own drawing, and a turn round keeps its pose', () => {
    const sized = withoutOffModel(scene([actor('a1', [pose(0, 'stamp', { scale: 0.7, dx: 0.04 }), pose(1000, 'point', { scale: 0.9 })])]), off);
    expect(sized.params.actors[0]!.poses).toEqual([{ atMs: 0, sprite: JUDGE('point') }]);
    // The stage needs a pose where the actor turns round: the stand-in starts again there.
    const turning = withoutOffModel(scene([actor('a1', [pose(0, 'base'), pose(1000, 'stamp')], { turns: [1000] })]), off);
    expect(shown(turning.params)).toEqual([[0, 'base'], [1000, 'base']]);
    expect(RenderStageParams.safeParse(turning.params).success).toBe(true);
  });

  it('a stand-in holds the person the same way: a seated person is never stood up, a standing one never sat down', () => {
    // Story 1's officer seated at a desk in a drawing off the model, with only a standing drawing beside it.
    const seated = scene([actor('a1', [pose(0, 'seated-stamping'), pose(1500, 'point')])]);
    const r = withoutOffModel(seated, off, { low, reference: () => JUDGE('base') });
    expect(r.params).toBe(seated);
    expect(r).toMatchObject({ swapped: [], kept: [JUDGE('seated-stamping')] });
    // Another seated drawing of theirs in the shot stands in.
    const both = withoutOffModel(scene([actor('a1', [pose(0, 'seated-at-bench'), pose(1500, 'seated-stamping')])]), off, { low });
    expect(shown(both.params)).toEqual([[0, 'seated-at-bench']]);
    // A standing drawing off the model is not sat down in the seated one: it takes the reference, or stays.
    const stood = scene([actor('a1', [pose(0, 'seated-at-bench'), pose(1500, 'stamp')])]);
    expect(shown(withoutOffModel(stood, off, { low, reference: () => JUDGE('base') }).params)).toEqual([[0, 'seated-at-bench'], [1500, 'base']]);
    expect(withoutOffModel(stood, off, { low })).toMatchObject({ params: stood, swapped: [], kept: [JUDGE('stamp')] });
    // Not told who sits, every drawing is taken as standing.
    expect(shown(withoutOffModel(seated, off).params)).toEqual([[0, 'point']]);
  });

  it('with no drawing of theirs in the shot to hold, a standing pose takes the person’s reference drawing; with none, it is shown as drawn', () => {
    const alone = scene([actor('a1', [pose(0, 'stamp')])]);
    const r = withoutOffModel(alone, off, { reference: () => JUDGE('gavel-down') });
    expect(shown(r.params)).toEqual([[0, 'gavel-down']]);
    expect(r.swapped).toEqual([JUDGE('stamp')]);
    const none = withoutOffModel(alone, off, { reference: () => null });
    expect(none.params).toBe(alone);
    expect(none.kept).toEqual([JUDGE('stamp')]);
    // A reference itself off the model, or seated, is no stand-in.
    expect(withoutOffModel(alone, off, { reference: () => JUDGE('stamp-raised') }).params).toBe(alone);
    expect(withoutOffModel(alone, off, { low, reference: () => JUDGE('seated-at-bench') }).params).toBe(alone);
  });

  it('touches no one else, and nothing where every drawing is on the model', () => {
    const p = scene([actor('a1', [pose(0, 'base'), pose(1000, 'stamp')]), actor('a2', [{ atMs: 0, sprite: 'cast/characters/clerk/base.png' }, { atMs: 900, sprite: 'cast/characters/clerk/point.png' }], { x: 0.2 })]);
    const r = withoutOffModel(p, off);
    expect(r.params.actors[1]).toBe(p.actors[1]);
    expect(r.params.set).toBe(p.set);
    const clean = scene([actor('a1', [pose(0, 'base'), pose(1000, 'point')])]);
    expect(withoutOffModel(clean, off)).toEqual({ params: clean, swapped: [], kept: [] });
    expect(withoutOffModel(clean, off).params).toBe(clean);
  });
});

describe('the scene builder leaves drawings off the model out (with offModel)', () => {
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * 3000, endMs: (i + 1) * 3000, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const OFF = new Set([JUDGE('stamp'), JUDGE('seated-stamping'), JUDGE('base-like')]);
  const build = (scenes: RenderStageParams[], extra: Partial<Parameters<typeof buildScenes>[0]> = {}, has: (p: string) => boolean = () => true) =>
    buildScenes({ planned: scenes.map((p, i) => planned(`SH00${i + 1}`, i, p)), has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', offModel: (sprite) => OFF.has(sprite), ...extra });
  const sprites = (b: ReturnType<typeof build>, i = 0) => (b.final[i]!.params as RenderStageParams).actors[0]!.poses.map((x) => x.sprite.split('/').pop()!.replace(/\.png$/, ''));
  const notes = (b: ReturnType<typeof build>, i = 0) => b.reports[i]!.notes.filter((n) => n.includes('KI-796'));

  it('the person holds another drawing of theirs in the shot, and the scene says which drawing was not shown', () => {
    const built = build([scene([actor('a1', [pose(0, 'point'), pose(1500, 'stamp')])])]);
    expect(sprites(built)).toEqual(['point']);
    expect(notes(built)).toEqual(["1 drawing(s) off their person's model not shown (a head far too large or too small for the body: judge/stamp): the person holds another drawing of theirs in the shot (KI-796)"]);
  });

  it('alone in its shot, a standing pose takes the base drawing where the run has it, or the reference the job names', () => {
    const alone = [scene([actor('a1', [pose(0, 'stamp')])])];
    expect(sprites(build(alone))).toEqual(['base']);
    const rebased = build(alone, { poseReference: (sprite) => (sprite.startsWith('cast/characters/judge/') ? JUDGE('gavel-down') : undefined) });
    expect(sprites(rebased)).toEqual(['gavel-down']);
    expect(notes(rebased)).toEqual(["1 drawing(s) off their person's model not shown (a head far too large or too small for the body: judge/stamp): the person holds another drawing of theirs in the shot (KI-796)"]);
  });

  it('with nothing to stand in it is shown as drawn, and the scene says the drawing step owes it again', () => {
    const owed = "1 drawing(s) off their person's model shown as drawn, no other drawing of the person in the shot holding them the same way (judge/stamp): each wants drawing again (KI-796)";
    // The run does not have the base drawing.
    const noBase = build([scene([actor('a1', [pose(0, 'stamp')])])], {}, (p) => p !== JUDGE('base'));
    expect(sprites(noBase)).toEqual(['stamp']);
    expect(notes(noBase)).toEqual([owed]);
    // A seated pose is never stood up in the base drawing: its key's words say it sits, as does the job's word of who sits.
    const seated = build([scene([actor('a1', [pose(0, 'seated-stamping'), pose(1500, 'point')])])]);
    expect(sprites(seated)).toEqual(['seated-stamping', 'point']);
    expect(notes(seated)).toEqual([owed.replace('judge/stamp', 'judge/seated-stamping')]);
    const told = build([scene([actor('a1', [pose(0, 'stamp'), pose(1500, 'point')])])], { seated: (sprite) => sprite === JUDGE('stamp') });
    expect(sprites(told)).toEqual(['stamp', 'point']);
  });

  it('both in one scene: one stood in for, one shown', () => {
    const built = build([scene([actor('a1', [pose(0, 'point'), pose(1000, 'stamp'), pose(2000, 'seated-stamping')])])]);
    expect(sprites(built)).toEqual(['point', 'seated-stamping']);
    expect(notes(built)).toEqual([
      "1 drawing(s) off their person's model not shown (a head far too large or too small for the body: judge/stamp): the person holds another drawing of theirs in the shot (KI-796)",
      "1 drawing(s) off their person's model shown as drawn, no other drawing of the person in the shot holding them the same way (judge/seated-stamping): each wants drawing again (KI-796)",
    ]);
  });

  it('without offModel every drawing is shown, as before', () => {
    const built = build([scene([actor('a1', [pose(0, 'point'), pose(1500, 'stamp')])])], { offModel: undefined });
    expect(sprites(built)).toEqual(['point', 'stamp']);
    expect(notes(built)).toEqual([]);
  });
});
