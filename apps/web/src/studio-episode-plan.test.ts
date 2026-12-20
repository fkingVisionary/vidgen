import { boardEpisodeSchema, splitBoardSeconds, type BoardEpisode } from '@docengine/core';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EpisodePlanEditor, EpisodeSummary, movePart, retimePart } from './studio-episode-plan.tsx';

function episode(minutes = 2, count = 3): BoardEpisode {
  return {
    structure: count === 1 ? 'single' : 'anthology',
    minutes,
    parts: splitBoardSeconds(minutes * 60, count).map((seconds, i) => ({
      title: 'Tale ' + i, synopsis: 'Synthetic <outline> ' + i, seconds,
    })),
  };
}
const durations = (plan: BoardEpisode) => plan.parts.map(part => part.seconds);
const editor = (plan: BoardEpisode) => render(h(EpisodePlanEditor, { plan, onChange: () => {} }));
const summary = (plan: BoardEpisode) => render(h(EpisodeSummary, { plan }));

describe('Episode running order', () => {
  it('safely redistributes whole seconds, including the last spare second', () => {
    const plan = episode();
    const uneven = retimePart(plan, 1, 70);
    expect(durations(uneven)).toEqual([25, 70, 25]);
    expect(durations(retimePart(uneven, 2, 50))).toEqual([20, 50, 50]);
    const edge = retimePart(uneven, 2, 100);
    expect(durations(edge)).toEqual([10, 10, 100]);
    expect(durations(retimePart(edge, 2, 10))).toEqual([55, 55, 10]);
    expect(durations(retimePart(edge, 2, 99))).toEqual([11, 10, 99]);
    expect(durations(plan)).toEqual([40, 40, 40]);
  });

  it('keeps the selected total, order, notes and minimum across short and long plans', () => {
    for (const minutes of [1, 2, 17, 60, 120]) {
      for (let count = 2; count <= Math.min(10, minutes * 6); count++) {
        let plan = episode(minutes, count);
        const max = minutes * 60 - (count - 1) * 10;
        for (let i = 0; i < count; i++) {
          for (const seconds of [10, max, Math.floor(max * .5) + 5]) {
            plan = retimePart(plan, i, seconds);
            expect(plan.parts[i]).toEqual({ title: 'Tale ' + i, synopsis: 'Synthetic <outline> ' + i, seconds });
            expect(boardEpisodeSchema.safeParse(plan).success).toBe(true);
          }
        }
      }
    }
  });

  it('ignores invalid changes and avoids duration controls when there is no spare time', () => {
    const plan = episode();
    for (const n of [0, 9, 101, NaN, 40.5, Infinity]) expect(retimePart(plan, 0, n)).toBe(plan);
    expect(retimePart(plan, -1, 20)).toBe(plan);
    const single = episode(120, 1);
    expect(retimePart(single, 0, 60)).toBe(single);
    expect(editor(single)).toContain('16,800 words');
    expect(editor(single)).not.toMatch(/Split evenly|Move earlier|duration in seconds/);
    expect(editor(episode(1, 6))).not.toContain('duration in seconds');
  });

  it('moves each story with its synopsis and duration, updating timestamps and countdown positions', () => {
    const plan = retimePart(episode(120), 0, 3601);
    const next = movePart(plan, 0, 1);
    expect(next.parts).toEqual([plan.parts[1], plan.parts[0], plan.parts[2]]);
    expect(movePart(plan, 0, -1)).toBe(plan);
    expect(movePart(plan, 2, 3)).toBe(plan);
    expect(summary(plan)).toContain('00:00–1:00:01');
    const html = summary({ ...next, structure: 'countdown' });
    expect(html).toContain('Rank 3 · 00:00–30:00');
    expect(html).toContain('Rank 2 · 30:00–1:30:01');
    expect(html).toContain('Rank 1 · 1:30:01–2:00:00');
    expect(html).toContain('Synthetic &lt;outline&gt; 0');
    expect(html.match(/<details>/g)).toHaveLength(3);
    expect(html).not.toMatch(/<input|<button|<textarea/);
  });

  it('labels editable titles, synopses and timing by structure', () => {
    const plan = episode();
    const html = editor(plan);
    for (const text of ['Story 1 title', 'Story 1 synopsis', 'Story 1 duration in seconds', 'Move earlier', 'Move later',
      'Split evenly', 'min="10"', 'max="100"', 'maxLength="80"', 'maxLength="500"']) expect(html).toContain(text);
    expect(editor({ ...plan, structure: 'chapters' })).toContain('Chapter 1 title');
    expect(editor({ ...plan, structure: 'countdown' })).toContain('Rank 3 title');
  });
});
