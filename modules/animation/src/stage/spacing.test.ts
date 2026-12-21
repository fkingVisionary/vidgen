import { RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { actorHalfWidth } from './motion.ts';
import { FRAME_ASPECT, MAX_OVERLAP } from './rules.ts';
import { type Apart, BODY_IN_FRONT, LARGE_MIDDLE, LARGE_WHOLE, largeMiddles, MOST_OVERLAP, NEAR_SPOT_MS, NEAR_SPOT_WALK_MS, nearest, nearestApart, obstaclesOf, onTogether, spaceActors, spacingFaults } from './spacing.ts';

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
    expect(spacingFaults(r.params, aspect)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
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
    expect(spacingFaults(r.params, aspect, large)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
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

describe('FRONT-1 (KI-888): where the floor has room, people stand clear of all of a large object but its tips', () => {
  // Story 1's ninth render: kept off only the helicopter's middle, a robber stood in front of its cockpit and the crews
  // in front of its tail rotor; the look judge marked eleven such shots.
  const half = (0.4 * 2.4) / FRAME_ASPECT / 2;

  it('the whole is all of the object but its tips, about its middle', () => {
    const [[l, r]] = obstaclesOf(scene([], [heli(0.5)]), aspect, large, [], LARGE_WHOLE) as [[number, number]];
    expect(l).toBeCloseTo(0.5 - half * LARGE_WHOLE, 6);
    expect(r).toBeCloseTo(0.5 + half * LARGE_WHOLE, 6);
  });

  it("someone in front of the helicopter's nose, clear of its middle, is moved beside it", () => {
    const p = scene([actor('a1', 'crew-1', 0.3)], [heli(0.5)]);
    // The middle rule alone let them stand there.
    expect(spacingFaults(p, aspect, large)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 1 });
    const r = spaceActors(p, aspect, large);
    expect(spacingFaults(r.params, aspect, large)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    const a = r.params.actors[0]!;
    const w = halfOf(a);
    expect(a.x).toBeLessThan(0.3);
    expect(a.x + w - (0.5 - half * LARGE_WHOLE)).toBeLessThanOrEqual(2 * w * BODY_IN_FRONT + 1e-6);
    expect(r.notes.join(' ')).toMatch(/beside the vehicle or large object/);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('with no room beside the whole for them all, they stay clear of its middle as before, with no note', () => {
    const big = heli(0.5, { height: 0.62 });
    const [[ml, mr]] = largeMiddles(scene([], [big]), large, aspect) as [[number, number]];
    const crowd = [actor('a1', 'crew-1', ml - 0.075), actor('a2', 'crew-2', mr + 0.075)];
    const p = scene(crowd, [big]);
    expect(spacingFaults(p, aspect, large).inFront).toBe(0);
    const r = spaceActors(p, aspect, large, [], new Set(), undefined, undefined, false, [0.2, 0.8]);
    expect(r.params).toBe(p);
    expect(r.notes).toEqual([]);
  });

  it('measured from where people stood at the cut (`cut`), someone moved into its ends counts; someone standing there at the cut does not', () => {
    const w = halfOf(actor('a1', 'crew-1', 0.25));
    const beside = 0.5 - half * LARGE_WHOLE - w;
    const cut = scene([actor('a1', 'crew-1', beside)], [heli(0.5)]);
    const walked = scene([actor('a1', 'crew-1', 0.3)], [heli(0.5)]);
    const hold = new Set(['a1']);
    const ends = (p: RenderStageParams, at?: RenderStageParams) => spacingFaults(p, aspect, large, [], undefined, undefined, [], hold, undefined, at).atEnds;
    expect(ends(cut, cut)).toBe(0);
    // Story 1 rebuilt: a crewman walked back across the hangar (KI-844) to the plan's spot in front of a helicopter.
    expect(ends(walked, cut)).toBe(1);
    // Standing there at the cut, its end gives way for them (no jump at the cut).
    expect(ends(walked)).toBe(0);
  });

  it('a newcomer making room beside someone already standing at its tip is not spread in front of it', () => {
    // Story 1 rebuilt: a mechanic coming on beside a crewman already standing at a helicopter's nose was spread into it.
    const w = halfOf(actor('a1', 'crew-1', 0.25));
    const tip = 0.5 - half * LARGE_WHOLE - w;
    const p = scene([actor('a1', 'crew-1', tip), actor('a2', 'officer', tip + 0.3 * w)], [heli(0.5)]);
    const hold = new Set(['a1']);
    // Not in front of it, only standing on the crewman.
    expect(spacingFaults(p, aspect, large, [], undefined, undefined, [], hold)).toMatchObject({ overlaps: 1, atEnds: 0 });
    const r = spaceActors(p, aspect, large, [], hold);
    expect(spacingFaults(r.params, aspect, large, [], undefined, undefined, [], hold, undefined, p)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    expect(r.params.actors.find((a) => a.id === 'a1')!.x).toBeCloseTo(tip, 3);
  });

  it('someone already standing at its end at the cut keeps their spot; a newcomer at the other end moves beside it', () => {
    const p = scene([actor('a1', 'crew-1', 0.3), actor('a2', 'officer', 0.72)], [heli(0.5)]);
    const r = spaceActors(p, aspect, large, [], new Set(['a1']));
    const [a1, a2] = r.params.actors;
    expect(a1!.x).toBeCloseTo(0.3, 3);
    const w = halfOf(a2!);
    expect(a2!.x).toBeGreaterThan(0.72);
    expect(0.5 + half * LARGE_WHOLE - (a2!.x - w)).toBeLessThanOrEqual(2 * w * BODY_IN_FRONT + 1e-6);
  });
});

describe('with no room for them all within the overlap rule, people are squeezed evenly a little past it (KI-774)', () => {
  // Four abreast with their arms out: within the rule they need 7.1 half-widths of floor, more than the frame has
  // (0.92 between its edges); at MOST_OVERLAP, 5.9.
  const wide = (n: number, height = 0.5) => Array.from({ length: n }, (_, i) => actor(`a${i + 1}`, 'crew-1', 0.35 + i * 0.1, { height, poses: [{ atMs: 0, sprite: 'cast/characters/crew-1/arms-out.png' }] }));
  const hw = (height = 0.5) => (height * 1) / FRAME_ASPECT / 2;
  /** The most any two neighbours overlap, as a share of the narrower drawing. */
  const worst = (p: RenderStageParams) => {
    const xs = p.actors.map((a) => a.x).sort((u, v) => u - v);
    const h = hw();
    return Math.max(...xs.slice(1).map((x, i) => (2 * h - (x - xs[i]!)) / (2 * h)));
  };

  it("render 4's office: the least overlap past the rule that lets them all in, every pair alike, and the scene says how far", () => {
    expect(7.1 * hw()).toBeGreaterThan(0.92);
    expect((8 - 6 * MOST_OVERLAP) * hw()).toBeLessThan(0.92);
    // The least overlap that lets four in: (8 - 6s) half-widths in 0.92.
    const least = (8 - 0.92 / hw()) / 6;
    const p = scene(wide(4));
    const plain = spaceActors(p, aspect);
    expect(plain.params).toBe(p);
    expect(plain.notes).toEqual(['people not spaced again: no room for them all beside each other (3 overlapping pair(s))']);
    const r = spaceActors(p, aspect, new Set(), [], new Set(), undefined, undefined, true);
    expect(worst(r.params)).toBeGreaterThan(MAX_OVERLAP);
    expect(worst(r.params)).toBeLessThanOrEqual(least + 0.004);
    expect(worst(r.params)).toBeGreaterThanOrEqual(least - 0.004);
    // In the frame, left to right as they stood.
    expect(r.params.actors.map((a) => a.id)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(r.params.actors[0]!.x - hw()).toBeGreaterThanOrEqual(0.04 - 1e-3);
    expect(r.params.actors[3]!.x + hw()).toBeLessThanOrEqual(0.96 + 1e-3);
    expect([...r.params.actors].sort((u, v) => u.x - v.x).map((a) => a.id)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(r.notes[0]).toBe('people spread by their drawings’ real widths');
    const said = /^no room for them all within the overlap rule: squeezed evenly, two overlapping by up to (\d+)% of the narrower drawing, not 15% \(KI-774\)$/.exec(r.notes[1] ?? '');
    expect(Math.abs(Number(said?.[1]) - least * 100)).toBeLessThanOrEqual(1);
    expect(r.notes).toHaveLength(2);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('where they fit within the rule the squeeze changes nothing; where not even MOST_OVERLAP lets them in, the scene is left as it was', () => {
    const three = scene(wide(3));
    expect(spaceActors(three, aspect, new Set(), [], new Set(), undefined, undefined, true)).toEqual(spaceActors(three, aspect));
    const tall = scene(wide(4, 0.62));
    expect((8 - 6 * MOST_OVERLAP) * hw(0.62)).toBeGreaterThan(0.92);
    const r = spaceActors(tall, aspect, new Set(), [], new Set(), undefined, undefined, true);
    expect(r.params).toBe(tall);
    expect(r.notes.join(' ')).toMatch(/no room for them all/);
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
    expect(spacingFaults(r.params, aspect, large, painted)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    expect(r.notes.join(' ')).toMatch(/beside the vehicle/);
  });

  it('a set mapped with no vehicles changes nothing', () => {
    const p = scene([actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7)]);
    expect(spaceActors(p, aspect, large, []).params).toBe(p);
  });
});

describe('only people on stage together are kept apart (KI-771)', () => {
  const pose = (sprite: string) => ({ atMs: 0, sprite: `cast/characters/crew-1/${sprite}.png` });
  // Arms flung out: as wide as tall, so four side by side need more than the frame.
  const wide = (id: string, x: number, o: Partial<StageActor> = {}) => actor(id, 'crew-1', x, { poses: [pose('base'), { ...pose('arms-out'), atMs: 600 }], ...o });
  const gone = { enter: { atMs: 320, from: 'none' as const }, exit: { atMs: 1227, to: 'none' as const } };

  it('two people never on together may stand on one spot: no fault, and nothing moves', () => {
    const p = scene([actor('a1', 'crew-1', 0.5, { exit: { atMs: 1000, to: 'none' } }), actor('a2', 'crew-2', 0.52, { enter: { atMs: 1500, from: 'none' } })]);
    expect(spacingFaults(p, aspect).overlaps).toBe(0);
    expect(spaceActors(p, aspect).params).toBe(p);
  });

  it('someone going off stands about their spot a moment longer; someone walking on is not at theirs at once', () => {
    // A walk off by a side, at a walking pace (KI-862), is about the spot longer than a shrink away.
    const leaving = { enter: { atMs: 0, from: 'none' as const }, exit: { atMs: 1000, to: 'left' as const } };
    expect(onTogether(leaving, { enter: { atMs: 1000 + NEAR_SPOT_WALK_MS - 1, from: 'none' } })).toBe(true);
    expect(onTogether(leaving, { enter: { atMs: 1000 + NEAR_SPOT_WALK_MS, from: 'none' } })).toBe(false);
    const shrinking = { ...leaving, exit: { atMs: 1000, to: 'none' as const } };
    expect(onTogether(shrinking, { enter: { atMs: 1000 + NEAR_SPOT_MS - 1, from: 'none' } })).toBe(true);
    expect(onTogether(shrinking, { enter: { atMs: 1000 + NEAR_SPOT_MS, from: 'none' } })).toBe(false);
    expect(onTogether(leaving, { enter: { atMs: 999, from: 'right' } })).toBe(true);
    expect(onTogether(leaving, { enter: { atMs: 1000, from: 'right' } })).toBe(false);
    // Whoever does not go off is on to the end.
    expect(onTogether({ enter: { atMs: 0, from: 'here' } }, { enter: { atMs: 60_000, from: 'left' } })).toBe(true);
  });

  it("two robbers who leave before a second member of staff comes in are spaced from the first, not from the second (render 4's SH058)", () => {
    const people = [wide('s1', 0.3), wide('r1', 0.35, gone), wide('r2', 0.6, gone), wide('s2', 0.85, { enter: { atMs: 1480, from: 'none' } })];
    const hw = halfOf(people[0]!);
    const rule = 2 * hw - 2 * MAX_OVERLAP * hw;
    // All four on at once would need more than the frame's floor; any three fit.
    expect(2 * hw + 3 * rule).toBeGreaterThan(0.92);
    expect(2 * hw + 2 * rule).toBeLessThan(0.92);
    const p = scene(people);
    expect(spacingFaults(p, aspect).overlaps).toBe(2);
    const r = spaceActors(p, aspect);
    expect(r.notes.join(' ')).toMatch(/real widths/);
    expect(spacingFaults(r.params, aspect)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    const at = Object.fromEntries(r.params.actors.map((a) => [a.id, a.x]));
    for (const [a, b] of [['s1', 'r1'], ['r1', 'r2'], ['s1', 's2']] as const) expect(at[b]! - at[a]!).toBeGreaterThanOrEqual(rule - 0.002);
    // The second member of staff, never on with the robbers, stands right of them as staged, in frame, nearer than
    // the rule would keep two people on together.
    expect(at.s2! - at.r2!).toBeGreaterThanOrEqual(0);
    expect(at.s2! - at.r2!).toBeLessThan(rule);
    expect(at.s2! + hw).toBeLessThanOrEqual(0.96 + 1e-9);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('with everyone on together, the layout is the one chain of gaps as before', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let t = 0; t < 200; t++) {
      const n = 2 + Math.floor(rnd() * 3);
      const want = Array.from({ length: n }, () => 0.1 + rnd() * 0.8).sort((a, b) => a - b);
      const weight = want.map(() => (rnd() < 0.3 ? 100 : 1));
      const gap = want.slice(1).map(() => 0.1 + rnd() * 0.2);
      const [lo, hi] = [0.05 + rnd() * 0.1, 0.85 + rnd() * 0.1];
      const chain = nearest(want, gap, lo, hi, weight);
      const pairs: Apart[] = gap.map((g, i) => ({ i, j: i + 1, gap: g }));
      const apart = nearestApart(want, weight, want.map(() => lo), want.map(() => hi), pairs);
      if (!chain) {
        expect(apart).toBeNull();
        continue;
      }
      chain.forEach((x, k) => expect(apart![k]).toBeCloseTo(x, 9));
    }
  });

  it('the layout of people on at different times is the nearest that keeps every gap and each in their room', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    let solved = 0;
    for (let t = 0; t < 150; t++) {
      const n = 2 + Math.floor(rnd() * 3);
      const want = Array.from({ length: n }, () => 0.1 + rnd() * 0.8).sort((a, b) => a - b);
      const weight = want.map(() => (rnd() < 0.3 ? 100 : 1));
      const half = want.map(() => 0.05 + rnd() * 0.1);
      const lo = half.map((h) => 0.04 + h);
      const hi = half.map((h) => 0.96 - h);
      const pairs: Apart[] = [];
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rnd() < 0.6) pairs.push({ i, j, gap: 0.1 + rnd() * 0.25 });
      const got = nearestApart(want, weight, lo, hi, pairs);
      const best = nearestByEveryActiveSet(want, weight, lo, hi, pairs);
      if (!best) {
        expect(got).toBeNull();
        continue;
      }
      expect(got).not.toBeNull();
      solved++;
      const cost = (x: readonly number[]) => x.reduce((c, v, k) => c + weight[k]! * (v - want[k]!) ** 2, 0);
      expect(cost(got!)).toBeLessThanOrEqual(best.cost + 1e-9);
      got!.forEach((x, k) => {
        expect(x).toBeGreaterThanOrEqual(lo[k]! - 1e-9);
        expect(x).toBeLessThanOrEqual(hi[k]! + 1e-9);
        if (k) expect(x).toBeGreaterThanOrEqual(got![k - 1]! - 1e-9);
      });
      for (const q of pairs) expect(got![q.j]! - got![q.i]!).toBeGreaterThanOrEqual(q.gap - 1e-9);
    }
    expect(solved).toBeGreaterThan(50);
  });
});

/**
 * The exact nearest layout by brute force, for the tests: the optimum is the nearest point of some set of at most n of
 * the conditions held as equalities that keeps all the others, so every such set is tried.
 */
function nearestByEveryActiveSet(want: readonly number[], weight: readonly number[], lo: readonly number[], hi: readonly number[], pairs: readonly Apart[]): { x: number[]; cost: number } | null {
  const n = want.length;
  const rows: { a: number[]; b: number }[] = [];
  const row = (terms: [number, number][], b: number) => {
    const a = new Array<number>(n).fill(0);
    for (const [k, c] of terms) a[k] = c;
    rows.push({ a, b });
  };
  for (let k = 0; k + 1 < n; k++) row([[k, -1], [k + 1, 1]], 0);
  for (const q of pairs) row([[q.i, -1], [q.j, 1]], q.gap);
  for (let k = 0; k < n; k++) {
    row([[k, 1]], lo[k]!);
    row([[k, -1]], -hi[k]!);
  }
  let best: { x: number[]; cost: number } | null = null;
  const tryRows = (set: readonly number[]) => {
    // x = want + W⁻¹Aᵀλ with (A W⁻¹ Aᵀ) λ = b − A·want.
    const m = set.map((r) => set.map((s) => rows[r]!.a.reduce((t, c, k) => t + (c * rows[s]!.a[k]!) / weight[k]!, 0)));
    const rhs = set.map((r) => rows[r]!.b - rows[r]!.a.reduce((t, c, k) => t + c * want[k]!, 0));
    const lam = gauss(m, rhs);
    if (!lam) return;
    const x = want.map((v, k) => v + set.reduce((t, r, i) => t + (rows[r]!.a[k]! * lam[i]!) / weight[k]!, 0));
    if (rows.some((r) => r.a.reduce((t, c, k) => t + c * x[k]!, 0) < r.b - 1e-9)) return;
    const cost = x.reduce((c, v, k) => c + weight[k]! * (v - want[k]!) ** 2, 0);
    if (!best || cost < best.cost) best = { x, cost };
  };
  const walk = (from: number, set: number[]) => {
    tryRows(set);
    if (set.length === n) return;
    for (let r = from; r < rows.length; r++) walk(r + 1, [...set, r]);
  };
  walk(0, []);
  return best;
}

function gauss(m: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const n = b.length;
  const a = m.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
    if (Math.abs(a[piv]![c]!) < 1e-12) return null;
    [a[c], a[piv]] = [a[piv]!, a[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = a[r]![c]! / a[c]![c]!;
      for (let k = c; k <= n; k++) a[r]![k] = a[r]![k]! - f * a[c]![k]!;
    }
  }
  return a.map((r, i) => r[n]! / r[i]!);
}
