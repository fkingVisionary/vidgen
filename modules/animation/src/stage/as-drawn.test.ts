import { RenderStageParams, type StageActor, type StageCameraKey, type StagePose } from '@docengine/core';
import { facingAt, poseIndexAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { actorHalfWidth, drawnReach, holdsEveryoneAt, keepActorsInFrame } from './motion.ts';
import { posesAhead } from './places.ts';
import { headPlaceOf, type PoseHead } from './pose-scale.ts';
import { FRAME_ASPECT, MAX_OVERLAP, halfWidth } from './rules.ts';
import { spaceActors, turnsKeptClear } from './spacing.ts';

/**
 * KI-819: someone standing at a cut within one place still moved sideways at it, by up to 1.8% of the frame in 600
 * random stories: the steps after the spacing measured a pose's sideways move (the head kept in place, KI-735) both
 * ways round, and the poses of the place's later shots from where the person stood in them rather than from their
 * head. Each now measures a drawing where it is drawn.
 */

const COURT = 'cast/sets/set-the-district-court.png';
const OFFICE = 'cast/sets/set-the-police-office.png';
const sprite = (who: string, name = 'base') => `cast/characters/${who}/${name}.png`;
const pose = (atMs: number, who: string, name = 'base', o: Partial<StagePose> = {}): StagePose => ({ atMs, sprite: sprite(who, name), ...o });
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [pose(0, who)],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const key = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const scene = (background: string, actors: StageActor[], keys: StageCameraKey[] = [key(0)]) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys }, effects: [] });

// The officer's wide shrug has his head 0.0765 of his height behind its middle (render 4's KI-768 officer).
const HEADS = new Map<string, PoseHead>([
  [sprite('officer', 'shrug'), { x: 0.4, aspect: 0.765 }],
  [sprite('officer'), { x: 0.5, aspect: 0.45 }],
  [sprite('officer', 'lying'), { x: 0.2, aspect: 1.5 }],
  [sprite('reader'), { x: 0.5, aspect: 0.412 }],
  [sprite('reader', 'wide'), { x: 0.5, aspect: 0.9 }],
]);
const shapeOf = (path: string) => HEADS.get(path)?.aspect ?? null;
const headAt = headPlaceOf((path) => HEADS.get(path));
/** How far a pose's sideways move (`dx`, a share of the height) draws a 0.5-tall figure, a share of the frame's width. */
const shift = (dx: number) => (dx * 0.5) / FRAME_ASPECT;
const STANDING = halfWidth({ height: 0.5 });

describe('how far someone’s drawings reach to each side, as drawn (KI-819)', () => {
  it('a pose moved sideways reaches that way only, the way they face; actorHalfWidth reckons it both ways', () => {
    const point = pose(1000, 'clerk', 'point', { dx: 0.2 });
    const a = actor('c', 'clerk', 0.5, { poses: [pose(0, 'clerk'), point] });
    expect(drawnReach({ ...a, poses: [pose(0, 'clerk')] })).toEqual({ l: STANDING, r: STANDING });
    const r = drawnReach(a);
    expect(r.l).toBeCloseTo(STANDING, 9);
    expect(r.r).toBeCloseTo(STANDING + shift(0.2), 9);
    expect(actorHalfWidth(a)).toBeCloseTo(STANDING + shift(0.2), 9);
    // Facing the other way, mirrored.
    const flipped = drawnReach({ ...a, flip: true });
    expect([flipped.l, flipped.r].map((v) => Math.round(v * 1e9))).toEqual([STANDING + shift(0.2), STANDING].map((v) => Math.round(v * 1e9)));
  });

  it('a pose they turn round in counts both ways round; a turn before it, only the way they face from it', () => {
    const a = actor('c', 'clerk', 0.5, { poses: [pose(0, 'clerk'), pose(1000, 'clerk', 'point', { dx: 0.2 })] });
    const turning = drawnReach({ ...a, turns: [2000] });
    expect(turning.l).toBeCloseTo(STANDING + shift(0.2), 9);
    expect(turning.r).toBeCloseTo(STANDING + shift(0.2), 9);
    const before = drawnReach({ ...a, turns: [500] });
    expect(before.l).toBeCloseTo(STANDING + shift(0.2), 9);
    expect(before.r).toBeCloseTo(STANDING, 9);
  });

  it('each drawing as wide as its picture at its size, never narrower than a standing figure', () => {
    const aspect = (path: string) => (path.includes('wide') ? 1 : 0.3);
    const narrow = drawnReach(actor('c', 'clerk', 0.5), aspect);
    expect(narrow).toEqual({ l: STANDING, r: STANDING });
    const big = drawnReach(actor('c', 'clerk', 0.5, { poses: [pose(0, 'clerk', 'wide', { scale: 1.2 })] }), aspect);
    expect(big.l).toBeCloseTo((0.5 * 1.2) / FRAME_ASPECT / 2, 9);
    expect(big.r).toBeCloseTo((0.5 * 1.2) / FRAME_ASPECT / 2, 9);
  });

  it('no one is moved off the edge for room their pose is not drawn in; a pose drawn toward the edge is', () => {
    const margin = 0.03;
    // Drawn to the left of where they stand: right of where a pose's move reckoned both ways would let them stand.
    const x = Math.round((1 - (STANDING - shift(0.2)) - margin - 0.002) * 1000) / 1000;
    expect(x + STANDING + shift(0.2) + margin).toBeGreaterThan(1);
    const left = scene(COURT, [actor('c', 'clerk', x, { poses: [pose(0, 'clerk', 'point', { dx: -0.2 })] })]);
    expect(keepActorsInFrame(left, shapeOf).params.actors[0]!.x).toBe(x);
    // Drawn to the right: moved in until it is whole within the margin.
    const right = scene(COURT, [actor('c', 'clerk', x, { poses: [pose(0, 'clerk', 'point', { dx: 0.2 })] })]);
    const moved = keepActorsInFrame(right, shapeOf).params.actors[0]!.x;
    expect(moved).toBeLessThan(x);
    expect(moved + STANDING + shift(0.2) + margin).toBeLessThanOrEqual(1 + 1e-3);
  });
});

