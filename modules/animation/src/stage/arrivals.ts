import { RENDER_LIMITS, type RenderStageParams, type StageMotion, type StageProp, type StagePropKey } from '@docengine/core';
import { cameraAt } from '@docengine/render';
import { PROP_OPENING_MS, SEEN_SCALE, heldBetween, inLaterShape, inSet } from './prop-cuts.ts';
import { flies, isInsertCard } from './rules.ts';

/**
 * No object blinks into the picture (KI-807).
 *
 * A prop is hidden before its first key and drawn whole from it. So a thing the choreographer brings on in the middle
 * of a shot appeared from one frame to the next, and one a shot stages from its first frame that the place's shot
 * before did not have came on with the cut: in a place the viewer was looking at a moment before, a sack, a ladder or
 * a phone was suddenly there. Story 1 rebuilt had 14 such at its cuts within one place (the continuity check's APPEAR)
 * and a calendar sheet that blinked onto a table 3.4 s into its shot.
 *
 * - An object new at a cut within one place (the check's APPEAR: continuity.ts newAtCuts) comes on a beat after the
 *   cut (ARRIVE_AFTER_MS, once the new shot is seen: what comes on sooner is there from the cut, KI-776), growing from
 *   nothing to its size over GROW_MS (past it by ARRIVE_POP first and back, on the cartoon's stage, as a thought bubble
 *   springs open), then on as staged.
 * - One that comes on in the middle of a shot, in the picture, at a size a viewer sees (blinksIn: the check's BLINK)
 *   grows in the same way where it comes on.
 * - Not where someone in the shot is drawn holding one like it (they bring it, or set it down where it comes on), what
 *   flies (it flies in, KI-802), a large object (a vehicle does not grow out of the floor), one whose next key comes
 *   before it is whole (it moves on at once), one not then seen whole for ARRIVE_SEEN_MS before its shot ends, nor
 *   where the shot would be worse in anything else the scene builder keeps (`ok`: the narrator's corner, the captions,
 *   everyone in the picture, the stillness). Each is noted; the continuity check counts what is left.
 */

/** An object new at a cut within one place comes on this long after the cut (a snap: what comes on sooner is there from the cut, KI-776). */
export const ARRIVE_AFTER_MS = PROP_OPENING_MS;
/** It grows from nothing to its size over this long. */
export const GROW_MS = 300;
/** On the cartoon's stage it grows past its size by this share first, and back. */
export const ARRIVE_POP = 0.12;
/** ...reaching that this long after it comes on. */
const PEAK_MS = 200;
/** It is seen whole for at least this long before its shot ends, or it is left as it was. */
export const ARRIVE_SEEN_MS = 500;

const nameOf = (sprite: string) => sprite.split('/').pop()!.replace(/\.png$/, '');

/** Whether a point of the set is in the picture the camera shows at a moment. */
export function inView(p: Pick<RenderStageParams, 'camera'>, ms: number, x: number, y: number): boolean {
  const cam = cameraAt(p.camera.keys, ms);
  const sx = 0.5 + cam.zoom * (x - 0.5 - cam.x);
  const sy = 0.5 + cam.zoom * (y - 0.5 - cam.y);
  return sx >= -0.02 && sx <= 1.02 && sy >= 0 && sy <= 1;
}

/**
 * Whether a prop blinks into the picture in the middle of its shot: it comes on after the first frame, drawn at a size a
 * viewer sees, where the set's picture and the camera then show it. Not one riding on a shape, nor one in a shape that
 * only comes on later (it comes with the shape), nor a piece of the set, nor one somebody is drawn holding one like
 * until then (they set it down there). `large`: the drawings that are large objects, which no one holds (KI-810).
 */
export function blinksIn(p: Pick<RenderStageParams, 'actors' | 'shapes' | 'camera'>, prop: StageProp, large?: (sprite: string) => boolean): boolean {
  const first = prop.keys[0]!;
  if (first.atMs <= 0 || prop.attachTo !== undefined || prop.piece || (first.scale ?? 1) < SEEN_SCALE) return false;
  if (!inSet(first.x, first.y) || !inView(p, first.atMs, first.x, first.y)) return false;
  return !inLaterShape(p, first.x, first.y) && !heldBetween(p, prop.sprite, 0, first.atMs, large);
}

/**
 * When a prop blinks out of the picture in the middle of its shot (KI-809), if it does: from a size a viewer sees to
 * none within two frames, before the shot's end (`sceneMs`), where the set's picture and the camera then show it, and
 * no one is then drawn holding one like it (taken up, it is in their hands). Not one riding on a shape, nor a piece of
 * the set. Null: it does not. `large`: as blinksIn.
 */
export function blinksOut(p: Pick<RenderStageParams, 'actors' | 'camera'>, prop: StageProp, sceneMs: number, large?: (sprite: string) => boolean): number | null {
  if (prop.attachTo !== undefined || prop.piece) return null;
  const frame = 1000 / RENDER_LIMITS.fps;
  for (let k = 1; k < prop.keys.length; k++) {
    const a = prop.keys[k - 1]!;
    const b = prop.keys[k]!;
    if (b.atMs >= sceneMs || (a.scale ?? 1) < SEEN_SCALE || (b.scale ?? 1) >= SEEN_SCALE || b.atMs - a.atMs > 2 * frame) continue;
    if (!inSet(a.x, a.y) || !inView(p, b.atMs, a.x, a.y) || heldBetween(p, prop.sprite, b.atMs, b.atMs + 1, large)) continue;
    return b.atMs;
  }
  return null;
}

