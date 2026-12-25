import type { StageContext } from '@docengine/pipeline';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CHECKPOINT_VERSION, StepCheckpoint } from './checkpoint.ts';

/** A job whose saved progress is `checkpoint`; what the steps save is recorded. `signal`: the job's own stop signal. */
function jobWith(checkpoint: unknown, signal?: AbortSignal) {
  const saved: unknown[] = [];
  /** What each write after the first `ok` meets, once. */
  const faults: { ok: number; err?: Error } = { ok: Infinity };
  /** Writes that do not say that the job saved where it is (updated_at left alone). */
  const quiet: unknown[] = [];
  const ctx = {
    job: { id: 'job-1', type: 'ANIMATION_RENDER' },
    ...(signal ? { signal } : {}),
    db: {
      job: {
        findUnique: async () => ({ checkpoint }),
        update: async ({ data }: { data: { checkpoint: unknown } }) => {
          await Promise.resolve();
          if (faults.err && saved.length >= faults.ok) {
            const err = faults.err;
            delete faults.err;
            throw err;
          }
          saved.push(data.checkpoint);
        },
      },
      $executeRaw: async (sql: TemplateStringsArray, checkpoint: string) => {
        expect(sql.join('?')).not.toContain('updated_at');
        quiet.push(JSON.parse(checkpoint));
      },
    },
  } as unknown as StageContext;
  return { ctx, saved, quiet, faults };
}

const N = z.object({ n: z.number() });
const ORDER = ['a', 'b', 'c', 'd', 'e'] as const;

describe('StepCheckpoint.toCompute', () => {
  it('names the steps a run would compute (every one from the first not saved or no longer valid), changing nothing', async () => {
    const { ctx, saved } = jobWith({ version: CHECKPOINT_VERSION, promptVersion: 'v1', job: 'ANIMATION_RENDER', steps: { a: { n: 1 }, b: { n: 2 }, c: { n: 'three' }, d: { n: 4 } } });
    const steps = new StepCheckpoint(ctx, ORDER, 'v1');
    expect(await steps.load()).toBe(true);
    const all = ORDER.map((step) => ({ step, schema: N }));
    // c no longer validates, so d is computed too although it is saved.
    expect(steps.toCompute(all)).toEqual(['c', 'd', 'e']);
    expect(steps.toCompute(all.slice(0, 2))).toEqual([]);
    expect(saved).toEqual([]);

    // Stepping through does what it said.
    const computed: string[] = [];
    const run = (step: (typeof ORDER)[number]) =>
      steps.step(step, N, async () => {
        computed.push(step);
        return { n: 0 };
      });
    for (const step of ORDER) await run(step);
    expect(computed).toEqual(['c', 'd', 'e']);
    // Once a step has been computed, every later one is.
    expect(steps.toCompute([{ step: 'a', schema: N }])).toEqual(['a']);
  });

  it('names every step of a run that saved nothing', async () => {
    const { ctx } = jobWith(null);
    const steps = new StepCheckpoint(ctx, ORDER, 'v1');
    await steps.load();
    expect(steps.toCompute(ORDER.map((step) => ({ step, schema: N })))).toEqual([...ORDER]);
  });
});

describe('StepCheckpoint.step', () => {
  it('saves nothing a job worked out while it was being stopped: the next run works the step out again', async () => {
    const stop = new AbortController();
    const { ctx, saved } = jobWith(null, stop.signal);
    const steps = new StepCheckpoint(ctx, ORDER, 'v1');
    await steps.load();
    expect(await steps.step('a', N, async () => ({ n: 1 }))).toEqual({ n: 1 });
    expect(saved).toHaveLength(1);

    // The stop cuts the step's model call short, and the step carries on with a stand-in for the answer.
    const standIn = steps.step('b', N, async () => {
      stop.abort(new Error('shutdown'));
      return { n: -1 };
    });
    await expect(standIn).rejects.toThrow('shutdown');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ steps: { a: { n: 1 } } });

    // The next run (the same saved progress, a job that is not being stopped) reuses a and asks b again.
    const next = jobWith(saved[0]);
    const again = new StepCheckpoint(next.ctx, ORDER, 'v1');
    await again.load();
    expect(again.toCompute([{ step: 'a', schema: N }, { step: 'b', schema: N }])).toEqual(['b']);
    expect(await again.step('a', N, async () => ({ n: 0 }))).toEqual({ n: 1 });
    expect(await again.step('b', N, async () => ({ n: 2 }))).toEqual({ n: 2 });
    expect(next.saved).toEqual([expect.objectContaining({ steps: { a: { n: 1 }, b: { n: 2 } } })]);
  });

  it('still hands back a saved step to a job that is being stopped (nothing is worked out or saved)', async () => {
    const stop = new AbortController();
    stop.abort(new Error('shutdown'));
    const { ctx, saved } = jobWith({ version: CHECKPOINT_VERSION, promptVersion: 'v1', job: 'ANIMATION_RENDER', steps: { a: { n: 1 } } }, stop.signal);
    const steps = new StepCheckpoint(ctx, ORDER, 'v1');
    await steps.load();
    expect(await steps.step('a', N, async () => ({ n: 0 }))).toEqual({ n: 1 });
    expect(saved).toEqual([]);
  });
});

