import type { RenderStageParams, StageCameraKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  cameraAt,
  cameraTransform,
  hopLift,
  isTalking,
  keyProgress,
  longestStillMs,
  mixColour,
  poseIndexAt,
  poseSquash,
  propAt,
  rotationAt,
  sideOffset,
  STAGE_MOTION,
  turnAbout,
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

  it('hops in an arc and talks inside its ranges', () => {
    expect(hopLift([1000], 999)).toBe(0);
    close(hopLift([1000], 1000 + STAGE_MOTION.hopMs / 2), STAGE_MOTION.hopLift);
    expect(hopLift([1000], 1000 + STAGE_MOTION.hopMs)).toBe(0);
    expect(isTalking([[100, 300]], 200)).toBe(true);
    expect(isTalking([[100, 300]], 301)).toBe(false);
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
    // Acting: 0–600 (entrance), 1000–2000 (talk), 5000–5250 (pose swap); scene 8 s: still 2000–5000.
    expect(longestStillMs(base, 8000)).toBe(3000);
    // A pop at 3000 (acting until 3600) breaks that up; the tail 5250–8000 is now the longest.
    const busier = { ...base, pops: [{ atMs: 3000, x: 0.5, y: 0.5, text: '!', size: 100, colour: '#ffffff', rotation: 0 }] };
    expect(longestStillMs(busier, 8000)).toBe(2750);
    expect(longestStillMs({ ...base, actors: [] }, 4000)).toBe(4000);
  });
});

describe('colour', () => {
  it('mixes hex colours', () => {
    expect(mixColour('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixColour('#f6e3b4', '#ffffff', 0)).toBe('#f6e3b4');
  });
});
