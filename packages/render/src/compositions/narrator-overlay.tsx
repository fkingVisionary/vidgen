import { decodeMouthLevels, NARRATOR_LIMITS, narratorBleeds, type NarratorSize, type RenderNarrator } from '@docengine/core';
import { type FC, useId, useLayoutEffect, useMemo } from 'react';
import { AbsoluteFill, Easing, useCurrentFrame, useVideoConfig } from 'remotion';
import { fadeWeight, FIGURE_BOX, HALO, NO_SQUASH, presenterFrame, presenterTimeline, type PresenterTimeline, RIG_CHANGES, rigChanges, type TimelineBeat } from './mascot-rig.ts';
import { type ModeBand, type ModeFrame, modeFrames, modeLimits, moveStyle, type NarratorCanvas, narratorBox, type NarratorWindowFrames, narratorWindowFrames, placedCorners, posesOver, punchStyle } from './narrator-modes.ts';
import { blinkAt, type BodyLimits, bodyLimits, bodyOrigin, bodyStyle, LIVING_MOTION, type LivingTimeline, livingTimeline, narratorBody, withSettleNods } from './narrator-motion.ts';
import { Mascot, useMascotRig } from './presenter.tsx';
import { useTheme } from './theme.tsx';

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
 * - With spec.narrator.modes (SW-042) he leaves his corner for moments of
 *   a window (narrator-modes.ts: a presenter beat, a pop-up, a peek, a
 *   punch) and acts in place (a look, a point, a lean, a hop, a shrug, a
 *   bob), coming and going by a rise, a drop, a slide or a spring, never a
 *   fade: episode.tsx computes every frame's mode once (useNarratorModes)
 *   and this draws it. Without modes, every frame as before.
 *
 * - With spec.narrator.places (KI-743) his corner moves a little from a
 *   shot's cut on (lower, or further right, inside his reserved corner), so
 *   the set's lines stay off his antennae and the top of his head: every
 *   frame's corner is its place's (placedCorners), his living motion's
 *   bounds measured there. Without places, every frame as before.
 *
 * A spec without a narrator, or with no window, draws nothing here.
 */

// The canvas and the windows on the frame clock live with the modes (pure: the planner measures with them).
export { type NarratorCanvas, narratorBox, type NarratorWindowFrames, narratorWindowFrames } from './narrator-modes.ts';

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

