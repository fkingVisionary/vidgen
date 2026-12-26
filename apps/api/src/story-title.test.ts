import { describe, expect, it } from 'vitest';
import { titleSaidIn } from './story-title.ts';

describe('a story title in the lines the presenter speaks (KI-995)', () => {
  it.each<[string, string, string | null]>([
    ['with other marks and capitals', 'And now... the clock, that RAN backwards!', 'The Clock That Ran Backwards'],
    ['an earlier one of its titles', 'Here is One Man Noticed.', 'One man noticed'],
    ['part of a longer word is not it', 'The clock that ran backwardsly', null],
    ['one word is no sign of a title', 'There was gold in the box.', null],
    ['nothing of it', 'A story about a train.', null],
  ])('%s', (_name, line, said) => {
    const titles = ['The Clock That Ran Backwards', 'Gold', 'One man noticed'];
    expect(titleSaidIn(titles, ['Hello.', line])).toBe(said);
  });
});
