import type { AnimationCheck, RenderStageParams } from '@docengine/core';
import { surfacesAt } from './floors.ts';
import type { SpriteAspect } from './motion.ts';
import { personOf } from './places.ts';
import { peopleInSolids } from './spacing.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * Who is left standing in a solid thing at their feet in the scenes as rendered (KI-816).
 *
 * People are drawn over the set, never behind what is painted in it, so one stood where a solid thing comes forward to
 * their feet (crates stacked on the floor, shelving, stairs, a desk, a dock) is drawn inside it (KI-709). The scene
 * builder keeps people clear of them where there is room (spacing.ts), and a solid thing gives way where there is
 * none, or where someone already standing here at the cut stands in it (moving them would be a jump at the cut,
 * KI-815): the scene's row says so, but nothing counted what was left. Story 1 rebuilt with KI-815 still stood 4
 * people in 3 shots in a table, a desk and the crates, and only a sim run by hand found them.
 *
 * So the scenes as rendered are measured as the spacing measures them (more than BODY_IN_FRONT of a person's width,
 * their widest drawing in the shot, over a solid thing at their feet, on the floor the shot stands its people on; a
 * piece cut from the set, drawn over whoever stands behind it, is not counted, KI-787): each person left in one is on
 * their scene's row and in the render's 'solids' check, which is information only (INFORMATION_CHECKS), as the
 * continuity check is. Nothing is moved here: what can be kept clear already was.
 */

/** Someone standing in a solid thing at their feet in a scene as rendered. */
export interface InSolid {
  /** The scene (its id). */
  scene: string;
  /** The person (the character they play, else the actor's id). */
  who: string;
  /** The solid thing, as the set's reading names it. */
  solid: string;
  /** How much of their width is over it. */
  share: number;
  detail: string;
}

/** How many are named in the check's detail. */
const NAMED = 5;

/**
 * Who stands in a solid thing at their feet in each stage scene (see above). Null where no stage scene's set was read
 * for its solid things with a floor its people stand on (another channel's look reads none): there is nothing to count.
 */
export function inSolids(scenes: readonly { id: string; template: string; params: unknown }[], surfaces: ReadonlyMap<string, SetSurfaces | null>, aspect: SpriteAspect): InSolid[] | null {
  let read = false;
  const out: InSolid[] = [];
  for (const s of scenes) {
    if (s.template !== 'stage') continue;
    const p = s.params as RenderStageParams;
    // Read for its solid things, on a floor the set says its people stand on (with no feet line, nothing is at anyone's feet).
    const view = surfacesAt(surfaces, p.set);
    if (!view?.stand || !view.solids) continue;
    read = true;
    for (const hit of peopleInSolids(p, view, aspect)) {
      const a = p.actors.find((x) => x.id === hit.id)!;
      const who = personOf(a) ?? a.id;
      out.push({ scene: s.id, who, solid: hit.solid.label, share: Math.round(hit.share * 100) / 100, detail: `${s.id}: ${who} stands in ${hit.solid.label} (${Math.round(hit.share * 100)}% of their width over it)` });
    }
  }
  return read ? out : null;
}

/** The 'solids' check: information (INFORMATION_CHECKS), never counted in checksPassed. */
export function solidsCheck(found: readonly InSolid[]): AnimationCheck {
  if (!found.length) return { name: 'solids', ok: true, detail: 'no one stands in a solid thing at their feet (crates, shelving, stairs, a desk, a dock) in any shot' };
  const shots = new Set(found.map((f) => f.scene)).size;
  const named = found.slice(0, NAMED).map((f) => f.detail).join('; ');
  return { name: 'solids', ok: false, detail: `${found.length} person(s) left standing in a solid thing at their feet, in ${shots} shot(s): ${named}${found.length > NAMED ? '; …' : ''}` };
}
