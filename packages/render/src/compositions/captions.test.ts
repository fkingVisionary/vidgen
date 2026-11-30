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
