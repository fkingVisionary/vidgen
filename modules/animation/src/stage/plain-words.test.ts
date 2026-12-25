import { describe, expect, it } from 'vitest';
import { plainWords } from './plain-words.ts';

/**
 * KI-978 (SW-200): the words a person, a thing, a place or a pose is drawn from, without the wording that would put
 * writing into the picture. Story 1's fourth render refused both its helicopters for it, a pose of the choreographer's
 * own example ("holding a folded letter in one hand") was thrown away, and a uniform went with its badge.
 */

const table = (rows: readonly (readonly [string, string])[]) => {
  for (const [said, left] of rows) expect({ said, left: plainWords(said).text }).toEqual({ said, left });
};

describe('wording that only denies writing is cut, and the thing stays', () => {
  it('no, without, free of, with no and and no', () => {
    table([
      ['a blue band, no lettering', 'a blue band'],
      ['blank plates, no numbers', 'blank plates'],
      [
        'A white police helicopter with skids, plain sides, no lettering or numbers.',
        'A white police helicopter with skids, plain sides.',
      ],
      ['a plain navy police uniform without badges, black shoes', 'a plain navy police uniform, black shoes'],
      ['a plain navy police uniform without badges or numbers', 'a plain navy police uniform'],
      ['an orange prison jumpsuit with no numbers, white slippers', 'an orange prison jumpsuit, white slippers'],
      ['a uniform free of any badges or logos, a belt', 'a uniform, a belt'],
      ['a dark blue cap with a gold emblem and no text', 'a dark blue cap with a gold emblem'],
      [
        'a curled sheet of paper, completely blank, no writing, no letters, no marks',
        'a curled sheet of paper, completely blank',
      ],
      [
        'A cream office with a wooden desk and a blank notice board, no signs, no words.',
        'A cream office with a wooden desk and a blank notice board.',
      ],
      [
        'both hands on a keyboard, staring at a blank screen, no text',
        'both hands on a keyboard, staring at a blank screen',
      ],
      ['a plain cap, no logo; a blue shirt with no writing on the front', 'a plain cap; a blue shirt'],
      ['a sheet of paper with nothing written on it, a red seal', 'a sheet of paper, a red seal'],
      ['a blank screen, no text or numbers visible', 'a blank screen'],
      ['no text, letters, numbers or labels on anything', ''],
      ['A blank ledger. No text. A brass lock.', 'A blank ledger. A brass lock.'],
    ]);
  });

  it('what is denied with it stays denied, and what stands beside it stays', () => {
    table([
      [
        'A plain bank lobby with a long counter, no people, no text',
        'A plain bank lobby with a long counter, no people',
      ],
      ['a hall, no people or text', 'a hall, no people'],
      ['a hall, no text or people', 'a hall, no people'],
      ['a street, no signs, people or cars', 'a street, no people or cars'],
      ['a hall with no signs and a long counter', 'a hall with a long counter'],
      ['a uniform without badges and black shoes', 'a uniform and black shoes'],
      ['a room with no signs of life', 'a room with no signs of life'],
      ['no beard, no glasses', 'no beard, no glasses'],
    ]);
  });
});

