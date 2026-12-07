import type { StageContext } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CHECKPOINT_VERSION, StepCheckpoint } from './checkpoint.ts';

/** A job whose saved progress is `checkpoint`; what the steps save is recorded. */
function jobWith(checkpoint: unknown) {
  const saved: unknown[] = [];
  const ctx = {
    job: { id: 'job-1', type: 'ANIMATION_RENDER' },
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
