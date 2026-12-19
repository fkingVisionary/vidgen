import { afterEach, describe, expect, it, vi } from 'vitest';
import { admissionQueue } from './order-admission.ts';

afterEach(() => vi.useRealTimers());

describe('order admission pressure', () => {
  it('leaves capacity for unrelated traffic and passes the permit on after a failure', async () => {
    const admit = admissionQueue();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started: number[] = [];
    const work = [1, 2, 3, 4].map(n => admit(async () => {
      started.push(n);
      await gate;
      if (n === 1) throw new Error('cancelled');
      return n;
    }));
    expect(started).toEqual([1, 2]);
    release();
    expect((await Promise.allSettled(work)).map(r => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(started).toEqual([1, 2, 3, 4]);
  });

  it('never executes an expired or rejected request after the pool recovers', async () => {
    vi.useFakeTimers();
    const admit = admissionQueue();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const workers = [admit(() => gate), admit(() => gate)];
    const run = vi.fn(async () => true);
    const pending = Promise.allSettled(Array.from({ length: 1024 }, () => admit(run)));
    await expect(admit(run)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await vi.advanceTimersByTimeAsync(30_001);
    expect((await pending).every(p => p.status === 'rejected')).toBe(true);
    release();
    await Promise.all(workers);
    expect(run).not.toHaveBeenCalled();
    expect(await admit(run)).toBe(true);
  });
});
