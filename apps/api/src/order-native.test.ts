import type { BoardEpisode } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { nativeFilmProject } from './order-native.ts';

const single: BoardEpisode = {
  minutes: 45, structure: 'single', parts: [{
    title: 'The lost harbour', synopsis: 'Private research', seconds: 2700, narration: 'Private narration',
  }],
};
const standard = { brief: single.parts[0]!.title, style: 'Film', targetSeconds: 2700 };

describe('single-film handoff', () => {
  it('agrees on the native idea and leaves source notes and scripts out of the plan', () => {
    const input = nativeFilmProject(single);
    expect(input).toEqual({ title: standard.brief, topic: standard.brief, targetMinutesMin: 45, targetMinutesMax: 45 });
    expect(nativeFilmProject(standard)).toEqual({ ...input, description: standard.brief, style: standard.style });
  });

  it('refuses multi-part plans without a fallback and never rounds a duration', () => {
    const parts = ['North', 'South'].map(title => ({ title, seconds: 1350, synopsis: '' }));
    for (const structure of ['single', 'anthology', 'chapters', 'countdown'] as const) {
      expect(() => nativeFilmProject({ ...single, structure, parts })).toThrow();
    }
    for (const targetSeconds of [0, 59, 91, 7260, NaN]) {
      expect(() => nativeFilmProject({ ...standard, targetSeconds })).toThrow();
    }
  });

  it('preserves longer briefs and avoids broken Unicode in native project names and topics', () => {
    const brief = 'x'.repeat(199) + '🌊' + 'y'.repeat(298) + '🌊';
    const result = nativeFilmProject({ ...standard, brief });
    expect(result.title).toBe(brief.slice(0, 199));
    expect(result.topic).toBe(brief.slice(0, 499));
    expect(result.description).toBe(brief);
    expect(() => nativeFilmProject({ ...standard, brief: '\u200b' })).toThrow();
  });
});
