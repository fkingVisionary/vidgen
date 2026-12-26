import type { RenderStageParams, StageProp } from '@docengine/core';
import { propMirroredAt } from '@docengine/render';
import type { DrawnFill, FillOf } from './closeups.ts';
import type { SpriteAspect } from './motion.ts';
import { FRAME_ASPECT, flies, pictured } from './rules.ts';
import { SMALL_HEAD, endsIn, realSizeOf, thingHead } from './scale.ts';
import { untagged } from './story-keys.ts';
import type { Surface } from './surfaces.ts';
import { spritePath, type CastPlan } from './types.ts';

/**
 * The flat tops of the props standing in a scene (KI-983).
 *
 * The builder knew the tables painted in a place's picture and no other. The art director is told that a table, a safe
 * or a display case a shot does something with is a prop, so in a room with no painted table the letter staged on it
 * lay on the floor before its legs, and the ring of a jeweller's case under the case.
 *
 * - Furniture and boxes with a flat top, by what their names call them (isFlatTopped), are a surface for the small
 *   things staged over them, as long as they stand still in the scene (standsFrom).
 * - Where the top is comes from the drawing: as wide as it is drawn, and as high as its own upper edge. A bed's edge is
 *   its headboard's at one end and its mattress's along the rest, so where the picture has been read for what it draws
 *   (closeups.ts's DrawnFill) the top is each stretch of the edge that is level (levelsOf), else the whole picture's.
 */

/** Which props have a flat top, and what is known of their drawings: carried with a set's surfaces (SetSurfaces.tops). */
export interface FlatTops {
  /** The drawings (their sprites) of the props with a flat top. */
  sprites: ReadonlySet<string>;
  /** The drawings' shapes (absent: about as wide as tall, as an object's drawing is taken to be). */
  aspect?: SpriteAspect | undefined;
  /** What each picture draws, once its file has been read. */
  fill?: FillOf | undefined;
  /** The poses drawn together with a table, a desk or a counter (their sprites), and which of them it is. */
  posed?: ReadonlyMap<string, string> | undefined;
}

/** A stretch of a prop's top a small thing can lie on. */
export interface PropTop extends Surface {
  /** The prop whose top it is (its id). */
  of: string;
  /** From when that prop stands there (ms). */
  since: number;
}

/** The large things (scale.ts) whose top is flat: a table's kind has the desks and the workbenches in it. */
const FLAT_KINDS: ReadonlySet<string> = new Set(
  ['table', 'counter', 'safe', 'display case', 'filing cabinet', 'bed', 'crate', 'barrel'],
);
/** A chest has no size of its own there: a treasure chest, a tool chest, a chest of drawers. */
const CHEST = endsIn('chest');

/** Whether a prop is furniture or a box with a flat top, by what it is ("a table lamp" and "a flower bed" are not). */
export function isFlatTopped(name: string, description: string): boolean {
  const kind = realSizeOf(name, description)?.kind;
  if (kind !== undefined) return FLAT_KINDS.has(kind);
  const head = thingHead(name).join(' ');
  return CHEST.test(head) && !SMALL_HEAD.test(head);
}

/** The drawings of a plan's props that have a flat top. */
export const flatTopsOf = (plan: Pick<CastPlan, 'props'> | null | undefined): Set<string> =>
  new Set((plan?.props ?? []).filter((p) => isFlatTopped(p.name, p.description)).map((p) => spritePath.prop(p.key)));

/** A stretch of a drawing's upper edge, as shares of its picture: from the left, and how far down from its top. */
export interface Level {
  x0: number;
  x1: number;
  y: number;
}

/** From this much ink on, a cell of the picture is part of the drawing. */
const INKED = 0.5;
/** How many rows of cells a level stretch may rise and fall (a hand-drawn line is not quite straight). */
const LEVEL_ROWS = 1;
/** The least share of a drawing's width a stretch must take to be a top: a bedpost or a table leg is none. */
const LEVEL_WIDTH = 0.25;
/** The lowest a top may be in its picture: what is drawn below it is the thing's foot. */
const LEVEL_LOWEST = 0.75;

const levels = new WeakMap<DrawnFill, Level[]>();

/**
 * The level stretches of a drawing's upper edge, left to right. One that slants all along (a bed drawn at an angle) has
 * none: its edge at half its slant then stands for the whole of it.
 */
