import type { JobType, ProjectStatus } from '@docengine/core';
import { ALL_MOCK, ProviderError, createProviders } from '@docengine/providers';
import { describe, expect, it, vi } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { partSaved } from './attempt.ts';
import { BATCH_OPERATION } from './batch.ts';
import type { StageContext } from './context.ts';
import { NonRetryableError } from './errors.ts';
import type { StageHandler, StageHandlers } from './handlers.ts';
import { INTERRUPTED_CALL_NOTE } from './interrupted-calls.ts';
import { ProjectService, RENDER_ABANDONED_NOTE } from './project-service.ts';
import { PostgresJobQueue, giveTryBack } from './queue.ts';
import { JobRunner, isRetryable, retryDelayMs, type JobRunnerOptions } from './runner.ts';
import { createMockStageHandlers } from './stages/mock-stages.ts';

const db = useTestDatabase();

function setup(overrides: Partial<StageHandlers> = {}, runnerOpts: Partial<JobRunnerOptions> = {}) {
  const projects = new ProjectService({ db });
  const queue = new PostgresJobQueue(db);
  const runner = new JobRunner({
    db,
    queue,
    projects,
    handlers: { ...createMockStageHandlers(), ...overrides },
    providers: createProviders(ALL_MOCK),
    retryBaseDelayMs: 0, // retries are immediately claimable in tests
    ...runnerOpts,
  });
  return { projects, queue, runner };
}

/** Takes the queued job, again if need be: a claim passes over a row that a heartbeat still on its way holds. */
const runNext = (runner: JobRunner) =>
  vi.waitFor(async () => expect(await runner.runOnce()).toBe(true), { timeout: 5_000, interval: 5 });

const statusOf = async (id: string) => (await db.project.findUniqueOrThrow({ where: { id } })).status;

