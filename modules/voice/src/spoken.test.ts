import { describe, expect, it } from 'vitest';
import { applyForms, canonicalToSpoken, findSpokenForms, numberToWords, ordinalWords, toSpoken, unspokenLeft, yearToWords } from './spoken.ts';

/** Numbers, dates and amounts get a spoken form before generation; the script keeps what it wrote. */

describe('numbers in words', () => {
  it('reads integers, years and ordinals as a narrator says them', () => {
    expect(numberToWords(3000)).toBe('three thousand');
    expect(numberToWords(5500)).toBe('five thousand five hundred');
    expect(numberToWords(120)).toBe('one hundred and twenty');
    expect(numberToWords(120, 'US')).toBe('one hundred twenty');
    expect(numberToWords(1005)).toBe('one thousand and five');
    expect(numberToWords(2_400_000)).toBe('two million four hundred thousand');
    expect(yearToWords(1637)).toBe('sixteen thirty-seven');
    expect(yearToWords(1600)).toBe('sixteen hundred');
    expect(yearToWords(1605)).toBe('sixteen oh five');
    expect(yearToWords(2005)).toBe('two thousand and five');
    expect(yearToWords(2026)).toBe('twenty twenty-six');
    expect(ordinalWords(21)).toBe('twenty-first');
    expect(ordinalWords(12)).toBe('twelfth');
    expect(ordinalWords(40)).toBe('fortieth');
  });
});

