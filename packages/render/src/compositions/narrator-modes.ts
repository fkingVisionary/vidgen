import { NARRATOR_LAYOUT, NARRATOR_MODES, type PresenterPose, type RenderNarratorModes } from '@docengine/core';
import { FIGURE_BOX, HALO, MASCOT_CANVAS, NO_SQUASH, RIG_CHANGES, type RigSquash, squashOf } from './mascot-rig.ts';
import { type BodyLimits, HEAD_REACH } from './narrator-motion.ts';
import type { NarratorCanvas, NarratorWindowFrames } from './narrator-overlay.tsx';
import { msToFrame } from './timing.ts';

/**
 * His modes inside a story (NARR-2, a prototype for the owner to choose from: docs/design/NARRATOR_MODES.md), pure.
 * spec.narrator.modes puts him out of his corner for a moment of a window: a presenter beat (he steps in large on the
 * left), a punch (the frame punches in toward his corner) or a pop (he springs up large from the frame's foot). He
 * changes size and place with the pose change's squash (SW-034), a cut, a rise or a drop: never a fade.
 *
 * Every size here keeps his art (with the sticker halo and the living lean) out of the captions' band, which every
 * mode leaves where it is, and his head under the scenes' honesty label. The band is CAPS-1's to fix; until then this
 * module assumes ASSUMED_CAPTION_BAND.
 */

/** The captions' band this prototype assumes (frame fractions): centred, clear of his corner (x ≥ 0.242), two lines with a baseline at most 0.9 of the height. CAPS-1 fixes the real one. */
export const ASSUMED_CAPTION_BAND = { x0: 0.25, x1: 0.75, y0: 0.74, y1: 0.95 } as const;
export type CaptionBand = { x0: number; x1: number; y0: number; y1: number };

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
export const MODE_ROOM = { units: Math.ceil(2 * HALO.widthUnits) + 30, face: 0.008, gap: 0.005, label: 0.01 } as const;

/**
 * The foot of a scene's honesty label in the top-left corner, in design px of 1080 lines: SceneLabel's tag
 * (parts.tsx: top 46, its padding twice and one 36 px line at 1.15). The label is required and never covered; a
 * standing mode's head stays under it, and a punch leaves it where it is (narrator-modes.tsx draws it over the punch).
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

/**
 * His canvas standing whole at `height` of the frame's height, soles on the full-frame presenter's floor
 * (NARRATOR_LAYOUT.soles), his face (and his antennae, HEAD_REACH, under the largest nod) MODE_ROOM.face of the width
 * from the frame's left edge: the side of his casing may pass it, his face never does.
 */
export function standingBox(height: number, width: number, frameHeight: number): NarratorCanvas {
  const unit = (height * frameHeight) / (FIGURE_BOX.y1 - FIGURE_BOX.y0);
  return {
    left: MODE_ROOM.face * width - HEAD_REACH.x0 * unit,
    top: NARRATOR_LAYOUT.soles * frameHeight - FIGURE_BOX.y1 * unit,
    width: MASCOT_CANVAS.width * unit,
    height: MASCOT_CANVAS.height * unit,
    unit,
  };
}

/** The rightmost px his art reaches (with MODE_ROOM.units) in the rows of a canvas that reach below `yPx`, over `poses`; −Infinity: none. */
export function artRightBelow(box: NarratorCanvas, yPx: number, poses: readonly PresenterPose[] = ALL_POSES): number {
  let right = -Infinity;
  for (const pose of poses) {
    ART_RIGHT_ROWS[pose].forEach((r, k) => {
      if (r > 0 && box.top + (k + 1) * ART_ROW_UNITS * box.unit > yPx) right = Math.max(right, box.left + (r + MODE_ROOM.units) * box.unit);
    });
  }
  return right;
}

/** Whether his art keeps out of the captions' band (it lies right of the band's left edge only above the band's top). */
export const clearOfBand = (box: NarratorCanvas, width: number, height: number, poses: readonly PresenterPose[] = ALL_POSES, band: CaptionBand = ASSUMED_CAPTION_BAND): boolean =>
  artRightBelow(box, band.y0 * height, poses) <= (band.x0 - MODE_ROOM.gap) * width;

/** Whether his head (antennae under the largest nod, with the halo) stays under the honesty label's foot. */
export const clearOfLabel = (box: NarratorCanvas, width: number, height: number): boolean =>
  box.top + (HEAD_REACH.y0 - HALO.widthUnits) * box.unit >= LABEL_FOOT_PX * (Math.min(width, height) / 1080) + MODE_ROOM.label * height;

/** The largest standing height, at most `want`, that keeps his art out of the band in every pose given and his head under the label (NARRATOR_MODES.height.min where none does). */
export function standingHeight(want: number, width: number, height: number, poses: readonly PresenterPose[] = ALL_POSES, band: CaptionBand = ASSUMED_CAPTION_BAND): number {
  for (let h = want; h >= NARRATOR_MODES.height.min; h = Math.round((h - 0.005) * 1000) / 1000) {
    const box = standingBox(h, width, height);
    if (clearOfBand(box, width, height, poses, band) && clearOfLabel(box, width, height)) return h;
  }
  return NARRATOR_MODES.height.min;
}

