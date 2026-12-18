import {
  captionBlock,
  type CaptionLook,
  NARRATOR_LAYOUT,
  NARRATOR_MODES,
  narratorMomentEdges,
  narratorZone,
  type NarratorEntrance,
  type NarratorExit,
  type NarratorMomentKind,
  type NarratorSize,
  type PresenterPose,
  type RenderNarratorAction,
  type RenderNarratorModes,
  type RenderNarratorPlace,
  type RenderNarratorWindow,
  type RenderScene,
} from '@docengine/core';
import { FIGURE_BOX, HALO, MASCOT_CANVAS, NO_SQUASH, RIG_CHANGES, type RigSquash, squashOf } from './mascot-rig.ts';
import { artReach, type BodyLimits, HEAD_REACH } from './narrator-motion.ts';
import { msToFrame } from './timing.ts';

/**
 * His modes inside a story (SW-042, docs/design/NARRATOR_MODES.md), pure: what the renderer draws and what the
 * planner measures. spec.narrator.modes puts him out of his corner for a moment of a window: a presenter beat (he
 * steps in large on the left), a punch (the frame punches in toward his corner) or a pop (he springs up large from the
 * frame's foot). He changes size and place with the pose change's squash (SW-034), a cut, a rise or a drop: never a
 * fade.
 *
 * Every size here keeps his art (with the sticker halo and the living lean) out of the captions' band, which every
 * mode leaves where it is, and his head under the scenes' honesty label. The band is the channel's caption look's
 * block (CAPS-1's captionBlock), read through captionBandFor and captionBandOf.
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

/**
 * His corner's canvas moved by a place (narrator.places, KI-743), held inside his reserved corner: right and up no
 * further than his art's whole reach (the halo's room included) stays in it; down as the place says. The same canvas
 * when the place does not move him.
 */
export const placedCorner = (corner: NarratorCanvas, place: Pick<RenderNarratorPlace, 'x' | 'y'>, size: NarratorSize, width: number, height: number): NarratorCanvas => {
  const zone = narratorZone(size, width / height).reserved;
  const art = artReach(corner, true);
  const dx = Math.min(Math.max(0, place.x * width), Math.max(0, zone.x1 * width - art.x1));
  const dy = Math.max(place.y * height, -Math.max(0, art.y0 - zone.y0 * height));
  return dx === 0 && dy === 0 ? corner : { ...corner, left: corner.left + dx, top: corner.top + dy };
};

/**
 * Every frame's corner (index: the video's frame), moved by the place the frame falls in (placedCorner), one canvas
 * per place, so a frame in his corner is told by identity; null without places (his corner throughout).
 */
export function placedCorners(corner: NarratorCanvas, places: readonly RenderNarratorPlace[] | undefined, size: NarratorSize, width: number, height: number, fps: number, frames: number): NarratorCanvas[] | null {
  if (!places?.length) return null;
  const out = new Array<NarratorCanvas>(frames).fill(corner);
  places.forEach((p, i) => {
    const box = placedCorner(corner, p, size, width, height);
    const next = places[i + 1];
    const to = Math.min(frames, next ? msToFrame(next.fromMs, fps) : frames);
    for (let f = Math.max(0, msToFrame(p.fromMs, fps)); f < to; f++) out[f] = box;
  });
  return out;
}

/** A window on the frame clock: he is on screen in frames from .. to − 1. */
export interface NarratorWindowFrames {
  from: number;
  to: number;
  window: RenderNarratorWindow;
}

export const narratorWindowFrames = (windows: readonly RenderNarratorWindow[], fps: number): NarratorWindowFrames[] =>
  windows.map((window) => ({ from: msToFrame(window.fromMs, fps), to: msToFrame(window.toMs, fps), window }));

/** A box of the frame (shares of its width and height). */
export type ModeBand = { x0: number; x1: number; y0: number; y1: number };

/**
 * The band the modes keep clear of where the channel has no caption look (its captions in the bold or a subtitle
 * preset), frame shares: two lines of a look's size in the middle half of the frame's width, from 0.726 to 0.925 of
 * its height. The bold style beside his corner starts at the corner's edge (0.242), left of it: its lines rarely run
 * that wide, and a mode's art stops MODE_ROOM.gap short of 0.25 (KI-541). A channel with a caption look keeps clear of
 * that look's own block (captionBandFor).
 */
export const DEFAULT_CAPTION_BAND: ModeBand = Object.freeze({ x0: 0.25, x1: 0.75, y0: 0.726, y1: 0.925 });

/** The band a channel's captions cover, which every mode stays clear of: its caption look's block (captionBlock, CAPS-1), or the default band without one. */
export const captionBandFor = (look: CaptionLook | null | undefined): ModeBand => (look ? captionBlock(look) : DEFAULT_CAPTION_BAND);

/**
 * The band a spec's modes keep clear of, the one place the renderer reads it: the band the planner measured them
 * against (spec.narrator.modes.band, the channel's caption look's block, whether the captions are drawn on this spec or
 * burned over the episode's cut later), else the spec's own caption look's block, else the default band.
 */
export const captionBandOf = (spec: { captions?: { look?: CaptionLook } | undefined; narrator?: { modes?: { band?: ModeBand } | undefined } | undefined }): ModeBand =>
  spec.narrator?.modes?.band ?? captionBandFor(spec.captions?.look);