/** His living motion's bounds where he stands (bodyLimits), measured once per corner canvas (a place's: placedCorners). */
const useLimitsAt = (life: LivingTimeline | null, size: NarratorSize, width: number, height: number): ((box: NarratorCanvas) => BodyLimits) | null =>
  useMemo(() => {
    if (!life) return null;
    const memo = new Map<NarratorCanvas, BodyLimits>();
    return (box: NarratorCanvas) => {
      let l = memo.get(box);
      if (!l) memo.set(box, (l = bodyLimits(box, size, width, height)));
      return l;
    };
  }, [life, size, width, height]);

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
  // His corner at each frame: the place's it falls in (KI-743), else his own.
  const corners = useMemo(() => placedCorners(box, narrator.places, size, width, height, fps, durationInFrames), [box, narrator.places, size, width, height, fps, durationInFrames]);
  const here = corners?.[frame] ?? box;
  const life = useMemo(() => (narrator.motion ? narratorLife(narrator.motion, tl) : null), [narrator.motion, tl]);
  const limitsAt = useLimitsAt(life, size, width, height);
  // Every frame is held until the vector set is parsed (once per tab), whether he is on screen in it or not.
  useLayoutEffect(() => {
    if (rig) release();
  }, [rig, release]);
  const shown = narratorShown(windows, here, frame, narratorBleeds(size));
  if (!rig || !shown) return null;
  const faded = shown.opacity === undefined ? {} : { opacity: shown.opacity };
  if (life && limitsAt) {
    // A pose change's squash (drawn by the rig about his soles) bounds his lean and lift at its frames too.
    const body = narratorBody(life, tl, frame, limitsAt(here), presenterFrame(tl, frame).squash);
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

// ── His modes (SW-042) ───────────────────────────────────────────────────────

/** His modes over a video, computed once: the windows, his timeline, his corner (and each frame's, with places), every frame's mode, and whether any punch scales the frame. */
export interface NarratorModesPlan {
  windows: NarratorWindowFrames[];
  tl: PresenterTimeline;
  corner: NarratorCanvas;
  /** Each frame's corner (narrator.places, KI-743); absent or null: `corner` throughout. */
  corners?: NarratorCanvas[] | null;
  frames: ModeFrame[];
  punches: boolean;
}

/** His modes for a spec's narrator (null: none, or no window): the frames every layer of the episode reads. */
export const useNarratorModes = (narrator: RenderNarrator | undefined, width: number, height: number, band: ModeBand): NarratorModesPlan | null => {
  const { fps, durationInFrames } = useVideoConfig();
  return useMemo(() => {
    if (!narrator?.modes || !narrator.windows.length) return null;
    const windows = narratorWindowFrames(narrator.windows, fps);
    const tl = narratorTimeline(narrator, windows, durationInFrames, fps);
    const corner = narratorBox(narrator, width, height);
    const corners = placedCorners(corner, narrator.places, narrator, width, height, fps, durationInFrames);
    const frames = modeFrames({ modes: narrator.modes, windows, corner, corners, width, height, fps, frames: durationInFrames, band, posesIn: (from, to) => posesOver(tl.beats, from, to) });
    return { windows, tl, corner, corners, frames, punches: narrator.modes.moments.some((m) => m.kind === 'punch') };
  }, [narrator, fps, durationInFrames, width, height, band]);
};

/**
 * The narrator in his corner or in a moment's mode at the current frame: a punch's scale (with the scenes), the
 * move's or the action's shift and lean, then his living motion and a change's squash about his soles, as in his
 * corner. A window's own edges are cuts here: he comes and goes by the modes' moves (a rise, a drop, a slide, a
 * spring), never by a fade.
 */
const NarratorModesFigure: FC<{ narrator: RenderNarrator; modes: NarratorModesPlan }> = ({ narrator, modes }) => {
  const frame = useCurrentFrame();
  const { width, height } = useTheme();
  const { rig, release } = useMascotRig(narrator.files);
  const ns = useNamespace();
  const { windows, tl, corner, frames } = modes;
  const size: NarratorSize = narrator;
  const life = useMemo(() => (narrator.motion ? narratorLife(narrator.motion, tl) : null), [narrator.motion, tl]);
  const limitsAt = useLimitsAt(life, size, width, height);
  useLayoutEffect(() => {
    if (rig) release();
  }, [rig, release]);
  const shown = narratorShown(windows, corner, frame);
  if (!rig || !shown) return null;
  // His corner at this frame (a place's, KI-743): in it his bounds are measured where he stands; in a moment's box, his own corner's scaled.
  const here = modes.corners?.[frame] ?? corner;
  const m = frames[frame] ?? { kind: 'corner' as const, box: here, squash: NO_SQUASH, eyes: 0, dx: 0, dy: 0, deg: 0, pivotY: null };
  const rigSquash = presenterFrame(tl, frame).squash;
  const body = life && limitsAt ? narratorBody(life, tl, frame, m.box === here ? limitsAt(here) : modeLimits(limitsAt(corner), corner, m.box), m.box === here ? rigSquash : undefined) : { deg: 0, y: 0 };
  // His own squash for a move, unless the rig is squashing him for a pose change on the same frames.
  const sq = rigSquash.x === 1 && rigSquash.y === 1 ? m.squash : NO_SQUASH;
  const o = bodyOrigin(m.box);
  const blink = Math.max(life ? blinkAt(life, frame) : 0, m.eyes);
  return (
    <AbsoluteFill style={punchStyle(m)}>
      <AbsoluteFill style={moveStyle(m)}>
        <AbsoluteFill style={{ transform: `translate(0px, ${body.y.toFixed(2)}px) rotate(${body.deg.toFixed(3)}deg) scale(${sq.x.toFixed(4)}, ${sq.y.toFixed(4)})`, transformOrigin: `${o.x.toFixed(2)}px ${o.y.toFixed(2)}px` }}>
          <Mascot rig={rig} tl={tl} frame={frame} box={m.box} ns={ns} halo={shown.halo} {...(blink > 0 ? { blink } : {})} />
        </AbsoluteFill>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

/** The narrator over the scenes (see the file's comment): nothing without spec.narrator or without a window; with `modes`, in his modes. */
export const NarratorOverlay: FC<{ narrator: RenderNarrator | undefined; modes?: NarratorModesPlan | null }> = ({ narrator, modes }) =>
  narrator && narrator.windows.length > 0 ? modes ? <NarratorModesFigure narrator={narrator} modes={modes} /> : <NarratorFigure narrator={narrator} /> : null;
