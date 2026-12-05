import {
  MOUTH_LEVEL,
  NARRATOR_AWAY_REASONS,
  NARRATOR_LAYOUT,
  NARRATOR_LIMITS,
  NARRATOR_REACTIONS,
  NARRATOR_REST_FACE,
  NARRATOR_TIMING,
  RenderStageParams,
  encodeMouthLevels,
  narratorCutMs,
  narratorMouthOffFrames,
  narratorTally,
  narratorZone,
  stageIssues,
  type AnimationCheck,
  type AnimationPresenterReport,
  type BeatFunction,
  type ChannelNarrator,
  type ChannelProfile,
  type DeliveryEmotion,
  type LookSceneScore,
  type NarratorAwayReason,
  type NarratorSize,
  type NarratorBox,
  type NarratorReactionKey,
  type PresenterBeat,
  type PresenterExpression,
  type PresenterMascotFiles,
  type RenderNarrator,
  type RenderNarratorWindow,
  type StageActor,
  type StageCameraKey,
  type StageMotion,
  type StagePop,
  type StageProp,
} from '@docengine/core';
import { parseMp3 } from '@docengine/providers';
import { cameraAt, LIVELY_MOUTH_RULE, longestStillMs, MOUTH_RULE, msToFrame, needsHalo, propAt, shiftTimings, specFrames, timedMouthLevels, type CameraPose, type LoudnessEnvelope, type MouthTimings } from '@docengine/render';
import sharp from 'sharp';
import { actorHalfWidth, type SpriteAspect } from './motion.ts';
import { FRAME_ASPECT, FLOOR_Y, halfWidth, MAX_OVERLAP } from './rules.ts';
import { sentencesOf, timelineCaptionWords, type AssembledSpec, type SpecScene, type SpecSentence } from './spec.ts';
import { restingPlace, type SetSurfaces } from './surfaces.ts';
import type { ShotInput, StageWord } from './types.ts';

/**
 * The narrator on screen (SW-024), planned: where a channel's profile has
 * visual.narrator, the story render's spec carries spec.narrator, which the
 * renderer draws small in the bottom-left corner over the scenes. Everything
 * here is pure code (no model call) but the corner's light, read from a set's
 * picture (cornerLumaOf).
 *
 * - The corner (clearNarratorZone): in a stage scene he is on screen in, the
 *   story's people, props and pops stand clear of his reserved corner
 *   (core's narratorZone): an actor's centre at x ≥ the corner's right edge
 *   plus its half width (about 0.27 for a 0.58 figure beside a 0.42
 *   narrator), the same for free props and for pops low enough to meet it;
 *   then every camera key looks far enough left, or zooms out toward 1, that
 *   nothing comes back into the corner on screen. A scene that still cannot
 *   be cleared is one he steps aside for ('zone'). rules.ts and motion.ts are
 *   not touched: the clamp lives here.
 * - The windows (planNarrator): he steps aside, always, for a scene that is
 *   not a stage ('template': a title card, map, document, chart, timeline,
 *   motion, painted or clip scene), whose corner cannot be cleared ('zone')
 *   or where the look judge found him in the way ('look'). Optional
 *   step-asides (the climax, an extreme wide or establishing wide shot, an
 *   insert) are taken in rank order while he is on screen more than the
 *   profile's target plus NARRATOR_TIMING.coverageSlack, never making a run
 *   away longer than the profile's maxAwayMs, and given up in reverse while
 *   he is under the target. A window lasts at least minWindowMs and a run
 *   away (made of optional step-asides only) at least minAwayMs. Windows
 *   switch at the cuts (narratorCutMs); a window is split where the halo
 *   changes, the two halves touching ('cut' between them).
 * - The track: each on-screen shot gets a beat of NARRATOR_REACTIONS (first
 *   row that holds), at most one reaction (so one gesture) a shot, reactions
 *   at least reactionGapMs apart (the climax's return excepted), repeats
 *   dropped; his rest face is the story's (NARRATOR_REST_FACE).
 * - Living (SW-031, the profile's narrator.motion 'living'): while he is at
 *   rest between reactions his face changes at each sentence boundary to
 *   follow the line's emotion (SENTENCE_FACES, existing faces only), and the
 *   spec's narrator carries the sentence ends the renderer settles him at.
 * - The mouth: the narration's loudness and words on the video's clock
 *   (timedMouthLevels), one level per frame of the whole video.
 * - The measures: the overlaps (frames where his corner meets a story face,
 *   a pop or a name label: must be 0), the report's presenter section and
 *   the 'presenter' check.
 */

// ── The profile ──────────────────────────────────────────────────────────────

/** The profile's narrator (null: none, and nothing here runs). */
export const narratorOf = (profile: Pick<ChannelProfile, 'visual'>): ChannelNarrator | null => profile.visual.narrator ?? null;

/** His reserved corner in a frame of width × height (core's narratorZone: his height, or the profile's narrator with its scale and bleed). */
export const cornerOf = (size: NarratorSize, width: number, frameHeight: number): NarratorBox => narratorZone(size, width / frameHeight).reserved;

/**
 * Where the story's people stand clear of his corner, to two decimals (the choreographer is told it): the corner's
 * right edge plus half a standing figure of `actorHeight` (0.27 for the 0.42 narrator beside a 0.58 figure; 0.33 for
 * Say What?'s, 1.4 times larger and past the frame's edges, his corner holding his art's whole reach, SW-031).
 */
export const clearOfCornerX = (narrator: NarratorSize, actorHeight = 0.58): number => Math.round((narratorZone(narrator).reserved.x1 + halfWidth({ height: actorHeight })) * 100) / 100;

/** The look judge's issue that says he is in the way: it starts with "NARRATOR:". */
export const NARRATOR_ISSUE = /^\s*NARRATOR\s*:/i;

/** The scenes the look judge found him in the way in (an issue starting "NARRATOR:"). */
export const narratorIssueScenes = (scores: readonly Pick<LookSceneScore, 'id' | 'issues'>[]): string[] => scores.filter((s) => s.issues.some((i) => NARRATOR_ISSUE.test(i))).map((s) => s.id);

/** A scene's issues without the ones about him (code steps him aside for those: no re-staging fixes them). */
export const storyIssues = (issues: readonly string[]): string[] => issues.filter((i) => !NARRATOR_ISSUE.test(i));

