import { decodeMouthLevels, type RenderNarrator } from '@docengine/core';
import { presenterTimeline, type PresenterTimeline, RIG_CHANGES, rigChanges, type TimelineBeat } from './mascot-rig.ts';
import type { NarratorWindowFrames } from './narrator-modes.ts';
import { LIVING_MOTION, type LivingTimeline, livingTimeline, withSettleNods } from './narrator-motion.ts';

/**
 * The narrator's timeline (SW-024, SW-031): his faces, poses, mouth and living motion over a video, from spec.narrator.
 * Plain functions with no React, so code outside the renderer reads the same motion (the staging's line check, KI-743).
 */

/** The longest change of the rig (frames, its lead-in and its swap included): a pose change's. */
export const CHANGE_FRAMES = Math.max(RIG_CHANGES.pose.eyes.length, RIG_CHANGES.face.eyes.length);

/**
 * The beats with every change whose frames would still show on a window's
 * first frames moved to before the window, while he is away (never into an
 * earlier window, nor onto the beat before it): he comes on already in the
 * new pose and face, never in the middle of a change. The planner puts a
 * window's handover or climax reaction on its first frame. Changes inside a
 * window play as the presenter's do.
 */
export const settleAtEntries = (beats: readonly TimelineBeat[], windows: readonly NarratorWindowFrames[]): TimelineBeat[] => {
  const out = beats.map((b) => ({ ...b }));
  // A swap moved here ends its change (changeSpan) before the window's first frame.
  const after = Math.max(RIG_CHANGES.pose.eyes.length - RIG_CHANGES.pose.lead, RIG_CHANGES.face.eyes.length - RIG_CHANGES.face.lead);
  windows.forEach((w, j) => {
    const floor = j > 0 ? windows[j - 1]!.to : 0;
    for (let i = 1; i < out.length; i++) {
      const b = out[i]!;
      if (b.from < w.from - after || b.from >= w.from + CHANGE_FRAMES) continue;
      b.from = Math.min(b.from, Math.max(floor, out[i - 1]!.from + 1, w.from - after));
    }
  });
  return out;
};

/**
 * His faces, poses, mouth and motion over a video of `frames` frames, from
 * the track and the mouth levels (both from its frame 0; frames past the
 * levels are rest), settled at his windows' entries.
 */
export const narratorTimeline = (narrator: Pick<RenderNarrator, 'track' | 'mouth' | 'motion'>, windows: readonly NarratorWindowFrames[], frames: number, fps: number): PresenterTimeline => {
  if (!narrator.motion) {
    const tl = presenterTimeline(narrator.track, decodeMouthLevels(narrator.mouth.levels), frames, fps);
    return { ...tl, beats: settleAtEntries(tl.beats, windows) };
  }
  // Living (SW-031): the rig drawn larger, and a nod where each sentence ends.
  const tl = presenterTimeline(narrator.track, decodeMouthLevels(narrator.mouth.levels), frames, fps, LIVING_MOTION.rig);
  return withSettleNods({ ...tl, beats: settleAtEntries(tl.beats, windows) }, livingTimeline(narrator.motion, frames, fps));
};

/** His living motion over his timeline: the settles, and the blinks, kept clear of his changes of face and pose (a change shuts his eyes itself). */
export const narratorLife = (motion: NonNullable<RenderNarrator['motion']>, tl: Pick<PresenterTimeline, 'beats' | 'frames' | 'fps'>): LivingTimeline =>
  livingTimeline(motion, tl.frames, tl.fps, rigChanges(tl.beats, tl.frames));
