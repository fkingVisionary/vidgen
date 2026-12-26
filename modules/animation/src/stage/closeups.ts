import { RENDER_LIMITS, type NarratorBox, type RenderStageParams, type StageMotion, type StageProp, type StagePropKey, type StageShape } from '@docengine/core';
import { SHRINK_OUT_MS, cameraAt, propAt, propMirroredAt, rotationAt, type CameraPose, type PropState } from '@docengine/render';
import { ARRIVE_POP, GROW_MS, inView } from './arrivals.ts';
import { aboardIn, cabinOf, stowedAt } from './aboard.ts';
import { propBox } from './captions.ts';
import { thingName, type AboutScene } from './framed.ts';
import type { SpriteAspect } from './motion.ts';
import { propMoving, stageMeets } from './narrator.ts';
import { FRAME_ASPECT, flies, isInsertCard } from './rules.ts';
import type { StageWord } from './types.ts';

/**
 * A close-up of a small thing the words name (CLOSE-1, KI-846).
 *
 * Every shot of a place draws a thing one size, against the place's grown-up (KI-804). On a wide set, then, a small
 * thing is a speck: story 1's hangar drew its people 0.13 of the frame tall and the decoy bombs, small boxes of wires,
 * 0.026 to 0.040 tall as seen; a GPS tracker was 0.021 and a sack of cash 0.055. The narration names them ("Which
 * boxes?", "a GPS tracker") and the viewer cannot make them out; the camera may push in no further than twice
 * (RENDER_LIMITS.maxZoom), which does not make them read. Story 1's reviewers asked for what the hand-made cut did
 * (SH084, the GPS tracker): a ring round the thing, a line from it, and a white circle showing it large.
 *
 * - A thing is named in a shot where a word heard over the shot is one of its name's words (heardOver, thingWords:
 *   "decoy-bomb-box" is named by "boxes" and by "bomb"), and is too small to read where, from then to the shot's end,
 *   it is seen in the picture but never as tall as CLOSE_READ of the frame's height (its height, its key's scale and
 *   the camera's zoom: grown in, not while growing; a thing gone by then is not one).
 * - The first thing a shot names so gets a close-up, at most one a shot: a ring round it in the channel's accent colour
 *   from the moment its name is heard (no sooner than RING_FROM_MS, and soon enough that the close-up is then seen for
 *   CLOSE_SEEN_MS), then a line from the ring and a circle filled with the channel's paper colour, CLOSE_SIZE of the
 *   frame's height across as seen (CLOSE_SMALLER where that has no room), with the thing's own drawing growing in
 *   inside it, as large as fits.
 * - Only where it holds: the thing stands still from the ring to the shot's end (a ring is not left behind), the ring is
 *   in the picture, clear of the narrator's corner and the captions (drawn tighter, down to an oval round the thing,
 *   where a round one is not), and the circle and its line are in the picture with a margin, clear of the narrator's
 *   corner, the captions, the people where the stage draws them, the pops, the other props and the shapes, at every
 *   moment from when they come on to the shot's end; where the camera's move leaves no room before the end (it takes
 *   the thing into the captions), the close-up closes by the last moment it has, so long as it was seen CLOSE_SEEN_MS:
 *   the circle shrinks away with the drawing in it and the line going into it, and the ring with them, all gone by then
 *   (KI-983). The circle is tried up and to one side of the thing first, then round it, nearest first; the shot must be
 *   as good as before in all else the scene builder keeps (`ok`). Each shot's report says what was ringed (and until
 *   when, where it closes early), and each thing left, and why; the continuity check counts a named thing too small to
 *   read with no close-up (SMALL).
 * - A prop is in the way by what its picture draws, not its rectangle (CLOSE-2, KI-847): a large thing's picture is
 *   mostly empty round it (story 1's abandoned helicopter drew a rotor and a tail boom across a rectangle half the
 *   frame tall, and its GPS by the bench had no place left for a circle: above it was that rectangle, beside it the
 *   captions). Where no place is clear of every rectangle, the circle and its line may cover up to COVER_MOST of
 *   another prop's drawing (its cells' opacity, DrawnFill, read from the picture as drawn: drawn-fill.ts), the tip of
 *   a rotor; never the thing itself, a person or a pop, and a prop turned, or with no picture read, by its rectangle.
 *   A place clear of every rectangle is taken first.
 */

/** A thing seen shorter than this share of the frame's height cannot be made out (story 1's decoy bombs were 0.026-0.040, its phones 0.156). */
export const CLOSE_READ = 0.06;
/** The close-up's circle as seen: this share of the frame's height across (the hand-made cut's was 0.35-0.39)... */
export const CLOSE_SIZE = 0.3;
/** ...or, where that has no room, this. */
export const CLOSE_SMALLER = 0.24;
/** The thing's drawing inside fills a square this share of the circle across. */
const INSIDE_FILL = 0.62;
/** A close-up shows the thing at least this many times as large as it is seen, or it adds nothing. */
const CLOSE_GAIN = 1.8;
/** The ring comes on no sooner than this into the shot (as it opens, the viewer is taking the new shot in). */
export const RING_FROM_MS = 300;
/** The circle and its line come on this long after the ring. */
export const CIRCLE_AFTER_MS = 300;
/** The close-up is then seen at least this long before the shot ends. */
export const CLOSE_SEEN_MS = 1000;
/** How often the close-up's place is checked. */
const STEP_MS = 100;
/** The ring as seen: at least this share of the frame's height across, and this many times the thing... */
const RING_LEAST = 0.1;
const RING_ROUND = 1.6;
/**
 * ...smaller where it would meet the frame's edge, the narrator's corner or the captions, down to an oval this many times
 * the thing as wide and as tall (and this share of the frame's height either way), in RING_STEPS steps.
 */
