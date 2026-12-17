import { createHash } from 'node:crypto';
import { type RenderNarratorPlace, type RenderScene, type RenderSpec, type RenderStageParams, type StageCameraKey, type StageProp, type StageShape } from '@docengine/core';
import { cameraAt, type CameraPose, type ModeBand, narratorBox, placedCorner, propAt, type PropState, rotationAt, sceneTimings } from '@docengine/render';
import { figureAt, propBox } from './captions.ts';
import { figureClock, figureMask, figureState, type FigureClock, type FigureState, type NarratorFigure } from './figure.ts';
import { stagesFlight } from './flight.ts';
import { plainChange } from './framing.ts';
import type { SpriteAspect } from './motion.ts';
import { placeOfSet } from './place.ts';
import { contactOf, countIn, edgeField, type EdgeField, LINES, maskSums, type MaskSums, nearIn, type NarratorOutline, outlineOf, overOf, type PxBox, type SetPicture } from './tangents.ts';
import { EDGE, edgeTrack, nudged, shiftKeys, sliversOf, type CameraNudge, type EdgeThing } from './edges.ts';

export { shiftKeys, type CameraNudge };

/**
 * The set's lines kept off the narrator in staging (KI-743): the camera moved a little, then his corner.
 *
 * Story 1's hand-made cut did this in two passes, and production now does the same, frame by frame with his own
 * drawing (figure.ts) and the cut's score (tangents.ts):
 * - the camera: the shots of one place joined by cuts that do not plainly change the framing (a run, which moves as
 *   one so its cuts stay as they were) take the smallest move of their camera (a few per cent of the frame; a little
 *   closer where it cannot move) that brings the score down most, never cutting a person or a thing at the frame's
 *   edge more, leaving a thing barely in the frame that was not (edges.ts, KI-750), putting a head or hands into the
 *   captions' band, bringing anyone nearer him or further behind him, or making a cut to the same place a jump (the
 *   moves of two runs that would are undone, the later one's);
 * - his corner: each run of shots (a dissolve joins one too) has him stand where the score is lowest, a little right
 *   or lower (narrator.places), at a small price for moving at all. He never changes his place at a cut where he
 *   stands still in his corner either side (KI-831): only while he is away, out of his corner (a presenter beat, a
 *   peek, a pop) or on his way into or out of it (a slide, a rise, a drop, a spring), where the step is not seen.
 * Only the frames he is on screen count, each tenth one; his corner's place only those he stands in his corner. Each
 * frame is drawn once: a run's frames score its camera's moves, then every place for him there, with the camera as it
 * was and as moved (a move undone at a jump leaves the first). A render builds its scenes several times: what a run
 * came to is kept (LinesMemo) and used again while its shots, their timing, the framing either side and his drawing at
 * every frame scored are what they were.
 */
export const LINE_MOVES = {
  /** Every this many frames of the video is scored. */
  stepFrames: 10,
  nudge: {
    /** The camera's moves tried (shares of the set, each way, and both ways at once) and its closer zooms. */
    steps: [0, 0.006, -0.006, 0.012, -0.012, 0.018, -0.018, 0.025, -0.025, 0.032, -0.032, 0.04, -0.04],
    zooms: [1, 1.05, 1.1],
    /** The most a run's framing may move: this share of the frame at its closest zoom. */
    cap: 0.045,
    /** A move's price against the score's excess: per share of the frame moved, and half that per zoom factor. */
    price: 30,
  },
  guard: {
    /** The room a person or a thing keeps from his outline (px of the working screen, about 2% of the frame), if it had it. */
    near: 18,
    /** And from each of the frame's edges (share of the frame). */
    edge: 0.03,
    /** Every shot of a run is looked at here too (shares of its length), without him. */
    shots: [0.1, 0.5, 0.9],
  },
  place: {
    /** The places tried (shares of the frame's width and height: right, and down). */
    xs: [0, 0.004, 0.008, 0.012],
    ys: [-0.01, -0.005, 0, 0.005, 0.01, 0.015, 0.02, 0.025, 0.03, 0.035, 0.04],
    /** A place's price per scored frame: once per 0.012 of the width and per 0.04 of the height he moves. */
    move: 0.15,
    /** Still at a frame: he moves less than this (px of the working screen) from the frame before, his corner's place aside. */
    still: 4,
    /** A frame's score over its limits counts this many times again. */
    over: 3,
    /** Newly standing over people or things: a point per this many px of the working screen. */
    coverPx: 400,
  },
} as const;

const SW = LINES.screen.width;
const SH = LINES.screen.height;
const FW = LINES.world.width;
const FH = LINES.world.height;
const N = LINE_MOVES.nudge;
const G = LINE_MOVES.guard;
const P = LINE_MOVES.place;
const NR = G.near;

/** A box of the set or the frame (shares). */
interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface LinesInput {
  /** His drawing in pieces (figure.ts), from the channel's vector set. */
  figure: NarratorFigure;
  /** The sets' pictures by background (setPictureOf). */
  sets: ReadonlyMap<string, SetPicture>;
  /** What each run came to in this render's earlier builds (kept by the caller between them). */
  memo?: LinesMemo;
}

/** What a run of shots came to: its frames scored, their excess, its camera's move, and each shot's frames' place costs. */
export interface LinesRun {
  readonly scored: number;
  readonly before: number;
  readonly nudge: RunNudge | null;
  readonly costs: readonly (readonly PlaceCosts[])[];
}

