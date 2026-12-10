// narrator.ts first: it loads on its own (it imports render-parts.ts, never render-spec.ts).
import {
  ChannelNarratorModes,
  NARRATOR_ACTIONS,
  NARRATOR_AWAY_REASONS,
  NARRATOR_ENTRANCES,
  NARRATOR_EXITS,
  NARRATOR_MODE_ROOMS,
  NARRATOR_REACTION_KINDS,
  NARRATOR_FRAMING,
  NARRATOR_LAYOUT,
  NARRATOR_LIMITS,
  NARRATOR_MOMENT_KINDS,
  NARRATOR_MOUTH,
  NARRATOR_OPTIONAL_AWAY,
  NARRATOR_PLACES,
  NARRATOR_REACTIONS,
  NARRATOR_REQUIRED_AWAY,
  NARRATOR_REST_FACE,
  NARRATOR_TIMING,
  narratorCoverage,
  narratorCutMs,
  narratorModeIssues,
  narratorMomentEdges,
  narratorMouthOffFrames,
  narratorTally,
  narratorTimeIssues,
  narratorWindowIssues,
  narratorBleeds,
  narratorZone,
  RenderNarrator,
} from './narrator.ts';
import { describe, expect, it } from 'vitest';
import { AnimationPresenterReport, AnimationRenderReport } from './animation.ts';
import { encodeMouthLevels, MOUTH_LEVEL, PRESENTER_EXPRESSIONS, PRESENTER_POSES, presenterMascotFilesIn, RENDER_LIMITS } from './render-spec.ts';

