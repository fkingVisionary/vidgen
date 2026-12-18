import { RENDER_LIMITS, RenderStageParams, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import { ARRIVE_MS } from './places.ts';
import { spritePath } from './types.ts';
import { buildScenes } from './build.ts';
import type { PlannedScene } from './plan.ts';
import { GLIDE_NOTE, STEP_MS, walkFor, walksInStride, type DrawnPoses } from './walking.ts';

/**
 * Story 1 rebuilt (KI-859): 31 people walked on or off by a side in a standing drawing, gliding across the floor. The
 * masked man carrying two boxes, the officer standing guard, the RKP officer holding a paper: each has a drawing of
 * theirs on the move holding what they hold.
 */

const SET = 'cast/sets/set-a-hangar.png';
const MAN = 'a-masked-man-in-a-balaclava';
const OFFICER = 'stockholm-police-officer-3';
const RKP = 'rkp-officer-1';
const READER = 'newspaper-reader';
const pose = (who: string, key: string) => spritePath.pose(who, key);
const keyOf = (sprite: string | null) => sprite?.split('/').pop()!.replace(/\.png$/, '') ?? null;
const drawingsOf = (who: string, keys: string[]) => new Map(keys.map((k) => [pose(who, k), 1] as const));
const all = () => true;

const MAN_DRAWS = drawingsOf(MAN, ['base', 'carrying-two-boxes', 'carrying-bag', 'hop-out-with-bag', 'walk-carrying', 'walk-armed', 'walk-away', 'stride-away-left', 'bag-over-shoulder-step', 'climbing-aboard']);
const OFFICER_DRAWS = drawingsOf(OFFICER, ['base', 'standing-guard', 'looking-down-at-desk', 'shrug-cap-in-hand', 'walking', 'stepping-in', 'entering-helmet', 'walking-gear-bag', 'walking-toward-camera']);
const RKP_DRAWS = drawingsOf(RKP, ['base', 'holding-paper', 'pinning-card', 'reading-paper', 'point-with-report', 'walking-holding-paper', 'walking-with-paper']);
const READER_DRAWS = drawingsOf(READER, ['base', 'unfolding-papers', 'holding-two-papers', 'jogging', 'jogging-look-back']);

const actor = (id: string, x: number, poses: [number, string][], o: Partial<StageActor> = {}): StageActor =>
  ({ id, poses: poses.map(([atMs, sprite]) => ({ atMs, sprite })), x, y: 0.85, height: 0.4, enter: { atMs: 0, from: 'here' }, hops: [], talk: [], zIndex: 10, ...o }) as StageActor;
const scene = (actors: StageActor[]) =>
  RenderStageParams.parse({ set: { colour: '#dddddd', background: SET }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const posesOf = (p: RenderStageParams, id: string) => p.actors.find((a) => a.id === id)!.poses.map((x) => [x.atMs, keyOf(x.sprite)] as const);
const drawn: DrawnPoses = new Map([
  [MAN, MAN_DRAWS],
  [OFFICER, OFFICER_DRAWS],
  [RKP, RKP_DRAWS],
  [READER, READER_DRAWS],
]);

describe('the walking drawing someone walks on or off in (KI-859)', () => {
  it('holds what the standing drawing holds', () => {
    // Two boxes carried: the walk carrying (what it carries unnamed, carried the same way).
    expect(keyOf(walkFor(pose(MAN, 'carrying-two-boxes'), MAN_DRAWS, all))).toBe('walk-carrying');
    // A paper held: the walk holding a paper, the one held the same way first.
    expect(keyOf(walkFor(pose(RKP, 'holding-paper'), RKP_DRAWS, all))).toBe('walking-holding-paper');
    // Reading a paper: a paper is a thing they hold in another drawing, so it is held here too.
    expect(keyOf(walkFor(pose(RKP, 'reading-paper'), RKP_DRAWS, all))).not.toBeNull();
  });

  it('holds nothing where the standing drawing holds nothing, and names nothing it does not', () => {
    // Standing guard, or looking down at a desk (a desk is held in none of their drawings): the plain walk, over a step
    // in, a helmet carried in, a gear bag.
    expect(keyOf(walkFor(pose(OFFICER, 'standing-guard'), OFFICER_DRAWS, all))).toBe('walking');
    expect(keyOf(walkFor(pose(OFFICER, 'looking-down-at-desk'), OFFICER_DRAWS, all))).toBe('walking');
    // Without the plain walk, the step in (it names nothing), not the walk towards us (drawn for a beat of its own).
    const noWalk = new Map([...OFFICER_DRAWS].filter(([d]) => keyOf(d) !== 'walking'));
    expect(keyOf(walkFor(pose(OFFICER, 'standing-guard'), noWalk, all))).toBe('stepping-in');
    // Pinning a card (a card is held in none of their drawings): both walks carry a paper, so none.
    expect(walkFor(pose(RKP, 'pinning-card'), RKP_DRAWS, all)).toBeNull();
    // The masked man empty-handed: his walks carry or are armed, go away or to one side, or name a bag.
    expect(walkFor(pose(MAN, 'base'), MAN_DRAWS, all)).toBeNull();
    // A paper held: a walk carrying, naming nothing, holds the same thing in another way, if anything (none).
    expect(walkFor(pose(RKP, 'holding-paper'), drawingsOf(RKP, ['holding-paper', 'walk-carrying']), all)).toBeNull();
  });

  it('most in common with the standing drawing first, before a drawing named a walk', () => {
    // Coming in holding a paper holds it the same way (a thing and a way in common); the walk has the paper only.
    const draws = drawingsOf(RKP, ['holding-paper', 'walking-with-paper', 'entering-holding-paper']);
    expect(keyOf(walkFor(pose(RKP, 'holding-paper'), draws, all))).toBe('entering-holding-paper');
  });

  it('takes no walk drawn for a beat of its own, nor one the run does not have', () => {
    // Unfolding papers, held: the plain jog holds none, the other looks back.
    expect(walkFor(pose(READER, 'unfolding-papers'), READER_DRAWS, all)).toBeNull();
    expect(walkFor(pose(READER, 'base'), READER_DRAWS, all)).toBe(pose(READER, 'jogging'));
    expect(walkFor(pose(READER, 'base'), READER_DRAWS, (d) => keyOf(d) !== 'jogging')).toBeNull();
  });
});

describe('walking on and off in a walking drawing (KI-859)', () => {
  const SCENE_MS = 5000;

  it('walks on until they arrive, and off from setting off, standing in their own drawing between', () => {
    const p = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 225, from: 'left' }, exit: { atMs: 3000, to: 'right' } })]);
    const r = walksInStride(p, SCENE_MS, { drawn, has: all });
    expect(posesOf(r.params, 'a1')).toEqual([
      [0, 'standing-guard'],
      [225, 'walking'],
      [225 + ARRIVE_MS, 'standing-guard'],
      [3000, 'walking'],
    ]);
    expect(r.glides).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/a1 walk on or off in a walking drawing/);
  });

  it('walks through a stand of STEP_MS or less between arriving and setting off', () => {
    const off = 225 + ARRIVE_MS + STEP_MS;
    const p = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 225, from: 'right' }, exit: { atMs: off, to: 'left' } })]);
    expect(posesOf(walksInStride(p, SCENE_MS, { drawn, has: all }).params, 'a1')).toEqual([
      [0, 'standing-guard'],
      [225, 'walking'],
    ]);
  });

  it('keeps a pose starting on the way where it started: a turn starts one, its head kept from there', () => {
    // Turned round 500 ms after setting off (KI-740): the walk is two poses, the second starting at the turn.
    const p = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'standing-guard')], [3500, pose(OFFICER, 'standing-guard')]], { exit: { atMs: 3000, to: 'left' }, turns: [3500] })]);
    expect(posesOf(walksInStride(p, SCENE_MS, { drawn, has: all }).params, 'a1')).toEqual([
      [0, 'standing-guard'],
      [3000, 'walking'],
      [3500, 'walking'],
    ]);
  });

  it('leaves the poses before and after as they are, and a change of pose on the way', () => {
    // Off to the right from a pose held after another: only the one they set off in is walked.
    const p = scene([actor('a1', 0.3, [[0, pose(RKP, 'reading-paper')], [1000, pose(RKP, 'holding-paper')]], { exit: { atMs: 2160, to: 'right' } })]);
    expect(posesOf(walksInStride(p, SCENE_MS, { drawn, has: all }).params, 'a1')).toEqual([
      [0, 'reading-paper'],
      [1000, 'holding-paper'],
      [2160, 'walking-holding-paper'],
    ]);
  });

  it('glides as before with no walking drawing holding what they hold, and says so', () => {
    const p = scene([actor('a1', 0.3, [[0, pose(MAN, 'base')]], { enter: { atMs: 320, from: 'left' } })]);
    const r = walksInStride(p, SCENE_MS, { drawn, has: all });
    expect(r.params).toBe(p);
    expect(r.glides).toEqual(['a1']);
    expect(r.notes.join(' ')).toMatch(/a1 still glide/);
  });

  it('leaves alone a walk drawn on the move, a seated drawing, and anyone not coming on or going off by a side', () => {
    const p = scene([
      actor('a1', 0.2, [[0, pose(OFFICER, 'walking')]], { enter: { atMs: 225, from: 'left' } }),
      actor('a2', 0.4, [[0, pose(OFFICER, 'seated-at-desk')]], { enter: { atMs: 225, from: 'left' } }),
      actor('a3', 0.6, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 225, from: 'none' }, exit: { atMs: 3000, to: 'none' } }),
      actor('a4', 0.8, [[0, pose(OFFICER, 'standing-guard')]]),
    ]);
    const r = walksInStride(p, SCENE_MS, { drawn, has: all });
    expect(r.params).toBe(p);
    expect(r.glides).toEqual([]);
  });

  it('is not more poses than the render takes', () => {
    const many: [number, string][] = Array.from({ length: RENDER_LIMITS.stage.maxPoses }, (_, i) => [i * 100, pose(OFFICER, i % 2 ? 'shrug-cap-in-hand' : 'standing-guard')]);
    const p = scene([actor('a1', 0.3, many, { enter: { atMs: 50, from: 'left' } })]);
    const r = walksInStride(p, SCENE_MS, { drawn, has: all });
    expect(r.params).toBe(p);
    expect(r.glides).toEqual(['a1']);
  });
});

