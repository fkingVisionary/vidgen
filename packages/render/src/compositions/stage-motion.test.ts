import { CARTOON_RENDER_STYLE, DEFAULT_RENDER_STYLE, type RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { spring } from 'remotion';
import { describe, expect, it } from 'vitest';
import {
  CAST_GRADE_SHARE,
  EXIT_DRAWN_SEC,
  FLIGHT_MOTION,
  actorBob,
  actorBodyAt,
  WALK_RAMP_MS,
  actorMotionAt,
  actorXAt,
  castGradeOf,
  cameraAt,
  closingAt,
  cameraTransform,
  hopLift,
  keyProgress,
  longestStillMs,
  mixColour,
  popWobble,
  poseIndexAt,
  poseShiftOf,
  poseSquash,
  propAt,
  propMirroredAt,
  ridesShownAt,
  rotationAt,
  sideOffset,
  SIDE_WALK_MS,
  sideWalkOffAt,
  sideWalkOnAt,
  springAt,
  entranceSpring,
  exitSpring,
  facingAt,
  SHRINK_OUT_MS,
  shrunkToward,
  STAGE_MOTION,
  STAGE_SPRINGS,
  stageMotionOf,
  swayKeyOf,
  talkAt,
  turnAbout,
  walkDoneAt,
} from './stage-motion.ts';

const close = (a: number, b: number, digits = 6) => expect(a).toBeCloseTo(b, digits);

describe('poses', () => {
  const poses = [
    { atMs: 500, sprite: 'a.png' },
    { atMs: 1000, sprite: 'b.png' },
    { atMs: 2000, sprite: 'c.png' },
  ];

  it('shows the last pose whose time has come, the first before any', () => {
    expect(poseIndexAt(poses, 0)).toBe(0);
    expect(poseIndexAt(poses, 999)).toBe(0);
    expect(poseIndexAt(poses, 1000)).toBe(1);
    expect(poseIndexAt(poses, 1999)).toBe(1);
    expect(poseIndexAt(poses, 60_000)).toBe(2);
  });

  it('squashes briefly on a swap, never on the first pose', () => {
    expect(poseSquash(poses, 600)).toBe(1);
    expect(poseSquash(poses, 1000)).toBe(1);
    close(poseSquash(poses, 1000 + STAGE_MOTION.squashMs / 2), 1 + STAGE_MOTION.squash);
    expect(poseSquash(poses, 1000 + STAGE_MOTION.squashMs)).toBe(1);
  });

  it('draws a pose moved sideways by its share of the height, mirrored with the actor (KI-735)', () => {
    expect(poseShiftOf({ dx: 0.1 }, 500, false)).toBeCloseTo(50, 9);
    expect(poseShiftOf({ dx: 0.1 }, 500, true)).toBeCloseTo(-50, 9);
    expect(poseShiftOf({ dx: -0.2 }, 0.5, undefined)).toBeCloseTo(-0.1, 9);
    // A pose drawn where its actor stands, flipped or not: exactly 0 (never -0).
    expect(Object.is(poseShiftOf({}, 500, true), 0)).toBe(true);
    expect(Object.is(poseShiftOf({ dx: 0 }, 500, true), 0)).toBe(true);
  });

  it('faces the other way from each turn round on, mirrored with its flip (KI-740)', () => {
    expect([0, 999, 1000, 1999, 2000, 60_000].map((ms) => facingAt({ turns: [1000, 2000] }, ms))).toEqual([false, false, true, true, false, false]);
    expect([0, 1000].map((ms) => facingAt({ flip: true, turns: [1000] }, ms))).toEqual([true, false]);
    expect([facingAt({}, 5000), facingAt({ flip: true }, 0), facingAt({ flip: false, turns: [] }, 0)]).toEqual([false, true, false]);
  });

  it('hops in an arc', () => {
    expect(hopLift([1000], 999)).toBe(0);
    close(hopLift([1000], 1000 + STAGE_MOTION.hopMs / 2), STAGE_MOTION.hopLift);
    expect(hopLift([1000], 1000 + STAGE_MOTION.hopMs)).toBe(0);
  });

  it('enters from beyond the frame edge on its side', () => {
    const { dx } = sideOffset('left', 400, 1000, 500, 1920, 1080);
    expect(400 + dx + 500 * 0.5).toBeLessThan(0);
    const r = sideOffset('right', 1500, 1000, 500, 1920, 1080);
    expect(1500 + r.dx - 500 * 0.5).toBeGreaterThan(1920);
    const b = sideOffset('bottom', 960, 1000, 500, 1920, 1080);
    expect(1000 + b.dy - 500).toBeGreaterThan(1080);
    const t = sideOffset('top', 960, 1000, 500, 1920, 1080);
    expect(1000 + t.dy).toBeLessThan(0);
    expect(sideOffset('none', 1, 2, 3, 4, 5)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('the sway (KI-983)', () => {
  const FRAME = 1000 / 30;
  /** A person as tall as the staging draws one at 1080: 648 px; how far their head is from where a still one's would be (px). */
  const H = 648;
  const head = (b: { lift: number; tilt: number }) => ({ x: H * Math.sin((b.tilt * Math.PI) / 180), y: H * b.lift });
  const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  const at = (who: string, id: string, x = 0.5) => ({ id, x, poses: [{ atMs: 0, sprite: `library/characters/${who}/standing-abc.png` }] });

  it('grows into the talking one over a line and has died away as it ends', () => {
    const talk = [[1000, 4000]] as const;
    expect([0, 1000, 1000 + STAGE_MOTION.talkBlendMs, 2500, 4000 - STAGE_MOTION.talkBlendMs, 4000, 9000].map((ms) => talkAt(talk, ms))).toEqual([0, 0, 1, 1, 1, 0, 0]);
    close(talkAt(talk, 1000 + STAGE_MOTION.talkBlendMs / 2), 0.5);
    // A line shorter than the two ramps: half of it each, so it still peaks in its middle.
    expect([1000, 1200, 1400].map((ms) => talkAt([[1000, 1400]], ms))).toEqual([0, 1, 0]);
    expect(talkAt([], 500)).toBe(0);
  });

  it('a line that starts or ends moves a person less than a pixel more in that frame than their standing sway does', () => {
    const switches = (blend: boolean) => {
      let most = 0;
      for (let start = 1000; start < 7000; start += 97) {
        const talk: [number, number][] = [[start, start + 2000]];
        for (const [quiet, loud] of [[start, start + FRAME], [start + 2000, start + 2000 - FRAME]] as const) {
          // As it was: all of one sway up to the switch, all of the other from it.
          const now = blend ? actorBob({ talk }, loud, 0.7) : { lift: Math.sin(loud / 73 + 0.7) * STAGE_MOTION.talkBob, tilt: Math.sin(loud / 110 + 0.7) * STAGE_MOTION.talkTilt };
          const stood = actorBob({ talk: [] }, loud, 0.7);
          expect(actorBob({ talk }, quiet, 0.7)).toEqual(actorBob({ talk: [] }, quiet, 0.7));
          most = Math.max(most, apart(head(now), head(stood)));
        }
      }
      return most;
    };
    expect(switches(true)).toBeLessThan(1);
    // Without the blend the head jumped tens of pixels in the one frame.
    expect(switches(false)).toBeGreaterThan(25);
  });

  it('runs on over a cut: the person\'s own, on the video\'s clock, whatever place in the list they have and whoever talked', () => {
    // Shot A runs 12 000–15 000 ms of the video, shot B from there; the robber is second in one and first in the other.
    const a = [at('young-man', 'a1', 0.3), at('robber', 'a2', 0.7)];
    const b = [at('robber', 'a1', 0.4)];
    expect(swayKeyOf(a[1]!, a)).toBe(swayKeyOf(b[0]!, b));
    expect(swayKeyOf(a[0]!, a)).not.toBe(swayKeyOf(a[1]!, a));
    const phase = 1.234;
    for (const talk of [[], [[500, 3000]] as [number, number][]]) {
      const last = actorBob({ talk }, 3000, phase, 'cartoon', 15_000);
      const first = actorBob({ talk: [] }, 0, phase, 'cartoon', 15_000);
      expect(apart(head(last), head(first))).toBeLessThan(0.001);
      // The frame before and the frame after the cut are a step of a standing sway apart, no more.
      const before = actorBob({ talk }, 3000 - FRAME, phase, 'cartoon', 15_000 - FRAME);
      expect(apart(head(before), head(first))).toBeLessThan(2);
    }
  });

  it('is told apart by who is drawn, and by the place from the left where one person is drawn twice', () => {
    const two = [at('robber', 'a1', 0.8), at('robber', 'a2', 0.2)];
    expect(two.map((x) => swayKeyOf(x, two))).toEqual(['robber:1', 'robber:0']);
    // Two standing on one spot keep one each; a drawing outside the cast's folders goes by the actor's id.
    const same = [at('robber', 'a1'), at('robber', 'a2')];
    expect(new Set(same.map((x) => swayKeyOf(x, same))).size).toBe(2);
    const plain = { id: 'a7', x: 0.5, poses: [{ atMs: 0, sprite: 'cast/crowd.png' }] };
    expect(swayKeyOf(plain, [plain])).toBe('a7:0');
  });
});

describe('someone who sits (KI-983)', () => {
  const poses = (seated: boolean): StageActor['poses'] => [
    { atMs: 0, sprite: 'library/characters/ana/sitting.png', ...(seated ? { seated: true } : {}) },
    { atMs: 2600, sprite: 'library/characters/ana/sitting-laughing.png', ...(seated ? { seated: true } : {}) },
  ];
  const acting = { hops: [500, 1500], talk: [[400, 2400]] as [number, number][] };
  const times = Array.from({ length: 200 }, (_, i) => i * 20);

  it('never leaves the floor, never leans and never slides: seat and feet stay where they are', () => {
    for (const ms of times) {
      const b = actorBodyAt({ ...acting, poses: poses(true) }, ms, 0.9, 'cartoon', 40_000 + ms);
      expect([b.lift, b.tilt, b.wide]).toEqual([0, 0, 1]);
      // Only their height gives, about the foot: a press of 2 % on a hop, a breath under 1 % else.
      expect(b.tall).toBeGreaterThan(1 - STAGE_MOTION.seatedGive - STAGE_MOTION.seatedTalk - 1e-9);
      expect(b.tall).toBeLessThan(1 + STAGE_MOTION.seatedTalk + 1e-9);
    }
  });

  it('is pressed down at the time of a hop, and of a change of drawing, and let up again', () => {
    const still = { hops: [500], talk: [] as [number, number][], poses: poses(true) };
    const tall = (ms: number) => actorBodyAt(still, ms, 0, 'cartoon', 0).tall;
    expect(tall(499)).toBe(1);
    close(tall(500 + STAGE_MOTION.hopMs / 2), 1 - STAGE_MOTION.seatedGive);
    expect(tall(500 + STAGE_MOTION.hopMs)).toBe(1);
    close(tall(2600 + STAGE_MOTION.squashMs / 2), 1 - STAGE_MOTION.seatedGive);
    // A calm look holds everyone still.
    expect(actorBodyAt(still, 500 + STAGE_MOTION.hopMs / 2, 0, 'calm')).toEqual({ lift: 0, tilt: 0, wide: 1, tall: 1 });
  });

  it('stands up to act as anyone does, from the drawing that is no longer on a seat', () => {
    const rises = { hops: [3000], talk: [], poses: [...poses(true), { atMs: 2800, sprite: 'library/characters/ana/standing.png' }] };
    expect(actorBodyAt(rises, 2799, 0.9).lift).toBe(0);
    expect(actorBodyAt(rises, 3000 + STAGE_MOTION.hopMs / 2, 0.9).lift).toBeGreaterThan(STAGE_MOTION.hopLift - STAGE_MOTION.idleBob - 1e-9);
  });

  it('a pose without the mark (a story staged before it) hops, squashes and sways as before, on the clock and phase it is given', () => {
    for (const ms of times) {
      const actor = { ...acting, poses: poses(false) };
      const bob = actorBob(actor, ms, 0.9);
      const squash = poseSquash(actor.poses, ms);
      expect(actorBodyAt(actor, ms, 0.9)).toEqual({ lift: hopLift(actor.hops, ms) + bob.lift, tilt: bob.tilt, wide: squash, tall: 1 / squash });
    }
    // Well inside a line, and well outside one, the two sways are the ones they always were.
    expect(actorBob(acting, 1500, 0.9)).toEqual({ lift: Math.sin(1500 / 73 + 0.9) * STAGE_MOTION.talkBob, tilt: Math.sin(1500 / 110 + 0.9) * STAGE_MOTION.talkTilt });
    expect(actorBob(acting, 3000, 0.9)).toEqual({ lift: Math.sin(3000 / 300 + 0.9) * STAGE_MOTION.idleBob, tilt: Math.sin(3000 / 767 + 0.9) * STAGE_MOTION.idleTilt });
  });
});

describe('camera', () => {
  const keys: StageCameraKey[] = [
    { atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' },
    { atMs: 2000, zoom: 1.5, x: 0.2, y: -0.1, ease: 'snap' },
    { atMs: 4000, zoom: 1, x: 0, y: 0, ease: 'smooth' },
  ];

  it('holds, then snaps in over the last snapMs to arrive on the key', () => {
    expect(cameraAt(keys, 0)).toEqual({ zoom: 1, x: 0, y: 0 });
    expect(cameraAt(keys, 2000 - STAGE_MOTION.snapMs)).toEqual({ zoom: 1, x: 0, y: 0 });
    const mid = cameraAt(keys, 2000 - STAGE_MOTION.snapMs / 2);
    close(mid.zoom, 1 + 0.5 * (1 - 0.5 ** 3));
    expect(cameraAt(keys, 2000)).toEqual({ zoom: 1.5, x: 0.2, y: -0.1 });
  });

  it('eases smoothly over the whole span, symmetric about the middle', () => {
    close(cameraAt(keys, 3000).zoom, 1.25);
    close(cameraAt(keys, 2500).zoom - 1, 1.5 - cameraAt(keys, 3500).zoom);
    expect(cameraAt(keys, 9000)).toEqual({ zoom: 1, x: 0, y: 0 });
  });

  it('a single key is a still camera, a snap shorter than snapMs uses the whole span', () => {
    const one = [keys[1]!];
    expect(cameraAt(one, 0)).toEqual(cameraAt(one, 5000));
    expect(keyProgress(0, 200, 'snap', 0)).toBe(0);
    close(keyProgress(0, 200, 'snap', 100), 0.875);
  });

  it('a transform that brings the view centre to the frame centre', () => {
    expect(cameraTransform({ zoom: 1.25, x: 0.1, y: -0.05 }, 1920, 1080)).toBe('scale(1.25) translate(-192px, 54px)');
  });

  it('turns shapes by the same rule, level without keys', () => {
    expect(rotationAt([], 500)).toBe(0);
    const r = [
      { atMs: 0, rotation: 0, ease: 'snap' as const },
      { atMs: 1000, rotation: -9, ease: 'snap' as const },
    ];
    expect(rotationAt(r, 500)).toBe(0);
    expect(rotationAt(r, 1000)).toBe(-9);
  });
});

describe('prop path', () => {
  const thrown = {
    keys: [
      { atMs: 100, x: 0.2, y: 0.5, rotation: -10 },
      { atMs: 900, x: 0.6, y: 0.5, rotation: 20 },
      { atMs: 1500, x: 0.6, y: 0.5, rotation: 20 },
    ],
    arc: 200,
  };

  it('is hidden before its first key and holds its last', () => {
    expect(propAt(thrown, 99)).toBeNull();
    expect(propAt(thrown, 100)).toMatchObject({ x: 0.2, y: 0.5, lift: 0, rotation: -10 });
    expect(propAt(thrown, 5000)).toMatchObject({ x: 0.6, y: 0.5, lift: 0, rotation: 20, scale: 1, bounce: 0 });
  });

  it('arcs over a moving segment, peaking mid-way, and not over a hold', () => {
    const mid = propAt(thrown, 500)!;
    close(mid.x, 0.4);
    close(mid.lift, 200);
    close(mid.rotation, 5);
    expect(propAt(thrown, 1200)!.lift).toBe(0);
  });

  it('falls into a bounce landing: accelerating, then decaying rebounds and a squash', () => {
    const drop = { keys: [{ atMs: 0, x: 0.5, y: -0.2 }, { atMs: 400, x: 0.5, y: 0.65 }], arc: 0, landing: 'bounce' as const };
    // Gravity: a quarter of the time covers a sixteenth of the fall.
    close(propAt(drop, 100)!.y, -0.2 + 0.85 / 16);
    const at = (ms: number) => propAt(drop, 400 + ms)!;
    expect(at(0)).toMatchObject({ y: 0.65, bounce: 0, squash: 1 });
    expect(at(STAGE_MOTION.landingSquashMs / 2).squash).toBeGreaterThan(1.1);
    const first = at(STAGE_MOTION.landingMs / 4).bounce;
    const second = at((STAGE_MOTION.landingMs * 3) / 4).bounce;
    expect(first).toBeGreaterThan(second);
    expect(second).toBeGreaterThan(0);
    expect(at(STAGE_MOTION.landingMs)).toMatchObject({ bounce: 0, squash: 1 });
    // No landing without the option.
    expect(propAt({ ...drop, landing: 'none' }, 400 + STAGE_MOTION.landingMs / 4)!.bounce).toBe(0);
  });

  it('rides a turning shape: a point turned about its centre', () => {
    const p = turnAbout(110, 100, 100, 100, 90);
    close(p.x, 100);
    close(p.y, 110);
  });
});

describe('a thing that flies (KI-802)', () => {
  const flyer = (keys: { atMs: number; x: number; y: number; scale?: number }[], flight?: { bob: number; groundY?: number; phase?: number }) => ({ keys, arc: 0, placement: 'flies' as const, height: 0.2, ...(flight ? { flight } : {}) });

  it('crosses the picture at an even speed: no stop and start at a key it passes through', () => {
    const across = flyer([{ atMs: 0, x: -0.2, y: 0.1 }, { atMs: 2000, x: 0.5, y: 0.12 }, { atMs: 4000, x: 1.2, y: 0.1 }]);
    close(propAt(across, 500)!.x, -0.2 + 0.7 / 4);
    close(propAt(across, 1000)!.x, 0.15);
    close(propAt(across, 3000)!.x, 0.85);
    // The same path as an ordinary prop eases in and out of every key.
    expect(propAt({ ...across, placement: 'moves' as const }, 500)!.x).toBeLessThan(-0.2 + 0.7 / 4 - 0.05);
    expect(propAt(across, -1)).toBeNull();
    expect(propAt(across, 9000)).toMatchObject({ x: 1.2, y: 0.1, lift: 0, bounce: 0, squash: 1 });
  });

  it('eases only where it is seen setting off from rest or coming to rest', () => {
    // In from beyond the edge to a hover inside the picture: an even start, a slowing arrival.
    const arrives = flyer([{ atMs: 0, x: 1.2, y: 0.1 }, { atMs: 2000, x: 0.6, y: 0.15 }]);
    close(propAt(arrives, 1000)!.x, 1.2 - 0.6 * 0.75);
    // From a hover inside the picture out past the edge: a gathering start, an even exit.
    const leaves = flyer([{ atMs: 0, x: 0.4, y: 0.15 }, { atMs: 1000, x: 0.4, y: 0.15 }, { atMs: 3000, x: 1.2, y: 0.1 }]);
    close(propAt(leaves, 500)!.x, 0.4);
    close(propAt(leaves, 2000)!.x, 0.4 + 0.8 * 0.25);
    // Between two hovers inside the picture: both.
    const hops = flyer([{ atMs: 0, x: 0.3, y: 0.15 }, { atMs: 2000, x: 0.7, y: 0.15 }]);
    close(propAt(hops, 500)!.x, 0.3 + 0.4 * 0.125);
    close(propAt(hops, 1000)!.x, 0.5);
  });

  it('rises and falls gently in the air, either way, by its share of the drawn height', () => {
    const hover = flyer([{ atMs: 0, x: 0.5, y: 0.15, scale: 0.5 }], { bob: 0.04 });
    close(propAt(hover, 0)!.bounce, 0);
    close(propAt(hover, FLIGHT_MOTION.bobMs / 4)!.bounce, 0.04);
    close(propAt(hover, (FLIGHT_MOTION.bobMs * 3) / 4)!.bounce, -0.04);
    // None without the option, and none on an ordinary prop.
    expect(propAt(flyer([{ atMs: 0, x: 0.5, y: 0.15 }]), FLIGHT_MOTION.bobMs / 4)!.bounce).toBe(0);
    expect(propAt({ ...hover, placement: 'rests' as const }, FLIGHT_MOTION.bobMs / 4)!.bounce).toBe(0);
  });

  it('stands still on the ground it takes off from, the swing growing as it leaves it', () => {
    // Its centre is at 0.7 where it stands (0.2 tall); it climbs to 0.2 at half size.
    const takeOff = flyer([{ atMs: 0, x: 0.5, y: 0.7 }, { atMs: 4000, x: 0.5, y: 0.2, scale: 0.5 }], { bob: 0.04, groundY: 0.7 });
    const quarter = FLIGHT_MOTION.bobMs / 4;
    expect(propAt(takeOff, 0)!.bounce).toBe(0);
    const low = propAt(takeOff, quarter)!;
    const high = propAt(takeOff, quarter + 2 * FLIGHT_MOTION.bobMs)!;
    expect(low.bounce).toBeGreaterThan(0);
    expect(low.bounce).toBeLessThan(0.04);
    close(high.bounce, 0.04);
    // It shrinks as it climbs.
    expect(high.scale).toBeLessThan(low.scale);
  });

  it('carries its rise and fall on from where the shot before left it', () => {
    const hover = flyer([{ atMs: 0, x: 0.5, y: 0.15, scale: 0.5 }], { bob: 0.04 });
    // The shot before ran 4000 ms: this one opens that far into the swing and goes on from there, with no jump at the cut.
    const on = flyer(hover.keys, { bob: 0.04, phase: 4000 % FLIGHT_MOTION.bobMs });
    for (const ms of [0, 250, 900, 1700]) close(propAt(on, ms)!.bounce, propAt(hover, 4000 + ms)!.bounce);
    expect(Math.abs(propAt(on, 0)!.bounce)).toBeGreaterThan(0.02);
    // A quarter of a swing in, it opens at the top of its rise.
    close(propAt(flyer(hover.keys, { bob: 0.04, phase: FLIGHT_MOTION.bobMs / 4 }), 0)!.bounce, 0.04);
  });

  it('is mirrored by its flip, turned round at each of its turns', () => {
    expect(propMirroredAt({}, 0)).toBe(false);
    expect(propMirroredAt({ flip: true }, 5000)).toBe(true);
    // Drawn as it is until it turns, the other way from then, and back again at the next.
    const turning = { turns: [1000, 3000] };
    expect([0, 999, 1000, 2999, 3000, 9000].map((ms) => propMirroredAt(turning, ms))).toEqual([false, false, true, true, false, false]);
    // One that came into the shot mirrored turns the other way round.
    expect([0, 999, 1000, 2999, 3000].map((ms) => propMirroredAt({ flip: true, ...turning }, ms))).toEqual([true, true, false, false, true]);
  });
});

describe('still check', () => {
  const base: RenderStageParams = {
    set: { colour: '#f6e3b4' },
    actors: [
      {
        id: 'a',
        poses: [{ atMs: 0, sprite: 'a.png' }, { atMs: 5000, sprite: 'b.png' }],
        x: 0.5,
        y: 0.9,
        height: 0.5,
        enter: { atMs: 0, from: 'left' },
        hops: [],
        talk: [[1000, 2000]],
        zIndex: 0,
      },
    ],
    props: [],
    pops: [],
    shapes: [],
    camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
    effects: [],
  };

  it('finds the longest stretch where nothing acts', () => {
    // Acting: 0–700 (a walk on, SIDE_WALK_MS), 1000–2000 (talk), 5000–5250 (pose swap); scene 8 s: still 2000–5000.
    expect(longestStillMs(base, 8000)).toBe(3000);
    // A pop at 3000 (acting until 3600) breaks that up; the tail 5250–8000 is now the longest.
    const busier = { ...base, pops: [{ atMs: 3000, x: 0.5, y: 0.5, text: '!', size: 100, colour: '#ffffff', rotation: 0 }] };
    expect(longestStillMs(busier, 8000)).toBe(2750);
    expect(longestStillMs({ ...base, actors: [] }, 4000)).toBe(4000);
    // A walk on or off by a side acts until it is over (SIDE_WALK_MS, KI-862); one from the top or a pop, actionMs.
    const one = { ...base.actors[0]!, poses: [base.actors[0]!.poses[0]!], talk: [] };
    expect(longestStillMs({ ...base, actors: [{ ...one, enter: { atMs: 1000, from: 'left' } }] }, 3000)).toBe(3000 - 1000 - SIDE_WALK_MS);
    expect(longestStillMs({ ...base, actors: [{ ...one, enter: { atMs: 1000, from: 'top' } }] }, 3000)).toBe(3000 - 1000 - STAGE_MOTION.actionMs);
    expect(longestStillMs({ ...base, actors: [{ ...one, enter: { atMs: 0, from: 'here' }, exit: { atMs: 1000, to: 'right' } }] }, 3000)).toBe(3000 - 1000 - SIDE_WALK_MS);
    expect(longestStillMs({ ...base, actors: [{ ...one, enter: { atMs: 0, from: 'here' }, exit: { atMs: 1000, to: 'none' } }] }, 3000)).toBe(3000 - 1000 - STAGE_MOTION.actionMs);
  });

  it('counts what hangs in the air where the camera shows it, and a prop\'s turn round (KI-802)', () => {
    const empty = { ...base, actors: [] };
    const hover = { id: 'h', sprite: 'h.png', height: 0.2, keys: [{ atMs: 0, x: 0.8, y: 0.15 }], arc: 0, zIndex: 0, placement: 'flies' as const };
    // Hanging there with no rise and fall, nothing acts.
    expect(longestStillMs({ ...empty, props: [hover] }, 4000)).toBe(4000);
    // Rising and falling in the picture, it acts the whole shot.
    const swings = { ...hover, flight: { bob: 0.04 } };
    expect(longestStillMs({ ...empty, props: [swings] }, 4000)).toBe(0);
    // Not where the camera has it out of the frame: at zoom 2 on the middle, x 0.8 is past the right edge.
    const tight = { keys: [{ atMs: 0, zoom: 2, x: 0, y: 0, ease: 'snap' as const }] };
    expect(longestStillMs({ ...empty, props: [swings], camera: tight }, 4000)).toBe(4000);
    // Nor standing on the ground it takes off from: still until it lifts (2000 ms), acting from then on.
    const takesOff = { ...hover, keys: [{ atMs: 0, x: 0.5, y: 0.7 }, { atMs: 2000, x: 0.5, y: 0.7 }, { atMs: 4000, x: 0.5, y: 0.2, scale: 0.5 }], flight: { bob: 0.04, groundY: 0.7 } };
    expect(longestStillMs({ ...empty, props: [takesOff] }, 8000)).toBe(2000);
    // A turn round is acting, as an actor's is: for anything whose picture the stage mirrors.
    expect(longestStillMs({ ...empty, props: [{ ...hover, turns: [1500] }] }, 4000)).toBe(4000 - 1500 - STAGE_MOTION.squashMs);
    expect(longestStillMs({ ...empty, props: [{ ...hover, placement: 'rests' as const, turns: [1500] }] }, 4000)).toBe(4000 - 1500 - STAGE_MOTION.squashMs);
  });

  it('counts a turn round as acting (KI-740)', () => {
    // A turn at 3500 breaks up 2000–5000: the longest stretch is now the tail, 5250–8000.
    expect(longestStillMs({ ...base, actors: [{ ...base.actors[0]!, turns: [3500] }] }, 8000)).toBe(2750);
  });
});

describe('colour', () => {
  it('mixes hex colours', () => {
    expect(mixColour('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixColour('#f6e3b4', '#ffffff', 0)).toBe('#f6e3b4');
  });

  it('a night grade lays a lighter multiply on the cast than on the set, so people still read on a dark set (STAGE-1)', () => {
    const night = { colour: '#1a2a6c', opacity: 0.6 };
    const cast = castGradeOf(night);
    const full = castGradeOf(night, 1 / night.opacity);
    // The set takes the grade's colour in full; the cast keeps far more of its light.
    expect(full).toEqual({ r: 0.102, g: 0.165, b: 0.424 });
    for (const k of ['r', 'g', 'b'] as const) {
      expect(cast[k]).toBeGreaterThan(full[k]);
      expect(cast[k]).toBeLessThanOrEqual(1);
    }
    expect(CAST_GRADE_SHARE).toBeLessThan(1);
    expect(castGradeOf({ colour: '#000000', opacity: 0 })).toEqual({ r: 1, g: 1, b: 1 });
  });
});

describe('a calm stage (an illustrated look)', () => {
  const poses = [
    { atMs: 500, sprite: 'a.png' },
    { atMs: 1000, sprite: 'b.png' },
  ];
  const drop = { keys: [{ atMs: 0, x: 0.5, y: -0.2 }, { atMs: 400, x: 0.5, y: 0.65 }], arc: 0, landing: 'bounce' as const };

  it('is the cut-out cartoon unless the style pack says calm', () => {
    expect(stageMotionOf(CARTOON_RENDER_STYLE)).toBe('cartoon');
    expect(stageMotionOf(DEFAULT_RENDER_STYLE)).toBe('cartoon');
    expect(stageMotionOf({ ...CARTOON_RENDER_STYLE, motion: 'calm' })).toBe('calm');
    expect(stageMotionOf({ ...CARTOON_RENDER_STYLE, motion: 'cartoon' })).toBe('cartoon');
  });

  it('swaps poses without a squash, draws no hops and holds its actors still, talking or not', () => {
    expect(poseSquash(poses, 1000 + STAGE_MOTION.squashMs / 2, 'calm')).toBe(1);
    expect(hopLift([1000], 1000 + STAGE_MOTION.hopMs / 2, 'calm')).toBe(0);
    for (const ms of [0, 999, 1234, 1500, 4321]) expect(actorBob({ talk: [[1000, 2000]] }, ms, 0.7, 'calm')).toEqual({ lift: 0, tilt: 0 });
    // The cartoon (the default) still acts.
    expect(poseSquash(poses, 1000 + STAGE_MOTION.squashMs / 2)).toBeGreaterThan(1);
    expect(hopLift([1000], 1000 + STAGE_MOTION.hopMs / 2)).toBeGreaterThan(0);
    expect(actorBob({ talk: [[1000, 2000]] }, 1234, 0.7).lift).not.toBe(0);
    expect(actorBob({ talk: [[1000, 2000]] }, 1234, 0.7, 'cartoon')).toEqual(actorBob({ talk: [[1000, 2000]] }, 1234, 0.7));
  });

  it('lands a dropped prop without a rebound or a squash, as a landing of none', () => {
    for (const ms of [0, 100, 200, 400, 400 + STAGE_MOTION.landingSquashMs / 2, 400 + STAGE_MOTION.landingMs / 4, 2000]) {
      expect(propAt(drop, ms, 'calm')).toEqual(propAt({ ...drop, landing: 'none' }, ms));
    }
    expect(propAt(drop, 400 + STAGE_MOTION.landingMs / 4)!.bounce).toBeGreaterThan(0);
  });

  it('settles entrances, exits, pops and appearances without overshoot, and its pops do not wobble', () => {
    // A spring from rest overshoots only when its damping ratio (damping / 2·√(stiffness·mass), mass 1) is under 1.
    const ratio = (config: { damping: number; stiffness: number }) => config.damping / (2 * Math.sqrt(config.stiffness));
    for (const [name, config] of Object.entries(STAGE_SPRINGS.calm)) {
      expect(ratio(config), name).toBeGreaterThanOrEqual(1);
      // As stiff as the cartoon's: it arrives as quickly, only without the bounce.
      expect(config.stiffness, name).toBe(STAGE_SPRINGS.cartoon[name as keyof typeof STAGE_SPRINGS.cartoon].stiffness);
    }
    // The cartoon's overshoot, as before, but for a person arriving from a side (KI-758).
    expect(STAGE_SPRINGS.cartoon).toEqual({ enter: { damping: 12, stiffness: 120 }, arrive: { damping: 22, stiffness: 120 }, exit: { damping: 14, stiffness: 120 }, pop: { damping: 8, stiffness: 180 }, appear: { damping: 10, stiffness: 160 } });
    for (const [name, config] of Object.entries(STAGE_SPRINGS.cartoon)) {
      if (name === 'arrive') expect(ratio(config), name).toBeGreaterThanOrEqual(1);
      else expect(ratio(config), name).toBeLessThan(1);
    }
    expect(popWobble(7, 'calm')).toBe(0);
    expect(popWobble(7)).toBe(Math.sin(7 / 6) * 3);
  });

  it('a person coming in from a side settles on their place without passing it; one popping in where they stand still grows past full size (KI-758)', () => {
    const ratio = (config: { damping: number; stiffness: number }) => config.damping / (2 * Math.sqrt(config.stiffness));
    for (const from of ['left', 'right', 'top', 'bottom'] as const) {
      expect(entranceSpring(from, 'cartoon'), from).toEqual(STAGE_SPRINGS.cartoon.arrive);
      expect(ratio(entranceSpring(from, 'cartoon')), from).toBeGreaterThanOrEqual(1);
    }
    // As stiff as the pop-in: he arrives as quickly, only without sliding past his place.
    expect(STAGE_SPRINGS.cartoon.arrive.stiffness).toBe(STAGE_SPRINGS.cartoon.enter.stiffness);
    expect(entranceSpring('none', 'cartoon')).toEqual(STAGE_SPRINGS.cartoon.enter);
    expect(ratio(entranceSpring('none', 'cartoon'))).toBeLessThan(1);
    expect(entranceSpring('right', 'calm')).toEqual(STAGE_SPRINGS.calm.arrive);
  });

  it('a person going off where they stand shrinks away without passing nothing; one walking off a side keeps the exit spring (KI-749)', () => {
    const ratio = (config: { damping: number; stiffness: number }) => config.damping / (2 * Math.sqrt(config.stiffness));
    // Past nothing the cartoon's exit spring would scale the drawing below zero: upside down for a few frames.
    expect(ratio(STAGE_SPRINGS.cartoon.exit)).toBeLessThan(1);
    expect(exitSpring('none', 'cartoon')).toEqual(STAGE_SPRINGS.cartoon.arrive);
    expect(ratio(exitSpring('none', 'cartoon'))).toBeGreaterThanOrEqual(1);
    for (const to of ['left', 'right', 'top', 'bottom'] as const) expect(exitSpring(to, 'cartoon'), to).toEqual(STAGE_SPRINGS.cartoon.exit);
    // A calm stage is the same either way: its springs never overshoot.
    expect(exitSpring('none', 'calm')).toEqual(STAGE_SPRINGS.calm.exit);
  });

  it("moves on every stage spring as Remotion's spring() does, on a frame and between frames, at any frame rate", () => {
    // The API's staging checks play walks with springAt and do not load Remotion; the renderer draws them with it too.
    for (const motion of ['cartoon', 'calm'] as const)
      for (const config of Object.values(STAGE_SPRINGS[motion]))
        for (const fps of [30, 25, 60, 12])
          for (let frame = -2; frame <= 3 * fps; frame += 0.25) expect(springAt(frame, fps, config), `${motion} ${JSON.stringify(config)} ${fps} fps frame ${frame}`).toBeCloseTo(spring({ frame, fps, config }), 9);
  });

  it('moves a person on and off as the stage draws them: a walk slides from and to beyond the edge, a pop grows and shrinks where they stand (KI-749)', () => {
    const fps = 30;
    const [w, h] = [1920, 1080];
    // On at 1 s from the left, off at 3 s to the right: frames 30 and 90.
    const walker = { x: 0.5, y: 0.9, height: 0.5, enter: { atMs: 1000, from: 'left' as const }, exit: { atMs: 3000, to: 'right' as const } };
    const [from, to] = [sideOffset('left', 960, 972, 540, w, h), sideOffset('right', 960, 972, 540, w, h)];
    expect(actorMotionAt(walker, 29, fps, 'calm', w, h)).toBeNull();
    expect(actorMotionAt(walker, 30, fps, 'calm', w, h)).toEqual({ dx: from.dx, dy: 0, scale: 1 });
    // At their spot before they set off, on their way off after, and not drawn once EXIT_DRAWN_SEC has passed.
    expect(Math.abs(actorMotionAt(walker, 89, fps, 'calm', w, h)!.dx)).toBeLessThan(0.5);
    const off = actorMotionAt(walker, 95, fps, 'calm', w, h)!;
    expect(off.dx).toBeGreaterThan(0);
    expect(off.dx).toBeLessThan(to.dx);
    expect(off.scale).toBe(1);
    expect(actorMotionAt(walker, 90 + fps * EXIT_DRAWN_SEC, fps, 'calm', w, h)).not.toBeNull();
    expect(actorMotionAt(walker, 90 + fps * EXIT_DRAWN_SEC + 1, fps, 'calm', w, h)).toBeNull();
    // A pop never moves; on the cartoon stage it grows past full size, and shrinks away to nothing, never below it.
    const popper = { ...walker, enter: { atMs: 1000, from: 'none' as const }, exit: { atMs: 3000, to: 'none' as const } };
    const scales = Array.from({ length: 90 + fps * EXIT_DRAWN_SEC - 30 + 1 }, (_, i) => actorMotionAt(popper, 30 + i, fps, 'cartoon', w, h)!);
    expect(scales.every((m) => m.dx === 0 && m.dy === 0 && m.scale >= 0)).toBe(true);
    expect(scales[0]!.scale).toBe(0);
    expect(Math.max(...scales.map((m) => m.scale))).toBeGreaterThan(1);
    expect(scales.at(-1)!.scale).toBeLessThan(0.01);
  });

  it('walks a person on and off by a side at a walking pace, in sight for about half a second, not a fifth (KI-862)', () => {
    // From a stand up to an even pace, all of it in SIDE_WALK_MS; a walk on is a walk off backwards.
    expect([-50, 0, SIDE_WALK_MS, 9000].map(sideWalkOffAt)).toEqual([0, 0, 1, 1]);
    expect([0, SIDE_WALK_MS].map(sideWalkOnAt)).toEqual([0, 1]);
    for (let t = 0; t < SIDE_WALK_MS; t += 10) {
      expect(sideWalkOffAt(t + 10)).toBeGreaterThan(sideWalkOffAt(t));
      close(sideWalkOnAt(t), 1 - sideWalkOffAt(SIDE_WALK_MS - t));
    }
    // Setting off gently, then as far in each 100 ms (no jump where the speeding up ends).
    expect(sideWalkOffAt(100)).toBeLessThan(0.05);
    close(sideWalkOffAt(WALK_RAMP_MS + 1) - sideWalkOffAt(WALK_RAMP_MS), sideWalkOffAt(WALK_RAMP_MS) - sideWalkOffAt(WALK_RAMP_MS - 1), 4);
    close(sideWalkOffAt(500) - sideWalkOffAt(400), sideWalkOffAt(600) - sideWalkOffAt(500));
    const fps = 30;
    const [w, h] = [1920, 1080];
    // Frames a walk off to the right is in sight: their drawing (a fifth of their height either side of their feet) left of the frame's right edge.
    const inSight = (x: number, height: number, dxAt: (f: number) => number) =>
      Array.from({ length: fps * 2 }, (_, f) => f).filter((f) => x * w + dxAt(f) - 0.2 * height * h < w).length;
    for (const [x, height] of [
      [0.5, 0.5],
      [0.5, 0.13],
      [0.8, 0.5],
    ] as const) {
      const a = { x, y: 0.9, height, enter: { atMs: 0, from: 'here' as const }, exit: { atMs: 0, to: 'right' as const } };
      const to = sideOffset('right', x * w, 0.9 * h, height * h, w, h);
      for (const motion of ['cartoon', 'calm'] as const) {
        const paced = inSight(x, height, (f) => actorMotionAt(a, f, fps, motion, w, h)?.dx ?? Infinity);
        expect(paced, `${x} ${height} ${motion}`).toBeGreaterThanOrEqual(0.4 * fps);
        // The cartoon's exit spring had them gone in a fifth of a second or less (5 to 7 frames).
        const sprung = inSight(x, height, (f) => to.dx * springAt(f, fps, exitSpring('right', 'cartoon')));
        expect(sprung, `${x} ${height}`).toBeLessThan(paced / 2);
      }
    }
    // A walk on comes to a stand at the spot at SIDE_WALK_MS, never past it; one on from the top still drops on its spring.
    const comer = { x: 0.5, y: 0.9, height: 0.5, enter: { atMs: 0, from: 'left' as const } };
    const dxs = Array.from({ length: fps }, (_, f) => actorMotionAt(comer, f, fps, 'cartoon', w, h)!.dx);
    expect(dxs.every((dx, f) => dx <= 0 && (f === 0 || dx >= dxs[f - 1]!))).toBe(true);
    close(actorMotionAt(comer, (SIDE_WALK_MS * fps) / 1000, fps, 'cartoon', w, h)!.dx, 0);
    const dropper = { ...comer, enter: { atMs: 0, from: 'top' as const } };
    const from = sideOffset('top', 960, 972, 540, w, h);
    close(actorMotionAt(dropper, 3, fps, 'cartoon', w, h)!.dy, from.dy * (1 - springAt(3, fps, entranceSpring('top', 'cartoon'))));
  });

  it('counts no hops, talking or rebounds as motion in the still check: it draws none of them', () => {
    const scene: RenderStageParams = {
      set: { colour: '#f6e3b4' },
      actors: [{ id: 'a', poses: [{ atMs: 0, sprite: 'a.png' }], x: 0.5, y: 0.9, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [3000, 4000], talk: [[1000, 6000]], zIndex: 0 }],
      props: [{ id: 'p', sprite: 'p.png', height: 0.2, keys: [{ atMs: 6000, x: 0.5, y: -0.2 }, { atMs: 6400, x: 0.5, y: 0.65 }], arc: 0, landing: 'bounce', zIndex: 1 }],
      pops: [],
      shapes: [],
      camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
      effects: [],
    };
    // The cartoon: acting until 6000 (talk), the drop 6000–6400 and its landing to 7000; the tail to 9000 is still.
    expect(longestStillMs(scene, 9000)).toBe(2000);
    // Calm: the entrance (to 250), then nothing until the drop 6000–6400; the tail to 9000 is still.
    expect(longestStillMs(scene, 9000, 'calm')).toBe(5750);
  });
});

describe('what rides on a shape (KI-806)', () => {
  it('shrinks away over the time comic text always took, once its shape\'s time is over (KI-983)', () => {
    const shape = { atMs: 1000, untilMs: 3000 };
    expect([0, 999, 1000, 2000, 3000].map((ms) => closingAt(shape, ms))).toEqual([0, 0, 1, 1, 1]);
    close(closingAt(shape, 3000 + SHRINK_OUT_MS / 2), 0.5);
    expect([3000 + SHRINK_OUT_MS, 9000].map((ms) => closingAt(shape, ms))).toEqual([0, 0]);
    // At 30 frames a second three frames are drawn smaller each time; one with no end never closes.
    const frames = [100, 101, 102, 103, 104].map((f) => closingAt({ atMs: 0, untilMs: 100_000 / 30 }, (f * 1000) / 30));
    expect(frames.map((x) => +x.toFixed(2))).toEqual([1, 0.72, 0.44, 0.17, 0]);
    expect(closingAt({ atMs: 1000 }, 1e6)).toBe(1);
  });

  it('goes toward the point it shrinks to, all the way by its last frame; whole, it is where it was', () => {
    expect([1, 0.5, 0].map((closing) => shrunkToward(300, 500, closing))).toEqual([300, 400, 500]);
    // Its own middle: it does not move at all.
    expect([1, 0.72, 0.17, 0].map((closing) => shrunkToward(301.7, 301.7, closing))).toEqual([301.7, 301.7, 301.7, 301.7]);
  });

  it('is drawn only while its shape shows, shrinking away with it; riding on nothing, always', () => {
    const host = { atMs: 1000, untilMs: 3000 };
    expect([0, 999, 1000, 2000, 3000, 3001, 3000 + SHRINK_OUT_MS].map((ms) => ridesShownAt(host, ms))).toEqual([false, false, true, true, true, true, false]);
    expect([0, 1000, 9000].map((ms) => ridesShownAt({ atMs: 1000 }, ms))).toEqual([false, true, true]);
    expect(ridesShownAt(undefined, 0)).toBe(true);
  });
});

describe('a walk across the floor (KI-844)', () => {
  const walk = { atMs: 400, ms: 2520 };
  it('sets off from a stand, keeps an even pace and comes to a stand where it ends', () => {
    expect(walkDoneAt(walk, 0)).toBe(0);
    expect(walkDoneAt(walk, 400)).toBe(0);
    expect(walkDoneAt(walk, 2920)).toBe(1);
    expect(walkDoneAt(walk, 9000)).toBe(1);
    close(walkDoneAt(walk, 400 + 1260), 0.5);
    // Never back, never a jump: each step a little on from the last, the steps even between the ramps.
    let last = 0;
    const steps: number[] = [];
    for (let ms = 400; ms <= 2920; ms += 10) {
      const now = walkDoneAt(walk, ms);
      expect(now).toBeGreaterThanOrEqual(last);
      steps.push(now - last);
      last = now;
    }
    expect(Math.max(...steps)).toBeLessThan(0.01);
    close(walkDoneAt(walk, 400 + WALK_RAMP_MS + 500) - walkDoneAt(walk, 400 + WALK_RAMP_MS + 400), walkDoneAt(walk, 400 + WALK_RAMP_MS + 1500) - walkDoneAt(walk, 400 + WALK_RAMP_MS + 1400));
    // Slower at the ends than between them; a short walk ramps over a third of it each way.
    expect(walkDoneAt(walk, 450)).toBeLessThan((50 / 2520) * 0.5);
    expect(1 - walkDoneAt(walk, 2870)).toBeLessThan((50 / 2520) * 0.5);
    close(walkDoneAt({ atMs: 0, ms: 600 }, 300), 0.5);
  });

  it("puts the actor's feet on the way from where it sets off to their spot, and slides the drawing there", () => {
    const a = { x: 0.38, y: 0.9, height: 0.4, enter: { atMs: 0, from: 'here' as const }, walk: { ...walk, from: 0.64 } };
    close(actorXAt(a, 0), 0.64);
    close(actorXAt(a, 2920), 0.38);
    expect(actorXAt({ x: 0.38 }, 1000)).toBe(0.38);
    const fps = 30;
    const [w, h] = [1920, 1080];
    // Before setting off, drawn at where it sets off; once there, at its spot.
    close(actorMotionAt(a, 0, fps, 'calm', w, h)!.dx, (0.64 - 0.38) * w);
    close(actorMotionAt(a, 90, fps, 'calm', w, h)!.dx, 0);
    close(actorMotionAt(a, 45, fps, 'calm', w, h)!.dx, (actorXAt(a, 1500) - 0.38) * w);
    expect(actorMotionAt({ ...a, walk: undefined }, 45, fps, 'calm', w, h)).toEqual({ dx: 0, dy: 0, scale: 1 });
  });
});