/** Runs by what they were worked from (runKey). */
export type LinesMemo = Map<string, LinesRun>;

export interface LinesMoved {
  /** The new camera keys of each scene whose camera moved (scene id). */
  cameras: Map<string, StageCameraKey[]>;
  /** His corner's places (narrator.places); empty: he stays where narratorZone puts him. */
  places: RenderNarratorPlace[];
  /** What moved, by scene id. */
  notes: Map<string, string[]>;
  /** The scores: the excess over the limits summed over the frames scored, before and after. */
  scored: number;
  before: number;
  after: number;
  /** The cuts he is seen at, still in his corner either side, where he keeps his place (KI-831). */
  held: number;
}

// ── The camera's moves (edges.ts: shiftKeys, nudged) ──────────────────────────────────────────────────────────────

/** The moves tried, smallest first (a zoom counts a quarter of its factor). */
const CANDIDATES: CameraNudge[] = (() => {
  const out: (CameraNudge & { key: number })[] = [];
  for (const zf of N.zooms) for (const dx of N.steps) for (const dy of N.steps) if (zf !== 1 || dx !== 0 || dy !== 0) out.push({ key: Math.hypot(dx, dy) + 0.25 * (zf - 1), dx, dy, zf });
  out.sort((a, b) => a.key - b.key || a.dx - b.dx || a.dy - b.dy || a.zf - b.zf);
  return out.map(({ dx, dy, zf }) => ({ dx, dy, zf }));
})();

// ── What the frame shows ───────────────────────────────────────────────────────────────────────────────────────────

/** A box of the set on the working screen through a camera. */
const screenBox = (b: Box, cam: CameraPose): PxBox => ({
  x0: SW * (0.5 + cam.zoom * (b.x0 - 0.5 - cam.x)),
  x1: SW * (0.5 + cam.zoom * (b.x1 - 0.5 - cam.x)),
  y0: SH * (0.5 + cam.zoom * (b.y0 - 0.5 - cam.y)),
  y1: SH * (0.5 + cam.zoom * (b.y1 - 0.5 - cam.y)),
});

/** A person drawn as a prop (one walking, or standing in for a pose): the cast's drawings. */
const PERSON = /(^|[/\\])characters[/\\]/;

/** A prop's box as drawn at a state: its picture's box, turned. */
function propShown(prop: Pick<StageProp, 'height' | 'sprite'>, st: PropState, aspect?: SpriteAspect): Box {
  const b = propBox(prop, st, aspect);
  if (Math.abs(st.rotation) <= 0.5) return b;
  const r = (st.rotation * Math.PI) / 180;
  const w = (b.x1 - b.x0) * FW;
  const h = (b.y1 - b.y0) * FH;
  const hw = (Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r))) / 2 / FW;
  const hh = (Math.abs(w * Math.sin(r)) + Math.abs(h * Math.cos(r))) / 2 / FH;
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  return { x0: cx - hw, x1: cx + hw, y0: cy - hh, y1: cy + hh };
}

/** A shape's box at a time (null: not shown): a line's turned length and stroke, else its own box. */
function shapeShown(sh: StageShape, ms: number): Box | null {
  if (ms < sh.atMs || (sh.untilMs !== undefined && ms > sh.untilMs)) return null;
  if (sh.kind !== 'line') return { x0: sh.x - sh.w / 2, x1: sh.x + sh.w / 2, y0: sh.y - sh.h / 2, y1: sh.y + sh.h / 2 };
  const th = (rotationAt(sh.rotationKeys, ms) * Math.PI) / 180;
  const half = (sh.w * FW) / 2;
  const stroke = (sh.strokeWidth ?? 6) / 2;
  const lx = Math.abs(half * Math.cos(th)) + stroke;
  const ly = Math.abs(half * Math.sin(th)) + stroke;
  return { x0: sh.x - lx / FW, x1: sh.x + lx / FW, y0: sh.y - ly / FH, y1: sh.y + ly / FH };
}

/** The people and the things on a stage at a time (set boxes); a thing too big to judge, or a part of the set, is free. */
interface StageNow {
  people: Box[];
  things: { box: Box; free: boolean }[];
}

function stageAt(p: RenderStageParams, ms: number, aspect?: SpriteAspect): StageNow {
  const people: Box[] = [];
  const things: StageNow['things'] = [];
  for (const a of p.actors) {
    if (ms < a.enter.atMs || (a.exit && ms > a.exit.atMs)) continue;
    people.push(figureAt(a, ms, aspect));
  }
  for (const prop of p.props) {
    const st = propAt(prop, ms);
    if (!st || st.scale < 0.05) continue;
    const box = propShown(prop, st, aspect);
    if (PERSON.test(prop.sprite)) people.push(box);
    else things.push({ box, free: prop.piece === true });
  }
  for (const sh of p.shapes) {
    const box = shapeShown(sh, ms);
    if (box) things.push({ box, free: false });
  }
  return { people, things };
}

// ── The guards (the cut's) ─────────────────────────────────────────────────────────────────────────────────────────

/** Him on the working screen, for what he stands over: his drawing's counts, moved by (dx, dy) px (a place). */
interface Him {
  sums: MaskSums;
  dx: number;
  dy: number;
}

/** How far a box is from each frame edge (left, right, top, bottom; px, negative past it). */
type Gaps = readonly [number, number, number, number];

