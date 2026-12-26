import { SMALL_HEAD, largeKindOf, onlyDescribes, thingHead, type ThingSize } from './scale.ts';

/**
 * An animal in harness (KI-981, KI-980): an animal and what it pulls or carries are one thing in the picture. A "Horse
 * and cart" was read as far as its "and": the plan was given a lone horse, beside a cart it had drawn already, and
 * nothing said that the cart was gone. Where the art director drew the pair, it was asked for as "a single animal" and
 * nothing else, or, by its other name ("Horse-drawn cart"), as an object with no face and no legs, and a right drawing
 * failed its check. So the pair is known here by its words, whichever of the two stands first, and is drawn, checked
 * and sized as one.
 *
 * Read strictly, for a wrong "yes" adds a horse nobody asked for: the pair is what the words are about, from their
 * first noun on ("a saddle for a horse and cart" is a saddle), both are named, and neither is a toy, a picture or gone.
 */
export interface Harness {
  /** The animal and what it pulls, each in its plain word; `thing` null: a load on its back. */
  animal: string;
  thing: string | null;
  /** The text as far as the pair's words go: "Horse and cart" of "Horse and cart in the street". */
  words: string;
}

interface Beast {
  re: RegExp;
  animal: string;
  /** Animals one story calls now this and now that ("the pony", "the horse"). */
  kin: string;
  /** Its height against an adult's. */
  size: number;
}
const beast = (forms: string, animal: string, size: number, kin = animal): Beast => ({
  re: new RegExp(`^(?:${forms})$`),
  animal,
  kin,
  size,
});
/** The animals that pull or carry. */
const BEASTS: readonly Beast[] = [
  beast('(?:cart|pack)?horses?|mares?|stallions?|geldings?', 'horse', 1),
  beast('pony|ponies', 'pony', 0.85, 'horse'),
  beast('donkeys?', 'donkey', 0.8),
  beast('mules?', 'mule', 0.9, 'donkey'),
  beast('ox|oxen|bullocks?', 'ox', 0.85),
  beast('bulls?', 'bull', 0.85, 'ox'),
  beast('cows?', 'cow', 0.85, 'ox'),
  beast('buffalo(?:e?s)?|yaks?', 'buffalo', 0.85),
  beast('camels?', 'camel', 1.2),
  beast('elephants?', 'elephant', 1.6),
  beast('llamas?', 'llama', 0.8),
  beast('reindeers?', 'reindeer', 0.8),
  beast('goats?', 'goat', 0.45),
  beast('dogs?|husky|huskies', 'dog', 0.35),
];

const OX = BEASTS.find((b) => b.animal === 'ox')!;

interface Pulled {
  re: RegExp;
  thing: string;
  kin: string;
  /** What only an animal pulls: it is in harness by standing beside one ("horse and cart"). A tram or a bus is not. */
  own: boolean;
  /** It may follow the animal's name at once ("ox cart"); a "horse trap" and a "dog sled" are other things. */
  joins?: true;
}
const pulled = (forms: string, thing: string, kin: string, o: { own?: false; joins?: true } = {}): Pulled => ({
  re: new RegExp(`^(?:${forms})$`),
  thing,
  kin,
  own: o.own ?? true,
  ...(o.joins ? { joins: true } : {}),
});
/** What a motor or a crew moves unless its words say that an animal does ("horse-drawn tram"). */
const NOT_ALWAYS = ['tram', 'bus', 'omnibus', 'cab', 'taxi', 'caravan', 'barge', 'boat', 'trailer', 'vehicle', 'lorry'];
const PULLED: readonly Pulled[] = [
  pulled('(?:hay)?carts?', 'cart', 'cart', { joins: true }),
  pulled('wagg?ons?', 'wagon', 'cart', { joins: true }),
  pulled('drays?|wains?', 'cart', 'cart'),
  pulled('carriages?', 'carriage', 'carriage', { joins: true }),
  pulled('coach(?:es)?', 'coach', 'carriage'),
  pulled('stagecoach(?:es)?', 'stagecoach', 'carriage'),
  pulled('buggy|buggies', 'buggy', 'carriage'),
  pulled('traps?|gigs?', 'trap', 'cart'),
  pulled('chariots?', 'chariot', 'chariot'),
  pulled('sledges?|sleds?', 'sledge', 'sledge'),
  pulled('sleighs?', 'sleigh', 'sledge', { joins: true }),
  pulled('ploughs?|plows?', 'plough', 'plough'),
  pulled('hearses?', 'hearse', 'carriage'),
  ...[...NOT_ALWAYS, 'van'].map((w) =>
    pulled(`${w}(?:e?s)?|${w.replace(/y$/, 'ies')}`, w, w, { own: false }),
  ),
  pulled('engines?', 'fire engine', 'engine', { own: false }),
  pulled('cannons?', 'cannon', 'cannon', { own: false }),
  pulled('logs?', 'log', 'log', { own: false }),
];
/** A dog stands beside many a cart, and is in harness beside a sledge; a cart it "pulls" is said to be pulled. */
const DOGS_PULL = 'sledge';
/** Carts people push and carriages an engine pulls: beside an animal ("a horse and a luggage cart") not its own. */
const NOT_ITS = /^(?:luggage|baggage|shopping|golf|tea|food|drinks|tool|hand|railway|railroad|rail|train|station)$/;

