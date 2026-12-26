import type { RenderStageParams, StageProp } from '@docengine/core';
import { withArticle } from '../visual-policy.ts';
import type { SpriteAspect } from './motion.ts';
import { FLOOR_Y, FRAME_ASPECT, flies } from './rules.ts';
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
 * rests on the floor or the ground (never on a table, never carried or thrown) and is drawn behind the people, never in
 * front of their faces. The one thing a large object does off the ground is fly, where it is an aircraft and its set
 * shows open sky (KI-802, flight.ts): everything here leaves a prop placed in the air alone.
 *
 * A tall thing that stands on the ground is one too (ACT-1, KI-843): a ladder 1.5, a stepladder 0.9, a lamp post or a
 * flagpole 1.6, an easel or a coat stand 1. Story 1's "long ladder", a hand-held object to the art director, was cut
 * to the hand-held cap, half the robber's height beside it, and read as a toy; code now sizes it by its kind, whatever
 * size the art director gave it (direction.ts), so it stands taller than the man who climbs down it.
 *
 * Some things have a size of their own and are none of these (KI-981, SURFACE-5): a safe, a statue, a horse. They have
 * a list apart (sizeOnlyOf), read for a size and for nothing else: what flies, what a place's picture has in it and
 * which drawing stands in for which (places.ts, set-vehicles.ts, kinds.ts) know the large kinds only.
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
 * checks each prop against its name on a props sheet of its own. 3 (KI-802): an aircraft may be staged in flight
 * (placement "flies"), the art director casts it for the shots that show it in the air and keeps a vehicle the story
 * moves out of its set's picture, the judge takes one in the open sky as flying, and the review says which way it faces.
 * 4 (KI-803): a set painted with a vehicle the story casts is staged in a picture of the place without it, and the
 * choreographer is told the vehicle is its prop there: an answer staged before that leaves the prop out of the place.
 */
export const SCALE_PROMPT_SUFFIX = 'scale-4';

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
/** The words before "balloon" that make it one people ride in or moor over a town, never a toy (the head's own small words would call it one). */
const BIG_BALLOON = 'hot air|montgolfier|barrage|observation|passenger';

/** Makers of cars, by names that say nothing else (KI-981): no "ford" of a river, no "jaguar" and no "bell". */
export const CAR_MAKES =
  'nissan|datsun|toyota|honda|mazda|mitsubishi|subaru|isuzu|volvo|saab|bmw|audi|mercedes?|volkswagen|renault' +
  '|peugeot|citroen|fiat|lancia|skoda|opel|vauxhall|bentley|porsche|ferrari|buick|chevrolet|cadillac|lada';
/** Cars by their model alone, as story 2's Tokyo of 1968 has them (KI-981): no word of "Nissan Cedric" says "car". */
const CAR_MODELS =
  '(?:(?:nissan|datsun) (?:cedric|skyline|bluebird)|(?:toyota )?corolla|toyota (?:crown|corona)|prince gloria)s?' +
  '(?: [a-z]{0,3}[0-9]+[a-z]*)?';
/**
 * A saloon that is a car (KI-981): one with its doors, its make or its colour said, for a saloon is also a bar. Between
 * a colour and the word stands nothing but what says how a car is: the "White Elephant saloon" is a bar.
 */
const CAR_SALOON =
  `(?:(?:two|four|five|[245]) doors?(?: \\w+){0,3}|(?:${CAR_MAKES}|ford|jaguar)(?: \\w+){0,2}` +
  '|(?:black|white|gr[ae]y|silver|red|green|blue|yellow|orange|brown|cream|beige|navy|maroon)' +
  '(?: (?:and|small|big|large|old|new|shiny|family|sports?|luxury|japanese|american|[0-9]\\w*))*) saloons?';

