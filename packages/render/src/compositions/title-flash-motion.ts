import type { TitleFlashActor, TitleFlashEntrance, TitleFlashProp, TitleFlashWord } from '@docengine/core';

/**
 * The title flash's motion (an episode's COLD_OPEN with style TITLE_FLASH),
 * as pure functions of the frame, so a frame always draws the same and the
 * timing can be tested without a browser. Every time is a frame of the scene
 * at its fps; positions are px of the frame.
 *
 * A word's entrance plays over the frames before its landing frame (its
 * spoken onset), so the hit falls on the word as it is heard; then it
 * overshoots and settles. The people bob where they stand, then run off: a
 * crouch, a lean, a fast bounce and an accelerating dash out of the frame.
 */
export const TITLE_FLASH_MOTION = {
  /** Frames a word's entrance takes to reach its place (it lands on its spoken onset). */
  approachFrames: 4,
  /** Frames the overshoot takes to settle after it lands. */
  settleFrames: 9,
  /** A slam starts this many times its size. */
  slamFrom: 1.7,
  /** The squash on a slam's landing (scale x up, y down). */
  slamSquash: 0.16,
  /** How far (of the frame's width) a slide starts off its place. */
  slideFrom: 0.55,
  /** How far (of the frame's height) a drop starts above its place. */
  dropFrom: 0.45,
  /** A slam shakes the frame for this many frames. */
  shakeFrames: 6,
  /** An actor's entrance (frames), and its idle bob (px at 1080, period in frames). */
  enterFrames: 10,
  bobPx: 5,
  bobPeriod: 26,
  /** The run: a crouch before it, the stride's period, the bounce (of the sprite's height), the lean (degrees). */
  crouchFrames: 3,
  strideFrames: 5,
  strideLift: 0.07,
  leanDeg: 9,
  /** px per frame² of the dash, at 1080 (it leaves a 1920 frame from its middle in about 18 frames). */
  dashAccel: 6,
  dashStart: 14,
  /** A prop's drop: frames to fall, and its bounce. */
  propFallFrames: 6,
} as const;

const M = TITLE_FLASH_MOTION;

/** ms → the scene's frame (the spec's rounding). */
export const frameOf = (ms: number, fps: number) => Math.round((ms * fps) / 1000);

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
/** No negative zero (a frame's numbers compare and print as 0). */
const z = (x: number) => (x === 0 ? 0 : x);
const easeIn = (t: number) => t * t * t;
const easeOutBack = (t: number, s = 1.9) => {
  const x = t - 1;
  return 1 + (s + 1) * x * x * x + s * x * x;
};

/** A damped spring's overshoot after a landing: 0 at the landing frame, decaying to 0 by `settle` frames (amplitude 1 at its first peak). */
export const overshoot = (framesAfter: number, settle: number = M.settleFrames): number => {
  if (framesAfter <= 0 || framesAfter >= settle) return 0;
  const t = framesAfter / settle;
  return Math.sin(t * Math.PI * 2.2) * Math.exp(-3.2 * t);
};

/** A word as drawn at a frame: hidden before its entrance starts; then its offset (px), scale, squash and opacity. */
export interface WordState {
  visible: boolean;
  dx: number;
  dy: number;
  scale: number;
  /** scaleX = scale·(1 + squash), scaleY = scale·(1 − squash). */
  squash: number;
  opacity: number;
  /** Fully at rest in its place. */
  settled: boolean;
}

const HIDDEN: WordState = { visible: false, dx: 0, dy: 0, scale: 1, squash: 0, opacity: 0, settled: false };

/** The frame a word starts to enter (its landing frame less the approach). */
export const wordStartFrame = (word: Pick<TitleFlashWord, 'atMs'>, fps: number) => frameOf(word.atMs, fps) - M.approachFrames;

