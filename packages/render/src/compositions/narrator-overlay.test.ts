import {
  decodeMouthLevels,
  encodeMouthLevels,
  MOUTH_LEVEL,
  MOUTH_STATES,
  NARRATOR_LAYOUT,
  NARRATOR_LIMITS,
  narratorZone,
  presenterMascotFilesIn,
  type RenderNarrator,
  type RenderNarratorWindow,
} from '@docengine/core';
import { describe, expect, it } from 'vitest';
import * as renderIndex from '../index.ts';
import { changeSpan, FIGURE_BOX, HALO, MASCOT_CANVAS, needsHalo, NO_SQUASH, presenterFrame, presenterTimeline } from './mascot-rig.ts';
import {
  CHANGE_FRAMES,
  colourChannels,
  dipStyle,
  dipTransfer,
  narratorBox,
  narratorOffstage,
  NarratorOverlay,
  narratorShown,
  narratorSlideIn,
  narratorTimeline,
  narratorWindowAt,
  narratorWindowFrames,
  settleAtEntries,
} from './narrator-overlay.tsx';

/**
 * The narrator overlay's arithmetic (SW-024): his box is core's narratorZone
 * (the planner's corner), he shows only inside his windows, a slide edge moves
 * him over NARRATOR_LIMITS.slideFrames frames, his mouth follows the spec's
 * levels on the video's clock, and without a narrator nothing is drawn. The
 * pixels are narrator.int.test.ts's.
 */

const window = (fromMs: number, toMs: number, enter: 'slide' | 'cut' = 'slide', exit: 'slide' | 'cut' = 'slide', halo = false): RenderNarratorWindow => ({ fromMs, toMs, enter, exit, halo });

const narrator = (o: Partial<RenderNarrator> = {}): RenderNarrator => ({
  files: presenterMascotFilesIn('mascot'),
  height: 0.42,
  windows: [window(0, 2000, 'cut', 'slide'), window(3000, 6000, 'slide', 'cut', true)],
  track: [{ fromMs: 0, expression: 'default', pose: 'front' }],
  mouth: { levels: '' },
  ...o,
});

/** The figure's box (px) where the canvas puts it. */
const figurePx = (b: ReturnType<typeof narratorBox>, dx = 0) => ({
  x0: b.left + dx + FIGURE_BOX.x0 * b.unit,
  x1: b.left + dx + FIGURE_BOX.x1 * b.unit,
  y0: b.top + FIGURE_BOX.y0 * b.unit,
  y1: b.top + FIGURE_BOX.y1 * b.unit,
});

describe('his box', () => {
  it("is the rig's figure box, whose aspect is the one core's narratorZone assumes", () => {
    expect((FIGURE_BOX.x1 - FIGURE_BOX.x0) / (FIGURE_BOX.y1 - FIGURE_BOX.y0)).toBe(NARRATOR_LAYOUT.figureAspect);
    // He stands on his soles: the figure box's foot is the master's.
    expect(FIGURE_BOX.y1).toBe(MASCOT_CANVAS.soles);
  });

  it("puts the figure exactly in narratorZone's figure box, in any frame and at any height", () => {
    for (const [height, w, h] of [
      [0.42, 1920, 1080],
      [0.3, 1280, 720],
      [0.5, 864, 486],
      [0.42, 1080, 1920],
    ] as const) {
      const zone = narratorZone(height, w / h).figure;
      const b = narratorBox(height, w, h);
      const f = figurePx(b);
      expect(f.x0).toBeCloseTo(zone.x0 * w, 9);
      expect(f.x1).toBeCloseTo(zone.x1 * w, 9);
      expect(f.y0).toBeCloseTo(zone.y0 * h, 9);
      expect(f.y1).toBeCloseTo(zone.y1 * h, 9);
      // The canvas keeps the master's proportions: one unit both ways.
      expect(b.width / b.height).toBeCloseTo(MASCOT_CANVAS.width / MASCOT_CANVAS.height, 12);
      expect(b.width).toBeCloseTo(MASCOT_CANVAS.width * b.unit, 9);
    }
  });

  it('is the design numbers at 1080p and 0.42', () => {
    const f = figurePx(narratorBox(0.42, 1920, 1080));
    expect(f.x0).toBeCloseTo(0.02 * 1920, 9);
    expect(f.x1 / 1920).toBeCloseTo(0.157, 3);
    expect(f.y0 / 1080).toBeCloseTo(0.545, 9);
    expect(f.y1 / 1080).toBeCloseTo(0.965, 9);
    expect(f.y1 - f.y0).toBeCloseTo(453.6, 9);
  });

  it("is exported with the halo's threshold from the render package (the planner decides the halo with them)", () => {
    expect(renderIndex.FIGURE_BOX).toBe(FIGURE_BOX);
    expect(renderIndex.HALO).toBe(HALO);
    expect(renderIndex.needsHalo).toBe(needsHalo);
    expect(renderIndex.needsHalo(HALO.nearBlackLuma)).toBe(true);
    expect(renderIndex.needsHalo(HALO.nearBlackLuma + 1)).toBe(false);
  });
});