const issues = (input: unknown) => {
  const r = RenderNarrator.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

const win = (fromMs: number, toMs: number, extra: Record<string, unknown> = {}) => ({ fromMs, toMs, halo: false, enter: 'slide', exit: 'slide', ...extra });

const narrator = (over: Record<string, unknown> = {}) => ({
  files: presenterMascotFilesIn('mascot'),
  height: 0.42,
  windows: [win(0, 4000, { enter: 'cut' }), win(6000, 12_000, { halo: true, exit: 'cut' })],
  track: [
    { fromMs: 0, expression: 'default', pose: 'presenting' },
    { fromMs: 2000, expression: 'default', pose: 'front' },
    { fromMs: 6000, expression: 'shocked', pose: 'shocked' },
  ],
  mouth: { levels: encodeMouthLevels([3, 3, 0, 1, 2, 1, 0, 3]) },
  ...over,
});

describe('the corner (narratorZone)', () => {
  it("at 0.42 of a 16:9 frame: the figure x 0.020–0.157, y 0.545–0.965; reserved, with his art's reach (SCENE-2), x 0–0.212, y 0.491–1", () => {
    const { figure, reserved } = narratorZone(0.42);
    expect(figure.x0).toBeCloseTo(0.02, 9);
    expect(figure.x1).toBeCloseTo(0.02 + (0.42 * 740) / 1280 / (16 / 9), 9);
    expect(figure.x1).toBeCloseTo(0.157, 3);
    expect(figure.y0).toBeCloseTo(0.545, 9);
    expect(figure.y1).toBeCloseTo(0.965, 9);
    expect(reserved.x0).toBe(0);
    // The figure, his art's reach past it (a held-out hand, the question mark on a nod, the halo) and the margin; before SCENE-2 the box and the margin (0.177, 0.525).
    expect(reserved.x1).toBeCloseTo(figure.x1 + NARRATOR_FRAMING.reach.right * (figure.x1 - figure.x0) + NARRATOR_LAYOUT.margin, 12);
    expect(reserved.x1).toBeCloseTo(0.212, 3);
    expect(reserved.y0).toBeCloseTo(figure.y0 - NARRATOR_FRAMING.reach.top * 0.42 - NARRATOR_LAYOUT.margin, 12);
    expect(reserved.y0).toBeCloseTo(0.491, 3);
    expect(reserved.y1).toBe(1);
    // The figure's width is h × 740/1280 × 9/16 of the frame: 0.137.
    expect(figure.x1 - figure.x0).toBeCloseTo(0.137, 3);
    // In pixels the box has the rig's FIGURE_BOX shape (740 × 1280), at any frame size of the aspect.
    expect(((figure.x1 - figure.x0) * 1920) / ((figure.y1 - figure.y0) * 1080)).toBeCloseTo(740 / 1280, 9);
    // A story figure of 0.58 (the rules' half width: height × 0.55 / (16/9) / 2) stands clear with its centre at x ≥ 0.30 (0.27 before SCENE-2).
    expect(reserved.x1 + (0.58 * 0.55) / (16 / 9) / 2).toBeCloseTo(0.302, 3);
  });

  it('scales with the height, keeps the left edge and the soles, and follows the aspect', () => {
    for (const h of [NARRATOR_LIMITS.height.min, 0.35, 0.5]) {
      const z = narratorZone(h);
      expect(z.figure.y1 - z.figure.y0).toBeCloseTo(h, 9);
      expect(z.figure.x0).toBe(NARRATOR_LAYOUT.left);
      expect(z.figure.y1).toBe(NARRATOR_LAYOUT.soles);
      expect(z.reserved.x1 - z.figure.x1).toBeCloseTo(NARRATOR_FRAMING.reach.right * (z.figure.x1 - z.figure.x0) + NARRATOR_LAYOUT.margin, 9);
      expect(z.figure.y0 - z.reserved.y0).toBeCloseTo(NARRATOR_FRAMING.reach.top * h + NARRATOR_LAYOUT.margin, 9);
    }
    // Portrait: the same figure is 16/9 ÷ 9/16 wider as a share of the (narrow) frame.
    expect(narratorZone(0.42, 9 / 16).figure.x1 - NARRATOR_LAYOUT.left).toBeCloseTo((0.42 * 740) / 1280 / (9 / 16), 9);
    for (const [h, a] of [[0, 16 / 9], [-0.4, 16 / 9], [1, 16 / 9], [Number.NaN, 16 / 9], [0.42, 0], [0.42, Number.POSITIVE_INFINITY]] as const) {
      expect(() => narratorZone(h, a), `${h} ${a}`).toThrow(RangeError);
    }
  });
});

describe('bigger and a bit off the screen (SW-031: the scale and the bleed)', () => {
  const SAY_WHAT = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };

  it("Say What?'s: the figure 1.4 × 0.42 of the frame, a tenth of its width past the left edge, 0.18 of its height below; the corner, with his art's reach, x 0–0.242, y 0.450–1", () => {
    const { figure, reserved } = narratorZone(SAY_WHAT);
    const tall = 0.42 * 1.4;
    const wide = (tall * 740) / 1280 / (16 / 9);
    expect(figure.y1 - figure.y0).toBeCloseTo(tall, 12);
    expect(figure.x1 - figure.x0).toBeCloseTo(wide, 12);
    expect(figure.x0).toBeCloseTo(-0.1 * wide, 12);
    expect(figure.y1).toBeCloseTo(1 + 0.18 * tall, 12);
    expect(figure.x0).toBeCloseTo(-0.019, 3);
    expect(figure.x1).toBeCloseTo(0.172, 3);
    expect(figure.y0).toBeCloseTo(0.518, 3);
    // The corner holds his art's whole reach (a held-out hand, the reading pose's question mark on a nod, the halo) and the margin.
    const { reach } = NARRATOR_FRAMING;
    expect(reserved.x0).toBe(0);
    expect(reserved.y1).toBe(1);
    expect(reserved.x1).toBeCloseTo(figure.x1 + reach.right * wide + NARRATOR_LAYOUT.margin, 12);
    expect(reserved.y0).toBeCloseTo(figure.y0 - reach.top * tall - NARRATOR_LAYOUT.margin, 12);
    expect(reserved.x1).toBeCloseTo(0.242, 3);
    expect(reserved.y0).toBeCloseTo(0.45, 3);
    // His head (the casing, 500 master units of the figure's 1280) is about 248 px at 1080p, from about 177.
    expect((500 / 1280) * tall * 1080).toBeGreaterThan(240);
    expect((500 / 1280) * tall * 1080).toBeLessThan(250);
    expect((500 / 1280) * 0.42 * 1080).toBeCloseTo(177, 0);
    // The corner grows: a 0.58 story figure stands clear with its centre at x ≥ 0.33 (from 0.27).
    expect(Math.round((reserved.x1 + (0.58 * 0.55) / (16 / 9) / 2) * 100) / 100).toBe(0.33);
    expect(narratorBleeds(SAY_WHAT)).toBe(true);
  });

  it('without a scale or a bleed the corner is the one he always had, to the bit; a scale alone keeps his place', () => {
    for (const a of [16 / 9, 9 / 16, 1]) {
      for (const h of [0.3, 0.42, 0.5]) {
        expect(narratorZone({ height: h }, a)).toEqual(narratorZone(h, a));
        expect(narratorZone({ height: h, scale: undefined, bleed: undefined }, a)).toEqual(narratorZone(h, a));
      }
    }
    expect(narratorBleeds(0.42)).toBe(false);
    expect(narratorBleeds({ height: 0.42, scale: 1.4 })).toBe(false);
    expect(narratorBleeds(undefined)).toBe(false);
    const big = narratorZone({ height: 0.42, scale: 1.2 });
    expect(big.figure.x0).toBe(NARRATOR_LAYOUT.left);
    expect(big.figure.y1).toBe(NARRATOR_LAYOUT.soles);
    expect(big.figure.y1 - big.figure.y0).toBeCloseTo(0.504, 12);
  });

  it('in a narrow frame the scale gives way: the corner is never wider than a quarter of the frame or the corner without the settings', () => {
    for (const a of [16 / 9, 4 / 3, 1, 9 / 16]) {
      const z = narratorZone(SAY_WHAT, a);
      // The corner without the settings as it was before it held his art's reach (FIGURE_BOX and the margin): the framed corner is measured against it, so it is unchanged by SCENE-2.
      const box = NARRATOR_LAYOUT.left + (0.42 * NARRATOR_LAYOUT.figureAspect) / a + NARRATOR_LAYOUT.margin;
      const widest = Math.max(NARRATOR_FRAMING.maxCornerWidth, box);
      expect(z.reserved.x1, `${a}`).toBeLessThanOrEqual(widest + 1e-12);
      expect(z.figure.x0).toBeCloseTo(-0.1 * (z.figure.x1 - z.figure.x0), 12);
      expect((z.figure.x1 - z.figure.x0) * a / (z.figure.y1 - z.figure.y0)).toBeCloseTo(740 / 1280, 9);
    }
    // 16:9 keeps the full scale; 4:3 gives way to a quarter of the frame (about 1.09 times his height); portrait to the
    // width he always had there, his reach included (about 0.9 times his height).
    expect(narratorZone(SAY_WHAT, 16 / 9).figure.y1 - narratorZone(SAY_WHAT, 16 / 9).figure.y0).toBeCloseTo(0.588, 12);
    expect(narratorZone(SAY_WHAT, 4 / 3).reserved.x1).toBeCloseTo(0.25, 12);
    expect(narratorZone(SAY_WHAT, 4 / 3).figure.y1 - narratorZone(SAY_WHAT, 4 / 3).figure.y0).toBeCloseTo(0.456, 3);
    expect(narratorZone(SAY_WHAT, 9 / 16).figure.y1 - narratorZone(SAY_WHAT, 9 / 16).figure.y0).toBeCloseTo(0.378, 3);
    const portraitBox = NARRATOR_LAYOUT.left + (0.42 * NARRATOR_LAYOUT.figureAspect) / (9 / 16) + NARRATOR_LAYOUT.margin;
    expect(narratorZone(SAY_WHAT, 9 / 16).reserved.x1).toBeCloseTo(portraitBox, 12);
    expect(narratorZone({ height: 0.42, scale: 1.6 }, 9 / 16).reserved.x1).toBeCloseTo(portraitBox, 12);
  });

  it('the spec and its bounds: scale 1–1.6, at most 0.12 of his width past the left edge and 0.3 of his height below', () => {
    expect(NARRATOR_FRAMING).toEqual({ scale: { min: 1, max: 1.6 }, bleedLeft: { min: 0, max: 0.12 }, bleedBelow: { min: 0, max: 0.3 }, maxCornerWidth: 0.25, reach: { right: 0.262, top: 0.081 } });
    expect(issues(narrator({ scale: 1.4, bleed: { left: 0.1, below: 0.18 } }))).toEqual([]);
    expect(RenderNarrator.parse(narrator({ scale: 1.4, bleed: { left: 0.1, below: 0.18 } }))).toMatchObject({ scale: 1.4, bleed: { left: 0.1, below: 0.18 } });
    expect(RenderNarrator.parse(narrator())).not.toHaveProperty('scale');
    expect(issues(narrator({ scale: 0.9 })).length).toBe(1);
    expect(issues(narrator({ scale: 1.7 })).length).toBe(1);
    expect(issues(narrator({ bleed: { left: 0.13, below: 0.1 } })).length).toBe(1);
    expect(issues(narrator({ bleed: { left: 0.1, below: 0.31 } })).length).toBe(1);
    expect(issues(narrator({ bleed: { left: 0.1 } })).length).toBe(1);
    expect(issues(narrator({ bleed: { left: 0.1, below: 0.1, right: 0 } })).length).toBe(1);
    // Every allowed setting has a corner, the figure no taller than the frame.
    for (const h of [0.3, 0.5]) for (const scale of [1, 1.6]) for (const below of [0, 0.3]) for (const a of [16 / 9, 9 / 16]) expect(narratorZone({ height: h, scale, bleed: { left: 0.12, below } }, a).figure.y0).toBeGreaterThanOrEqual(0);
  });
});