export function levelsOf(fill: DrawnFill): Level[] {
  const known = levels.get(fill);
  if (known) return known;
  const { cols, rows, cells } = fill;
  const edge = Array.from({ length: cols }, (_, c) => {
    for (let r = 0; r < rows; r++) if (cells[r * cols + c]! >= INKED) return r;
    return rows;
  });
  const middle = (of: readonly number[]) => [...of].sort((a, b) => a - b)[Math.floor(of.length / 2)]!;
  const out: Level[] = [];
  for (let from = 0, to = 0; from < cols; from = to) {
    let [low, high] = [edge[from]!, edge[from]!];
    for (to = from + 1; to < cols; to++) {
      const [l, h] = [Math.min(low, edge[to]!), Math.max(high, edge[to]!)];
      if (h - l > LEVEL_ROWS) break;
      [low, high] = [l, h];
    }
    const y = middle(edge.slice(from, to)) / rows;
    if ((to - from) / cols >= LEVEL_WIDTH && y <= LEVEL_LOWEST) out.push({ x0: from / cols, x1: to / cols, y });
  }
  if (!out.length) {
    const half = edge.slice(Math.floor(cols / 4), Math.ceil((cols * 3) / 4)).filter((r) => r < rows);
    out.push({ x0: 0, x1: 1, y: half.length ? Math.min(LEVEL_LOWEST, middle(half) / rows) : 0 });
  }
  levels.set(fill, out);
  return out;
}

/** Drawn smaller than this, a thing is as good as gone (it was taken up, or is far off). */
const SEEN = 0.2;

/** From when a prop stands where it comes to rest inside the frame (ms), or null: it leaves, flies or is carried. */
export function standsFrom(p: Pick<RenderStageParams, 'shapes'>, prop: StageProp): number | null {
  if (prop.attachTo !== undefined || prop.piece || flies(prop) || pictured(p, prop)) return null;
  const last = prop.keys.at(-1)!;
  if (last.x <= 0 || last.x >= 1 || (last.scale ?? 1) < SEEN || Math.abs(last.rotation ?? 0) > 1) return null;
  let i = prop.keys.length - 1;
  const same = (k: StageProp['keys'][number]) =>
    Math.abs(k.x - last.x) < 1e-6 && Math.abs(k.y - last.y) < 1e-6 && (k.scale ?? 1) === (last.scale ?? 1);
  while (i > 0 && same(prop.keys[i - 1]!)) i--;
  return prop.keys[i]!.atMs;
}

/** A prop's box where it comes to rest, as shares of the frame. */
export function restingBox(prop: StageProp, aspect?: SpriteAspect): { x0: number; x1: number; y0: number; y1: number } {
  const last = prop.keys.at(-1)!;
  const h = prop.height * (last.scale ?? 1);
  const hw = (h * (aspect?.(prop.sprite) ?? 0.8)) / FRAME_ASPECT / 2;
  return { x0: last.x - hw, x1: last.x + hw, y0: last.y - h / 2, y1: last.y + h / 2 };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
/** What a prop is called: "cast/props/kitchen-table-sab12cd.png", under its story's tag, is the kitchen table. */
const calledBy = (sprite: string) =>
  untagged((sprite.split('/').at(-1) ?? sprite).replace(/\.[a-z0-9]+$/i, '')).replace(/[-_]+/g, ' ');

/** The tops of the props standing in a scene, each for the small things staged over it. */
export function topsOf(p: Pick<RenderStageParams, 'props' | 'shapes'>, tops: FlatTops | undefined): PropTop[] {
  if (!tops?.sprites.size) return [];
  return p.props.flatMap((prop) => {
    const since = tops.sprites.has(prop.sprite) ? standsFrom(p, prop) : null;
    if (since === null) return [];
    const box = restingBox(prop, tops.aspect);
    const at = (share: number) => round3(box.x0 + share * (box.x1 - box.x0));
    const fill = tops.fill?.(prop.sprite);
    // Turned round, its left is on the right.
    const flip = propMirroredAt(prop, since);
    return (fill ? levelsOf(fill) : [{ x0: 0, x1: 1, y: 0 }]).map((l) => ({
      label: calledBy(prop.sprite),
      y: round3(box.y0 + l.y * (box.y1 - box.y0)),
      x0: at(flip ? 1 - l.x1 : l.x0),
      x1: at(flip ? 1 - l.x0 : l.x1),
      of: prop.id,
      since,
    }));
  });
}