describe('his windows', () => {
  const windows = narratorWindowFrames([window(0, 2000, 'cut', 'slide'), window(3000, 4000, 'slide', 'cut'), window(4000, 4500, 'cut', 'cut')], 30);

  it('are on the frame clock as the scenes are (msToFrame), the end frame not included', () => {
    expect(windows.map((w) => [w.from, w.to])).toEqual([
      [0, 60],
      [90, 120],
      [120, 135],
    ]);
  });

  it('show him only inside a window', () => {
    const at = (f: number) => narratorWindowAt(windows, f)?.window.fromMs ?? null;
    expect([0, 59, 60, 89, 90, 119, 120, 134, 135, 10_000].map(at)).toEqual([0, 0, null, null, 3000, 3000, 4000, 4000, null, null]);
  });
});

describe('a slide edge', () => {
  const n = NARRATOR_LIMITS.slideFrames;
  const box = narratorBox(0.42, 1920, 1080);
  const [w] = narratorWindowFrames([window(1000, 5000)], 30);
  const steps = (frames: number[]) => frames.map((f) => narratorSlideIn(w!, f));

  it(`brings him in over the window's first ${n} frames, in place from the next`, () => {
    const entry = steps(Array.from({ length: n + 2 }, (_, k) => w!.from + k));
    for (let k = 1; k < n; k++) expect(entry[k]!).toBeGreaterThan(entry[k - 1]!);
    expect(entry.slice(0, n).every((s) => s > 0 && s < 1)).toBe(true);
    expect(entry.slice(n)).toEqual([1, 1]);
    expect(narratorShown([w!], box, w!.from - 1)).toBeNull();
  });

  it(`takes him out over its last ${n} frames, gone from the frame after`, () => {
    const exit = steps(Array.from({ length: n + 2 }, (_, k) => w!.to - 1 - k));
    for (let k = 1; k < n; k++) expect(exit[k]!).toBeGreaterThan(exit[k - 1]!);
    expect(exit.slice(n)).toEqual([1, 1]);
    expect(narratorShown([w!], box, w!.to)).toBeNull();
    // The two moves mirror each other.
    expect(exit.slice(0, n)).toEqual(steps(Array.from({ length: n }, (_, k) => w!.from + k)));
  });

  it("moves him from off the frame's left edge, never to the right of his place", () => {
    const first = narratorShown([w!], box, w!.from)!;
    expect(first.dx).toBeLessThan(0);
    const f = figurePx(box, first.dx);
    // On the first frame most of him is still off the frame.
    expect(f.x1 / (f.x1 - f.x0)).toBeLessThan(0.5);
    // Entirely off at the move's start (dx = −offstage): his figure and his halo.
    expect(figurePx(box, -narratorOffstage(box)).x1 + 2 * HALO.widthUnits * box.unit).toBeCloseTo(0, 9);
    for (let f = w!.from; f < w!.to; f++) {
      const s = narratorShown([w!], box, f)!;
      expect(s.dx).toBeLessThanOrEqual(0);
      expect(s.dx).toBeGreaterThan(-narratorOffstage(box));
    }
    expect(narratorShown([w!], box, w!.from + n)!.dx).toBe(0);
  });

  it('does not move him on a cut edge, and a short window never brings him all the way in', () => {
    const [cut] = narratorWindowFrames([window(1000, 2000, 'cut', 'cut')], 30);
    expect(narratorSlideIn(cut!, cut!.from)).toBe(1);
    expect(narratorSlideIn(cut!, cut!.to - 1)).toBe(1);
    const [short] = narratorWindowFrames([window(1000, 1400)], 30);
    const shortSteps = Array.from({ length: short!.to - short!.from }, (_, k) => narratorSlideIn(short!, short!.from + k));
    expect(shortSteps).toHaveLength(12);
    expect(Math.max(...shortSteps)).toBeLessThan(1);
  });

  it("carries the window's halo", () => {
    const ws = narratorWindowFrames(narrator().windows, 30);
    expect(narratorShown(ws, box, 30)!.halo).toBe(false);
    expect(narratorShown(ws, box, 120)!.halo).toBe(true);
  });

  it('fades a narrator past the frame\'s edges in and out in place, by the same steps: his face never crosses the edge (SW-031)', () => {
    const big = narratorBox({ height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } }, 1920, 1080);
    for (let f = w!.from; f < w!.to; f++) {
      const s = narratorShown([w!], big, f, true)!;
      const k = narratorSlideIn(w!, f);
      expect(s.dx).toBe(0);
      expect(s.box).toBe(big);
      if (k < 1) expect(s.opacity).toBe(k);
      else expect(s).not.toHaveProperty('opacity');
    }
    expect(narratorShown([w!], big, w!.from - 1, true)).toBeNull();
    expect(narratorShown([w!], big, w!.to, true)).toBeNull();
    // Without the fade (no bleed) a slide edge is the move it always was, and carries no opacity.
    for (let f = w!.from; f < w!.to; f++) expect(narratorShown([w!], box, f)).not.toHaveProperty('opacity');
  });
});

