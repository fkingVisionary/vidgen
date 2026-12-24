import type { Job, LanguageVersion, Project } from '@docengine/database';
import { createProviders, ALL_MOCK, type CallMeta } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { BATCH_OPERATION } from './batch.ts';
import { createStageContext } from './context.ts';
import type { StageHandlers } from './handlers.ts';
import { closeInterruptedCalls, INTERRUPTED_CALL_NOTE } from './interrupted-calls.ts';
import { silentLogger } from './logger.ts';
import { memoryDb } from './memory-db.testing.ts';
import { NonRetryableError } from './errors.ts';
import { ProjectService, RENDER_ABANDONED_NOTE, RENDER_UNFINISHED_NOTE } from './project-service.ts';
import type { JobClaim, JobQueue } from './queue.ts';
import { JobRunner, RENDER_STOPPED_NOTE } from './runner.ts';

/**
 * The ledger rows and the render a job leaves behind when it stops without its own code saying how (its worker was
 * replaced, or died): a call recorded as RUNNING before it was made, with no cost; a render recorded as RUNNING.
 */

/** What every sum of the ledger adds up for a row: the vendor's charge, else the estimate, else nothing. */
const spent = (rows: readonly Record<string, unknown>[]) => rows.reduce((sum, r) => sum + Number(r.actualCostUsd ?? r.estimatedCostUsd ?? 0), 0);

const call = (over: Record<string, unknown>) => ({ projectId: 'project-1', jobId: 'job-1', provider: 'fake-ai', operation: 'generateObject', status: 'RUNNING', error: null, estimatedCostUsd: null, actualCostUsd: null, ...over });

describe('closeInterruptedCalls', () => {
  it("closes the job's calls still recorded as on their way, as failed, saying they may have been charged; no cost is made up", async () => {
    const m = memoryDb({
      calls: [
        call({ id: 'open' }),
        // A row that carries a figure keeps it, counted once as it was.
        call({ id: 'open-with-estimate', estimatedCostUsd: 0.25 }),
        // Out with the batch service: still wanted by the job when it carries on.
        call({ id: 'batch', operation: BATCH_OPERATION, providerJobId: 'batch-1' }),
        call({ id: 'answered', status: 'SUCCEEDED', estimatedCostUsd: 0.5 }),
        call({ id: 'failed', status: 'FAILED', error: 'HTTP 500' }),
        call({ id: 'other-job', jobId: 'job-2' }),
      ],
    });
    const before = spent(m.calls);
    expect(await closeInterruptedCalls(m.db, 'job-1')).toBe(2);

    const by = (id: string) => m.calls.find((r) => r.id === id)!;
    expect(by('open')).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE, estimatedCostUsd: null, actualCostUsd: null });
    expect(by('open').completedAt).toBeInstanceOf(Date);
    expect(by('open-with-estimate')).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE, estimatedCostUsd: 0.25 });
    expect(by('batch')).toMatchObject({ status: 'RUNNING', error: null });
    expect(by('answered')).toMatchObject({ status: 'SUCCEEDED', error: null });
    expect(by('failed')).toMatchObject({ status: 'FAILED', error: 'HTTP 500' });
    expect(by('other-job')).toMatchObject({ status: 'RUNNING', error: null });
    // No sum changes: nothing is invented, nothing is counted twice.
    expect(spent(m.calls)).toBe(before);
    expect(INTERRUPTED_CALL_NOTE).toBe('Interrupted: the job stopped before this call was answered. The provider may still have charged for it; if it did, that charge is not counted here.');
    // Closing again finds nothing.
    expect(await closeInterruptedCalls(m.db, 'job-1')).toBe(0);
  });

  it('leaves one row for a call that is answered after all: an attempt still alive writes its answer and cost over the closed row', async () => {
    const m = memoryDb();
    const providers = createProviders(ALL_MOCK);
    const ctx = createStageContext({
      job: { id: 'job-1', projectId: 'project-1', languageVersionId: 'lv-1' } as Job,
      project: { id: 'project-1' } as Project,
      languageVersion: { id: 'lv-1' } as LanguageVersion,
      db: m.db,
      providers,
      logger: silentLogger,
      signal: new AbortController().signal,
    });
    let answer!: (r: { meta: CallMeta }) => void;
    const out = ctx.callProvider('ai', 'generateObject', () => new Promise<{ meta: CallMeta }>((resolve) => (answer = resolve)));
    await new Promise((r) => setTimeout(r, 0));
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]).toMatchObject({ status: 'RUNNING' });

    // The job is claimed again while that attempt's call is still out.
    expect(await closeInterruptedCalls(m.db, 'job-1')).toBe(1);
    expect(m.calls[0]).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE });

    answer({ meta: { provider: 'mock', model: 'm', mock: false, usage: [], actualCostUsd: 0.2 } });
    await out;
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]).toMatchObject({ status: 'SUCCEEDED', error: null, actualCostUsd: 0.2 });
    expect(spent(m.calls)).toBe(0.2);
  });
});