// ── Geometry ─────────────────────────────────────────────────────────────────

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** A little more than rounding to three decimals can take back. */
const EPS = 0.002;
/** Room left on the far side of the outermost figure when the camera frames the actors (motion.ts keeps the same). */
const FRAME_MARGIN = 0.03;
/** A name label over an actor's head: its gap above the head and its height, of the frame's height; its font size in design px. */
const LABEL = { gap: 18 / 1080, height: 0.043, fontPx: 30, padPx: 36 } as const;

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const meets = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** A box of the set as the camera shows it (the view centre 0.5 + x, 0.5 + y comes to the frame's centre, zoom about it). */
const onScreen = (b: Box, cam: CameraPose): Box => ({
  x0: 0.5 + cam.zoom * (b.x0 - 0.5 - cam.x),
  x1: 0.5 + cam.zoom * (b.x1 - 0.5 - cam.x),
  y0: 0.5 + cam.zoom * (b.y0 - 0.5 - cam.y),
  y1: 0.5 + cam.zoom * (b.y1 - 0.5 - cam.y),
});

/** A pop's box on the set (its text's width estimated from the font size, as the planner separates pops). */
export function popBox(p: Pick<StagePop, 'x' | 'y' | 'text' | 'size'>): Box {
  const w = (p.text.length * p.size * 0.62) / 1920;
  const h = (p.size * 1.25) / 1080;
  return { x0: p.x - w / 2, x1: p.x + w / 2, y0: p.y - h / 2, y1: p.y + h / 2 };
}

/** An actor's whole figure on the set (by the width of its widest pose, when the pictures' shapes are known). */
const actorBox = (a: StageActor, aspect?: SpriteAspect): Box => {
  const hw = actorHalfWidth(a, aspect);
  return { x0: a.x - hw, x1: a.x + hw, y0: a.y - a.height, y1: a.y };
};

/** An actor's face: the top NARRATOR_LAYOUT.faceShare of its figure. */
const faceBox = (a: StageActor, aspect?: SpriteAspect): Box => {
  const b = actorBox(a, aspect);
  return { ...b, y1: b.y0 + a.height * NARRATOR_LAYOUT.faceShare };
};

/** An actor's name label over its head. */
const labelBox = (a: StageActor): Box | null => {
  if (!a.label) return null;
  const w = (a.label.length * LABEL.fontPx * 0.62 + LABEL.padPx) / 1920;
  const bottom = a.y - a.height - LABEL.gap;
  return { x0: a.x - w / 2, x1: a.x + w / 2, y0: bottom - LABEL.height, y1: bottom };
};

/** A prop's half width on the frame: from its picture's shape when known, else about as wide as tall. */
const propHalfWidth = (p: Pick<StageProp, 'height' | 'sprite'>, aspect?: SpriteAspect): number => (p.height * (aspect?.(p.sprite) ?? 0.8)) / FRAME_ASPECT / 2;

const propBox = (p: Pick<StageProp, 'height' | 'sprite'>, at: { x: number; y: number; scale?: number }, aspect?: SpriteAspect): Box => {
  const s = at.scale ?? 1;
  const hw = propHalfWidth(p, aspect) * s;
  const hh = (p.height * s) / 2;
  return { x0: at.x - hw, x1: at.x + hw, y0: at.y - hh, y1: at.y + hh };
};

/** Whether a prop is moving at a time (between two keys at different places): a throw or a drop crossing the frame, which may pass the corner. */
const propMoving = (p: StageProp, ms: number): boolean => {
  const i = p.keys.findIndex((k) => k.atMs > ms);
  if (i <= 0) return false;
  const a = p.keys[i - 1]!;
  const b = p.keys[i]!;
  return a.x !== b.x || a.y !== b.y;
};

/** What of a stage scene meets his corner at a time of the scene: whole figures, props and pops (clearing), or faces, pops and labels (the overlap count). */
function cornerHit(p: RenderStageParams, ms: number, corner: NarratorBox, sceneMs: number, mode: 'clear' | 'overlap', aspect?: SpriteAspect): boolean {
  const cam = cameraAt(p.camera.keys, ms);
  const hit = (b: Box | null) => !!b && meets(onScreen(b, cam), corner);
  for (const a of p.actors) {
    if (ms < a.enter.atMs || (a.exit && ms >= a.exit.atMs)) continue;
    if (mode === 'clear' ? hit(actorBox(a, aspect)) : hit(faceBox(a, aspect)) || hit(labelBox(a))) return true;
  }
  for (const pop of p.pops) {
    if (ms < pop.atMs || ms > (pop.untilMs ?? sceneMs)) continue;
    if (hit(popBox(pop))) return true;
  }
  if (mode === 'clear') {
    for (const prop of p.props) {
      // A prop riding a shape moves with it, and a throw or a drop in flight may pass the corner.
      if (prop.attachTo !== undefined) continue;
      const st = propAt(prop, ms);
      if (!st || propMoving(prop, ms)) continue;
      if (hit(propBox(prop, st, aspect))) return true;
    }
  }
  return false;
}

/** The scene's frames (from its start, at `fps`) where something meets his corner (see cornerHit). */
export function cornerFrames(p: RenderStageParams, sceneMs: number, corner: NarratorBox, fps: number, mode: 'clear' | 'overlap', aspect?: SpriteAspect): number[] {
  const out: number[] = [];
  const frames = Math.max(1, msToFrame(sceneMs, fps));
  for (let f = 0; f < frames; f++) if (cornerHit(p, (f * 1000) / fps, corner, sceneMs, mode, aspect)) out.push(f);
  return out;
}

// ── Clearing the corner ──────────────────────────────────────────────────────

export interface ClearedCorner {
  /** The scene with its corner clear (its own params when nothing had to move). */
  params: RenderStageParams;
  /** Whether it is clear at every frame; false: he steps aside for it ('zone'), and the scene keeps its own staging. */
  cleared: boolean;
  /** Whether anything moved. */
  changed: boolean;
  /** What moved, or why it could not be cleared. */
  notes: string[];
}

/** Actors clear of the corner on the set: a centre at x ≥ the corner's edge plus its half width, spread out again (in their order) where that crowds them. */
function clearActors(actors: readonly StageActor[], corner: NarratorBox, aspect?: SpriteAspect): { actors: StageActor[]; moved: number; fits: boolean } {
  if (!actors.length) return { actors: [], moved: 0, fits: true };
  const order = actors.map((a, i) => ({ a, i })).sort((p, q) => p.a.x - q.a.x || p.i - q.i);
  const xs = order.map(({ a }) => Math.max(a.x, corner.x1 + actorHalfWidth(a, aspect)));
  // No two boxes overlapping by more than the staging rule's share (the standing figures rules.ts spreads by).
  const gap = (l: StageActor, r: StageActor) => halfWidth(l) + halfWidth(r) - MAX_OVERLAP * 2 * Math.min(halfWidth(l), halfWidth(r));
  for (let k = 1; k < xs.length; k++) xs[k] = Math.max(xs[k]!, xs[k - 1]! + gap(order[k - 1]!.a, order[k]!.a));
  // Too far right now: the group slides back left, never into the corner.
  const last = order.length - 1;
  const over = xs[last]! + actorHalfWidth(order[last]!.a, aspect) + FRAME_MARGIN - 1;
  if (over > 0) {
    const room = Math.min(...xs.map((x, k) => x - (corner.x1 + actorHalfWidth(order[k]!.a, aspect))));
    const back = Math.min(over, Math.max(0, room));
    for (let k = 0; k < xs.length; k++) xs[k] = xs[k]! - back;
  }
  const fits = xs.every((x, k) => x + actorHalfWidth(order[k]!.a, aspect) <= 1 + 1e-9);
  const out = [...actors];
  let moved = 0;
  order.forEach(({ a, i }, k) => {
    const x = Math.ceil(xs[k]! * 1000) / 1000;
    if (Math.abs(x - a.x) < 1e-9) return;
    moved++;
    out[i] = { ...a, x: clamp(x, 0, 1) };
  });
  return { actors: out, moved, fits };
}

/** A free prop's resting places clear of the corner (its last key, and any key it holds for longer than a crossing); a throw in flight may pass it. */
function clearProps(props: readonly StageProp[], corner: NarratorBox, surfaces: SetSurfaces | null | undefined, aspect?: SpriteAspect): { props: StageProp[]; moved: number } {
  let moved = 0;
  const out = props.map((prop) => {
    if (prop.attachTo !== undefined) return prop;
    let changed = false;
    const keys = prop.keys.map((k, i) => {
      const next = prop.keys[i + 1];
      const holds = !next || next.atMs - k.atMs > NARRATOR_TIMING.crossingMs;
      const inside = k.x > 0 && k.x < 1 && k.y > 0 && k.y < 1;
      const box = propBox(prop, k, aspect);
      if (!holds || !inside || !(box.y1 > corner.y0 && box.x0 < corner.x1)) return k;
      const hw = propHalfWidth(prop, aspect) * (k.scale ?? 1);
      const x = round3(corner.x1 + hw + EPS);
      changed = true;
      // On a surface of the set there, else on the floor (a prop never hangs in the air).
      const spot = restingPlace(x, prop.height, surfaces ?? null);
      const sitsClear = !meets(propBox(prop, spot, aspect), corner) && Math.abs(spot.y - k.y) > 0.01;
      const y = sitsClear ? spot.y : k.y >= corner.y0 ? round3((surfaces?.floorY ?? FLOOR_Y) - prop.height / 2) : k.y;
      return { ...k, x: sitsClear ? spot.x : x, y };
    });
    if (!changed) return prop;
    moved++;
    return { ...prop, keys };
  });
  return { props: out, moved };
}

/** Pops low enough to meet the corner moved right of it (their x lower bound becomes its edge plus their half width). */
function clearPops(pops: readonly StagePop[], corner: NarratorBox): { pops: StagePop[]; moved: number } {
  let moved = 0;
  const out = pops.map((p) => {
    const b = popBox(p);
    if (!(b.y1 > corner.y0 && b.x0 < corner.x1)) return p;
    moved++;
    return { ...p, x: round3(Math.min(1, corner.x1 + (b.x1 - b.x0) / 2 + EPS)) };
  });
  return { pops: out, moved };
}

/**
 * A camera key that shows nothing in the corner: looking far enough left that every box low enough to meet it stays
 * right of it on screen, while the frame still holds the actors on the right; where it cannot, zoomed out toward 1
 * (at 1 the camera shows the set as it is, and the set is clear).
 */
function clearKey(k: StageCameraKey, boxes: readonly Box[], right: number, corner: NarratorBox, below = Infinity): StageCameraKey {
  const fits = (zoom: number): StageCameraKey | null => {
    const room = Math.max(0, Math.floor((0.5 - 0.5 / zoom) * 1000) / 1000);
    const y = clamp(k.y, -room, room);
    let hi = room;
    for (const b of boxes) {
      // Low enough on screen to meet the corner at this zoom and height.
      if (0.5 + zoom * (b.y1 - 0.5 - y) <= corner.y0) continue;
      hi = Math.min(hi, b.x0 - 0.5 + (0.5 - corner.x1) / zoom - EPS);
    }
    const lo = Math.max(-room, right - 0.5 - 0.5 / zoom + EPS);
    if (hi < lo) return null;
    // To three decimals, kept inside the bounds (EPS is wider than the rounding).
    let x = Math.round(clamp(k.x, lo, hi) * 1000) / 1000;
    if (x > hi) x = Math.floor(hi * 1000) / 1000;
    if (x < lo) x = Math.ceil(lo * 1000) / 1000;
    if (x < lo - 1e-9 || x > hi + 1e-9) return null;
    return { ...k, zoom, x, y };
  };
  if (below > k.zoom) {
    const same = fits(k.zoom);
    if (same) return same.x === k.x && same.y === k.y ? k : same;
  }
  for (let zoom = Math.floor(Math.min(k.zoom, below - 0.01) * 50) / 50; zoom > 1; zoom = round3(zoom - 0.02)) {
    const eased = fits(zoom);
    if (eased) return eased;
  }
  return { ...k, zoom: 1, x: 0, y: 0 };
}

/**
 * A stage scene with his corner clear (see the file's comment): actors, free props and pops moved right of it on the
 * set, then each camera key eased so nothing comes back into it on screen; checked at every frame. A scene that still
 * meets it (a staging that does not fit right of the corner, an object that cannot move) is not cleared: he steps
 * aside for it, and it keeps its own staging.
 */
export function clearNarratorZone(input: RenderStageParams, sceneMs: number, corner: NarratorBox, opts: { fps: number; aspect?: SpriteAspect; surfaces?: SetSurfaces | null }): ClearedCorner {
  const { fps, aspect } = opts;
  if (!cornerFrames(input, sceneMs, corner, fps, 'clear', aspect).length) return { params: input, cleared: true, changed: false, notes: [] };
  const notes: string[] = [];
  const cast = clearActors(input.actors, corner, aspect);
  if (!cast.fits) return { params: input, cleared: false, changed: false, notes: [`its ${input.actors.length} actor(s) do not fit right of the narrator's corner`] };
  const props = clearProps(input.props, corner, opts.surfaces, aspect);
  const pops = clearPops(input.pops, corner);
  let params: RenderStageParams = { ...input, actors: cast.actors, props: props.props, pops: pops.pops };
  // Every box that may be on screen during the scene, and how far right the frame must reach to hold the actors.
  const boxes: Box[] = [...params.actors.map((a) => actorBox(a, aspect)), ...params.pops.map(popBox), ...params.props.filter((p) => p.attachTo === undefined).flatMap((p) => p.keys.filter((k, i) => !propMoving(p, k.atMs) || i === p.keys.length - 1).map((k) => propBox(p, k, aspect)))];
  const right = params.actors.length ? Math.min(1, Math.max(...params.actors.map((a) => a.x + actorHalfWidth(a, aspect))) + FRAME_MARGIN) : 0;
  const keys = params.camera.keys.map((k) => clearKey(k, boxes, right, corner));
  // Between two keys of different zooms the camera can still pass the corner (zoom and look move together): the
  // closer of the two keys around the first frame that meets it is eased further toward 1, until none does.
  for (let guard = 0; guard < 400; guard++) {
    const hit = cornerFrames({ ...params, camera: { keys } }, sceneMs, corner, fps, 'clear', aspect)[0];
    if (hit === undefined) break;
    const ms = (hit * 1000) / fps;
    const i = Math.max(0, keys.findLastIndex((k) => k.atMs <= ms));
    const j = [i, i + 1].filter((n) => n < keys.length).sort((a, b) => keys[b]!.zoom - keys[a]!.zoom)[0]!;
    if (keys[j]!.zoom <= 1) break;
    keys[j] = clearKey(keys[j]!, boxes, right, corner, keys[j]!.zoom);
  }
  const eased = keys.filter((k, i) => k !== params.camera.keys[i]).length;
  params = { ...params, camera: { keys } };
  const parsed = RenderStageParams.safeParse(params);
  if (!parsed.success || stageIssues(parsed.data, sceneMs).length) return { params: input, cleared: false, changed: false, notes: ['keeping the narrator\'s corner clear would have made the scene invalid'] };
  params = parsed.data;
  if (cast.moved) notes.push(`${cast.moved} actor(s) moved right of the narrator's corner`);
  if (props.moved) notes.push(`${props.moved} prop(s) moved right of the narrator's corner`);
  if (pops.moved) notes.push(`${pops.moved} pop(s) moved right of the narrator's corner`);
  if (eased) notes.push(`${eased} camera key(s) eased so nothing comes back into the narrator's corner`);
  const left = cornerFrames(params, sceneMs, corner, fps, 'clear', aspect);
  if (left.length) return { params: input, cleared: false, changed: false, notes: [`something still meets the narrator's corner in ${left.length} frame(s) after moving what could be moved`] };
  return { params, cleared: true, changed: true, notes };
}

// ── The corner's light ───────────────────────────────────────────────────────

/** Rec. 709 luma (0..255) of a "#rrggbb" colour. */
export function colourLuma(hex: string): number {
  const n = parseInt(hex.slice(1, 7), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
}

/**
 * The mean luma (Rec. 709, 0..255) of a set's picture inside his corner, as the stage shows it with a still camera:
 * cover-fitted to a frame of `aspect`, as ambientOf reads the set's light.
 */
export async function cornerLumaOf(bytes: Uint8Array, corner: NarratorBox, aspect = 16 / 9): Promise<number | null> {
  const W = 320;
  const H = Math.round(W / aspect);
  const frame = await sharp(bytes).resize(W, H, { fit: 'cover', position: 'centre' }).removeAlpha().raw().toBuffer();
  const x0 = Math.max(0, Math.floor(corner.x0 * W));
  const x1 = Math.min(W, Math.ceil(corner.x1 * W));
  const y0 = Math.max(0, Math.floor(corner.y0 * H));
  const y1 = Math.min(H, Math.ceil(corner.y1 * H));
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 3;
      sum += 0.2126 * frame[i]! + 0.7152 * frame[i + 1]! + 0.0722 * frame[i + 2]!;
      n++;
    }
  }
  return n ? sum / n : null;
}

