import { describe, expect, it } from 'vitest';
import { joinedWords, punctuatedWords, wordKey, writtenWords } from './written-words.ts';

/** A timeline entry as the voice writes it: its sentence as written, its words with no punctuation, 300 ms apart. */
const entry = (text: string, words: string[], from = 0) => ({
  text,
  words: words.map((word, i) => ({ word, startMs: from + i * 300, endMs: from + i * 300 + 250 })),
});
const marked = (e: ReturnType<typeof entry>) => {
  const m = punctuatedWords([e]);
  return e.words.map((w) => m.get(`${w.startMs}|${w.word}`) ?? w.word);
};

describe('punctuatedWords: the captions keep the narration’s punctuation (PILOT-DRY)', () => {
  it('gives each word the marks next to it in its sentence', () => {
    const e = entry(
      'Some true stories sound as if somebody made them up, and I promise you that nobody made up a single one of these.',
      'Some true stories sound as if somebody made them up and I promise you that nobody made up a single one of these'.split(' '),
    );
    expect(marked(e).join(' ')).toBe(e.text);
  });

  it('quotes, a dash standing alone, a dash between two words, a tag, and marks before the first word', () => {
    expect(
      marked(entry('The narrator said “Alkmaar”, twice — then stopped.', ['The', 'narrator', 'said', 'Alkmaar', 'twice', 'then', 'stopped'])),
    ).toEqual(['The', 'narrator', 'said', '“Alkmaar”,', 'twice—', 'then', 'stopped.']);
    expect(marked(entry('Time—and money.', ['Time', 'and', 'money']))).toEqual(['Time—', 'and', 'money.']);
    expect(marked(entry('[sighs] Well, fine.', ['Well', 'fine']))).toEqual(['Well,', 'fine.']);
    expect(marked(entry('“Rats,” he said. U.S. coins!', ['Rats', 'he', 'said', 'U.S', 'coins']))).toEqual(['“Rats,”', 'he', 'said.', 'U.S.', 'coins!']);
  });

  it('a word the alignment skipped is not matched inside another word; a word not in the text keeps its own form', () => {
    // "Hanoi" was not aligned: "a" is the article, not the a of Hanoi.
    expect(marked(entry('Hanoi, a city.', ['a', 'city']))).toEqual(['a', 'city.']);
    const m = punctuatedWords([entry('Rats.', ['Mice'])]);
    expect(m.size).toBe(0);
  });
});

