import { RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { peopleOver } from './apart.ts';
import { buildScenes } from './build.ts';
import { MAX_PROP_HEIGHT, type PlannedScene } from './plan.ts';
import { FRAME_ASPECT } from './rules.ts';
import { MAX_LARGE_PROP_HEIGHT } from './scale.ts';
import { IN_FRONT_SHARES, LARGE_MIDDLE, MOST_OVERLAP, obstaclesOf, spaceActors, spacingFaults } from './spacing.ts';

/**
 * SQUEEZE-1 (KI-892): where the large objects leave no room for everyone beside their middles, even squeezed, and two
 * people stand in each other, they stand in front of the large objects (their very middles kept clear first) rather
 * than being left in each other.
 */

const BUS = 'cast/props/bus.png';
const TRUCK = 'cast/props/truck.png';
const aspects = new Map<string, number>([
  ['cast/characters/a/base.png', 0.55],
  ['cast/characters/b/base.png', 0.55],
  ['cast/characters/c/base.png', 0.55],
  [BUS, 2.6],
  [TRUCK, 2.6],
]);
const aspect = (p: string) => aspects.get(p) ?? null;
const large = new Set([BUS, TRUCK]);

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }],
  x,
  y: 0.95,
  height: 0.55,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const prop = (id: string, sprite: string, x: number, height = 0.5): StageProp => ({ id, sprite, height, keys: [{ atMs: 0, x, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' });
const scene = (actors: StageActor[], props: StageProp[] = []) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/street.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });

// A bus in the middle of the street: its middle (half of it, about its centre) leaves the floor two stretches at the
// frame's ends, each too short for two people even squeezed, so no room for three; its very middle leaves room. Three
// people stand together in front of it.
const crowded = () => scene([actor('a', 0.47), actor('b', 0.5), actor('c', 0.53)], [prop('bus', BUS, 0.5, 0.6)]);
// A bus and a truck side by side: even their very middles leave no room for the three.
const packed = () => scene([actor('a', 0.47), actor('b', 0.5), actor('c', 0.53)], [prop('bus', BUS, 0.27), prop('truck', TRUCK, 0.73)]);
const space = (p: RenderStageParams, inFront: boolean) => spaceActors(p, aspect, large, [], new Set(), undefined, undefined, true, undefined, [], undefined, inFront);
const width = 0.55 * 0.55 / FRAME_ASPECT;

describe('no room beside the large objects: people stand in front of them rather than in each other (KI-892)', () => {
  it('the case: no room beside their middles even squeezed, so the spacing leaves the three standing in each other', () => {
    const p = crowded();
    const middles = obstaclesOf(p, aspect, large, [], LARGE_MIDDLE);
    // The stretches the middle leaves (from the frame's edge of 0.04 in): each shorter than two people squeezed.
    expect(middles).toHaveLength(1);
    const left = middles[0]![0] - 0.04;
    const right = 0.96 - middles[0]![1];
    expect(Math.max(left, right)).toBeLessThan((2 - MOST_OVERLAP) * width);
    const r = space(p, false);
    expect(r.params).toBe(p);
    expect(r.notes.join(' ')).toMatch(/^people not spaced again: no room for them all beside each other/);
    expect(peopleOver(r.params, 3000, { aspect }).length).toBeGreaterThan(0);
  });

  it('with `inFront`, they are spread in front of the large objects, clear of their very middles where that has room, and no one is in anyone', () => {
    const p = crowded();
    const r = space(p, true);
    expect(r.params).not.toBe(p);
    expect(peopleOver(r.params, 3000, { aspect })).toEqual([]);
    expect(spacingFaults(r.params, aspect, large).overlaps).toBe(0);
    // Left to right as they stood, on the frame.
    expect([...r.params.actors].sort((u, v) => u.x - v.x).map((a) => a.id)).toEqual(['a', 'b', 'c']);
    for (const a of r.params.actors) expect(a.x - width / 2).toBeGreaterThanOrEqual(0.04 - 1e-3);
    for (const a of r.params.actors) expect(a.x + width / 2).toBeLessThanOrEqual(0.96 + 1e-3);
    // The first share tried kept their very middles clear: no one's middle in front of one.
    const very = obstaclesOf(p, aspect, large, [], IN_FRONT_SHARES[0]);
    expect(IN_FRONT_SHARES[0]).toBeGreaterThan(0);
    for (const a of r.params.actors) for (const [x0, x1] of very) expect(a.x <= x0 || a.x >= x1).toBe(true);
    expect(r.notes).toContain('no room for them all beside the vehicles or large objects, even squeezed: standing in front of them, clear of their very middles, rather than in each other (KI-892)');
    expect(r.notes.join(' ')).not.toMatch(/moved beside the vehicle or large object, not in front of it/);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('where even their very middles leave no room, in front of all of them', () => {
    const p = packed();
    expect(space(p, false).params).toBe(p);
    const r = space(p, true);
    expect(peopleOver(r.params, 3000, { aspect })).toEqual([]);
    expect(r.notes).toContain('no room for them all beside the vehicles or large objects, even squeezed: standing in front of them rather than in each other (KI-892)');
  });

  it('only where two stand in each other: no room and no one overlapping, nothing moves (nor turns round)', () => {
    // One person in front of the middle, alone: no room beside it (the floor is the middle), and no one to stand in.
    const p = scene([actor('a', 0.5)], [prop('bus', BUS, 0.5, 0.9)]);
    const r = space(p, true);
    expect(r.params).toBe(p);
    expect(r).toEqual(space(p, false));
  });

  it('where there is room beside the large objects, `inFront` changes nothing', () => {
    const p = scene([actor('a', 0.47), actor('b', 0.53)], [prop('bus', BUS, 0.5, 0.3)]);
    expect(space(p, true)).toEqual(space(p, false));
    const q = crowded();
    // Without squeeze the front step is not tried: the caller squeezes first.
    expect(spaceActors(q, aspect, large, [], new Set(), undefined, undefined, false, undefined, [], undefined, true).params).toBe(q);
  });
});

describe('the builder tries in front of the large objects only once nothing else has room (KI-892)', () => {
  const build = (params: RenderStageParams) => {
    const planned: PlannedScene = { id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 3000, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] };
    return buildScenes({ planned: [planned], has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 3000, motion: 'cartoon', maxPropHeight: MAX_PROP_HEIGHT, grounded: true, spriteAspect: aspect, large: { sprites: large, maxHeight: MAX_LARGE_PROP_HEIGHT } });
  };
  const stage = (b: ReturnType<typeof build>) => RenderStageParams.parse(b.final[0]!.params);
  const notes = (b: ReturnType<typeof build>) => b.reports.flatMap((r) => r.notes);

  it('three people in each other in front of a bus with no room beside it: spread in front of it, no one in anyone', () => {
    const b = build(crowded());
    expect(peopleOver(stage(b), 3000, { aspect })).toEqual([]);
    expect(notes(b).join(' | ')).toMatch(/standing in front of them, clear of their very middles, rather than in each other \(KI-892\)/);
    expect([...stage(b).actors].sort((u, v) => u.x - v.x).map((a) => a.id)).toEqual(['a', 'b', 'c']);
  });

  it('with room beside the bus, they stand beside it as before, never in front of it', () => {
    const b = build(scene([actor('a', 0.47), actor('b', 0.53)], [prop('bus', BUS, 0.5, 0.3)]));
    expect(peopleOver(stage(b), 3000, { aspect })).toEqual([]);
    expect(notes(b).join(' | ')).not.toMatch(/KI-892/);
    const [x0, x1] = obstaclesOf(stage(b), aspect, large, [], LARGE_MIDDLE)[0]!;
    for (const a of stage(b).actors) expect(a.x < x0 || a.x > x1).toBe(true);
  });
});