describe('limits and rules', () => {
  it('bound the spec: 2 h of mouth frames, 500 windows, 2000 beats, an 8-frame slide, a 0.3–0.5 figure', () => {
    expect(NARRATOR_LIMITS).toEqual({ maxFrames: 216_000, maxBeats: 2000, maxWindows: 500, slideFrames: 8, height: { min: 0.3, max: 0.5 } });
    expect(NARRATOR_LIMITS.maxFrames).toBe(2 * 60 * 60 * RENDER_LIMITS.fps);
    // Kept out of the presenter template's limits, which the frame-look digest reads.
    expect(RENDER_LIMITS.presenter).toEqual({ maxBeats: 200, maxMouthFrames: 18_000, minLowerThirdMs: 1000, darken: { min: 0, max: 0.6 }, blurPx: { min: 0, max: 12 }, scale: { min: 0.5, max: 1 } });
    expect(NARRATOR_LAYOUT).toEqual({ figureAspect: 740 / 1280, left: 0.02, soles: 0.965, margin: 0.02, faceShare: 0.22 });
    expect(NARRATOR_TIMING).toEqual({ minWindowMs: 3000, minAwayMs: 2000, coverageSlack: 0.05, reactionGapMs: 6000, poseChangesPerShot: 1, crossingMs: 600 });
  });

  it('name the step-asides: required ones first, then the optional ones in rank order', () => {
    expect(NARRATOR_REQUIRED_AWAY).toEqual(['template', 'zone', 'look']);
    expect(NARRATOR_OPTIONAL_AWAY).toEqual(['climax', 'wide', 'insert']);
    expect(NARRATOR_AWAY_REASONS).toEqual([...NARRATOR_REQUIRED_AWAY, ...NARRATOR_OPTIONAL_AWAY]);
  });

  it('react by the table, in its order, with approved faces and poses only and never the mouthless neutral face', () => {
    expect(Object.keys(NARRATOR_REACTIONS)).toEqual(['climaxReturn', 'turn', 'uncertain', 'legend', 'investigation', 'excited', 'tense', 'somber', 'handover', 'rest']);
    expect(NARRATOR_REACTIONS.climaxReturn).toEqual({ expression: 'shocked', pose: 'shocked', holdMs: 2500 });
    expect(NARRATOR_REACTIONS.uncertain).toEqual({ expression: 'skeptical', pose: 'reading_question', holdMs: 3000 });
    expect(NARRATOR_REACTIONS.legend).toEqual({ expression: 'skeptical', pose: 'shrug_laugh', holdMs: 2000 });
    expect(NARRATOR_REACTIONS.somber).toEqual({ expression: 'thinking', pose: 'front', holdMs: 'shot' });
    expect(NARRATOR_REACTIONS.handover).toEqual({ expression: 'rest', pose: 'presenting', holdMs: 2000 });
    for (const r of Object.values(NARRATOR_REACTIONS)) {
      expect(r.expression).not.toBe('neutral');
      expect(r.expression === 'rest' || (PRESENTER_EXPRESSIONS as readonly string[]).includes(r.expression)).toBe(true);
      expect(PRESENTER_POSES).toContain(r.pose);
    }
    expect(NARRATOR_REST_FACE).toEqual({ usual: 'default', somber: 'thinking', somberShare: 0.5 });
  });
});