describe('a camera holds someone where they are drawn, the way they face then (KI-819)', () => {
  // A window 0.625 wide aimed right of the middle: its left edge past where the pose would reach drawn to the left.
  const keys = [key(0, 1.6, 0.18, 0.18)];
  const point = pose(0, 'clerk', 'point', { dx: 0.2 });
  const p = (o: Partial<StageActor>) => scene(COURT, [actor('c', 'clerk', 0.5, { poses: [point], ...o })], keys);

  it('a pose moved sideways is held where it is drawn: not as wide both ways', () => {
    const left = 0.5 + 0.18 - 0.5 / 1.6;
    expect(0.5 + shift(0.2) - STANDING - 0.03).toBeGreaterThan(left);
    expect(0.5 - shift(0.2) - STANDING - 0.03).toBeLessThan(left);
    expect(holdsEveryoneAt(p({}), 1000)).toBe(true);
    // Facing the other way, the drawing is moved to the left: cut off.
    expect(holdsEveryoneAt(p({ flip: true }), 1000)).toBe(false);
  });

  it('turning round in it, held before the turn, not after', () => {
    expect(holdsEveryoneAt(p({ turns: [2000] }), 1000)).toBe(true);
    expect(holdsEveryoneAt(p({ turns: [2000] }), 3000)).toBe(false);
  });
});