// ── The runner ───────────────────────────────────────────────────────────────

const job = (over: Record<string, unknown>) => ({ id: 'job-1', type: 'RESEARCH', projectId: 'project-1', languageVersionId: 'lv-1', status: 'RUNNING', attempts: 1, maxAttempts: 3, lockedBy: 'worker-1', lockedAt: new Date(), input: {}, ...over });

function runnerOver(m: ReturnType<typeof memoryDb>, o: { claim?: Job | null; abandoned?: JobClaim[]; handlers?: Partial<StageHandlers> }) {
  const queue: JobQueue = {
    name: 'memory',
    notify: async () => {},
    claim: async () => {
      const next = o.claim ?? null;
      o.claim = null;
      return next;
    },
    heartbeat: async () => true,
    findAbandoned: async () => o.abandoned ?? [],
  };
  return new JobRunner({ db: m.db, queue, projects: new ProjectService({ db: m.db }), handlers: (o.handlers ?? {}) as StageHandlers, providers: createProviders(ALL_MOCK), workerId: 'worker-1' });
}

describe('the job runner and what a stopped attempt left behind', () => {
  it('closes the calls an earlier attempt left open before the job runs again, and none of the calls the new attempt makes', async () => {
    const claimed = job({ attempts: 2 });
    const m = memoryDb({ jobs: [claimed], calls: [call({ id: 'left-open' }), call({ id: 'batch', operation: BATCH_OPERATION, providerJobId: 'batch-1' })] });
    const seen: unknown[] = [];
    const runner = runnerOver(m, {
      claim: claimed as unknown as Job,
      handlers: {
        RESEARCH: {
          type: 'RESEARCH',
          mock: false,
          run: async (ctx) => {
            // Closed before the handler runs.
            seen.push(m.calls.find((r) => r.id === 'left-open')!.status);
            await ctx.callProvider('ai', 'generateObject', async () => ({ meta: { provider: 'mock', model: 'm', mock: true, usage: [], actualCostUsd: 0 } }));
            return {};
          },
        },
      },
    });
    expect(await runner.runOnce()).toBe(true);
    expect(seen).toEqual(['FAILED']);
    expect(m.calls.find((r) => r.id === 'left-open')).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE });
    expect(m.calls.find((r) => r.id === 'batch')).toMatchObject({ status: 'RUNNING' });
    expect(m.calls.filter((r) => r.status === 'SUCCEEDED')).toHaveLength(1);
    expect(claimed.status).toBe('SUCCEEDED');
  });

  it("closes the calls of a job it fails for good because its worker stopped answering (that job is never claimed again), and marks the job's render failed", async () => {
    const dead = job({ type: 'ANIMATION_RENDER', attempts: 3, lockedBy: 'worker-gone', lockedAt: new Date(Date.now() - 60 * 60_000), input: { renderId: 'render-1' } });
    const m = memoryDb({
      jobs: [dead],
      calls: [call({ id: 'left-open' })],
      renders: [
        { id: 'render-1', projectId: 'project-1', jobId: 'job-1', status: 'RUNNING', error: null, finishedAt: null },
        // Another job's render, and one this job's own code already closed, are left as they are.
        { id: 'render-2', projectId: 'project-1', jobId: 'job-2', status: 'RUNNING', error: null, finishedAt: null },
      ],
    });
    const runner = runnerOver(m, { abandoned: [dead as unknown as JobClaim] });
    expect(await runner.recoverAbandoned()).toBe(1);

    expect(dead.status).toBe('FAILED');
    expect(m.calls[0]).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE });
    const render = m.renders.find((r) => r.id === 'render-1')!;
    expect(render).toMatchObject({ status: 'FAILED', error: RENDER_ABANDONED_NOTE });
    expect(render.finishedAt).toBeInstanceOf(Date);
    // It names no button and no place: the render's page says once where Retry is.
    expect(RENDER_ABANDONED_NOTE).toBe('The server making this render stopped before it finished, and the render had no tries left. What it has made so far is kept. Retry it: it goes on from where it stopped.');
    expect(m.renders.find((r) => r.id === 'render-2')).toMatchObject({ status: 'RUNNING', error: null });
  });

  it("leaves a render its job's own code closed as that code left it", async () => {
    const dead = job({ type: 'ANIMATION_RENDER', attempts: 3, lockedBy: 'worker-gone', lockedAt: new Date(Date.now() - 60 * 60_000) });
    const m = memoryDb({ jobs: [dead], renders: [{ id: 'render-1', projectId: 'project-1', jobId: 'job-1', status: 'FAILED', error: 'The image provider has no credit left', finishedAt: null }] });
    expect(await runnerOver(m, { abandoned: [dead as unknown as JobClaim] }).recoverAbandoned()).toBe(1);
    expect(m.renders[0]).toMatchObject({ status: 'FAILED', error: 'The image provider has no credit left' });
  });

  it('leaves the render of a job that is tried again as it is', async () => {
    const dead = job({ type: 'ANIMATION_RENDER', attempts: 1, lockedBy: 'worker-gone', lockedAt: new Date(Date.now() - 60 * 60_000) });
    const m = memoryDb({ jobs: [dead], calls: [call({ id: 'left-open' })], renders: [{ id: 'render-1', projectId: 'project-1', jobId: 'job-1', status: 'RUNNING', error: null, finishedAt: null }] });
    // The memory database has no raw SQL: the retry's own UPDATE is answered as done.
    (m.db as unknown as { $executeRaw: unknown }).$executeRaw = async () => 1;
    expect(await runnerOver(m, { abandoned: [dead as unknown as JobClaim] }).recoverAbandoned()).toBe(1);
    expect(m.renders[0]).toMatchObject({ status: 'RUNNING', error: null });
    // Its open calls are closed all the same: the worker that had them out is gone.
    expect(m.calls[0]).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE });
  });

  it("closes a render its job's own code left open when the job fails for good, saying that it stopped", async () => {
    const claimed = job({ type: 'ANIMATION_RENDER' });
    const m = memoryDb({ jobs: [claimed], renders: [{ id: 'render-1', projectId: 'project-1', jobId: 'job-1', status: 'RUNNING', error: null, finishedAt: null }] });
    const runner = runnerOver(m, { claim: claimed as unknown as Job, handlers: { ANIMATION_RENDER: { type: 'ANIMATION_RENDER', mock: false, run: async () => Promise.reject(new NonRetryableError('no storyboard')) } } });
    expect(await runner.runOnce()).toBe(true);
    expect(claimed.status).toBe('FAILED');
    expect(m.renders[0]).toMatchObject({ status: 'FAILED', error: RENDER_UNFINISHED_NOTE });
    expect(RENDER_UNFINISHED_NOTE).toBe('This render stopped before it finished. What it has made so far is kept. Retry it: it goes on from where it stopped.');
  });
});

