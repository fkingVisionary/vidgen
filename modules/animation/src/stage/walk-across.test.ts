import { RenderStageParams, type StageActor } from '@docengine/core';
import { actorXAt, facingAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { faceTheAction, passedAcross } from './places.ts';
import { spritePath } from './types.ts';
import { WALK_MIN, WALK_NEAR, posesDrawn, stillWhenStanding, walksAcross } from './walking.ts';

/**
 * A walk across the floor (KI-844). Story 1's plan walked the robber from the helicopter to the glass roof he breaks in
 * by (SH124, drawn striding and then walking armed); the place kept him where he stood by the helicopter, 38% of the
 * frame away, his walk stripped, for the whole break-in. Someone already standing in a place now walks to where the
 * plan stages them while it draws them walking.
 */

const SET = 'cast/sets/set-a-roof.png';
const MAN = 'a-masked-man-in-a-balaclava';
const CREW = 'task-force-officer';
const pose = (who: string, key: string) => spritePath.pose(who, key);
const actor = (id: string, who: string, x: number, poses: [number, string][], o: Partial<StageActor> = {}): StageActor =>
  ({ id, poses: poses.map(([atMs, key]) => ({ atMs, sprite: pose(who, key) })), x, y: 0.85, height: 0.4, enter: { atMs: 0, from: 'here' }, hops: [], talk: [], zIndex: 10, ...o }) as StageActor;
const scene = (actors: StageActor[]) =>
  RenderStageParams.parse({ set: { colour: '#dddddd', background: SET }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const at = (p: RenderStageParams, id: string) => p.actors.find((a) => a.id === id)!;
const SCENE_MS = 3906;
// Render 4's SH124: standing by the helicopter, then striding off at 400 ms, then standing armed at the glass.
const ROBBER: [number, string][] = [[0, 'base'], [400, 'walk-armed'], [2920, 'pointing']];
const held = new Set(['a1']);
const fine = { hold: held, ok: () => true, passes: () => [] };

describe('someone already here whom the plan has walk across the place (KI-844)', () => {
  it("story 1's robber walks from where he stood to where the plan has him, over the run of walking poses", () => {
    const p = scene([actor('a1', MAN, 0.637, ROBBER)]);
    const plan = scene([actor('a1', MAN, 0.38, ROBBER)]);
    const r = walksAcross(p, plan, SCENE_MS, fine);
    expect(at(r.params, 'a1').x).toBe(0.38);
    expect(at(r.params, 'a1').walk).toEqual({ atMs: 400, ms: 2520, from: 0.637 });
    expect(r.notes.join(' ')).toContain('KI-844');
    // He stands where he stood until he sets off, and at the glass once he stops.
    expect(actorXAt(at(r.params, 'a1'), 0)).toBeCloseTo(0.637, 6);
    expect(actorXAt(at(r.params, 'a1'), 2920)).toBeCloseTo(0.38, 6);
  });

  it('drawn walking from the first frame, the walk starts at the cut; on to the end of the shot when no standing pose follows', () => {
    const p = scene([actor('a1', MAN, 0.7, [[0, 'walk-armed']])]);
    const r = walksAcross(p, scene([actor('a1', MAN, 0.4, [[0, 'walk-armed']])]), SCENE_MS, fine);
    expect(at(r.params, 'a1').walk).toEqual({ atMs: 0, ms: SCENE_MS, from: 0.7 });
  });

  it('no walk for someone not standing here at the cut, nor near where the plan has them, nor drawn standing', () => {
    const plan = scene([actor('a1', MAN, 0.38, ROBBER)]);
    // Not standing here at the cut (they walk on): as before.
    const on = scene([actor('a1', MAN, 0.637, ROBBER, { enter: { atMs: 0, from: 'left' } })]);
    expect(walksAcross(on, plan, SCENE_MS, fine).params).toBe(on);
    expect(walksAcross(scene([actor('a1', MAN, 0.637, ROBBER)]), plan, SCENE_MS, { ...fine, hold: new Set() }).params.actors[0]!.walk).toBeUndefined();
    // Less than WALK_MIN from the plan's spot: they stand where they stood.
    const near = scene([actor('a1', MAN, 0.38 + WALK_MIN - 0.01, ROBBER)]);
    expect(walksAcross(near, plan, SCENE_MS, fine).params).toBe(near);
    // Never drawn walking: no walk.
    const still: [number, string][] = [[0, 'base'], [2000, 'pointing']];
    const standing = scene([actor('a1', MAN, 0.637, still)]);
    expect(walksAcross(standing, scene([actor('a1', MAN, 0.38, still)]), SCENE_MS, fine).params).toBe(standing);
  });

  it('a run of walking poses on to their walk off is that walk off, not one across', () => {
    const p = scene([actor('a1', MAN, 0.637, [[0, 'base'], [400, 'walk-armed']], { exit: { atMs: 3000, to: 'left' } })]);
    expect(walksAcross(p, scene([actor('a1', MAN, 0.38, [[0, 'base'], [400, 'walk-armed']])]), SCENE_MS, fine).params).toBe(p);
  });

  it('no walk quicker than WALK_MIN_MS, nor faster than WALK_PACE heights a second', () => {
    const quick: [number, string][] = [[0, 'base'], [400, 'walk-armed'], [900, 'pointing']];
    const p = scene([actor('a1', MAN, 0.637, quick)]);
    expect(walksAcross(p, scene([actor('a1', MAN, 0.38, quick)]), SCENE_MS, fine).params).toBe(p);
    // 0.6 of the frame in 0.7 s is 3.8 of their heights a second.
    const dash: [number, string][] = [[0, 'base'], [400, 'walk-armed'], [1100, 'pointing']];
    const far = scene([actor('a1', MAN, 0.8, dash)]);
    expect(walksAcross(far, scene([actor('a1', MAN, 0.2, dash)]), SCENE_MS, fine).params).toBe(far);
  });

  it('kept only where it passes no one and the shot is as good with it; else the nearest spot to the plan that is', () => {
    const p = scene([actor('a1', MAN, 0.637, ROBBER), actor('a2', CREW, 0.5, [[0, 'base']])]);
    const plan = scene([actor('a1', MAN, 0.38, ROBBER), actor('a2', CREW, 0.5, [[0, 'base']])]);
    // Passing someone: they stand where they stood.
    expect(walksAcross(p, plan, SCENE_MS, { ...fine, passes: (a, all) => all.filter((b) => b.id !== a.id) }).params).toBe(p);
    // Refused at every spot: as before.
    expect(walksAcross(p, plan, SCENE_MS, { ...fine, ok: () => false }).params).toBe(p);
    // Refused at the plan's spot only: the nearest of WALK_NEAR, the shorter walk first.
    const asked: number[] = [];
    const r = walksAcross(p, plan, SCENE_MS, { ...fine, ok: (_, after) => (asked.push(at(after, 'a1').x), at(after, 'a1').x !== 0.38) });
    expect(at(r.params, 'a1').x).toBe(0.38 + WALK_NEAR[0]);
    expect(asked).toEqual([0.38, 0.38 + WALK_NEAR[0]]);
    // Each is checked against the shot before it, with everyone else where they stand.
    const seen: RenderStageParams[] = [];
    walksAcross(p, plan, SCENE_MS, { ...fine, ok: (before) => (seen.push(before), true) });
    expect(seen[0]).toBe(p);
  });
});

describe('whom a walk across the floor passes (KI-844)', () => {
  const walker = actor('a1', MAN, 0.8, ROBBER, { walk: { atMs: 400, ms: 2520, from: 0.2 } });
  it('someone standing on its way; not someone beyond where it stops, nor someone off stage by then', () => {
    expect(passedAcross(walker, [walker, actor('a2', CREW, 0.5, [[0, 'base']])], { motion: 'calm' }).map((b) => b.id)).toEqual(['a2']);
    expect(passedAcross(walker, [walker, actor('a2', CREW, 0.95, [[0, 'base']])], { motion: 'calm' })).toEqual([]);
    const gone = actor('a2', CREW, 0.5, [[0, 'base']], { exit: { atMs: 50, to: 'none' } });
    expect(passedAcross(walker, [walker, gone], { motion: 'calm' })).toEqual([]);
  });
  it('no walk, no one passed', () => {
    const still = actor('a1', MAN, 0.8, ROBBER);
    expect(passedAcross(still, [still, actor('a2', CREW, 0.5, [[0, 'base']])], { motion: 'calm' })).toEqual([]);
  });
});

describe('walking across, they are drawn walking and face the way they go (KI-844)', () => {
  const walker = actor('a1', MAN, 0.38, ROBBER, { walk: { atMs: 400, ms: 2520, from: 0.637 } });
  it('the walking pose shows while they walk across; held where they stand, it gives way to a standing one', () => {
    const p = scene([walker]);
    const drawn = posesDrawn([p]);
    const kept = stillWhenStanding(p, SCENE_MS, { drawn, has: () => true }).params;
    expect(at(kept, 'a1').poses.map((x) => [x.atMs, x.sprite.split('/').pop()])).toEqual([[0, 'base.png'], [400, 'walk-armed.png'], [2920, 'pointing.png']]);
    // Without the walk the same poses are a walk on the spot, and stand.
    const still = stillWhenStanding(scene([{ ...walker, walk: undefined }]), SCENE_MS, { drawn, has: () => true }).params;
    expect(at(still, 'a1').poses.some((x) => x.sprite.endsWith('walk-armed.png'))).toBe(false);
  });

  it('facing the way they walk from setting off, turning to the people they join as they stop', () => {
    const p = scene([walker, actor('a2', CREW, 0.8, [[0, 'base']])]);
    const r = faceTheAction(p, SCENE_MS, new Set(['a1', 'a2'])).params;
    const a = at(r, 'a1');
    // Walking left (towards the glass), they face left...
    expect(facingAt(a, 1500)).toBe(true);
    // ...and once there, back towards the officer on their right.
    expect(facingAt(a, SCENE_MS - 1)).toBe(false);
    // Walking right, they face right throughout.
    const right = scene([actor('a1', MAN, 0.637, ROBBER, { walk: { atMs: 400, ms: 2520, from: 0.38 } }), actor('a2', CREW, 0.8, [[0, 'base']])]);
    const b = at(faceTheAction(right, SCENE_MS, new Set(['a1', 'a2'])).params, 'a1');
    expect(facingAt(b, 1500)).toBe(false);
    expect(facingAt(b, SCENE_MS - 1)).toBe(false);
  });
});
