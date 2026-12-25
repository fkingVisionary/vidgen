import type { SpokenForm, SpokenFormKind } from '@docengine/core';

/**
 * Spoken forms: what a narrator says for what the script writes. The script
 * keeps "1637" and "ƒ3,000" (that is what the research and the subtitles
 * need); the voice is sent "sixteen thirty-seven" and "three thousand
 * guilders". Every replacement is recorded with its range in the canonical
 * text, so it can be reviewed, verified before sending and mapped back when
 * the take's timestamps return. Guesses (a four-digit number that may be a
 * year or a quantity) are marked MEDIUM for review.
 */

export type NumberStyle = 'UK' | 'US';

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion'];

function under100(n: number): string {
  if (n < 20) return ONES[n]!;
  return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : '');
}

function under1000(n: number, style: NumberStyle): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (!h) return under100(r);
  return `${ONES[h]} hundred${r ? `${style === 'UK' ? ' and ' : ' '}${under100(r)}` : ''}`;
}

/** An integer in words ("three thousand five hundred", UK: "one hundred and twenty"). */
export function numberToWords(n: number, style: NumberStyle = 'UK'): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1e15) throw new RangeError(`numberToWords: ${n}`);
  if (n === 0) return 'zero';
  const groups: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 1000)) groups.push(v % 1000);
  const words: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i]!;
    if (!g) continue;
    // UK: "one thousand and five" — "and" before a last group under a hundred.
    const and = style === 'UK' && i === 0 && groups.length > 1 && g < 100 ? 'and ' : '';
    words.push(`${and}${under1000(g, style)}${SCALES[i] ? ` ${SCALES[i]}` : ''}`);
  }
  return words.join(' ');
}

/** A year as said aloud: 1637 → "sixteen thirty-seven", 1600 → "sixteen hundred", 1605 → "sixteen oh five". */
export function yearToWords(y: number, style: NumberStyle = 'UK'): string {
  if (y >= 2000 && y < 2010) return y === 2000 ? 'two thousand' : `two thousand ${style === 'UK' ? 'and ' : ''}${ONES[y % 10]}`;
  if (y < 1000 || y >= 10000 || y % 1000 === 0) return numberToWords(y, style);
  const hi = Math.floor(y / 100);
  const lo = y % 100;
  if (!lo) return `${under100(hi)} hundred`;
  if (lo < 10) return `${under100(hi)} oh ${ONES[lo]}`;
  return `${under100(hi)} ${under100(lo)}`;
}

/** A four-digit number that is a name, in pairs: 1408 → "fourteen oh eight", 2005 → "twenty oh five". */
function pairWords(n: number): string {
  const lo = n % 100;
  return `${under100(Math.floor(n / 100))} ${!lo ? 'hundred' : lo < 10 ? `oh ${ONES[lo]}` : under100(lo)}`;
}

const ORDINAL_WORDS: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

