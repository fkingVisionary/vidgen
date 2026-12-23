import { kindMentions, type KindMention } from './place-words.ts';
import { largeKindOf } from './scale.ts';
import type { CastPlan, ShotInput, SubjectInput } from './types.ts';

/**
 * KIND-1 (KI-838): one particular thing's drawing never stands in for another thing of its kind.
 *
 * Story 1 has two helicopters of its own: the police's two EC135s (the storyboard's "The two police EC135 helicopters")
 * and the robbers' stolen Bell 206 JetRanger. The art director drew neither; the library had "The abandoned Bell 206
 * JetRanger" from an earlier render, the robbers' helicopter where it was found. The choreographer staged that drawing,
 * brick red, as the police's helicopters: parked at Sörentorp over "police even moved their helicopters to safety", at
 * Panaxia over "helicopters and heavily armed officers waited", and on through the stakeout (SH018, SH019, SH020,
 * SH024). The viewer sees the robbers' helicopter at the police's base a month before the robbery.
 *
 * A drawing is one particular thing where it is one of the story's own things of a large kind (a vehicle or another
 * large object of the storyboard: the words that pick it out, "stolen", "Bell", "206", "robbers'", are in its name or
 * its description's first words), or where its own name is a particular one ("the abandoned Bell 206 JetRanger"). A
 * drawing that is none (a "police car", a "helicopter") may stand for any of its kind.
 *
 * Where a shot names the kind (by the words heard over it; where those name it in no way that tells, by what the
 * storyboard says is seen and why), a particular thing's drawing stands in it only where one of those namings may be
 * that thing: never where every one names several of the kind and it is one ("their helicopters"), nor where the words
 * that pick one out are another thing's and none of its own ("police helicopter"). Elsewhere, there:
 *
 * - the drawing of the thing they mean (the one their words pick out, or the only one of several where they name
 *   several) stands in for it, from the plan, the library or this render's requests; else a drawing of the kind that is
 *   no particular thing; else the prop is left out (noted: a shot without the helicopters, never with the wrong one);
 * - before anything is staged, the plan draws the story's own things it has no drawing of where it draws another of
 *   their kind and a staged shot's storyboard names them (KIND_DRAWINGS_MAX a render, counted in the estimate): the
 *   choreographer is given both, and the stand-in above has one to stand in.
 *
 * Small things (a cup, a ring, a box) are not read: their kind is not known by these words. A shot that names the
 * kind in no way is left as staged: what was carried on from the shot before (the stakeout's helicopters, still
 * parked) is read from the storyboard's words, where it says what is seen.
 */

/** The most drawings of the story's own things a plan adds (each a new picture, with its asset QA). */
export const KIND_DRAWINGS_MAX = 2;

/** The notes of a scene whose prop was the wrong thing (KIND-1): the 'kinds' check counts them. */
export const KIND_STAND_IN_NOTE = 'stands in: one particular thing is never another of its kind';
export const KIND_LEFT_OUT_NOTE = 'left out: one particular thing is never another of its kind';

/** The storyboard kinds that are things a prop draws. */
const THING_KINDS: ReadonlySet<string> = new Set(['VEHICLE', 'OBJECT']);

/** Words that pick nothing out: where a thing is, what it is doing, how it is drawn. */
const NO_MARK = new Set(
  'same other own very just flat cartoon drawn small big large little old new parked waiting standing sitting left right one two three four five six both pair several many few each every first second third last next behind front back side door sit sits stands stood stand it its'.split(' '),
);

/** A word as it is compared: lower case, without a plural's s ("robbers" is "robber"). */
const plainWord = (w: string): string => {
  const x = w.toLowerCase();
  return x.length > 3 && x.endsWith('s') && !x.endsWith('ss') && !x.endsWith('us') ? x.slice(0, -1) : x;
};

/** The words of a mention that pick its thing out, as compared. */
const marksOf = (m: Pick<KindMention, 'mods'>): string[] => m.mods.map(plainWord).filter((w) => w.length > 1 && !NO_MARK.has(w));

/** A text's first clause: a description's first words are what it is ("The robbers' helicopter, stolen overnight…"). */
const firstClause = (text: string | null | undefined): string => (text ?? '').split(/[.;:,()]/)[0] ?? '';