describe('mocked pipeline, end to end', () => {
  it('moves a project from IDEA to APPROVED with MOCK jobs and human approvals, but never fakes PUBLISHED', async () => {
    const { projects, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    const visited: ProjectStatus[] = [];

    const run = async (type: JobType) => {
      await projects.enqueueJob(p.id, { type }, 'test');
      expect(await runner.drain()).toBe(1);
      visited.push(await statusOf(p.id));
    };
    const approve = async (gate: Parameters<typeof projects.recordApproval>[1]['gate']) => {
      await projects.recordApproval(p.id, { gate, decision: 'APPROVED', notes: 'looks good' }, 'test');
      visited.push(await statusOf(p.id));
    };

    await run('RESEARCH');
    await approve('RESEARCH');
    await run('STORY_MINING');
    await run('STORY_ARCHITECTURE');
    await approve('STORY');
    await run('SCRIPT');
    await approve('SCRIPT');
    await run('VOICE');
    await approve('VOICE');
    await run('VISUAL_PLAN');
    await approve('STORYBOARD');
    expect(await db.job.count({ where: { projectId: p.id, status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0); // an approved storyboard starts nothing
    await run('VISUAL_GENERATION');
    expect(await statusOf(p.id)).toBe('VISUAL_GENERATING'); // waits for the parallel INFOGRAPHIC job
    await run('INFOGRAPHIC');
    await approve('VISUAL_ASSETS');
    await run('EDIT');
    await run('RENDER');
    await run('QA');
    await approve('FINAL_VIDEO');
    await run('PUBLISH');

    expect(visited).toEqual([
      'RESEARCH_REVIEW',
      'RESEARCH_COMPLETE',
      'STORY_SELECTION', // mining done; the editor curates the candidates
      'STORY_REVIEW',
      'STORY_APPROVED',
      'SCRIPT_REVIEW', // enqueueing SCRIPT starts SCRIPT_DRAFT; the job completes it
      'SCRIPT_APPROVED',
      'VOICE_REVIEW', // narration generated; a human approves the assembled narration
      'VOICE_COMPLETE',
      'STORYBOARD_REVIEW',
      'STORYBOARD_APPROVED', // a milestone: visual generation is started by a person
      'VISUAL_GENERATING', // enqueueing VISUAL_GENERATION starts it
      'VISUAL_REVIEW',
      'EDITING',
      'RENDERING',
      'QA',
      'QA', // QA job done; waiting for the human
      'APPROVED',
      'APPROVED', // a MOCK publish must not mark the project PUBLISHED
    ]);

    const jobs = await db.job.findMany({ where: { projectId: p.id } });
    expect(jobs).toHaveLength(12);
    expect(jobs.every((j) => j.status === 'SUCCEEDED' && j.isMock && j.attempts === 1)).toBe(true);
    const publish = jobs.find((j) => j.type === 'PUBLISH')!;
    expect(publish.result).toMatchObject({ mock: true, published: false, state: 'NOT_PUBLISHED' });
    expect(await db.projectEvent.count({ where: { projectId: p.id, type: 'PHASE_BLOCKED_MOCK' } })).toBe(1);

    // Every provider call is in the ledger, flagged MOCK, at $0.
    const calls = await db.providerCall.findMany({ where: { projectId: p.id } });
    expect(calls.length).toBeGreaterThanOrEqual(8);
    expect(calls.every((c) => c.isMock && c.status === 'SUCCEEDED' && c.durationMs !== null)).toBe(true);
    expect(calls.every((c) => c.estimatedCostUsd?.toNumber() === 0)).toBe(true);
    expect(calls.find((c) => c.operation === 'createImage')?.providerJobId).toMatch(/^mock-image-/);

    // Approvals were recorded with the status they were made in.
    const approvals = await db.approval.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'asc' } });
    expect(approvals.map((a) => `${a.gate}@${a.projectStatus}`)).toEqual([
      'RESEARCH@RESEARCH_REVIEW',
      'STORY@STORY_REVIEW',
      'SCRIPT@SCRIPT_REVIEW',
      'VOICE@VOICE_REVIEW',
      'STORYBOARD@STORYBOARD_REVIEW',
      'VISUAL_ASSETS@VISUAL_REVIEW',
      'FINAL_VIDEO@QA',
    ]);
  });

  it('refuses final approval before the QA job has run', async () => {
    const { projects, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    await db.project.update({ where: { id: p.id }, data: { status: 'RENDERING' } });
    await projects.enqueueJob(p.id, { type: 'RENDER' }, 'test');
    await runner.drain();
    expect(await statusOf(p.id)).toBe('QA');
    await expect(projects.recordApproval(p.id, { gate: 'FINAL_VIDEO', decision: 'APPROVED' }, 'test')).rejects.toThrow(/must succeed first/);
  });
});

describe('failures and retries', () => {
  const flaky = (failures: number, err: () => Error = () => new Error('transient')): StageHandler & { calls: number } => {
    const h = {
      type: 'RESEARCH' as const,
      mock: true,
      calls: 0,
      async run() {
        h.calls++;
        if (h.calls <= failures) throw err();
        return { ok: true };
      },
    };
    return h;
  };

  it('retries a transient failure and then succeeds', async () => {
    const handler = flaky(1);
    const { projects, runner } = setup({ RESEARCH: handler });
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await runner.drain();
    expect(handler.calls).toBe(2);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'SUCCEEDED', attempts: 2, error: null });
    expect(await statusOf(p.id)).toBe('RESEARCH_REVIEW');
    expect(await db.projectEvent.count({ where: { jobId: job.id, type: 'JOB_RETRY_SCHEDULED' } })).toBe(1);
  });

  it('fails the project after the last attempt, then recovers through a retry', async () => {
    const handler = flaky(3);
    const { projects, runner } = setup({ RESEARCH: handler });
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await runner.drain();
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect(await db.project.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'FAILED', failedFromStatus: 'RESEARCHING' });

    const retry = await projects.retryJob(job.id, 'test');
    expect(await db.project.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'RESEARCHING', failedFromStatus: null });
    await runner.drain();
    expect(await db.job.findUniqueOrThrow({ where: { id: retry.id } })).toMatchObject({ status: 'SUCCEEDED' });
    expect(await statusOf(p.id)).toBe('RESEARCH_REVIEW');
  });

  it('does not retry non-retryable errors', async () => {
    const handler = flaky(5, () => new NonRetryableError('bad input'));
    const { projects, runner } = setup({ RESEARCH: handler });
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await runner.drain();
    expect(handler.calls).toBe(1);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'FAILED', attempts: 1, error: 'NonRetryableError: bad input' });
  });

  it('ignores a job that finishes after the project was rewound', async () => {
    const { projects, queue, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    const claimed = await queue.claim('other-worker');
    // While the job is "running", a human rewinds the project.
    await projects.rewind(p.id, { to: 'IDEA', reason: 'changed topic' }, 'test');
    await db.$transaction((tx) => projects.onJobSucceeded(tx, { ...claimed!, status: 'SUCCEEDED' }));
    expect(await statusOf(p.id)).toBe('IDEA');
    expect(await db.projectEvent.count({ where: { projectId: p.id, type: 'JOB_IGNORED_STALE' } })).toBe(1);
    expect(runner).toBeDefined();
  });
});

