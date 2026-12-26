import type { NarratorBox, RenderStageParams, StageActor, StageProp } from '@docengine/core';
import { actorXAt, cameraAt, facingAt, poseIndexAt, propAt, type CameraPose } from '@docengine/render';
import { actorHalfWidth, poseShift, type SpriteAspect } from './motion.ts';
import { isKept } from './prop-cuts.ts';
import { FLOOR_Y, FRAME_ASPECT, flies, halfWidth, isInsertCard } from './rules.ts';
import { restacked, type SetSurfaces } from './surfaces.ts';
import { topsOf } from './prop-tops.ts';

/**
 * Nothing that must be seen under the burned captions (KI-739).
 *
 * The narration's captions are burned over the bottom middle of the picture: the channel's caption look's block with
 * its lines on screen (core's captionBlock; Say What?'s x 0.25–0.75, y 0.71–0.93). The stage stands everyone on one
 * floor line near the bottom of the frame and rests small objects on it, so a story's key objects sat right under the
 * captions: render 4 of story 1 had the fake bombs at the hangar door, the burner phones, the calendar, the cash sacks
 * and the zip ties under them in 22 of its 107 scenes, and the hand-made cut moved about 30 shots' worth by hand.
 *
 * - The check (the cut's): a prop whose drawn box, as the camera shows it, is at least half inside the band for at least
 *   a quarter of the time it is on screen; a person whose face (the top 22% of the pose drawn) is at least half inside
 *   it, or whose hands (the middle of the drawing, 35–65% from its top) are at least 60% inside it, for a quarter of
 *   their time. A prop riding a shape, a piece of the set and a large object (a vehicle) are not checked; nor is an
 *   insert card, whose one object is the middle of the picture.
 * - The fix, in code (no call): a resting prop under the band is set down where it is clear of the band all through
 *   the shot, as the camera moves: the nearest spot along its own line or on a table top of its set (the least way
 *   from where it was), inside the frame, clear of the narrator's corner where the channel has one, not behind a person
 *   (a resting prop stands behind them) and not on another prop. A prop that only slides a little along its line (a
 *   phone pushed across a desk), or drops in from above the picture onto it, is moved with its whole path along that
 *   line; one thrown from a hand or coming in at a side keeps its path (the throw and the way in are the story's). A
 *   person is never moved here (where they stand is the
 *   staging's, and keeps its spot in the place): a face or hands under the band is reported, and the camera is
 *   re-framed for them once it is final for the shot (captions-camera.ts, KI-894); a person is still never moved.
 * - What is left is the staging rule 'captions': the shot is re-staged once with the reason, and what still breaks it
 *   after that is in the render's checks.
 * - Before all that, the choreographer is told where the captions are (captionsRule): in render 4 the people stood at
 *   the sides with the objects between them, where no move in code can help (a resting prop stands behind the people,
 *   and the narrator owns the left corner), so the objects are staged clear of the captions from the start.
 */

/**
 * Added to the render's checkpoint version where the channel has staging rules and its look burns captions (KI-739):
 * the choreographer is told where the captions are and the staging rule 'captions' is checked before the render, so
 * saved answers from before are not reused. Every other render's version is as it was.
 */
export const CAPTIONS_STAGING_SUFFIX = 'captions-1';

export const CAPTIONS_CLEAR = {
  /** A prop is under the captions at a moment when at least this share of its drawn box (inside the frame) is in the band. */
  propShare: 0.5,
  /** A face (the top `faceTop` of the pose drawn) when at least this share of it is. */
  faceShare: 0.5,
  faceTop: 0.22,
  /** Hands (the middle of the drawing, `hands` of its height from its top) when at least this share of it is. */
  handsShare: 0.6,
  hands: [0.35, 0.65] as readonly [number, number],
  /** Reported when under the captions for at least this share of its time on screen. */
  minTime: 0.25,
  /** The moments looked at, ms apart. */
  stepMs: 100,
  /** A spot a prop is moved to keeps at least this share of its box inside the frame at every moment… */
  inFrame: 0.9,
  /** …at most this share of it behind a person (a resting prop stands behind them)… */
  behindPeople: 0.25,
  /** …and overlaps another prop by at most this share of the smaller one. */
  onProps: 0.1,
  /** The spots tried along a line, this share of the frame's width apart. */
  step: 0.01,
  /** A moving prop is moved with its whole path only when the path stays within this share of the frame's width. */
  maxSlide: 0.12,
} as const;

