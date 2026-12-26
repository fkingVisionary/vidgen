import type { OpenEpisodes } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BoardCache } from './board-cache.ts';

/** KI-976: the open episodes' reading, shared as the board's films are (modules/judge/src/progress/board-cache.test.ts). */
describe('the shared reading of the open episodes', () => {
  const channel = { id: 'c1', slug: 'say-what', name: 'Say What?' };
  const none: OpenEpisodes = { read: [], unread: [] };
  const unread: OpenEpisodes = { read: [], unread: [{ id: 'e1', title: 'Tiny causes', href: '/episodes/e1', channel }] };

  it('is read once by those who ask together, and again once it is old', async () => {
    let now = 0;
    const cache = new BoardCache(3_000, () => Promise.resolve({ ...none }), () => now);
    const [a, b] = await Promise.all([cache.episodes(), cache.episodes()]);
    expect(a).toBe(b);
    now = 2_999;
    expect(await cache.episodes()).toBe(a);
    now = 3_000;
    expect(await cache.episodes()).not.toBe(a);
    expect(cache.episodeReads).toBe(2);
  });

  it('is dropped with the films’ by a change made here, also while it is being read', async () => {
    const cache = new BoardCache(60_000, () => Promise.resolve({ ...none }), () => 0);
    const before = cache.episodes();
    cache.clear();
    const after = await cache.episodes();
    expect(after).not.toBe(await before);
    expect(await cache.episodes()).toBe(after);
  });

  it('one that failed, or could not read the episodes, is not kept: the next asks again', async () => {
    const answers: (() => Promise<OpenEpisodes>)[] = [() => Promise.reject(new Error('down')), () => Promise.resolve(unread), () => Promise.resolve(none)];
    const cache = new BoardCache(60_000, () => answers.shift()!(), () => 0);
    await expect(cache.episodes()).rejects.toThrow('down');
    expect(await cache.episodes()).toBe(unread);
    expect(await cache.episodes()).toBe(none);
    expect(await cache.episodes()).toBe(none);
  });
});
