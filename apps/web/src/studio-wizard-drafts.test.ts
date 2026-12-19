import { emptyTreatment } from './studio-treatment.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankDirection } from './studio-memory-model.ts';
import { defaultKit, type Draft } from './studio-wizard-data.ts';
import { briefKey, clearBriefDrafts, forgetBrief, latestBriefLink, loadBrief, rememberBrief, snapshot } from './studio-wizard-drafts.ts';

const draft: Draft = {
  kind: 'SAMPLE', brief: 'Train by night', standard: true, minutes: '30', style: '', kit: defaultKit, script: '',
};
const key = briefKey('coast', 'client', 'SAMPLE');
const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal('sessionStorage', {
    get length() { return storage.size; },
    key: (i: number) => [...storage.keys()][i],
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('tab draft recovery', () => {
  it('restores the exact opening and music and drops unknown selections safely', () => {
    const treatment = { ...emptyTreatment, title: 'First light', score: 'piano' as const };
    const value = snapshot({ ...draft, treatment }, 1, null);
    expect(rememberBrief(key, value)).toBe(true);
    expect(loadBrief(key)?.draft.treatment).toEqual(treatment);
    storage.set(key, JSON.stringify({ ...value, draft: { ...draft, treatment: { ...treatment, score: 'other' } } }));
    expect(loadBrief(key)).toBeNull();
  });

  it('separates workspaces, clients, starting format and reused brand, then clears all drafts on sign-out', () => {
    const source = 'house';
    const other = briefKey('coast', 'client', 'EPISODE', source);
    storage.set('unrelated', 'retained');
    expect(rememberBrief(other, snapshot(draft, 2, null))).toBe(true);
    expect(loadBrief(other)?.step).toBe(2);
    for (const k of [key, briefKey('coast', 'client', 'EPISODE'), briefKey('coast', 'client', 'EPISODE', 'boat'),
      briefKey('coast', 'someone', 'EPISODE', source), briefKey('river', 'client', 'EPISODE', source)]) {
      expect(loadBrief(k)).toBeNull();
    }
    const sources = new Set([source]);
    expect(latestBriefLink('coast', 'client', sources)).toBe('/orders?new=EPISODE&kit=house');
    expect(latestBriefLink('coast', 'client', new Set())).toBeNull();
    expect(latestBriefLink('coast', 'someone', sources)).toBeNull();
    expect(latestBriefLink('river', 'client', sources)).toBeNull();
    expect(rememberBrief(briefKey('coast', undefined, 'SAMPLE'), snapshot(draft, 0, null))).toBe(false);
    rememberBrief(key, snapshot(draft, 1, null));
    clearBriefDrafts();
    expect([...storage.entries()]).toEqual([['unrelated', 'retained']]);
  });

  it('resumes incomplete fields but expires after 12 hours and rejects damaged snapshots', () => {
    vi.useFakeTimers();
    const saved = snapshot({ ...draft, kit: { ...draft.kit, color: '#c' } }, 1, null);
    rememberBrief(key, saved);
    vi.advanceTimersByTime(12 * 60 * 60 * 1000 - 1);
    expect(loadBrief(key)).toEqual(saved);
    vi.advanceTimersByTime(1);
    expect(loadBrief(key)).toBeNull();
    expect(storage.size).toBe(0);
    const fresh = snapshot(draft, 0, null);
    for (const broken of ['incomplete', null, { ...fresh, step: 4 }, { ...fresh, requestId: 'not-a-key' },
      { ...fresh, draft: { ...draft, kit: { ...draft.kit, look: 'constructor' } } },
      { ...fresh, draft: { ...draft, brief: 'a'.repeat(5001) } }]) {
      storage.set(key, JSON.stringify(broken));
      expect(loadBrief(key)).toBeNull();
      expect(storage.size).toBe(0);
    }
    storage.set(key, '{');
    expect(loadBrief(key)).toBeNull();
    expect(storage.size).toBe(0);
  });

  it('preserves one request ID across reload and retries, rotating it only when submitted fields change', () => {
    const first = snapshot(draft, 3, null, true);
    expect(first.requestId).toMatch(/^[a-f0-9-]{36}$/);
    rememberBrief(key, first);
    const retry = snapshot({ ...draft, minutes: '50', brief: 'Train by night ' }, 1, loadBrief(key));
    expect(snapshot(retry.draft, 3, retry, true).requestId).toBe(first.requestId);
    for (const edit of [{ script: 'New' }, { brief: 'Different title' }, { standard: false },
      { kind: 'EPISODE' as const }, { kit: { ...draft.kit, tone: 'Warm' } }]) {
      const next = snapshot({ ...draft, ...edit }, 3, retry);
      expect(next.requestId).toBeNull();
      expect(snapshot(next.draft, 3, next, true).requestId).not.toBe(first.requestId);
    }
    const newer = snapshot({ ...draft, brief: 'Updated' }, 3, retry, true);
    rememberBrief(key, newer);
    forgetBrief(key, first.requestId!);
    expect(loadBrief(key)).toEqual(newer);
    forgetBrief(key, newer.requestId!);
    expect(loadBrief(key)).toBeNull();
  });

  it('restores chosen direction and rotates the request only for a changed or removed instruction', () => {
    const direction = { ...blankDirection, visuals: 'Sunrise', avoid: ['Fade to black'] };
    const first = snapshot({ ...draft, direction }, 3, null, true);
    rememberBrief(key, first);
    const restored = loadBrief(key)!;
    expect(restored.draft.direction).toEqual(direction);
    const equivalent = { ...direction, visuals: ' Sunrise ', avoid: ['Fade to black', '', 'fade TO black'] };
    expect(snapshot({ ...draft, direction: equivalent }, 3, restored, true).requestId).toBe(first.requestId);
    for (const changed of [undefined, { ...direction, visuals: 'Dusk' }, { ...direction, avoid: ['Jump cuts'] }]) {
      expect(snapshot({ ...draft, direction: changed }, 3, restored, true).requestId).not.toBe(first.requestId);
    }
    for (const invalid of [null, { ...direction, pace: 'constructor' }, { ...direction, avoid: [false] },
      { ...direction, visuals: 'x'.repeat(501) }, { ...direction, avoid: [' '.repeat(1500)] }]) {
      storage.set(key, JSON.stringify({ ...first, draft: { ...draft, direction: invalid } }));
      expect(loadBrief(key)).toBeNull();
    }
  });

  it('keeps retries safe in memory if session storage is blocked', () => {
    vi.stubGlobal('sessionStorage', undefined);
    const sending = snapshot(draft, 3, null, true);
    expect(rememberBrief(key, sending)).toBe(false);
    expect(loadBrief(key)).toBeNull();
    expect(latestBriefLink('coast', 'client', new Set())).toBeNull();
    expect(snapshot(draft, 3, sending, true).requestId).toBe(sending.requestId);
    expect(clearBriefDrafts).not.toThrow();
  });
});