describe('the report counts who still glides on or off (GLIDE, KI-859)', () => {
  const SCENE_MS = 5000;
  const glides = (p: RenderStageParams, seated?: (sprite: string) => boolean) =>
    continuityFlags([{ id: 'S1', template: 'stage', startMs: 0, endMs: SCENE_MS, params: p }], undefined, seated, { glides: true }).filter((f) => f.kind === 'GLIDE');

  it('flags each way on or off by a side in a standing drawing, and none once they walk', () => {
    const p = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 225, from: 'left' }, exit: { atMs: 3000, to: 'right' } })]);
    const before = glides(p);
    expect(before.map((f) => f.detail)).toEqual([
      `GLIDE S1 ${OFFICER} (standing-guard): walks on from the left at 225 ms in a drawing not on the move`,
      `GLIDE S1 ${OFFICER} (standing-guard): walks off to the right at 3000 ms in a drawing not on the move`,
    ]);
    expect(glides(walksInStride(p, SCENE_MS, { drawn, has: all }).params)).toEqual([]);
  });

  it('is not checked unless asked', () => {
    const p = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 225, from: 'left' } })]);
    expect(continuityFlags([{ id: 'S1', template: 'stage', startMs: 0, endMs: SCENE_MS, params: p }]).filter((f) => f.kind === 'GLIDE')).toEqual([]);
  });

  it('flags no one walking on in a walk, seated, popping in or standing here, nor coming from below', () => {
    const p = scene([
      actor('a1', 0.2, [[0, pose(OFFICER, 'walking')]], { enter: { atMs: 225, from: 'left' } }),
      actor('a2', 0.4, [[0, pose(OFFICER, 'seated-at-desk')]], { enter: { atMs: 225, from: 'right' } }),
      actor('a3', 0.5, [[0, pose(OFFICER, 'at-the-wheel')]], { exit: { atMs: 900, to: 'right' } }),
      actor('a4', 0.6, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 225, from: 'none' }, exit: { atMs: 3000, to: 'none' } }),
      actor('a5', 0.7, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 225, from: 'bottom' } }),
      actor('a6', 0.8, [[0, pose(OFFICER, 'standing-guard')]]),
    ]);
    expect(glides(p, (sprite) => sprite.endsWith('at-the-wheel.png'))).toEqual([]);
    // Without the measure of who is seated, a drawing at the wheel stands.
    expect(glides(p).map((f) => f.detail)).toEqual([`GLIDE S1 ${OFFICER} (at-the-wheel): walks off to the right at 900 ms in a drawing not on the move`]);
  });
});

