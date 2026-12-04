import { DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { frameRangeProblem, renderVideo } from './render.ts';

/**
 * renderVideo's frameRange (a stretch of a render re-made on its own): which
 * ranges it takes, checked before anything is bundled or a browser opened.
 * The frames themselves are render.int.test.ts's.
 */

const spec: RenderSpec = {
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 640,
  height: 360,
  durationMs: 2000,
  transitionMs: 0,
  style: DEFAULT_RENDER_STYLE,
  scenes: [{ id: 'title', shotKey: null, startMs: 0, endMs: 2000, transitionIn: 'cut', transitionOut: 'cut', template: 'motion', params: { kind: 'title', text: 'Range' } }],
};

describe('a frame range', () => {
  it('is any whole a..b inside the video, both ends included', () => {
    expect(frameRangeProblem([0, 59], 60)).toBeNull();
    expect(frameRangeProblem([24, 24], 60)).toBeNull();
    expect(frameRangeProblem([59, 59], 60)).toBeNull();
  });

  it('is refused past the end, backwards, negative or fractional', () => {
    for (const range of [
      [0, 60],
      [30, 29],
      [-1, 10],
      [0.5, 10],
      [0, Number.NaN],
    ] as const) {
      expect(frameRangeProblem(range, 60), String(range)).toMatch(/^Frames .* are not a range of the spec's 60 frames \(0\.\.59\)$/);
    }
  });

  it("is checked against the spec's frames before any render work", async () => {
    await expect(renderVideo(spec, { outFile: '/nonexistent/range.mp4', frameRange: [40, 60] })).rejects.toThrow("Frames 40..60 are not a range of the spec's 60 frames (0..59)");
  });
});