/** Whether he needs his halo in a stage scene: the corner's luma (its set's picture, else its colour) under the scene's time-of-day tint is near-black. */
export function sceneHalo(params: RenderStageParams, lumas: ReadonlyMap<string, number | null>): boolean {
  const bg = params.set.background;
  const luma = (bg ? lumas.get(bg) : null) ?? colourLuma(params.set.colour);
  const tint = params.set.tint;
  const factor = tint ? 1 - tint.opacity + tint.opacity * (colourLuma(tint.colour) / 255) : 1;
  return needsHalo(luma * factor);
}

// ── The windows ──────────────────────────────────────────────────────────────

/** A scene of the spec as the planner reads it (on the video's timeline). */
export interface NarratorScene {
  id: string;
  shotKey?: string | null;
  startMs: number;
  endMs: number;
  template: string;
  params: unknown;
}

export interface NarratorPlanInput {
  /** The spec's scenes, in order (they tile the video). */
  scenes: readonly NarratorScene[];
  durationMs: number;
  shots: readonly Pick<ShotInput, 'key' | 'spec' | 'infoClass' | 'beatFunctions' | 'beatTitle' | 'beatKey' | 'emotion' | 'opener'>[];
  narrator: Pick<ChannelNarrator, 'targetCoverage' | 'maxAwayMs'>;
  /** Stage scenes whose corner cannot be cleared ('zone'). */
  blocked?: ReadonlySet<string>;
  /** Scenes the look judge found him in the way in ('look'). */
  look?: ReadonlySet<string>;
  /** Whether he needs his halo in a scene (absent: never). */
  halo?: (sceneId: string) => boolean;
  /** The delivery emotion of each spine block (his rest face). */
  emotions?: readonly DeliveryEmotion[];
  /** Living (SW-031): the narration's sentences on the video's timeline; at rest his face follows each one's emotion. Absent: the track as it always was. */
  sentences?: readonly SpecSentence[];
}

