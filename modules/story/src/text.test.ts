import { describe, expect, it } from 'vitest';
import { WordIndex, extractFigures, figureEvidence, figureSupport, isYear, mentionsName, nameGrounded, nameTokens, normalize, statedFigures, titleSimilarity, withinOneEdit } from './text.ts';

describe('figures', () => {
  it('normalizes thousands separators, ordinals and decades', () => {
    expect(extractFigures('5,200 guilders, 5.200 florins, the 1630s, the 17th century')).toEqual(['5200', '1630', '17']);
    expect(extractFigures('1636–37 and 1636-1637')).toEqual(['1636', '37', '1637']);
    expect(extractFigures('2.5 percent and 12.75 per cent')).toEqual(['12.75']);
  });

  it('ignores figures below 10', () => {
    expect(extractFigures('3 bulbs, 2 horses and 1 cart')).toEqual([]);
  });

  it('recognises years', () => {
    expect(isYear('1637')).toBe(true);
    expect(isYear('90000')).toBe(false);
    expect(isYear('37')).toBe(false);
  });
});

describe('figures as narration says them (KI-925)', () => {
  const said = (text: string) => statedFigures(text).map((f) => f.said ?? f.figure);
  const value = (text: string) => statedFigures(text).map((f) => f.figure);
  /** How the evidence states the one figure of the script's words: 3 its value, 2 rounded, 1 the bare number, 0 not. */
  const support = (script: string, evidence: string) => {
    const figures = statedFigures(script);
    expect(figures).toHaveLength(1);
    return figureSupport(figures[0]!, figureEvidence(evidence));
  };

  it('reads digits exactly as extractFigures does', () => {
    for (const text of ['5,200 guilders, 5.200 florins, the 1630s, the 17th century', '1636–37 and 1636-1637', '2.5 percent and 12.75 per cent', '3 bulbs, 2 horses and 1 cart', 'a 39-million-kronor ransom', '39 miljoner kronor', 'SEK 39m']) {
      expect(statedFigures(text)).toEqual(extractFigures(text).map((figure) => ({ figure, said: null, multiplier: null, step: 0 })));
    }
  });

  it('reads a figure in words when it is 10 or more, or has a scale word', () => {
    expect(value('Forty-two men set out. Ten ships. A hundred and forty horses.')).toEqual(['42', '10', '140']);
    expect(value('thirty-nine billion kronor')).toEqual(['39000000000']);
    expect(value('two hundred, twelve hundred, a hundred and twenty thousand, two million three hundred thousand')).toEqual(['200', '1200', '120000', '2300000']);
    expect(said('The cargo was valued at nine thousand crowns.')).toEqual(['nine thousand']);
    // A small count is not checked, as before.
    expect(statedFigures('six men, three ships and one cart; two of them came back')).toEqual([]);
  });

  it('reads digits together with their scale word', () => {
    expect(statedFigures('39 million kronor')).toEqual([{ figure: '39000000', said: '39 million', multiplier: '39', step: 1_000_000 }]);
    // KI-999: a point before a scale word is a decimal point; a comma, or no scale word, marks the thousands.
    expect(value('$5.325 million')).toEqual(['5325000']);
    expect(value('2,000 million')).toEqual(['2000000000']);
    expect(value('5.325 people')).toEqual(['5325']);
    expect(value('39 thousand, 1.5 million and $3 billion')).toEqual(['39000', '1500000', '3000000000']);
    // A year before a scale word stays a year.
    expect(value('in 1998 million-dollar deals were rare')).toEqual(['1998']);
  });

  it('does not take ordinals, years said in words, fractions, vague amounts or figures of speech for figures', () => {
    for (const text of [
      'the nineteenth century',
      'the twenty-first century',
      'the twenty first of May',
      'in nineteen eighty',
      'in nineteen eighty-four',
      'the nineteen-eighties',
      'half a million people',
      'a quarter of a million',
      'two and a half million',
      'several hundred men and many thousands more',
      'a forty-year-old man',
      'thirty-nine point five',
      'one in a million',
      'a hundred percent sure',
      'the Hundred Years War',
    ]) {
      expect(statedFigures(text), text).toEqual([]);
    }
    // A range says its scale once: the first number is not a figure of its own.
    expect(said('forty to fifty thousand men, or between two hundred and three hundred ships')).toEqual(['fifty thousand', 'two hundred', 'three hundred']);
  });

  it('does not take a decade, a century or a year said in words for a figure (KI-925)', () => {
    for (const text of [
      'In the nineteen nineties the bank closed branches.',
      'In the sixteen thirties the trade took off.',
      'In the twenty twenties the story came back.',
      'By the eighteen hundreds the story had hardened into legend.',
      'In nineteen oh five the firm was founded.',
      'In twenty oh nine the depot was robbed.',
      'In nineteen o five the firm was founded.',
      'It was the year two thousand.',
      'By the year two thousand and nine the depot was full.',
    ]) {
      expect(statedFigures(text), text).toEqual([]);
    }
    // A number before another word is still a figure: only a decade word, or "oh" and a digit, makes it a date.
    expect(said('nineteen men in their nineties, and twenty, oh, maybe thirty guards')).toEqual(['nineteen', 'twenty', 'thirty']);
    expect(said('At ten o’clock eighteen hundred men marched.')).toEqual(['ten', 'eighteen hundred']);
    // "the year" makes a year of it; "that year two thousand contracts" is a count.
    expect(said('That year two thousand contracts were torn up.')).toEqual(['two thousand']);
    expect(said('In the year forty thousand people came.')).toEqual(['forty thousand']);
  });

  it('reads the second year of a range of years in words as a year, not a figure (KI-925)', () => {
    for (const text of ['In the winter of sixteen thirty-six to thirty-seven prices peaked.', 'From nineteen ninety to ninety-five he ran the depot.', 'In sixteen thirty-six and thirty-seven prices peaked.', 'In sixteen thirty-six or thirty-seven the bulb changed hands.']) {
      expect(statedFigures(text), text).toEqual([]);
    }
    // A range of counts is no range of years: its numbers stay figures.
    expect(said('Between ten and twenty men were involved.')).toEqual(['ten', 'twenty']);
    expect(said('In sixteen thirty-six, thirty-seven men signed.')).toEqual(['thirty-seven']);
  });

  it('does not take hyperbole or a ranking for a figure (KI-925)', () => {
    for (const text of [
      'He had rehearsed it a thousand times.',
      'He had told it a hundred times.',
      'There were a million ways it could go wrong.',
      'A million reasons to say no.',
      'The depot ran twenty-four hours a day.',
      'The depot ran twenty four hours a day.',
      'It made the top ten of every news site.',
      'The film made the top twenty.',
    ]) {
      expect(statedFigures(text), text).toEqual([]);
    }
    // The same numbers stated as figures are read.
    expect(said('A thousand soldiers and a million guilders, for twenty-four hours.')).toEqual(['a thousand', 'a million', 'twenty-four']);
    expect(said('Ten of the top men were charged.')).toEqual(['ten']);
  });

  it('does not take a count for figures: three or more numbers by themselves, up or down by one (KI-925)', () => {
    for (const text of ['Ten. Nine. Eight. The charge goes off.', 'Twelve. Eleven. Ten. Nine. The door blows.', 'Ten, nine, eight… and the roof gives way.', 'Eight. Nine. Ten. Then silence.']) {
      expect(statedFigures(text), text).toEqual([]);
    }
    // Two numbers, numbers with words between them, or numbers that are not one apart, are figures.
    expect(said('The court charged ten. Nine were convicted.')).toEqual(['ten']);
    expect(said('Ten. Eleven men ran.')).toEqual(['ten', 'eleven']);
    expect(said('Fifteen men, fourteen bags, thirteen minutes.')).toEqual(['fifteen', 'fourteen', 'thirteen']);
    expect(said('Thirty. Twenty. Ten.')).toEqual(['thirty', 'twenty', 'ten']);
  });

  it('reads evidence without those exceptions: what it states in such words still supports a script (KI-925)', () => {
    expect(support('a thousand daily wages', 'The bulb cost a thousand times a labourer’s daily wage.')).toBe(3);
    expect(support('By two thousand the depot was full.', 'It opened in the year two thousand.')).toBe(3);
    expect(support('The film reached number ten.', 'It made the top ten.')).toBe(3);
    expect([...figureEvidence('Ten. Nine. Eight. In the nineteen nineties.').values].sort((x, y) => x - y)).toEqual([10, 19]);
  });

  it('reads a number and a half of a scale in the evidence, for the script’s digits (KI-925)', () => {
    expect(support('1.5 million kronor in coins', 'About one and a half million kronor was in coins.')).toBe(3);
    expect(support('2.5 thousand guilders', 'Two and a half thousand guilders changed hands.')).toBe(3);
    expect(support('1.5 billion kronor', 'About one and a half million kronor was in coins.')).toBe(0);
    // In a script it is still no figure of its own, as before.
    expect(statedFigures('one and a half million kronor')).toEqual([]);
  });

  it('compares a figure with its scale: a billion and a thousand are not the evidence million', () => {
    const evidence = 'The ransom was 39 million kronor.';
    expect(support('thirty-nine billion kronor', evidence)).toBe(0);
    expect(support('39 thousand kronor', evidence)).toBe(0);
    expect(support('thirty-nine million kronor', evidence)).toBe(3);
    expect(support('39 million kronor', 'A ransom of 39,000,000 SEK was paid.')).toBe(3);
    expect(support('39 million kronor', 'a ransom of thirty-nine million kronor')).toBe(3);
    expect(support('39,000,000 kronor', 'a ransom of thirty-nine million kronor')).toBe(3);
    expect(support('forty-two men', '42 men were aboard')).toBe(3);
    expect(support('forty-two men', '43 men were aboard')).toBe(0);
  });

  it('keeps a rounded figure: to its last stated digit, to the nearest or downwards', () => {
    expect(support('nearly forty million', 'a ransom of 39 million kronor')).toBe(2);
    expect(support('more than forty million', 'a ransom of 47 million kronor')).toBe(2);
    expect(support('forty million', 'a ransom of 51 million kronor')).toBe(0);
    expect(support('more than a million people', '1,400,000 people')).toBe(2);
    expect(support('nearly two hundred ships', '187 ships')).toBe(2);
    expect(support('about ten ships', '9 ships')).toBe(2);
    expect(support('40 million', 'a ransom of 39.5 million kronor')).toBe(2);
  });

  it('accepts the bare number where the evidence gives no scale word it can read, and only there', () => {
    expect(support('thirty-nine million', '39 miljoner kronor')).toBe(1);
    expect(support('39 million', 'SEK 39m')).toBe(1);
    expect(support('thirty-nine thousand', '39 miljoner kronor, or 39 million kronor')).toBe(0);
    expect(support('two billion', 'On 2 May the bank held 2 million.')).toBe(0);
  });
});

