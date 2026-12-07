import type { StageProp } from '@docengine/core';
import { withArticle } from '../visual-policy.ts';
import { FLOOR_Y } from './rules.ts';
import { spritePath, type CastPlan } from './types.ts';

/**
 * Real-world scale (PILOT-FIX-5a). Story 1's third render drew every car as a toy beside the people: the library's
 * one car picture was a prop planned for a shot with nobody in it, so code gave it the default size of a hand-held
 * object (0.2 of a person, 0.11 of the frame), and every prop was capped at hand size (0.3 of the frame). Nothing
 * told the art director how big a vehicle is, and nothing told the look judge to look.
 *
 * On the cut-out cartoon without a guide (Say What?), a vehicle or another large object is now known by what its name
 * or description calls it, and it stands at its real height against an adult under its own cap, above the hand-held
 * one: a car 0.8, a van 1.1, a bus or lorry 1.6, a helicopter 1.5, a bicycle or motorbike 0.6, a cart 0.6. It always
 * rests on the floor or the ground (never on a table, never carried, thrown or flying) and is drawn behind the
 * people, never in front of their faces.
 *
 * The cast library keeps no size for a prop (CastProp has no column for one, and its JSON columns hold the sprite's
 * box and its QA), so a size cannot travel with a reused prop without a migration. Its kind does: a library prop is
 * sized by what its own name and description call it, the same in every render that reuses it.
 */

/** The tallest a large object may be, as a share of the frame's height (a bus or a lorry, 1.6 of a person, fits under it). */
export const MAX_LARGE_PROP_HEIGHT = 0.9;

/**
 * Added to the render's checkpoint version on the cut-out cartoon without a guide: the art director's sizes for large
 * objects and the look judge's scale check changed its prompts, so saved answers without them are not reused. Every
 * other channel's prompts and version are as they were. 2: a "vehicle" is car-sized, and the contact-sheet review
 * checks each prop against its name on a props sheet of its own.
 */
export const SCALE_PROMPT_SUFFIX = 'scale-2';

export interface LargeKind {
  /** What it is, in a word or two ("car", "bus or lorry"). */
  kind: string;
  /** Its height against an adult's. */
  size: number;
}

/**
 * The large kinds, each with the words that name it as the last word of a name (a plural too), and the makes or
 * models that name one without saying what it is (`models`). Earlier entries win: a "pickup truck" is a van and a
 * "hand truck" a cart before any truck is a lorry; an "air ambulance" is a helicopter. A "vehicle" (`general`) is
 * car-sized where nothing else says what it is ("a getaway vehicle", "a police vehicle"); a later text that does wins
 * ("Getaway vehicle", then "a white transit van", is a van). "Vehicle keys" and a "vehicle registration" stay small.
 */
const KINDS: readonly (LargeKind & { words: string; models?: string; general?: string })[] = [
  { kind: 'helicopter', size: 1.5, words: 'helicopters?|gyrocopters?|autogyros?|air ambulances?', models: 'jet ?rangers?|long ?rangers?' },
  { kind: 'aeroplane', size: 1.6, words: "aeroplanes?|airplanes?|aircraft|airliners?|biplanes?|seaplanes?|jetliners?|(?:fighter|private|jumbo|passenger|business|cargo|military|executive) jets?|(?<!(?:carpenter'?s?|hand|block|jack|smoothing|wood|bench) )planes?" },
  { kind: 'van', size: 1.1, words: 'vans?|minivans?|minibus(?:es)?|camper ?vans?|campers?|ambulances?|pick ?ups?(?: trucks?)?|fork ?lifts?(?: trucks?)?' },
  { kind: 'cart', size: 0.6, words: 'carts?|handcarts?|pushcarts?|wheelbarrows?|trolleys?|(?<!station )wagons?|prams?|pushchairs?|strollers?|buggy|buggies|(?:hand|sack) trucks?' },
  { kind: 'bus or lorry', size: 1.6, words: 'bus(?:es)?|coach(?:es)?|double ?deckers?|trams?|trolleybus(?:es)?|lorry|lorries|trucks?|tractors?|fire engines?|bulldozers?|diggers?|excavators?|trains?|locomotives?|motorhomes?|stagecoach(?:es)?' },
  { kind: 'car', size: 0.8, words: 'cars?|automobiles?|sedans?|hatchbacks?|coupes?|suvs?|jeeps?|taxis?|taxicabs?|limousines?|limos?|4x4s?|station wagons?', general: 'vehicles?' },
  { kind: 'motorbike', size: 0.6, words: 'motorbikes?|motorcycles?|mopeds?|scooters?' },
  { kind: 'bicycle', size: 0.6, words: 'bicycles?|bikes?|tricycles?' },
  { kind: 'boat', size: 0.6, words: '(?<!(?:gravy|sauce) )boats?|rowboats?|dinghy|dinghies|canoes?|kayaks?|rafts?' },
  { kind: 'ship', size: 1.6, words: 'ships?|ferry|ferries|yachts?|trawlers?|tugboats?|submarines?' },
  { kind: 'wardrobe', size: 1.1, words: 'wardrobes?|cupboards?|bookcases?|bookshelf|bookshelves|grandfather clocks?|fridges?|refrigerators?|freezers?|vending machines?|cash machines?|atms?|(?:tele)?phone (?:box|boxes|booths?)' },
  { kind: 'piano', size: 0.7, words: 'pianos?' },
  { kind: 'chair', size: 0.5, words: 'chairs?|armchairs?|wheelchairs?|sofas?|couch(?:es)?|settees?' },
  { kind: 'table', size: 0.45, words: 'tables?|desks?|workbench(?:es)?' },
];

