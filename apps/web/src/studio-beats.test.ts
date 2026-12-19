import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readBeats, SampleBeats, splitScript, spokenWordCount, timedScript } from './studio-beats.tsx';
import { defaultKit, outline, quotePayload, type Draft } from './studio-wizard-data.ts';

const draft: Draft = {
  kind: 'SAMPLE', standard: true, brief: 'Where do swifts sleep?', minutes: '2',
  kit: defaultKit, style: '', script: '',
};

describe('sample timeline', () => {
  it('keeps only written sections, including an ending written first', () => {
    expect(readBeats('')).toEqual(['', '', '']);
    expect(timedScript(['', '   ', ''])).toBe('');
    const ending = timedScript(['', '', 'Last light.'])!;
    expect(ending).toBe('20–30s   Last light.');
    expect(readBeats(ending)).toEqual(['', '', 'Last light.']);
    const script = timedScript(['An open sky.', 'A bird.\n\nA second bird.', 'Last light.'])!;
    expect(readBeats(script)).toEqual(['An open sky.', 'A bird.\n\nA second bird.', 'Last light.']);
    expect(spokenWordCount(script)).toBe(10);
    expect(quotePayload({ ...draft, script }).creative.script).toBe(script);
  });

  it('understands the built-in outline without treating time marks as speech', () => {
    const text = outline(draft);
    const lines = readBeats(text)!;
    expect(lines[0]).toContain(draft.brief);
    expect(lines[1]).toContain('Follow one person');
    expect(lines[2]).toContain('Return to the opening');
    expect(spokenWordCount(text)).toBe(text.split(/\s+/).length - 3);
    expect(readBeats(timedScript(lines)!)).toEqual(lines);
  });

  it('preserves pasted copy when splitting, without cutting words or punctuation', () => {
    const original = 'Lanterns rose.\n\nOverhead, 🐦 flew past.';
    expect(readBeats(original)).toBeNull();
    const script = splitScript(original)!;
    expect(readBeats(script)?.join('')).toBe(original);
    expect(spokenWordCount(script)).toBe(spokenWordCount(original));
    expect(splitScript(script)).toBeNull();
    expect(splitScript('')).toBeNull();
    expect(splitScript('0-9s First\n10-19s Next')).toBeNull();
    expect(readBeats(splitScript('Dawn')!)).toEqual(['Dawn', '', '']);
  });

  it('rejects duplicate sections and overlong edits without truncating another beat', () => {
    expect(readBeats('0–10s   Start\n\n0–10s   Repeat')).toBeNull();
    expect(timedScript(['First\n\n10–20s   Next', '', ''])).toBeNull();
    expect(timedScript(['First', 'Second', '0–9s   Extra'])).toBeNull();
    const overhead = timedScript(['x', 'y', 'z'])!.length - 1;
    expect(timedScript(['a'.repeat(700 - overhead), 'y', 'z'])).toHaveLength(700);
    expect(timedScript(['a'.repeat(701 - overhead), 'y', 'z'])).toBeNull();
    expect(splitScript('a'.repeat(700))).toBeNull();
  });

  it('offers conversion only on request and keeps the active field labelled', () => {
    const render = (value: string) => renderToStaticMarkup(createElement(SampleBeats, {
      value, onChange: () => { throw new Error('Unrequested edit'); },
    }));
    expect(render('Write your own script')).toContain('Split my script');
    const ready = render(timedScript(['A new dawn', '', ''])!);
    expect(ready).toContain('Opening narration');
    expect(ready).toContain('3 words');
    expect(ready.match(/type="button"/g)).toHaveLength(3);
    expect(render(timedScript(['sky '.repeat(26), '', ''])!)).toContain('Consider trimming');
  });
});
