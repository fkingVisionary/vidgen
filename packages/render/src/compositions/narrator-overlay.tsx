import { decodeMouthLevels, NARRATOR_LIMITS, narratorBleeds, narratorZone, type NarratorSize, type RenderNarrator, type RenderNarratorWindow } from '@docengine/core';
import { type FC, useId, useLayoutEffect, useMemo } from 'react';
import { AbsoluteFill, Easing, useCurrentFrame, useVideoConfig } from 'remotion';
import { fadeWeight, FIGURE_BOX, HALO, MASCOT_CANVAS, presenterFrame, presenterTimeline, type PresenterTimeline, RIG_CHANGES, rigChanges, type TimelineBeat } from './mascot-rig.ts';
import { blinkAt, bodyLimits, bodyStyle, LIVING_MOTION, type LivingTimeline, livingTimeline, narratorBody, withSettleNods } from './narrator-motion.ts';
import { Mascot, useMascotRig } from './presenter.tsx';
import { useTheme } from './theme.tsx';
import { msToFrame } from './timing.ts';

/**
 * The narrator on screen (SW-024): the presenter, small in the bottom-left
 * corner over a story's scenes, drawn from spec.narrator in screen space,
 * outside every scene's camera and tint. episode.tsx lays him over the grade
 * (his brand colours stay exact) and under the captions, the grain and the
 * boundary's black, so he fades with the boundary's fades.
 *
 * - His box is core's narratorZone, the corner the planner keeps clear: the
 *   rig's FIGURE_BOX scaled into the zone's figure, soles on its floor. He is
 *   never mirrored (the master faces right, into the picture).
 * - He shows only inside his windows. A 'slide' edge brings him in from off
 *   the frame's left edge over a window's first NARRATOR_LIMITS.slideFrames
 *   frames, or takes him out over its last; a 'cut' edge does not move him.
 * - Face, pose, mouth and motion are the presenter's own rig and drawing
 *   (presenter.tsx), over one timeline for the whole video: the track's beats
 *   and the mouth levels count from its frame 0, and so do the breathing,
 *   the antenna sway and the nods, which carry on while he is away. A face
 *   changes by a blink cut and a pose by a squash and a hard swap, never a
 *   fade (NARR-1, mascot-rig.ts RIG_CHANGES). He comes on in his window's
 *   pose and face, never in the middle of a change nobody saw the start of
 *   (settleAtEntries).
 * - The halo is the window's own (decided at plan time from the set behind
 *   his corner).
 * - With spec.narrator.motion (SW-031, the profile's narrator.motion
 *   'living') he lives: the rig's nods, antennae and breath drawn larger, a
 *   breathing bob, a sway, a lean on a nod, a settle where each sentence ends
 *   and a blink (narrator-motion.ts), inside his reserved corner. Without it
 *   every frame is drawn exactly as before.
 * - With spec.narrator.scale and .bleed (SW-031: "bigger and a bit off the
 *   screen") he is drawn larger and past the frame's left and bottom edges,
 *   in the larger corner narratorZone gives; his face and antennae stay on
 *   screen at every frame, so a 'slide' edge is a fade in place (a slide
 *   would take his face over the frame's edge). Without them, as before.
 *
 * A spec without a narrator, or with no window, draws nothing here.
 */

/** Where the master canvas sits (px), in the shape the presenter's drawing takes (mascotBox's). */
export interface NarratorCanvas {
  left: number;
  top: number;
  width: number;
  height: number;
  /** One master unit, px. */
  unit: number;
}

/** The master canvas placed so the figure (FIGURE_BOX) fills narratorZone's figure box in a frame of width × height px, soles on its floor. */
export const narratorBox = (size: NarratorSize, width: number, height: number): NarratorCanvas => {
  const { figure } = narratorZone(size, width / height);
  const unit = ((figure.y1 - figure.y0) * height) / (FIGURE_BOX.y1 - FIGURE_BOX.y0);
  return { left: figure.x0 * width - FIGURE_BOX.x0 * unit, top: figure.y1 * height - FIGURE_BOX.y1 * unit, width: MASCOT_CANVAS.width * unit, height: MASCOT_CANVAS.height * unit, unit };
};

/** A window on the frame clock: he is on screen in frames from .. to − 1. */
export interface NarratorWindowFrames {
  from: number;
  to: number;
  window: RenderNarratorWindow;
}

export const narratorWindowFrames = (windows: readonly RenderNarratorWindow[], fps: number): NarratorWindowFrames[] =>
  windows.map((window) => ({ from: msToFrame(window.fromMs, fps), to: msToFrame(window.toMs, fps), window }));

/** The window a frame falls in; null: he is away. */
export const narratorWindowAt = (windows: readonly NarratorWindowFrames[], frame: number): NarratorWindowFrames | null =>
  windows.find((w) => frame >= w.from && frame < w.to) ?? null;

