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
 * always was (set-scale.ts toSetScale). A map shot with nobody on it is the narrator's to present (bareMaps, KI-891).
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

/** The words of a scene's row for a map shot he presents (KI-891), and for one he does not. */
export const BARE_MAP_NOTE = { presented: 'a map with nobody on it (MAP-2): the narrator steps in large to present it (KI-891)', not: 'a map with nobody on it (MAP-2), and the narrator does not present it (KI-891)' } as const;

/**
 * The map shots with nobody on them (KI-891), by scene id: of `maps` (buildScenes' scenes shown on a set read as a map),
 * those with no person on screen. Story 1's ninth render showed its map of the countryside (SH083, "about twenty
 * kilometres north of Stockholm") with only its pin on it, the jogger who waved there left off (MAP-2), and the narrator
 * small in his corner; the look judge scored it 3 of 10, "EMPTY: no one is acting on the map". A pin is something of the
 * story, so the shot was not left empty (empty.ts) and nobody stepped in. An explainer's map is shown by its presenter,
 * as a weather map is: such a shot is the narrator's to present (narrator.ts narrate, as a shot left empty is, KI-799),
 * and staging it again for the people rule cannot put anyone on it, so it is not (job.ts).
 */
export function bareMaps(scenes: readonly { id: string; template: string; params: unknown }[], maps: ReadonlySet<string> | undefined): Set<string> {
  if (!maps?.size) return new Set();
  return new Set(scenes.filter((s) => s.template === 'stage' && maps.has(s.id) && !((s.params as Partial<RenderStageParams>).actors ?? []).length).map((s) => s.id));
}