describe('queue mechanics', () => {
  it('never hands the same job to two workers (FOR UPDATE SKIP LOCKED)', async () => {
    const { projects } = setup();
    const ids = [];
    for (let i = 0; i < 6; i++) {
      const p = await projects.createProject({ ...tulipInput, title: `Project ${i}` }, 'test');
      ids.push((await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test')).id);
    }
    const executed: string[] = [];
    const recording: StageHandler = { type: 'RESEARCH', mock: true, run: async (ctx) => (executed.push(ctx.job.id), {}) };
    const a = setup({ RESEARCH: recording }, { workerId: 'worker-a' }).runner;
    const b = setup({ RESEARCH: recording }, { workerId: 'worker-b' }).runner;
    const [na, nb] = await Promise.all([a.drain(), b.drain()]);
    expect(na + nb).toBe(6);
    expect(executed.sort()).toEqual(ids.sort());
  });

  it('recovers a job whose worker died', async () => {
    const { projects, queue, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await queue.claim('dead-worker');
    await db.$executeRaw`UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = ${job.id}::uuid`;
    expect(await runner.recoverAbandoned()).toBe(1);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'QUEUED', lockedBy: null });
    await runner.drain();
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
  });

  it('leaves a renewed heartbeat or another attempt alone, even if a scan already found the expired lock', async () => {
    const settled = vi.fn(async () => {});
    const { projects, queue, runner } = setup({}, { onJobSettled: settled });
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await queue.claim('same-host');
    await db.$executeRaw`UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = ${job.id}::uuid`;
    const snapshot = await queue.findAbandoned(60_000);
    expect(snapshot).toHaveLength(1);
    vi.spyOn(queue, 'findAbandoned').mockResolvedValue(snapshot);
    expect(await queue.heartbeat(job.id, 'same-host', 1)).toBe(true);
    expect(await runner.recoverAbandoned()).toBe(0);
    // Even if the worker id and timestamp repeat, the attempt distinguishes the new claim.
    await db.job.update({ where: { id: job.id }, data: { attempts: 2, lockedAt: snapshot[0]!.lockedAt } });
    expect(await queue.heartbeat(job.id, 'same-host', 1)).toBe(false);
    expect(await runner.recoverAbandoned()).toBe(0);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'RUNNING', attempts: 2, lockedBy: 'same-host' });
    expect(await db.projectEvent.count({ where: { jobId: job.id, type: 'JOB_RETRY_SCHEDULED' } })).toBe(0);
    expect(settled).not.toHaveBeenCalled();
  });

  it('settles a lost last attempt exactly once across simultaneous worker sweeps', async () => {
    const settled = vi.fn(async () => {});
    const a = setup({}, { workerId: 'a', onJobSettled: settled });
    const b = setup({}, { workerId: 'b', onJobSettled: settled });
    const p = await a.projects.createProject(tulipInput, 'test');
    const job = await a.projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await a.queue.claim('dead-worker');
    await db.$executeRaw`UPDATE jobs SET attempts = max_attempts, locked_at = now() - interval '1 hour' WHERE id = ${job.id}::uuid`;
    const snapshot = await a.queue.findAbandoned(60_000);
    for (const { queue } of [a, b]) vi.spyOn(queue, 'findAbandoned').mockResolvedValue(snapshot);
    const one = a.runner.recoverAbandoned();
    expect(a.runner.recoverAbandoned()).toBe(one);
    expect((await Promise.all([one, b.runner.recoverAbandoned()])).sort()).toEqual([0, 1]);
    expect(await db.projectEvent.count({ where: { jobId: job.id, type: 'JOB_FAILED' } })).toBe(1);
    expect(settled).toHaveBeenCalledOnce();
  });

  it('recovers another worker’s abandoned claim while its only job slot is busy', async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const blocking: StageHandler = {
      type: 'RESEARCH', mock: true,
      run: (ctx) => new Promise((_, reject) => {
        ctx.signal.addEventListener('abort', () => reject(new Error('stopped')));
        started();
      }),
    };
    const { projects, queue, runner } = setup({ RESEARCH: blocking }, { lockTimeoutMs: 750 });
    const first = await projects.createProject(tulipInput, 'test');
    const lost = await projects.enqueueJob(first.id, { type: 'RESEARCH' }, 'test');
    await queue.claim('dead-worker');
    const second = await projects.createProject({ ...tulipInput, title: 'Long render' }, 'test');
    const busy = await projects.enqueueJob(second.id, { type: 'RESEARCH' }, 'test');
    runner.start();
    try {
      await running;
      await db.$executeRaw`UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = ${lost.id}::uuid`;
      await vi.waitFor(async () => {
        expect(await db.job.findUniqueOrThrow({ where: { id: lost.id } })).toMatchObject({ status: 'QUEUED', attempts: 1 });
      }, { timeout: 5_000 });
      expect(await db.job.findUniqueOrThrow({ where: { id: busy.id } })).toMatchObject({ status: 'RUNNING', attempts: 1 });
    } finally {
      await runner.stop();
    }
  });

  it('returns an interrupted job to the queue on shutdown without using an attempt, in its place (KI-513)', async () => {
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    const blocking: StageHandler = {
      type: 'RESEARCH',
      mock: true,
      run: (ctx) =>
        new Promise((_, reject) => {
          started();
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    };
    const { projects, runner } = setup({ RESEARCH: blocking });
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    const queuedAt = (await db.job.findUniqueOrThrow({ where: { id: job.id } })).runAfter;
    runner.start();
    await startedP;
    await runner.stop();
    const released = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(released).toMatchObject({ status: 'QUEUED', attempts: 0, lockedBy: null });
    // KI-513: it keeps its place, ahead of the jobs queued while it ran.
    expect(released.runAfter.getTime()).toBe(queuedAt.getTime());
  });
});