/** "twenty-one" → "twenty-first". */
export function ordinalWords(n: number, style: NumberStyle = 'UK'): string {
  const words = numberToWords(n, style);
  const m = /([a-z]+)$/.exec(words)!;
  const last = m[1]!;
  const ord = ORDINAL_WORDS[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return words.slice(0, m.index) + ord;
}

/** A proper fraction's denominator in words: "half", "quarter", else the ordinal ("third", "eighth", "hundredth"); plural for more than one part. */
function fractionWords(num: number, den: number, style: NumberStyle): string {
  const one = den === 2 ? 'half' : den === 4 ? 'quarter' : ordinalWords(den, style).replace(/^one (?=hundred)/, '');
  return `${numberToWords(num, style)} ${num === 1 ? one : den === 2 ? 'halves' : `${one}s`}`;
}

const plural = (word: string) => (word.endsWith('y') ? `${word.slice(0, -1)}ies` : `${word}s`);

/** "1630s" → "sixteen thirties", "1600s" → "sixteen hundreds". */
const decadeWords = (y: number, style: NumberStyle) => plural(yearToWords(y, style));

/** A number's digits one at a time: "305" → "three oh five", "370" → "three seven zero". */
function digitsToWords(digits: string): string {
  const last = digits.length - 1;
  return [...digits].map((d, i) => (d !== '0' ? ONES[Number(d)] : i < last ? 'oh' : 'zero')).join(' ');
}

interface Currency {
  one: string;
  many: string;
  /** Its hundredth; `before`: said before a noun ("a two dollar and fifty cent fee"; none: "a two pound fifty…"). */
  sub?: { one: string; many: string; before?: string };
}

const CURRENCY: Record<string, Currency> = {
  'ƒ': { one: 'guilder', many: 'guilders' },
  'fl.': { one: 'guilder', many: 'guilders' },
  'fl': { one: 'guilder', many: 'guilders' },
  '£': { one: 'pound', many: 'pounds', sub: { one: 'penny', many: 'pence' } },
  '$': { one: 'dollar', many: 'dollars', sub: { one: 'cent', many: 'cents', before: 'cent' } },
  '€': { one: 'euro', many: 'euros', sub: { one: 'cent', many: 'cents', before: 'cent' } },
  '¥': { one: 'yen', many: 'yen' },
  '₹': { one: 'rupee', many: 'rupees' },
};
/** Whose dollars, written against the sign: "US$40 million" → "forty million US dollars". "A $5 fee" has a space. */
const DOLLARS_OF: Record<string, string> = {
  US: 'US', AU: 'Australian', A: 'Australian', CA: 'Canadian', C: 'Canadian', NZ: 'New Zealand',
  HK: 'Hong Kong', S: 'Singapore',
};
const SCALE_LETTERS: Record<string, string> = {
  k: 'thousand', m: 'million', mn: 'million', b: 'billion', bn: 'billion', t: 'trillion', tn: 'trillion',
};

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const MONTH_BEFORE = new RegExp(`\\b(?:${MONTHS})\\s+(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?$`, 'i');

const words = (s: string) => new Set(s.trim().split(/\s+/));

/**
 * Words that are no noun a number could be counting or a sum could stand before (KI-973): "The 1971 was", "the $5
 * million he stole", "1971 brought riots". The verbs are the ones stories say of years and of money.
 */
const NOT_A_NOUN = words(`
  a an the this that these those his her hers its their theirs our my your each every some any no all both
  i he she it we they you him them us who whom whose which what when where why how
  in on at by of for from to with without after before since until till during through into onto over under up down
  out off about around between against across along behind beyond near past toward towards via per than like as unless
  besides less plus and or but nor so yet if because while though although once then now later earlier again also still
  never ever always back away inside outside worth each cash home together instead intact alone itself only just even
  almost nearly perhaps maybe sometimes afterwards already soon not here there today yesterday tomorrow too
  was were is are am be been being has have had do does did will would could should can may might must
  went came fell lay sat stood made bought paid gave got took left kept hid rose grew stole spent sent lost won found
  felt saw brought began became ended ends started starts begins opens opened comes goes turns turned brings sees
  finds marked passed passes becomes remains proves proved arrives arrived rolls vanished disappeared seemed belonged
  gone missing sitting lying waiting belonging remaining going coming richer poorer
`);

const MONEY = `
  dollars pounds euros guilders cents pence francs marks lire pesos rubles roubles yen rupees crowns shillings florins
  ducats
`;
const TIMES = 'hours minutes seconds days weeks months years times';
/** What is measured: before a number, never a year's own noun. */
const MEASURES = words(`
  miles yards feet inches metres meters kilometres kilometers centimetres centimeters km kilos kilograms kg grams
  tons tonnes ounces gallons litres liters barrels acres hectares volts watts horsepower degrees percent
  words pages votes
  ${MONEY} ${TIMES}
`);
/** Of those, two that a year is as often followed by: "in 1971 dollars", "By 1945 years of war had passed". */
const MONEY_MEASURES = words(MONEY);
const TIME_MEASURES = words(TIMES);
/** People, and what else is counted without an "s". */
const COUNTED = words(`
  people men women children persons folk passengers soldiers guests workers prisoners sailors troops visitors victims
  employees villagers tourists students residents fans witnesses customers inmates officers sheep cattle fish
`);
/** A measure said before a noun: "a 1200 mile trek", "a 1500 pound bomb". */
const MEASURE_BEFORE_NOUN = words(`
  dollar pound euro guilder mile yard foot metre meter kilometre kilometer ton tonne acre hectare volt watt gallon litre
  liter barrel hour minute word page man person seat room bed
`);
/** Words after a number that say it counts something: "1200 of them", "1200 more", "1200 were lost" (a year "was"). */
const COUNT_WORDS = words('of more other different separate extra additional were are have died');

/** Words before a four-digit number that make it a year: "In 1637 prices fell", "the summer of 1971", "mid-1971". */
const YEAR_CUES = new RegExp(
  [
    String.raw`\b(?:in|by|from|since|until|till|before|after|circa|early|late|mid|year|during|through)\s+$`,
    String.raw`\b(?:winter|spring|summer|autumn|fall|end|start|beginning)\s+(?:of\s+)?$`,
    String.raw`\b(?:mid|early|late|pre|post)-$`,
    String.raw`\b(?:1\d|20)\d\d\s+(?:to|and|or)\s+$`,
  ].join('|'),
  'i',
);
/** Words before a year, unless what follows is counted: "of 1637", but "of 1637 bulbs", "about 1200 people". */
const YEAR_OR_COUNT = /\b(?:of|to|around|about|and|or|between)\s+$/i;
/** Words before a year that describes something: "the 1971 hijacking", "the FBI's 1979 investigation" (KI-973). */
const DETERMINERS = /(?:\b(?:a|an|the|this|that|his|her|its|their|our|my|your)|\p{L}['’]s|s['’])\s+$/iu;
const ARTICLE = /\ban?\s+$/i;
/** Words before a year that is said to be or to have come: "It was 1962 and…", "then 1971 came". */
const IT_WAS = /\b(?:was|is|became|then|when|now)\s+$/i;

/** A word that names more than one of something, by its ending ("bulbs", never "was", "famous", "class", "crisis"). */
const isPlural = (w: string) => /^\p{Ll}.{2,}s$/u.test(w) && !/(?:ss|us|is|news|lens)$/.test(w) && !NOT_A_NOUN.has(w);

/**
 * What follows a number, as far as it says whether the number counts something (KI-973):
 * MEASURE ("1500 dollars", "a 1200 mile trek"), PEOPLE ("1200 people"), PLURAL ("1637 bulbs"), DESCRIBED ("1637 tulip
 * bulbs"), COUNT ("1200 of them"), WORD (a lower-case word that counts nothing: "1971 hijacking", "1962 and"), or END
 * (punctuation, a capital, a figure, nothing).
 */
type Following = 'MEASURE' | 'PEOPLE' | 'PLURAL' | 'DESCRIBED' | 'COUNT' | 'WORD' | 'END';

const NEXT_WORDS = /^(\s+|-)(\p{Ll}[\p{L}'’]*)(?:\s+(\p{L}[\p{L}'’]*))?/u;