describe('coverage (narratorTally, narratorCoverage)', () => {
  it('no windows: away for the whole video', () => {
    expect(narratorTally([], 10_000)).toEqual({ coverage: 0, onMs: 0, awayMs: 10_000, longestAwayMs: 10_000, away: [{ fromMs: 0, toMs: 10_000 }] });
    expect(narratorCoverage([], 10_000)).toBe(0);
  });

  it('counts the windows, and the runs away before, between and after them', () => {
    const t = narratorTally([win(1000, 4000), win(6000, 9500)], 10_000);
    expect(t).toEqual({ coverage: 0.65, onMs: 6500, awayMs: 3500, longestAwayMs: 2000, away: [{ fromMs: 0, toMs: 1000 }, { fromMs: 4000, toMs: 6000 }, { fromMs: 9500, toMs: 10_000 }] });
    expect(narratorCoverage([win(1000, 4000), win(6000, 9500)], 10_000)).toBe(0.65);
    // The whole video; two windows that touch leave no run away between them.
    expect(narratorTally([win(0, 10_000)], 10_000)).toMatchObject({ coverage: 1, awayMs: 0, longestAwayMs: 0, away: [] });
    expect(narratorTally([win(0, 4000), win(4000, 10_000)], 10_000)).toMatchObject({ coverage: 1, away: [] });
  });

  it('counts windows past the end only up to it', () => {
    expect(narratorTally([win(2000, 12_000)], 10_000)).toEqual({ coverage: 0.8, onMs: 8000, awayMs: 2000, longestAwayMs: 2000, away: [{ fromMs: 0, toMs: 2000 }] });
    expect(narratorTally([win(0, 5000), win(11_000, 12_000)], 10_000)).toMatchObject({ onMs: 5000, away: [{ fromMs: 5000, toMs: 10_000 }] });
  });

  it('rejects overlapping, out-of-order and empty windows, and a video of no length', () => {
    expect(() => narratorCoverage([win(0, 5000), win(4000, 8000)], 10_000)).toThrow(/1\.fromMs: Narrator windows overlap or are out of order/);
    expect(() => narratorCoverage([win(6000, 8000), win(0, 2000)], 10_000)).toThrow(/overlap or are out of order/);
    expect(() => narratorCoverage([win(3000, 3000)], 10_000)).toThrow(/0\.toMs: A narrator window ends before it starts/);
    expect(() => narratorCoverage([win(0, 1000)], 0)).toThrow(RangeError);
    expect(() => narratorCoverage([], Number.NaN)).toThrow(RangeError);
    expect(narratorWindowIssues([win(0, 5000), win(4000, 3000)])).toEqual([
      { path: [1, 'toMs'], message: 'A narrator window ends before it starts' },
      { path: [1, 'fromMs'], message: 'Narrator windows overlap or are out of order' },
    ]);
  });

  it('switches at the cut point: the middle of a cross-fade, or the edge two scenes share', () => {
    expect(narratorCutMs({ endMs: 5200 }, { startMs: 4800 })).toBe(5000);
    expect(narratorCutMs({ endMs: 5000 }, { startMs: 5000 })).toBe(5000);
    expect(narratorCutMs({ endMs: 5001 }, { startMs: 4800 })).toBe(4901);
  });
});

