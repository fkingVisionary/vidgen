import { describe, expect, it } from 'vitest';
import { plainWords, type WordsOf } from './plain-words.ts';
import { plainThing } from './plan.ts';

/**
 * KI-978 (SW-200): the words a person, a thing, a place or a pose is drawn from, without the wording that would put
 * writing into the picture. Story 1's fourth render refused both its helicopters for it, a pose of the choreographer's
 * own example ("holding a folded letter in one hand") was thrown away, and a uniform went with its badge.
 */

const table = (rows: readonly (readonly [string, string])[], of?: WordsOf) => {
  for (const [said, left] of rows) expect({ said, left: plainWords(said, of).text }).toEqual({ said, left });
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

  // "No tie, jacket or badge" was left "no tie, jacket", and the painter was asked for the jacket.
  it('a list that loses its end is still a list that is denied', () => {
    table([
      [
        'a white shirt with rolled sleeves, no tie, jacket or badge, black trousers',
        'a white shirt with rolled sleeves, no tie or jacket, black trousers',
      ],
      ['a brown suit, no hat, tie or name tag, worn shoes', 'a brown suit, no hat or tie, worn shoes'],
      [
        'a green balaclava and jumpsuit, no gun, bag or logos, black gloves',
        'a green balaclava and jumpsuit, no gun or bag, black gloves',
      ],
      ['a black jumpsuit with no belt, helmet or markings, boots', 'a black jumpsuit with no belt or helmet, boots'],
      ['no beard, glasses or badge, a square jaw', 'no beard or glasses, a square jaw'],
      ['no tattoos, scars or writing, short dark hair', 'no tattoos or scars, short dark hair'],
      [
        'An empty street in 1518, no people, carts or signs, timber houses',
        'An empty street in 1518, no people or carts, timber houses',
      ],
      [
        'A football stadium, no crowd, banners or text, floodlights on.',
        'A football stadium, no crowd or banners, floodlights on.',
      ],
      ['A courtroom, no people, flags or writing', 'A courtroom, no people or flags'],
      ['A wheat field, no people, emus or signs', 'A wheat field, no people or emus'],
      ['a plain coat, no hat, scarf, gloves or badge', 'a plain coat, no hat, scarf or gloves'],
      ['a plain coat, no hat, scarf, badge or number, boots', 'a plain coat, no hat or scarf, boots'],
    ]);
  });

  // "No hat, unarmed, badge on his chest" became "no hat or unarmed": the painter was told the opposite.
  it('what stands after what is denied, and is there, is not denied with it', () => {
    table([
      [
        'a guard in a grey uniform, no hat, unarmed, badge on his chest',
        'a guard in a grey uniform, no hat, unarmed',
      ],
      ['a clerk, no hat, glasses, a badge on the lapel', 'a clerk, no hat, glasses'],
      ['a man, no beard, bald, a name tag on his jacket', 'a man, no beard, bald'],
      ['a grey suit, no tie, braces and a badge on the belt', 'a grey suit, no tie, braces'],
      ['a boy, no shoes, shorts, number on his shirt', 'a boy, no shoes, shorts'],
      ['an empty street, no people, foggy, signs above the shops', 'an empty street, no people, foggy'],
    ]);
  });
});

