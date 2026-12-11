import type { Floor, SetSurfaces, Solid, Stand, Surface } from './surfaces.ts';

/**
 * A set's floors (KI-781).
 *
 * Story 1's depot is drawn cut open: cash cages on its upper floor, the counting room in the middle, the vault in its
 * basement. At least ten of its twenty shots there happen on a floor other than the counting room's, and with one
 * floor line per set every one of them was staged in the counting room: a robber cutting a cage's padlock with no cage
 * in the picture, the staff's long wait by the vault staged among the counting tables.
 *
 * - The set's reading names its other floors (surfaces.ts), each a stand of its own: its feet line, its stretch of
 *   floor, how tall a standing adult is drawn there, and what it is ("the basement with the vault door").
 * - The staging names the floor a scene's people stand on as the set's description names it ("the vault"); code finds
 *   the floor that name means (floorNamed), and the scene's set keeps that floor's own label. A name that means none of
 *   them is the main floor, as every scene was before.
 * - A scene on a floor is staged on it as on a set of its own (onFloor): its people stand on its feet line at its scale
 *   (set-scale.ts), on its stretch of floor, and its props rest on its floor and on the tables standing on it.
 * - A floor is a place of its own (place.ts): two floors of one picture are as two rooms.
 */

/** How far under a floor's feet line a surface may be read (its own rounding) and still stand on that floor (KI-694). */
export const UNDER_FLOOR = 0.02;

/** How far above or below the main floor's feet line a floor is drawn to be the one a name says is above or below it. */
const OTHER_LEVEL = 0.03;

/** Words that say nothing of which floor is meant. */
const NOT_SAID = new Set(['the', 'an', 'of', 'with', 'and', 'in', 'on', 'at', 'by', 'to', 'its', 'their', 'his', 'her', 'from', 'for', 'into', 'onto', 'where', 'this', 'that', 'floor', 'level', 'room', 'area', 'part', 'side', 'storey', 'story', 'place', 'space']);
/** Words that say the same floor (a name's words after singular forms). */
const SAME_AS: Readonly<Record<string, string>> = { upstair: 'upper', above: 'upper', top: 'upper', downstair: 'lower', below: 'lower', basement: 'lower', cellar: 'lower', underground: 'lower', bottom: 'lower', center: 'centre' };

