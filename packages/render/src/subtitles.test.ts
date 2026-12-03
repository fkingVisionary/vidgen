import type { RenderCaptionWord } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildCaptionCues } from './compositions/captions.ts';
import type { SegmentTiming } from './episode/normalise.ts';
import { cuesFromWords, episodeChapters, episodeCues, shiftCues, srtTime, toSrt, toVtt, vttTime } from './subtitles.ts';

/** Words 300 ms apart, each 250 ms long, from a sentence (optionally starting later). */
const words = (text: string, from = 0): RenderCaptionWord[] => text.split(' ').map((w, i) => ({ text: w, startMs: from + i * 300, endMs: from + i * 300 + 250 }));

const texts = (cues: ReturnType<typeof cuesFromWords>) => cues.map((c) => c.words.map((w) => w.text).join(' '));

describe('cues', () => {
  it('are cut by the rendered captions’ subtitle rules', () => {
    const w = words('In the winter of 1636, a single tulip bulb could cost more than a house. Merchants traded paper, not flowers.');
    expect(cuesFromWords(w)).toEqual(buildCaptionCues(w, 'subtitle'));
    expect(texts(cuesFromWords(w))).toEqual(['In the winter of 1636,', 'a single tulip bulb could cost more than a house.', 'Merchants traded paper, not flowers.']);
    expect(texts(cuesFromWords(w, 'bold'))).toEqual(buildCaptionCues(w, 'bold').map((c) => c.words.map((x) => x.text).join(' ')));
  });

  it('shift along the timeline with their words', () => {
    const [c] = shiftCues(cuesFromWords(words('One two.')), 45_033);
    expect(c).toEqual({
      startMs: 45_033,
      endMs: 45_033 + 550 + 600,
      words: [
        { text: 'One', startMs: 45_033, endMs: 45_283 },
        { text: 'two.', startMs: 45_333, endMs: 45_583 },
      ],
    });
  });
});

describe('SRT and WebVTT', () => {
  it('time stamps', () => {
    expect(srtTime(0)).toBe('00:00:00,000');
    expect(srtTime(3_723_004)).toBe('01:02:03,004');
    expect(vttTime(3_723_004)).toBe('01:02:03.004');
    expect(vttTime(59_999.6)).toBe('00:01:00.000');
    expect(srtTime(-5)).toBe('00:00:00,000');
  });

  const cues = shiftCues(cuesFromWords(words('Tulips & bulbs <cheap> once. In the winter of 1636 a tulip bulb cost more than a house.')), 1000);

  it('SRT: numbered blocks, comma milliseconds, up to two balanced lines, a blank line between blocks', () => {
    expect(toSrt(cues)).toBe(
      [
        '1',
        '00:00:01,000 --> 00:00:02,500',
        'Tulips & bulbs <cheap> once.',
        '',
        '2',
        '00:00:02,500 --> 00:00:06,950',
        'In the winter of 1636 a tulip',
        'bulb cost more than a house.',
        '',
      ].join('\n'),
    );
  });

  it('WebVTT: the header, dot milliseconds, markup characters escaped', () => {
    expect(toVtt(cues)).toBe(
      [
        'WEBVTT',
        '',
        '00:00:01.000 --> 00:00:02.500',
        'Tulips &amp; bulbs &lt;cheap&gt; once.',
        '',
        '00:00:02.500 --> 00:00:06.950',
        'In the winter of 1636 a tulip',
        'bulb cost more than a house.',
        '',
      ].join('\n'),
    );
    expect(toVtt([])).toBe('WEBVTT\n');
    expect(toSrt([])).toBe('');
  });
});

describe('episode cues', () => {
  it('cue each segment on its own, shifted by its offset plus its narration offset', () => {
    const cues = episodeCues([
      { startMs: 0, durationMs: 3000, words: words('Nobody in Haarlem expected this. It began') },
      { startMs: 3000, durationMs: 4000, narrationOffsetMs: 400, words: words('in a tavern.') },
    ]);
    // "It began" and "in a tavern." are one sentence across a join but never one cue.
    expect(texts(cues)).toEqual(['Nobody in Haarlem expected this.', 'It began', 'in a tavern.']);
    expect(cues.map((c) => [c.startMs, c.endMs])).toEqual([
      [0, 1500],
      [1500, 2650],
      [3400, 4850],
    ]);
  });

  it('hold a cue no longer than its segment or the next cue', () => {
    const cues = episodeCues([
      // The hold after "end." would run 600 ms past this segment's end.
      { startMs: 0, durationMs: 1000, words: words('The end.', 300) },
      // The next narration starts at once.
      { startMs: 1000, durationMs: 2000, words: words('Next story.') },
    ]);
    expect(cues.map((c) => [c.startMs, c.endMs])).toEqual([
      [300, 1000],
      [1000, 2150],
    ]);
    // Narration running past its segment is cut off with it.
    const late = episodeCues([{ startMs: 0, durationMs: 1000, words: words('a b c d e f g h i j k l m n o p.') }]);
    expect(Math.max(...late.map((c) => c.endMs))).toBeLessThanOrEqual(1000);
    for (let i = 1; i < late.length; i++) expect(late[i]!.startMs).toBeGreaterThanOrEqual(late[i - 1]!.endMs);
  });
});

describe('chapters', () => {
  const timeline: SegmentTiming[] = [
    { segmentKey: 'COLD_OPEN', role: 'COLD_OPEN', startMs: 0, durationMs: 45_033 },
    { segmentKey: 'INTRO', role: 'INTRO', startMs: 45_033, durationMs: 30_000 },
    { segmentKey: 'S1', role: 'STORY', startMs: 75_033, durationMs: 342_034 },
    { segmentKey: 'T1', role: 'TRANSITION', startMs: 417_067, durationMs: 9_966 },
    { segmentKey: 'S2', role: 'STORY', startMs: 427_033, durationMs: 300_000 },
    { segmentKey: 'CONCLUSION', role: 'CONCLUSION', startMs: 727_033, durationMs: 40_000 },
  ];

  it('cold open, introduction, each story from the transition before it, conclusion', () => {
    expect(episodeChapters(timeline, { S1: 'The tulip that cost a house', S2: 'The bubble in the coffee house' })).toEqual([
      { startMs: 0, title: 'Cold open', segmentKey: 'COLD_OPEN' },
      { startMs: 45_033, title: 'Introduction', segmentKey: 'INTRO' },
      { startMs: 75_033, title: 'The tulip that cost a house', segmentKey: 'S1' },
      { startMs: 417_067, title: 'The bubble in the coffee house', segmentKey: 'S2' },
      { startMs: 727_033, title: 'Conclusion', segmentKey: 'CONCLUSION' },
    ]);
  });

  it('a story without a title is named by its key', () => {
    expect(episodeChapters(timeline).map((c) => c.title)).toEqual(['Cold open', 'Introduction', 'S1', 'S2', 'Conclusion']);
  });
});