describe('names', () => {
  it('keeps the identifying tokens of a name', () => {
    expect(nameTokens('Sir Wouter van der Winckel')).toEqual(['wouter', 'winckel']);
    expect(nameTokens('J. P. Smith')).toEqual(['smith']);
  });

  it('tolerates one letter of early-modern spelling variation, not an invented name', () => {
    const index = new WordIndex('The estate of Wouter Winkel, innkeeper of Alkmaar, was sold for his orphans.');
    expect(nameGrounded('Wouter Winkel', index)).toBe(true);
    expect(nameGrounded('Wouter Winckel', index)).toBe(true);
    expect(nameGrounded('Wouter Bartelmiesz Winkel', index)).toBe(false);
    expect(nameGrounded('Hendrik Winkel', index)).toBe(false);
    expect(nameGrounded('', index)).toBe(false);
  });

  it('measures single edits', () => {
    expect(withinOneEdit('winkel', 'winckel')).toBe(true);
    expect(withinOneEdit('winkel', 'wankel')).toBe(true);
    expect(withinOneEdit('winkel', 'winkle')).toBe(false);
    expect(withinOneEdit('mackay', 'mckay')).toBe(true);
  });

  it('finds a person mentioned by surname', () => {
    expect(mentionsName('Mackay told the story in 1841.', 'Charles Mackay')).toBe(true);
    expect(mentionsName('The buyers refused to pay.', 'Charles Mackay')).toBe(false);
  });
});

describe('text', () => {
  it('normalizes accents, quotes and dashes', () => {
    expect(normalize('  Café “Ö”  –  ‘x’ ')).toBe('cafe “o” - \'x\'');
  });

  it('compares titles by their words', () => {
    expect(titleSimilarity('The Alkmaar auction', 'The auction at Alkmaar')).toBe(1);
    expect(titleSimilarity('The Alkmaar auction', 'A sailor and an onion')).toBe(0);
  });
});