function following(after: string): { is: Following; first: string } {
  const m = NEXT_WORDS.exec(after);
  if (!m) return { is: 'END', first: '' };
  const first = m[2]!;
  const second = m[3] ?? '';
  const noun = /^\p{Ll}/u.test(second) && !NOT_A_NOUN.has(second);
  let is: Following;
  // "1971 marks the…" and "1971 sees the…" are verbs: a counted noun is not followed by "the".
  if (MEASURES.has(first)) is = first === 'marks' && /^(?:the|an?)$/.test(second) ? 'WORD' : 'MEASURE';
  else if (MEASURE_BEFORE_NOUN.has(first) && (m[1] === '-' || noun)) is = 'MEASURE';
  else if (COUNTED.has(first)) is = 'PEOPLE';
  else if (COUNT_WORDS.has(first)) is = 'COUNT';
  else if (isPlural(first)) is = /^(?:the|an?|his|her|its|their)$/.test(second) ? 'WORD' : 'PLURAL';
  else is = !NOT_A_NOUN.has(first) && (isPlural(second) || COUNTED.has(second)) ? 'DESCRIBED' : 'WORD';
  return { is, first };
}

/**
 * How a bare four-digit number from 1000 to 2099 is read (KI-973): a year, unless what stands around it says it counts
 * something. The other way round, "The 1971 hijacking" was "the one thousand nine hundred and seventy-one hijacking".
 * A guess is MEDIUM: it is named for a listen. A number under 1100 is as likely a quantity, so there a year still needs
 * a word that says so.
 */
