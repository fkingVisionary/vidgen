import { CaptionLook, sentenceEndMarks, type RenderCaptionWord } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { captionLookLayout, captionLookLines, textWidthEm } from './caption-look.ts';
import { buildCaptionCues, captionLines, cleanCaptionWords, cueAt } from './captions.ts';
import { STORY_ONE_MS, STORY_ONE_WORDS } from './story-one-words.fixture.ts';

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

/** Say What?'s look (the channel module is not a dependency of the renderer: the numbers are copied). */
const LOOK = CaptionLook.parse({
  font: 'Montserrat ExtraBold',
  size: 0.086,
  lineHeight: 1.12,
  outline: 0.09,
  shadow: 0.07,
  colours: { text: '#FFFFFF', spoken: '#FFD700', outline: '#0B0B0E', shadow: '#0B0B0E' },
  maxLines: 2,
  lineChars: 17,
  band: { x0: 0.25, x1: 0.75, baseline: 0.89 },
});
const inLook = (w: readonly RenderCaptionWord[], cuts: number[] = []) => buildCaptionCues(w, 'bold', cuts, { look: LOOK });
/** The frame a time is drawn from, at 30 a second. */
const frameOf = (ms: number) => Math.ceil((ms * 30) / 1000 - 1e-9);

/**
 * KI-988: filled word by word, story 1's captions left 22 words standing alone and ten gone in under 0.7 s ("No police
 * helicopter will follow" and "it."), split "60 million | kronor", and blinked off between captions 83 times.
 */
