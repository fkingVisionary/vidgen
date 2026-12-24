import { describe, expect, it } from 'vitest';
import { SENTENCE_ABBREVIATIONS, sentenceEndMarks } from './sentence-end.ts';

/** The one "this word ends a sentence" test the captions and the living narrator share (KI-916). */

/** The words of a text that end a sentence, each with its mark. */
const ends = (text: string) => {
  const words = text.split(/\s+/).filter(Boolean);
  return sentenceEndMarks(words).flatMap((mark, i) => (mark ? [`${words[i]} ${mark}`] : []));
};

describe('the words that end a sentence', () => {
  it('ends one at a full stop, a question or an exclamation mark or an ellipsis, with any closing quote or bracket', () => {
    expect(ends('The price fell. Nobody paid.')).toEqual(['fell. .', 'paid. .']);
    expect(ends('Who paid? Nobody! And then… Silence.')).toEqual(['paid? ?', 'Nobody! !', 'then… .', 'Silence. .']);
    expect(ends('He said, “Take a look.” She did. (It was gone.) "Really?!" [Yes.]')).toEqual(['look.” .', 'did. .', 'gone.) .', '"Really?!" !', '[Yes.] .']);
    expect(ends('Wait... what?')).toEqual(['Wait... .', 'what? ?']);
    expect(ends('no mark at all')).toEqual([]);
    expect(sentenceEndMarks([])).toEqual([]);
  });

  it('does not end one at an abbreviation’s full stop', () => {
    expect(ends('The mayor asked Dr. Snow to look.')).toEqual(['look. .']);
    expect(ends('Mr. and Mrs. Smith left St. Louis for good.')).toEqual(['good. .']);
    expect(ends('They sold spices, e.g. Nutmeg, cloves etc. Prices rose c. 1637 by approx. Half.')).toEqual(['Half. .']);
    expect(ends('“Dr. Snow,” said Prof. (Mrs.) Hart.')).toEqual(['Hart. .']);
    expect([...SENTENCE_ABBREVIATIONS].every((a) => a === a.toLowerCase() && !a.includes('.'))).toBe(true);
  });

  it('keeps a word that is also an abbreviation as a sentence end, unless a number follows', () => {
    expect(ends('He said no. Then he ate a fig. See No. 5 and fig. 3 for more.')).toEqual(['no. .', 'fig. .', 'more. .']);
  });

  it('does not end one at an initial, alone or the last of several; the word "I" does', () => {
    expect(ends('J. P. Morgan paid. U.S. troops arrived.')).toEqual(['paid. .', 'arrived. .']);
    expect(ends('George R. R. Martin and Ph.D. students.')).toEqual(['students. .']);
    expect(ends('So did I. Then we left.')).toEqual(['I. .', 'left. .']);
    // "I." before another initial is an initial too.
    expect(ends('The tower was drawn by I. M. Pei in Boston.')).toEqual(['Boston. .']);
  });

  it('tells a written form from the abbreviation its letters spell: milliseconds from a title, a name from an editor', () => {
    expect(ends('It flashed for 200 ms. The crowd saw nothing. Ms. Lovelace did.')).toEqual(['ms. .', 'nothing. .', 'did. .']);
    expect(ends('He was a man called Ed. The town knew him. See Smith, ed. 2, for more.')).toEqual(['Ed. .', 'him. .', 'more. .']);
    expect(ends('He took Nos. 5 and 6. Both were sold.')).toEqual(['6. .', 'sold. .']);
  });

  it('does not end one at the number of a list item, and does at any other number', () => {
    expect(ends('1. Wash the bulbs. 2. Plant them. 10. Wait.')).toEqual(['bulbs. .', 'them. .', 'Wait. .']);
    expect(ends('Three steps: 1. Wash; 2. plant.')).toEqual(['plant. .']);
    expect(ends('It happened in 1637. A bulb cost 12. Then 3.5. Then nothing.')).toEqual(['1637. .', '12. .', '3.5. .', 'nothing. .']);
    // A year is no list number, even after a sentence end.
    expect(ends('It fell. 1637. Then nothing.')).toEqual(['fell. .', '1637. .', 'nothing. .']);
  });

  it('ends one at an abbreviation a sentence can end on, when the next word opens a sentence; never at a title', () => {
    expect(ends('They sold tulips, roses, etc. The market fell.')).toEqual(['etc. .', 'fell. .']);
    expect(ends('It was Martin Luther King Jr. He spoke. It was King Jr. who spoke.')).toEqual(['Jr. .', 'spoke. .', 'spoke. .']);
    expect(ends('He worked at Acme Inc. The firm grew. He lived on Baker St. The house burned.')).toEqual(['Inc. .', 'grew. .', 'St. .', 'burned. .']);
    // "St. Paul", "Dr. Smith": what follows is a name, not the opening of a sentence.
    expect(ends('He visited St. Paul. Then Dr. Smith left.')).toEqual(['Paul. .', 'left. .']);
    // A title never ends one, whatever follows; nor does an abbreviation that stands before what it belongs to.
    expect(ends('He met Dr. The doctor left. He wrote to Prof. The letter came back.')).toEqual(['left. .', 'back. .']);
    // Only a word that opens a sentence tells: "Prices" could be part of what the abbreviation stands before.
    expect(ends('They sold cloves etc. Prices rose.')).toEqual(['rose. .']);
  });

  it('ends one at an initial or an initialism, when the next word opens a sentence', () => {
    expect(ends('He moved to the U.S. The war had ended.')).toEqual(['U.S. .', 'ended. .']);
    expect(ends('The city was founded in 753 B.C. It fell in 476 A.D. Nobody noticed.')).toEqual(['B.C. .', 'A.D. .', 'noticed. .']);
    expect(ends('The crown passed to Henry V. He was nine months old.')).toEqual(['V. .', 'old. .']);
    expect(ends('This is Plan B. It failed. He held a Ph.D. He taught.')).toEqual(['B. .', 'failed. .', 'Ph.D. .', 'taught. .']);
    expect(ends('“He moved to the U.S.” “Then he left.”')).toEqual(['U.S.” .', 'left.” .']);
    // An initial before a name or another initial goes on, also when that initial is a letter a sentence opens with.
    expect(ends('J. A. Smith paid. In A.D. 79 Vesuvius erupted. The S.S. Titanic sank.')).toEqual(['paid. .', 'erupted. .', 'sank. .']);
    expect(ends('He moved to the U.S. in 1920.')).toEqual(['1920. .']);
    // What the words alone cannot tell stays one sentence here (the captions break it at a long pause).
    expect(ends('He moved to the U.S. Ten years later he was rich.')).toEqual(['rich. .']);
    expect(ends('In 44 B.C. Caesar died.')).toEqual(['died. .']);
  });

  it('does not end one at a lower-case form with stops inside it when a lower-case word follows', () => {
    expect(ends('They met at 5 p.m. and left.')).toEqual(['left. .']);
    expect(ends('It ran until 9 p.m. sharp. Then it stopped.')).toEqual(['sharp. .', 'stopped. .']);
    expect(ends('They met at 5 p.m. The shop was shut. It was 5 a.m. Nobody woke.')).toEqual(['p.m. .', 'shut. .', 'a.m. .', 'woke. .']);
    // A plain word before a lower-case one still ends its sentence, as before.
    expect(ends('It fell. then nothing.')).toEqual(['fell. .', 'nothing. .']);
  });

  it('ends one at a number that stands alone: one of a countdown, or the answer to a question', () => {
    expect(ends('3. 2. 1. Go!')).toEqual(['3. .', '2. .', '1. .', 'Go! !']);
    expect(ends('How old was he? 12. How old was she? 9. Fine.')).toEqual(['he? ?', '12. .', 'she? ?', '9. .', 'Fine. .']);
    // A list after a question is still a list: it starts at 1, and goes on upwards.
    expect(ends('Which three things? 1. A bulb. 2. Soil. 3. Rain.')).toEqual(['things? ?', 'bulb. .', 'Soil. .', 'Rain. .']);
    expect(ends('1. Wash the bulbs. How many? 2. Plant them.')).toEqual(['bulbs. .', 'many? ?', 'them. .']);
    // Words that start inside a list (a line of a longer text): its numbers are still list numbers.
    expect(ends('Plant them. 3. Water them. 4. Wait.')).toEqual(['them. .', 'them. .', 'Wait. .']);
  });

  it('ends one at the last word of all whenever it carries a mark', () => {
    expect(ends('The mayor asked Dr.')).toEqual(['Dr. .']);
    expect(ends('Signed, J.')).toEqual(['J. .']);
    expect(ends('Then: 1.')).toEqual(['1. .']);
  });
});