describe('the spec narrator (RenderNarrator)', () => {
  it('accepts the vector set, the windows, a track from the video start and the mouth levels; none of its windows is required', () => {
    expect(issues(narrator())).toEqual([]);
    const parsed = RenderNarrator.parse(narrator());
    expect(parsed.windows[1]).toEqual({ fromMs: 6000, toMs: 12_000, halo: true, enter: 'slide', exit: 'cut' });
    expect(JSON.stringify(RenderNarrator.parse(JSON.parse(JSON.stringify(parsed))))).toBe(JSON.stringify(parsed));
    expect(issues(narrator({ windows: [] }))).toEqual([]);
  });

  it('checks the windows, the track, the mouth levels, the height and the files', () => {
    expect(issues(narrator({ windows: [win(0, 5000), win(4000, 8000)] }))).toEqual(['windows.1.fromMs: Narrator windows overlap or are out of order']);
    expect(issues(narrator({ windows: [win(2000, 1000)] }))).toEqual(['windows.0.toMs: A narrator window ends before it starts']);
    expect(issues(narrator({ windows: [win(0, 1000, { enter: 'fade' })] })).length).toBe(1);
    expect(issues(narrator({ windows: [win(0, 1000.5)] })).length).toBe(1);
    expect(issues(narrator({ track: [{ fromMs: 3000, expression: 'default', pose: 'front' }, { fromMs: 1000, expression: 'excited', pose: 'presenting' }] }))).toEqual(['track: Beats are out of time order']);
    expect(issues(narrator({ track: [] })).length).toBe(1);
    expect(issues(narrator({ track: [{ fromMs: 0, expression: 'grumpy', pose: 'front' }] })).length).toBe(1);
    expect(issues(narrator({ mouth: { levels: 'not base64!' } }))).toEqual(['mouth.levels: mouth levels are not standard padded base64']);
    expect(issues(narrator({ mouth: { levels: encodeMouthLevels([0, 1, 4]) } }))).toEqual(['mouth.levels: Frame 2 has mouth level 4 (0 closed, 1 half, 2 open, 3 rest)']);
    for (const height of [0.29, 0.51]) expect(issues(narrator({ height })).length, String(height)).toBe(1);
    const { thinking: _, ...heads } = presenterMascotFilesIn('mascot').heads;
    expect(issues(narrator({ files: { ...presenterMascotFilesIn('mascot'), heads } })).length).toBeGreaterThan(0);
    expect(issues(narrator({ files: { ...presenterMascotFilesIn('mascot'), master: '/etc/mascot.svg' } })).length).toBe(1);
  });

  it('holds at most 2 h of mouth frames, 500 windows and 2000 beats', () => {
    const frames = (n: number) => encodeMouthLevels(new Uint8Array(n).fill(3));
    expect(issues(narrator({ mouth: { levels: frames(NARRATOR_LIMITS.maxFrames) } }))).toEqual([]);
    expect(issues(narrator({ mouth: { levels: frames(NARRATOR_LIMITS.maxFrames + 3) } })).length).toBe(1);
    const windows = (n: number) => Array.from({ length: n }, (_, i) => win(i * 10_000, i * 10_000 + 5000));
    expect(issues(narrator({ windows: windows(NARRATOR_LIMITS.maxWindows) }))).toEqual([]);
    expect(issues(narrator({ windows: windows(NARRATOR_LIMITS.maxWindows + 1) })).length).toBe(1);
    const track = (n: number) => Array.from({ length: n }, (_, i) => ({ fromMs: i * 1000, expression: 'default', pose: 'front' }));
    expect(issues(narrator({ track: track(NARRATOR_LIMITS.maxBeats) }))).toEqual([]);
    expect(issues(narrator({ track: track(NARRATOR_LIMITS.maxBeats + 1) })).length).toBe(1);
  });

  it("leaves the video's length to the spec: narratorTimeIssues names each window that ends after it", () => {
    expect(narratorTimeIssues(RenderNarrator.parse(narrator()), 12_000)).toEqual([]);
    expect(narratorTimeIssues(RenderNarrator.parse(narrator()), 10_000)).toEqual([{ path: ['windows', 1, 'toMs'], message: "12000 ms is after the video's end (10000 ms)" }]);
  });

  it('takes his corner shot by shot, inside NARRATOR_PLACES and in time order, each place starting inside the video (KI-743)', () => {
    const places = [{ fromMs: 0, x: 0, y: 0.02 }, { fromMs: 3000, x: NARRATOR_PLACES.x.max, y: NARRATOR_PLACES.y.min }, { fromMs: 9000, x: 0, y: NARRATOR_PLACES.y.max }];
    expect(issues(narrator({ places }))).toEqual([]);
    expect(RenderNarrator.parse(narrator({ places })).places).toEqual(places);
    expect(RenderNarrator.parse(narrator()).places).toBeUndefined();
    expect(issues(narrator({ places: [{ fromMs: 3000, x: 0, y: 0 }, { fromMs: 3000, x: 0, y: 0.01 }] }))).toEqual(['places: Places are out of time order']);
    // never left (his face is at the frame's edge), and no further right, up or down than the bounds
    for (const [x, y] of [[-0.001, 0], [NARRATOR_PLACES.x.max + 0.001, 0], [0, NARRATOR_PLACES.y.min - 0.001], [0, NARRATOR_PLACES.y.max + 0.001]]) {
      expect(issues(narrator({ places: [{ fromMs: 0, x, y }] })).length, `${x},${y}`).toBe(1);
    }
    expect(issues(narrator({ places: Array.from({ length: NARRATOR_PLACES.max + 1 }, (_, i) => ({ fromMs: i, x: 0, y: 0 })) })).length).toBe(1);
    expect(narratorTimeIssues(RenderNarrator.parse(narrator({ places: [{ fromMs: 0, x: 0, y: 0 }, { fromMs: 12_000, x: 0, y: 0.01 }] })), 12_000)).toEqual([
      { path: ['places', 1, 'fromMs'], message: "12000 ms is not before the video's end (12000 ms)" },
    ]);
  });
});