describe('StepCheckpoint.leave', () => {
  it('keeps what is no step for the next attempts: no step is dropped for it, and it outlives the next save', async () => {
    const { ctx, saved } = jobWith(null);
    const steps = new StepCheckpoint(ctx, ORDER, 'v1');
    await steps.load();
    await steps.step('a', N, async () => ({ n: 1 }));
    expect(steps.left('b.part', N)).toBeNull();
    await steps.leave('b.part', { n: 2 });
    await steps.leave('b.other', { n: 3 });

    // The next attempt takes up every step it would have, and finds both; one that no longer validates is nothing.
    const next = jobWith(saved.at(-1));
    const again = new StepCheckpoint(next.ctx, ORDER, 'v1');
    expect(await again.load()).toBe(true);
    expect(again.toCompute([{ step: 'a', schema: N }, { step: 'b', schema: N }])).toEqual(['b']);
    expect(again.left('b.part', N)).toEqual({ n: 2 });
    expect(again.left('b.other', N)).toEqual({ n: 3 });
    expect(again.left('b.part', z.object({ m: z.number() }))).toBeNull();
    expect(await again.step('a', N, async () => ({ n: 0 }))).toEqual({ n: 1 });
    await again.step('b', N, async () => ({ n: again.left('b.part', N)!.n + 2 }));
    const left = { 'b.part': { n: 2 }, 'b.other': { n: 3 } };
    expect(next.saved).toEqual([expect.objectContaining({ steps: { a: { n: 1 }, b: { n: 4 } }, left })]);
    expect(again.left('b.part', N)).toEqual({ n: 2 });

    // Another version's is ignored with its steps.
    const other = new StepCheckpoint(jobWith(next.saved[0]).ctx, ORDER, 'v2');
    expect(await other.load()).toBe(false);
    expect(other.left('b.part', N)).toBeNull();
  });

  it('says that the job saved where it is only for work done, not for what may have been charged (KI-970)', async () => {
    const { ctx, saved, quiet } = jobWith(null);
    const steps = new StepCheckpoint(ctx, ORDER, 'v1');
    await steps.leave('unsure', { n: 1 }, { done: false });
    expect(saved).toEqual([]);
    expect(quiet).toEqual([expect.objectContaining({ left: { unsure: { n: 1 } } })]);
    await steps.leave('answers', { n: 2 });
    expect(saved).toEqual([expect.objectContaining({ left: { unsure: { n: 1 }, answers: { n: 2 } } })]);
  });
});

describe('a paid answer is saved though the database is away for a moment (KI-970)', () => {
  it('writes it again after a pause, and never writes an older state over a newer one', async () => {
    vi.useFakeTimers();
    try {
      const { ctx, saved, faults } = jobWith(null);
      const steps = new StepCheckpoint(ctx, ORDER, 'v1');
      await steps.load();
      await steps.step('a', N, async () => ({ n: 1 }));
      faults.ok = 1;
      faults.err = new Error('Connection terminated unexpectedly');
      let asked = 0;
      const b = steps.step('b', N, async () => ({ n: ++asked }));
      // Something else is left while the step's write waits for the database: it does not overtake it.
      await vi.advanceTimersByTimeAsync(10);
      const left = steps.leave('part', { n: 7 });
      expect(saved).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await b).toEqual({ n: 1 });
      await left;
      expect(asked).toBe(1);
      expect(saved.at(-1)).toMatchObject({ steps: { a: { n: 1 }, b: { n: 1 } }, left: { part: { n: 7 } } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives any other error on at once', async () => {
    const { ctx, faults } = jobWith(null);
    faults.ok = 0;
    faults.err = new Error('column "checkpoint" does not exist');
    const steps = new StepCheckpoint(ctx, ORDER, 'v1');
    await expect(steps.step('a', N, async () => ({ n: 1 }))).rejects.toThrow('does not exist');
  });
});