describe('spoken forms', () => {
  it('converts the brief examples and records each one against the canonical text', () => {
    const canonical = 'In 1637 a single bulb sold for 3,000 guilders, and another for ƒ5,500.';
    const s = toSpoken(canonical);
    expect(s.text).toBe('In sixteen thirty-seven a single bulb sold for three thousand guilders, and another for five thousand five hundred guilders.');
    expect(s.forms.map((f) => [f.kind, f.display, f.spoken, f.confidence])).toEqual([
      ['YEAR', '1637', 'sixteen thirty-seven', 'HIGH'],
      ['NUMBER', '3,000', 'three thousand', 'HIGH'],
      ['CURRENCY', 'ƒ5,500', 'five thousand five hundred guilders', 'HIGH'],
    ]);
    // The forms rebuild the spoken text exactly, and offsets map across.
    expect(applyForms(canonical, s.forms)).toBe(s.text);
    expect(s.text.slice(canonicalToSpoken(s.forms, canonical.indexOf('a single')))).toMatch(/^a single bulb/);
    expect(unspokenLeft(s.text)).toEqual([]);
  });

  it('handles dates, decades, ranges, percentages, decimals, circa and currency with scales', () => {
    const say = (t: string) => toSpoken(t).text;
    expect(say('On 3 February 1637 the market broke.')).toBe('On the third of February sixteen thirty-seven the market broke.');
    expect(say('By February 5th it was over.')).toBe('By February fifth it was over.');
    expect(say('In the 1630s, and in the 1600s.')).toBe('In the sixteen thirties, and in the sixteen hundreds.');
    expect(say('Between 1636–1637, and 1636-37.')).toBe('Between sixteen thirty-six to sixteen thirty-seven, and sixteen thirty-six to sixteen thirty-seven.');
    expect(say('Prices rose 40% in 2.5 weeks.')).toBe('Prices rose forty percent in two point five weeks.');
    expect(say('Built c. 1610.')).toBe('Built around sixteen ten.');
    expect(say('A $5 million loss, a £2.50 fee.')).toBe('A five million dollar loss, a two pound fifty fee.');
    expect(say('The 14th buyer.')).toBe('The fourteenth buyer.');
  });

  it('speaks fractions and two-year seasons as words, never with a slash (a model may read text between slashes as phonemes)', () => {
    const say = (t: string) => toSpoken(t).text;
    expect(say('About 1/3 of the buyers, then 2/3, then 3/4 of them.')).toBe('About one third of the buyers, then two thirds, then three quarters of them.');
    expect(say('It took 2 1/2 weeks and 1 1/4 more; 5/8 and 7/10 were left.')).toBe('It took two and a half weeks and one and a quarter more; five eighths and seven tenths were left.');
    const season = toSpoken('In the winter of 1636/37 the price peaked.');
    expect(season.text).toBe('In the winter of sixteen thirty-six to sixteen thirty-seven the price peaked.');
    expect(season.forms.map((f) => [f.kind, f.display, f.confidence])).toEqual([['RANGE', '1636/37', 'MEDIUM']]);
    expect(unspokenLeft(say('About 1/3 of them, in 1636/1637.'))).toEqual([]);
    expect(say('In 1637 1/3 of them sold.')).toBe('In sixteen thirty-seven one third of them sold.');
    // Not a fraction, and said one way only.
    expect(say('Open 24/7, they said.')).toBe('Open twenty-four seven, they said.');
    expect(say('About 1/100 of them, then 3/100, then 1 1/100.')).toBe('About one hundredth of them, then three hundredths, then one and a hundredth.');
    // A share or a mixed number is a fraction; a bare one may be a date or a name, so it is marked for review.
    const confidence = (t: string) => toSpoken(t).forms.map((f) => [f.display, f.spoken, f.confidence]);
    expect(confidence('About 1/3 of the buyers, for 2 1/2 weeks.')).toEqual([
      ['1/3', 'one third', 'HIGH'],
      ['2 1/2', 'two and a half', 'HIGH'],
    ]);
    expect(confidence('On 5/12 nothing was the same.')).toEqual([['5/12', 'five twelfths', 'MEDIUM']]);
    expect(confidence('After 9/11 nothing was the same.')).toEqual([['9/11', 'nine eleven', 'HIGH']]);
    expect(confidence('And 9/11 of them.')).toEqual([['9/11', 'nine elevenths', 'HIGH']]);
  });

  it('marks a guess for review: a four-digit number with nothing saying it is a year', () => {
    const forms = findSpokenForms('He kept 1637 bulbs in the cellar, and sold them in 1638.');
    expect(forms.map((f) => [f.display, f.kind, f.spoken, f.confidence])).toEqual([
      ['1637', 'NUMBER', 'one thousand six hundred and thirty-seven', 'MEDIUM'],
      ['1638', 'YEAR', 'sixteen thirty-eight', 'HIGH'],
    ]);
  });

  it('leaves nothing a narrator cannot read, and says so when something is left', () => {
    expect(unspokenLeft('five:seven')).toEqual([':']);
    expect(unspokenLeft('He said: go. Ten degrees.')).toEqual([]);
    expect(unspokenLeft('20° and 5¢')).toEqual(['20°', '5¢']);
    // Too long to be an amount: read as figures, never an error that stops the voice.
    expect(toSpoken('Case 1234567890123456.').text).toMatch(/^Case one two three four five six/);
  });

  it('speaks approved aliases in place of their terms, as recorded forms', () => {
    const s = toSpoken('The VOC sent ships from Texel.', { aliases: [{ term: 'VOC', alias: 'V O C' }, { term: 'Texel', alias: 'Tessel' }] });
    expect(s.text).toBe('The V O C sent ships from Tessel.');
    expect(s.forms.map((f) => f.kind)).toEqual(['ALIAS', 'ALIAS']);
    expect(unspokenLeft('Call 555 & ask')).toEqual(['555', '&']);
  });
});

/**
 * One table for what a story writes and what is said (KI-973). `~` before a reading: a guess, named for a listen
 * (MEDIUM). Only the words in question are given: the rest of the line must come through as it is written.
 */
