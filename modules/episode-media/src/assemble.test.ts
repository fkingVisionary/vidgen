import { writtenWords } from '@docengine/core';
import { episodeCues } from '@docengine/render';
import { describe, expect, it } from 'vitest';

/** A timeline entry as the voice writes it: its sentence as written, its words with no punctuation, 300 ms apart. */
const entry = (text: string, words: string[]) => ({ text, words: words.map((word, i) => ({ word, startMs: i * 300, endMs: i * 300 + 250 })) });
const cuesOf = (e: ReturnType<typeof entry>) =>
  episodeCues([{ startMs: 0, durationMs: 10_000, narrationOffsetMs: 0, words: writtenWords([e]) }]).map((c) => c.words.map((w) => w.text).join(' '));

describe('the captions of a narration as its script writes it', () => {
  it('end a cue where a sentence ends, and run no two sentences together (PILOT-DRY)', () => {
    const e = entry('Some true stories sound made up. Trading took place in taverns.', 'Some true stories sound made up Trading took place in taverns'.split(' '));
    expect(cuesOf(e)).toEqual(['Some true stories sound made up.', 'Trading took place in taverns.']);
  });

  it('write a time of day as one word, and end no sentence inside it (KI-988)', () => {
    const e = entry('The bank opened at 7:15 a.m. on Friday. Nobody came.', ['The', 'bank', 'opened', 'at', '7', '15', 'a.m', 'on', 'Friday', 'Nobody', 'came']);
    expect(cuesOf(e)).toEqual(['The bank opened at 7:15 a.m. on Friday.', 'Nobody came.']);
  });
});
