import { RENDER_LIMITS, RenderStageParams, narratorZone, type NarratorBox, type StageActor, type StageCameraKey, type StagePop, type StagePose, type StageProp } from '@docengine/core';
import { STAGE_MOTION } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes, joinCut, visitBoxes, type JoinOpts } from './build.ts';
import { breaths, openingKeepsPace, paceMs } from './camera-pace.ts';
import { captionHits } from './captions.ts';
import { MAX_CUTAWAYS, SIZE_MIN, continuityFlags, type ContinuityScene } from './continuity.ts';
import { openingFolded, openingsFolded, posesFolded } from './framing.ts';
import { actorHalfWidth, holdsEveryoneAt } from './motion.ts';
import { PRESENTER_ROOM, cornerFrames, joinRoomCut, presenterRoom, type RoomCutJoin, type RoomCutSide } from './narrator.ts';
import { SEEN_MS, keepPosing, keepSizes, posesAhead, posingAfter, sizingAfter } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { ACTOR_HEIGHT, FRAME_ASPECT, MAX_OVERLAP } from './rules.ts';
import { AIR, spaceActors, spacingFaults } from './spacing.ts';

/**
 * KI-760 to KI-764: a cut within one place keeps the picture, and its people's poses, sizes and spots, as they were.
 * Story 1's render 4, rebuilt with the narrator's corner, still jumped the camera at 4 such cuts, drew 11 of the 48
 * people standing through one at another size (by up to 19%), stood a seated judge up for the first frames of the next
 * shot of the court, and moved people whom a wider pose a few shots on had pushed aside; 45 of its shots opened on a
 * frame or a few of a framing or pose they left at once.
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
const here = (a: StageActor): StageActor => ({ ...a, enter: { atMs: 0, from: 'here' } });
/** Someone a test stages popping up as their shot opens, there from its first frame instead (KI-827). */
const opening = (a: StageActor): StageActor => (a.enter.from === 'none' && a.enter.atMs === 0 ? here(a) : a);
const key = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const scene = (background: string, actors: StageActor[], keys: StageCameraKey[] = [key(0)], pops: StagePop[] = []) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops, shapes: [], camera: { keys }, effects: [] });
/** Each shot's length. */
const MS = 4000;
const { snapMs } = STAGE_MOTION;