const setOf = (...lines: string[]) => new Set(lines.join(' ').split(' '));
/** Where a noun's phrase ends: what follows says where the thing is, what is with it or what it does. */
const ENDS = setOf(
  'with without of on in at from for by near under beside behind inside outside across along against into onto over',
  'through down up off around round past before after between and or but that which who whose while as to like than',
  'is are was were stands waits comes pulls draws drawn held full seen left there itself',
);
/** Before the first noun these say that the words are about something else ("a man leading a horse and cart"). */
const ABOUT_ANOTHER = setOf(
  'showing depicting holding carrying wearing pulling pushing driving leading riding loading watching',
);
/** Made ones. A cart may be of wood and a carriage of gold: of an animal such a word says that it is none. */
const MADE = setOf(
  'toy miniature model replica scale clockwork lego carved porcelain china ceramic chocolate cardboard paper',
  'matchstick rocking hobby ornamental carousel plush',
);
const MADE_ANIMAL = setOf('bronze brass stone marble plastic wooden golden gold silver glass tin iron metal');
/** Descriptions of a copy of one, by their own noun, beside those a large thing's words are read for (SMALL_HEAD). */
const COPY = new RegExp(
  '\\b(?:carving|sculpture|statue|statuette|trophy|model|sign|tapestry|engraving|etching|portrait|frame|coin|medal' +
    '|stamp|postcard|card|book|tile|plaque|brooch|pendant|mug|plate)s?$',
);
const PULLS = /^(?:pull|draw|haul|drag|tow)(?:s|ing|ging)?$/;
const PULLED_BY = /^(?:pulled|drawn|hauled|dragged|towed)$/;
const HARNESSED = /^(?:harnessed|hitched|yoked|hooked|strapped)$/;
const CARRIES = /^(?:carry|carries|carrying|bearing|bears)$/;
const LADEN = /^(?:laden|loaded|burdened|weighed|piled|packed)$/;
const LOADS = new RegExp(
  '^(?:loads?|packs?|burdens?|panniers?|saddle ?bags?|cargo|sacks?|bales?|bundles?|baskets?|crates?|barrels?|bags?' +
    '|box(?:es)?|chests?|luggage|goods)$',
);
/** A rider is a person of the story, who is cast and never drawn into a thing. */
const PERSON = new RegExp(
  '^(?:riders?|jockeys?|(?:wo|police)?m[ae]n|persons?|people|boys?|girls?|child(?:ren)?|soldiers?|officers?|kings?' +
    '|queens?|knights?|robbers?|thief|thieves|guards?|drivers?|passengers?|tourists?|farmers?|him|her|them)$',
);
/**
 * From here on the words tell of where it stands ("a horse in a stable with a cart"): what is "with" it there is not in
 * harness, unless the words say so ("harnessed to it").
 */
const standsIn = (ts: readonly Token[], k: number): boolean =>
  /^(?:in|at|by|under)$/.test(ts[k]!.w) && !/^(?:front|harness)$/.test(ts[k + 1]?.w ?? '');
/** On a thing or in it, and not before it: "a cart with a horse painted on its side", "with a horse in it". */
const ON_IT = /^(?:(?:painted|carved|printed|stencilled|engraved|embroidered|inside|aboard)\b|(?:in|on) it$)/;
/** Before it: "a cart, a grey horse in front". */
const BEFORE_IT = /^(?:in|between) (?:front|harness|(?:the )?shafts)$/;
const SOME = /^(?:pair|team|couple|string)$/;