const PHRASES: Record<string, [written: string, said: string][]> = {
  'money with a scale': [
    ['They took $1.5 million in cash.', 'They took one point five million dollars in cash.'],
    ['It cost $2 trillion.', 'It cost two trillion dollars.'],
    ['It was worth US$40 million.', 'It was worth forty million US dollars.'],
    ['He asked for $10m by noon.', 'He asked for ten million dollars by noon.'],
    ['A £2.3bn fraud.', 'A two point three billion pound fraud.'],
    ['It sold for €0.5 million.', 'It sold for nought point five million euros.'],
    ['The $20-million painting was gone.', 'The twenty million dollar painting was gone.'],
    ['A $50,000 reward was offered.', 'A fifty thousand dollar reward was offered.'],
    ['He paid $50,000 for it.', 'He paid fifty thousand dollars for it.'],
    ['The $5 million vanished.', 'The five million dollars vanished.'],
    ['The $5 million he stole.', 'The five million dollars he stole.'],
    ['A $5 million, two-year deal.', 'A five million dollar, two-year deal.'],
    ['Worth $10-15 million.', 'Worth ten to fifteen million dollars.'],
    ['From $5 to $10 million.', 'From ~five to ten million dollars.'],
    ['About $500,000–$1 million.', 'About five hundred thousand to one million dollars.'],
    ['He wrote $1.5 million dollars.', 'He wrote one point five million dollars.'],
  ],
  'a sum and the noun after it': [
    ['The $11 million stolen that night was gone.', 'The eleven million dollars stolen that night was gone.'],
    ['None of the $200,000 Cooper took.', 'None of the two hundred thousand dollars Cooper took.'],
    ['The $500 million stolen from the museum.', 'The five hundred million dollars stolen from the museum.'],
    ['The $2.7 million hidden in a wall.', 'The two point seven million dollars hidden in a wall.'],
    ['The $2.7 million taken, then given away.', 'The two point seven million dollars taken, then given away.'],
    ['The $2.7 million thrown out of the plane.', 'The two point seven million dollars thrown out of the plane.'],
    ['The $5 million police found.', 'The five million dollars police found.'],
    ['The $200,000 thieves took.', 'The two hundred thousand dollars thieves took.'],
    ['The $200,000 D.B. Cooper had demanded.', 'The two hundred thousand dollars D.B. Cooper had demanded.'],
    ["The $5 million Burke's crew stole.", "The five million dollars Burke's crew stole."],
    ['The £2.6 million Biggs and his gang hid.', 'The two point six million pounds Biggs and his gang hid.'],
    ['The $5 million nobody claimed.', 'The five million dollars nobody claimed.'],
    ['It cost the museum $5 million last year.', 'It cost the museum five million dollars last year.'],
    ['He counted the $9,000 twice.', 'He counted the nine thousand dollars twice.'],
    ['A stolen $50 million painting.', 'A stolen fifty million dollar painting.'],
    ['His $5 million Rolex vanished.', 'His five million dollar Rolex vanished.'],
    ['The $500 million Gardner theft.', 'The five hundred million dollar Gardner theft.'],
    ['The $5 million family fortune.', 'The five million dollar family fortune.'],
    ['The $5 million losses were real.', 'The five million dollar losses were real.'],
    // A guess: the painting is worth it, or it was stolen; what Cooper was given, or a Cooper worth it.
    ['The $20 million stolen painting.', 'The ~twenty million dollar stolen painting.'],
    ['The $200,000 Cooper was given.', 'The ~two hundred thousand dollars Cooper was given.'],
  ],
  // The narration is told in the present tense (KI-973).
  'a sum and the verb after it': [
    ['The $5 million vanishes.', 'The five million dollars vanishes.'],
    ['The $17 million fits in a van.', 'The seventeen million dollars fits in a van.'],
    ['The $5 million belongs to the Mafia.', 'The five million dollars belongs to the Mafia.'],
    ['The $39 million stays missing.', 'The thirty-nine million dollars stays missing.'],
    ['The $5 million takes a week to count.', 'The five million dollars takes a week to count.'],
    ['His $70,000 lasts a year.', 'His seventy thousand dollars lasts a year.'],
    ['The missing $5 million sits in a barn.', 'The missing five million dollars sits in a barn.'],
    ['The $5 million weighs a ton.', 'The five million dollars weighs a ton.'],
    ['The $5 million buys silence.', 'The five million dollars buys silence.'],
    ['The $5 million makes him sweat.', 'The five million dollars makes him sweat.'],
    ['The $5 million gets split nine ways.', 'The five million dollars gets split nine ways.'],
    ['The $5 million looks real.', 'The five million dollars looks real.'],
    ['The $5 million needs washing.', 'The five million dollars needs washing.'],
    ['The $5 million lands in a field.', 'The five million dollars lands in a field.'],
    ['The $5 million falls out of the van.', 'The five million dollars falls out of the van.'],
    ['The $5 million waits in a locker.', 'The five million dollars waits in a locker.'],
    ['The $5 million runs out.', 'The five million dollars runs out.'],
    ['The $5 million leaves town.', 'The five million dollars leaves town.'],
    ['The $5 million disappears.', 'The five million dollars disappears.'],
    ['The $5 million changes hands.', 'The five million dollars changes hands.'],
    ['The $5 million blew away.', 'The five million dollars blew away.'],
    ['The $5 million slid off the truck.', 'The five million dollars slid off the truck.'],
    ['The $5 million ran out.', 'The five million dollars ran out.'],
    ['The $5 million burst out of the bag.', 'The five million dollars burst out of the bag.'],
    ["The $5 million isn't there.", "The five million dollars isn't there."],
    ["The $5 million he'd hidden.", "The five million dollars he'd hidden."],
    ['The $1.5 to 2 million sits there.', 'The one point five to two million dollars sits there.'],
    // Of someone or something named between the two.
    ['The $200,000 Cooper takes.', 'The two hundred thousand dollars Cooper takes.'],
    ['The $200,000 Cooper wants in cash.', 'The two hundred thousand dollars Cooper wants in cash.'],
    ['The $200,000 Cooper vanished with.', 'The two hundred thousand dollars Cooper vanished with.'],
    ["The $5 million Burke's crew steals.", "The five million dollars Burke's crew steals."],
    ['The $17 million Ghantt loads into a van.', 'The seventeen million dollars Ghantt loads into a van.'],
    ['The $5 million thieves take.', 'The five million dollars thieves take.'],
    ['The $5 million Rolex vanishes.', 'The five million dollar Rolex vanishes.'],
    ['The $5 million Rolex vanished with the thief.', 'The five million dollar Rolex vanished with the thief.'],
    ['The $5 million Rolex needs a home.', 'The five million dollar Rolex needs a home.'],
    ['The $5 million Rolex gets stolen.', 'The five million dollar Rolex gets stolen.'],
    // A noun after all: a verb follows it, or it is a thing a sum is said of.
    ['The $5 million changes were approved.', 'The five million dollar changes were approved.'],
    ['The $5 million returns were fake.', 'The five million dollar returns were fake.'],
    ['The $5 million diamonds in the safe.', 'The five million dollar diamonds in the safe.'],
    ['The $5 million paintings.', 'The five million dollar paintings.'],
    ['The $5 million sports car.', 'The five million dollar sports car.'],
    ["The $5 million gang's haul.", "The five million dollar gang's haul."],
    // A verb or a plural, and nothing says which: a guess.
    ['The $5 million funds the rebels.', 'The ~five million dollars funds the rebels.'],
    ['The $5 million returns in a suitcase.', 'The ~five million dollars returns in a suitcase.'],
    ['The $5 million hides.', 'The ~five million dollars hides.'],
    ['The $5 million hit the floor.', 'The ~five million dollars hit the floor.'],
    ['The $5 million split nine ways.', 'The ~five million dollars split nine ways.'],
    ['The $500 million Gardner works.', 'The ~five hundred million dollar Gardner works.'],
    ['The $200,000 Cooper gives his wife.', 'The ~two hundred thousand dollars Cooper gives his wife.'],
    ['The $17 million Ghantt blows on cars.', 'The ~seventeen million dollars Ghantt blows on cars.'],
    ['The $200,000 Cooper takes that night.', 'The ~two hundred thousand dollars Cooper takes that night.'],
  ],
  'two sums with one scale': [
    ['The haul was worth $1.5 to 2 million.', 'The haul was worth one point five to two million dollars.'],
    ['They took $3 to 4 million in gold.', 'They took three to four million dollars in gold.'],
    ['Between $3 and 4 million was lost.', 'Between three and four million dollars was lost.'],
    ['A $1.5 to 2 million loss.', 'A one point five to two million dollar loss.'],
    ['It cost US$3 or 4 million.', 'It cost three or four million US dollars.'],
    ['Between $3 and $4 million was lost.', 'Between three and four million dollars was lost.'],
    ['It was worth $1.5 to $2 million.', 'It was worth one point five to two million dollars.'],
    ['The reward rose from $5 to $10 million.', 'The reward rose from ~five to ten million dollars.'],
    // A price then and a price now keep a currency each.
    [
      'The painting went from $45 to $450 million.',
      'The painting went from ~forty-five dollars to four hundred and fifty million dollars.',
    ],
    ['From $45 to $450 million.', 'From ~forty-five dollars to four hundred and fifty million dollars.'],
    ['It jumps from $45 to $90 million.', 'It jumps from ~forty-five to ninety million dollars.'],
    [
      'It jumps from $45 to $450 million.',
      'It jumps from ~forty-five dollars to four hundred and fifty million dollars.',
    ],
    [
      'It climbs from just $45 to $450 million.',
      'It climbs from just ~forty-five dollars to four hundred and fifty million dollars.',
    ],
    [
      'It took 59 years to go from $45 to $450 million.',
      'It took fifty-nine years to go from ~forty-five dollars to four hundred and fifty million dollars.',
    ],
    [
      'His fortune grows from $20 to $300 million.',
      'His fortune grows from ~twenty dollars to three hundred million dollars.',
    ],
    ['A leap from $20 to $300 million.', 'A leap from ~twenty dollars to three hundred million dollars.'],
    ['It climbs from $45 to 450 million.', 'It climbs from ~forty-five to four hundred and fifty million dollars.'],
    // A range has one scale, however far apart its ends.
    ['Estimates range from $1 to $10 million.', 'Estimates range from ~one to ten million dollars.'],
    ['The reward, $5 to $50 million.', 'The reward, ~five to fifty million dollars.'],
    ['It went from $20 to $10 million.', 'It went from twenty dollars to ten million dollars.'],
    ['It rose from $1.50 to $2 million.', 'It rose from one dollar and fifty cents to two million dollars.'],
    // The second figure counts something else.
    ['He sold it for $3 to 4 million people.', 'He sold it for three dollars to four million people.'],
    ['He lost $3 and 4 million was left.', 'He lost three dollars and four million was left.'],
  ],
  'money without one': [
    ['It cost £2.50.', 'It cost two pounds and fifty pence.'],
    ['It cost $1 or $1.01.', 'It cost one dollar or one dollar and one cent.'],
    ['It cost $0.99.', 'It cost ninety-nine cents.'],
    ['He sold it for ƒ3,000.', 'He sold it for three thousand guilders.'],
    ['He carried $200,000 in $20 bills.', 'He carried two hundred thousand dollars in twenty dollar bills.'],
    ['They wanted $20s, never $100s.', 'They wanted twenties, never hundreds.'],
    ['A 50¢ coin and ¥1,000.', 'A fifty cent coin and one thousand yen.'],
  ],
  'clock times': [
    ['At 5:07 a.m. he left.', 'At five oh seven a.m. he left.'],
    ['At 5:07am he left.', 'At five oh seven a.m. he left.'],
    ['At 5:00 he left.', "At five o'clock he left."],
    ['At 5:00 p.m. he left.', 'At five p.m. he left.'],
    ['He left at 5pm.', 'He left at five p.m.'],
    ['Between 5:02-5:15 the room was empty.', 'Between five oh two to five fifteen the room was empty.'],
    ['From 9:00–10:00 a.m. it was shut.', 'From nine to ten a.m. it was shut.'],
    ['The guard slept 5-7 a.m.', 'The guard slept five to seven a.m.'],
    ['By 17:45 it was dark.', 'By seventeen forty-five it was dark.'],
    ['At 18:00 it was dark.', 'At eighteen hundred it was dark.'],
    ['At 1400 hours it was quiet.', 'At fourteen hundred hours it was quiet.'],
    ['At 9.30 p.m. he fell 5.07 metres.', 'At nine thirty p.m. he fell five point nought seven metres.'],
    ['The odds were 10:1.', 'The odds were ~ten to one.'],
  ],
  'the emergency number': [
    ['He called 911 at once.', 'He called nine one one at once.'],
    ['The 911 call lasted a minute.', 'The nine one one call lasted a minute.'],
    ['Then 911 calls came in.', 'Then nine one one calls came in.'],
    ['He found 911 people inside.', 'He found nine hundred and eleven people inside.'],
    ['He drove 911 miles.', 'He drove nine hundred and eleven miles.'],
    ['He drove a Porsche 911.', 'He drove a Porsche nine eleven.'],
    ['She dialled 999.', 'She dialled nine nine nine.'],
    ['He counted 999 coins.', 'He counted nine hundred and ninety-nine coins.'],
    ['It was a fortune of 911 million.', 'It was a fortune of nine hundred and eleven million.'],
    ['In 911 the Vikings came.', 'In nine hundred and eleven the Vikings came.'],
    ['After 911 was called, he ran.', 'After nine one one was called, he ran.'],
  ],
  degrees: [
    ['It was 20°C inside.', 'It was twenty degrees Celsius inside.'],
    ['It was 98.6 °F.', 'It was ninety-eight point six degrees Fahrenheit.'],
    ['It fell from 1°C to -5°C.', 'It fell from one degree Celsius to minus five degrees Celsius.'],
    ['Keep it at 20–25°C.', 'Keep it at twenty to twenty-five degrees Celsius.'],
    ['He cut it at a 45° angle.', 'He cut it at a forty-five degree angle.'],
  ],
  'numbers that are names': [
    ['Flight 305 took off.', 'Flight three oh five took off.'],
    ['He waited in Room 217.', 'He waited in Room two one seven.'],
    ['He waited in Room 1408.', 'He waited in Room fourteen oh eight.'],
    ['A Boeing 727; the 727 had rear stairs.', 'A Boeing seven two seven; the seven two seven had rear stairs.'],
    ['Flight 800 was full.', 'Flight eight hundred was full.'],
    ['He had 305 coins.', 'He had three hundred and five coins.'],
    ['In one room 200 people waited.', 'In one room two hundred people waited.'],
    ['In one cell 150 hungry men waited.', 'In one cell one hundred and fifty hungry men waited.'],
    ['On the bus 120 scared children sat.', 'On the bus one hundred and twenty scared children sat.'],
    ['On the bus 150 of them slept.', 'On the bus one hundred and fifty of them slept.'],
    ['In the room 217 more waited.', 'In the room two hundred and seventeen more waited.'],
    ['In room 217 two men waited.', 'In room two one seven two men waited.'],
    ['Room 217-219 was locked.', 'Room two one seven to two one nine was locked.'],
    ['In one room 200-300 people slept.', 'In one room ~two hundred to three hundred people slept.'],
    ['A Boeing 747-400 landed.', 'A Boeing seven four seven-four hundred landed.'],
    ['He was agent 007.', 'He was agent double oh seven.'],
  ],
  years: [
    ['The 1971 hijacking was never solved.', 'The nineteen seventy-one hijacking was never solved.'],
    ['A 1987 report named him.', 'A nineteen eighty-seven report named him.'],
    ['His 1962 escape made him famous.', 'His nineteen sixty-two escape made him famous.'],
    ["The FBI's 1979 file was thin.", "The FBI's nineteen seventy-nine file was thin."],
    ['The 1971 was the one.', 'The nineteen seventy-one was the one.'],
    ['It was 1962 and nobody noticed.', 'It was nineteen sixty-two and nobody noticed.'],
    ['Then 1971 is remembered.', 'Then nineteen seventy-one is remembered.'],
    ['Police reopened it: 1971 brought new leads.', 'Police reopened it: nineteen seventy-one brought new leads.'],
    ['The 1950 Boston robbery.', 'The nineteen fifty Boston robbery.'],
    ['In August 1911 people came to see the wall.', 'In August nineteen eleven people came to see the wall.'],
    ['By the summer of 1971 riots had begun.', 'By the summer of nineteen seventy-one riots had begun.'],
    ['He told it in 1971 dollars.', 'He told it in nineteen seventy-one dollars.'],
    ['In 1637 bulbs sold for more.', 'In sixteen thirty-seven bulbs sold for more.'],
    ['The mid-1971 raid.', 'The mid-nineteen seventy-one raid.'],
    ['From 1636 to 1637 it rose.', 'From sixteen thirty-six to sixteen thirty-seven it rose.'],
    ['Then the 1971 riots began.', 'Then the ~nineteen seventy-one riots began.'],
    ['Then came the 1971 bank robberies.', 'Then came the ~nineteen seventy-one bank robberies.'],
    // Said alike as a year and as a count, so nothing is guessed.
    ['He lost it in the 2000 elections.', 'He lost it in the two thousand elections.'],
    ['About 1971 he left.', 'About nineteen seventy-one he left.'],
    ['It was nearly 1971 when he left.', 'It was nearly nineteen seventy-one when he left.'],
    ['In Seattle, 1971 to 1980 was calm.', 'In Seattle, nineteen seventy-one to nineteen eighty was calm.'],
    ['Police kept 1971 hidden.', 'Police kept ~nineteen seventy-one hidden.'],
  ],
  'counts of the same size': [
    ['He kept 1637 bulbs.', 'He kept ~one thousand six hundred and thirty-seven bulbs.'],
    ['He kept 1637 tulip bulbs.', 'He kept ~one thousand six hundred and thirty-seven tulip bulbs.'],
    ['He saw 1200 people there.', 'He saw one thousand two hundred people there.'],
    ['About 1200 people came.', 'About one thousand two hundred people came.'],
    ['He paid 1500 dollars.', 'He paid one thousand five hundred dollars.'],
    ['He walked 1200 miles.', 'He walked one thousand two hundred miles.'],
    ['A 1200 mile trek.', 'A one thousand two hundred mile trek.'],
    ['He sold 1200 of them.', 'He sold one thousand two hundred of them.'],
    ['He saw 1200–1500 people.', 'He saw ~one thousand two hundred to one thousand five hundred people.'],
    ["The palace's 1200 rooms were searched.", "The palace's ~one thousand two hundred rooms were searched."],
    ['The 1344 stolen paintings.', 'The ~one thousand three hundred and forty-four stolen paintings.'],
    ['The 1250 gold bars.', 'The ~one thousand two hundred and fifty gold bars.'],
    ["The museum's 1344 empty frames.", "The museum's ~one thousand three hundred and forty-four empty frames."],
    ['He paid 1250 for the ring.', 'He paid ~one thousand two hundred and fifty for the ring.'],
    ['They took 1344 in all.', 'They took one thousand three hundred and forty-four in all.'],
    ['Over 1250 in one night.', 'Over one thousand two hundred and fifty in one night.'],
    ['1200 million shares.', 'one thousand two hundred million shares.'],
    ['The 1,971 letters.', 'The one thousand nine hundred and seventy-one letters.'],
    ['He counted 2500 coins.', 'He counted two thousand five hundred coins.'],
  ],
  'read right before, and still': [
    ['Between 1636–1637 it rose.', 'Between sixteen thirty-six to sixteen thirty-seven it rose.'],
    ['It took 10-12 men.', 'It took ~ten to twelve men.'],
    ['Prices rose 10–15% in 2.5 weeks.', 'Prices rose ten to fifteen percent in two point five weeks.'],
    ['Open 24/7 until 9/11.', 'Open twenty-four seven until nine eleven.'],
    ['It sold for 5 million guilders.', 'It sold for five million guilders.'],
    ['On 14 May 1998, the 21st man.', 'On the fourteenth of May nineteen ninety-eight, the twenty-first man.'],
  ],
};