const clipped = (b: PxBox) => ({ x0: Math.trunc(Math.max(0, b.x0)), y0: Math.trunc(Math.max(0, b.y0)), x1: Math.trunc(Math.min(SW, b.x1)), y1: Math.trunc(Math.min(SH, b.y1)) });

/** His pixels in a box (the box cut by the screen). */
const behindOf = (b: PxBox, him: Him | null): number => {
  if (!him) return 0;
  const c = clipped(b);
  return c.x1 > c.x0 && c.y1 > c.y0 ? countIn(him.sums, c.x0, c.y0, c.x1, c.y1, him.dx, him.dy) : 0;
};
const nearOf = (b: PxBox, him: Him | null): number => (him ? nearIn(him.sums, b.x0, b.y0, b.x1, b.y1, NR, him.dx, him.dy) : NR + 1);

/** px of a box outside the screen at the sides and top (one pushed right out counts whole), and at the bottom. */
const cutOf = (b: PxBox) => {
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  return { cut: Math.min(w, Math.max(0, -b.x0)) + Math.min(w, Math.max(0, b.x1 - SW)) + Math.min(h, Math.max(0, -b.y0)), bot: Math.min(h, Math.max(0, b.y1 - SH)), w, h };
};

interface PersonView {
  cut: number;
  bot: number;
  h: number;
  /** Head (the top 30% of the drawing) in the captions' band, and its area. */
  head: number;
  headArea: number;
  /** Hands (35-65% of its height) in the band, and their area. */
  hands: number;
  handsArea: number;
  behind: number;
  gaps: Gaps;
  near: number;
}

function personView(b: PxBox, band: PxBox, him: Him | null): PersonView {
  const { cut, bot, w, h } = cutOf(b);
  const hy1 = b.y0 + 0.3 * h;
  const bx = Math.max(0, Math.min(b.x1, band.x1) - Math.max(b.x0, band.x0));
  const by = Math.max(0, Math.min(hy1, band.y1) - Math.max(b.y0, band.y0));
  const ny0 = b.y0 + 0.35 * h;
  const ny1 = b.y0 + 0.65 * h;
  const nb = Math.max(0, Math.min(ny1, band.y1) - Math.max(ny0, band.y0)) * bx;
  return { cut, bot, h, head: bx * by, headArea: Math.max(1, w * (hy1 - b.y0)), hands: nb, handsArea: Math.max(1, w * (ny1 - ny0)), behind: behindOf(b, him), gaps: [b.x0, SW - b.x1, b.y0, SH - b.y1], near: nearOf(b, him) };
}

interface ThingView {
  cut: number;
  behind: number;
  free: boolean;
  /** The share of it off the screen, and in the captions' band. */
  lost: number;
  inBand: number;
  gaps: Gaps;
  near: number;
}

function thingView(b: PxBox, free: boolean, band: PxBox, him: Him | null): ThingView {
  const { cut, bot, w, h } = cutOf(b);
  const vw = Math.max(0, Math.min(b.x1, SW) - Math.max(b.x0, 0));
  const vh = Math.max(0, Math.min(b.y1, SH) - Math.max(b.y0, 0));
  const ib = Math.max(0, Math.min(b.x1, band.x1) - Math.max(b.x0, band.x0)) * Math.max(0, Math.min(b.y1, band.y1) - Math.max(b.y0, band.y0));
  return {
    cut: cut + bot,
    behind: behindOf(b, him),
    free: free || w > 0.6 * SW || h > 0.6 * SH,
    lost: w > 0 && h > 0 ? 1 - (vw * vh) / (w * h) : 0,
    inBand: ib / Math.max(1, w * h),
    gaps: [b.x0, SW - b.x1, b.y0, SH - b.y1],
    near: nearOf(b, him),
  };
}

/** Newly closer to a frame edge than its room (or, already that close, any closer). */
function crowded(g0: Gaps, g1: Gaps): boolean {
  for (let i = 0; i < 4; i++) {
    const m = (i < 2 ? SW : SH) * G.edge;
    const a = g0[i]!;
    const b = g1[i]!;
    if (a >= m && b < m - 1) return true;
    if (a >= 0 && a < m && b < a - 3) return true;
  }
  return false;
}

/** Newly within his room (or, already that close but apart, any closer). */
const closeIn = (n0: number, n1: number): boolean => (n0 >= NR && n1 < NR - 1) || (n0 > 0 && n0 < NR && n1 < n0 - 3);

/** No more cut at the sides or top, feet in the shot kept in, a person cut at the bottom not cut much more (and half of them kept), no head or hands newly in the band, no one nearer or further behind him. */
function personWorse(p0: PersonView, p1: PersonView): boolean {
  if (crowded(p0.gaps, p1.gaps) || closeIn(p0.near, p1.near)) return true;
  if (p1.cut > p0.cut + 2 || p1.head > p0.head + Math.max(40, 0.15 * p1.headArea) || p1.behind > p0.behind + 60) return true;
  if (p1.hands > 0.5 * p1.handsArea && p1.hands > p0.hands + 0.1 * p1.handsArea) return true;
  if (p0.bot <= 2) return p1.bot > 2;
  if (p0.bot / p0.h > 0.9) return false;
  return p1.bot / p1.h > p0.bot / p0.h + 0.08 || (p1.bot / p1.h > 0.5 && p1.bot / p1.h > p0.bot / p0.h + 0.01);
}