describe('captions of a look: cut where the whole stretch reads best (KI-988)', () => {
  it.each([
    ['No police helicopter will follow it.', ['No police helicopter', 'will follow it.']],
    // A comma is a good place, and no caption ends on "of", "the" or "a".
    ['Along the way, one of them pulls a sledgehammer.', ['Along the way,', 'one of them pulls a sledgehammer.']],
    ['The robbers blew the skylight with explosives and left.', ['The robbers blew the skylight', 'with explosives and left.']],
    // Short enough for one caption: one caption.
    ['And they waited.', ['And they waited.']],
    ['Done.', ['Done.']],
    // A word longer than a caption may be stands alone, and nothing is lost.
    ['He said Donaudampfschifffahrtsgesellschaftskapitaen twice.', ['He said', 'Donaudampfschifffahrtsgesellschaftskapitaen', 'twice.']],
  ])('%s', (line, cues) => {
    expect(texts(inLook(words(line)))).toEqual(cues);
  });

  it.each([
    ['He boarded the plane in Portland on November 24 with a bag.', 'November 24'],
    ['He boarded the last plane out of Portland November 24, 1971 with a bag.', '24, 1971'],
    ['They waited there until the 24th of November and then they left.', '24th of November'],
    ['It gave the police a date, the fifteenth of September at the latest.', 'fifteenth of September'],
    ['What was left in the counting centre was 60 million kronor in cash.', '60 million kronor'],
    ['The old bank on the corner opened at 7:15 a.m. and nobody noticed.', '7:15 a.m.'],
    ['Then at the very same place at eight minutes past five the phone rang.', 'eight minutes past five'],
    ['The doors at the front of the bank opened at five thirty-eight that day.', 'five thirty-eight'],
    ['The snow that morning lay on the roof of the bank 20 centimetres or 8 inches deep.', '8 inches'],
    ['They got away from the train with two hundred and fifty pounds of gold.', 'two hundred and fifty pounds'],
    ['The bill for the whole thing came to three hundred and twelve pounds.', 'three hundred and twelve'],
    ['The job took all of them about two and a half years to prepare.', 'two and a half years'],
  ])('never cuts inside a number, a date or a time: %s (%s)', (line, whole) => {
    // Wherever in the caption the voice comes to it: a longer or shorter run of words before it.
    for (const before of ['', 'So ', 'And so then ', 'Nobody ever found out why ']) {
      const cues = texts(inLook(words(before + line)));
      expect(cues.some((c) => c.includes(whole)), `${whole} in ${cues.join(' | ')}`).toBe(true);
    }
  });

  it('keeps the forced breaks: a sentence end, a scene cut, a pause of 500 ms, and "Dr." with its name', () => {
    expect(texts(inLook(words('They left. He stayed.')))).toEqual(['They left.', 'He stayed.']);
    expect(texts(inLook(words('He was never seen again.'), [600]))).toEqual(['He was', 'never seen again.']);
    // The words end 50 ms before the next starts: a pause of 499 ms, and one of 500.
    expect(texts(inLook(words('He was never seen again.', { 1: 449 })))).toEqual(['He was never seen again.']);
    expect(texts(inLook(words('He was never seen again.', { 1: 450 })))).toEqual(['He was', 'never seen again.']);
    const doctor = 'The mayor of the city asked Dr. Snow to look at the pump.';
    for (const before of ['', 'So ', 'And then ', 'Late that night ']) expect(texts(inLook(words(before + doctor))).join(' | ')).toContain('Dr. Snow');
  });

  it('holds a caption until the next one over a blank of 12 frames or fewer, and leaves a longer one blank', () => {
    /** A sentence, a silence of `ms`, another sentence: until when the first is held, and when the second starts. */
    const over = (ms: number, cuts: number[] = []) => {
      const w = words('They left. He stayed.', { 1: ms - 50 });
      const [first, second] = inLook(w, cuts);
      return { held: first!.endMs === second!.startMs, blankFrames: frameOf(second!.startMs) - frameOf(first!.endMs), endMs: first!.endMs };
    };
    // The hold is 200 ms: the blanks were 10 ms (no frame or one), 180 (5), 390 (12) and 700 (21).
    for (const ms of [210, 380, 590]) expect(over(ms), String(ms)).toMatchObject({ held: true });
    expect(over(900)).toEqual({ held: false, blankFrames: 21, endMs: 750 });
    // Without a look nothing changes: the hold runs out.
    const plain = buildCaptionCues(words('They left. He stayed.', { 1: 330 }), 'bold');
    expect(plain[0]!.endMs).toBe(750);
    // Wherever a blank falls between two frames, one of 12 or fewer is never left.
    for (let ms = 200; ms <= 900; ms += 7) {
      const { held, blankFrames } = over(ms);
      expect(held || blankFrames > 12, `${ms} ms: ${blankFrames} frames`).toBe(true);
    }
  });

  it('holds it over a scene cut in such a blank too, and shows no word of the next scene before it is said', () => {
    /** "They left." is heard out at 550 ms, its hold is over at 750, and the scene cuts at `cut`. */
    const over = (ms: number, cut: number) => {
      const w = words('They left. He stayed.', { 1: ms - 50 });
      const cues = inLook(w, [cut]);
      expect(texts(cues)).toEqual(['They left.', 'He stayed.']);
      expect(cues[1]!.startMs).toBe(w[2]!.startMs);
      return { endMs: cues[0]!.endMs, nextMs: cues[1]!.startMs };
    };
    // The caption went at the cut 100 ms after the last word, and the next came 9 frames on: a blink.
    expect(over(380, 650)).toEqual({ endMs: 930, nextMs: 930 });
    // The scene cuts once the hold is over, or at the very word: 6 frames and 9.
    expect(over(380, 800)).toEqual({ endMs: 930, nextMs: 930 });
    expect(over(280, 550)).toEqual({ endMs: 830, nextMs: 830 });
    // A longer blank is a pause, and there the caption still goes with its scene, or by its hold before the cut.
    expect(over(900, 650)).toEqual({ endMs: 650, nextMs: 1450 });
    expect(over(900, 1200)).toEqual({ endMs: 750, nextMs: 1450 });
    // Without a look it goes at the cut, as it always did.
    expect(buildCaptionCues(words('They left. He stayed.', { 1: 330 }), 'bold', [650])[0]!.endMs).toBe(650);
    // Nothing comes after it: it goes with its scene too.
    expect(inLook(words('They left.'), [650])[0]!.endMs).toBe(650);
    // Wherever the scene cuts and however long the blank, one of 12 frames or fewer is never left.
    for (let ms = 60; ms <= 900; ms += 20) {
      for (let cut = 550; cut <= 550 + ms; cut += 30) {
        const { endMs, nextMs } = over(ms, cut);
        const blank = frameOf(nextMs) - frameOf(endMs);
        expect(blank === 0 || blank > 12, `${ms} ms, cut at ${cut}: ${blank} frames`).toBe(true);
      }
    }
  });

  describe('story 1 (1,184 words)', () => {
    const cues = inLook(STORY_ONE_WORDS);
    const seconds = (c: (typeof cues)[number]) => (c.endMs - c.startMs) / 1000;

    it('shows every word once, in order, at its own time, and never two captions at once', () => {
      expect(STORY_ONE_WORDS).toHaveLength(1184);
      expect(cues.flatMap((c) => c.words)).toEqual(STORY_ONE_WORDS);
      for (const [i, c] of cues.entries()) {
        expect(c.startMs).toBe(c.words[0]!.startMs);
        expect(c.endMs).toBeGreaterThanOrEqual(c.words.at(-1)!.endMs);
        if (i > 0) expect(c.startMs).toBeGreaterThanOrEqual(cues[i - 1]!.endMs);
      }
      expect(cues.at(-1)!.endMs).toBeLessThanOrEqual(STORY_ONE_MS + 200);
    });

    it('leaves no word over: a caption of one word is a sentence of one word ("Eight.", "Done.")', () => {
      expect(texts(cues.filter((c) => c.words.length === 1))).toEqual(['Eight.', 'Done.']);
      // Gone in under 0.7 s: that sentence alone, as short as it is said.
      expect(texts(cues.filter((c) => seconds(c) < 0.7))).toEqual(['Done.']);
      // As it was: 22 alone, ten under 0.7 s.
      const before = buildCaptionCues(STORY_ONE_WORDS, 'bold');
      expect(before.filter((c) => c.words.length === 1)).toHaveLength(22);
      expect(before.filter((c) => seconds(c) < 0.7)).toHaveLength(10);
      expect(texts(before)).toContain('it.');
    });

    it('keeps to 34 characters and eight words, and breaks at every sentence end', () => {
      for (const t of texts(cues)) {
        expect(t.length, t).toBeLessThanOrEqual(34);
        expect(t.split(' ').length, t).toBeLessThanOrEqual(8);
      }
      const ends = sentenceEndMarks(STORY_ONE_WORDS.map((w) => w.text));
      const last = new Set(cues.map((c) => c.words.at(-1)!.startMs));
      STORY_ONE_WORDS.forEach((w, i) => ends[i] && expect(last.has(w.startMs), w.text).toBe(true));
    });

    it('never blinks: no blank of 12 frames or fewer between two captions (there were 83)', () => {
      const blanks = (of: typeof cues) => of.slice(1).map((c, i) => frameOf(c.startMs) - frameOf(of[i]!.endMs));
      const blink = (n: number) => n >= 1 && n <= 12;
      expect(blanks(cues).filter(blink)).toEqual([]);
      expect(blanks(buildCaptionCues(STORY_ONE_WORDS, 'bold')).filter(blink)).toHaveLength(83);
      // Drawn with its scenes, each cutting where a sentence has been heard out (a scene is one or more of them).
      const ends = sentenceEndMarks(STORY_ONE_WORDS.map((w) => w.text));
      const cuts = STORY_ONE_WORDS.flatMap((w, i) => (ends[i] ? [w.endMs + 1] : []));
      const drawn = inLook(STORY_ONE_WORDS, cuts);
      expect(blanks(drawn).filter(blink)).toEqual([]);
      expect(texts(drawn)).toEqual(texts(cues));
      expect(drawn.map((c) => c.startMs)).toEqual(cues.map((c) => c.startMs));
    });

    it('is drawn at the look\'s size at least as often as it was, and never much smaller', () => {
      const small = (of: typeof cues) => of.map((c) => captionLookLayout(LOOK, c.words, 1920, 1080).fit).filter((f) => f < 1);
      expect(small(cues).length).toBeLessThanOrEqual(small(buildCaptionCues(STORY_ONE_WORDS, 'bold')).length);
      expect(Math.min(...small(cues))).toBeGreaterThan(0.93);
    });
  });
});