/** One of the story's own things of a large kind, or a drawing that is one particular thing. */
export interface Particular {
  key: string;
  name: string;
  kind: string;
  /** The words that pick it out among its kind, as compared. */
  marks: ReadonlySet<string>;
  /** Its name names several ("the two police EC135 helicopters"; where the name does not name its kind, its description's
   * first words): a drawing of one of them is one of them. */
  several: boolean;
  /** Its palette, for a drawing made of it (KIND_DRAWINGS_MAX). */
  palette?: readonly string[];
}

/** How a thing's name and description name its kind: the marks of both, and whether the name names several. */
function namedAs(name: string, description: string, kind: string): { marks: Set<string>; several: boolean } | null {
  const own = kindMentions(name).filter((m) => m.kind === kind);
  const said = kindMentions(firstClause(description)).filter((m) => m.kind === kind);
  if (!own.length && !said.length) return null;
  return { marks: new Set([...own, ...said].flatMap(marksOf)), several: (own[0] ?? said[0])?.several ?? false };
}

/** The story's own things of a large kind: its storyboard subjects that are a vehicle or an object of one. */
export function storyThings(subjects: readonly Pick<SubjectInput, 'key' | 'spec'>[]): Particular[] {
  const out: Particular[] = [];
  for (const s of subjects) {
    if (!THING_KINDS.has(s.spec.kind)) continue;
    const kind = largeKindOf(s.spec.name, s.spec.description)?.kind;
    if (!kind) continue;
    const named = namedAs(s.spec.name, s.spec.description, kind);
    if (!named) continue;
    out.push({ key: s.key, name: s.spec.name, kind, marks: named.marks, several: named.several, palette: s.spec.visualIdentity?.palette ?? [] });
  }
  return out;
}

/** How many of a thing's marks a mention (or a drawing's marks) has. */
const hits = (t: Pick<Particular, 'marks'>, marks: readonly string[]): number => marks.filter((w) => t.marks.has(w)).length;

