import { narratorBleeds, narratorZone, type NarratorSize, type RenderNarratorMotion } from '@docengine/core';
import {
  changeSpan,
  FIGURE_BOX,
  findById,
  HALO,
  isElement,
  PRESENTER_MOTION,
  type PresenterTimeline,
  RIG_CHANGES,
  type RigAmplitudes,
  type RigChange,
  type RigSquash,
  type SvgElement,
} from './mascot-rig.ts';
import { msToFrame } from './timing.ts';

/**
 * The narrator's living motion (SW-031; the owner on the first sample: "the
 * little mascot needs some body movement maybe because it seems a little
 * weird being fully static"). Drawn only for a spec whose narrator carries
 * `motion` (the profile's narrator.motion 'living'); without it he is drawn
 * exactly as before. Pure: no React and no DOM.
 *
 * Restrained, and only the master's own art moved:
 * - a breathing bob: the whole figure rises a few px and comes back, once a
 *   breath, in step with the rig's torso breath (drawn larger);
 * - a gentle sway: a slow lean about his soles, over two periods that never
 *   line up, so it never reads as a loop;
 * - the antennae: the rig's idle sway and spring, drawn larger;
 * - a nod on stressed words: the rig's nod on emphasis (an open mouth after a
 *   quiet stretch), drawn larger, with a small lean into the picture;
 * - a settle where each sentence ends: a small dip and a nod, the sway eased;
 * - a blink every few seconds: the face's #eyes squeezed shut about their
 *   middle over a few frames, on faces whose eyes are filled shapes (the
 *   excited face's outlined arcs do not blink). A change of face or pose
 *   shuts his eyes too (NARR-1, mascot-rig.ts RIG_CHANGES: a blink cut, the
 *   same shape as this blink), and counts as a blink: no blink comes within
 *   blinkClearSec of one.
 *
 * Every value is a function of the frame alone (the spec's sentence ends and
 * mouth levels, and a fixed integer hash for the blinks), so frames render in
 * any order and the same in every tab. The body's lean and lift are clamped so
 * the figure, its rig's reach and its halo stay inside his reserved corner
 * (narratorZone), which the captions keep clear of: he never moves over them.
 * A narrator drawn past the frame's edges (narrator.bleed) leans and dips
 * towards them only as far as keeps his face and antennae (HEAD_REACH) on
 * screen.
 */

export const LIVING_MOTION = {
  /** The rig's amplitudes while living (the presenter's, PRESENTER_MOTION, are a pixel at his size). */
  rig: { nodDeg: 4, antennaDeg: 9, antennaIdleDeg: 4.5, breathScale: 0.016 } satisfies RigAmplitudes,
  /** The breathing bob: the figure rises by this share of its height and back, once a breath (the rig's breathHz). */
  bob: 0.007,
  /** The sway: at most this lean (degrees) about his soles, over two periods (s), the second mixed in at swayMix. */
  swayDeg: 1.1,
  swayPeriodSec: [7.3, 4.3] as const,
  swayMix: 0.35,
  /** A lean into the picture (clockwise: the master faces right) on each nod, at the nod's full lift. */
  stressDeg: 0.8,
  /** The settle at a sentence end: down by this share of the figure's height, a nod of settleNodDeg, the sway eased by settleCalm; rising over settleRiseFrames, gone after settleFrames. */
  settle: 0.006,
  settleNodDeg: 2,
  settleCalm: 0.7,
  settleRiseFrames: 5,
  settleFrames: 27,
  /** A blink: how far shut on each of its frames (1 shut), the eyes' height when shut, the first one, and the gaps between (s). */
  blinkShape: [0.5, 1, 1, 0.55, 0.2] as const,
  blinkShut: 0.1,
  blinkFirstSec: 1.4,
  blinkGapSec: [2.4, 4.8] as const,
  /** No blink comes closer than this (s) to a change of face or pose, which shuts his eyes itself (a blink cut counts as a blink). */
  blinkClearSec: 1,
  /** The share of the corner's room round the figure the motion may use. */
  roomShare: 0.8,
} as const;