describe('his face, pose and mouth', () => {
  /** Speech in bursts over the first 40 frames, the levels stop at frame 40 (a video of 60). */
  const levels = Array.from({ length: 40 }, (_, f) => (f < 4 ? MOUTH_LEVEL.rest : [MOUTH_LEVEL.closed, MOUTH_LEVEL.half, MOUTH_LEVEL.open, MOUTH_LEVEL.half][f % 4]!));
  const n = narrator({
    track: [
      { fromMs: 0, expression: 'default', pose: 'front' },
      { fromMs: 1000, expression: 'excited', pose: 'presenting' },
    ],
    mouth: { levels: encodeMouthLevels(levels) },
  });
  const tl = narratorTimeline(n, narratorWindowFrames(n.windows, 30), 60, 30);

  it("follow the spec's levels frame by frame on the video's clock, rest past them", () => {
    for (let f = 0; f < 60; f++) {
      const level = levels[f] ?? MOUTH_LEVEL.rest;
      const face = presenterFrame(tl, f).face;
      expect(face.mouth, `frame ${f}`).toBe(level === MOUTH_LEVEL.rest ? null : MOUTH_STATES[level]);
    }
  });

  it('follow the track from the video’s start, and move from its frame 0 (breath, sway, nods)', () => {
    expect(presenterFrame(tl, 0).pose).toBe('front');
    expect(presenterFrame(tl, 29).face.expression).toBe('default');
    expect(presenterFrame(tl, 45).face.expression).toBe('excited');
    expect(presenterFrame(tl, 45).pose).toBe('presenting');
    expect(tl.motion).toHaveLength(60);
    expect(tl.motion[0]).toMatchObject({ head: 0, breath: 1 });
    expect(tl.motion[15]!.breath).toBeGreaterThan(1);
  });
});