/** The rows his art's right edge is measured in, master units. */
export const ART_ROW_UNITS = 50;

/**
 * His art's right edge (master x, exclusive) in each 50-unit row of the master canvas (row k: y 50k to 50k + 50), per
 * pose, halo excluded: measured on the approved vector files (each drawing rasterised at 1000 × 1400, alpha over 8 of
 * 255, the widest pixel of each row). 0: nothing in the row. The poses' held-out hands are at rows 13–17
 * (y 650–900), the reading pose's question mark at rows 0–3.
 */
export const ART_RIGHT_ROWS: Record<PresenterPose, readonly number[]> = {
  front: [0, 653, 675, 675, 612, 788, 822, 829, 830, 831, 831, 831, 830, 828, 816, 759, 779, 804, 814, 815, 827, 827, 816, 751, 781, 790, 790, 770],
  presenting: [0, 743, 847, 846, 898, 903, 804, 810, 814, 817, 819, 821, 822, 961, 977, 977, 941, 882, 869, 848, 697, 693, 693, 751, 781, 790, 790, 770],
  shocked: [0, 780, 825, 863, 885, 885, 792, 799, 804, 809, 813, 816, 817, 833, 848, 862, 878, 894, 895, 879, 697, 693, 693, 751, 781, 790, 790, 770],
  investigating: [0, 636, 654, 652, 591, 783, 810, 816, 819, 932, 967, 976, 976, 965, 927, 889, 910, 910, 900, 889, 852, 693, 693, 751, 781, 790, 790, 770],
  reading_question: [762, 962, 974, 973, 947, 886, 875, 847, 847, 847, 845, 842, 839, 835, 826, 789, 791, 847, 884, 885, 880, 873, 851, 759, 781, 790, 790, 770],
  shrug_laugh: [0, 667, 697, 697, 651, 789, 832, 841, 841, 841, 840, 838, 836, 833, 943, 974, 977, 971, 869, 847, 808, 693, 693, 751, 781, 790, 790, 770],
};

export const ALL_POSES = Object.keys(ART_RIGHT_ROWS) as PresenterPose[];

/**
 * The room kept round his art: `units` (master units) for the sticker halo (two halo widths) and the living lean at
 * his widest rows; `face`, his face's least distance from the frame's left edge (a share of its width); `gap`, the
 * least gap between his art and the captions' band (a share of the frame's width); `label`, the least gap between his
 * head (with the halo) and the honesty label's foot (a share of the frame's height).
 */
export const MODE_ROOM = { units: Math.ceil(2 * HALO.widthUnits) + 30, face: NARRATOR_MODES.faceX.rest, gap: 0.005, label: 0.01 } as const;

/**
 * The foot of a scene's honesty label in the top-left corner, in design px of 1080 lines: SceneLabel's tag
 * (parts.tsx: top 46, its padding twice and one 36 px line at 1.15). The label is required and never covered; a
 * standing mode's head stays under it, and a punch leaves it where it is (episode.tsx draws it above the punch).
 */
export const LABEL_FOOT_PX = 46 + 2 * 8 + 36 * 1.15;

/** A canvas moved and scaled about a point (px): the frame's punch-in, or a squash. */
export const zoomedCanvas = (box: NarratorCanvas, z: number, ax: number, ay: number): NarratorCanvas => ({
  left: ax + z * (box.left - ax),
  top: ay + z * (box.top - ay),
  width: box.width * z,
  height: box.height * z,
  unit: box.unit * z,
});

/** A lean (degrees, + into the picture, clockwise) about a height (px): rows above it move right, rows below it left. */
export interface ModeLean {
  deg: number;
  pivotY: number;
}

/**
 * Where a standing mode puts him: his face `faceX` of the frame's width from its left edge (after `lean`, degrees about
 * his soles, which a peek holds); his soles `sink` of the frame's height below the full-frame presenter's floor.
 */
export interface StandingPlace {
  faceX?: number;
  sink?: number;
  lean?: number;
}

/** The peek's place (SW-042): leaning in from behind the frame's left edge, his feet below its foot. */
export const PEEK_PLACE = { faceX: NARRATOR_MODES.faceX.min, sink: 0.1, lean: 7 } as const satisfies StandingPlace;

const rad = (deg: number) => (deg * Math.PI) / 180;

/**
 * His canvas standing whole at `height` of the frame's height, soles on the full-frame presenter's floor
 * (NARRATOR_LAYOUT.soles, lowered by `sink`), his face (and his antennae, HEAD_REACH, under the largest nod)
 * `faceX` of the width from the frame's left edge: the side of his casing may pass it, his face never does. With a
 * lean his face is placed where the lean takes it (the head's foot, which the lean moves least).
 */
export function standingBox(height: number, width: number, frameHeight: number, place: StandingPlace = {}): NarratorCanvas {
  const unit = (height * frameHeight) / (FIGURE_BOX.y1 - FIGURE_BOX.y0);
  const top = (NARRATOR_LAYOUT.soles + (place.sink ?? 0)) * frameHeight - FIGURE_BOX.y1 * unit;
  const lean = place.lean ? (FIGURE_BOX.y1 - HEAD_REACH.y1) * unit * Math.sin(rad(place.lean)) : 0;
  return { left: (place.faceX ?? MODE_ROOM.face) * width - HEAD_REACH.x0 * unit - lean, top, width: MASCOT_CANVAS.width * unit, height: MASCOT_CANVAS.height * unit, unit };
}

