import { NARRATOR_LIMITS, narratorBleeds, type NarratorSize, type RenderNarrator } from '@docengine/core';
import { type FC, useId, useLayoutEffect, useMemo } from 'react';
import { AbsoluteFill, Easing, useCurrentFrame, useVideoConfig } from 'remotion';
import { pictureCover, type SceneTiming } from './timing.ts';
import { fadeWeight, FIGURE_BOX, HALO, NO_SQUASH, presenterFrame, type PresenterTimeline } from './mascot-rig.ts';
import { type ModeBand, type ModeFrame, modeFrames, modeLimits, moveStyle, type NarratorCanvas, narratorBox, type NarratorWindowFrames, narratorWindowFrames, placedCorners, posesOver, punchStyle } from './narrator-modes.ts';
import { blinkAt, type BodyLimits, bodyLimits, bodyOrigin, bodyStyle, type LivingTimeline, narratorBody } from './narrator-motion.ts';
import { narratorLife, narratorTimeline } from './narrator-timeline.ts';
import { Mascot, useMascotRig } from './presenter.tsx';
import { useTheme } from './theme.tsx';

export { CHANGE_FRAMES, narratorLife, narratorTimeline, settleAtEntries } from './narrator-timeline.ts';

/**
 * The narrator on screen (SW-024): the presenter, small in the bottom-left
 * corner over a story's scenes, drawn from spec.narrator in screen space,
 * outside every scene's camera and tint. episode.tsx lays him over the grade
 * (his brand colours stay exact) and under the captions, the grain and the
 * boundary's black, so he fades with the boundary's fades; and with a dip's
 * (DIP-1): where the scenes go through the background he goes to it as they do.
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

const NarratorFigure: FC<{ narrator: RenderNarrator; timings?: readonly SceneTiming[] | undefined }> = ({ narrator, timings }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const { width, height, style } = useTheme();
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
  // A dip takes him with the picture (DIP-1): he goes to the background as the scenes do, over his slide's own fade.
  const cover = timings ? pictureCover(timings, frame) : 1;
  const faded = { ...(shown.opacity === undefined ? {} : { opacity: shown.opacity }), ...dipStyle(cover, `${ns}dip`) };
  const plain = Object.keys(faded).length === 0;
  const dip = <DipFilter id={`${ns}dip`} cover={cover} background={style.palette.background} />;
  if (life && limitsAt) {
    // A pose change's squash (drawn by the rig about his soles) bounds his lean and lift at its frames too.
    const body = narratorBody(life, tl, frame, limitsAt(here), presenterFrame(tl, frame).squash);
    return (
      <>
        {dip}
        <AbsoluteFill style={{ ...bodyStyle(shown.box, body, shown.dx), ...faded }}>
          <Mascot rig={rig} tl={tl} frame={frame} box={shown.box} ns={ns} halo={shown.halo} blink={blinkAt(life, frame)} />
        </AbsoluteFill>
      </>
    );
  }
  return (
    <>
      {dip}
      <AbsoluteFill style={shown.dx ? { transform: `translateX(${shown.dx.toFixed(2)}px)`, ...faded } : plain ? undefined : faded}>
        <Mascot rig={rig} tl={tl} frame={frame} box={shown.box} ns={ns} halo={shown.halo} />
      </AbsoluteFill>
    </>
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
const NarratorModesFigure: FC<{ narrator: RenderNarrator; modes: NarratorModesPlan; timings?: readonly SceneTiming[] | undefined }> = ({ narrator, modes, timings }) => {
  const frame = useCurrentFrame();
  const { width, height, style } = useTheme();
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
  // A dip takes him with the picture (DIP-1): through its dark frames he goes to the background as the scenes do.
  const cover = timings ? pictureCover(timings, frame) : 1;
  return (
    <>
      <DipFilter id={`${ns}dip`} cover={cover} background={style.palette.background} />
      <AbsoluteFill style={cover < 1 ? { ...punchStyle(m), ...dipStyle(cover, `${ns}dip`) } : punchStyle(m)}>
        <AbsoluteFill style={moveStyle(m)}>
          <AbsoluteFill style={{ transform: `translate(0px, ${body.y.toFixed(2)}px) rotate(${body.deg.toFixed(3)}deg) scale(${sq.x.toFixed(4)}, ${sq.y.toFixed(4)})`, transformOrigin: `${o.x.toFixed(2)}px ${o.y.toFixed(2)}px` }}>
            <Mascot rig={rig} tl={tl} frame={frame} box={m.box} ns={ns} halo={shown.halo} {...(blink > 0 ? { blink } : {})} />
          </AbsoluteFill>
        </AbsoluteFill>
      </AbsoluteFill>
    </>
  );
};

// ── A dip (DIP-1) ────────────────────────────────────────────────────────────

/** A spec colour's red, green and blue, 0..1 (#rrggbb or #rrggbbaa, as RenderSpec's colours are; anything else: black). */
export const colourChannels = (hex: string): [number, number, number] => {
  const m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex);
  if (!m) return [0, 0, 0];
  const n = Number.parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/**
 * Where the scenes cover `cover` of the frame (pictureCover), each of his colour channels x becomes
 * cover·x + (1 − cover)·the background's, his alpha untouched: what the picture would be had he been part of the
 * scenes as they go through the background. So he dims with the picture (towards the channel's background, whatever
 * its colour) and never shows the scene through him as a ghost, as an opacity fade would.
 */
