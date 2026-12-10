import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESENTER_POSES, presenterMascotFilesIn, type RenderNarrator, type RenderNarratorWindow } from '@docengine/core';
import { FIGURE_BOX, narratorBox } from '@docengine/render';
import { beforeAll, describe, expect, it } from 'vitest';
import { compose, figureClock, figureMask, figureState, IDENTITY, narratorFigure, parseTransform, poseDrawings, type Affine, type NarratorFigure } from './figure.ts';
import { LINES, outlineOf } from './tangents.ts';

/**
 * KI-743: the narrator's drawing at a frame, on the line check's working screen, without the renderer: each pose's
 * drawing in its rigid pieces, carried by the rig's transforms for the frame, his body's lean and his mode's move.
 * Against story 1's rendered frames it matched the renderer's (overlap 0.99); here, what it must keep doing.
 */

const MASCOT = fileURLToPath(new URL('../../../../brand/say-what/mascot/', import.meta.url));
const SW = LINES.screen.width;
const SH = LINES.screen.height;

const at = (m: Affine, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]].map((v) => Math.round(v * 1e9) / 1e9 + 0);

describe('an SVG transform as one map', () => {
  it('applies its parts right to left, as SVG does: translate, rotate (about a point too), scale and matrix', () => {
    expect(at(parseTransform('translate(10 20) rotate(90) scale(2)'), 1, 0)).toEqual([10, 22]);
    expect(at(parseTransform('rotate(90 5 5)'), 5, 0)).toEqual([10, 5]);
    expect(at(parseTransform('translate(3,4)'), 1, 1)).toEqual([4, 5]);
    expect(at(parseTransform('scale(2, 3)'), 1, 1)).toEqual([2, 3]);
    expect(at(parseTransform('matrix(1 0 0 1 3 4)'), 0, 0)).toEqual([3, 4]);
    expect(parseTransform('')).toEqual(IDENTITY);
    const m = parseTransform('translate(10 0) rotate(30)');
    expect(compose(IDENTITY, m)).toEqual(m);
    expect(compose(m, IDENTITY)).toEqual(m);
  });
});

const window = (fromMs: number, toMs: number, enter: 'slide' | 'cut' = 'cut', exit: 'slide' | 'cut' = 'cut', halo = false): RenderNarratorWindow => ({ fromMs, toMs, enter, exit, halo });
const narrator = (o: Partial<RenderNarrator> = {}): RenderNarrator => ({
  files: presenterMascotFilesIn('mascot'),
  height: 0.42,
  windows: [window(0, 4000)],
  track: [{ fromMs: 0, expression: 'default', pose: 'front' }],
  mouth: { levels: '' },
  ...o,
});
const specOf = (n: RenderNarrator) => ({ narrator: n, durationMs: 6000, fps: 30 as const });

describe("his drawing at a frame (the channel's vector set)", () => {
  let fig: NarratorFigure;
  beforeAll(async () => {
    const files = presenterMascotFilesIn(MASCOT);
    const read = (p: string) => readFileSync(p, 'utf8');
    fig = await narratorFigure(poseDrawings((k) => read(k === 'master' ? files.master : files.poses[k])), { height: 0.42 });
  }, 60_000);

  it('cuts every pose into pieces, each a chain of the moving groups it sits in', () => {
    for (const pose of PRESENTER_POSES) expect(fig.poses[pose].length).toBeGreaterThan(1);
    expect(fig.poses.front.some((p) => p.chain.length >= 2)).toBe(true);
    // Points at about two a screen pixel along each axis of his corner.
    expect(fig.density).toBeGreaterThan(0.5);
    expect(fig.density).toBeLessThan(2);
  });

  it("draws him where his corner's canvas puts him, standing", () => {
    const clock = figureClock(specOf(narrator()))!;
    const st = figureState(clock, 30)!;
    expect(st.kind).toBe('corner');
    expect(st.pose).toBe('front');
    const m = figureMask(fig, st)!;
    const box = narratorBox(0.42, SW, SH);
    const fx0 = box.left + FIGURE_BOX.x0 * box.unit;
    const fx1 = box.left + FIGURE_BOX.x1 * box.unit;
    const fy0 = box.top + FIGURE_BOX.y0 * box.unit;
    const fy1 = box.top + FIGURE_BOX.y1 * box.unit;
    expect(m.x0).toBeGreaterThanOrEqual(Math.floor(fx0) - 2);
    expect(m.x0 + m.w).toBeLessThanOrEqual(Math.ceil(fx1) + 2);
    expect(m.y0).toBeGreaterThanOrEqual(Math.floor(fy0) - 2);
    expect(m.y0 + m.h).toBeLessThanOrEqual(Math.min(SH, Math.ceil(fy1) + 2));
    // Most of the figure's box is him: a figure, not a speck or a block.
    const area = m.data.reduce((a, b) => a + b, 0);
    expect(area / ((fx1 - fx0) * (fy1 - fy0))).toBeGreaterThan(0.25);
    expect(area / ((fx1 - fx0) * (fy1 - fy0))).toBeLessThan(0.75);
    // His outline as the score reads it: his head some 30 to 120 px wide here, his antennae at his top.
    const o = outlineOf(m)!;
    // His top: the mask's box is his pieces' (a row or two over his first pixel at most).
    expect(o.top).toBeGreaterThanOrEqual(m.y0);
    expect(o.top).toBeLessThanOrEqual(m.y0 + 3);
    expect(100 / o.k).toBeGreaterThan(30);
    expect(100 / o.k).toBeLessThan(120);
  });

  it('is nowhere outside his windows, nor while a window slides him in or out; a halo window grows him', () => {
    const clock = figureClock(specOf(narrator({ windows: [window(0, 2000, 'slide', 'slide'), window(3000, 5000, 'cut', 'cut', true)] })))!;
    expect(figureState(clock, 2)).toBeNull();
    expect(figureState(clock, 58)).toBeNull();
    expect(figureState(clock, 70)).toBeNull();
    expect(figureState(clock, 30)).not.toBeNull();
    const plain = figureMask(fig, figureState(clock, 30)!)!;
    const haloed = figureMask(fig, figureState(clock, 120)!)!;
    const count = (m: { data: Uint8Array }) => m.data.reduce((a, b) => a + b, 0);
    expect(count(haloed)).toBeGreaterThan(count(plain) * 1.05);
    expect(figureClock(specOf(narrator({ windows: [] })))).toBeNull();
  });

  it('follows his pose: the reading pose is drawn from its own drawing, its question mark left out', () => {
    const clock = figureClock(specOf(narrator({ track: [{ fromMs: 0, expression: 'thinking', pose: 'reading_question' }] })))!;
    const st = figureState(clock, 60)!;
    expect(st.pose).toBe('reading_question');
    const m = figureMask(fig, st)!;
    expect(fig.poses.reading_question.some((p) => p.chain.includes('question-mark'))).toBe(false);
    expect(m.data.reduce((a, b) => a + b, 0)).toBeGreaterThan(1000);
  });
});
