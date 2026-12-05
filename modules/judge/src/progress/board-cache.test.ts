import { describe, expect, it } from 'vitest';
import { BoardFilmsCache, type BoardFilms, type ProgressDeps } from './loader.ts';

const deps = {} as ProgressDeps;

/** A reader that counts its reads and answers when told to. */
function reader() {
  const pending: ((v: BoardFilms) => void)[] = [];
  let reads = 0;
  return {
    read: () => {
      reads++;
      return new Promise<BoardFilms>((resolve) => pending.push(resolve));
    },
    answer: () => pending.splice(0).forEach((resolve, i) => resolve({ now: new Date(i), films: [] })),
    get reads() {
      return reads;
    },
  };
}

describe("the board's shared reading", () => {
  it('reads once for every caller in flight and within the few seconds after, then again', async () => {
    let now = 0;
    const r = reader();
    const cache = new BoardFilmsCache(3000, () => now, r.read);
    const a = cache.read(deps);
    const b = cache.read(deps);
    expect(a).toBe(b);
    r.answer();
    await a;
    now = 2_999;
    expect(cache.read(deps)).toBe(a);
    expect(r.reads).toBe(1);
    now = 3_000;
    const c = cache.read(deps);
    expect(c).not.toBe(a);
    expect([r.reads, cache.reads]).toEqual([2, 2]);
    r.answer();
    await c;
  });

  it('reads anew after a change (clear), and keeps no failed read', async () => {
    const r = reader();
    const cache = new BoardFilmsCache(60_000, () => 0, r.read);
    const a = cache.read(deps);
    r.answer();
    await a;
    cache.clear();
    expect(cache.read(deps)).not.toBe(a);
    r.answer();

    let fail = true;
    const flaky = new BoardFilmsCache(60_000, () => 0, () => (fail ? Promise.reject(new Error('down')) : Promise.resolve({ now: new Date(0), films: [] })));
    await expect(flaky.read(deps)).rejects.toThrow('down');
    fail = false;
    await expect(flaky.read(deps)).resolves.toMatchObject({ films: [] });
    expect(flaky.reads).toBe(2);
  });

  it('keeps nothing between reads with no time to share (tests), but still shares one in flight', async () => {
    const r = reader();
    const cache = new BoardFilmsCache(0, () => 0, r.read);
    const a = cache.read(deps);
    expect(cache.read(deps)).toBe(a);
    r.answer();
    await a;
    expect(cache.read(deps)).not.toBe(a);
    r.answer();
  });
});