describe('the poses of a place’s later shots, from the head (KI-819)', () => {
  const p = scene(COURT, [actor('o', 'officer', 0.5, { poses: [pose(0, 'officer', 'shrug')] })]);
  const officer = (poses: StagePose[], o: Partial<StageActor> = {}) => scene(COURT, [actor('x', 'officer', 0.5, { poses, ...o })]);
  // His base pose drawn with its head (its middle) where the shrug's head is: 0.0765 of his height behind it.
  const kept = pose(2000, 'officer', 'base', { dx: -0.0765 });

  it('each later pose is reckoned by how far it is drawn from the head, not from where they stand in its shot', () => {
    const later = [officer([pose(0, 'officer', 'shrug'), kept])];
    // As they stand there: the base pose looks moved, the shrug not.
    expect(posesAhead(p, later).get('o')!.map((q) => q.dx)).toEqual([undefined, -0.0765]);
    // From the head: the shrug is drawn 0.0765 from it, the base pose on it.
    const [shrug, base] = posesAhead(p, later, headAt).get('o')!;
    expect(shrug!.dx).toBeCloseTo(0.0765, 9);
    expect(base!.dx).toBeCloseTo(0, 9);
  });

  it('as the staging will face them: turned to the later shot’s group, a pose shown across the turn counts both ways round about the head', () => {
    // The reader on his left in the later shot: he opens it facing right, as he ends this one, and turns to them a
    // moment in, keeping his head (KI-735): the shrug drawn 0.0765 of his height from it, then as far the other way.
    const later = [scene(COURT, [actor('r', 'reader', 0.3), actor('x', 'officer', 0.5, { poses: [pose(0, 'officer', 'shrug')] })])];
    expect(posesAhead(p, later, headAt).get('o')!.map((q) => q.dx)).toEqual([expect.closeTo(0.0765, 9), expect.closeTo(-0.0765, 9)]);
    // A pose that starts after the turn, only the way he faces from it (its head kept on the base pose's, as the later
    // shot is prepared: withHeadsKept).
    const after = [scene(COURT, [actor('r', 'reader', 0.3), actor('x', 'officer', 0.5, { poses: [pose(0, 'officer'), pose(2000, 'officer', 'shrug', { dx: 0.0765 })] })])];
    expect(posesAhead(p, after, headAt).get('o')!.map((q) => [q.sprite, q.dx])).toEqual([
      [sprite('officer'), expect.closeTo(0, 9)],
      [sprite('officer'), expect.closeTo(0, 9)],
      [sprite('officer', 'shrug'), expect.closeTo(-0.0765, 9)],
    ]);
  });

  it('someone already here whom this shot turns to its group opens the next facing them: reckoned as the spacing measures them now', () => {
    // Held at the cut facing right, the reader on his left: this shot turns him to them a moment in, keeping his head
    // (faceTheAction, KI-735), so the shrug is drawn 0.0765 of his height the other side of it; the next shot, alone,
    // keeps him so. The spacing measures him facing right, as he stands at the cut: -0.0765.
    const here = scene(COURT, [actor('r', 'reader', 0.3), actor('o', 'officer', 0.5, { poses: [pose(0, 'officer', 'shrug')] })]);
    const later = [officer([pose(0, 'officer', 'shrug')])];
    expect(posesAhead(here, later, headAt, { held: new Set(['o']) }).get('o')!.map((q) => q.dx)).toEqual([expect.closeTo(-0.0765, 9)]);
    // New here, the staging faces him left from the first frame: reckoned toward that way (the spacing measures him
    // both ways round), the shrug where it is drawn here.
    expect(posesAhead(here, later, headAt).get('o')!.map((q) => q.dx)).toEqual([expect.closeTo(0.0765, 9)]);
  });

  it('not turned where the staging will not turn them: alone there, or seated through it; the plan’s own facing gives way to it', () => {
    // A turn the plan has him make alone in the later shot: the staging keeps him facing as he came on (faceTheAction).
    const alone = [officer([pose(0, 'officer', 'shrug'), pose(300, 'officer', 'shrug', { dx: 0.153 })], { turns: [300] })];
    expect(posesAhead(p, alone, headAt).get('o')!.map((q) => q.dx)).toEqual([expect.closeTo(0.0765, 9), expect.closeTo(0.0765, 9)]);
    // Seated all through it, the reader on his left: not turned round (his chair would turn with him, SYS-1g).
    const reader = [scene(COURT, [actor('r', 'reader', 0.3), actor('x', 'officer', 0.5, { poses: [pose(0, 'officer', 'shrug')] })])];
    const seated = (path: string) => path.endsWith('shrug.png');
    expect(posesAhead(p, reader, headAt, { seated }).get('o')!.map((q) => q.dx)).toEqual([expect.closeTo(0.0765, 9)]);
  });

  it('toward the way they face as the later shots open: a shot that faces them the other way has the same poses mirrored', () => {
    const later = [officer([pose(0, 'officer', 'shrug'), kept], { flip: true })];
    // Facing left, his base pose is drawn on the head and the shrug 0.0765 of his height from it toward the way he faces.
    const [shrug, base] = posesAhead(p, later, headAt).get('o')!;
    expect(shrug!.dx).toBeCloseTo(0.0765, 9);
    expect(base!.dx).toBeCloseTo(0, 9);
  });

  it('a shot that opens on them lying and stands them up moves the head the shots after keep: their poses are drawn that much further', () => {
    // Lying, the head is the drawing's middle; stood up in the shrug, it is 0.0765 of his height behind it, and the
    // shot after keeps it there: his base pose then has its middle (its head) there, as far from the head here.
    const later = [officer([pose(0, 'officer', 'lying'), pose(1500, 'officer', 'shrug')]), officer([pose(0, 'officer', 'base')])];
    const poses = posesAhead(p, later, headAt).get('o')!;
    expect(poses).toHaveLength(3);
    expect(poses[1]!.dx ?? 0).toBeCloseTo(0, 9);
    expect(poses[2]!.dx).toBeCloseTo(-0.0765, 9);
    // In the shrug again, drawn where it was before he lay down: on the head here, as it was.
    const again = posesAhead(p, [later[0]!, officer([pose(0, 'officer', 'shrug')])], headAt).get('o')!;
    expect(again[2]!.dx).toBeCloseTo(0, 9);
  });

  it('followed through one shot of the place without them, not two; cutaways between forget no one', () => {
    const without = scene(COURT, []);
    const back = officer([pose(0, 'officer', 'lying')]);
    const office = scene(OFFICE, [actor('y', 'officer', 0.5, { poses: [pose(0, 'officer', 'base')] })]);
    expect(posesAhead(p, [without, office, back]).get('o')!.map((q) => q.sprite)).toEqual([sprite('officer', 'lying')]);
    expect(posesAhead(p, [without, without, back]).get('o')).toBeUndefined();
  });
});