describe('coming on', () => {
  const n = narrator({
    windows: [window(0, 2000, 'cut', 'slide'), window(4000, 8000)],
    track: [
      { fromMs: 0, expression: 'default', pose: 'front' },
      { fromMs: 4000, expression: 'shocked', pose: 'shocked' },
      { fromMs: 5000, expression: 'thinking', pose: 'front' },
    ],
  });
  const windows = narratorWindowFrames(n.windows, 30);
  const tl = narratorTimeline(n, windows, 300, 30);

  it("he is in his window's pose and face from its first frame, never in the middle of a change nobody saw the start of", () => {
    // The reaction on the window's first frame (120) changed while he was away, so its change is over when he comes on.
    expect(tl.beats.map((b) => b.from)).toEqual([0, 115, 150]);
    expect(changeSpan({ at: 115, kind: 'pose' }).to).toBe(119);
    for (let f = 120; f < 147; f++) expect(presenterFrame(tl, f), `frame ${f}`).toMatchObject({ pose: 'shocked', face: { expression: 'shocked' }, eyes: 0, squash: NO_SQUASH });
    // The presenter's own timeline would squash him, eyes shut, on his first frame, while he comes in.
    const raw = presenterTimeline(n.track, decodeMouthLevels(n.mouth.levels), 300, 30);
    expect(presenterFrame(raw, 120)).toMatchObject({ pose: 'shocked', eyes: 1 });
    expect(presenterFrame(raw, 120).squash.y).toBeCloseTo(0.96, 9);
    // A change inside the window plays as the presenter's do: eyes shut, squash, the swap on the low point, the overshoot.
    expect(presenterFrame(tl, 149)).toMatchObject({ pose: 'shocked', face: { expression: 'shocked' }, eyes: 1 });
    expect(presenterFrame(tl, 150)).toMatchObject({ pose: 'front', face: { expression: 'thinking' }, eyes: 1 });
    expect(presenterFrame(tl, 152).squash.y).toBeGreaterThan(1);
    expect(presenterFrame(tl, 155)).toMatchObject({ pose: 'front', eyes: 0, squash: NO_SQUASH });
    expect(CHANGE_FRAMES).toBe(8);
  });

  it('never moves a change into the window before, onto the beat before, or from further off', () => {
    const beat = (from: number, pose: 'front' | 'shocked' | 'presenting') => ({ from, face: 'default' as const, pose });
    const touching = narratorWindowFrames([window(0, 2000, 'cut', 'cut'), window(2000, 4000, 'cut', 'cut')], 30);
    expect(settleAtEntries([beat(0, 'front'), beat(60, 'shocked')], touching).map((b) => b.from)).toEqual([0, 60]);
    expect(settleAtEntries([beat(0, 'front'), beat(118, 'presenting'), beat(121, 'shocked')], windows).map((b) => b.from)).toEqual([0, 115, 116]);
    expect(settleAtEntries([beat(0, 'front'), beat(100, 'presenting'), beat(128, 'shocked')], windows).map((b) => b.from)).toEqual([0, 100, 128]);
  });
});

describe('without a narrator', () => {
  it('nothing is drawn', () => {
    expect(NarratorOverlay({ narrator: undefined })).toBeNull();
    expect(NarratorOverlay({ narrator: narrator({ windows: [] }) })).toBeNull();
    expect(NarratorOverlay({ narrator: narrator() })).not.toBeNull();
  });

  it('nothing is drawn while he is away', () => {
    const ws = narratorWindowFrames(narrator().windows, 30);
    const box = narratorBox(0.42, 1920, 1080);
    expect([60, 75, 89].map((f) => narratorShown(ws, box, f))).toEqual([null, null, null]);
  });
});

describe('the narrator through a dip (DIP-1)', () => {
  it("reads a spec colour's channels, and anything else as black", () => {
    expect(colourChannels('#0B0B0E')).toEqual([11 / 255, 11 / 255, 14 / 255]);
    expect(colourChannels('#ffffff80')).toEqual([1, 1, 1]);
    expect(colourChannels('red')).toEqual([0, 0, 0]);
  });

  it("takes each of his channels to the background's by the share the scenes leave uncovered", () => {
    const [r, g, b] = dipTransfer(0.25, '#336699');
    expect(r!.slope).toBe(0.25);
    expect(r!.intercept).toBeCloseTo(0.75 * (0x33 / 255), 12);
    expect(g!.intercept).toBeCloseTo(0.75 * (0x66 / 255), 12);
    expect(b!.intercept).toBeCloseTo(0.75 * (0x99 / 255), 12);
    // His pixel x becomes what the scenes' pixel would: cover·x + (1 − cover)·background.
    const x = 0.8;
    expect(r!.slope * x + r!.intercept).toBeCloseTo(0.25 * x + 0.75 * (0x33 / 255), 12);
    expect(dipTransfer(1, '#336699').map((t) => t.intercept)).toEqual([0, 0, 0]);
  });

  it('draws him as before at a full picture, through the filter on a dip, and not at its bottom', () => {
    expect(dipStyle(1, 'n1-dip')).toEqual({});
    expect(dipStyle(0.5, 'n1-dip')).toEqual({ filter: 'url(#n1-dip)' });
    expect(dipStyle(0, 'n1-dip')).toEqual({ opacity: 0 });
  });
});
