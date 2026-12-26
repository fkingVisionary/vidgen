import { sentenceEndMarks, type CaptionLook, type RenderCaptionStyle, type RenderCaptionWord } from '@docengine/core';

/**
 * Captions are cut into cues on the output timeline. A cue is shown from its
 * first word's start until its hold runs out or the next cue begins.
 * subtitle: up to two lines (~40 characters each), broken at clauses and
 * pauses. shorts: a few words at a time. bold: one line of up to ~34
 * characters (the cartoon look).
 *
 * Every style breaks at every sentence end and at every scene cut, so a cue
 * never carries a word of one sentence or one scene into the next (SW-031:
 * "so In the end the dancers…" read across both), and a cue's hold never runs
 * on over the cut after it (in a look, below, only over a blink). What ends a sentence is the shared test
 * (sentenceEndMarks): the full stop of "Dr.", of an initial or of a list number
 * does not, and such a word stays with the word after it (KI-916), unless the
 * voice stops there for long: twice the style's pause and a second at least
 * says the sentence did end on it ("…to the U.S." and, 1.5 s on, "Ten years
 * later…"), where a breath after "Dr." does not.
 *
 * Captions drawn in a channel's caption look (`look`) keep those breaks, and choose the others over the whole stretch
 * between two of them (KI-988, bestCuts): filled word by word, a caption was cut wherever it was full, and the last
 * word of a sentence often stood alone for half a second. A blank between two of them too short to be a pause is
 * filled by the first, over a scene cut too (BLINK_FRAMES). Without a look every cue is cut and held as it always was.
 */
export interface CaptionCue {
  words: RenderCaptionWord[];
  startMs: number;
  endMs: number;
}

export const CAPTION_RULES = {
  subtitle: { maxChars: 64, maxWords: 14, clauseMin: 36, pauseMs: 700, holdMs: 600, lineChars: 40 },
  shorts: { maxChars: 18, maxWords: 3, clauseMin: 1, pauseMs: 400, holdMs: 250, lineChars: 18 },
  bold: { maxChars: 34, maxWords: 8, clauseMin: 14, pauseMs: 500, holdMs: 200, lineChars: 34 },
} as const;