/** A window of the spec, and the scenes it holds. */
export type PlannedWindow = RenderNarratorWindow & { scenes: string[] };

export interface NarratorPlan {
  /** Per scene, in order: null on screen, else why he is away. */
  states: (NarratorAwayReason | null)[];
  windows: PlannedWindow[];
  /** The report's timeline in runs (AnimationPresenterReport.windows). */
  runs: AnimationPresenterReport['windows'];
  /** Time away by reason (all six, ms). */
  away: Record<NarratorAwayReason, number>;
  track: PresenterBeat[];
  /** The reaction each on-screen scene got (its beat's start), in order. */
  reactions: { sceneId: string; key: NarratorReactionKey; fromMs: number }[];
  restFace: PresenterExpression;
  /** The climax's scene (the first shot of the story's last TURN or REVEAL beat), if any. */
  climax: string | null;
  /** The optional step-asides taken, in the order taken. */
  taken: { sceneId: string; reason: NarratorAwayReason }[];
}

const REQUIRED = new Set<NarratorAwayReason>(['template', 'zone', 'look']);

/** His rest face for a story: the thinking face when more than NARRATOR_REST_FACE.somberShare of its spine blocks are SOMBER. */
export function restFaceOf(emotions: readonly DeliveryEmotion[]): PresenterExpression {
  const somber = emotions.filter((e) => e === 'SOMBER').length;
  return emotions.length && somber / emotions.length > NARRATOR_REST_FACE.somberShare ? NARRATOR_REST_FACE.somber : NARRATOR_REST_FACE.usual;
}

type Shot = NarratorPlanInput['shots'][number];
const beatOf = (s: Shot) => s.beatKey ?? `${s.beatTitle ?? ''}|${s.beatFunctions.join(',')}`;
const isTurn = (s: Shot) => s.beatFunctions.includes('TURN') || s.beatFunctions.includes('REVEAL');

/** The climax: the first shot of the story's last TURN or REVEAL beat (null: none). */
export function climaxShot(shots: readonly Shot[]): string | null {
  let last: string | null = null;
  shots.forEach((s, i) => {
    if (isTurn(s) && (i === 0 || beatOf(shots[i - 1]!) !== beatOf(s))) last = s.key;
  });
  return last;
}

interface Run {
  from: number;
  to: number;
  on: boolean;
}

/** Maximal runs of scenes all on screen or all away. */
function runsOf(states: readonly (NarratorAwayReason | null)[]): Run[] {
  const out: Run[] = [];
  states.forEach((s, i) => {
    const last = out[out.length - 1];
    if (last && last.on === (s === null)) last.to = i + 1;
    else out.push({ from: i, to: i + 1, on: s === null });
  });
  return out;
}

/**
 * Plans his windows over a story render (see the file's comment): who steps aside where, the windows at the cuts
 * with their halo and edges, the track of reactions, the runs and the time away by reason.
 */
