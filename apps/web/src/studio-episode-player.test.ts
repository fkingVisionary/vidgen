import type { BoardEpisode, StudioBoard } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { newBoard } from './studio-director-data.ts';
import { EpisodePlayer, outlineElapsed, outlinePosition, outlineTime, outlineTimeline } from './studio-episode-player.tsx';

const { board, kit } = newBoard();
const anthology: BoardEpisode = {
  structure: 'anthology', minutes: 60,
  parts: [
    { title: 'Ashore', synopsis: 'First tide', seconds: 75 },
    { title: 'Change of wind', synopsis: 'The wind shifts', seconds: 3490 },
    { title: 'Sunset', synopsis: 'A late storm', seconds: 35 },
  ],
};
function render(episode?: BoardEpisode, format: StudioBoard['format'] = 'youtube') {
  return renderToStaticMarkup(createElement(EpisodePlayer, {
    board: { ...board, format, episode, research: 'Private notes' },
    kit: { ...kit, name: 'Tides & times' }, compact: true,
  }));
}

function storyPreview(part: Partial<BoardEpisode['parts'][number]>, settings: Partial<StudioBoard> = {}, index = 1) {
  const episode: BoardEpisode = {
    ...anthology, parts: anthology.parts.map((p, i) => i === 1 ? { ...p, ...part } : p),
  };
  return renderToStaticMarkup(createElement(EpisodePlayer, {
    board: { ...board, ...settings, episode }, kit, jump: { index, nonce: 1 },
  }));
}

