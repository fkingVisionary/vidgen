import {
  ALL_MOCK,
  anyAnswerExpected,
  createProviders,
  withSimulatedBatch,
  type AIProvider,
  type ObjectGenerationRequest,
  type ObjectGenerationResult,
  type ProviderInfo,
  type SimulatedBatchOptions,
  type TextGenerationResult,
} from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { askInBatch, BATCH_OPERATION, BATCH_UNUSED_NOTE, BATCH_UNUSED_YET_NOTE, batchCustomId, type BatchItem } from './batch.ts';
import { createStageContext, type StageContext } from './context.ts';
import { silentLogger, type Logger } from './logger.ts';
import { ProjectService } from './project-service.ts';

/**
 * The batch helper against the real ledger (SW-044): what it sends, how it waits, what it records, and how a job
 * that stopped finds its batch again. The batch service is the simulated one, answering through a fake model.
 */

const db = useTestDatabase();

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
    return {
      object: req.schema.parse({ n, double: n * 2 }),
      meta: { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 1_000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }], providerRequestId: `msg_${n}`, costNote: 'Estimated from token usage × list price for fake-model' },
    };
  }
}

const schema = anyAnswerExpected('test.echo').schema;
const item = (n: number): BatchItem<unknown> => ({
  key: `item-${n}`,
  request: { task: 'test.echo', schema, schemaName: 'Echo', system: 'Repeat the number.', messages: [{ role: 'user', content: `n=${n}` }], maxTokens: 1_000 },
  ledger: { n },
  summarize: (r) => ({ echoed: (r.object as { n: number }).n }),
});

const instant = async () => {};