// ── The settle and the blinks ───────────────────────────────────────────────

/** A settle's weight k frames after a sentence end: up over settleRiseFrames, down to 0 by settleFrames. */
export const settleShape = (k: number): number => {
  const { settleRiseFrames: r, settleFrames: n } = LIVING_MOTION;
  if (k < 0 || k >= n) return 0;
  if (k < r) return Math.sin(((k + 1) / (r + 1)) * (Math.PI / 2));
  return 0.5 * (1 + Math.cos((Math.PI * (k - r)) / (n - r)));
};

/** A deterministic 0..1 from an integer (a fixed integer hash: the same in every engine). */
export const hash01 = (k: number): number => {
  let x = Math.imul(k + 1, 0x9e3779b1);
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};

/** The frames each blink starts on, over a video of `frames` frames. */
export const blinkStarts = (frames: number, fps: number): number[] => {
  const { blinkFirstSec, blinkGapSec } = LIVING_MOTION;
  const out: number[] = [];
  for (let at = blinkFirstSec * fps, k = 0; at < frames; at += (blinkGapSec[0] + (blinkGapSec[1] - blinkGapSec[0]) * hash01(k)) * fps, k++) out.push(Math.round(at));
  return out;
};

/**
 * The blinks that start on `starts` less those within LIVING_MOTION.blinkClearSec of a change (its frames, from its
 * lead-in to its last): a change shuts his eyes itself, so it counts as a blink and none lands right beside it.
 */
export const blinksClearOf = (starts: readonly number[], changes: readonly RigChange[], fps: number): number[] => {
  const clear = Math.round(LIVING_MOTION.blinkClearSec * fps);
  const last = LIVING_MOTION.blinkShape.length - 1;
  const spans = changes.map(changeSpan);
  return starts.filter((s) => spans.every((c) => s > c.to + clear || s + last < c.from - clear));
};

/** What the living motion reads from the spec, per frame. */
export interface LivingTimeline {
  frames: number;
  fps: number;
  /** The settle's weight at each frame (0..1). */
  settle: Float32Array;
  /** The frames blinks start on, in order (none within blinkClearSec of a change). */
  blinks: number[];
}

/** `changes`: the rig's changes of face and pose on the same clock (rigChanges), which the blinks keep clear of. */
export function livingTimeline(motion: RenderNarratorMotion, frames: number, fps: number, changes: readonly RigChange[] = []): LivingTimeline {
  const settle = new Float32Array(frames);
  for (const ms of motion.sentenceEndsMs) {
    const at = msToFrame(ms, fps);
    for (let k = 0; k < LIVING_MOTION.settleFrames && at + k < frames; k++) if (at + k >= 0) settle[at + k] = Math.max(settle[at + k]!, settleShape(k));
  }
  return { frames, fps, settle, blinks: blinksClearOf(blinkStarts(frames, fps), changes, fps) };
}