describe('a shot opens on its first beats, never a jump a few frames in (KI-761)', () => {
  it('a camera key within a snap of the first is the framing the shot opens on: the first key takes it, keeping its own time and ease', () => {
    const keys = [key(0), key(120, 1.2), key(300, 1.5, 0.1, 0.05), key(2000, 1.2)];
    expect(openingFolded(keys)).toEqual([key(0, 1.5, 0.1, 0.05), key(2000, 1.2)]);
    // A key a snap or more after the first is a move.
    const moving = [key(0), key(snapMs, 1.5)];
    expect(openingFolded(moving)).toEqual(moving);
    expect(openingFolded([])).toEqual([]);
  });

  it('a pose within a snap of coming on is the one they come on in: its drawing, sideways move and size, at the time of the pose it replaces', () => {
    expect(posesFolded([pose(0, 'clerk'), pose(100, 'clerk', 'point', { dx: 0.1, scale: 0.9 }), pose(2000, 'clerk', 'seated')], 0)).toEqual([pose(0, 'clerk', 'point', { dx: 0.1, scale: 0.9 }), pose(2000, 'clerk', 'seated')]);
    // Coming on later (walking on at 1000 ms): the pose shown then is the one replaced.
    expect(posesFolded([pose(0, 'clerk'), pose(500, 'clerk', 'kneeling'), pose(1200, 'clerk', 'point')], 1000)).toEqual([pose(0, 'clerk'), pose(500, 'clerk', 'point')]);
    const calm = [pose(0, 'clerk'), pose(snapMs, 'clerk', 'point')];
    expect(posesFolded(calm, 0)).toEqual(calm);
  });

  it('a scene is folded as a whole, each person from when they come on; a scene that opens cleanly is left as it is', () => {
    const p = scene(
      COURT,
      [
        here(actor('j', 'judge', 0.5, { poses: [pose(0, 'judge'), pose(150, 'judge', 'seated'), pose(2400, 'judge', 'gavel')] })),
        actor('c', 'clerk', 0.3, { enter: { atMs: 1000, from: 'left' }, poses: [pose(0, 'clerk'), pose(1200, 'clerk', 'holding-paper')] }),
      ],
      [key(0), key(120, 1.4, 0.1, 0.05), key(2000, 1.2)],
    );
    const r = openingsFolded(p);
    expect(r.params.camera.keys).toEqual([key(0, 1.4, 0.1, 0.05), key(2000, 1.2)]);
    expect(r.params.actors.map((a) => a.poses)).toEqual([
      [pose(0, 'judge', 'seated'), pose(2400, 'judge', 'gavel')],
      [pose(0, 'clerk', 'holding-paper')],
    ]);
    expect(r.notes).toEqual([
      `opens on its first camera beat's framing: a key within ${snapMs} ms of the start made a jump one or a few frames in (KI-761)`,
      `2 person(s) come on in their first pose: a pose within ${snapMs} ms of coming on made a swap a few frames in (KI-761)`,
    ]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    const clean = scene(COURT, [actor('j', 'judge', 0.5)], [key(0), key(1500, 1.3)]);
    expect(openingsFolded(clean)).toEqual({ params: clean, notes: [] });
    expect(openingsFolded(clean).params).toBe(clean);
  });
});

describe('whoever is already standing here at the cut comes on in the pose they were last seen in here (KI-762)', () => {
  /** A place's poses: one person drawn once each, the pose they were last seen in (where: their spot, 0.5 if not given). */
  const posings = (...people: [string, string, number?][]) => new Map(people.map(([who, as, x]) => [who, [{ x: x ?? 0.5, sprite: sprite(who, as) }]]));

  it('a place remembers the pose each person ends a shot in, each copy of a person drawn twice by where it stands (KI-767)', () => {
    const p = scene(COURT, [
      actor('j', 'judge', 0.5, { poses: [pose(0, 'judge'), pose(2000, 'judge', 'seated')] }),
      actor('c2', 'clerk', 0.7, { poses: [pose(0, 'clerk', 'holding-paper')] }),
      actor('c1', 'clerk', 0.3),
    ]);
    const before = posings(['clerk', 'writing'], ['usher', 'standing']);
    expect([...posingAfter(p, before)]).toEqual([
      ['clerk', [{ x: 0.3, sprite: sprite('clerk', 'base') }, { x: 0.7, sprite: sprite('clerk', 'holding-paper') }]],
      ['usher', [{ x: 0.5, sprite: sprite('usher', 'standing') }]],
      ['judge', [{ x: 0.5, sprite: sprite('judge', 'seated') }]],
    ]);
    expect([...posingAfter(p, undefined)].map(([who, as]) => [who, as.length])).toEqual([
      ['clerk', 2],
      ['judge', 1],
    ]);
  });

  it("the drawing's base pose at the cut (the plan's placeholder) becomes the last pose seen; a pose of the shot's own follows a snap after the cut", () => {
    const before = posings(['judge', 'seated'], ['clerk', 'writing']);
    const p = scene(COURT, [
      here(actor('j', 'judge', 0.5, { poses: [pose(0, 'judge', 'base', { dx: 0.05, scale: 1 }), pose(2400, 'judge', 'gavel')] })),
      here(actor('c', 'clerk', 0.3, { poses: [pose(0, 'clerk', 'holding-paper'), pose(3000, 'clerk', 'point')] })),
      actor('n', 'usher', 0.8),
    ]);
    const r = keepPosing(p, new Set(['j', 'c']), before);
    expect(r.params.actors.map((a) => a.poses)).toEqual([
      // The kept pose's size and sideways move are set again for its own picture (withPoseScales, withHeadsKept).
      [pose(0, 'judge', 'seated'), pose(2400, 'judge', 'gavel')],
      [pose(0, 'clerk', 'writing'), pose(snapMs, 'clerk', 'holding-paper'), pose(3000, 'clerk', 'point')],
      [pose(0, 'usher')],
    ]);
    expect(r.params.actors[2]).toBe(p.actors[2]);
    expect(r.notes).toEqual([`2 person(s) already here come on in the pose they were last seen in here (1 of them taking this shot's first pose ${snapMs} ms after the cut) (KI-762)`]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('no room before their next pose, already in that pose, or no one held: the shot keeps its own poses', () => {
    const before = posings(['clerk', 'writing'], ['judge', 'seated']);
    // Their next pose comes less than half a snap after the moved one would.
    const soon = here(actor('c', 'clerk', 0.3, { poses: [pose(0, 'clerk', 'holding-paper'), pose(snapMs + snapMs / 2 - 1, 'clerk', 'point')] }));
    const seated = here(actor('j', 'judge', 0.5, { poses: [pose(0, 'judge', 'seated'), pose(2400, 'judge', 'gavel')] }));
    const p = scene(COURT, [soon, seated]);
    expect(keepPosing(p, new Set(['c', 'j']), before)).toEqual({ params: p, notes: [] });
    expect(keepPosing(p, new Set(), before).params).toBe(p);
    // An opening pose a few frames in is still folded first (KI-761): they are on from the cut.
    const folding = scene(COURT, [here(actor('j', 'judge', 0.5, { poses: [pose(0, 'judge'), pose(150, 'judge', 'seated')] }))]);
    const r = keepPosing(folding, new Set(['j']), before);
    expect(r.params.actors[0]!.poses).toEqual([pose(0, 'judge', 'seated')]);
    expect(r.notes).toEqual([]);
  });

  it('two of one drawing: each comes on in the pose of the one that stood where it stands; one more than stood here is new (KI-767)', () => {
    const twice = scene(COURT, [here(actor('c1', 'clerk', 0.3)), here(actor('c2', 'clerk', 0.7))]);
    const both = new Map([['clerk', [{ x: 0.32, sprite: sprite('clerk', 'writing') }, { x: 0.71, sprite: sprite('clerk', 'holding-paper') }]]]);
    expect(keepPosing(twice, new Set(['c1', 'c2']), both).params.actors.map((a) => a.poses[0]!.sprite)).toEqual([sprite('clerk', 'writing'), sprite('clerk', 'holding-paper')]);
    // One clerk stood here, by where the second now stands: the first is new to the place and keeps the shot's pose.
    const one = keepPosing(twice, new Set(['c1', 'c2']), posings(['clerk', 'writing', 0.75]));
    expect(one.params.actors.map((a) => a.poses[0]!.sprite)).toEqual([sprite('clerk', 'base'), sprite('clerk', 'writing')]);
    expect(one.notes).toEqual(['1 person(s) already here come on in the pose they were last seen in here (KI-762)']);
  });

  it('one the shot staged to come on later takes the pose they come on in when the shot has them come on: a beat timed by a word (KI-818)', () => {
    // Story 1's SH022: an officer still standing at the cut, staged to pop up pushing the door at 1.75 s, kept on from the
    // cut (alreadyHere, which opens them in the pose they come on in and says when the shot has them come on).
    const before = posings(['officer', 'base'], ['clerk', 'writing']);
    const officer = (o: Partial<StageActor> = {}) => here(actor('o', 'officer', 0.5, { poses: [pose(0, 'officer', 'pushing-door'), pose(3350, 'officer', 'looking-down')], ...o }));
    const clerk = here(actor('c', 'clerk', 0.3, { poses: [pose(0, 'clerk', 'holding-paper')] }));
    const p = scene(OFFICE, [officer(), clerk]);
    const r = keepPosing(p, new Set(['o', 'c']), before, undefined, new Map([['o', 1750]]));
    expect(r.params.actors.map((a) => a.poses)).toEqual([
      [pose(0, 'officer'), pose(1750, 'officer', 'pushing-door'), pose(3350, 'officer', 'looking-down')],
      // No cue: a snap after the cut, as before.
      [pose(0, 'clerk', 'writing'), pose(snapMs, 'clerk', 'holding-paper')],
    ]);
    expect(r.notes).toEqual([
      `2 person(s) already here come on in the pose they were last seen in here (1 of them taking this shot's first pose ${snapMs} ms after the cut) (1 of them taking the pose they come on in when the shot has them come on, KI-818) (KI-762)`,
    ]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    const posesWith = (a: StageActor, cue: number) => keepPosing(scene(OFFICE, [a]), new Set(['o']), before, undefined, new Map([['o', cue]])).params.actors[0]!.poses.map((q) => q.atMs);
    // Their next pose at least half a snap after it, and seen for a moment before they walk off: the cue.
    expect(posesWith(officer({ poses: [pose(0, 'officer', 'pushing-door'), pose(1750 + snapMs / 2, 'officer', 'looking-down')] }), 1750)).toEqual([0, 1750, 1750 + snapMs / 2]);
    expect(posesWith(officer({ exit: { atMs: 1750 + SEEN_MS, to: 'right' } }), 1750)).toEqual([0, 1750, 3350]);
    // A snap after the cut where it does not: their next pose too soon after it, or walking off too soon after it...
    expect(posesWith(officer({ poses: [pose(0, 'officer', 'pushing-door'), pose(1750 + snapMs / 2 - 1, 'officer', 'looking-down')] }), 1750)).toEqual([0, snapMs, 1750 + snapMs / 2 - 1]);
    expect(posesWith(officer({ exit: { atMs: 1750 + SEEN_MS - 1, to: 'right' } }), 1750)).toEqual([0, snapMs, 3350]);
    // ...or staged to come on before the snap (walking on at the first word), or at it.
    expect(posesWith(officer(), 300)).toEqual([0, snapMs, 3350]);
    expect(posesWith(officer(), snapMs)).toEqual([0, snapMs, 3350]);
    // A cue changes nothing for one who comes on in the drawing's base pose (the plan's placeholder: the last pose seen
    // takes its place), one already in the pose they were last seen in, or one not held at the cut.
    const placeholder = scene(OFFICE, [officer({ poses: [pose(0, 'officer'), pose(3350, 'officer', 'looking-down')] })]);
    expect(keepPosing(placeholder, new Set(['o']), posings(['officer', 'kneeling']), undefined, new Map([['o', 1750]])).params.actors[0]!.poses).toEqual([pose(0, 'officer', 'kneeling'), pose(3350, 'officer', 'looking-down')]);
    const same = scene(OFFICE, [officer()]);
    expect(keepPosing(same, new Set(['o']), posings(['officer', 'pushing-door']), undefined, new Map([['o', 1750]]))).toEqual({ params: same, notes: [] });
    expect(keepPosing(same, new Set(), before, undefined, new Map([['o', 1750]])).params).toBe(same);
  });
});

describe('a person is drawn at their size in a place (KI-763)', () => {
  it('a place remembers how tall each person ends a shot; one drawn twice at two heights is forgotten, at one height kept', () => {
    const p = scene(COURT, [
      actor('j', 'judge', 0.5, { height: 0.6 }),
      actor('c1', 'clerk', 0.3, { height: 0.5 }),
      actor('c2', 'clerk', 0.7, { height: 0.55 }),
      actor('g1', 'guard', 0.15, { height: 0.52 }),
      actor('g2', 'guard', 0.85, { height: 0.52 }),
    ]);
    expect([...sizingAfter(p, new Map([['clerk', 0.48], ['usher', 0.5]]))]).toEqual([
      ['usher', 0.5],
      ['judge', 0.6],
      ['guard', 0.52],
    ]);
  });

  it('whoever was here before is as tall as they were; whoever is new to the place is scaled as they were (the median change)', () => {
    const before = new Map([
      ['judge', 0.6],
      ['clerk', 0.5],
    ]);
    const p = scene(COURT, [actor('j', 'judge', 0.5, { height: 0.5 }), actor('c', 'clerk', 0.3, { height: 0.5 }), actor('n', 'prosecutor', 0.75, { height: 0.5 })]);
    const r = keepSizes(p, before);
    // The judge is drawn 1.2 times as tall as staged, the clerk as staged: the median of the two is 1.1.
    expect(r.params.actors.map((a) => a.height)).toEqual([0.6, 0.5, 0.55]);
    expect(r.params.actors[1]).toBe(p.actors[1]);
    expect(r.notes).toEqual(['2 person(s) drawn at their size in this place: 1 as tall as they were here before, 1 new to it scaled with them (KI-763)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it("a newcomer stays within the staging rules' heights, unless staged outside them (a size gag); every copy of a person drawn twice takes their height", () => {
    const before = new Map([['judge', 0.6]]);
    const p = scene(COURT, [
      actor('j1', 'judge', 0.3, { height: 0.5 }),
      actor('j2', 'judge', 0.7, { height: 0.52 }),
      actor('n', 'prosecutor', 0.5, { height: 0.6 }),
      actor('g', 'giant', 0.9, { height: 0.9 }),
      actor('t', 'tiny', 0.1, { height: 0.2 }),
    ]);
    const r = keepSizes(p, before);
    // Changes 1.2 and 1.154 (a median of 1.177): the prosecutor would be 0.706 tall, the giant 1.06.
    expect(r.params.actors.map((a) => a.height)).toEqual([0.6, 0.6, ACTOR_HEIGHT.max, 0.9, 0.235]);
    expect(r.notes).toEqual(['4 person(s) drawn at their size in this place: 2 as tall as they were here before, 2 new to it scaled with them (KI-763)']);
  });

  it('a place not seen before, or no one in it seen before: as staged', () => {
    const p = scene(COURT, [actor('j', 'judge', 0.5)]);
    expect(keepSizes(p, undefined).params).toBe(p);
    expect(keepSizes(p, new Map()).params).toBe(p);
    expect(keepSizes(p, new Map([['clerk', 0.6]]))).toEqual({ params: p, notes: [] });
    expect(keepSizes(p, new Map([['judge', 0.5]])).params).toBe(p);
  });
});

describe('the continuity check names a change of size or pose at a cut within one place (KI-762, KI-763)', () => {
  const shot = (id: string, i: number, p: RenderStageParams): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p });
  // The first shot's people there from its first frame (one popping up is a POP of its own, KI-827).
  const pair = (a: StageActor[], b: StageActor[]) => continuityFlags([shot('SH001', 0, scene(COURT, a.map(opening))), shot('SH002', 1, scene(COURT, b))]);

  it(`SIZE: drawn ${SIZE_MIN * 100}% taller or shorter or more; POSE: another pose at the cut`, () => {
    const flags = pair(
      [actor('a1', 'judge', 0.5, { height: 0.5, poses: [pose(0, 'judge'), pose(2000, 'judge', 'seated')] }), actor('a2', 'clerk', 0.3, { height: 0.5 })],
      [here(actor('b1', 'judge', 0.5, { height: 0.55 })), here(actor('b2', 'clerk', 0.3, { height: 0.5 * (1 + SIZE_MIN / 2) }))],
    );
    expect(flags.map((f) => f.detail)).toEqual(['SIZE SH001→SH002 judge: drawn 10.0% taller (0.5 → 0.55 of the frame)', 'POSE SH001→SH002 judge: seated → base at the cut']);
    expect(flags[0]!.size).toBeCloseTo(0.1, 9);
    expect(pair([actor('a1', 'judge', 0.5, { height: 0.6 })], [here(actor('b1', 'judge', 0.5, { height: 0.5 }))]).map((f) => f.detail)).toEqual(['SIZE SH001→SH002 judge: drawn 16.7% shorter (0.6 → 0.5 of the frame)']);
    expect(pair([actor('a1', 'judge', 0.5, { poses: [pose(0, 'judge', 'seated')] })], [here(actor('b1', 'judge', 0.5, { poses: [pose(0, 'judge', 'seated')] }))])).toEqual([]);
  });
});

describe('a place is spaced once, with room for the poses its people take in its later shots (KI-764)', () => {
  const aspects = new Map<string, number>([
    [sprite('judge'), 0.45],
    [sprite('judge', 'arms-out'), 1],
    [sprite('clerk'), 0.45],
    [sprite('usher'), 0.45],
    [sprite('guard'), 0.45],
    [sprite('thin'), 0.3],
    [sprite('slim'), 0.3],
  ]);
  const aspect = (path: string) => aspects.get(path) ?? null;
  const half = (shape: number, height = 0.5) => (height * shape) / FRAME_ASPECT / 2;
  const apart = (a: number, b: number) => a + b - 2 * MAX_OVERLAP * Math.min(a, b);

  it('follows each person through the later shots of the place, cutaways included, while they stay there; each copy of one drawn twice by where it stands (KI-767)', () => {
    const p = scene(COURT, [actor('j', 'judge', 0.5), actor('c', 'clerk', 0.3), actor('u1', 'usher', 0.1), actor('u2', 'usher', 0.9), actor('g', 'guard', 0.7)]);
    const later = [
      scene(COURT, [actor('x1', 'judge', 0.5, { poses: [pose(0, 'judge', 'seated')] }), actor('x2', 'clerk', 0.3, { poses: [pose(0, 'clerk', 'writing')] }), actor('x3', 'guard', 0.7), actor('x4', 'usher', 0.85, { poses: [pose(0, 'usher', 'bow')] })]),
      scene(OFFICE, [actor('y1', 'judge', 0.5, { poses: [pose(0, 'judge', 'phone')] })]),
      null,
      scene(COURT, [actor('z1', 'judge', 0.5, { poses: [pose(0, 'judge', 'arms-out')] }), actor('z2', 'guard', 0.6), actor('z3', 'guard', 0.8)]),
      scene(COURT, [actor('w1', 'judge', 0.5, { poses: [pose(0, 'judge', 'gavel')] }), actor('w2', 'clerk', 0.3, { poses: [pose(0, 'clerk', 'point')] }), actor('w3', 'guard', 0.7, { poses: [pose(0, 'guard', 'salute')] })]),
    ];
    expect(Object.fromEntries(posesAhead(p, later))).toEqual({
      // The office in between is a cutaway: the judge's pose there is not the court's.
      j: [pose(0, 'judge', 'seated'), pose(0, 'judge', 'arms-out'), pose(0, 'judge', 'gavel')],
      // Not in the third shot of the court, back in the fourth: followed one shot of it further (KI-819), the place
      // keeping their spot (one staying through the shot without them is back in the one after: KI-811).
      c: [pose(0, 'clerk', 'writing'), pose(0, 'clerk', 'point')],
      // Drawn twice in the third: the guard nearer where he stands (0.6, the first where both are as near) is him.
      g: [pose(0, 'guard'), pose(0, 'guard'), pose(0, 'guard', 'salute')],
      // Two ushers here, one in the next shot: the one by where he stands (0.9); the other is followed no further.
      u2: [pose(0, 'usher', 'bow')],
    });
    // No place: nothing.
    expect(posesAhead({ ...p, set: { colour: '#ffffff' } }, later).size).toBe(0);
  });

  it('two people with room for this shot but not for a wider pose to come are spread now, so that shot does not move them', () => {
    const p = scene(COURT, [actor('j', 'judge', 0.4), actor('c', 'clerk', 0.52)]);
    const later = posesAhead(p, [scene(COURT, [actor('x1', 'judge', 0.4, { poses: [pose(0, 'judge', 'arms-out')] }), actor('x2', 'clerk', 0.52)])]);
    expect(0.12).toBeGreaterThan(apart(half(0.45), half(0.45)));
    expect(spacingFaults(p, aspect)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    expect(spacingFaults(p, aspect, new Set(), [], undefined, later).overlaps).toBe(1);
    expect(spaceActors(p, aspect).params).toBe(p);
    const r = spaceActors(p, aspect, new Set(), [], new Set(), undefined, later);
    const [j, c] = r.params.actors;
    expect(c!.x - j!.x).toBeGreaterThanOrEqual(apart(half(1), half(0.45)) - 1e-3);
    const there = scene(COURT, [actor('x1', 'judge', j!.x, { poses: [pose(0, 'judge', 'arms-out')] }), actor('x2', 'clerk', c!.x)]);
    expect(spacingFaults(there, aspect).overlaps).toBe(0);
    expect(r.notes).toEqual(['people spread by their drawings’ real widths']);
  });

  it("with no room for them all and a wider pose to come, they are spaced by this shot's own poses: no one stands on anyone in it", () => {
    const who = ['judge', 'clerk', 'usher', 'guard'];
    const wide = new Map<string, number>(who.flatMap((w): [string, number][] => [[sprite(w), 0.45], [sprite(w, 'arms-out'), 1]]));
    const shapes = (path: string) => wide.get(path) ?? null;
    const at = (i: number, p: RenderStageParams): PlannedScene => ({ id: `SH00${i + 1}`, shotKey: `SH00${i + 1}`, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const first = scene(COURT, who.map((w, i) => actor(`a${i}`, w, 0.45 + 0.05 * i)));
    const next = scene(COURT, who.map((w, i) => actor(`b${i}`, w, 0.45 + 0.05 * i, { poses: [pose(0, w, 'arms-out')] })));
    // Four abreast with their arms out do not fit in the frame; as they stand in the first shot, they do.
    expect(spaceActors(first, shapes, new Set(), [], new Set(), undefined, posesAhead(first, [next])).notes).toEqual(['people not spaced again: no room for them all beside each other (3 overlapping pair(s))']);
    const built = buildScenes({ planned: [at(0, first), at(1, next)], has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: shapes, places: { rooms: new Map(), vehicles: new Map() } });
    expect(spacingFaults(built.final[0]!.params as RenderStageParams, shapes).overlaps).toBe(0);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(["no room for them all beside each other with the poses they take in this place's later shots: spaced by this shot's own poses (KI-764)"]));
    // The second shot has room for them with their arms out only squeezed a little past the rule (KI-774), and the
    // first stands them where it squeezes them: the cut moves no one.
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^no room for them all within the overlap rule: squeezed evenly/)]));
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['4 person(s) stand where a later shot of this place needs them, so it does not move them at its cut (KI-774)']));
    expect(built.final.map((s) => (s.params as RenderStageParams).actors.map((a) => a.x))).toEqual([0, 1].map(() => (built.final[0]!.params as RenderStageParams).actors.map((a) => a.x)));
  });

  it("a narrow drawing is measured as drawn: no standing figure's width is assumed for it", () => {
    const p = scene(COURT, [actor('a', 'thin', 0.45, { height: 0.55 }), actor('b', 'slim', 0.55, { height: 0.55 })]);
    const nominal = actorHalfWidth({ height: 0.55, poses: [] });
    expect(0.1).toBeLessThan(apart(nominal, nominal));
    expect(0.1).toBeGreaterThan(apart(half(0.3, 0.55), half(0.3, 0.55)));
    expect(spacingFaults(p, aspect).overlaps).toBe(0);
    expect(spaceActors(p, aspect).params).toBe(p);
  });

  it('two people held at the cut who do not overlap keep their spots: the air is for those being placed; held people who overlap are still spread', () => {
    const held = new Set(['h1', 'h2']);
    const hw = half(0.45);
    // Further apart than the overlap rule needs, nearer than side by side with air.
    expect(0.12).toBeGreaterThan(apart(hw, hw));
    expect(0.12).toBeLessThan(2 * hw + 0.015);
    const p = scene(COURT, [actor('n1', 'usher', 0.15), actor('n2', 'guard', 0.18), here(actor('h1', 'judge', 0.5)), here(actor('h2', 'clerk', 0.62))]);
    const r = spaceActors(p, aspect, new Set(), [], held);
    expect(r.params.actors.map((a) => a.x).slice(2)).toEqual([0.5, 0.62]);
    expect(spacingFaults(r.params, aspect).overlaps).toBe(0);
    expect(r.notes).toEqual(['people spread by their drawings’ real widths (the 2 already standing here at the cut kept their spot where the room allowed)']);
    // Drawn on top of each other (two copies of one drawing in render 4), they are spread all the same.
    const stacked = scene(COURT, [here(actor('h1', 'judge', 0.5)), here(actor('h2', 'clerk', 0.52))]);
    expect(spacingFaults(spaceActors(stacked, aspect, new Set(), [], held).params, aspect).overlaps).toBe(0);
  });

  it('two people held at the cut who overlap are moved apart only as far as the overlap rule asks and a little air, not side by side (KI-767)', () => {
    const hw = half(0.45);
    const stacked = scene(COURT, [here(actor('h1', 'judge', 0.5)), here(actor('h2', 'clerk', 0.52))]);
    const [a, b] = spaceActors(stacked, aspect, new Set(), [], new Set(['h1', 'h2'])).params.actors.map((x) => x.x);
    expect(b! - a!).toBeCloseTo(apart(hw, hw) + AIR, 2);
    expect(b! - a!).toBeLessThan(2 * hw + AIR - 0.015);
    // Each moved half the way.
    expect((a! + b!) / 2).toBeCloseTo(0.51, 3);
  });

  it('a newcomer between two people held at the cut stands as close as the overlap rule allows rather than move them for air (KI-767)', () => {
    const hw = half(0.45);
    // Room between them for the newcomer by the overlap rule, not with air on both sides.
    expect(0.22).toBeGreaterThan(2 * apart(hw, hw));
    expect(0.22).toBeLessThan(2 * (2 * hw + AIR));
    const p = scene(COURT, [here(actor('h1', 'judge', 0.4)), actor('n', 'usher', 0.5), here(actor('h2', 'clerk', 0.62))]);
    const r = spaceActors(p, aspect, new Set(), [], new Set(['h1', 'h2']));
    const x = Object.fromEntries(r.params.actors.map((a) => [a.id, a.x]));
    expect([x.h1, x.h2]).toEqual([0.4, 0.62]);
    expect(x.n).toBeGreaterThan(0.4);
    expect(x.n).toBeLessThan(0.62);
    expect(spacingFaults(r.params, aspect).overlaps).toBe(0);
    expect(r.notes).toEqual(['people spread by their drawings’ real widths (the 2 already standing here at the cut kept their spot where the room allowed)']);
  });

  it("no one stands in the narrator's corner: whoever reaches into it is set beside it, their widest pose to come included", () => {
    const corner = 0.25;
    const p = scene(COURT, [actor('j', 'judge', 0.35), actor('c', 'clerk', 0.6)]);
    const later = posesAhead(p, [scene(COURT, [actor('x1', 'judge', 0.35, { poses: [pose(0, 'judge', 'arms-out')] }), actor('x2', 'clerk', 0.6)])]);
    // Clear of it as drawn now (the corner reckons a figure at least a standing figure's width), not with arms out.
    expect(0.35 - actorHalfWidth({ height: 0.5, poses: [] })).toBeGreaterThan(corner);
    expect(0.35 - half(1)).toBeLessThan(corner);
    expect(spacingFaults(p, aspect, new Set(), [], corner)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    expect(spacingFaults(p, aspect, new Set(), [], corner, later).inCorner).toBe(1);
    const r = spaceActors(p, aspect, new Set(), [], new Set(), corner, later);
    const j = r.params.actors[0]!;
    expect(j.x - half(1)).toBeGreaterThanOrEqual(corner - 1e-3);
    expect(spacingFaults(r.params, aspect, new Set(), [], corner, later)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    expect(r.notes).toEqual(['people kept clear of the narrator’s corner']);
  });

  it("a pose to come drawn smaller is reckoned at the corner as the corner's own clearing reckons it: its picture's full width", () => {
    const corner = 0.25;
    // Arms out on a seat, drawn at 0.7 of the judge's height: 0.098 of the frame each side as drawn, 0.141 as the
    // corner's clearing (narrator.ts) reckons it.
    const seated = pose(0, 'judge', 'arms-out', { scale: 0.7 });
    const p = scene(COURT, [actor('j', 'judge', 0.36)]);
    const later = posesAhead(p, [scene(COURT, [actor('x1', 'judge', 0.36, { poses: [seated] })])]);
    expect(0.36 - half(1) * 0.7).toBeGreaterThan(corner);
    expect(0.36 - actorHalfWidth({ height: 0.5, poses: [seated] }, aspect)).toBeLessThan(corner);
    expect(spacingFaults(p, aspect, new Set(), [], corner, later).inCorner).toBe(1);
    const j = spaceActors(p, aspect, new Set(), [], new Set(), corner, later).params.actors[0]!;
    expect(j.x - actorHalfWidth({ height: 0.5, poses: [seated] }, aspect)).toBeGreaterThanOrEqual(corner - 1e-3);
  });
});

describe('whether a camera holds everyone on stage at a moment (KI-760)', () => {
  const p = (keys: StageCameraKey[], pops: StagePop[] = []) => scene(COURT, [actor('j', 'judge', 0.5, { enter: { atMs: 1000, from: 'left' }, exit: { atMs: 3000, to: 'right' } })], keys, pops);
  const pop: StagePop = { atMs: 1500, x: 0.5, y: 0.2, text: 'Guilty!', size: 80, colour: '#000000', rotation: 0 };

  it('everyone on, from head to feet with the margins, and what is drawn over them', () => {
    expect(holdsEveryoneAt(p([key(0)]), 2000)).toBe(true);
    // Aimed past them.
    expect(holdsEveryoneAt(p([key(0, 2, 0.25)]), 2000)).toBe(false);
    // Before they come on and after they go, no one is on.
    expect(holdsEveryoneAt(p([key(0, 2, 0.25)]), 500)).toBe(true);
    expect(holdsEveryoneAt(p([key(0, 2, 0.25)]), 3500)).toBe(true);
    // Looking down on them: their pop over their heads is cut off while it shows.
    const down = [key(0, 1.4, 0, 0.14)];
    expect(holdsEveryoneAt(p(down), 2000)).toBe(true);
    expect(holdsEveryoneAt(p(down, [pop]), 1200)).toBe(true);
    expect(holdsEveryoneAt(p(down, [pop]), 2000)).toBe(false);
  });
});

describe('a straight cut within one place is joined (KI-760)', () => {
  const opts: JoinOpts = { corner: null, maxHold: 60_000, motion: 'calm' };
  const shotOf = (p: RenderStageParams) => ({ params: p, sceneMs: MS });
  const at = (p: RenderStageParams, keys: StageCameraKey[]) => ({ ...p, camera: { keys } });

  it('the same framing on both sides: nothing to join', () => {
    // Under 0.2% of the frame apart: the keys' own rounding at the closest zoom (KI-849).
    const a = scene(COURT, [actor('j', 'judge', 0.5)], [key(0, 1.2, 0.05)]);
    const b = scene(COURT, [here(actor('j', 'judge', 0.5))], [key(0, 1.2, 0.0515)]);
    expect(joinCut(shotOf(a), shotOf(b), opts)).toBeNull();
  });

  it('a framing half a percent of the frame away is joined: it twitched at the cut (KI-849)', () => {
    // Story 1's newsroom and roof: 0.3% to 0.5% of the frame at straight cuts within one place, once read as the same.
    const a = scene(COURT, [actor('j', 'judge', 0.5)], [key(0, 1.2, 0.05)]);
    const b = scene(COURT, [here(actor('j', 'judge', 0.5))], [key(0, 1.2, 0.0545)]);
    const r = joinCut(shotOf(a), shotOf(b), opts)!;
    expect(r.a).toBeUndefined();
    expect(r.b!.params.camera.keys).toEqual([key(0, 1.2, 0.05)]);
  });

  it('the next shot opens on the framing the last one ends on, and its own camera moves on from there', () => {
    // The judge stands where each of these framings holds them whole (at the floor line a zoom of 1.2 cuts their feet,
    // and a join may not cut anyone further than the shot did: KI-820).
    const a = scene(COURT, [actor('j', 'judge', 0.5, { y: 0.8 })], [key(0, 1.2, 0.05)]);
    const b = scene(COURT, [here(actor('j', 'judge', 0.5, { y: 0.8 }))], [key(0, 1.1), key(2000, 1.3, 0.05)]);
    for (const p of [a, b, at(b, a.camera.keys)]) for (const ms of [0, 1000, 2000, 3000]) expect(holdsEveryoneAt(p, ms)).toBe(true);
    const r = joinCut(shotOf(a), shotOf(b), opts)!;
    expect(r.a).toBeUndefined();
    expect(r.b!.params.camera.keys).toEqual([key(0, 1.2, 0.05), key(2000, 1.3, 0.05)]);
    expect(r.b!.note).toBe("opens on the last shot's framing of this place and its own camera moves on from there (KI-760)");
  });

  it('where that would cut off someone in the next shot, the last shot ends on its opening framing, moving there over its last moments', () => {
    const a = scene(COURT, [actor('j', 'judge', 0.3)], [key(0, 1.5, -0.15, 0.15)]);
    const b = scene(COURT, [here(actor('j', 'judge', 0.3)), here(actor('c', 'clerk', 0.85))], [key(0)]);
    expect(holdsEveryoneAt(at(b, a.camera.keys), 0)).toBe(false);
    const r = joinCut(shotOf(a), shotOf(b), opts)!;
    expect(r.b).toBeUndefined();
    // The last frame's time (the camera is checked there: the continuity check compares the frame before the cut).
    const end = Math.floor((((MS / 1000) * RENDER_LIMITS.fps - 1) * 1000) / RENDER_LIMITS.fps);
    // At a camera's pace (KI-825): half the frame's change of zoom takes 3.4 s.
    expect(paceMs(0.5)).toBe(3400);
    expect(r.a!.params.camera.keys).toEqual([key(0, 1.5, -0.15, 0.15), key(end - 3400, 1.5, -0.15, 0.15), key(end, 1, 0, 0)]);
    expect(r.a!.note).toBe("ends on the next shot's framing of this place: the camera moves there over its last 3400 ms (KI-760)");
  });

  it('where neither holds, both meet on a framing between the two, or wider than either', () => {
    // The last shot looks left at its one person, the next right at its own.
    const a = scene(COURT, [actor('j', 'judge', 0.22)], [key(0, 1.5, -0.16, 0.15)]);
    const b = scene(COURT, [actor('c', 'clerk', 0.78)], [key(0, 1.5, 0.16, 0.15)]);
    expect(holdsEveryoneAt(at(b, a.camera.keys), 0)).toBe(false);
    expect(holdsEveryoneAt(at(a, b.camera.keys), MS - 1)).toBe(false);
    // Halfway between (and a quarter of the way from either), one or the other is cut off; halfway out from there to
    // the whole set, both are held.
    expect(holdsEveryoneAt(at(a, [key(0, 1.5, 0, 0.15)]), MS - 1)).toBe(false);
    expect(holdsEveryoneAt(at(b, [key(0, 1.5, -0.08, 0.15)]), 0)).toBe(false);
    expect(holdsEveryoneAt(at(a, [key(0, 1.5, 0.08, 0.15)]), MS - 1)).toBe(false);
    expect(holdsEveryoneAt(at(a, [key(0, 1.25, 0, 0.075)]), MS - 1)).toBe(true);
    expect(holdsEveryoneAt(at(b, [key(0, 1.25, 0, 0.075)]), 0)).toBe(true);
    const r = joinCut(shotOf(a), shotOf(b), opts)!;
    const last = r.a!.params.camera.keys.at(-1)!;
    expect([last.zoom, last.x, last.y]).toEqual([1.25, 0, 0.075]);
    expect(r.b!.params.camera.keys[0]).toEqual(key(0, 1.25, 0, 0.075));
    expect(r.a!.note).toBe("ends on a framing wider than either (its own and the next shot's of this place), which that shot opens on: the camera moves there over its last 1840 ms (KI-760)");
    expect(r.b!.note).toBe("opens on the framing the last shot of this place ends on, wider than either (that one's and its own), and its own camera moves on from there (KI-760)");
    expect(continuityFlags([
      { id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: r.a!.params },
      { id: 'SH002', template: 'stage', startMs: MS, endMs: 2 * MS, params: r.b!.params },
    ]).filter((f) => f.kind === 'REFRAME')).toEqual([]);
  });

  it('a way that puts something under the captions for longer is not taken (KI-739)', () => {
    // Say What?'s captions band, and a paper on the floor left of it as the next shot frames the court: the last shot's
    // framing, closer and aimed left, brings it under the band.
    const band = { x0: 0.25, x1: 0.75, y0: 0.7135, y1: 0.9253 };
    const paper: StageProp = { id: 'paper', sprite: 'cast/props/paper.png', height: 0.1, keys: [{ atMs: 0, x: 0.2, y: 0.85 }], arc: 0, zIndex: 5 };
    const a = scene(COURT, [actor('j', 'judge', 0.3)], [key(0, 1.5, -0.15, 0.15)]);
    const b = RenderStageParams.parse({ ...scene(COURT, [here(actor('j', 'judge', 0.3))], [key(0)]), props: [paper] });
    expect(captionHits(b, MS, band)).toEqual([]);
    expect(captionHits(at(b, a.camera.keys), MS, band)).toEqual([{ kind: 'prop', id: 'paper', share: 1 }]);
    // Without the captions, the next shot opens on the last one's framing and holds it.
    expect(joinCut(shotOf(a), shotOf(b), opts)!.b!.params.camera.keys).toEqual([key(0, 1.5, -0.15, 0.15)]);
    // With them, opening there and easing into its own framing at a camera's pace (3.4 s for half the frame, KI-825)
    // keeps the paper under the band too long, as the cut's check has it: the last shot ends on the next one's framing
    // instead, and the paper is never under the band.
    const r = joinCut(shotOf(a), shotOf(b), { ...opts, band })!;
    expect(captionHits(at(b, [key(0, 1.5, -0.15, 0.15), key(paceMs(0.5), 1, 0, 0)]), MS, band)).not.toEqual([]);
    expect(r.b).toBeUndefined();
    expect(r.a!.params.camera.keys.at(-1)).toMatchObject({ zoom: 1, x: 0, y: 0 });
    expect(captionHits(b, MS, band)).toEqual([]);
  });

  it("the last shot is held to what it keeps clear itself: a presenter beat's room there, his corner only in the next", () => {
    const corner = { x0: 0, x1: 0.2422, y0: 0.4502, y1: 1 };
    const { fps } = RENDER_LIMITS;
    // The judge stands just right of the room; the last shot looks at him from close by, the next frames him and the
    // clerk wider. Each is clear of what it keeps clear.
    const a = scene(COURT, [actor('j', 'judge', 0.45)], [key(0, 1.4, -0.142, 0.1)]);
    const b = scene(COURT, [here(actor('j', 'judge', 0.45)), actor('c', 'clerk', 0.7)], [key(0, 1.2, 0, 0.083)]);
    expect(cornerFrames(a, MS, PRESENTER_ROOM, fps, 'clear')).toEqual([]);
    expect(cornerFrames(b, MS, corner, fps, 'clear')).toEqual([]);
    // Held to the next shot's corner alone, the last shot would end on the next one's framing, the judge in the room.
    const plain = joinCut(shotOf(a), shotOf(b), { ...opts, corner })!;
    expect(plain.a!.params.camera.keys.at(-1)).toMatchObject({ zoom: 1.2, x: 0, y: 0.083 });
    expect(cornerFrames(plain.a!.params, MS, PRESENTER_ROOM, fps, 'clear').length).toBeGreaterThan(0);
    // Held to its own room, both meet on a framing between the two that keeps it clear.
    const r = joinCut(shotOf(a), shotOf(b), { ...opts, corner, lastCorner: PRESENTER_ROOM })!;
    const end = Math.floor((((MS / 1000) * fps - 1) * 1000) / fps);
    expect(r.a!.params.camera.keys.at(-1)).toEqual(key(end, 1.3, -0.071, 0.092));
    expect(r.b!.params.camera.keys).toEqual([key(0, 1.3, -0.071, 0.092)]);
    expect(cornerFrames(r.a!.params, MS, PRESENTER_ROOM, fps, 'clear')).toEqual([]);
    expect(cornerFrames(r.b!.params, MS, corner, fps, 'clear')).toEqual([]);
  });

  it("a caller's own test of each side is one more thing a way must hold by: the first way that passes it is taken (KI-800)", () => {
    const a = scene(COURT, [actor('j', 'judge', 0.5)], [key(0, 1.2, 0.05)]);
    const b = scene(COURT, [here(actor('j', 'judge', 0.5))], [key(0, 1.1), key(2000, 1.3, 0.05)]);
    // Left to itself, the next shot opens on the last one's framing (the test above). With the next shot's camera held
    // as it is, the last shot ends on its opening instead; with both held, the cut stays.
    const seen: string[] = [];
    const r = joinCut(shotOf(a), shotOf(b), { ...opts, holds: (side, before, after) => (seen.push(`${side}:${before === (side === 'a' ? a : b)}:${after.camera.keys.length}`), side === 'a') })!;
    expect(r.b).toBeUndefined();
    expect(r.a!.params.camera.keys.at(-1)).toMatchObject({ zoom: 1.1, x: 0, y: 0 });
    expect(r.a!.note).toBe("ends on the next shot's framing of this place: the camera moves there over its last 945 ms (KI-760)");
    // Each way was put to it with the shot as it was and as the way would have it: the next shot's openings (its own
    // camera on from there, then eases of 945, 1200 and 1600 ms, none faster than a camera's pace, each moving out and
    // straight back in, so the steadier cameras for them too: KI-825), then the last shot's first closing.
    expect(seen[0]).toBe('b:true:2');
    expect(seen.filter((x) => x.startsWith('a:'))).toEqual(['a:true:3']);
    expect(seen.at(-1)).toBe('a:true:3');
    expect(seen.every((x) => x.split(':')[1] === 'true')).toBe(true);
    expect(joinCut(shotOf(a), shotOf(b), { ...opts, holds: () => false })).toBeNull();
  });

  it('a shot whose last keys only hold its framing has been at rest since its last move: the calmer move is taken, from before them (KI-800)', () => {
    // As above, the next shot would cut off someone on the last one's framing, so the last shot ends on its opening. Its
    // camera holds one framing under three keys; the last, 500 ms before the cut, once left room for the 400 ms move only.
    // The move takes 3.4 s at a camera's pace (KI-825), from before both later keys.
    const held = [key(0, 1.5, -0.15, 0.15), key(2000, 1.5, -0.15, 0.15), key(3500, 1.5, -0.15, 0.15)];
    const a = scene(COURT, [actor('j', 'judge', 0.3)], held);
    const b = scene(COURT, [here(actor('j', 'judge', 0.3)), here(actor('c', 'clerk', 0.85))], [key(0)]);
    const end = Math.floor((((MS / 1000) * RENDER_LIMITS.fps - 1) * 1000) / RENDER_LIMITS.fps);
    expect(end - paceMs(0.5)).toBeLessThan(2000);
    const r = joinCut(shotOf(a), shotOf(b), opts)!;
    expect(r.a!.params.camera.keys).toEqual([key(0, 1.5, -0.15, 0.15), key(end - 3400, 1.5, -0.15, 0.15), key(end, 1, 0, 0)]);
    expect(r.a!.note).toBe("ends on the next shot's framing of this place: the camera moves there over its last 3400 ms (KI-760)");
    // A camera still moving when that move must start is cut short where it then is (KI-825): a move of a camera's pace
    // into the cut, not its own move finished and then a 400 ms one.
    const moving = scene(COURT, [actor('j', 'judge', 0.3)], [key(0, 1.4, -0.14, 0.14), key(3500, 1.5, -0.15, 0.15)]);
    const late = joinCut(shotOf(moving), shotOf(b), opts)!;
    expect(late.a!.params.camera.keys.map((k) => k.atMs)).toEqual([0, end - 3400, end]);
    expect(late.a!.params.camera.keys[1]!.zoom).toBeGreaterThan(1.4);
    expect(late.a!.params.camera.keys[1]!.zoom).toBeLessThan(1.5);
    expect(late.a!.note).toBe("ends on the next shot's framing of this place: the camera moves there over its last 3400 ms (KI-760)");
  });

  it('no way it takes moves the camera in and straight back out, or on faster than a camera moves, where the shot did not (KI-825)', () => {
    // The last shot moves in towards its end, and the next opens on the whole set: ending on that framing moves straight
    // back out. With a caller's test that lets through only such ways (and none of the next shot's), none is taken.
    const a = scene(COURT, [actor('j', 'judge', 0.5, { y: 0.8 })], [key(0), key(2500, 1.2)]);
    const b = scene(COURT, [here(actor('j', 'judge', 0.5, { y: 0.8 }))], [key(0)]);
    const tried: number[] = [];
    const breathing = (side: 'a' | 'b', _: RenderStageParams, after: RenderStageParams) => side === 'a' && (tried.push(breaths(after.camera.keys).length), breaths(after.camera.keys).length > 0);
    expect(joinCut(shotOf(a), shotOf(b), { ...opts, holds: breathing })).toBeNull();
    expect(tried.some((n) => n > 0)).toBe(true);
    // The next shot's own first move is too small to see; opening on the last one's framing, it would move on 30% of the
    // frame in 800 ms. With a caller's test that lets through only such openings (and none of the last shot's), none is.
    const c = scene(COURT, [actor('j', 'judge', 0.5, { y: 0.8 })], [key(0)]);
    const d = scene(COURT, [here(actor('j', 'judge', 0.5, { y: 0.8 }))], [key(0, 1.25, 0.05), key(800, 1.3, 0.05)]);
    expect(openingKeepsPace(d.camera.keys)).toBe(true);
    const fast: boolean[] = [];
    const hurried = (side: 'a' | 'b', _: RenderStageParams, after: RenderStageParams) => side === 'b' && (fast.push(!openingKeepsPace(after.camera.keys)), !openingKeepsPace(after.camera.keys));
    expect(joinCut(shotOf(c), shotOf(d), { ...opts, holds: hurried })).toBeNull();
    expect(fast.some(Boolean)).toBe(true);
  });
});

describe('a cut-in that keeping everyone in frame eases back to a small change of framing is joined like any (KI-800)', () => {
  const aspects = new Map<string, number>([
    [sprite('judge'), 0.45],
    [sprite('clerk'), 0.45],
  ]);
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (story: PlannedScene[]) => buildScenes({ planned: story, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: (path) => aspects.get(path) ?? null, places: { rooms: new Map(), vehicles: new Map() } });
  // Two people far apart in the court, framed a little closer than the whole set; the next shot is staged as a plain
  // cut-in (1.36 times closer, aimed right and down), which cannot hold them both.
  const people = () => [actor('j', 'judge', 0.2), actor('c', 'clerk', 0.8)];
  const wide = [key(0, 1.1, 0, 0.04)];
  const cutIn = [key(0, 1.5, 0.1, 0.1), key(2500, 1.6, 0.1, 0.1)];

  it('the shot opens on the last one’s framing and its own camera moves on from there: the continuity check finds nothing', () => {
    const built = build([planned('SH001', 0, scene(COURT, people(), wide)), planned('SH002', 1, scene(COURT, people(), cutIn))]);
    const [first, second] = built.final.map((s) => s.params as RenderStageParams);
    expect(first!.camera.keys).toEqual(wide);
    // Held to both people, the cut-in comes back to a framing 12% closer than the last shot's: a small change, a jump at
    // the cut. Render 4's roof did so (1.74 to 2.00). Now it is where the shot's camera moves to, from the last framing.
    expect(second!.camera.keys[0]).toEqual(key(0, 1.1, 0, 0.04));
    const to = second!.camera.keys[1]!;
    expect(to.atMs).toBe(2500);
    expect(to.zoom / 1.1).toBeGreaterThan(1.05);
    expect(to.zoom / 1.1).toBeLessThan(1.3);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining(["opens on the last shot's framing of this place and its own camera moves on from there (KI-760)", '2 camera key(s) eased so no actor is cut off']));
    expect(continuityFlags(built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })))).toEqual([]);
  });

  it('a cut-in that holds everyone stays a plain change of framing', () => {
    // The same cut-in on two people who stand close: nothing to ease, nothing to join.
    const close = () => [actor('j', 'judge', 0.55), actor('c', 'clerk', 0.68)];
    const built = build([planned('SH001', 0, scene(COURT, close(), wide)), planned('SH002', 1, scene(COURT, close(), cutIn))]);
    const second = built.final[1]!.params as RenderStageParams;
    expect(second.camera.keys[0]!.zoom / 1.1).toBeGreaterThanOrEqual(1.3);
    expect(built.reports[1]!.notes.join(' ')).not.toContain('KI-760');
    expect(continuityFlags(built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })))).toEqual([]);
  });
});

