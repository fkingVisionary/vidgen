import { episodeCues } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { punctuatedWords } from './assemble.ts';

/** A timeline entry as the voice writes it: its sentence as written, its words with no punctuation, 300 ms apart. */
const entry = (text: string, words: string[], from = 0) => ({ text, words: words.map((word, i) => ({ word, startMs: from + i * 300 })) });
const marked = (e: ReturnType<typeof entry>) => {
  const m = punctuatedWords([e]);
  return e.words.map((w) => m.get(`${w.startMs}|${w.word}`) ?? w.word);
};

describe('punctuatedWords: the captions keep the narration’s punctuation (PILOT-DRY)', () => {
  it('gives each word the marks next to it in its sentence', () => {
    const e = entry('Some true stories sound as if somebody made them up, and I promise you that nobody made up a single one of these.', 'Some true stories sound as if somebody made them up and I promise you that nobody made up a single one of these'.split(' '));
    expect(marked(e).join(' ')).toBe(e.text);
  });

  it('quotes, a dash standing alone, a dash between two words, a tag, and marks before the first word', () => {
    expect(marked(entry('The narrator said “Alkmaar”, twice — then stopped.', ['The', 'narrator', 'said', 'Alkmaar', 'twice', 'then', 'stopped']))).toEqual(['The', 'narrator', 'said', '“Alkmaar”,', 'twice—', 'then', 'stopped.']);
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

  it('so a caption cue ends where a sentence ends, and none runs two sentences together', () => {
    const e = entry('Some true stories sound made up. Trading took place in taverns.', 'Some true stories sound made up Trading took place in taverns'.split(' '));
    const m = punctuatedWords([e]);
    const words = e.words.map((w) => ({ text: m.get(`${w.startMs}|${w.word}`) ?? w.word, startMs: w.startMs, endMs: w.startMs + 250 }));
    const cues = episodeCues([{ startMs: 0, durationMs: 10_000, narrationOffsetMs: 0, words }]);
    expect(cues.map((c) => c.words.map((w) => w.text).join(' '))).toEqual(['Some true stories sound made up.', 'Trading took place in taverns.']);
  });
});
