import type { RenderCaptionWord } from './contracts/render-spec.ts';

/**
 * The narration's words as its script writes them, for the captions of an episode: those burned into its picture, its
 * caption files, and the ones a page lays over a story's video. One reading of them, so that all three say the same.
 */

/** A part of a narration's timeline: its text as written, and its timed words with no punctuation. */
export interface WrittenEntry {
  text: string;
  words: readonly { word: string; startMs: number }[];
}

/** The same with its words' ends. */
export interface TimedEntry extends WrittenEntry {
  words: readonly { word: string; startMs: number; endMs: number }[];
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** What a timed word is known by: its start on the timeline's clock, and the word. */
export const wordKey = (startMs: number, word: string) => `${startMs}|${word}`;

/**
 * Tells the words of one key apart by their order: the voice gives both halves of "10:10" or "7/7" the same start, so
 * that they came out as "10 10" (KI-988). The first keeps its key, the next is its second, and so on.
 */
function inOrder(): (key: string) => string {
  const seen = new Map<string, number>();
  return (key) => {
    const before = seen.get(key) ?? 0;
    seen.set(key, before + 1);
    return before ? `${key}|${before + 1}` : key;
  };
}

/** Where `word` stands as a whole word in `text` from `from` on (not inside a longer word), or -1. */
function findWord(text: string, word: string, from: number): number {
  for (let at = text.indexOf(word, from); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = at > 0 ? text[at - 1]! : ' ';
    const after = at + word.length < text.length ? text[at + word.length]! : ' ';
    if (!LETTER_OR_DIGIT.test(before) && !LETTER_OR_DIGIT.test(after)) return at;
  }
  return -1;
}

/**
 * What stands between two timed words of one written piece: a colon, a slash, an en dash, a hyphen or a degree sign,
 * with a "%", a "°" or a currency sign beside it ("7:15", "9/11", "3–2", "20°C", "$3–$5"), or a currency sign or a
 * "&" alone ("US$60", "AT&T"). Not an em dash: it parts two words however it is written ("time—and money").
 */
const JOINS = /^(?:[%°]?[:/–‐‑-][$£€¥]?|[°$£€¥&])$/;

/** Each word's written form (punctuatedWords), and the words in one piece with the word before them (KI-988). */
function writtenForms(entries: readonly WrittenEntry[]): { marked: Map<string, string>; joins: Map<string, string> } {
  const marked = new Map<string, string>();
  const joins = new Map<string, string>();
  const numbered = inOrder();
  const marksOnly = (piece: string) => piece.length > 0 && !LETTER_OR_DIGIT.test(piece);
  for (const e of entries) {
    // Tags blanked in place, so every word's offset stands.
    const text = e.text.replace(/\[[^\]]*\]/g, (m) => ' '.repeat(m.length));
    const placed: { key: string; start: number; end: number }[] = [];
    let cursor = 0;
    for (const w of e.words) {
      // Counted before it is looked for: a word that is not found is one of its key all the same.
      const key = numbered(wordKey(w.startMs, w.word));
      const at = findWord(text, w.word, cursor);
      if (at < 0) continue;
      placed.push({ key, start: at, end: at + w.word.length });
      cursor = at + w.word.length;
    }
    if (!placed.length) continue;
    const lead = placed.map(() => '');
    const tail = placed.map(() => '');
    for (let i = 0; i <= placed.length; i++) {
      const gap = text.slice(i === 0 ? 0 : placed[i - 1]!.end, i < placed.length ? placed[i]!.start : text.length);
      const pieces = gap.split(/\s+/);
      if (i === 0) {
        // Before the first word: everything goes on it.
        lead[0] = pieces.filter(marksOnly).join('');
      } else if (i === placed.length) {
        tail[i - 1] += pieces.filter(marksOnly).join('');
      } else if (pieces.length === 1) {
        // No space between two words ("time—and"): the marks go on the word before.
        if (marksOnly(gap)) tail[i - 1] += gap;
        if (JOINS.test(gap)) joins.set(placed[i]!.key, placed[i - 1]!.key);
      } else {
        // The piece touching the word before, and any standing alone, go on it; that touching this word, on this one.
        const last = pieces.at(-1)!;
        // An "&" keeps its space ("Smith & Sons"): it is read as a word, where a dash or a comma belongs to one.
        tail[i - 1] += pieces.slice(0, -1).filter(marksOnly).map((p) => (p === '&' ? ' &' : p)).join('');
        if (marksOnly(last)) lead[i] += last;
      }
    }
    placed.forEach((p, i) => marked.set(p.key, `${lead[i]}${text.slice(p.start, p.end)}${tail[i]}`));
  }
  return { marked, joins };
}

/**
 * The narration's words as written in their sentences, punctuation included (PILOT-DRY). The voice's timed words carry
 * none ("up" for "up,"), so an episode's captions ran its sentences together with no full stop or comma, and the cue
 * builder, which breaks a cue at a sentence end or a clause, never could. Each word takes the marks next to it up to
 * the next space or word ("“Alkmaar”,", "time—"); a mark standing alone (" — ") goes on the word before it, or on
 * the first word when none is before it; performance tags are left out. A word not found in its entry's text keeps
 * its own form. Keyed by wordKey; a second word of one key, by that key and its number (inOrder).
 */
export const punctuatedWords = (entries: readonly WrittenEntry[]): Map<string, string> => writtenForms(entries).marked;

/**
 * Timed words, each with its key on the entries' timeline, in their written forms, those of one unspaced written piece
 * joined into one (KI-988): the voice times "7" and "15" of "7:15" apart, and the captions wrote "7: 15" and could
 * break inside it. A joined piece lasts from its first word's start to its last word's end. `words` come in the
 * order of the entries: of two that share a key, the first is the first there too.
 */
export function joinedWords(
  entries: readonly WrittenEntry[],
  words: readonly (RenderCaptionWord & { key: string })[],
): RenderCaptionWord[] {
  const { marked, joins } = writtenForms(entries);
  const out: RenderCaptionWord[] = [];
  const numbered = inOrder();
  let before: string | undefined;
  for (const { key: known, text, startMs, endMs } of words) {
    const key = numbered(known);
    const written = marked.get(key) ?? text;
    const last = out.at(-1);
    if (last && before !== undefined && joins.get(key) === before) {
      out[out.length - 1] = { text: last.text + written, startMs: last.startMs, endMs };
    } else {
      out.push({ text: written, startMs, endMs });
    }
    before = key;
  }
  return out;
}

/** The words of whole timeline entries in their written forms (joinedWords), on the timeline's clock. */
export const writtenWords = (entries: readonly TimedEntry[]): RenderCaptionWord[] =>
  joinedWords(
    entries,
    entries.flatMap((e) =>
      e.words.map(({ word, startMs, endMs }) => ({ key: wordKey(startMs, word), text: word, startMs, endMs })),
    ),
  );