const KINDS: readonly (LargeKind & { words: string; models?: string; general?: string; things?: readonly (readonly [thing: string, words: string])[]; any?: string })[] = [
  { kind: 'helicopter', size: 1.5, words: 'helicopters?|gyrocopters?|autogyros?|air ambulances?', models: 'jet ?rangers?|long ?rangers?' },
  { kind: 'aeroplane', size: 1.6, words: "aeroplanes?|airplanes?|aircraft|airliners?|biplanes?|monoplanes?|triplanes?|seaplanes?|jetliners?|(?:fighter|private|jumbo|passenger|business|cargo|military|executive) jets?|(?<!(?:carpenter'?s?|hand|block|jack|smoothing|wood|bench|flat|picture|same|inclined|vertical|horizontal|focal) )planes?" },
  { kind: 'airship', size: 1.6, words: 'airships?|zeppelins?|blimps?|dirigibles?' },
  { kind: 'hot-air balloon', size: 1.6, words: `(?:${BIG_BALLOON}) balloons?|montgolfieres?` },
  {
    kind: 'van',
    size: 1.1,
    words: 'vans?|minivans?|minibus(?:es)?|camper ?vans?|campers?|ambulances?|pick ?ups?(?: trucks?)?|fork ?lifts?(?: trucks?)?',
    things: [
      ['van', 'vans?|minivans?|camper ?vans?|campers?'],
      ['minibus', 'minibus(?:es)?'],
      ['ambulance', 'ambulances?'],
      ['pickup', 'pick ?ups?(?: trucks?)?'],
      ['forklift', 'fork ?lifts?(?: trucks?)?'],
    ],
  },
  { kind: 'cart', size: 0.6, words: 'carts?|handcarts?|pushcarts?|wheelbarrows?|trolleys?|(?<!station )wagons?|prams?|pushchairs?|strollers?|buggy|buggies|(?:hand|sack) trucks?' },
  {
    kind: 'bus or lorry',
    size: 1.6,
    words: 'bus(?:es)?|coach(?:es)?|double ?deckers?|trams?|street ?cars?|tram ?cars?|trolleybus(?:es)?|lorry|lorries|trucks?|tractors?|fire engines?|bulldozers?|diggers?|excavators?|trains?|locomotives?|motorhomes?|stagecoach(?:es)?',
    things: [
      ['bus', 'bus(?:es)?|coach(?:es)?|double ?deckers?|trolleybus(?:es)?'],
      ['fire engine', 'fire (?:engines?|trucks?)'],
      ['lorry', 'lorry|lorries|trucks?'],
      ['tram', 'trams?|street ?cars?|tram ?cars?'],
      ['tractor', 'tractors?'],
      ['digger', 'bulldozers?|diggers?|excavators?'],
      ['train', 'trains?|locomotives?'],
      ['motorhome', 'motorhomes?'],
      ['stagecoach', 'stagecoach(?:es)?'],
    ],
  },
  { kind: 'car', size: 0.8, words: '(?<!(?:cable|dining|railway|rail|box|freight|sleeping|restaurant|buffet|goods|tank|side|bumper) )cars?|automobiles?|sedans?|hatchbacks?|coupes?|suvs?|jeeps?|taxis?|taxicabs?|limousines?|limos?|4x4s?|station wagons?|' + CAR_SALOON, models: CAR_MODELS, general: 'vehicles?' },
  { kind: 'motorbike', size: 0.6, words: 'motorbikes?|motorcycles?|mopeds?|scooters?' },
  { kind: 'bicycle', size: 0.6, words: 'bicycles?|bikes?|tricycles?' },
  {
    kind: 'boat',
    size: 0.6,
    words: '(?<!(?:gravy|sauce) )boats?|rowboats?|speedboats?|motorboats?|sailboats?|lifeboats?|powerboats?|dinghy|dinghies|barges?|canoes?|kayaks?|rafts?',
    things: [
      ['lifeboat', 'lifeboats?'],
      ['motorboat', 'speedboats?|motorboats?|powerboats?'],
      ['rowing boat', 'rowboats?|row(?:ing)? boats?|dinghy|dinghies'],
      ['sailing boat', 'sailboats?|sail(?:ing)? boats?'],
      ['barge', 'barges?'],
      ['canoe', 'canoes?|kayaks?'],
      ['raft', 'rafts?'],
      ['boat', '(?<!(?:gravy|sauce) )boats?'],
    ],
    any: 'boat',
  },
  {
    kind: 'ship',
    size: 1.6,
    // A steamer is a ship but for the kitchen's and the laundry's.
    words:
      'ships?|steamships?|(?<!(?:rice|bamboo|food|vegetable|fish|egg|milk|dumpling|kitchen|electric|clothes|garment' +
      '|fabric|carpet|hand|metal) )steamers?|ferry|ferries|yachts?|trawlers?|tugboats?|submarines?',
    things: [
      ['ship', 'ships?'],
      ['steamer', 'steamships?|steamers?'],
      ['ferry', 'ferry|ferries'],
      ['yacht', 'yachts?'],
      ['trawler', 'trawlers?'],
      ['tugboat', 'tugboats?'],
      ['submarine', 'submarines?'],
    ],
    any: 'ship',
  },
  { kind: 'wardrobe', size: 1.1, words: 'wardrobes?|cupboards?|bookcases?|bookshelf|bookshelves|grandfather clocks?|fridges?|refrigerators?|freezers?|vending machines?|cash machines?|atms?|(?:tele)?phone (?:box|boxes|booths?)' },
  { kind: 'piano', size: 0.7, words: 'pianos?' },
  { kind: 'chair', size: 0.5, words: 'chairs?|armchairs?|wheelchairs?|sofas?|couch(?:es)?|settees?' },
  { kind: 'table', size: 0.45, words: 'tables?|desks?|workbench(?:es)?' },
  // Tall things that stand on the ground (ACT-1, KI-843): a stepladder before a ladder; a rope ladder hangs, and is
  // left as the art director sizes it.
  { kind: 'stepladder', size: 0.9, words: 'step ?ladders?' },
  { kind: 'ladder', size: 1.5, words: '(?<!rope )ladders?' },
  { kind: 'lamp post', size: 1.6, words: 'lamp ?posts?|street ?lamps?' },
  { kind: 'flagpole', size: 1.6, words: 'flag ?poles?|flagstaffs?' },
  { kind: 'easel', size: 1, words: 'easels?|coat ?stands?|hat ?stands?' },
];

/** Each large kind's words as the last words of a phrase (`re`); its makes and models, and "vehicle", apart; the things it covers, each by its own words. */
export const KIND_PATTERNS = KINDS.map((k) => ({
  kind: k.kind,
  size: k.size,
  re: new RegExp(`(?:^| )(?:${[k.words, k.models, k.general].filter(Boolean).join('|')})$`),
  model: k.models ? new RegExp(`(?:^| )(?:${k.models})$`) : null,
  general: k.general ? new RegExp(`(?:^| )(?:${k.general})$`) : null,
  things: (k.things ?? []).map(([thing, words]) => ({ thing, re: new RegExp(`(?:^| )(?:${words})$`) })),
  any: k.any ?? null,
}));

/**
 * The thing a phrase that ends in a large kind's words names (KI-803): a train and a fire engine are both a "bus or
 * lorry" for their size, and a platform painted with a train has no fire engine on it. The kind itself where it is one
 * thing (a helicopter, a car), and for a make or a model.
 */
export function thingOf(kind: string, phrase: string): string {
  return KIND_PATTERNS.find((k) => k.kind === kind)?.things.find((t) => t.re.test(phrase))?.thing ?? kind;
}

