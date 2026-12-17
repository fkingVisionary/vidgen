import { RenderStageParams, type StageActor, type StageCameraKey, type StagePose } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { joinCut, type JoinOpts } from './build.ts';
import { actorHalfWidth, boxToHoldAt, drawnReach, heldShortAt, heldShortSides, heldWorseAt, holdsEveryoneAt, keepActorsInFrame } from './motion.ts';
import { FRAME_ASPECT, halfWidth } from './rules.ts';

/**
 * KI-820: a camera eased clear of the narrator's corner held someone 0.4% of the set short of the margin keepActorsInFrame
 * keeps (story 1's SH015: an officer holding a paper at the right of the frame), and in 900 random stories a later framing
 * left a clerk out of the picture altogether for 3.6 s. Two causes. The framing measured a narrow pose moved sideways
 * (the head kept in place) narrower than the check of what it must hold: one floored each pose at the standing figure
 * after its move, the other before it; and the check drew no pose at its scale. And a change of camera was held only to
 * holding where the shot held: a frame a hair short of its margin let through a framing that left someone out.
 */

const COURT = 'cast/sets/set-the-district-court.png';
const sprite = (who: string, name = 'base') => `cast/characters/${who}/${name}.png`;
const pose = (atMs: number, who: string, name = 'base', o: Partial<StagePose> = {}): StagePose => ({ atMs, sprite: sprite(who, name), ...o });
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [pose(0, who)],
  x,
  y: 0.8,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const here = (a: StageActor): StageActor => ({ ...a, enter: { atMs: 0, from: 'here' } });
const key = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const scene = (actors: StageActor[], keys: StageCameraKey[] = [key(0)]) =>
  RenderStageParams.parse({ set: { background: COURT, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys }, effects: [] });
const MS = 4000;
const FRAMES = Array.from({ length: 120 }, (_, f) => (f * 1000) / 30);
/** The pictures' shapes: a narrow paper-holding pose, a pointing one, and the standing figure's own. */
const aspect = (path: string) => (path.includes('paper') ? 0.485 : path.includes('point') ? 0.6 : 0.5);
const STANDING = halfWidth({ height: 0.5 });
const shift = (dx: number, h = 0.5) => (Math.abs(dx) * h) / FRAME_ASPECT;

describe("one measure of a pose's width (KI-820)", () => {
  it('a pose narrower than the standing figure is floored at it before its move, wherever it is measured', () => {
    const paper = actor('o', 'officer', 0.5, { poses: [pose(0, 'officer', 'paper', { dx: -0.1 })] });
    // The framing's width: the standing figure, then the move (before: the narrow drawing, then the move).
    expect(actorHalfWidth(paper, aspect)).toBeCloseTo(STANDING + shift(0.1), 9);
    // Never less than the drawing reaches as drawn, either side.
    const reach = drawnReach(paper, aspect);
    expect(actorHalfWidth(paper, aspect)).toBeGreaterThanOrEqual(Math.max(reach.l, reach.r) - 1e-12);
    // What the camera must hold reaches as far, the way it is drawn.
    const box = boxToHoldAt(scene([paper]), 1000, aspect)!;
    expect(box.figures.lo).toBeCloseTo(0.5 - STANDING - shift(0.1), 9);
    expect(box.figures.hi).toBeCloseTo(0.5 + STANDING - shift(0.1), 9);
  });

  it('a pose drawn at a larger scale is as wide and as tall as it is drawn, in the framing and in what it must hold', () => {
    const big = actor('o', 'officer', 0.5, { poses: [pose(0, 'officer', 'point', { scale: 1.13 })] });
    const wide = (0.5 * 0.6 * 1.13) / FRAME_ASPECT / 2;
    expect(actorHalfWidth(big, aspect)).toBeCloseTo(wide, 9);
    const box = boxToHoldAt(scene([big]), 1000, aspect)!;
    expect(box.figures.hi - box.figures.lo).toBeCloseTo(2 * wide, 9);
    // Its head 1.13 of the figure's height above its feet (before: its height alone).
    expect(box.figures.top).toBeCloseTo(0.8 - 0.5 * 1.13, 9);
    expect(box.top).toBeCloseTo(0.8 - 0.5 * 1.13 - 0.02, 9);
  });

  it("keepActorsInFrame's window holds what the check asks of it: story 1's SH015 officer, holding a paper at the right of the frame", () => {
    const officer = actor('o', 'officer', 0.791, { height: 0.58, y: 0.95, flip: true, poses: [pose(0, 'officer', 'paper', { dx: -0.043 })] });
    const shot = scene([actor('c', 'crew', 0.3, { height: 0.58, y: 0.95 }), officer], [key(0, 1.26, 0.024)]);
    const kept = keepActorsInFrame(shot, aspect).params;
    for (const ms of FRAMES) expect(heldShortAt(kept, ms, aspect), `${ms} ms`).toBe(0);
  });

  it('a figure drawn taller at its scale is held from its head, not cut at the top', () => {
    const tall = actor('o', 'officer', 0.5, { y: 0.95, height: 0.6, poses: [pose(0, 'officer', 'point', { scale: 1.13 })] });
    const kept = keepActorsInFrame(scene([tall], [key(0, 1.4, 0, 0.1)]), aspect).params;
    for (const ms of FRAMES) expect(heldShortAt(kept, ms, aspect), `${ms} ms`).toBe(0);
  });
});

