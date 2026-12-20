import { boardEpisodeSchema, boardIssue, splitBoardSeconds, type BoardEpisode } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { customEpisode, draftKey, newBoard, quote, withRuntime } from './studio-director-data.ts';
import { episodeFromBrief, followBrief, maxParts, resizeEpisode, runtimeTitle } from './studio-runtime.ts';
import { RuntimePicker } from './studio-runtime-picker.tsx';

const brief = 'Night train | A late arrival.\nLost city | A ticket back home.';
const draft = newBoard(brief);
const requestId = '11642049-3763-4ea7-b517-1774d3deeddb';
const plan = episodeFromBrief(brief, 30, 'anthology', 5);

describe('episode runtime and running order', () => {
  it('makes a 30 minute, five-story plan independent of the 30 second trailer', () => {
    expect(runtimeTitle(plan)).toBe('30 min · Anthology · 5 stories');
    expect(plan.parts.map(p => p.seconds)).toEqual([360,360,360,360,360]);
    expect(plan.parts[0]).toMatchObject({ title: 'Night train', synopsis: 'A late arrival.' });
    expect(draft.board.title).toBe('Night train');
    const single = episodeFromBrief(brief, 30, 'single');
    expect(single.parts).toHaveLength(1);
    expect(single.parts[0]!.seconds).toBe(1800);
    expect(episodeFromBrief(brief, 10, 'chapters').parts).toHaveLength(2);
  });

  it('preserves total time while scaling uneven sections across every permitted runtime', () => {
    const uneven = { ...plan, parts: plan.parts.map((part,i) => ({ ...part, seconds: [10,50,40,30,1670][i]! })) };
    for (let minutes = 1; minutes <= 120; minutes++) {
      const result = resizeEpisode(uneven, minutes);
      expect(boardEpisodeSchema.safeParse(result).success).toBe(true);
      expect(result.parts.map(p => p.title)).toEqual(uneven.parts.map(p => p.title));
      for (let count = 2; count <= maxParts(minutes); count++) {
        const parts = resizeEpisode(uneven, minutes, count).parts;
        expect(parts.reduce((t,p) => t + p.seconds, 0)).toBe(minutes * 60);
        expect(parts.every(p => p.seconds >= 10)).toBe(true);
      }
    }
    expect(splitBoardSeconds(60, 4)).toEqual([15,15,15,15]);
    expect(splitBoardSeconds(120, 7)).toEqual([18,17,17,17,17,17,17]);
    expect(() => splitBoardSeconds(60, 7)).toThrow();
    expect(() => resizeEpisode(episodeFromBrief(brief, 45, 'countdown', 10), 1)).toThrow();
  });

  it('reuses the customer’s edits, even when the brief or format changes', () => {
    const edited = structuredClone(plan);
    edited.parts[0]!.title = 'My opening';
    const next = followBrief(brief, 'Boat\nPlane', edited);
    expect(next.parts[0]!.title).toBe('My opening');
    expect(next.parts[1]!.title).toBe('Plane');
    const sample = withRuntime(withRuntime(draft, next), undefined);
    expect(sample.board.episode).toBeUndefined();
    expect(sample.alternates).toEqual([next]);
    const restored = withRuntime(sample, sample.alternates![0]);
    expect(restored.board.episode).toEqual(next);
    expect(restored.alternates).toEqual([]);
    expect(draftKey('w', 'm', 'id', true)).not.toBe(draftKey('w', 'm', 'id'));
  });

  it('rejects mismatched and malformed outlines, and leaves an incomplete title editable', () => {
    for (const invalid of [{ minutes: 0 }, { minutes: 121 }, { minutes: 2.5 }, { minutes: 12 },
      { structure: 'single' }, { structure: 'other' }, { parts: [] }, { priceCents: 1 },
      { parts: plan.parts.map(p => ({ ...p, title: 'a'.repeat(81) })) },
      { parts: plan.parts.map(p => ({ ...p, synopsis: 'a'.repeat(501) })) },
      { parts: plan.parts.map(p => ({ ...p, targetSeconds: 1800 })) }]) {
      expect(boardEpisodeSchema.safeParse({ ...plan, ...invalid }).success).toBe(false);
    }
    const blank = structuredClone(plan);
    blank.parts[1]!.title = '   ';
    expect(boardIssue({ ...draft.board, episode: blank })?.step).toBe(0);
    expect(quote({ ...withRuntime(draft, blank), requestId }, true, 2)).toBeNull();
  });

  it('shows a visible duration, all four formats, a custom length and story count', () => {
    const html = renderToStaticMarkup(createElement(RuntimePicker, { plan, brief, standard: 2, choose: () => {} }));
    for (const word of ['One story', 'Anthology', 'Chapters', 'Countdown', '30 sec', '2 min', '30 min', '120 min', 'Story count', 'Studio review']) {
      expect(html).toContain(word);
    }
  });
});

describe('customer episode pricing path', () => {
  it('routes by exact episode length, keeps retries stable and sends no inactive configuration or price', () => {
    const custom = { ...withRuntime(draft, plan), requestId };
    expect(quote(custom, false, 2)).toBeNull();
    expect(quote(custom, true, 2)).toMatchObject({ kind: 'EPISODE', targetSeconds: 1800, style: 'Storyboard episode', creative: { board: { episode: plan } } });
    expect(quote(custom, true, 2)).not.toHaveProperty('standard');
    const shorter = resizeEpisode(plan, 2);
    const standard = { ...withRuntime(custom, shorter), requestId };
    expect(quote(standard, true, 2)).toMatchObject({ kind: 'EPISODE', standard: true });
    expect(quote(standard, true, 2)).not.toHaveProperty('targetSeconds');
    const retry = { ...custom, customRequest: true };
    expect(quote(retry, true, 30)).toEqual(quote(custom, true, 2));
    expect(customEpisode({ ...standard, customRequest: false }, 30)).toBe(false);
    const reverted = { ...withRuntime(custom, undefined), requestId };
    expect(quote(reverted, true, 2)).toEqual(quote({ ...draft, requestId }, true));
  });

  it('forces renewed Director approval after a timing change', () => {
    const approved: BoardEpisode = { ...plan };
    const signed = { ...draft, requestId, board: { ...draft.board, mode: 'director' as const, approved: 7, episode: approved } };
    const changed = withRuntime(signed, resizeEpisode(approved, 60));
    expect(changed.board.approved).toBe(0);
    expect(changed.requestId).toBeNull();
    expect(quote({ ...changed, requestId }, true, 2)).toBeNull();
  });
});
