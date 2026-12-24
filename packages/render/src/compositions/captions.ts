import { sentenceEndMarks, type RenderCaptionStyle, type RenderCaptionWord } from '@docengine/core';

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
 * on over the cut after it. What ends a sentence is the shared test
 * (sentenceEndMarks): the full stop of "Dr.", of an initial or of a list number
 * does not, and such a word stays with the word after it (KI-916), unless the
 * voice stops there for long: twice the style's pause and a second at least
 * says the sentence did end on it ("…to the U.S." and, 1.5 s on, "Ten years
 * later…"), where a breath after "Dr." does not.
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
const CLAUSE_END = /[,;:—–]["'”’)]*$/;
const PUNCTUATED = /[.!?…,;:—–]["'”’)]*$/;

const textLength = (words: readonly RenderCaptionWord[]) => words.reduce((n, w, i) => n + w.text.length + (i ? 1 : 0), 0);

/** Words with performance tags ("[sighs]") removed; words left empty are dropped. */
export const cleanCaptionWords = (words: readonly RenderCaptionWord[]): RenderCaptionWord[] =>
  words.flatMap((w) => {
    const text = w.text.replace(TAG, '').replace(/\s+/g, ' ').trim();
    return text ? [{ ...w, text }] : [];
  });

/**
 * The cues of a video's words. `cuts`: the times its scenes cut (on the same
 * timeline); a word is in the scene its start falls in, and a cue never spans
 * a cut. Without cuts, sentence ends, clauses, pauses and the length limit
 * break it.
 */
export const buildCaptionCues = (input: readonly RenderCaptionWord[], style: RenderCaptionStyle, cuts: readonly number[] = []): CaptionCue[] => {
  const rules = CAPTION_RULES[style];
  const words = cleanCaptionWords(input);
  const sorted = [...cuts].sort((a, b) => a - b);
  const cutBetween = (a: RenderCaptionWord, b: RenderCaptionWord) => sorted.some((c) => c > a.startMs && c <= b.startMs);
  const cutAfter = (w: RenderCaptionWord) => sorted.find((c) => c > w.startMs);
  const ends = sentenceEndMarks(words.map((w) => w.text));
  // A full stop that ends no sentence ("Dr.", "J.", a list's "1."): its word goes with the next; no cue is cut there.
  const tied = new Set(words.filter((w, i) => !ends[i] && FULL_STOP.test(w.text)));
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
    const len = textLength(cur);
    const next = words[i + 1];
    // A breath after "Dr." is no place to break either; a long stop is (the sentence ended on it, KI-916), and so is
    // a scene cut (a cue never spans one).
    const pause = next ? next.startMs - w.endMs >= (tied.has(w) ? Math.max(2 * rules.pauseMs, 1000) : rules.pauseMs) : false;
    const cut = next ? cutBetween(w, next) : false;
    if (pause || cut || ends[i] || (CLAUSE_END.test(w.text) && len >= rules.clauseMin)) {
      groups.push(cur);
      cur = [];
    }
  });
  if (cur.length) groups.push(cur);
  return groups.map((g, i) => {
    const startMs = g[0]!.startMs;
    const last = g[g.length - 1]!;
    const nextCut = cutAfter(last);
    // The hold stops at the next cut (never before the last word is heard out).
    const hold = Math.min(last.endMs + rules.holdMs, nextCut === undefined ? Infinity : Math.max(last.endMs, nextCut));
    const nextStart = groups[i + 1]?.[0]?.startMs;
    return { words: g, startMs, endMs: nextStart === undefined ? hold : Math.max(startMs, Math.min(hold, nextStart)) };
  });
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
