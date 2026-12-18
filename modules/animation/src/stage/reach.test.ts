import { RENDER_LIMITS, RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import type { PlannedScene } from './plan.ts';
import { REACH_UP, TAKE_REACH, TAKE_STAND, TAKE_WALK_PACE, beyondReach, handsOn, leftOutOfReach, reachOf, walksToTake } from './reach.ts';
import { FRAME_ASPECT } from './rules.ts';
import { WALK_MIN_MS } from './walking.ts';

/**
 * TAKE-1 (KI-861): no one takes up a thing out of reach. Story 1's masked man took up the sack of cash the last shot
 * left on the table 2.2 of his own heights away (SH066): the sack vanished from the table as his drawing changed to
 * one shoving cash into a sack.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const SACK = 'cast/props/sack-of-cash.png';
const BOXES = 'cast/props/decoy-plastic-box.png';
const TRAY = 'cast/props/gripen-tray.png';
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: sprite(who) }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'here' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
/** A prop on the floor line, keyed at `atMs`. */
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [{ atMs, x, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
/** One left where it is until someone takes it up at `t`, then in their hands (prop-cuts.ts objectsKept, KI-809). */
const takenAt = (id: string, what: string, x: number, t: number, o: Partial<StageProp> = {}): StageProp =>
  prop(id, what, x, 0, {
    keys: [
      { atMs: 0, x, y: 0.9, rotation: 0 },
      { atMs: t - 1, x, y: 0.9, rotation: 0 },
      { atMs: t, x, y: 0.9, rotation: 0, scale: 0 },
    ],
    ...o,
  });
const scene = (actors: StageActor[], props: StageProp[]) =>
  RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...{} });
const MS = 4000;
/** Someone drawn standing until `t`, then holding a sack. */
const taker = (x: number, t: number, o: Partial<StageActor> = {}) => actor('r1', 'masked-man', x, { poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: t, sprite: sprite('masked-man', 'holding-sack') }], ...o });
/** Story 1's air-force officer, offering the tray from `t`. */
const officer = (x: number, t: number) => actor('o1', 'air-force-officer', x, { height: 0.58, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'shrug') }, { atMs: t, sprite: sprite('air-force-officer', 'offering-tray') }] });
/** Their heights from x to y (frame widths). */
const heights = (dx: number, h = 0.5) => (dx * FRAME_ASPECT) / h;