/**
 * Whether a thing is its kind's word for any of them (KI-803): "a boat", "a fishing boat" or "a ship" may be a lifeboat
 * or a ferry, so words that name one so do not say which it is. A "truck" is a lorry; a fire truck is a fire engine.
 */
export const anyThing = (kind: string, thing: string): boolean => KIND_PATTERNS.find((k) => k.kind === kind)?.any === thing;

/**
 * Words in what a name is about that make it a small thing: a toy car, a paper boat, a car-shaped cake. Only its head
 * is read for them, so "a car with a logo on the door" or "a car full of paper" is still a car; "model" is not one of
 * them ("a late-model sedan" is a car). A balloon is one unless it is the kind people ride in (BIG_BALLOON).
 */
export const SMALL_HEAD =
  /\b(?:toys?|toy ?like|scale models?|miniatures?|replicas?|cut ?outs?|cardboard|paper|origami|key ?rings?|badges?|stickers?|drawings?|pictures?|photos?|photographs?|posters?|paintings?|prints?|icons?|logos?|figurines?|ornaments?|matchbox|die ?cast|remote ?control(?:led)?|wind ?up|lego|tiny|cakes?|shaped|(?<!(?:hot air|gas|montgolfier|barrage|observation|passenger) )balloons?|inflatable|souvenirs?|magnets?|maps?|diagrams?|sketch(?:es)?)\b/;
/** A small copy of one, said anywhere in the first clause: a model of a bus, a ship in a bottle, a photo of the car. */
const SMALL_COPY = /\b(?:in an? (?:glass )?bottle|(?:models?|replicas?|miniatures?|toys?|pictures?|photos?|photographs?|drawings?|paintings?|posters?|maps?|diagrams?|sketch(?:es)?) of)\b/;