/** A standing place's lean as a ModeLean of a canvas (about his soles), or none. */
export const placeLean = (box: NarratorCanvas, place: StandingPlace): ModeLean | undefined => (place.lean ? { deg: place.lean, pivotY: box.top + FIGURE_BOX.y1 * box.unit } : undefined);

/** The rightmost px his art reaches (with MODE_ROOM.units) in the rows of a canvas that reach below `yPx`, over `poses`, under a lean; −Infinity: none. */
export function artRightBelow(box: NarratorCanvas, yPx: number, poses: readonly PresenterPose[] = ALL_POSES, lean?: ModeLean): number {
  let right = -Infinity;
  for (const pose of poses) {
    ART_RIGHT_ROWS[pose].forEach((r, k) => {
      if (r <= 0 || box.top + (k + 1) * ART_ROW_UNITS * box.unit <= yPx) return;
      // A lean moves a row right by its height above the pivot (its top, the most it moves).
      const shift = lean ? Math.max(0, lean.pivotY - (box.top + k * ART_ROW_UNITS * box.unit)) * Math.sin(rad(lean.deg)) : 0;
      right = Math.max(right, box.left + (r + MODE_ROOM.units) * box.unit + shift);
    });
  }
  return right;
}

/** Whether his art keeps out of the captions' band (it lies right of the band's left edge only above the band's top). */
export const clearOfBand = (box: NarratorCanvas, width: number, height: number, poses: readonly PresenterPose[] = ALL_POSES, band: ModeBand = DEFAULT_CAPTION_BAND, lean?: ModeLean): boolean =>
  artRightBelow(box, band.y0 * height, poses, lean) <= (band.x0 - MODE_ROOM.gap) * width;

/** Whether his head (antennae under the largest nod, with the halo) stays under the honesty label's foot. */
export const clearOfLabel = (box: NarratorCanvas, width: number, height: number): boolean =>
  box.top + (HEAD_REACH.y0 - HALO.widthUnits) * box.unit >= LABEL_FOOT_PX * (Math.min(width, height) / 1080) + MODE_ROOM.label * height;

/** The largest standing height, at most `want`, that keeps his art out of the band in every pose given and his head under the label, at a place (NARRATOR_MODES.height.min where none does). */
export function standingHeight(want: number, width: number, height: number, poses: readonly PresenterPose[] = ALL_POSES, band: ModeBand = DEFAULT_CAPTION_BAND, place: StandingPlace = {}): number {
  for (let h = want; h >= NARRATOR_MODES.height.min; h = Math.round((h - 0.005) * 1000) / 1000) {
    const box = standingBox(h, width, height, place);
    if (clearOfBand(box, width, height, poses, band, placeLean(box, place)) && clearOfLabel(box, width, height)) return h;
  }
  return NARRATOR_MODES.height.min;
}

/** The furthest right (faceX, in steps of 0.002) a standing mode of `height` can stand and keep that height (MODE_ROOM.face where it cannot move). */
export function furthestFaceX(height: number, width: number, frameHeight: number, poses: readonly PresenterPose[] = ALL_POSES, band: ModeBand = DEFAULT_CAPTION_BAND): number {
  let x: number = MODE_ROOM.face;
  for (let next = x + 0.002; next <= NARRATOR_MODES.faceX.max + 1e-9; next = Math.round((next + 0.002) * 1000) / 1000) {
    if (standingHeight(height, width, frameHeight, poses, band, { faceX: next }) < height - 1e-9) break;
    x = next;
  }
  return Math.round(x * 1000) / 1000;
}

/** A punch's anchor (px): on the frame's foot, as far right as keeps his face MODE_ROOM.face of the width from the left edge after the zoom. */
export const punchAnchor = (corner: NarratorCanvas, zoom: number, width: number, height: number): { x: number; y: number } => {
  const face = corner.left + HEAD_REACH.x0 * corner.unit;
  const m = MODE_ROOM.face * width;
  return { x: zoom > 1 ? (zoom * face - m) / (zoom - 1) : 0, y: height };
};

/** The largest punch, at most `want`, that keeps his art out of the band in the poses given (1: none does). */
export function punchZoom(want: number, corner: NarratorCanvas, width: number, height: number, poses: readonly PresenterPose[] = ALL_POSES, band: ModeBand = DEFAULT_CAPTION_BAND): number {
  for (let z = want; z > 1; z = Math.round((z - 0.01) * 100) / 100) {
    const a = punchAnchor(corner, z, width, height);
    if (clearOfBand(zoomedCanvas(corner, z, a.x, a.y), width, height, poses, band)) return z;
  }
  return 1;
}

// ── A frame's mode ──────────────────────────────────────────────────────────

export type NarratorModeKind = NarratorMomentKind;