describe('how far a thing is from someone taking it up or setting it down (KI-861)', () => {
  it('across: from their middle to its near edge, in their own heights; up or down: beyond the span their arms reach', () => {
    const a = actor('r1', 'masked-man', 0.3);
    expect(reachOf(a, 0, { height: 0.1, sprite: SACK }, { x: 0.7, y: 0.9 }).across).toBeCloseTo(heights(0.4), 3);
    // Its near edge: a thing twice as wide as tall, 0.1 of the frame tall.
    expect(reachOf(a, 0, { height: 0.1, sprite: SACK }, { x: 0.7, y: 0.9 }, () => 2).across).toBeCloseTo(heights(0.4 - 0.1 / FRAME_ASPECT), 3);
    expect(reachOf(a, 0, { height: 0.1, sprite: SACK }, { x: 0.7, y: 0.9 }).upDown).toBe(0);
    // On a shelf wholly above their raised arms: out of reach up.
    const high = 0.95 - REACH_UP * 0.5 - 0.1;
    expect(reachOf(a, 0, { height: 0.1, sprite: SACK }, { x: 0.3, y: high }).upDown).toBeCloseTo(0.05 / 0.5, 3);
    expect(beyondReach(reachOf(a, 0, { height: 0.1, sprite: SACK }, { x: 0.3, y: high }))).toBe(true);
    // Where they are then: on a walk across, part of the way.
    const walker = { ...a, x: 0.7, walk: { atMs: 1000, ms: 1000, from: 0.3 } };
    expect(reachOf(walker, 1500, { height: 0.1, sprite: SACK }, { x: 0.7, y: 0.9 }).across).toBeCloseTo(heights(0.2), 3);
    expect(reachOf(walker, 2000, { height: 0.1, sprite: SACK }, { x: 0.7, y: 0.9 }).across).toBe(0);
  });

  it(`a take: the thing goes to nothing as someone is first drawn holding one like it; out of reach beyond ${TAKE_REACH} of their heights`, () => {
    // Story 1's SH066: 2.2 of his heights off.
    const far = scene([taker(0.388, 400, { height: 0.15 })], [takenAt('kept1', SACK, 0.573, 400)]);
    expect(handsOn(far, MS)).toEqual([{ prop: 0, key: 1, who: 'r1', atMs: 400, way: 'take', across: expect.closeTo(heights(0.185, 0.15), 3), upDown: 0, out: true }]);
    // SH125's officer, a third of his height off: within reach.
    const near = scene([officer(0.716, 1560)], [takenAt('kept1', TRAY, 0.828, 1560)]);
    expect(handsOn(near, MS).map((h) => [h.way, h.out])).toEqual([['take', false]]);
    // No one drawn holding one then: no take (a blink, BLINK's to count).
    expect(handsOn(scene([actor('r1', 'masked-man', 0.3)], [takenAt('kept1', SACK, 0.7, 400)]), MS)).toEqual([]);
    // One already holding theirs is not the taker where someone is first drawn holding one then.
    const theirs = actor('r2', 'masked-man-2', 0.69, { poses: [{ atMs: 0, sprite: sprite('masked-man-2', 'holding-sack') }] });
    expect(handsOn(scene([theirs, taker(0.3, 400)], [takenAt('kept1', SACK, 0.7, 400)]), MS).map((h) => [h.who, h.out])).toEqual([['r1', true]]);
    // Of two first drawn holding one then, the nearer.
    expect(handsOn(scene([taker(0.3, 400), actor('r2', 'masked-man-2', 0.65, { poses: [{ atMs: 0, sprite: sprite('masked-man-2') }, { atMs: 400, sprite: sprite('masked-man-2', 'holding-sack') }] })], [takenAt('kept1', SACK, 0.7, 400)]), MS).map((h) => [h.who, h.out])).toEqual([['r2', false]]);
    // One off the set (out of the picture) is no one's to take up from there.
    expect(handsOn(scene([taker(0.3, 400)], [takenAt('kept1', SACK, 1.2, 400)]), MS)).toEqual([]);
    // Shrinking away over more than two frames is a tween, not a take.
    const shrinks = prop('p1', SACK, 0.7, 0, { keys: [{ atMs: 0, x: 0.7, y: 0.9, rotation: 0 }, { atMs: 400, x: 0.7, y: 0.9, rotation: 0, scale: 0 }] });
    expect(handsOn(scene([taker(0.3, 400)], [shrinks]), MS)).toEqual([]);
  });

  it('a set-down: it comes on as someone drawn holding one until then is not from then; copies set down side by side reach on from the nearest', () => {
    const crouch = actor('m1', 'mechanic', 0.5, { height: 0.13, y: 0.76, poses: [{ atMs: 0, sprite: sprite('mechanic', 'carrying-two-boxes') }, { atMs: 600, sprite: sprite('mechanic', 'crouch-back') }] });
    // Story 1's SH003: two boxes set down side by side, 0.53 and 0.79 of his heights off. One reach.
    const box = (id: string, x: number) => prop(id, BOXES, x, 600, { height: 0.02, keys: [{ atMs: 600, x, y: 0.75, rotation: 0 }] });
    const pair = scene([crouch], [box('p1', 0.553), box('p2', 0.572)]);
    const set = handsOn(pair, MS, { aspect: () => 2.5 });
    expect(set.map((h) => [h.prop, h.way, h.across > TAKE_REACH, h.out])).toEqual([
      [0, 'set', false, false],
      [1, 'set', true, false],
    ]);
    // A third far across the floor is not one of them.
    const three = scene([crouch], [box('p1', 0.553), box('p2', 0.572), box('p3', 0.9)]);
    expect(handsOn(three, MS, { aspect: () => 2.5 }).map((h) => [h.prop, h.out])).toEqual([
      [0, false],
      [1, false],
      [2, true],
    ]);
    // A large object is in no one's hands: never taken up or set down.
    expect(handsOn(pair, MS, { aspect: () => 2.5, large: (s) => s === BOXES })).toEqual([]);
    // Set down on the floor well below their feet (a floor below theirs): out of reach down.
    expect(handsOn(scene([crouch], [box('p1', 0.5), prop('p2', BOXES, 0.5, 600, { height: 0.02, keys: [{ atMs: 600, x: 0.5, y: 0.95, rotation: 0 }] })]), MS).map((h) => [h.prop, h.upDown > 0])).toEqual([
      [0, false],
      [1, true],
    ]);
    // Coming on from nothing mid-shot (its first key unseen), within two frames: a set-down then.
    const carrier = actor('m1', 'mechanic', 0.1, { poses: [{ atMs: 0, sprite: sprite('mechanic', 'carrying-two-boxes') }, { atMs: 600, sprite: sprite('mechanic') }] });
    const fromNothing = prop('p1', BOXES, 0.8, 0, { keys: [{ atMs: 0, x: 0.8, y: 0.9, rotation: 0, scale: 0 }, { atMs: 599, x: 0.8, y: 0.9, rotation: 0, scale: 0 }, { atMs: 600, x: 0.8, y: 0.9, rotation: 0 }] });
    expect(handsOn(scene([carrier], [fromNothing]), MS).map((h) => [h.way, h.who, h.atMs, h.out])).toEqual([['set', 'm1', 600, true]]);
    // Of two drawn holding one until then, the one not holding one from then sets it down, though further off.
    const keeps = actor('m2', 'mechanic-2', 0.75, { poses: [{ atMs: 0, sprite: sprite('mechanic-2', 'carrying-two-boxes') }] });
    expect(handsOn(scene([carrier, keeps], [fromNothing]), MS).map((h) => [h.who, h.out])).toEqual([['m1', true]]);
    // Off the set: no one's set-down.
    expect(handsOn(scene([carrier], [prop('p1', BOXES, 1.2, 600)]), MS)).toEqual([]);
  });

  it('the continuity check counts each out of reach once (REACH)', () => {
    const shot = (p: RenderStageParams): ContinuityScene => ({ id: 'SH066', template: 'stage', startMs: 0, endMs: MS, params: p });
    const reach = (p: RenderStageParams) => continuityFlags([shot(p)]).filter((f) => f.kind === 'REACH');
    expect(reach(scene([taker(0.388, 400, { height: 0.15 })], [takenAt('kept1', SACK, 0.573, 400)])).map((f) => f.detail)).toEqual(['REACH SH066 object sack-of-cash: taken up by masked-man at 400 ms 2.19 of their heights from them']);
    expect(reach(scene([officer(0.716, 1560)], [takenAt('kept1', TRAY, 0.828, 1560)]))).toEqual([]);
    // Two copies taken up together far off: once, the nearer.
    const both = scene([actor('r1', 'masked-man', 0.1, { poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 400, sprite: sprite('masked-man', 'lifting-the-sacks') }] })], [takenAt('kept1', SACK, 0.7, 400), takenAt('kept2', SACK, 0.8, 400)]);
    expect(reach(both).map((f) => f.detail)).toEqual([`REACH SH066 object sack-of-cash: taken up by masked-man at 400 ms ${heights(0.6).toFixed(2)} of their heights from them`]);
  });
});