describe('the scene builder: a place keeps its people as they were through its cuts, cutaways included (KI-761 to KI-764)', () => {
  const aspects = new Map<string, number>([
    [sprite('judge'), 0.45],
    [sprite('judge', 'seated'), 0.6],
    [sprite('judge', 'arms-out'), 1],
    [sprite('clerk'), 0.45],
    [sprite('clerk', 'writing'), 0.5],
    [sprite('officer'), 0.45],
    [sprite('prosecutor'), 0.45],
  ]);
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  // As the choreographer stages each shot on its own: the judge drawn smaller in the second shot of the court and
  // standing up again (the drawing's base pose), the clerk's first pose a few frames in, the prosecutor at the
  // standard height, and the judge flinging his arms out in the third, where the clerk and he stood too close for it.
  const scenes = [
    planned('SH001', 0, scene(COURT, [actor('j', 'judge', 0.45, { height: 0.6, poses: [pose(0, 'judge'), pose(2000, 'judge', 'seated')] }), actor('c', 'clerk', 0.6)])),
    planned('SH002', 1, scene(OFFICE, [actor('o', 'officer', 0.5)])),
    planned(
      'SH003',
      2,
      scene(
        COURT,
        [actor('j', 'judge', 0.45), actor('c', 'clerk', 0.6, { poses: [pose(0, 'clerk'), pose(150, 'clerk', 'writing')] }), actor('p', 'prosecutor', 0.8, { enter: { atMs: 1500, from: 'right' } })],
        [key(0), key(100, 1.1, 0.02, 0.02)],
      ),
    ),
    planned('SH004', 3, scene(COURT, [actor('j', 'judge', 0.45, { poses: [pose(0, 'judge'), pose(1200, 'judge', 'arms-out')] }), actor('c', 'clerk', 0.6), actor('p', 'prosecutor', 0.8)])),
  ];
  const built = buildScenes({
    planned: scenes,
    has: () => true,
    anchorPath: null,
    ambient: new Map(),
    surfaces: new Map(),
    maxHold: 60_000,
    motion: 'calm',
    spriteAspect: (path) => aspects.get(path) ?? null,
    places: { rooms: new Map(), vehicles: new Map() },
  });
  const [first, , second, third] = built.final.map((s) => s.params as RenderStageParams);
  const court = [first!, second!, third!];
  const of = (p: RenderStageParams, id: string) => p.actors.find((a) => a.id === id)!;

  it('the first shot of the court leaves room for the arms flung out two shots on: no later shot moves anyone', () => {
    expect(of(first!, 'c').x - of(first!, 'j').x).toBeGreaterThan(0.15);
    for (const id of ['j', 'c']) expect(new Set(court.map((p) => of(p, id).x)).size).toBe(1);
    expect(of(third!, 'p').x).toBe(of(second!, 'p').x);
    expect(built.reports[0]!.notes).toEqual(['people spread by their drawings’ real widths', '2 person(s) there from the first frame rather than pop up from nothing where they stand (KI-827)']);
  });

  it('each person is drawn at their size in the court; the prosecutor, new to it, scaled with the others (the median of 1.2 and 1)', () => {
    expect(court.map((p) => of(p, 'j').height)).toEqual([0.6, 0.6, 0.6]);
    expect(court.map((p) => of(p, 'c').height)).toEqual([0.5, 0.5, 0.5]);
    expect([of(second!, 'p').height, of(third!, 'p').height]).toEqual([0.55, 0.55]);
  });

  it('whoever is already there comes on in the pose they were last seen in; a pose of the shot’s own follows a snap in', () => {
    expect(of(second!, 'j').poses.map((q) => q.sprite)).toEqual([sprite('judge', 'seated')]);
    expect(of(second!, 'c').poses.map((q) => [q.atMs, q.sprite])).toEqual([
      [0, sprite('clerk')],
      [snapMs, sprite('clerk', 'writing')],
    ]);
    expect(of(third!, 'j').poses.map((q) => [q.atMs, q.sprite])).toEqual([
      [0, sprite('judge', 'seated')],
      [1200, sprite('judge', 'arms-out')],
    ]);
    expect(of(third!, 'c').poses.map((q) => q.sprite)).toEqual([sprite('clerk', 'writing')]);
  });

  it('the camera opens on its first beat, and the next shot of the place on that framing; the continuity check finds nothing', () => {
    expect(second!.camera.keys).toEqual([key(0, 1.1, 0.02, 0.02)]);
    expect(third!.camera.keys[0]).toEqual(key(0, 1.1, 0.02, 0.02));
    expect(built.reports[2]!.notes).toEqual(
      expect.arrayContaining([
        `opens on its first camera beat's framing: a key within ${snapMs} ms of the start made a jump one or a few frames in (KI-761)`,
        `2 person(s) already here come on in the pose they were last seen in here (1 of them taking this shot's first pose ${snapMs} ms after the cut) (KI-762)`,
        '2 person(s) drawn at their size in this place: 1 as tall as they were here before, 1 new to it scaled with them (KI-763)',
      ]),
    );
    expect(continuityFlags(built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })))).toEqual([]);
  });
});

