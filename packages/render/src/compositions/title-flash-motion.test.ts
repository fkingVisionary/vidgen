import { describe, expect, it } from 'vitest';
import { TITLE_FLASH_MOTION, actorGoneFrame, actorState, fitScale, frameOf, linesOf, overshoot, shakeAt, stackSizes, wordOrigin, wordStartFrame, wordState } from './title-flash-motion.ts';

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

describe('a slam grows inside the frame and clear of the words in place (INTEG-2)', () => {
  const M = TITLE_FLASH_MOTION;
  it('grows from its capitals\' top, and from its left edge after another word of its line', () => {
    expect(wordOrigin(false)).toEqual({ originX: 0.5, originY: 0.15 });
    expect(wordOrigin(true)).toEqual({ originX: 0, originY: 0.15 });
  });

  it('a last line slamming from its top never reaches above it: its capitals\' top stays put however large it starts', () => {
    const box = { left: 760, top: 600, width: 400, height: 200, ...wordOrigin(false) };
    const s = Math.min(M.slamFrom, fitScale(box, W, H));
    expect(s).toBe(M.slamFrom);
    const capTop = (scale: number) => box.top + box.originY * box.height * (1 - scale) + 0.15 * box.height * scale;
    expect(capTop(s)).toBeCloseTo(capTop(1));
  });

  it('is capped so it never leaves the frame: a line as wide as the block, and a word at the end of its line', () => {
    // A word as wide as the block (0.68 of 1920), centred: at 1.7 times it would be 2220 px wide.
    const wide = { left: 960 - 653, top: 100, width: 1306, height: 250, ...wordOrigin(false) };
    const s = Math.min(M.slamFrom, fitScale(wide, W, H));
    expect(s).toBeLessThan(M.slamFrom);
    expect(960 - (s * 1306) / 2).toBeCloseTo(0.02 * W);
    // The last word after another, growing rightward from its left edge: its right edge stays 2% inside.
    const end = { left: 1000, top: 500, width: 600, height: 220, ...wordOrigin(true) };
    const t = Math.min(M.slamFrom, fitScale(end, W, H));
    expect(end.left + t * end.width).toBeLessThanOrEqual(W * 0.98 + 1e-9);
    // Never smaller than its own size.
    expect(fitScale({ left: -10, top: -10, width: W + 20, height: 50, ...wordOrigin(false) }, W, H)).toBe(1);
  });
});