const KIND_PATTERNS = KINDS.map((k) => ({
  kind: k.kind,
  size: k.size,
  re: new RegExp(`(?:^| )(?:${[k.words, k.models, k.general].filter(Boolean).join('|')})$`),
  model: k.models ? new RegExp(`(?:^| )(?:${k.models})$`) : null,
  general: k.general ? new RegExp(`(?:^| )(?:${k.general})$`) : null,
}));

/**
 * Words in what a name is about that make it a small thing: a toy car, a paper boat, a car-shaped cake. Only its head
 * is read for them, so "a car with a logo on the door" or "a car full of paper" is still a car; "model" is not one of
 * them ("a late-model sedan" is a car).
 */
const SMALL_HEAD =
  /\b(?:toys?|toy ?like|scale models?|miniatures?|replicas?|cut ?outs?|cardboard|paper|origami|key ?rings?|badges?|stickers?|drawings?|pictures?|photos?|photographs?|posters?|paintings?|prints?|icons?|logos?|figurines?|ornaments?|matchbox|die ?cast|remote ?control(?:led)?|wind ?up|lego|tiny|cakes?|shaped|balloons?|inflatable|souvenirs?|magnets?|maps?|diagrams?|sketch(?:es)?)\b/;
/** A small copy of one, said anywhere in the first clause: a model of a bus, a ship in a bottle, a photo of the car. */
const SMALL_COPY = /\b(?:in an? (?:glass )?bottle|(?:models?|replicas?|miniatures?|toys?|pictures?|photos?|photographs?|drawings?|paintings?|posters?|maps?|diagrams?|sketch(?:es)?) of)\b/;

