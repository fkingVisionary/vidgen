import { RENDER_LIMITS, type NarratorBox, type RenderStageParams, type StageActor, type StageProp, type StageShape } from '@docengine/core';
import { cameraAt, poseIndexAt } from '@docengine/render';
import { ARRIVE_MS } from './places.ts';
import { BUBBLE_OPEN_MS } from './plan.ts';
import { overHead } from './rules.ts';

/**
 * A thought bubble stays with its thinker (KI-806).
 *
 * The plan trails each bubble's tail to just over the head of the person nearest it (plan.ts thoughtBubbles), and the
 * choreographer composed the bubble over them. The scene builder then moves people (stood where they last stood in the
 * place, spaced, walked on and off, set clear of the narrator's corner or further in from the frame's edge) but never a
 * bubble: a randomized check (300 runs of one to three shots of a place with up to three people and a thought, half of
 * them with the narrator's corner) found its tail more than 2% of the frame off its thinker's head in 138, nearer
 * someone else's head in 49, the bubble more than 0.3 of the frame across from its thinker in 28, up before its thinker
 * had walked on in 70 and still up after they had walked off in 91, and partly out of the camera's view in 15.
 *
 * - thinkersOf: each bubble's thinker as the shot comes to the scene builder, before it moves anyone: the person whose
 *   head its tail points at (within THINKER_REACH; none: the bubble is left as it is).
 * - thoughtsFollow: once everyone has moved and the camera is final, each bubble moved as far as its thinker's head
 *   was from its tail, with its pictures (KI-805) and any pop in it; kept inside the camera's view while it shows and
 *   clear of what the shot keeps clear on screen (the narrator's corner, the captions), as near that as it can be; its
 *   tail just over its thinker's head as drawn (the highest of their poses while it shows: a seated pose is drawn
 *   lower); open only once its thinker is on (a walk on arrived), its pictures and pops once it has opened; ended as
 *   its thinker sets off, the pops in it with it (the render draws what rides on a shape only while the shape shows).
 * - thoughtFaultAt: what the continuity check reads of a bubble at a moment (THOUGHT): no one on stage under it, or
 *   its tail trailing to no one's head.
 */

/** How near a person's head a bubble's tail ends for them to be its thinker (a share of the frame). */
export const THINKER_REACH = 0.08;
/** A bubble its thinker would be on stage for less of than this keeps its times (the continuity check says so). */
export const THOUGHT_MIN_MS = 300;
/** A tail more than this across from the nearest head on stage, or this far down into it, trails to no one (THOUGHT). */
export const THOUGHT_ACROSS = 0.06;
/** A tail more than this above the nearest head on stage trails to no one (a seated thinker's is up to about 0.17). */
export const THOUGHT_ABOVE = 0.25;
/** A move or a tail moved by less than this share of the frame is not made (the plan keeps spots to three decimals). */
const SAME = 0.002;

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
const meets = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const boxOf = (sh: Pick<StageShape, 'w' | 'h'>, x: number, y: number): Box => ({ x0: x - sh.w / 2, x1: x + sh.w / 2, y0: y - sh.h / 2, y1: y + sh.h / 2 });
const inBox = (sh: Pick<StageShape, 'x' | 'y' | 'w' | 'h'>, x: number, y: number) => Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2;

/** Each bubble's thinker (bubble id → actor id): the person whose head its tail points at, nearest first, within THINKER_REACH. */
export function thinkersOf(p: Pick<RenderStageParams, 'shapes' | 'actors'>): Map<string, string> {
  const out = new Map<string, string>();
  for (const sh of p.shapes) {
    if (sh.kind !== 'bubble' || !sh.tail) continue;
    let best: { id: string; d: number } | null = null;
    for (const a of p.actors) {
      const h = overHead(a);
      const d = Math.hypot(h.x - sh.tail.x, h.y - sh.tail.y);
      if (d <= THINKER_REACH && (!best || d < best.d)) best = { id: a.id, d };
    }
    if (best) out.set(sh.id, best.id);
  }
  return out;
}

