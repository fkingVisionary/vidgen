import type { StageContext } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CHECKPOINT_VERSION, StepCheckpoint } from './checkpoint.ts';

/** A job whose saved progress is `checkpoint`; what the steps save is recorded. `signal`: the job's own stop signal. */
function jobWith(checkpoint: unknown, signal?: AbortSignal) {
  const saved: unknown[] = [];
  const ctx = {
    job: { id: 'job-1', type: 'ANIMATION_RENDER' },
    ...(signal ? { signal } : {}),
    db: {
      job: {
        findUnique: async () => ({ checkpoint }),
        update: async ({ data }: { data: { checkpoint: unknown } }) => {
          saved.push(data.checkpoint);
        },
      },
    },
  } as unknown as StageContext;
  return { ctx, saved };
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
});