/** What the figure is at a frame: its canvas (before a punch, which `zoom` applies to the scene and to him together), and a move's or an action's squash, shut eyes, shift and lean. */
export interface ModeFrame {
  kind: NarratorModeKind;
  box: NarratorCanvas;
  /** The frame's punch-in: scale `z` about (x, y) px; the shake's lift `dy` px. */
  zoom?: { z: number; x: number; y: number; dy: number };
  /** A squash about his soles (a change of size and place, a hop's landing), or NO_SQUASH. */
  squash: RigSquash;
  /** How far a change shuts his eyes (0 open, 1 shut). */
  eyes: number;
  /** A shift (px): a slide from the left edge (dx), a rise from the frame's foot or a drop out of it, a hop (dy, positive down). */
  dx: number;
  dy: number;
  /** A lean (degrees, + into the picture) about his soles' x and `pivotY` (px; null: his soles). */
  deg: number;
  pivotY: number | null;
}

/** The punch's shake after its cut (px of the frame's height per frame): the frame lands with a small bounce. */
export const PUNCH_SHAKE = [-0.006, 0.004, -0.002] as const;

/**
 * How far a rise overshoots (the back ease's s): a pop-up stands whole, so it lands with a full bounce; a rise to a
 * presenter beat settles gently; his corner bleeds off the frame's foot (SW-031), so its rise settles gentler still,
 * keeping his shoes below the foot.
 */
export const RISE_OVERSHOOT = { pop: 1.7, rise: 1.0, corner: 0.7 } as const;

/** The moves' lengths (frames at 30 fps; scaled to the spec's rate) and leans (degrees). */
export const MOVES = {
  /** rise: slower than a pop-up's riseFrames. */
  riseFrames: 14,
  /** slide-in: from past the left edge, leaning back as he comes and settling forward. */
  slideFrames: 10,
  slideLean: -6,
  /** slide-out, and his corner's slide out of the way before a slide-in or a peek. */
  slideOutFrames: 8,
  slideOutLean: 4,
  /** peek: in from behind the left edge to PEEK_PLACE's lean. */
  peekFrames: 12,
  /** spring: from one size and place to the other, stretching on the way and settling with a squash. */
  springFrames: 12,
  /** duck: a squash before the drop. */
  duckFrames: 3,
  /** An action's lean comes in and goes out over this many frames. */
  leanFrames: 6,
  /** look, point and lean-in: the lean (degrees; his corner leans 0.6 of it); lean-in sinks a little (a share of his height). */
  lookDeg: 3,
  pointDeg: 4,
  leanInDeg: 6,
  leanInSink: 0.01,
  cornerLean: 0.6,
  /** hop: anticipation, air and landing frames; its height a share of his. */
  hopFrames: [3, 8, 3],
  hopHeight: 0.06,
  /** shrug: two lifts of his shoulders over shrugFrames, a share of his height. */
  shrugFrames: 16,
  shrugLift: 0.02,
  /** bob: a dip and a small overshoot back, a share of his height. */
  bobFrames: 14,
  bobDip: 0.03,
} as const;

/** A rise from the frame's foot: the share of the way still to go at each of n frames (an overshoot past rest, then back). */
export const riseCurve = (n: number = NARRATOR_MODES.riseFrames, s: number = RISE_OVERSHOOT.pop): number[] => Array.from({ length: n }, (_, k) => {
  const t = (k + 1) / n;
  // An ease out with an overshoot (back): 1 → 0 with a dip below 0 (above rest) before settling.
  const e = 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
  return 1 - e;
});

/** A drop out of the frame: the share of the way gone at each of n frames (an ease in). */
export const dropCurve = (n: number = NARRATOR_MODES.dropFrames): number[] => Array.from({ length: n }, (_, k) => ((k + 1) / n) ** 2);

/** An ease out (cubic) at each of n frames, ending at 1. */
export const easeOutCurve = (n: number): number[] => Array.from({ length: n }, (_, k) => 1 - (1 - (k + 1) / n) ** 3);

/** How far below his place he must go to be out of the frame (px): his antennae's top under the frame's foot. */
export const offFrameDrop = (box: NarratorCanvas, height: number): number => height - (box.top + FIGURE_BOX.y0 * box.unit) + 2 * HALO.widthUnits * box.unit;

/** How far left he must go to be out of the frame (px): his art's right edge and his halo past its left edge. */
export const offFrameLeft = (box: NarratorCanvas): number => box.left + (FIGURE_BOX.x1 + 2 * HALO.widthUnits) * box.unit;

/** A canvas part of the way (t, 0..1) from one to another: a spring's size and place. */
export const lerpCanvas = (a: NarratorCanvas, b: NarratorCanvas, t: number): NarratorCanvas => ({
  left: a.left + (b.left - a.left) * t,
  top: a.top + (b.top - a.top) * t,
  width: a.width + (b.width - a.width) * t,
  height: a.height + (b.height - a.height) * t,
  unit: a.unit + (b.unit - a.unit) * t,
});

export interface ModeInput {
  modes: RenderNarratorModes;
  windows: readonly NarratorWindowFrames[];
  corner: NarratorCanvas;
  width: number;
  height: number;
  fps: number;
  frames: number;
  /** The poses he shows during each moment (from his track): a moment's size gives way to keep the widest of them out of the band. */
  posesIn?: (from: number, to: number) => PresenterPose[];
  band?: ModeBand;
  /** Each frame's corner (placedCorners: narrator.places, KI-743); absent or null: `corner` at every frame. */
  corners?: readonly NarratorCanvas[] | null;
}