/** A word's state at a frame (`width` and `height`: the frame's size, px). */
export function wordState(word: Pick<TitleFlashWord, 'atMs' | 'entrance'>, frame: number, fps: number, width: number, height: number): WordState {
  const land = frameOf(word.atMs, fps);
  const start = land - M.approachFrames;
  if (frame < start) return HIDDEN;
  const after = frame - land;
  if (after >= M.settleFrames) return { visible: true, dx: 0, dy: 0, scale: 1, squash: 0, opacity: 1, settled: true };
  const approach = clamp01((frame - start) / M.approachFrames);
  const o = overshoot(after);
  const opacity = clamp01((frame - start + 1) / 2);
  const e: TitleFlashEntrance = word.entrance;
  if (after < 0) {
    // On its way in.
    if (e === 'slam') return { visible: true, dx: 0, dy: 0, scale: M.slamFrom + (1 - M.slamFrom) * easeIn(approach), squash: 0, opacity, settled: false };
    if (e === 'pop') return { visible: true, dx: 0, dy: 0, scale: 0.05 + 0.95 * easeOutBack(approach), squash: 0, opacity, settled: false };
    if (e === 'drop') return { visible: true, dx: 0, dy: -M.dropFrom * height * (1 - easeIn(approach)), scale: 1, squash: 0, opacity, settled: false };
    const side = e === 'slide-left' ? -1 : 1;
    return { visible: true, dx: side * M.slideFrom * width * (1 - easeIn(approach)), dy: 0, scale: 1, squash: 0, opacity, settled: false };
  }
  // Landed: the overshoot.
  if (e === 'slam') return { visible: true, dx: 0, dy: 0, scale: 1, squash: M.slamSquash * (after === 0 ? 1 : o), opacity: 1, settled: false };
  if (e === 'pop') return { visible: true, dx: 0, dy: 0, scale: 1 + 0.12 * o, squash: 0, opacity: 1, settled: false };
  if (e === 'drop') return { visible: true, dx: 0, dy: z(-0.04 * height * o), scale: 1, squash: z(0.1 * Math.max(0, -o)), opacity: 1, settled: false };
  const side = e === 'slide-left' ? -1 : 1;
  return { visible: true, dx: z(-side * 0.04 * width * o), dy: 0, scale: 1, squash: 0, opacity: 1, settled: false };
}

/** A word's box at rest (px), and the point it grows from as fractions of the box (its scale's origin). */
export interface WordBox {
  left: number;
  top: number;
  width: number;
  height: number;
  originX: number;
  originY: number;
}

/** Where a word grows from: its capitals' top (so it never grows over the line above), and its left edge when a word stands before it on its line (so it never grows over that word). */
export const wordOrigin = (afterAWord: boolean): { originX: number; originY: number } => ({ originX: afterAWord ? 0 : 0.5, originY: 0.15 });

/**
 * The largest scale a word may be drawn at so that, grown from its origin, it stays `margin` (of the frame's width
 * and height) inside every edge of the frame: a slam starts at slamFrom times its size, and a line as wide as the
 * block would leave the frame at that size. Never less than 1 (at rest a word is laid out inside the block).
 */
export function fitScale(b: WordBox, width: number, height: number, margin = 0.02): number {
  const mx = margin * width;
  const my = margin * height;
  const ox = b.originX * b.width;
  const oy = b.originY * b.height;
  const limits: number[] = [];
  if (ox > 0) limits.push((b.left + ox - mx) / ox);
  if (b.width - ox > 0) limits.push((width - mx - b.left - ox) / (b.width - ox));
  if (oy > 0) limits.push((b.top + oy - my) / oy);
  if (b.height - oy > 0) limits.push((height - my - b.top - oy) / (b.height - oy));
  return Math.max(1, Math.min(Number.POSITIVE_INFINITY, ...limits));
}

/** The frame's shake (px at 1080 times `u`) from the slams that landed in the last few frames: decaying, deterministic. */
export function shakeAt(slamFrames: readonly number[], frame: number, px: number): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const f of slamFrames) {
    const k = frame - f;
    if (k < 0 || k >= M.shakeFrames) continue;
    const a = px * (1 - k / M.shakeFrames);
    x += a * Math.sin(f * 12.9898 + k * 2.1);
    y += a * Math.cos(f * 78.233 + k * 1.7);
  }
  return { x, y };
}

/** An actor as drawn at a frame: hidden before it enters and once it is out of the frame. */
export interface ActorState {
  visible: boolean;
  /** Feet (px). */
  x: number;
  y: number;
  /** Degrees, + leans to the right. */
  tilt: number;
  scaleX: number;
  scaleY: number;
  /** Which sprite: standing, or the run. */
  pose: 'stand' | 'run';
  /** Mirror the sprite. */
  flip: boolean;
}

