import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { GAP_READER_TASK, renderSpendOnTask } from './gap-reader.ts';

/**
 * KI-725, SW-065: what the gap reader has spent in a render, read from the cost ledger of a real database (the guard on
 * its share of the render's ceiling counts on it).
 */

const db = useTestDatabase();

describe("the gap reader's spend in a render (real database)", () => {
  it("sums the reader's calls of every job of the render: the vendor's figure where it gave one, else the estimate; no other task's, no other render's", async () => {
    const project = await db.project.create({ data: { slug: 'gap-reader-spend', title: 'Gap reader spend', topic: 'a test film', status: 'SCRIPT_REVIEW' } });
    const job = (type: 'ANIMATION_RENDER' | 'VOICE', input: Record<string, string>) => db.job.create({ data: { projectId: project.id, type, status: 'RUNNING', phaseSeq: 0, input } });
    const first = await job('ANIMATION_RENDER', { renderId: 'render-a' });
    // The same render carried on by a second job (after a restart).
    const second = await job('ANIMATION_RENDER', { renderId: 'render-a' });
    const other = await job('ANIMATION_RENDER', { renderId: 'render-b' });
    const voice = await job('VOICE', { renderId: 'render-a' });
    const call = (jobId: string, task: string | null, cost: { estimatedCostUsd?: number; actualCostUsd?: number }, status: 'SUCCEEDED' | 'FAILED' | 'RUNNING' = 'SUCCEEDED') =>
      db.providerCall.create({ data: { projectId: project.id, jobId, kind: 'AI', provider: 'test', operation: 'generateObject', status, ...(task ? { request: { task, path: 'cast/characters/robber/base.png' } } : {}), ...cost } });

    expect(await renderSpendOnTask(db, 'render-a', GAP_READER_TASK)).toBe(0);
    await call(first.id, GAP_READER_TASK, { estimatedCostUsd: 0.02 });
    await call(first.id, GAP_READER_TASK, { estimatedCostUsd: 0.03, actualCostUsd: 0.025 });
    await call(second.id, GAP_READER_TASK, { estimatedCostUsd: 0.011 });
    // A failed call that was billed counts; one still running has no cost yet.
    await call(second.id, GAP_READER_TASK, { estimatedCostUsd: 0.004 }, 'FAILED');
    await call(second.id, GAP_READER_TASK, {}, 'RUNNING');
    // Not the reader's, not this render's, not a render job's.
    await call(first.id, 'animation.set-surfaces', { estimatedCostUsd: 0.5 });
    await call(first.id, null, { estimatedCostUsd: 0.7 });
    await call(other.id, GAP_READER_TASK, { estimatedCostUsd: 0.9 });
    await call(voice.id, GAP_READER_TASK, { estimatedCostUsd: 1.1 });

    expect(await renderSpendOnTask(db, 'render-a', GAP_READER_TASK)).toBeCloseTo(0.02 + 0.025 + 0.011 + 0.004, 6);
    expect(await renderSpendOnTask(db, 'render-b', GAP_READER_TASK)).toBeCloseTo(0.9, 6);
    expect(await renderSpendOnTask(db, 'render-c', GAP_READER_TASK)).toBe(0);
    expect(await renderSpendOnTask(db, 'render-a', 'animation.set-surfaces')).toBeCloseTo(0.5, 6);
  });
});
