import { RenderStageParams } from '@docengine/core';
import type { SpecScene } from './spec.ts';
import type { PlannedScene } from './plan.ts';
import { needOfPath } from './types.ts';

/**
 * Nobody left to stage (KI-616, 2026-12-07). Story 1's second render re-staged 83 shots after the look review and 11
 * passed; 38 of them were empty because every person they ask for had failed the asset QA in that render, and none of
 * those came back with its person. A re-staging asks for the cast plan's people again, and a picture that failed the
 * asset QA after its regenerations is not painted again in the same render (only a later render, with a changed prompt,
 * paints it again: KI-611), so the shot stays empty and the call, the second render and the second look are paid for
 * nothing.
 *
 * A stage scene is lost to its cast when its staging asked for at least one person, it was built with none, and every
 * person it asked for is one the render could not have (failed the asset QA, over the ceiling, the provider failed:
 * whatever kept it out of the library, it is in the render's missing cast). Returns the people's keys (character keys,
 * a pose by its character), or null when staging it again can help (it has someone, it never asked for anyone, or a
 * person it asked for is not missing).
 */
export function lostToCast(planned: PlannedScene | undefined, final: SpecScene | undefined, missing: readonly { kind: string; key: string }[]): string[] | null {
  if (!planned || !final || planned.template !== 'stage' || final.template !== 'stage') return null;
  const built = RenderStageParams.safeParse(final.params);
  if (!built.success || built.data.actors.length) return null;
  const own = RenderStageParams.safeParse(planned.params);
  if (!own.success || !own.data.actors.length) return null;
  const gone = new Set(missing.map((m) => `${m.kind}:${m.key}`));
  const people: string[] = [];
  for (const actor of own.data.actors) {
    const need = needOfPath(actor.poses[0]!.sprite);
    if (!need || (need.kind !== 'character' && need.kind !== 'pose')) return null;
    const character = need.key.split('/')[0]!;
    if (!gone.has(`${need.kind}:${need.key}`) && !gone.has(`character:${character}`)) return null;
    if (!people.includes(character)) people.push(character);
  }
  return people;
}

/** Splits shots to re-stage into those staging can help and those lost to their cast, by scene id. */
export function withoutLostToCast<T extends { id?: string; shotKey?: string | null }>(
  failing: readonly T[],
  built: { planned: readonly PlannedScene[]; final: readonly SpecScene[] },
  missing: readonly { kind: string; key: string }[],
): { restage: T[]; lost: { item: T; people: string[] }[] } {
  const restage: T[] = [];
  const lost: { item: T; people: string[] }[] = [];
  for (const item of failing) {
    const find = <S extends { id: string; shotKey: string | null }>(xs: readonly S[]) => xs.find((x) => (item.id !== undefined ? x.id === item.id : x.shotKey === item.shotKey));
    const people = lostToCast(find(built.planned), find(built.final), missing);
    if (people) lost.push({ item, people });
    else restage.push(item);
  }
  return { restage, lost };
}

/** The note for shots not re-staged because their people could not be had. */
export function lostToCastNote(lost: readonly { item: { id?: string; shotKey?: string | null }; people: string[] }[]): string {
  const shots = lost.map((l) => l.item.shotKey ?? l.item.id).join(', ');
  const people = [...new Set(lost.flatMap((l) => l.people))].join(', ');
  return `${lost.length} shot(s) not re-staged (${shots}): every person they need could not be drawn in this render (${people}), so staging them again cannot bring anyone back; the next render paints those people again`;
}