describe('someone new to the place given room for a later pose once (KI-819)', () => {
  // The reader beside the officer in his shrug, as near as the overlap rule allows by the shrug's own width.
  const shrugHalf = (0.5 * 0.765) / FRAME_ASPECT / 2;
  const readerHalf = (0.5 * 0.412) / FRAME_ASPECT / 2;
  const x = 0.3 + readerHalf + shrugHalf - 2 * MAX_OVERLAP * readerHalf + 0.002;
  const p = scene(COURT, [actor('r', 'reader', 0.3), actor('o', 'officer', x, { poses: [pose(0, 'officer', 'shrug')] })]);
  const space = (later: ReadonlyMap<string, readonly StagePose[]>) => spaceActors(p, shapeOf, undefined, undefined, new Set(), undefined, later, false, undefined, [], headAt);

  it('in the same pose in the shots after, drawn where it is here: no further than it, either way round', () => {
    // Story 1's seated colleague in the newsroom: reckoned as far from the head either way, and the head as far from
    // where they stand either way, given 3% of the frame more each side and stood in a desk.
    const later = posesAhead(p, [scene(COURT, [actor('o2', 'officer', x, { poses: [pose(0, 'officer', 'shrug')] })])], headAt);
    expect(later.get('o')!.map((q) => q.dx)).toEqual([expect.closeTo(0.0765, 9)]);
    expect(space(later)).toEqual({ params: p, notes: [] });
  });

  it('a later pose wider than any here still gets its room', () => {
    const later = posesAhead(p, [scene(COURT, [actor('o2', 'officer', x, { poses: [pose(0, 'officer', 'shrug'), pose(900, 'officer', 'lying')] })])], headAt);
    const { params, notes } = space(later);
    expect(notes[0]).toMatch(/spread by their drawings/);
    expect(params.actors[1]!.x - params.actors[0]!.x).toBeGreaterThan(x - 0.3 + 0.05);
  });
});

describe('a turn kept clear of the room a neighbour’s later poses need (KI-819)', () => {
  // The officer turns at 300 to the reader, his head kept: the drawing swings 0.043 of the frame toward them.
  const turning = actor('o', 'officer', 0.537, { poses: [pose(0, 'officer', 'shrug'), pose(300, 'officer', 'shrug', { dx: 0.153 })], turns: [300] });
  const p = scene(COURT, [actor('r', 'reader', 0.3), turning]);
  const head = (a: StageActor, ms: number) => a.x + headAt({ height: a.height, flip: facingAt(a, ms) }, a.poses[poseIndexAt(a.poses, ms)]!);

  it('with room for the reader as they stand now, the turn keeps the head where it was', () => {
    const r = turnsKeptClear(p, shapeOf);
    expect(r).toEqual({ params: p, notes: [] });
    expect(head(turning, 300)).toBeCloseTo(head(turning, 299), 6);
  });

  it('the reader spreading their arms in a later shot of the place: the turn gives up as much of the head’s place as that room asks', () => {
    const later = new Map([['r', [pose(0, 'reader', 'wide')]]]);
    const { params, notes } = turnsKeptClear(p, shapeOf, later, headAt);
    const o = params.actors[1]!;
    expect(notes).toEqual(['1 person(s) turning round moved their head a little, not to reach into the person beside them (KI-768)']);
    const moved = head(o, 300) - head(o, 299);
    expect(moved).toBeGreaterThan(0.02);
    expect(moved).toBeLessThan(shift(0.153));
    // The turned drawing's left edge is no further into the reader's widest pose than the rule allows.
    const mine = { c: o.x + shift(-(o.poses[1]!.dx ?? 0)), half: (0.5 * 0.765) / FRAME_ASPECT / 2 };
    const theirs = { r: 0.3 + (0.5 * 0.9) / FRAME_ASPECT / 2, w: (0.5 * 0.412) / FRAME_ASPECT };
    expect(theirs.r - (mine.c - mine.half)).toBeLessThanOrEqual(MAX_OVERLAP * Math.min(2 * mine.half, theirs.w) + 1e-3);
  });
});
