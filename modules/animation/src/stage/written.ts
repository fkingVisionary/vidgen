/**
 * The words of a narration as the script writes them, for the captions
 * (SW-031: "fifteen died a day The records They don't say"): a word is known
 * by its place in its block's text, and its written form is its whitespace-
 * separated piece of that text, the leading punctuation on the piece's first
 * word and the trailing punctuation on its last ("day.", "records?", "“Hot").
 * The captions keep the punctuation and capitals as written; the choreographer
 * and every check still read the bare word.
 */

/** A word's place in its text: [start, end) character offsets. */
export interface WordPlace {
  start: number;
  end: number;
}

/** Each word's written form, in order (the bare word when its place is not in the text). */
export function writtenOf(text: string, words: readonly WordPlace[]): string[] {
  const pieces = [...text.matchAll(/\S+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const pieceOf = (w: WordPlace | undefined) => (w ? pieces.find((p) => w.start >= p.start && w.start < p.end) : undefined);
  return words.map((w, i) => {
    const piece = pieceOf(w);
    if (!piece) return text.slice(w.start, w.end);
    const prev = words[i - 1];
    const next = words[i + 1];
    const from = prev && pieceOf(prev) === piece ? w.start : piece.start;
    const to = next && pieceOf(next) === piece ? next.start : piece.end;
    return text.slice(from, to).trim();
  });
}

/** A word's written form when it is the same word (in another case at most), else nothing: never a caption of another word. */
export function sameWord(bare: string, written: string | undefined): string | undefined {
  if (!written) return undefined;
  // Letters, digits and inner apostrophes ("don't"); a closing one ("the doctors' verdict") is punctuation.
  const letters = (s: string) => s.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}']/gu, '').replace(/^'+|'+$/g, '');
  return letters(written) === letters(bare) ? written : undefined;
}