/** A name that is one particular thing by itself: "the …" or someone's ("the robbers' helicopter", "Smith's car"). */
const PARTICULAR_NAME = /^\s*(?:the\s|[a-z0-9]+['\u2019]s?\s)/i;

/**
 * Which particular thing a drawing is: the story's own thing of its kind its words pick out (the most of their
 * marks, and only one has that many), else the drawing itself where its name is one particular thing; null for a
 * drawing of a kind that is no particular one (it may stand for any of its kind) and for anything that is no large
 * object.
 */
export function drawingThing(d: { key: string; name: string; description: string }, things: readonly Particular[]): Particular | null {
  const kind = largeKindOf(d.name, d.description)?.kind;
  if (!kind) return null;
  const named = namedAs(d.name, d.description, kind);
  const marks = [...(named?.marks ?? [])];
  const scored = things.filter((t) => t.kind === kind).map((t) => ({ t, n: hits(t, marks) }));
  const best = Math.max(0, ...scored.map((x) => x.n));
  const top = scored.filter((x) => x.n === best);
  if (best > 0 && top.length === 1) return { ...top[0]!.t, marks: new Set([...top[0]!.t.marks, ...marks]) };
  if (PARTICULAR_NAME.test(d.name) && named && !named.several && marks.length) return { key: `drawing:${d.key}`, name: d.name, kind, marks: new Set(marks), several: false };
  return null;
}

/** Whether a naming of a kind may be thing `t`: by its own marks, or where it names one where `t` is one and no other thing's marks pick it out. */
function mayBe(m: KindMention, t: Particular, others: readonly Particular[]): boolean {
  const marks = marksOf(m);
  if (hits(t, marks) > 0) return true;
  if (m.several && !t.several) return false;
  return !others.some((o) => hits(o, marks) > 0);
}

/** What a shot names of a kind the staged thing is not, and the thing it means (null: none of the story's own, or not one). */
export interface WrongThing {
  /** The words that name it ("police even moved their helicopters"). */
  phrase: string;
  meant: Particular | null;
}

/**
 * Whether a particular thing's drawing is the wrong thing for a shot (null: it may be the right one). `heard`: the
 * words over the shot; `seen`: what the storyboard says is seen and why. The words decide where they name the kind
 * in a way that tells (one of them is this thing by its marks, or every one is not); where they name it in no way, or
 * in none that tells, the storyboard's words do, the same way.
 */
export function wrongThing(own: Particular, heard: string, seen: string, things: readonly Particular[]): WrongThing | null {
  const others = things.filter((t) => t.kind === own.kind && t.key !== own.key);
  // A part of one ("a helicopter rotor") names none of the kind by itself: it is the one already there.
  const of = (text: string) => kindMentions(text).filter((m) => m.kind === own.kind && m.head);
  const read = (ms: KindMention[]): KindMention[] | null => (ms.length && !ms.some((m) => hits(own, marksOf(m)) > 0) && ms.every((m) => !mayBe(m, own, others)) ? ms : null);
  const words = of(heard);
  if (words.some((m) => hits(own, marksOf(m)) > 0)) return null;
  const wrong = read(words) ?? read(of(seen));
  if (!wrong) return null;
  // The thing they mean: the one their marks pick out (only one has the most), else the only one of several where they name several.
  const scored = others.map((t) => ({ t, n: wrong.reduce((s, m) => s + hits(t, marksOf(m)), 0) }));
  const best = Math.max(0, ...scored.map((x) => x.n));
  const top = scored.filter((x) => x.n === best);
  const several = others.filter((t) => t.several);
  const meant = best > 0 && top.length === 1 ? top[0]!.t : wrong.some((m) => m.several) && several.length === 1 ? several[0]! : null;
  return { phrase: wrong[0]!.phrase, meant };
}

/**
 * The drawing that stands in for what a shot names (wrongThing): the meant thing's own, else one of the kind that is
 * no particular thing; null where there is none (the prop is left out). `drawings` in the order they are preferred
 * (the plan's, the library's, this render's requests).
 */
export function standInFor(wrong: WrongThing, own: Particular, drawings: readonly { key: string; name: string; description: string }[], things: readonly Particular[]): string | null {
  let any: string | null = null;
  for (const d of drawings) {
    const kind = largeKindOf(d.name, d.description)?.kind;
    if (kind !== own.kind) continue;
    const is = drawingThing(d, things);
    if (wrong.meant && is?.key === wrong.meant.key) return d.key;
    if (!is) any ??= d.key;
  }
  return any;
}

/** The text of what a shot shows by the storyboard: what is seen, and why. */
export const seenOf = (shot: Pick<ShotInput, 'spec'>): string => `${shot.spec.description.replace(/[.\s]+$/, '')}. ${shot.spec.purpose}`;

/** One of a thing named as several ("the two police EC135 helicopters" → "police EC135 helicopter"), or its name. */
export function oneOf(t: Pick<Particular, 'name' | 'several'>): string {
  if (!t.several) return t.name.trim();
  const words = t.name.trim().split(/\s+/);
  while (words.length > 1 && /^(?:the|a|an|both|two|three|four|five|six|several|pair|of|some|many|its|their)$/i.test(words[0]!)) words.shift();
  const last = words.pop()!;
  const one = /ies$/i.test(last) ? `${last.slice(0, -3)}y` : /(?:ch|sh|x|ss)es$/i.test(last) ? last.slice(0, -2) : /s$/i.test(last) && !/ss$/i.test(last) ? last.slice(0, -1) : last;
  return [...words, one].join(' ');
}

/** A shot of the plan's staging whose storyboard names a thing: one of its namings of the kind picks it out, or names several where it is the only one of several. */
function namedIn(shot: Pick<ShotInput, 'spec'>, t: Particular, things: readonly Particular[]): boolean {
  const ms = kindMentions(seenOf(shot)).filter((m) => m.kind === t.kind && m.head);
  const several = things.filter((x) => x.kind === t.kind && x.several);
  return ms.some((m) => {
    const marks = marksOf(m);
    const scored = things.filter((x) => x.kind === t.kind).map((x) => ({ x, n: hits(x, marks) }));
    const best = Math.max(0, ...scored.map((y) => y.n));
    if (best > 0) return scored.filter((y) => y.n === best).length === 1 && scored.find((y) => y.x.key === t.key)!.n === best;
    return m.several && several.length === 1 && several[0]!.key === t.key;
  });
}

/**
 * The drawings a plan adds of the story's own things (KIND-1): for each large kind of which the story has several
 * things and the plan draws at least one, each other one a staged shot's storyboard names that the plan has no
 * drawing of. The library's drawing of it where it has one (reused), else a new one: one of it, in its colours, at
 * its kind's size. At most KIND_DRAWINGS_MAX, in the storyboard's order.
 */
export function kindDrawingsFor(
  props: CastPlan['props'],
  ctx: { shots: readonly Pick<ShotInput, 'spec'>[]; subjects: readonly Pick<SubjectInput, 'key' | 'spec'>[]; library: readonly { key: string; name: string; description: string }[] },
  keyOf: (name: string) => string,
  notes: string[],
  // A second drawing of one name takes a number: where a story's keys end in its tag (KI-895), before the tag.
  nth: (key: string, n: number) => string = (key, n) => `${key}-${n}`,
): CastPlan['props'] {
  const things = storyThings(ctx.subjects);
  const drawn = new Set(props.flatMap((p) => drawingThing(p, things)?.key ?? []));
  const taken = new Set(props.map((p) => p.key));
  const out: CastPlan['props'] = [];
  for (const t of things) {
    if (drawn.has(t.key)) continue;
    const kin = things.filter((x) => x.kind === t.kind && x.key !== t.key);
    if (!kin.some((x) => drawn.has(x.key)) || !ctx.shots.some((s) => namedIn(s, t, things))) continue;
    if (out.length >= KIND_DRAWINGS_MAX) {
      notes.push(`${t.key} (${t.name}) has no drawing of its own: this plan already adds ${KIND_DRAWINGS_MAX} (KIND-1)`);
      continue;
    }
    const size = largeKindOf(t.name)?.size ?? largeKindOf(oneOf(t))?.size ?? 1;
    const lib = ctx.library.find((p) => !taken.has(p.key) && drawingThing(p, things)?.key === t.key);
    if (lib) {
      out.push({ key: lib.key, name: lib.name, description: lib.description, reuse: true, sizeVsPerson: size, large: true });
      taken.add(lib.key);
      drawn.add(t.key);
      notes.push(`${t.key} (${t.name}) is drawn by the library's "${lib.key}": the plan drew another ${t.kind} of the story and none of it (KIND-1)`);
      continue;
    }
    const name = oneOf(t).slice(0, 120);
    let key = keyOf(name);
    for (let n = 2; taken.has(key); n++) key = nth(keyOf(name), n);
    const colours = (t.palette ?? []).slice(0, 3);
    out.push({ key, name, description: `a single ${name}${colours.length ? `, ${colours.join(' and ')}` : ''}`, reuse: false, sizeVsPerson: size, large: true });
    taken.add(key);
    drawn.add(t.key);
    notes.push(`${t.key} (${t.name}) is drawn as "${key}": the plan drew another ${t.kind} of the story and none of it, and a shot would stand that one in for it (KIND-1)`);
  }
  return out;
}

/**
 * The drawings of the story's own things a render may add (KIND-1), as the estimate counts them: for each large kind
 * of which the story has several things, all but one, at most KIND_DRAWINGS_MAX. A render that adds fewer spends less.
 */
export function kindDrawingsAtMost(subjects: readonly Pick<SubjectInput, 'key' | 'spec'>[]): number {
  const byKind = new Map<string, number>();
  for (const t of storyThings(subjects)) byKind.set(t.kind, (byKind.get(t.kind) ?? 0) + 1);
  return Math.min(KIND_DRAWINGS_MAX, [...byKind.values()].reduce((s, n) => s + Math.max(0, n - 1), 0));
}

/** What became of the props that were another thing of their kind (information: KIND-1), as the render's scenes noted it. */
export function kindsCheck(planned: readonly { id: string; notes: readonly string[] }[]): { name: 'kinds'; ok: boolean; detail: string } {
  const swapped = planned.filter((p) => p.notes.some((n) => n.includes(KIND_STAND_IN_NOTE)));
  const left = planned.filter((p) => p.notes.some((n) => n.includes(KIND_LEFT_OUT_NOTE)));
  const ids = (xs: typeof planned) => `${xs.slice(0, 12).map((x) => x.id).join(', ')}${xs.length > 12 ? `, … (${xs.length - 12} more)` : ''}`;
  return {
    name: 'kinds',
    ok: true,
    detail: `${swapped.length} scene(s) where the drawing of the thing the shot names stands in for another of its kind${swapped.length ? ` (${ids(swapped)})` : ''}; ${left.length} scene(s) where it was left out, with no drawing of the right one${left.length ? ` (${ids(left)})` : ''}`,
  };
}