describe("a presenter beat's room is kept clear through its visit to the place, so the beat moves no one (KI-760)", () => {
  const narrator = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };
  const corner = narratorZone(narrator, FRAME_ASPECT).reserved;
  const withRoom = { x0: 0, x1: PRESENTER_ROOM.x1, y0: PRESENTER_ROOM.y0, y1: 1 };

  it(`the beat's shot and each shot of its place before it, at most ${MAX_CUTAWAYS} shots of other places apart, keep the room as well as his corner`, () => {
    const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
    const places = ['court', 'office', 'court', null, '', 'street', 'court', 'court', '', 'court'];
    const low: NarratorBox = { x0: 0, x1: 0.3, y0: 0.2, y1: 0.9 };
    const mid: NarratorBox = { x0: 0, x1: 0.32, y0: 0.15, y1: 1 };
    const rooms = new Map<string, NarratorBox>([
      ['C', PRESENTER_ROOM],
      ['D', PRESENTER_ROOM],
      ['I', mid],
      ['J', low],
      ['Z', PRESENTER_ROOM],
    ]);
    const withLow = { x0: 0, x1: 0.3, y0: 0.2, y1: 1 };
    // C's beat reaches back over one cutaway to A; J's over one to H and G, not the three to C. A scene not on the
    // stage (D) keeps nothing; a set-less one (E, I) is no place, so its room is its own; an unknown scene, nothing.
    expect(visitBoxes(ids, places, corner, rooms)).toEqual([withRoom, corner, withRoom, null, corner, corner, withLow, withLow, { x0: 0, x1: 0.32, y0: 0.15, y1: 1 }, withLow]);
    expect(visitBoxes(ids, places, corner)).toEqual(places.map((p) => (p === null ? null : corner)));
  });

  const aspects = new Map<string, number>([
    [sprite('judge'), 0.45],
    [sprite('clerk'), 0.45],
    [sprite('officer'), 0.45],
    ...[0, 1, 2, 3].map((k) => [sprite(`usher${k}`), 0.55] as const),
  ]);
  const aspect = (path: string) => aspects.get(path) ?? null;
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (story: PlannedScene[], rooms?: ReadonlyMap<string, NarratorBox>) =>
    buildScenes({ planned: story, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: aspect, places: { rooms: new Map(), vehicles: new Map() }, narrator: { ...narrator, aspect: FRAME_ASPECT }, ...(rooms ? { rooms } : {}) });
  const paramsOf = (b: ReturnType<typeof buildScenes>, id: string) => b.final.find((s) => s.id === id)!.params as RenderStageParams;
  const notesOf = (b: ReturnType<typeof buildScenes>, id: string) => b.reports.find((r) => r.id === id)!.notes;
  // The court, a cutaway to the office, the court again (his presenter beat), and the court once more: the judge
  // stands clear of his corner but in the room a beat needs.
  const court = (i: number, id: string) => planned(id, i, scene(COURT, [actor('j', 'judge', 0.4), actor('c', 'clerk', 0.62)]));
  const story = [court(0, 'SH001'), planned('SH002', 1, scene(OFFICE, [actor('o', 'officer', 0.5)])), court(2, 'SH003'), court(3, 'SH004')];
  const alone = build(story);
  const kept = build(story, new Map([['SH003', PRESENTER_ROOM]]));
  const judge = (b: ReturnType<typeof buildScenes>, id: string) => paramsOf(b, id).actors.find((a) => a.id === 'j')!;
  const { fps } = RENDER_LIMITS;

  it('without it, the beat itself must move the judge out of its room', () => {
    expect(['SH001', 'SH003', 'SH004'].map((id) => judge(alone, id).x)).toEqual([0.4, 0.4, 0.4]);
    expect(presenterRoom(paramsOf(alone, 'SH003'), MS, 1000, 3000, corner, { fps, aspect })).toMatchObject({ how: 'staging', notes: ["1 actor(s) moved right of the narrator's presenter beat"] });
  });

  it('with it, the judge stands right of the room from the first shot of the visit on, and the beat finds its room clear', () => {
    const xs = ['SH001', 'SH003', 'SH004'].map((id) => judge(kept, id).x);
    expect(new Set(xs).size).toBe(1);
    expect(xs[0]! - actorHalfWidth({ height: 0.5, poses: [] })).toBeGreaterThanOrEqual(PRESENTER_ROOM.x1 - 1e-3);
    expect(presenterRoom(paramsOf(kept, 'SH003'), MS, 1000, 3000, corner, { fps, aspect })).toMatchObject({ how: 'staging', notes: [] });
    expect(notesOf(kept, 'SH001')).toContain('people kept clear of the narrator’s corner and the room for his presenter beat');
    // The shot after the beat keeps his corner only: its people stand where they stood.
    expect(notesOf(kept, 'SH004').join('; ')).not.toContain('presenter beat');
    expect(continuityFlags(kept.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })))).toEqual([]);
  });

  it('where the room leaves no space for everyone, the shot keeps his corner only, its people spaced beside that, and says so', () => {
    // Four people across the court: they fit beside his corner, not beside the room.
    const crowd = (i: number, id: string) => planned(id, i, scene(COURT, [0.3, 0.45, 0.6, 0.75].map((x, k) => actor(`u${k}`, `usher${k}`, x, { height: 0.6 }))));
    const b = build([crowd(0, 'SH001'), crowd(1, 'SH002')], new Map([['SH002', PRESENTER_ROOM]]));
    for (const id of ['SH001', 'SH002']) {
      const notes = notesOf(b, id).join('; ');
      expect(notes).toMatch(/the room for the narrator's presenter beat could not be kept clear here \(people not spaced again: no room for them all beside each other \(.*in the narrator's corner and the room for his presenter beat\)\): his corner only \(KI-760\)/);
      const p = paramsOf(b, id);
      expect(spacingFaults(p, aspect, new Set(), [], corner.x1)).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
      expect(cornerFrames(p, MS, corner, fps, 'clear')).toEqual([]);
    }
    expect(notesOf(b, 'SH001').join('; ')).toContain('people spread by their drawings’ real widths and kept clear of the narrator’s corner');
  });
});

