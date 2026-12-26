import { describe, expect, it } from 'vitest';
import {
  WordIndex,
  extractFigures,
  figureEvidence,
  figureSupport,
  fullYearRanges,
  isYear,
  matchRef,
  mentionsName,
  nameGrounded,
  nameTokens,
  normalize,
  statedFigures,
  statesPeriod,
  titleSimilarity,
  titleWords,
  unknownNamesInTitle,
  unknownProperNouns,
  withinOneEdit,
  yearPeriods,
} from './text.ts';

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

  it('reads a sum used as an adjective in the evidence (KI-996)', () => {
    for (const evidence of ['the three-hundred-million-yen theft', 'a 300-million-yen theft', '300 million yen']) {
      expect(support('300,000,000 yen', evidence), evidence).toBe(3);
    }
    expect(support('300,000 yen', 'the three-hundred-million-yen theft')).toBe(0);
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

  it('keeps a rounded figure: to its last stated digit, to the nearest, or downwards after "more than"', () => {
    expect(support('nearly forty million', 'a ransom of 39 million kronor')).toBe(2);
    expect(support('more than forty million', 'a ransom of 47 million kronor')).toBe(2);
    expect(support('forty million', 'a ransom of 51 million kronor')).toBe(0);
    expect(support('more than a million people', '1,400,000 people')).toBe(2);
    expect(support('nearly two hundred ships', '187 ships')).toBe(2);
    expect(support('about ten ships', '9 ships')).toBe(2);
    expect(support('40 million', 'a ransom of 39.5 million kronor')).toBe(2);
  });

  it.each([
    // The true figure is over what "more than" says and under what "nearly" says, in words and in digits alike.
    ['more than 200 pounds', '224 pounds', 2],
    ['more than two hundred pounds', '224 pounds', 2],
    ['no less than £200', '£224', 2],
    ['nearly 800,000 posters', '780,000 pictures', 2],
    ['nearly eight hundred thousand posters', '780,000 pictures', 2],
    ['no more than 800,000 posters', '780,000 pictures', 2],
    ['about 40 men', '39 men', 2],
    ['about 40 million', '41.5 million', 2],
    ['about a hundred ships', '88 ships', 2],
    ['more than 2,000 coins', '2240 coins', 2],
    // The wrong side, or too far off.
    ['more than 200 pounds', '187 pounds', 0],
    ['more than two hundred pounds', '187 pounds', 0],
    ['no less than £200', '£187', 0],
    ['nearly 800,000 posters', '810,000 pictures', 0],
    ['nearly eight hundred thousand posters', '810,000 pictures', 0],
    ['no more than 200 pounds', '224 pounds', 0],
    ['nearly 800,000 posters', '720,000 pictures', 0],
    ['about 40 million', '47 million', 0],
    ['40 million', '47 million', 0],
    ['nearly 100,000 names', '60,000 names', 0],
    ['more than 200 pounds', '324 pounds', 0],
    // Not said to be rounded; and a year is no sum.
    ['800,000 posters', '780,000 pictures', 0],
    ['200 pounds', '224 pounds', 0],
    ['forty men', '39 men', 0],
    ['nearly 2,000 coins', 'It was stolen in 1911.', 0],
    ['nearly two thousand coins', 'In 1911 thieves took it.', 0],
    ['around 1850', 'In 1847 it opened.', 0],
  ])('%s, of "%s": support %i (KI-997)', (script, evidence, level) => {
    expect(support(script, evidence)).toBe(level);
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

  it('KI-996: a rank or office before a name is no part of it, and a surname that is a rank stays', () => {
    const record = new WordIndex('James Buchanan sent Winfield Scott. George Pickett landed. Martin Luther King spoke, and John Major listened.');
    for (const name of ['President James Buchanan', 'Colonel Winfield Scott', 'Professor Winfield Scott', 'Miss Buchanan', 'Detective Inspector George Pickett', 'Martin Luther King', 'John Major']) {
      expect(nameGrounded(name, record), name).toBe(true);
    }
    // An invented surname is invented under any rank, and another King or Major is not the one on record.
    for (const name of ['Colonel Dawson', 'President James Dawson', 'Officer Winfield Dawson', 'Stephen King', 'Robert Major', 'Major Dawson', 'Queen']) {
      expect(nameGrounded(name, record), name).toBe(false);
    }
    expect(nameTokens('General van der Berg')).toEqual(['berg']);
    expect(nameTokens('King Street')).toEqual(['king', 'street']);
    expect(nameTokens('Prince of Wales')).toEqual(['prince', 'wales']);
    expect(nameTokens('Detective')).toEqual(['detective']);
    // Written short as well.
    for (const name of [
      'Col. Winfield Scott', 'Prof. James Buchanan', 'Lt. Col. George Pickett', 'Det. Insp. Pickett',
      'Chief Inspector Pickett', 'Count James Buchanan', 'Madame Buchanan', 'Mr. James Buchanan',
    ]) {
      expect(nameGrounded(name, record), name).toBe(true);
    }
    expect(nameGrounded('Sgt. George Dawson', record)).toBe(false);
  });

  it('KI-996: the ranks a telling may call somebody by alone are kept apart from the name', () => {
    const cases: [string, string[]][] = [
      ['Judge Cornelis Proefman', ['judge']],
      ['Detective Inspector George Pickett', ['detective', 'inspector']],
      ['General van der Berg', ['general']],
      ['Miss Edith Dunn', []],
      ['Martin Luther King', []],
      ['King Street', []],
      ['Detective', []],
      ['Mr. James Tilley', []],
      ['Count Orlov', []],
      ['Chief Constable James Tilley', ['constable']],
    ];
    for (const [name, titles] of cases) expect(titleWords(name), name).toEqual(titles);
  });

  it('KI-996: a name of two-letter words is found where it is written as a name, and nowhere else', () => {
    const grounded = (name: string, text: string) => nameGrounded(name, new WordIndex(text));
    expect(nameTokens('Li Bo')).toEqual(['li', 'bo']);
    expect(nameTokens('General Wu')).toEqual(['wu']);
    expect(grounded('Li Bo', 'The mayor, Li Bo, carried the letter.')).toBe(true);
    expect(grounded('LI BO', 'Witness: LI BO.')).toBe(true);
    expect(grounded('General Wu', 'Wu waited at the general store.')).toBe(true);
    for (const text of ['A li is a measure, and bo is a tree.', 'Li met Chen. Bo stayed.', 'Alibo carried it.', 'Bo Li carried it.']) expect(grounded('Li Bo', text), text).toBe(false);
    expect(grounded('General Wu', 'He ran a general store.')).toBe(false);
    // An everyday word at the start of a sentence is no name.
    expect(grounded('Dr. No', 'No one came. No, they said.')).toBe(false);
    expect(grounded('Dr. No', 'They sent for Dr. No at once.')).toBe(true);
    expect(mentionsName('Then Li Bo walks in.', 'Li Bo')).toBe(true);
    expect(mentionsName('So he is in it.', 'Li Bo')).toBe(false);
    // Longer names, and names that are initials, as before.
    expect(nameTokens('J. P. Morgan')).toEqual(['morgan']);
    expect(nameTokens('J. P.')).toEqual([]);
    expect(nameTokens('Li Bo Chang')).toEqual(['chang']);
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

describe('capitals that name nobody (KI-996)', () => {
  const known = new WordIndex('The clerk Harker kept the keys of the bank in a box.');

  it.each(['In Autumn 1859 they dig.', 'They dig in the Summer of 1859.', 'It is Late July.', 'By Mid-August it is over.', 'At Dawn they dig.', 'They dig until Winter 1860.', 'That Winter nobody digs.', 'It is Early Morning.'])('%j says when, and names nobody', (text) => {
    expect(unknownProperNouns(text, known)).toEqual([]);
  });

  it.each([
    ['Then Dawn opens the door.', ['Dawn']],
    ['They meet Dawn at the quay.', ['Dawn']],
    ['He smiles at Dawn.', ['Dawn']],
    ['In the morning Autumn waits.', ['Autumn']],
    ['Orders come from General Early.', ['General', 'Early']],
    ['In Winter Dawson waits.', ['Dawson']],
    ['They sail to Friday Harbor.', ['Harbor']],
  ])('%j still names somebody or somewhere', (text, names) => {
    expect(unknownProperNouns(text, known)).toEqual(names);
  });

  it('a full stop after a short form or an initial hides no name behind it', () => {
    const record = new WordIndex("The guard Tilley saw Harker and Kate Dunn at St. Mary's church.");
    for (const [text, names] of [
      ['Tilley lets Mr. Dawson into his van.', ['Dawson']],
      ['They leave the train at St. Fakerton.', ['Fakerton']],
      ['At St. Fakerton they leave the train.', ['Fakerton']],
      ['Tilley pays Dr. Dawson.', ['Dawson']],
      ['Tilley meets J. Fakerson and J. P. Dawson.', ['Fakerson', 'Dawson']],
      ["They leave the train at St. Mary's.", []],
      ['Tilley lets Mr. Harker into his van.', []],
      ['Mr. and Mrs. Harker leave.', []],
      ['Tilley says No. Silence.', []],
      ['It is time for plan B. Run.', []],
    ] as const) {
      expect(unknownProperNouns(text, record), text).toEqual(names);
    }
  });

  it('the rank of somebody the evidence knows is no invented name; before a stranger, or in a place, it is one', () => {
    const record = new WordIndex(
      'James Tilley, the guard, waved from the street. Kate Dunn, a baker, waited at the hospital.',
    );
    for (const text of [
      'Then Sergeant Tilley lets the men into his van.',
      'He hears that Miss Dunn has not been paid.',
      'He hears that Mrs. Dunn has not been paid.',
      'He hears that Miss Kate Dunn has not been paid.',
      'Then Detective Inspector James Tilley knocks.',
      'Then Sgt. Tilley knocks.',
      'Then Chief Inspector Tilley knocks.',
      'He pays Madame Dunn.',
    ]) {
      expect(unknownProperNouns(text, record), text).toEqual([]);
    }
    for (const [text, names] of [
      ['Then Sergeant Fakerson lets the men in.', ['Sergeant', 'Fakerson']],
      ['He hears that Miss Fakerson has not been paid.', ['Fakerson']],
      ['He hears that Miss Kate Fakerson has not been paid.', ['Fakerson']],
      ['Then Sergeant opens the door.', ['Sergeant']],
      // The record has a baker, and nobody called Baker.
      ['Then Sergeant Baker lets the men in.', ['Sergeant']],
      ['They meet in King Street.', ['King']],
      ["They meet at King's Hospital.", ['King']],
      ['They meet at the General Hospital.', ['General']],
    ] as const) {
      expect(unknownProperNouns(text, record), text).toEqual(names);
    }
  });

  it('an ordinary word that opens a sentence before a verb names nobody; an unknown one still does', () => {
    for (const text of [
      'Nothing looks wrong.', 'Something looks wrong.', 'Everything looks fine.', 'Time runs out.',
      'Half leaves by train.', 'Panic runs through the village.', 'Suspicion turns to him.', 'Luck runs out.',
      'There stands the safe.', 'Inside sits the gold.',
    ]) {
      expect(unknownProperNouns(text, known), text).toEqual([]);
    }
    expect(unknownProperNouns('Fakerson runs out.', known)).toEqual(['Fakerson']);
    // Inside a sentence nothing but a name has the capital.
    expect(unknownProperNouns('They ask Luck for the keys.', known)).toEqual(['Luck']);
  });

  it('a title in Title Case names somebody only where the story, or the title itself, makes it a name', () => {
    const names = (title: string, ...others: string[]) => unknownNamesInTitle(title, others, known).names;
    const doubtful = (title: string, ...others: string[]) => unknownNamesInTitle(title, others, known).doubtful;
    for (const title of ['A Very Small War', 'The Longest Sunday in the Navy', 'Hymns and Whisky: The Friendly Front', 'Two Blinking Boxes', 'Thirty Seconds to Spare', "They Didn't Blow the Skylight", 'Two Out of Six', 'The Skylight', 'Harker Takes the Keys']) {
      expect(unknownNamesInTitle(title, ['The clerk waits at the bank.'], known), title).toEqual({ names: [], doubtful: [] });
    }
    expect(names('Willem Fakerson Arrives', 'The door opens, and Fakerson steps in.')).toEqual(['Fakerson']);
    expect(names('The Fakerson Affair', 'The clerk meets Fakerson.')).toEqual(['Fakerson']);
    // First in its sentence, where a capital says nothing: whatever follows, it may be a person or a silence.
    for (const other of [
      'The door is open. Fakerson opens the safe.', 'Fakerson opened the van for the men.', 'Fakerson did it.',
      'Fakerson quietly opens the van.', 'Fakerson, the guard, opens the van.', 'Fakerson and Harker share the gold.',
      "Fakerson's van is empty.",
    ]) {
      const read = unknownNamesInTitle('The Fakerson Affair', [other], known);
      expect(read, other).toEqual({ names: [], doubtful: ['Fakerson'] });
    }
    for (const [title, other, word] of [
      ['A Perfect Silence', 'Silence falls over the inn.', 'Silence'],
      ['Ten Minutes of Panic', 'Panic spreads from table to table.', 'Panic'],
      ['A Shadow of Suspicion', 'Suspicion falls on the clerk.', 'Suspicion'],
      ['Two Blinking Boxes', 'Boxes blink on the desk.', 'Boxes'],
      // The title gives it a verb that a thing takes as well.
      ['Envy Takes Over', 'Envy falls on the clerk.', 'Envy'],
      ['Fakerson Takes Over', 'Fakerson opened the door.', 'Fakerson'],
      ['Fakerson takes over the inn', 'Fakerson opened the door.', 'Fakerson'],
    ] as const) {
      expect(unknownNamesInTitle(title, [other], known), title).toEqual({ names: [], doubtful: [word] });
    }
    for (const [title, other] of [
      ['Two Blinking Boxes', 'The box opens.'], ['Two Blinking Boxes', 'Boxes blink. The boxes are empty.'],
      ['Suspicion Takes Over', 'Suspicion falls on the clerk.'], ['Luck Runs Out', 'Luck is over.'],
      ['Panic Runs Through the Village', 'Panic spreads from table to table.'], ['Time Runs Out', 'Time is short.'],
      ['Money Talks', 'Money is short.'], ['Crime Pays', 'The clerk waits.'],
    ] as const) {
      expect(unknownNamesInTitle(title, [other], known), title).toEqual({ names: [], doubtful: [] });
    }
    expect(doubtful('Hymns and Whisky', 'Whisky flows. They share the whisky.')).toEqual([]);
    expect(names('Fakerson Robs the Bank', 'The clerk waits.')).toEqual(['Fakerson']);
    expect(names('A Clerk Called Burgess', 'The clerk waits.')).toEqual(['Burgess']);
    // An ordinary word before a verb, which the story knows as one.
    expect(names('The Guard Takes a Bribe', 'The guard looks away.')).toEqual([]);
  });

  it('a title in sentence case is read as any text is', () => {
    for (const title of ['The keys of Dawson', 'The Dawson bet', 'A day at Vauxhall with Dawson', 'How Dawson ran', 'Harker and the box']) {
      expect(unknownNamesInTitle(title, [], known), title).toEqual({ names: unknownProperNouns(title, known), doubtful: [] });
    }
    expect(unknownNamesInTitle('The Dawson bet', [], known).names).toEqual(['Dawson']);
  });

  it('a title with one capital after its first word may be in either: its word is doubtful, not passed over', () => {
    const read = (title: string, ...others: string[]) => unknownNamesInTitle(title, others, known);
    for (const [title, word] of [['Murder in Lisbon', 'Lisbon'], ['Meeting Fakerson', 'Fakerson'], ['Missing Pieces', 'Pieces']] as const) {
      expect(read(title, 'The clerk waits.'), title).toEqual({ names: [], doubtful: [word] });
    }
    // The story makes it a name, or an ordinary word.
    expect(read('Meeting Fakerson', 'The clerk meets Fakerson.')).toEqual({ names: ['Fakerson'], doubtful: [] });
    expect(read('Missing Pieces', 'The clerk counts the pieces.')).toEqual({ names: [], doubtful: [] });
    // After an article, a number or a pronoun it is no name.
    for (const title of ['The Verdict', 'No Witnesses', 'Two Thieves', 'He Knew']) expect(read(title), title).toEqual({ names: [], doubtful: [] });
  });
});

describe('years written short, decades and centuries (KI-996)', () => {
  it('reads the second year of a range in full, and leaves other pairs of numbers alone', () => {
    expect(fullYearRanges('1860-72, 1859–60 and 1859/60')).toBe('1860-1872, 1859–1860 and 1859/1860');
    for (const text of ['2010-12-05', '1860-1872', '1899-05', '1860-72%', 'lot 12-14', '1,860-72']) expect(fullYearRanges(text), text).toBe(text);
  });

  it('takes decades and centuries out of the numbers of a text', () => {
    expect(yearPeriods('In the 1850s, a 19th-century town of 400.')).toEqual({
      periods: [{ figure: '1850', from: 1850, to: 1859 }, { figure: '19', from: 1800, to: 1899 }],
      rest: 'In the  , a  -century town of 400.',
    });
    expect(yearPeriods('the 1800s').periods).toEqual([{ figure: '1800', from: 1800, to: 1899 }]);
    expect(yearPeriods('the 19th of May 1855, 1855 and 50s').periods).toEqual([]);
  });

  it('a period is stated by a year in it, a decade of it or its own name, and by nothing else', () => {
    const states = (evidence: string, text: string) => statesPeriod(evidence, yearPeriods(text).periods[0]!);
    for (const [evidence, text] of [['On 15 May 1855', 'the 1850s'], ['1849-55', 'the 1850s'], ['1855', '19th-century'], ['in the 1850s', '19th-century'], ['a nineteenth-century clerk', 'the 19th century']] as const) {
      expect(states(evidence, text), `${evidence} / ${text}`).toBe(true);
    }
    for (const [evidence, text] of [['1861', 'the 1850s'], ['1,855 sheep', 'the 1850s'], ['a 19th-century clerk', 'the 1850s'], ['1905', '19th-century'], ['19 men', '19th-century']] as const) {
      expect(states(evidence, text), `${evidence} / ${text}`).toBe(false);
    }
  });
});

describe('references a model writes its own way (KI-996)', () => {
  const claims = ['C001', 'C012', 'C014', 'C120'].map((ref) => ({ ref }));
  const parts = [{ ref: 'S03', title: 'The tavern colleges' }, { ref: 'S04', title: 'The empty case' }, { ref: 'S05', title: 'The empty case' }];

  it.each([['C012', 'C012'], [' C012 ', 'C012'], ['C12', 'C012'], ['c012', 'C012'], ['c0012', 'C012'], ['C012 (PROBABLE)', 'C012']])('reads %j as %s', (given, ref) => {
    expect(matchRef(given, claims)).toBe(ref);
  });

  it.each(['C099', 'C013', 'S012', '12', '', 'C012, C014', 'C12-C14', 'the claim about the keys', 'C012/013', 'C012 and 13', 'C012-13', 'C012, 13 and 14', 'C012 – 013', 'C012, and 13 (PROBABLE)'])('guesses nothing for %j', (given) => {
    expect(matchRef(given, claims)).toBeNull();
  });

  it('reads a title that only one of them has', () => {
    expect(matchRef('the Tavern Colleges', parts)).toBe('S03');
    expect(matchRef('S4', parts)).toBe('S04');
    expect(matchRef('S03 — The tavern colleges', parts)).toBe('S03');
    // A title may begin with a number.
    for (const title of ['14 months for one night', '1855: the night train', '5,000 euros of scrap']) expect(matchRef(`S03 — ${title}`, parts), title).toBe('S03');
    expect(matchRef('The empty case', parts)).toBeNull();
    // Two that differ only in what is ignored: nothing is guessed.
    expect(matchRef('C1', [{ ref: 'C01' }, { ref: 'C001' }])).toBeNull();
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