/** A thing fully in the shot stays in it; one the frame already cuts loses at most a tenth more (and keeps half); none goes nearer or further behind him, or into the band. */
function thingWorse(t0: ThingView, t1: ThingView): boolean {
  if (t0.free) return false;
  if (crowded(t0.gaps, t1.gaps) || closeIn(t0.near, t1.near)) return true;
  if (t1.behind > t0.behind + 80) return true;
  if (t1.inBand >= 0.4 && t1.inBand > t0.inBand + 0.05) return true;
  if (t0.cut < 0.5) return t1.cut > 3;
  return t1.lost > t0.lost + 0.1 || (t1.lost > 0.5 && t1.lost > t0.lost + 0.01);
}

interface Views {
  people: PersonView[];
  things: ThingView[];
}

const viewsOf = (now: StageNow, cam: CameraPose, band: PxBox, him: Him | null): Views => ({
  people: now.people.map((b) => personView(screenBox(b, cam), band, him)),
  things: now.things.map((t) => thingView(screenBox(t.box, cam), t.free, band, him)),
});

const worse = (v0: Views, now: StageNow, cam: CameraPose, band: PxBox, him: Him | null): boolean => {
  const v1 = viewsOf(now, cam, band, him);
  return v0.people.some((p, i) => personWorse(p, v1.people[i]!)) || v0.things.some((t, i) => thingWorse(t, v1.things[i]!));
};

// ── The frames scored ──────────────────────────────────────────────────────────────────────────────────────────────

/** A frame he is on screen in, over a stage with a set picture: his outline there, the camera, what the stage shows. */
interface Sample {
  scene: number;
  frame: number;
  ms: number;
  corner: boolean;
  outline: NarratorOutline;
  sums: MaskSums;
  set: SetPicture;
  cam: CameraPose;
  now: StageNow;
  fields: Map<number, EdgeField>;
}

/** How far a scored pixel's lookup can move (px): a nudge at its largest, and a place. */
const REACH = (() => {
  const zf = Math.max(...N.zooms);
  const nx = Math.ceil(N.cap * zf * SW);
  const ny = Math.ceil(N.cap * zf * SH);
  return { left: nx, right: nx + Math.ceil(Math.max(...P.xs) * SW), up: ny + Math.ceil(-Math.min(...P.ys) * SH), down: ny + Math.ceil(Math.max(...P.ys) * SH) };
})();

/** The set's edges at a sample through its camera `zf` times closer (computed once, over the reach of every move). */
function fieldOf(s: Sample, zf: number): EdgeField {
  let f = s.fields.get(zf);
  if (!f) {
    const b = s.outline.box;
    f = edgeField(s.set, { zoom: s.cam.zoom * zf, x: s.cam.x, y: s.cam.y }, { x0: b.x0 - REACH.left, x1: b.x1 + REACH.right, y0: b.y0 - REACH.up, y1: b.y1 + REACH.down });
    s.fields.set(zf, f);
  }
  return f;
}

/** A sample's lines with its camera nudged and him moved by (px, py). */
function contactAt(s: Sample, n: CameraNudge | null, px = 0, py = 0) {
  const zf = n?.zf ?? 1;
  const ox = n ? Math.round(n.dx * zf * s.cam.zoom * SW) : 0;
  const oy = n ? Math.round(n.dy * zf * s.cam.zoom * SH) : 0;
  return contactOf(fieldOf(s, zf), s.outline, px, py, ox, oy);
}

interface Context {
  spec: RenderSpec;
  input: LinesInput;
  clock: FigureClock;
  aspect: SpriteAspect | undefined;
  /** The things of a scene's set picture (edges.ts setThings), kept from becoming barely in the frame (KI-750); absent: not looked at. */
  things: ((p: RenderStageParams) => readonly EdgeThing[]) | undefined;
  band: PxBox;
  timings: ReturnType<typeof sceneTimings>;
  /** Each frame's scenes (how many draw it: more than one is a dissolve). */
  cover: Uint8Array;
}

const stageOf = (s: RenderScene): RenderStageParams | null => (s.template === 'stage' ? s.params : null);
/** A stage scene's place: its set's picture, and its floor where the picture has several (KI-781). */
const placeOf = (s: RenderScene): string | null => placeOfSet(stageOf(s)?.set);
const samePlace = (a: RenderScene, b: RenderScene) => {
  const p = placeOf(a);
  return p !== null && p === placeOf(b);
};
const sceneMs = (s: RenderScene) => s.endMs - s.startMs;
const startOf = (p: RenderStageParams, keys: readonly StageCameraKey[] = p.camera.keys) => cameraAt(keys, 0);
const endOf = (p: RenderStageParams, ms: number, keys: readonly StageCameraKey[] = p.camera.keys) => cameraAt(keys, Math.max(0, ms - 1));

/** A frame to score: he is on screen in it, over a set picture. */
interface ScoredFrame {
  scene: number;
  frame: number;
  ms: number;
  st: FigureState;
  set: SetPicture;
}