/** What is under the captions: a prop, a person's face, or their hands; for this share of its time on screen. */
export interface CaptionHit {
  kind: 'prop' | 'face' | 'hands';
  /** The prop's or the actor's id. */
  id: string;
  share: number;
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const FRAME: Box = { x0: 0, x1: 1, y0: 0, y1: 1 };
const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
const inter = (a: Box, b: Box): Box => ({ x0: Math.max(a.x0, b.x0), x1: Math.min(a.x1, b.x1), y0: Math.max(a.y0, b.y0), y1: Math.min(a.y1, b.y1) });
const meets = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** A box of the set as the camera shows it (the view centre 0.5 + x, 0.5 + y comes to the frame's centre, zoom about it). */
export const onScreen = (b: Box, cam: CameraPose): Box => ({
  x0: 0.5 + cam.zoom * (b.x0 - 0.5 - cam.x),
  x1: 0.5 + cam.zoom * (b.x1 - 0.5 - cam.x),
  y0: 0.5 + cam.zoom * (b.y0 - 0.5 - cam.y),
  y1: 0.5 + cam.zoom * (b.y1 - 0.5 - cam.y),
});

/** The share of a box that is inside the frame. */
export const frameShare = (b: Box): number => (area(b) > 0 ? area(inter(b, FRAME)) / area(b) : 0);

/** The share of a box's part inside the frame that lies in the band (0 when none of it is in the frame). */
export const bandShare = (b: Box, band: Box): number => {
  const c = inter(b, FRAME);
  const a = area(c);
  return a > 0 ? area(inter(c, band)) / a : 0;
};

/** A prop's half width on the frame: from its picture's shape when known, else about as wide as tall (narrator.ts's). */
const propHalfWidth = (p: Pick<StageProp, 'height' | 'sprite'>, aspect?: SpriteAspect): number => (p.height * (aspect?.(p.sprite) ?? 0.8)) / FRAME_ASPECT / 2;

/** A prop's drawn box with its centre at `at` (its key's or its state's scale). */
export const propBox = (p: Pick<StageProp, 'height' | 'sprite'>, at: { x: number; y: number; scale?: number | undefined }, aspect?: SpriteAspect): Box => {
  const s = at.scale ?? 1;
  const hw = propHalfWidth(p, aspect) * s;
  const hh = (p.height * s) / 2;
  return { x0: at.x - hw, x1: at.x + hw, y0: at.y - hh, y1: at.y + hh };
};

/**
 * The pose an actor shows at a time, drawn at its share of the actor's height, its feet where they stand (moved
 * sideways with the pose, KI-735, mirrored the way it faces then, KI-740).
 */
export function figureAt(a: StageActor, ms: number, aspect?: SpriteAspect): Box {
  const pose = a.poses[poseIndexAt(a.poses, ms)]!;
  const h = a.height * (pose.scale ?? 1);
  const shape = aspect?.(pose.sprite);
  const hw = shape ? (h * shape) / FRAME_ASPECT / 2 : halfWidth({ height: h });
  const x = actorXAt(a, ms) + poseShift({ height: a.height, flip: facingAt(a, ms) }, pose);
  return { x0: x - hw, x1: x + hw, y0: a.y - h, y1: a.y };
}

/** An actor's whole figure at its widest pose (what a resting prop may not stand behind). */
const widestFigure = (a: StageActor, aspect?: SpriteAspect): Box => {
  const hw = actorHalfWidth(a, aspect);
  return { x0: a.x - hw, x1: a.x + hw, y0: a.y - a.height, y1: a.y };
};

/** The moments of a scene looked at. */
const momentsOf = (sceneMs: number): number[] => {
  const out: number[] = [];
  for (let ms = 0; ms < sceneMs; ms += CAPTIONS_CLEAR.stepMs) out.push(ms);
  return out;
};

/** Whether a prop is one the captions must leave clear: not riding a shape, not a piece of the set, not a large object, not a thing in the air (KI-802). */
// Not an object carried on from the shot before (KI-766): the place's, not the shot's, and where it was left.
const isChecked = (prop: StageProp, large?: ReadonlySet<string>) => prop.attachTo === undefined && !prop.piece && !large?.has(prop.sprite) && !flies(prop) && !isKept(prop);

export interface CaptionOptions {
  /** A sprite's width against its height (absent: a standing figure's, a prop about as wide as tall). */
  aspect?: SpriteAspect;
  /** The large objects' sprites (a vehicle): not checked, never moved. */
  large?: ReadonlySet<string>;
}

/** The moments of a scene, each with the camera as it is then. */
const viewsOf = (p: RenderStageParams, sceneMs: number) => momentsOf(sceneMs).map((ms) => ({ ms, cam: cameraAt(p.camera.keys, ms) }));

/** How long (a share of its time on screen) a prop is under the band, its drawn box as the camera shows it. */
function propUnder(prop: StageProp, views: readonly { ms: number; cam: CameraPose }[], band: Box, aspect?: SpriteAspect): { on: number; under: number } {
  let on = 0;
  let under = 0;
  for (const { ms, cam } of views) {
    const st = propAt(prop, ms);
    if (!st || st.scale < 0.2) continue;
    const b = onScreen(propBox(prop, st, aspect), cam);
    if (frameShare(b) <= 0) continue;
    on++;
    if (bandShare(b, band) >= CAPTIONS_CLEAR.propShare) under++;
  }
  return { on, under };
}

/** What of a stage scene is under the captions' band (see the file's comment), props first, in the scene's order. */
export function captionHits(p: RenderStageParams, sceneMs: number, band: NarratorBox, o: CaptionOptions = {}): CaptionHit[] {
  if (isInsertCard(p)) return [];
  const C = CAPTIONS_CLEAR;
  const views = viewsOf(p, sceneMs);
  const hits: CaptionHit[] = [];
  for (const prop of p.props) {
    if (!isChecked(prop, o.large)) continue;
    const { on, under } = propUnder(prop, views, band, o.aspect);
    if (on && under / on >= C.minTime) hits.push({ kind: 'prop', id: prop.id, share: round2(under / on) });
  }
  for (const a of p.actors) {
    let on = 0;
    let face = 0;
    let hands = 0;
    for (const { ms, cam } of views) {
      if (ms < a.enter.atMs || (a.exit && ms >= a.exit.atMs)) continue;
      const fig = figureAt(a, ms, o.aspect);
      if (frameShare(onScreen(fig, cam)) <= 0) continue;
      on++;
      const h = fig.y1 - fig.y0;
      if (bandShare(onScreen({ ...fig, y1: fig.y0 + h * C.faceTop }, cam), band) >= C.faceShare) face++;
      if (bandShare(onScreen({ ...fig, y0: fig.y0 + h * C.hands[0], y1: fig.y0 + h * C.hands[1] }, cam), band) >= C.handsShare) hands++;
    }
    if (on && face / on >= C.minTime) hits.push({ kind: 'face', id: a.id, share: round2(face / on) });
    else if (on && hands / on >= C.minTime) hits.push({ kind: 'hands', id: a.id, share: round2(hands / on) });
  }
  return hits;
}

/** A line a prop can rest on: the floor, or the top of a surface of the set, over its usable width. */
interface Line {
  on: string;
  /** Where an object's bottom sits. */
  y: number;
  x0: number;
  x1: number;
}

/** How far a prop's bottom may be from a line and still rest on it (surfaces.ts's REST_TOLERANCE). */
const ON_LINE = 0.012;

/** The lines of a set: its floor across the frame, then the tops of its surfaces. */
const linesOf = (s: SetSurfaces | null | undefined): Line[] => [{ on: 'the floor', y: s?.floorY ?? FLOOR_Y, x0: 0, x1: 1 }, ...(s?.surfaces ?? []).map((u) => ({ on: u.label, y: u.y, x0: u.x0, x1: u.x1 }))];

/** The line a prop's key rests on (its bottom on it, its centre over it), or null. */
const lineUnder = (lines: readonly Line[], prop: StageProp, k: { x: number; y: number; scale?: number | undefined }): Line | null =>
  lines.find((l) => Math.abs(k.y + (prop.height * (k.scale ?? 1)) / 2 - l.y) <= ON_LINE && k.x >= l.x0 - 0.02 && k.x <= l.x1 + 0.02) ?? null;

interface Spot {
  prop: StageProp;
  /** The line it now rests on, and whether that is the one it was on. */
  on: string;
  along: boolean;
}

/**
 * The nearest spot clear of the captions for a prop under them (see the file's comment), or null: a resting prop along
 * any line of its set, a short slide or a drop from above along its own line moved whole; `others` are the scene's
 * other props as staged.
 */
function clearSpot(prop: StageProp, others: readonly StageProp[], p: RenderStageParams, views: readonly { ms: number; cam: CameraPose }[], band: Box, o: CaptionOptions & { surfaces?: SetSurfaces | null; avoid?: NarratorBox | null }): Spot | null {
  const C = CAPTIONS_CLEAR;
  const keys = prop.keys;
  const first = keys[0]!;
  // Where it comes to rest: the path is moved by this key, which must rest inside the frame.
  const landing = keys[keys.length - 1]!;
  const resting = (prop.placement ?? 'rests') === 'rests';
  // A thing drawn in a thought bubble stays in it.
  if (p.shapes.some((sh) => sh.kind === 'bubble' && Math.abs(landing.x - sh.x) <= sh.w / 2 && Math.abs(landing.y - sh.y) <= sh.h / 2)) return null;
  const scale = landing.scale ?? 1;
  const hw = propHalfWidth(prop, o.aspect) * scale;
  const hh = (prop.height * scale) / 2;
  // A path moved whole is one along a line (a slide) or a fall onto it from above the picture (a drop: it starts out of
  // the frame's top and every key before it lands is higher); never one in or out at a side, nor a throw from a hand.
  const level = keys.every((k) => Math.abs(k.y - landing.y) < 1e-6);
  const drop = !level && first.y + hh < 0 && keys.slice(0, -1).every((k) => k.y < landing.y);
  if (!keys.every((k) => k.x > 0 && k.x < 1 && (k.scale ?? 1) === scale) || landing.y <= 0 || landing.y >= 1 || (!level && !drop)) return null;
  const xs = keys.map((k) => k.x);
  if (!resting && Math.max(...xs) - Math.min(...xs) > C.maxSlide) return null;
  // The top of the furniture it lies on is a line of its own (KI-983), and of no other thing's: nothing is lifted onto
  // a prop it was not staged over, nor set on its own top. What lies on it goes where it goes (clearCaptionBand).
  const scene = { props: [prop, ...others], shapes: p.shapes };
  const lying = topsOf(scene, o.surfaces?.tops).filter((t) => t.since <= first.atMs);
  const mine = lying.filter((t) => t.of !== prop.id && lineUnder([{ ...t, on: t.label }], prop, landing));
  const ends = (x: StageProp) => x.keys.at(-1)!;
  const mineLie = (x: StageProp) => !!lineUnder(lying.filter((t) => t.of === prop.id).map((t) => ({ ...t, on: t.label })), x, ends(x));
  const lines = [...linesOf(o.surfaces), ...mine.map((t) => ({ on: `the ${t.label}`, y: t.y, x0: t.x0, x1: t.x1 }))];
  const own = lineUnder(lines, prop, landing);
  const bottom = landing.y + hh;
  // Where the people stand, at their widest pose (a resting prop stands behind them); the other props where they rest.
  // An object carried on from the shot before (drawn behind the shot's own props, KI-766) is in the way only while a
  // spot clear of it is left: render 4's robbers' helicopter, carried onto the roof, filled the floor right of the band.
  const people = p.actors.map((a) => widestFigure(a, o.aspect));
  const boxesOf = (xs: readonly StageProp[]) => xs.filter((x) => x.attachTo === undefined && !x.piece).flatMap((x) => x.keys.map((k) => propBox(x, k, o.aspect)));
  const inTheWay = others.filter((x) => !mine.some((t) => t.of === x.id) && !mineLie(x));
  const theirs = boxesOf(inTheWay.filter((x) => !isKept(x)));
  const kept = boxesOf(inTheWay.filter(isKept));
  // A resting prop may go to any line (along its own or onto a table top); a slide or a drop only along its own.
  const candidates: { line: Line; x: number; cost: number }[] = [];
  const along = resting && level ? lines : own ? [own] : [];
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  for (const line of along) {
    if (line.x1 - line.x0 < (hi - lo) + hw * 2) continue;
    const dy = line === own ? 0 : Math.abs(line.y - bottom);
    for (let x = line.x0 + hw + (landing.x - lo); x <= line.x1 - hw - (hi - landing.x) + 1e-9; x += C.step) {
      const nx = round3(x);
      if (Math.abs(nx - landing.x) < 1e-9 && dy < 1e-9) continue;
      candidates.push({ line, x: nx, cost: Math.abs(nx - landing.x) + dy });
    }
  }
  candidates.sort((a, b) => a.cost - b.cost || a.x - b.x);
  // Inside the frame from when it is on its line (a drop: once it has landed).
  const settledFrom = level ? first.atMs : landing.atMs;
  const onAny = (bs: readonly Box[], ts: readonly Box[]) => bs.some((b) => ts.some((t) => area(inter(b, t)) > C.onProps * Math.min(area(b), area(t))));
  let inFront: Spot | null = null;
  for (const c of candidates) {
    const dx = c.x - landing.x;
    // Along its own line every key keeps its height (a drop still falls); onto another line it rests on that one.
    const moved: StageProp = { ...prop, keys: keys.map((k) => ({ ...k, x: round3(k.x + dx), y: c.line === own ? k.y : round3(c.line.y - hh) })) };
    if (!clearAt(moved, views, band, settledFrom, o)) continue;
    const boxes = moved.keys.map((k) => propBox(moved, k, o.aspect));
    if (boxes.some((b) => people.some((f) => area(inter(b, f)) > C.behindPeople * area(b)))) continue;
    if (onAny(boxes, theirs)) continue;
    const spot = { prop: moved, on: c.line.on, along: c.line === own };
    if (!onAny(boxes, kept)) return spot;
    inFront ??= spot;
  }
  return inFront;
}

/**
 * Whether a prop is clear of the band (and of `avoid`) at every moment it is on screen, and inside the frame at every
 * moment from `settledFrom` (a drop is out of the frame before it falls in).
 */
function clearAt(prop: StageProp, views: readonly { ms: number; cam: CameraPose }[], band: Box, settledFrom: number, o: CaptionOptions & { avoid?: NarratorBox | null }): boolean {
  for (const { ms, cam } of views) {
    const st = propAt(prop, ms);
    if (!st || st.scale < 0.2) continue;
    const b = onScreen(propBox(prop, st, o.aspect), cam);
    if (ms >= settledFrom && frameShare(b) < CAPTIONS_CLEAR.inFrame) return false;
    if (bandShare(b, band) >= CAPTIONS_CLEAR.propShare) return false;
    if (o.avoid && meets(b, o.avoid)) return false;
  }
  return true;
}

export interface ClearedCaptions {
  params: RenderStageParams;
  /** How many props were moved. */
  moved: number;
  notes: string[];
  /** What is still under the captions after the moves. */
  left: CaptionHit[];
}

/**
 * A stage scene with its props clear of the captions' band where they can be (see the file's comment). `avoid` is a
 * box of the frame no prop is moved into (the narrator's corner, or a presenter beat's room).
 */
export function clearCaptionBand(p: RenderStageParams, sceneMs: number, band: NarratorBox, o: CaptionOptions & { surfaces?: SetSurfaces | null; avoid?: NarratorBox | null } = {}): ClearedCaptions {
  const before = captionHits(p, sceneMs, band, o);
  const under = before.filter((h) => h.kind === 'prop');
  if (!under.length) return { params: p, moved: 0, notes: [], left: before };
  const views = viewsOf(p, sceneMs);
  const props = [...p.props];
  const notes: string[] = [];
  for (const hit of under) {
    const i = props.findIndex((x) => x.id === hit.id);
    const prop = props[i]!;
    const spot = clearSpot(prop, props.filter((_, j) => j !== i), p, views, band, o);
    if (!spot) continue;
    props[i] = spot.prop;
    const from = prop.keys[0]!;
    const to = spot.prop.keys[0]!;
    notes.push(`prop ${prop.id} moved out from under the captions ${spot.along ? `along ${spot.on}` : `onto ${spot.on}`}, x ${from.x} to ${to.x} (it was under them for ${Math.round(hit.share * 100)}% of its time, KI-739)`);
  }
  if (!notes.length) return { params: p, moved: 0, notes: [], left: before };
  const together = restacked(p, { ...p, props }, o.surfaces ?? null);
  const params = together.params;
  return { params, moved: notes.length, notes: [...notes, ...together.notes], left: captionHits(params, sceneMs, band, o) };
}

const f2 = (v: number) => v.toFixed(2);

/**
 * Where the floor is clear of the captions: right of their band and a little more (a box at the band's very edge is
 * half under it as soon as the camera punches in toward it). The right side is the one every channel has free; the
 * left is the narrator's corner where the channel has one.
 */
export const captionsClearX = (band: Pick<NarratorBox, 'x1'>): number => round2(Math.min(0.9, band.x1 + 0.05));

/** Where an object goes instead (the staging rule's reason and the choreographer's line say the same). */
const objectsGo = (band: Pick<NarratorBox, 'x1'>) => `an object rests on a table top or on the floor right of x ${f2(captionsClearX(band))} with the people to its left, or is held in a pose`;
/** Where a seated person goes. */
const seatedGo = (band: Pick<NarratorBox, 'x1'>) => `a seated, kneeling or crouching person is staged right of x ${f2(captionsClearX(band))} too, so their hands stay above the captions`;

/**
 * The choreographer's line where the channel's look burns captions over the picture (KI-739): the stage puts its
 * people's feet and its objects near the bottom, so without it the story's objects rest right where the captions go.
 */
export const captionsRule = (band: NarratorBox): string =>
  `- THE CAPTIONS ARE BURNED OVER THE BOTTOM MIDDLE OF THE PICTURE (x ${f2(band.x0)}–${f2(band.x1)}, y ${f2(band.y0)}–${f2(band.y1)}): the floor there is hidden, so nothing the viewer must see rests on it. A standing person's face is above the captions wherever they stand, but the story's objects are not: ${objectsGo(band)}; ${seatedGo(band)}. Code moves an object out from under the captions where there is room; a shot left with one is staged again.`;
/** A sprite's name in words ("cast/props/decoy-plastic-box.png" → "decoy plastic box"). */
const named = (sprite: string) => (sprite.split(/[/\\]/).at(-1) ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ');

/**
 * The staging rule's reason for a scene with something under the captions: what (no colon in it: the check's detail
 * and the Judge read up to the first and the last), then what to do.
 */
export function captionsReason(hits: readonly CaptionHit[], p: Pick<RenderStageParams, 'props' | 'actors'>, band: NarratorBox): string {
  const what = hits.map((h) => {
    const time = `${Math.round(h.share * 100)}% of its time`;
    if (h.kind === 'prop') {
      const prop = p.props.find((x) => x.id === h.id);
      return `prop ${h.id}${prop ? ` (${named(prop.sprite)})` : ''} under the captions for ${time}`;
    }
    const a = p.actors.find((x) => x.id === h.id);
    const who = a?.label ? `${a.label} (${h.id})` : h.id;
    return `${h.kind === 'face' ? 'the face' : 'the hands'} of ${who} under the captions for ${time}`;
  });
  return `${what.join('; ')}: the captions are burned over the bottom middle of the picture (x ${f2(band.x0)}–${f2(band.x1)}, y ${f2(band.y0)}–${f2(band.y1)}), so keep the story's objects, faces and hands out of it (${objectsGo(band)}; ${seatedGo(band)})`;
}