export function planNarrator(a: NarratorPlanInput): NarratorPlan {
  const n = a.scenes.length;
  // The cut points: the video's start, each cut, its end.
  const at = a.scenes.map((s, i) => (i === 0 ? 0 : narratorCutMs(a.scenes[i - 1]!, s)));
  at.push(a.durationMs);
  const len = (i: number) => Math.max(0, at[i + 1]! - at[i]!);
  const spanMs = (from: number, to: number) => at[to]! - at[from]!;
  const shotOf = new Map(a.shots.map((s) => [s.key, s]));
  const shot = (i: number) => (a.scenes[i]!.shotKey ? shotOf.get(a.scenes[i]!.shotKey!) : undefined);

  const required: (NarratorAwayReason | null)[] = a.scenes.map((s) => (s.template !== 'stage' ? 'template' : a.blocked?.has(s.id) ? 'zone' : a.look?.has(s.id) ? 'look' : null));
  const climaxKey = climaxShot(a.shots);
  const climaxAt = climaxKey ? a.scenes.findIndex((s) => s.shotKey === climaxKey) : -1;

  // The optional step-asides in rank order: the climax, extreme wides then establishing wides, inserts.
  const candidates: { i: number; reason: NarratorAwayReason }[] = [];
  const add = (i: number, reason: NarratorAwayReason) => {
    if (i >= 0 && required[i] === null && !candidates.some((c) => c.i === i)) candidates.push({ i, reason });
  };
  add(climaxAt, 'climax');
  a.scenes.forEach((_, i) => shot(i)?.spec.shotType === 'EXTREME_WIDE' && add(i, 'wide'));
  a.scenes.forEach((_, i) => shot(i)?.spec.shotType === 'WIDE' && shot(i)?.opener && add(i, 'wide'));
  a.scenes.forEach((_, i) => shot(i)?.spec.shotType === 'INSERT' && add(i, 'insert'));

  /** The states with the minimum lengths applied: a short run away of optional step-asides only is given up; a short window is merged into the runs away around it. */
  const normalize = (base: readonly (NarratorAwayReason | null)[]): (NarratorAwayReason | null)[] => {
    const s = [...base];
    for (const r of runsOf(s)) {
      if (r.on || spanMs(r.from, r.to) >= NARRATOR_TIMING.minAwayMs) continue;
      if (s.slice(r.from, r.to).every((x) => x !== null && !REQUIRED.has(x))) for (let i = r.from; i < r.to; i++) s[i] = null;
    }
    const runs = runsOf(s);
    runs.forEach((r, k) => {
      if (!r.on || spanMs(r.from, r.to) >= NARRATOR_TIMING.minWindowMs) return;
      const reason = (k > 0 ? s[r.from - 1] : null) ?? (k + 1 < runs.length ? s[r.to] : null);
      if (reason) for (let i = r.from; i < r.to; i++) s[i] = reason;
    });
    return s;
  };
  const coverage = (s: readonly (NarratorAwayReason | null)[]) => s.reduce((m, x, i) => m + (x === null ? len(i) : 0), 0) / a.durationMs;
  const longestOptional = (s: readonly (NarratorAwayReason | null)[]) =>
    runsOf(s)
      .filter((r) => !r.on && s.slice(r.from, r.to).some((x) => x !== null && !REQUIRED.has(x)))
      .reduce((m, r) => Math.max(m, spanMs(r.from, r.to)), 0);
  const withTaken = (taken: readonly { i: number; reason: NarratorAwayReason }[]) => {
    const s = [...required];
    for (const c of taken) s[c.i] = c.reason;
    return normalize(s);
  };

  // Steering: optional step-asides in rank order while he is on screen more than the target plus the slack, never a
  // run away longer than maxAwayMs for them; given up in reverse while he is under the target.
  const target = a.narrator.targetCoverage;
  let taken: { i: number; reason: NarratorAwayReason }[] = [];
  let states = withTaken(taken);
  for (const c of candidates) {
    if (coverage(states) <= target + NARRATOR_TIMING.coverageSlack) break;
    const trial = withTaken([...taken, c]);
    if (trial[c.i] === null || longestOptional(trial) > a.narrator.maxAwayMs) continue;
    taken = [...taken, c];
    states = trial;
  }
  while (coverage(states) < target && taken.length) {
    taken = taken.slice(0, -1);
    states = withTaken(taken);
  }

  // The windows: each run on screen from cut to cut, split where the halo changes.
  const halo = (i: number) => a.halo?.(a.scenes[i]!.id) ?? false;
  const runs = runsOf(states);
  let windows: PlannedWindow[] = [];
  for (const r of runs.filter((x) => x.on)) {
    const parts: { from: number; to: number; halo: boolean }[] = [];
    for (let i = r.from; i < r.to; i++) {
      const last = parts[parts.length - 1];
      if (last && last.halo === halo(i)) last.to = i + 1;
      else parts.push({ from: i, to: i + 1, halo: halo(i) });
    }
    parts.forEach((p, k) =>
      windows.push({
        fromMs: at[p.from]!,
        toMs: at[p.to]!,
        halo: p.halo,
        enter: at[p.from] === 0 || k > 0 ? 'cut' : 'slide',
        exit: at[p.to] === a.durationMs || k < parts.length - 1 ? 'cut' : 'slide',
        scenes: a.scenes.slice(p.from, p.to).map((s) => s.id),
      }),
    );
  }
  windows = windows.filter((w) => w.toMs > w.fromMs);
  if (windows.length > NARRATOR_LIMITS.maxWindows) {
    // Far more cuts than any story has: one window a run, haloed where any of its scenes needs it.
    windows = runs
      .filter((x) => x.on)
      .map((r) => ({ fromMs: at[r.from]!, toMs: at[r.to]!, halo: a.scenes.slice(r.from, r.to).some((_, k) => halo(r.from + k)), enter: at[r.from] === 0 ? 'cut' : 'slide', exit: at[r.to] === a.durationMs ? 'cut' : 'slide', scenes: a.scenes.slice(r.from, r.to).map((s) => s.id) }) as PlannedWindow)
      .slice(0, NARRATOR_LIMITS.maxWindows);
  }

  // The report's runs: the windows, and the runs away split by reason.
  const reportRuns: AnimationPresenterReport['windows'] = [];
  const away = Object.fromEntries(NARRATOR_AWAY_REASONS.map((r) => [r, 0])) as Record<NarratorAwayReason, number>;
  for (const r of runs) {
    if (r.on) {
      for (const w of windows) if (w.fromMs >= at[r.from]! && w.toMs <= at[r.to]!) reportRuns.push({ fromMs: w.fromMs, toMs: w.toMs });
      continue;
    }
    for (let i = r.from; i < r.to; i++) {
      const reason = states[i]!;
      away[reason] += len(i);
      const last = reportRuns[reportRuns.length - 1];
      if (last && last.reason === reason && last.toMs === at[i]) last.toMs = at[i + 1]!;
      else reportRuns.push({ fromMs: at[i]!, toMs: at[i + 1]!, reason });
    }
  }

  // The track.
  const restFace = restFaceOf(a.emotions ?? []);
  const track = reactionTrack({ scenes: a.scenes, at, states, shot, climaxAt, restFace, durationMs: a.durationMs });
  const sceneAt = (ms: number) => {
    const i = at.findLastIndex((t, j) => j < n && t <= ms);
    return i >= 0 ? shot(i) : undefined;
  };
  const beats = a.sentences ? withSentenceFaces(track.beats, a.sentences.map((x) => ({ ...x, emotion: sceneAt(x.startMs)?.emotion ?? null })), restFace) : track.beats;
  return {
    states,
    windows,
    runs: reportRuns.filter((r) => r.toMs > r.fromMs),
    away,
    track: beats,
    reactions: track.reactions,
    restFace,
    climax: climaxAt >= 0 ? a.scenes[climaxAt]!.id : null,
    taken: taken.map((c) => ({ sceneId: a.scenes[c.i]!.id, reason: c.reason })),
  };
}

// ── The reactions ────────────────────────────────────────────────────────────

