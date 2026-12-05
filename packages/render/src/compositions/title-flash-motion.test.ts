import { describe, expect, it } from 'vitest';
import { TITLE_FLASH_MOTION, actorGoneFrame, actorState, frameOf, linesOf, overshoot, shakeAt, stackSizes, wordStartFrame, wordState } from './title-flash-motion.ts';

const W = 1920;
const H = 1080;
const FPS = 30;

describe('a title word', () => {
  for (const entrance of ['slam', 'pop', 'slide-left', 'slide-right', 'drop'] as const) {
    it(`(${entrance}) is hidden before its entrance, lands on its spoken onset and settles in its place`, () => {
      const word = { atMs: 1000, entrance };
      const land = frameOf(1000, FPS);
      expect(wordStartFrame(word, FPS)).toBe(land - TITLE_FLASH_MOTION.approachFrames);
      expect(wordState(word, land - TITLE_FLASH_MOTION.approachFrames - 1, FPS, W, H).visible).toBe(false);
      expect(wordState(word, land - TITLE_FLASH_MOTION.approachFrames, FPS, W, H).visible).toBe(true);
      // On its landing frame it is in its place (a slam squashes, nothing is offset or scaled).
      const at = wordState(word, land, FPS, W, H);
      expect([at.dx, at.dy, at.scale]).toEqual([0, 0, 1]);
      const done = wordState(word, land + TITLE_FLASH_MOTION.settleFrames, FPS, W, H);
      expect(done).toMatchObject({ visible: true, dx: 0, dy: 0, scale: 1, squash: 0, opacity: 1, settled: true });
    });
  }

  it('moves with its timing: a later onset is a later entrance, frame for frame', () => {
    const a = { atMs: 500, entrance: 'pop' as const };
    const b = { atMs: 1500, entrance: 'pop' as const };
    for (let f = 0; f < 40; f++) expect(wordState(b, f + 30, FPS, W, H)).toEqual(wordState(a, f, FPS, W, H));
  });

  it('overshoots after it lands and is still by the settle frame', () => {
    expect(overshoot(0)).toBe(0);
    expect(Math.abs(overshoot(2))).toBeGreaterThan(0.2);
    expect(overshoot(TITLE_FLASH_MOTION.settleFrames)).toBe(0);
  });

  it('a slam shakes the frame for a few frames only', () => {
    expect(shakeAt([30], 29, 10)).toEqual({ x: 0, y: 0 });
    expect(Math.hypot(shakeAt([30], 31, 10).x, shakeAt([30], 31, 10).y)).toBeGreaterThan(0);
    expect(shakeAt([30], 30 + TITLE_FLASH_MOTION.shakeFrames, 10)).toEqual({ x: 0, y: 0 });
  });
});

describe('a person of the flash', () => {
  const actor = { x: 0.115, y: 0.985, height: 0.44, enter: { atMs: 0, from: 'left' as const }, runOff: { atMs: 2400, to: 'right' as const }, flip: false };

  it('stands, then crouches and runs off in the run pose, facing the way it runs, until out of the frame', () => {
    expect(actorState(actor, 30, FPS, W, H, 1)).toMatchObject({ visible: true, pose: 'stand' });
    const run = frameOf(2400, FPS);
    expect(actorState(actor, run + 1, FPS, W, H, 1).pose).toBe('stand');
    const dash = actorState(actor, run + TITLE_FLASH_MOTION.crouchFrames + 2, FPS, W, H, 1);
    expect(dash).toMatchObject({ visible: true, pose: 'run', flip: false });
    expect(dash.x).toBeGreaterThan(actor.x * W);
    const gone = actorGoneFrame(actor, FPS, W, H, 1);
    expect(gone - run).toBeLessThan(30);
    expect(actorState(actor, gone, FPS, W, H, 1).visible).toBe(false);
    // Running left mirrors the run pose (it faces right unflipped).
    expect(actorState({ ...actor, runOff: { atMs: 2400, to: 'left' } }, run + 6, FPS, W, H, 1)).toMatchObject({ pose: 'run', flip: true });
  });

  it('is not on screen before it enters', () => {
    expect(actorState({ ...actor, enter: { atMs: 500, from: 'bottom' } }, frameOf(500, FPS) - 1, FPS, W, H, 1).visible).toBe(false);
  });
});

describe('the stacked title', () => {
  it('groups the words by line, in order', () => {
    expect(linesOf([{ line: 0 }, { line: 0 }, { line: 1 }, { line: 2 }])).toEqual([[0, 1], [2], [3]]);
  });

  it('draws each line as large as fits the width, capped, and scales the stack into the block', () => {
    expect(stackSizes([2, 4], 800, 1000, 200, 1)).toEqual([200, 200]);
    expect(stackSizes([8], 800, 1000, 200, 1)).toEqual([100]);
    const s = stackSizes([1, 1, 1, 1, 1], 800, 500, 200, 1);
    expect(s.reduce((a, b) => a + b, 0)).toBeCloseTo(500);
  });
});
