import type { RenderCaptionWord } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildCaptionCues, captionLines, cleanCaptionWords, cueAt } from './captions.ts';

/** Words 300 ms apart, each 250 ms long, from a sentence. */
const words = (text: string, gapAfter: Record<number, number> = {}): RenderCaptionWord[] => {
  let t = 0;
  return text.split(' ').map((w, i) => {
    const word = { text: w, startMs: t, endMs: t + 250 };
    t += 300 + (gapAfter[i] ?? 0);
    return word;
  });
};

const texts = (cues: ReturnType<typeof buildCaptionCues>) => cues.map((c) => c.words.map((w) => w.text).join(' '));

describe('captions', () => {
  it('drops performance tags', () => {
    expect(cleanCaptionWords(words('[sighs] Well, [pause] here[laughs] we go')).map((w) => w.text)).toEqual(['Well,', 'here', 'we', 'go']);
  });

  it('cuts subtitles at sentence ends, long clauses, pauses and the length limit', () => {
    const cues = buildCaptionCues(
      words('In the winter of 1636, a single tulip bulb could cost more than a house. Merchants traded paper, not flowers, and the paper kept changing hands every single evening in the taverns', { 22: 900 }),
      'subtitle',
    );
    expect(texts(cues)).toEqual([
      'In the winter of 1636,',
      'a single tulip bulb could cost more than a house.',
      'Merchants traded paper, not flowers,',
      'and the paper',
      'kept changing hands every single evening in the taverns',
    ]);
    for (const c of cues) expect(c.words.map((w) => w.text).join(' ').length).toBeLessThanOrEqual(64);
  });

  it('cuts shorts into a few words', () => {
    const cues = buildCaptionCues(words('Tulips were worth more than houses. Then the market collapsed'), 'shorts');
    expect(texts(cues)).toEqual(['Tulips were worth', 'more than houses.', 'Then the market', 'collapsed']);
  });

  it('cuts bold captions into single lines of at most 34 characters', () => {
    const cues = buildCaptionCues(words('In the winter of 1636, a single tulip bulb could cost more than a house. Merchants traded paper.'), 'bold');
    expect(texts(cues)).toEqual(['In the winter of 1636,', 'a single tulip bulb could cost', 'more than a house.', 'Merchants traded paper.']);
    for (const c of cues) expect(captionLines(c.words, 34)).toHaveLength(1);
  });

  it('holds a cue briefly but never over the next one', () => {
    const cues = buildCaptionCues(words('One. Two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen', { 0: 2000 }), 'subtitle');
    expect(cues[0]).toMatchObject({ startMs: 0, endMs: 850 });
    expect(cues[1]!.startMs).toBe(2300);
    expect(cueAt(cues, 900)).toBeUndefined();
    expect(cueAt(cues, 2400)).toBe(cues[1]);
    const last = cues[cues.length - 1]!;
    expect(last.endMs).toBe(last.words[last.words.length - 1]!.endMs + 600);
  });

  it('splits a long cue into two balanced lines', () => {
    const w = words('a single tulip bulb could cost more than a house in Haarlem');
    const lines = captionLines(w, 40).map((l) => l.map((x) => x.text).join(' '));
    expect(lines).toEqual(['a single tulip bulb could cost', 'more than a house in Haarlem']);
    expect(captionLines(words('short line'), 40)).toHaveLength(1);
  });
});