describe('the place of a denial goes with it, the whole list of it', () => {
  // Only the first place was read: the rest became something denied ("no papers", "no sleeves"), and a costume or a
  // place was drawn without what it has.
  it('places after "on", joined by commas, or, nor and "and"', () => {
    table([
      [
        'A newsroom with rows of desks and old computers, no readable text on the screens, papers or signs.',
        'A newsroom with rows of desks and old computers.',
      ],
      [
        'a white and blue helicopter with skids, no lettering or numbers on the tail, doors or belly',
        'a white and blue helicopter with skids',
      ],
      [
        'a navy police uniform, no badges on the chest or sleeves, black boots',
        'a navy police uniform, black boots',
      ],
      [
        'an orange jumpsuit, no lettering on the back or legs, white trainers',
        'an orange jumpsuit, white trainers',
      ],
      [
        'a white shirt and dark trousers, no logos on the shirt or trousers',
        'a white shirt and dark trousers',
      ],
      ['a lobby, no text on screens or papers, a red carpet', 'a lobby, a red carpet'],
      ['a lobby, no text on screens, a red carpet', 'a lobby, a red carpet'],
      ['a grey suit, no logo on tie or lapel, black shoes', 'a grey suit, black shoes'],
      ['a uniform with no badges on the chest or on the sleeves, a belt', 'a uniform, a belt'],
      ['a uniform with no badges on the chest and sleeves, a belt', 'a uniform, a belt'],
      ['a jumpsuit, no number on the chest nor on the back, a belt', 'a jumpsuit, a belt'],
      ['a jumpsuit without a number on the chest or a name on the back', 'a jumpsuit'],
      ["a white van, no lettering on the van's sides/doors, a ladder", 'a white van, a ladder'],
      ['a white van, no lettering on it or anywhere else', 'a white van'],
      ['a newsroom, no text visible on any of the screens or papers', 'a newsroom'],
      ['a sheet with nothing written on the front or back, a red seal', 'a sheet, a red seal'],
      ['a lamp, no text in the image', 'a lamp'],
      ['a gold shield, no text or numbers engraved on it', 'a gold shield'],
      ['a vest without the word POLICE on it, a white shirt', 'a vest, a white shirt'],
    ]);
  });

  it('what stands after the list is no part of it', () => {
    table([
      ['a cap, no badge on the front, black boots or shoes', 'a cap, black boots or shoes'],
      ['a cap with no badge on the front and black boots', 'a cap with black boots'],
      ['a uniform with no badges on the chest and the sleeves rolled up', 'a uniform with the sleeves rolled up'],
      ['a vest with no text on the front or back over a blue uniform', 'a vest over a blue uniform'],
      ['a vest, no text on the back worn over a white shirt', 'a vest, worn over a white shirt'],
      ['a letter with no writing on blue paper', 'a letter with blue paper'],
      ['a depot, no writing on the crates stacked by the wall', 'a depot, the crates stacked by the wall'],
      ['an office, no text on the signs or papers lying on the desk', 'an office, papers lying on the desk'],
      ['an office, no text on the screens showing blue bars', 'an office, the screens showing blue bars'],
      // "Above the door" is where there is none too: it was left "a bank counter above the door".
      ['a shop front, no signs above the door, a lamp', 'a shop front, a lamp'],
      ['a long bank counter, no signs above the door, black boots', 'a long bank counter, black boots'],
      ['a long bank counter with no signs above the door', 'a long bank counter'],
      ['a room with no signs above the long counter and two chairs', 'a room with two chairs'],
      ['a vest with no text over a blue uniform', 'a vest over a blue uniform'],
      // Every place that is there stays, not the last of them alone; a sign would be writing.
      [
        'A ship hold, no text on the crates or barrels stacked against the hull.',
        'A ship hold, the crates and barrels stacked against the hull.',
      ],
      [
        'a postman uniform with a leather bag, no letters showing, a peaked cap',
        'a postman uniform with a leather bag, a peaked cap',
      ],
      ['a window with no writing on the glass and no price tags', 'a window with no price tags'],
    ]);
  });

  it('people are no place: they stay denied', () => {
    table([
      ['a hall, no text on the walls or people', 'a hall, no people'],
      ['a hall, no text on the walls, people or cars', 'a hall, no people or cars'],
      ['a hall, no text on the walls, papers or people', 'a hall, no people'],
      ['a hall, no people or text on the walls or doors', 'a hall, no people'],
      ['a hall, no text on the walls, people walking past', 'a hall, people walking past'],
      ["a hall, no text on the banners or people's clothes", 'a hall'],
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

  it('what is written, scribbled or painted on a thing, and a word in capitals said to be on it', () => {
    table([
      ['a brown box with FRAGILE written on it', 'a brown box'],
      ['a white van with POLICE written on the side', 'a white van'],
      ['a note with the amount written on it', 'a note'],
      ['a jacket with SWAT on the back', 'a jacket'],
      ['a box, FRAGILE across the lid, a lamp', 'a box, a lamp'],
      ['a note that reads: pay up', 'a note'],
      ['a sign saying: closed on Monday, a lamp', 'a sign, a lamp'],
      ['a note with the text: pay up', 'a note'],
      ['a slip of paper with a phone number written on it', 'a slip of paper'],
      ['a cake with a message written on top', 'a cake'],
      ['a desk with a letter written in blue ink', 'a desk with a letter'],
      ['a van with POLICE painted on the door and a blue light', 'a van with a blue light'],
    ]);
    // A drawing on a thing is no writing, nor is a thing or a gun that is only named in capitals.
    for (const said of [
      'a white van with a red cross painted on the side',
      'a depot with walls scribbled on',
      'a wall with CCTV on the corner',
      'a robber with an AK-47 on the shoulder',
      'a letter written to the king',
    ])
      expect(plainWords(said)).toEqual({ text: said, cut: [] });
  });

  it('what is left still says the same thing, and says it in whole words', () => {
    table([
      ['a white van with the words POLICE in blue', 'a white van'],
      ['a roulette wheel with red and black numbers', 'a roulette wheel'],
      ['a wheel with red seats and black numbers', 'a wheel with red seats'],
      ['a newsroom with desks, papers with no text, and screens', 'a newsroom with desks, papers, screens'],
      ['a computer with green text on a black screen', 'a computer with a black screen'],
      ['a computer with no text on a black screen', 'a computer with a black screen'],
      ['a red box with white lettering on a table', 'a red box on a table'],
      ['a crumpled note with "HELP" scribbled on it', 'a crumpled note'],
      ['a robber known as "The Fox" in a red mask', 'a robber in a red mask'],
    ]);
  });

  it('what the words are written, sewn or tattooed in goes with them, and nothing else does', () => {
    table([
      [
        'a navy police uniform with the words Royal Mail in gold hanging on a hook',
        'a navy police uniform hanging on a hook',
      ],
      ['a jacket with the word POLIS sewn in white thread', 'a jacket'],
      ['a cake with Happy Birthday written in pink icing on a table', 'a cake on a table'],
      ['a wall with names written in charcoal', 'a wall'],
      ['a playing card with a number in each corner and a red heart', 'a playing card with a red heart'],
      ['a prisoner with the number 46664 tattooed on his arm', 'a prisoner'],
      [
        'a printer with ink on his apron and a page of text in his hand',
        'a printer with ink on his apron and a page in his hand',
      ],
      [
        'an instrument panel with dials showing numbers and a joystick',
        'an instrument panel with dials and a joystick',
      ],
      ['a screen showing text and a red arrow', 'a screen showing a red arrow'],
      ['a man called "Red" by his friends', 'a man'],
      ['a man known as "Red" by the press and the police', 'a man'],
      // By a place is where he stands.
      ['a man called "Red" by the window', 'a man by the window'],
      ['a ship called "Vasa" by the quay, tall masts', 'a ship by the quay, tall masts'],
      ['a man called "Red" by the police car', 'a man by the police car'],
      // "With the figure" alone is somebody beside them.
      [
        'stack of banknotes with the figure 100, tied with string',
        'stack of banknotes, tied with string',
      ],
      ['a board with the sum 500 and a red arrow', 'a board with a red arrow'],
      // Where the thing itself is, never its writing.
      ['a crate stamped with a number hanging on a hook', 'a crate hanging on a hook'],
      ['a van with a big logo beside a wooden bench', 'a van beside a wooden bench'],
    ]);
  });

  it('the words are cut alone: how the thing is worn or stands, and what is round it, stays', () => {
    table([
      [
        'a yellow vest marked POLICE over a dark blue uniform, black boots',
        'a yellow vest over a dark blue uniform, black boots',
      ],
      [
        'a jacket saying SECURITY worn open over a white shirt, black trousers',
        'a jacket worn open over a white shirt, black trousers',
      ],
      ['a cap marked POLICE worn backwards and black boots', 'a cap worn backwards and black boots'],
      ['a street with a van marked POLICE parked outside a bank', 'a street with a van parked outside a bank'],
      ['a street with a van marked police parked outside a bank', 'a street with a van parked outside a bank'],
      ['a van marked Post Office outside a small station', 'a van outside a small station'],
      ['a yellow vest marked police over the uniform, boots', 'a yellow vest over the uniform, boots'],
      ['a yellow vest with the word POLICE worn over a dark uniform', 'a yellow vest worn over a dark uniform'],
      ['a grey van marked "SECURITAS" parked by the kerb', 'a grey van parked by the kerb'],
      ['a vest marked POLICE on the front and back, black boots', 'a vest, black boots'],
      ['a bag marked POST between two chairs', 'a bag between two chairs'],
      ['a board saying exit nailed to a tree', 'a board nailed to a tree'],
      ['a note reading gone fishing pinned to a door', 'a note pinned to a door'],
      ['a wooden sign saying open hanging from a chain', 'a wooden sign hanging from a chain'],
      ['a door marked staff only leading to a corridor', 'a door leading to a corridor'],
      ['a crate marked fragile full of bottles', 'a crate full of bottles'],
      ['a crate marked FRAGILE filled with straw', 'a crate filled with straw'],
      ['a poster reading WANTED on the wall', 'a poster on the wall'],
      ['a truck marked TAXI in heavy rain, lights on', 'a truck in heavy rain, lights on'],
      // A sentence that only begins in capitals is said to its end.
      ['a sign reading BEWARE of the dog, a tree', 'a sign, a tree'],
      ['a sign reading CLOSED on Mondays, a tree', 'a sign, a tree'],
    ]);
  });

  it('a number after a thing goes alone, and with the words that say whose number it is', () => {
    table([
      ['a football shirt number 9, white shorts', 'a football shirt, white shorts'],
      ['a dark blue football shirt number 9 on the back, white shorts', 'a dark blue football shirt, white shorts'],
      ['a blue tram number 7', 'a blue tram'],
      ['a prison jumpsuit number 45, handcuffs', 'a prison jumpsuit, handcuffs'],
      ['a street with a blue tram number 7', 'a street with a blue tram'],
      ['a hotel room number 12 with a bed', 'a hotel room with a bed'],
      ['a football shirt with a big red number 9 on the back', 'a football shirt'],
      ['an orange jumpsuit, prisoner number 45, white trainers', 'an orange jumpsuit, white trainers'],
      ['a door with room number 12, a lamp', 'a door, a lamp'],
      ['a street of houses, outside number 12, a red car', 'a street of houses, a red car'],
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

describe("what a person does is never cut: 'writing' and 'reading' are poses", () => {
  it('leaves them exactly as they are, wherever they stand, with nothing to note', () => {
    for (const said of [
      'standing with a pen in one hand and writing on a notepad',
      'sitting at a desk and writing on a sheet of paper',
      'writing on a clipboard',
      'writing down notes',
      'writing on his notepad',
      'leaning on a wall reading Aftonbladet',
      'one hand writing on a pad',
      'the detective writing on a pad',
      'bent over the desk, busily writing on a form',
      'in the middle of writing on a pad',
      'scribbles on a notepad',
      'sitting at a window reading Aftonbladet',
      'holding a letter reading it aloud',
      'a man in a flat cap reading a newspaper',
      'a woman in a grey coat reading the last page',
      'a clerk who reads Aftonbladet',
    ])
      expect(plainWords(said, 'person')).toEqual({ text: said, cut: [] });
  });

  it('dials a number, reads the headline, carves initials: the verb before the writing makes it an act', () => {
    for (const said of [
      'writes numbers on a whiteboard',
      'dials a number on an old phone',
      'reads the headline, shocked',
      'one hand dials a number, the other holds the phone',
      'both hands type numbers on a keyboard',
      'kneels and carves initials in a bench',
      'an accountant who loves numbers',
      'an accountant good with numbers',
      'a man of few words',
      'paints red letters on the wall',
      'sits and reads what is written on it',
      'showing a number with his fingers',
    ])
      expect(plainWords(said, 'person')).toEqual({ text: said, cut: [] });
    // The word or the figure itself would be lettered: it goes, and the act stays.
    table(
      [
        ['writes the word HELP on a wall', 'writes the word on a wall'],
        ['writes HELP on a wall', 'writes on a wall'],
        ['writes "HELP" on the wall', 'writes on the wall'],
        ['slowly dials the number 112 on a phone', 'slowly dials the number on a phone'],
        ['holds up number 45 in both hands', 'holds up a number in both hands'],
        ['holds a sign reading HELP over his head', 'holds a sign over his head'],
        ['holds a card with a number on it', 'holds a card'],
        ['robber number 2, short', 'robber, short'],
        ['a prisoner number 45, thin', 'a prisoner, thin'],
      ],
      'person',
    );
  });

  it('what is written on them, or on what they hold, goes all the same', () => {
    table(
      [
        ['holding a card with writing on it', 'holding a card'],
        ['holding a sheet with neat writing on it, smiling', 'holding a sheet, smiling'],
        ['a tall man, two lines of writing on his arm', 'a tall man'],
        ['holding up a card reading YES', 'holding up a card'],
        ['wearing a cap reading Police', 'wearing a cap'],
        ['in a cap, reading POLICE', 'in a cap'],
        ['a thin man, company logo on his chest', 'a thin man'],
        ['a man with a name tag pinned to his chest', 'a man'],
        ['stands and wears a number on his chest', 'stands'],
        ['holding a card with a few words on it', 'holding a card'],
        ['holding a sign reading the end is near', 'holding a sign'],
        ['holds a banner with FREE THE FIVE, marching', 'holds a banner, marching'],
        ['a prisoner with a shaved head and a number tattooed on his arm', 'a prisoner with a shaved head'],
        ['reading the sign CLOSED on a door', 'reading the sign on a door'],
        ['writing the sum 39 million on a board', 'writing the sum on a board'],
        ['holds a case with the sum 39 million, smiling', 'holds a case, smiling'],
        ['a man with a name tag hanging from his neck', 'a man with a name tag hanging from his neck'],
        // Somebody writes or reads it: the words go, what they do stays.
        ['writing "HELP" on the wall', 'writing on the wall'],
        ['leaning on a wall reading "Aftonbladet"', 'leaning on a wall reading'],
      ],
      'person',
    );
    // On a thing the same words are writing: a poster does not write.
    table([['a poster, writing on a white band', 'a poster, a white band']]);
  });
});

describe('a thing that is asked for by its name (KI-978)', () => {
  // The painter is told the description alone: "a newspaper with a big headline, folded in half" was painted from
  // "folded in half", and paid for.
  it('is still said to be there when its own clause went with its writing', () => {
    const rows: [string, string, string][] = [
      ['newspaper', 'a newspaper with a big headline, folded in half', 'folded in half'],
      ['newspaper', 'an old newspaper with rows of text, yellowed and creased', 'yellowed and creased'],
      [
        'newspaper',
        "a newspaper with the headline 'HOSTAGES', a photo of a bank below it",
        'a photo of a bank below it',
      ],
      ['alarm clock', 'a brass alarm clock showing 5:15, two bells on top', 'two bells on top'],
      [
        'pocket watch',
        'a gold pocket watch showing 10:20, a cracked glass and a long chain',
        'a cracked glass and a long chain',
      ],
      ['grandfather clock', 'a tall grandfather clock at 9 am, a swinging brass pendulum', 'a swinging brass pendulum'],
      ['placard', 'a wooden placard reading FREE BREAD, nailed to a long stick', 'nailed to a long stick'],
      ['press card', 'no text, a press card with a number, on a blue cord', 'on a blue cord'],
    ];
    for (const [name, said, rest] of rows) {
      expect(plainThing(name, said)).toMatchObject({ description: `a plain blank ${name}, ${rest}` });
    }
    // Nothing left at all, and a thing that is still there in its own words.
    expect(plainThing('wall clock', 'a wall clock showing 04:43').description).toBe('a plain blank wall clock');
    expect(plainThing('uniform', 'a flight suit, a name card reading Air Force, a cap').description).toBe(
      'a flight suit, a cap',
    );
    expect(plainThing('desk', 'a desk, a wall clock showing 04:43, a lamp').description).toBe('a desk, a lamp');
    expect(plainThing('radio', 'a portable radio marked SR 45, a long aerial').description).toBe(
      'a portable radio, a long aerial',
    );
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
      'reading "Aftonbladet" on a bench, a cap with SWAT on the front',
      'a hall, no text on the signs or papers lying on a desk, no text on the walls, papers or people',
      'dials the number 112, writes HELP on a card marked POLICE over a football shirt number 9',
      'a banner with FREE THE FIVE, no hat, tie or badge, a number tattooed on his arm, the sum 39 million on a card',
      'a man called "Red" by the window, a board with the sum 500 and a red arrow, no hat, glasses, a badge',
    ]) {
      for (const of of ['thing', 'person'] as const) {
        const left = plainWords(said, of);
        expect(left.cut.length).toBeGreaterThan(0);
        expect(plainWords(left.text, of)).toEqual({ text: left.text, cut: [] });
      }
    }
  });

  it('reads the longest description a plan may give in no time', () => {
    for (const part of [
      'a grey wall with red signs and no text on the front, marked POLICE at 04:43 or ',
      'no text on the tail, doors, ',
    ]) {
      const from = performance.now();
      plainWords(part.repeat(30).slice(0, 800));
      expect(performance.now() - from).toBeLessThan(4000);
    }
  });
});