/** The frames scored in some scenes: each `stepFrames`th of the video he is on screen in (not in a scene's fades or a dissolve), over a set picture. */
function framesOf(c: Context, scenes: readonly number[]): ScoredFrame[] {
  const out: ScoredFrame[] = [];
  const step = LINE_MOVES.stepFrames;
  for (const i of scenes) {
    const p = stageOf(c.spec.scenes[i]!);
    const set = p?.set.background ? c.input.sets.get(p.set.background) : undefined;
    if (!p || !set) continue;
    const t = c.timings[i]!;
    const f0 = t.from + t.fadeIn;
    const f1 = t.from + t.durationInFrames - t.fadeOut;
    for (let f = Math.ceil(f0 / step) * step; f < f1; f += step) {
      if ((c.cover[f] ?? 0) > 1) continue;
      const st = figureState(c.clock, f);
      if (st) out.push({ scene: i, frame: f, ms: ((f - t.from) * 1000) / c.spec.fps, st, set });
    }
  }
  return out;
}

/** Those frames drawn: his outline at each (a frame he is too little on screen in is left), the camera, what the stage shows. */
function samplesOf(c: Context, frames: readonly ScoredFrame[]): Sample[] {
  const out: Sample[] = [];
  for (const { scene, frame, ms, st, set } of frames) {
    const mask = figureMask(c.input.figure, st);
    const outline = mask ? outlineOf(mask) : null;
    if (!outline) continue;
    const p = stageOf(c.spec.scenes[scene]!)!;
    out.push({ scene, frame, ms, corner: st.kind === 'corner', outline, sums: maskSums(outline.body), set, cam: cameraAt(p.camera.keys, ms), now: stageAt(p, ms, c.aspect), fields: new Map() });
  }
  return out;
}

/** An object's number in this process (a set's picture, his figure): the same object, the same number. */
const ids = new WeakMap<object, number>();
let nextId = 0;
const idOf = (o: object): number => {
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = ++nextId));
  return id;
};

/**
 * What a run is worked from, as one key: its shots (stage, timing), the sprites' shapes, the framing either side, the
 * frames scored and his drawing at each, the sets' pictures and his figure, and what holds for the whole video (`all`).
 */
function runKey(c: Context, run: readonly number[], frames: readonly ScoredFrame[], left: CameraPose | null, right: CameraPose | null, all: string): string {
  const h = createHash('sha1');
  h.update(all);
  for (const i of run) {
    const p = stageOf(c.spec.scenes[i]!);
    h.update(JSON.stringify([c.timings[i], c.spec.scenes[i]!.endMs - c.spec.scenes[i]!.startMs, p]));
    if (p && c.aspect) for (const sprite of [...p.actors.flatMap((a) => a.poses.map((x) => x.sprite)), ...p.props.map((x) => x.sprite)]) h.update(`${sprite}=${c.aspect(sprite)}`);
  }
  h.update(JSON.stringify([left, right]));
  for (const f of frames) h.update(JSON.stringify([f.scene, f.frame, idOf(f.set), f.st.kind, f.st.box, f.st.pose, f.st.motion, f.st.t, f.st.root, f.st.halo]));
  return h.digest('hex');
}

// ── The camera, run by run ─────────────────────────────────────────────────────────────────────────────────────────

/** Shots of one place joined by cuts that do not plainly change the framing (the same framing carried on): they move as one. */
function cameraRuns(spec: RenderSpec): number[][] {
  const out: number[][] = [];
  spec.scenes.forEach((s, i) => {
    const prev = spec.scenes[i - 1];
    const joined = prev && samePlace(prev, s) && !plainChange(endOf(stageOf(prev)!, sceneMs(prev)), startOf(stageOf(s)!));
    if (joined) out[out.length - 1]!.push(i);
    else out.push([i]);
  });
  return out;
}

export interface RunNudge {
  nudge: CameraNudge;
  before: number;
  after: number;
}