/** An actor's state at a frame (`u`: a design px; `width`, `height`: the frame's size). */
export function actorState(a: Pick<TitleFlashActor, 'x' | 'y' | 'height' | 'enter' | 'runOff' | 'flip'>, frame: number, fps: number, width: number, height: number, u: number): ActorState {
  const enter = frameOf(a.enter.atMs, fps);
  if (frame < enter) return { visible: false, x: 0, y: 0, tilt: 0, scaleX: 1, scaleY: 1, pose: 'stand', flip: a.flip };
  const h = a.height * height;
  let x = a.x * width;
  let y = a.y * height;
  const k = frame - enter;
  // The entrance: up from below the floor, or in from a side, overshooting into place.
  if (k < M.enterFrames) {
    const t = easeOutBack(clamp01((k + 1) / M.enterFrames), 1.6);
    if (a.enter.from === 'bottom') y += (1 - t) * h * 1.05;
    else x += (a.enter.from === 'left' ? -1 : 1) * (1 - t) * (a.x * width + h);
  }
  const run = frameOf(a.runOff.atMs, fps);
  const bob = Math.sin(((frame - enter) / M.bobPeriod) * Math.PI * 2);
  if (frame < run) return { visible: true, x, y: y - Math.max(0, bob) * M.bobPx * u, tilt: bob * 1.2, scaleX: 1, scaleY: 1, pose: 'stand', flip: a.flip };
  const dir = a.runOff.to === 'right' ? 1 : -1;
  const r = frame - run;
  // The crouch: squash down, lean back.
  if (r < M.crouchFrames) {
    const c = Math.sin(((r + 1) / M.crouchFrames) * (Math.PI / 2));
    return { visible: true, x, y, tilt: -dir * 4 * c, scaleX: 1 + 0.08 * c, scaleY: 1 - 0.1 * c, pose: 'stand', flip: a.flip };
  }
  // The dash: the run pose (it faces right unflipped), a bounce each stride, a forward lean, accelerating out.
  const d = r - M.crouchFrames;
  x += dir * (M.dashStart * d + 0.5 * M.dashAccel * d * d) * u;
  const stride = Math.abs(Math.sin((d / M.strideFrames) * Math.PI));
  const out = dir > 0 ? x - h * 0.6 > width : x + h * 0.6 < 0;
  return { visible: !out, x, y: y - stride * M.strideLift * h, tilt: dir * M.leanDeg, scaleX: 1 - 0.04 * stride, scaleY: 1 + 0.04 * stride, pose: 'run', flip: dir < 0 };
}

/** The frame an actor is gone from the frame (its run-off done), for a check that the flash shows it leave. */
export function actorGoneFrame(a: Pick<TitleFlashActor, 'x' | 'y' | 'height' | 'enter' | 'runOff' | 'flip'>, fps: number, width: number, height: number, u: number): number {
  const run = frameOf(a.runOff.atMs, fps);
  for (let f = run; f < run + fps * 3; f++) if (!actorState(a, f, fps, width, height, u).visible) return f;
  return run + fps * 3;
}

/** A prop at a frame: hidden before it drops; then its fall onto the floor and a small bounce. */
export function propState(p: Pick<TitleFlashProp, 'atMs'>, frame: number, fps: number, height: number): { visible: boolean; dy: number; squash: number } {
  const start = frameOf(p.atMs, fps);
  if (frame < start) return { visible: false, dy: 0, squash: 0 };
  const k = frame - start;
  if (k < M.propFallFrames) return { visible: true, dy: -(1 - easeIn((k + 1) / M.propFallFrames)) * 0.5 * height, squash: 0 };
  const o = overshoot(k - M.propFallFrames, 8);
  return { visible: true, dy: -Math.max(0, o) * 0.02 * height, squash: 0.12 * Math.max(0, -o) + (k === M.propFallFrames ? 0.12 : 0) };
}

/** The lines of the title in order, each with its words (index into `words`). */
export function linesOf(words: readonly Pick<TitleFlashWord, 'line'>[]): number[][] {
  const lines = new Map<number, number[]>();
  words.forEach((w, i) => lines.set(w.line, [...(lines.get(w.line) ?? []), i]));
  return [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([, idx]) => idx);
}

/**
 * The stacked block's font size per line: each line as large as fits the block's width (from its measured width at
 * 1 px), at most the block's line cap, then every line scaled down together if the stack is taller than the block.
 * `lineHeight` is a line's height as a multiple of its font size.
 */
export function stackSizes(widthsAt1Px: readonly number[], blockWidth: number, blockHeight: number, maxLinePx: number, lineHeight: number): number[] {
  const sizes = widthsAt1Px.map((w) => Math.min(maxLinePx / lineHeight, w > 0 ? blockWidth / w : maxLinePx / lineHeight));
  const total = sizes.reduce((s, x) => s + x * lineHeight, 0);
  const k = total > blockHeight && total > 0 ? blockHeight / total : 1;
  return sizes.map((s) => s * k);
}
