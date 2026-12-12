import { describe, expect, it } from 'vitest';
import { eachInPool } from './pool.ts';

/** A piece of work that waits until it is let go, and says how many were in hand at once. */
function gated() {
  const gates: (() => void)[] = [];
  const seen = { started: [] as number[], done: [] as number[], inHand: 0, most: 0 };
  const work = async (item: number) => {
    seen.started.push(item);
    seen.most = Math.max(seen.most, ++seen.inHand);
    await new Promise<void>((resolve) => gates.push(resolve));
    seen.inHand--;
    seen.done.push(item);
  };
  /** Lets go of the work started first that is still waiting. */
  const release = async () => {
    gates.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { work, release, seen, waiting: () => gates.length };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('work done a few at a time', () => {
  it('takes the items in order, never more than its size at once', async () => {
    const g = gated();
    const all = eachInPool([1, 2, 3, 4, 5, 6, 7], 3, g.work);
    await tick();
    expect(g.seen.started).toEqual([1, 2, 3]);
    await g.release();
    expect(g.seen.started).toEqual([1, 2, 3, 4]);
    while (g.waiting()) await g.release();
    await all;
    expect(g.seen.started).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(g.seen.done.slice().sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(g.seen.most).toBe(3);
  });

  it('with a size of one is a plain loop: one after another, ended by the first failure', async () => {
    const order: number[] = [];
    await eachInPool([1, 2, 3], 1, async (n) => {
      order.push(n);
      await tick();
      order.push(-n);
    });
    expect(order).toEqual([1, -1, 2, -2, 3, -3]);
    const tried: number[] = [];
    await expect(
      eachInPool([1, 2, 3, 4], 1, async (n) => {
        tried.push(n);
        if (n === 2) throw new Error('the second could not be fetched');
      }),
    ).rejects.toThrow('the second could not be fetched');
    expect(tried).toEqual([1, 2]);
    // A size under one, or not whole, still works one at a time; nothing to do is no error.
    const one: number[] = [];
    await eachInPool([1, 2], 0, async (n) => void one.push(n));
    await eachInPool([3, 4], 1.9, async (n) => void one.push(n));
    await eachInPool([], 4, async () => void one.push(99));
    expect(one).toEqual([1, 2, 3, 4]);
  });

  it('stops taking items at the first error, finishes what is in hand, and passes that error on', async () => {
    const g = gated();
    const started: number[] = [];
    const all = eachInPool([1, 2, 3, 4, 5, 6], 2, async (n) => {
      started.push(n);
      if (n === 2) {
        await tick();
        throw new Error('the job was interrupted');
      }
      if (n === 3) throw new Error('a later failure');
      await g.work(n);
    });
    const outcome = all.then(
      () => 'finished',
      (err: Error) => err.message,
    );
    await tick();
    await tick();
    // 1 and 2 were taken; 2 failed: nothing after it is started, though 1 is still in hand.
    expect(started).toEqual([1, 2]);
    expect(g.seen.done).toEqual([]);
    await g.release();
    expect(await outcome).toBe('the job was interrupted');
    expect(started).toEqual([1, 2]);
    expect(g.seen.done).toEqual([1]);
  });

  it('tells each piece of work its place in the list', async () => {
    const places: [string, number][] = [];
    await eachInPool(['a', 'b', 'c'], 2, async (item, index) => void places.push([item, index]));
    expect(places.sort()).toEqual([['a', 0], ['b', 1], ['c', 2]]);
  });
});