describe('a thing out of reach stays where it is, the taker having their own (KI-861)', () => {
  it('its keys from going to nothing are dropped; one within reach is untouched', () => {
    const far = scene([taker(0.388, 400, { height: 0.15 })], [takenAt('kept1', SACK, 0.573, 400)]);
    const r = leftOutOfReach(far, MS);
    expect(r.params.props[0]!.keys).toEqual([{ atMs: 0, x: 0.573, y: 0.9, rotation: 0 }]);
    expect(r.notes).toEqual(['1 thing(s) out of reach stay where they are, the taker having their own: r1\'s sack-of-cash at 400 ms (2.19 of their heights off) (KI-861)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    expect(handsOn(r.params, MS)).toEqual([]);
    const near = scene([officer(0.716, 1560)], [takenAt('kept1', TRAY, 0.828, 1560)]);
    expect(handsOn(near, MS).map((h) => h.out)).toEqual([false]);
    expect(leftOutOfReach(near, MS)).toEqual({ params: near, notes: [] });
  });

  it('taken up and set down where it was (KI-809): there all through; set down elsewhere: left as it is', () => {
    const until = (backAt: number) =>
      prop('p1', SACK, 0.7, 0, {
        keys: [
          { atMs: 0, x: 0.7, y: 0.9, rotation: 0 },
          { atMs: 399, x: 0.7, y: 0.9, rotation: 0 },
          { atMs: 400, x: 0.7, y: 0.9, rotation: 0, scale: 0 },
          { atMs: 1999, x: 0.7, y: 0.9, rotation: 0, scale: 0 },
          { atMs: 2000, x: backAt, y: 0.9, rotation: 0 },
        ],
      });
    const holder = actor('r1', 'masked-man', 0.1, { poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 400, sprite: sprite('masked-man', 'holding-sack') }, { atMs: 2000, sprite: sprite('masked-man') }] });
    const same = scene([holder], [until(0.7)]);
    expect(leftOutOfReach(same, MS).params.props[0]!.keys).toEqual([{ atMs: 0, x: 0.7, y: 0.9, rotation: 0 }]);
    const elsewhere = scene([holder], [until(0.2)]);
    expect(leftOutOfReach(elsewhere, MS).params).toBe(elsewhere);
  });

  it('a set-down out of reach is counted, not moved: where a thing comes on is the shot staging it', () => {
    const setter = actor('m1', 'mechanic', 0.1, { poses: [{ atMs: 0, sprite: sprite('mechanic', 'carrying-two-boxes') }, { atMs: 600, sprite: sprite('mechanic') }] });
    const p = scene([setter], [prop('p1', BOXES, 0.8, 600)]);
    expect(handsOn(p, MS).map((h) => [h.way, h.out])).toEqual([['set', true]]);
    expect(leftOutOfReach(p, MS).params).toBe(p);
  });
});