describe("the cuts beside a presenter beat's camera room are joined, never by a camera moved under him (KI-800)", () => {
  const narrator = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };
  const corner = narratorZone(narrator, FRAME_ASPECT).reserved;
  const { fps } = RENDER_LIMITS;
  const LONG = 8000;
  // The judge stands in the room a beat needs; the camera variant of the room eases a little toward the set's left.
  // Both stand a little up the floor, where that closer picture still holds them down to their feet.
  const people = (y = 0.88) => [actor('j', 'judge', 0.4, { y }), actor('c', 'clerk', 0.7, { y })];
  const court = (keys: StageCameraKey[] = [key(0)]) => scene(COURT, people(), keys);
  const side = (params: RenderStageParams, sceneMs: number, under: [number, number][] = []): RoomCutSide => ({ params, sceneMs, corner, under });
  const calls: string[] = [];
  const join: RoomCutJoin = (x, y, o) => (calls.push('join'), joinCut(x, y, { ...o, maxHold: 60_000, motion: 'calm' }));
  const roomOf = (fromMs: number, toMs: number) => presenterRoom(court(), LONG, fromMs, toMs, corner, { fps, room: 'camera' })!;
  const beatFrames = (p: RenderStageParams, fromMs: number, toMs: number) => cornerFrames(p, LONG, PRESENTER_ROOM, fps, 'overlap').filter((f) => f >= (fromMs * fps) / 1000 && f < (toMs * fps) / 1000);
  const end = Math.floor((((MS / 1000) * fps - 1) * 1000) / fps);

  it('a beat from the shot’s first frame: the shot before ends on its framing, moving there over its last moments', () => {
    const room = roomOf(0, 3000);
    const eased = room.params.camera.keys[0]!;
    expect(room.how).toBe('camera');
    expect(eased.zoom).toBeGreaterThan(1.05);
    expect(beatFrames(court(), 0, 3000).length).toBeGreaterThan(0);
    expect(beatFrames(room.params, 0, 3000)).toEqual([]);
    const r = joinRoomCut(side(court(), MS), side(room.params, LONG, [[0, 3000]]), join, fps)!;
    expect(r.next).toBeUndefined();
    expect(r.prev!.params.camera.keys).toEqual([key(0), key(end - 1120), key(end, eased.zoom, eased.x, eased.y)]);
    expect(r.prev!.note).toBe("ends on the next shot's framing of this place: the camera moves there over its last 1120 ms (KI-760)");
    // Without the spans he stands in, the builder's first way is taken: the beat's shot opens on the whole set, and the
    // judge is in his room while he stands there.
    const free = joinRoomCut(side(court(), MS), side(room.params, LONG), join, fps)!;
    expect(free.next!.params.camera.keys[0]).toEqual(key(0));
    expect(beatFrames(free.next!.params, 0, 3000).length).toBeGreaterThan(0);
  });

  it('a beat held to the shot’s end: the next shot opens on its framing and moves on to its own', () => {
    const room = roomOf(3000, LONG - 60);
    const eased = room.params.camera.keys.at(-1)!;
    expect(eased).toMatchObject({ atMs: LONG - 60 });
    expect(eased.zoom).toBeGreaterThan(1.05);
    const r = joinRoomCut(side(room.params, LONG, [[3000, LONG - 60]]), side(court([key(0), key(2000, 1.1, 0.02)]), MS), join, fps)!;
    expect(r.prev).toBeUndefined();
    expect(r.next!.params.camera.keys).toEqual([key(0, eased.zoom, eased.x, eased.y), key(2000, 1.1, 0.02)]);
    expect(r.next!.note).toBe("opens on the last shot's framing of this place and its own camera moves on from there (KI-760)");
  });

  it('no camera moves under a moment of his out of the corner: a pop-up over the end of the shot before leaves the cut as it is, one earlier in it does not', () => {
    const room = roomOf(0, 3000);
    expect(joinRoomCut(side(court(), MS, [[3000, MS]]), side(room.params, LONG, [[0, 3000]]), join, fps)).toBeNull();
    expect(joinRoomCut(side(court(), MS, [[500, 2500]]), side(room.params, LONG, [[0, 3000]]), join, fps)!.prev!.params.camera.keys.map((k) => k.atMs)).toEqual([0, end - 1120, end]);
    // He stands large on both sides of the cut, on two framings: neither may move, and the continuity check names it.
    const [a, b] = [scene(COURT, people().map(here), [key(0, 1.16, -0.068)]), scene(COURT, people().map(here), [key(0, 1.1, -0.045)])];
    expect(joinRoomCut(side(a, MS, [[0, MS]]), side(b, MS, [[0, MS]]), join, fps)).toBeNull();
    expect(continuityFlags([
      { id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: a },
      { id: 'SH002', template: 'stage', startMs: MS, endMs: 2 * MS, params: b },
    ]).map((f) => f.kind)).toEqual(['REFRAME']);
  });

  it('never by cutting someone off: a framing under him that ends above the feet of people the shot beside it holds is not taken by that shot', () => {
    // At the floor line the whole set holds them to their feet; a picture 12% closer on the set's left ends above them.
    const whole = scene(COURT, people(0.95));
    const close = scene(COURT, people(0.95), [key(0, 1.12, -0.053)]);
    expect([holdsEveryoneAt(whole, end), holdsEveryoneAt(close, 0)]).toEqual([true, false]);
    calls.length = 0;
    expect(joinRoomCut(side(whole, MS), side(close, LONG, [[0, 3000]]), join, fps)).toBeNull();
    expect(calls).toEqual(['join']);
    // Free to move, the closer shot opens on the whole set instead, and holds them.
    const free = joinRoomCut(side(whole, MS), side(close, LONG), join, fps)!;
    expect(free.prev).toBeUndefined();
    expect(free.next!.params.camera.keys).toEqual([key(0)]);
  });

  it('only a straight cut within one place that changes the framing a little: a dip or a fade, another place and a plain change are left alone', () => {
    const room = roomOf(0, 3000);
    const next = side(room.params, LONG, [[0, 3000]]);
    calls.length = 0;
    expect(joinRoomCut(side(court(), MS), { ...next, transitionIn: 'dip' }, join, fps)).toBeNull();
    expect(joinRoomCut(side(court(), MS), { ...next, transitionIn: 'fade' }, join, fps)).toBeNull();
    expect(joinRoomCut(side(scene(OFFICE, people()), MS), next, join, fps)).toBeNull();
    expect(joinRoomCut(side(court([key(0, 1.6, 0.05, 0.1)]), MS), next, join, fps)).toBeNull();
    expect(calls).toEqual([]);
    // The same framing on both sides: the builder's join has nothing to do.
    expect(joinRoomCut(side(court(room.params.camera.keys.slice(0, 1)), MS), next, join, fps)).toBeNull();
    expect(calls).toEqual(['join']);
  });
});