const RING_TIGHT = 1.35;
const RING_TIGHT_LEAST = 0.04;
const RING_STEPS = 6;
/** The line is checked from this far off the ring (the thing is inside it), in pieces no longer than this, as seen. */
const LINE_OFF = 0.008;
const LINE_PIECE = 0.03;
/** The circle is kept this far inside the frame's edges. */
const EDGE = 0.02;
/** Outlines as seen (design px): the hand-made cut's at its zoom. */
const SEEN_STROKE = { ring: 12, circle: 14, line: 11 } as const;
/** Where the set is graded, the zIndex of the one layer the whole cast is drawn in (stage.tsx). */
const CAST_LAYER_Z = 10;
/**
 * Where the circle is tried round the thing (degrees, y down), every 15: up and to the right first, as the hand-made
 * cut's, or up and to the left, then on round from there; below it last.
 */
const ANGLES: readonly number[] = Array.from({ length: 24 }, (_, k) => k * 15 - 180).sort((a, b) => {
  const off = (d: number) => Math.min(Math.abs(d + 35), Math.abs(d + 145));
  return off(a) - off(b) || a - b;
});
/** How far the circle stands off the ring, as seen (shares of the frame's height), nearest first. */
const GAPS = [0.04, 0.08, 0.14, 0.22, 0.3] as const;
/** On the cartoon's stage the drawing inside grows past its size first, and back, by then. */
const PEAK_MS = 200;
/** Two states of a thing this close are the same (it stands still). */
const STILL = 1e-4;
/** A close-up's circle or line may cover at most this share of another prop's drawing (CLOSE-2, KI-847). */
export const COVER_MOST = 0.08;

/**
 * What a picture draws (CLOSE-2, KI-847): its opacity averaged over a grid of `cols` × `rows` cells, row by row from the
 * top left (each 0..1), and their sum.
 */
export interface DrawnFill {
  cols: number;
  rows: number;
  cells: readonly number[];
  total: number;
}
/** A prop's picture's fill, by its sprite; undefined where none was read. */
export type FillOf = (sprite: string) => DrawnFill | undefined;

/**
 * The share of a picture's drawing that a box covers: the picture drawn over `at` (a box of the frame), mirrored or
 * not, its cells' opacity weighted by how much of each the box covers.
 */
export function coveredShare(fill: DrawnFill, at: NarratorBox, box: NarratorBox, flip: boolean): number {
  if (fill.total <= 0) return 0;
  const cw = (at.x1 - at.x0) / fill.cols;
  const ch = (at.y1 - at.y0) / fill.rows;
  if (cw <= 0 || ch <= 0) return 0;
  let covered = 0;
  for (let r = 0; r < fill.rows; r++) {
    const y0 = at.y0 + r * ch;
    const oy = Math.min(y0 + ch, box.y1) - Math.max(y0, box.y0);
    if (oy <= 0) continue;
    for (let c = 0; c < fill.cols; c++) {
      const x0 = at.x0 + c * cw;
      const ox = Math.min(x0 + cw, box.x1) - Math.max(x0, box.x0);
      if (ox <= 0) continue;
      covered += (fill.cells[r * fill.cols + (flip ? fill.cols - 1 - c : c)] ?? 0) * (ox / cw) * (oy / ch);
    }
  }
  return covered / fill.total;
}

/** Where a name stops saying what the thing is ("phone on a table", "box with wires"). */
const NAME_ENDS = /\b(?:on|at|in|with|held|no|without|for|from|by|under|inside|beside|near|over|into|onto|showing|reading|labelled|marked)\b/;
/** Words of a name that say nothing of what the thing is. */
export const NOT_THE_THING = new Set(
  'the a an of and or single small big large little tiny giant huge plain blank long short old new one two three pair set piece bit item thing object sheet unit bundle row stack pile side top front back part end face cartoon drawn simple generic'.split(' '),
);

