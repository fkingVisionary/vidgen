import type { RenderBoundary, RenderSpec } from '@docengine/core';

/** The composition every RenderSpec renders through. */
export const EPISODE_COMPOSITION_ID = 'Episode';

/** A time on the output timeline as a frame index (nearest frame). */
export const msToFrame = (ms: number, fps: number) => Math.round((ms * fps) / 1000);

/** The video's length in frames (at least one). */
export const specFrames = (spec: Pick<RenderSpec, 'durationMs' | 'fps'>) => Math.max(1, msToFrame(spec.durationMs, spec.fps));

/**
 * Where a scene sits in frames and how it enters and leaves. fadeIn/fadeOut
 * are ramp lengths in frames (0: cut). A cross-fade is the upper scene
 * fading in over the overlap while the lower one stays fully on, so the lower
 * scene's "fade" out costs nothing; a fade that meets no overlap, and every
 * dip, goes through the background over transitionMs (at most half the scene).
 */
export interface SceneTiming {
  from: number;
  durationInFrames: number;
  fadeIn: number;
  fadeOut: number;
}

export const sceneTimings = (spec: Pick<RenderSpec, 'fps' | 'transitionMs' | 'scenes'>): SceneTiming[] => {
  const t = msToFrame(spec.transitionMs, spec.fps);
  return spec.scenes.map((s, i) => {
    const from = msToFrame(s.startMs, spec.fps);
    const durationInFrames = Math.max(1, msToFrame(s.endMs, spec.fps) - from);
    const prev = spec.scenes[i - 1];
    const next = spec.scenes[i + 1];
    const overlapPrev = prev ? Math.max(0, msToFrame(prev.endMs, spec.fps) - from) : 0;
    const overlapNext = next ? Math.max(0, msToFrame(s.endMs, spec.fps) - msToFrame(next.startMs, spec.fps)) : 0;
    const ramp = Math.min(t, Math.floor(durationInFrames / 2));
    const fadeIn = s.transitionIn === 'cut' ? 0 : s.transitionIn === 'fade' && overlapPrev > 0 ? overlapPrev : ramp;
    const fadeOut = s.transitionOut === 'cut' || (s.transitionOut === 'fade' && overlapNext > 0) ? 0 : ramp;
    return { from, durationInFrames, fadeIn, fadeOut };
  });
};

/** The scene's opacity at a frame of its own (0-based). */
export const sceneOpacity = (timing: Pick<SceneTiming, 'durationInFrames' | 'fadeIn' | 'fadeOut'>, frame: number) => {
  const inn = timing.fadeIn > 0 ? Math.min(1, Math.max(0, frame / timing.fadeIn)) : 1;
  const out = timing.fadeOut > 0 ? Math.min(1, Math.max(0, (timing.durationInFrames - 1 - frame) / timing.fadeOut)) : 1;
  return Math.min(inn, out);
};

/**
 * How much of the frame the scenes cover at a frame of the video (1: all of it; 0: the background alone), as the
 * scenes' opacities stack (1 - Π(1 - opacity) over the scenes on at the frame): 1 at a cut and through a
 * cross-fade (the scene beneath stays fully on), less through a dip or a fade that meets no overlap, which go
 * through the background, and 0 at a dip's bottom. The scenes cover the whole video (RenderSpec's timing rules).
 */
export const pictureCover = (timings: readonly SceneTiming[], frame: number): number => {
  let bare = 1;
  for (const t of timings) {
    if (t.from > frame) break;
    if (frame >= t.from + t.durationInFrames) continue;
    bare *= 1 - sceneOpacity(t, frame - t.from);
    if (bare === 0) return 1;
  }
  return 1 - bare;
};

/**
 * How much black lies over the whole picture at a frame of the video
 * (0 none .. 1 black) for the spec's boundary: a fade in from black over its
 * first frames and a dip to black over its last, as a scene's own fades run
 * (frame 0 and the last frame black, full picture `fadeIn` frames in).
 */
export const boundaryShade = (boundary: RenderBoundary, totalFrames: number, fps: number, frame: number) => {
  const fadeIn = msToFrame(boundary.fadeInMs, fps);
  const dipOut = msToFrame(boundary.dipOutMs, fps);
  return 1 - sceneOpacity({ durationInFrames: totalFrames, fadeIn, fadeOut: dipOut }, frame);
};