/** A moment on the frame clock, with its size and place settled against the band. */
export interface MomentFrames {
  from: number;
  to: number;
  kind: NarratorModeKind;
  box: NarratorCanvas;
  zoom?: { z: number; x: number; y: number };
  /** A held lean about his soles (a peek's). */
  lean: number;
  enter: NarratorEntrance | null;
  exit: NarratorExit | null;
  /** Whether he is on screen (in his corner or another moment) just before it and just after it. */
  onBefore: boolean;
  onAfter: boolean;
  actions: { from: number; to: number; kind: RenderNarratorAction['kind']; toward?: { x: number; y: number } }[];
}

/** Each moment's frames, size and place (the planner measures these; modeFrames draws them). */
export function momentFrames(a: ModeInput): MomentFrames[] {
  const { corner, width: W, height: H } = a;
  const band = a.band ?? DEFAULT_CAPTION_BAND;
  return a.modes.moments.map((m) => {
    const from = msToFrame(m.fromMs, a.fps);
    const to = msToFrame(m.toMs, a.fps);
    const w = a.windows.find((x) => from >= x.from && to <= x.to);
    const edges = narratorMomentEdges(m);
    const base = { from, to, lean: 0, ...edges, onBefore: !!w && from > w.from, onAfter: !!w && to < w.to, actions: (m.actions ?? []).map((x) => ({ from: msToFrame(x.fromMs, a.fps), to: msToFrame(x.toMs, a.fps), kind: x.kind, ...(x.toward ? { toward: x.toward } : {}) })) };
    const poses = a.posesIn?.(from, to) ?? ALL_POSES;
    if (m.kind === 'punch') {
      const z = punchZoom(m.zoom ?? 1.2, corner, W, H, poses, band);
      return { ...base, kind: m.kind, box: corner, zoom: { z, ...punchAnchor(corner, z, W, H) } };
    }
    if (m.kind === 'corner') return { ...base, kind: m.kind, box: corner };
    const place: StandingPlace = m.kind === 'peek' ? { ...PEEK_PLACE, ...(m.faceX !== undefined ? { faceX: m.faceX } : {}) } : { faceX: m.faceX ?? MODE_ROOM.face };
    const h = standingHeight(m.height ?? 0.7, W, H, poses, band, place);
    return { ...base, kind: m.kind, box: standingBox(h, W, H, place), lean: place.lean ?? 0 };
  });
}

/**
 * A moment's moves as modeFrames draws them, each [first, end) on the frame clock: his corner's anticipation dip or its
 * slide out of the way before he comes in, his way in, his way out, and his corner's way back after it. A cut (a
 * punch's) is a move of no length at its frame, and a punch's shake follows its cut in. Each move is its own span: his
 * corner's slide out and his slide in meet at the moment's first frame, two spans touching there. The planner keeps
 * every one clear of the picture's cuts (KI-852): the picture changing while he moves reads as a jolt.
 */
export function momentMoves(m: Pick<MomentFrames, 'kind' | 'from' | 'to' | 'enter' | 'exit' | 'onBefore' | 'onAfter'>, fps: number): [number, number][] {
  const fr = (n: number) => Math.max(1, Math.round((n * fps) / 30));
  const { from, to } = m;
  const out: [number, number][] = [];
  const within = (a: number, b: number): [number, number] => [a, Math.min(b, to)];
  if (m.enter === 'pop-up' || m.enter === 'rise') {
    if (m.onBefore) out.push([from - RIG_CHANGES.pose.lead, from]);
    out.push(within(from, from + (m.enter === 'pop-up' ? NARRATOR_MODES.riseFrames : fr(MOVES.riseFrames))));
  }
  if (m.enter === 'slide-in' || m.enter === 'peek') {
    if (m.onBefore) out.push([from - fr(MOVES.slideOutFrames), from]);
    // The slide and its settle, two frames past it.
    out.push(within(from, from + fr(m.enter === 'peek' ? MOVES.peekFrames : MOVES.slideFrames) + 2));
  }
  if (m.enter === 'spring' && m.onBefore) out.push([from, from + Math.min(fr(MOVES.springFrames), to - from)]);
  if (m.enter === 'cut') out.push([from, from]);
  if (m.kind === 'punch') out.push(within(from, from + PUNCH_SHAKE.length));
  if (m.exit === 'drop' || m.exit === 'duck') {
    const n = fr(m.exit === 'duck' ? NARRATOR_MODES.dropFrames - 1 : NARRATOR_MODES.dropFrames);
    out.push([to - n - (m.exit === 'duck' ? fr(MOVES.duckFrames) : 0), to]);
    if (m.onAfter) out.push([to, to + NARRATOR_MODES.riseFrames]);
  }
  if (m.exit === 'slide-out') {
    out.push([to - fr(MOVES.slideOutFrames), to]);
    if (m.onAfter) out.push([to, to + fr(MOVES.slideFrames) + 2]);
  }
  if (m.exit === 'spring' && m.onAfter) out.push([to - Math.min(fr(MOVES.springFrames), to - from), to]);
  if (m.exit === 'cut') out.push([to, to]);
  return out;
}