/** A word's singular form, near enough to match a name's words ("boxes" to "box", "batteries" to "battery"); "glass", "bus" and "chassis" are left. */
export function singular(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 3 || /(?:ss|us|is)$/.test(w)) return w;
  if (/(?:ss|ch|sh|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/** The words of a text, each as said (lower case) and as compared (singular): three letters or more, no numbers. */
export const tokensOf = (text: string): { said: string; word: string }[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w))
    .map((said) => ({ said, word: singular(said) }));
export const wordsOf = (text: string): string[] => tokensOf(text).map((t) => t.word);

/** The words of a thing's name that say what it is: "decoy-bomb-box-with-wires.png" is decoy, bomb and box. */
export function thingWords(sprite: string): Set<string> {
  const name = thingName(sprite).toLowerCase();
  const end = NAME_ENDS.exec(name);
  const what = end && end.index > 0 ? name.slice(0, end.index) : name;
  return new Set(wordsOf(what).filter((w) => !NOT_THE_THING.has(w)));
}

/** Whether a text names a thing: a word of it is one of the thing's name's words (thingWords). */
export function namedIn(sprite: string, text: string): boolean {
  const name = thingWords(sprite);
  return wordsOf(text).some((w) => name.has(w));
}

/** A word heard over a scene, as compared, and when it starts (ms into the scene); `said`, as said (absent: the word). */
export interface HeardWord {
  word: string;
  ms: number;
  said?: string;
}

/**
 * The words heard over each scene, by its id: those whose middle lies inside it (as framed.ts thingsAbout), each as
 * compared (wordsOf), with when it starts in the scene. A scene over which none is heard is absent.
 */
export function heardOver(scenes: readonly AboutScene[], words: readonly StageWord[]): Map<string, HeardWord[]> {
  const out = new Map<string, HeardWord[]>();
  for (const s of scenes) {
    const heard = words
      .filter((w) => {
        const mid = (w.startMs + w.endMs) / 2;
        return mid >= s.startMs && mid < s.endMs;
      })
      .flatMap((w) => tokensOf(w.text).map(({ said, word }) => ({ word, ms: Math.max(0, Math.round(w.startMs - s.startMs)), ...(said !== word ? { said } : {}) })));
    if (heard.length) out.set(s.id, heard);
  }
  return out;
}

/** A thing a shot names that is too small to read. */
export interface SmallThing {
  /** Its place in the shot's props. */
  n: number;
  sprite: string;
  /** The word that names it as said, and when it is first heard (ms into the shot). */
  word: string;
  ms: number;
  /** The largest it is seen from then to the shot's end: a share of the frame's height. */
  seen: number;
}

/** What smallNamed reads besides the shot. */
export interface SmallOptions {
  motion: StageMotion;
  /** The large objects' drawings (a vehicle): never a small thing. */
  large?: ReadonlySet<string> | undefined;
}

/** A thing's height as seen at a time: its drawn height by the camera's zoom. */
const seenHeight = (prop: Pick<StageProp, 'height'>, st: PropState, cam: CameraPose) => prop.height * st.scale * cam.zoom;

/**
 * The things a shot names that are too small to read (see above), earliest named first: props of its own that are not
 * large, not riding a shape, not a piece of the set and not flying, a word of whose name is heard over the shot, seen in
 * the picture but never as tall as CLOSE_READ of the frame's height from when it is first heard (or comes on, where that
 * is later) to the shot's end. Each copy of a drawing is listed.
 */
export function smallNamed(p: RenderStageParams, heard: readonly HeardWord[], sceneMs: number, o: SmallOptions): SmallThing[] {
  if (!heard.length || isInsertCard(p)) return [];
  const out: SmallThing[] = [];
  p.props.forEach((prop, n) => {
    if (prop.attachTo !== undefined || prop.piece || o.large?.has(prop.sprite) || flies(prop)) return;
    const name = thingWords(prop.sprite);
    const said = heard.filter((h) => name.has(h.word));
    if (!said.length) return;
    const first = said.reduce((a, b) => (b.ms < a.ms ? b : a));
    // The largest it is seen in the picture from when it is named (or comes on) to the shot's end: grown in, with the
    // camera's moves; a thing not shown then at all is not one.
    let seen = 0;
    for (const t of momentsFrom(Math.min(Math.max(first.ms, prop.keys[0]!.atMs), sceneMs - 1), sceneMs)) {
      const st = propAt(prop, t, o.motion);
      if (st && st.scale > STILL && inView(p, t, st.x, st.y)) seen = Math.max(seen, seenHeight(prop, st, cameraAt(p.camera.keys, t)));
    }
    if (seen <= 0 || seen >= CLOSE_READ) return;
    out.push({ n, sprite: prop.sprite, word: first.said ?? first.word, ms: first.ms, seen });
  });
  return out.sort((a, b) => a.ms - b.ms || a.n - b.n);
}

/** The channel's colours a close-up is drawn in: its ring, line and circle's outline, and the circle's fill. */
export interface CloseUpLook {
  ring: string;
  fill: string;
}

/** What a close-up keeps clear and how it is drawn. */
export interface CloseUpPlace {
  look: CloseUpLook;
  motion: StageMotion;
  aspect?: SpriteAspect | undefined;
  /** The narrator's corner (and a presenter beat's room) in the shot; null: none. */
  corner: NarratorBox | null;
  /** The band the captions are burned over; null: none. */
  band: NarratorBox | null;
  /** What each prop's picture draws (CLOSE-2, KI-847); without it, every prop is in the way by its rectangle. */
  fill?: FillOf | undefined;
}

const meets = (a: NarratorBox, b: NarratorBox) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
/** A box of the set as the camera shows it (as captions.ts onScreen). */
const onScreen = (b: NarratorBox, cam: CameraPose): NarratorBox => ({
  x0: 0.5 + cam.zoom * (b.x0 - 0.5 - cam.x),
  x1: 0.5 + cam.zoom * (b.x1 - 0.5 - cam.x),
  y0: 0.5 + cam.zoom * (b.y0 - 0.5 - cam.y),
  y1: 0.5 + cam.zoom * (b.y1 - 0.5 - cam.y),
});
const inFrame = (b: NarratorBox, edge: number) => b.x0 >= edge && b.x1 <= 1 - edge && b.y0 >= edge && b.y1 <= 1 - edge;
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** The moments from `from` to the shot's end at which a close-up's place is checked. */
function momentsFrom(from: number, sceneMs: number): number[] {
  const out: number[] = [];
  for (let t = from; t < sceneMs; t += STEP_MS) out.push(t);
  if (sceneMs - 1 > from) out.push(sceneMs - 1);
  return out;
}

/** A close-up kept to the shot's end. */
const END = Number.POSITIVE_INFINITY;

/** The last of `moments` up to which `clear` holds at every one (-1: not at the first); END where it holds at all. */
function clearUntil(moments: readonly number[], clear: (t: number) => boolean): number {
  let last = -1;
  for (const t of moments) {
    if (!clear(t)) return last;
    last = t;
  }
  return END;
}

/** A shape's box in the set at a time (a line's along its turn; a bubble's with its tail); null where it is not shown then. */
function shapeBoxAt(s: StageShape, ms: number): NarratorBox | null {
  if (ms < s.atMs || (s.untilMs !== undefined && ms > s.untilMs)) return null;
  if (s.kind === 'line') {
    const r = (rotationAt(s.rotationKeys, ms) * Math.PI) / 180;
    const dx = Math.abs((s.w / 2) * Math.cos(r));
    const dy = Math.abs((s.w / 2) * Math.sin(r) * FRAME_ASPECT);
    return { x0: s.x - dx - 0.005, x1: s.x + dx + 0.005, y0: s.y - dy - 0.008, y1: s.y + dy + 0.008 };
  }
  const box = { x0: s.x - s.w / 2, x1: s.x + s.w / 2, y0: s.y - s.h / 2, y1: s.y + s.h / 2 };
  return s.tail ? { x0: Math.min(box.x0, s.tail.x), x1: Math.max(box.x1, s.tail.x), y0: Math.min(box.y0, s.tail.y), y1: Math.max(box.y1, s.tail.y) } : box;
}

/** When a prop comes to rest for the rest of the shot (ms into it), and how it then stands; null where it moves at its end or is not drawn. */
function restsFrom(prop: StageProp, sceneMs: number, motion: StageMotion): { from: number; st: PropState } | null {
  const end = propAt(prop, sceneMs - 1, motion);
  if (!end) return null;
  const same = (s: PropState | null) =>
    !!s && Math.abs(s.x - end.x) < STILL && Math.abs(s.y - end.y) < STILL && Math.abs(s.scale - end.scale) < STILL && Math.abs(s.rotation - end.rotation) < STILL && Math.abs(s.lift) < STILL && Math.abs(s.bounce) < STILL && Math.abs(s.squash - 1) < STILL;
  if (!same(end)) return null;
  let from = sceneMs - 1;
  for (let t = Math.floor((sceneMs - 1) / STEP_MS) * STEP_MS; t >= 0; t -= STEP_MS) {
    if (!same(propAt(prop, t, motion))) break;
    from = t;
  }
  return { from, st: end };
}

/** Ids not used in the shot: close1, close1-ring, close1-line, close1-in (or the next number free). */
function freeIds(p: RenderStageParams): { circle: string; ring: string; line: string; inside: string } {
  const used = new Set([...p.actors.map((a) => a.id), ...p.props.map((x) => x.id), ...p.shapes.map((s) => s.id)]);
  for (let k = 1; ; k++) {
    const ids = { circle: `close${k}`, ring: `close${k}-ring`, line: `close${k}-line`, inside: `close${k}-in` };
    if (!Object.values(ids).some((id) => used.has(id))) return ids;
  }
}

/**
 * A close-up of the shot's `n`th prop, its ring coming on at `ringAt` (see the file's comment): the shot with its ring,
 * line and circle added and the thing's drawing inside, or why it cannot have one. `within`: the prop the thing is
 * inside (INSIDE-1, KI-848: a vehicle), which the line from it may cross; the circle stays clear of it as of any other.
 */
export function closeUpOf(p: RenderStageParams, sceneMs: number, n: number, ringAt: number, o: CloseUpPlace, within?: number): RenderStageParams | string {
  const thing = p.props[n]!;
  const circleAt = ringAt + CIRCLE_AFTER_MS;
  const st = propAt(thing, circleAt, o.motion);
  if (!st) return 'it is not drawn then';
  if (p.shapes.length + 3 > RENDER_LIMITS.stage.maxShapes || p.props.length + 1 > RENDER_LIMITS.stage.maxProps) return 'the shot has no room for more shapes or props';
  const cam = cameraAt(p.camera.keys, circleAt);
  const z = cam.zoom;
  // The thing as seen then, in shares of the frame's height (across too, so distances are true).
  const T = { x: (0.5 + z * (st.x - 0.5 - cam.x)) * FRAME_ASPECT, y: 0.5 + z * (st.y - 0.5 - cam.y) };
  const shape = o.aspect?.(thing.sprite) ?? 0.8;
  const tall = thing.height * st.scale * z;
  const wide = tall * shape;
  const across = Math.max(tall, wide);
  // The drawing inside, as large as fits a square of the circle: a close-up only where that is well larger.
  const insideOf = (D: number) => (shape <= 1 ? INSIDE_FILL * D : (INSIDE_FILL * D) / shape);
  if (insideOf(CLOSE_SIZE) < CLOSE_GAIN * tall) return 'a close-up would show it hardly larger than it is seen';
  const toSet = (X: number, Y: number) => ({ x: 0.5 + cam.x + (X / FRAME_ASPECT - 0.5) / z, y: 0.5 + cam.y + (Y - 0.5) / z });
  const stroke = (seen: number) => Math.max(2, Math.min(RENDER_LIMITS.stage.maxStrokePx, Math.round(seen / z)));
  const clearOfOverlays = (b: NarratorBox) => !(o.corner && meets(b, o.corner)) && !(o.band && meets(b, o.band));
  // A close-up is kept to the shot's end where it has room to; else it closes at the last moment it has, where that
  // leaves it seen CLOSE_SEEN_MS.
  const enough = circleAt + CLOSE_SEEN_MS;

  // The ring, round the thing where it stands (as seen: W across, H tall, in shares of the frame's height): in the picture
  // and clear of his corner and the captions, as large as that allows, round down to a tight oval.
  const ringUntil = (W: number, H: number) => {
    const box = { x0: st.x - W / z / FRAME_ASPECT / 2, x1: st.x + W / z / FRAME_ASPECT / 2, y0: st.y - H / z / 2, y1: st.y + H / z / 2 };
    return clearUntil(momentsFrom(ringAt, sceneMs), (t) => {
      const b = onScreen(box, cameraAt(p.camera.keys, t));
      return inFrame(b, 0) && clearOfOverlays(b);
    });
  };
  const round = Math.max(RING_LEAST, RING_ROUND * across);
  const tight = { W: Math.min(round, Math.max(RING_TIGHT_LEAST, RING_TIGHT * wide)), H: Math.min(round, Math.max(RING_TIGHT_LEAST, RING_TIGHT * tall)) };
  let ring: { W: number; H: number; until: number } | null = null;
  for (let k = 0; k <= RING_STEPS; k++) {
    const W = round + ((tight.W - round) * k) / RING_STEPS;
    const H = round + ((tight.H - round) * k) / RING_STEPS;
    const until = ringUntil(W, H);
    if (until > (ring?.until ?? enough - 1)) ring = { W, H, until };
    if (until === END) break;
  }
  if (!ring) return "the ring round it would be cut by the frame's edge, or meet the narrator's corner or the captions";
  const { W, H } = ring;
  // How far the ring's edge is from the thing along a way (a unit step, as seen).
  const edgeAlong = (u: { x: number; y: number }) => 1 / Math.hypot(u.x / (W / 2), u.y / (H / 2));

  const drawn = { fps: RENDER_LIMITS.fps, motion: o.motion };
  const others = p.shapes;
  // The other props whose pictures were read (CLOSE-2, KI-847): where no place is clear of every rectangle, these are
  // in the way by what they draw. The thing itself, a prop riding a shape and one with no picture read, by rectangle.
  const fillOf = o.fill;
  const filled = fillOf ? p.props.filter((q) => q !== thing && q.attachTo === undefined && fillOf(q.sprite)) : [];
  const unfilled: RenderStageParams = { ...p, props: p.props.filter((q) => !filled.includes(q)) };
  // The line from a thing inside another starts on it, so crosses it.
  const holder = within !== undefined ? p.props[within] : undefined;
  const without = (s: RenderStageParams): RenderStageParams => (holder ? { ...s, props: s.props.filter((q) => q !== holder) } : s);
  const stages = { strict: p, loose: unfilled, strictLine: without(p), looseLine: without(unfilled) };
  /** Whether a box of the frame covers more than COVER_MOST of a prop's drawing at a time (a turned one: whether it meets its rectangle). */
  const covers = (q: StageProp, t: number, s: NarratorBox, cm: CameraPose) => {
    const at = propAt(q, t, o.motion);
    // Moving, it passes (as his corner lets a throw pass: narrator.ts).
    if (!at || at.scale <= 0 || propMoving(q, t)) return false;
    const box = onScreen(propBox(q, at, o.aspect), cm);
    if (!meets(box, s)) return false;
    if (Math.abs(at.rotation) > 0.5) return true;
    return coveredShare(fillOf!(q.sprite)!, box, s, propMirroredAt(q, t)) > COVER_MOST;
  };
  const clearAt = (b: NarratorBox, t: number, edge: number, loose: boolean, line = false) => {
    const cm = cameraAt(p.camera.keys, t);
    const s = onScreen(b, cm);
    const stage = line ? (loose ? stages.looseLine : stages.strictLine) : loose ? stages.loose : stages.strict;
    if (!inFrame(s, edge) || !clearOfOverlays(s) || stageMeets(stage, t, s, sceneMs, drawn, o.aspect)) return false;
    if (loose && filled.some((q) => !(line && q === holder) && covers(q, t, s, cm))) return false;
    return !others.some((x) => {
      const box = shapeBoxAt(x, t);
      return !!box && meets(onScreen(box, cm), s);
    });
  };
  const moments = momentsFrom(circleAt, sceneMs);
  let best: { until: number; make: () => RenderStageParams } | null = null;
  // A place clear of every rectangle first; then one covering no more than a corner of another prop's drawing.
  for (const loose of filled.length ? [false, true] : [false]) {
    for (const D of [CLOSE_SIZE, CLOSE_SMALLER]) {
      if (insideOf(D) < CLOSE_GAIN * tall) continue;
      for (const angle of ANGLES) {
        const u = { x: Math.cos((angle * Math.PI) / 180), y: Math.sin((angle * Math.PI) / 180) };
        const r = edgeAlong(u);
        for (const gap of GAPS) {
          const dist = r + gap + D / 2;
          const C = { x: T.x + u.x * dist, y: T.y + u.y * dist };
          // In the picture with a margin where it comes on (the quick test), then every moment to the shot's end.
          if (C.x - D / 2 < EDGE * FRAME_ASPECT || C.x + D / 2 > (1 - EDGE) * FRAME_ASPECT || C.y - D / 2 < EDGE || C.y + D / 2 > 1 - EDGE) continue;
          const c = toSet(C.x, C.y);
          const circleBox = { x0: c.x - D / z / FRAME_ASPECT / 2, x1: c.x + D / z / FRAME_ASPECT / 2, y0: c.y - D / z / 2, y1: c.y + D / z / 2 };
          // The line from just off the ring to the circle, every bit of it: in short pieces, each by its box.
          const from = r + LINE_OFF;
          const pieces = Math.max(1, Math.ceil((gap - LINE_OFF) / LINE_PIECE));
          const line = Array.from({ length: pieces }, (_, k) => {
            const a = toSet(T.x + u.x * (from + ((gap - LINE_OFF) * k) / pieces), T.y + u.y * (from + ((gap - LINE_OFF) * k) / pieces));
            const b = toSet(T.x + u.x * (from + ((gap - LINE_OFF) * (k + 1)) / pieces), T.y + u.y * (from + ((gap - LINE_OFF) * (k + 1)) / pieces));
            const e = 0.004 / z;
            return { x0: Math.min(a.x, b.x) - e / FRAME_ASPECT, x1: Math.max(a.x, b.x) + e / FRAME_ASPECT, y0: Math.min(a.y, b.y) - e, y1: Math.max(a.y, b.y) + e };
          });
          const until = Math.min(ring.until, clearUntil(moments, (t) => clearAt(circleBox, t, EDGE, loose) && line.every((d) => clearAt(d, t, 0, loose, true))));
          if (until < enough || until <= (best?.until ?? -1)) continue;
          const mid = toSet(T.x + u.x * (r + gap / 2), T.y + u.y * (r + gap / 2));
          const make = () => withCloseUp(p, { thing, st, ringAt, circleAt, z, D, W, H, insideTall: insideOf(D), angle, gap, at: c, mid, stroke, ...(until === END ? {} : { untilMs: until }) }, o);
          if (until === END) return make();
          best = { until, make };
        }
      }
    }
  }
  if (best) return best.make();
  return "no place for the circle beside it is clear of the people, the other things, the narrator's corner and the captions, and in the picture, long enough";
}

/** The shot with a close-up drawn where closeUpOf found room for it. */
function withCloseUp(
  p: RenderStageParams,
  c: { thing: StageProp; st: PropState; ringAt: number; circleAt: number; z: number; D: number; W: number; H: number; insideTall: number; angle: number; gap: number; at: { x: number; y: number }; mid: { x: number; y: number }; stroke: (seen: number) => number; untilMs?: number },
  o: CloseUpPlace,
): RenderStageParams {
  const ids = freeIds(p);
  // Drawn over everything on stage; where the set is graded the cast is drawn in one layer (zIndex 10, stage.tsx), so
  // the circle goes just under that layer, clear of everyone, the drawing inside it over the whole cast, and the ring
  // and line over the layer: a ring on a thing inside a vehicle (KI-848) is on the vehicle's own drawing.
  const graded = !!p.set.ambient || !!p.set.tint?.keepPops;
  const top = Math.max(0, ...p.actors.map((a) => a.zIndex), ...p.props.map((x) => x.zIndex));
  const shapesZ = graded ? CAST_LAYER_Z : Math.min(99, top + 1);
  const overZ = graded ? CAST_LAYER_Z + 1 : shapesZ;
  const insideZ = Math.min(100, (graded ? top : shapesZ) + 1);
  const D = c.D / c.z;
  // Where it has room only for a while it is all gone by the last moment it has: its time is over as long before as the
  // stage takes to shrink a shape away (KI-983). The drawing inside goes with its circle, as a thought bubble's does.
  // Made to shrink on its own first, it left the white circle standing empty for several frames.
  const ends = c.untilMs !== undefined ? { untilMs: c.untilMs - SHRINK_OUT_MS } : {};
  const ring: StageShape = { id: ids.ring, kind: 'ellipse', x: round4(c.st.x), y: round4(c.st.y), w: round4(c.W / c.z / FRAME_ASPECT), h: round4(c.H / c.z), stroke: o.look.ring, strokeWidth: c.stroke(SEEN_STROKE.ring), atMs: c.ringAt, ...ends, rotationKeys: [], zIndex: overZ };
  // The line goes into its circle: shrinking about its own middle it was a loose dash between the ring and the circle.
  const into = c.untilMs !== undefined ? { shrinksTo: { x: round4(c.at.x), y: round4(c.at.y) } } : {};
  const line: StageShape = { id: ids.line, kind: 'line', x: round4(c.mid.x), y: round4(c.mid.y), w: round4(c.gap / c.z / FRAME_ASPECT), h: 0, stroke: o.look.ring, strokeWidth: c.stroke(SEEN_STROKE.line), atMs: c.circleAt, ...ends, ...into, rotationKeys: [{ atMs: 0, rotation: c.angle, ease: 'snap' }], zIndex: overZ };
  const circle: StageShape = { id: ids.circle, kind: 'ellipse', x: round4(c.at.x), y: round4(c.at.y), w: round4(D / FRAME_ASPECT), h: round4(D), fill: o.look.fill, stroke: o.look.ring, strokeWidth: c.stroke(SEEN_STROKE.circle), atMs: c.circleAt, ...ends, rotationKeys: [], zIndex: shapesZ };
  // The thing's own drawing, riding the circle (shown while it is), growing in as the circle springs open.
  const at = { x: round4(c.at.x), y: round4(c.at.y), ...(c.st.rotation ? { rotation: c.st.rotation } : {}) };
  const keys: StagePropKey[] = [
    ...(o.motion === 'calm'
      ? [
          { atMs: c.circleAt, ...at, scale: 0 },
          { atMs: c.circleAt + GROW_MS, ...at },
        ]
      : [
          { atMs: c.circleAt, ...at, scale: 0 },
          { atMs: c.circleAt + PEAK_MS, ...at, scale: 1 + ARRIVE_POP },
          { atMs: c.circleAt + GROW_MS, ...at },
        ]),
  ];
  const inside: StageProp = { id: ids.inside, sprite: c.thing.sprite, height: Math.max(0.02, round4(c.insideTall / c.z)), keys, arc: 0, zIndex: insideZ, attachTo: ids.circle, ...(propMirroredAt(c.thing, c.circleAt) ? { flip: true } : {}) };
  return { ...p, shapes: [...p.shapes, ring, ...(c.gap > 0 ? [line] : []), circle], props: [...p.props, inside] };
}

/** When a close-up that closes early is all gone, by its ring; undefined where it lasts to the shot's end. */
const goneAt = (ring: StageShape | undefined): number | undefined =>
  ring?.untilMs === undefined ? undefined : ring.untilMs + SHRINK_OUT_MS;

/** What closeUps reads of a scene: the render spec's scenes in their order. */
export interface CloseUpScene {
  id: string;
  template: string;
  startMs: number;
  endMs: number;
  params: unknown;
}

export interface CloseUpOptions {
  /** The words heard over each scene, by its id (heardOver). */
  heard: ReadonlyMap<string, readonly HeardWord[]>;
  look: CloseUpLook;
  motion: StageMotion;
  aspect?: SpriteAspect | undefined;
  large?: ReadonlySet<string> | undefined;
  /** By scene (its place in the scenes), the narrator's corner it keeps clear; null: none. */
  corner: (i: number) => NarratorBox | null;
  band?: NarratorBox | null | undefined;
  /** What each prop's picture draws (CLOSE-2, KI-847). */
  fill?: FillOf | undefined;
  /**
   * The things the words put inside a vehicle (INSIDE-1, KI-848, aboard.ts): the sentences heard over each scene, by its
   * id (sentencesOver), and each vehicle's drawing → its kind. Absent: none is looked for.
   */
  aboard?: { sentences: ReadonlyMap<string, readonly string[]>; vehicles: ReadonlyMap<string, string> } | undefined;
  /** The scene as changed, where it is as good as before in all else the scene builder keeps; null where not (build.ts asGood). */
  ok: (i: number, before: RenderStageParams, after: RenderStageParams) => RenderStageParams | null;
}

/**
 * Each shot's close-up of the first thing it names that is too small to read (see the file's comment): the scenes
 * changed (by their place in `scenes`), and a note on each scene of what was ringed, and of each thing left, and why.
 */
export function closeUps(scenes: readonly CloseUpScene[], o: CloseUpOptions): { moved: Map<number, RenderStageParams>; notes: Map<number, string[]> } {
  const moved = new Map<number, RenderStageParams>();
  const notes = new Map<number, string[]>();
  // What was inside which vehicle in each place so far (INSIDE-1, KI-848): its picture → a thing's drawing → the vehicle's.
  const inside = new Map<string, Map<string, string>>();
  scenes.forEach((s, i) => {
    if (s.template !== 'stage') return;
    const staged = s.params as RenderStageParams;
    if (isInsertCard(staged)) return;
    let p = staged;
    const heard = o.heard.get(s.id) ?? [];
    const sceneMs = s.endMs - s.startMs;
    const said: string[] = [];
    let done: string | null = null;
    const placing: CloseUpPlace = { look: o.look, motion: o.motion, aspect: o.aspect, corner: o.corner(i), band: o.band ?? null, fill: o.fill };
    const latest = sceneMs - CIRCLE_AFTER_MS - CLOSE_SEEN_MS;

    // What the words put inside a vehicle the shot stages (INSIDE-1, KI-848) is not drawn beside it; the first of them
    // the shot names is ringed where it is, on the vehicle's body, and shown in a close-up.
    const place = staged.set.background ?? '';
    const aboard = o.aboard ? aboardIn(staged, { vehicles: o.aboard.vehicles, large: o.large, sentences: o.aboard.sentences.get(s.id), named: namedIn, before: inside.get(place) }) : [];
    if (aboard.length) {
      const what = (x: (typeof aboard)[number]) =>
        `${thingName(staged.props[x.n]!.sprite)} is inside ${thingName(staged.props[x.vehicle]!.sprite)} (${x.by === 'name' ? `its name says "${x.words}"` : x.by === 'words' ? `the words "${x.words}"` : 'it was in an earlier shot of the place'})`;
      const gone = new Set(aboard.map((x) => x.n));
      const hidden = o.ok(i, staged, { ...staged, props: staged.props.filter((_, k) => !gone.has(k)) });
      if (!hidden) {
        for (const x of aboard) said.push(`${what(x)}: left where it was staged, the shot would be worse in other ways without it (KI-848)`);
      } else {
        const kept = inside.get(place) ?? new Map<string, string>();
        inside.set(place, kept);
        for (const x of aboard) kept.set(staged.props[x.n]!.sprite, staged.props[x.vehicle]!.sprite);
        p = hidden;
        moved.set(i, p);
        const shown = new Map<number, string>();
        const named = aboard
          .map((x) => ({ x, first: firstNamed(staged.props[x.n]!.sprite, heard) }))
          .filter((y): y is { x: (typeof aboard)[number]; first: HeardWord } => !!y.first)
          .sort((a, b) => a.first.ms - b.first.ms || a.x.n - b.x.n);
        for (const { x, first } of named) {
          if (done) {
            shown.set(x.n, `no close-up, the shot has one already (of ${thingName(done)})`);
            continue;
          }
          const thing = staged.props[x.n]!;
          const vehicle = staged.props[x.vehicle]!;
          const at = stowedAt(thing, vehicle, cabinOf(o.fill?.(vehicle.sprite)), o.aspect);
          if (!at) {
            shown.set(x.n, 'no close-up, the vehicle flies, turns round or is tilted');
            continue;
          }
          const rest = restsFrom(at, sceneMs, o.motion);
          const ringAt = rest ? Math.min(Math.max(first.ms, RING_FROM_MS, rest.from), latest) : -1;
          if (!rest || ringAt < Math.max(RING_FROM_MS, rest.from)) {
            shown.set(x.n, `no close-up, the vehicle is not standing still ${CIRCLE_AFTER_MS + CLOSE_SEEN_MS} ms before the shot ends`);
            continue;
          }
          // Staged where it is for the ring's sake, then taken off the stage again: only its close-up shows it.
          const n = p.props.length;
          const holder = p.props.findIndex((q) => q.id === vehicle.id);
          const next = closeUpOf({ ...p, props: [...p.props, at] }, sceneMs, n, ringAt, placing, holder >= 0 ? holder : undefined);
          if (typeof next === 'string') {
            shown.set(x.n, `no close-up, ${next}`);
            continue;
          }
          const good = o.ok(i, p, { ...next, props: next.props.filter((_, k) => k !== n) });
          if (!good) {
            shown.set(x.n, "no close-up, the shot would be worse in other ways (the narrator's corner, the captions, someone out of the picture, or too long a still)");
            continue;
          }
          p = good;
          moved.set(i, p);
          done = thing.sprite;
          const ends = goneAt(next.shapes[staged.shapes.length]);
          shown.set(x.n, `named ("${first.said ?? first.word}" at ${first.ms} ms), ringed on it from ${ringAt} ms and shown in a close-up circle from ${ringAt + CIRCLE_AFTER_MS} ms${ends !== undefined ? ` to ${ends} ms (no room after)` : ''}`);
        }
        for (const x of aboard) said.push(`${what(x)}: not drawn beside it${shown.has(x.n) ? `; ${shown.get(x.n)}` : ''} (KI-848)`);
      }
    }

    const small = heard.length ? smallNamed(p, heard, sceneMs, { motion: o.motion, large: o.large }) : [];
    const sprites = [...new Set(small.map((x) => x.sprite))];
    for (const sprite of sprites) {
      const copies = small.filter((x) => x.sprite === sprite).sort((a, b) => a.seen - b.seen || a.n - b.n);
      const first = copies.reduce((a, b) => (b.ms < a.ms ? b : a));
      const what = `${thingName(sprite)} is named ("${first.word}" at ${first.ms} ms) and seen ${pct(first.seen)} of the frame tall, too small to read`;
      if (done) {
        said.push(`${what}: no close-up, the shot has one already (of ${thingName(done)}) (KI-846)`);
        continue;
      }
      let why = '';
      // The largest copy as seen first: the one a viewer best makes out to be ringed.
      for (const copy of copies.reverse()) {
        const rest = restsFrom(p.props[copy.n]!, sceneMs, o.motion);
        if (!rest) {
          why ||= 'it moves to the end of the shot (a ring would be left behind)';
          continue;
        }
        const ringAt = Math.min(Math.max(first.ms, RING_FROM_MS, rest.from), latest);
        if (ringAt < Math.max(RING_FROM_MS, rest.from)) {
          why ||= `it is not standing still ${CIRCLE_AFTER_MS + CLOSE_SEEN_MS} ms before the shot ends`;
          continue;
        }
        const next = closeUpOf(p, sceneMs, copy.n, ringAt, placing);
        if (typeof next === 'string') {
          why ||= next;
          continue;
        }
        const good = o.ok(i, p, next);
        if (!good) {
          why ||= "the shot would be worse in other ways (the narrator's corner, the captions, someone out of the picture, or too long a still)";
          continue;
        }
        moved.set(i, good);
        done = sprite;
        const ends = goneAt(next.shapes[p.shapes.length]);
        said.push(`${what}: ringed from ${ringAt} ms, and shown in a close-up circle from ${ringAt + CIRCLE_AFTER_MS} ms${ends !== undefined ? ` to ${ends} ms (no room after)` : ''} (KI-846)`);
        break;
      }
      if (!done) said.push(`${what}: no close-up, ${why} (KI-846)`);
    }
    if (said.length) notes.set(i, said);
  });
  return { moved, notes };
}

/** When a thing is first named in the words heard over a shot (a word of its name), or null. */
function firstNamed(sprite: string, heard: readonly HeardWord[]): HeardWord | null {
  const name = thingWords(sprite);
  return heard.filter((h) => name.has(h.word)).reduce<HeardWord | null>((a, b) => (!a || b.ms < a.ms ? b : a), null);
}

/** Whether a shot shows a close-up of a drawing: its drawing riding a shape. */
export const hasCloseUp = (p: Pick<RenderStageParams, 'props'>, sprite: string): boolean => p.props.some((x) => x.sprite === sprite && x.attachTo !== undefined);
