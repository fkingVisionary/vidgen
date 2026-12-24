import type { Job, LanguageVersion, Project } from '@docengine/database';
import { ALL_MOCK, anyAnswerExpected, createProviders, withSimulatedBatch, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type SimulatedBatchOptions, type TextGenerationResult } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { adoptRetriedBatches, askInBatch, BATCH_OPERATION, BATCH_UNUSED_NOTE, BATCH_UNUSED_YET_NOTE, type BatchItem } from './batch.ts';
import { createStageContext, type StageContext } from './context.ts';
import { silentLogger } from './logger.ts';
import { memoryDb } from './memory-db.testing.ts';

/**
 * A batch and an owner's Retry, on a ledger kept in memory (batch.int.test.ts has the helper against the real one).
 * A Retry is a new job: it took nothing of the batch the job it retries had sent, whose answers were then booked as
 * used by nobody, and it sent and paid for the same requests again.
 */

/** $1 / $5 per million tokens; every answer is 1,000 tokens in and 200 out: $0.002, or $0.001 at the batch price. */
class EchoAI implements AIProvider {
  readonly info: ProviderInfo = {
    kind: 'AI',
    name: 'fake-ai',
    mock: false,
    rates: [
      { provider: 'fake-ai', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 },
      { provider: 'fake-ai', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 },
    ],
  };
  calls = 0;