/** Where the thing a name is about ends: its first clause, then the words that start what it is with, on, in or near. */
const CLAUSE_END = /[.;:,()[\]!?"\u201c\u201d]/;
const HEAD_WORDS = 'with|of|on|in|at|from|for|by|near|under|beside|behind|inside|outside|across|along|against|into|onto|over|through|holding|carrying|full|filled|loaded|and|or|that|which|where|while|whose|as|to|like|than';
export const HEAD_END = new RegExp(`\\b(?:${HEAD_WORDS})\\b`, 'g');

/** Words that say what a thing is like and never what it is: its colour, its size, its number, how it is. */
const DESCRIBES = new Set(
  [
    'a an the and single one two three four five six seven eight nine ten several some many',
    'black white grey gray red green blue yellow orange brown pink purple navy beige cream golden',
    'big small little large huge giant tiny tall short long wide narrow thick thin high low heavy',
    'old new young ancient antique vintage modern rusty dusty dirty shiny dark pale bright plain simple',
    'broken torn worn bent open shut closed empty full flat round square stolen lost fake real hidden secret',
    // The first word of two that describe together: "built in", "walk through", "stop and search".
    'built walk drive see pull push stop search smash hit',
  ].flatMap((x) => x.split(' ')),
);
/** What a thing is made of: it describes where another word follows it ("a glass and steel door"). */
const MATERIAL = new Set(
  'glass steel wood wooden iron gold silver metal brass bronze copper leather stone marble plastic diamond'.split(' '),
);
const describes = (word: string): boolean => DESCRIBES.has(word) || /^(?:\w{4,}ed|\d+)$/.test(word);
const lowerWords = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
/** Whether some words name no thing at all, only what one is like ("Black", "the two old"). */
export const onlyDescribes = (text: string): boolean => lowerWords(text).every(describes);
/** The words and signs that may stand inside a thing's name, where no other thing starts after them. */
const MAY_JOIN = /^(?:and|in|on|through|full|[,(])$/i;
const NEXT_THING = /^\s*(?:$|(?:an?|the|his|her|their|its)\b)/i;

/**
 * What a phrase says before the first of `ends` (a global pattern) that comes after a thing (KI-981). "Black and white
 * photograph" and "built in safe" were cut at their "and" and "in" with nothing named yet, and a picture of "a single
 * Black" was ordered. So such a word ends nothing where only describing words stand before it, unless the next thing
 * starts after it ("old and grey in the van"); nor does an "and" between two words that describe one ("police blue and
 * white tape", "a glass and steel door").
 */
export function beforeEnd(phrase: string, ends: RegExp): string {
  const both = (w: string | undefined) => !!w && (describes(w) || MATERIAL.has(w));
  for (const m of phrase.matchAll(ends)) {
    const before = phrase.slice(0, m.index);
    const after = phrase.slice(m.index + m[0].length);
    const word = m[0].trim();
    // Nothing stands before it: the phrase starts with a where, or with "full" ("a full bottle of milk" is a bottle).
    if (!before.trim() && !/^full$/i.test(word)) return before;
    if (!MAY_JOIN.test(word) || NEXT_THING.test(after)) return before;
    if (onlyDescribes(before)) continue;
    const next = lowerWords(after);
    const pair = /^and$/i.test(word) && next.length > 1 && both(lowerWords(before).at(-1)) && both(next[0]);
    if (!pair) return before;
  }
  return phrase;
}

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
  const words = beforeEnd(clause, HEAD_END).trim().split(' ').filter(Boolean);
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

/** The thing a large prop is (thingOf), by the same words as its kind (largeKindOf); null for anything that is no large object. */
export function largeThingOf(...texts: (string | null | undefined)[]): string | null {
  const d = decisive(texts);
  return d ? thingOf(d.hit.kind, d.head) : null;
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

/** Words that end in one of these nouns, one or several of it ("cup": a cup, two paper cups); "_" joins two words. */
export const endsIn = (...nouns: string[]): RegExp =>
  new RegExp(`(?:^| )(?:${nouns.join(' ').replaceAll(' ', '|').replaceAll('_', ' ')})(?:s|(?<=[hsx])es)?$`);

/** Words that end a thing's name by saying how it is left: "a safe left open", "the crate standing". */
const LEFT_SO = new Set(
  [
    'parked standing lying resting hanging leaning sitting waiting running idling turning turned flashing blinking',
    'left held carried placed stacked piled opened open closed shut ajar blown pinned tied moored mounted propped',
    'abandoned covered wrapped packed upright alone together nearby there up down away off apart outdoors indoors',
  ].flatMap((x) => x.split(' ')),
);
/** More words that say where a thing is or what is on it than HEAD_END's: "a rope ladder down the wall". */
const HEAD_MORE = new RegExp(
  ' (?:(?:down|up|off|around|round) (?:the|an?|his|her|their|its)|without|within|above|below|beneath|between|before' +
    '|after|during|upon|towards?|held (?:by|up)|showing|depicting|saying)\\b',
);
/** Words for some of a thing, never the thing: "a pair of windows" is windows, "part of the wall" a wall. */
const SOME_OF = new RegExp(
  '^(?:(?:an?|the|\\w+) )?(?:pair|set|row|line|series|couple|number|group|herd|flock|stack|pile|heap|bundle|bunch' +
    '|part|piece|section|corner|side|detail|close ?up)s? of (?=\\w)',
);
/** Many of a thing together, as large as they are many: no size of the one is theirs ("a tall pile of coins"). */
const MANY_OF = /^(?:\w+ ){0,3}(?:row|line|group|herd|flock|stack|pile|heap|tower|mountain)s? of \w/;
/** Words in quotes: a sign's or a title's, never what the thing is ("a painting 'Poppy Flowers'"). */
const QUOTED = /(^|[\s(])(?:'[^']*'|"[^"]*"|\u2018[^\u2019]*\u2019|\u201c[^\u201d]*\u201d)(?=$|[\s,.;:)])/g;

/**
 * The words a thing's name is made of, the last of them its noun (KI-981): "Stolen window grille from the bank, bent"
 * is stolen, window, grille, and "a pair of old windows" is old, windows. Read as a large kind's name is, but for a
 * noun that ends as a doing word does ("a painting"), which stays: only a word that says how the thing is left goes.
 */
export function thingHead(name: string): string[] {
  const said = plain(name.replace(QUOTED, '$1')) || plain(name);
  const clauses = said.split(CLAUSE_END).map((c) => c.trim()).filter(Boolean);
  // The comma of "a big, white safe" ends no name: nothing is named before it.
  const from = clauses.findIndex((c) => !onlyDescribes(c));
  const first = clauses.slice(0, Math.max(from, 0) + 1).join(' ');
  const clause = first.replace(SOME_OF, '');
  const words = (beforeEnd(clause, HEAD_END).split(HEAD_MORE)[0]!.trim() || clause).split(' ').filter(Boolean);
  while (words.length > 1 && /^(?:an?|the)$/.test(words[0]!)) words.shift();
  while (words.length > 1 && (LEFT_SO.has(words.at(-1)!) || /^\d+$/.test(words.at(-1)!))) words.pop();
  return words;
}

/** A thing with a size of its own (KI-981). `large`: it stands on the floor behind the people; else it is carried. */
export interface ThingSize extends LargeKind {
  large: boolean;
}

/**
 * The sizes of things that are no large kind (KI-981, SURFACE-5), each by the words that end its name, against an
 * adult. The art director is told that a prop is something a character can hold, and code cut whatever it gave to 0.6
 * of a person: a statue, a vault or a horse stood knee-high beside the people. `carried`: people do carry one, so it is
 * no large object, which nobody may hold. A list of sizes only, never part of KINDS: a horse in a yard's words is no
 * vehicle painted there. A bare "tank" holds water; a military one says so.
 */
const SIZES: readonly { kind: string; size: number; words: RegExp; carried?: true }[] = [
  { kind: 'display case', size: 1, words: endsIn('display_case display_cabinet museum_case exhibition_case vitrine') },
  { kind: 'statue', size: 1.1, words: endsIn('statue') },
  { kind: 'filing cabinet', size: 0.75, words: endsIn('filing_cabinet file_cabinet') },
  { kind: 'server rack', size: 1.1, words: endsIn('server_rack server_cabinet') },
  { kind: 'safe', size: 0.5, words: endsIn('safe') },
  { kind: 'vault', size: 0.9, words: endsIn('vault') },
  { kind: 'bed', size: 0.45, words: endsIn('bed') },
  { kind: 'coffin', size: 0.35, words: endsIn('coffin'), carried: true },
  { kind: 'barrel', size: 0.5, words: endsIn('barrel'), carried: true },
  { kind: 'crate', size: 0.5, words: endsIn('crate'), carried: true },
  { kind: 'counter', size: 0.6, words: endsIn('counter') },
  { kind: 'cannon', size: 0.55, words: endsIn('cannon') },
  {
    kind: 'military tank',
    size: 1.3,
    words: endsIn('(?:military|army|battle|war|armou?red|panzer|sherman|tiger|soviet|russian|german)_tank panzer'),
  },
  { kind: 'tent', size: 1, words: endsIn('tent') },
  { kind: 'tree', size: 1.6, words: endsIn('tree') },
  {
    kind: 'railway carriage',
    size: 1.6,
    words: endsIn('(?:railway|railroad|rail|train|subway|metro|tube|sleeping|dining|passenger)_(?:carriage|car)'),
  },
  { kind: 'cat', size: 0.15, words: endsIn('cat'), carried: true },
  { kind: 'dog', size: 0.35, words: endsIn('dog') },
  { kind: 'sheep', size: 0.5, words: endsIn('sheep') },
  { kind: 'cow', size: 0.85, words: endsIn('cow') },
  { kind: 'horse', size: 1, words: endsIn('horse') },
  { kind: 'emu', size: 1, words: endsIn('emu') },
  { kind: 'bear', size: 1, words: endsIn('bear') },
  { kind: 'elephant', size: 1.6, words: endsIn('elephant') },
];
/** The same words for another thing: a water cannon, a step counter, a hot dog, a gun barrel. Its size is not known. */
const OTHER_THING = endsIn(
  '(?:water|confetti|snow|shirt|glitter|foam)_cannon pole_vault oxygen_tent',
  '(?:geiger|step|coin|note|banknote|money|cash|card|bead|calorie)_counter',
  '(?:gummy|gummi)_bear (?:hot|corn|chilli)_dog (?:rocking|hobby|clothes|sea|pommel|vaulting|chess)_horse',
  '(?:family|shoe|decision|coat|hat|bonsai|christmas|cat)_tree (?:egg|milk|beer|bottle|wine|fruit)_crate',
  '(?:flower|river|sea|lake|truck|seed|nail|dog|cat|pet)_bed (?:gun|rifle|pistol|shotgun|cannon)_barrel',
  // An animal in another matter is an ornament or a toy ("a carved wooden horse").
  '(?:wooden|carved|porcelain|china|chocolate|glass|stuffed|cuddly|plush|teddy|dala|bronze|golden)_(?:\\w+_)?' +
    '(?:cat|dog|cow|sheep|horse|emu|bear|elephant)',
);
/** A thing said to be a small one, beside a small copy (SMALL_HEAD): the list's size is a full-sized one's. */
const SMALL_ONE = /\b(?:small|little|mini|baby|table ?top|desk ?top|pocket)\b/;
/** Said to be in somebody's hands or carried; "held up by ropes" and "held together with hoops" say no such thing. */
const IN_HANDS = new RegExp(
  '\\b(?:hand ?held|held(?! (?:up|together|shut|closed|open|down|in place))|carried|(?:hand|pocket|palm) ?sized?' +
    '|in (?:his|her|their|one|both|the|a|its) hands?)\\b',
);
/** Said of the whole of a thing that somebody carries it: only this counts for one that stands by itself. */
const CARRIED_WHOLE =
  /\b(?:hand ?held|held (?:in|between|under) (?:\w+ ){0,2}(?:hands?|arms?)|carried|(?:hand|pocket|palm) ?sized?)\b/;
/** A part of a description that tells of something the thing has: "a statue with a sword in his hand". */
const WHAT_IT_HAS = new RegExp(`${CLAUSE_END.source}|\\b(?:with|holding|carrying|wearing|whose|while)\\b`);
/** Figures of people, which have hands of their own as a statue has. */
const FIGURE = endsIn('sculpture robot mannequin dummy scarecrow snowman');
/** Whether a thing stands by itself, by its noun: one of SIZES that nobody carries, or a figure. */
const standsItself = (head: string): boolean =>
  FIGURE.test(head) || SIZES.some((s) => !s.carried && s.words.test(head));
/**
 * Whether a text says that somebody holds the thing it is about. A statue of a general with a sword in his hand, a
 * horse with a bucket carried on its back and a bear with a fish in its hands were taken for things people hold, and
 * cut to half a person: what stands by itself is held only where the words say so of the whole of it.
 */
function saysHeld(text: string, itself: boolean): boolean {
  if (!itself) return IN_HANDS.test(plain(text));
  const isIt = (words: string) => standsItself(thingHead(words).join(' '));
  return plain(text).split(WHAT_IT_HAS).some((part) => {
    const said = CARRIED_WHOLE.exec(part);
    if (!said) return false;
    const before = part.slice(0, said.index).trim();
    const after = part.slice(said.index + said[0].length).trim();
    // "A statue held in both hands"; ", carried by two men"; "a hand-held statue", but never "a hand-held lamp".
    if (!onlyDescribes(before)) return isIt(before);
    return !after || /^(?:and|by|in|on|to|under|through|across|off|away|out|up)\b/.test(after) || isIt(after);
  });
}
/** Small things people hold: one said to be 0.7 of a person tall or more is a slip, and is as small as any. */
const SMALL_THING = endsIn(
  'cup mug glass bottle can jar plate bowl spoon fork knife knive phone telephone smartphone key coin (?<!boxing_)ring',
  'necklace bracelet watch stopwatch wallet purse letter envelope note banknote card ticket book notebook newspaper',
  'magazine folder passport photo photograph pen pencil brush torch flashlight radio pistol revolver grenade hammer',
  'screwdriver spanner wrench plier headphone headset hat cap glove mask shoe apple egg sandwich cigar cigarette',
  'lighter badge medal stamp gavel candle laptop calculator',
);
/** Things people hold that may be as tall as they are: never a large object, which nobody may hold. */
const HELD_THING = endsIn(
  'umbrella broom mop gun rifle shotgun musket spear sword stick cane staff oar paddle rake shovel spade axe pitchfork',
  'scythe rod flag banner placard guitar violin cello crutch ski racket bat crowbar sledgehammer chainsaw bag sack',
  'suitcase briefcase backpack parcel package hose painting portrait picture frame coat carpet rug',
  // What a museum's thief carries off is one of these too, and so is what the police come in with: a "stolen canvas"
  // the plan made 0.8 tall was a large object, on the floor behind the people, where nobody may take it.
  'canvas masterpiece engraving etching watercolou?r tapestry cheque shield battering_ram holdall rucksack stretcher',
  'surfboard snowboard skateboard pickaxe bolt_cutter blanket mattress trombone tuba saxophone',
  // What hangs, flies or lies flat: a large object stands on the floor behind the people.
  'rope rope_ladder cable chain wire hook net parachute kite drone balloon bird curtain poster map lantern chandelier',
  'wall_clock',
);

/**
 * Whether somebody holds a thing, by its words (KI-981). SMALL: a thing of the hand, by its noun. HELD: any other.
 * Null: nobody does.
 */
export function inTheHand(name: string, description?: string | null): 'SMALL' | 'HELD' | null {
  const head = MANY_OF.test(plain(name)) ? '' : thingHead(name).join(' ');
  if (SMALL_THING.test(head)) return 'SMALL';
  const itself = standsItself(head) || /\bsuits? of armou?r\b/.test(plain(name));
  return HELD_THING.test(head) || saysHeld(`${name}. ${description ?? ''}`, itself) ? 'HELD' : null;
}

/**
 * The size of a thing that is no large kind, by the first of its texts whose first words name one of SIZES (KI-981).
 * Null where none does, and where any of them names another thing by the same word ("a water cannon"), a small one, a
 * copy or many together, or says that somebody holds it (saysHeld): the size it was planned at says more.
 */
export function sizeOnlyOf(...texts: (string | null | undefined)[]): ThingSize | null {
  const said = texts.filter((t): t is string => !!t?.trim());
  const heads = said.map((t) => thingHead(t).join(' '));
  const copy = (t: string) => SMALL_COPY.test(t.split(CLAUSE_END)[0]!);
  if (said.map(plain).some((t) => MANY_OF.test(t) || copy(t))) return null;
  if (heads.some((h) => SMALL_HEAD.test(h) || SMALL_ONE.test(h) || OTHER_THING.test(h))) return null;
  const hit = heads.flatMap((head) => SIZES.find((s) => s.words.test(head)) ?? [])[0];
  if (!hit || said.some((t) => saysHeld(t, !hit.carried))) return null;
  return { kind: hit.kind, size: hit.size, large: !hit.carried };
}

/** The size a thing has whatever it was planned at: its large kind's, else the list's; null: neither knows it. */
export function realSizeOf(...texts: (string | null | undefined)[]): ThingSize | null {
  const kind = largeKindOf(...texts);
  return kind ? { ...kind, large: true } : sizeOnlyOf(...texts);
}

/** Sizes of things in neither list, for likelySizeOf: what is smaller than the rest of HELD_THING, … */
const LIKELY: readonly (readonly [size: number, words: RegExp])[] = [
  [0.15, endsIn('bird hook cheque')],
  [0.25, endsIn('briefcase parcel package lantern drone wire wall_clock (?:evidence|paper|plastic|hand|money)_bag')],
  [0.3, endsIn('rope cable chain net map balloon')],
  // … and what stands on the floor.
  [0.6, endsIn('(?:fuel|gas|oil|petrol|water)_tank gas_(?:cylinder|bottle) (?:floor|standing)_lamp')],
  [0.5, endsIn('drum generator (?:dust|rubbish|litter)_bin dustbin balance_scale water_cannon barrier')],
  [0.45, endsIn('pig goat trunk engine motor tyre tire (?:bed|dust)_sheet (?:washing|clothes)_line')],
  [0.45, HELD_THING],
];

/**
 * About how tall a thing is that code itself adds to a plan (KI-981), by its name; null where nothing is known of it.
 * Nobody has said its size, and at the size of a thing of the hand the promised sledgehammer, suitcase and fuel tank
 * were toys. A size to start from, for things code adds only: whatever the art director states is judged above.
 */
export function likelySizeOf(name: string): number | null {
  const words = thingHead(name);
  const head = words.join(' ');
  // What describes it calls it small ("a toy rifle"); a painting or a poster is a thing of its own size here.
  if (SMALL_HEAD.test(words.slice(0, -1).join(' ')) || SMALL_ONE.test(head)) return null;
  if (SMALL_COPY.test(plain(name))) return null;
  // Several together are as tall as one of them at least ("a row of chairs", "a pile of crates").
  const one = realSizeOf(head)?.size;
  return one ? Math.min(0.6, one) : (LIKELY.find(([, words]) => words.test(head))?.[0] ?? null);
}

/**
 * What the contact-sheet review's redraw of a large prop is told it is (PILOT-FIX-5a): its picture is painted from its
 * description alone, which may name only a make or a model, so the redraw is given its name and, for a make or a
 * model, the plain word (`the object is "The abandoned Bell 206 JetRanger", a helicopter`). Null for anything that is
 * no large object, and for one with its owner's note on it (`asked`): the redraw is told their words, and ours beside
 * them would take them back ("make it a van"; `the object is "Police helicopter"`, KI-980).
 */
export function largePropNote(name: string, description: string, asked: string | null = null): string | null {
  if (asked || !largeKindOf(name, description)) return null;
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
  // Never carried on a plank or a scale pan (attachTo), never bouncing in. It faces as it did (KI-803: the way a
  // helicopter that landed here faced is the place's to keep, and was lost the moment it was stood on the floor), and
  // one on the move turns round where it was set to (a van that sets off the other way from the way it was parked).
  return { id: prop.id, sprite: prop.sprite, height: prop.height, keys, arc: 0, ...(moves ? { landing: 'none' as const } : {}), zIndex: Math.min(prop.zIndex, 9), placement: moves ? 'moves' : 'rests', ...(prop.flip ? { flip: true } : {}), ...(moves && prop.turns?.length ? { turns: prop.turns } : {}) };
}

/** The gap kept between two large objects standing side by side, as a share of the frame's width. */
export const LARGE_GAP = 0.02;
/** How far two large objects may reach into each other before they count as one standing over the other (a share of the frame's width). */
const LARGE_TOUCH = 0.01;

/** Where a large object stands still the whole shot (its one key's x), or null for one on the move. */
const standingAt = (prop: StageProp): number | null => (prop.keys.every((k) => Math.abs(k.x - prop.keys[0]!.x) < 1e-6) ? prop.keys[0]!.x : null);

/**
 * Large objects side by side (SYS-1). All large objects stand on the one floor line, so two of them reaching into each
 * other stand in each other: render 4's two police helicopters, one drawing used twice 0.07 of the frame apart at
 * Sörentorp (SH018) and in the depot's yard (SH019, SH020, SH024), were drawn as one helicopter with two rotor masts
 * and two tails. Where any two of a shot's resting large objects overlap, or one of them stands left of `from` (the
 * right edge of the narrator's corner, which would otherwise move it into the next one), all of them are stood side by
 * side, a small gap between each, left to right as the plan put them, the row centred where the plan centred them and
 * kept between `from` and the frame's right edge; where that cannot hold them all side by side, the plan's last ones
 * are left out (the plan names the one that matters first), as the camera framing its people would show no more than
 * a sliver of them. One on the move (a car driving off) or in the air (KI-802) is left as it is. Each change is noted.
 */
export function largeApart(p: RenderStageParams, aspect: SpriteAspect, large: Pick<LargeProps, 'sprites'>, from = 0): { params: RenderStageParams; notes: string[] } {
  const width = (prop: StageProp) => (prop.height * (aspect(prop.sprite) ?? 1)) / FRAME_ASPECT;
  const resting = p.props.flatMap((prop, order) => {
    const x = large.sprites.has(prop.sprite) && !prop.piece && prop.attachTo === undefined && !flies(prop) ? standingAt(prop) : null;
    return x === null ? [] : [{ prop, order, x, w: width(prop) }];
  });
  if (resting.length < 2) return { params: p, notes: [] };
  const byX = [...resting].sort((a, b) => a.x - b.x || a.order - b.order);
  const overlapping = byX.some((a, i) => byX.slice(i + 1).some((b) => Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2) > LARGE_TOUCH));
  const cornered = byX.some((r) => r.x - r.w / 2 < from - 1e-6);
  if (!overlapping && !cornered) return { params: p, notes: [] };
  const notes: string[] = [];
  // As many as the room right of the corner holds side by side, the plan's first ones.
  const room = 1 - from;
  const kept = [...resting].sort((a, b) => a.order - b.order);
  const rowWidth = (row: readonly { w: number }[]) => row.reduce((sum, r) => sum + r.w, 0) + LARGE_GAP * (row.length - 1);
  while (kept.length > 1 && rowWidth(kept) > room + 1e-9) {
    const out = kept.pop()!;
    notes.push(`prop ${out.prop.id} left out: no room in the frame beside the other large ${kept.length === 1 ? 'object' : 'objects'} (${kept.map((k) => k.prop.id).join(', ')}) for it to stand clear of them${from > 0 ? " and of the narrator's corner" : ''} (two large objects never stand in each other)`);
  }
  const row = kept.sort((a, b) => a.x - b.x || a.order - b.order);
  const total = rowWidth(row);
  const centre = row.reduce((sum, r) => sum + r.x, 0) / row.length;
  // One alone too wide for the room right of the corner stays where the plan put it (the corner's clearing moves it).
  if (row.length === 1 && total > room + 1e-9) {
    const props = p.props.filter((prop) => prop === row[0]!.prop || !resting.some((r) => r.prop === prop));
    return { params: { ...p, props }, notes };
  }
  const left = Math.min(Math.max(centre - total / 2, from), Math.max(from, 1 - total));
  const xs = new Map<string, number>();
  let at = left;
  for (const r of row) {
    xs.set(r.prop.id, Math.round((at + r.w / 2) * 1000) / 1000);
    at += r.w + LARGE_GAP;
  }
  const outIds = new Set(resting.filter((r) => !xs.has(r.prop.id)).map((r) => r.prop.id));
  const props = p.props
    .filter((prop) => !outIds.has(prop.id))
    .map((prop) => {
      const x = xs.get(prop.id);
      if (x === undefined || Math.abs(x - prop.keys[0]!.x) < 1e-6) return prop;
      notes.push(`prop ${prop.id} moved from x ${Math.round(prop.keys[0]!.x * 1000) / 1000} to ${x}: large objects stand side by side, never in each other`);
      return { ...prop, keys: prop.keys.map((k) => ({ ...k, x })) };
    });
  return { params: { ...p, props }, notes };
}

/** Two large objects stand on one ground line where their feet are this close (a share of the frame's height): on two floors of one picture, one above the other, they do not stand in each other. */
export const SAME_LINE = 0.03;

/** A drawing's name, for the notes. */
const nameOf = (sprite: string) => (/([^/]+)\.png$/.exec(sprite)?.[1] ?? sprite).toLowerCase();

/** Where a large object stands in its shot: still the whole shot, or where it comes to rest (a move's last key, inside the frame). */
interface LargeSpot {
  prop: StageProp;
  order: number;
  x: number;
  feet: number;
  w: number;
  stops: boolean;
}

/** Whether two large objects on one ground line reach into each other (`x`: where the first would stand). */
const standsIn = (s: LargeSpot, x: number, q: LargeSpot): boolean =>
  Math.abs(s.feet - q.feet) <= SAME_LINE && Math.min(x + s.w / 2, q.x + q.w / 2) - Math.max(x - s.w / 2, q.x - q.w / 2) > LARGE_TOUCH;

/** Each large object of a shot where it stands, or comes to rest; what flies, rides on a shape or is part of the set is not one. */
function largeSpots(p: RenderStageParams, aspect: SpriteAspect, large: Pick<LargeProps, 'sprites'>): LargeSpot[] {
  return p.props.flatMap((prop, order): LargeSpot[] => {
    if (!large.sprites.has(prop.sprite) || prop.piece || prop.attachTo !== undefined || flies(prop)) return [];
    const last = prop.keys[prop.keys.length - 1]!;
    const stops = standingAt(prop) === null;
    if (stops && !(last.x > 0.02 && last.x < 0.98)) return [];
    const h = prop.height * (last.scale ?? 1);
    return [{ prop, order, x: last.x, feet: last.y + h / 2, w: (h * (aspect(prop.sprite) ?? 1)) / FRAME_ASPECT, stops }];
  });
}

/**
 * Large objects clear of what the place carried on (KI-803). largeApart stands the shot's own staging side by side;
 * the place's objects are carried on after it (prop-cuts.ts objectsKept: one left at a straight cut or after a short
 * cutaway, KI-766, KI-797, and the place's own vehicle wherever its picture has it), and the second review found a
 * helicopter carried on where it was left standing in a van the shot staged there, in that shot and every one after.
 * Each of `fixed` (carried on, or stood where the picture has it) stands where it is; any other large object standing
 * in one of them on its ground line, or coming to rest in one (a van that drives in and stops where the helicopter
 * stands), is moved beside it, the nearest way with room: clear of every other there, wholly in the frame right of
 * `from` (the narrator's corner). One standing still with no room anywhere is left out; one on the move stops where
 * it was staged to, and says so. A carried copy standing in another gives way as the shot's own do, but not to one
 * it was left beside (`together`: both were left so by the shot before, which showed them so): moved or left out at
 * the cut, it would jump or vanish there. What flies is left as it is. Each change is noted.
 */
export function largeClear(
  p: RenderStageParams,
  aspect: SpriteAspect,
  large: Pick<LargeProps, 'sprites'>,
  from: number,
  fixed: ReadonlySet<StageProp>,
  together: (u: StageProp, v: StageProp) => boolean = () => false,
): { params: RenderStageParams; notes: string[] } {
  const spots = largeSpots(p, aspect, large);
  if (!spots.some((s) => fixed.has(s.prop)) || spots.length < 2) return { params: p, notes: [] };
  const placed: LargeSpot[] = [];
  const moving: LargeSpot[] = [];
  for (const s of spots.filter((s) => fixed.has(s.prop))) (placed.some((q) => standsIn(s, s.x, q) && !(fixed.has(q.prop) && together(s.prop, q.prop))) ? moving : placed).push(s);
  moving.push(...spots.filter((s) => !fixed.has(s.prop)));
  const notes: string[] = [];
  const xs = new Map<StageProp, number>();
  const out = new Set<StageProp>();
  for (const s of moving.sort((u, v) => u.order - v.order)) {
    const inIt = placed.filter((q) => standsIn(s, s.x, q));
    if (!inIt.length) {
      placed.push(s);
      continue;
    }
    const fits = (x: number) => x - s.w / 2 >= from - 1e-9 && x + s.w / 2 <= 1 + 1e-9 && !placed.some((q) => standsIn(s, x, q));
    const beside = placed.filter((q) => Math.abs(s.feet - q.feet) <= SAME_LINE).flatMap((q) => [q.x - q.w / 2 - LARGE_GAP - s.w / 2, q.x + q.w / 2 + LARGE_GAP + s.w / 2]);
    const x = beside.filter(fits).sort((u, v) => Math.abs(u - s.x) - Math.abs(v - s.x))[0];
    const names = inIt.map((q) => `${q.prop.id} (${nameOf(q.prop.sprite)})`).join(', ');
    if (x === undefined) {
      if (s.stops) {
        placed.push(s);
        notes.push(`prop ${s.prop.id} (${nameOf(s.prop.sprite)}) stops in ${names} as staged: no room beside ${inIt.length > 1 ? 'them' : 'it'} in the frame (KI-803)`);
      } else {
        out.add(s.prop);
        notes.push(`prop ${s.prop.id} (${nameOf(s.prop.sprite)}) left out: it stood in ${names}, carried on where ${inIt.length > 1 ? 'they were' : 'it was'} left, and the frame has no room beside ${inIt.length > 1 ? 'them' : 'it'} (KI-803)`);
      }
      continue;
    }
    const at = Math.round(x * 1000) / 1000;
    xs.set(s.prop, at);
    placed.push({ ...s, x: at });
    notes.push(`prop ${s.prop.id} (${nameOf(s.prop.sprite)}) ${s.stops ? 'stops' : 'moved from x ' + Math.round(s.x * 1000) / 1000 + ' to'} ${s.stops ? `at x ${at}, not ${Math.round(s.x * 1000) / 1000}` : at}: it ${s.stops ? 'would have stopped' : 'stood'} in ${names}, carried on where ${inIt.length > 1 ? 'they were' : 'it was'} left; large objects stand side by side, never in each other (KI-803)`);
  }
  if (!xs.size && !out.size) return { params: p, notes };
  const props = p.props
    .filter((prop) => !out.has(prop))
    .map((prop) => {
      const x = xs.get(prop);
      if (x === undefined) return prop;
      // Standing still: every key there. On the move: the keys that hold it where it comes to rest.
      const last = prop.keys[prop.keys.length - 1]!.x;
      let run = prop.keys.length - 1;
      while (run > 0 && Math.abs(prop.keys[run - 1]!.x - last) < 1e-6) run--;
      return { ...prop, keys: prop.keys.map((k, i) => (i >= run ? { ...k, x } : k)) };
    });
  return { params: { ...p, props }, notes };
}
