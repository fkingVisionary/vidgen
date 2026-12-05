import { narratorZone } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { captionInset } from './caption-layer.tsx';

/**
 * The captions' side inset with the narrator in his corner (SW-024, design
 * §4): his reserved corner's right edge on both sides, none without him. The
 * pixels (each style kept clear of him; without him, the same frames as
 * before) are narrator.int.test.ts's.
 */

describe('the caption inset', () => {
  it('is none without the narrator, so every style keeps its own margin', () => {
    expect(captionInset(undefined, 1920, 1080)).toBe(0);
    // The layer's arithmetic with no inset is the old one, to the bit.
    expect(1920 * Math.max(0.04, captionInset(undefined, 1920, 1080))).toBe(1920 * 0.04);
    expect(1920 * Math.max(0.05, captionInset(undefined, 1920, 1080))).toBe(1920 * 0.05);
    expect(1920 * Math.min(0.8, 1 - 2 * captionInset(undefined, 1920, 1080))).toBe(1920 * 0.8);
  });

  it("is his reserved corner's right edge with him (about 0.21 of the width at 0.42 in 16:9, his art's reach included since SCENE-2)", () => {
    const inset = captionInset({ height: 0.42 }, 1920, 1080);
    expect(inset).toBe(narratorZone(0.42).reserved.x1);
    expect(inset).toBeCloseTo(0.212, 3);
    // Wider than the bold and shorts margins; the subtitle box narrows from 0.8 to about 0.58 of the width, centred.
    expect(inset).toBeGreaterThan(0.05);
    expect(1 - 2 * inset).toBeCloseTo(0.575, 3);
    // It follows his height and the frame's shape.
    expect(captionInset({ height: 0.3 }, 1920, 1080)).toBeLessThan(inset);
    expect(captionInset({ height: 0.42 }, 1280, 720)).toBeCloseTo(inset, 12);
  });

  it("follows his larger corner when he is bigger and a bit off the screen (SW-031): the captions narrow and never meet him", () => {
    const framed = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };
    const inset = captionInset(framed, 1920, 1080);
    const corner = narratorZone(framed).reserved;
    expect(inset).toBe(corner.x1);
    expect(inset).toBeCloseTo(0.242, 3);
    // The subtitle box (centred, at most 1 − 2 × inset of the width) starts right of his corner: 0.52 of the width, from 0.65.
    const box = Math.min(0.8, 1 - 2 * inset);
    expect(box).toBeCloseTo(0.516, 3);
    expect((1 - box) / 2).toBeGreaterThanOrEqual(corner.x1 - 1e-12);
    // The bold and shorts lines too: both sides inset by his corner.
    expect(Math.max(0.04, inset)).toBe(corner.x1);
    expect(Math.max(0.05, inset)).toBe(corner.x1);
    // Without the scale and the bleed the inset is the one it always was.
    expect(captionInset({ height: 0.42, scale: undefined, bleed: undefined }, 1920, 1080)).toBe(captionInset({ height: 0.42 }, 1920, 1080));
  });
});