describe('clean captions (SW-031: "fifteen died a day The records They don\'t say", "so In the end the dancers…")', () => {
  const line = "Later tales said fifteen died a day. The records? They don't say so. In the end, the dancers were led to a saint's shrine and given red shoes.";
  const w = words(line);
  const at = (word: string) => w.find((x) => x.text === word)!.startMs;
  const cut = at('In') - 20;

  it('keeps the punctuation and capitals as written, and breaks at every sentence end, however short', () => {
    for (const style of ['bold', 'subtitle', 'shorts'] as const) {
      const cues = buildCaptionCues(w, style, [cut]);
      expect(cues.flatMap((c) => c.words.map((x) => x.text)).join(' '), style).toBe(line);
      // Each cue is inside one sentence: only its last word may end one.
      for (const c of cues) expect(c.words.slice(0, -1).some((x) => /[.!?…]$/.test(x.text)), `${style}: ${texts([c])}`).toBe(false);
    }
    expect(texts(buildCaptionCues(w, 'bold', [cut]))).toEqual(['Later tales said fifteen died a', 'day.', 'The records?', "They don't say so.", 'In the end, the dancers were led', "to a saint's shrine and given red", 'shoes.']);
    expect(texts(buildCaptionCues(words('Yes. It was. Then nothing.'), 'subtitle'))).toEqual(['Yes.', 'It was.', 'Then nothing.']);
  });

  it('breaks at every scene cut, even inside a sentence, and never carries a word across one', () => {
    const run = words('the dancers were led to a saint and given red shoes');
    const split = run.find((x) => x.text === 'given')!.startMs - 50;
    const cues = buildCaptionCues(run, 'subtitle', [split]);
    expect(texts(cues)).toEqual(['the dancers were led to a saint and', 'given red shoes']);
    for (const c of cues) expect(c.words.every((x) => x.startMs < split) || c.words.every((x) => x.startMs >= split)).toBe(true);
    // Without the cut the same words are one cue, as before.
    expect(texts(buildCaptionCues(run, 'subtitle'))).toEqual(['the dancers were led to a saint and given red shoes']);
  });

  it("holds a cue until the cut after it at the latest (never into the next scene), but never cuts a word's sound short", () => {
    const cues = buildCaptionCues(w, 'bold', [cut]);
    const so = cues.find((c) => c.words.at(-1)!.text === 'so.')!;
    expect(so.words.at(-1)!.endMs).toBeLessThan(cut);
    expect(so.endMs).toBe(cut);
    expect(so.endMs).toBeLessThanOrEqual(cut);
    const early = [{ text: 'Done.', startMs: 0, endMs: 900 }];
    expect(buildCaptionCues(early, 'bold', [500])[0]!.endMs).toBe(900);
    // Cue times are unchanged without cuts.
    expect(buildCaptionCues(early, 'bold')[0]!.endMs).toBe(1100);
  });
});