/**
 * A prop's keys coming on at `atMs`, growing from nothing to its first key's size (past it first, with `pop`), then on
 * as before: where its first key has it, then its later keys (those only holding it there until it is whole go). Null
 * where its next key moves it before it is whole, or there is no key to spare.
 */
export function grownIn(prop: Pick<StageProp, 'keys'>, atMs: number, pop: boolean): StagePropKey[] | null {
  const [first, ...rest] = prop.keys as [StagePropKey, ...StagePropKey[]];
  const whole = atMs + GROW_MS;
  const holds = (k: StagePropKey) => k.x === first.x && k.y === first.y && (k.rotation ?? 0) === (first.rotation ?? 0) && (k.scale ?? 1) === (first.scale ?? 1);
  let from = 0;
  while (from < rest.length && rest[from]!.atMs <= whole && holds(rest[from]!)) from++;
  const after = rest.slice(from);
  if (after.length && after[0]!.atMs <= whole) return null;
  const size = first.scale ?? 1;
  const keys: StagePropKey[] = [
    { ...first, atMs, scale: 0 },
    ...(pop ? [{ ...first, atMs: atMs + PEAK_MS, scale: Math.min(4, size * (1 + ARRIVE_POP)) }] : []),
    { ...first, atMs: whole },
    ...after,
  ];
  return keys.length <= RENDER_LIMITS.stage.maxKeys ? keys : null;
}

/** What arrivals reads of a scene: the render spec's scenes in their order. */
export interface ArrivalScene {
  id: string;
  template: string;
  startMs: number;
  endMs: number;
  params: unknown;
}

export interface ArrivalOptions {
  /** By scene (its place in the scenes), the places in its props of those new at its cut within one place (continuity.ts newAtCuts). */
  appearing: ReadonlyMap<number, readonly number[]>;
  /** The stage's motion: on the cartoon's, a thing grows past its size and back. */
  motion: StageMotion;
  /** Whether a prop's drawing is a large object (a vehicle, a machine). */
  large?: ((sprite: string) => boolean) | undefined;
  /** The scene as changed, where it is as good as before in all else the scene builder keeps; null where not (build.ts asGood). */
  ok: (i: number, before: RenderStageParams, after: RenderStageParams) => RenderStageParams | null;
}

/**
 * Each object new at a cut within one place brought on a beat after it, growing in, and each one blinking into the
 * picture in the middle of a shot grown in where it comes on (see above): the scenes changed (by their place in
 * `scenes`), and a note on each scene of what came on so and what was left, and why; and `grown`, by scene, the places
 * in its props of those that grow in (the scene builder's KI-811 measures with it what staying changes).
 */
export function arrivals(scenes: readonly ArrivalScene[], o: ArrivalOptions): { moved: Map<number, RenderStageParams>; notes: Map<number, string[]>; grown: Map<number, number[]> } {
  const moved = new Map<number, RenderStageParams>();
  const notes = new Map<number, string[]>();
  const grown = new Map<number, number[]>();
  const pop = o.motion !== 'calm';
  scenes.forEach((s, i) => {
    if (s.template !== 'stage') return;
    const start = s.params as RenderStageParams;
    if (isInsertCard(start)) return;
    const sceneMs = s.endMs - s.startMs;
    const fresh = new Set(o.appearing.get(i) ?? []);
    const said: string[] = [];
    let p = start;
    start.props.forEach((prop, n) => {
      const isNew = fresh.has(n);
      if (!isNew && !blinksIn(start, prop, o.large)) return;
      const atMs = isNew ? ARRIVE_AFTER_MS : prop.keys[0]!.atMs;
      const name = nameOf(prop.sprite);
      const what = isNew ? `${name} is new at the cut (not there when the place's shot before ended)` : `${name} blinks into the picture at ${atMs} ms`;
      const left = (why: string) => said.push(`${what}: left as it was, ${why} (KI-807)`);
      if (o.large?.(prop.sprite)) return left('a large object (a vehicle does not grow out of the floor)');
      if (flies(prop)) return left('it flies (it comes on flying, KI-802)');
      if (isNew && heldBetween(start, prop.sprite, 0, atMs + GROW_MS)) return left('someone in the shot is drawn holding one like it');
      if (atMs + GROW_MS + ARRIVE_SEEN_MS > sceneMs) return left(`too near the shot's end to be seen whole for ${ARRIVE_SEEN_MS} ms`);
      const tries = [...(pop ? [true] : []), false].flatMap((up) => {
        const keys = grownIn(prop, atMs, up);
        return keys ? [keys] : [];
      });
      if (!tries.length) return left(prop.keys.length >= RENDER_LIMITS.stage.maxKeys ? 'it has no key to spare' : 'it moves on before it could grow in');
      for (const keys of tries) {
        const next = o.ok(i, p, { ...p, props: p.props.map((x, m) => (m === n ? { ...x, keys } : x)) });
        if (!next) continue;
        p = next;
        grown.set(i, [...(grown.get(i) ?? []), n]);
        said.push(isNew ? `${what}: comes on ${atMs} ms after the cut, growing in (KI-807)` : `${what}: grows in there instead (KI-807)`);
        return;
      }
      left("growing in would leave the shot worse in other ways (the narrator's corner, the captions, someone out of the picture, or too long a still)");
    });
    if (p !== start) moved.set(i, p);
    if (said.length) notes.set(i, said);
  });
  return { moved, notes, grown };
}
