import { describe, expect, it } from 'vitest';
import { EpisodePitchInput } from './contracts/episode.ts';
import { splitBoardSeconds, type BoardEpisode } from './studio-board.ts';
import { parseStudioEnginePlan, studioEnginePlan, studioFilm, studioPitch, studioPitchIssue } from './studio-pitch.ts';

function plan(count = 5): BoardEpisode {
  return {
    structure: 'anthology', minutes: 30,
    parts: splitBoardSeconds(1800, count).map((seconds, i) => ({
      title: '  Harbour ' + (count - i) + ' ', seconds, synopsis: 'Private synopsis', narration: 'Private script', host: false,
    })),
  };
}

describe('customer anthology pitch', () => {
  it('round-trips only the engine plan and refuses hidden input, bad lengths and unsupported formats', () => {
    const episode = plan();
    const exported = studioEnginePlan(episode);
    expect(exported).toEqual({
      schema: 'studio.plan.v1', structure: 'anthology', minutes: 30,
      parts: episode.parts.map(p => ({ title: p.title.trim(), seconds: 360 })),
    });
    expect(studioEnginePlan(parseStudioEnginePlan(exported))).toEqual(exported);
    const film = studioEnginePlan({ ...plan(1), structure: 'single' });
    expect(studioFilm(parseStudioEnginePlan(film)).title).toBe('Harbour 1');
    for (const change of [{ capUsd: 100 }, { structure: 'chapters' }, { minutes: 29 }, { schema: 'studio.plan.v2' },
      { parts: exported.parts.map(p => ({ ...p, narration: 'Private' })) }]) {
      expect(() => parseStudioEnginePlan({ ...exported, ...change })).toThrow();
    }
    expect(() => studioEnginePlan({ ...episode, structure: 'countdown' })).toThrow();
  });

  it('preserves the requested title order and exact runtime with no private text or extra controls', () => {
    for (const count of [3, 5, 10]) {
      const episode = plan(count);
      const request = studioPitch(episode, 327);
      expect(studioPitchIssue(episode)).toBeNull();
      expect(EpisodePitchInput.parse(request)).toEqual({
        stories: count, named: episode.parts.map(p => p.title.trim()), runtimeMinutes: { min: 30, max: 30 }, capUsd: 3.27,
      });
    }
  });

  it('refuses malformed, unsupported or duplicate titles without echoing them', () => {
    for (const title of [' ', 'Hi', 'x'.repeat(81), 'HARBOUR    4', 'Private\nline', 'Private\u2028line']) {
      const episode = plan();
      episode.parts[0]!.title = title;
      expect(studioPitchIssue(episode)).toContain('title');
      expect(studioPitchIssue(episode)).not.toMatch(/Harbour|Private/i);
      expect(() => studioPitch(episode, 100)).toThrow(/^Check the anthology plan and studio spending limit before pitching\.$/);
    }
  });

  it('keeps alternate structures distinct and refuses partial or inconsistent running orders', () => {
    expect(studioPitchIssue({ ...plan(1), structure: 'single' })).toContain('single-film');
    expect(studioPitchIssue(plan(2))).toContain('at least 3');
    for (const structure of ['single', 'chapters', 'countdown'] as const) {
      expect(() => studioPitch({ ...plan(structure === 'single' ? 1 : 5), structure }, 100)).toThrow();
    }
    expect(() => studioPitch({ ...plan(), minutes: 29 }, 100)).toThrow();
    expect(() => studioPitch(Object.assign(plan(), { capUsd: 1000 }), 100)).toThrow();
  });

  it('requires an exact studio ceiling in the engine range without rounding up', () => {
    for (const limit of [-1, 0, 99, 100.5, NaN, Infinity, 100_001, '100' as unknown as number]) {
      expect(() => studioPitch(plan(), limit)).toThrow(/spending limit/);
    }
    expect(studioPitch(plan(), 100).capUsd).toBe(1);
    expect(studioPitch(plan(), 100_000).capUsd).toBe(1000);
  });
});

describe('customer single film', () => {
  const single: BoardEpisode = { ...plan(1), structure: 'single' };
  it('preserves explicit runtime and only uses the title for the project text', () => {
    for (const minutes of [1, 30, 120]) {
      const parts = [{ ...single.parts[0]!, seconds: minutes * 60 }];
      expect(studioFilm({ ...single, minutes, parts })).toEqual({
        title: 'Harbour 1', topic: 'Harbour 1', targetMinutesMin: minutes, targetMinutesMax: minutes,
      });
    }
  });

  it('never falls back to other material or a default duration', () => {
    for (const title of ['', '  ', '\u200b', '\ud800', 'Private\nline', 'Private\u2028line']) {
      expect(() => studioFilm({ ...single, parts: [{ ...single.parts[0]!, title }] }))
        .toThrow(/^Check the single story, title and duration before creating a film\.$/);
    }
    expect(() => studioFilm(plan())).toThrow();
    expect(() => studioFilm({ ...single, minutes: 12 })).toThrow();
    expect(() => studioFilm({ ...plan(), structure: 'single' })).toThrow();
    expect(() => studioFilm(Object.assign({}, single, { channel: 'untrusted' }))).toThrow();
  });
});