/** Where the thing a name is about ends: its first clause, then the words that start what it is with, on, in or near. */
const CLAUSE_END = /[.;:,()[\]!?"\u201c\u201d]/;
const HEAD_END =
  /\b(?:with|of|on|in|at|from|for|by|near|under|beside|behind|inside|outside|across|along|against|into|onto|over|through|holding|carrying|full|filled|loaded|and|or|that|which|where|while|whose|as|to|like|than)\b/;

/** Lower case, accents, possessives and hyphens gone, a spaced dash made a comma (it ends a clause). */
const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s[-\u2013\u2014]+\s/g, ', ')
    .replace(/['\u2019]s\b/g, '')
    .replace(/-/g, ' ')
    .replace(/[^a-z0-9 .;:,()[\]!?"\u201c\u201d]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The words a name or a description is about: its first clause up to "with", "of", "on"…, without trailing participles ("parked", "lying"). */
function headOf(clause: string): string {
  const words = clause.split(HEAD_END)[0]!.trim().split(' ').filter(Boolean);
  while (words.length > 1 && /(?:ed|ing)$/.test(words[words.length - 1]!)) words.pop();
  return words.join(' ');
}

/**
 * The large kind a prop is, by what its words call it: the first of the texts (a name, then a description) whose
 * first clause is about a vehicle or another large object ("the abandoned Bell 206 JetRanger", "a dark blue estate
 * car parked by the fence"). Null for a hand-held object, a part of one ("car keys", "a bus ticket", "a helicopter's
 * rotor blade"), a thing near one ("a GPS unit from the getaway car") and a small copy of one ("a toy car", "a model
 * of a bus", "a ship in a bottle"): a text that calls it small ends the search.
 */
export function largeKindOf(...texts: (string | null | undefined)[]): LargeKind | null {
  const d = decisive(texts);
  return d ? { kind: d.hit.kind, size: d.hit.size } : null;
}

/**
 * What a large prop is drawn as, in the plain word, where its words give only a make or a model: "the abandoned Bell
 * 206 JetRanger" is a helicopter (painted from those words alone, it came out a car), so a redraw of it is told so.
 * Null where its words say what it is (a fridge, an estate car), and for anything that is no large object.
 */
export function drawnAsOf(...texts: (string | null | undefined)[]): string | null {
  const d = decisive(texts);
  return d?.hit.model?.test(d.head) ? d.hit.kind : null;
}

/**
 * The first text that decides (largeKindOf): the large kind its head names, with that head; null where it calls it
 * small or none does. A head that names only a "vehicle" decides where no later text names what it is.
 */
function decisive(texts: readonly (string | null | undefined)[]): { hit: (typeof KIND_PATTERNS)[number]; head: string } | null {
  let general: { hit: (typeof KIND_PATTERNS)[number]; head: string } | null = null;
  for (const text of texts) {
    const clause = plain(text ?? '').split(CLAUSE_END)[0]!.trim();
    if (!clause) continue;
    const head = headOf(clause);
    if (SMALL_COPY.test(clause) || SMALL_HEAD.test(head)) return null;
    const hit = KIND_PATTERNS.find((k) => k.re.test(head));
    if (hit?.general?.test(head)) general ??= { hit, head };
    else if (hit) return { hit, head };
  }
  return general;
}

/**
 * What the contact-sheet review's redraw of a large prop is told it is (PILOT-FIX-5a): its picture is painted from its
 * description alone, which may name only a make or a model, so the redraw is given its name and, for a make or a
 * model, the plain word (`the object is "The abandoned Bell 206 JetRanger", a helicopter`). Null for anything that is
 * no large object.
 */
export function largePropNote(name: string, description: string): string | null {
  if (!largeKindOf(name, description)) return null;
  const as = drawnAsOf(name, description);
  return `the object is "${name.trim()}"${as ? `, ${withArticle(as)}` : ''}`;
}

/** The sprites of a plan's large objects (a vehicle, a big piece of furniture): they stand on the floor, behind the people. */
export function largeSprites(plan: Pick<CastPlan, 'props'> | null | undefined): Set<string> {
  return new Set((plan?.props ?? []).filter((p) => p.large).map((p) => spritePath.prop(p.key)));
}

/** A scene's large objects (their sprites) and the tallest they may be (a share of the frame). */
export interface LargeProps {
  sprites: ReadonlySet<string>;
  maxHeight: number;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * A large object on the floor: every key with its bottom on the floor line, upright and at its full size (no key
 * scales it down), no arc and no bounce, and drawn behind the people (they stand in front of it, so it never covers a
 * face). A resting one stands where its last key puts it from its first key's time; one on the move drives or is
 * pushed along the ground (never dropped, thrown or carried).
 */
export function onTheFloor(prop: StageProp, floorY: number = FLOOR_Y): StageProp {
  const y = round3(floorY - prop.height / 2);
  const last = prop.keys[prop.keys.length - 1]!;
  const path = (prop.placement ?? 'rests') === 'rests' ? [last] : prop.keys;
  const moves = path.some((k) => Math.abs(k.x - path[0]!.x) > 0.001);
  const keys = moves ? path.map((k) => ({ atMs: k.atMs, x: k.x, y, rotation: 0 })) : [{ atMs: prop.keys[0]!.atMs, x: last.x, y, rotation: 0 }];
  // Never carried on a plank or a scale pan (attachTo), never bouncing in.
  return { id: prop.id, sprite: prop.sprite, height: prop.height, keys, arc: 0, ...(moves ? { landing: 'none' as const } : {}), zIndex: Math.min(prop.zIndex, 9), placement: moves ? 'moves' : 'rests' };
}
