import { describe, expect, it } from 'vitest';
import { cutText, wellFormed } from './well-formed.ts';

const HIGH = '\ud83d';
const LOW = '\ude00';
const SMILE = `${HIGH}${LOW}`; // one emoji: two UTF-16 units

describe('half characters in text (KI-971)', () => {
  it.each([
    ['plain text', 'The lake emptied in 1986.', 'The lake emptied in 1986.'],
    ['nothing', '', ''],
    ['whole pairs', `a${SMILE}b${SMILE}${SMILE}`, `a${SMILE}b${SMILE}${SMILE}`],
    [
      'letters of other alphabets and joined emoji',
      'Zürich 東京 \u{1f468}\u200d\u{1f469}',
      'Zürich 東京 \u{1f468}\u200d\u{1f469}',
    ],
    ['a first half at the end', `cut${HIGH}`, 'cut\ufffd'],
    ['a first half before a letter', `${HIGH}cut`, '\ufffdcut'],
    ['a second half at the start', `${LOW}cut`, '\ufffdcut'],
    ['two first halves, then the second', `${HIGH}${SMILE}`, `\ufffd${SMILE}`],
    ['a pair, then a second half', `${SMILE}${LOW}`, `${SMILE}\ufffd`],
    ['the halves the wrong way round', `${LOW}${HIGH}`, '\ufffd\ufffd'],
  ])('wellFormed: %s', (_name, text, expected) => {
    expect(wellFormed(text)).toBe(expected);
    // What a request's body is made of: no half is written into it on its own.
    expect(JSON.stringify(wellFormed(text))).not.toMatch(/\\ud[89a-f]/i);
  });

  it.each([
    ['shorter than the limit', 'abc', 5, 'abc'],
    ['cut between letters', 'abcdef', 3, 'abc'],
    ['cut after a whole pair', `ab${SMILE}cd`, 4, `ab${SMILE}`],
    ['cut through a pair', `ab${SMILE}cd`, 3, 'ab'],
    ['cut to nothing', `${SMILE}cd`, 1, ''],
  ])('cutText: %s', (_name, text, max, expected) => {
    expect(cutText(text, max)).toBe(expected);
  });

  it('never leaves half a character, wherever the cut falls', () => {
    const text = `x${SMILE}y${SMILE}${SMILE}z`;
    for (let max = 0; max <= text.length + 1; max++) {
      const cut = cutText(text, max);
      expect(text.startsWith(cut)).toBe(true);
      expect(cut.length).toBeLessThanOrEqual(max);
      expect(wellFormed(cut)).toBe(cut);
    }
  });
});