/** How far shut his eyes are at a frame (0 open, 1 shut). */
export const blinkAt = (life: Pick<LivingTimeline, 'blinks'>, frame: number): number => {
  let lo = 0;
  let hi = life.blinks.length - 1;
  let start = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (life.blinks[mid]! <= frame) {
      start = life.blinks[mid]!;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return start < 0 ? 0 : (LIVING_MOTION.blinkShape[frame - start] ?? 0);
};

/** The rig's timeline with the settle's nod added to the head (the rig's own nods and antennae already at LIVING_MOTION.rig). */
export const withSettleNods = (tl: PresenterTimeline, life: Pick<LivingTimeline, 'settle'>): PresenterTimeline => ({
  ...tl,
  motion: tl.motion.map((m, f) => {
    const s = life.settle[f] ?? 0;
    return s > 0 ? { ...m, head: m.head + LIVING_MOTION.settleNodDeg * s } : m;
  }),
});

// ── The body ────────────────────────────────────────────────────────────────

/** Where the master canvas sits (px): narrator-overlay.tsx's narratorBox. */
export interface CanvasPlace {
  left: number;
  top: number;
  /** One master unit, px. */
  unit: number;
}

/** The whole figure's move at a frame: a lean (degrees, clockwise) about his soles' centre, then a lift (px, negative up). */
export interface NarratorBody {
  deg: number;
  y: number;
}

/**
 * His face (the screen with its outline, which holds the eyes and the mouth) and his antennae (their tips' outlines),
 * master units, wherever the rig's largest living nod (LIVING_MOTION.rig.nodDeg plus the settle's) and antenna sway
 * and the breath's rise take them (narrator-motion.test.ts measures it on the master). A narrator past the frame's
 * edges keeps it on screen at every frame.
 */
export const HEAD_REACH = { x0: 234, y0: 66, x1: 828, y1: 742 } as const;

/**
 * His art's whole reach on the master canvas, master units, halo excluded: the master and every pose under the
 * living rig's largest nod, antenna sway, arm sway and gesture and breath (narrator-motion.test.ts measures it on the
 * art). The reading pose's question mark reaches x 1037 and y 1 on a nod, the held-out hands of the presenting,
 * investigating and shrugging poses x 981, the shrug's other hand x 22: wider than FIGURE_BOX, which sizes and places
 * him. A narrator past the frame's edges keeps it, halo included, inside his larger corner (core's
 * NARRATOR_FRAMING.reach).
 */
export const ART_REACH = { x0: 20, y0: 0, x1: 1040, y1: 1360 } as const;

/** The pivot of the body's lean (px): the middle of his soles. */
export const bodyOrigin = (box: CanvasPlace): { x: number; y: number } => ({ x: box.left + ((FIGURE_BOX.x0 + FIGURE_BOX.x1) / 2) * box.unit, y: box.top + FIGURE_BOX.y1 * box.unit });

/**
 * The figure's reach (px): FIGURE_BOX (the art, arms, props and antennae included; the larger nods and antennae stay
 * inside it, narrator-motion.test.ts), with `halo` grown by the sticker halo.
 */
export const figureReach = (box: CanvasPlace, halo = true): { x0: number; y0: number; x1: number; y1: number } => {
  const r = halo ? 2 * HALO.widthUnits : 0;
  return { x0: box.left + (FIGURE_BOX.x0 - r) * box.unit, y0: box.top + (FIGURE_BOX.y0 - r) * box.unit, x1: box.left + (FIGURE_BOX.x1 + r) * box.unit, y1: box.top + (FIGURE_BOX.y1 + r) * box.unit };
};

/** His art's whole reach (ART_REACH) in px, with `halo` grown by the sticker halo. */
export const artReach = (box: CanvasPlace, halo = true): { x0: number; y0: number; x1: number; y1: number } => {
  const r = halo ? 2 * HALO.widthUnits : 0;
  return { x0: box.left + (ART_REACH.x0 - r) * box.unit, y0: box.top + (ART_REACH.y0 - r) * box.unit, x1: box.left + (ART_REACH.x1 + r) * box.unit, y1: box.top + (ART_REACH.y1 + r) * box.unit };
};

/**
 * The body's bounds in a frame, from where he stands at rest: the largest lean each way (degrees) and the room above
 * and below him (px). Towards the picture and the captions (right, up) his art's whole reach (ART_REACH), halo
 * included, stays inside his reserved corner, which holds it at every size (SCENE-2: the corner without the settings
 * too); towards the frame's edges (left, down) his figure stays inside the frame, or, for a narrator past those edges
 * (narrator.bleed), his face and antennae (HEAD_REACH) do.
 */
export interface BodyLimits {
  /** The largest lean back (anticlockwise) and into the picture (clockwise), degrees. */
  left: number;
  right: number;
  /** The room above and below him at rest (px); a lean of θ takes `half`·sin|θ| of it. */
  up: number;
  down: number;
  half: number;
  /** The bob's and the settle's full size (px). */
  bobPx: number;
  settlePx: number;
  /** Where he stands (px), which the bounds are measured from: a pose change's squash measures them again (squashedLimits). */
  place: BodyPlace;
}

type PxBox = { x0: number; y0: number; x1: number; y1: number };

/** The points the bounds are measured from (px): his soles' middle, his whole reach, what stays inside the frame's edges, his corner. */
export interface BodyPlace {
  o: { x: number; y: number };
  all: PxBox;
  art: PxBox;
  corner: { x1: number; y0: number };
  height: number;
}

const DEG = 180 / Math.PI;

/** The lean and the room the bounds leave, measured from a place. */
const boundsOf = ({ o, all, art, corner, height }: BodyPlace): Pick<BodyLimits, 'left' | 'right' | 'up' | 'down' | 'half'> => {
  const L = LIVING_MOTION;
  // A lean of θ about the soles moves a point `tall` above them sideways by tall·sinθ.
  const lean = (room: number, tall: number) => DEG * Math.asin(Math.max(0, Math.min(1, (room * L.roomShare) / tall)));
  const most = L.swayDeg + L.stressDeg;
  return {
    left: Math.min(most, lean(art.x0, o.y - art.y0)),
    right: Math.min(most, lean(corner.x1 - all.x1, o.y - all.y0)),
    up: Math.max(0, (all.y0 - corner.y0) * L.roomShare),
    down: Math.max(0, (height - art.y1) * L.roomShare),
    half: Math.max(o.x - all.x0, all.x1 - o.x),
  };
};

export function bodyLimits(box: CanvasPlace, size: NarratorSize, width: number, height: number): BodyLimits {
  const L = LIVING_MOTION;
  const zone = narratorZone(size, width / height);
  const corner = { x1: zone.reserved.x1 * width, y0: zone.reserved.y0 * height };
  const o = bodyOrigin(box);
  const bleeds = narratorBleeds(size);
  // What stays inside his corner: his art's whole reach with the halo; and inside the frame's left and bottom edges: his figure, or past them his face and antennae.
  const all = artReach(box, true);
  const art = bleeds ? headReach(box) : figureReach(box, false);
  const place = { o, all, art, corner, height };
  return {
    ...boundsOf(place),
    bobPx: L.bob * (zone.figure.y1 - zone.figure.y0) * height,
    settlePx: L.settle * (zone.figure.y1 - zone.figure.y0) * height,
    place,
  };
}

/**
 * The bounds while a pose change squashes or stretches him about his soles (mascot-rig.ts RIG_CHANGES, NARR-1): his
 * reach measured squashed, so the squash's widening and the stretch's rise stay inside his corner and the frame too.
 */
export const squashedLimits = (limits: BodyLimits, squash: RigSquash): BodyLimits => {
  if (squash.x === 1 && squash.y === 1) return limits;
  const { o } = limits.place;
  const scaled = (b: PxBox): PxBox => ({ x0: o.x + (b.x0 - o.x) * squash.x, x1: o.x + (b.x1 - o.x) * squash.x, y0: o.y + (b.y0 - o.y) * squash.y, y1: o.y + (b.y1 - o.y) * squash.y });
  return { ...limits, ...boundsOf({ ...limits.place, all: scaled(limits.place.all), art: scaled(limits.place.art) }) };
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The body's move at a frame: the breath's bob, the sway, the lean on a nod and the settle, inside the limits; with a
 * pose change's `squash` at that frame (presenterFrame's), inside the limits of his squashed figure.
 */
export function narratorBody(life: LivingTimeline, tl: Pick<PresenterTimeline, 'motion'>, frame: number, limits: BodyLimits, squash?: RigSquash): NarratorBody {
  const L = LIVING_MOTION;
  const f = clamp(frame, 0, life.frames - 1);
  const t = f / life.fps;
  const s = life.settle[f] ?? 0;
  const lift = tl.motion[f]?.nodLift ?? 0;
  const lim = squash ? squashedLimits(limits, squash) : limits;
  const bob = -lim.bobPx * 0.5 * (1 - Math.cos(2 * Math.PI * PRESENTER_MOTION.breathHz * t));
  const sway = L.swayDeg * ((1 - L.swayMix) * Math.sin((2 * Math.PI * t) / L.swayPeriodSec[0]) + L.swayMix * Math.sin((2 * Math.PI * t) / L.swayPeriodSec[1] + 1.1));
  const deg = clamp(sway * (1 - L.settleCalm * s) + L.stressDeg * lift, -lim.left, lim.right);
  const tilt = lim.half * Math.sin(Math.abs(deg) / DEG);
  const y = clamp(bob + lim.settlePx * s, -Math.max(0, lim.up - tilt), Math.max(0, lim.down - tilt));
  return { deg, y };
}

/** His face and antennae's reach (HEAD_REACH) in px. */
export const headReach = (box: CanvasPlace): { x0: number; y0: number; x1: number; y1: number } => ({
  x0: box.left + HEAD_REACH.x0 * box.unit,
  y0: box.top + HEAD_REACH.y0 * box.unit,
  x1: box.left + HEAD_REACH.x1 * box.unit,
  y1: box.top + HEAD_REACH.y1 * box.unit,
});

/**
 * The corners of a box (px) after the body's move, and first a pose change's squash (mascot-rig.ts RIG_CHANGES), which
 * the rig draws about the same point, the middle of his soles.
 */
export function movedBox(box: CanvasPlace, body: NarratorBody, r: { x0: number; y0: number; x1: number; y1: number }, squash: RigSquash = { x: 1, y: 1 }): { x: number; y: number }[] {
  const o = bodyOrigin(box);
  const a = body.deg / DEG;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [
    [r.x0, r.y0],
    [r.x1, r.y0],
    [r.x1, r.y1],
    [r.x0, r.y1],
  ].map(([x, y]) => {
    const dx = (x! - o.x) * squash.x;
    const dy = (y! - o.y) * squash.y;
    return { x: o.x + dx * c - dy * s, y: o.y + dx * s + dy * c + body.y };
  });
}

/** The corners of the figure's reach (with or without the halo) after the body's move and a squash (px). */
export const movedReach = (box: CanvasPlace, body: NarratorBody, halo = true, squash?: RigSquash): { x: number; y: number }[] => movedBox(box, body, figureReach(box, halo), squash);

/** The CSS transform of the figure's layer: a slide's shift (px), then the body's lift and its lean about his soles. */
export const bodyStyle = (box: CanvasPlace, body: NarratorBody, dx: number): { transform: string; transformOrigin: string } => {
  const o = bodyOrigin(box);
  return { transform: `translate(${dx.toFixed(2)}px, ${body.y.toFixed(2)}px) rotate(${body.deg.toFixed(3)}deg)`, transformOrigin: `${o.x.toFixed(2)}px ${o.y.toFixed(2)}px` };
};

// ── The blink ───────────────────────────────────────────────────────────────

const NUMBER = /-?\d*\.?\d+(?:e-?\d+)?/gi;
const pivots = new WeakMap<SvgElement, number | null>();

/**
 * The height (master units) a face's #eyes close about: the middle of the eyes' extent. Null: the face cannot blink
 * (no #eyes, a transform of their own, outlined eyes, or a shape whose extent is not plain absolute coordinates).
 */
export function eyesPivot(face: SvgElement): number | null {
  if (pivots.has(face)) return pivots.get(face)!;
  const eyes = findById(face, 'eyes');
  let out: number | null = null;
  if (eyes && !eyes.attrs.transform && eyes.attrs.fill !== 'none' && !eyes.attrs.stroke) {
    const ys: number[] = [];
    let plain = true;
    for (const c of eyes.children) {
      if (!isElement(c)) continue;
      if (c.attrs.transform || c.attrs.stroke) plain = false;
      else if (c.tag === 'ellipse') ys.push(+c.attrs.cy! - +c.attrs.ry!, +c.attrs.cy! + +c.attrs.ry!);
      else if (c.tag === 'path' && c.attrs.d && /^[\sMLCZ\d.,-]+$/.test(c.attrs.d)) ys.push(...(c.attrs.d.match(NUMBER) ?? []).map(Number).filter((_, i) => i % 2 === 1));
      else plain = false;
    }
    if (plain && ys.length && ys.every(Number.isFinite)) out = (Math.min(...ys) + Math.max(...ys)) / 2;
  }
  pivots.set(face, out);
  return out;
}

/** The #eyes transform of a face at a blink's closure (0 open: none), or undefined when the face does not blink. */
export const eyesTransform = (face: SvgElement, closure: number): string | undefined => {
  if (!(closure > 0)) return undefined;
  const y = eyesPivot(face);
  if (y === null) return undefined;
  const k = 1 - (1 - LIVING_MOTION.blinkShut) * Math.min(1, closure);
  return `translate(0 ${+(y * (1 - k)).toFixed(4)}) scale(1 ${+k.toFixed(4)})`;
};

// ── Eyes shut for a change (NARR-1) ─────────────────────────────────────────

const PLAIN_PATH = /^[\sMLCZ\d.,-]+$/;
const bases = new WeakMap<SvgElement, number | null>();

/**
 * The height (master units) outlined eyes close onto: the base line of the excited face's arcs (the lowest point of
 * their paths). Null: not outlined eyes, or not plain absolute paths.
 */
export function eyesBase(face: SvgElement): number | null {
  if (bases.has(face)) return bases.get(face)!;
  const eyes = findById(face, 'eyes');
  let out: number | null = null;
  if (eyes && !eyes.attrs.transform && (eyes.attrs.stroke || eyes.attrs.fill === 'none')) {
    const paths = eyes.children.filter(isElement);
    if (paths.length && paths.every((c) => c.tag === 'path' && !c.attrs.transform && c.attrs.d && PLAIN_PATH.test(c.attrs.d))) {
      const ys = paths.flatMap((c) => (c.attrs.d!.match(NUMBER) ?? []).map(Number).filter((_, i) => i % 2 === 1));
      if (ys.length && ys.every(Number.isFinite)) out = Math.max(...ys);
    }
  }
  bases.set(face, out);
  return out;
}

/**
 * A face's eyes shut by a change of face or pose (mascot-rig.ts RIG_CHANGES; 0 open: null). Every face shuts them:
 * filled eyes are squeezed about their middle as the blink squeezes them (`transform` for its #eyes); the excited
 * face's outlined arcs are flattened onto their base line with their stroke kept (`eyes`, a copy of its #eyes with
 * the arcs' heights scaled), a shut eye drawn as one ink line. Null: a face whose eyes are neither.
 */
export const shutEyes = (face: SvgElement, closure: number): { transform: string } | { eyes: SvgElement } | null => {
  if (!(closure > 0)) return null;
  const k = 1 - (1 - RIG_CHANGES.eyesShut) * Math.min(1, closure);
  const y = eyesPivot(face);
  if (y !== null) return { transform: `translate(0 ${+(y * (1 - k)).toFixed(4)}) scale(1 ${+k.toFixed(4)})` };
  const base = eyesBase(face);
  const eyes = base === null ? null : findById(face, 'eyes');
  if (base === null || !eyes) return null;
  const flatten = (d: string) => {
    let i = 0;
    return d.replace(NUMBER, (n) => (i++ % 2 === 1 ? String(+(base + (Number(n) - base) * k).toFixed(3)) : n));
  };
  return { eyes: { ...eyes, children: eyes.children.map((c) => (isElement(c) ? { ...c, attrs: { ...c.attrs, d: flatten(c.attrs.d!) } } : c)) } };
};
