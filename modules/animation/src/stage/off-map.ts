import type { RenderStageParams, StageActor, StageProp } from '@docengine/core';
import { HANDLER_REACH } from './danger.ts';
import { flies } from './rules.ts';

/**
 * Nobody on a map (MAP-2, KI-864). A map set is the land seen from high above (KI-840): a person standing on it at any
 * size a viewer can make out reads as a giant over the town. MAP-1 drew the staging's people on it as small figures
 * (MAP_STAND, a fifth of the frame tall), and still two independent reviews of story 1 read the woman waving on SH083's
 * map as "as big as a whole district" (she was about 0.2 of the frame tall over houses about 0.02). An illustrated
 * explainer marks a place on a map with a pin, a ring or a route, never with a person standing on it, so the scene
 * builder leaves people off a map: each of them, any thought bubble trailing to them (with what it holds), and anything
 * they carry across it (a thing that moves at someone's side, not one that flies over it). What marks the place (the
 * pin, a ring, a route, an aircraft flying over) stays where the staging put it on the map, as a map with nobody on it
 * always was (set-scale.ts toSetScale). A map shot left with nothing of the story on it is one the narrator presents
 * (empty.ts, KI-799), as any empty shot.
 *
 * Only a map: a set read as one (its stand `map`, withMaps); a map room, read with a floor its people stand on, keeps
 * them.
 */

/** The words a scene's row carries for someone left off a map. */
export const OFF_MAP_NOTE = 'left off the map (MAP-2): a person stood on a map reads as a giant over the land';

const onStageAt = (a: StageActor, t: number, sceneMs: number): boolean => a.enter.atMs <= t && (a.exit?.atMs ?? sceneMs) > t;
const moves = (p: StageProp): boolean => p.keys.some((k, i) => i > 0 && (Math.abs(k.x - p.keys[i - 1]!.x) > 0.01 || Math.abs(k.y - p.keys[i - 1]!.y) > 0.01));

/**
 * A map scene with nobody on it (MAP-2, above): its people, the thought bubbles trailing to them and what those hold,
 * and what they carry, left out. The same object where it has nobody on it.
 */
export function offTheMap(p: RenderStageParams, sceneMs: number): { params: RenderStageParams; out: string[]; notes: string[] } {
  if (!p.actors.length) return { params: p, out: [], notes: [] };
  // Every thought bubble with a tail trails to someone on the map: it goes with them, and what it holds with it.
  const bubbles = new Set(p.shapes.filter((s) => s.kind === 'bubble' && s.tail).map((s) => s.id));
  // What someone carries: a thing on the ground that moves with a person at its side at one of its keys.
  const carried = new Set(
    p.props
      .filter((x) => x.attachTo === undefined && !flies(x) && moves(x))
      .filter((x) => x.keys.some((k) => p.actors.some((a) => onStageAt(a, k.atMs, sceneMs) && Math.abs(a.x - k.x) <= HANDLER_REACH)))
      .map((x) => x.id),
  );
  const shapes = p.shapes.filter((s) => !bubbles.has(s.id));
  const props = p.props.filter((x) => !carried.has(x.id) && (x.attachTo === undefined || !bubbles.has(x.attachTo)));
  const out = p.actors.map((a) => a.id);
  const notes = [`${out.length} ${out.length === 1 ? 'person' : 'people'} (${out.join(', ')}) ${OFF_MAP_NOTE}`];
  if (bubbles.size) notes.push(`${bubbles.size} thought bubble(s) of theirs left off with them`);
  if (carried.size) notes.push(`what they carried (${[...carried].join(', ')}) left off with them`);
  return { params: { ...p, actors: [], shapes, props }, out, notes };
}