/**
 * Every frame's mode (index: the video's frame). Outside a moment he is in his corner. A moment's entrance and exit
 * (narratorMomentEdges) move him: a pop-up or a rise from the frame's foot (from his corner, after its anticipation
 * dip), a slide-in or a peek from past the left edge (his corner sliding out of the way first), a spring between two
 * sizes and places on screen (stretching on the way, settling with a squash), a drop or a duck out of the frame's foot
 * or a slide-out past its left edge (his corner coming back the same way), a cut. A punch cuts in and out with a small
 * shake. Actions add a lean (about his waist, the band's top: his art below it moves left, never into the band), a
 * hop, a shrug or a bob. With modes.returns 'pop' a window after a run away starts with him rising and one before a
 * run away ends with him dropping, unless a moment at that edge has its own move. His corner is each frame's own
 * (a.corners: narrator.places), a corner moment's too; a punch draws him in his own corner.
 */
export function modeFrames(a: ModeInput): ModeFrame[] {
  const { corner, width: W, height: H, fps } = a;
  const band = a.band ?? DEFAULT_CAPTION_BAND;
  const fr = (n: number) => Math.max(1, Math.round((n * fps) / 30));
  const moments = momentFrames(a);
  const cornerAt = (f: number): NarratorCanvas => a.corners?.[f] ?? corner;
  const out: ModeFrame[] = Array.from({ length: a.frames }, (_, f) => ({ kind: 'corner' as const, box: cornerAt(f), squash: NO_SQUASH, eyes: 0, dx: 0, dy: 0, deg: 0, pivotY: null }));
  const set = (f: number, v: Partial<ModeFrame>) => {
    if (f >= 0 && f < out.length) out[f] = { ...out[f]!, ...v };
  };
  for (const m of moments) {
    for (let f = m.from; f < m.to; f++) set(f, { kind: m.kind, box: m.kind === 'corner' ? cornerAt(f) : m.box, deg: m.lean, ...(m.zoom ? { zoom: { ...m.zoom, dy: 0 } } : {}) });
    if (m.kind === 'punch' && m.zoom) PUNCH_SHAKE.forEach((s, k) => m.from + k < m.to && set(m.from + k, { zoom: { ...m.zoom!, dy: s * H } }));
  }
  const P = RIG_CHANGES.pose;
  /** His corner's anticipation before he leaves it by the frame's foot: the dip's first frames, eyes closing. */
  const anticipate = (f: number) => P.dip.slice(0, P.lead).forEach((d, k) => set(f - P.lead + k, { squash: squashOf(d), eyes: P.eyes[k]! }));
  const rise = (from: number, to: number, box: NarratorCanvas, n: number, s: number, stretch: boolean) => {
    const drop = offFrameDrop(box, H);
    riseCurve(n, s).forEach((r, k) => from + k < to && set(from + k, { dy: r * drop, ...(stretch && r > 0.05 ? { squash: squashOf(-0.03) } : {}) }));
  };
  const drop = (to: number, box: NarratorCanvas, n: number = fr(NARRATOR_MODES.dropFrames)) => dropCurve(n).forEach((d, k) => set(to - n + k, { dy: d * offFrameDrop(box, H) }));
  const slideIn = (from: number, to: number, box: NarratorCanvas, n: number, lean: number, held: number) => {
    const off = offFrameLeft(box);
    easeOutCurve(n).forEach((e, k) => from + k < to && set(from + k, { dx: -(1 - e) * off, deg: held + lean * (1 - e) }));
    // The settle: a small swing past his lean and back.
    [0.25, -0.1].forEach((v, k) => from + n + k < to && set(from + n + k, { deg: held - lean * v }));
  };
  const slideOut = (to: number, box: NarratorCanvas, n: number, held: number) => {
    const off = offFrameLeft(box);
    dropCurve(n).forEach((d, k) => set(to - n + k, { dx: -d * off, deg: held + MOVES.slideOutLean * d }));
  };
  const spring = (from: number, n: number, a0: NarratorCanvas, b0: NarratorCanvas, deg0: number, deg1: number) => {
    // His art's reach into the captions' band (px; 0 or less: clear) in the pose a frame shows, under the move's lean.
    const lean = Math.max(deg0, deg1, 0);
    const into = (box: NarratorCanvas, f: number) =>
      artRightBelow(box, band.y0 * H, a.posesIn?.(f, f + 1) ?? ALL_POSES, lean ? { deg: lean, pivotY: box.top + FIGURE_BOX.y1 * box.unit } : undefined) - (band.x0 - MODE_ROOM.gap) * W;
    easeOutCurve(n).forEach((e, k) => {
      const t = (k + 1) / n;
      // Stretched on the way (most at the middle), a squash on landing.
      const sq = t < 0.75 ? -0.05 * Math.sin((Math.PI * t) / 0.75) : 0.05 * Math.sin((Math.PI * (t - 0.75)) / 0.25);
      // Each size keeps his art out of the band where he stands, not on the way between two: a hand held out low in
      // his corner and high where he stands large passes the band's corner (KI-799). A frame on the way keeps as far
      // left as takes its art out again (and half a px), never further than its two ends keep out themselves.
      const way = lerpCanvas(a0, b0, e);
      const f = from + k;
      const over = into(way, f) - Math.max(0, into(a0, f), into(b0, f));
      set(f, { box: over > 0 ? { ...way, left: way.left - over - 0.5 } : way, squash: squashOf(sq), deg: deg0 + (deg1 - deg0) * e });
    });
  };
  for (const m of moments) {
    // A corner moment's own place at its first and last frames (narrator.places); any other moment's box.
    const first = m.kind === 'corner' ? cornerAt(m.from) : m.box;
    const last = m.kind === 'corner' ? cornerAt(m.to - 1) : m.box;
    const before = out[m.from - 1]?.box ?? corner;
    // ── The entrance.
    if (m.enter === 'pop-up' || m.enter === 'rise') {
      if (m.onBefore) anticipate(m.from);
      const pop = m.enter === 'pop-up';
      rise(m.from, m.to, first, pop ? NARRATOR_MODES.riseFrames : fr(MOVES.riseFrames), m.kind === 'corner' ? RISE_OVERSHOOT.corner : pop ? RISE_OVERSHOOT.pop : RISE_OVERSHOOT.rise, m.kind !== 'corner');
    }
    if (m.enter === 'slide-in' || m.enter === 'peek') {
      if (m.onBefore) slideOut(m.from, before, fr(MOVES.slideOutFrames), 0);
      slideIn(m.from, m.to, first, fr(m.enter === 'peek' ? MOVES.peekFrames : MOVES.slideFrames), m.enter === 'peek' ? -m.lean : MOVES.slideLean, m.lean);
    }
    if (m.enter === 'spring' && m.onBefore) spring(m.from, Math.min(fr(MOVES.springFrames), m.to - m.from), before, first, out[m.from - 1]?.deg ?? 0, m.lean);
    // ── The exit (and his corner coming back the same way when the window goes on).
    const after = m.onAfter ? (out[m.to]?.box ?? corner) : corner;
    if (m.exit === 'drop' || m.exit === 'duck') {
      const n = fr(m.exit === 'duck' ? NARRATOR_MODES.dropFrames - 1 : NARRATOR_MODES.dropFrames);
      if (m.exit === 'duck') {
        const d = fr(MOVES.duckFrames);
        for (let k = 0; k < d; k++) set(m.to - n - d + k, { squash: squashOf(0.08 * Math.sin((Math.PI * (k + 1)) / (d + 1))), eyes: 0.5 });
      }
      drop(m.to, last, n);
      if (m.onAfter) rise(m.to, a.frames, after, NARRATOR_MODES.riseFrames, RISE_OVERSHOOT.corner, false);
    }
    if (m.exit === 'slide-out') {
      slideOut(m.to, last, fr(MOVES.slideOutFrames), m.lean);
      if (m.onAfter) slideIn(m.to, a.frames, after, fr(MOVES.slideFrames), MOVES.slideLean, 0);
    }
    if (m.exit === 'spring' && m.onAfter) {
      const n = Math.min(fr(MOVES.springFrames), m.to - m.from);
      spring(m.to - n, n, last, after, m.lean, 0);
    }
  }
  if (a.modes.returns === 'pop') {
    a.windows.forEach((w, j) => {
      const prev = a.windows[j - 1];
      const next = a.windows[j + 1];
      const own = (f: number) => moments.find((m) => f >= m.from && f < m.to);
      const first = own(w.from);
      const last = own(w.to - 1);
      if (w.from > 0 && !(prev && prev.to === w.from) && !(first && first.from === w.from && first.enter)) rise(w.from, w.to, out[w.from]!.box, NARRATOR_MODES.riseFrames, RISE_OVERSHOOT.corner, false);
      // A window that ends in his corner drops him out; a moment's own exit says how it leaves.
      if (w.to < a.frames && !(next && next.from === w.to) && !(last && last.to === w.to && last.exit)) drop(w.to, out[w.to - 1]!.box);
    });
  }
  // ── His actions in place: added to the frame's move; a lean is about his waist (the band's top).
  const waist = band.y0 * H;
  for (const m of moments) {
    for (const x of m.actions) {
      const n = x.to - x.from;
      const k = m.kind === 'corner' ? MOVES.cornerLean : 1;
      const tall = (FIGURE_BOX.y1 - FIGURE_BOX.y0) * m.box.unit;
      for (let f = x.from; f < x.to; f++) {
        const cur = out[f];
        if (!cur) continue;
        const i = f - x.from;
        if (x.kind === 'look' || x.kind === 'point' || x.kind === 'lean-in') {
          // Never on a frame a move leans him already.
          if (cur.deg !== m.lean) continue;
          const L = fr(MOVES.leanFrames);
          const env = Math.min(1, (i + 1) / L, (n - i) / L);
          const e = env * env * (3 - 2 * env);
          const deg = (x.kind === 'look' ? MOVES.lookDeg : x.kind === 'point' ? MOVES.pointDeg : MOVES.leanInDeg) * k;
          set(f, { deg: cur.deg + deg * e, pivotY: waist, ...(x.kind === 'lean-in' ? { dy: cur.dy + MOVES.leanInSink * tall * e } : {}) });
        }
        if (x.kind === 'hop') {
          const [a0, a1, a2] = MOVES.hopFrames.map(fr) as [number, number, number];
          if (i < a0) set(f, { squash: squashOf(0.06 * Math.sin((Math.PI * (i + 1)) / (a0 + 1))) });
          else if (i < a0 + a1) {
            const t = (i - a0 + 1) / (a1 + 1);
            set(f, { dy: cur.dy - MOVES.hopHeight * tall * Math.sin(Math.PI * t), squash: squashOf(t < 0.5 ? -0.04 : -0.02) });
          } else if (i < a0 + a1 + a2) set(f, { squash: squashOf(0.05 * Math.sin((Math.PI * (i - a0 - a1 + 1)) / (a2 + 1))) });
        }
        if (x.kind === 'shrug') {
          const S = fr(MOVES.shrugFrames);
          if (i < S) set(f, { dy: cur.dy - MOVES.shrugLift * tall * Math.abs(Math.sin((2 * Math.PI * (i + 1)) / S)) });
        }
        if (x.kind === 'bob') {
          const B = fr(MOVES.bobFrames);
          if (i < B) {
            const t = (i + 1) / B;
            const v = t < 0.75 ? Math.sin((Math.PI * t) / 0.75) : -0.2 * Math.sin((Math.PI * (t - 0.75)) / 0.25);
            set(f, { dy: cur.dy + MOVES.bobDip * tall * v, squash: squashOf(0.04 * Math.max(0, v)) });
          }
        }
      }
    }
  }
  return out;
}