export const dipTransfer = (cover: number, background: string): { slope: number; intercept: number }[] =>
  colourChannels(background).map((b) => ({ slope: cover, intercept: (1 - cover) * b }));

/** His style where the scenes cover `cover` of the frame: as before at 1; the dip's filter (DipFilter, by its id) under 1; not drawn at 0, the dip's bottom. */
export const dipStyle = (cover: number, filterId: string): { filter: string } | { opacity: number } | Record<string, never> =>
  cover >= 1 ? {} : cover <= 0 ? { opacity: 0 } : { filter: `url(#${filterId})` };

/** The filter dipStyle names, defined only on a dip's frames (nothing at a cut, so every other frame is drawn as before). */
const DipFilter: FC<{ id: string; cover: number; background: string }> = ({ id, cover, background }) => {
  if (cover <= 0 || cover >= 1) return null;
  const [r, g, b] = dipTransfer(cover, background) as [{ slope: number; intercept: number }, { slope: number; intercept: number }, { slope: number; intercept: number }];
  return (
    <svg width={0} height={0} style={{ position: 'absolute' }} aria-hidden="true">
      <filter id={id} colorInterpolationFilters="sRGB">
        <feComponentTransfer>
          <feFuncR type="linear" slope={r.slope} intercept={r.intercept} />
          <feFuncG type="linear" slope={g.slope} intercept={g.intercept} />
          <feFuncB type="linear" slope={b.slope} intercept={b.intercept} />
        </feComponentTransfer>
      </filter>
    </svg>
  );
};

/**
 * The narrator over the scenes (see the file's comment): nothing without spec.narrator or without a window; with
 * `modes`, in his modes. With the scenes' `timings` (DIP-1) a dip takes him with the picture: where the scenes go
 * through the background he goes to it as they do (pictureCover, dipTransfer), so he never stands alone on it; at a
 * cut or through a cross-fade he is as before. Without them, every frame as before.
 */
export const NarratorOverlay: FC<{ narrator: RenderNarrator | undefined; modes?: NarratorModesPlan | null; timings?: readonly SceneTiming[] | undefined }> = ({ narrator, modes, timings }) =>
  narrator && narrator.windows.length > 0 ? modes ? <NarratorModesFigure narrator={narrator} modes={modes} timings={timings} /> : <NarratorFigure narrator={narrator} timings={timings} /> : null;
