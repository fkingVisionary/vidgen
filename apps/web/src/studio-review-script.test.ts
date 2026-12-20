import type { BillingOrder, BoardEpisode } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { cueAt, episodeCues, timedCaptions } from '../../studio-episode-tracks.ts';
import { newBoard } from './studio-director-data.ts';
import { previewClock, ReviewScript, scriptPosition } from './studio-review-script.tsx';

const src = '/api/billing/orders/mine/preview/2/master';
const plan: BoardEpisode = {
  structure: 'anthology', minutes: 1, deliveryCaptions: false,
  parts: [
    { title: 'High tide', synopsis: '', seconds: 13 },
    { title: 'Dusk', synopsis: 'Private notes', seconds: 22, narration: 'First private line.\nSecond private line.' },
    { title: 'Dawn', synopsis: '', seconds: 25, narration: 'Morning light.', pace: 'energetic' },
  ],
};
const { board, kit } = newBoard();
const order = {
  id: 'mine', kind: 'EPISODE', status: 'IN_REVIEW', targetSeconds: 60,
  previewVersion: 2, previewUrl: src, revisionsUsed: 1,
  production: { state: 'REVIEW', mode: 'rehearsal', version: 2 },
  creative: { board: { ...board, episode: plan }, kit, script: 'Private trailer' },
} as BillingOrder;
function render(changes: Partial<BillingOrder> = {}) {
  return renderToStaticMarkup(createElement(ReviewScript, { order: { ...order, ...changes }, player: { current: null } }));
}

describe('private review script', () => {
  it('starts hidden and does not attach narration to the media or expose it in the initial markup', () => {
    const html = render();
    expect(html).toContain('Show private script');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/private line|Private notes|Private trailer|<track|<audio|<video|High tide/);
  });

  it('hides the panel on incomplete, mismatched, native and closed previews', () => {
    const production = order.production!;
    const changePlan = (episode: BoardEpisode) => ({ creative: { ...order.creative!, board: { ...board, episode } } });
    for (const change of [
      { id: 'other' }, { kind: 'SAMPLE' }, { status: 'DELIVERED' }, { previewVersion: 1 }, { previewUrl: null },
      { production: { ...production, mode: 'native' } }, { production: { ...production, state: 'HELD' } },
      { production: { ...production, version: 1 } }, { episodeScriptOmitted: true }, { revisionsUsed: 0 },
      { targetSeconds: 59 }, changePlan({ ...plan, parts: plan.parts.slice(1) }),
      changePlan({ ...plan, parts: plan.parts.map(p => ({ ...p, narration: ' ' })) }),
    ] satisfies Partial<BillingOrder>[]) expect(render(change)).toBe('');
  });

  it('requires metadata for the correct video before displaying a cue or seeking', () => {
    const video = { readyState: 1, currentTime: 13, duration: 60.01, getAttribute: () => src } as unknown as HTMLVideoElement;
    expect(previewClock(video, src, 60)).toBe(13);
    expect(previewClock(null, src, 60)).toBeNull();
    expect(previewClock(video, src, 30)).toBeNull();
    expect(previewClock(video, '/old', 60)).toBeNull();
    for (const change of [{ readyState: 0 }, { duration: NaN }, { currentTime: NaN }, { error: {} }]) {
      expect(previewClock({ ...video, ...change } as HTMLVideoElement, src, 60)).toBeNull();
    }
  });

  it('uses the same cut points as the renderer and navigates pauses without a lingering line', () => {
    const cues = episodeCues(plan, 'natural');
    const at = (seconds: number) => scriptPosition(cues, seconds);
    expect(cues.map(cue => cue.start * 1000)).toEqual(timedCaptions(plan, 'natural').map(cue => cue.startMs));
    for (const cue of cues) {
      for (const time of [cue.start, cue.end - 0.001, cue.end]) expect(at(time).current).toBe(cueAt(cues, time));
    }
    expect(at(0)).toEqual({ previous: undefined, current: undefined, next: cues[0] });
    expect(at(13)).toEqual({ previous: undefined, current: cues[0], next: cues[1] });
    expect(at(34.999)).toEqual({ previous: cues.at(-2), current: undefined, next: cues.at(-1) });
    expect(at(35).current).toMatchObject({ text: 'Morning light.', index: 2 });
    expect(at(60)).toEqual({ previous: cues.at(-1), current: undefined, next: undefined });
  });
});