describe('someone taking up a thing out of reach walks over to it first, where there is time (KI-861)', () => {
  const WALK = sprite('masked-man', 'walk');
  const o = { walking: (s: string) => (s === sprite('masked-man') ? WALK : null), ok: () => true, passes: () => [] };
  const far = (t: number, x = 0.3) => scene([taker(x, t)], [takenAt('kept1', SACK, 0.7, t)]);

  it(`from where they stand to ${TAKE_STAND[0]} of their heights from it, at ${TAKE_WALK_PACE} of their heights a second, arriving as they take it up, in a walking drawing`, () => {
    const r = walksToTake(far(3000), MS, o);
    const a = r.params.actors[0]!;
    const x = Math.round((0.7 - (TAKE_STAND[0] * 0.5) / FRAME_ASPECT) * 1000) / 1000;
    const ms = Math.round((heights(x - 0.3) / TAKE_WALK_PACE) * 1000);
    expect(a.x).toBe(x);
    expect(a.walk).toEqual({ atMs: 3000 - ms, ms, from: 0.3 });
    expect(a.poses).toEqual([
      { atMs: 0, sprite: sprite('masked-man') },
      { atMs: 3000 - ms, sprite: WALK },
      { atMs: 3000, sprite: sprite('masked-man', 'holding-sack') },
    ]);
    expect(handsOn(r.params, MS).map((h) => h.out)).toEqual([false]);
    expect(r.notes).toEqual([`1 walk(s) over to a thing before taking it up rather than take it out of reach: r1 to the sack-of-cash (${heights(0.4).toFixed(2)} of their heights off) over ${ms} ms (KI-861)`]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // From the other side, to the near side of it.
    expect(walksToTake(scene([taker(0.95, 3000)], [takenAt('kept1', SACK, 0.5, 3000)]), MS, o).params.actors[0]!.x).toBe(Math.round((0.5 + (TAKE_STAND[0] * 0.5) / FRAME_ASPECT) * 1000) / 1000);
  });

  it('quicker where the time is short (up to WALK_PACE, no quicker than WALK_MIN_MS); none where there is no time', () => {
    const quick = walksToTake(far(1200), MS, o).params.actors[0]!;
    expect(quick.walk!.ms).toBeLessThanOrEqual(1200);
    expect(quick.walk!.ms).toBeGreaterThanOrEqual(WALK_MIN_MS);
    // SH066: 400 ms.
    expect(walksToTake(far(400), MS, o).params).toEqual(far(400));
    // Coming on, they walk over only once arrived.
    const late = scene([taker(0.3, 1200, { enter: { atMs: 800, from: 'left' } })], [takenAt('kept1', SACK, 0.7, 1200)]);
    expect(walksToTake(late, MS, o).params).toBe(late);
  });

  it('not without a walking drawing of theirs, nor from a seated drawing, nor where the shot is worse or they pass someone, nor one walking already', () => {
    const f = far(3000);
    expect(walksToTake(f, MS, { ...o, walking: () => null })).toEqual({ params: f, notes: [] });
    const seated = scene([actor('r1', 'masked-man', 0.3, { poses: [{ atMs: 0, sprite: sprite('masked-man', 'seated') }, { atMs: 3000, sprite: sprite('masked-man', 'holding-sack') }] })], [takenAt('kept1', SACK, 0.7, 3000)]);
    expect(walksToTake(seated, MS, { ...o, walking: () => WALK }).notes).toEqual([]);
    // Walking off as they take it up: not drawn holding it on stage, so no take and no walk over.
    expect(walksToTake(scene([taker(0.3, 3000, { exit: { atMs: 3000, to: 'right' } })], [takenAt('kept1', SACK, 0.7, 3000)]), MS, o).notes).toEqual([]);
    expect(walksToTake(far(3000), MS, { ...o, ok: () => false }).notes).toEqual([]);
    expect(walksToTake(far(3000), MS, { ...o, passes: (a, all) => all.filter((y) => y.id !== a.id).concat(a) }).notes).toEqual([]);
    const walking = scene([taker(0.3, 3000, { walk: { atMs: 0, ms: 600, from: 0.2 } })], [takenAt('kept1', SACK, 0.7, 3000)]);
    expect(walksToTake(walking, MS, o).notes).toEqual([]);
    // A pose starting on the way: no room for the walk before it.
    const busy = scene([actor('r1', 'masked-man', 0.3, { poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 2800, sprite: sprite('masked-man', 'pointing') }, { atMs: 3000, sprite: sprite('masked-man', 'holding-sack') }] })], [takenAt('kept1', SACK, 0.7, 3000)]);
    expect(walksToTake(busy, MS, o).notes).toEqual([]);
    // No room for one more pose.
    const full = scene([actor('r1', 'masked-man', 0.3, { poses: [...Array.from({ length: RENDER_LIMITS.stage.maxPoses - 1 }, (_, k) => ({ atMs: k, sprite: sprite('masked-man') })), { atMs: 3000, sprite: sprite('masked-man', 'holding-sack') }] })], [takenAt('kept1', SACK, 0.7, 3000)]);
    expect(walksToTake(full, MS, o).notes).toEqual([]);
    // Out of reach up only: no walk helps.
    const shelf = scene([taker(0.69, 3000)], [takenAt('kept1', SACK, 0.7, 3000, { keys: [{ atMs: 0, x: 0.7, y: 0.1, rotation: 0 }, { atMs: 2999, x: 0.7, y: 0.1, rotation: 0 }, { atMs: 3000, x: 0.7, y: 0.1, rotation: 0, scale: 0 }] })]);
    expect(walksToTake(shelf, MS, o).notes).toEqual([]);
    // Nor out of reach up and far across: under the shelf they are still out of reach.
    const farShelf = scene([taker(0.3, 3000)], [takenAt('kept1', SACK, 0.7, 3000, { keys: [{ atMs: 0, x: 0.7, y: 0.1, rotation: 0 }, { atMs: 2999, x: 0.7, y: 0.1, rotation: 0 }, { atMs: 3000, x: 0.7, y: 0.1, rotation: 0, scale: 0 }] })]);
    expect(handsOn(farShelf, MS).map((h) => [h.across > TAKE_REACH, h.upDown > 0])).toEqual([[true, true]]);
    expect(walksToTake(farShelf, MS, o).notes).toEqual([]);
  });
});

