import { withArticle } from '../visual-policy.ts';
import { VEHICLE_KINDS, isRoom, paintedVehicles, placesOf, vehicleKindOf, type PlacesOf } from './places.ts';
import { castKeyOf, isMapPicture } from './plan.ts';
import { largeKindsMentioned, largeKindsNamed, withoutLargeKinds } from './place-words.ts';
import { anyThing, largeThingOf } from './scale.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { derivedKey } from './story-keys.ts';
import { spritePath, type CastIndex, type CastPlan } from './types.ts';

/**
 * A place painted with the story's own vehicle in it (KI-803).
 *
 * The library's depot roof was painted from "…the glass pyramid in the middle above the atrium, helicopter to one
 * side…": the robbers' helicopter is part of that picture. Story 1 casts that helicopter as a prop, lands it on that
 * roof, lifts it off and flies it over it, and each of those flights was left out, because a set that has a vehicle of
 * a kind painted in already has that vehicle (places.ts, and the choreographer is told so): the painted one stood
 * still through the take-off the narrator describes, was still standing there after it had gone, and was another
 * drawing than the one that flies. A new set is described without the vehicles the story moves (direction.ts), but a
 * set reused from the library was painted before this story was known.
 *
 * So a vehicle the story casts as a prop is never also part of a picture it is staged in. Before anything is staged:
 *
 * - a set whose picture is painted from words that say one vehicle stands in it (place-words.ts: its description, read
 *   strictly), where the plan casts a prop that is the same thing (a helicopter, a van; a train is no fire engine,
 *   though both are sized as a bus or a lorry; "a boat" may be the story's one lifeboat: scale.ts's anyThing), is
 *   staged in a picture of the same place without it: for a library
 *   set, a twin under a key of its own (twinKeyOf: painted once from the library's words without the vehicle, kept in
 *   the library, and reused by every later render that needs it); for a set this render is yet to paint, the same set
 *   described without the vehicle;
 * - not where the words name several of the kind ("two helicopters inside"): those are the place's own, and a hangar
 *   without its helicopters is another place. A prop of the kind is left out there, as before;
 * - not where the story casts no such vehicle: the painted one is scenery, as before;
 * - not where the place cannot be put without it (its words are of the vehicle alone), nor where it is a room (no
 *   vehicle is staged in one): the set is left as it is, and a note says so.
 *
 * The choreographer stages with the plan as this story stages it (the twin, described without the vehicle, and marked
 * as the place the story's own vehicle is a prop in: `without`, `own`), so it stages the prop wherever a shot shows
 * the vehicle. And there the prop is the place's own (`own`), as the painted one was: standing in every shot of the
 * picture from when one leaves it standing until the story shows it elsewhere or a shot of the place stages it again
 * (build.ts, by prop-cuts.ts's objectsKept with `only`), and there from the start of a visit a shot opens on it in
 * (objectsBefore). A twin the plan names itself (a later render's art director found it in the library) is that
 * place too, and so is a set the library has under the plan's key with no such vehicle in its words while the plan's
 * own words put one there (a render made again after it painted the set without the vehicle).
 *
 * And only where that holds up. A set made without its vehicle that no shot then stages the story's own in would
 * show no vehicle at all, where its picture had one standing in every shot (setsStaged); a twin that cannot be
 * painted would leave its shots with no place at all (setsUnpainted); and a set made without a vehicle whose own one
 * cannot be drawn would show none in any of its shots (setsUndrawn: the render draws those vehicles before any set).
 * Such a set goes back to how the art director had it: the picture the library has (or its own words, for a set this
 * render paints), the vehicle in it, and the story's own left out of it, as before this.
 */

/** Why a vehicle the story casts is left in a place's picture: no shot stages the story's own there, the place could not be painted without it, or the story's own could not be drawn. */
export type LeftAs = 'unstaged' | 'unpainted' | 'undrawn';

