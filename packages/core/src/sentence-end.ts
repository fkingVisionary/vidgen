/**
 * Whether a word ends a sentence, for everything that breaks narration at its sentences (captions, the living
 * narrator's sentences): one test, so "Dr." never closes a caption before "Snow" (KI-916). Words are the written
 * forms, punctuation attached ("day.", "records?", "look.”").
 */

/** Abbreviations whose full stop does not end a sentence (lower case, without the stop; "e.g." is read as "eg"). */
export const SENTENCE_ABBREVIATIONS: ReadonlySet<string> = new Set(
  'mr mrs ms dr st mt jr sr prof gen col capt lt sgt rev hon vs etc eg ie approx c ca no nos vol pp p fig ed eds inc ltd co corp dept est fl cf al'.split(' '),
);

/** Abbreviations that are also words a sentence ends on ("He said no."): abbreviations before a number only. */
const ONLY_BEFORE_A_NUMBER: ReadonlySet<string> = new Set(['no', 'nos', 'fig']);
/**
 * Written forms that are not the abbreviation their letters spell: "ms." in lower case is milliseconds ("200 ms. The
 * light…"), where "Ms." is a title; "Ed." with a capital is a name ("a man called Ed. The…"), where "ed." is an
 * editor. A sentence ends on these as on any word.
 */
const NOT_THE_ABBREVIATION: ReadonlySet<string> = new Set(['ms', 'Ed', 'Eds']);
/** An initial with its stop and nothing else ("M."): what makes the "I." before it an initial too ("I. M. Pei"). */
const BARE_INITIAL = /^\p{Lu}\.$/u;

/**
 * Abbreviations a sentence can also end on ("…roses, etc. The market fell.", "…King Jr. He spoke.", "…Baker St.
 * The house burned."); the rest (titles and the like) stand before what they belong to and never end one (KI-916).
 */
const CAN_END: ReadonlySet<string> = new Set('etc jr sr inc ltd co corp st al est'.split(' '));
/**
 * How a new sentence opens, for telling that the one before it ended on an abbreviation or an initial (KI-916:
 * "the U.S. The war…", "476 A.D. It fell…", "Henry V. He was…"). A closed list of words that open a sentence and
 * are no part of a name, standing whole: "J. A. Smith" and "St. Paul" go on.
 */
const OPENS_A_SENTENCE =
  /^["'“‘(\[]*(?:The|A|An|He|She|It|They|We|In|On|At|By|But|And|So|Then|When|After|Before|This|That|These|Those|There|His|Her|Its|Their|Now|Yet|For|From|With|What|Who|Why|How|Where|If|As|Nobody)(?:[,;:]|$)/;
/**
 * A lower-case form with stops inside it ("p.m", "a.m", "a.k.a"): before a lower-case word its last stop is its own,
 * not a sentence's.
 */
const DOTTED_LOWER_CASE = /^\p{Ll}+(?:\.\p{Ll}+)+$/u;
/** A one or two digit number with its stop and nothing else ("2."). */
const BARE_NUMBER = /^\p{N}{1,2}\.$/u;

/** How a sentence ends: an ellipsis reads as a full stop. */
export type SentenceMark = '.' | '?' | '!';

/** The last mark of a word and what stands before it, with any closing quote or bracket after it. */
const ENDING = /^(.*?)([.!?…]+)["'”’)\]]*$/su;
const OPENERS = /^["'“‘(\[]+/;
/** What a list can follow on the same line ("three steps: 1. Wash the bulbs; 2. plant them"). */
const LIST_LEAD = /[:;]["'”’)\]]*$/;

/**
 * For each word, the mark it ends a sentence with, or null. A word ends one when it closes with a full stop, a
 * question or an exclamation mark or an ellipsis (then any closing quote or bracket), except for a single full stop:
 * - after an abbreviation ("Dr. Snow", "Mr. and Mrs. Smith", "St. Louis", "e.g. tulips", "No. 5"), unless it is one a
 *   sentence can end on and the next word opens a sentence ("…roses, etc. The market fell.");
 * - after an initial, alone or the last of several ("J. P. Morgan", "U.S. troops"), unless the next word opens a
 *   sentence ("He moved to the U.S. The war had ended.", "…to Henry V. He was nine months old."); not the word "I",
 *   except before another initial ("I. M. Pei");
 * - after a lower-case form with stops inside it when a lower-case word follows ("at 5 p.m. and left");
 * - after a number that opens a list item ("1. Wash the bulbs. 2. Plant them."): one or two digits, at the start,
 *   after a sentence end, or after a colon or a semicolon. A number that stands alone is no list item: one next to
 *   another ("3. 2. 1. Go!"), or the answer to a question that carries no list on ("How old was he? 12.").
 * What only the timing can tell ("…to the U.S. Ten years later…") is left to the caller: the captions break such a
 * word at a long pause (KI-916). The last word of all ends a sentence whenever it carries a mark: nothing follows it.
 */
export function sentenceEndMarks(words: readonly string[]): (SentenceMark | null)[] {
  const out: (SentenceMark | null)[] = [];
  /** The number of the last list item these words opened, if any. */
  let item: number | null = null;
  words.forEach((text, i) => {
    const m = ENDING.exec(text.trim());
    if (!m) return void out.push(null);
    const marks = m[2]!;
    const last = marks[marks.length - 1]!;
    const mark: SentenceMark = last === '?' ? '?' : last === '!' ? '!' : '.';
    const next = words[i + 1];
    if (marks !== '.' || next === undefined) return void out.push(mark);
    const stem = m[1]!.replace(OPENERS, '');
    // The letters before the stop: an initial is one capital, alone or after another ("J", the "S" of "U.S").
    const run = /(\p{L}+)$/u.exec(stem)?.[1] ?? '';
    const opens = OPENS_A_SENTENCE.test(next.trim());
    // The word "I" ends a sentence ("So did I."), unless another initial follows it ("I. M. Pei").
    if (run.length === 1 && /\p{Lu}/u.test(run) && (stem !== 'I' || BARE_INITIAL.test(next.trim()))) return void out.push(opens ? mark : null);
    const abbreviation = stem.replace(/\./g, '').toLowerCase();
    if (SENTENCE_ABBREVIATIONS.has(abbreviation) && !NOT_THE_ABBREVIATION.has(stem) && (!ONLY_BEFORE_A_NUMBER.has(abbreviation) || /^\p{N}/u.test(next.trim()))) return void out.push(opens && CAN_END.has(abbreviation) ? mark : null);
    if (DOTTED_LOWER_CASE.test(stem) && /^["'“‘(\[]*\p{Ll}/u.test(next.trim())) return void out.push(null);
    if (/^\p{N}{1,2}$/u.test(stem)) {
      const before = i === 0 ? null : words[i - 1]!.trim();
      const opensItem = before === null || out[i - 1] !== null || LIST_LEAD.test(before);
      const number = Number(stem);
      // Alone: beside another bare number (a countdown), or answering a question without carrying a list on.
      const alone = BARE_NUMBER.test(next.trim()) || (before !== null && BARE_NUMBER.test(before)) || (out[i - 1] === '?' && number !== 1 && (item === null || number <= item));
      if (opensItem && !alone) {
        item = number;
        return void out.push(null);
      }
    }
    out.push(mark);
  });
  return out;
}