const TAG = /\[[^\]]*\]/g;
const FULL_STOP = /\.["'”’)\]]*$/;
export const CLAUSE_END = /[,;:—–]["'”’)]*$/;
const PUNCTUATED = /[.!?…,;:—–]["'”’)]*$/;

const textLength = (words: readonly RenderCaptionWord[]) => words.reduce((n, w, i) => n + w.text.length + (i ? 1 : 0), 0);

/** Words with performance tags ("[sighs]") removed; words left empty are dropped. */
export const cleanCaptionWords = (words: readonly RenderCaptionWord[]): RenderCaptionWord[] =>
  words.flatMap((w) => {
    const text = w.text.replace(TAG, '').replace(/\s+/g, ' ').trim();
    return text ? [{ ...w, text }] : [];
  });

/** A word without the marks around it, and as it is compared: lower case, no stops ("a.m." is "am"). */
const trimmed = (text: string) => text.replace(/^["'“‘(\[]+|["'”’)\],;:.!?…—–]+$/g, '');
const bare = (text: string) => trimmed(text).replace(/\.(?!\d)/g, '').toLowerCase();
const wordSet = (list: string): ReadonlySet<string> => new Set(list.split(' '));

/** Words a phrase starts with: a break before one reads as the voice does ("the skylight | with explosives"). */
const PHRASE_WORDS =
  'of to in on at by from with without for into onto over under about above behind between through during near ' +
  'across against toward towards around until as than and or but nor so that if because while when where whether ' +
  'who whom whose which is are was were have has had will would can could should may might must';
const OPENS_A_PHRASE = wordSet(PHRASE_WORDS);
/** Words a caption or a line ends badly on, as they lead on to the next one: those, and "the", "his", "not". */
const LEADS_ON = wordSet(
  `${PHRASE_WORDS} a an the be been being am do does did shall my your his her its our their no not ` +
    "don't didn't isn't wasn't never very",
);
const ONES =
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|' +
  'eighteen|nineteen';
const TENS = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const SPELLED_NUMBER = new RegExp(`^(?:${ONES}|(?:${TENS})(?:-(?:${ONES}))?)$`);
const ORDINALS = 'first|second|third|fourth|fifth|sixth|seventh|eighth|ninth';
/** A day of the month in words ("the fifteenth of September"). */
const SPELLED_DAY = new RegExp(
  `^(?:${ORDINALS}|tenth|eleventh|twelfth|(?:thir|four|fif|six|seven|eigh|nine)teenth|twentieth|thirtieth|` +
    `twenty-(?:${ORDINALS})|thirty-first)$`,
);
const DAY = /^(?:[12]?\d|3[01])(?:st|nd|rd|th)?$/;
const YEAR = /^[12]\d{3}s?$/;
/** A number in figures, with its currency sign, a clock time or a range in it ("$200,000", "7:15", "50–60"). */
const FIGURES = /^[$£€¥]?\d[\d.,:/–-]*(?:[%°]|st|nd|rd|th|s)?$/;
const SCALES = 'hundred thousand million billion trillion dozen';
/** What a number is counted in, "a.m." and "o'clock" too: it never leaves its number. */
const UNITS = wordSet(
  `${SCALES} percent per % degree degrees am pm o'clock o’clock bc ad bce ce kronor krona dollar dollars pound ` +
    'pounds euro euros cent cents second seconds minute minutes hour hours day days week weeks month months year ' +
    'years mile miles kilometre kilometres kilometer kilometers km metre metres meter meters m foot feet inch ' +
    'inches cm mm gram grams kilo kilos kilogram kilograms kg ton tons tonne tonnes litre litres liter liters ' +
    'gallon gallons acre acres hectare hectares mph knots',
);
const IS_SCALE = wordSet(SCALES);
/** Months as written: "may" and "march" are other words. */
const MONTHS = wordSet(
  'January February March April May June July August September October November December ' +
    'Jan Feb Mar Apr Jun Jul Aug Sept Sep Oct Nov Dec',
);
const isMonth = (text: string | undefined) => !!text && MONTHS.has(trimmed(text));

/**
 * Whether the pieces on both sides of the place before word `k` are one number, date or clock time: a number and its
 * unit ("60 million kronor"), a number said with "and" ("two hundred and fifty", "two and a half million"), a month and
 * its day or year ("November 24, 1971"), a time in words ("eight minutes past five").
 */
function insideNumber(words: readonly RenderCaptionWord[], k: number): boolean {
  const at = (i: number) => words[i]?.text ?? '';
  const [a, b] = [bare(at(k - 1)), bare(at(k))];
  const spelled = (w: string) => SPELLED_NUMBER.test(w);
  const number = (w: string) => spelled(w) || FIGURES.test(w);
  const day = (w: string) => DAY.test(w) || SPELLED_DAY.test(w);
  // The day and its year are parted by a comma; nothing else goes on over one.
  const dayBefore = (day(a) && isMonth(at(k - 2))) || (isMonth(at(k - 1)) && day(bare(at(k - 2))));
  if (CLAUSE_END.test(at(k - 1))) return YEAR.test(b) && dayBefore;
  if (isMonth(at(k - 1)) && (day(b) || YEAR.test(b))) return true;
  if (day(a) && (isMonth(at(k)) || (b === 'of' && isMonth(at(k + 1))))) return true;
  if (a === 'of' && isMonth(at(k)) && day(bare(at(k - 2)))) return true;
  if (UNITS.has(b) && (number(a) || IS_SCALE.has(a))) return true;
  if (number(a) && number(b)) return spelled(a) === spelled(b);
  // On both sides of the "and" of "two hundred and fifty", and anywhere inside "two and a half".
  if (b === 'and' && IS_SCALE.has(a) && number(bare(at(k + 1)))) return true;
  if (a === 'and' && IS_SCALE.has(bare(at(k - 2))) && number(b)) return true;
  const andAHalf = (i: number) =>
    number(bare(at(i))) && !CLAUSE_END.test(at(i)) && bare(at(i + 1)) === 'and' && bare(at(i + 2)) === 'a' && bare(at(i + 3)) === 'half';
  if (andAHalf(k - 1) || andAHalf(k - 2) || andAHalf(k - 3) || (andAHalf(k - 4) && UNITS.has(b))) return true;
  // "ten to six", "eight minutes past five", "a quarter past five", "two to three men".
  const counted = (w: string) => number(w) || w === 'minutes' || w === 'minute' || w === 'quarter' || w === 'half';
  if ((b === 'to' || b === 'past') && number(bare(at(k + 1)))) return counted(a);
  return (a === 'to' || a === 'past') && number(b) && counted(bare(at(k - 2)));
}

/**
 * Whether the full stop of word `i` closes no sentence, so that the word leads on to its name ("Dr. | Snow", "J. P. |
 * Morgan"). Not one that closes a measure or a time ("7 a.m. | on Monday"): there a line may well end.
 */
export function leadsToItsName(words: readonly RenderCaptionWord[], i: number): boolean {
  const { text } = words[i]!;
  return FULL_STOP.test(text) && !UNITS.has(bare(text)) && !sentenceEndMarks(words.map((w) => w.text))[i];
}

/** What a break costs, beside each other (KI-988); a caption more costs 1. */
const BREAK_COST = { tied: 1000, number: 8, leadsOn: 2, comma: -0.8, phrase: -0.3 } as const;

/**
 * What it costs to break these words before word `k`, for the captions of a look and for the lines of one: most
 * inside a number, a date or a clock time, less after a word that leads on to the next ("of the | belt", "three |
 * men"), and at a comma it is worth something.
 */
export function breakCost(words: readonly RenderCaptionWord[], k: number): number {
  if (insideNumber(words, k)) return BREAK_COST.number;
  const last = words[k - 1]!.text;
  if (CLAUSE_END.test(last)) return BREAK_COST.comma;
  const w = bare(last);
  // A number leads on to what it counts; a year or the day of a month counts nothing.
  const inFigures = FIGURES.test(w) && !YEAR.test(w) && !isMonth(words[k - 2]?.text);
  if (inFigures || SPELLED_NUMBER.test(w) || IS_SCALE.has(w) || LEADS_ON.has(w)) return BREAK_COST.leadsOn;
  return OPENS_A_PHRASE.has(bare(words[k]!.text)) ? BREAK_COST.phrase : 0;
}

/** What a caption costs that is a single word of more, or is gone before it is read; and what uneven lengths cost. */
const ALONE_COST = 8;
const BRIEF_COST = 6;
const BRIEF_MS = 700;
const UNEVEN = { share: 0.7, cost: 1.5 } as const;

/**
 * The words between two forced breaks as captions, cut where all of them together read best (KI-988): the cheapest way
 * through the places it could be cut, no caption longer than the style allows. A word that stands alone, one gone in
 * under 0.7 s and a number parted from its unit cost most; then a caption that ends on "the" or "of"; then uneven
 * lengths; and a comma is a good place. A single word longer than the limit stands alone.
 */
function bestCuts(
  words: readonly RenderCaptionWord[],
  rules: { maxChars: number; maxWords: number },
  tied: ReadonlySet<RenderCaptionWord>,
  /** How long the words from `from` up to `end` are shown, as one caption. */
  shownMs: (from: number, end: number) => number,
): RenderCaptionWord[][] {
  /** For the first `end` words: what the best captions of them cost, and where the last one starts. */
  const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
  for (let end = 1; end <= words.length; end++) {
    let pick = { cost: Infinity, from: end - 1 };
    for (let from = end - 1; from >= Math.max(0, end - rules.maxWords); from--) {
      const part = words.slice(from, end);
      const length = textLength(part);
      if (part.length > 1 && length > rules.maxChars) break;
      let cost = best[from]!.cost + 1 + UNEVEN.cost * (length / rules.maxChars - UNEVEN.share) ** 2;
      if (words.length > 1 && part.length === 1) cost += ALONE_COST;
      if (words.length > 1 && shownMs(from, end) < BRIEF_MS) cost += BRIEF_COST;
      if (end < words.length) cost += tied.has(words[end - 1]!) ? BREAK_COST.tied : breakCost(words, end);
      if (cost < pick.cost) pick = { cost, from };
    }
    best.push(pick);
  }
  const out: RenderCaptionWord[][] = [];
  for (let end = words.length; end > 0; end = best[end]!.from) out.unshift(words.slice(best[end]!.from, end));
  return out;
}

/**
 * The longest blank between two captions of a look that is a blink, not a pause, in pictures of the 30 a second every
 * video has. Part of a picture more is still that many: where a caption falls between two pictures is not known here.
 */
const BLINK_FRAMES = 12;
const BLINK_FPS = 30;

/** How the cues are cut and held, beyond their style. */
export interface CaptionCueOptions {
  /** The channel's caption look they are drawn in, if any: its captions break where they read well (KI-988). */
  look?: CaptionLook | undefined;
}

/**
 * The cues of a video's words. `cuts`: the times its scenes cut (on the same
 * timeline); a word is in the scene its start falls in, and a cue never spans
 * a cut. Without cuts, sentence ends, clauses, pauses and the length limit
 * break it.
 */
export const buildCaptionCues = (
  input: readonly RenderCaptionWord[],
  style: RenderCaptionStyle,
  cuts: readonly number[] = [],
  o: CaptionCueOptions = {},
): CaptionCue[] => {
  const rules = CAPTION_RULES[style];
  const words = cleanCaptionWords(input);
  const sorted = [...cuts].sort((a, b) => a - b);
  const cutBetween = (a: RenderCaptionWord, b: RenderCaptionWord) => sorted.some((c) => c > a.startMs && c <= b.startMs);
  const cutAfter = (w: RenderCaptionWord) => sorted.find((c) => c > w.startMs);
  const ends = sentenceEndMarks(words.map((w) => w.text));
  // A full stop that ends no sentence ("Dr.", "J.", a list's "1."): its word goes with the next; no cue is cut there.
  const tied = new Set(words.filter((w, i) => !ends[i] && FULL_STOP.test(w.text)));
  /** Whether a cue has to end after word `i`: its sentence does, the scene cuts there, or the voice stops for long. */
  const mustEnd = (i: number): boolean => {
    const w = words[i]!;
    const next = words[i + 1];
    if (!next) return true;
    // A breath after "Dr." is no place to break either; a long stop is (the sentence ended on it, KI-916), and so is
    // a scene cut (a cue never spans one).
    const pause = next.startMs - w.endMs >= (tied.has(w) ? Math.max(2 * rules.pauseMs, 1000) : rules.pauseMs);
    return pause || cutBetween(w, next) || ends[i] !== null;
  };
  /** Until when a cue that ends on `last` is shown, with the next one starting at `nextStart`. */
  const shownUntil = (last: RenderCaptionWord, nextStart: number | undefined): number => {
    const nextCut = cutAfter(last);
    // The hold stops at the next cut (never before the last word is heard out).
    const hold = Math.min(last.endMs + rules.holdMs, nextCut === undefined ? Infinity : Math.max(last.endMs, nextCut));
    if (nextStart === undefined) return hold;
    // KI-988: a blank too short to be read as a pause is a blink, so in a look the cue stays until the next one, over
    // a scene cut too: the captions of an episode, burned with no cuts, do the same. The words that stay are the ones
    // just heard; the next scene's come at their own time (a cue still breaks at the cut). Over a longer blank the
    // hold ends at the cut as ever.
    const blink = (nextStart - hold) * BLINK_FPS < (BLINK_FRAMES + 1) * 1000;
    return o.look && blink ? nextStart : Math.min(hold, nextStart);
  };
  const asCues = (groups: RenderCaptionWord[][]): CaptionCue[] =>
    groups.map((g, i) => {
      const startMs = g[0]!.startMs;
      return { words: g, startMs, endMs: Math.max(startMs, shownUntil(g[g.length - 1]!, groups[i + 1]?.[0]?.startMs)) };
    });
  if (o.look) {
    const chosen: RenderCaptionWord[][] = [];
    let from = 0;
    words.forEach((_, i) => {
      if (!mustEnd(i)) return;
      const run = words.slice(from, i + 1);
      const after = [...run.slice(1), words[i + 1]];
      const shownMs = (first: number, end: number) =>
        shownUntil(run[end - 1]!, after[end - 1]?.startMs) - run[first]!.startMs;
      chosen.push(...bestCuts(run, rules, tied, shownMs));
      from = i + 1;
    });
    return asCues(chosen);
  }
  const groups: RenderCaptionWord[][] = [];
  let cur: RenderCaptionWord[] = [];
  words.forEach((w, i) => {
    if (cur.length && (textLength([...cur, w]) > rules.maxChars || cur.length >= rules.maxWords)) {
      // Full: cut after the last punctuation that leaves a fair first part, else here (before words tied to the next).
      let j = cur.length - 1;
      while (j > 0 && !(PUNCTUATED.test(cur[j - 1]!.text) && !tied.has(cur[j - 1]!) && textLength(cur.slice(0, j)) >= rules.maxChars / 3)) j--;
      let here = cur.length;
      while (here > 1 && tied.has(cur[here - 1]!)) here--;
      const cut = j > 0 ? j : here;
      groups.push(cur.slice(0, cut));
      cur = cur.slice(cut);
      if (cur.length && textLength([...cur, w]) > rules.maxChars) {
        groups.push(cur);
        cur = [];
      }
    }
    cur.push(w);
    if (mustEnd(i) || (CLAUSE_END.test(w.text) && textLength(cur) >= rules.clauseMin)) {
      groups.push(cur);
      cur = [];
    }
  });
  if (cur.length) groups.push(cur);
  return asCues(groups);
};

/** A cue's words as lines: one line if it fits, else two split nearest the middle. */
export const captionLines = (words: readonly RenderCaptionWord[], lineChars: number): RenderCaptionWord[][] => {
  if (words.length < 2 || textLength(words) <= lineChars) return [[...words]];
  const total = textLength(words);
  let best = 1;
  let bestDiff = Infinity;
  for (let k = 1; k < words.length; k++) {
    const diff = Math.abs(total / 2 - textLength(words.slice(0, k)));
    if (diff < bestDiff) {
      best = k;
      bestDiff = diff;
    }
  }
  return [words.slice(0, best), words.slice(best)];
};

/** The cue on screen at a time, if any (cues never overlap). */
export const cueAt = (cues: readonly CaptionCue[], ms: number): CaptionCue | undefined => {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid]!;
    if (ms < c.startMs) hi = mid - 1;
    else if (ms >= c.endMs) lo = mid + 1;
    else return c;
  }
  return undefined;
};