describe('a full stop that ends no sentence (KI-916: "...asked Dr." / "Snow to look.")', () => {
  const STYLES = ['subtitle', 'bold', 'shorts'] as const;
  /** The cue each word is in, for every style: `a` and `b` are shown together. */
  const together = (line: string, a: string, b: string) =>
    STYLES.map((style) => {
      const cue = buildCaptionCues(words(line), style).find((c) => c.words.some((x) => x.text === a))!;
      return `${style}: ${cue.words.some((x) => x.text === b)}`;
    });
  const ALL = ['subtitle: true', 'bold: true', 'shorts: true'];

  it('keeps a title with its name: "Dr. Snow", "Mr. and Mrs. Smith", "St. Louis"', () => {
    expect(texts(buildCaptionCues(words('The mayor asked Dr. Snow to look. He did.'), 'subtitle'))).toEqual(['The mayor asked Dr. Snow to look.', 'He did.']);
    expect(texts(buildCaptionCues(words('The mayor asked Dr. Snow to look. He did.'), 'bold'))).toEqual(['The mayor asked Dr. Snow to look.', 'He did.']);
    expect(together('The mayor asked Dr. Snow to look.', 'Dr.', 'Snow')).toEqual(ALL);
    expect(texts(buildCaptionCues(words('Mr. and Mrs. Smith left St. Louis that night.'), 'subtitle'))).toEqual(['Mr. and Mrs. Smith left St. Louis that night.']);
    expect(together('Mr. and Mrs. Smith left St. Louis that night.', 'Mr.', 'and')).toEqual(ALL);
    expect(together('Mr. and Mrs. Smith left St. Louis that night.', 'Mrs.', 'Smith')).toEqual(ALL);
    expect(together('Mr. and Mrs. Smith left St. Louis that night.', 'St.', 'Louis')).toEqual(ALL);
  });

  it('keeps initials with what they name: "U.S. troops", "J. P. Morgan"', () => {
    expect(texts(buildCaptionCues(words('Then U.S. troops arrived. J. P. Morgan paid.'), 'subtitle'))).toEqual(['Then U.S. troops arrived.', 'J. P. Morgan paid.']);
    expect(together('Then U.S. troops arrived.', 'U.S.', 'troops')).toEqual(ALL);
    expect(together('In the end J. P. Morgan paid.', 'J.', 'P.')).toEqual(ALL);
    expect(together('In the end J. P. Morgan paid.', 'P.', 'Morgan')).toEqual(ALL);
  });

  it('keeps a list number with its item', () => {
    expect(texts(buildCaptionCues(words('1. Wash the bulbs. 2. Plant them.'), 'subtitle'))).toEqual(['1. Wash the bulbs.', '2. Plant them.']);
    // A year at a sentence end still ends it.
    expect(texts(buildCaptionCues(words('It began in 1637. Then it fell.'), 'subtitle'))).toEqual(['It began in 1637.', 'Then it fell.']);
  });

  it('still breaks at a real sentence end, and at one inside a closing quote', () => {
    expect(texts(buildCaptionCues(words('The price fell. Nobody paid.'), 'subtitle'))).toEqual(['The price fell.', 'Nobody paid.']);
    expect(texts(buildCaptionCues(words('He said, “Take a look.” She did. He said no. Then he left.'), 'subtitle'))).toEqual(['He said, “Take a look.”', 'She did.', 'He said no.', 'Then he left.']);
    expect(texts(buildCaptionCues(words('"Ask Dr. Snow." They did.'), 'subtitle'))).toEqual(['"Ask Dr. Snow."', 'They did.']);
  });

  it('never ends a full cue on such a word: it goes on with the next cue', () => {
    // Three words fill a shorts cue: "Dr." would be its last.
    expect(texts(buildCaptionCues(words('He asked Dr. Snow to look.'), 'shorts'))).toEqual(['He asked', 'Dr. Snow to', 'look.']);
    expect(texts(buildCaptionCues(words('So then J. P. Morgan paid.'), 'shorts'))).toEqual(['So then', 'J. P. Morgan', 'paid.']);
    expect(texts(buildCaptionCues(words('Then J. P. Morgan paid.'), 'shorts'))).toEqual(['Then', 'J. P. Morgan', 'paid.']);
    // Nor is it punctuation to cut a long cue at.
    const long = buildCaptionCues(words('The mayor of the old town asked Dr. Snow to look at the pump on Broad Street that week'), 'subtitle');
    expect(long.every((c) => c.words.at(-1)!.text !== 'Dr.')).toBe(true);
    // A pause after it does not break there either (shorts break at 400 ms): the name is still to come.
    expect(texts(buildCaptionCues(words('He asked Dr. Snow to look.', { 2: 600 }), 'shorts'))).toEqual(['He asked', 'Dr. Snow to', 'look.']);
    expect(texts(buildCaptionCues(words('He asked Dr. Snow to look.', { 1: 600 }), 'shorts'))).toEqual(['He asked', 'Dr. Snow to', 'look.']);
    expect(texts(buildCaptionCues(words('He asked Dr. Snow to look.', { 3: 600 }), 'shorts'))).toEqual(['He asked', 'Dr. Snow', 'to look.']);
    // A scene cut after it still breaks there: a cue never spans a cut.
    const w = words('The mayor asked Dr. Snow to look.');
    expect(texts(buildCaptionCues(w, 'subtitle', [w.find((x) => x.text === 'Snow')!.startMs - 10]))).toEqual(['The mayor asked Dr.', 'Snow to look.']);
  });

  it('breaks at a sentence that really ends on an initialism or an abbreviation, in every style', () => {
    /** Whether `a` closes its cue and `b` opens the next, for every style. */
    const apart = (w: RenderCaptionWord[], a: string, b: string) =>
      STYLES.map((style) => {
        const cues = buildCaptionCues(w, style);
        const i = cues.findIndex((c) => c.words.at(-1)!.text === a);
        return `${style}: ${i >= 0 && cues[i + 1]?.words[0]!.text === b}`;
      });
    const APART = ['subtitle: true', 'bold: true', 'shorts: true'];
    // The next word opens a sentence: no pause is needed to tell.
    expect(texts(buildCaptionCues(words('The crown passed to Henry V. He was nine months old.', { 5: 2000 }), 'subtitle'))).toEqual(['The crown passed to Henry V.', 'He was nine months old.']);
    expect(texts(buildCaptionCues(words('The crown passed to Henry V. He was nine months old.'), 'subtitle'))).toEqual(['The crown passed to Henry V.', 'He was nine months old.']);
    expect(apart(words('The crown passed to Henry V. He was nine months old.', { 5: 2000 }), 'V.', 'He')).toEqual(APART);
    const rome = words('The city was founded in 753 B.C. It fell in 476 A.D. Nobody noticed.', { 6: 900, 11: 900 });
    expect(texts(buildCaptionCues(rome, 'subtitle'))).toEqual(['The city was founded in 753 B.C.', 'It fell in 476 A.D.', 'Nobody noticed.']);
    expect(texts(buildCaptionCues(rome, 'bold'))).toEqual(['The city was founded in 753 B.C.', 'It fell in 476 A.D.', 'Nobody noticed.']);
    expect(apart(rome, 'B.C.', 'It')).toEqual(APART);
    expect(apart(rome, 'A.D.', 'Nobody')).toEqual(APART);
    expect(texts(buildCaptionCues(words('They sold tulips, roses, etc. The market fell. He was King Jr. He spoke. It was Plan B. It failed.'), 'subtitle'))).toEqual([
      'They sold tulips, roses, etc.',
      'The market fell.',
      'He was King Jr.',
      'He spoke.',
      'It was Plan B.',
      'It failed.',
    ]);
    // The next word says nothing ("Ten"): the voice does, by stopping for long.
    const moved = words('He moved to the U.S. Ten years later he was rich.', { 4: 1500 });
    expect(texts(buildCaptionCues(moved, 'subtitle'))).toEqual(['He moved to the U.S.', 'Ten years later he was rich.']);
    expect(texts(buildCaptionCues(moved, 'bold'))).toEqual(['He moved to the U.S.', 'Ten years later he was rich.']);
    expect(apart(moved, 'U.S.', 'Ten')).toEqual(APART);
    // Said straight on, it stays one cue (nothing tells the two readings apart), as "U.S. troops" does.
    expect(texts(buildCaptionCues(words('He moved to the U.S. Ten years later he was rich.'), 'subtitle'))).toEqual(['He moved to the U.S. Ten years later he was rich.']);
  });

  it('a long stop after such a word breaks there (twice the style’s pause, a second at least); a breath does not', () => {
    const gap = (ms: number) => ({ 2: ms - 50 });
    const dr = (style: (typeof STYLES)[number], ms: number) => texts(buildCaptionCues(words('He asked Dr. Snow to look.', gap(ms)), style));
    // subtitle: 700 ms is its pause; "Dr." takes 1,400 ms.
    expect(dr('subtitle', 1399)).toEqual(['He asked Dr. Snow to look.']);
    expect(dr('subtitle', 1400)).toEqual(['He asked Dr.', 'Snow to look.']);
    // bold (500 ms) and shorts (400 ms): a second.
    expect(dr('bold', 999)).toEqual(['He asked Dr. Snow to look.']);
    expect(dr('bold', 1000)).toEqual(['He asked Dr.', 'Snow to look.']);
    expect(dr('shorts', 999)).toEqual(['He asked', 'Dr. Snow to', 'look.']);
    expect(dr('shorts', 1000)).toEqual(['He asked Dr.', 'Snow to look.']);
    // Any other word breaks at the style's own pause, as before.
    expect(texts(buildCaptionCues(words('He asked Dr. Snow to look.', { 1: 650 }), 'subtitle'))).toEqual(['He asked', 'Dr. Snow to look.']);
  });

  it('keeps a time of day with what follows it in lower case: "5 p.m. and left"', () => {
    expect(texts(buildCaptionCues(words('They met at 5 p.m. and left. It was 5 a.m. Nobody woke.'), 'subtitle'))).toEqual(['They met at 5 p.m. and left.', 'It was 5 a.m.', 'Nobody woke.']);
  });

  it('only groups the words differently: every word is still shown, as written, at its own time', () => {
    const line = 'The mayor asked Dr. Snow to look. Mr. and Mrs. Smith left St. Louis. Then U.S. troops met J. P. Morgan. “Look.” 1. Wash the bulbs.';
    const w = words(line);
    for (const style of STYLES) {
      const cues = buildCaptionCues(w, style);
      expect(cues.flatMap((c) => c.words), style).toEqual(w);
      for (const c of cues) expect(c.startMs, style).toBe(c.words[0]!.startMs);
      expect(cues.every((c, i) => i === 0 || c.startMs >= cues[i - 1]!.endMs), style).toBe(true);
    }
  });
});