describe('someone stands from their first shot of a place where a later shot of it needs them, so that shot does not move them at its cut (KI-774)', () => {
  // Render 4's office: a phone analyst alone in the middle of it for two shots; in the third, two masked men walk on
  // beside him, and there was room for them all only with him further over. Built once, that shot moved him at its cut.
  const shapes = (path: string) => (path.includes('/wide-') ? 1 : path.startsWith('cast/characters/') ? 0.9 : null);
  const half = (0.5 * 0.9) / FRAME_ASPECT / 2;
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const walksOn = (id: string, who: string, x: number, atMs: number) => actor(id, who, x, { enter: { atMs, from: 'right' } });
  const build = (shots: PlannedScene[]) => buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: shapes, places: { rooms: new Map(), vehicles: new Map() } });
  const at = (p: RenderStageParams, id: string) => p.actors.find((a) => a.id === id)!.x;

  it('the analyst stands from his first shot where the shot the robbers walk on in needs him: its cut moves no one, and no one stands on anyone', () => {
    // Room for all four abreast within the overlap rule, not for three of them beside him where he was staged.
    expect(2 * half + 3 * (2 - 2 * MAX_OVERLAP) * half).toBeLessThan(0.92);
    expect(0.52 + 3 * (2 - 2 * MAX_OVERLAP) * half + half).toBeGreaterThan(0.96);
    const shots = [
      planned('SH001', 0, scene(OFFICE, [actor('a', 'analyst', 0.52)])),
      planned('SH002', 1, scene(OFFICE, [actor('a', 'analyst', 0.52)])),
      planned('SH003', 2, scene(OFFICE, [actor('a', 'analyst', 0.52), walksOn('r1', 'robber-1', 0.64, 1500), walksOn('r2', 'robber-2', 0.76, 1800), walksOn('r3', 'robber-3', 0.88, 2100)])),
    ];
    const built = build(shots);
    const office = built.final.map((s) => s.params as RenderStageParams);
    expect(Math.abs(at(office[0]!, 'a') - 0.52)).toBeGreaterThan(0.05);
    expect(office.map((p) => at(p, 'a'))).toEqual([at(office[0]!, 'a'), at(office[0]!, 'a'), at(office[0]!, 'a')]);
    expect(spacingFaults(office[2]!, shapes).overlaps).toBe(0);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['1 person(s) stand where a later shot of this place needs them, so it does not move them at its cut (KI-774)']));
    // The second robber, spread between the first and the analyst, has no way on clear of them (the first is on by the
    // left before), nor could be there from a straight cut (the shot before showed the office without the robbers): they
    // are there from the first frame, the cut into the shot dipping through black, a move in time (KI-884), and the check
    // finds nothing.
    expect(built.final.map((s) => s.transitionIn)).toEqual([undefined, undefined, 'dip']);
    expect(built.reports[2]!.notes).toEqual(expect.arrayContaining(['1 person(s) new to the place with no other way on there from the first frame, the cut into the shot dipping through black, a move in time, rather than pop up from nothing where they stand (KI-884)']));
    expect((built.final[2]!.params as RenderStageParams).actors.find((x) => x.id === 'r2')!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(continuityFlags(built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params, ...(s.transitionIn ? { transitionIn: s.transitionIn } : {}) }))).map((f) => f.detail)).toEqual([]);
  });

  it('someone who walked off and comes back later may come back anywhere: their first shot keeps the spot staged for them', () => {
    // An officer stands by the door through the cut; the analyst walks off and comes back with two masked men, and
    // there is room for them all only with him further over than he stood.
    const shots = [
      planned('SH001', 0, scene(OFFICE, [actor('o', 'officer', 0.17), actor('a', 'analyst', 0.52, { exit: { atMs: 2000, to: 'right' } })])),
      planned('SH002', 1, scene(OFFICE, [actor('o', 'officer', 0.17), actor('a', 'analyst', 0.52, { enter: { atMs: 1000, from: 'right' } }), walksOn('r1', 'robber-1', 0.64, 1500), walksOn('r2', 'robber-2', 0.76, 1800)])),
    ];
    const built = build(shots);
    const [first, second] = built.final.map((s) => s.params as RenderStageParams);
    expect([at(first!, 'o'), at(second!, 'o')]).toEqual([0.17, 0.17]);
    expect(0.52 - at(second!, 'a')).toBeGreaterThan(0.1);
    expect(at(first!, 'a')).toBe(0.52);
    expect(spacingFaults(second!, shapes).overlaps).toBe(0);
    expect(built.reports[0]!.notes.join(' ')).not.toMatch(/KI-774/);
  });

  it('with no room for them all even with the poses of this shot alone, they are squeezed a little past the overlap rule, and the shot says so', () => {
    const wide = (id: string, x: number) => actor(id, `wide-${id}`, x);
    const built = build([planned('SH001', 0, scene(OFFICE, [wide('w1', 0.4), wide('w2', 0.5), wide('w3', 0.6), wide('w4', 0.7)]))]);
    const p = built.final[0]!.params as RenderStageParams;
    const xs = p.actors.map((a) => a.x).sort((u, v) => u - v);
    const hw = 0.5 / FRAME_ASPECT / 2;
    const overlaps = xs.slice(1).map((x, i) => (2 * hw - (x - xs[i]!)) / (2 * hw));
    expect(Math.max(...overlaps)).toBeGreaterThan(MAX_OVERLAP);
    expect(Math.max(...overlaps)).toBeLessThan(0.26);
    expect(built.reports[0]!.notes.join(' ')).toMatch(/no room for them all within the overlap rule: squeezed evenly, two overlapping by up to 2\d% of the narrower drawing, not 15% \(KI-774\)/);
  });
});