/** A run's camera move (null: none does better), scored over its samples; `left` and `right`: the framings either side of it at its cuts to the same place. */
function solveRun(c: Context, run: readonly number[], samples: Sample[], left: CameraPose | null, right: CameraPose | null): RunNudge | null {
  if (!samples.length) return null;
  const excess = samples.map((s) => overOf(contactAt(s, null)));
  const before = excess.reduce((a, b) => a + b, 0);
  if (before === 0) return null;
  const params = run.map((i) => stageOf(c.spec.scenes[i]!)!);
  // A run with a shot that stages something in the air is not moved (KI-802): its camera shows the whole place, and
  // any move of it would cut the flight off.
  if (params.some(stagesFlight)) return null;
  // Guard frames: every shot of the run at a few moments, without him (the run moves as one).
  const guards = run.flatMap((i, k) =>
    G.shots.map((share) => {
      const ms = Math.trunc(sceneMs(c.spec.scenes[i]!) * share);
      const now = stageAt(params[k]!, ms, c.aspect);
      const cam = cameraAt(params[k]!.camera.keys, ms);
      return { cam, now, views: viewsOf(now, cam, c.band, null) };
    }),
  );
  const order = samples.map((s, k) => ({ s, x: excess[k]!, views: viewsOf(s.now, s.cam, c.band, { sums: s.sums, dx: 0, dy: 0 }) })).sort((a, b) => b.x - a.x);
  const zmax = Math.max(...params.flatMap((p) => p.camera.keys.map((k) => k.zoom)));
  // No move leaves a thing barely in the frame that was not, or longer (KI-750): each shot of the run whole, its set's
  // things and its props at rest (edges.ts).
  const edges = c.things ? run.map((i, k) => edgeTrack(params[k]!, sceneMs(c.spec.scenes[i]!), c.things!(params[k]!), c.aspect)) : [];
  const was = edges.map((t) => sliversOf(t));
  const wasKeys = was.map((w) => new Set(w.map((s) => s.key)));
  const wasMs = was.flat().reduce((a, s) => a + s.ms, 0);
  const edgesWorse = (n: CameraNudge): boolean => {
    const now = edges.map((t) => sliversOf(t, n));
    return now.some((x, k) => x.some((s) => !wasKeys[k]!.has(s.key))) || now.flat().reduce((a, s) => a + s.ms, 0) > wasMs;
  };
  const firstMs = 0;
  const lastMs = sceneMs(c.spec.scenes[run[run.length - 1]!]!);
  let best = { obj: before, nudge: null as CameraNudge | null, after: before };
  for (const n of CANDIDATES) {
    if (Math.max(Math.abs(n.dx), Math.abs(n.dy)) * zmax > N.cap + 1e-9) continue;
    const cost = N.price * (Math.hypot(n.dx, n.dy) * zmax + 0.5 * (n.zf - 1));
    if (cost >= best.obj) continue;
    const keys = params.map((p) => shiftKeys(p.camera.keys, n, p.set.foot ?? 0));
    if (keys.some((k) => k === null)) continue;
    // The cuts at either end of the run stay plain changes of framing (no new jump cut).
    if (left && !plainChange(left, cameraAt(keys[0]!, firstMs))) continue;
    if (right && !plainChange(cameraAt(keys[keys.length - 1]!, Math.max(0, lastMs - 1)), right)) continue;
    if (guards.some((g) => worse(g.views, g.now, nudged(g.cam, n), c.band, null))) continue;
    if (edges.length && edgesWorse(n)) continue;
    let tot = 0;
    let ok = true;
    for (const o of order) {
      const him = { sums: o.s.sums, dx: 0, dy: 0 };
      if (worse(o.views, o.s.now, nudged(o.s.cam, n), c.band, him)) {
        ok = false;
        break;
      }
      tot += overOf(contactAt(o.s, n));
      if (tot + cost >= best.obj) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    best = { obj: tot + cost, nudge: n, after: tot };
    if (tot === 0) break;
  }
  return best.nudge ? { nudge: best.nudge, before, after: best.after } : null;
}

// ── His corner, run by run ─────────────────────────────────────────────────────────────────────────────────────────

/** Shots joined by a dissolve, or by a cut within one place that is not a plain change: he stands in one place through them. */
function placeRuns(spec: RenderSpec, keysOf: (i: number) => readonly StageCameraKey[] | null): number[][] {
  const out: number[][] = [];
  spec.scenes.forEach((s, i) => {
    const prev = spec.scenes[i - 1];
    let joined = false;
    if (prev) {
      if (s.transitionIn === 'fade' || s.transitionIn === 'dip') joined = true;
      else if (samePlace(prev, s)) joined = !plainChange(endOf(stageOf(prev)!, sceneMs(prev), keysOf(i - 1) ?? undefined), startOf(stageOf(s)!, keysOf(i) ?? undefined));
    }
    if (joined) out[out.length - 1]!.push(i);
    else out.push([i]);
  });
  return out;
}

interface PlaceRun {
  scenes: number[];
  fromMs: number;
  /** Each place's cost (PLACES' order), and the frames counted. */
  cost: number[];
  n: number;
  /** He is seen at the cut into it, still in his corner either side: he keeps his place there (KI-831). */
  held: boolean;
}

/** A place tried: shares of the frame (right, down) and px of the working screen. */
interface Place {
  x: number;
  y: number;
  px: number;
  py: number;
}

/** A frame's cost at each place (PLACES' order), its run's camera as it was and as moved (null: not moved). */
export interface PlaceCosts {
  plain: Float64Array;
  moved: Float64Array | null;
}

/** What standing at each place costs at a sample: the lines at him (linear, and over its limits again), and newly standing over people or things. */
function placeCosts(s: Sample, n: CameraNudge | null, places: readonly Place[]): Float64Array {
  const cam = nudged(s.cam, n);
  const boxes = [...s.now.people, ...s.now.things.map((t) => t.box)].map((b) => clipped(screenBox(b, cam))).filter((b) => b.x1 > b.x0 && b.y1 > b.y0);
  const coverAt = (px: number, py: number) => boxes.reduce((a, b) => a + countIn(s.sums, b.x0, b.y0, b.x1, b.y1, px, py), 0);
  const base = coverAt(0, 0);
  return Float64Array.from(places, (p) => {
    const v = contactAt(s, n, p.px, p.py);
    const lin = v.antennae / LINES.over.antennae + v.along / LINES.over.along + v.crown / LINES.over.crown;
    return lin + P.over * overOf(v) + Math.max(0, coverAt(p.px, p.py) - base) / P.coverPx;
  });
}

// ── The pass ───────────────────────────────────────────────────────────────────────────────────────────────────────

const pct = (v: number) => `${(Math.abs(v) * 100).toFixed(1)}%`;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** What the camera's move does, in words. */
const nudgeWords = (n: CameraNudge): string => {
  const parts: string[] = [];
  if (n.dx) parts.push(`${pct(n.dx)} further ${n.dx > 0 ? 'right' : 'left'}`);
  if (n.dy) parts.push(`${pct(n.dy)} further ${n.dy > 0 ? 'down' : 'up'}`);
  const aim = parts.length ? `aims ${parts.join(' and ')}` : '';
  const zoom = n.zf !== 1 ? `${n.zf.toFixed(2)} times closer` : '';
  return [aim, zoom].filter(Boolean).join(', ');
};

/**
 * The set's lines kept off the narrator (see LINE_MOVES): the cameras moved and his corner's places, for a spec with
 * his windows (and modes) planned. `band`: the captions' band his modes keep clear of (frame shares), which no head or
 * hands may newly enter.
 */
export function keepLinesOff(spec: RenderSpec, input: LinesInput, o: { band: ModeBand; aspect?: SpriteAspect; things?: (p: RenderStageParams) => readonly EdgeThing[] }): LinesMoved {
  const out: LinesMoved = { cameras: new Map(), places: [], notes: new Map(), scored: 0, before: 0, after: 0, held: 0 };
  const clock = figureClock(spec);
  if (!clock || !spec.narrator) return out;
  const timings = sceneTimings(spec);
  const cover = new Uint8Array(clock.frames);
  for (const t of timings) for (let f = Math.max(0, t.from); f < Math.min(clock.frames, t.from + t.durationInFrames); f++) cover[f] = Math.min(255, cover[f]! + 1);
  const c: Context = { spec, input, clock, aspect: o.aspect, things: o.things, band: { x0: o.band.x0 * SW, x1: o.band.x1 * SW, y0: o.band.y0 * SH, y1: o.band.y1 * SH }, timings, cover };
  const note = (i: number, text: string) => {
    const id = spec.scenes[i]!.id;
    out.notes.set(id, [...(out.notes.get(id) ?? []), text]);
  };

  // His corner's places: right and down of where narratorZone puts him, on the working screen.
  const corner = narratorBox(spec.narrator, SW, SH);
  const PLACES: Place[] = P.xs.flatMap((x) =>
    P.ys.map((y) => {
      const b = placedCorner(corner, { x, y }, spec.narrator!, SW, SH);
      return { x, y, px: Math.round(b.left - corner.left), py: Math.round(b.top - corner.top) };
    }),
  );
  const home = PLACES.findIndex((p) => p.x === 0 && p.y === 0);
  const all = JSON.stringify([idOf(input.figure), c.band, PLACES, LINE_MOVES, LINES, o.things ? EDGE : null]);

  // The camera: run by run (and, while its frames are drawn, every place's cost in them), then the moves that would
  // make a cut to the same place a jump undone.
  const runs = cameraRuns(spec);
  const solved = new Map<number, RunNudge>();
  const runOf = new Map<number, number>();
  const costs = new Map<number, readonly PlaceCosts[]>();
  runs.forEach((run, r) => {
    run.forEach((i) => runOf.set(i, r));
    const first = spec.scenes[run[0]!]!;
    const last = spec.scenes[run[run.length - 1]!]!;
    const prev = spec.scenes[run[0]! - 1];
    const next = spec.scenes[run[run.length - 1]! + 1];
    const left = prev && samePlace(prev, first) ? endOf(stageOf(prev)!, sceneMs(prev)) : null;
    const right = next && samePlace(last, next) ? startOf(stageOf(next)!) : null;
    const frames = framesOf(c, run);
    const key = input.memo ? runKey(c, run, frames, left, right, all) : null;
    let done = key ? input.memo!.get(key) : undefined;
    if (!done) {
      const samples = samplesOf(c, frames);
      const n = solveRun(c, run, samples, left, right);
      done = {
        scored: samples.length,
        before: n?.before ?? samples.reduce((a, s) => a + overOf(contactAt(s, null)), 0),
        nudge: n,
        costs: run.map((i) => samples.filter((s) => s.scene === i && s.corner).map((s) => ({ plain: placeCosts(s, null, PLACES), moved: n ? placeCosts(s, n.nudge, PLACES) : null }))),
      };
      if (key) input.memo!.set(key, done);
    }
    out.scored += done.scored;
    out.before += done.before;
    if (done.nudge) solved.set(r, done.nudge);
    run.forEach((i, k) => costs.set(i, done.costs[k]!));
  });
  const keysOf = (i: number): StageCameraKey[] | null => {
    const n = solved.get(runOf.get(i)!);
    const p = stageOf(spec.scenes[i]!);
    return n && p ? shiftKeys(p.camera.keys, n.nudge, p.set.foot ?? 0) : null;
  };
  for (let again = true; again; ) {
    again = false;
    for (let i = 1; i < spec.scenes.length; i++) {
      const prev = spec.scenes[i - 1]!;
      const s = spec.scenes[i]!;
      if (!samePlace(prev, s)) continue;
      const a = stageOf(prev)!;
      const b = stageOf(s)!;
      if (!plainChange(endOf(a, sceneMs(prev)), startOf(b))) continue;
      if (plainChange(endOf(a, sceneMs(prev), keysOf(i - 1) ?? undefined), startOf(b, keysOf(i) ?? undefined))) continue;
      // The two moves together make a plain change a small jump: the later run keeps its framing (else the earlier).
      const r = solved.has(runOf.get(i)!) ? runOf.get(i)! : runOf.get(i - 1)!;
      solved.delete(r);
      again = true;
    }
  }
  for (const [r, n] of solved) {
    for (const i of runs[r]!) {
      const keys = keysOf(i);
      if (!keys) continue;
      out.cameras.set(spec.scenes[i]!.id, keys);
    }
    note(runs[r]![0]!, `the camera ${nudgeWords(n.nudge)}${runs[r]!.length > 1 ? ` through this shot and the next ${runs[r]!.length - 1} of the place` : ''}, so the set's lines stay off the narrator's antennae and head: their score over its limits ${r2(n.before)} → ${r2(n.after)} (KI-743)`);
  }
  out.after = out.before - [...solved.values()].reduce((a, n) => a + n.before - n.after, 0);

  // His corner: each run's cost per place over the frames he stands in his corner, then the places over the video.
  // Standing still in his corner at a frame: on screen there and at the frame before, in his corner at both (a presenter
  // beat, a peek or a pop, and a spring back from one, are other modes), and not on his way in or out (a slide, a rise
  // or a drop moves him further a frame); a lean, a look or a hop is still. His corner's own box is where narratorZone
  // puts him here (the places are this pass's to give).
  const still = (f: number): boolean => {
    if (f < 1 || f >= clock.frames || !figureState(clock, f) || !figureState(clock, f - 1)) return false;
    const m = clock.modes?.[f];
    const b = clock.modes?.[f - 1];
    if (!m || !b) return true;
    if (m.kind !== 'corner' || b.kind !== 'corner') return false;
    return Math.abs(m.dx - b.dx) + Math.abs(m.dy - b.dy) < P.still;
  };
  const infos: PlaceRun[] = placeRuns(spec, keysOfFinal(out, spec)).map((run) => {
    const cost = new Array<number>(PLACES.length).fill(0);
    let n = 0;
    for (const i of run) {
      const moved = solved.has(runOf.get(i)!);
      for (const pc of costs.get(i) ?? []) {
        const v = moved ? pc.moved! : pc.plain;
        n++;
        for (let k = 0; k < PLACES.length; k++) cost[k]! += v[k]!;
      }
    }
    PLACES.forEach((p, k) => (cost[k]! += P.move * n * (Math.abs(p.x) / 0.012 + Math.abs(p.y) / 0.04)));
    const first = spec.scenes[run[0]!]!;
    const prev = spec.scenes[run[0]! - 1];
    const fromMs = prev ? Math.round((prev.endMs + first.startMs) / 2) : 0;
    // Seen at the cut into the run: still in his corner just before it and just after it (KI-831).
    const cut = timings[run[0]!]!.from;
    return { scenes: run, fromMs, cost, n, held: run[0]! > 0 && still(cut - 1) && still(cut + 1) };
  });
  if (!infos.length) return out;
  out.held = infos.filter((i) => i.held).length;
  const best: { c: number; from: number }[][] = [infos[0]!.cost.map((v) => ({ c: v, from: -1 }))];
  for (let j = 1; j < infos.length; j++) {
    // A cut he is seen at keeps his place; anywhere else he may take another.
    const held = infos[j]!.held;
    best.push(
      PLACES.map((_, k) => {
        let m = { c: Infinity, from: -1 };
        best[j - 1]!.forEach((b, q) => {
          if (held && q !== k) return;
          if (b.c < m.c) m = { c: b.c, from: q };
        });
        return { c: m.c + infos[j]!.cost[k]!, from: m.from };
      }),
    );
  }
  let k = best[best.length - 1]!.reduce((m, b, q, all) => (b.c < all[m]!.c ? q : m), 0);
  const choice = new Array<number>(infos.length);
  for (let j = infos.length - 1; j >= 0; j--) {
    choice[j] = k;
    k = best[j]![k]!.from;
  }
  let last = home;
  const places: RenderNarratorPlace[] = [];
  let moved = 0;
  infos.forEach((inf, j) => {
    // Nothing scored (he is away or out of his corner, or the run is too short for a scored frame): he stays where he
    // was, unless he is seen at a cut either side of it, where he stands as the solve has him (KI-831).
    const p = inf.n === 0 && !inf.held && !infos[j + 1]?.held ? last : choice[j]!;
    if (p !== home && inf.n > 0) {
      moved++;
      const where = [PLACES[p]!.x ? `${pct(PLACES[p]!.x)} further right` : '', PLACES[p]!.y ? `${pct(PLACES[p]!.y)} ${PLACES[p]!.y > 0 ? 'lower' : 'higher'}` : ''].filter(Boolean).join(' and ');
      note(
        inf.scenes[0]!,
        inf.cost[p]! < inf.cost[home]!
          ? `the narrator stands ${where} in his corner, where the set's lines touch him least: their cost ${r2(inf.cost[home]!)} → ${r2(inf.cost[p]!)} (KI-743)`
          : `the narrator stands ${where} in his corner, as in the shots either side, so he does not jump at the cut (KI-743, KI-831)`,
      );
    }
    if (p !== last || !places.length) places.push({ fromMs: inf.fromMs, x: PLACES[p]!.x, y: PLACES[p]!.y });
    last = p;
  });
  if (!moved) return out;
  if (places[0]!.fromMs !== 0) places.unshift({ fromMs: 0, x: 0, y: 0 });
  out.places = places.filter((p, i) => i === 0 || p.x !== places[i - 1]!.x || p.y !== places[i - 1]!.y);
  return out;
}

/** Each scene's camera keys as moved (null: as they are). */
const keysOfFinal = (out: LinesMoved, spec: RenderSpec) => (i: number) => out.cameras.get(spec.scenes[i]!.id) ?? null;