describe('wording that dictates writing is cut from its connecting word on', () => {
  it('quoted words, clock times, reading, marked, saying, titled', () => {
    table([
      ['a poster reading WANTED', 'a poster'],
      ['a poster reading WANTED in red letters', 'a poster'],
      ['a portable radio marked SR 45', 'a portable radio'],
      ['a crate marked fragile on a trolley', 'a crate on a trolley'],
      ['a sign that says Open', 'a sign'],
      ['a banner reading Welcome to the bank and a long table', 'a banner and a long table'],
      ['a book titled Bank Fraud, a lamp', 'a book, a lamp'],
      ['a man holding a sign saying CLOSED', 'a man holding a sign'],
      ['a cap with the word "POLICE" on the front, black boots', 'a cap, black boots'],
      ['a "WANTED" poster', 'a poster'],
      ['a tall clock tower at 9 am', 'a tall clock tower'],
      ['the depot at 04:43 in the morning', 'the depot in the morning'],
    ]);
  });

  it('numbers, names and lettering said to be on a thing', () => {
    table([
      [
        'an orange prison jumpsuit with a number on the chest, white trainers',
        'an orange prison jumpsuit, white trainers',
      ],
      ['a navy airline uniform with a name tag, a pilot cap', 'a navy airline uniform, a pilot cap'],
      ['a grey screen with rows of numbers', 'a grey screen'],
      ['a shop front with gold lettering across the window', 'a shop front'],
      ['a cap with a logo, a jacket with a brand logo and brass buttons', 'a cap, a jacket with brass buttons'],
      ['a football shirt, number 9', 'a football shirt'],
      ['a red number 9 jersey', 'a red jersey'],
      ['a painter of signs with lettering', 'a painter of signs'],
      ['a lamp, two lines of writing on a wall', 'a lamp, a wall'],
    ]);
  });

  it('a clause whose own thing is made to be written on goes with it; one that holds more stays', () => {
    table([
      ['a wall clock showing 04:43', ''],
      ['a wall clock showing 04:43, a tired face', 'a tired face'],
      ["a flight suit, a name card reading 'Air Force'; a green cap", 'a flight suit; a green cap'],
      ['a stopwatch with big black numbers', ''],
      ['a big red stopwatch with a round white dial and black numbers', 'a big red stopwatch with a round white dial'],
      ['holding up a card reading YES', 'holding up a card'],
      ['a grey suit, holding a newspaper with headlines', 'a grey suit, holding a newspaper'],
      // Only denied, the clock is what was asked for: a plain one.
      ['a big clock with no numbers', 'a big clock'],
    ]);
  });
});

describe('a plain thing is never cut for its name', () => {
  it('leaves these exactly as they are, with nothing to note', () => {
    for (const said of [
      'a folded blank letter in an envelope',
      'a small post office with pigeonholes for letters behind a long counter',
      'Navy jumper, navy trousers, navy peaked cap with a plain round badge',
      'navy uniform with brass buttons and a plain blank badge, black shoes',
      'holding a folded letter in one hand',
      'holding a blank newspaper open in both hands',
      'holding up a plain blank badge',
      'writing in a small notebook',
      'head bent over a sheet of paper, reading it',
      'a man reading The Times on a bench',
      'a marked police car',
      'a grey printed cotton dress',
      'a green writing desk with a lamp',
      'a stack of letters tied with string',
      'a desk with a number of envelopes',
      "a man with a five o'clock shadow",
      "the robbers' van and the guards' coats",
      "'70s clothes and the robbers' van",
      'the number two robber, a thin man',
      '  a plain blue uniform ',
    ]) {
      expect(plainWords(said)).toEqual({ text: said.trim(), cut: [] });
    }
  });

  it('a nickname loses its quotes, never its word', () => {
    expect(plainWords('the "boss" of the gang, a heavy man')).toEqual({
      text: 'the boss of the gang, a heavy man',
      cut: [],
    });
  });
});

describe('what a note is told, and a second look', () => {
  it('names each wording it cut', () => {
    expect(plainWords('a cap with a logo, no text').cut).toEqual(['no text', 'with a logo']);
    expect(plainWords('a poster reading WANTED').cut).toEqual(['reading WANTED']);
    expect(plainWords('').cut).toEqual([]);
  });

  it('finds nothing more to cut in what it leaves', () => {
    for (const said of [
      'a cap with a name tag and a number on the chest, no logo',
      'a board with the text "Välkommen" in blue letters, a red carpet, no people or signs',
      'an old radio marked SR 45 with rows of numbers and a brass knob',
      'no signs, people or cars; a wall clock showing 04:43; a lamp',
    ]) {
      const left = plainWords(said);
      expect(left.cut.length).toBeGreaterThan(0);
      expect(plainWords(left.text)).toEqual({ text: left.text, cut: [] });
    }
  });

  it('reads the longest description a plan may give in no time', () => {
    const long = 'a grey wall with red signs and no text on the front, marked POLICE at 04:43 or '
      .repeat(12)
      .slice(0, 800);
    const from = performance.now();
    plainWords(long);
    expect(performance.now() - from).toBeLessThan(2000);
  });
});