async function setup(opts: SimulatedBatchOptions = {}) {
  const projects = new ProjectService({ db });
  const project = await projects.createProject(tulipInput, 'test');
  const languageVersion = await db.languageVersion.findFirstOrThrow({ where: { projectId: project.id } });
  const ai = withSimulatedBatch(new EchoAI(), opts);
  const providers = { ...createProviders(ALL_MOCK), ai };
  const newJob = () => db.job.create({ data: { projectId: project.id, languageVersionId: languageVersion.id, type: 'RESEARCH', status: 'RUNNING', phaseSeq: 1 } });
  // What the helper warns of, in order.
  const warnings: { obj: object; msg?: string }[] = [];
  const logger: Logger = { ...silentLogger, warn: (obj, msg) => void warnings.push({ obj, msg }), child: () => logger };
  const contextFor = (job: Awaited<ReturnType<typeof newJob>>, signal = new AbortController().signal): StageContext =>
    createStageContext({ job, project, languageVersion, db, providers, logger, signal });
  // In the order of their items (n), whatever order they were written in.
  const rows = async () => (await db.providerCall.findMany({ where: { projectId: project.id } })).sort((a, b) => (a.request as { n: number }).n - (b.request as { n: number }).n);
  const notes = async () => (await db.projectEvent.findMany({ where: { projectId: project.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
  // Every batch row, in the order of their items and then of their batches.
  const attempts = async () =>
    (await db.providerCall.findMany({ where: { projectId: project.id } }))
      .map((r) => ({ n: (r.request as { n: number }).n, batch: r.providerJobId, status: r.status, error: r.error, cost: r.estimatedCostUsd?.toNumber() ?? null }))
      .sort((a, b) => a.n - b.n || a.batch!.localeCompare(b.batch!));
  const closing = async () => (await db.projectEvent.findFirstOrThrow({ where: { projectId: project.id, type: 'JOB_PROGRESS', message: { startsWith: 'Batch answered' } }, orderBy: { createdAt: 'desc' } })).data;
  /** What the ledger counts for the project (a render sums its spend the same way, over every job of it). */
  const spend = async () => Number((await db.$queryRaw<{ spent: string | null }[]>`SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd))::text AS spent FROM provider_calls WHERE project_id = ${project.id}::uuid`)[0]!.spent ?? 0);
  /**
   * The owner's Retry of a job that failed for good, as the product makes it (ProjectService.retryJob): a new job,
   * named as its retry by the event that queued it, here claimed at once.
   */
  const retryOf = async (old: { id: string }) => {
    await db.job.update({ where: { id: old.id }, data: { status: 'FAILED', error: 'failed for good (test)', completedAt: new Date() } });
    const retry = await projects.retryJob(old.id, 'owner');
    return db.job.update({ where: { id: retry.id }, data: { status: 'RUNNING' } });
  };
  /** Every ledger row of a job, as it stands (to see that nothing of it was written again). */
  const ledgerOf = async (jobId: string) => JSON.stringify(await db.providerCall.findMany({ where: { jobId }, orderBy: { id: 'asc' } }));
  return { ai, project, newJob, contextFor, rows, notes, attempts, closing, warnings, spend, retryOf, ledgerOf };
}

describe('askInBatch', () => {
  it('sends the requests as one batch and records each answer at the batch price, one ledger row per request', async () => {
    const s = await setup({ pollsBeforeEnd: 2 });
    const ctx = s.contextFor(await s.newJob());
    const answers = await askInBatch(ctx, [item(1), item(2), item(3)], { sleep: instant });

    expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2', 'item-3']);
    expect(answers.get('item-2')).toMatchObject({ object: { n: 2, double: 4 }, meta: { model: 'fake-model', priceFactor: 0.5 } });
    expect(s.ai.batch.submitted).toBe(1);
    expect(s.ai.batch.calls.filter((c) => c.op === 'poll')).toHaveLength(3);
    expect(s.ai.batch.calls.some((c) => c.op === 'cancel')).toBe(false);

    const rows = await s.rows();
    expect(rows).toHaveLength(3);
    for (const [i, row] of rows.entries()) {
      const n = i + 1;
      expect(row).toMatchObject({
        operation: BATCH_OPERATION,
        kind: 'AI',
        provider: 'fake-ai',
        status: 'SUCCEEDED',
        jobId: ctx.job.id,
        model: 'fake-model',
        providerJobId: 'simbatch_1',
        providerRequestId: `msg_${n}`,
        request: { task: 'test.echo', n, batch: { id: 'simbatch_1', customId: batchCustomId(item(n).request) } },
        response: { echoed: n },
        costBasis: 'ESTIMATED',
        costNote: 'Estimated from token usage × list price for fake-model; at the batch price, 0.5 × the list price',
      });
      expect(row.estimatedCostUsd?.toNumber()).toBe(0.001); // half of $0.002
      expect(row.completedAt).not.toBeNull();
    }
    expect(await s.notes()).toEqual([
      "Sent 3 requests to the AI's batch service (half price), waiting at most 60 minutes",
      'Batch answered 3 of 3',
    ]);
  });

  it('cancels a batch that has not ended at the limit, keeps what it answered and leaves the rest to the normal price', async () => {
    // The service never ends the batch by itself; once cancelled it has answered only n=1.
    const s = await setup({ neverEnds: true, unanswered: (_id, req) => !req.messages[0]!.content.endsWith('=1') });
    const ctx = s.contextFor(await s.newJob());
    const answers = await askInBatch(ctx, [item(1), item(2), item(3)], { pollMs: 5, maxWaitMs: 40, cancelWaitMs: 5_000 });

    expect([...answers.keys()]).toEqual(['item-1']);
    expect(s.ai.batch.calls.filter((c) => c.op === 'cancel')).toEqual([{ op: 'cancel', batchId: 'simbatch_1' }]);
    const rows = await s.rows();
    expect(rows.map((r) => r.status)).toEqual(['SUCCEEDED', 'FAILED', 'FAILED']);
    expect(rows[1]!.error).toMatch(/test\.echo: cancelled in the batch before it was answered/);
    expect(rows[1]!.estimatedCostUsd).toBeNull(); // nothing billed for a cancelled request
    expect(rows[0]!.estimatedCostUsd?.toNumber()).toBe(0.001);
    expect(await s.notes()).toEqual([
      "Sent 3 requests to the AI's batch service (half price), waiting at most 0 seconds",
      "The AI's batch service had not finished within 0 seconds: cancelled the batch, taking what it answered",
      'Batch answered 1 of 3; asking the other 2 at the normal price; not answered: 2 × cancelled in the batch before it was answered',
    ]);
    // Why, for the log too (KI-686).
    expect(s.warnings).toEqual([{ obj: { unanswered: [{ reason: 'cancelled in the batch before it was answered', count: 2 }], batches: ['simbatch_1'] }, msg: 'the batch service left requests unanswered' }]);
  });

  it('on abort stops waiting without cancelling, and the resumed job takes the same batch by id and sends nothing', async () => {
    const s = await setup({ pollsBeforeEnd: 3 });
    const job = await s.newJob();
    const stop = new AbortController();
    // The worker shuts down while the batch is out (after the first poll).
    const stopping = async (_ms: number, _signal: AbortSignal) => stop.abort(new Error('shutdown'));
    await expect(askInBatch(s.contextFor(job, stop.signal), [item(1), item(2)], { sleep: stopping })).rejects.toThrow('shutdown');

    expect(s.ai.batch.calls.map((c) => c.op)).toEqual(['submit', 'poll']);
    expect((await s.rows()).map((r) => r.status)).toEqual(['RUNNING', 'RUNNING']);
    expect(s.ai.calls).toBe(0);

    // The same job resumes (a release keeps its id): same requests, same custom ids.
    const answers = await askInBatch(s.contextFor(job), [item(1), item(2)], { sleep: instant });
    expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2']);
    expect(s.ai.batch.submitted).toBe(1);
    expect(s.ai.batch.calls.some((c) => c.op === 'cancel')).toBe(false);
    const rows = await s.rows();
    expect(rows.map((r) => [r.status, r.providerJobId])).toEqual([['SUCCEEDED', 'simbatch_1'], ['SUCCEEDED', 'simbatch_1']]);
    expect(await s.notes()).toContain("Found 2 requests sent to the AI's batch service before the job stopped; taking their answers");

    // Stopped again before using the answers: they are read from the ended batch again, not asked or billed again.
    const again = await askInBatch(s.contextFor(job), [item(2), item(3)], { sleep: instant });
    expect([...again.keys()].sort()).toEqual(['item-2', 'item-3']);
    expect(again.get('item-2')).toMatchObject({ object: { n: 2, double: 4 } });
    expect(s.ai.batch.submitted).toBe(2); // only n=3 is new
    expect(s.ai.batch.batches.get('simbatch_2')!.requests.map((r) => r.request.messages[0]!.content)).toEqual(['n=3']);
    expect((await s.rows()).map((r) => [r.status, r.providerJobId])).toEqual([['SUCCEEDED', 'simbatch_1'], ['SUCCEEDED', 'simbatch_1'], ['SUCCEEDED', 'simbatch_2']]);
  });

  it('asks nothing in a batch that was answered before as not answered: the caller asks it at the normal price', async () => {
    const s = await setup({ unanswered: (_id, req) => req.messages[0]!.content === 'n=2' });
    const job = await s.newJob();
    const first = await askInBatch(s.contextFor(job), [item(1), item(2)], { sleep: instant });
    expect([...first.keys()]).toEqual(['item-1']);
    expect((await s.rows()).map((r) => r.status)).toEqual(['SUCCEEDED', 'FAILED']);
    expect((await s.rows())[1]!.error).toMatch(/errored in the batch/);

    const again = await askInBatch(s.contextFor(job), [item(2)], { sleep: instant });
    expect(again.size).toBe(0);
    expect(s.ai.batch.submitted).toBe(1);
  });

  it('settles the batch rows of a job that stopped for good, at their cost, saying nothing used them', async () => {
    const s = await setup({ pollsBeforeEnd: 1 });
    const stopped = await s.newJob();
    const stop = new AbortController();
    await expect(askInBatch(s.contextFor(stopped, stop.signal), [item(1)], { sleep: async () => stop.abort(new Error('shutdown')) })).rejects.toThrow('shutdown');
    await db.job.update({ where: { id: stopped.id }, data: { status: 'CANCELLED' } });

    // Another job of the project uses the batch service: the stopped job's batch is settled first.
    const ctx = s.contextFor(await s.newJob());
    await askInBatch(ctx, [item(2)], { sleep: instant });
    const rows = await s.rows();
    // A cancelled job can still be retried, and its Retry would read this answer: it is not said that nothing used it.
    expect(rows[0]).toMatchObject({ jobId: stopped.id, status: 'SUCCEEDED', providerJobId: 'simbatch_1', costNote: expect.stringMatching(/batch price.*answered after its job had stopped, before the job used it; a Retry of the job can still use it$/) });
    expect(rows[0]!.costNote).toContain(BATCH_UNUSED_YET_NOTE);
    expect(rows[0]!.estimatedCostUsd?.toNumber()).toBe(0.001);
    expect(rows[0]!.response).toBeNull();
    expect(rows[1]).toMatchObject({ jobId: ctx.job.id, status: 'SUCCEEDED', providerJobId: 'simbatch_2' });

    // A job that finished cannot be retried: of its batch, nothing used the answer.
    const done = await s.newJob();
    const halt = new AbortController();
    await expect(askInBatch(s.contextFor(done, halt.signal), [item(3)], { sleep: async () => halt.abort(new Error('shutdown')) })).rejects.toThrow('shutdown');
    await db.job.update({ where: { id: done.id }, data: { status: 'SUCCEEDED' } });
    await askInBatch(ctx, [item(4)], { sleep: instant });
    const left = (await s.rows())[2]!;
    expect(left).toMatchObject({ jobId: done.id, status: 'SUCCEEDED', costNote: expect.stringMatching(/batch price.*answered after its job had stopped, so nothing used it$/) });
    expect(left.costNote).toContain(BATCH_UNUSED_NOTE);
  });

  describe("an owner's Retry (ProjectService.retryJob) and the batch of the job it retries", () => {
    it('takes over the batch that job left out: its rows become the Retry\'s, answered and charged once', async () => {
      const s = await setup({ pollsBeforeEnd: 1 });
      const old = await s.newJob();
      const stop = new AbortController();
      await expect(askInBatch(s.contextFor(old, stop.signal), [item(1), item(2)], { sleep: async () => stop.abort(new Error('shutdown')) })).rejects.toThrow('shutdown');
      expect((await s.rows()).map((r) => [r.jobId, r.status])).toEqual([[old.id, 'RUNNING'], [old.id, 'RUNNING']]);

      const retry = await s.retryOf(old);
      // The event that queued it names the job it retries: what the helper follows.
      expect((await db.projectEvent.findFirstOrThrow({ where: { jobId: retry.id, type: 'JOB_QUEUED' } })).data).toMatchObject({ retryOf: old.id });
      const answers = await askInBatch(s.contextFor(retry), [item(1), item(2)], { sleep: instant });
      expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2']);
      expect(s.ai.batch.submitted).toBe(1);
      expect(s.ai.calls).toBe(2);
      const rows = await s.rows();
      expect(rows.map((r) => [r.jobId, r.status, r.providerJobId, r.estimatedCostUsd?.toNumber()])).toEqual([[retry.id, 'SUCCEEDED', 'simbatch_1', 0.001], [retry.id, 'SUCCEEDED', 'simbatch_1', 0.001]]);
      expect(rows.every((r) => !/used/.test(r.costNote ?? ''))).toBe(true);
      expect(await s.spend()).toBe(0.002);
    });

    it('reads again what that job was answered and charged for: nothing is sent, recorded or charged a second time', async () => {
      // The batch answers 1, 2, 4 and 5 and leaves 3 unanswered; the job then fails for good with 4 and 5 not saved.
      const s = await setup({ unanswered: (_id, req) => req.messages[0]!.content === 'n=3' });
      const old = await s.newJob();
      const first = await askInBatch(s.contextFor(old), [1, 2, 3, 4, 5].map(item), { sleep: instant });
      expect([...first.keys()].sort()).toEqual(['item-1', 'item-2', 'item-4', 'item-5']);
      expect(await s.spend()).toBe(0.004);

      const retry = await s.retryOf(old);
      const charged = await s.ledgerOf(old.id);
      const answers = await askInBatch(s.contextFor(retry), [item(3), item(4), item(5)], { sleep: instant });
      expect([...answers.keys()].sort()).toEqual(['item-4', 'item-5']);
      expect(answers.get('item-4')).toMatchObject({ object: { n: 4, double: 8 }, meta: { priceFactor: 0.5 } });
      // Only 3, never answered, is sent again; the model answered four requests in all.
      expect(s.ai.batch.submitted).toBe(2);
      expect(s.ai.batch.batches.get('simbatch_2')!.requests.map((r) => r.request.messages[0]!.content)).toEqual(['n=3']);
      expect(s.ai.calls).toBe(4);
      // The old job's rows are as they were settled, and the Retry's only row is the request it sent.
      expect(await s.ledgerOf(old.id)).toBe(charged);
      expect((await db.providerCall.findMany({ where: { jobId: retry.id } })).map((r) => [(r.request as { n: number }).n, r.status, r.providerJobId, r.estimatedCostUsd])).toEqual([[3, 'FAILED', 'simbatch_2', null]]);
      // The spend of the two jobs together counts each answer once.
      expect(await s.spend()).toBe(0.004);
      expect(await s.notes()).toContain("Found 2 requests sent to the AI's batch service before the job stopped; taking their answers");
    });

    it("still takes the answers when another job of the project settled that job's batch first", async () => {
      const s = await setup({ pollsBeforeEnd: 1 });
      const old = await s.newJob();
      const stop = new AbortController();
      await expect(askInBatch(s.contextFor(old, stop.signal), [item(1), item(2)], { sleep: async () => stop.abort(new Error('shutdown')) })).rejects.toThrow('shutdown');
      await db.job.update({ where: { id: old.id }, data: { status: 'FAILED' } });
      // Another job of the project asks in a batch before the owner presses Retry: the failed job's rows are settled.
      const other = await s.newJob();
      await askInBatch(s.contextFor(other), [item(9)], { sleep: instant });
      await db.job.update({ where: { id: other.id }, data: { status: 'SUCCEEDED' } });
      expect((await s.rows()).slice(0, 2).map((r) => [r.jobId, r.status, r.estimatedCostUsd?.toNumber(), r.costNote?.endsWith(BATCH_UNUSED_YET_NOTE)])).toEqual([[old.id, 'SUCCEEDED', 0.001, true], [old.id, 'SUCCEEDED', 0.001, true]]);
      expect(await s.spend()).toBe(0.003);

      const retry = await s.retryOf(old);
      const settled = await s.ledgerOf(old.id);
      const answers = await askInBatch(s.contextFor(retry), [item(1), item(2)], { sleep: instant });
      expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2']);
      expect(s.ai.batch.submitted).toBe(2);
      expect(s.ai.calls).toBe(3);
      expect(await s.ledgerOf(old.id)).toBe(settled);
      expect(await db.providerCall.count({ where: { jobId: retry.id } })).toBe(0);
      expect(await s.spend()).toBe(0.003);
    });
  });

  describe('a request the service refused for a reason the AI provider has since worked around (KI-686)', () => {
    const NOTE = 'its JSON schema now goes in the instructions';
    const refusing = (...ns: number[]) => (_id: string, req: ObjectGenerationRequest<unknown>) => (ns.includes(Number(/n=(\d+)/.exec(req.messages[0]!.content)![1])) ? NOTE : undefined);

    it('is sent again at once, in one new batch at the batch price, before anything is asked at the normal price', async () => {
      const s = await setup({ refuseFirst: refusing(2, 3) });
      const ctx = s.contextFor(await s.newJob());
      const answers = await askInBatch(ctx, [item(1), item(2), item(3)], { sleep: instant });

      expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2', 'item-3']);
      expect(answers.get('item-3')).toMatchObject({ object: { n: 3, double: 6 }, meta: { priceFactor: 0.5 } });
      expect(s.ai.batch.submitted).toBe(2);
      expect(s.ai.batch.batches.get('simbatch_2')!.requests.map((r) => r.request.messages[0]!.content)).toEqual(['n=2', 'n=3']);
      expect(s.ai.calls).toBe(3); // each answered once; the refusals cost nothing
      expect(await s.attempts()).toEqual([
        { n: 1, batch: 'simbatch_1', status: 'SUCCEEDED', error: null, cost: 0.001 },
        { n: 2, batch: 'simbatch_1', status: 'FAILED', error: expect.stringMatching(/test\.echo: errored in the batch \(refused as sent\)/), cost: null },
        { n: 2, batch: 'simbatch_2', status: 'SUCCEEDED', error: null, cost: 0.001 },
        { n: 3, batch: 'simbatch_1', status: 'FAILED', error: expect.stringMatching(/refused as sent/), cost: null },
        { n: 3, batch: 'simbatch_2', status: 'SUCCEEDED', error: null, cost: 0.001 },
      ]);
      expect(await s.notes()).toEqual([
        "Sent 3 requests to the AI's batch service (half price), waiting at most 60 minutes",
        `Sent 2 requests to the AI's batch service again (half price), waiting at most 60 minutes: ${NOTE}`,
        'Batch answered 3 of 3',
      ]);
      expect(await s.closing()).toEqual({ answered: 3, requests: 3, batches: ['simbatch_1', 'simbatch_2'] });
      expect(s.warnings).toEqual([]);
    });

    it('is sent again once only: refused again, it is asked at the normal price, and the closing line says why', async () => {
      const s = await setup({ refuseFirst: refusing(2), refuseAlways: true });
      const answers = await askInBatch(s.contextFor(await s.newJob()), [item(1), item(2)], { sleep: instant });

      expect([...answers.keys()]).toEqual(['item-1']);
      expect(s.ai.batch.submitted).toBe(2);
      expect((await s.attempts()).map((a) => [a.n, a.batch, a.status])).toEqual([[1, 'simbatch_1', 'SUCCEEDED'], [2, 'simbatch_1', 'FAILED'], [2, 'simbatch_2', 'FAILED']]);
      expect(await s.notes()).toEqual([
        "Sent 2 requests to the AI's batch service (half price), waiting at most 60 minutes",
        `Sent 1 request to the AI's batch service again (half price), waiting at most 60 minutes: ${NOTE}`,
        'Batch answered 1 of 2; asking the other 1 at the normal price; not answered: 1 × errored in the batch (refused as sent)',
      ]);
      expect(await s.closing()).toEqual({ answered: 1, requests: 2, batches: ['simbatch_1', 'simbatch_2'], unanswered: [{ reason: 'errored in the batch (refused as sent)', count: 1 }] });
      expect(s.warnings.map((w) => w.msg)).toEqual(['the batch service left requests unanswered']);
    });

    it('is asked at the normal price when the service does not take the batch sending it again, saying so', async () => {
      const s = await setup({ refuseFirst: refusing(2) });
      const takes = s.ai.batch.submit.bind(s.ai.batch);
      let sends = 0;
      s.ai.batch.submit = async (...args) => {
        if (++sends === 2) throw new Error('batch quota reached (test)');
        return takes(...args);
      };
      const answers = await askInBatch(s.contextFor(await s.newJob()), [item(1), item(2)], { sleep: instant });

      expect([...answers.keys()]).toEqual(['item-1']);
      expect(await s.notes()).toEqual([
        "Sent 2 requests to the AI's batch service (half price), waiting at most 60 minutes",
        "The AI's batch service did not take the batch (batch quota reached (test)); asking its 1 request at the normal price",
        'Batch answered 1 of 2; asking the other 1 at the normal price; not answered: 1 × the batch service did not take the batch (batch quota reached (test))',
      ]);
    });

    it('a job stopped while the batch sending it again is out takes that batch on resuming, and sends nothing more', async () => {
      const s = await setup({ refuseFirst: refusing(2), pollsBeforeEnd: 1 });
      const job = await s.newJob();
      const stop = new AbortController();
      // The worker shuts down while the second batch is out.
      const stopping = async (_ms: number, _signal: AbortSignal) => {
        if (s.ai.batch.submitted === 2) stop.abort(new Error('shutdown'));
      };
      await expect(askInBatch(s.contextFor(job, stop.signal), [item(1), item(2)], { sleep: stopping })).rejects.toThrow('shutdown');
      expect((await s.attempts()).map((a) => [a.n, a.batch, a.status])).toEqual([[1, 'simbatch_1', 'SUCCEEDED'], [2, 'simbatch_1', 'FAILED'], [2, 'simbatch_2', 'RUNNING']]);
      // The row still out is the one taken whatever the rows' times: here it is made to look sent first.
      const first = await db.providerCall.findFirstOrThrow({ where: { jobId: job.id, providerJobId: 'simbatch_1' } });
      await db.providerCall.updateMany({ where: { jobId: job.id, providerJobId: 'simbatch_2' }, data: { startedAt: new Date(first.startedAt.getTime() - 1_000) } });

      const answers = await askInBatch(s.contextFor(job), [item(1), item(2)], { sleep: instant });
      expect([...answers.keys()].sort()).toEqual(['item-1', 'item-2']);
      expect(s.ai.batch.submitted).toBe(2);
      expect((await s.attempts()).map((a) => [a.n, a.batch, a.status])).toEqual([[1, 'simbatch_1', 'SUCCEEDED'], [2, 'simbatch_1', 'FAILED'], [2, 'simbatch_2', 'SUCCEEDED']]);
      expect((await s.notes()).slice(-2)).toEqual(["Found 2 requests sent to the AI's batch service before the job stopped; taking their answers", 'Batch answered 2 of 2']);
    });
  });

  it('sends nothing without a batch service, and asks everything at the normal price when the service refuses the batch', async () => {
    const plain = await setup();
    const noBatch = createStageContext({
      job: await plain.newJob(),
      project: plain.project,
      languageVersion: await db.languageVersion.findFirstOrThrow({ where: { projectId: plain.project.id } }),
      db,
      providers: { ...createProviders(ALL_MOCK), ai: new EchoAI() },
      logger: silentLogger,
      signal: new AbortController().signal,
    });
    expect((await askInBatch(noBatch, [item(1)], { sleep: instant })).size).toBe(0);
    expect(await plain.rows()).toEqual([]);

    const refused = await setup({ failSubmit: new Error('batch quota reached (test)') });
    const answers = await askInBatch(refused.contextFor(await refused.newJob()), [item(1), item(2)], { sleep: instant });
    expect(answers.size).toBe(0);
    expect(await refused.rows()).toEqual([]);
    expect(await refused.notes()).toEqual(["The AI's batch service did not take the batch (batch quota reached (test)); asking its 2 requests at the normal price"]);
  });
});

describe('batchCustomId', () => {
  it('is the same for the same request and differs when anything that shapes the answer differs', () => {
    const a = item(1).request;
    const id = batchCustomId(a);
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(batchCustomId({ ...a, signal: new AbortController().signal })).toBe(id);
    for (const changed of [{ system: 'Other.' }, { model: 'other-model' }, { maxTokens: 999 }, { effort: 'low' as const }, { schemaName: 'Other' }, { messages: [{ role: 'user' as const, content: 'n=10' }] }]) {
      expect(batchCustomId({ ...a, ...changed })).not.toBe(id);
    }
  });
});