describe("the render report's narrator fields", () => {
  // A render report as stored before the narrator (every required field, nothing optional).
  const stored = {
    width: 1920,
    height: 1080,
    durationMs: 10_000,
    scenes: { total: 0, byTemplate: {}, bySource: {}, list: [] },
    fallbacks: [],
    newCast: [],
    missingCast: [],
    music: { narrationOnly: true, coverage: 0, cues: [], attributions: [], notes: [] },
    levels: null,
    loudness: null,
    stillCheck: { maxStaticHoldMs: 4000, ok: true, scenes: [] },
    probe: null,
    checks: [],
    checksPassed: true,
    render: null,
    costs: { estimateUsd: null, ceilingUsd: 1, spentUsd: 0, aiUsd: 0, imagesUsd: 0 },
    stepsMs: {},
  };
  const presenter = {
    coverage: 0.76,
    target: 0.75,
    min: 0.6,
    onMs: 7600,
    awayMs: 2400,
    longestAwayMs: 2400,
    windows: [
      { fromMs: 0, toMs: 4000 },
      { fromMs: 4000, toMs: 5400, reason: 'template' },
      { fromMs: 5400, toMs: 6400, reason: 'wide' },
      { fromMs: 6400, toMs: 10_000 },
    ],
    away: { template: 1400, zone: 0, look: 0, climax: 0, wide: 1000, insert: 0 },
    overlaps: 0,
  };
  const publicFiles = [
    { path: 'cast/character/merchant/front.png', storageKey: 'channels/c1/image/a1.png' },
    { path: 'mascot/heads/head_shocked.svg', storageKey: 'channels/c1/brand/h1.svg' },
  ];

  it('are absent from a report stored before them, which reads back byte-identical', () => {
    const parsed = AnimationRenderReport.parse(stored);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(stored));
    expect(parsed).not.toHaveProperty('presenter');
    expect(parsed).not.toHaveProperty('publicFiles');
  });

  it('round-trip on a narrator render: coverage, runs on and away with their reasons, away time by reason, overlaps, the stored files', () => {
    const parsed = AnimationRenderReport.parse({ ...stored, presenter, publicFiles });
    expect(parsed.presenter).toEqual(presenter);
    expect(parsed.publicFiles).toEqual(publicFiles);
    expect(JSON.stringify(AnimationRenderReport.parse(JSON.parse(JSON.stringify(parsed))))).toBe(JSON.stringify(parsed));
    // The on-screen runs are the narrator's windows; the rest add up to the time away.
    expect(narratorTally(presenter.windows.filter((w) => !w.reason), 10_000)).toMatchObject({ coverage: presenter.coverage, onMs: presenter.onMs, awayMs: presenter.awayMs, longestAwayMs: presenter.longestAwayMs });
    expect(Object.values(presenter.away).reduce((a, b) => a + b, 0)).toBe(presenter.awayMs);
  });

  it('name every reason, only known reasons, shares in 0..1, and public paths inside the directory', () => {
    const { insert: _i, ...noInsert } = presenter.away;
    expect(AnimationPresenterReport.safeParse({ ...presenter, away: noInsert }).success).toBe(false);
    expect(AnimationPresenterReport.safeParse({ ...presenter, windows: [{ fromMs: 0, toMs: 1000, reason: 'boredom' }] }).success).toBe(false);
    expect(AnimationPresenterReport.safeParse({ ...presenter, coverage: 1.2 }).success).toBe(false);
    expect(AnimationPresenterReport.safeParse({ ...presenter, overlaps: -1 }).success).toBe(false);
    for (const path of ['https://cdn.example.com/a.png', '../a.png', '/srv/a.png', '']) {
      expect(AnimationRenderReport.safeParse({ ...stored, publicFiles: [{ path, storageKey: 'k' }] }).success, path).toBe(false);
    }
    expect(AnimationRenderReport.safeParse({ ...stored, publicFiles: [{ path: 'a.png', storageKey: '' }] }).success).toBe(false);
  });

  it('the mouth count is optional: a presenter written before it reads back byte-identical, without it', () => {
    // `presenter` above is a presenter as PRES-1 wrote it, with no mouthOffFrames.
    const before = AnimationRenderReport.parse(JSON.parse(JSON.stringify({ ...stored, presenter, publicFiles })));
    expect(JSON.stringify(before)).toBe(JSON.stringify({ ...stored, presenter, publicFiles }));
    expect(before.presenter).not.toHaveProperty('mouthOffFrames');
    // Measured (a whole count of frames, 0 included) or not measured (null), both round-trip.
    for (const mouthOffFrames of [0, 12, null]) {
      const parsed = AnimationRenderReport.parse({ ...stored, presenter: { ...presenter, mouthOffFrames } });
      expect(parsed.presenter?.mouthOffFrames).toBe(mouthOffFrames);
      expect(JSON.stringify(AnimationRenderReport.parse(JSON.parse(JSON.stringify(parsed))))).toBe(JSON.stringify(parsed));
    }
    for (const mouthOffFrames of [-1, 1.5, '3']) expect(AnimationPresenterReport.safeParse({ ...presenter, mouthOffFrames }).success, String(mouthOffFrames)).toBe(false);
  });
});

describe('his mouth against the narration (narratorMouthOffFrames)', () => {
  const { half: HALF, open: OPEN, closed: CLOSED, rest: REST } = MOUTH_LEVEL;
  /** 3 s at 30 fps: the mouth open throughout. */
  const levels = Array.from({ length: 90 }, () => OPEN);
  const fps = 30;
  const words = [{ startMs: 0, endMs: 1000 }];

  it('has its two thresholds', () => {
    expect(NARRATOR_MOUTH).toEqual({ slackMs: 300, faultMs: 500 });
  });

  it('counts only open or half-open frames he is drawn in, beyond the slack round every word', () => {
    // Frame 39 (1300 ms) is within the slack after the word; frame 40 (1333 ms) is not.
    expect(narratorMouthOffFrames(levels, [{ fromMs: 0, toMs: 3000 }], words, fps)).toBe(50);
    expect(narratorMouthOffFrames(levels, [{ fromMs: 0, toMs: 1334 }], words, fps)).toBe(0);
    expect(narratorMouthOffFrames(levels, [{ fromMs: 0, toMs: 1367 }], words, fps)).toBe(1);
    // Away (no window) he is not drawn: nothing counts.
    expect(narratorMouthOffFrames(levels, [], words, fps)).toBe(0);
    // Closed (between words) and rest (silence) are not a moving mouth.
    expect(narratorMouthOffFrames([...Array<number>(45).fill(HALF), ...Array<number>(20).fill(CLOSED), ...Array<number>(25).fill(REST)], [{ fromMs: 0, toMs: 3000 }], words, fps)).toBe(5);
    // The slack before a word too: a word at 2000 ms is heard from 1700 ms (frame 51).
    expect(narratorMouthOffFrames(levels, [{ fromMs: 1500, toMs: 2000 }], [{ startMs: 2000, endMs: 2500 }], fps)).toBe(6);
    // Levels shorter than the window: frames past their end are rest.
    expect(narratorMouthOffFrames(levels.slice(0, 45), [{ fromMs: 0, toMs: 3000 }], words, fps)).toBe(5);
  });
});