/** Just over a person's head as drawn at a time: their pose's own height (a seated pose is drawn lower). */
export const overHeadAt = (a: Pick<StageActor, 'x' | 'y' | 'height' | 'poses'>, ms: number): { x: number; y: number } => {
  const pose = a.poses[poseIndexAt(a.poses, ms)]!;
  return overHead({ x: a.x, y: a.y, height: a.height * (pose.scale ?? 1) });
};

/** Just over a person's head at its highest from `from` until `until` (the poses they take meanwhile). */
const highestOverHead = (a: Pick<StageActor, 'x' | 'y' | 'height' | 'poses'>, from: number, until: number): { x: number; y: number } => {
  const first = poseIndexAt(a.poses, from);
  let top = overHeadAt(a, from);
  for (let i = first + 1; i < a.poses.length && a.poses[i]!.atMs < until; i++) {
    const h = overHead({ x: a.x, y: a.y, height: a.height * (a.poses[i]!.scale ?? 1) });
    if (h.y < top.y) top = h;
  }
  return top;
};

/** When someone is on stage to think: from their arrival (a walk on takes ARRIVE_MS; popping in or already here, at once) until they set off. */
export const thinkingTime = (a: Pick<StageActor, 'enter' | 'exit'>): [number, number] => [a.enter.atMs + (a.enter.from === 'none' || a.enter.from === 'here' ? 0 : ARRIVE_MS), a.exit?.atMs ?? Infinity];

/**
 * What is wrong with a thought bubble at a moment, as a viewer sees it: no one on stage under it, or its tail trailing
 * to no one (more than THOUGHT_ACROSS across from the nearest head on stage, that far down into it, or more than
 * THOUGHT_ABOVE over it); null while it is not up or nothing is wrong. `by`: how far the tail is off.
 */
export function thoughtFaultAt(p: Pick<RenderStageParams, 'actors'>, sh: StageShape, ms: number): { why: string; by: number } | null {
  if (sh.kind !== 'bubble' || ms < sh.atMs || (sh.untilMs !== undefined && ms > sh.untilMs)) return null;
  const on = p.actors.filter((a) => {
    const [from, until] = thinkingTime(a);
    return ms >= from && ms < until;
  });
  if (!on.length) return { why: 'no one on stage to think it', by: 1 };
  if (!sh.tail) return null;
  const tail = sh.tail;
  const heads = on.map((a) => ({ a, h: overHeadAt(a, ms) })).sort((u, v) => Math.hypot(u.h.x - tail.x, u.h.y - tail.y) - Math.hypot(v.h.x - tail.x, v.h.y - tail.y));
  const { a, h } = heads[0]!;
  const across = Math.abs(tail.x - h.x);
  const above = h.y - tail.y;
  if (across <= THOUGHT_ACROSS && above >= -THOUGHT_ACROSS && above <= THOUGHT_ABOVE) return null;
  const by = Math.max(across > THOUGHT_ACROSS ? across : 0, above < -THOUGHT_ACROSS ? -above : 0, above > THOUGHT_ABOVE ? above : 0);
  const where = across > THOUGHT_ACROSS ? `${round3(across)} across from` : above < 0 ? `${round3(-above)} down into` : `${round3(above)} above`;
  return { why: `its tail trails to no one: ${where} the nearest head on stage ("${a.id}")`, by };
}

export interface ThoughtsOpts {
  thinkers: ReadonlyMap<string, string>;
  sceneMs: number;
  /** Boxes of the frame (on screen, after the camera) a bubble is kept clear of: the narrator's corner, the captions. */
  avoid?: readonly (NarratorBox | null | undefined)[];
}