describe('a change of camera leaves no one further out of the picture than they were (heldWorseAt, KI-820)', () => {
  const two = (keys: StageCameraKey[]) => scene([actor('c', 'clerk', 0.3), actor('j', 'judge', 0.7)], keys);
  // At zoom 1.4 this framing shows the set from 0.196: the clerk's margin starts at 0.193, a hair (0.3%) outside it.
  const hairShort = two([key(0, 1.4, 0.053)]);

  it('how far short of holding someone a camera falls, side by side', () => {
    const [l, r, t, b] = heldShortSides(hairShort, 1000);
    expect(l).toBeGreaterThan(0.002);
    expect(l).toBeLessThan(0.004);
    expect([r, t, b]).toEqual([0, 0, 0]);
    expect(holdsEveryoneAt(hairShort, 1000)).toBe(false);
  });

  it('a frame a hair short is no licence to leave someone out', () => {
    // Zoomed in on the judge: the clerk wholly out.
    const onJudge = two([key(0, 1.667, 0.199)]);
    expect(heldWorseAt(hairShort, onJudge, 1000)).toBe(true);
    // No further out than they were (within 0.1% of the set): as good.
    expect(heldWorseAt(hairShort, two([key(0, 1.4, 0.0535)]), 1000)).toBe(false);
    expect(heldWorseAt(hairShort, two([key(0, 1.4, 0.055)]), 1000)).toBe(true);
  });

  it('each person by themself: someone already cut excuses no one else', () => {
    const at = (x: number) => scene([actor('c', 'clerk', 0.3), actor('j', 'judge', 0.8)], [key(0, 1.4, x)]);
    // The judge at 0.8 is 5% of the set short on the right; moved right, the camera holds them and cuts the clerk on
    // the left by 1%. Less short over all, and still worse: the clerk was held.
    const [before, after] = [at(0), at(0.06)];
    expect(heldShortAt(before, 1000)).toBeGreaterThan(heldShortAt(after, 1000));
    expect(heldShortAt(after, 1000)).toBeGreaterThan(0);
    expect(heldWorseAt(before, after, 1000)).toBe(true);
    // And back: the judge cut again, who was held.
    expect(heldWorseAt(after, before, 1000)).toBe(true);
    expect(heldWorseAt(before, at(0.001), 1000)).toBe(false);
  });

  it('each side by itself: someone cut at the top is not let go at the side', () => {
    // Close in and looking down: the clerk's head is out at the top (14% of the set short there) through both.
    const at = (x: number) => scene([actor('c', 'clerk', 0.3)], [key(0, 1.8, x, 0.2)]);
    const [before, after] = [at(-0.03), at(-0.01)];
    expect(heldShortSides(before, 1000)[0]).toBe(0);
    expect(heldShortSides(after, 1000)[0]).toBeGreaterThan(0.01);
    expect(heldShortAt(after, 1000)).toBeCloseTo(heldShortAt(before, 1000), 9);
    expect(heldWorseAt(before, after, 1000)).toBe(true);
  });

  it('someone barely in the picture (under a fifth of them inside) is lost no further by leaving them out', () => {
    // The clerk at 0.13 through a framing that shows the set from 0.196: a sliver of them inside.
    const sliver = scene([actor('c', 'clerk', 0.13), actor('j', 'judge', 0.6)], [key(0, 1.4, 0.053)]);
    const out = scene([actor('c', 'clerk', 0.13), actor('j', 'judge', 0.6)], [key(0, 1.5, 0.08)]);
    expect(heldShortAt(sliver, 1000)).toBeGreaterThan(0);
    expect(heldWorseAt(sliver, out, 1000)).toBe(false);
  });

  it('someone on stage only after the change (staying where they walked off) no further out than the shot held those it had', () => {
    const judge = actor('j', 'judge', 0.7);
    // The shot held everyone: someone it now has who is cut is worse.
    const held = scene([judge, actor('c', 'clerk', 0.3, { exit: { atMs: 100, to: 'left' } })], [key(0, 1.4, 0.053)]);
    const stays = scene([judge, actor('c', 'clerk', 0.3)], [key(0, 1.4, 0.053)]);
    expect(heldShortAt({ ...held, actors: [judge] }, 1000)).toBe(0);
    expect(heldWorseAt(held, stays, 1000)).toBe(true);
    // The shot already fell as short on that side of holding another (its own framing, a hair short of the clerk's
    // colleague at their spot): staying is as good.
    const colleague = actor('k', 'clerk', 0.3, { id: 'k' });
    const goes = scene([judge, colleague, actor('c', 'clerk', 0.3, { exit: { atMs: 100, to: 'left' } })], [key(0, 1.4, 0.053)]);
    expect(heldWorseAt(goes, scene([judge, colleague, actor('c', 'clerk', 0.3)], [key(0, 1.4, 0.053)]), 1000)).toBe(false);
    // Further out than that: worse.
    expect(heldWorseAt(goes, scene([judge, colleague, actor('c', 'clerk', 0.27)], [key(0, 1.4, 0.053)]), 1000)).toBe(true);
    // While they are on stage in both, they are held to themselves.
    expect(heldWorseAt(goes, scene([judge, colleague, actor('c', 'clerk', 0.27)], [key(0, 1.4, 0.053)]), 50)).toBe(true);
    expect(heldWorseAt(goes, scene([judge, colleague, actor('c', 'clerk', 0.3)], [key(0, 1.4, 0.053)]), 50)).toBe(false);
  });

  it('a straight cut within one place is not joined on a framing that leaves out someone the next shot held a hair short (random story s2 t75)', () => {
    const opts: JoinOpts = { corner: null, maxHold: 60_000, motion: 'calm' };
    const a = scene([actor('c', 'clerk', 0.3), actor('j', 'judge', 0.7)], [key(0, 1.667, 0.199)]);
    const b = scene([here(actor('c', 'clerk', 0.3)), here(actor('j', 'judge', 0.7))], [key(0, 1.4, 0.053)]);
    const r = joinCut({ params: a, sceneMs: MS }, { params: b, sceneMs: MS }, opts);
    // Whatever the join does, the next shot keeps the clerk as far in as its own camera did, in every frame.
    const next = r?.b?.params ?? b;
    for (const ms of FRAMES) expect(heldWorseAt(b, next, ms), `${ms} ms`).toBe(false);
  });
});