export interface SetsCleared {
  /** The plan with those sets as this story stages them; the plan itself where none is. */
  plan: CastPlan;
  /** A library set's key → the key of the twin its scenes are staged in instead. */
  renamed: ReadonlyMap<string, string>;
  /** Each set staged without a vehicle its words had in it (by the key its scenes are staged under) → the kinds left out of it. */
  cleared: ReadonlyMap<string, readonly string[]>;
  /** The same sets → the story's props that are the place's own there: the vehicles its picture was made without. */
  own: ReadonlyMap<string, readonly string[]>;
  /** A twin's key → the library set it is a picture of. */
  origins: ReadonlyMap<string, string>;
  /** A set of the plan → the kinds left in its picture though the story casts one, and why (as given). */
  asIs: ReadonlyMap<string, ReadonlyMap<string, LeftAs>>;
  /** What was done to each set, for the render's report. */
  notes: string[];
}

/**
 * The key of a library set's twin: the same place painted without those kinds of vehicle (sorted). The twin of a story's
 * own set is the story's own too (KI-895): its key is made from the set's own words and ends in the set's tag.
 */
export const twinKeyOf = (key: string, kinds: readonly string[]): string => derivedKey(key, (plain) => castKeyOf(`${plain} no ${kinds.join(' ')}`));

/** The most vehicle kinds of one set a twin is told apart by (a picture's words rarely name two). */
const TWIN_KINDS = 4;

const union = (a: readonly string[] | undefined, b: readonly string[]): string[] => [...new Set([...(a ?? []), ...b])].sort();

/** A twin the library's sets can have: the set it is a picture of, the kinds it is that set without, and the thing each was. */
interface Twin {
  original: string;
  kinds: string[];
  things: ReadonlyMap<string, string>;
}

/**
 * The twins the library's sets can have, by key (each choice of the vehicles a set's words have standing in it once:
 * which of them a story cast decided the twin it made). A twin of a twin is its first set's: the roof without its
 * helicopter, made without its van too, is the roof without both, under the one key.
 */
function twinsOf(cast: Pick<CastIndex, 'sets'>): Map<string, Twin> {
  const out = new Map<string, Twin>();
  for (const row of cast.sets) {
    const named = largeKindsNamed(row.description);
    const once = [...named]
      .filter(([kind, n]) => VEHICLE_KINDS.has(kind) && !n.several)
      .map(([kind]) => kind)
      .sort()
      .slice(0, TWIN_KINDS);
    for (let pick = 1; pick < 1 << once.length; pick++) {
      const kinds = once.filter((_, i) => pick & (1 << i));
      out.set(twinKeyOf(row.key, kinds), { original: row.key, kinds, things: new Map(kinds.map((kind) => [kind, named.get(kind)!.thing])) });
    }
  }
  for (const [key, twin] of out) {
    let t = twin;
    for (let up = out.get(t.original), n = 0; up && n < TWIN_KINDS; up = out.get(t.original), n++) t = { original: up.original, kinds: union(up.kinds, t.kinds), things: new Map([...up.things, ...t.things]) };
    if (t !== twin) out.set(key, t);
  }
  return out;
}

/** The story's vehicles, by the plan's words (as places.ts's placesOf has them): kind → thing → the keys of its props. */
function vehiclesCast(plan: Pick<CastPlan, 'props'>): Map<string, Map<string, string[]>> {
  const out = new Map<string, Map<string, string[]>>();
  for (const p of plan.props) {
    const kind = vehicleKindOf(p.name, p.description);
    if (!kind) continue;
    const thing = largeThingOf(p.name, p.description) ?? kind;
    const things = out.get(kind) ?? new Map<string, string[]>();
    things.set(thing, [...(things.get(thing) ?? []), p.key]);
    out.set(kind, things);
  }
  return out;
}