describe('the lines of a caption in a look (captionLookLines, KI-988)', () => {
  /** The band's width in font sizes on a 16:9 frame. */
  const BAND = (0.5 * 1920) / (0.086 * 1080);
  const lines = (text: string) => captionLookLines(LOOK, words(text), BAND).map((l) => l.map((w) => w.text).join(' '));

  it.each([
    // At a comma, or before a phrase, not after "the" or "a".
    ['Across town, a stolen helicopter', ['Across town,', 'a stolen helicopter']],
    ['is heading for a cash depot.', ['is heading', 'for a cash depot.']],
    ['Three of them, armed,', ['Three of them,', 'armed,']],
    // Not inside a number where both lines fit another way, even if a word is then left alone on its line.
    ['off at four forty-three.', ['off at', 'four forty-three.']],
    ['and sixteen minutes', ['and', 'sixteen minutes']],
    // No word alone on a line where a split near it is more even.
    ['at the helicopter base.', ['at the', 'helicopter base.']],
    ['through the cage locks', ['through the', 'cage locks']],
    ['Sacks of cash go up', ['Sacks of cash', 'go up']],
    // At a comma it may stand alone, and where every other split is too wide for the band.
    ['timeline, what was left', ['timeline,', 'what was left']],
    ['Twenty-one G4S staff', ['Twenty-one G4S', 'staff']],
    // "Dr." and initials stay with the name after them; after "a.m." a line may end.
    ['had asked Dr. Snow about', ['had asked', 'Dr. Snow about']],
    ['and then J. P. Morgan paid.', ['and then', 'J. P. Morgan paid.']],
    ['opened at 7:15 a.m. on Monday', ['opened at 7:15 a.m.', 'on Monday']],
    // Short enough: one line.
    ['And they waited.', ['And they waited.']],
    ['Donaudampfschifffahrtsgesellschaft', ['Donaudampfschifffahrtsgesellschaft']],
  ])('%s', (text, drawn) => {
    expect(lines(text)).toEqual(drawn);
  });

  it('story 1: 51 of its captions of three words or more have a line of one word, 68 before that cost anything', () => {
    const alone = inLook(STORY_ONE_WORDS)
      .filter((c) => c.words.length > 2)
      .map((c) => captionLookLines(LOOK, c.words, BAND).map((l) => l.map((w) => w.text)))
      .filter((ls) => ls.length === 2 && ls.some((l) => l.length === 1));
    expect(alone).toHaveLength(51);
    // Those left with a short word alone: every other split is wider than the band, or inside a number.
    const short = alone.filter((ls) => ls.some((l) => l.length === 1 && l[0]!.length <= 5));
    expect(short.map((ls) => ls.map((l) => l.join(' ')).join(' / '))).toEqual([
      'The warning / comes',
      'Twenty-one G4S / staff',
      'at / five thirty-eight,',
      'and / sixteen minutes',
      'after / the evacuation.',
      'pilot / had trained.',
      'Which leaves / those',
    ]);
  });

  it('never draws a line wider than the band, and splits a caption that fits no way where it is drawn largest', () => {
    const wide = (ls: string[]) => Math.max(...ls.map((l) => textWidthEm(l, LOOK.font) + 2 * LOOK.outline));
    for (const c of inLook(STORY_ONE_WORDS)) {
      const text = c.words.map((w) => w.text).join(' ');
      const all = text.split(' ').slice(1).map((_, i) => [text.split(' ').slice(0, i + 1).join(' '), text.split(' ').slice(i + 1).join(' ')]);
      const drawn = wide(lines(text));
      // Wider than the band only where every split is, and then as narrow as any of them.
      if (drawn > BAND) expect(drawn, text).toBeCloseTo(Math.min(wide([text]), ...all.map(wide)), 9);
    }
  });
});