const SLIDE_EASE = Easing.out(Easing.cubic);

/**
 * How far in he stands at a frame of his window: 1 in place, less on a slide
 * edge's frames. Each of those frames is a step of the move, eased (fast off
 * the edge, settling into place; the reverse going out), as the rig's fades
 * count them (fadeWeight): the frame after a slide in he is in place, the
 * frame after a slide out he is gone.
 */
export const narratorSlideIn = (w: NarratorWindowFrames, frame: number): number => {
  const n = NARRATOR_LIMITS.slideFrames;
  const enter = w.window.enter === 'slide' ? SLIDE_EASE(fadeWeight(frame - w.from, n)) : 1;
  const exit = w.window.exit === 'slide' ? SLIDE_EASE(fadeWeight(w.to - 1 - frame, n)) : 1;
  return Math.min(enter, exit);
};

/** How far left (px) the canvas moves for him to be entirely off the frame: his figure's right edge and his halo's reach. */
export const narratorOffstage = (box: NarratorCanvas): number => box.left + (FIGURE_BOX.x1 + 2 * HALO.widthUnits) * box.unit;

export interface NarratorShown {
  box: NarratorCanvas;
  /** Horizontal shift from his place (px, ≤ 0): a slide edge's. */
  dx: number;
  halo: boolean;
  /** A narrator past the frame's edges (fade): how far faded in on a slide edge's frames (0..1); absent: fully shown. */
  opacity?: number;
}

/**
 * What the overlay draws at a frame of the video; null: nothing (he is away). With `fade` (a narrator past the
 * frame's edges) a slide edge fades him in or out in place, by the slide's own steps, instead of moving him.
 */
export const narratorShown = (windows: readonly NarratorWindowFrames[], box: NarratorCanvas, frame: number, fade = false): NarratorShown | null => {
  const w = narratorWindowAt(windows, frame);
  if (!w) return null;
  const k = narratorSlideIn(w, frame);
  if (fade) return { box, dx: 0, halo: w.window.halo, ...(k < 1 ? { opacity: k } : {}) };
  return { box, dx: k < 1 ? -(1 - k) * narratorOffstage(box) : 0, halo: w.window.halo };
};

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

/** A stable id prefix for his inline SVG (React ids carry characters an SVG reference would have to escape). */
const useNamespace = () => `n${useId().replace(/[^A-Za-z0-9]/g, '')}-`;

const NarratorFigure: FC<{ narrator: RenderNarrator }> = ({ narrator }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const { width, height } = useTheme();
  const { rig, release } = useMascotRig(narrator.files);
  const ns = useNamespace();
  const windows = useMemo(() => narratorWindowFrames(narrator.windows, fps), [narrator.windows, fps]);
  const tl = useMemo(() => narratorTimeline(narrator, windows, durationInFrames, fps), [narrator, windows, durationInFrames, fps]);
  // His size and place: the height, and the scale and bleed when the spec has them (narratorZone).
  const size: NarratorSize = narrator;
  const box = useMemo(() => narratorBox(size, width, height), [size, width, height]);
  const life = useMemo(() => (narrator.motion ? narratorLife(narrator.motion, tl) : null), [narrator.motion, tl]);
  const limits = useMemo(() => (life ? bodyLimits(box, size, width, height) : null), [life, box, size, width, height]);
  // Every frame is held until the vector set is parsed (once per tab), whether he is on screen in it or not.
  useLayoutEffect(() => {
    if (rig) release();
  }, [rig, release]);
  const shown = narratorShown(windows, box, frame, narratorBleeds(size));
  if (!rig || !shown) return null;
  const faded = shown.opacity === undefined ? {} : { opacity: shown.opacity };
  if (life && limits) {
    // A pose change's squash (drawn by the rig about his soles) bounds his lean and lift at its frames too.
    const body = narratorBody(life, tl, frame, limits, presenterFrame(tl, frame).squash);
    return (
      <AbsoluteFill style={{ ...bodyStyle(shown.box, body, shown.dx), ...faded }}>
        <Mascot rig={rig} tl={tl} frame={frame} box={shown.box} ns={ns} halo={shown.halo} blink={blinkAt(life, frame)} />
      </AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill style={shown.dx ? { transform: `translateX(${shown.dx.toFixed(2)}px)` } : shown.opacity === undefined ? undefined : faded}>
      <Mascot rig={rig} tl={tl} frame={frame} box={shown.box} ns={ns} halo={shown.halo} />
    </AbsoluteFill>
  );
};

/** The narrator over the scenes (see the file's comment): nothing without spec.narrator or without a window. */
export const NarratorOverlay: FC<{ narrator: RenderNarrator | undefined }> = ({ narrator }) =>
  narrator && narrator.windows.length > 0 ? <NarratorFigure narrator={narrator} /> : null;