/** A punch's anchor (px): on the frame's foot, as far right as keeps his face MODE_ROOM.face of the width from the left edge after the zoom. */
export const punchAnchor = (corner: NarratorCanvas, zoom: number, width: number, height: number): { x: number; y: number } => {
  const face = corner.left + HEAD_REACH.x0 * corner.unit;
  const m = MODE_ROOM.face * width;
  return { x: zoom > 1 ? (zoom * face - m) / (zoom - 1) : 0, y: height };
};

/** The largest punch, at most `want`, that keeps his art out of the band in the poses given (1: none does). */
export function punchZoom(want: number, corner: NarratorCanvas, width: number, height: number, poses: readonly PresenterPose[] = ALL_POSES, band: CaptionBand = ASSUMED_CAPTION_BAND): number {
  for (let z = want; z > 1; z = Math.round((z - 0.01) * 100) / 100) {
    const a = punchAnchor(corner, z, width, height);
    if (clearOfBand(zoomedCanvas(corner, z, a.x, a.y), width, height, poses, band)) return z;
  }
  return 1;
}

// ── A frame's mode ──────────────────────────────────────────────────────────

export type NarratorModeKind = 'corner' | 'presenter' | 'punch' | 'pop';

/** What the figure is at a frame: its canvas (before a punch, which `zoom` applies to the scene and to him together), and a change's squash, shut eyes and lift. */
export interface ModeFrame {
  kind: NarratorModeKind;
  box: NarratorCanvas;
  /** The frame's punch-in: scale `z` about (x, y) px; the shake's lift `dy` px. */
  zoom?: { z: number; x: number; y: number; dy: number };
  /** A squash about his soles (a change of size and place), or NO_SQUASH. */
  squash: RigSquash;
  /** How far a change shuts his eyes (0 open, 1 shut). */
  eyes: number;
  /** A lift (px, positive down): a rise from the frame's foot or a drop out of it. */
  dy: number;
}

/** The punch's shake after its cut (px of the frame's height per frame): the frame lands with a small bounce. */
export const PUNCH_SHAKE = [-0.006, 0.004, -0.002] as const;

/**
 * How far a rise overshoots (the back ease's s): a pop stands whole, so it lands with a full bounce; his corner bleeds
 * off the frame's foot (SW-031), so its rise settles gently, keeping his shoes below the foot.
 */
export const RISE_OVERSHOOT = { pop: 1.7, corner: 0.7 } as const;

/** A rise from the frame's foot: the share of the way still to go at each of riseFrames frames (an overshoot past rest, then back). */
export const riseCurve = (n: number = NARRATOR_MODES.riseFrames, s: number = RISE_OVERSHOOT.pop): number[] => Array.from({ length: n }, (_, k) => {
  const t = (k + 1) / n;
  // An ease out with an overshoot (back): 1 → 0 with a dip below 0 (above rest) before settling.
  const e = 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
  return 1 - e;
});

/** A drop out of the frame: the share of the way gone at each of dropFrames frames (an ease in). */
export const dropCurve = (n: number = NARRATOR_MODES.dropFrames): number[] => Array.from({ length: n }, (_, k) => ((k + 1) / n) ** 2);

/** How far below his place he must go to be out of the frame (px): his antennae's top under the frame's foot. */
export const offFrameDrop = (box: NarratorCanvas, height: number): number => height - (box.top + FIGURE_BOX.y0 * box.unit) + 2 * HALO.widthUnits * box.unit;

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
  band?: CaptionBand;
}

/** A moment on the frame clock, with its size settled against the band. */
interface MomentFrames {
  from: number;
  to: number;
  kind: Exclude<NarratorModeKind, 'corner'>;
  box: NarratorCanvas;
  zoom?: { z: number; x: number; y: number };
  enter: 'cut' | 'squash';
  exit: 'cut' | 'squash';
}

/**
 * Every frame's mode (index: the video's frame). Outside a moment he is in his corner; a presenter beat with a squash
 * edge dips in the old size and swaps to the new on the dip's low point (RIG_CHANGES.pose's curve and eyes); a pop
 * starts with his corner's anticipation dip, then rises from the frame's foot and ends dropping out of it, his corner
 * rising back; a punch cuts in and out with a small shake. With modes.returns 'pop' a window after a run away starts
 * with him rising, and one before a run away ends with him dropping.
 */