interface Token {
  w: string;
  /** Where it ends in the text. */
  end: number;
  /** A comma, a dot or another sign, and no word. */
  mark?: true;
}
const tokensOf = (text: string): Token[] =>
  [...text.matchAll(/[a-z0-9]+(?:['\u2019][a-z]*)?|&|\s[-\u2013\u2014]\s|[^\s\w'\u2019-]/gi)].map((m) => {
    const end = m.index + m[0].length;
    if (m[0] === '&') return { w: 'and', end };
    return /^[a-z0-9]/i.test(m[0]) ? { w: m[0].toLowerCase(), end } : { w: m[0].trim(), end, mark: true };
  });
const beastOf = (t: Token | undefined): Beast | undefined => (t ? BEASTS.find((b) => b.re.test(t.w)) : undefined);
const pulledOf = (t: Token | undefined): Pulled | undefined => (t ? PULLED.find((p) => p.re.test(t.w)) : undefined);
/** Whether the noun at `i` ends its phrase: "cart" of "cart loaded with hay", never of "cart track". */
const endsAt = (ts: readonly Token[], i: number): boolean => {
  const next = ts[i + 1];
  return !next || !!next.mark || ENDS.has(next.w) || /(?:ed|ing|laden)$/.test(next.w);
};
/** The first noun from `i` on that `is` accepts, past what describes it ("a small wooden cart", "a pair of horses"). */
function nounFrom<T>(ts: readonly Token[], i: number, is: (t: Token) => T | undefined): { at: number; it: T } | null {
  for (let k = i; k < Math.min(ts.length, i + 7); k++) {
    const t = ts[k]!;
    const it = is(t);
    if (it && endsAt(ts, k)) return { at: k, it };
    // "A small, old cart", "a grey and white horse": such a sign or an "and" joins two words that describe it.
    const joins = (t.w === ',' || t.w === 'and') && k > i && onlyDescribes(ts[k - 1]!.w);
    if (SOME.test(t.w) && ts[k + 1]?.w === 'of') k++;
    else if ((t.mark || ENDS.has(t.w)) && !joins) return null;
  }
  return null;
}

/** An animal, and what stands after it (its phrase ends at `i`). */
function afterBeast(ts: readonly Token[], i: number, animal: Beast): { thing: Pulled | null; end: number } | null {
  const own = (t: Token) => {
    const p = pulledOf(t);
    return p?.own && (animal.animal !== 'dog' || p.thing === DOGS_PULL) ? p : undefined;
  };
  const load = (from: number): { thing: null; end: number } | null => {
    let k = from;
    while (ts[k] && !ts[k]!.mark && !ENDS.has(ts[k]!.w)) k++;
    // "Two sacks of grain" is the whole of it.
    if (k > from && ts[k]?.w === 'of') while (ts[k + 1] && !ts[k + 1]!.mark && !ENDS.has(ts[k + 1]!.w)) k++;
    const words = ts.slice(from, ts[k]?.w === 'of' ? k : Math.min(k + 1, ts.length)).filter((t) => !t.mark);
    const said = words.filter((t) => !ENDS.has(t.w));
    return said.length && !said.some((t) => PERSON.test(t.w)) ? { thing: null, end: said.at(-1)!.end } : null;
  };
  let apart = false;
  for (let k = i + 1; k < Math.min(ts.length, i + 18); k++) {
    const t = ts[k]!;
    if (t.w === 'on' || standsIn(ts, k)) apart = true;
    if (t.w === '.' || /^(?:beside|near|next|past|behind|while|watching)$/.test(t.w)) return null;
    const to = PULLS.test(t.w) ? k + 1 : HARNESSED.test(t.w) && /^(?:to|before)$/.test(ts[k + 1]?.w ?? '') ? k + 2 : 0;
    const drawn = to ? nounFrom(ts, to, pulledOf) : null;
    if (drawn) return { thing: drawn.it, end: ts[drawn.at]!.end };
    if (!apart && (t.w === 'and' || t.w === 'with')) {
      const beside = nounFrom(ts, k + 1, own);
      if (beside && !NOT_ITS.test(ts[beside.at - 1]!.w)) return { thing: beside.it, end: ts[beside.at]!.end };
      const on = t.w === 'with' ? nounFrom(ts, k + 1, (x) => LOADS.test(x.w) || undefined) : null;
      if (on) return { thing: null, end: ts[on.at]!.end };
    }
    if (CARRIES.test(t.w)) return load(k + 1);
    if (LADEN.test(t.w)) {
      const by = ts.slice(k + 1, k + 4).findIndex((x) => x.w === 'with' || x.w === 'by');
      if (by >= 0) return load(k + 2 + by);
    }
  }
  return null;
}

/** What is pulled, and the animal said after it (its phrase ends at `i`). */
function afterPulled(ts: readonly Token[], i: number, thing: Pulled): { animal: Beast; end: number } | null {
  let apart = NOT_ITS.test(ts[i - 1]?.w ?? '');
  for (let k = i + 1; k < Math.min(ts.length, i + 40); k++) {
    const t = ts[k]!;
    if (/^(?:beside|near|next|past|against|for|like|\.)$/.test(t.w) || standsIn(ts, k)) apart = true;
    const after = ts[k + 1]?.w ?? '';
    const by = (PULLED_BY.test(t.w) && after === 'by') || (HARNESSED.test(t.w) && after === 'to');
    const joined = !apart && thing.own && /^(?:with|and|behind)$/.test(t.w);
    const found = by ? nounFrom(ts, k + 2, beastOf) : joined ? nounFrom(ts, k + 1, beastOf) : null;
    const then = (at: number) => ts.slice(at + 1, at + 3).map((x) => x.w).join(' ');
    if (found && !ON_IT.test(then(found.at))) return { animal: found.it, end: ts[found.at]!.end };
    // "A wooden cart, a brown horse harnessed to it"; "… . A grey donkey pulls it."
    const animal = beastOf(t);
    const pulls = PULLS.test(after) || HARNESSED.test(after) || BEFORE_IT.test(then(k));
    if (animal && pulls) return { animal, end: t.end };
  }
  return null;
}

/** The pair one text is about; null: none, or only one of the two. */
function read(text: string): Harness | null {
  const ts = tokensOf(text.slice(0, 400));
  const made = (upTo: number, animal: boolean) =>
    ts.slice(0, upTo).some((t) => MADE.has(t.w) || (animal && MADE_ANIMAL.has(t.w)));
  const as = (animal: Beast, thing: Pulled | null, end: number): Harness => ({
    animal: animal.animal,
    thing: thing?.thing ?? null,
    words: text.slice(0, end).trim(),
  });
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]!;
    const next = ts[i + 1];
    if (/^oxcarts?$/.test(t.w) && endsAt(ts, i)) return made(i, true) ? null : as(OX, PULLED[0]!, t.end);
    const animal = beastOf(t);
    if (animal && next?.w === 'drawn') {
      const what = nounFrom(ts, i + 2, pulledOf);
      return what && !made(i, true) ? as(animal, what.it, ts[what.at]!.end) : null;
    }
    const joins = animal && animal.animal !== 'dog' && !t.w.endsWith('s') ? pulledOf(next) : undefined;
    if (animal && joins?.joins && endsAt(ts, i + 1)) return made(i, true) ? null : as(animal, joins, next!.end);
    const thing = pulledOf(t);
    if ((animal || thing) && endsAt(ts, i)) {
      if (made(i, !!animal)) return null;
      if (animal) {
        const found = afterBeast(ts, i, animal);
        if (found) return as(animal, found.thing, found.end);
        // "A heavily loaded mule".
        return ts.slice(0, i).some((x) => LADEN.test(x.w)) ? as(animal, null, t.end) : null;
      }
      const found = afterPulled(ts, i, thing!);
      return found ? as(found.animal, thing!, found.end) : null;
    }
    if (SOME.test(t.w) && next?.w === 'of') {
      i++;
      continue;
    }
    // The words are about what stands first: only what describes it may be parted from it by a sign or an "and".
    if (t.mark || t.w === 'and') {
      if (!i || !onlyDescribes(ts.slice(0, i).map((x) => x.w).join(' '))) return null;
    } else if (ENDS.has(t.w) || ABOUT_ANOTHER.has(t.w)) return null;
  }
  return null;
}

