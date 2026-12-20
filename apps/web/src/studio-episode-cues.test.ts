import type { BoardEpisode } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { cueAt, episodeChapters, episodeCues, episodeScript, episodeSrt, scriptStats } from '../../studio-episode-tracks.ts';

const part = (seconds: number, title: string, narration?: string) =>
  ({ seconds, title, narration, synopsis: 'Private synopsis' });

function episode(...parts: BoardEpisode['parts']): BoardEpisode {
  return { minutes: parts.reduce((sum, p) => sum + p.seconds, 0) / 60,
    structure: parts.length === 1 ? 'single' : 'anthology', parts };
}

describe('episode narration clock', () => {
  it('uses the global delivery unless a story overrides it, with conservative whole-second estimates', () => {
    const text = part(10, 'Tide', 'one '.repeat(24));
    expect(scriptStats(text)).toEqual({ words: 24, targetWords: 23, wpm: 140, readSeconds: 11, overSeconds: 1 });
    expect(scriptStats(text, 'energetic')).toEqual({ words: 24, targetWords: 27, wpm: 165, readSeconds: 9, overSeconds: 0 });
    expect(scriptStats({ ...text, pace: 'relaxed' }, 'energetic'))
      .toEqual({ words: 24, targetWords: 18, wpm: 110, readSeconds: 14, overSeconds: 4 });
    expect(scriptStats(part(360, 'Tide', ' \n '))).toMatchObject({ targetWords: 840, words: 0, readSeconds: 0 });
  });

  it('respects paragraph and sentence breaks, quiet tails, empty stories and exact seeks', () => {
    const plan = episode(part(20, 'One', 'The tide turns. We wait\nThen sail.'), part(20, 'Two'), part(20, 'Three', 'Home.'));
    const cues = episodeCues(plan);
    expect(cues).toEqual([
      { index: 0, start: 0, end: 1.286, text: 'The tide turns.' },
      { index: 0, start: 1.286, end: 2.143, text: 'We wait' },
      { index: 0, start: 2.143, end: 3, text: 'Then sail.' },
      { index: 2, start: 40, end: 41, text: 'Home.' },
    ]);
    for (const cue of cues) {
      expect(cueAt(cues, cue.start)).toBe(cue);
      expect(cueAt(cues, cue.end - .0001)).toBe(cue);
    }
    for (const t of [-1, 3, 39.99, 41, 60, NaN, Infinity]) expect(cueAt(cues, t)).toBeUndefined();
    expect(cueAt([], 0)).toBeUndefined();
  });

  it('keeps all words inside their own timeslot even on a shorter remix', () => {
    const text = 'At the pier we stopped to watch the gulls. '.repeat(4).trim();
    const plan = episode(part(10, 'First', text), { ...part(50, 'Second', text), pace: 'relaxed' });
    const cues = episodeCues(plan, 'energetic');
    for (const index of [0, 1]) {
      const lines = cues.filter(c => c.index === index);
      expect(lines.map(c => c.text).join(' ')).toBe(text);
      expect(lines.every(c => c.text.length <= 36 && c.text.split(' ').length <= 7)).toBe(true);
      expect(lines.at(-1)?.end).toBe(index === 0 ? 10 : 30);
    }
    expect(cueAt(cues, 10)?.index).toBe(1);
    expect(cueAt(cues, 30)).toBeUndefined();
    const swapped = episode(...plan.parts.toReversed());
    expect(episodeCues(swapped, 'energetic').find(c => c.index === 1)?.start).toBe(50);
  });

  it('preserves non-Latin punctuation, combining marks and emoji without splitting surrogates', () => {
    const glyph = '👩🏽‍🚀e\u0301';
    const words = '海は静かです。夕方に港へ戻ります！';
    const text = part(60, 'Tide', words + '\n' + glyph.repeat(90));
    const cues = episodeCues(episode(text));
    expect(scriptStats(text).words).toBeGreaterThan(2);
    expect(cues[0]?.text).toBe('海は静かです。');
    expect(cues.map(c => c.text).join('')).toBe(words + glyph.repeat(90));
    expect(cues.some(c => /[\ud800-\udfff]/u.test(c.text))).toBe(false);
    expect(cues.slice(2).every(c => c.text.startsWith('👩🏽‍🚀') && c.text.endsWith('e\u0301'))).toBe(true);
  });

  it('bounds pathological short lines at the entire shared script limit without zero-length cues', () => {
    const first = part(10, 'Burst', 'x\n'.repeat(60_000));
    const cues = episodeCues(episode(first, part(50, 'Silent')));
    expect(cues.length).toBeLessThanOrEqual(10_000);
    expect(cues.map(c => c.text).join('').replaceAll(' ', '')).toBe('x'.repeat(60_000));
    expect(cues[0]?.start).toBe(0);
    expect(cues.at(-1)?.end).toBe(10);
    expect(cues.every((cue, i) => cue.end > cue.start && (!i || cues[i - 1]?.end === cue.start))).toBe(true);
  });
});

describe('local episode exports', () => {
  it('uses elapsed chapter offsets beyond an hour, without private notes or invented narration', () => {
    const plan = episode(part(3612, 'Start', '\nOn the shore.\n'), part(12, 'Interlude'), part(3576, 'Home', 'At sea.'));
    expect(episodeChapters(plan)).toBe('00:00 Start\n1:00:12 Interlude\n1:00:24 Home');
    expect(episodeScript(plan)).toBe('On the shore.\n\nAt sea.');
    expect(episodeSrt(plan)).toBe('1\n00:00:00,000 --> 00:00:02,000\nOn the shore.\n\n2\n01:00:24,000 --> 01:00:25,000\nAt sea.\n');
    expect(episodeSrt(episode(part(60, 'Empty')))).toBe('');
    expect(episodeScript(episode(part(60, 'Empty')))).toBe('');
  });

  it('neutralises forged subtitle boundaries and tags while preserving plain-text script content', () => {
    const pasted = '<i>Line</i>\r\n\r\n99\n00:10:00,000 --> 00:20:00,000\u2028{\\an9}Hidden\u202E';
    const plan = episode(part(60, 'Dawn\u202800:02\nIntruder', pasted));
    const srt = episodeSrt(plan);
    expect(episodeChapters(plan)).toBe('00:00 Dawn 00:02 Intruder');
    expect(episodeScript(plan)).toBe(pasted);
    expect(srt).not.toMatch(/[<{}\\\r\u2028\u202E]/u);
    const blocks = srt.trim().split('\n\n');
    expect(blocks.length).toBe(4);
    for (const [i, block] of blocks.entries()) {
      const fields = block.split('\n');
      expect(fields).toHaveLength(3);
      expect(fields[0]).toBe(String(i + 1));
      expect(fields[1]).toMatch(/^00:00:\d\d,\d{3} --> 00:00:\d\d,\d{3}$/);
      expect(fields[2]).not.toContain('-->');
    }
  });
});