/** Which row of the reactions table holds for an on-screen scene (the first that does). */
function reactionOf(s: Shot | undefined, ctx: { climaxReturn: boolean; firstOfBeat: boolean; windowStart: boolean }): NarratorReactionKey {
  const fn = (f: BeatFunction) => !!s?.beatFunctions.includes(f);
  const e = s?.emotion ?? null;
  if (ctx.climaxReturn) return 'climaxReturn';
  if (s && ctx.firstOfBeat && isTurn(s)) return 'turn';
  if (s && (s.infoClass === 'UNCERTAIN' || s.spec.uncertaintyDevice === 'COMPETING_VERSIONS')) return 'uncertain';
  if (s?.spec.uncertaintyDevice === 'LABELLED_LEGEND') return 'legend';
  if (fn('INVESTIGATION')) return 'investigation';
  if (e === 'EXCITED' || fn('ESCALATION')) return 'excited';
  if (e === 'TENSE' || fn('STAKES') || fn('CONFLICT')) return 'tense';
  if (e === 'SOMBER' || e === 'REFLECTIVE') return 'somber';
  if (ctx.windowStart) return 'handover';
  return 'rest';
}

function reactionTrack(a: {
  scenes: readonly NarratorScene[];
  at: readonly number[];
  states: readonly (NarratorAwayReason | null)[];
  shot: (i: number) => Shot | undefined;
  climaxAt: number;
  restFace: PresenterExpression;
  durationMs: number;
}): { beats: PresenterBeat[]; reactions: NarratorPlan['reactions'] } {
  const face = (e: (typeof NARRATOR_REACTIONS)[NarratorReactionKey]['expression']): PresenterExpression => (e === 'rest' ? a.restFace : e);
  const rest = { expression: a.restFace, pose: 'front' as const };
  const same = (x: { expression: string; pose: string }, y: { expression: string; pose: string }) => x.expression === y.expression && x.pose === y.pose;
  // The climax's return: the first scene on screen after the run away that holds the climax.
  let climaxReturn = -1;
  if (a.climaxAt >= 0 && a.states[a.climaxAt] !== null) {
    let j = a.climaxAt;
    while (j < a.states.length && a.states[j] !== null) j++;
    climaxReturn = j < a.states.length ? j : -1;
  }
  const beats: PresenterBeat[] = [{ fromMs: 0, ...rest }];
  const reactions: NarratorPlan['reactions'] = [];
  const push = (fromMs: number, b: { expression: PresenterExpression; pose: PresenterBeat['pose'] }) => {
    const ms = Math.round(fromMs);
    const last = beats[beats.length - 1]!;
    if (ms <= last.fromMs) beats[beats.length - 1] = { ...b, fromMs: last.fromMs };
    else beats.push({ fromMs: ms, ...b });
  };
  let cur: { expression: PresenterExpression; pose: PresenterBeat['pose'] } = rest;
  let holdUntil: number | null = null;
  let lastReaction = -Infinity;
  for (let i = 0; i < a.scenes.length; i++) {
    if (a.states[i] !== null) continue;
    const t = a.at[i]!;
    const end = a.at[i + 1]!;
    if (holdUntil !== null && holdUntil <= t) {
      push(holdUntil, rest);
      cur = rest;
      holdUntil = null;
    }
    const s = a.shot(i);
    const prev = i > 0 ? a.shot(i - 1) : undefined;
    const firstOfBeat = !!s && (!prev || beatOf(prev) !== beatOf(s));
    let key = reactionOf(s, { climaxReturn: i === climaxReturn, firstOfBeat, windowStart: i === 0 || a.states[i - 1] !== null });
    if (key !== 'rest') {
      const r = NARRATOR_REACTIONS[key];
      const b = { expression: face(r.expression), pose: r.pose };
      const until = r.holdMs === 'shot' ? end : t + r.holdMs;
      if (same(b, cur)) {
        // The same face and pose already showing: it carries on (no new reaction).
        holdUntil = same(b, rest) ? null : Math.max(holdUntil ?? 0, until);
        continue;
      }
      if (key === 'climaxReturn' || t - lastReaction >= NARRATOR_TIMING.reactionGapMs) {
        push(t, b);
        reactions.push({ sceneId: a.scenes[i]!.id, key, fromMs: Math.round(t) });
        cur = b;
        lastReaction = t;
        holdUntil = until;
        continue;
      }
      key = 'rest';
    }
    // At rest: a reaction still holding returns to rest when its time is up.
    if (holdUntil !== null && holdUntil > t) continue;
    if (!same(cur, rest)) {
      push(t, rest);
      cur = rest;
    }
    holdUntil = null;
  }
  if (holdUntil !== null && holdUntil < a.durationMs && !same(cur, rest)) push(holdUntil, rest);
  // Repeats dropped (a beat the same as the one before), at most maxBeats.
  const out = beats.filter((b, i) => i === 0 || !same(b, beats[i - 1]!));
  return { beats: out.slice(0, NARRATOR_LIMITS.maxBeats), reactions };
}

// ── Living: a face for each sentence (SW-031) ────────────────────────────────

/** His face for a line of each emotion while he is at rest ('rest': the story's rest face). Every one talks (PRESENTER_SPEAKING_EXPRESSIONS). */
export const SENTENCE_FACES = {
  NEUTRAL: 'rest',
  CURIOUS: 'investigating',
  TENSE: 'skeptical',
  SOMBER: 'thinking',
  EXCITED: 'excited',
  REFLECTIVE: 'thinking',
} as const satisfies Record<DeliveryEmotion, PresenterExpression | 'rest'>;

/** A sentence's face: its emotion's; a neutral line's question is skeptical and its exclamation excited (never a grin in a somber story). */
export function sentenceFace(emotion: DeliveryEmotion | null, mark: SpecSentence['mark'], restFace: PresenterExpression): PresenterExpression {
  const own = SENTENCE_FACES[emotion ?? 'NEUTRAL'];
  if (own !== 'rest') return own;
  if (mark === '?') return 'skeptical';
  if (mark === '!' && restFace !== NARRATOR_REST_FACE.somber) return 'excited';
  return restFace;
}

/**
 * The track with his face changing at each sentence boundary while he is at rest (the rest face, standing front):
 * from the middle of the pause between two sentences, the next one's face (sentenceFace). A reaction is never
 * changed or cut short; before the first sentence he keeps the rest face. Repeats dropped, at most maxBeats.
 */
export function withSentenceFaces(track: readonly PresenterBeat[], sentences: readonly (SpecSentence & { emotion: DeliveryEmotion | null })[], restFace: PresenterExpression): PresenterBeat[] {
  const changes = sentences.map((x, i) => ({ fromMs: i === 0 ? x.startMs : Math.round((sentences[i - 1]!.endMs + x.startMs) / 2), face: sentenceFace(x.emotion, x.mark, restFace) }));
  const faceAt = (ms: number) => changes.findLast((c) => c.fromMs <= ms)?.face ?? restFace;
  const out: PresenterBeat[] = [];
  const push = (b: PresenterBeat) => {
    const last = out[out.length - 1];
    if (last && last.expression === b.expression && last.pose === b.pose) return;
    if (last && b.fromMs <= last.fromMs) out[out.length - 1] = { ...b, fromMs: last.fromMs };
    else out.push(b);
  };
  track.forEach((b, i) => {
    const atRest = b.expression === restFace && b.pose === 'front';
    if (!atRest) return push(b);
    const to = track[i + 1]?.fromMs ?? Infinity;
    push({ ...b, expression: faceAt(b.fromMs) });
    for (const c of changes) if (c.fromMs > b.fromMs && c.fromMs < to) push({ fromMs: c.fromMs, expression: c.face, pose: 'front' });
  });
  return out.slice(0, NARRATOR_LIMITS.maxBeats);
}

// ── The spec, the measures, the report ───────────────────────────────────────