const NAMES = [...BEASTS, ...PULLED].map((x) => x.re.source.slice(4, -2)).join('|');
/**
 * An animal and its cart joined by an "and", of whatever they are said to be: a "toy horse and cart" is one toy, and a
 * "horse and cart sign" one sign, though neither is an animal in harness.
 */
export const PAIRED = `(?:horses?|pony|donkey|mule|ox|oxen) and (?:${PULLED.filter((p) => p.own)
  .map((p) => p.re.source.slice(4, -2))
  .join('|')})`;
/** One of the two is said to be gone, or never there. */
const APART = new RegExp(
  // "The missing horse and cart" is only being looked for.
  `\\b(?:no|without|minus|missing\\s+(?:its|his|her|their|the|an?))\\s+(?:[a-z]+\\s+){0,2}(?:${NAMES})\\b` +
    `|\\b(?:${NAMES})\\s+(?:is\\s+|has\\s+)?(?:gone|missing|bolted|unhitched|unharnessed)\\b` +
    '|\\b(?:unhitched|unharnessed|unyoked)\\b' +
    '|\\b(?:once|formerly|meant|designed|made|built)\\s+(?:to\\s+be\\s+)?(?:pulled|drawn)\\b',
  'i',
);

/**
 * The animal in harness a thing is, by its name, its description, or the two together ("Hay cart", "piled high, pulled
 * by a grey donkey"); null for any other thing, and where the description says that it is another or a copy.
 */