describe('what a stopped attempt left behind (the ledger rows and the render row, in the real tables)', () => {
  const callRow = (projectId: string, jobId: string, over: Record<string, unknown> = {}) =>
    db.providerCall.create({ data: { projectId, jobId, kind: 'AI', provider: 'mock-ai', operation: 'generateObject', status: 'RUNNING', ...over } });
  const callOf = (id: string) => db.providerCall.findUniqueOrThrow({ where: { id } });

  it('closes the calls a dead worker left open when its job is taken back, never a batch still out or a call already answered', async () => {
    const { projects, queue, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await queue.claim('dead-worker');
    const open = await callRow(p.id, job.id);
    const estimated = await callRow(p.id, job.id, { estimatedCostUsd: 0.25 });
    const batch = await callRow(p.id, job.id, { operation: BATCH_OPERATION, providerJobId: 'batch-1' });
    const answered = await callRow(p.id, job.id, { status: 'SUCCEEDED', estimatedCostUsd: 0.5, completedAt: new Date() });
    const other = await projects.createProject({ ...tulipInput, title: 'Another film' }, 'test');
    const otherJob = await db.job.create({ data: { projectId: other.id, type: 'RESEARCH', status: 'SUCCEEDED', phaseSeq: 0 } });
    const elsewhere = await callRow(other.id, otherJob.id);
    const spent = async () => Number((await db.$queryRaw<{ spent: string | null }[]>`SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd))::text AS spent FROM provider_calls`)[0]!.spent ?? 0);
    const before = await spent();

    await db.$executeRaw`UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = ${job.id}::uuid`;
    expect(await runner.recoverAbandoned()).toBe(1);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'QUEUED', lockedBy: null });

    expect(await callOf(open.id)).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE, estimatedCostUsd: null, actualCostUsd: null, completedAt: expect.any(Date) });
    expect((await callOf(estimated.id)).estimatedCostUsd?.toNumber()).toBe(0.25);
    expect(await callOf(estimated.id)).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE });
    expect(await callOf(batch.id)).toMatchObject({ status: 'RUNNING', error: null, completedAt: null });
    expect(await callOf(answered.id)).toMatchObject({ status: 'SUCCEEDED', error: null });
    expect(await callOf(elsewhere.id)).toMatchObject({ status: 'RUNNING', error: null });
    // No sum changed: no cost is made up for a call nobody saw answered.
    expect(await spent()).toBe(before);
  });

  it('closes the calls an earlier try left open before the job runs again (a try released by a shutdown)', async () => {
    const seen: string[] = [];
    let left = '';
    const handler: StageHandler = { type: 'RESEARCH', mock: true, run: async () => (seen.push((await callOf(left)).status), {}) };
    const { projects, runner } = setup({ RESEARCH: handler });
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    left = (await callRow(p.id, job.id)).id;
    await runner.drain();
    expect(seen).toEqual(['FAILED']);
    expect(await callOf(left)).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'SUCCEEDED' });
  });

  it("fails for good a render whose worker died on its last try: its row is closed saying so, and its open calls with it", async () => {
    const { projects, queue, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1 } });
    const job = await db.job.create({ data: { projectId: p.id, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 0 } });
    const renderRow = (over: Record<string, unknown>) => db.animationRender.create({ data: { projectId: p.id, storyboardId: board.id, storyboardVersion: 1, maxCostUsd: 1, ...over } });
    const running = await renderRow({ status: 'RUNNING', jobId: job.id });
    // A render no job is making, and one its job's own code closed, are left as they are.
    const unowned = await renderRow({ status: 'RUNNING' });
    const closed = await renderRow({ status: 'FAILED', jobId: job.id, error: 'closed by the render' });
    expect(await queue.claim('dead-worker')).toMatchObject({ id: job.id });
    const open = await callRow(p.id, job.id);
    await db.$executeRaw`UPDATE jobs SET attempts = max_attempts, locked_at = now() - interval '1 hour' WHERE id = ${job.id}::uuid`;
    expect(await runner.recoverAbandoned()).toBe(1);

    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'FAILED', lockedBy: null });
    const row = await db.animationRender.findUniqueOrThrow({ where: { id: running.id } });
    expect(row).toMatchObject({ status: 'FAILED', error: RENDER_ABANDONED_NOTE, finishedAt: expect.any(Date) });
    expect(row.error).toBe('The server making this render stopped before it finished, and the render had no tries left. What it has made so far is kept. Retry it: it goes on from where it stopped.');
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: unowned.id } })).toMatchObject({ status: 'RUNNING', error: null, finishedAt: null });
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: closed.id } })).toMatchObject({ status: 'FAILED', error: 'closed by the render' });
    expect(await callOf(open.id)).toMatchObject({ status: 'FAILED', error: INTERRUPTED_CALL_NOTE });
    // A render is a side job: its failure leaves the project where it is.
    expect(await statusOf(p.id)).toBe('IDEA');
  });
});

