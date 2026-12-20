import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { boardCaption, type BoardScene, type StudioBoard } from '@docengine/core';
import { BoardFrame, BoardPlayer, boardPosition, cameraTransform } from './studio-board-player.tsx';
import { defaultKit } from './studio-wizard-data.ts';

const scene: BoardScene = {
  visual: 'Harbour', host: false, shot: 'wide', motion: 'still',
  caption: '', narration: 'A gull turns over the pier and vanishes',
};
const board: StudioBoard = {
  version: 1, mode: 'auto', approved: 0, research: 'Private notes', title: 'Golden hour', lettering: 'serif',
  outro: 'See you soon', style: 'coast', host: null, accent: 'auto', speed: 'natural', format: 'youtube',
  captions: 'boxed', transition: 'cut', score: 'auto', mix: 30, sfx: 'off',
  scenes: [scene, { ...scene, caption: 'Black rocks' }, { ...scene, caption: 'Sunset' }],
};
const kit = { ...defaultKit, name: 'West & east' };
const frame = (seconds: number, edits: Partial<StudioBoard> = {}) =>
  renderToStaticMarkup(createElement(BoardFrame, { board: { ...board, ...edits }, kit, seconds }));

describe('storyboard playback', () => {
  it('clamps seeks, including the final frame and invalid timestamps', () => {
    expect(boardPosition(-5)).toEqual(boardPosition(NaN));
    expect(boardPosition(9.5)).toEqual({ at: 9.5, index: 0, offset: 9.5 });
    expect(boardPosition(10)).toEqual({ at: 10, index: 1, offset: 0 });
    expect(boardPosition(20)).toEqual({ at: 20, index: 2, offset: 0 });
    expect(boardPosition(31)).toEqual({ at: 30, index: 2, offset: 10 });
  });

  it('cues readable phrases from narration or a replacement caption', () => {
    expect(boardCaption(scene, 0)).toBe('A gull turns over the pier');
    expect(boardCaption(scene, 9)).toBe('and vanishes');
    expect(boardCaption(board.scenes[1], 9)).toBe('Black rocks');
    expect(boardCaption({ caption: ' ', narration: '\n' }, 0)).toBe('');
    expect(boardCaption({ caption: 'a'.repeat(90), narration: '' }, 10)).toBe('a'.repeat(30));
    expect(frame(10, { captions: 'off' })).not.toContain('Black rocks');
  });

  it('applies framing independently from still, push and pan motion', () => {
    const camera = (motion: BoardScene['motion'], t: number) => cameraTransform({ shot: 'detail', motion }, t, 0);
    expect(camera('still', 0)).toEqual(camera('still', 9));
    expect(camera('still', 0)).not.toEqual(cameraTransform(scene, 0, 0));
    expect(camera('push', 0)).not.toEqual(camera('push', 9));
    expect(camera('pan', 0)).not.toEqual(camera('pan', 9));
    expect(camera('auto', 5)).toEqual(camera('push', 5));
  });

  it('limits titles, endings and transitions to the correct windows after a seek', () => {
    expect(frame(0)).toContain('West &amp; east');
    expect(frame(3)).toContain('Golden hour');
    expect(frame(3.5)).not.toContain('Golden hour');
    expect(frame(9.8)).not.toContain('sbp-blend');
    expect(frame(9.8, { transition: 'dissolve' })).toContain('sbp-blend" style="opacity:');
    expect(frame(19.8, { transition: 'wipe' })).toContain('clip-path:inset(');
    expect(frame(20)).not.toContain('See you soon');
    expect(frame(26.5)).toContain('See you soon');
    expect(frame(30, { transition: 'dissolve' })).not.toContain('sbp-blend');
    expect(frame(0, { title: '<svg onload="oops">' })).toContain('&lt;svg onload=');
  });

  it('shows three seek targets, paused and muted on the selected scene without private notes', () => {
    const html = renderToStaticMarkup(createElement(BoardPlayer, { board, kit, scene: 1, compact: true, onScene: () => {} }));
    expect(html).toContain('aria-label="Play storyboard"');
    expect(html).toContain('aria-label="Storyboard audio" aria-pressed="false"');
    expect(html).toContain('aria-valuetext="0:10 of 0:30"');
    expect(html.match(/aria-label="Show scene /g)).toHaveLength(3);
    expect(html).toContain('Black rocks');
    expect(html).not.toContain('Private notes');
    expect(html).toContain('data-vertical="false"');
    for (const format of ['shorts', 'instagram', 'tiktok'] as const) {
      expect(frame(0, { format })).toContain('data-vertical="true"');
    }
  });
});