describe('his modes inside a story (SW-042: RenderNarrator.modes)', () => {
  const modes = (moments: Record<string, unknown>[], extra: Record<string, unknown> = {}) => narrator({ modes: { moments, ...extra } });

  it('is optional: a narrator without it parses as before, and one with it keeps it', () => {
    expect(RenderNarrator.parse(narrator()).modes).toBeUndefined();
    const m = { fromMs: 6500, toMs: 8800, kind: 'presenter', height: 0.75, faceX: 0.02, enter: 'spring', exit: 'spring', actions: [{ fromMs: 7000, toMs: 8000, kind: 'point', toward: { x: 0.6, y: 0.4 } }] };
    const parsed = RenderNarrator.parse(modes([m, { fromMs: 9000, toMs: 10_200, kind: 'punch', zoom: 1.25 }, { fromMs: 10_500, toMs: 11_800, kind: 'pop', height: 0.75, exit: 'duck' }], { returns: 'pop' }));
    expect(parsed.modes?.moments[0]).toEqual(m);
    expect(parsed.modes?.returns).toBe('pop');
  });

  it('carries the captions\' band the planner measured him against (a box of the frame), or none', () => {
    const band = { x0: 0.25, x1: 0.75, y0: 0.7135, y1: 0.9253 };
    expect(RenderNarrator.parse(modes([], { band })).modes?.band).toEqual(band);
    expect(RenderNarrator.parse(modes([])).modes?.band).toBeUndefined();
    expect(RenderNarrator.safeParse(modes([], { band: { ...band, y0: 0.95 } })).success).toBe(false);
    expect(RenderNarrator.safeParse(modes([], { band: { ...band, x1: 1.2 } })).success).toBe(false);
  });

  it('checks the moments: in order, inside a window, each kind with its own fields, edges and length', () => {
    expect(issues(modes([{ fromMs: 3000, toMs: 5000, kind: 'presenter', height: 0.75 }]))).toEqual(['modes.moments.0.fromMs: A moment lies outside his windows']);
    expect(issues(modes([{ fromMs: 6500, toMs: 7500, kind: 'presenter', height: 0.75 }]))).toEqual(['modes.moments.0.toMs: A presenter beat lasts at least 1500 ms']);
    expect(issues(modes([{ fromMs: 6000, toMs: 9000, kind: 'pop', height: 0.75 }]))).toEqual(['modes.moments.0.toMs: A reaction lasts 600 to 2500 ms']);
    expect(issues(modes([{ fromMs: 6000, toMs: 7000, kind: 'punch' }]))).toEqual(['modes.moments.0.zoom: A punch needs its zoom']);
    expect(issues(modes([{ fromMs: 6000, toMs: 7000, kind: 'pop', height: 0.7, zoom: 1.2 }]))).toEqual(['modes.moments.0.zoom: Only a punch has a zoom']);
    expect(issues(modes([{ fromMs: 6000, toMs: 7000, kind: 'punch', zoom: 1.2, enter: 'pop-up' }]))).toEqual(['modes.moments.0.enter: A punch cuts in and out']);
    expect(issues(modes([{ fromMs: 6000, toMs: 7000, kind: 'pop', height: 0.7, enter: 'cut' }]))).toEqual(['modes.moments.0.enter: Only a presenter beat or a punch cuts']);
    expect(issues(modes([{ fromMs: 8000, toMs: 9000, kind: 'punch', zoom: 1.2 }, { fromMs: 6000, toMs: 7000, kind: 'punch', zoom: 1.2 }]))).toEqual(['modes.moments.1.fromMs: Moments overlap or are out of order']);
    expect(issues(modes([{ fromMs: 6000, toMs: 7000, kind: 'punch', zoom: 2 }]))).toHaveLength(1);
    expect(NARRATOR_MOMENT_KINDS).toEqual(['corner', 'presenter', 'pop', 'peek', 'punch']);
    expect(narratorModeIssues({ moments: [] }, [])).toEqual([]);
  });

  it("keeps a corner moment's edges at its window's edges, and a spring on screen", () => {
    // The window is 6000–12000 ms.
    expect(issues(modes([{ fromMs: 6000, toMs: 7000, kind: 'corner', enter: 'slide-in' }]))).toEqual([]);
    expect(issues(modes([{ fromMs: 6500, toMs: 7500, kind: 'corner', enter: 'slide-in' }]))).toEqual(["modes.moments.0.enter: A corner moment's entrance is at its window's start"]);
    expect(issues(modes([{ fromMs: 10_000, toMs: 12_000, kind: 'corner', exit: 'slide-out' }]))).toEqual([]);
    expect(issues(modes([{ fromMs: 6500, toMs: 7500, kind: 'corner' }]))).toEqual(['modes.moments.0.actions: A corner moment arrives, leaves or acts']);
    expect(issues(modes([{ fromMs: 6500, toMs: 7500, kind: 'corner', height: 0.7, actions: [{ fromMs: 6500, toMs: 7100, kind: 'hop' }] }]))).toEqual(["modes.moments.0.height: A corner moment keeps his corner's size and place"]);
    expect(issues(modes([{ fromMs: 6000, toMs: 9000, kind: 'presenter', height: 0.8 }]))).toEqual(['modes.moments.0.enter: A spring needs him on screen before it (a window starts here)']);
    expect(issues(modes([{ fromMs: 6000, toMs: 9000, kind: 'presenter', height: 0.8, enter: 'rise' }]))).toEqual([]);
    expect(issues(modes([{ fromMs: 9000, toMs: 12_000, kind: 'presenter', height: 0.8 }]))).toEqual(['modes.moments.0.exit: A spring needs him on screen after it (a window ends here)']);
    expect(narratorMomentEdges({ kind: 'pop' })).toEqual({ enter: 'pop-up', exit: 'drop' });
    expect(narratorMomentEdges({ kind: 'peek', exit: 'drop' })).toEqual({ enter: 'peek', exit: 'drop' });
    expect(narratorMomentEdges({ kind: 'corner' })).toEqual({ enter: null, exit: null });
  });

  it('checks the actions: inside their moment, in order, each of its length, a look or a point with what he turns to', () => {
    const corner = (actions: unknown[]) => modes([{ fromMs: 6500, toMs: 9500, kind: 'corner', actions }]);
    expect(issues(corner([{ fromMs: 6500, toMs: 7000, kind: 'hop' }, { fromMs: 7000, toMs: 8500, kind: 'look', toward: { x: 0.7, y: 0.3 } }]))).toEqual([]);
    expect(issues(corner([{ fromMs: 6000, toMs: 6800, kind: 'hop' }]))).toEqual(['modes.moments.0.actions.0.fromMs: An action lies outside its moment']);
    expect(issues(corner([{ fromMs: 6500, toMs: 6600, kind: 'bob' }]))).toEqual(['modes.moments.0.actions.0.toMs: An action lasts 300 to 4000 ms']);
    expect(issues(corner([{ fromMs: 6500, toMs: 7000, kind: 'point' }]))).toEqual(['modes.moments.0.actions.0.toward: A point needs what he turns to']);
    expect(issues(corner([{ fromMs: 7000, toMs: 8000, kind: 'hop' }, { fromMs: 6500, toMs: 7100, kind: 'bob' }]))).toEqual(['modes.moments.0.actions.1.fromMs: Actions overlap or are out of order']);
    expect(NARRATOR_ACTIONS).toEqual(['look', 'point', 'lean-in', 'hop', 'shrug', 'bob']);
    expect(NARRATOR_ENTRANCES).toEqual(['pop-up', 'rise', 'slide-in', 'peek', 'spring', 'cut']);
    expect(NARRATOR_EXITS).toEqual(['drop', 'duck', 'slide-out', 'spring', 'cut']);
  });
});