export function harnessOf(name: string, description = ''): Harness | null {
  if (APART.test(`${name}. ${description}`)) return null;
  const heads = [name, description].filter((t) => t.trim()).map((t) => thingHead(t).join(' '));
  if (heads.some((h) => SMALL_HEAD.test(h) || COPY.test(h))) return null;
  const own = read(name);
  // "The Horse and Carriage", "a white van": the description says what it is.
  if (own && largeKindOf(description) && !namesPartOf(description, own)) return null;
  return own ?? read(description) ?? (name && description ? read(`${name}, ${description}`) : null);
}

/** The animals and the pulled things of a story that may be one another: a "pony", a "horse"; a "wagon", a "cart". */
const kinOf = (h: Pick<Harness, 'animal' | 'thing'>): [animal: string, thing: string | null] => [
  BEASTS.find((b) => b.animal === h.animal)!.kin,
  PULLED.find((p) => p.thing === h.thing)?.kin ?? null,
];
/** Whether two are one kind of pair: the same by their words, or by words one story may use for both; null: neither. */
export function sameHarness(a: Harness, b: Harness): 'SAME' | 'LIKE' | null {
  if (a.animal === b.animal && a.thing === b.thing) return 'SAME';
  const [mine, its] = [kinOf(a), kinOf(b)];
  return mine[0] === its[0] && mine[1] === its[1] ? 'LIKE' : null;
}
/** Whether a word is the animal of a pair, or what it pulls, by any name a story has for them. */
export function isPartOf(word: string, h: Harness): boolean {
  const t: Token = { w: word.toLowerCase(), end: 0 };
  const [animal, thing] = kinOf(h);
  return beastOf(t)?.kin === animal || (!!thing && pulledOf(t)?.kin === thing);
}
/** Whether some words name either of the two. */
export const namesPartOf = (text: string, h: Harness): boolean => tokensOf(text).some((t) => isPartOf(t.w, h));
/** Whether some words name both: "a street with a horse and a cart", and never "a street with a horse". */
export function namesBothOf(text: string, h: Harness): boolean {
  const [ts, [animal, thing]] = [tokensOf(text), kinOf(h)];
  const pulls = (t: Token) => (thing ? pulledOf(t)?.kin === thing : LOADS.test(t.w));
  return ts.some((t) => beastOf(t)?.kin === animal) && ts.some(pulls);
}

/**
 * The size of an animal in harness: the animal's, or its cart's where that is the taller (a stagecoach). A "horse-drawn
 * cart" was a cart, 0.6 of a person tall, and its horse came up to people's hips.
 */
export function harnessSizeOf(h: Harness): ThingSize {
  const animal = BEASTS.find((b) => b.animal === h.animal)!.size;
  const thing = h.thing ? (largeKindOf(h.thing)?.size ?? 0) : 0;
  return { kind: `${h.animal} with its ${h.thing ?? 'load'}`, size: Math.max(animal, thing), large: true };
}
