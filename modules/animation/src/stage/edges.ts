import { RENDER_LIMITS, type RenderStageParams, type StageCameraKey, type StageProp } from '@docengine/core';
import { cameraAt, propAt, type CameraPose } from '@docengine/render';
import { propBox } from './captions.ts';
import { plainChange } from './framing.ts';
import type { SpriteAspect } from './motion.ts';
import { placeOfSet } from './place.ts';
import { flies } from './rules.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * Nothing barely in the frame (KI-748, KI-750).
 *
 * A thing the frame's edge cuts so that only a sliver of it shows reads as a mistake: story 1's reviewers marked a
 * helicopter's nose and the tip of its blade at a shot's edge, the top of a bag at the frame's foot and a strip of the
 * court's dock, and the hand-made cut moved each in or out. Render 4 rebuilt showed the roof's painted helicopter as a
 * sliver at the top right of three shots, and the court's dock and table as strips at its edges.
 *
 * - The rule: a thing is at least a fifth inside the frame (across the edge that cuts it; a fifth of the frame for a
 *   thing bigger than the frame) or wholly out of it, whenever it is so for at least half a second (a thing the camera
 *   passes on its way is not barely in). A painted vehicle is in by its body: with any of it in the frame, a fifth of
 *   its body is (the tip of a helicopter's blade alone at the edge is barely in; render 4's hangar shots showed one).
 * - What counts: the set's own pictures of things, as its reading has them (the vehicles painted in it, all of each as
 *   drawn, a helicopter's blades too, and its body; the solid things where its people stand; the pieces cut from it),
 *   and the props at rest (not riding a shape, not cut from the set, not on their way across: a throw or a walk crosses
 *   the edge as it should). A vehicle read before its whole was asked counts wherever it is across; a solid thing's top
 *   is not read, so it counts where its foot is in the frame (or just below it). People are kept whole in the frame
 *   already (motion.ts keepActorsInFrame).
 * - The fix: the camera of the run of shots it is in (the shots of one place joined by cuts that keep the framing,
 *   whose cuts stay as they were) aims a little to one side, up or down, comes a little closer or draws back (up to a
 *   sixth: render 4's hangar, its people by its right helicopter and the blade of its left one at the frame's left edge,
 *   takes that to bring a quarter of the left one's body in), over the whole run or over the camera keys around the
 *   thing barely in (the camera moving a little more or less there, never turning back where it did not). Of the moves that make nothing else barely in, the one leaving least
 *   barely in is taken, then the one leaving least short of a quarter in (or out), then the smallest. Each shot it moves
 *   is checked as moved: no one cut off, nothing in the narrator's corner or under the captions that was not, still no
 *   longer (build.ts asGood), never past the set's edges, and a cut to the same place that changed the framing plainly
 *   still does. Where no move does, the shot stays as it was, with a note.
 * - The set's lines kept off the narrator (lines.ts, KI-743) move the cameras after: none of their moves leaves a thing
 *   barely in that was not (KI-750).
 */
export const EDGE = {
  /** A thing less than this share inside the frame (across the edge cutting it) is barely in… */
  least: 0.2,
  /** …for at least this long (ms). */
  minMs: 500,
  /** One the fix brings in is at least this share in. */
  aim: 0.25,
  /** The moments of a shot looked at (ms apart). */
  stepMs: 50,
  /** A solid thing whose foot is this far below the frame (a share of the set) still shows. */
  footBelow: 0.05,
  /** The camera's moves tried: aims across and up or down (shares of the set) and zooms out or a little closer… */
  dx: [0.003, 0.006, 0.009, 0.012, 0.015, 0.018, 0.021, 0.024, 0.027, 0.03, 0.035, 0.04, 0.045, 0.05, 0.055, 0.06, 0.065, 0.07, 0.075],
  dy: [0.01, 0.02, 0.03],
  zooms: [0.84, 0.88, 0.92, 0.96, 1, 1.04, 1.08],
  /** …at most this share of the frame moved (at the run's closest zoom; a zoom's change counts half: its edges move so much). */
  cap: 0.15,
  /** The moves checked shot by shot (those leaving least barely in first), at most. */
  tries: 1000,
} as const;

/** A box of the set (shares of its picture; the picture covers the frame). */
interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * A thing of the set's picture that can show at the frame's edge: its box (all of it as drawn), `y0` (its top) or both
 * null where its reading does not say; a vehicle's `body` across (its blades and wings left out), what is in by the rule.
 */
export interface EdgeThing {
  label: string;
  x0: number;
  x1: number;
  y0: number | null;
  y1: number | null;
  body?: { x0: number; x1: number };
}

const solidKey = (k: { label: string; x0: number; x1: number; y: number }) => `${k.label}|${k.x0}|${k.x1}|${k.y}`;

/**
 * The things of a set's picture, as its reading has them (the whole picture: every floor's): the vehicles painted in it
 * (all of each as drawn, its blades and wings included, and its body; its stretch across where that was not read), its
 * solid things (their foot) and the pieces cut from it (their box), a solid thing with a piece by its piece.
 */
export function setThings(s: SetSurfaces | null | undefined): EdgeThing[] {
  if (!s) return [];
  const out: EdgeThing[] = [];
  for (const k of s.keepClear ?? []) out.push(k.box ? { label: k.label, ...k.box, body: { x0: k.x0, x1: k.x1 } } : { label: k.label, x0: k.x0, x1: k.x1, y0: null, y1: null });
  const cut = new Set((s.pieces ?? []).map((p) => solidKey(p.solid)));
  for (const k of s.solids ?? []) if (!cut.has(solidKey(k))) out.push({ label: k.label, x0: k.x0, x1: k.x1, y0: null, y1: k.y });
  for (const p of s.pieces ?? []) out.push({ label: p.solid.label, x0: p.box.x0, x1: p.box.x1, y0: p.box.y0, y1: p.box.y1 });
  return out.filter((t) => t.x1 > t.x0 && (t.y0 === null || t.y1 === null || t.y1 > t.y0));
}

/** The share of a stretch [a0, a1] inside the window [w0, w1]: of itself, or of the window where it is the larger. */
const along = (a0: number, a1: number, w0: number, w1: number): number => {
  const v = Math.min(a1, w1) - Math.max(a0, w0);
  return v <= 0 ? 0 : Math.min(1, v / Math.min(a1 - a0, w1 - w0));
};

/**
 * How far inside the frame a thing is through a camera, or null where none of it shows: the least of its shares across
 * (a vehicle's: of its body) and up or down (1: whole, or the frame filled across it; 0: only what sticks out of a
 * vehicle's body shows). A height not read counts as in; a solid thing's foot outside the frame (more than
 * EDGE.footBelow below it) as out.
 */
export function seen(t: EdgeThing, cam: CameraPose): number | null {
  const half = 0.5 / cam.zoom;
  const w0 = 0.5 + cam.x - half;
  const w1 = 0.5 + cam.x + half;
  const cy = 0.5 + cam.y;
  const ax = along(t.x0, t.x1, w0, w1);
  if (ax === 0) return null;
  let ay = 1;
  if (t.y0 !== null && t.y1 !== null) ay = along(t.y0, t.y1, cy - half, cy + half);
  else if (t.y1 !== null) ay = t.y1 >= cy - half && t.y1 <= cy + half + EDGE.footBelow ? 1 : 0;
  if (ay === 0) return null;
  return Math.min(t.body ? along(t.body.x0, t.body.x1, w0, w1) : ax, ay);
}

/** How far inside the frame a thing is through a camera (see seen; 0 where none of it shows). */
export const inside = (t: EdgeThing, cam: CameraPose): number => seen(t, cam) ?? 0;

/** A prop moving at a time (between two keys at different places or sizes): on its way, not at rest. */
const propMoving = (p: StageProp, ms: number): boolean => {
  const i = p.keys.findIndex((k) => k.atMs > ms);
  if (i <= 0) return false;
  const a = p.keys[i - 1]!;
  const b = p.keys[i]!;
  return a.x !== b.x || a.y !== b.y || (a.scale ?? 1) !== (b.scale ?? 1);
};

/** A prop's box where it rests at a time; null where it is not shown, moving, in the air (KI-802), riding a shape or cut from the set (its picture's thing counts instead). */
function restingBox(prop: StageProp, ms: number, aspect?: SpriteAspect): Box | null {
  if (prop.attachTo !== undefined || prop.piece || flies(prop)) return null;
  const st = propAt(prop, ms);
  if (!st || st.scale < 0.05 || propMoving(prop, ms)) return null;
  return propBox(prop, st, aspect);
}

/** A shot as the rule looks at it: its moments, the camera at each, and each thing's box at each (null: not counted then). */
export interface EdgeTrack {
  ms: number[];
  cams: CameraPose[];
  things: { key: string; label: string; boxes: (EdgeThing | null)[] }[];
}

/** A stage scene's moments every EDGE.stepMs, its camera at each, its set's things and its props at rest. */
export function edgeTrack(p: RenderStageParams, sceneMs: number, things: readonly EdgeThing[], aspect?: SpriteAspect, keys: readonly StageCameraKey[] = p.camera.keys): EdgeTrack {
  const ms: number[] = [];
  for (let t = 0; t < Math.max(1, sceneMs); t += EDGE.stepMs) ms.push(t);
  const cams = keys.length ? ms.map((t) => cameraAt(keys, t)) : ms.map(() => ({ zoom: 1, x: 0, y: 0 }));
  const out: EdgeTrack['things'] = things.map((t, i) => ({ key: `set ${i} ${t.label}`, label: setLabel(t.label), boxes: ms.map(() => t) }));
  for (const prop of p.props) {
    const boxes = ms.map((t): EdgeThing | null => {
      const b = restingBox(prop, t, aspect);
      return b ? { label: prop.id, ...b } : null;
    });
    if (boxes.some(Boolean)) out.push({ key: `prop ${prop.id}`, label: propLabel(prop), boxes });
  }
  return { ms, cams, things: out };
}

/** A thing of the set named as its reading names it: "the crates on the left" as it is, "helicopter" as the set's. */
const setLabel = (label: string): string => (/^(the|a|an)\s/i.test(label) ? label.replace(/^\w+/, (w) => w.toLowerCase()) : `the set's ${label}`);

/** A prop named by its picture ("the bag" from …/props/the-bag.png). */
const propLabel = (prop: StageProp): string => {
  const name = prop.sprite.split(/[/\\]/).pop()!.replace(/\.[a-z0-9]+$/i, '').replace(/-[0-9a-f]{5}$/i, '');
  return name.replace(/-/g, ' ');
};

/** A camera's move: by (dx, dy) of the set, and `zf` times closer. */
export interface CameraNudge {
  dx: number;
  dy: number;
  zf: number;
}

/** The camera at a moment with a nudge: the keys' values are moved alike, so the pose is too. */
export const nudged = (cam: CameraPose, n: CameraNudge | null): CameraPose => (n ? { zoom: cam.zoom * n.zf, x: cam.x + n.dx, y: cam.y + n.dy } : cam);

/**
 * A camera key moved, or null where it would pass the render's zoom or show past the set's edges (below its picture:
 * past the `foot` its set carries down, KI-783).
 */
function shiftKey(k: StageCameraKey, n: CameraNudge, foot: number): StageCameraKey | null {
  const zoom = k.zoom * n.zf;
  if (zoom > RENDER_LIMITS.maxZoom + 1e-9 || zoom < 1 - 1e-9) return null;
  const lim = 0.5 - 0.5 / zoom;
  const x = k.x + n.dx;
  const y = k.y + n.dy;
  if (Math.abs(x) > lim + 1e-9 || y < -lim - 1e-9 || y > lim + foot + 1e-9) return null;
  return { ...k, zoom: n.zf === 1 ? k.zoom : zoom, x, y };
}

/** A shot's camera keys moved (see shiftKey), or null where one cannot be. */
export function shiftKeys(keys: readonly StageCameraKey[], n: CameraNudge, foot = 0): StageCameraKey[] | null {
  const out: StageCameraKey[] = [];
  for (const k of keys) {
    const m = shiftKey(k, n, foot);
    if (!m) return null;
    out.push(m);
  }
  return out;
}

/** A thing barely in a shot's frame: from when, for how long, how little of it shows at the least. */
export interface Sliver {
  key: string;
  label: string;
  fromMs: number;
  ms: number;
  least: number;
}

/**
 * The things barely in a shot (for at least EDGE.minMs), its camera moved by `n`: under `bar(key)` inside it (default
 * EDGE.least).
 */
export function sliversOf(track: EdgeTrack, n: CameraNudge | null = null, bar: (key: string) => number = () => EDGE.least): Sliver[] {
  return sliversAt(track, n ? track.cams.map((c) => nudged(c, n)) : track.cams, bar);
}

/** The things barely in a shot (see sliversOf) through the camera poses at its moments. */
function sliversAt(track: EdgeTrack, cams: readonly CameraPose[], bar: (key: string) => number): Sliver[] {
  const out: Sliver[] = [];
  for (const t of track.things) {
    const under = bar(t.key);
    let from = -1;
    let least = 1;
    const close = (end: number) => {
      if (from >= 0 && (end - from) * EDGE.stepMs >= EDGE.minMs) out.push({ key: t.key, label: t.label, fromMs: track.ms[from]!, ms: (end - from) * EDGE.stepMs, least });
      from = -1;
      least = 1;
    };
    for (let i = 0; i < track.ms.length; i++) {
      const b = t.boxes[i];
      const s = b ? seen(b, cams[i]!) : null;
      if (s !== null && s < under) {
        if (from < 0) from = i;
        least = Math.min(least, s);
      } else close(i);
    }
    close(track.ms.length);
  }
  return out;
}

/** How long things are barely in, summed. */
const sliverMs = (s: readonly Sliver[]) => s.reduce((a, x) => a + x.ms, 0);

/**
 * What a shot restaged or reframed leaves barely in its frame that it did not, or for longer (KI-750): `after` against
 * `before`, the same scene, through its set's things and its props at rest. The narrator's presenter beat makes room so
 * (narrator.ts presenterRoom), after the scenes' edges were kept.
 */
export function newSlivers(before: RenderStageParams, after: RenderStageParams, sceneMs: number, things: readonly EdgeThing[], aspect?: SpriteAspect): Sliver[] {
  const byKey = (xs: readonly Sliver[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(x.key, (m.get(x.key) ?? 0) + x.ms);
    return m;
  };
  const was = byKey(sliversOf(edgeTrack(before, sceneMs, things, aspect)));
  const now = sliversOf(edgeTrack(after, sceneMs, things, aspect));
  const nowMs = byKey(now);
  return now.filter((x) => nowMs.get(x.key)! > (was.get(x.key) ?? 0));
}

/** A shot through the camera poses at its moments: the things barely in it, and how long things are under `bar(key)` in it (ms). */
interface Scan {
  slivers: Sliver[];
  short: number;
}

/** A shot's things barely in (under EDGE.least) and its time under `bar(key)` through the poses at its moments, in one look at each moment. */
function scanShot(track: EdgeTrack, cams: readonly CameraPose[], bar: (key: string) => number): Scan {
  const slivers: Sliver[] = [];
  let short = 0;
  const end = track.ms.length;
  for (const t of track.things) {
    const under = bar(t.key);
    let from = -1;
    let least = 1;
    let shortFrom = -1;
    const close = (i: number) => {
      if (from >= 0 && (i - from) * EDGE.stepMs >= EDGE.minMs) slivers.push({ key: t.key, label: t.label, fromMs: track.ms[from]!, ms: (i - from) * EDGE.stepMs, least });
      from = -1;
      least = 1;
    };
    const closeShort = (i: number) => {
      if (shortFrom >= 0 && (i - shortFrom) * EDGE.stepMs >= EDGE.minMs) short += (i - shortFrom) * EDGE.stepMs;
      shortFrom = -1;
    };
    for (let i = 0; i < end; i++) {
      const b = t.boxes[i];
      const s = b ? seen(b, cams[i]!) : null;
      if (s !== null && s < EDGE.least) {
        if (from < 0) from = i;
        least = Math.min(least, s);
      } else close(i);
      if (s !== null && s < under) {
        if (shortFrom < 0) shortFrom = i;
      } else closeShort(i);
    }
    close(end);
    closeShort(end);
  }
  return { slivers, short };
}

/** A scene as the rule takes it (a spec scene or a built one). */
export interface EdgeScene {
  id: string;
  template: string;
  startMs: number;
  endMs: number;
  params: unknown;
  transitionIn?: string | undefined;
}

const stageOf = (s: EdgeScene): RenderStageParams | null => (s.template === 'stage' ? (s.params as RenderStageParams) : null);
const sceneMsOf = (s: EdgeScene) => s.endMs - s.startMs;
const startOf = (p: RenderStageParams, keys: readonly StageCameraKey[] = p.camera.keys) => cameraAt(keys, 0);
const endOf = (p: RenderStageParams, ms: number, keys: readonly StageCameraKey[] = p.camera.keys) => cameraAt(keys, Math.max(0, ms - 1));

/** A straight cut between two shots of one place (no dip or fade between them, KI-765): the second's camera reads as carried on from the first's. */
const cutWithin = (prev: EdgeScene | undefined, s: EdgeScene): boolean => {
  const p = stageOf(s);
  const q = prev ? stageOf(prev) : null;
  const place = p ? placeOfSet(p.set) : null;
  return !!p && !!q && !!place && placeOfSet(q.set) === place && p.camera.keys.length > 0 && q.camera.keys.length > 0 && s.transitionIn !== 'dip' && s.transitionIn !== 'fade';
};

/**
 * Shots of one place joined by straight cuts that do not plainly change the framing (the same framing carried on): they
 * move as one.
 */
export function edgeRuns(scenes: readonly EdgeScene[]): number[][] {
  const out: number[][] = [];
  scenes.forEach((s, i) => {
    const prev = scenes[i - 1];
    const joined = cutWithin(prev, s) && !plainChange(endOf(stageOf(prev!)!, sceneMsOf(prev!)), startOf(stageOf(s)!));
    if (joined) out[out.length - 1]!.push(i);
    else out.push([i]);
  });
  return out;
}

/** The moves tried, cheapest first: the share of the frame moved at the run's closest zoom (a zoom's change counting half), within EDGE.cap. */
export function movesFor(zmax: number): { n: CameraNudge; cost: number }[] {
  const dxs = [0, ...EDGE.dx.flatMap((d) => [d, -d])];
  const dys = [0, ...EDGE.dy.flatMap((d) => [d, -d])];
  const out: { n: CameraNudge; cost: number }[] = [];
  for (const zf of EDGE.zooms)
    for (const dx of dxs)
      for (const dy of dys) {
        if (zf === 1 && dx === 0 && dy === 0) continue;
        const cost = Math.hypot(dx, dy) * zmax * zf + 0.5 * Math.abs(zf - 1);
        if (cost <= EDGE.cap + 1e-9) out.push({ n: { dx, dy, zf }, cost });
      }
  return out.sort((a, b) => a.cost - b.cost || Math.abs(a.n.dy) - Math.abs(b.n.dy) || a.n.dx - b.n.dx || a.n.zf - b.n.zf);
}

const pct = (v: number) => `${(Math.abs(v) * 100).toFixed(1)}%`;

/** What a move does, in words. */
export const moveWords = (n: CameraNudge): string => {
  const parts: string[] = [];
  if (n.dx) parts.push(`${pct(n.dx)} further ${n.dx > 0 ? 'right' : 'left'}`);
  if (n.dy) parts.push(`${pct(n.dy)} further ${n.dy > 0 ? 'down' : 'up'}`);
  const aim = parts.length ? `aims ${parts.join(' and ')}` : '';
  const zoom = n.zf > 1 ? `comes ${Math.round((n.zf - 1) * 100)}% closer` : n.zf < 1 ? `draws ${Math.round((1 - n.zf) * 100)}% back` : '';
  return [aim, zoom].filter(Boolean).join(' and ');
};

/** What is barely in, in words: each thing once, with its least share. */
export const sliverWords = (s: readonly Sliver[]): string => {
  const by = new Map<string, Sliver>();
  for (const x of s) {
    const was = by.get(x.key);
    if (!was || x.least < was.least) by.set(x.key, x);
  }
  return [...by.values()].map((x) => `${x.label} (${x.least > 0 ? `${Math.max(1, Math.round(x.least * 100))}% in` : 'none of its body in'})`).join(', ');
};

export interface EdgesInput {
  scenes: readonly EdgeScene[];
  /** The things of a scene's set picture (setThings of its reading). */
  thingsOf: (p: RenderStageParams) => readonly EdgeThing[];
  aspect?: SpriteAspect;
  /**
   * A shot's params as moved, where they are as good as before in all else (no one cut off, nothing in the narrator's
   * corner or under the captions that was not, still no longer: build.ts asGood); null where not.
   */
  ok: (i: number, before: RenderStageParams, after: RenderStageParams) => RenderStageParams | null;
}

export interface EdgesKept {
  /** The shots whose camera moved: their params, by index. */
  moved: Map<number, RenderStageParams>;
  /** What moved, or what is left barely in, by index. */
  notes: Map<number, string[]>;
  /** The time things are barely in (ms, summed over the shots), before and after. */
  before: number;
  after: number;
}

/** A run's camera keys in the order they play, each as its shot's index in the run and its own; the keys either side of a cut within the run as one (the framing it carries on moves with both). */
function unitsOf(params: readonly RenderStageParams[], offsets: readonly number[]): { atMs: number; keys: [number, number][] }[] {
  const out: { atMs: number; keys: [number, number][] }[] = [];
  params.forEach((p, k) =>
    p.camera.keys.forEach((key, j) => {
      if (k > 0 && j === 0) out[out.length - 1]!.keys.push([k, 0]);
      else out.push({ atMs: offsets[k]! + key.atMs, keys: [[k, j]] });
    }),
  );
  return out;
}

/**
 * The stretches of a run's keys a move may take (first and last of them, by unit): the whole run; for each thing barely
 * in, the keys either side of its time, those and one more each way, and its shot's; and the keys either side of them
 * all.
 */
function windowsOf(units: readonly { atMs: number; keys: [number, number][] }[], slivers: readonly { k: number; fromMs: number; toMs: number }[], shotUnits: readonly number[][]): [number, number][] {
  const last = units.length - 1;
  const out = new Map<string, [number, number]>();
  const add = (u0: number, u1: number) => {
    const w: [number, number] = [Math.max(0, u0), Math.min(last, u1)];
    out.set(`${w[0]} ${w[1]}`, w);
  };
  add(0, last);
  let lo = last;
  let hi = 0;
  for (const s of slivers) {
    let u0 = 0;
    for (let u = 0; u <= last; u++) if (units[u]!.atMs <= s.fromMs) u0 = u;
    let u1 = last;
    for (let u = last; u >= 0; u--) if (units[u]!.atMs >= s.toMs) u1 = u;
    add(u0, u1);
    add(u0 - 1, u1 + 1);
    const own = shotUnits[s.k]!;
    add(own[0]!, own[own.length - 1]!);
    lo = Math.min(lo, u0);
    hi = Math.max(hi, u1);
  }
  if (slivers.length > 1) {
    add(lo, hi);
    add(lo - 1, hi + 1);
  }
  return [...out.values()];
}

/** How often a shot's camera turns back, along its zoom, across and up or down (a move one way after one the other way). */
const turnsOf = (keys: readonly StageCameraKey[]): number[] =>
  [(k: StageCameraKey) => k.zoom, (k: StageCameraKey) => k.x, (k: StageCameraKey) => k.y].map((of) => {
    let turns = 0;
    let way = 0;
    for (let j = 1; j < keys.length; j++) {
      const d = of(keys[j]!) - of(keys[j - 1]!);
      if (Math.abs(d) < 1e-6) continue;
      if (way && Math.sign(d) !== way) turns++;
      way = Math.sign(d);
    }
    return turns;
  });

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Nothing barely in the frame (see EDGE): each run of shots with a thing barely in moved by the smallest move that
 * leaves fewest things barely in (none where one does), every shot of it as good as before in all else. A move takes
 * the whole run, or the camera keys around a thing barely in (the camera moving a little more or less there, never
 * turning back where it did not).
 */
export function keepEdges(a: EdgesInput): EdgesKept {
  const out: EdgesKept = { moved: new Map(), notes: new Map(), before: 0, after: 0 };
  const note = (i: number, text: string) => out.notes.set(i, [...(out.notes.get(i) ?? []), text]);
  const tracks = new Map<number, EdgeTrack>();
  const trackOf = (i: number) => {
    let t = tracks.get(i);
    if (!t) {
      const p = stageOf(a.scenes[i]!)!;
      t = edgeTrack(p, sceneMsOf(a.scenes[i]!), a.thingsOf(p), a.aspect);
      tracks.set(i, t);
    }
    return t;
  };
  for (const run of edgeRuns(a.scenes)) {
    const maybe = run.map((i) => stageOf(a.scenes[i]!));
    if (maybe.some((p) => !p || !p.camera.keys.length)) continue;
    const params = maybe as RenderStageParams[];
    const was = run.map((i) => sliversOf(trackOf(i)));
    const before = sliverMs(was.flat());
    if (!before) continue;
    out.before += before;
    // A thing barely in a shot is brought a quarter in (or out) there; the rest are kept from becoming barely in, shot by shot.
    const flagged = was.map((w) => new Set(w.map((s) => s.key)));
    const bars = flagged.map((f) => (key: string) => (f.has(key) ? EDGE.aim : EDGE.least));
    const zmax = Math.max(...params.flatMap((p) => p.camera.keys.map((k) => k.zoom)));
    // The run's keys, and the stretches of them a move may take.
    const offsets = run.map((i) => a.scenes[i]!.startMs - a.scenes[run[0]!]!.startMs);
    const units = unitsOf(params, offsets);
    const shotUnits = params.map((p, k) => p.camera.keys.map((_, j) => units.findIndex((u) => u.keys.some(([kk, jj]) => kk === k && jj === j))));
    const windows = windowsOf(
      units,
      was.flatMap((w, k) => w.map((s) => ({ k, fromMs: offsets[k]! + s.fromMs, toMs: offsets[k]! + s.fromMs + s.ms }))),
      shotUnits,
    );
    const turned = params.map((p) => turnsOf(p.camera.keys));
    // The straight cuts either side of the run to the same place stay plain changes of framing (no new jump cut).
    const first = a.scenes[run[0]!]!;
    const last = a.scenes[run[run.length - 1]!]!;
    const prev = a.scenes[run[0]! - 1];
    const next = a.scenes[run[run.length - 1]! + 1];
    // As the shot either side now is: an earlier run moved by this pass is checked against as moved (DANGER-4, KI-863:
    // story 1's hangar, the run before moved 16% back and this one aimed 6.5% over, each against the other's framing as
    // it was, made a plain cut between them a slide of half the frame).
    const now = (i: number) => out.moved.get(i) ?? stageOf(a.scenes[i]!)!;
    const left = prev && cutWithin(prev, first) ? endOf(now(run[0]! - 1), sceneMsOf(prev)) : null;
    const right = next && cutWithin(last, next) ? startOf(now(run[run.length - 1]! + 1)) : null;
    const lastMs = sceneMsOf(last);
    // Short of what the fix aims at, as the shots are: the things barely in, a quarter in at the least.
    const wasShort = run.map((i, k) => scanShot(trackOf(i), trackOf(i).cams, bars[k]!).short);
    type Scored = { n: CameraNudge; cost: number; local: boolean; keys: StageCameraKey[][]; moved: number[][]; rest: number; short: number; slivers: Sliver[][] };
    const moves = movesFor(zmax);
    // A shot a move takes whole looks the same whichever stretch of the run's keys it is in. The shots with things barely
    // in are looked at first (most moves leave as much of them barely in, and are let go there).
    const whole = new Map<string, Scan>();
    const order = run.map((_, k) => k).sort((x, y) => sliverMs(was[y]!) - sliverMs(was[x]!));
    const evaluate = (m: number, u0: number, u1: number): Scored | null => {
      const { n, cost } = moves[m]!;
      const keys: StageCameraKey[][] = [];
      const moved: number[][] = [];
      for (let k = 0; k < params.length; k++) {
        const p = params[k]!;
        const these: number[] = [];
        const ks: StageCameraKey[] = [];
        for (let j = 0; j < p.camera.keys.length; j++) {
          const key = p.camera.keys[j]!;
          const u = shotUnits[k]![j]!;
          if (u < u0 || u > u1) ks.push(key);
          else {
            const shifted = shiftKey(key, n, p.set.foot ?? 0);
            if (!shifted) return null;
            these.push(j);
            ks.push(shifted);
          }
        }
        keys.push(ks);
        moved.push(these);
      }
      // A camera moving a little more or less where its keys moved, never turning back where it did not.
      const local = moved.some((js, k) => js.length > 0 && js.length < params[k]!.camera.keys.length);
      if (local && keys.some((ks, k) => moved[k]!.length && turnsOf(ks).some((t, axis) => t > turned[k]![axis]!))) return null;
      if (left && moved[0]!.includes(0) && !plainChange(left, cameraAt(keys[0]!, 0))) return null;
      if (right && moved[run.length - 1]!.includes(keys[run.length - 1]!.length - 1) && !plainChange(cameraAt(keys[run.length - 1]!, Math.max(0, lastMs - 1)), right)) return null;
      // By the rule: nothing barely in a shot that was not, and less of it in all; then the least left short of what the fix aims at.
      const slivers: Sliver[][] = [];
      let rest = 0;
      let short = 0;
      for (const k of order) {
        if (!moved[k]!.length) {
          slivers[k] = was[k]!;
          rest += sliverMs(was[k]!);
          short += wasShort[k]!;
        } else {
          const t = trackOf(run[k]!);
          const all = moved[k]!.length === params[k]!.camera.keys.length;
          let r = all ? whole.get(`${k} ${m}`) : undefined;
          if (!r) {
            r = scanShot(t, all ? t.cams.map((c) => nudged(c, n)) : t.ms.map((ms) => cameraAt(keys[k]!, ms)), bars[k]!);
            if (all) whole.set(`${k} ${m}`, r);
          }
          if (r.slivers.some((x) => !flagged[k]!.has(x.key))) return null;
          slivers[k] = r.slivers;
          rest += sliverMs(r.slivers);
          short += r.short;
        }
        if (rest >= before) return null;
      }
      return { n, cost, local, keys, moved, rest, short, slivers };
    };
    // Each shot the move takes as good as before in all else (build.ts asGood), or null.
    let tries = 0;
    const keep = (c: Scored): (RenderStageParams | null)[] | null => {
      tries++;
      const kept: (RenderStageParams | null)[] = [];
      for (let k = 0; k < run.length; k++) {
        const p = params[k]!;
        if (!c.moved[k]!.length) kept.push(null);
        else {
          const q = a.ok(run[k]!, p, { ...p, camera: { ...p.camera, keys: c.keys[k]! } });
          if (!q) return null;
          kept.push(q);
        }
      }
      return kept;
    };
    let done: Scored | null = null;
    let kept: (RenderStageParams | null)[] = [];
    const scored: Scored[] = [];
    // The cheapest moves first: of those leaving nothing barely in nor short of the aim, the first as good as before in
    // all else is taken (of the least cost, the whole run's before the keys around a thing)…
    for (let g = 0; g < moves.length && !done; ) {
      let h = g + 1;
      while (h < moves.length && moves[h]!.cost === moves[g]!.cost) h++;
      const best: Scored[] = [];
      for (let m = g; m < h; m++)
        for (const [u0, u1] of windows) {
          const c = evaluate(m, u0, u1);
          if (c) (c.rest === 0 && c.short === 0 ? best : scored).push(c);
        }
      for (const c of best.sort((x, y) => Number(x.local) - Number(y.local))) {
        if (tries >= EDGE.tries) break;
        const k = keep(c);
        if (k) {
          done = c;
          kept = k;
          break;
        }
      }
      g = h;
    }
    // …else the one leaving least barely in, then least short of the aim, then the smallest.
    if (!done) {
      scored.sort((x, y) => x.rest - y.rest || x.short - y.short || x.cost - y.cost || Number(x.local) - Number(y.local));
      for (const c of scored) {
        if (tries >= EDGE.tries) break;
        const k = keep(c);
        if (k) {
          done = c;
          kept = k;
          break;
        }
      }
    }
    if (done) {
      const c = done;
      run.forEach((i, k) => {
        const q = kept[k];
        if (q) {
          out.moved.set(i, q);
          const js = c.moved[k]!;
          const keys = params[k]!.camera.keys;
          const when = js.length === keys.length ? '' : js.length === 1 ? ` at ${secs(keys[js[0]!]!.atMs)} of the shot` : ` from ${secs(keys[js[0]!]!.atMs)} to ${secs(keys[js[js.length - 1]!]!.atMs)} of the shot`;
          const fixed = was[k]!.filter((s) => !c.slivers[k]!.some((x) => x.key === s.key));
          const what = fixed.length ? `so ${sliverWords(fixed)} is no longer barely in the frame at its edge` : 'with the shots of this place either side of it, which had a thing barely in the frame';
          note(i, `the camera ${moveWords(c.n)}${when} ${what} (KI-748)`);
        }
        if (c.slivers[k]!.length) note(i, `still barely in the frame at its edge: ${sliverWords(c.slivers[k]!)}: no small move of the camera brings it in or out (KI-748)`);
      });
      out.after += c.rest;
      continue;
    }
    out.after += before;
    run.forEach((i, k) => {
      if (was[k]!.length) note(i, `barely in the frame at its edge: ${sliverWords(was[k]!)}: no small move of the camera brings it in or out without cutting off someone, filling the narrator's corner or the captions' band, or a jump at a cut (KI-748)`);
    });
  }
  return out;
}
