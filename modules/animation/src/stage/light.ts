import type { RenderStageParams } from '@docengine/core';
import { tintOfLight, type NamedLight, type StageTint } from '../cast/prompts.ts';
import type { PlannedScene } from './plan.ts';

/**
 * A place's light kept through a visit (KI-765).
 *
 * Each shot's tint was set from its own words, so a place's light could change at a straight cut within it: story 1's
 * hangar was lit warm in SH001, night blue in SH002 and SH003 and warm again from SH004, its storyboard's "pre-dawn
 * blue wash" read as dawn and its "at night" as night; the counting centre went from plain to blue and back four times,
 * where some of its shots named no light. A visit to a place (its shots one after another) now keeps one light:
 *
 * - a shot that names none takes the visit's: the light its earlier shots named, else the first its later shots name,
 *   or, first back after a cutaway of at most LIGHT_CUTAWAY shots (as the continuity check pairs them), the place's
 *   light as it was left there;
 * - one that names another light of the same time (SAME_TIME: night and pre-dawn, a candlelit room at night, the dark
 *   before sunrise and sunrise, early morning and the morning) takes the visit's too, and the place's light as it was
 *   left there first back after such a cutaway;
 * - one that names a light of another time is a move in time within the place: it is lit as its words say, and the cut
 *   into it dips through black (its `transitionIn`), which says so. Story 1's hangar goes from the pre-dawn of the
 *   robbery to the water cannon "around one in the afternoon" at such a cut, where its hand-made cut dipped.
 *
 * A cut to another place between marks a move in time already: the first shot back that names its light has it.
 * Only scenes the planner gave a `light` take part (the cut-out cartoon without a guide); every other channel's tints
 * are as they were.
 */

/** How many shots of other places a place's light is kept across, for its first shot back that names none. */
export const LIGHT_CUTAWAY = 2;

/** A stage scene's light as its shot names it, for its place's light kept through a visit (KI-765). */
export interface SceneLight {
  /** The light its shot's words name (`day`: daylight named), null where they name none. */
  named: NamedLight | null;
  /** Whether its tint is the grade (seen at a glance, under the pops) or the plain tint. */
  graded: boolean;
}

/** Lights the same moment is named by in other words: never a move in time between them. */
const SAME_TIME: readonly (readonly [NamedLight, NamedLight])[] = [
  ['night', 'pre-dawn'],
  ['night', 'candlelight'],
  ['pre-dawn', 'dawn'],
  ['dawn', 'day'],
];

/** Whether two lights are one time of day (the same, or named in other words). */
export const sameTime = (a: NamedLight, b: NamedLight): boolean => a === b || SAME_TIME.some(([x, y]) => (a === x && b === y) || (a === y && b === x));

const placeOf = (x: PlannedScene): string | null => (x.template === 'stage' && x.light ? ((x.params as RenderStageParams).set?.background ?? null) : null);

const tinted = (p: RenderStageParams, tint: StageTint | null): RenderStageParams => {
  const { tint: _was, ...set } = p.set;
  return { ...p, set: tint ? { ...set, tint } : set };
};

const sameTint = (a: StageTint | null | undefined, b: StageTint | null): boolean => (!a && !b) || (!!a && !!b && a.colour === b.colour && a.opacity === b.opacity && !!a.keepPops === !!b.keepPops);

const say = (l: NamedLight | null): string => (l === null ? 'none' : l === 'day' ? 'daylight' : l);

/**
 * Each visit to a place lit with one light, and each move in time within one place marked with a dip (see above):
 * the scenes with their tints (and their simple stagings') set, notes on what changed, and `transitionIn: 'dip'` on
 * the scene a move in time within its place starts.
 */
export function lightsKept(scenes: readonly PlannedScene[]): { scenes: PlannedScene[]; notes: string[] } {
  const places = scenes.map(placeOf);
  const lit: (NamedLight | null)[] = scenes.map(() => null);
  const dips = new Set<number>();
  for (let i = 0; i < scenes.length; ) {
    const place = places[i];
    if (!place) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < scenes.length && places[j + 1] === place) j++;
    let k = i - 1;
    while (k >= 0 && places[k] !== place) k--;
    const left = k >= 0 && i - k - 1 <= LIGHT_CUTAWAY ? lit[k]! : null;
    let now: NamedLight | null = null;
    for (let n = i; n <= j; n++) {
      const own = scenes[n]!.light!.named;
      if (n === i) now = own === null ? (left ?? scenes.slice(i, j + 1).find((x) => x.light!.named !== null)?.light!.named ?? null) : left !== null && sameTime(own, left) ? left : own;
      else if (own !== null && now !== null && !sameTime(own, now)) {
        dips.add(n);
        now = own;
      }
      lit[n] = now;
    }
    i = j + 1;
  }
  const notes: string[] = [];
  const out = scenes.map((x, n) => {
    if (!places[n]) return x;
    const light = x.light!;
    const tint = tintOfLight(lit[n]!, light.graded);
    const own = x.params as RenderStageParams;
    const retinted = !sameTint(own.set.tint, tint);
    const dip = dips.has(n);
    if (!retinted && !dip) return x;
    const said: string[] = [];
    if (retinted) said.push(`lit as its place through the visit: ${say(lit[n]!)} (its own words name ${say(light.named)}) (KI-765)`);
    if (dip) said.push(`a move in time within one place, ${say(lit[n - 1]!)} to ${say(lit[n]!)}: the cut into it dips through black (KI-765)`);
    if (dip) notes.push(`${x.id}: a move in time within one place (${say(lit[n - 1]!)} to ${say(lit[n]!)}), marked with a dip`);
    return {
      ...x,
      params: retinted ? tinted(own, tint) : own,
      fallback: x.fallback && retinted ? { ...x.fallback, params: tinted(x.fallback.params, tint) } : x.fallback,
      notes: [...x.notes, ...said],
      ...(dip ? { transitionIn: 'dip' as const } : {}),
    };
  });
  return { scenes: out, notes };
}