/** See the file's comment. `changed`: anything moved or was retimed. */
export function thoughtsFollow(p: RenderStageParams, o: ThoughtsOpts): { params: RenderStageParams; notes: string[]; changed: boolean } {
  const avoid = (o.avoid ?? []).filter((b): b is NarratorBox => !!b);
  const notes: string[] = [];
  const shapes = [...p.shapes];
  let props = p.props;
  let pops = p.pops;
  const step = 1000 / RENDER_LIMITS.fps;
  for (const [id, who] of o.thinkers) {
    const n = shapes.findIndex((sh) => sh.id === id && sh.kind === 'bubble');
    const a = p.actors.find((x) => x.id === who);
    const sh = shapes[n];
    if (!sh?.tail || !a) continue;
    const said: string[] = [];
    // When it shows: while its thinker is on stage.
    const [on, off] = thinkingTime(a);
    const end = Math.min(o.sceneMs, sh.untilMs ?? o.sceneMs);
    const opens = Math.max(sh.atMs, on);
    const ends = Math.min(end, off);
    const timed = ends - opens >= THOUGHT_MIN_MS;
    const atMs = timed ? opens : sh.atMs;
    const untilMs = timed && off < end ? ends : sh.untilMs;
    if (!timed && (on > sh.atMs || off < end)) said.push(`its times kept: its thinker "${who}" is on stage for less than ${THOUGHT_MIN_MS} ms of it`);
    if (atMs !== sh.atMs) said.push(`opens at ${atMs} ms, once its thinker "${who}" is on (was ${sh.atMs} ms)`);
    if (untilMs !== sh.untilMs) said.push(`ends at ${untilMs} ms, as its thinker "${who}" sets off (was ${sh.untilMs ?? "the scene's end"})`);
    const until = Math.min(o.sceneMs, untilMs ?? o.sceneMs);
    // Its tail just over its thinker's head as drawn, at its highest while the bubble shows.
    const top = highestOverHead(a, atMs, until);
    const tail = { x: round3(top.x), y: round3(top.y) };
    // Where it goes: as far as its thinker's head is from its tail; inside the camera's view while it shows and clear
    // of what the shot keeps clear on screen, as near that as it can be.
    const head = overHead(a);
    const d = { x: head.x - sh.tail.x, y: head.y - sh.tail.y };
    const times: number[] = [];
    for (let t = atMs; t <= until; t += step) times.push(t);
    if (!times.length) times.push(atMs);
    const faults = (x: number, y: number): number => {
      const b = boxOf(sh, x, y);
      // A bubble over its own tail trails nowhere.
      let bad = inBox({ ...sh, x, y }, tail.x, tail.y) ? times.length + 1 : 0;
      for (const t of times) {
        const c = cameraAt(p.camera.keys, t);
        const half = 0.5 / c.zoom;
        const seen = 0.5 + c.x - half <= b.x0 + 1e-9 && 0.5 + c.x + half >= b.x1 - 1e-9 && 0.5 + c.y - half <= b.y0 + 1e-9 && 0.5 + c.y + half >= b.y1 - 1e-9;
        const shown: Box = { x0: 0.5 + c.zoom * (b.x0 - 0.5 - c.x), x1: 0.5 + c.zoom * (b.x1 - 0.5 - c.x), y0: 0.5 + c.zoom * (b.y0 - 0.5 - c.y), y1: 0.5 + c.zoom * (b.y1 - 0.5 - c.y) };
        if (!seen || avoid.some((z) => meets(shown, z))) bad++;
      }
      return bad;
    };
    const inside = (x: number, y: number) => ({ x: clamp(x, sh.w / 2, 1 - sh.w / 2), y: clamp(y, sh.h / 2, 1 - sh.h / 2) });
    const follows = Math.hypot(d.x, d.y) > SAME;
    // As far as its thinker moved, else less of the way, pulled inside the picture or not.
    const candidates = (follows ? [1, 0.75, 0.5, 0.25, 0] : [0]).flatMap((s) => {
      const x = sh.x + d.x * s;
      const y = sh.y + d.y * s;
      return [{ x, y, s }, { ...inside(x, y), s }];
    });
    let best = { x: sh.x, y: sh.y, s: 0, bad: Infinity };
    for (const c of candidates) {
      const bad = faults(c.x, c.y);
      if (bad < best.bad || (bad === best.bad && c.s > best.s)) best = { ...c, bad };
      if (bad === 0) break;
    }
    // Still out of view or in what is kept clear: the nearest spot round it that is not, up or to either side.
    if (best.bad > 0) {
      const from = { x: best.x, y: best.y };
      let near = { ...best, off: 0 };
      for (let i = -6; i <= 6; i++) {
        for (let j = -6; j <= 2; j++) {
          if (!i && !j) continue;
          const c = inside(from.x + i * 0.05, from.y + j * 0.05);
          const off = Math.hypot(c.x - from.x, c.y - from.y);
          const bad = faults(c.x, c.y);
          if (bad < near.bad || (bad === near.bad && off < near.off)) near = { ...near, ...c, bad, off };
        }
      }
      best = { ...best, x: near.x, y: near.y, bad: near.bad };
    }
    const at = { x: round3(best.x), y: round3(best.y) };
    const moved = { x: round3(at.x - sh.x), y: round3(at.y - sh.y) };
    const shifted = Math.hypot(moved.x, moved.y) > SAME;
    if (shifted) {
      const all = Math.abs(moved.x - d.x) <= SAME && Math.abs(moved.y - d.y) <= SAME;
      said.push(`moved ${moved.x} across, ${moved.y} down${follows ? (all ? ` with its thinker "${who}"` : ` (its thinker "${who}" moved ${round3(d.x)} across, ${round3(d.y)} down): as near them as the camera's view and what it keeps clear allow`) : ': into the camera\'s view, clear of what it keeps clear'}`);
      // Its pictures and its pops go with it.
      props = props.map((x) => (x.attachTo === id ? { ...x, keys: x.keys.map((k) => ({ ...k, x: round3(k.x + moved.x), y: round3(k.y + moved.y) })) } : x));
      pops = pops.map((x) => (inBox(sh, x.x, x.y) && x.atMs < end && (x.untilMs ?? o.sceneMs) > sh.atMs ? { ...x, x: clamp(round3(x.x + moved.x), 0, 1), y: clamp(round3(x.y + moved.y), 0, 1) } : x));
    } else if (follows) {
      said.push(`kept where it was though its thinker "${who}" moved ${round3(d.x)} across, ${round3(d.y)} down: anywhere nearer them is out of the camera's view or in what it keeps clear`);
    }
    const now = { ...sh, x: shifted ? at.x : sh.x, y: shifted ? at.y : sh.y };
    // What it holds comes once it has opened (as the plan has it, bubbleContents), and goes as it ends.
    if (atMs !== sh.atMs) {
      const shown = Math.min(o.sceneMs, atMs + BUBBLE_OPEN_MS);
      props = props.map((x) => (x.attachTo === id ? later(x, shown, o.sceneMs) : x));
      pops = pops.map((x) => (inBox(now, x.x, x.y) && x.atMs < shown && (x.untilMs ?? o.sceneMs) > sh.atMs ? { ...x, atMs: shown, ...(x.untilMs !== undefined && x.untilMs <= shown ? { untilMs: Math.min(o.sceneMs, shown + (x.untilMs - x.atMs)) } : {}) } : x));
    }
    if (untilMs !== undefined && untilMs !== sh.untilMs) pops = pops.map((x) => (inBox(now, x.x, x.y) && x.atMs < untilMs && (x.untilMs ?? o.sceneMs) > untilMs ? { ...x, untilMs } : x));
    const tailed = Math.hypot(tail.x - sh.tail.x, tail.y - sh.tail.y) > SAME;
    if (tailed) said.push(`its tail on "${who}"'s head`);
    if (!said.length) continue;
    const { untilMs: _until, ...rest } = now;
    shapes[n] = { ...rest, atMs, ...(untilMs !== undefined ? { untilMs } : {}), tail: tailed ? tail : sh.tail };
    notes.push(`thought bubble "${id}" ${said.join('; ')} (KI-806)`);
  }
  return notes.length ? { params: { ...p, shapes, props, pops }, notes, changed: true } : { params: p, notes: [], changed: false };
}

/** A picture coming no sooner than `from`: its keys moved later together, none past the scene's end. */
function later(x: StageProp, from: number, sceneMs: number): StageProp {
  const first = x.keys[0]!;
  if (first.atMs >= from) return x;
  const shift = from - first.atMs;
  const keys: StageProp['keys'] = [];
  for (const k of x.keys) {
    const atMs = Math.min(sceneMs, k.atMs + shift);
    if (!keys.length || atMs > keys[keys.length - 1]!.atMs) keys.push({ ...k, atMs });
  }
  return { ...x, keys };
}