describe('a service that is down is waited for (KI-970)', () => {
  /** A job whose first tries fail with these errors, run once each time it is asked. */
  const failing = (...errors: Error[]) => trying(errors.map((err) => ({ err })));

  /** The same, where a try may first get something done and have its try given back. */
  async function trying(outcomes: { err: Error; worked?: boolean }[]) {
    const tries = [...outcomes];
    const handler: StageHandler = {
      type: 'RESEARCH', mock: true,
      run: async (ctx) => {
        const now = tries.shift();
        if (!now) return {};
        if (now.worked) {
          const claimed = ctx.job.maxAttempts;
          partSaved();
          await vi.waitFor(() => expect(ctx.job.maxAttempts).toBe(claimed + 1), { timeout: 5_000 });
        }
        throw now.err;
      },
    };
    // The waits of the real runner; what a try got done counts at once, not after ten minutes.
    const opts = { retryBaseDelayMs: undefined, heartbeatIntervalMs: 10, progressAfterMs: 0 };
    const { projects, runner } = setup({ RESEARCH: handler }, opts);
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    /** Runs the job's next try now, whatever it waits for, and tells what it waits for after it. */
    const next = async () => {
      await db.$executeRaw`UPDATE jobs SET run_after = now() WHERE id = ${job.id}::uuid`;
      await runNext(runner);
      const [row] = await db.$queryRaw<{ status: string; seconds: number }[]>`
        SELECT status::text AS status, extract(epoch FROM run_after - updated_at)::float8 AS seconds FROM jobs WHERE id = ${job.id}::uuid`;
      const event = await db.projectEvent.findFirst({ where: { jobId: job.id }, orderBy: { createdAt: 'desc' } });
      return { status: row!.status, seconds: Math.round(row!.seconds), event: event!.message, data: event!.data };
    };
    return { job, next, runner };
  }

  it('is queued again a minute after a 503, then five, and the event says what is down and when the next try is', async () => {
    const down = () => new ProviderError('mock', 'research.plan: HTTP 503: overloaded', true, { status: 503 });
    const { job, next, runner } = await failing(down(), down());
    expect(await next()).toEqual({
      status: 'QUEUED', seconds: 60,
      event: 'The mock service is having trouble (HTTP 503). This step is tried again in a minute; what is already saved is kept. (RESEARCH attempt 1/3: ProviderError: [mock] research.plan: HTTP 503: overloaded)',
      data: expect.objectContaining({ attempt: 1, delayMs: 60_000, serviceDown: 'The mock service is having trouble (HTTP 503)' }),
    });
    // The pages show the first line of it while it waits; the error itself is kept below.
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).error).toBe(
      'The mock service is having trouble (HTTP 503). This step is tried again by itself; what is already saved is kept.\n'
      + 'ProviderError: [mock] research.plan: HTTP 503: overloaded',
    );
    expect(await runner.runOnce()).toBe(false); // it waits
    expect(await next()).toMatchObject({ status: 'QUEUED', seconds: 300, event: expect.stringContaining('tried again in 5 minutes') });
    expect(await next()).toMatchObject({ status: 'SUCCEEDED' });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ attempts: 3, maxAttempts: 3, error: null });
  });

  it("keeps the short waits for a job's own error, and a database that did not answer is a service too", async () => {
    const { job, next } = await failing(new Error('cannot read it'), new Error('Connection terminated unexpectedly'));
    expect(await next()).toMatchObject({ seconds: 5, event: 'RESEARCH attempt 1/3 failed; retrying in 5s: Error: cannot read it' });
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).error).toBe('Error: cannot read it');
    expect(await next()).toMatchObject({ seconds: 300, event: expect.stringMatching(/^The database did not answer\. This step is tried again in 5 minutes/) });
  });

  it('goes by the failures in a row since something got done, not by the tries ever made', async () => {
    const err = new ProviderError('mock', 'GET a: HTTP 503', true, { status: 503 });
    const { job, next } = await trying([
      // Three tries that worked for a while and met a short fault each: each is the first of its own.
      { err, worked: true }, { err, worked: true }, { err, worked: true },
      // Then the service stays down.
      { err }, { err },
    ]);
    const waits: number[] = [];
    for (let n = 0; n < 5; n++) waits.push((await next()).seconds / 60);
    expect(waits).toEqual([1, 1, 1, 5, 15]);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ attempts: 5, maxAttempts: 6 });
  });

  it('is five minutes at the least before the last try, though the one before it got something done', async () => {
    const err = new ProviderError('mock', 'GET a: HTTP 503', true, { status: 503 });
    const { next } = await trying([{ err }, { err }, { err, worked: true }, { err }]);
    expect([await next(), await next(), await next()].map((r) => r.seconds / 60)).toEqual([1, 5, 5]);
    expect(await next()).toMatchObject({ status: 'FAILED' });
  });

  it('is given up after its tries all the same, when nothing got done in them', async () => {
    const down = () => new ProviderError('mock', 'GET a: HTTP 500', true, { status: 500 });
    const { job, next } = await failing(down(), down(), down());
    await next();
    await next();
    expect(await next()).toMatchObject({ status: 'FAILED' });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ attempts: 3, maxAttempts: 3 });
  });
});

