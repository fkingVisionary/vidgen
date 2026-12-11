import { RenderStageParams, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { MAX_PROP_HEIGHT, type PlannedScene } from './plan.ts';
import { FRAME_ASPECT } from './rules.ts';
import { LARGE_GAP, MAX_LARGE_PROP_HEIGHT, largeApart, type LargeProps } from './scale.ts';
import { spritePath } from './types.ts';

/**
 * Story 1 as the system staged it (SYS-1): the plan used the one helicopter drawing twice for the police's two
 * helicopters, 0.07 of the frame apart, at Sörentorp (SH018) and in the depot's yard (SH019, SH020, SH024). Both
 * stood on the one floor line, so the picture showed one helicopter with two rotor masts and two tails.
 */

const SET = 'cast/sets/set-a-yard.png';
const HELI = spritePath.prop('the-abandoned-bell-206-jetranger');
const VAN = spritePath.prop('a-white-van');
const JUG = spritePath.prop('jug');
const ASPECT = 1.574;
const aspect = (p: string) => (p === JUG ? 0.6 : ASPECT);
const large: LargeProps = { sprites: new Set([HELI, VAN]), maxHeight: MAX_LARGE_PROP_HEIGHT };
const widthOf = (h: number) => (h * ASPECT) / FRAME_ASPECT;
const prop = (id: string, sprite: string, x: number | number[], height = 0.495) => {
  const xs = Array.isArray(x) ? x : [x];
  return { id, sprite, height, keys: xs.map((v, i) => ({ atMs: i * 1000, x: v, y: 0.9 - height / 2, rotation: 0 })), arc: 0, zIndex: 9, placement: xs.length > 1 ? 'moves' : 'rests' };
};
const scene = (props: unknown[], actors: StageActor[] = []) =>
  RenderStageParams.parse({ set: { colour: '#dddddd', background: SET }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const xsOf = (p: RenderStageParams) => p.props.map((x) => [x.id, x.keys[0]!.x] as const);

describe('two large objects never stand in each other (SYS-1)', () => {
  it("render 4's depot yard: two copies of the helicopter 0.09 apart stand side by side, inside the frame", () => {
    const r = largeApart(scene([prop('p1', HELI, 0.611), prop('p2', HELI, 0.702)]), aspect, large);
    const w = widthOf(0.495);
    // The row (two widths and a gap) is wider than the room right of its middle, so it is kept inside the frame.
    const left = 1 - (2 * w + LARGE_GAP);
    expect(xsOf(r.params)).toEqual([
      ['p1', Math.round((left + w / 2) * 1000) / 1000],
      ['p2', Math.round((left + 1.5 * w + LARGE_GAP) * 1000) / 1000],
    ]);
    const [a, b] = r.params.props.map((x) => x.keys[0]!.x);
    expect(b! - a!).toBeGreaterThanOrEqual(w + LARGE_GAP - 0.002);
    expect(r.notes).toEqual([expect.stringMatching(/^prop p1 moved from x 0\.611 to /), expect.stringMatching(/^prop p2 moved from x 0\.702 to /)]);
  });

  it('a row with room is centred where the plan centred it', () => {
    const r = largeApart(scene([prop('p1', HELI, 0.45, 0.3), prop('p2', HELI, 0.55, 0.3)]), aspect, large);
    const w = widthOf(0.3);
    expect(xsOf(r.params)).toEqual([
      ['p1', Math.round((0.5 - LARGE_GAP / 2 - w / 2) * 1000) / 1000],
      ['p2', Math.round((0.5 + LARGE_GAP / 2 + w / 2) * 1000) / 1000],
    ]);
  });

  it("render 4's Sörentorp: two copies too wide to stand side by side in the frame keep the plan's first, where it was", () => {
    const r = largeApart(scene([prop('p1', HELI, 0.609, 0.825), prop('p2', HELI, 0.679, 0.825)]), aspect, large);
    expect(xsOf(r.params)).toEqual([['p1', 0.609]]);
    expect(r.notes).toEqual(['prop p2 left out: no room in the frame beside the other large object (p1) for it to stand clear of them (two large objects never stand in each other)']);
  });

  it("with the narrator's corner: the row stands right of it, and what that room cannot hold side by side is left out", () => {
    // The depot yard: two helicopters 0.44 of the frame wide each do not fit right of a corner ending at 0.244.
    const yard = largeApart(scene([prop('p1', HELI, 0.611), prop('p2', HELI, 0.702)]), aspect, large, 0.244);
    expect(xsOf(yard.params)).toEqual([['p1', 0.611]]);
    expect(yard.notes).toEqual(["prop p2 left out: no room in the frame beside the other large object (p1) for it to stand clear of them and of the narrator's corner (two large objects never stand in each other)"]);
    // Two smaller ones clear of each other, the left one in his corner: both moved right of it, side by side.
    const w = widthOf(0.3);
    const cornered = largeApart(scene([prop('p1', HELI, 0.15, 0.3), prop('p2', VAN, 0.6, 0.3)]), aspect, large, 0.244);
    const [a, b] = cornered.params.props.map((x) => x.keys[0]!.x);
    expect(a! - w / 2).toBeGreaterThanOrEqual(0.244 - 1e-3);
    expect(b! - a!).toBeGreaterThanOrEqual(w + LARGE_GAP - 0.002);
    // One alone wider than the room right of the corner stays where the plan put it (the corner's clearing moves it).
    const wide = largeApart(scene([prop('p1', HELI, 0.5, 0.825), prop('p2', HELI, 0.55, 0.825)]), aspect, large, 0.3);
    expect(xsOf(wide.params)).toEqual([['p1', 0.5]]);
  });

  it('large objects already clear of each other, hand-held props and one on the move are left as they are', () => {
    const clear = scene([prop('p1', HELI, 0.25, 0.3), prop('p2', VAN, 0.75, 0.3)]);
    expect(largeApart(clear, aspect, large)).toEqual({ params: clear, notes: [] });
    const jugs = scene([prop('p1', JUG, 0.5, 0.2), prop('p2', JUG, 0.52, 0.2), prop('p3', HELI, 0.51, 0.3)]);
    expect(largeApart(jugs, aspect, large).params).toBe(jugs);
    // A van driving past a parked helicopter is not moved.
    const driving = scene([prop('p1', HELI, 0.5, 0.3), prop('p2', VAN, [0.1, 0.9], 0.3)]);
    expect(largeApart(driving, aspect, large).params).toBe(driving);
  });

  it('built: the scene keeps one helicopter where two would stand in each other, with a note; without the large objects nothing changes', () => {
    const man = { id: 'a1', poses: [{ atMs: 0, sprite: 'cast/characters/man/base.png' }], x: 0.2, y: 0.9, height: 0.55, enter: { atMs: 0, from: 'here' }, hops: [], talk: [], zIndex: 10 } as unknown as StageActor;
    const planned: PlannedScene = { id: 'SH018', shotKey: 'SH018', startMs: 0, endMs: 3800, template: 'stage', params: scene([prop('p1', HELI, 0.609, 0.825), prop('p2', HELI, 0.679, 0.825)], [man]), source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] };
    const run = (l?: LargeProps) => buildScenes({ planned: [planned], has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 3000, motion: 'cartoon', maxPropHeight: MAX_PROP_HEIGHT, grounded: true, spriteAspect: aspect, ...(l ? { large: l } : {}) });
    const built = run(large);
    const p = RenderStageParams.parse(built.final[0]!.params);
    expect(p.props.map((x) => x.id)).toEqual(['p1']);
    expect(built.reports[0]!.notes).toContain('prop p2 left out: no room in the frame beside the other large object (p1) for it to stand clear of them (two large objects never stand in each other)');
    // Left out by code, not by the precheck: no re-staging is asked for it.
    expect(built.caught.flatMap((c) => c.notes).filter((n) => /p2 left out/.test(n))).toEqual([]);
    expect(RenderStageParams.parse(run().final[0]!.params).props.length).toBe(2);
  });
});

describe("the narrator's corner moves a row of large objects along together (SYS-1)", () => {
  it('the left helicopter moved out of his corner pushes the right one along, never into it', async () => {
    const { clearNarratorZone } = await import('./narrator.ts');
    const { narratorZone, RENDER_LIMITS } = await import('@docengine/core');
    const corner = narratorZone(0.42).reserved;
    const w = widthOf(0.495);
    const p = scene([prop('p1', HELI, 0.323), prop('p2', HELI, 0.323 + w + LARGE_GAP)]);
    const kept = clearNarratorZone(p, 4000, corner, { fps: RENDER_LIMITS.fps, aspect, large: large.sprites });
    const [a, b] = kept.params.props.map((x) => x.keys[0]!.x);
    expect(a! - w / 2).toBeGreaterThan(corner.x1);
    expect(b! - a!).toBeGreaterThanOrEqual(w + LARGE_GAP - 0.002);
    // Without the large objects, props are moved one by one as before.
    const plain = clearNarratorZone(p, 4000, corner, { fps: RENDER_LIMITS.fps, aspect });
    expect(plain.params.props[1]!.keys[0]!.x).toBeCloseTo(0.323 + w + LARGE_GAP, 3);
  });
});