/** The characters of a narration as its voice timed them (NarrationAlignment's), on some clock. */
export type NarrationCharacters = NonNullable<MouthTimings['characters']>;

/**
 * The lively mouth (SW-031, the profile's narrator.mouth 'lively'): the syllabic rule, with the narration's characters
 * where the voice timed them (on the narration's clock, moved by `offsetMs` onto the video's as its words are), and
 * every timing moved onto the clock the narration is heard on (`lateMs`, narrationLateMs).
 */
export interface LivelyMouth {
  characters?: NarrationCharacters | null;
  /** Where the narration starts on the video's timeline (the assembled spec's offsetMs: the title card). */
  offsetMs: number;
  lateMs: number;
}

/**
 * The mouth over the whole video, one level a frame: the narration's loudness and words on the video's clock (none
 * metered: at rest). With `lively`, the syllabic rule on the timings as heard; without, the restrained rule as before.
 */
export function narratorMouth(envelope: LoudnessEnvelope | null, words: readonly { startMs: number; endMs: number }[], frames: number, lively?: LivelyMouth): Uint8Array {
  const n = Math.min(frames, NARRATOR_LIMITS.maxFrames);
  if (!envelope) return new Uint8Array(n).fill(MOUTH_LEVEL.rest);
  if (!lively) return timedMouthLevels(envelope, { words }, n, MOUTH_RULE).subarray(0, n);
  const characters = lively.characters ? shiftTimings({ words: [], characters: lively.characters }, lively.offsetMs).characters : null;
  const levels = timedMouthLevels(envelope, shiftTimings({ words, characters }, lively.lateMs), n, LIVELY_MOUTH_RULE);
  return levels.subarray(0, n);
}

/**
 * The samples an MP3 decoder plays before a file's first sound when the file does not say to skip them: the encoder's
 * delay (576, LAME's) and the decoder's own (529). A narration joined from MP3 takes (joinClips) carries no such
 * header, so it is heard this much after the clock its words were timed on (measured on locally encoded takes through
 * a sample's timing path: 23.9 to 25.1 ms at 44.1 kHz, SW-031).
 */
export const MP3_PRIMING_SAMPLES = 1105;

/** How long after its timings' clock a narration file is heard (ms): an MP3 without a gapless header (its priming), else 0. */
export function narrationLateMs(bytes: Uint8Array, mimeType: string): number {
  if (mimeType !== 'audio/mpeg') return 0;
  try {
    const info = parseMp3(bytes);
    // A file that keeps its own Xing/Info header tells the decoder to skip the priming.
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, (info.ranges[0]?.start ?? 0) + 4))).toString('latin1');
    if (/Xing|Info/.test(head)) return 0;
    return (MP3_PRIMING_SAMPLES / info.sampleRate) * 1000;
  } catch {
    return 0;
  }
}

/**
 * The frames he is drawn with his mouth open while no narration word is heard (core's narratorMouthOffFrames, the
 * Judge's own rule) over the mouth levels the spec carries; null when the narration has no word timings.
 */
export const mouthOffFrames = (levels: ArrayLike<number>, windows: readonly Pick<RenderNarratorWindow, 'fromMs' | 'toMs'>[], words: readonly { startMs: number; endMs: number }[], fps: number): number | null =>
  words.length ? narratorMouthOffFrames(levels, windows, words, fps) : null;

/**
 * The frames of the video where his corner meets a story face, a pop or a name label while he is on screen (the top
 * NARRATOR_LAYOUT.faceShare of an actor's figure; pops and labels as drawn): it must be 0.
 */
export function narratorOverlaps(scenes: readonly NarratorScene[], windows: readonly Pick<RenderNarratorWindow, 'fromMs' | 'toMs'>[], corner: NarratorBox, fps: number, aspect?: SpriteAspect): number {
  let count = 0;
  for (const s of scenes) {
    if (s.template !== 'stage') continue;
    const p = RenderStageParams.safeParse(s.params);
    if (!p.success) continue;
    const from = msToFrame(s.startMs, fps);
    const to = msToFrame(s.endMs, fps);
    for (const w of windows) {
      const a = Math.max(from, msToFrame(w.fromMs, fps));
      const b = Math.min(to, msToFrame(w.toMs, fps));
      for (let f = a; f < b; f++) if (cornerHit(p.data, (f * 1000) / fps - s.startMs, corner, s.endMs - s.startMs, 'overlap', aspect)) count++;
    }
  }
  return count;
}

/** What a run away is made of, for the check's detail ("2 maps", "the climax"). */
function awayWhat(scenes: readonly NarratorScene[], states: readonly (NarratorAwayReason | null)[], at: readonly number[], run: { fromMs: number; toMs: number }): string {
  const counts = new Map<string, number>();
  scenes.forEach((s, i) => {
    const reason = states[i];
    if (reason === null || reason === undefined || at[i]! < run.fromMs || at[i + 1]! > run.toMs) return;
    const what = reason === 'template' ? (s.id === 'title' ? 'title card' : s.template) : { zone: 'uncleared corner', look: 'look-judge step-aside', climax: 'climax', wide: 'wide shot', insert: 'insert' }[reason];
    counts.set(what, (counts.get(what) ?? 0) + 1);
  });
  return [...counts].map(([what, k]) => (what === 'climax' || what === 'title card' ? `the ${what}` : `${k} ${what}${k === 1 ? '' : what.endsWith('h') ? 'es' : 's'}`)).join(', ');
}