describe('timed episode player', () => {
  it('follows uneven durations, with exact chapter cuts and a final still', () => {
    const timeline = outlineTimeline(anthology);
    expect(timeline.parts.map(p => p.start)).toEqual([0, 75, 3565]);
    const at = (t: number) => outlinePosition(timeline, t);
    expect(at(-5).at).toBe(0);
    expect(at(74.99).part.title).toBe('Ashore');
    expect(at(75)).toMatchObject({ index: 1, scene: 1, offset: 0 });
    expect(at(3565)).toMatchObject({ index: 2, scene: 2, offset: 0 });
    expect(at(4000)).toMatchObject({ at: 3600, index: 2, scene: 2, offset: 10 });
  });

  it('cycles camera frames within a single two-hour story and shows hours accurately', () => {
    const timeline = outlineTimeline({
      structure: 'single', minutes: 120, parts: [{ title: 'One', synopsis: '', seconds: 7200 }],
    });
    expect(outlinePosition(timeline, 0).scene).toBe(0);
    expect(outlinePosition(timeline, 50).scene).toBe(1);
    expect(outlinePosition(timeline, 85).scene).toBe(2);
    expect(outlinePosition(timeline, 125).scene).toBe(0);
    expect([0, 59.95, 60, 3599, 3605, 7200].map(outlineTime))
      .toEqual(['0:00', '0:59', '1:00', '59:59', '1:00:05', '2:00:00']);
  });

  it('skims from a seek point using elapsed time and clamps the final tick', () => {
    const start = { at: 100, timestamp: 2500 };
    expect(outlineElapsed(start, 2400, 5, 3600)).toBe(100);
    expect(outlineElapsed(start, 3500, 1, 3600)).toBe(101);
    expect(outlineElapsed(start, 3500, 60, 3600)).toBe(160);
    expect(outlineElapsed(start, 62500, 60, 3600)).toBe(3600);
  });

  it('offers labelled chapter jumps, transport and speed without narration or internal notes', () => {
    const html = render(anthology, 'shorts');
    for (const label of ['Play outline', 'Next part', 'Previous part', 'Outline speed', 'Outline position',
      'Jump to Story 2 at 1:15 · Change of wind', 'Jump to Story 3 at 59:25 · Sunset']) {
      expect(html).toContain('aria-label="' + label + '"');
    }
    expect(html).toContain('First tide');
    expect(html).toContain('data-vertical="true"');
    expect(html).toContain('Silent outline');
    expect(html).toContain('Tides &amp; times');
    expect(html).toContain('60×');
    expect(html).not.toContain('Private notes');
    expect(html).not.toContain(board.scenes[0].narration);
    expect(html).not.toContain('audio');
  });

  it('identifies chapters and reverse ranks, escapes titles and suppresses invalid schedules', () => {
    expect(render({ ...anthology, structure: 'chapters' })).toContain('Jump to Chapter 1');
    expect(render({ ...anthology, structure: 'countdown' })).toContain('Jump to Rank 1 at 59:25');
    const single: BoardEpisode = {
      minutes: 1, structure: 'single', parts: [{ title: '<img>', synopsis: 'Dawn', seconds: 60 }],
    };
    expect(render(single)).toContain('&lt;img&gt;');
    expect(render({ ...single, minutes: 2 })).toBe('');
    expect(render()).toBe('');
  });

  it('opens paused at the requested story and only renders its current caption until the cue list opens', () => {
    const narration = 'A bell & a boat.\n' + 'Another wave. '.repeat(1000);
    for (const captions of ['plain', 'boxed', 'highlight'] as const) {
      const html = storyPreview({ narration }, { captions });
      expect(html).toContain('aria-valuetext="Story 2, 1:15 of 1:00:00"');
      expect(html).toContain('aria-label="Play outline"');
      expect(html).toContain('aria-label="Narration cues for Story 2" aria-expanded="false"');
      expect(html).toContain('class="sbp-caption" data-style="' + captions + '"><span>A bell &amp; a boat.</span>');
      expect(html).not.toContain('Another wave.');
      expect(html).not.toContain('Jump to a narration line');
    }
  });

  it('keeps narration optional, respects captions off and never shows a neighbouring script', () => {
    const part = { narration: 'Only the second story.' };
    const hidden = storyPreview(part, { captions: 'off' });
    expect(hidden).toContain('Captions off');
    expect(hidden).toContain('Narration cues for Story 2');
    expect(hidden).not.toContain('sbp-caption');
    expect(hidden).not.toContain(part.narration);
    for (const index of [0, 2, 80]) {
      const html = storyPreview(part, {}, index);
      expect(html).toContain('No narration written for this part.');
      expect(html).not.toContain(part.narration);
      expect(html).not.toContain('sbp-caption');
    }
  });

  it('pins an explicit camera to one part and rejects injected or unknown camera values', () => {
    const scenes = structuredClone(board.scenes);
    scenes[1].motion = 'push';
    scenes[1].shot = 'medium';
    expect(storyPreview({}, { scenes })).toContain('scale(1.19)');
    expect(storyPreview({ shot: 'detail', motion: 'still' }, { scenes })).toContain('scale(1.42)');
    expect(storyPreview({ motion: 'pan' }, { scenes })).toContain('translateX(-5.5%) scale(1.2)');
    expect(storyPreview({ shot: 'wide' }, { scenes })).toContain('translateX(0%) scale(1)');
    expect(storyPreview({ shot: 'detail', motion: 'pan' }, { scenes }, 0)).toBe(storyPreview({}, { scenes }, 0));
    expect(storyPreview({ shot: 'unknown' as 'wide' })).toBe('');
    expect(storyPreview({ motion: 'push;movie=/etc/test' as 'pan' })).toBe('');
  });

  it('overrides illustration and host per story without changing the trailer or the other stories', () => {
    const host: StudioBoard['host'] = {
      name: 'Sky', face: 'amber', hair: 'wave', hairColor: 'ink', outfit: 'jacket', glasses: false, color: '#203040',
    };
    const scenes = structuredClone(board.scenes);
    scenes[1].host = false;
    expect(storyPreview({}, { host })).toContain('board-art-host');
    expect(storyPreview({ host: false }, { host })).not.toContain('board-art-host');
    expect(storyPreview({ host: true }, { host, scenes })).toContain('board-art-host');
    expect(storyPreview({ host: true }, { host: null })).not.toContain('board-art-host');
    expect(storyPreview({ style: 'neon' })).toEqual(storyPreview({}, { style: 'neon' }));
    expect(storyPreview({ style: 'neon', host: false }, { host }, 0)).toEqual(storyPreview({}, { host }, 0));
  });
});