/** A name for a place made without those kinds: its own where it names none of them, else that name without them, else the start of its description. */
function nameWithout(name: string, description: string, kinds: readonly string[]): string {
  const mentioned = largeKindsMentioned(name);
  if (!kinds.some((kind) => mentioned.has(kind))) return name;
  const stripped = withoutLargeKinds(name, kinds);
  if (stripped) return stripped;
  const first = description.split(/[.;:,(–—]/)[0]!.trim();
  const cut = first.length <= 120 ? first : first.slice(0, 121).replace(/\s+\S*$/, '').trim();
  return cut || name;
}

/**
 * The plan with each set that has a vehicle the story casts painted in staged without it (see above). `cast`: the
 * library's sets (a set of the plan's found there has its picture already, painted from the library's words). Nothing
 * else of the plan changes: a twin takes its set's place in it, with the set's shots, described by the words it is
 * painted from and `reuse` where the library has the twin. `asIs`: a set of the plan → the kinds of vehicle left in its
 * picture though the story casts one, and why (setsStaged, setsUnpainted).
 */
export function setsCleared(plan: CastPlan, cast: Pick<CastIndex, 'sets'>, asIs: ReadonlyMap<string, ReadonlyMap<string, LeftAs>> = new Map()): SetsCleared {
  const none: SetsCleared = { plan, renamed: new Map(), cleared: new Map(), own: new Map(), origins: new Map(), asIs, notes: [] };
  const casts = vehiclesCast(plan);
  if (!casts.size) return none;
  // The story's props that are the thing the words name: where they name it as any of its kind ("a boat"), or the
  // story's one thing of the kind is named so, that one (scale.ts's anyThing).
  const mine = (kind: string, thing: string | undefined): string[] => {
    const things = thing === undefined ? undefined : casts.get(kind);
    if (!things || thing === undefined) return [];
    const exact = things.get(thing);
    if (exact) return exact;
    const [only, props] = things.size === 1 ? [...things][0]! : [undefined, []];
    return only !== undefined && (anyThing(kind, thing) || anyThing(kind, only)) ? props : [];
  };
  const twins = twinsOf(cast);
  const sets = [...plan.sets];
  const renamed = new Map<string, string>();
  const cleared = new Map<string, readonly string[]>();
  const own = new Map<string, readonly string[]>();
  const origins = new Map<string, string>();
  const notes: string[] = [];
  /** A set staged under `key` is without those kinds, those props the place's own there: the plan's entry says so too. */
  const mark = (key: string, kinds: readonly string[], props: readonly string[]) => {
    cleared.set(key, union(cleared.get(key), kinds));
    own.set(key, union(own.get(key), props));
    const at = sets.findIndex((s) => s.key === key);
    if (at >= 0) sets[at] = { ...sets[at]!, without: [...cleared.get(key)!], own: [...own.get(key)!] };
  };
  /** The same, by the thing each kind is in the place's words (`things`): the story's props that are that thing. */
  const clear = (key: string, kinds: readonly string[], things: ReadonlyMap<string, string>) =>
    mark(
      key,
      kinds,
      kinds.flatMap((kind) => mine(kind, things.get(kind))),
    );
  for (const entry of plan.sets) {
    const key = entry.key;
    const row = cast.sets.find((s) => s.key === key);
    // The words its picture is painted from: the library's where it has the set, else the plan's.
    const words = row?.description ?? entry.description;
    const named = largeKindsNamed(words);
    const thingsNamed = new Map([...named].map(([kind, n]) => [kind, n.thing] as const));
    const said = (kinds: readonly string[], things: ReadonlyMap<string, string>) => kinds.map((kind) => withArticle(things.get(kind) ?? kind)).join(' and ');
    // Read as not standing in its picture: said, so that a vehicle the words do have there does not go unseen.
    const mentioned = [...largeKindsMentioned(words)].filter((kind) => casts.has(kind) && !named.has(kind)).sort();
    if (mentioned.length) notes.push(`set ${key}'s description mentions ${mentioned.map((kind) => withArticle(kind)).join(' and ')} without saying one stands in its picture: left as it is (KI-803)`);
    // The library has this set with no such vehicle in its words, and the plan's own words put one there (a render
    // made again after it painted the set without it, or an art director describing the place as the story has it):
    // the picture has none, so the story's own is a prop there.
    if (row) {
      const planned = largeKindsNamed(entry.description);
      const late = [...planned].filter(([kind, n]) => !named.has(kind) && !n.several && mine(kind, n.thing).length).map(([kind]) => kind).sort();
      if (late.length) {
        const things = new Map([...planned].map(([kind, n]) => [kind, n.thing] as const));
        const description = withoutLargeKinds(entry.description, late) ?? row.description;
        const at = sets.findIndex((s) => s.key === key);
        sets[at] = { ...sets[at]!, name: nameWithout(entry.name, description, late), description };
        clear(key, late, things);
        notes.push(`set ${key} is described with ${said(late, things)} in it, and the story casts its own: the library's picture of the place has none, so its scenes stage the story's own there (KI-803)`);
      }
    }
    // A twin (the plan names it itself): the place made without those vehicles, as when a story first staged in it.
    const twin = twins.get(key);
    const inherited = twin ? twin.kinds.filter((kind) => mine(kind, twin.things.get(kind)).length) : [];
    if (twin && inherited.length) clear(key, inherited, twin.things);
    if (twin) origins.set(key, twin.original);
    const theirs = [...named].filter(([kind, n]) => VEHICLE_KINDS.has(kind) && !n.several && mine(kind, n.thing).length).map(([kind]) => kind).sort();
    if (!theirs.length) continue;
    const has = row ? 'has' : 'is described with';
    const inIt = row ? 'painted in' : 'in it';
    // A kind left in the picture stays in the place's words; the rest go.
    const left = asIs.get(key);
    const own_ = theirs.filter((kind) => !left?.has(kind));
    for (const why of ['unstaged', 'unpainted', 'undrawn'] as const) {
      const stays = theirs.filter((kind) => left?.get(kind) === why);
      if (!stays.length) continue;
      const it = stays.length > 1 ? 'them' : 'it';
      const because = why === 'unstaged' ? `no shot stages ${it} there` : why === 'unpainted' ? `the place could not be painted without ${it}` : "the story's own could not be drawn";
      const so = own_.length ? `${stays.length > 1 ? 'they are' : 'it is'} left in the place's description` : 'the set is left as it is';
      notes.push(`set ${key} ${has} ${said(stays, thingsNamed)} ${inIt} and the story casts its own, but ${because}: ${so} (KI-803)`);
    }
    if (!own_.length) continue;
    const what = said(own_, thingsNamed);
    const it = own_.length > 1 ? 'them' : 'it';
    // The words the picture is painted from, without the vehicle; else the place as this story's plan describes it.
    const description = withoutLargeKinds(words, own_) ?? (row ? withoutLargeKinds(entry.description, own_) : null);
    if (description === null) {
      notes.push(`set ${key} ${has} ${what} ${inIt} and the story casts its own, but its description cannot be put without ${it}: left as it is (KI-803)`);
      continue;
    }
    const at = sets.findIndex((s) => s.key === key);
    const name = nameWithout(sets[at]!.name, description, own_);
    if (isRoom(`${name}. ${description}`) === true) {
      notes.push(`set ${key} ${has} ${what} ${inIt} and the story casts its own, but the place is a room, where no vehicle is staged: left as it is (KI-803)`);
      continue;
    }
    if (!row) {
      sets[at] = { ...sets[at]!, name, description };
      clear(key, own_, thingsNamed);
      notes.push(`set ${key} was described with ${what} in it, and the story casts its own: it is painted without ${it} (KI-803)`);
      continue;
    }
    // The set's twin, or (the set being a twin itself) its first set's twin without these too.
    const original = twin?.original ?? key;
    const twinKey = twinKeyOf(original, union(twin?.kinds, own_));
    const reuse = cast.sets.some((s) => s.key === twinKey);
    const there = sets.findIndex((s) => s.key === twinKey);
    if (there >= 0) {
      // The plan has the twin already: the set's shots are staged in it too.
      sets[there] = { ...sets[there]!, shots: [...new Set([...sets[there]!.shots, ...entry.shots])] };
      sets.splice(at, 1);
    } else sets[at] = { key: twinKey, name, description: reuse ? cast.sets.find((s) => s.key === twinKey)!.description : description, reuse, shots: entry.shots };
    renamed.set(key, twinKey);
    origins.set(twinKey, original);
    // What the set was already made without is the twin's too.
    const had = { kinds: cleared.get(key) ?? [], props: own.get(key) ?? [] };
    cleared.delete(key);
    own.delete(key);
    mark(twinKey, had.kinds, had.props);
    clear(twinKey, own_, thingsNamed);
    notes.push(`set ${key} has ${what} painted in, and the story casts its own: its scenes are staged in ${twinKey}, the same place ${reuse ? 'as the library has it' : 'painted'} without ${it} (KI-803)`);
  }
  if (!notes.length && !cleared.size) return none;
  return { plan: { ...plan, ...(cleared.size ? { sets } : {}), notes: [...plan.notes, ...notes] }, renamed, cleared, own, origins, asIs, notes };
}

/** The sets cleared as the story is staged (setsStaged, setsUnpainted): the answers with each scene in the set it is staged in, and `keys`: a set key an answer may name → the key its scenes are staged under (a set's twin, or back from one), for the answers of a later staging. */
export interface SetsStaged<T> {
  cleared: SetsCleared;
  outputs: T[];
  keys: ReadonlyMap<string, string>;
}

/** The sets cleared again with more left as they are (`asIs`), and the answers and keys brought along (`was`: as they were staged until now). */
function again<T extends ChoreographyOutput | null | undefined>(plan: CastPlan, cast: Pick<CastIndex, 'sets'>, was: SetsStaged<T>, asIs: ReadonlyMap<string, ReadonlyMap<string, LeftAs>>): SetsStaged<T> {
  const cleared = setsCleared(plan, cast, asIs);
  // A set's key → its twin as the story now stages it; a twin staged with until now → that one, or back to the set.
  const keys = new Map<string, string>(cleared.renamed);
  for (const [original, twin] of was.cleared.renamed) {
    const now = cleared.renamed.get(original) ?? original;
    if (now !== twin) keys.set(twin, now);
  }
  for (const [from, to] of was.keys) {
    const now = keys.get(to) ?? to;
    if (now !== from && !keys.has(from)) keys.set(from, now);
  }
  return { cleared, outputs: was.outputs.map((o) => inClearedSets(o, keys)), keys };
}

const leftMore = (asIs: ReadonlyMap<string, ReadonlyMap<string, LeftAs>>, more: ReadonlyMap<string, readonly string[]>, why: LeftAs): Map<string, ReadonlyMap<string, LeftAs>> => {
  const out = new Map(asIs);
  for (const [key, kinds] of more) out.set(key, new Map([...(out.get(key) ?? []), ...kinds.map((kind) => [kind, why] as const)]));
  return out;
};

/**
 * The sets cleared as the story then stages them (KI-803). A place made without a vehicle is the story's own vehicle's
 * place only where a shot stages that vehicle there. Where the choreographer, told the vehicle is its prop in the
 * place, staged none of the place's own in any shot of it, the place would show no vehicle at all, where its picture
 * had one standing in every shot: worse than the fault this mends. So such a set goes back to how the art director had
 * it (a library set's own picture, the vehicle in it; a new set as it was described), nothing is painted for it, and
 * the scenes staged in its twin are staged in it. Kind by kind: a place whose words have two of the story's vehicles
 * and whose shots stage one of them is made without that one alone (another twin, the other vehicle left in its
 * words). A twin the art director's plan names itself stays its choice.
 *
 * `plan`, `cast`: as setsCleared had them; `was`: what it made of them, which the choreographer staged with;
 * `outputs`: the choreographer's answers.
 */
export function setsStaged<T extends ChoreographyOutput | null | undefined>(plan: CastPlan, cast: Pick<CastIndex, 'sets'>, was: SetsCleared, outputs: readonly T[]): SetsStaged<T> {
  const pointed: SetsStaged<T> = { cleared: was, outputs: outputs.map((o) => inClearedSets(o, was.renamed)), keys: was.renamed };
  if (!was.cleared.size) return pointed;
  const kindOf = new Map(plan.props.map((p) => [p.key, vehicleKindOf(p.name, p.description)] as const));
  // Each set, by the key its scenes are staged under → the kinds of its own vehicles a shot stages in it.
  const staged = new Map<string, Set<string>>();
  for (const o of pointed.outputs) {
    for (const s of o?.scenes ?? []) {
      const props = s.set === null ? undefined : was.own.get(s.set);
      if (!props) continue;
      for (const p of s.props) {
        const kind = kindOf.get(p.prop);
        if (kind && props.includes(p.prop)) staged.set(s.set!, (staged.get(s.set!) ?? new Set<string>()).add(kind));
      }
    }
  }
  const twinOf = new Map([...was.renamed].map(([key, twin]) => [twin, key] as const));
  // A set, by its key in the art director's plan → the kinds no shot stages the story's own of there.
  const unstaged = new Map<string, readonly string[]>();
  for (const [key, kinds] of was.cleared) {
    const none = kinds.filter((kind) => !staged.get(key)?.has(kind));
    if (!none.length) continue;
    const original = twinOf.get(key);
    const planned = plan.sets.some((s) => s.key === key);
    if (original !== undefined && !planned) unstaged.set(original, none);
    else if (original === undefined && planned) unstaged.set(key, none);
  }
  if (!unstaged.size) return pointed;
  return again(plan, cast, pointed, leftMore(was.asIs, unstaged, 'unstaged'));
}

/**
 * The sets cleared where their pictures can be had (KI-803). A twin is a picture this render may have to paint, and
 * one that cannot be had (it failed its checks after its tries, the budget ran out, the painter refused) would leave
 * every shot of the place with no place at all, where the library has a good picture of it: so its set goes back to
 * that picture, the vehicle in it and the story's own left out of it, as before this. `missing`: the twins' keys that
 * could not be had; `was`: the story as staged until now. Null where none of them is a twin made here.
 */
export function setsUnpainted<T extends ChoreographyOutput | null | undefined>(plan: CastPlan, cast: Pick<CastIndex, 'sets'>, was: SetsStaged<T>, missing: ReadonlySet<string>): SetsStaged<T> | null {
  const unpainted = new Map<string, readonly string[]>();
  for (const [original, twin] of was.cleared.renamed) if (missing.has(twin)) unpainted.set(original, was.cleared.cleared.get(twin) ?? []);
  if (!unpainted.size) return null;
  return again(plan, cast, was, leftMore(was.cleared.asIs, unpainted, 'unpainted'));
}

/**
 * The sets cleared where the story's own vehicles can be had (KI-803). A set made without a vehicle is that vehicle's
 * place in the story, and where its own one cannot be drawn (it failed its checks after its tries, the budget ran
 * out, the painter refused) none of its shots would show one: so a set any of whose kinds has none of its own props
 * drawn goes back to its picture with that vehicle in it (the library's for a twin, its own words for a set this
 * render paints), before any set is painted. `missing`: the props that could not be had; `was`: the story as staged
 * until now. Null where no such set is left without its vehicle. A picture the library has already without the
 * vehicle (a twin the plan names itself) has no other to go back to, and is kept.
 */
export function setsUndrawn<T extends ChoreographyOutput | null | undefined>(plan: CastPlan, cast: Pick<CastIndex, 'sets'>, was: SetsStaged<T>, missing: ReadonlySet<string>): SetsStaged<T> | null {
  const kindOf = new Map(plan.props.map((p) => [p.key, vehicleKindOf(p.name, p.description)] as const));
  const twinOf = new Map([...was.cleared.renamed].map(([key, twin]) => [twin, key] as const));
  const planned = new Set(plan.sets.map((s) => s.key));
  const inLibrary = new Set(cast.sets.map((s) => s.key));
  const undrawn = new Map<string, readonly string[]>();
  for (const [key, kinds] of was.cleared.cleared) {
    const own = was.cleared.own.get(key) ?? [];
    const gone = kinds.filter((kind) => {
      const props = own.filter((p) => kindOf.get(p) === kind);
      return props.length > 0 && props.every((p) => missing.has(p));
    });
    // By the key the art director's plan has it under: a twin made here by its set's, a set this render paints by its
    // own. A picture the library has already (a twin the plan names, a set painted without the vehicle) has none to go back to.
    const original = twinOf.get(key) ?? (planned.has(key) && !inLibrary.has(key) ? key : undefined);
    if (gone.length && original !== undefined) undrawn.set(original, gone);
  }
  if (!undrawn.size) return null;
  return again(plan, cast, was, leftMore(was.cleared.asIs, undrawn, 'undrawn'));
}

/**
 * The one thing of each kind of vehicle a set's words have standing in its picture (KI-803): set key → kind → thing,
 * by the words each is painted from (the library's where it has the set, else the plan's). A platform painted with a
 * train has no fire engine on it, though both are a "bus or lorry" by size: the story's fire engine may stand there
 * (places.ts's vehiclesThatFit). Nothing for a kind the words name as more than one thing ("a bus and a lorry").
 */
export function setsDescribed(plan: Pick<CastPlan, 'sets'>, cast: Pick<CastIndex, 'sets'>): Map<string, ReadonlyMap<string, string>> {
  const out = new Map<string, ReadonlyMap<string, string>>();
  for (const entry of plan.sets) {
    const words = cast.sets.find((s) => s.key === entry.key)?.description ?? entry.description;
    const things = new Map([...largeKindsNamed(words)].filter(([kind, n]) => VEHICLE_KINDS.has(kind) && !n.mixed).map(([kind, n]) => [kind, n.thing] as const));
    if (things.size) out.set(entry.key, things);
  }
  return out;
}

/**
 * The plan's places as the builder knows them (places.ts), with what the sets cleared add (KI-803): the story's props
 * that are each such place's own, and (`library`: where vehicles are placed by rule) the one thing of each kind of
 * vehicle each set's words have in its picture; and its maps (KI-840), whose people are drawn on them as small figures.
 */
export function placesWith(plan: CastPlan, cleared: SetsCleared | null, library: Pick<CastIndex, 'sets'> | null): PlacesOf {
  const described = library ? setsDescribed(plan, library) : null;
  const maps = new Set(plan.sets.filter(isMapPicture).map((x) => spritePath.set(x.key)));
  return {
    ...placesOf(plan),
    ...(maps.size ? { maps } : {}),
    ...(cleared?.own.size ? { parked: new Map([...cleared.own].map(([key, props]) => [spritePath.set(key), new Set(props.map((prop) => spritePath.prop(prop)))])) } : {}),
    ...(described?.size ? { described: new Map([...described].map(([key, things]) => [spritePath.set(key), things])) } : {}),
  };
}

/**
 * The sets made without a vehicle whose pictures show one of its kind all the same (KI-803), by their things' labels
 * (the surfaces read): a note for each. Such a picture has the vehicle painted in, so the story's own is left out of
 * it (places.ts), as before this.
 */
export function stillPainted(cleared: SetsCleared | null, labelsOf: (key: string) => readonly string[]): string[] {
  const notes: string[] = [];
  for (const [key, kinds] of cleared?.cleared ?? []) {
    const painted = paintedVehicles(labelsOf(key));
    const shown = kinds.filter((kind) => painted.has(kind));
    if (shown.length) notes.push(`set ${key} was made without ${shown.map((kind) => withArticle(kind)).join(' and ')} of the story's, but its picture shows one: the story's own is left out of it, as where one is painted in (KI-803)`);
  }
  return notes;
}

/** A choreography answer with each scene of a set staged under another key (setsCleared's `renamed`: a set's twin; a SetsStaged's `keys`) staged there; the answer itself where it has none. */
export function inClearedSets<T extends ChoreographyOutput | null | undefined>(out: T, renamed: ReadonlyMap<string, string>): T {
  if (!out || !renamed.size || !out.scenes.some((s) => s.set !== null && renamed.has(s.set))) return out;
  return { ...out, scenes: out.scenes.map((s) => (s.set !== null && renamed.has(s.set) ? { ...s, set: renamed.get(s.set)! } : s)) };
}
