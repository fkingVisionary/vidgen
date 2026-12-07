import type { ModernAnchorsPage, ModernCandidateView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { canUse, drawingLine, headline, lastLine, modernFrom, pickedLine, samplesOf, selected } from './modern-plan.ts';

const sample = (id: string, anchor: 'character' | 'set', over: Partial<ModernCandidateView> = {}): ModernCandidateView => ({ assetId: id, url: `/api/media/${id}`, anchor, label: id, status: 'APPROVED', batch: 'b1', drawnAt: '2026-12-07T01:00:00.000Z', mock: false, chosen: false, ...over });

const page = (over: Partial<ModernAnchorsPage> = {}): ModernAnchorsPage => ({
  channel: { id: 'c1', slug: 'say-what', name: 'Say What?' },
  guideVersion: 13,
  hasAnchors: true,
  recentYears: 50,
  chosen: { character: null, set: null },
  candidates: [],
  drawing: null,
  last: null,
  ...over,
});

describe('the Modern look block (MODERN-1)', () => {
  it('names the year a modern story starts from', () => {
    expect(modernFrom(50, 2026)).toBe(1976);
  });

  it('asks for a draw first, then for a pick, then says what is in use', () => {
    expect(headline(page(), 2026)).toMatch(/Stories from 1976 on need a person and a place .*Draw samples/);
    expect(headline(page({ candidates: [sample('p1', 'character')] }), 2026)).toMatch(/Tap one person and one place/);
    expect(headline(page({ chosen: { character: 'p1', set: 's1' } }), 2026)).toMatch(/Stories from 1976 on are drawn with .* Older stories keep the old look/);
    expect(headline(page({ hasAnchors: false }), 2026)).toMatch(/no look yet/);
  });

  it('lists the one in use first, then the newest', () => {
    const p = page({ candidates: [sample('p2', 'character'), sample('s1', 'set'), sample('p1', 'character', { chosen: true })] });
    expect(samplesOf(p, 'character').map((c) => c.assetId)).toEqual(['p1', 'p2']);
    expect(samplesOf(p, 'set').map((c) => c.assetId)).toEqual(['s1']);
  });

  it('can use a pair only once one of each is picked and it is not the pair in use', () => {
    const p = page({ candidates: [sample('p1', 'character'), sample('s1', 'set')] });
    expect(canUse(p, { character: 'p1', set: null })).toBe(false);
    expect(canUse(p, { character: 'p1', set: 's1' })).toBe(true);
    const inUse = page({ chosen: { character: 'p1', set: 's1' }, candidates: p.candidates });
    expect(selected(inUse, { character: null, set: null })).toEqual({ character: 'p1', set: 's1' });
    expect(canUse(inUse, { character: null, set: null })).toBe(false);
    expect(canUse(inUse, { character: 'p2', set: null })).toBe(true);
  });

  it('says how a draw is going and how the last one went', () => {
    expect(drawingLine(page())).toBeNull();
    expect(drawingLine(page({ drawing: { startedAt: 'x', startedBy: 'owner', done: 2, total: 6 } }))).toBe('Drawing samples: 2 of 6 done…');
    expect(drawingLine(page({ drawing: { startedAt: 'x', startedBy: 'owner', done: 0, total: 0 } }))).toBe('Drawing samples…');
    expect(lastLine(null)).toBeNull();
    const result = { batch: 'b1', kept: [sample('p1', 'character'), sample('s1', 'set')], missed: [{ anchor: 'set' as const, label: 'Street', status: 'REJECTED' as const, reasons: ['text on a sign'] }], spentUsd: 0.04 };
    expect(lastLine({ finishedAt: 'x', error: null, result })).toBe("Kept 2 new samples. 1 wasn't good enough and was left out.");
    expect(lastLine({ finishedAt: 'x', error: null, result: { ...result, kept: [] } })).toBe("No new sample passed the check. 1 wasn't good enough and was left out.");
    expect(lastLine({ finishedAt: 'x', error: 'the server stopped', result: null })).toBe('The last draw stopped: the server stopped');
  });

  it('says where the pick took effect', () => {
    expect(pickedLine(1, 0)).toBe('Saved. 1 story in progress now uses them: make the video again to see them.');
    expect(pickedLine(3, 1)).toBe('Saved. 3 stories in progress and 1 episode now use them: make the video again to see them.');
    expect(pickedLine(0, 0)).toBe('Saved. New stories of today use them.');
  });
});
