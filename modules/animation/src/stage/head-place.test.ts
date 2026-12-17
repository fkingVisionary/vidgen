import { RenderStageParams, type StageActor, type StagePose } from '@docengine/core';
import { facingAt, poseIndexAt, poseShiftOf } from '@docengine/render';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { figureAt } from './captions.ts';
import { actorHalfWidth, poseShift } from './motion.ts';
import { blockingAfter, keepBlocking } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { MAX_POSE_SHIFT, figureSizeOf, headPlaceOf, headXOfAlpha, measurePoseScales, measurePoses, withHeadsKept, type PoseHead } from './pose-scale.ts';
import { FRAME_ASPECT, MAX_OVERLAP, halfWidth } from './rules.ts';
import { spaceActors, spacingFaults, turnsKeptClear } from './spacing.ts';

/**
 * KI-735: one head place per person, whatever the pose. The picture model puts the head in a different place across
 * each pose's picture (an arm flung out, a sack swung aboard), and the stage stood every pose on the actor's one spot,
 * so a change of pose slid the head sideways: story 1's cut measured up to a tenth of the person's height, and the
 * hand-made cut had to pad its drawings so each head sat at its picture's middle. Each later pose is now moved
 * sideways by the difference, so the head stays put and the body moves under it.
 */

const ROBBER = (pose: string) => `cast/characters/robber/${pose}.png`;
const HEADS = new Map<string, PoseHead>([
  [ROBBER('base'), { x: 0.5, aspect: 0.5 }], // head on the middle
  [ROBBER('swing'), { x: 0.3, aspect: 0.8 }], // a sack swung out on the right: head 0.16 of the height left of the middle
  [ROBBER('kneel'), { x: 0.55, aspect: 0.9 }], // head 0.045 right of the middle, drawn at 0.8: 0.036
  [ROBBER('nudge'), { x: 0.505, aspect: 0.5 }], // 0.0025: a pixel or two
  [ROBBER('lying'), { x: 0.2, aspect: 1.5 }], // lying down: the head is not at the picture's top
  [ROBBER('wild'), { x: 0.05, aspect: 1.1 }], // 0.495: only a mis-measure moves a pose this far
]);
const headOf = (sprite: string) => HEADS.get(sprite);

const pose = (atMs: number, name: string, extra: Partial<StagePose> = {}): StagePose => ({ atMs, sprite: ROBBER(name), ...extra });
const actor = (id: string, poses: StagePose[], x = 0.5, extra: Partial<StageActor> = {}): StageActor => ({
  id,
  poses,
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...extra,
});
const scene = (actors: StageActor[], background = 'cast/sets/depot.png') =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });

/** A cartoon figure on a transparent picture: a big round head (`head` × height across) centred at `headX` of the width, a body under the middle. */
async function figure(w: number, h: number, headX: number, head = 0.4): Promise<Uint8Array> {
  const r = Math.round((head * h) / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><circle cx="${headX * w}" cy="${r}" r="${r}" fill="#000"/><rect x="${w * 0.3}" y="${2 * r}" width="${w * 0.4}" height="${h - 2 * r}" fill="#000"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

describe('where a head is across its picture', () => {
  it('the middle of the widest runs across the top of the figure; a raised hand beside it is left out', () => {
    const width = 20;
    const height = 40;
    const alpha = new Uint8Array(width * height);
    // Two empty rows (a faint fringe is not the figure), a head 6 wide at x 4 to 9, a body under it, a hand at x 15 to 16.
    for (let y = 2; y < 14; y++) for (let x = 4; x < 10; x++) alpha[y * width + x] = 255;
    for (let y = 14; y < height; y++) for (let x = 2; x < 14; x++) alpha[y * width + x] = 255;
    for (let y = 2; y < 6; y++) for (let x = 15; x < 17; x++) alpha[y * width + x] = 255;
    expect(headXOfAlpha(alpha, width, height)).toBeCloseTo(7 / 20, 9);
    expect(headXOfAlpha(new Uint8Array(width * height), width, height)).toBeNull();
  });

  it("is measured with a picture's size, and for every character sprite and base drawing a render has", async () => {
    const size = await figureSizeOf(await figure(200, 200, 0.3));
    expect(size!.headX).toBeCloseTo(0.3, 2);
    expect(size!.aspect).toBe(1);
    const files = new Map<string, Uint8Array>([
      [ROBBER('base'), await figure(100, 200, 0.5)],
      [ROBBER('swing'), await figure(160, 200, 0.35)],
      ['cast/props/sack.png', await figure(40, 40, 0.5)],
    ]);
    const measured = await measurePoses([ROBBER('swing'), 'cast/props/sack.png'], async (p) => files.get(p) ?? null);
    expect([...measured.heads.keys()].sort()).toEqual([ROBBER('base'), ROBBER('swing')]);
    expect(measured.heads.get(ROBBER('swing'))!.x).toBeCloseTo(0.35, 2);
    expect(measured.heads.get(ROBBER('swing'))!.aspect).toBeCloseTo(0.8, 9);
    // The scales are the same measure as before.
    expect(await measurePoseScales([ROBBER('swing'), 'cast/props/sack.png'], async (p) => files.get(p) ?? null)).toEqual(measured.scales);
  });
});

describe('each head kept where the first pose had it', () => {
  it('moves each later pose by the difference of the heads at their scales; noise, lying and mis-measured poses stay', () => {
    const p = scene([actor('a1', [pose(0, 'base'), pose(500, 'swing'), pose(1000, 'kneel', { scale: 0.8 }), pose(1500, 'nudge'), pose(2000, 'lying'), pose(2500, 'wild')])]);
    const out = withHeadsKept(p, headOf);
    expect(out.actors[0]!.poses.map((x) => x.dx)).toEqual([undefined, 0.16, -0.036, undefined, undefined, undefined]);
    expect(MAX_POSE_SHIFT).toBeLessThan(0.495);
    expect(RenderStageParams.safeParse(out).success).toBe(true);
    // The head stays put: the swing's head, moved, is where the base's is (as shares of the actor's height).
    const off = (h: PoseHead, scale = 1) => (h.x - 0.5) * h.aspect * scale;
    expect(off(HEADS.get(ROBBER('swing'))!) + 0.16).toBeCloseTo(off(HEADS.get(ROBBER('base'))!), 9);
  });

  it('the same moves for a flipped actor (the drawing mirrors them); the first upright pose is the anchor', () => {
    const flipped = withHeadsKept(scene([actor('a1', [pose(0, 'base'), pose(500, 'swing')], 0.5, { flip: true })]), headOf);
    expect(flipped.actors[0]!.poses.map((x) => x.dx)).toEqual([undefined, 0.16]);
    const lyingFirst = withHeadsKept(scene([actor('a1', [pose(0, 'lying'), pose(500, 'base'), pose(1000, 'swing')])]), headOf);
    expect(lyingFirst.actors[0]!.poses.map((x) => x.dx)).toEqual([undefined, undefined, 0.16]);
  });

  it('a pose drawn after a turn round is moved by the mirrored difference, so the head stays put across the turn (KI-740)', () => {
    const p = (turns?: number[]) => scene([actor('a1', [pose(0, 'kneel'), pose(500, 'base')], 0.5, turns ? { turns } : {})]);
    expect(withHeadsKept(p(), headOf).actors[0]!.poses.map((x) => x.dx)).toEqual([undefined, 0.045]);
    const turned = withHeadsKept(p([500]), headOf).actors[0]!;
    expect(turned.poses.map((x) => x.dx)).toEqual([undefined, -0.045]);
    // Where the head is drawn from the actor's spot (shares of the height), just before the turn and from it on.
    const headAt = (ms: number) => {
      const x = turned.poses[poseIndexAt(turned.poses, ms)]!;
      const h = HEADS.get(x.sprite)!;
      const flip = facingAt(turned, ms);
      return (flip ? -1 : 1) * (h.x - 0.5) * h.aspect + poseShiftOf(x, 1, flip);
    };
    expect(headAt(499)).toBeCloseTo(0.045, 9);
    expect(headAt(500)).toBeCloseTo(0.045, 9);
  });

  it('changes nothing for one pose or unmeasured poses, takes a move off the opening pose into where they stand, and gives the same answer twice', () => {
    const p = scene([actor('a1', [pose(0, 'base')]), actor('a2', [pose(0, 'base'), pose(500, 'swing')], 0.2, { id: 'a2', poses: [{ atMs: 0, sprite: 'cast/characters/ghost/base.png' }, { atMs: 500, sprite: 'cast/characters/ghost/run.png' }] })]);
    expect(withHeadsKept(p, headOf)).toBe(p);
    expect(withHeadsKept(p, () => undefined)).toBe(p);
    const stale = scene([actor('a1', [pose(0, 'base', { dx: 0.2 }), pose(500, 'swing')])]);
    const once = withHeadsKept(stale, headOf);
    expect(once.actors[0]!.poses.map((x) => x.dx)).toEqual([undefined, 0.16]);
    expect('dx' in once.actors[0]!.poses[0]!).toBe(false);
    // The opening pose is drawn where it was (KI-817): its move is now where they stand, and the swing keeps that head.
    expect(once.actors[0]!.x).toBeCloseTo(0.5 + (0.2 * 0.5) / FRAME_ASPECT, 9);
    expect(withHeadsKept(once, headOf)).toBe(once);
  });

  it('the pose they open in is never moved (KI-817): its head stays where it was drawn, facing either way, upright or not', () => {
    // Story 1's newspaper reader, kept on from a cut, opened in the pose they came on in, still moved to keep its head
    // on a base drawing taken off before it (KI-815); keeping the heads took that move off and they moved 2% of the frame.
    const headAt = headPlaceOf(headOf);
    const drawn = (a: StageActor, i: number) => a.x + headAt({ height: a.height, flip: facingAt(a, a.poses[i]!.atMs) }, a.poses[i]!);
    for (const [extra, dx] of [
      [{}, -0.16],
      [{ flip: true }, -0.16],
      [{ turns: [400] }, 0.16],
    ] as [Partial<StageActor>, number][]) {
      const kept = scene([actor('a1', [pose(0, 'swing', { dx: 0.16 }), pose(500, 'base')], 0.4, extra)]);
      const out = withHeadsKept(kept, headOf).actors[0]!;
      expect(drawn(out, 0)).toBeCloseTo(drawn(kept.actors[0]!, 0), 9);
      expect(drawn(out, 0)).toBeCloseTo(0.4, 9);
      expect(out.poses.map((x) => x.dx)).toEqual([undefined, dx]);
      // The later pose's head where the opening pose's is (mirrored after a turn, KI-740).
      expect(drawn(out, 1)).toBeCloseTo(drawn(out, 0), 9);
    }
    // Lying (no head measured as upright), the opening pose's move is where they stand all the same.
    const lying = scene([actor('a1', [pose(0, 'lying', { dx: 0.1 }), pose(500, 'base'), pose(1000, 'swing')])]);
    const up = withHeadsKept(lying, headOf).actors[0]!;
    expect(up.x).toBeCloseTo(0.5 + (0.1 * 0.5) / FRAME_ASPECT, 9);
    expect(up.poses.map((x) => x.dx)).toEqual([undefined, undefined, 0.16]);
  });
});

describe('a moved pose is boxed, spaced and remembered where it is drawn', () => {
  const moved = actor('a1', [pose(0, 'base'), pose(500, 'swing', { dx: 0.16 })]);
  const aspect = (sprite: string) => HEADS.get(sprite)?.aspect ?? null;

  it("is drawn to the side by its share of the actor's height, mirrored with the actor", () => {
    expect(poseShift(moved, moved.poses[1]!)).toBeCloseTo((0.16 * 0.5) / FRAME_ASPECT, 9);
    expect(poseShift({ ...moved, flip: true }, moved.poses[1]!)).toBeCloseTo((-0.16 * 0.5) / FRAME_ASPECT, 9);
    expect(Object.is(poseShift({ ...moved, flip: true }, moved.poses[0]!), 0)).toBe(true);
    const before = figureAt(moved, 0, aspect);
    const after = figureAt(moved, 600, aspect);
    expect((after.x0 + after.x1) / 2 - (before.x0 + before.x1) / 2).toBeCloseTo((0.16 * 0.5) / FRAME_ASPECT, 9);
    expect(after.x1 - after.x0).toBeCloseTo((0.5 * 0.8) / FRAME_ASPECT, 9);
  });

  it("its actor's widest reach counts the move, with and without the pictures' shapes", () => {
    expect(actorHalfWidth(moved, aspect)).toBeCloseTo((0.5 * 0.8) / FRAME_ASPECT / 2 + (0.16 * 0.5) / FRAME_ASPECT, 9);
    expect(actorHalfWidth(moved)).toBeCloseTo(halfWidth(moved) + (0.16 * 0.5) / FRAME_ASPECT, 9);
    expect(actorHalfWidth({ ...moved, poses: [moved.poses[0]!] }, aspect)).toBeCloseTo(Math.max(halfWidth(moved), (0.5 * 0.5) / FRAME_ASPECT / 2), 9);
  });

  it('people are spaced by where their moved poses reach', () => {
    const wide = (sprite: string) => (sprite.startsWith('cast/characters/') ? 0.6 : null);
    const pair = (dx?: number) => scene([actor('a1', [pose(0, 'base'), pose(500, 'swing', dx ? { dx } : {})], 0.4), actor('a2', [{ atMs: 0, sprite: 'cast/characters/clerk/base.png' }], 0.57)]);
    expect(spacingFaults(pair(), wide).overlaps).toBe(0);
    expect(spacingFaults(pair(0.2), wide).overlaps).toBe(1);
    expect(spacingFaults(spaceActors(pair(0.2), wide).params, wide).overlaps).toBe(0);
  });

  it('a cut back to the place puts the head where it was, whatever pose the next shot opens on', () => {
    const headAt = headPlaceOf(headOf);
    // The swing moved 0.16 so its head is where the base's is (on the actor's spot): the place remembers that head.
    const after = blockingAfter(scene([moved]), undefined, headAt);
    expect(after.get('robber')![0]!.head).toBeCloseTo(0.5, 9);
    // The next shot opens on the base drawing (every shot does): it stands on the same spot.
    expect(keepBlocking(scene([actor('b1', [pose(0, 'base')], 0.3)]), after, headAt).params.actors[0]!.x).toBeCloseTo(0.5, 9);
    // Opening on the swing instead: it stands where the swing was drawn, its head on the same place.
    expect(keepBlocking(scene([actor('b1', [pose(0, 'swing')], 0.3)]), after, headAt).params.actors[0]!.x).toBeCloseTo(0.5 + (0.16 * 0.5) / FRAME_ASPECT, 9);
    // Flipped, the head offsets mirror: the base drawing's head (on the middle) is still on the spot.
    expect(blockingAfter(scene([{ ...moved, flip: true }]), undefined, headAt).get('robber')![0]!.head).toBeCloseTo(0.5, 9);
    // Without the head measures: the picture's middle, moved with its pose; unmoved, the actor's x exactly (as before).
    expect(blockingAfter(scene([moved]), undefined).get('robber')![0]!.head).toBeCloseTo(0.5 + (0.16 * 0.5) / FRAME_ASPECT, 9);
    expect(blockingAfter(scene([actor('a1', [pose(0, 'base')], 0.42)]), undefined).get('robber')).toEqual([{ x: 0.42, head: 0.42 }]);
    expect(headAt({ height: 0.5, flip: false }, { sprite: 'cast/characters/ghost/base.png' })).toBe(0);
    expect(headAt({ height: 0.5, flip: false }, { sprite: ROBBER('lying'), dx: 0 })).toBe(0);
  });
});

describe('the scene builder keeps the heads (with poseHead)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + 3000, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const scenes = [
    planned('SH001', 0, scene([actor('a1', [pose(0, 'base'), pose(1500, 'swing')])])),
    planned('SH002', 3000, scene([actor('a1', [pose(0, 'swing'), pose(1500, 'base')])])),
    planned('SH003', 6000, scene([actor('a1', [pose(0, 'base'), pose(1500, 'swing')], 0.3)])),
  ];
  const all = new Set(['cast/sets/depot.png', ROBBER('base'), ROBBER('swing')]);
  const places = { rooms: new Map([['cast/sets/depot.png', true]]), vehicles: new Map<string, string>() };
  const build = (withHeads: boolean) => buildScenes({ planned: scenes, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', places, ...(withHeads ? { poseHead: headOf } : {}) });

  it('moves the later poses, and the head stays put across the cuts back to the place too', () => {
    const built = build(true);
    const [first, second, third] = built.final.map((s) => (s.params as RenderStageParams).actors[0]!);
    expect(first!.poses.map((p) => p.dx)).toEqual([undefined, 0.16]);
    // The second shot opens on the swing where the first left it, and its later base pose keeps that head.
    expect(second!.x).toBeCloseTo(first!.x + poseShift(first!, first!.poses[1]!), 9);
    expect(second!.poses.map((p) => p.dx)).toEqual([undefined, -0.16]);
    // The third opens on the base drawing with its head where the second left it: back on the first shot's spot.
    expect(third!.x).toBeCloseTo(first!.x, 9);
    expect(third!.poses.map((p) => p.dx)).toEqual([undefined, 0.16]);
    expect(built.reports.flatMap((r) => r.notes).join(' ')).not.toMatch(/keeping each head in place at a change of pose skipped/);
  });

  it('someone kept on from the cut opens in the pose they came on in, its head where the shot before left it (KI-817)', () => {
    // Story 1's newspaper reader: the next shot of the place staged them popping up 40 ms in, in the pose they ended the
    // shot before in, moved to keep its head on the base drawing's. Kept on from the cut, they open in that pose
    // (KI-815), and keeping the heads took its move off: their head moved 2% of the frame at the cut.
    const shots = [
      planned('SH001', 0, scene([actor('a1', [pose(0, 'base'), pose(1500, 'swing')])])),
      planned('SH002', 3000, scene([actor('a1', [pose(0, 'base'), pose(40, 'swing')], 0.5, { enter: { atMs: 40, from: 'none' } })])),
    ];
    const built = buildScenes({ planned: shots, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', places, poseHead: headOf });
    const headAt = headPlaceOf(headOf);
    const [first, second] = built.final.map((s) => (s.params as RenderStageParams).actors[0]!);
    expect(second!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(second!.poses[0]!.sprite).toBe(ROBBER('swing'));
    const left = first!.x + headAt({ height: first!.height, flip: facingAt(first!, 3000) }, first!.poses[first!.poses.length - 1]!);
    expect(second!.x + headAt({ height: second!.height, flip: facingAt(second!, 0) }, second!.poses[0]!)).toBeCloseTo(left, 9);
  });

  it('without poseHead, every pose stands where its actor does, as before', () => {
    const built = build(false);
    expect(built.final.flatMap((s) => (s.params as RenderStageParams).actors[0]!.poses.map((p) => p.dx))).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    const xs = built.final.map((s) => (s.params as RenderStageParams).actors[0]!.x);
    expect(xs[1]).toBeCloseTo(xs[0]!, 9);
    expect(xs[2]).toBeCloseTo(xs[0]!, 9);
  });
});

describe('a turn never widens a drawing into the person beside them (KI-768)', () => {
  // Story 1's render 4: an officer in a wide shrug, held at a cut facing away from the newspaper reader beside him, turns
  // to him a moment in. The turn keeps his head where it was (KI-735), so the mirrored drawing moved under it, into the
  // reader, by more than the overlap rule allows: the spacing, before the turn, could not measure it.
  const CHAR = (who: string, name: string) => `cast/characters/${who}/${name}.png`;
  const SHAPES = new Map<string, PoseHead>([
    [CHAR('officer', 'shrug'), { x: 0.4, aspect: 0.765 }], // arms out in front: the head 0.0765 of his height behind the middle
    [CHAR('officer', 'base'), { x: 0.5, aspect: 0.45 }],
    [CHAR('reader', 'base'), { x: 0.5, aspect: 0.412 }],
    [CHAR('crew', 'base'), { x: 0.5, aspect: 0.45 }],
  ]);
  const shapeOf = (sprite: string) => SHAPES.get(sprite)?.aspect;
  const headsOf = (sprite: string) => SHAPES.get(sprite);
  const DEPOT = 'cast/sets/depot.png';
  const person = (id: string, who: string, x: number, poses: [number, string][]) => here(actor(id, poses.map(([at, name]) => ({ atMs: at, sprite: CHAR(who, name) })), x));
  const here = (a: StageActor): StageActor => ({ ...a, enter: { atMs: 0, from: 'here' } });
  const planned = (id: string, i: number, actors: StageActor[]): PlannedScene => ({ id, shotKey: id, startMs: i * 4000, endMs: (i + 1) * 4000, template: 'stage', params: scene(actors, DEPOT), source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (readerAt: number, o: { later?: [number, string][]; seated?: (sprite: string) => boolean } = {}) =>
    buildScenes({
      planned: [
        // He faces the group (the crew on his right) in the first shot; the crew walks off before the cut.
        planned('SH001', 0, [person('r', 'reader', readerAt, [[0, 'base']]), person('o', 'officer', 0.537, [[0, 'shrug']]), person('c', 'crew', 0.8, [[0, 'base']])]),
        // In the next, he still faces right across the cut, and turns to the reader a moment in.
        planned('SH002', 1, [person('r', 'reader', readerAt, [[0, 'base']]), person('o', 'officer', 0.537, o.later ?? [[0, 'shrug'], [2000, 'base']])]),
      ],
      ...(o.seated ? { seated: o.seated } : {}),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'calm',
      spriteAspect: shapeOf,
      poseHead: headsOf,
      places: { rooms: new Map([[DEPOT, true]]), vehicles: new Map() },
    });
  const headAt = headPlaceOf(headsOf);
  const officer = (built: ReturnType<typeof buildScenes>) => (built.final[1]!.params as RenderStageParams).actors.find((a) => a.id === 'o')!;
  const reader = (built: ReturnType<typeof buildScenes>) => (built.final[1]!.params as RenderStageParams).actors.find((a) => a.id === 'r')!;
  const head = (a: StageActor, ms: number) => a.x + headAt({ height: a.height, flip: facingAt(a, ms) }, a.poses[poseIndexAt(a.poses, ms)]!);
  const overlap = (a: StageActor, b: StageActor, ms: number) => {
    const [l, r] = [figureAt(a, ms, shapeOf), figureAt(b, ms, shapeOf)].sort((p, q) => p.x0 - q.x0);
    return Math.max(0, l!.x1 - r!.x0);
  };
  // The overlap rule: neither covers more than MAX_OVERLAP of the narrower (the reader).
  const allowed = 2 * MAX_OVERLAP * ((0.5 * 0.412) / FRAME_ASPECT / 2);

  it('the place’s first shot makes room for the turn a later shot of it has him make (KI-819): the turn keeps his head where it was, never into the reader', () => {
    const built = build(0.37);
    const o = officer(built);
    const r = reader(built);
    const first = (id: string) => (built.final[0]!.params as RenderStageParams).actors.find((a) => a.id === id)!;
    expect(o.turns).toEqual([300]);
    // Spread in the first shot of the place, with his later drawings measured about his head either way round...
    expect(o.x).toBeGreaterThan(0.537);
    expect(r.x).toBeLessThan(0.37);
    // ...and held there at the cut.
    expect([o.x, r.x]).toEqual([first('o').x, first('r').x]);
    // The turn keeps his head, as does his next pose; never further into the reader than the rule allows.
    expect(head(o, 300)).toBeCloseTo(head(o, 299), 6);
    expect(head(o, 2000)).toBeCloseTo(head(o, 299), 3);
    for (let ms = 0; ms < 4000; ms += 50) expect(overlap(o, r, ms)).toBeLessThanOrEqual(allowed + 0.001);
    expect(built.reports[1]!.notes.join(' ')).not.toMatch(/KI-768/);
  });

  it('seated all through the next shot, he is not turned round in it (SYS-1g): the first shot keeps no room for a turn', () => {
    const built = build(0.37, { later: [[0, 'shrug']], seated: (sprite) => sprite === CHAR('officer', 'shrug') });
    const o = officer(built);
    const r = reader(built);
    expect(o.turns).toBeUndefined();
    expect([o.x, r.x]).toEqual([0.537, 0.37]);
    for (let ms = 0; ms < 4000; ms += 50) expect(overlap(o, r, ms)).toBeLessThanOrEqual(allowed + 0.001);
  });

  it('turning to the reader with no room made for it, he gives up as little of his head’s place as it takes to stay within the rule, and keeps his head there after', () => {
    const { params, notes } = turnsKeptClear(turning(null, [300], [0, 300, 2000]), shapeOf);
    const [r, o] = params.actors as [StageActor, StageActor];
    expect(o.x).toBe(0.537);
    expect(r.x).toBe(0.37);
    // Before the turn he is within the rule; from it on, never further into the reader than the rule allows...
    for (let ms = 0; ms < 4000; ms += 50) expect(overlap(o, r, ms)).toBeLessThanOrEqual(allowed + 0.001);
    // ...and no further from him than that: the rest of the turn keeps the head (the drawing reaches the rule's edge).
    expect(overlap(o, r, 300)).toBeCloseTo(allowed, 3);
    // Kept, the head would not move; the drawing would have reached into the reader by 0.0242 of the frame more.
    const moved = head(o, 300) - head(o, 299);
    expect(moved).toBeGreaterThan(0.02);
    expect(moved).toBeLessThan(0.03);
    // His next pose keeps the head where the turn left it.
    expect(head(o, 2000)).toBeCloseTo(head(o, 300), 3);
    expect(notes).toEqual(['1 person(s) turning round moved their head a little, not to reach into the person beside them (KI-768)']);
  });

  it('with room beside him, the turn keeps his head where it was, as before', () => {
    const built = build(0.3);
    const o = officer(built);
    expect(o.turns).toEqual([300]);
    expect(head(o, 300)).toBeCloseTo(head(o, 299), 6);
    expect(head(o, 2000)).toBeCloseTo(head(o, 299), 3);
    expect(built.reports[1]!.notes.join(' ')).not.toMatch(/KI-768/);
  });

  // The scene as the builder has it after the turns: each pose after a turn moved to keep the head (KI-735).
  const turning = (crewAt: number | null, turns: number[], poseTimes: number[]) =>
    withHeadsKept(
      scene([
        actor('r', [{ atMs: 0, sprite: CHAR('reader', 'base') }], 0.37),
        actor('o', poseTimes.map((at) => ({ atMs: at, sprite: CHAR('officer', 'shrug') })), 0.537, { turns }),
        ...(crewAt === null ? [] : [actor('c', [{ atMs: 0, sprite: CHAR('crew', 'base') }], crewAt, { flip: true })]),
      ]),
      headsOf,
    );
  const width = (a: StageActor, ms: number) => figureAt(a, ms, shapeOf).x1 - figureAt(a, ms, shapeOf).x0;
  const past = (a: StageActor, b: StageActor, ms: number) => overlap(a, b, ms) - MAX_OVERLAP * Math.min(width(a, ms), width(b, ms));

  it('with no room either side, the turn pivots where it reaches least past the rule beside each, never beyond a plain flip', () => {
    const kept = turning(0.65, [300], [0, 300]);
    const [r, keptO, c] = kept.actors as [StageActor, StageActor, StageActor];
    const { params, notes } = turnsKeptClear(kept, shapeOf);
    const o = params.actors[1]!;
    // A plain flip: the drawing's middle stays where it was.
    const flipped = { ...keptO, poses: keptO.poses.map(({ dx: _dx, ...q }) => q) };
    const worst = (a: StageActor) => Math.max(past(a, r, 300), past(a, c, 300));
    expect(past(keptO, r, 300)).toBeGreaterThan(0);
    expect(past(flipped, c, 300)).toBeGreaterThan(0);
    // As far past the rule beside each, and less than either way would be.
    expect(past(o, r, 300)).toBeCloseTo(past(o, c, 300), 3);
    expect(worst(o)).toBeLessThan(worst(keptO));
    expect(worst(o)).toBeLessThan(worst(flipped));
    // The head moves toward where a plain flip would put it, never further.
    const move = head(o, 300) - head(o, 299);
    expect(move).toBeGreaterThan(0);
    expect(move).toBeLessThan(head(flipped, 300) - head(flipped, 299));
    expect(notes).toEqual(['1 person(s) turning round moved their head a little, not to reach into the person beside them (KI-768)']);
  });

  it('a later turn starts from where the head was left, and with room keeps it there', () => {
    const { params } = turnsKeptClear(turning(null, [300, 3000], [0, 300, 3000]), shapeOf);
    const o = params.actors[1]!;
    expect(head(o, 300) - head(o, 299)).toBeGreaterThan(0.02);
    expect(head(o, 3000)).toBeCloseTo(head(o, 2999), 3);
    // Unturned, or with no one beside him, nothing changes.
    const alone = turning(null, [300], [0, 300]);
    expect(turnsKeptClear({ ...alone, actors: [alone.actors[1]!] }, shapeOf).params).toEqual({ ...alone, actors: [alone.actors[1]!] });
    const still = turning(0.8, [], [0]);
    expect(turnsKeptClear(still, shapeOf).params).toBe(still);
  });
});