/** A word's singular form, near enough to match a name's words ("cages" to "cage", "benches" to "bench", "stairs" to "stair"). */
function singular(w: string): string {
  if (w.length <= 3 || w.endsWith('ss')) return w;
  if (/(ch|sh|x)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/** The words of a floor's name that say which floor it is. */
export function floorWords(name: string): Set<string> {
  const words = name
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !NOT_SAID.has(w))
    .map(singular)
    .map((w) => SAME_AS[w] ?? w)
    .filter((w) => !NOT_SAID.has(w));
  return new Set(words);
}

/** The floors of a set its people can stand on: its main stand first, then the others its reading named. */
const floorsOf = (s: SetSurfaces): Stand[] => (s.stand ? [s.stand, ...(s.floors ?? [])] : []);

/**
 * The floor of a set a scene's staging names (KI-781): the one whose label is the name; else, where the name says above
 * or below (upstairs, the basement, underground: not both), the floors drawn above or below the main one, where there
 * are any; among those (or all of them), the one whose label shares the most of the name's words (a word few of the
 * floors share counting for more), the first of them on a tie (the main floor before the others, then as the reading
 * listed them). `'main'` where that is the main floor; null where the name means none of them (or there is no name, or
 * no other floor).
 *
 * Where a floor is drawn says more than what its label happens to name: "the corridors with steel doors above" is the
 * upper floor, though the basement's label is the one with a door in it.
 */
export function floorNamed(s: SetSurfaces | null | undefined, name: string | null | undefined): Floor | 'main' | null {
  const all = s ? floorsOf(s) : [];
  if (!s?.floors?.length || all.length < 2 || !name?.trim()) return null;
  const wanted = name.trim().toLowerCase();
  const exact = all.findIndex((f) => f.label?.toLowerCase() === wanted);
  if (exact >= 0) return exact === 0 ? 'main' : s.floors[exact - 1]!;
  const asked = floorWords(name);
  const words = all.map((f) => floorWords(f.label ?? ''));
  const shared = (w: string) => words.filter((x) => x.has(w)).length;
  const score = words.map((x) => [...asked].filter((w) => x.has(w)).reduce((n, w) => n + 1 / shared(w), 0));
  const main = all[0]!.y;
  const said = asked.has('upper') === asked.has('lower') ? null : asked.has('upper') ? 'above' : 'below';
  const there = said ? all.flatMap((f, i) => (i > 0 && (said === 'above' ? f.y < main - OTHER_LEVEL : f.y > main + OTHER_LEVEL) ? [i] : [])) : [];
  const among = there.length ? there : all.map((_, i) => i);
  const best = among.reduce((b, i) => (score[i]! > score[b]! + 1e-9 ? i : b), among[0]!);
  if (!there.length && score[best]! <= 0) return null;
  return best === 0 ? 'main' : s.floors[best - 1]!;
}

/**
 * Which floor of a set a surface stands on: the nearest at or under its top across the same stretch, else the nearest
 * under it anywhere (-1: the main stand, i: the set's floors[i]); null under every floor, or where the set has no stand.
 */
export function floorUnder(x: Surface, s: SetSurfaces): number | null {
  const all = floorsOf(s);
  const under = all.map((f, i) => ({ f, i: i - 1 })).filter(({ f }) => f.y >= x.y - UNDER_FLOOR);
  if (!under.length) return null;
  const across = under.filter(({ f }) => Math.min(f.x1, x.x1) - Math.max(f.x0, x.x0) > 0);
  return (across.length ? across : under).reduce((a, b) => (b.f.y < a.f.y ? b : a)).i;
}

/**
 * Which floor of a set a solid thing stands on (KI-709): of the floors across its stretch (else of them all), the one
 * whose feet line its front is nearest (-1: the main stand, i: the set's floors[i]), the main one on a tie; null where
 * the set has no stand. Its front may be a little behind that feet line or in front of it: the basement's shelving comes
 * down to the basement's feet line, the court's dock forward of the courtroom's.
 */
export function floorOfSolid(x: Solid, s: SetSurfaces): number | null {
  const all = floorsOf(s);
  if (!all.length) return null;
  const each = all.map((f, i) => ({ f, i: i - 1 }));
  const across = each.filter(({ f }) => Math.min(f.x1, x.x1) - Math.max(f.x0, x.x0) > 0);
  return (across.length ? across : each).reduce((a, b) => (Math.abs(b.f.y - x.y) < Math.abs(a.f.y - x.y) - 1e-9 ? b : a)).i;
}

/**
 * A set's reading as seen from one of its floors (KI-781): that floor's feet line and stand, and only the surfaces,
 * solid things (KI-709) and pieces (KI-787) standing on it; the main floor where `floor` names none of its floors (or is
 * absent). A set with one floor is as read. The view names no floors of its own: a view of a view is the same view.
 */
export function onFloor(s: SetSurfaces | null, floor: string | null | undefined): SetSurfaces | null {
  if (!s?.stand || !s.floors?.length) return s;
  const i = floor ? s.floors.findIndex((f) => f.label === floor) : -1;
  const f: Stand = i >= 0 ? s.floors[i]! : s.stand;
  const { floors: _floors, ...rest } = s;
  const solids = s.solids ? { solids: s.solids.filter((x) => floorOfSolid(x, s) === i) } : {};
  const label = i >= 0 ? s.floors[i]!.label : null;
  const pieces = s.pieces ? { pieces: s.pieces.filter((k) => k.floor === label) } : {};
  return { ...rest, floorY: f.y, stand: f, surfaces: s.surfaces.filter((x) => floorUnder(x, s) === i), ...solids, ...pieces };
}

/** The reading of the floor a scene's set stands its people on, from the readings by set picture (KI-781). */
export const surfacesAt = (surfaces: ReadonlyMap<string, SetSurfaces | null> | undefined, set: { background?: string | undefined; floor?: string | undefined }): SetSurfaces | null =>
  onFloor(surfaces?.get(set.background ?? '') ?? null, set.floor);
