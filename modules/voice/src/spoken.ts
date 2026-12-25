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

/** Four figures and a scale are a quantity: "1200 million", never "1971 million-dollar deals". */
const SCALE_AFTER = /^\s+(?:hundred|thousand|million|billion|trillion)\b(?!-)/i;

/**
 * Words that are no noun a number could be counting or a sum could stand before (KI-973): "The 1971 was", "the $5
 * million he stole", "1971 brought riots". The verbs are the ones stories say of years and of money.
 */
const NOT_A_NOUN = words(`
  a an the this that these those his her hers its their theirs our my your each every some any no all both
  i he she it we they you him them us who whom whose which what when where why how
  nobody somebody anybody everybody someone anyone everyone nothing something anything everything
  one two three four five six seven eight nine ten eleven twelve several most many few half much such
  in on at by of for from to with without after before since until till during through into onto over under up down
  out off about around between against across along behind beyond near past toward towards via per than like as unless
  among amongst amid beneath below above upon beside underneath throughout within despite except
  besides less plus and or but nor so yet if because while though although once then now later earlier again also still
  never ever always back away inside outside worth each cash home together instead intact alone only just even
  itself himself herself themselves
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
const IT_WAS = /\b(?:was|is|became|then|when|now)\s+(?:(?:nearly|almost|still|already)\s+)?$/i;

/** A word that names more than one of something, by its ending ("bulbs", never "was", "famous", "class", "gang's"). */
const isPlural = (w: string) => /^\p{Ll}[^'’]{2,}s$/u.test(w) && !/(?:ss|us|is|news|lens)$/.test(w) && !NOT_A_NOUN.has(w);

/** Words before a number that count: "over 1250", "more than 1200"; "nearly 1250" and "some 1250" are guesses. */
const COUNTED_BEFORE = /\b(?:over|roughly|exactly|at\s+(?:least|most)|(?:more|fewer|less)\s+than|total\s+of)\s+$/i;
const COUNTED_PERHAPS = /\b(?:nearly|almost|some|all|another)\s+$/i;
/** What was paid, taken or counted is a quantity: "He paid 1250 for the ring" (KI-973). */
const TAKEN_BEFORE = new RegExp(
  String.raw`\b(?:pa(?:id|ys?)|costs?|worth|spen[dt]|owed|earned|charged|bid|ha[ds]|have|bought|sold|stole|took|` +
    String.raw`carried|won|lost|counted|numbered|weighed|killed)\s+$`,
  'i',
);
const IN_ALL = /^\s+(?:in\s+(?:all|total)(?!\s+\p{L})|altogether)\b/iu;
/** What a year is said to have done, or been: "1971 brought new leads", "1971 was the one". */
const YEAR_DID = words(`
  was is brought brings began begins came saw sees started starts ended ends became marked marks opened passed arrived
`);

/** A year stories tell of, more likely than a count: from 1500, and no round hundred but the two that are years. */
const likelyYear = (n: number) => n >= 1500 && (n % 100 !== 0 || n === 1900 || n === 2000);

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
  if (SCALE_AFTER.test(after) || COUNTED_BEFORE.test(before)) return count(true);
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
  const said = described || IT_WAS.test(before);
  if (IN_ALL.test(after)) return count(true);
  if (COUNTED_PERHAPS.test(before) && !IT_WAS.test(before)) return count(false);
  if (TAKEN_BEFORE.test(before) && (next.is === 'WORD' || next.is === 'END')) return count(false);
  switch (next.is) {
    case 'MEASURE':
      // "a 1971 dollar coin", but "a 1200 mile trek".
      return described && n % 50 && MEASURE_BEFORE_NOUN.has(next.first) ? year(false) : count(true);
    case 'PEOPLE':
      return count(!described);
    case 'COUNT':
      if (!described) return count(true);
      return likelyYear(n) ? year(false) : count(false);
    case 'PLURAL':
    case 'DESCRIBED':
      // "the 1971 riots" and "the 1971 bank robberies", but "the palace's 1200 rooms", "the 1344 stolen paintings".
      if (!described || !likelyYear(n)) return count(false);
      return year(ARTICLE.test(before));
    case 'WORD':
      if (said || YEAR_DID.has(next.first)) return year(true);
      if (/^\s+(?:to|and|or|through|until|till)\s+(?:1\d|20)\d\d\b/.test(after)) return year(true);
      // "about 1971 he left" is a year; "about 1250 in one night" may be either, and so is a year nothing speaks for.
      return n < 1100 ? count(false) : year(either && likelyYear(n));
    default:
      if (/\bthere\s+(?:were|are)\s+$/i.test(before)) return count(false);
      // "and 1237 FBI agents": before a capital, "and", "of" and "about" say as little of a year as nothing does.
      if (either && /^\s+\p{Lu}/u.test(after)) return year(false);
      return year(said || either || /^(?:[,.;:!?)…]|['’]s\b|\s*$)/.test(after));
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

/** Before a carrier that is no name: "in one cell", "on the crowded bus". */
const ONE_OF_THEM = /\b(?:an?|the|this|that|one|each|every|his|her|its|their|another)\s+(?:\p{Ll}+\s+)?$/iu;

/** A sum's number and scale, from where its digits start: "1.5 million", "20-million", "10m", "3,000". */
interface Amount {
  /** In words, without the currency ("one point five million"). */
  number: string;
  /** Its figure, without the scale: 1.5 in "1.5 million". */
  figure: number;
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
    figure: Number(`${toInt(m[1]!)}.${decimals || 0}`),
    whole: toInt(m[1]!),
    decimals: pointed ? '' : decimals,
    scale,
    length: m[0].length + (s ? s[0].length : 0),
  };
}

/** "one $5,000 ring", "a stolen $50 million painting"; "cost the museum $5 million last year" describes nothing. */
const FOR_ONE = new RegExp(
  String.raw`(?:\b(?:one|another|each|every)|(?:\b(?:an?|the|his|her|its|their)|\p{L}['’]s)\s+(?:` +
    String.raw`\p{Ll}+(?:ed|ing|al|ive|ous)|stolen|hidden|lost|last|first|second|third|next|only|own|same|single|` +
    String.raw`whole|entire|full|mere|big|small|new|old|rare|fake|extra|two|three|four|five))\s+$`,
  'iu',
);

/** Said of the money itself, so no noun it could describe: "the $5 million last year", "the $5 million held there". */
const NOT_DESCRIBED = words(`
  last next late early short due total overall altogether apiece overnight tonight abroad overseas upstairs downstairs
  elsewhere forever somewhere nowhere twice anyway somehow meanwhile upfront
  held sold lent laid caught hung threw drew withdrew wrote chose broke forgot drove flew fled fought sought
  blew slid ran burst burnt sank shrank swam spun stuck struck sprang tore wore woke froze led fed met rode shook slept
  swept swung crept clung meant built shone told taught thought dug
  vanish disappear remain belong seem sit stay go come fit weigh arrive
`);
/** The same, unless a noun follows: "the $11 million stolen that night", "the $20 million stolen painting" (KI-973). */
const PARTICIPLES = words(`
  stolen taken hidden given thrown shown written withdrawn drawn driven flown forgotten frozen broken blown chosen torn
  known seen lost missing
`);
/** Nouns, and words before one, that end as a verb or an adverb does. */
const STILL_A_NOUN = words('family monopoly supply assembly armed armoured armored failed botched attempted unsolved');
/** Those who take and lose money: "the $5 million police found", "the $200,000 thieves took". */
const WHO = words(`
  police thieves robbers burglars hijackers kidnappers smugglers gangsters crooks criminals hackers scammers
  detectives investigators agents officials prosecutors investors bankers dealers collectors
`);
/** Said between someone and what they did: "Cooper had never spent", "thieves quickly took". */
const ASIDE = /^(?:had|has|have|did|would|could|never|ever|once|then|later|also|still|only|just|\p{Ll}+ly)$/u;
/** What a thing does by itself: "the $5 million Rolex vanished", never "the $200,000 Cooper demanded". */
const ITSELF = new RegExp(
  '^(?:was|is|were|are|went|came|fell|lay|sat|stood|rose|grew|hung|sank|sold|' +
    '(?:remain|vanish|disappear|arriv|belong|surfac|resurfac|reappear|turn|seem|appear|exist)ed)$',
);
const TOOK = words(`
  took stole kept hid got gave made bought paid spent sent lost won found left brought saw held lent laid threw drew
  withdrew wrote chose broke forgot burnt put bet blew dug
`);
const HANDED = /^(?:paid|given|promised|offered|owed|handed|carrying|holding|hiding|demanding|spending|after)$/;

/**
 * The same in the present tense, which stories are told in (KI-973): "The $5 million vanishes" was said "the five
 * million dollar vanishes". Here, what money or a thing does by itself.
 */
const ITSELF_NOW = words(`
  vanishes disappears arrives belongs surfaces resurfaces reappears turns seems appears exists remains goes comes falls
  lies sits stands rises grows hangs sinks sells stays fits weighs lands waits lasts changes runs slides blows bursts
  burns melts shrinks floats flies spills drops slips leaks flows pours trickles evaporates dwindles rots dries moves
  travels passes lingers ends starts begins becomes proves happens means matters looks feels smells sounds jumps climbs
  swells soars doubles triples bounces sleeps includes equals adds shows heads walks drives rides rains covers piles
  stacks
`);
/** What money does, or someone does with it: "the $5 million buys silence", "the $200,000 Cooper gets". */
const EITHER_NOW = words(`
  takes gets gives makes buys pays keeps leaves needs brings lets helps saves earns feeds fills fuels sparks attracts
  tempts follows reaches crosses causes tells
`);
/** What someone does with it: "the $200,000 Cooper hides". Right after a sum it is a guess: it may be a noun. */
const TAKES_NOW = words(`
  steals hides spends sends loses wins finds sees holds lends throws draws wants demands owes carries counts collects
  borrows grabs stashes buries splits launders asks hands loads stuffs packs pockets uses digs gambles wastes swaps
  trades
`);
/** Whether a word right after a sum is a verb said of it: "the $5 million vanishes". */
const moneyDoes = (w: string) => ITSELF_NOW.has(w) || EITHER_NOW.has(w);
/** What several do, now: "the $5 million thieves take", "the $5 million widgets vanish". */
const SEVERAL_TAKE = words(`
  take steal keep hide get give make buy pay spend send lose win find leave bring see hold lend throw draw want need
  demand owe carry count collect earn borrow grab stash bury split launder
`);
const SEVERAL_DO = words(`
  vanish disappear arrive belong sit stay go come fall lie stand hang land wait fit weigh last seem
`);
/** "None of the $200,000 Cooper vanished with", "… Cooper ran off with was found": it is what they had with them. */
const HAD_WITH = new RegExp(
  String.raw`^\S+ (?:off |away |out )?with(?:$| (?:was|is|were|are|has|had|would|will|could|never|still|in|on|at)\b)`,
);
/** Of those above, what a person does to money as well: "the $17 million Ghantt blows on cars", "… Cooper drops". */
const LETS_GO = /^(?:blows|burns|drops)$/;
/** A word that says the one before it was a noun: "the $5 million changes were approved". */
const WERE = /^(?:was|were|are|had|have)$/;
/** What a verb is done to: "the $5 million Rolex needs a home", "the $5 million cost him his life". */
const OBJECT = new RegExp(
  '^(?:an?|the|this|that|his|her|its|their|my|our|your|him|them|it|me|us|you|no|' +
    'two|three|four|five|six|seven|eight|nine|ten)$',
);
/** Given to someone, so what follows is who gets it: "the $200,000 Cooper gives his wife". */
const GIVES = /^(?:gives|pays|sends|lends|hands|owes|asks|throws|tells|brings)$/;
/** When, not what: "the $200,000 Cooper takes that night", "… takes the next day". */
const WHEN = /^(?:next|same|following|night|morning|afternoon|evening|(?:minute|hour|day|week|month|year)s?)$/;
/** Said alike as a noun and in the past: "the $5 million hit" and "the $5 million hit the floor". */
const DID_OR_NOUN = /^(?:hit|cut|bet|set|split|spread|shot|cost)$/;
const SHARED_OUT = /^(?:split|spread) (?:between|among|amongst|across|over)$/;
/**
 * Plurals a sum is said before. Any other word in -s may be a verb not listed here, so it is a guess: "the $5 million
 * funds the rebels", "the $5 million funds".
 */
const THINGS = words(`
  diamonds jewels gems stones pearls emeralds rubies sapphires necklaces bracelets tiaras crowns rings watches clocks
  medals bonds shares stocks cheques checks cars trucks boats yachts ships planes jets horses bottles wines violins
  guitars pictures canvases prints sketches portraits tapestries books manuscripts vases statues sculptures
  masterpieces fakes copies homes houses mansions villas flats estates farms hotels offices headquarters premises
  stores shops casinos losses debts loans fines fees taxes bribes ransoms rewards prizes jackpots awards gifts deals
  contracts policies lawsuits budgets salaries wages bonuses profits sales goods assets reserves deposits heists thefts
  robberies burglaries forgeries raids scams frauds schemes swindles hoaxes hauls hoards treasures parcels packages
  crates sacks bags safes vaults drugs arms weapons guns sports securities series
`);
const isThings = (w: string) => THINGS.has(w) || /[aeiouy]\p{L}*ings$|(?:ment|[st]ion|ist)s$/u.test(w);

/** Whether a word can be the noun a sum describes; "he'd hidden" and "isn't there" say of the money itself. */
function isNoun(w = ''): boolean {
  const word = w.replace(/['’](?:d|ll|re|ve|s)$/, '');
  if (!/^\p{Ll}/u.test(w) || /n['’]t$/.test(w) || NOT_A_NOUN.has(word) || NOT_DESCRIBED.has(word)) return false;
  return STILL_A_NOUN.has(w) || !/(?:ed|ly)$/.test(w);
}

/**
 * What the words after a name or a plural say of the sum before it: TAKEN ("the $200,000 | Cooper took"), OF_ITSELF
 * ("the $5 million | Rolex vanished"), UNCLEAR ("the $200,000 | Cooper was given"), or null (no verb follows).
 * `several`: they are said of more than one, so "take" is a verb as "takes" is.
 */
function doneBy(said: readonly string[], several = false): 'TAKEN' | 'OF_ITSELF' | 'UNCLEAR' | null {
  if (!said.length) return null;
  const at = said.findIndex((w) => !ASIDE.test(w));
  const verb = said[at] ?? '';
  const then = said[at + 1] ?? '';
  if (at >= 0 && HAD_WITH.test(said.slice(at).join(' '))) return 'TAKEN';
  if (LETS_GO.test(verb) && !OBJECT.test(then)) return 'UNCLEAR';
  if (ITSELF.test(verb) || ITSELF_NOW.has(verb)) return HANDED.test(then) ? 'UNCLEAR' : 'OF_ITSELF';
  if (TOOK.has(verb) || /\p{Ll}ed$/u.test(verb)) return 'TAKEN';
  if (EITHER_NOW.has(verb) || TAKES_NOW.has(verb)) {
    if (HANDED.test(then)) return 'UNCLEAR';
    if (verb === 'gets' && (PARTICIPLES.has(then) || /ed$/.test(then))) return 'OF_ITSELF';
    // "the $200,000 Cooper gets in cash", but "the $5 million Rolex needs a home": its verb has what it is done to.
    if (!OBJECT.test(then) && !isNoun(then)) return 'TAKEN';
    return GIVES.test(verb) || WHEN.test(said[at + 2] ?? '') ? 'UNCLEAR' : 'OF_ITSELF';
  }
  if (several && SEVERAL_TAKE.has(verb)) return 'TAKEN';
  if (several && SEVERAL_DO.has(verb)) return 'OF_ITSELF';
  return at ? 'UNCLEAR' : null;
}

/** Whether a sum is said before the noun it describes, so in the singular; `sure` false: worth a listen. */
interface Describes {
  noun: boolean;
  sure: boolean;
}

/**
 * A sum said before the noun it describes is singular: "a fifty thousand dollar reward", "in twenty dollar bills". It
 * is not in "the eleven million dollars stolen that night", "the two hundred thousand dollars Cooper took" or "the five
 * million dollars vanishes" (KI-973): where a verb says so it stays plural, and so it does, as a guess, where the word
 * after it may be a verb or a noun.
 */
function describesNoun(before: string, after: string): Describes {
  const yes = { noun: true, sure: true };
  const no = { noun: false, sure: true };
  if (/^-\p{Ll}/u.test(after)) return yes;
  if (/^\s+(?:bank)?(?:bill|note|coin|chip|ticket|stamp)s?\b/.test(after)) return yes;
  // "a $5 million, two-year deal".
  if (ARTICLE.test(before)) return /^(?:\s+\p{L}|,\s+\p{Ll}+-)/u.test(after) ? yes : no;
  const lead = before.slice(-60);
  if (!/^\s+\p{L}/u.test(after) || !(DETERMINERS.test(lead) || FOR_ONE.test(lead))) return no;
  // The words up to the next stop; the one after an initial ("D.B. Cooper") is none.
  const clause = after
    .slice(0, 120)
    .replace(/\b(\p{Lu})\.\s?(?=\p{Lu})/gu, '$1 ')
    // "Biggs and his gang", "Biggs and Reynolds": one or more, who did the same.
    .replace(/(?<=\p{Lu}\p{L}*)\s+and\s+(?:(?=\p{Lu})|(?:his|her|their|the)\s+\p{Ll}+)/gu, ' ');
  const said = /^[^.,;:!?()"“”…–—]*/.exec(clause)![0].trim().split(/\s+/);
  const named = said.findIndex((w) => !/^\p{Lu}/u.test(w));
  // "his $5 million Rolex."
  if (named < 0) return yes;
  const guess = { noun: false, sure: false };
  const next = said[named]!;
  const then = said[named + 1] ?? '';
  if (named) {
    // "the $200,000 Dan Cooper took", "the $5 million Rolex in his bag", but "the $500 million Gardner theft".
    const by = doneBy(said.slice(named));
    if (by) return by === 'TAKEN' ? no : by === 'UNCLEAR' ? guess : yes;
    if (!isNoun(next) || PARTICIPLES.has(next)) return yes;
  }
  if (PARTICIPLES.has(next)) return isNoun(then) && !TIME_MEASURES.has(then) ? { noun: true, sure: false } : no;
  // "The $5 million vanishes", "the $5 million buys silence", but "the $5 million changes were approved".
  if (!named && moneyDoes(next)) return WERE.test(then) ? yes : no;
  if (!isNoun(next)) return no;
  if (!named && DID_OR_NOUN.test(next) && (OBJECT.test(then) || SHARED_OUT.test(`${next} ${then}`))) return guess;
  // "the $5 million Burke's crew stole".
  const who = WHO.has(next) || COUNTED.has(next) || /['’]s$/.test(said[named - 1] ?? '');
  const by = who || isPlural(next) ? doneBy(said.slice(named + 1), true) : null;
  // "the $5 million thieves took" is clear; "the $5 million banks lost" may be a kind of bank.
  if (by && !(by === 'OF_ITSELF' && !who)) return { noun: false, sure: who };
  if (by || who || !isPlural(next) || isThings(next)) return yes;
  // A plural or a verb, and nothing says which: after a name more likely a plural ("the $500 million Gardner works").
  return named ? { noun: true, sure: false } : guess;
}

/** "from $45 to $450 million", "from just $45 to…", "turned $45 to…": a price then and a price now, or a range. */
const FROM = new RegExp(
  String.raw`\b(?:from|turn(?:s|ed|ing)?)\s+` +
    String.raw`(?:(?:an?|just|only|mere|barely|about|around|roughly|nearly|almost|some|under|over)\s+){0,3}$`,
  'i',
);
/** "Estimates range from $1 to $10 million", "anywhere from…": a range, however far apart its ends. */
const RANGED = new RegExp(
  String.raw`\b(?:rang(?:e|es|ed|ing)|var(?:y|ies|ied|ying)|anywhere|somewhere|anything|estimate[sd]?|valued|worth)` +
    String.raw`\s+(?:(?:at|\p{Ll}+ly)\s+)?from\s+(?:\p{Ll}+\s+){0,3}$`,
  'iu',
);
/** How many times larger the second sum may be for the two to be of one size: "from $5 to $10 million". */
const ONE_SIZE = 5;

/**
 * Whether the first of two sums takes the scale of the second: "$1.5 to 2 million", "$5 to $10 million" (KI-973).
 * `sure` false: it can be read both ways, so it is worth a listen.
 */
function sharesScale(
  first: Amount,
  second: Amount,
  o: { signed: boolean; between: boolean; before: string },
): { shares: boolean; sure: boolean } {
  if (!second.scale || first.scale || first.whole >= 1000 || first.figure >= second.figure) {
    return { shares: false, sure: true };
  }
  const before = o.before.slice(-100);
  // Whatever verb leads to it ("went", "jumps", "to go", none), "from $45 to $450 million" is two prices far apart.
  const apart = FROM.test(before) && !RANGED.test(before) && second.figure > first.figure * ONE_SIZE;
  // Without a second sign the scale is said of both.
  if (!o.signed) return { shares: true, sure: !apart };
  // "$1.50" is a price; "$1.5" is half of what is counted.
  if (first.decimals.length === 2) return { shares: false, sure: first.decimals.endsWith('0') };
  if (first.decimals || o.between) return { shares: true, sure: true };
  return { shares: !apart, sure: false };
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
  const WHOSE = Object.keys(DOLLARS_OF).join('|');
  const SUM = `(?:(?<![\\p{L}\\d])(${WHOSE})(?=\\$))?(ƒ|£|\\$|€|¥|₹|\\bfl\\.?)\\s?(?=\\d)`;
  // A second sum of the same currency: "$10-15 million", "$500,000–$1 million", "$5 to $10 million".
  const JOINED = new RegExp(`^(\\s?[–-]\\s?|\\s+(?:to|and|or)\\s+)((?:(?:${WHOSE})(?=\\$))?[ƒ£$€¥₹])?(?=\\d)`);
  for (const m of text.matchAll(new RegExp(SUM, 'gu'))) {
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
    const joined = JOINED.exec(text.slice(end));
    const same = joined && (!joined[2] || joined[2] === sign || joined[2] === `${m[1] ?? ''}${sign}`);
    const second = same ? amountAt(text.slice(end + joined[0].length), style) : null;
    let spoken: string;
    let sure = true;
    // The first, said with the scale of the second: "$1.5-2 million" is "one point five to two million dollars".
    const scaled = () => amountAt(text.slice(from), style, true)!;
    if (joined && second && /[–-]/.test(joined[1]!)) {
      end += joined[0].length + second.length;
      const of = describesNoun(before, text.slice(end));
      sure = of.sure;
      const start = second.scale && !first.scale && first.whole < 1000 ? scaled() : first;
      const cents = !!(start.decimals || second.decimals);
      const opens = cents ? moneyWords(start, unit, whose, of.noun, style) : start.number;
      spoken = `${opens} to ${moneyWords(second, unit, whose, of.noun, style)}`;
    } else {
      const word = joined?.[1]!.trim() ?? '';
      const between = word === 'and' && /\bbetween\s+$/i.test(before);
      const signed = !!joined?.[2];
      const past = joined && second ? end + joined[0].length + second.length : end;
      // "$3 and 4 million tulips", "$3 to 4 million people": the second figure counts something else.
      const after = following(text.slice(past));
      const counted = ['PEOPLE', 'PLURAL', 'DESCRIBED', 'COUNT'].includes(after.is) && !moneyDoes(after.first);
      const counts = !signed && counted;
      const linked = second && !counts && (word !== 'and' || between);
      const link = linked ? sharesScale(first, second, { signed, between, before }) : { shares: false, sure: true };
      sure = link.sure;
      if (second && link.shares) {
        // "$1.5 to 2 million" was "one dollar and fifty cents to two million": the two are one sum, said together.
        end = past;
        const of = describesNoun(before, text.slice(end));
        sure &&= of.sure;
        spoken = `${scaled().number} ${word} ${moneyWords(second, unit, whose, of.noun, style)}`;
      } else {
        const of = describesNoun(before, text.slice(end));
        sure &&= of.sure;
        spoken = moneyWords(first, unit, whose, of.noun, style);
      }
    }
    // "$1.5 million dollars" and "a $1.5 million-dollar deal" say the currency themselves.
    const named = new RegExp(`^[\\s-](?:${unit.one}|${unit.many})\\b`).test(text.slice(end));
    if (named) spoken = spoken.replace(/\s\S+$/, '');
    add({ kind: 'CURRENCY', start: m.index, end, spoken, confidence: sure ? 'HIGH' : 'MEDIUM' });
  }
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3})\s?¢/g)) {
    const end = m.index + m[0].length;
    const single = m[1] === '1' || describesNoun(text.slice(0, m.index), text.slice(end)).noun;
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
    const single = (one === '1' && !other) || describesNoun(text.slice(0, m.index), text.slice(end)).noun;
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
  const named = (digits: string) => {
    const n = Number(digits);
    if (digits[0] !== '0' && n % 100 === 0 && (n < 1000 || n % 1000 === 0)) return numberToWords(n, style);
    return digits[0] !== '0' && digits.length === 4 ? pairWords(n) : digitsToWords(digits);
  };
  for (const m of text.matchAll(new RegExp(NAMED, 'gi'))) {
    const digits = m[1]!;
    const last = m.index + m[0].length;
    // "Room 217-219" is both of them; a "747-400" is one aircraft.
    const upTo = m[2] ? undefined : /^[–-](\d{3,4})\b(?![,.]\d|[–-]\d)/.exec(text.slice(last))?.[1];
    const to = upTo !== undefined && Number(upTo) > Number(digits) ? upTo : null;
    const end = last + (to ? to.length + 1 : 0);
    const after = text.slice(end);
    const next = following(after).is;
    // "in one cell 150 hungry men waited": with "one" or "the" before it the cell is no name, and the men are counted.
    const one = ONE_OF_THEM.test(text.slice(Math.max(0, m.index - 40), m.index));
    const counts = ['MEASURE', 'PEOPLE', 'PLURAL', ...(one ? ['DESCRIBED', 'COUNT'] : [])].includes(next);
    if (!m[2] && (counts || SCALE_AFTER.test(after)) && /^\p{Ll}/u.test(m[0])) continue;
    const said = named(digits);
    const start = last - m[2]!.length - digits.length;
    const spoken = to ? `${said} to ${named(to)}` : `${said}${m[2]}`;
    add({ kind: to ? 'RANGE' : 'NUMBER', start, end, spoken, confidence: 'HIGH' });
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
    // "In 911 the Vikings came", "the year 911", "911 million": a year, and a quantity.
    const early = /\b(?:in|by)\s+$/i.test(before) && (/^\s*,/.test(after) || NOT_A_NOUN.has(next.first));
    const dated = early || /\byear\s+$/i.test(before) || /^\s+(?:AD|BC|CE|BCE)\b/.test(after);
    // 911 is that number when nothing says otherwise; 999 and 112 only where someone rings them.
    const open = next.is === 'WORD' || next.is === 'END';
    const alone = m[1] === '911' && open && !dated && !SCALE_AFTER.test(after);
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
      const [asYear, asCount] = [yearToWords(n, style), numberToWords(n, style)];
      const spoken = read.year ? asYear : asCount;
      // "two thousand" is said for either: nothing was guessed.
      const confidence = asYear === asCount ? 'HIGH' : read.confidence;
      add({ kind: read.year ? 'YEAR' : 'NUMBER', start: m.index, end, spoken, confidence });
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
