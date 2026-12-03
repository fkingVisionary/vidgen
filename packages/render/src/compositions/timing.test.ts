import { CONNECTIVE_BOUNDARY, DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderScene, type RenderSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { boundaryShade, msToFrame, sceneOpacity, sceneTimings, specFrames } from './timing.ts';

const scene = (id: string, startMs: number, endMs: number, transitionIn: RenderScene['transitionIn'], transitionOut: RenderScene['transitionOut']): RenderScene => ({
  id,
  shotKey: null,
  startMs,
  endMs,
  transitionIn,
  transitionOut,
  template: 'motion',
  params: { kind: 'title', text: id },
});

const spec = (scenes: RenderScene[]): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: scenes[scenes.length - 1]!.endMs,
  transitionMs: 400,
  style: DEFAULT_RENDER_STYLE,
  scenes,
});

describe('scene timing', () => {
  it('places scenes on the nearest frame', () => {
    expect(msToFrame(1000, 30)).toBe(30);
    expect(msToFrame(2350, 30)).toBe(71);
    expect(specFrames({ durationMs: 36_600, fps: 30 })).toBe(1098);
  });

  it('cross-fades the upper scene over the overlap and leaves the lower one on', () => {
    const [a, b] = sceneTimings(spec([scene('a', 0, 2400, 'cut', 'fade'), scene('b', 2000, 5000, 'fade', 'cut')]));
    expect(a).toEqual({ from: 0, durationInFrames: 72, fadeIn: 0, fadeOut: 0 });
    expect(b).toEqual({ from: 60, durationInFrames: 90, fadeIn: 12, fadeOut: 0 });
  });

  it('dips through the background over transitionMs, at most half the scene', () => {
    const [a, b] = sceneTimings(spec([scene('a', 0, 600, 'dip', 'dip'), scene('b', 600, 5000, 'fade', 'dip')]));
    expect(a).toMatchObject({ fadeIn: 9, fadeOut: 9 });
    expect(b).toMatchObject({ fadeIn: 12, fadeOut: 12 });
  });

  it('ramps opacity in and out', () => {
    const t = { durationInFrames: 30, fadeIn: 10, fadeOut: 10 };
    expect(sceneOpacity(t, 0)).toBe(0);
    expect(sceneOpacity(t, 5)).toBe(0.5);
    expect(sceneOpacity(t, 15)).toBe(1);
    expect(sceneOpacity(t, 29)).toBe(0);
    expect(sceneOpacity({ durationInFrames: 30, fadeIn: 0, fadeOut: 0 }, 0)).toBe(1);
  });

  it("shades a connective segment's boundary: 6 frames in from black, an 8-frame dip", () => {
    const shade = (f: number) => boundaryShade(CONNECTIVE_BOUNDARY, 90, 30, f);
    expect(shade(0)).toBe(1);
    expect(shade(3)).toBeCloseTo(0.5, 9);
    expect(shade(6)).toBe(0);
    expect(shade(81)).toBe(0);
    expect(shade(85)).toBeCloseTo(0.5, 9);
    expect(shade(89)).toBe(1);
    expect(boundaryShade({ fadeInMs: 0, dipOutMs: 0 }, 90, 30, 0)).toBe(0);
  });
});