describe('an attempt that got something done gets its try back (KI-970)', () => {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** A runner that looks every few ms, and for which any time is long enough unless told. */
  const quick = { heartbeatIntervalMs: 10, progressAfterMs: 0 };

  async function drained(run: StageHandler['run'], opts: Partial<JobRunnerOptions> = quick) {
    const tries: string[] = [];
    const handler: StageHandler = {
      type: 'RESEARCH', mock: true,
      run: async (ctx) => {
        try {
          return await run(ctx);
        } finally {
          // What the stage itself reads to tell whether this was its last try.
          tries.push(`${ctx.job.attempts}/${ctx.job.maxAttempts}`);
        }
      },
    };
    const { projects, runner } = setup({ RESEARCH: handler }, opts);
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    const row = () => db.job.findUniqueOrThrow({ where: { id: job.id } });
    while ((await row()).status === 'QUEUED') await runNext(runner);
    return { tries, job: await row() };
  }

  /** One MOCK call that succeeds. */
  const search = (ctx: StageContext) =>
    ctx.callProvider('research', 'search', () => ctx.providers.research.search({ query: 'tulips', maxResults: 1 }));

  it('has one more each time, seen by the stage as it runs, and never more than eight in all', async () => {
    const { tries, job } = await drained(async (ctx) => {
      const claimed = ctx.job.maxAttempts;
      partSaved();
      if (claimed < 8) await vi.waitFor(() => expect(ctx.job.maxAttempts).toBe(claimed + 1), { timeout: 5_000 });
      else await pause(100);
      throw new Error('the same thing again');
    });
    expect(tries).toEqual(['1/4', '2/5', '3/6', '4/7', '5/8', '6/8', '7/8', '8/8']);
    expect(job).toMatchObject({ status: 'FAILED', attempts: 8, maxAttempts: 8 });
  });

  it('has no more when nothing got done, nor when it got something done but did not run for long', async () => {
    const idle = await drained(async () => {
      await pause(100);
      throw new Error('the same thing again');
    });
    expect(idle.tries).toEqual(['1/3', '2/3', '3/3']);
    expect(idle.job).toMatchObject({ status: 'FAILED', attempts: 3, maxAttempts: 3 });

    // Nor for a call it paid for alone: what came of it was kept nowhere, and the next try pays for it again.
    const paid = await drained(async (ctx) => {
      await search(ctx);
      await pause(100);
      throw new Error('the same thing again');
    });
    expect(paid.tries).toEqual(['1/3', '2/3', '3/3']);

    const short = await drained(async () => {
      partSaved();
      await pause(100);
      throw new Error('the same thing again');
    }, { heartbeatIntervalMs: 10 });
    expect(short.tries).toEqual(['1/3', '2/3', '3/3']);
  });

  it('counts a place saved since the attempt began, not one saved by an earlier attempt', async () => {
    const { tries } = await drained(async (ctx) => {
      if (ctx.job.attempts === 1) await db.job.update({ where: { id: ctx.job.id }, data: { checkpoint: { step: 1 } } });
      await pause(150);
      throw new Error('the same thing again');
    });
    expect(tries).toEqual(['1/4', '2/4', '3/4', '4/4']);
  });

  it('counts a part of the work stored in this attempt, which nothing in the database shows', async () => {
    const { tries } = await drained(async (ctx) => {
      if (ctx.job.attempts === 1) partSaved();
      await pause(150);
      throw new Error('the same thing again');
    });
    expect(tries).toEqual(['1/4', '2/4', '3/4', '4/4']);
  });

  it('changes nothing once another worker has the job, and gives one try however often it is asked', async () => {
    const { projects, queue } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    const claim = (await queue.claim('worker-a'))!;
    await db.job.update({ where: { id: claim.id }, data: { checkpoint: { step: 1 } } });
    const row = () => db.job.findUniqueOrThrow({ where: { id: claim.id } });
    const saved = await row();

    expect(await giveTryBack(db, { ...claim, lockedBy: 'worker-b' }, 3, 0)).toBe(false);
    expect(await giveTryBack(db, { ...claim, attempts: 2 }, 3, 0)).toBe(false);
    expect(await giveTryBack(db, claim, 3, 10 * 60_000)).toBe(false); // too soon
    expect(await row()).toEqual(saved);

    expect(await giveTryBack(db, claim, 3, 0)).toBe(true);
    expect(await giveTryBack(db, claim, 3, 0)).toBe(true);
    // updated_at says when the job last saved where it is: this is no such thing.
    expect(await row()).toEqual({ ...saved, maxAttempts: 4 });

    await db.job.update({ where: { id: claim.id }, data: { status: 'QUEUED' } });
    expect(await giveTryBack(db, claim, 4, 0)).toBe(false);
  });

  it('hands the try back whole when a restart stops the attempt: it has the tries it had before', async () => {
    let credited!: () => void;
    const waits = new Promise<void>((resolve) => (credited = resolve));
    const handler: StageHandler = {
      type: 'RESEARCH', mock: true,
      run: async (ctx) => {
        partSaved();
        await vi.waitFor(() => expect(ctx.job.maxAttempts).toBe(4), { timeout: 5_000 });
        credited();
        return new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      },
    };
    const { projects, runner } = setup({ RESEARCH: handler }, quick);
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    runner.start();
    await waits;
    await runner.stop();
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'QUEUED', attempts: 0, maxAttempts: 3 });
  });
});