describe('in the scene builder (KI-859)', () => {
  const MS = 4000;
  const ELSEWHERE = 'cast/sets/set-a-yard.png';
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (shots: PlannedScene[]) =>
    buildScenes({
      planned: shots,
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'calm',
      spriteAspect: () => 0.5,
      places: { rooms: new Map(), vehicles: new Map() },
    });
  const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params, ...(x.transitionIn ? { transitionIn: x.transitionIn } : {}) }));
  // The masked man carrying two boxes goes where he stands mid-shot: a pass after the shot's own staging has him walk
  // off by a side instead (KI-828), the officer standing guard there through the cut to the hangar's next shot.
  const story = (walks: boolean) => [
    planned('SH001', 0, scene([actor('a1', 0.3, [[0, pose(OFFICER, 'standing-guard')]]), actor('a2', 0.7, [[0, pose(MAN, 'carrying-two-boxes')]], { exit: { atMs: 1500, to: 'none' } })])),
    planned('SH002', MS, scene([actor('b1', 0.3, [[0, pose(OFFICER, 'standing-guard')]])])),
    // Elsewhere in the story he is drawn walking with boxes, or not; and the officer, with no walking drawing in the
    // story, walks on there standing guard.
    planned('SH003', 2 * MS, {
      ...scene([actor('c1', 0.7, [[0, pose(MAN, walks ? 'walk-carrying' : 'base')]]), actor('c2', 0.25, [[0, pose(OFFICER, 'standing-guard')]], { enter: { atMs: 500, from: 'left' } })]),
      set: { colour: '#dddddd', background: ELSEWHERE },
    }),
  ];

  it('someone a later pass sends off by a side walks off in a walking drawing of theirs, the row saying so', () => {
    const built = build(story(true));
    const first = built.final[0]!.params as RenderStageParams;
    expect(first.actors.find((x) => x.id === 'a2')!.exit).toEqual({ atMs: 1500, to: 'right' });
    expect(posesOf(first, 'a2')).toEqual([
      [0, 'carrying-two-boxes'],
      [1500, 'walk-carrying'],
    ]);
    expect(RenderStageParams.safeParse(first).success).toBe(true);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['a2 walk on or off in a walking drawing of theirs rather than glide in a standing one (KI-859)']));
    // The officer glides on, named once (by the shot's own staging, not again once every way on and off is final).
    expect(built.reports[2]!.notes.filter((n) => n.endsWith(GLIDE_NOTE))).toEqual([`c2${GLIDE_NOTE}`]);
    expect(continuityFlags(checked(built), undefined, undefined, { glides: true }).map((f) => f.detail)).toEqual([`GLIDE SH003 ${OFFICER} (standing-guard): walks on from the left at 500 ms in a drawing not on the move`]);
  });

  it('with no walking drawing of theirs they glide off as before, a note and the check saying so', () => {
    const built = build(story(false));
    const first = built.final[0]!.params as RenderStageParams;
    expect(first.actors.find((x) => x.id === 'a2')!.exit).toEqual({ atMs: 1500, to: 'right' });
    // A pose starts at the turn to the way they go (KI-740), in the same drawing.
    expect(posesOf(first, 'a2')).toEqual([
      [0, 'carrying-two-boxes'],
      [1500, 'carrying-two-boxes'],
    ]);
    expect(built.reports[0]!.notes.filter((n) => n.endsWith(GLIDE_NOTE))).toEqual([`a2${GLIDE_NOTE}`]);
    expect(continuityFlags(checked(built), undefined, undefined, { glides: true }).map((f) => f.detail)).toEqual([
      `GLIDE SH001 ${MAN} (carrying-two-boxes): walks off to the right at 1500 ms in a drawing not on the move`,
      `GLIDE SH003 ${OFFICER} (standing-guard): walks on from the left at 500 ms in a drawing not on the move`,
    ]);
  });
});
