/**
 * Text matching for the evidence rules: are a story's people and figures in
 * the evidence it cites? Deliberately simple and deterministic, so every
 * decision can be explained in a normalization note and tested.
 */

import { SECOND_NUMBER } from '@docengine/core';

/** Lower-case, accents stripped, typographic quotes and dashes unified, whitespace collapsed. */
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[‐-―]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Word tokens (letters and digits) of a text. */
export function wordTokens(s: string): string[] {
  return normalize(s)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// ── People ───────────────────────────────────────────────────────────────────

const NAME_PARTICLES = new Set(['van', 'de', 'der', 'den', 'von', 'la', 'le', 'du', 'di', 'da', 'het', 'ten', 'ter', 'of', 'the', 'and', 'jr', 'sr', 'st']);
const NAME_TITLES = new Set(['sir', 'lord', 'lady', 'mr', 'mrs', 'dr', 'captain', 'mayor', 'burgomaster', 'widow', 'master']);
/** Titles written short, with a full stop or without ("Sgt. Tilley", "Mrs Dunn"). */
const SHORT_TITLES = (
  'mr mrs ms dr mme mlle messrs prof rev fr hon gen col maj lt sgt cpl capt det insp supt cmdr adm gov sen'
).split(' ');
/**
 * Ranks and offices (KI-996). Many are surnames too, so each is a title only at the start of a name and only before
 * another word of it: "Colonel Winfield Scott" is Winfield Scott, "Martin Luther King" and "John Major" stay whole.
 */
const LEADING_TITLES = new Set([
  ...(
    'general colonel major lieutenant sergeant corporal private admiral commander marshal president governor senator ' +
    'minister chancellor secretary ambassador king queen emperor kaiser prince princess duke duchess earl count ' +
    'countess baron baroness judge professor doctor miss madame mademoiselle monsieur chief superintendent detective ' +
    'inspector constable sheriff officer agent father sister bishop cardinal pope saint'
  ).split(' '),
  ...SHORT_TITLES,
]);
/** Particles that may stand between a title and a surname ("General van der Berg"); "Prince of Wales" stays whole. */
const SURNAME_PARTICLES = new Set(['van', 'de', 'der', 'den', 'von', 'la', 'le', 'du', 'di', 'da', 'het', 'ten', 'ter']);
/** What ends the name of a place, where a rank is a word of the name ("King Street", "Queen Victoria Hospital"). */
const PLACE_ENDS = new Set(
  (
    'street road lane avenue square place park bridge palace castle house hall hotel station hospital harbour harbor ' +
    'island college school club'
  ).split(' '),
);

/** A name in two parts: the ranks and offices before it, and the rest. */
function splitTitles(name: string): { titles: string[]; bare: string } {
  const words = name.trim().split(/\s+/);
  const word = (i: number) => wordTokens(words[i] ?? '')[0] ?? '';
  if (PLACE_ENDS.has(word(words.length - 1))) return { titles: [], bare: name };
  const isTitle = (i: number) => LEADING_TITLES.has(normalize(words[i]!).replace(/\.$/, ''));
  const isName = (i: number) => /^\p{Lu}/u.test(words[i]!) || SURNAME_PARTICLES.has(word(i));
  let from = 0;
  while (from < words.length - 1 && isTitle(from) && isName(from + 1)) from++;
  return { titles: words.slice(0, from).map((_, i) => word(i)), bare: words.slice(from).join(' ') };
}

/** Titles that alone say something else, or nothing: "They miss the train" does not speak of Miss Dunn. */
const NEVER_ALONE = new Set([...'miss saint count private chief'.split(' '), ...SHORT_TITLES]);

/**
 * The ranks and offices before a name that a telling may call the person by alone: "the judge" is Judge Proefman. They
 * are no part of the name nameTokens gives, so a check of what is said about somebody asks for them here (KI-996).
 */
export const titleWords = (name: string): string[] => splitTitles(name).titles.filter((t) => !NEVER_ALONE.has(t));

/**
 * Tokens that identify a person: no particles, titles or initials. A name that has nothing else ("Li Bo", "General Wu")
 * keeps its two-letter words (KI-996): without them such a person was never in the evidence. Two-letter tokens come
 * from there only, and nameGrounded and mentionsName look for them as a name is written, not as loose words.
 */
export function nameTokens(name: string): string[] {
  const { bare } = splitTitles(name);
  const identifies = (t: string) => t.length >= 3 && !NAME_PARTICLES.has(t) && !NAME_TITLES.has(t) && !/^\d+$/.test(t);
  const tokens = wordTokens(bare).filter(identifies);
  if (tokens.length > 0) return tokens;
  const written = bare.split(/\s+/).filter((w) => /^\p{Lu}\p{L}/u.test(w) && !w.endsWith('.')).flatMap(wordTokens);
  const short = written.filter((t) => !NAME_TITLES.has(t) && !['of', 'the', 'and'].includes(t));
  return short.some((t) => t.length === 2 && !NAME_PARTICLES.has(t)) ? short : [];
}

/** Tokens of a name that is short words only. */
const isShortName = (tokens: readonly string[]) => tokens.some((t) => t.length < 3);

/** Everyday two-letter words: one alone, with its capital, starts a sentence ("No one came") and names nobody. */
const SHORT_WORDS = new Set('am an as at be by do go he if in is it me my no of oh ok on or so to up us we'.split(' '));

/**
 * Do these words stand next to each other in the text, each with a capital ("Li Bo", "LI BO")? A name that is one
 * everyday word ("Dr. No") counts only inside a sentence, where nothing but a name has the capital.
 */
function writtenAsName(text: string, tokens: readonly string[]): boolean {
  const plain = text.normalize('NFKD').replace(/\p{M}/gu, '');
  const everyday = tokens.length === 1 && SHORT_WORDS.has(tokens[0]!);
  const before = everyday ? '(?<=(?:[\\p{L}\\p{N},;]|(?:Mrs?|Ms|Dr)\\.) )' : '(?<![\\p{L}\\p{N}])';
  const words = tokens.map((t) => `(?:${t[0]!.toUpperCase()}${t.slice(1)}|${t.toUpperCase()})`).join('[\\s-]+');
  return new RegExp(`${before}${words}(?![\\p{L}\\p{N}])`, 'u').test(plain);
}

/** True when a and b differ by at most one inserted, deleted or substituted letter. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < s.length && j < l.length) {
    if (s[i] === l[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (s.length === l.length) i++;
    j++;
  }
  return edits + (l.length - j) + (s.length - i) <= 1;
}

/** A searchable set of the words in some evidence. */
export class WordIndex {
  private readonly words: Set<string>;
  /** Longer words, for tolerant matching of early-modern spelling variants. */
  private readonly long: string[];
  /** The words it writes with a capital, read when first asked for. */
  private capitals: WordIndex | null = null;

  constructor(private readonly text: string) {
    this.words = new Set(wordTokens(text));
    this.long = [...this.words].filter((w) => w.length >= 5);
  }

  has(word: string): boolean {
    if (this.words.has(word)) return true;
    return word.length >= 5 && this.long.some((w) => withinOneEdit(w, word));
  }

  /** Is the word written with a capital somewhere, as a name is ("Baker", not "a baker")? */
  names(word: string): boolean {
    this.capitals ??= new WordIndex(rawWords(this.text).filter((w) => /^\p{Lu}/u.test(w)).join(' '));
    return this.capitals.has(word);
  }

  /** A name of short words, as it is written (KI-996). */
  hasName(tokens: readonly string[]): boolean {
    return tokens.every((t) => this.words.has(t)) && writtenAsName(this.text, tokens);
  }
}

/**
 * Is this person's name in the evidence? Every identifying token must appear
 * (tolerating one letter's difference in longer tokens: early-modern spelling
 * varies, e.g. Winkel/Winckel), so an invented first name or surname added to
 * a real one is caught.
 */
export function nameGrounded(name: string, index: WordIndex): boolean {
  const tokens = nameTokens(name);
  if (isShortName(tokens)) return index.hasName(tokens);
  return tokens.length > 0 && tokens.every((t) => index.has(t));
}

/** Does a text mention this person (by any identifying token of their name)? */
export function mentionsName(text: string, name: string): boolean {
  const words = new Set(wordTokens(text));
  const tokens = nameTokens(name);
  if (isShortName(tokens)) return writtenAsName(text, tokens);
  const surname = tokens.at(-1);
  return surname !== undefined && words.has(surname);
}

// ── Figures ──────────────────────────────────────────────────────────────────

const FIGURE = /\d{1,3}(?:[,.]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

/**
 * Figures in a text, normalized ("5,200" and "5.200" → "5200", "1630s" →
 * "1630", "17th" → "17"). Figures below 10 are ignored: small counts are too
 * common to check and rarely the facts a viewer remembers.
 */
export function extractFigures(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(FIGURE)) {
    const raw = m[0];
    const value = /^\d{1,3}(?:[,.]\d{3})+$/.test(raw) ? raw.replace(/[,.]/g, '') : raw.replace(/,/g, '');
    const n = Number(value);
    if (!Number.isFinite(n) || n < 10) continue;
    out.add(String(n));
  }
  return [...out];
}

/** Four-digit years: checked against the whole dossier rather than a story's own claims. */
export function isYear(figure: string): boolean {
  const n = Number(figure);
  return Number.isInteger(n) && n >= 1000 && n <= 2100;
}

/** A range of years with its second one written short ("1860-72", "1859–60"); not a date ("2010-12-05"). */
const SHORT_YEAR_RANGE = /(?<![\d.,-])(1\d|20)(\d\d)(\s?[-–—/]\s?)(\d\d)(?![\d%]|[-–—/.,]\d)/g;

/** A text with both years of its ranges in full ("1860-72" → "1860-1872"): the 72 is a year, not a number (KI-996). */
export function fullYearRanges(text: string): string {
  return text.replace(SHORT_YEAR_RANGE, (all, century: string, from: string, dash: string, to: string) =>
    Number(to) > Number(from) ? `${century}${from}${dash}${century}${to}` : all,
  );
}

/** A decade or a century: how extractFigures reads it, and its years. */
export interface YearPeriod {
  figure: string;
  from: number;
  to: number;
}

/** "the 1850s", "the 1850's", "the 19th century", "19th-century". */
const YEAR_PERIOD = /(?<!\d)(1\d|20)(\d)0['’]?s(?!\p{L})|(?<!\d)(1\d|2[01])(?:st|nd|rd|th)(?=[\s-]+centur(?:y|ies))/giu;

/**
 * The decades and centuries a text writes in digits, and the text without them (KI-996): each names some years and
 * counts nothing. "The 1800s" is read as the century.
 */
export function yearPeriods(text: string): { periods: YearPeriod[]; rest: string } {
  const periods: YearPeriod[] = [];
  const rest = text.replace(YEAR_PERIOD, (_all, hundreds?: string, ten?: string, nth?: string) => {
    const from = nth !== undefined ? (Number(nth) - 1) * 100 : Number(`${hundreds}${ten}0`);
    periods.push({ figure: nth ?? String(from), from, to: from + (ten === '0' || nth !== undefined ? 99 : 9) });
    return ' ';
  });
  return { periods, rest };
}

/** A year as evidence writes it: "1855", never the sum "1,200". */
const YEAR = /(?<![\d.,])(?:1\d|20)\d\d(?![\d,.]*\d)/g;
/** The tenth to the twenty-first century in words. */
const CENTURY_WORDS = (
  'tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth ' +
  'twenty-first'
).split(' ');

/** Does this evidence state a decade or century: by a year in it, or by naming it or a decade of it (KI-996)? */
export function statesPeriod(evidence: string, p: YearPeriod): boolean {
  const text = fullYearRanges(evidence);
  const within = (from: number, to: number) => from >= p.from && to <= p.to;
  if ([...text.matchAll(YEAR)].some((m) => within(Number(m[0]), Number(m[0])))) return true;
  if (yearPeriods(text).periods.some((q) => within(q.from, q.to))) return true;
  const inWords = CENTURY_WORDS[Number(p.figure) - 10];
  return inWords !== undefined && new RegExp(`\\b${inWords}[\\s-]+centur`, 'i').test(text);
}

// ── Figures as narration says them (KI-925) ──────────────────────────────────
// A script says figures in words ("thirty-nine billion") and with scale words ("39 million"), which the digits above
// do not read: a figure in words was never checked, and "39 thousand" matched evidence of "39 million". The number
// words are read whole, after modules/writing/src/money.ts (parseAmount) and modules/script/src/episode.ts
// (spokenNumbers, NUMBER_IDIOMS): those packages depend on this one, so their readers cannot be imported here.

const UNIT_WORDS = new Map(Object.entries({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 }));
const TEN_WORDS = new Map(Object.entries({ twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }));
const SCALE_WORDS = new Map(Object.entries({ hundred: 100, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000, trillion: 1_000_000_000_000 }));
const isNumberWord = (w: string) => UNIT_WORDS.has(w) || TEN_WORDS.has(w) || SCALE_WORDS.has(w);
/** A part of something, before a scale word: "half a million" is not a million. */
const FRACTION_WORDS = new Set(['half', 'quarter', 'quarters', 'third', 'thirds']);
/** Ordinals after a number make it one ("twenty first", "the one hundred and first"): a place in a row, no figure. */
const ORDINAL_WORDS = new Set(
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth hundredth thousandth millionth billionth'.split(' '),
);
/** After a number, they make it a decade or a century said in words ("the nineteen nineties", "the eighteen hundreds"). */
const DECADE_WORDS = new Set(['twenties', 'thirties', 'forties', 'fifties', 'sixties', 'seventies', 'eighties', 'nineties', 'hundreds']);
/** Between two years said in words, they make a range of them ("sixteen thirty-six to thirty-seven"). */
const YEAR_RANGE_WORDS = new Set(['to', 'and', 'or', 'through']);
/** Only marks and white space, and at least one mark: what stands between the numbers of a count ("Ten. Nine. Eight."). */
const COUNT_MARKS = /^\s*[.,;:!?…—–-][\s.,;:!?…—–-]*$/;
const idioms = (phrases: readonly string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrases.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
const FIGURES_OF_SPEECH = [
  'one in a (?:hundred|thousand|million|billion)',
  '(?:a|one) (?:hundred|thousand|million|billion)[- ]to[- ]one',
  'a thousand times (?:no|yes)',
  'nine times out of ten',
  'ten out of ten',
  '(?:a|one) hundred(?: and ten)? per ?cent',
  'a (?:hundred|thousand) years (?:later|on)',
  'in a million years',
  'worth a thousand words',
  'a (?:hundred|thousand|million) and one',
  'forty winks',
  'fifty[- ]fifty',
];
/** Figures of speech that state no figure ("one in a million", "a hundred percent", "nine times out of ten"). */
const NUMBER_IDIOMS = idioms(FIGURES_OF_SPEECH);
/**
 * In narration, hyperbole and rankings as well ("a thousand times", "a million ways", "twenty-four hours a day", "top
 * ten"). Evidence is read without them: there the words may be the figure a script restates ("a thousand times the wage").
 */
const NARRATION_IDIOMS = idioms([...FIGURES_OF_SPEECH, 'a (?:hundred|thousand|million) (?:times|ways|reasons)', 'twenty[- ]four hours a day', 'top (?:ten|twenty|thirty|forty|fifty|hundred)']);

/** A figure a text states, read the way narration says it. */
export interface StatedFigure {
  /** As a number: plain digits as extractFigures gives them; the whole value of one in words or with a scale word. */
  figure: string;
  /** As written, when it is in words or has a scale word ("thirty-nine billion", "39 thousand"); null: plain digits. */
  said: string | null;
  /** The number its scale word multiplies ("39 million" and "thirty-nine million": "39"); null without a scale word. */
  multiplier: string | null;
  /** The size of its last stated digit ("forty million": 10,000,000; "39.5 million": 100,000): what it may round to. */
  step: number;
  /** The words before it say that it is rounded, and where the true figure lies; absent: they say nothing (KI-997). */
  side?: RoundedSide;
}

/** What some evidence states: every figure's value, the digits that stand with no scale word, and those with one. */
export interface FigureEvidence {
  values: ReadonlySet<number>;
  /** The values that count or measure something: "two thousand coins" is not the year 1911 rounded up (KI-999). */
  counts: ReadonlySet<number>;
  plain: ReadonlySet<string>;
  scaled: ReadonlySet<string>;
}

/** What several pieces of evidence state, as one. */
export function mergedEvidence(parts: readonly FigureEvidence[]): FigureEvidence {
  const all = <T>(pick: (e: FigureEvidence) => ReadonlySet<T>) => new Set(parts.flatMap((e) => [...pick(e)]));
  return {
    values: all((e) => e.values),
    counts: all((e) => e.counts),
    plain: all((e) => e.plain),
    scaled: all((e) => e.scaled),
  };
}

// ── Rounded figures (KI-996, KI-997, KI-999) ─────────────────────────────────
// One rule for the search for stories, the plan, the script and the presenter: an honest rounding of a sum that a cited
// claim gives is no mistake, in words or in digits. Digits alone say a figure to the last one, so in digits it is a
// rounding only after a word that says so. That word also says on which side the true figure lies.

/** Where the true figure lies: over the one that is said ("more than 200"), under it ("nearly 800,000"), or near it. */
export type RoundedSide = 'OVER' | 'UNDER' | 'NEAR';

const ROUNDING_WORDS: Record<RoundedSide, string> = {
  OVER: 'over|more than|at least|above|upwards of|in excess of|(?:no|not) (?:less|fewer) than|not under|not below',
  UNDER:
    'nearly|almost|under|below|less than|fewer than|close to|up to|at most|not quite|as many as|as much as|' +
    '(?:no|not) more than|not over|not above',
  NEAR: 'about|around|roughly|approximately|some|circa|ca\\.?',
};
/** Rounding words at the end of a text, directly before the number they are about. */
const ROUNDING = new RegExp(
  `(?<!\\p{L})(?:${Object.entries(ROUNDING_WORDS).map(([side, words]) => `(?<${side}>${words})`).join('|')})\\s+$`,
  'iu',
);
/** The currency that may stand between them and the number ("nearly £300", "over US$ 40", "about SEK 40"). */
const CURRENCY_BEFORE = /(?:(?:\p{Lu}{2,3}\s?)?\p{Sc}\s?|(?<!\p{L})\p{Lu}{3}\s)$/u;

/** Which side the words that end a text give to the number after them; undefined when they do not say it is rounded. */
export function roundedSide(before: string): RoundedSide | undefined {
  // The first of them decides: "no more than" is not "more than".
  const groups = ROUNDING.exec(before.slice(-40).replace(CURRENCY_BEFORE, ''))?.groups;
  return groups && (Object.keys(ROUNDING_WORDS) as RoundedSide[]).find((side) => groups[side] !== undefined);
}

/** The words that may follow a number that counts things: a plural, or people. */
const COUNTED_AFTER =
  /^\s+(?:men|women|people|children|(?!(?:was|has|its|his|this|plus|always|perhaps)\b)\p{Ll}{2,}s)(?!\p{L})/u;
/** What stands before a year: a word or a month that dates something, or the first year of a range. */
const DATED_BEFORE = new RegExp(
  '(?:(?<!\\p{L})(?:in|since|until|till|by|year|early|late|spring|summer|autumn|winter|' +
    '(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)(?:[a-z]{3,6})?\\.?),?|\\d[-–—/])\\s*$',
  'iu',
);

/** Is this number of a text a year ("in 1911"), and not a sum or a count ("£1200", "1,200", "1200 guilders")? */
function writtenAsYear(raw: string, before: string, after: string): boolean {
  if (!/^(?:1\d|20)\d\d$/.test(raw) || /\p{Sc}\s?$/u.test(before)) return false;
  return DATED_BEFORE.test(before) || !COUNTED_AFTER.test(after);
}

interface NumberToken {
  at: number;
  end: number;
  /** Digits as written; absent for a word. */
  digits?: string;
  /** A word's parts, lower-cased ("thirty-nine": thirty, nine). */
  parts: string[];
}

interface NumberRun {
  /** The token after its last. */
  to: number;
  value: number;
  /** Its largest scale word (1: none). */
  top: number;
  /** It opens on "a" or "an" ("a hundred"). */
  article: boolean;
}

/** The size of a number's last digit that is not zero: 40,000,000 is said to the ten million, 39,500,000 to 100,000. */
function lastDigit(value: number): number {
  let step = 1;
  while (value % (step * 10) === 0) step *= 10;
  return step;
}

const NUMBER_TOKENS = /\d{1,3}(?:[,.]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\p{L}+(?:[-‐]\p{L}+)*/gu;

/**
 * The figures of a text. `narration`: it is a script, where a date said in words, a count and hyperbole are not
 * figures to ask a claim for; evidence is read without those exceptions, so nothing it states is lost to them.
 */
function readFigures(
  source: string,
  narration: boolean,
): { figures: StatedFigure[]; plain: Set<string>; counts: Set<number> } {
  const text = source.replace(narration ? NARRATION_IDIOMS : NUMBER_IDIOMS, (m) => ' '.repeat(m.length));
  const tokens: NumberToken[] = [...text.matchAll(NUMBER_TOKENS)].map((m) => {
    const token = { at: m.index, end: m.index + m[0].length };
    return /^\d/.test(m[0]) ? { ...token, digits: m[0], parts: [] } : { ...token, parts: m[0].toLowerCase().split(/[-‐]/) };
  });
  /** Token i follows the one before it with only white space between (no blank line): the two can be one number. */
  const near = (i: number) => i > 0 && i < tokens.length && /^(?!.*\n.*\n)\s+$/s.test(text.slice(tokens[i - 1]!.end, tokens[i]!.at));
  const one = (i: number) => (tokens[i]?.parts.length === 1 ? tokens[i]!.parts[0] : undefined);
  const numeric = (i: number) => (tokens[i]?.parts.length ?? 0) > 0 && tokens[i]!.parts.every(isNumberWord);
  const written = (from: number, to: number) => text.slice(tokens[from]!.at, tokens[to - 1]!.end).replace(/\s+/g, ' ').toLowerCase();

  // Each run of number words, read as one sum ("a hundred and twenty thousand"), by its first token.
  const runs = new Map<number, NumberRun>();
  /** The token after a run → the run's first token. */
  const ends = new Map<number, number>();
  for (let i = 0; i < tokens.length; ) {
    const article = (one(i) === 'a' || one(i) === 'an') && near(i + 1) && numeric(i + 1) && SCALE_WORDS.has(tokens[i + 1]!.parts[0]!);
    let [total, current, top, words, to] = [0, article ? 1 : 0, 1, 0, article ? i + 1 : i];
    /** The sum before an "and": "two hundred and three hundred" is two sums, and the first ends there. */
    let before: [number, number, number, number, number] | null = null;
    run: for (let j = to; (article || numeric(i)) && j < tokens.length; j++) {
      if (j > i && !near(j)) break;
      if (one(j) === 'and' && words > 0 && SCALE_WORDS.has(tokens[j - 1]!.parts.at(-1)!) && near(j + 1) && numeric(j + 1)) {
        before = [total, current, top, words, to];
        continue;
      }
      if (!numeric(j)) break;
      let [t, c, s] = [total, current, top];
      for (const w of tokens[j]!.parts) {
        const scale = SCALE_WORDS.get(w);
        if (scale === 100) {
          if (c >= 100) {
            if (before) [total, current, top, words, to] = before;
            break run;
          }
          [c, s] = [(c || 1) * 100, Math.max(s, 100)];
        } else if (scale) {
          [t, c, s] = [t + (c || 1) * scale, 0, Math.max(s, scale)];
        } else {
          const v = UNIT_WORDS.get(w) ?? TEN_WORDS.get(w)!;
          const rest = c % 100;
          // A second number starts where this one cannot go on ("two three", "nineteen eighty").
          if (v >= 10 ? rest !== 0 : rest !== 0 && (rest < 20 || rest % 10 !== 0)) break run;
          c += v;
        }
      }
      [total, current, top, to] = [t, c, s, j + 1];
      words += tokens[j]!.parts.length;
    }
    if (words === 0) {
      i += 1;
      continue;
    }
    runs.set(i, { to, value: total + current, top, article });
    ends.set(to, i);
    i = to;
  }

  // "Ten. Nine. Eight.": three or more numbers, each a word by itself between marks, counted up or down by one.
  const counted = new Set<number>();
  /** The value of a run that is one plain number word ("ten"), else null. */
  const lone = (i: number) => (runs.get(i)?.to === i + 1 && runs.get(i)!.top === 1 && !runs.get(i)!.article ? runs.get(i)!.value : null);
  const marked = (i: number) => i < tokens.length && COUNT_MARKS.test(text.slice(tokens[i - 1]!.end, tokens[i]!.at));
  for (let i = 0; narration && i + 2 < tokens.length; i++) {
    const [first, second] = [lone(i), lone(i + 1)];
    if (first === null || second === null || Math.abs(second - first) !== 1 || !marked(i + 1)) continue;
    let j = i + 1;
    while (lone(j + 1) === lone(j)! + (second - first) && marked(j + 1)) j++;
    if (j - i >= 2) for (let k = i; k <= j; k++) counted.add(k);
    i = j - 1;
  }

  /** A run that is no figure of its own, or one that is read as today: not at all. */
  const skipped = (from: number, r: NumberRun): boolean => {
    const prev = near(from) ? one(from - 1) : undefined;
    const next = near(r.to) ? one(r.to) : undefined;
    if (r.value < 10 && r.top === 1) return true; // a small count ("six men")
    if (counted.has(from)) return true;
    // "several hundred", "half million": no number of its own.
    if (!r.article && SCALE_WORDS.has(tokens[from]!.parts[0]!)) return true;
    // "nineteen eighty": a year, said in words.
    if ((near(from) && ends.has(from)) || (near(r.to) && runs.has(r.to))) return true;
    if (narration && r.top === 1 && r.value >= 10 && r.value <= 21 && next) {
      // "the nineteen nineties", "the eighteen hundreds": a decade or a century, said in words.
      if (DECADE_WORDS.has(next)) return true;
      // "nineteen oh five": a year, said in words.
      if ((next === 'oh' || next === 'o') && near(r.to + 1) && numeric(r.to + 1)) return true;
    }
    // "sixteen thirty-six to thirty-seven": the second year of a range, its century said once before the first.
    const firstYear = narration && near(from) && near(from - 1) && YEAR_RANGE_WORDS.has(prev ?? '') ? ends.get(from - 1) : undefined;
    if (r.top === 1 && r.value >= 10 && firstYear !== undefined && near(firstYear) && ends.has(firstYear)) return true;
    // "the year two thousand": a year, said in words.
    if (narration && prev === 'year' && near(from - 1) && one(from - 2) === 'the' && isYear(String(r.value))) return true;
    if (prev === 'point' || next === 'point') return true; // a decimal, said in words
    if ((prev && FRACTION_WORDS.has(prev)) || (prev === 'of' && near(from - 1) && FRACTION_WORDS.has(one(from - 2) ?? ''))) return true;
    if (next && ORDINAL_WORDS.has(next)) return true;
    // "forty to fifty thousand", "between forty and fifty thousand": the scale is said once, after the second.
    if (r.top === 1 && (next === 'to' || next === 'or') && near(r.to + 1) && (numeric(r.to + 1) || tokens[r.to + 1]!.digits !== undefined || runs.has(r.to + 1))) return true;
    return r.top === 1 && next === 'and' && near(r.to + 1) && (runs.get(r.to + 1)?.top ?? 1) > 1;
  };

  const figures: StatedFigure[] = [];
  const plain = new Set<string>();
  const counts = new Set<number>();
  const seen = new Set<string>();
  const add = (f: StatedFigure, at: number) => {
    const { digits, at: from } = tokens[at]!;
    const words = roundedSide(text.slice(0, from));
    // "Around 1850" is a year, said as it always was; "more than 2000" is none.
    const side = words === 'NEAR' && f.said === null && isYear(digits!) ? undefined : words;
    const key = `${f.said ?? f.figure} ${side ?? ''}`;
    // Digits say a figure to the last one, unless a word before them says that they round it.
    const step = f.said === null && Number.isInteger(Number(f.figure)) ? lastDigit(Number(f.figure)) : f.step;
    if (!seen.has(key)) figures.push(side ? { ...f, step, side } : f);
    seen.add(key);
  };
  for (let i = 0; i < tokens.length; i++) {
    const run = runs.get(i);
    if (run) {
      if (!skipped(i, run)) {
        counts.add(run.value);
        const multiplier = run.top > 1 ? String(run.value / run.top) : null;
        add({ figure: String(run.value), said: written(i, run.to), multiplier, step: lastDigit(run.value) }, i);
      }
      i = run.to - 1;
      continue;
    }
    const raw = tokens[i]!.digits;
    if (raw === undefined) continue;
    // Before a scale word a point is a decimal point: "$5.325 million" is no five thousand million.
    const decimal = /^\d{1,3}\.\d{3}$/.test(raw) && near(i + 1) && SCALE_WORDS.has(one(i + 1) ?? '');
    const digits = /^\d{1,3}(?:[,.]\d{3})+$/.test(raw) && !decimal ? raw.replace(/[,.]/g, '') : raw.replace(/,/g, '');
    const n = Number(digits);
    if (!Number.isFinite(n)) continue;
    let scale = 1;
    let j = i + 1;
    // A year before a scale word is a date ("in 1998 million-dollar deals"), not a sum.
    while (!/^(?:1\d|20)\d\d$/.test(raw) && near(j) && SCALE_WORDS.has(one(j) ?? '')) scale *= SCALE_WORDS.get(one(j++)!)!;
    if (scale === 1) {
      plain.add(String(n));
      const { at, end } = tokens[i]!;
      if (!writtenAsYear(raw, text.slice(Math.max(0, at - 20), at), text.slice(end, end + 40))) counts.add(n);
      if (n >= 10) add({ figure: String(n), said: null, multiplier: null, step: 0 }, i);
      continue;
    }
    const value = Math.round(n * scale * 1000) / 1000;
    counts.add(value);
    const sum = { figure: String(value), said: written(i, j), multiplier: String(n), step: lastDigit(value) };
    if (value >= 10) add(sum, i);
    i = j - 1;
  }
  return { figures, plain, counts };
}

/**
 * KI-925: the figures of a text as narration says them. Digits as extractFigures reads them (10 and more), and also
 * a figure in words when it is 10 or more or has a scale word ("forty-two", "two hundred", "thirty-nine billion"),
 * and digits with their scale word as one figure ("39 million" is 39,000,000). Small counts in words ("six men"),
 * ordinals, years said in words, fractions and figures of speech are not figures here, as before; nor are a decade or
 * a century in words ("the nineteen nineties", "the eighteen hundreds"), a year with "oh" ("nineteen oh five"), the
 * second year of a range ("sixteen thirty-six to thirty-seven"), "the year two thousand", a count ("Ten. Nine.
 * Eight."), hyperbole ("a thousand times", "a million ways") or a ranking ("top ten").
 */
export function statedFigures(text: string): StatedFigure[] {
  return readFigures(text, true).figures;
}

const SCALE = `(?:${[...SCALE_WORDS.keys()].join('|')})(?!\\p{L})`;
/** The hyphens of a sum used as an adjective ("a three-hundred-million-yen theft"). */
const SUM_HYPHENS = new RegExp(`(?<=[\\p{L}\\d])[-‐](?=${SCALE})|(?<=(?<!\\p{L})${SCALE})[-‐](?=\\p{L})`, 'giu');
/** A text with its sums written open, so that their numbers can be read (KI-996). */
const openSums = (text: string): string => text.replace(SUM_HYPHENS, ' ');

/** A number in digits, with its scale word if it has one ("300 million", "800,000"). */
const IN_DIGITS = new RegExp(`(?<![\\d.,])\\d[\\d.,]*(?<![.,])(?:\\s+${SCALE})*`, 'giu');

/**
 * A text without the figures in digits that its numbers alone do not give, where `states` accepts them (KI-996):
 * "300 million yen" is the evidence's "300,000,000 yen", and its 300 is no number of its own; "nearly 800,000" is its
 * 780,000. Any other 300 or 800,000 of the text is left. `states` is asked only of a sum with a scale word and of a
 * number that words before it round.
 */
export function withoutStated(text: string, states: (figure: StatedFigure) => boolean): string {
  const open = openSums(text);
  return open.replace(IN_DIGITS, (written, at: number) => {
    // Read with the words before it, which say on which side of it the true figure lies.
    const before = open.slice(Math.max(0, at - 40), at).replace(/[\p{N}.]/gu, ' ');
    const figure = statedFigures(before + written).find((f) => /\d/.test(f.said ?? f.figure));
    return figure && (figure.said !== null || figure.side) && states(figure) ? ' ' : written;
  });
}

/** A number and a half of a scale, as evidence may write a sum ("one and a half million"): a script's "1.5 million". */
const AND_A_HALF = new RegExp(`(?<![\\p{L}\\p{N}‐-])(${[...UNIT_WORDS.keys(), ...TEN_WORDS.keys()].join('|')}|\\d+)\\s+and\\s+a\\s+half\\s+(${[...SCALE_WORDS.keys()].join('|')})(?![\\p{L}\\p{N}])`, 'giu');

/**
 * KI-925: what a piece of evidence states, to compare a script's figures with: read the same way, but with none of
 * narration's own exceptions (a number in "the nineteen nineties" or "a thousand times" stays a value it states).
 */
export function figureEvidence(text: string): FigureEvidence {
  const { figures, plain, counts } = readFigures(openSums(text), false);
  const halves = [...text.matchAll(AND_A_HALF)].map((m) => ((UNIT_WORDS.get(m[1]!.toLowerCase()) ?? TEN_WORDS.get(m[1]!.toLowerCase()) ?? Number(m[1])) + 0.5) * SCALE_WORDS.get(m[2]!.toLowerCase())!);
  // The small numbers too: "about ten" may round a 9.
  return {
    values: new Set([...figures.map((f) => Number(f.figure)), ...[...plain].map(Number), ...halves]),
    counts: new Set([...counts, ...halves]),
    plain,
    scaled: new Set(figures.flatMap((f) => (f.multiplier === null ? [] : [f.multiplier]))),
  };
}

/**
 * KI-925: how some evidence states a figure. 3: its value, in any form ("39 million", "39,000,000", "thirty-nine
 * million"). 2: the evidence's, rounded to its last stated digit (isRoundingOf). 1: the evidence gives the number with
 * no scale word that can be read ("39 Mio.") and with no other scale, which is all that was ever compared. 0: not.
 */
export function figureSupport(f: StatedFigure, evidence: FigureEvidence): 0 | 1 | 2 | 3 {
  if (evidence.values.has(Number(f.figure))) return 3;
  if ([...evidence.counts].some((v) => isRoundingOf(f, v))) return 2;
  return f.multiplier !== null && !evidence.scaled.has(f.multiplier) && evidence.plain.has(f.multiplier) ? 1 : 0;
}

/**
 * Is this figure an honest rounding of a true one? With a scale word alone, or "about": the nearest ("forty million"
 * for 39 or 41 million, never for 39 thousand or for 47 million). After "more than" or "nearly", on the side that it
 * names: "more than 200" for 224 and never for 187, "nearly 800,000" for 780,000 and never for 810,000. A bare number
 * is rounded only by such a word: "forty men" are forty.
 */
export function isRoundingOf({ figure, multiplier, side, step }: StatedFigure, truth: number): boolean {
  if (multiplier === null && !side) return false;
  const value = Number(figure);
  if (side === 'OVER') return truth >= value && truth < value + step;
  // Under a round hundred or million the numbers are said more exactly: 60 is not "nearly a hundred", and 88 may be.
  const lowest = value - (value === step ? step / 4 : step / 2);
  return truth >= lowest && (side === 'UNDER' ? truth <= value : truth < value + step / 2);
}

// ── References ───────────────────────────────────────────────────────────────

/**
 * The number of a reference ("C012", "c12", "M04 — The title"), as its letter and its digits; null when it is none, or
 * when it names a second one, with its letter ("C012, C014") or without ("C012/013").
 */
function refNumber(ref: string): string | null {
  const text = ref.trim().toUpperCase();
  const m = /^([A-Z])0*(\d+)\b(?!.*\b[A-Z]\d)/.exec(text);
  return m && !SECOND_NUMBER.test(text.slice(m[0].length)) ? `${m[1]}${m[2]}` : null;
}

/**
 * KI-996: the known unit, person, question or candidate a model meant by `given` (claims are read by readClaimKeys, the
 * same way in the script and the presenter's parts): itself, else the only one with the same letter and number
 * whatever its zeros and case ("C12", "c012" and "C012 (PROBABLE)" are C012), else the only one of that exact title or
 * name. Null when none or several fit, or when it names more than one ("C012, C014", "C012-13"): nothing is guessed.
 */
export function matchRef(given: string, known: readonly { ref: string; title?: string }[]): string | null {
  const asked = given.trim();
  if (!asked) return null;
  if (known.some((k) => k.ref === asked)) return asked;
  const only = (found: readonly { ref: string }[]) => {
    const refs = [...new Set(found.map((k) => k.ref))];
    return refs.length === 1 ? refs[0]! : null;
  };
  const number = refNumber(asked);
  const title = normalize(asked);
  return (
    only(known.filter((k) => normalize(k.ref) === title)) ??
    (number ? only(known.filter((k) => refNumber(k.ref) === number)) : null) ??
    only(known.filter((k) => k.title !== undefined && normalize(k.title) === title))
  );
}

// ── Similarity ───────────────────────────────────────────────────────────────

export function jaccard<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'at', 'by', 'for', 'from', 'to', 'as', 'into', 'who', 'that', 'with', 'how', 'why', 'what', 'when', 'where', 'his', 'her', 'its', 'their', 'was', 'is']);

/** Word overlap of two titles (stop words ignored). */
export function titleSimilarity(a: string, b: string): number {
  const words = (s: string) => new Set(wordTokens(s).filter((w) => !STOP.has(w)));
  return jaccard(words(a), words(b));
}

// ── Story Engine 2.0: names, quotations and who-does-what ────────────────────

/** Sentences of a text (split at . ! ? … and line breaks). */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Words of a sentence as written (case kept, possessive "'s" dropped). */
export function rawWords(sentence: string): string[] {
  return [...sentence.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)].map((m) => m[0].replace(/['’]s$/u, ''));
}

const CALENDAR = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'],
  ...['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
];

/** Capitalised words that are not names: calendar, address, pronouns and film terms. */
const NOT_NAMES = new Set([
  ...CALENDAR,
  'mid', // "Mid-August 1859"
  ...['christmas', 'easter', 'lent', 'advent', 'pentecost', 'god', 'lord', 'christ', 'mass'],
  ...['i', 'you', 'your', 'yours', 'he', 'she', 'it', 'we', 'they', 'his', 'her', 'its', 'our', 'their', 'one', 'someone', 'somebody', 'everyone', 'everybody', 'anyone', 'nobody', 'no-one', 'each', 'all', 'both', 'many', 'most', 'few', 'some', 'others'],
  ...'everything nothing something anything another neither either whoever who what which half time'.split(' '),
  ...SHORT_TITLES, // the name after one of them is read by itself
  ...['miss', 'madame', 'mademoiselle', 'monsieur'],
  ...['the', 'a', 'an', 'this', 'that', 'these', 'those', 'in', 'on', 'at', 'of', 'and', 'or', 'but', 'from', 'to', 'with'],
  ...['pov', 'vo', 'cgi', 'b-roll', 'ok'],
]);

/** Verbs that make a capitalised word act like a person (speech, interaction, thought, movement). */
const PERSON_VERBS = new Set(
  'says said speaks talks tells asks answers replies whispers shouts calls greets meets hands gives takes shakes buys sells trades pays signs agrees argues bargains bids offers sues helps pushes touches kisses hugs joins introduces warns convinces persuades bribes threatens accompanies thanks serves hires cheats robs attacks embraces thinks believes wonders fears hopes feels realises realizes regrets worries dreams imagines panics despairs suspects walks runs enters leaves sits stands waits watches looks turns smiles laughs nods frowns hesitates sighs shrugs grins cries weeps'.split(' '),
);

/** Words before a capitalised word that make it a person ("with Anna", "his friend Jan"). */
const PERSON_CUES = new Set('with named called friend companion neighbour neighbor wife husband son daughter brother sister cousin uncle aunt father mother apprentice servant clerk merchant trader widow master'.split(' '));

/** Seasons and times of day, often written with a capital (KI-996). Some are people's names too: Dawn, Early, Winter. */
const TIME_NAMES = new Set(
  (
    'spring summer autumn fall winter early late today tonight tomorrow yesterday present dawn daybreak sunrise morning ' +
    'noon midday afternoon evening dusk sunset twilight nightfall night midnight daytime nighttime daylight'
  ).split(' '),
);
export const isTimeWord = (word: string): boolean => TIME_NAMES.has(word);
/** What stands before a time, and what does so only where a sentence opens with it ("At Dawn they dig", "smiles at Dawn"). */
const TIME_CUES = new Set('in the that this early late next last every one during'.split(' '));
const OPENING_TIME_CUES = new Set('at by before after until since from'.split(' '));

/** Does this capitalised word say when, as in "in Autumn 1859" and "Late July"? "Then Dawn opens the door" names Dawn. */
function saysWhen(words: readonly string[], i: number): boolean {
  const word = (at: number) => wordTokens(words[at] ?? '')[0] ?? '';
  const next = word(i + 1);
  if (!TIME_NAMES.has(word(i)) || PERSON_VERBS.has(next)) return false;
  if (TIME_CUES.has(word(i - 1)) || (i === 1 && OPENING_TIME_CUES.has(word(0)))) return true;
  return isYear(next) || TIME_NAMES.has(next) || CALENDAR.includes(next);
}

/**
 * First words of sentences that name nobody although a verb of PERSON_VERBS follows ("Panic runs through the village",
 * "There stands the safe"): what cannot be counted needs no article, and a word of place may come first (KI-996).
 */
const ORDINARY_OPENERS = new Set(
  (
    'panic silence suspicion luck fear money crime word news rumour rumor gossip smoke water rain snow fog darkness ' +
    'traffic business work life death history justice greed trouble doubt evidence police there here inside outside ' +
    'nearby upstairs downstairs above below behind'
  ).split(' '),
);

/** Words written short, with a full stop that ends no sentence. "No." is not one of them: "No. They run." is two. */
const SHORT_FORMS = [...SHORT_TITLES, 'st', 'ste', 'mt'].map((w) => w[0]!.toUpperCase() + w.slice(1)).join('|');
const SHORT_FORM = new RegExp(`(?<![\\p{L}\\p{N}])(${SHORT_FORMS})\\.(?=\\s)`, 'gu');
/** An initial before a name ("J. Harker"), and the word before it. */
const INITIAL = /(?:(\p{L}+)\s+)?(?<![\p{L}\p{N}.])\p{Lu}\.(?=\s+\p{Lu})/gu;
/** Words a letter numbers: "Plan B. Run." is two sentences. */
const LETTERED = new Set(
  'plan option exhibit part step door gate platform team group grade type model class point side'.split(' '),
);

/**
 * A text without the full stops of its short forms and initials (KI-996). Read as the end of a sentence, each hid the
 * name after it, which then stood first, where a capital says nothing: "Mr. Fakerson", "St. Fakerton", "J. Fakerson".
 */
export function openShortForms(text: string): string {
  return text
    .replace(SHORT_FORM, '$1')
    .replace(INITIAL, (all, before?: string) => (LETTERED.has(before?.toLowerCase() ?? '') ? all : all.slice(0, -1)));
}

/** Titles that so often begin the name of a place that they stay a part of it ("King's Cross", "Saint Martin"). */
const PLACE_TITLES = new Set('king queen prince princess duke earl baron bishop saint'.split(' '));

/** Words a text may use, and which of them are names (all of them, where that is not told). */
export interface KnownWords {
  has(word: string): boolean;
  names?(word: string): boolean;
}

/**
 * Is word `i` a rank or an office before a name the evidence knows ("Sergeant Tilley", "Judge Kate Dunn")? Then it
 * names nobody of its own (KI-996). It is reported before an unknown name, or before one the evidence has only as a
 * word ("Sergeant Baker", where it speaks of a baker), and in the name of a place it is a part ("General Hospital").
 */
function ranksKnownName(words: readonly string[], i: number, known: KnownWords): boolean {
  const word = (at: number) => wordTokens(words[at] ?? '')[0] ?? '';
  const isTitle = (at: number) => LEADING_TITLES.has(word(at)) || NAME_TITLES.has(word(at));
  const isCapital = (at: number) => /^\p{Lu}/u.test(words[at] ?? '');
  if (!isTitle(i) || PLACE_TITLES.has(word(i))) return false;
  let at = i + 1;
  while ((isCapital(at) && isTitle(at)) || SURNAME_PARTICLES.has(word(at))) at++;
  const isName = known.names ? known.names(word(at)) : known.has(word(at));
  if (!isCapital(at) || !isName || PERSON_VERBS.has(word(at))) return false;
  for (let end = at; isCapital(end); end++) if (PLACE_ENDS.has(word(end))) return false;
  return true;
}

/**
 * Proper nouns in a text that the evidence does not know. A capitalised word
 * is reported when the known words (the dossier, the declared cast) do not
 * contain it and it is not a calendar word, pronoun or film term; at the start
 * of a sentence only when it acts like a person (followed by a person verb or
 * preceded by a person cue), since sentences start with capitals anyway. The
 * rank of a person the evidence knows is no name of its own.
 */
export function unknownProperNouns(text: string, known: KnownWords): string[] {
  const out = new Set<string>();
  for (const s of sentences(openShortForms(text))) {
    const words = rawWords(s);
    words.forEach((w, i) => {
      if (!/^\p{Lu}/u.test(w)) return;
      const lower = wordTokens(w)[0];
      // A capital followed by digits is a reference (claim C014, unit S03, question Q2, cast F1), not a name.
      if (!lower || lower.length < 3 || NOT_NAMES.has(lower) || /^\d/.test(lower) || /^\p{Lu}\d+$/u.test(w) || known.has(lower)) return;
      if (saysWhen(words, i) || ranksKnownName(words, i, known)) return;
      const next = words[i + 1]?.toLowerCase();
      const prev = words[i - 1]?.toLowerCase();
      const personLike = (next !== undefined && PERSON_VERBS.has(next)) || (prev !== undefined && PERSON_CUES.has(prev));
      if (i === 0 && (!personLike || ORDINARY_OPENERS.has(lower))) return;
      out.add(w);
    });
  }
  return [...out];
}

/** Words that make the next one a name in any title ("A Clerk Called Burgess"). */
const NAMING_CUES = new Set(['named', 'called']);

/** Verbs that make the word before them a person even in a title; those of "Luck Runs Out" and "Crime Pays" do not. */
const ONLY_PEOPLE = new Set(
  'robs bribes hires sues signs bids greets replies kisses hugs nods shrugs frowns'.split(' '),
);

/** Words Title Case leaves in small letters. */
export const TITLE_SMALL_WORDS: ReadonlySet<string> = new Set(
  'a an the and or but nor of in on at to for from by with as into onto over than via vs'.split(' '),
);

/** First words after which a single word is a thing or a verb, no name ("The Skylight", "He Knew"). */
const TITLE_OPENERS = new Set([
  ...'a an the this that these those no every another his her its our their my your'.split(' '),
  ...'he she it we they who nobody'.split(' '),
  ...UNIT_WORDS.keys(),
]);

/**
 * How a title is written. In Title Case ("Two Blinking Boxes") its words after the first have a capital, all but the
 * small ones. One capital alone does not show it: "Murder in Lisbon" and "Missing Pieces" look the same, so that is
 * EITHER, unless it is a word the story writes small or it stands after an opener.
 */
function titleStyle(words: readonly string[], ordinary: ReadonlySet<string>): 'TITLE' | 'SENTENCE' | 'EITHER' {
  const isCapital = (w: string) => /^\p{Lu}/u.test(w);
  const rest = words.slice(1).filter((w) => isCapital(w) || !TITLE_SMALL_WORDS.has(w));
  const capitals = rest.filter(isCapital);
  if (capitals.length === 0 || (rest.length - capitals.length) * 3 > capitals.length) return 'SENTENCE';
  if (capitals.length > 1 || ordinary.has(capitals[0]!.toLowerCase())) return 'TITLE';
  return words.length === 2 && TITLE_OPENERS.has(words[0]!.toLowerCase()) ? 'TITLE' : 'EITHER';
}

/** Words a text writes in small letters: they are ordinary words, whatever a heading does with them. */
export const smallWords = (text: string): Set<string> => new Set(rawWords(text).filter((w) => /^\p{Ll}/u.test(w)));

/**
 * Proper nouns in a title that the evidence does not know (KI-996). In Title Case a capital says nothing: a word is one
 * of `names` only where the other texts write it as an unknown name too, or where the title makes a person of it
 * ("Fakerson Robs the Bank", "A Clerk Called Burgess"). It is `doubtful` where the title gives it a verb that a thing
 * takes as well ("Fakerson Takes Over", "Suspicion Takes Over"), where the other texts write it with a capital too and
 * never small (first in a sentence, "Fakerson opened the door" and "Silence fell over the inn" look the same), or where
 * nothing tells whether the title is in Title Case. Any other title is read like any other text, but for its first
 * word: only the verb after it made that one a name, so it is doubtful as well.
 */
export function unknownNamesInTitle(
  title: string,
  otherTexts: readonly string[],
  known: KnownWords,
): { names: string[]; doubtful: string[] } {
  // The verb of "Money Talks" is no name either.
  const found = unknownProperNouns(title, known).filter((w) => !PERSON_VERBS.has(w.toLowerCase()));
  const words = rawWords(title);
  const others = otherTexts.join('\n');
  const ordinary = smallWords(others);
  const style = titleStyle(words, ordinary);
  const named = new Set(unknownProperNouns(others, known));
  const written = new Set(rawWords(others).filter((w) => /^\p{Lu}/u.test(w)));
  const isOrdinary = (w: string) => ordinary.has(w.toLowerCase());
  const next = (w: string) => words[words.indexOf(w) + 1]?.toLowerCase() ?? '';
  const isPerson = (w: string) =>
    (ONLY_PEOPLE.has(next(w)) && !isOrdinary(w)) || NAMING_CUES.has(words[words.indexOf(w) - 1]?.toLowerCase() ?? '');
  const readAsText = (w: string) => style === 'SENTENCE' && w !== words[0];
  const names = found.filter((w) => named.has(w) || isPerson(w) || readAsText(w));
  const isDoubtful = (w: string) =>
    style === 'EITHER' || (!isOrdinary(w) && (written.has(w) || PERSON_VERBS.has(next(w))));
  return { names, doubtful: found.filter((w) => !names.includes(w) && isDoubtful(w)) };
}

/** Interaction verbs (base and third-person forms): speaking to, touching, trading with. */
export const INTERACTION_VERBS = new Set(
  'speak speaks talk talks say says tell tells ask asks answer answers reply replies greet greets meet meets hand hands give gives take takes shake shakes buy buys sell sells trade trades pay pays sign signs agree agrees argue argues bargain bargains bid bids offer offers sue sues help helps push pushes touch touches kiss kisses hug hugs join joins introduce introduces warn warns convince convinces persuade persuades bribe bribes threaten threatens accompany accompanies whisper whispers shout shouts call calls thank thanks serve serves hire hires cheat cheats rob robs attack attacks embrace embraces'.split(
    ' ',
  ),
);

/** Mental verbs: an inner life a source would have to record. */
export const MENTAL_VERBS = new Set('thinks believes wonders fears hopes feels realises realizes regrets worries dreams imagines panics despairs suspects'.split(' '));

/**
 * Does a sentence have one of `subjects` immediately followed by one of
 * `verbs`, with one of `objects` after it in the same sentence? Tokens are
 * normalized words (a person's identifying token, or "you"/"your" for the
 * viewer). When `objects` is left out, the subject and verb alone are enough.
 * A list that is given but empty is another matter: there is nobody to act on,
 * so the answer is no. A story with no invented person cannot have one meet a
 * real person (KI-994: "Agar tells the court everything" was refused as that).
 */
export function subjectVerbObject(text: string, subjects: readonly string[], verbs: ReadonlySet<string>, objects?: readonly string[]): boolean {
  if (subjects.length === 0 || objects?.length === 0) return false;
  for (const s of sentences(text)) {
    const words = wordTokens(s);
    for (let i = 0; i < words.length - 1; i++) {
      if (!subjects.includes(words[i]!) || !verbs.has(words[i + 1]!)) continue;
      if (!objects) return true;
      // The object belongs to the same clause: "pays Bol while you watch" is not an interaction with "you".
      for (const w of words.slice(i + 2)) {
        if (CLAUSE_BREAKS.has(w)) break;
        if (objects.includes(w)) return true;
      }
    }
  }
  return false;
}

const CLAUSE_BREAKS = new Set(['while', 'as', 'and', 'but', 'when', 'then', 'because', 'who', 'which', 'that', 'whereas', 'although', 'though', 'before', 'after', 'until', 'so', 'or']);

/** Passages in quotation marks of at least `minWords` words. */
export function quotedPassages(text: string, minWords = 3): string[] {
  return [...text.matchAll(/["“]([^"”]+)["”]/g)].map((m) => m[1]!.trim()).filter((q) => wordTokens(q).length >= minWords);
}

/** A quotation reduced to its words, for comparing it with a source's wording. */
export function quoteWords(s: string): string {
  return wordTokens(s).join(' ');
}

/** Is `quote` (or each part between ellipses) found word for word in `source`? */
export function quoteFoundIn(quote: string, source: string): boolean {
  const hay = ` ${quoteWords(source)} `;
  const parts = quote
    .split(/\.\.\.|…/)
    .map(quoteWords)
    .filter((p) => p.split(' ').length >= 2);
  return parts.length > 0 && parts.every((p) => hay.includes(` ${p} `));
}