function yearOrCount(n: number, before: string, after: string): { year: boolean; confidence: 'HIGH' | 'MEDIUM' } {
  const next = following(after);
  const year = (sure: boolean) => ({ year: true, confidence: sure ? ('HIGH' as const) : ('MEDIUM' as const) });
  const count = (sure: boolean) => ({ year: false, confidence: sure ? ('HIGH' as const) : ('MEDIUM' as const) });
  const described = DETERMINERS.test(before);
  if (YEAR_CUES.test(before) || MONTH_BEFORE.test(before)) {
    const inYear = /\b(?:in|since)\s+$/i.test(before);
    if (next.is === 'MEASURE') {
      // "in 1971 dollars" and "By 1945 years of war…" are years; "after 1500 miles" is a distance.
      if (inYear && MONEY_MEASURES.has(next.first)) return year(true);
      if (TIME_MEASURES.has(next.first)) return year(false);
      return inYear && n % 50 ? year(false) : count(!inYear);
    }
    // "By 1911 people queued", but also "seen by 1200 people".
    return year(next.is === 'PEOPLE' ? !/\b(?:by|from|before|after|through)\s+$/i.test(before) : true);
  }
  const either = YEAR_OR_COUNT.test(before);
  const said = either || described || IT_WAS.test(before);
  switch (next.is) {
    case 'MEASURE':
      // "a 1971 dollar coin", but "a 1200 mile trek".
      return described && n % 50 && MEASURE_BEFORE_NOUN.has(next.first) ? year(false) : count(true);
    case 'PEOPLE':
      return count(!described);
    case 'COUNT':
      return described ? year(false) : count(true);
    case 'PLURAL':
      // "the 1971 riots", but "the palace's 1200 rooms": a round hundred counts, except the two that are years.
      if (!described || n < 1100 || (n % 100 === 0 && n !== 1900 && n !== 2000)) return count(false);
      return year(ARTICLE.test(before));
    case 'DESCRIBED':
      return described ? year(true) : count(false);
    case 'WORD':
      if (said || /^(?:was|is)$/.test(next.first)) return year(true);
      return n < 1100 ? count(false) : year(NOT_A_NOUN.has(next.first));
    default:
      if (/\bthere\s+(?:were|are)\s+$/i.test(before)) return count(false);
      // "and 1237 FBI agents": before a capital, "and", "of" and "about" say as little of a year as nothing does.
      if (either && /^\s+\p{Lu}/u.test(after)) return year(false);
      return year(said || /^(?:[,.;:!?)…]|['’]s\b|\s*$)/.test(after));
  }
}

/** Figures with one fixed reading that no rule gives ("9/11" is no fraction). */
const FIXED: Record<string, string> = {
  '9/11': 'nine eleven', '7/7': 'seven seven', '24/7': 'twenty-four seven', '50/50': 'fifty-fifty',
  '20/20': 'twenty twenty',
};

/** Words whose number is said figure by figure: "Flight 305", "a Boeing 747", "Room 217". Nothing else is (KI-973). */
const NUMBERED = [
  'Flight|Boeing|Airbus|Pan\\s+Am|TWA|KLM|Qantas|Lufthansa|Aeroflot',
  'Room|Suite|Apartment|Locker|Cell|Unit|Bus|Route|Highway|Interstate',
].join('|');

/** A sum's number and scale, from where its digits start: "1.5 million", "20-million", "10m", "3,000". */
interface Amount {
  /** In words, without the currency ("one point five million"). */
  number: string;
  whole: number;
  decimals: string;
  scale: string | null;
  length: number;
}

/** The sum a text starts with; `scaled`: its scale is said after a second one ("$1.5-2 million"), so no cents. */
function amountAt(text: string, style: NumberStyle, scaled = false): Amount | null {
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/.exec(text);
  if (!m || toInt(m[1]!) >= 1e15) return null;
  const s = /^(?:[\s-](thousand|million|billion|trillion)|\s?([mbt]n)|([kmbt]))\b/i.exec(text.slice(m[0].length));
  const scale = s ? (s[1]?.toLowerCase() ?? SCALE_LETTERS[(s[2] ?? s[3]!).toLowerCase()]!) : null;
  const decimals = m[2] ?? '';
  // The decimals of a scaled sum are not cents: "$1.5 million" was "one million dollars and fifty cents" (KI-973).
  const pointed = decimals && (scale || scaled || decimals.length > 2);
  const number = pointed ? decimalWords(`${toInt(m[1]!)}.${decimals}`, style) : numberToWords(toInt(m[1]!), style);
  return {
    number: scale ? `${number} ${scale}` : number,
    whole: toInt(m[1]!),
    decimals: pointed ? '' : decimals,
    scale,
    length: m[0].length + (s ? s[0].length : 0),
  };
}

/** "one $5,000 ring", "a stolen $50 million painting", "the thief's last $20 bill". */
const FOR_ONE = /(?:\b(?:one|another|each|every)|(?:\b(?:an?|the|his|her|its|their)|\p{L}['’]s)\s+\p{L}+)\s+$/iu;

/** A sum said before the noun it describes is singular: "a fifty thousand dollar reward", "in twenty dollar bills". */
function describesNoun(before: string, after: string): boolean {
  if (/^-\p{Ll}/u.test(after)) return true;
  if (/^\s+(?:bank)?(?:bill|note|coin|chip|ticket|stamp)s?\b/.test(after)) return true;
  // "a $5 million, two-year deal".
  if (ARTICLE.test(before)) return /^(?:\s+\p{L}|,\s+\p{Ll}+-)/u.test(after);
  const next = /^\s+(\p{L}+)/u.exec(after)?.[1];
  // "the $5 million vanished", "the $5 million quickly…": no noun follows.
  if (!next || NOT_A_NOUN.has(next) || /(?:ed|ly)$/.test(next)) return false;
  return DETERMINERS.test(before) || FOR_ONE.test(before);
}

/** A sum in words with its currency: "two million US dollars", "two dollars and fifty cents", "a two pound fifty". */
function moneyWords(a: Amount, unit: Currency, whose: string, attributive: boolean, style: NumberStyle): string {
  const name = `${whose}${attributive || (a.number === 'one' && !Number(a.decimals)) ? unit.one : unit.many}`;
  if (a.decimals && !unit.sub) return `${decimalWords(`${a.whole}.${a.decimals}`, style)} ${name}`;
  const cents = Number(a.decimals.padEnd(2, '0'));
  if (!cents || !unit.sub) return `${a.number} ${name}`;
  const said = numberToWords(cents, style);
  const sub = attributive ? unit.sub.before : cents === 1 ? unit.sub.one : unit.sub.many;
  if (!a.whole) return `${said} ${sub ?? unit.sub.many}`;
  const whole = `${a.number} ${whose}${attributive || a.whole === 1 ? unit.one : unit.many}`;
  return sub ? `${whole} and ${said} ${sub}` : `${whole} ${said}`;
}

/** "five oh seven", "five o'clock", "seventeen hundred"; `bare`: the hour alone, as before "a.m." or another time. */
function clockWords(hour: number, minute: number, bare: boolean): string {
  if (minute) return `${under100(hour)} ${minute < 10 ? `oh ${ONES[minute]}` : under100(minute)}`;
  if (hour % 24 === 0) return 'midnight';
  if (hour > 12) return `${under100(hour)} hundred`;
  return bare ? under100(hour) : `${under100(hour)} o'clock`;
}

interface Found {
  kind: SpokenFormKind;
  start: number;
  end: number;
  display?: string;
  spoken: string;
  confidence: 'HIGH' | 'MEDIUM';
}

const toInt = (digits: string) => Number(digits.replace(/,/g, ''));

/** Spoken forms for the numbers, dates, amounts and abbreviations in a text (non-overlapping, in order). */
export function findSpokenForms(text: string, style: NumberStyle = 'UK'): Found[] {
  const found: Found[] = [];
  const taken = (s: number, e: number) => found.some((f) => s < f.end && e > f.start);
  const add = (f: Found) => {
    if (!taken(f.start, f.end)) found.push(f);
  };

  for (const m of text.matchAll(/(?<![\d/])\b(\d{1,2}\/\d{1,2})\b(?![/\d]|\s+of\b)/g)) {
    const spoken = FIXED[m[1]!];
    if (spoken) add({ kind: 'NUMBER', start: m.index, end: m.index + m[0].length, spoken, confidence: 'HIGH' });
  }

  // Amounts with a currency sign: "ƒ3,000", "£2.50", "$1.5 million", "US$40m", "$5-10 million", "a $50,000 reward".
  const SUM = /(?:(?<![\p{L}\d])(US|AU|A|CA|C|NZ|HK|S)(?=\$))?(ƒ|£|\$|€|¥|₹|\bfl\.?)\s?(?=\d)/gu;
  for (const m of text.matchAll(SUM)) {
    const sign = m[2]!;
    const from = m.index + m[0].length;
    const first = amountAt(text.slice(from), style);
    if (!first) continue;
    let end = from + first.length;
    const before = text.slice(0, m.index);
    // "Paid in $20s", "a stack of $100s": twenties and hundreds.
    const notes = first.scale || first.decimals ? null : /^['’]?s\b/.exec(text.slice(end));
    if (notes) {
      const spoken = plural(first.number.replace(/^one (?=[ht])/, ''));
      add({ kind: 'CURRENCY', start: m.index, end: end + notes[0].length, spoken, confidence: 'HIGH' });
      continue;
    }
    const unit = CURRENCY[sign]!;
    const whose = m[1] ? `${DOLLARS_OF[m[1]]} ` : '';
    // A second sum of the same currency: "$10-15 million", "$500,000–$1 million", "$5 to $10 million".
    const joined = /^(\s?[–-]\s?|\s+(?:to|and|or)\s+)([ƒ£$€¥₹]?)(?=\d)/.exec(text.slice(end));
    const same = joined && (!joined[2] || joined[2] === sign);
    const second = same ? amountAt(text.slice(end + joined[0].length), style) : null;
    // The first of two sums takes the scale of the second: "$1.5-2 million" is "one point five to two million dollars".
    const shares = !!second?.scale && !first.scale && first.whole < 1000;
    let spoken: string;
    if (joined && second && /[–-]/.test(joined[1]!)) {
      end += joined[0].length + second.length;
      const attributive = describesNoun(before, text.slice(end));
      const start = shares ? amountAt(text.slice(from), style, true)! : first;
      const cents = !!(start.decimals || second.decimals);
      const opens = cents ? moneyWords(start, unit, whose, attributive, style) : start.number;
      spoken = `${opens} to ${moneyWords(second, unit, whose, attributive, style)}`;
    } else if (joined?.[2] && shares && (joined[1]!.trim() !== 'and' || /\bbetween\s+$/i.test(before))) {
      // "$5 to $10 million": the scale and the currency are said once, after the second.
      spoken = amountAt(text.slice(from), style, true)!.number;
    } else spoken = moneyWords(first, unit, whose, describesNoun(before, text.slice(end)), style);
    // "$1.5 million dollars" and "a $1.5 million-dollar deal" say the currency themselves.
    const named = new RegExp(`^[\\s-](?:${unit.one}|${unit.many})\\b`).test(text.slice(end));
    if (named) spoken = spoken.replace(/\s\S+$/, '');
    add({ kind: 'CURRENCY', start: m.index, end, spoken, confidence: 'HIGH' });
  }
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3})\s?¢/g)) {
    const end = m.index + m[0].length;
    const single = m[1] === '1' || describesNoun(text.slice(0, m.index), text.slice(end));
    const spoken = `${numberToWords(toInt(m[1]!), style)} ${single ? 'cent' : 'cents'}`;
    add({ kind: 'CURRENCY', start: m.index, end, spoken, confidence: 'HIGH' });
  }

  // Clock times, before the ranges: "5:07 a.m.", "5:00", "5:02-5:15", "5pm", "9.30 p.m." (KI-973). "a.m." after a space
  // stays as it is written; "am" and "5pm" are written out, so that they are not said as a word.
  const T = String.raw`(\d{1,2})(?:([:.])(\d{2})(?!\d))?`;
  const CLOCK = String.raw`(?<![\p{L}\d:.,/$£€])${T}(?::(\d{2}))?(?:\s?[–-]\s?${T})?(?![\d:]|[.,]\d)`;
  for (const m of text.matchAll(new RegExp(CLOCK, 'gu'))) {
    const [, h1, sep1, m1, s1, h2, sep2, m2] = m;
    const after = text.slice(m.index + m[0].length);
    const half = /^(\s?)([ap])(\.?)m\b/i.exec(after);
    const dotted = !!half?.[1] && !!half[3];
    // Without a colon only "a.m." or "p.m." says it is a time: "5.07" is a decimal, "5-7" a range.
    if (sep1 !== ':' && (!half || (!sep1 && !h2 && dotted))) continue;
    const [hour, minute, toHour, toMinute] = [Number(h1), Number(m1 ?? 0), Number(h2 ?? 0), Number(m2 ?? 0)];
    if (hour > 24 || minute > 59 || toHour > 24 || toMinute > 59) continue;
    if ((sep1 && sep2 && sep1 !== sep2) || (!sep1 && hour > 12)) continue;
    const bare = !!half || /^\s+(?:o['’]clock|noon)\b/i.test(after);
    let spoken = clockWords(hour, minute, bare || !!h2);
    if (s1) spoken += ` and ${numberToWords(Number(s1), style)} second${Number(s1) === 1 ? '' : 's'}`;
    if (h2) spoken += ` to ${clockWords(toHour, toMinute, bare || !!minute)}`;
    let end = m.index + m[0].length;
    if (half && !dotted) {
      end += half[0].length;
      spoken += ` ${half[2]!.toLowerCase()}.m${text[end] === '.' ? '' : '.'}`;
    }
    add({ kind: 'NUMBER', start: m.index, end, spoken, confidence: hour === 0 && minute ? 'MEDIUM' : 'HIGH' });
  }
  // "At 1400 hours", "0630 hours".
  for (const m of text.matchAll(/(?:(?<=\bat\s)|(?=0))\b([01]\d|2[0-4])([0-5]\d)(?=\s+hours\b)/gi)) {
    const [hour, minute] = [Number(m[1]), Number(m[2])];
    const said = `${under100(hour)} ${!minute ? 'hundred' : minute < 10 ? `oh ${ONES[minute]}` : under100(minute)}`;
    const spoken = hour > 0 && hour < 10 ? `oh ${said}` : said;
    add({ kind: 'NUMBER', start: m.index, end: m.index + 4, spoken, confidence: 'HIGH' });
  }
  // Any other two figures about a colon: odds and scores ("10:1"), a guess worth hearing.
  for (const m of text.matchAll(/(?<![\p{L}\d:.,/])(\d{1,3}):(\d{1,3})(?![\d:]|[.,]\d)/gu)) {
    const spoken = `${numberToWords(Number(m[1]), style)} to ${numberToWords(Number(m[2]), style)}`;
    add({ kind: 'RANGE', start: m.index, end: m.index + m[0].length, spoken, confidence: 'MEDIUM' });
  }

  // Temperatures and angles: "20°C", "-5 °F", "20–25°C", "-10 to -5°C", "a 45° angle".
  const FIGURE = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)`;
  const FIGURES = String.raw`(?:(?<=^|\s)([-−]))?(?<![\d.,])${FIGURE}(?:(?:\s?[–-]\s?|\s+to\s+([-−])?)${FIGURE})?`;
  for (const m of text.matchAll(new RegExp(String.raw`${FIGURES}\s?°(?:\s?([CF])(?!\p{L}))?`, 'gu'))) {
    const [all, minus, one, minus2, other, letter] = m;
    const end = m.index + all.length;
    const single = (one === '1' && !other) || describesNoun(text.slice(0, m.index), text.slice(end));
    const say = (n: string) => decimalWords(n.replace(/,/g, ''), style);
    const scale = !letter ? '' : letter === 'C' ? ' Celsius' : ' Fahrenheit';
    const to = other ? ` to ${minus2 ? 'minus ' : ''}${say(other)}` : '';
    const figures = `${minus ? 'minus ' : ''}${say(one!)}${to}`;
    const spoken = `${figures} degree${single ? '' : 's'}${scale}`;
    add({ kind: 'NUMBER', start: m.index, end, spoken, confidence: 'HIGH' });
  }

  // Numbers that are names: "Flight 305", "Room 1408", "two Boeing 747s". Said figure by figure (four in pairs), unless
  // they count what follows ("a flight 300 miles long", "in one room 200 people").
  const NAMED = `\\b(?:${NUMBERED})\\s+(?:No\\.\\s?|number\\s)?(\\d{3,4})(s?)\\b(?![,.]\\d)`;
  const names = new Map<string, string>();
  for (const m of text.matchAll(new RegExp(NAMED, 'gi'))) {
    const digits = m[1]!;
    const end = m.index + m[0].length;
    const counts = !m[2] && ['MEASURE', 'PEOPLE', 'PLURAL'].includes(following(text.slice(end)).is);
    if (counts && /^\p{Ll}/u.test(m[0])) continue;
    const n = Number(digits);
    let said = digitsToWords(digits);
    if (digits[0] !== '0' && n % 100 === 0 && (n < 1000 || n % 1000 === 0)) said = numberToWords(n, style);
    else if (digits[0] !== '0' && digits.length === 4) said = pairWords(n);
    const start = end - m[2]!.length - digits.length;
    add({ kind: 'NUMBER', start, end, spoken: `${said}${m[2]}`, confidence: 'HIGH' });
    names.set(digits, said);
  }
  // The same number again in the same text is the same name: "a Boeing 727 … the 727's rear stairs".
  for (const m of text.matchAll(/(?<![\d.,:/-])\b(\d{3,4})(s?)\b(?![,.]\d|-\d)/g)) {
    const said = names.get(m[1]!);
    const end = m.index + m[0].length;
    const next = following(text.slice(end)).is;
    if (!said || YEAR_CUES.test(text.slice(0, m.index)) || !(m[2] || next === 'WORD' || next === 'END')) continue;
    add({ kind: 'NUMBER', start: m.index, end, spoken: `${said}${m[2]}`, confidence: 'HIGH' });
  }
  // The emergency number, unless it counts something or is the car: "called 911", "911 people died", "a Porsche 911".
  const RANG = /\b(?:(?:call|dial|phone|ring)s?|(?:call|phon)ed|diall?ed|rang|(?:call|phon|ring|dial|diall)ing)\s+$/i;
  for (const m of text.matchAll(/(?<![\d.,:/-])\b(911|999|112)\b(?![,.]\d|-\d)/g)) {
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    const after = text.slice(m.index + 3);
    const next = following(after);
    const car = /\bPorsche\s+$/i.test(before) || /^\s+(?:Turbo|Carrera|Targa|GT\d?)\b/.test(after);
    const line = /^\s+(?:emergency\s+)?(?:call|caller|operator|dispatcher|tape|recording)s?\b/i.test(after);
    const rung = RANG.test(before) && next.first !== 'times';
    // 911 is that number when nothing says otherwise; 999 and 112 only where someone rings them.
    const alone = m[1] === '911' && (next.is === 'WORD' || next.is === 'END');
    if (!line && !rung && !alone) continue;
    const spoken = m[1] === '911' && car ? 'nine eleven' : digitsToWords(m[1]!);
    add({ kind: 'NUMBER', start: m.index, end: m.index + 3, spoken, confidence: 'HIGH' });
  }

  // Fractions, never sent with a slash (a model may read text between slashes as phonemes): "1/3" → "one third", "2 1/2" → "two and a half".
  // A bare "3/4" may be a date or a name ("9/11"): a guess worth hearing, unless it is a mixed number or a share ("1/3 of").
  for (const m of text.matchAll(/(?<![\d/.,])\b(?:(\d{1,3})\s)?(\d{1,2})\/(\d{1,3})\b(?![/\d]|[.,]\d)/g)) {
    const num = Number(m[2]);
    const den = Number(m[3]);
    if (!num || num >= den) continue;
    const end = m.index + m[0].length;
    const part = m[1] && num === 1 ? `a ${fractionWords(1, den, style).replace(/^one /, '')}` : fractionWords(num, den, style);
    add({ kind: 'NUMBER', start: m.index, end, spoken: m[1] ? `${numberToWords(Number(m[1]), style)} and ${part}` : part, confidence: m[1] || /^\s+of\b/i.test(text.slice(end)) ? 'HIGH' : 'MEDIUM' });
  }

  // A season across two years: "1636/37", "1636/1637" (a guess worth hearing: read as a range).
  for (const m of text.matchAll(/(?<![\d/])\b(\d{4})\/(\d{2}|\d{4})\b(?![/\d])/g)) {
    const a = Number(m[1]);
    const b = m[2]!.length === 2 ? Math.floor(a / 100) * 100 + Number(m[2]) : Number(m[2]);
    if (b !== a + 1) continue;
    add({ kind: 'RANGE', start: m.index, end: m.index + m[0].length, spoken: `${yearToWords(a, style)} to ${yearToWords(b, style)}`, confidence: 'MEDIUM' });
  }

  // "c. 1637", "ca. 1637": about a year.
  for (const m of text.matchAll(/\b(?:c|ca)\.\s?(\d{4})\b/g)) {
    add({ kind: 'ABBREVIATION', start: m.index, end: m.index + m[0].length, spoken: `around ${yearToWords(Number(m[1]), style)}`, confidence: 'HIGH' });
  }

  // Ranges of years or numbers: "1636–1637", "1636-37", "10–12".
  for (const m of text.matchAll(/(?<!\d|\d[,.])\b(\d{1,4})\s?[–-]\s?(\d{1,4})\b(?!\d|[,.]\d)/g)) {
    const a = Number(m[1]);
    let b = Number(m[2]);
    const after = text.slice(m.index + m[0].length);
    // "10–15%": read with its "percent", below.
    if (/^\s?%/.test(after)) continue;
    // "1200–1500 people" counts; "1636–1637" is two years.
    const counted = ['MEASURE', 'PEOPLE'].includes(following(after).is) && !YEAR_CUES.test(text.slice(0, m.index));
    const years = m[1]!.length === 4 && a >= 1000 && !counted;
    if (years && m[2]!.length === 2) b = Math.floor(a / 100) * 100 + b;
    if (b <= a) continue;
    const say = (n: number) => (years ? yearToWords(n, style) : numberToWords(n, style));
    add({ kind: 'RANGE', start: m.index, end: m.index + m[0].length, spoken: `${say(a)} to ${say(b)}`, confidence: years ? 'HIGH' : 'MEDIUM' });
  }

  // Dates: "3 February" (UK "the third of February"), "February 3" ("February third").
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTHS})\\b`, 'g'))) {
    const d = Number(m[1]);
    if (d < 1 || d > 31) continue;
    const spoken = style === 'UK' ? `the ${ordinalWords(d, style)} of ${m[2]}` : `${m[2]} ${ordinalWords(d, style)}`;
    add({ kind: 'DATE', start: m.index, end: m.index + m[0].length, spoken, confidence: 'HIGH' });
  }
  for (const m of text.matchAll(new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\d)`, 'g'))) {
    const d = Number(m[2]);
    if (d < 1 || d > 31) continue;
    add({ kind: 'DATE', start: m.index, end: m.index + m[0].length, spoken: `${m[1]} ${ordinalWords(d, style)}`, confidence: 'HIGH' });
  }

  // Decades: "1630s".
  for (const m of text.matchAll(/\b(1[0-9]\d0|20\d0)['’]?s\b/g)) {
    add({ kind: 'DECADE', start: m.index, end: m.index + m[0].length, spoken: decadeWords(Number(m[1]), style), confidence: 'HIGH' });
  }

  // Percentages: "40%", "1,200%", "10–15%".
  for (const m of text.matchAll(/(?<![\d.,])(\d[\d,]*(?:\.\d+)?)(?:\s?[–-]\s?(\d+(?:\.\d+)?))?\s?%/g)) {
    const say = (n: string) => decimalWords(n.replace(/,/g, ''), style);
    const spoken = `${say(m[1]!)}${m[2] ? ` to ${say(m[2])}` : ''} percent`;
    add({ kind: 'PERCENT', start: m.index, end: m.index + m[0].length, spoken, confidence: 'HIGH' });
  }

  // Ordinals: "14th", "1st".
  for (const m of text.matchAll(/\b(\d{1,4})(st|nd|rd|th)\b/g)) {
    add({ kind: 'ORDINAL', start: m.index, end: m.index + m[0].length, spoken: ordinalWords(Number(m[1]), style), confidence: 'HIGH' });
  }

  // Decimals: "2.5".
  for (const m of text.matchAll(/\b\d+\.\d+\b/g)) {
    add({ kind: 'DECIMAL', start: m.index, end: m.index + m[0].length, spoken: decimalWords(m[0], style), confidence: 'HIGH' });
  }

  // Remaining numbers: years (four digits, 1000–2099) and quantities.
  for (const m of text.matchAll(/\b\d{1,3}(?:,\d{3})+\b|\b\d+\b/g)) {
    const raw = m[0];
    const end = m.index + raw.length;
    const n = toInt(raw);
    if (!raw.includes(',') && raw.length === 4 && n >= 1000 && n < 2100) {
      const read = yearOrCount(n, text.slice(Math.max(0, m.index - 40), m.index), text.slice(end));
      const spoken = read.year ? yearToWords(n, style) : numberToWords(n, style);
      add({ kind: read.year ? 'YEAR' : 'NUMBER', start: m.index, end, spoken, confidence: read.confidence });
      continue;
    }
    // A number that opens with a nought is a name ("Agent 007"), and one too long to be an amount is read as figures.
    const named = (raw.length > 1 && raw[0] === '0') || n >= 1e15;
    let spoken = named ? digitsToWords(raw.replace(/,/g, '')) : numberToWords(n, style);
    if (raw === '007') spoken = 'double oh seven';
    // "5 million" → "five million": the scale word after it stays as written.
    add({ kind: 'NUMBER', start: m.index, end, spoken, confidence: 'HIGH' });
  }
  return found.sort((a, b) => a.start - b.start).map((f) => ({ ...f, display: text.slice(f.start, f.end) }));
}

function decimalWords(s: string, style: NumberStyle): string {
  const [whole, frac] = s.split('.');
  const w = numberToWords(Number(whole), style);
  if (!frac) return w;
  const zero = style === 'UK' ? 'nought' : 'zero';
  return `${whole === '0' ? zero : w} point ${[...frac].map((d) => (d === '0' ? zero : ONES[Number(d)])).join(' ')}`;
}

/** An approved alias from the pronunciation list: a term said differently from how it is written. */
export interface AliasRule {
  term: string;
  alias: string;
}

export interface SpokenText {
  /** The text sent to the voice (before performance markup). */
  text: string;
  forms: SpokenForm[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The spoken version of a canonical text: numbers, dates and amounts in
 * words, and approved aliases in place of their terms. Everything else is
 * kept character for character.
 */
export function toSpoken(canonical: string, opts: { style?: NumberStyle; aliases?: readonly AliasRule[] } = {}): SpokenText {
  const style = opts.style ?? 'UK';
  const found: Found[] = [];
  // Aliases first: an approved alias wins over a number inside the same term.
  for (const a of [...(opts.aliases ?? [])].sort((x, y) => y.term.length - x.term.length)) {
    for (const m of canonical.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(a.term)}(?![\\p{L}\\p{N}])`, 'gu'))) {
      if (!found.some((f) => m.index < f.end && m.index + m[0].length > f.start)) found.push({ kind: 'ALIAS', start: m.index, end: m.index + m[0].length, spoken: a.alias, confidence: 'HIGH' });
    }
  }
  for (const f of findSpokenForms(canonical, style)) {
    if (!found.some((x) => f.start < x.end && f.end > x.start)) found.push(f);
  }
  found.sort((a, b) => a.start - b.start);
  let text = '';
  let at = 0;
  const forms: SpokenForm[] = [];
  for (const f of found) {
    text += canonical.slice(at, f.start) + f.spoken;
    at = f.end;
    forms.push({ kind: f.kind, start: f.start, end: f.end, display: canonical.slice(f.start, f.end), spoken: f.spoken, confidence: f.confidence });
  }
  text += canonical.slice(at);
  return { text, forms };
}

