import { CARTOON_RENDER_STYLE, presenterMascotFilesIn, RENDER_SPEC_VERSION, RenderSpec, encodeMouthLevels } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { clipLowerThirdSide } from './clip.tsx';

/**
 * The clip's "COMING UP" lower third (a cold open's, §7.8) and the narrator
 * (SW-024, design §4): it hangs from the left edge as always, and from the
 * right when the spec has the narrator, so it is never drawn under him in
 * his bottom-left corner. ClipScene reads the spec's narrator from the
 * composition's input props (the spec); the pixels are clip.int.test.ts's.
 */

const spec = (narrator: boolean): RenderSpec =>
  RenderSpec.parse({
    version: RENDER_SPEC_VERSION,
    fps: 30,
    width: 1920,
    height: 1080,
    durationMs: 4000,
    transitionMs: 0,
    style: CARTOON_RENDER_STYLE,
    scenes: [{ id: 'clip', shotKey: null, startMs: 0, endMs: 4000, transitionIn: 'cut', transitionOut: 'cut', template: 'clip', params: { video: 'clips/a.mp4', inMs: 0, outMs: 4000, lowerThird: { kicker: 'COMING UP', title: 'The Dancing Plague' }, vignette: 0.35 } }],
    ...(narrator
      ? {
          narrator: {
            files: presenterMascotFilesIn('mascot'),
            height: 0.42,
            windows: [{ fromMs: 0, toMs: 4000, halo: false, enter: 'cut', exit: 'cut' }],
            track: [{ fromMs: 0, expression: 'default', pose: 'presenting' }],
            mouth: { levels: encodeMouthLevels(new Uint8Array(120).fill(3)) },
          },
        }
      : {}),
  });

describe("the clip's lower third", () => {
  it('hangs from the left edge without the narrator, as before', () => {
    expect(clipLowerThirdSide(spec(false).narrator)).toBe('left');
    expect(clipLowerThirdSide(undefined)).toBe('left');
    expect(clipLowerThirdSide(null)).toBe('left');
  });

  it('hangs from the right edge when the spec has the narrator, away from his bottom-left corner', () => {
    expect(clipLowerThirdSide(spec(true).narrator)).toBe('right');
  });

  it('is on the right for the whole spec, whether or not he is on screen at the time', () => {
    const away = spec(true);
    away.narrator!.windows = [];
    expect(clipLowerThirdSide(away.narrator)).toBe('right');
  });
});