describe('a beat timed by a word stays on its word for someone already here at the cut (KI-818)', () => {
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (story: PlannedScene[]) => buildScenes({ planned: story, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.45, places: { rooms: new Map(), vehicles: new Map() } });
  // As the choreographer stages story 1's SH021 and SH022: the officer standing in the office, then staged to pop up
  // pushing the door at 1.75 s (the plan's placeholder, the drawing's base pose, before it) and to look down at the
  // desk at 3.35 s; the clerk at their desk through both.
  const story = [
    planned('SH001', 0, scene(OFFICE, [actor('o', 'officer', 0.6), actor('c', 'clerk', 0.3)])),
    planned('SH002', 1, scene(OFFICE, [actor('o', 'officer', 0.6, { enter: { atMs: 1750, from: 'none' }, poses: [pose(0, 'officer'), pose(1750, 'officer', 'pushing-door'), pose(3350, 'officer', 'looking-down')] }), actor('c', 'clerk', 0.3)])),
  ];
  const built = build(story);
  const officer = (built.final[1]!.params as RenderStageParams).actors.find((a) => a.id === 'o')!;

  it('still standing at the cut, they are there from its first frame in the pose they were last seen in, and push the door at 1.75 s', () => {
    expect(officer.enter).toEqual({ atMs: 0, from: 'here' });
    expect(officer.poses.map((q) => [q.atMs, q.sprite])).toEqual([
      [0, sprite('officer')],
      [1750, sprite('officer', 'pushing-door')],
      [3350, sprite('officer', 'looking-down')],
    ]);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining(['1 person(s) already here come on in the pose they were last seen in here (1 of them taking the pose they come on in when the shot has them come on, KI-818) (KI-762)']));
    expect(continuityFlags(built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })))).toEqual([]);
  });
});