describe("the job runner and the render of a stopped episode's job", () => {
  /** A render job whose try fails with tries left, having left its row as the render's own code leaves it for the next try. */
  const failingRender = (m: ReturnType<typeof memoryDb>, claimed: Record<string, unknown>) =>
    runnerOver(m, {
      claim: claimed as unknown as Job,
      handlers: {
        ANIMATION_RENDER: {
          type: 'ANIMATION_RENDER',
          mock: false,
          run: async (ctx) => {
            await ctx.db.animationRender.update({ where: { id: 'render-1' }, data: { status: 'QUEUED', error: 'Retrying: Error: transient' } });
            throw new Error('transient');
          },
        },
      },
    });
  const renders = () => [
    { id: 'render-1', projectId: 'project-1', jobId: 'job-1', status: 'RUNNING', error: null, finishedAt: null },
    // Another job's render is left as it is.
    { id: 'render-2', projectId: 'project-1', jobId: 'job-2', status: 'QUEUED', error: 'Retrying: Error: other', finishedAt: null },
  ];

  it.each([
    ['its episode was stopped', { id: 'project-1', kind: 'EPISODE_STORY', archivedAt: null, episode: { status: 'CANCELLED' } }, 'EPISODE_CANCELLED', 'This render was not finished: its episode was stopped while the render was being made.'],
    ['its project was archived', { id: 'project-1', kind: 'EPISODE_STORY', archivedAt: new Date(), episode: { status: 'PRODUCING' } }, 'ARCHIVED', 'This render was not finished: its project was archived while the render was being made.'],
  ] as const)('closes the render when a try fails and is not made again because %s: the row waited for a try nobody would make', async (_why, project, stopped, note) => {
    const claimed = job({ type: 'ANIMATION_RENDER' });
    const m = memoryDb({ jobs: [claimed], renders: renders(), projects: [project] });
    expect(await failingRender(m, claimed).runOnce()).toBe(true);

    expect(claimed).toMatchObject({ status: 'CANCELLED', error: 'Error: transient' });
    const render = m.renders.find((r) => r.id === 'render-1')!;
    expect(render).toMatchObject({ status: 'FAILED', error: note });
    expect(render.error).toBe(RENDER_STOPPED_NOTE[stopped]);
    expect(render.finishedAt).toBeInstanceOf(Date);
    expect(m.renders.find((r) => r.id === 'render-2')).toMatchObject({ status: 'QUEUED', error: 'Retrying: Error: other', finishedAt: null });
    expect(m.events.filter((e) => e.type === 'JOB_CANCELLED')).toHaveLength(1);
  });

  it("leaves the render waiting when the job is tried again: a film's, and a member's whose episode goes on", async () => {
    for (const projects of [[], [{ id: 'project-1', kind: 'EPISODE_STORY', archivedAt: null, episode: { status: 'PRODUCING' } }]]) {
      const claimed = job({ type: 'ANIMATION_RENDER' });
      const m = memoryDb({ jobs: [claimed], renders: renders(), projects });
      // The memory database has no raw SQL: the retry's own UPDATE is answered as done.
      (m.db as unknown as { $executeRaw: unknown }).$executeRaw = async () => 1;
      expect(await failingRender(m, claimed).runOnce()).toBe(true);
      expect(m.renders.find((r) => r.id === 'render-1')).toMatchObject({ status: 'QUEUED', error: 'Retrying: Error: transient', finishedAt: null });
      expect(m.events.map((e) => e.type)).toContain('JOB_RETRY_SCHEDULED');
    }
  });

  it("leaves a render the job's own code closed as that code left it", async () => {
    const claimed = job({ type: 'ANIMATION_RENDER' });
    const m = memoryDb({
      jobs: [claimed],
      renders: [{ id: 'render-1', projectId: 'project-1', jobId: 'job-1', status: 'FAILED', error: 'closed by the render', finishedAt: null }],
      projects: [{ id: 'project-1', kind: 'EPISODE_STORY', archivedAt: null, episode: { status: 'CANCELLED' } }],
    });
    const runner = runnerOver(m, { claim: claimed as unknown as Job, handlers: { ANIMATION_RENDER: { type: 'ANIMATION_RENDER', mock: false, run: async () => Promise.reject(new Error('transient')) } } });
    expect(await runner.runOnce()).toBe(true);
    expect(claimed.status).toBe('CANCELLED');
    expect(m.renders[0]).toMatchObject({ status: 'FAILED', error: 'closed by the render' });
  });
});