/** The poses a track's beats (frame clock) show over frames from .. to − 1: a moment's size gives way to keep the widest out of the band. */
export const posesOver = (beats: readonly { from: number; pose: PresenterPose }[], from: number, to: number): PresenterPose[] => {
  const out = new Set<PresenterPose>();
  beats.forEach((b, i) => {
    const end = beats[i + 1]?.from ?? Infinity;
    if (b.from < to && end > from) out.add(b.pose);
  });
  return [...out];
};

/** The punch's transform of what it scales (the scenes and the narrator together), or none. */
export const punchStyle = (m: ModeFrame | undefined): { transform: string; transformOrigin: string } | undefined =>
  m?.zoom ? { transform: `translate(0px, ${m.zoom.dy.toFixed(2)}px) scale(${m.zoom.z.toFixed(4)})`, transformOrigin: `${m.zoom.x.toFixed(2)}px ${m.zoom.y.toFixed(2)}px` } : undefined;

/** The move's and the action's transform of his figure at a frame (a shift, then a lean about his soles' x and the pivot), or none. */
export const moveStyle = (m: ModeFrame): { transform: string; transformOrigin: string } | undefined => {
  if (!m.dx && !m.dy && !m.deg) return undefined;
  const o = solesOf(m.box);
  return { transform: `translate(${m.dx.toFixed(2)}px, ${m.dy.toFixed(2)}px) rotate(${m.deg.toFixed(3)}deg)`, transformOrigin: `${o.x.toFixed(2)}px ${(m.pivotY ?? o.y).toFixed(2)}px` };
};