describe('a camera that moves in and straight back out is mended keeping the framing the next shot runs on from (KI-853)', () => {
  const aspects = new Map<string, number>([
    [sprite('judge'), 0.45],
    [sprite('clerk'), 0.45],
  ]);
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (story: PlannedScene[]) => buildScenes({ planned: story, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: (path) => aspects.get(path) ?? null, places: { rooms: new Map(), vehicles: new Map() } });
  // In 30% and held a second, then back out to 4% closer than it opened: story 1's SH093 did so in the court, and the
  // next shot of the court opened a little closer still. Moving back out to 4% is too small a move of its own to keep.
  const pumped = () => scene(COURT, [actor('j', 'judge', 0.5, { y: 0.8 })], [key(0), key(1200, 1.3), key(2200, 1.3), key(3400, 1.04)]);

  it('the next shot of the place running on from its end: the move in left out, it ends where it did', () => {
    const built = build([planned('SH001', 0, pumped()), planned('SH002', 1, scene(COURT, [here(actor('j', 'judge', 0.5, { y: 0.8 }))], [key(0, 1.06), key(2500, 1.1)]))]);
    const keys = (built.final[0]!.params as RenderStageParams).camera.keys;
    expect(keys).toEqual([key(0), key(3400, 1.04)]);
    expect(breaths(keys)).toEqual([]);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining([expect.stringContaining('straight back out 20% with 1000 ms between, which reads as the picture breathing: the move in it would undo left out (KI-825)')]));
    // The next shot opens where it ends and moves on in from there: no move back in across the cut.
    expect((built.final[1]!.params as RenderStageParams).camera.keys).toEqual([key(0, 1.04), key(2500, 1.1)]);
    expect(continuityFlags(built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })))).toEqual([]);
  });

  it('the next shot elsewhere: one slow move in instead, to the framing it turned at, where it stays', () => {
    const built = build([planned('SH001', 0, pumped()), planned('SH002', 1, scene(OFFICE, [actor('c', 'clerk', 0.5, { y: 0.8 })]))]);
    const keys = (built.final[0]!.params as RenderStageParams).camera.keys;
    expect(keys).toEqual([key(0), key(3400, 1.3)]);
    expect(breaths(keys)).toEqual([]);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining([expect.stringContaining('one slow move in instead, to the framing it turned at over 3400 ms, where it stays (KI-825)')]));
  });
});

describe('a cut within one place that slides the same picture is a cut in or out, its first move at a camera pace (KI-854)', () => {
  const aspects = new Map<string, number>([[sprite('judge'), 0.45]]);
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (story: PlannedScene[]) => buildScenes({ planned: story, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: (path) => aspects.get(path) ?? null, places: { rooms: new Map(), vehicles: new Map() } });
  const judge = (o: Partial<StageActor> = {}) => actor('j', 'judge', 0.5, { y: 0.8, ...o });

  it('opening 17% wider than the last shot ended, the shot cuts out 1.4 times instead; its push in then takes a camera’s time', () => {
    // The last shot ends at 1.5; this one opens at 1.25 (a change of 20%, no plain one) and pushes in to 1.45 in 800 ms.
    const built = build([planned('SH001', 0, scene(COURT, [judge()], [key(0, 1.5)])), planned('SH002', 1, scene(COURT, [here(judge())], [key(0, 1.25), key(800, 1.45)]))]);
    const keys = (built.final[1]!.params as RenderStageParams).camera.keys;
    // Cut out to 1.5 / 1.4 (7% from its own opening, where carrying 1.5 on is 20%), then the push in eased over the
    // time a camera takes for its 35%: no jump a few frames after the cut.
    expect(keys[0]).toMatchObject({ atMs: 0, zoom: 1.071 });
    expect(keys[1]).toMatchObject({ zoom: 1.45, atMs: paceMs(1.45 / 1.071 - 1) });
    expect(openingKeepsPace(keys)).toBe(true);
    const notes = built.reports[1]!.notes;
    expect(notes).toEqual(expect.arrayContaining([expect.stringMatching(/^cuts out from the last shot's framing of this place: .* its own opening 17% wider is a plain change of size \(KI-734, KI-854\)$/)]));
    expect(notes).toEqual(expect.arrayContaining([expect.stringMatching(/^cuts in or out from the last shot's framing of this place, then moved 35% of the frame in 800 ms.*\(KI-825, KI-854\)$/)]));
    expect(continuityFlags(built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })))).toEqual([]);
  });
});