/** Rebuilds the spoken text from the canonical text and its recorded forms (used to verify a take before sending). */
export function applyForms(canonical: string, forms: readonly SpokenForm[]): string {
  let text = '';
  let at = 0;
  for (const f of [...forms].sort((a, b) => a.start - b.start)) {
    if (f.start < at || canonical.slice(f.start, f.end) !== f.display) throw new Error(`spoken form "${f.display}" does not match the canonical text at ${f.start}`);
    text += canonical.slice(at, f.start) + f.spoken;
    at = f.end;
  }
  return text + canonical.slice(at);
}

/** Where a canonical offset lands in the spoken text (an offset inside a form maps to the form's spoken range start). */
export function canonicalToSpoken(forms: readonly SpokenForm[], offset: number): number {
  let shift = 0;
  for (const f of [...forms].sort((a, b) => a.start - b.start)) {
    if (offset < f.start) break;
    if (offset < f.end) return f.start + shift;
    shift += f.spoken.length - (f.end - f.start);
  }
  return offset + shift;
}

/** What is left in a spoken text that a narrator cannot read as written (digits, symbols, a colon inside a word). */
export function unspokenLeft(spoken: string): string[] {
  return [...new Set([...spoken.matchAll(/[\d%&@#ƒ£$€¥₹¢°/\\]+|(?<=\p{L}):(?=\p{L})/gu)].map((m) => m[0]))];
}