/** The figure box's soles (px) of a canvas: where a change's squash pivots. */
export const solesOf = (box: NarratorCanvas) => ({ x: box.left + ((FIGURE_BOX.x0 + FIGURE_BOX.x1) / 2) * box.unit, y: box.top + FIGURE_BOX.y1 * box.unit });

/** His canvas as the frame shows it: a punch's zoom applied (the planner's and the checks' measure). */
export const punchedBox = (m: Pick<ModeFrame, 'box' | 'zoom'>): NarratorCanvas => (m.zoom ? zoomedCanvas(m.box, m.zoom.z, m.zoom.x, m.zoom.y) : m.box);

/** A scene's honesty label (a stage's or a painted scene's corner tag, which the scene draws itself); null: none. */
export const sceneLabelOf = (scene: RenderScene): { text: string; tag: boolean } | null => {
  if (scene.template === 'stage' && scene.params.label) return { text: scene.params.label, tag: scene.params.labelStyle === 'tag' };
  if (scene.template === 'painted' && scene.params.label) return { text: scene.params.label, tag: false };
  return null;
};

/** The scene without the label sceneLabelOf reads: with a punch the label is drawn above it instead, in the same place, so a punch never moves it. */
export const withoutLabel = (scene: RenderScene): RenderScene => {
  if (!sceneLabelOf(scene)) return scene;
  const { label: _label, labelStyle: _style, ...params } = scene.params as { label?: string; labelStyle?: string };
  return { ...scene, params } as RenderScene;
};

/** His living motion's bounds in a mode: his corner's, scaled to the mode's size (the lean's angles kept: the band's room holds it). */
export const modeLimits = (corner: BodyLimits, cornerBox: NarratorCanvas, box: NarratorCanvas): BodyLimits => {
  if (box === cornerBox) return corner;
  const k = box.unit / cornerBox.unit;
  return { ...corner, up: corner.up * k, down: corner.down * k, half: corner.half * k, bobPx: corner.bobPx * k, settlePx: corner.settlePx * k };
};

/** The shares of a video's frames in each mode, and away (no window): the rhythm's measure (a corner moment counts as his corner). */
export function modeShares(frames: readonly ModeFrame[], windows: readonly NarratorWindowFrames[]): Record<NarratorModeKind | 'away', number> {
  const n = frames.length || 1;
  const count: Record<NarratorModeKind | 'away', number> = { corner: 0, presenter: 0, pop: 0, peek: 0, punch: 0, away: 0 };
  frames.forEach((m, f) => {
    if (!windows.some((w) => f >= w.from && f < w.to)) count.away++;
    else count[m.kind]++;
  });
  return { corner: count.corner / n, presenter: count.presenter / n, pop: count.pop / n, peek: count.peek / n, punch: count.punch / n, away: count.away / n };
}