describe("a channel's narrator modes (SW-042: ChannelNarrator.modes)", () => {
  const modes = {
    presenter: { height: 0.83, room: 'staging', perStory: { min: 3, max: 5 }, ms: { min: 2500, max: 8000 } },
    reaction: { kind: 'pop', height: 0.84, maxPerStory: 4, gapMs: 30_000, ms: { min: 1000, max: 2000 } },
    peek: { height: 0.62, maxPerStory: 2, ms: { min: 1500, max: 5000 } },
    actions: { maxPerStory: 12, gapMs: 4000 },
    returns: 'pop',
    minCornerMs: 4000,
    changeGapMs: 3000,
    shares: { presenter: { min: 0.06, max: 0.2 }, reaction: { max: 0.05 } },
  };
  const parse = (m: unknown) => ChannelNarratorModes.safeParse(m);

  it('parses a whole setting and refuses an unknown field', () => {
    expect(parse(modes).success).toBe(true);
    expect(parse({ ...modes, extra: 1 }).success).toBe(false);
    expect(NARRATOR_MODE_ROOMS).toEqual(['staging', 'camera']);
    expect(NARRATOR_REACTION_KINDS).toEqual(['pop', 'punch']);
  });

  it("holds every number to the spec's bounds, and each range in order", () => {
    expect(parse({ ...modes, presenter: { ...modes.presenter, height: 0.9 } }).success).toBe(false);
    expect(parse({ ...modes, reaction: { ...modes.reaction, zoom: 1.6 } }).success).toBe(false);
    expect(parse({ ...modes, reaction: { ...modes.reaction, ms: { min: 500, max: 2000 } } }).success).toBe(false);
    expect(parse({ ...modes, presenter: { ...modes.presenter, ms: { min: 1000, max: 8000 } } }).success).toBe(false);
    const flipped = parse({ ...modes, presenter: { ...modes.presenter, perStory: { min: 5, max: 3 } } });
    expect(flipped.success).toBe(false);
    expect(flipped.error?.issues.map((i) => i.path.join('.'))).toEqual(['presenter.perStory']);
    expect(parse({ ...modes, shares: { ...modes.shares, presenter: { min: 0.2, max: 0.1 } } }).success).toBe(false);
    expect(parse({ ...modes, peek: { ...modes.peek, ms: { min: 4000, max: 2000 } } }).success).toBe(false);
  });

  it('asks a punch channel for its zoom; a pop channel has none', () => {
    expect(parse({ ...modes, reaction: { ...modes.reaction, kind: 'punch' } }).error?.issues.map((i) => i.path.join('.'))).toEqual(['reaction.zoom']);
    expect(parse({ ...modes, reaction: { ...modes.reaction, kind: 'punch', zoom: 1.28 } }).success).toBe(true);
  });
});