/** The render report's presenter section (AnimationPresenterReport): the tally of the spec's windows, the runs, the time away by reason, the overlaps. */
export function presenterReport(
  plan: Pick<NarratorPlan, 'windows' | 'runs' | 'away'>,
  narrator: Pick<ChannelNarrator, 'targetCoverage' | 'minCoverage'>,
  durationMs: number,
  overlaps: number,
  mouthOff: number | null = null,
): AnimationPresenterReport {
  const t = narratorTally(plan.windows, durationMs);
  return {
    coverage: Math.round(t.coverage * 10000) / 10000,
    target: narrator.targetCoverage,
    min: narrator.minCoverage,
    onMs: Math.round(t.onMs),
    awayMs: Math.round(t.awayMs),
    longestAwayMs: Math.round(t.longestAwayMs),
    windows: plan.runs,
    away: plan.away,
    overlaps,
    mouthOffFrames: mouthOff,
  };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The render's 'presenter' check: ok when he is on screen at least the profile's floor and his corner met nothing. */
export function presenterCheck(r: AnimationPresenterReport, scenes: readonly NarratorScene[], plan: Pick<NarratorPlan, 'states'>): AnimationCheck {
  const ok = r.coverage >= r.min && r.overlaps === 0;
  const at = scenes.map((s, i) => (i === 0 ? 0 : narratorCutMs(scenes[i - 1]!, s)));
  at.push(r.onMs + r.awayMs);
  const tally = r.windows.length || r.onMs + r.awayMs > 0 ? narratorTally(r.windows.filter((w) => !w.reason), r.onMs + r.awayMs) : null;
  const longest = tally?.away.reduce((m, x) => (x.toMs - x.fromMs > m.toMs - m.fromMs ? x : m), { fromMs: 0, toMs: 0 });
  const what = longest && longest.toMs > longest.fromMs ? awayWhat(scenes, plan.states, at, longest) : '';
  const detail = `on screen ${pct(r.coverage)} of the story (target ${pct(r.target)}, floor ${pct(r.min)}); ${r.longestAwayMs ? `longest away ${(r.longestAwayMs / 1000).toFixed(1)} s${what ? ` (${what})` : ''}` : 'never away'}; ${r.overlaps} overlap(s) of his corner with a face, a pop or a label`;
  return { name: 'presenter', ok, detail };
}

// ── The whole narrator of a build ────────────────────────────────────────────

/** The settles' times (ms, strictly increasing, at most maxBeats): where each sentence that ends with a mark ends. */
export const sentenceEnds = (sentences: readonly SpecSentence[]): number[] =>
  [...new Set(sentences.filter((x) => x.mark !== null).map((x) => Math.round(x.endMs)))].sort((x, y) => x - y).slice(0, NARRATOR_LIMITS.maxBeats);

export interface NarrateInput {
  /** The built scenes on the narration clock (buildScenes' final), their stills and report rows (changed in place where a corner was cleared). */
  final: readonly SpecScene[];
  stills: { id: string; longestStillMs: number; ok: boolean; fixed: boolean }[];
  reports: { id: string; notes: string[] }[];
  /** buildScenes' corners: each stage scene's params with the corner clear, or null where it cannot be cleared. */
  corners: ReadonlyMap<string, ClearedCorner>;
  /** The spec assembled from scenes, with or without the narrator. */
  assemble: (scenes: readonly SpecScene[], narrator?: RenderNarrator) => AssembledSpec;
  shots: NarratorPlanInput['shots'];
  narrator: ChannelNarrator;
  files: PresenterMascotFiles;
  /** Scenes the look judge found him in the way in. */
  look?: ReadonlySet<string>;
  /** A set's picture → the mean luma of his corner in it (null: not measured). */
  lumas?: ReadonlyMap<string, number | null>;
  emotions?: readonly DeliveryEmotion[];
  /** The narration's words on the narration clock, as the script writes them: with narrator.motion 'living', his sentences (SW-031). */
  words?: readonly StageWord[];
  /** The narration's characters on the narration clock, where its voice timed them: with narrator.mouth 'lively', its bilabials close his mouth (SW-031). */
  characters?: NarrationCharacters | null;
  /** How long after its timings' clock the narration is heard (narrationLateMs): the lively mouth is timed on the sound. */
  narrationLateMs?: number;
  /** The narration metered on the video's clock (null: not metered, the mouth rests). */
  envelope: LoudnessEnvelope | null;
  maxHold: number;
  motion: StageMotion;
  aspect?: SpriteAspect;
}

export interface Narrated {
  /** The scenes as rendered: those he is on screen in staged with his corner clear. */
  final: SpecScene[];
  assembled: AssembledSpec;
  plan: NarratorPlan;
  report: AnimationPresenterReport;
  check: AnimationCheck;
  /** The mouth levels the spec carries (one a frame). */
  mouth: Uint8Array;
  notes: string[];
}

/**
 * The spec with its narrator: his windows planned over the assembled scenes, the scenes he is on screen in staged
 * with his corner clear, his track and mouth, the spec assembled again with spec.narrator; then the overlaps, the
 * report's presenter section and the 'presenter' check.
 */
export function narrate(a: NarrateInput): Narrated {
  const first = a.assemble(a.final);
  const living = a.narrator.motion === 'living';
  const { spec } = first;
  // Living (SW-031): the narration's sentences on the video's timeline, from the words as the captions show them.
  const sentences = living ? sentencesOf(timelineCaptionWords(a.words ?? [], first.offsetMs, spec.durationMs)) : [];
  const blocked = new Set([...a.corners].filter(([, c]) => !c.cleared).map(([id]) => id));
  const paramsOf = new Map(a.final.map((s) => [s.id, s.params]));
  const plan = planNarrator({
    scenes: spec.scenes,
    durationMs: spec.durationMs,
    shots: a.shots,
    narrator: a.narrator,
    blocked,
    ...(a.look ? { look: a.look } : {}),
    halo: (id) => {
      const c = a.corners.get(id);
      const p = RenderStageParams.safeParse(c?.cleared ? c.params : paramsOf.get(id));
      return p.success && sceneHalo(p.data, a.lumas ?? new Map());
    },
    ...(a.emotions ? { emotions: a.emotions } : {}),
    ...(living ? { sentences } : {}),
  });
  const on = new Set(spec.scenes.filter((_, i) => plan.states[i] === null).map((s) => s.id));
  const notes: string[] = [];
  const scenes = a.final.map((s) => {
    const c = a.corners.get(s.id);
    const row = a.reports.find((r) => r.id === s.id);
    const i = spec.scenes.findIndex((x) => x.id === s.id);
    const reason = i >= 0 ? plan.states[i] : null;
    if (reason === 'zone') row?.notes.push(`the narrator steps aside: ${c?.notes.join('; ') || 'his corner could not be cleared'}`);
    if (reason === 'look') row?.notes.push('the narrator steps aside: the look judge found him in the way');
    if (reason && reason !== 'zone' && reason !== 'look' && reason !== 'template') row?.notes.push(`the narrator steps aside (${reason}): the shot plays full frame`);
    if (!on.has(s.id) || !c?.cleared || !c.changed) return s;
    row?.notes.push(...c.notes);
    const still = a.stills.find((x) => x.id === s.id);
    if (still) {
      const longest = longestStillMs(c.params, s.endMs - s.startMs, a.motion);
      Object.assign(still, { longestStillMs: longest, ok: longest <= a.maxHold });
    }
    return { ...s, params: c.params };
  });
  // Lively (SW-031): the syllabic rule, with the characters on the video's clock, timed on the narration as heard.
  const lively: LivelyMouth | undefined = a.narrator.mouth === 'lively' ? { characters: a.characters ?? null, offsetMs: first.offsetMs, lateMs: a.narrationLateMs ?? 0 } : undefined;
  const levels = narratorMouth(a.envelope, first.timelineWords, specFrames(spec), lively);
  const windows = plan.windows.map(({ scenes: _s, ...w }) => w);
  const narrator: RenderNarrator = {
    files: a.files,
    height: a.narrator.height,
    // Bigger and a bit off the screen (SW-031): the profile's scale and bleed, when it has them.
    ...(a.narrator.scale !== undefined ? { scale: a.narrator.scale } : {}),
    ...(a.narrator.bleed ? { bleed: a.narrator.bleed } : {}),
    windows,
    track: plan.track,
    mouth: { levels: encodeMouthLevels(levels) },
    // Living (SW-031): where each sentence ends, he settles.
    ...(living ? { motion: { sentenceEndsMs: sentenceEnds(sentences) } } : {}),
  };
  const assembled = a.assemble(scenes, narrator);
  const corner = narratorZone(a.narrator, assembled.spec.width / assembled.spec.height).reserved;
  const overlaps = narratorOverlaps(assembled.spec.scenes, windows, corner, assembled.spec.fps, a.aspect);
  const report = presenterReport(plan, a.narrator, assembled.spec.durationMs, overlaps, mouthOffFrames(levels, windows, assembled.timelineWords, assembled.spec.fps));
  const check = presenterCheck(report, assembled.spec.scenes, plan);
  if (plan.taken.length) notes.push(`the narrator steps aside for ${plan.taken.map((t) => `${t.sceneId} (${t.reason})`).join(', ')} to land near his target of ${pct(a.narrator.targetCoverage)}`);
  return { final: scenes, assembled, plan, report, check, mouth: levels, notes };
}