describe('in the scene builder (KI-861)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (...shots: RenderStageParams[]) =>
    buildScenes({ planned: shots.map((p, i) => planned(`SH00${i + 1}`, i * MS, p)), has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', grounded: true, places: { rooms: new Map(), vehicles: new Map() } });
  const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }));
  const officer = (x: number, o: Partial<StageActor> = {}) => actor('o1', 'air-force-officer', x, { enter: { atMs: 0, from: 'none' }, ...o });

  it('the tray left on the desk, taken up 400 ms in from across the room: it stays on the desk, and he has his own', () => {
    const desk = scene([officer(0.2)], [prop('p1', TRAY, 0.7)]);
    const offers = scene([officer(0.2, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer') }, { atMs: 400, sprite: sprite('air-force-officer', 'offering-tray') }] })], []);
    const built = build(desk, offers);
    expect((built.final[1]!.params as RenderStageParams).props.map((x) => [x.id, x.keys.map((k) => [k.atMs, k.x, k.scale ?? 1])])).toEqual([['kept1', [[0, 0.7, 1]]]]);
    expect(built.reports[1]!.notes.join(' ')).toContain('(KI-861)');
    expect(continuityFlags(checked(built)).filter((f) => f.kind === 'REACH')).toEqual([]);
  });

  it('taken up 3 s in, with a walking drawing of his in the story: he walks over to the desk first and takes it up there', () => {
    const aspect = (p: string) => (p.includes('/props/') ? 2 : 0.4);
    const walking = (o: Partial<StageActor> = {}) => buildScenes({
      planned: [
        planned('SH001', 0, scene([officer(0.2, { enter: { atMs: 300, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'walk') }, { atMs: 1500, sprite: sprite('air-force-officer') }] })], [prop('p1', TRAY, 0.7)])),
        planned('SH002', MS, scene([officer(0.2, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer') }, { atMs: 3000, sprite: sprite('air-force-officer', 'offering-tray') }], ...o })], [])),
      ],
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'calm',
      grounded: true,
      spriteAspect: aspect,
      places: { rooms: new Map(), vehicles: new Map() },
    });
    const built = walking();
    const shot = built.final[1]!.params as RenderStageParams;
    const o1 = shot.actors.find((a) => a.id === 'o1')!;
    expect(o1.walk).toEqual({ atMs: expect.any(Number), ms: expect.any(Number), from: expect.closeTo(0.2, 2) });
    expect(o1.walk!.atMs + o1.walk!.ms).toBe(3000);
    expect(o1.poses.map((p) => [p.atMs, p.sprite.split('/').pop()])).toEqual(expect.arrayContaining([[o1.walk!.atMs, 'walk.png'], [3000, 'offering-tray.png']]));
    // Taken up at the desk, within reach: the tray goes as before (KI-809).
    expect(shot.props.map((x) => [x.id, x.keys[x.keys.length - 1]!.atMs, x.keys[x.keys.length - 1]!.scale ?? 1])).toEqual([['kept1', 3000, 0]]);
    expect(handsOn(shot, MS, { aspect }).map((h) => h.out)).toEqual([false]);
    expect(built.reports[1]!.notes.join(' ')).toContain('walk(s) over to a thing before taking it up');
    expect(continuityFlags(checked(built), undefined, undefined, { aspect }).filter((f) => ['REACH', 'GLIDE'].includes(f.kind))).toEqual([]);
  });
});
