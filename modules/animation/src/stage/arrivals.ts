import { RENDER_LIMITS, type RenderStageParams, type StageMotion, type StageProp, type StagePropKey } from '@docengine/core';
import { cameraAt } from '@docengine/render';
import { PROP_OPENING_MS, SEEN_SCALE, heldBetween, holdersOf, inLaterShape, inSet, ownAtCut, type Holder } from './prop-cuts.ts';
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
 * - One new at a cut that someone in the shot has one like from the moment they are first seen in it (here at the cut,
 *   drawn holding one as the place's shot before left them, or coming on with one) and then lets go of comes on whole
 *   as they do, set down where it was staged (KI-813); one each, nearest first. Where someone in the shot before it
 *   would be whole keeps theirs, it is left as it was. Someone who only takes one up after the cut brought nothing: it
 *   grows in as above, as does one that cannot come on as they set it down (it moves before then, or the shot would be
 *   worse; KI-813: before, anyone drawn holding one in its first 700 ms had it left, so story 1's long bag, ladder and
 *   third phone were there from the cut).
 * - One that blinks in mid-shot is not grown where someone in the shot is drawn holding one like it until then (they set
 *   it down there). Nor anything that flies (it flies in, KI-802), a large object (a vehicle does not grow out of the
 *   floor), one whose next key comes before it is whole (it moves on at once), one not then seen whole for
 *   ARRIVE_SEEN_MS before its shot ends, nor where the shot would be worse in anything else the scene builder keeps
 *   (`ok`: the narrator's corner, the captions, everyone in the picture, the stillness). Each is noted; the continuity
 *   check counts what is left.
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
 * A prop's keys after `ms`, those only holding it where its first key has it until then dropped; null where a key by
 * then moves it (it is under way before it is whole).
 */
function keysAfter(prop: Pick<StageProp, 'keys'>, ms: number): StagePropKey[] | null {
  const [first, ...rest] = prop.keys as [StagePropKey, ...StagePropKey[]];
  const holds = (k: StagePropKey) => k.x === first.x && k.y === first.y && (k.rotation ?? 0) === (first.rotation ?? 0) && (k.scale ?? 1) === (first.scale ?? 1);
  let from = 0;
  while (from < rest.length && rest[from]!.atMs <= ms && holds(rest[from]!)) from++;
  const after = rest.slice(from);
  return after.length && after[0]!.atMs <= ms ? null : after;
}

/**
 * A prop's keys coming on whole at `atMs` where its first key has it, as someone sets it down there (KI-813), then on as
 * before (those only holding it there until then go). Null where a key by then moves it.
 */
export function setDownKeys(prop: Pick<StageProp, 'keys'>, atMs: number): StagePropKey[] | null {
  const after = keysAfter(prop, atMs);
  return after ? [{ ...prop.keys[0]!, atMs }, ...after] : null;
}

/**
 * A prop's keys coming on at `atMs`, growing from nothing to its first key's size (past it first, with `pop`), then on
 * as before: where its first key has it, then its later keys (those only holding it there until it is whole go). Null
 * where its next key moves it before it is whole, or there is no key to spare.
 */
export function grownIn(prop: Pick<StageProp, 'keys'>, atMs: number, pop: boolean): StagePropKey[] | null {
  const first = prop.keys[0]!;
  const whole = atMs + GROW_MS;
  const after = keysAfter(prop, whole);
  if (!after) return null;
  const size = first.scale ?? 1;
  const keys: StagePropKey[] = [
    { ...first, atMs, scale: 0 },
    ...(pop ? [{ ...first, atMs: atMs + PEAK_MS, scale: Math.min(4, size * (1 + ARRIVE_POP)) }] : []),
    { ...first, atMs: whole },
    ...after,
  ];
  return keys.length <= RENDER_LIMITS.stage.maxKeys ? keys : null;
}

/**
 * Whose each object new at a cut is (KI-813), by its place in the shot's props: the moment the one who has it sets it
 * down (someone who has one like it from the moment they are first seen in the shot, prop-cuts.ts holdersOf, and lets
 * go of it before the shot ends), or null where someone in the shot before it would be whole keeps one like it
 * (theirs). One each, those who set one down first, then those who keep theirs, nearest first; one no one has is the
 * place's (it is not in the map). Not someone here at the cut who had one like it in their hands as the place's last
 * shot (`last`) ended and keeps it (KI-815): theirs is the one in their hands, and the one new at the cut is not.
 */
export function whoseAtCut(p: RenderStageParams, fresh: readonly number[], sceneMs: number, large?: (sprite: string) => boolean, last?: { params: RenderStageParams; sceneMs: number } | null): Map<number, number | null> {
  const out = new Map<number, number | null>();
  for (const sprite of new Set(fresh.map((n) => p.props[n]!.sprite))) {
    const copies = fresh.filter((n) => p.props[n]!.sprite === sprite);
    const holders = holdersOf(p, sprite, sceneMs, large);
    const own = last ? ownAtCut(p, last, sprite) : new Set<string>();
    const keepers = own.size ? holdersOf({ actors: p.actors.filter((a) => !own.has(a.id)) }, sprite, sceneMs, large) : holders;
    const pair = (who: Holder[]) => {
      const near = who.flatMap((h, w) => copies.filter((n) => !out.has(n)).map((n) => ({ w, n, d: Math.abs(p.props[n]!.keys[0]!.x - h.x) }))).sort((u, v) => u.d - v.d);
      const used = new Set<number>();
      for (const { w, n } of near) {
        if (used.has(w) || out.has(n)) continue;
        used.add(w);
        out.set(n, who[w]!.down);
      }
    };
    pair(holders.filter((h) => h.down !== null));
    pair(keepers.filter((h) => h.down === null && h.on < ARRIVE_AFTER_MS + GROW_MS));
  }
  return out;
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
  /** By scene, the place in the scenes of the shot of its place its cut is compared with (continuity.ts lastShotsOf): who had what in their hands as it ended. */
  before?: ReadonlyMap<number, number> | undefined;
  /** The stage's motion: on the cartoon's, a thing grows past its size and back. */
  motion: StageMotion;
  /** Whether a prop's drawing is a large object (a vehicle, a machine). */
  large?: ((sprite: string) => boolean) | undefined;
  /** The scene as changed, where it is as good as before in all else the scene builder keeps; null where not (build.ts asGood). */
  ok: (i: number, before: RenderStageParams, after: RenderStageParams) => RenderStageParams | null;
}

/**
 * Each object new at a cut within one place brought on a beat after it, growing in, or as someone sets one like it
 * down, and each one blinking into the picture in the middle of a shot grown in where it comes on (see above): the
 * scenes changed (by their place in `scenes`), and a note on each scene of what came on so and what was left, and why;
 * and `grown`, by scene, the places in its props of those brought on so, growing in or set down (the scene builder's
 * KI-811 measures with it what staying changes).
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
    const k = fresh.size ? o.before?.get(i) : undefined;
    const prev = k === undefined ? undefined : scenes[k];
    const last = prev && prev.template === 'stage' ? { params: prev.params as RenderStageParams, sceneMs: prev.endMs - prev.startMs } : null;
    const whose = whoseAtCut(start, [...fresh], sceneMs, o.large, last);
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
      if (isNew && whose.has(n)) {
        // Theirs (KI-813): it comes on as they set it down; where they keep it, it is left as it was. Where it cannot
        // come on so, it is one no one has (below): growing in, it is not there from the cut.
        const down = whose.get(n)!;
        if (down === null) return left('someone in the shot before it would be whole has one like it from the moment they are first seen, and keeps it (theirs, KI-813)');
        const keys = setDownKeys(prop, down);
        const next = keys && o.ok(i, p, { ...p, props: p.props.map((x, m) => (m === n ? { ...x, keys } : x)) });
        if (next) {
          p = next;
          grown.set(i, [...(grown.get(i) ?? []), n]);
          said.push(`${what}: comes on ${down} ms after the cut, as someone who has one like it from the moment they are first seen in the shot sets it down (KI-813)`);
          return;
        }
        said.push(`${what}: not brought on as someone in the shot sets one like it down ${down} ms after the cut (${keys ? "the shot would be worse in other ways: the narrator's corner, the captions, someone out of the picture, or too long a still" : 'it moves before then'}), so it is one no one has (KI-813)`);
      }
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