/** KI-988: the voice times the parts of "7:15" one by one, and the captions wrote "7: 15" and could break inside it. */
describe('writtenWords: the parts of one unspaced written piece are one word (KI-988)', () => {
  it.each([
    ['He left at 7:15 a.m. on foot.', 'He left at 7 15 a.m on foot', ['He', 'left', 'at', '7:15', 'a.m.', 'on', 'foot.']],
    ['It was 9/11 again.', 'It was 9 11 again', ['It', 'was', '9/11', 'again.']],
    ['Open 24/7, they said.', 'Open 24 7 they said', ['Open', '24/7,', 'they', 'said.']],
    ['They won 3–2.', 'They won 3 2', ['They', 'won', '3–2.']],
    ['At 20°C it melts.', 'At 20 C it melts', ['At', '20°C', 'it', 'melts.']],
    ['For US$60 million, at AT&T.', 'For US 60 million at AT T', ['For', 'US$60', 'million,', 'at', 'AT&T.']],
    // An "&" between two spaces parts two words and keeps its space; "$60" is one word as it is.
    ['Smith & Sons had $60.', 'Smith Sons had 60', ['Smith &', 'Sons', 'had', '$60.']],
    ['The odds were 1,000:1 against.', 'The odds were 1,000 1 against', ['The', 'odds', 'were', '1,000:1', 'against.']],
    ['A four-storey house.', 'A four storey house', ['A', 'four-storey', 'house.']],
    ['A state-of-the-art lock.', 'A state of the art lock', ['A', 'state-of-the-art', 'lock.']],
    ['Between $3–$5 each, 10%-20% off.', 'Between 3 5 each 10 20 off', ['Between', '$3–$5', 'each,', '10%-20%', 'off.']],
    // An em dash parts two words, with or without spaces; so do a spaced dash, a full stop and a comma.
    ['Time—and money.', 'Time and money', ['Time—', 'and', 'money.']],
    ['Time — and money.', 'Time and money', ['Time—', 'and', 'money.']],
    ['From 3 – 2 to 4: five.', 'From 3 2 to 4 five', ['From', '3–', '2', 'to', '4:', 'five.']],
    ['He said it...twice.', 'He said it twice', ['He', 'said', 'it...', 'twice.']],
  ])('%s', (text, said, words) => {
    const e = entry(text, said.split(' '));
    const out = writtenWords([e]);
    expect(out.map((w) => w.text)).toEqual(words);
    // From its first part's start to its last part's end, and nothing else is moved.
    expect(out[0]!.startMs).toBe(0);
    expect(out.at(-1)!.endMs).toBe(e.words.at(-1)!.endMs);
    for (const [i, w] of out.entries()) if (i > 0) expect(w.startMs - out[i - 1]!.endMs).toBe(50);
  });

  it('two parts of the narration are never joined, nor a word whose neighbour was not timed', () => {
    expect(writtenWords([entry('At 7:', ['At', '7']), entry('15 men.', ['15', 'men'], 900)]).map((w) => w.text)).toEqual(['At', '7:', '15', 'men.']);
    // "of" was not aligned: "state" and "the" do not touch in the text.
    expect(writtenWords([entry('A state-of-the-art lock.', ['A', 'state', 'the', 'art', 'lock'])]).map((w) => w.text)).toEqual(['A', 'state', 'the-art', 'lock.']);
  });

  it.each([
    ['It opened at 10:10 a.m. that day.', 'It opened at 10 10 a.m that day', ['It', 'opened', 'at', '10:10', 'a.m.', 'that', 'day.']],
    ['It was 11:11, he said.', 'It was 11 11 he said', ['It', 'was', '11:11,', 'he', 'said.']],
    ['On 7/7 nobody came.', 'On 7 7 nobody came', ['On', '7/7', 'nobody', 'came.']],
    ['He counted 10:10:10 twice.', 'He counted 10 10 10 twice', ['He', 'counted', '10:10:10', 'twice.']],
  ])('the same number twice, at one moment, is told apart by its order: %s', (text, said, words) => {
    // The voice says "ten ten" as one spoken form: it gives both halves the same start and the same end.
    const e = entry(text, said.split(' '));
    const first = e.words.find((w) => /^\d/.test(w.word))!;
    const timed = { text, words: e.words.map((w) => (/^\d/.test(w.word) ? { ...first } : w)) };
    const out = writtenWords([timed]);
    expect(out.map((w) => w.text)).toEqual(words);
    expect(out.find((w) => /^\d/.test(w.text))).toMatchObject({ startMs: first.startMs, endMs: first.endMs });
  });

  it('one of the two that was not timed, or one in another part, joins nothing wrongly', () => {
    const at = (words: string[], startMs: number) => words.map((word) => ({ word, startMs, endMs: startMs + 200 }));
    const texts = (...es: [string, string[]][]) =>
      writtenWords(es.map(([text, ws]) => ({ text, words: at(ws, 0) }))).map((w) => w.text);
    // Every word at one moment: still by their order, and each pair is its own.
    expect(texts(['7:7 and 7:7.', ['7', '7', 'and', '7', '7']])).toEqual(['7:7', 'and', '7:7.']);
    // The last word of one part and the first of the next share a moment and a number.
    expect(texts(['Room 7:', ['Room', '7']], ['7 men.', ['7', 'men']])).toEqual(['Room', '7:', '7', 'men.']);
    // One "10" alone was timed.
    expect(texts(['At 10:10 he left.', ['At', '10', 'he', 'left']])).toEqual(['At', '10', 'he', 'left.']);
  });

  it('joins only words that follow each other in the list given (a segment that starts inside a piece)', () => {
    const e = entry('At 7:15 he left.', ['At', '7', '15', 'he', 'left']);
    const from = (i: number) => e.words.slice(i).map((w) => ({ key: wordKey(w.startMs, w.word), text: w.word, startMs: w.startMs, endMs: w.endMs }));
    expect(joinedWords([e], from(2)).map((w) => w.text)).toEqual(['15', 'he', 'left.']);
    expect(joinedWords([e], from(1)).map((w) => w.text)).toEqual(['7:15', 'he', 'left.']);
    // A word the entries do not know keeps its own form.
    expect(joinedWords([], from(3)).map((w) => w.text)).toEqual(['he', 'left']);
  });
});
