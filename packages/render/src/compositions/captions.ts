import type { RenderCaptionStyle, RenderCaptionWord } from '@docengine/core';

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
 * on over the cut after it.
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
const SENTENCE_END = /[.!?…]["'”’)]*$/;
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
  const groups: RenderCaptionWord[][] = [];
  let cur: RenderCaptionWord[] = [];
  words.forEach((w, i) => {
    if (cur.length && (textLength([...cur, w]) > rules.maxChars || cur.length >= rules.maxWords)) {
      // Full: cut after the last punctuation that leaves a fair first part, else here.
      let j = cur.length - 1;
      while (j > 0 && !(PUNCTUATED.test(cur[j - 1]!.text) && textLength(cur.slice(0, j)) >= rules.maxChars / 3)) j--;
      const cut = j > 0 ? j : cur.length;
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
    const pause = next ? next.startMs - w.endMs >= rules.pauseMs : false;
    const cut = next ? cutBetween(w, next) : false;
    if (pause || cut || SENTENCE_END.test(w.text) || (CLAUSE_END.test(w.text) && len >= rules.clauseMin)) {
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