describe('what is written and what is said (KI-973)', () => {
  const rows = Object.entries(PHRASES).flatMap(([group, lines]) =>
    lines.map(([written, said]) => ({ group, written, said })),
  );

  it('covers at least sixty lines', () => {
    expect(rows.length).toBeGreaterThanOrEqual(60);
  });

  it.each(rows)('$group: $written', ({ written, said }) => {
    const s = toSpoken(written);
    expect(s.text).toBe(said.replace('~', ''));
    expect(s.forms.some((f) => f.confidence === 'MEDIUM')).toBe(said.includes('~'));
    // The written words are untouched: the forms rebuild the spoken text from them, and nothing is left unread.
    expect(applyForms(written, s.forms)).toBe(s.text);
    expect(unspokenLeft(s.text)).toEqual([]);
  });

  it('reads the same phrases the American way', () => {
    const say = (t: string) => toSpoken(t, { style: 'US' }).text;
    expect(say('He called 911: 911 people came.')).toBe('He called nine one one: nine hundred eleven people came.');
    expect(say('On March 18, 1990.')).toBe('On March eighteenth, nineteen ninety.');
    expect(say('It took $0.5 million.')).toBe('It took zero point five million dollars.');
    expect(say('The 2003 heist.')).toBe('The two thousand three heist.');
  });
});
