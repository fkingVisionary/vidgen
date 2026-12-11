import { RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { actorHalfWidth } from './motion.ts';
import { FRAME_ASPECT, MAX_OVERLAP } from './rules.ts';
import { BODY_IN_FRONT, LARGE_MIDDLE, largeMiddles, obstaclesOf, spaceActors, spacingFaults } from './spacing.ts';

/**
 * Story 1's fourth render (STAGE-1b): people overlapped each other and stood in front of the helicopter they looked
 * at. They are spaced by their drawings' real widths and kept beside a large object's middle.
 */

const HELI = 'cast/props/helicopter.png';
const aspects = new Map<string, number>([
  ['cast/characters/crew-1/base.png', 0.45],
  ['cast/characters/crew-2/base.png', 0.45],
  ['cast/characters/crew-1/arms-out.png', 1.0],
  ['cast/characters/officer/base.png', 0.5],
  [HELI, 2.4],
]);
const aspect = (p: string) => aspects.get(p) ?? null;
const large = new Set([HELI]);

const actor = (id: string, character: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${character}/base.png` }],
  x,
  y: 0.95,
  height: 0.55,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});

const heli = (x: number, o: Partial<StageProp> = {}): StageProp => ({ id: 'heli', sprite: HELI, height: 0.4, keys: [{ atMs: 0, x, y: 0.75, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });

const scene = (actors: StageActor[], props: StageProp[] = []) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });

const halfOf = (a: StageActor) => Math.max(actorHalfWidth({ height: a.height, poses: [] }), (a.height * Math.max(...a.poses.map((p) => (aspect(p.sprite) ?? 0) * (p.scale ?? 1)))) / FRAME_ASPECT / 2);

describe('people spaced by their real widths', () => {
  it('two people drawn wider than the nominal figure are spread so neither covers more than the rule allows', () => {
    const wide = actor('a1', 'crew-1', 0.45, { poses: [{ atMs: 0, sprite: 'cast/characters/crew-1/base.png' }, { atMs: 500, sprite: 'cast/characters/crew-1/arms-out.png' }] });
    const p = scene([wide, actor('a2', 'officer', 0.58)]);
    expect(spacingFaults(p, aspect).overlaps).toBe(1);
    const r = spaceActors(p, aspect);
    const [a, b] = [...r.params.actors].sort((x, y) => x.x - y.x);
    const inter = Math.max(0, a!.x + halfOf(a!) - (b!.x - halfOf(b!)));
    expect(inter / (2 * Math.min(halfOf(a!), halfOf(b!)))).toBeLessThanOrEqual(MAX_OVERLAP + 0.01);
    expect(spacingFaults(r.params, aspect)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0 });
    expect(r.notes.join(' ')).toMatch(/real widths/);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('people already clear of each other are left exactly where they were', () => {
    const p = scene([actor('a1', 'crew-1', 0.25), actor('a2', 'officer', 0.7, { flip: true })]);
    expect(spaceActors(p, aspect).params).toBe(p);
  });
});

describe('the people already standing here at the cut keep their spot; the newcomers make room (KI-740)', () => {
  const order = (r: ReturnType<typeof spaceActors>) => [...r.params.actors].sort((x, y) => x.x - y.x).map((a) => a.id);

  it('a newcomer staged on top of someone held moves aside, and the held one stays (within a few pixels)', () => {
    const p = scene([actor('a1', 'crew-1', 0.5), actor('a2', 'officer', 0.52)]);
    expect(Math.abs(spaceActors(p, aspect).params.actors[0]!.x - 0.5)).toBeGreaterThan(0.05);
    const held = spaceActors(p, aspect, new Set(), [], new Set(['a1']));
    expect(held.params.actors[0]!.x).toBeCloseTo(0.5, 2);
    expect(spacingFaults(held.params, aspect).overlaps).toBe(0);
    expect(held.notes).toEqual(['people spread by their drawings’ real widths (the 1 already standing here at the cut kept their spot where the room allowed)']);
  });

  it("two newcomers staged on one side of someone held in the middle go one each side of them (render 4's phone analyst)", () => {
    const p = scene([actor('a1', 'crew-1', 0.5), actor('a2', 'crew-2', 0.52), actor('a3', 'officer', 0.56)]);
    expect(order(spaceActors(p, aspect))).toEqual(['a1', 'a2', 'a3']);
    const held = spaceActors(p, aspect, new Set(), [], new Set(['a1']));
    expect(order(held)).toEqual(['a2', 'a1', 'a3']);
    expect(held.params.actors[0]!.x).toBeCloseTo(0.5, 2);
    expect(spacingFaults(held.params, aspect).overlaps).toBe(0);
  });

  it('someone held keeps the way they face; a newcomer faces the group', () => {
    const p = scene([actor('a1', 'crew-1', 0.52), actor('a2', 'officer', 0.5, { flip: true })]);
    const [a1, a2] = spaceActors(p, aspect, new Set(), [], new Set(['a1'])).params.actors;
    expect([a1!.x > a2!.x, a1!.flip, a2!.flip]).toEqual([true, undefined, undefined]);
    expect(spaceActors(p, aspect).params.actors[0]!.flip).toBe(true);
  });
});

describe('people beside a large object, never in front of its middle', () => {
  it("the crew in front of the helicopter are moved to its sides, left to right as they stood, nearest where they were", () => {
    const p = scene([actor('a1', 'crew-1', 0.47), actor('a2', 'crew-2', 0.55)], [heli(0.5)]);
    expect(spacingFaults(p, aspect, large).inFront).toBe(2);
    const r = spaceActors(p, aspect, large);
    expect(spacingFaults(r.params, aspect, large)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0 });
    const [a1, a2] = r.params.actors;
    expect(a1!.x).toBeLessThan(0.5);
    expect(a2!.x).toBeGreaterThan(0.5);
    // The one on the right faces left, toward the other.
    expect(a2!.flip).toBe(true);
    expect(a1!.flip).toBeUndefined();
    expect(r.notes.join(' ')).toMatch(/beside the vehicle or large object/);
  });

  it('the middle is the central share of the object by its picture; a vehicle driving across is no obstacle', () => {
    const [[l, r]] = largeMiddles(scene([], [heli(0.5)]), large, aspect) as [[number, number]];
    const half = (0.4 * 2.4) / FRAME_ASPECT / 2;
    expect(l).toBeCloseTo(0.5 - half * LARGE_MIDDLE, 6);
    expect(r).toBeCloseTo(0.5 + half * LARGE_MIDDLE, 6);
    const driving = heli(0.2, { placement: 'moves', keys: [{ atMs: 0, x: 0.2, y: 0.75, rotation: 0 }, { atMs: 2000, x: 0.8, y: 0.75, rotation: 0 }] });
    expect(largeMiddles(scene([], [driving]), large, aspect)).toEqual([]);
    expect(spaceActors(scene([actor('a1', 'crew-1', 0.5)], [driving]), aspect, large).notes).toEqual([]);
  });

  it('a person may lean a little into the middle (an elbow), not stand in it', () => {
    const [[l]] = largeMiddles(scene([], [heli(0.5)]), large, aspect) as [[number, number]];
    const a = actor('a1', 'crew-1', 0);
    const w = halfOf(a);
    const edge = scene([{ ...a, x: l - w + 2 * w * BODY_IN_FRONT * 0.9 }], [heli(0.5)]);
    expect(spacingFaults(edge, aspect, large).inFront).toBe(0);
    const inside = scene([{ ...a, x: l - w + 2 * w * BODY_IN_FRONT * 1.5 }], [heli(0.5)]);
    expect(spacingFaults(inside, aspect, large).inFront).toBe(1);
  });

  it('with no room beside it for them all, the scene is left as it was and says so', () => {
    const huge = heli(0.5, { height: 0.75 });
    const crowd = ['crew-1', 'crew-2', 'officer', 'crew-1'].map((c, i) => actor(`a${i + 1}`, c, 0.4 + i * 0.05, { height: 0.7 }));
    const p = scene(crowd, [huge]);
    const r = spaceActors(p, aspect, large);
    expect(r.params).toBe(p);
    expect(r.notes.join(' ')).toMatch(/no room/);
  });
});

describe('people beside a vehicle painted in the set', () => {
  // Render 4's hangar: two helicopters painted at its left and right, the crew in front of the right one.
  const painted = [{ x0: 0.05, x1: 0.35 }, { x0: 0.6, x1: 0.95 }];

  it("the middle of each painted vehicle is kept clear like a large prop's", () => {
    const spans = obstaclesOf(scene([]), aspect, large, painted);
    expect(spans).toHaveLength(2);
    [[0.125, 0.275], [0.6875, 0.8625]].forEach(([l, r], i) => {
      expect(spans[i]![0]).toBeCloseTo(l!, 9);
      expect(spans[i]![1]).toBeCloseTo(r!, 9);
    });
  });

  it('the crew standing in front of the painted helicopter are moved beside it, the scene stays valid', () => {
    const p = scene([actor('a1', 'crew-1', 0.72), actor('a2', 'crew-2', 0.8)]);
    expect(spacingFaults(p, aspect, large, painted).inFront).toBeGreaterThan(0);
    const r = spaceActors(p, aspect, large, painted);
    expect(spacingFaults(r.params, aspect, large, painted)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0 });
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    expect(r.notes.join(' ')).toMatch(/beside the vehicle/);
  });

  it('a set mapped with no vehicles changes nothing', () => {
    const p = scene([actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7)]);
    expect(spaceActors(p, aspect, large, []).params).toBe(p);
  });
});