export function modeFrames(a: ModeInput): ModeFrame[] {
  const { corner, width: W, height: H } = a;
  const band = a.band ?? ASSUMED_CAPTION_BAND;
  const moments: MomentFrames[] = a.modes.moments.map((m) => {
    const from = msToFrame(m.fromMs, a.fps);
    const to = msToFrame(m.toMs, a.fps);
    const poses = a.posesIn?.(from, to) ?? ALL_POSES;
    if (m.kind === 'punch') {
      const z = punchZoom(m.zoom ?? 1.2, corner, W, H, poses, band);
      const at = punchAnchor(corner, z, W, H);
      return { from, to, kind: 'punch', box: corner, zoom: { z, ...at }, enter: 'cut', exit: 'cut' };
    }
    const h = standingHeight(m.height ?? 0.7, W, H, poses, band);
    return { from, to, kind: m.kind, box: standingBox(h, W, H), enter: m.kind === 'presenter' ? (m.enter ?? 'cut') : 'squash', exit: m.kind === 'presenter' ? (m.exit ?? 'cut') : 'cut' };
  });
  const out: ModeFrame[] = Array.from({ length: a.frames }, () => ({ kind: 'corner' as const, box: corner, squash: NO_SQUASH, eyes: 0, dy: 0 }));
  const set = (f: number, v: Partial<ModeFrame>) => {
    if (f >= 0 && f < out.length) out[f] = { ...out[f]!, ...v };
  };
  for (const m of moments) {
    for (let f = m.from; f < m.to; f++) set(f, { kind: m.kind, box: m.box, ...(m.zoom ? { zoom: { ...m.zoom, dy: 0 } } : {}) });
    if (m.kind === 'punch' && m.zoom) PUNCH_SHAKE.forEach((s, k) => m.from + k < m.to && set(m.from + k, { zoom: { ...m.zoom!, dy: s * H } }));
  }
  const P = RIG_CHANGES.pose;
  /** A squash cut at frame s: the frames before it dip in their own box, the swap at s and after in the new. */
  const squashAt = (s: number) => P.dip.forEach((d, k) => set(s - P.lead + k, { squash: squashOf(d), eyes: P.eyes[k]! }));
  for (const m of moments) {
    if (m.kind === 'presenter') {
      if (m.enter === 'squash') squashAt(m.from);
      if (m.exit === 'squash') squashAt(m.to);
    }
    if (m.kind === 'pop') {
      // His corner's anticipation (the dip's first frames, eyes closing), then he rises big from the foot.
      P.dip.slice(0, P.lead).forEach((d, k) => set(m.from - P.lead + k, { squash: squashOf(d), eyes: P.eyes[k]! }));
      const drop = offFrameDrop(m.box, H);
      // Stretched while he shoots up, at rest from the overshoot on.
      riseCurve().forEach((r, k) => m.from + k < m.to && set(m.from + k, { dy: r * drop, squash: r > 0.05 ? squashOf(-0.03) : NO_SQUASH }));
      dropCurve().forEach((d, k) => set(m.to - NARRATOR_MODES.dropFrames + k, { dy: d * drop }));
      // His corner rises back.
      const back = offFrameDrop(corner, H);
      riseCurve(undefined, RISE_OVERSHOOT.corner).forEach((r, k) => set(m.to + k, { dy: r * back }));
    }
  }
  if (a.modes.returns === 'pop') {
    a.windows.forEach((w, j) => {
      const prev = a.windows[j - 1];
      const next = a.windows[j + 1];
      const back = offFrameDrop(corner, H);
      if (w.from > 0 && !(prev && prev.to === w.from)) riseCurve(undefined, RISE_OVERSHOOT.corner).forEach((r, k) => w.from + k < w.to && out[w.from + k]!.kind === 'corner' && set(w.from + k, { dy: r * back }));
      if (w.to < a.frames && !(next && next.from === w.to)) dropCurve().forEach((d, k) => set(w.to - NARRATOR_MODES.dropFrames + k, { dy: d * back }));
    });
  }
  return out;
}

/** His living motion's bounds in a mode: his corner's, scaled to the mode's size (the lean's angles kept: the band's room holds it). */
export const modeLimits = (corner: BodyLimits, cornerBox: NarratorCanvas, box: NarratorCanvas): BodyLimits => {
  if (box === cornerBox) return corner;
  const k = box.unit / cornerBox.unit;
  return { ...corner, up: corner.up * k, down: corner.down * k, half: corner.half * k, bobPx: corner.bobPx * k, settlePx: corner.settlePx * k };
};

/** The shares of a video's frames in each mode, and away (no window): the rhythm's measure. */
export function modeShares(frames: readonly ModeFrame[], windows: readonly NarratorWindowFrames[]): Record<NarratorModeKind | 'away', number> {
  const n = frames.length || 1;
  const count = { corner: 0, presenter: 0, punch: 0, pop: 0, away: 0 };
  frames.forEach((m, f) => {
    if (!windows.some((w) => f >= w.from && f < w.to)) count.away++;
    else count[m.kind]++;
  });
  return { corner: count.corner / n, presenter: count.presenter / n, punch: count.punch / n, pop: count.pop / n, away: count.away / n };
}