describe('the outcome of a job outlives a dropped connection (KI-970)', () => {
  /** The database: the runner's first transaction is saved but its answer lost. `limits`: those each was given. */
  const answerLost = (limits: unknown[] = []) => {
    let lost = false;
    const $transaction = async (...args: Parameters<typeof db.$transaction>) => {
      limits.push(args[1]);
      const answer = await db.$transaction(...args);
      if (lost) return answer;
      lost = true;
      throw new Error('Connection terminated unexpectedly');
    };
    return new Proxy(db, { get: (target, key) => (key === '$transaction' ? $transaction : Reflect.get(target, key)) });
  };
  const queued = async (projects: ProjectService) => {
    const p = await projects.createProject(tulipInput, 'test');
    return projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
  };
  const rowOf = (id: string) => db.job.findUniqueOrThrow({ where: { id } });
  const outcomes = async (id: string) => {
    const events = await db.projectEvent.findMany({ where: { jobId: id, type: { not: 'JOB_QUEUED' } } });
    return events.map((e) => e.type).filter((type) => type.startsWith('JOB_'));
  };

  it('marks a job done once when the connection is cut before its success is saved: the work is not done again', async () => {
    let runs = 0;
    const settled = vi.fn(async () => {});
    const work: StageHandler = { type: 'RESEARCH', mock: true, run: async () => ({ run: ++runs }) };
    const { projects, runner } = setup({ RESEARCH: work }, { onJobSettled: settled });
    const record = projects.onJobSucceeded.bind(projects);
    const saves = vi.spyOn(projects, 'onJobSucceeded').mockImplementationOnce(async (tx) => {
      const [own] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await db.$queryRaw`SELECT pg_terminate_backend(${own!.pid}::int)`;
      await tx.job.count(); // the connection is gone: this throws
    });
    saves.mockImplementation(record);
    const job = await queued(projects);
    await runner.drain();
    expect(runs).toBe(1);
    expect(saves).toHaveBeenCalledTimes(2);
    expect(await rowOf(job.id)).toMatchObject({ status: 'SUCCEEDED', attempts: 1, result: { run: 1 } });
    expect(await outcomes(job.id)).toEqual(['JOB_SUCCEEDED']);
    expect(settled).toHaveBeenCalledOnce();
  });

  it('knows its own success when only the answer to it was lost', async () => {
    const settled = vi.fn(async () => {});
    const limits: unknown[] = [];
    const { projects, runner } = setup({}, { db: answerLost(limits), onJobSettled: settled });
    const job = await queued(projects);
    await runner.drain();
    expect(await rowOf(job.id)).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    // Hours of work wait on this one transaction: it is given longer than the 2 and 5 seconds every other one has.
    expect(limits).toEqual([{ maxWait: 20_000, timeout: 60_000 }, { maxWait: 20_000, timeout: 60_000 }]);
    expect(await outcomes(job.id)).toEqual(['JOB_SUCCEEDED']);
    expect(settled).toHaveBeenCalledOnce();
  });

  it('leaves the job alone when another worker took it while the connection was away', async () => {
    const settled = vi.fn(async () => {});
    const { projects, runner } = setup({
      RESEARCH: {
        type: 'RESEARCH', mock: true,
        run: async (ctx) => {
          await db.job.update({ where: { id: ctx.job.id }, data: { attempts: 2, lockedBy: 'worker-b' } });
          return { from: 'worker-a' };
        },
      },
    }, { db: answerLost(), workerId: 'worker-a', onJobSettled: settled });
    const job = await queued(projects);
    await runner.drain();
    expect(await rowOf(job.id)).toMatchObject({ status: 'RUNNING', attempts: 2, lockedBy: 'worker-b', result: null });
    expect(await outcomes(job.id)).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
  });

  it('saves a failure once too, and tells of it', async () => {
    const settled = vi.fn(async () => {});
    const refusing: StageHandler = { type: 'RESEARCH', mock: true, run: async () => { throw new NonRetryableError('bad input'); } };
    const { projects, runner } = setup({ RESEARCH: refusing }, { db: answerLost(), onJobSettled: settled });
    const job = await queued(projects);
    await runner.drain();
    expect(await rowOf(job.id)).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(await outcomes(job.id)).toEqual(['JOB_FAILED']);
    expect(settled).toHaveBeenCalledOnce();
  });
});

describe('runner configuration', () => {
  it('keeps the heartbeat well inside a short lock timeout', () => {
    const base = { db, queue: new PostgresJobQueue(db), projects: new ProjectService({ db }), handlers: createMockStageHandlers(), providers: createProviders(ALL_MOCK) };
    expect(new JobRunner({ ...base, lockTimeoutMs: 10_000 }).heartbeatIntervalMs).toBe(3_333);
    expect(new JobRunner({ ...base }).heartbeatIntervalMs).toBe(30_000);
  });
});

describe('retry policy', () => {
  it('backs off exponentially with a cap', () => {
    expect([1, 2, 3, 4].map((a) => retryDelayMs(a, 5_000, 30_000))).toEqual([5_000, 10_000, 20_000, 30_000]);
  });

  it('classifies errors', () => {
    expect(isRetryable(new Error('timeout'))).toBe(true);
    expect(isRetryable(new NonRetryableError('bad'))).toBe(false);
  });
});