  async generateText(): Promise<TextGenerationResult> {
    throw new Error('not used');
  }

  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.calls++;
    const n = Number(/n=(\d+)/.exec(req.messages[0]!.content)![1]);
    return { object: req.schema.parse({ n }), meta: { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 1_000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

const schema = anyAnswerExpected('test.echo').schema;
const item = (n: number): BatchItem<unknown> => ({
  key: `item-${n}`,
  request: { task: 'test.echo', schema, schemaName: 'Echo', system: 'Repeat the number.', messages: [{ role: 'user', content: `n=${n}` }], maxTokens: 1_000 },
  ledger: { n },
});

const instant = async () => {};
const job = (id: string, over: Record<string, unknown> = {}) => ({ id, projectId: 'project-1', languageVersionId: 'lv-1', type: 'ANIMATION_RENDER', status: 'RUNNING', ...over });

function setup(opts: SimulatedBatchOptions = { pollsBeforeEnd: 1 }) {
  const m = memoryDb();
  const ai = withSimulatedBatch(new EchoAI(), opts);
  const providers = { ...createProviders(ALL_MOCK), ai };
  const contextFor = (j: Record<string, unknown>, signal = new AbortController().signal): StageContext =>
    createStageContext({ job: j as unknown as Job, project: { id: 'project-1' } as Project, languageVersion: { id: 'lv-1' } as LanguageVersion, db: m.db, providers, logger: silentLogger, signal });
  /** A job that sent its batch and stopped while it was out (its server was replaced), then failed for good. */
  const stoppedWithBatchOut = async (id: string, items: BatchItem<unknown>[]) => {
    const j = job(id);
    m.jobs.push(j);
    const stop = new AbortController();
    await expect(askInBatch(contextFor(j, stop.signal), items, { sleep: async () => stop.abort(new Error('shutdown')) })).rejects.toThrow('shutdown');
    j.status = 'FAILED';
    return j;
  };
  /** The owner's Retry of `old`: a new job, named as its retry by the event that queued it (ProjectService.retryJob). */
  const retryOf = (old: { id: string }, id: string, over: Record<string, unknown> = {}) => {
    const j = job(id, over);
    m.jobs.push(j);
    m.events.push({ id: `queued-${id}`, projectId: 'project-1', jobId: id, type: 'JOB_QUEUED', data: { actor: 'owner', retryOf: old.id }, createdAt: new Date() });
    return j;
  };
  const rows = () => m.calls.map((r) => ({ n: (r.request as { n: number }).n, job: r.jobId, batch: r.providerJobId, status: r.status, cost: r.estimatedCostUsd, note: r.costNote ?? null })).sort((a, b) => a.n - b.n);
  const notes = () => m.events.filter((e) => e.type === 'JOB_PROGRESS').map((e) => e.message);
  /** What the ledger counts for these jobs together, as a render sums its spend over every job of it. */
  const spend = (...jobs: string[]) => Math.round(m.calls.filter((r) => jobs.includes(r.jobId as string)).reduce((n, r) => n + Number(r.actualCostUsd ?? r.estimatedCostUsd ?? 0), 0) * 1e6) / 1e6;
  return { m, ai, contextFor, stoppedWithBatchOut, retryOf, rows, notes, spend };
}

describe("an owner's Retry and the batch the job it retries had sent", () => {
  it('takes that batch over: its answers are used, nothing is sent or paid for twice, and nothing is booked as used by nobody', async () => {
    const s = setup();
    const old = await s.stoppedWithBatchOut('job-old', [item(1), item(2)]);
    expect(s.ai.batch.submitted).toBe(1);
    expect(s.rows().map((r) => [r.job, r.status])).toEqual([['job-old', 'RUNNING'], ['job-old', 'RUNNING']]);

    const retry = s.retryOf(old, 'job-retry');
    const answers = await askInBatch(s.contextFor(retry), [item(1), item(2)], { sleep: instant });

    expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2']);
    expect(answers.get('item-2')).toMatchObject({ object: { n: 2 }, meta: { priceFactor: 0.5 } });
    // One batch, each request answered and charged once, on the job that used the answer.
    expect(s.ai.batch.submitted).toBe(1);
    expect(s.ai.calls).toBe(2);
    expect(s.rows()).toEqual([
      { n: 1, job: 'job-retry', batch: 'simbatch_1', status: 'SUCCEEDED', cost: 0.001, note: expect.not.stringMatching(/nothing used it/) },
      { n: 2, job: 'job-retry', batch: 'simbatch_1', status: 'SUCCEEDED', cost: 0.001, note: expect.not.stringMatching(/nothing used it/) },
    ]);
    expect(s.notes()).toContain("Found 2 requests sent to the AI's batch service before the job stopped; taking their answers");
  });

  it('follows a Retry of a Retry back to the job that sent the batch', async () => {
    const s = setup();
    const first = await s.stoppedWithBatchOut('job-1', [item(1)]);
    // The first Retry failed before it asked anything in a batch.
    const second = s.retryOf(first, 'job-2', { status: 'FAILED' });
    const third = s.retryOf(second, 'job-3');
    expect(await adoptRetriedBatches(s.contextFor(third))).toBe(1);
    expect(s.rows()).toMatchObject([{ job: 'job-3', status: 'RUNNING' }]);
  });

  it('takes nothing from a job that is not the one it retries, from one of another kind, or from one that has not stopped for good', async () => {
    const s = setup();
    const old = await s.stoppedWithBatchOut('job-old', [item(1)]);

    // A new job of the project that is nobody's Retry: the stopped job's batch is not its own.
    const fresh = job('job-fresh');
    s.m.jobs.push(fresh);
    expect(await adoptRetriedBatches(s.contextFor(fresh))).toBe(0);
    // Named as a Retry of a job of another kind (never written by a Retry: a Retry keeps the kind).
    expect(await adoptRetriedBatches(s.contextFor(s.retryOf(old, 'job-other-kind', { type: 'RESEARCH' })))).toBe(0);
    // The job it names is running again (it holds its own batch).
    old.status = 'RUNNING';
    expect(await adoptRetriedBatches(s.contextFor(s.retryOf(old, 'job-early')))).toBe(0);
    expect(s.rows()).toMatchObject([{ job: 'job-old', status: 'RUNNING' }]);
  });

  it('takes over only what is still out: the row of an answer the old job had stays with it, at its cost', async () => {
    const s = setup();
    const old = job('job-old');
    s.m.jobs.push(old);
    await askInBatch(s.contextFor(old), [item(1)], { sleep: instant });
    old.status = 'FAILED';
    expect(s.rows()).toMatchObject([{ job: 'job-old', status: 'SUCCEEDED', cost: 0.001 }]);
    expect(await adoptRetriedBatches(s.contextFor(s.retryOf(old, 'job-retry')))).toBe(0);
    expect(s.rows()).toMatchObject([{ job: 'job-old', status: 'SUCCEEDED', cost: 0.001 }]);
    expect(s.m.calls.every((r) => r.operation === BATCH_OPERATION)).toBe(true);
  });

  it('reads again what the job it retries was answered and charged for: nothing is sent, recorded or charged a second time', async () => {
    // The batch answers 1, 2, 4 and 5 and leaves 3 unanswered.
    const s = setup({ unanswered: (_id, req) => req.messages[0]!.content === 'n=3' });
    const old = job('job-old');
    s.m.jobs.push(old);
    const first = await askInBatch(s.contextFor(old), [1, 2, 3, 4, 5].map(item), { sleep: instant });
    expect([...first.keys()].sort()).toEqual(['item-1', 'item-2', 'item-4', 'item-5']);
    // The job saved what it made of 1 and 2, then failed for good (3, asked on its own, kept failing): 4 and 5 were
    // answered and charged, and nothing of them is saved.
    old.status = 'FAILED';
    const charged = JSON.stringify(s.m.calls);
    expect(s.spend('job-old')).toBe(0.004);

    // The owner's Retry asks for what is not saved. It sent 3, 4 and 5 as a new batch, and paid for 4 and 5 twice.
    const retry = s.retryOf(old, 'job-retry');
    const answers = await askInBatch(s.contextFor(retry), [item(3), item(4), item(5)], { sleep: instant });
    expect([...answers.keys()].sort()).toEqual(['item-4', 'item-5']);
    expect(answers.get('item-5')).toMatchObject({ object: { n: 5 }, meta: { priceFactor: 0.5 } });
    // Only 3, which was never answered, is sent again.
    expect(s.ai.batch.submitted).toBe(2);
    expect(s.ai.batch.batches.get('simbatch_2')!.requests.map((r) => r.request.messages[0]!.content)).toEqual(['n=3']);
    // Each answer was made, and charged, once: the model answered four requests in all.
    expect(s.ai.calls).toBe(4);
    // The old job's rows are exactly as they were settled (not moved, not settled again, not priced again), and the
    // Retry has one row: the request it sent.
    expect(JSON.stringify(s.m.calls.filter((r) => r.jobId === 'job-old'))).toBe(charged);
    expect(s.rows().filter((r) => r.job === 'job-retry')).toEqual([{ n: 3, job: 'job-retry', batch: 'simbatch_2', status: 'FAILED', cost: null, note: null }]);
    // The render's spend, summed over both of its jobs, counts each answer once.
    expect(s.spend('job-old', 'job-retry')).toBe(0.004);
    expect(s.notes()).toContain("Found 2 requests sent to the AI's batch service before the job stopped; taking their answers");
  });

  it('reads an answered row only of a job it retries that has stopped for good: any other job sends its own request', async () => {
    const s = setup();
    const old = job('job-old');
    s.m.jobs.push(old);
    await askInBatch(s.contextFor(old), [item(1)], { sleep: instant });
    old.status = 'FAILED';
    // A new job of the project that is nobody's Retry.
    const fresh = job('job-fresh');
    s.m.jobs.push(fresh);
    await askInBatch(s.contextFor(fresh), [item(1)], { sleep: instant });
    expect(s.ai.batch.submitted).toBe(2);
    // Named as the Retry of a job of another kind, and of one that is running again.
    await askInBatch(s.contextFor(s.retryOf(old, 'job-other-kind', { type: 'RESEARCH' })), [item(1)], { sleep: instant });
    expect(s.ai.batch.submitted).toBe(3);
    old.status = 'RUNNING';
    await askInBatch(s.contextFor(s.retryOf(old, 'job-early')), [item(1)], { sleep: instant });
    expect(s.ai.batch.submitted).toBe(4);
    // And its Retry, once it has stopped: no batch is sent.
    old.status = 'FAILED';
    const answers = await askInBatch(s.contextFor(s.retryOf(old, 'job-retry')), [item(1)], { sleep: instant });
    expect([...answers.keys()]).toEqual(['item-1']);
    expect(s.ai.batch.submitted).toBe(4);
  });

  it("another job of the project settles the failed job's batch before the Retry is pressed: the Retry still takes its answers", async () => {
    const s = setup();
    const old = await s.stoppedWithBatchOut('job-old', [item(1), item(2)]);
    // Another job of the project asks in a batch: the failed job's batch has ended by now, and its rows are settled at
    // their cost. They said nothing used the answers; the Retry then sent both requests again.
    const other = job('job-other', { type: 'RESEARCH' });
    s.m.jobs.push(other);
    await askInBatch(s.contextFor(other), [item(9)], { sleep: instant });
    expect(s.rows().filter((r) => r.job === 'job-old')).toEqual([
      { n: 1, job: 'job-old', batch: 'simbatch_1', status: 'SUCCEEDED', cost: 0.001, note: expect.stringContaining(BATCH_UNUSED_YET_NOTE) },
      { n: 2, job: 'job-old', batch: 'simbatch_1', status: 'SUCCEEDED', cost: 0.001, note: expect.stringContaining(BATCH_UNUSED_YET_NOTE) },
    ]);
    expect(BATCH_UNUSED_YET_NOTE).toBe('answered after its job had stopped, before the job used it; a Retry of the job can still use it');
    const settled = JSON.stringify(s.m.calls.filter((r) => r.jobId === 'job-old'));

    const retry = s.retryOf(old, 'job-retry');
    const answers = await askInBatch(s.contextFor(retry), [item(1), item(2)], { sleep: instant });
    expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2']);
    // Two batches in all (the failed job's and the other job's), three answers, each charged once.
    expect(s.ai.batch.submitted).toBe(2);
    expect(s.ai.calls).toBe(3);
    expect(JSON.stringify(s.m.calls.filter((r) => r.jobId === 'job-old'))).toBe(settled);
    expect(s.rows().filter((r) => r.job === 'job-retry')).toEqual([]);
    expect(s.spend('job-old', 'job-retry')).toBe(0.002);
  });

  it('says that nothing used an answer only of a job no Retry can carry on: one that finished', async () => {
    const s = setup();
    const done = await s.stoppedWithBatchOut('job-done', [item(1)]);
    done.status = 'SUCCEEDED';
    const other = job('job-other');
    s.m.jobs.push(other);
    await askInBatch(s.contextFor(other), [item(9)], { sleep: instant });
    expect(s.rows().find((r) => r.job === 'job-done')).toMatchObject({ status: 'SUCCEEDED', cost: 0.001, note: expect.stringContaining(BATCH_UNUSED_NOTE) });
    expect(BATCH_UNUSED_NOTE).toBe('answered after its job had stopped, so nothing used it');
  });
});
