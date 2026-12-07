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
import { askInBatch, BATCH_OPERATION, batchCustomId, type BatchItem } from './batch.ts';
import { createStageContext, type StageContext } from './context.ts';
import { silentLogger } from './logger.ts';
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
  const contextFor = (job: Awaited<ReturnType<typeof newJob>>, signal = new AbortController().signal): StageContext =>
    createStageContext({ job, project, languageVersion, db, providers, logger: silentLogger, signal });
  // In the order of their items (n), whatever order they were written in.
  const rows = async () => (await db.providerCall.findMany({ where: { projectId: project.id } })).sort((a, b) => (a.request as { n: number }).n - (b.request as { n: number }).n);
  const notes = async () => (await db.projectEvent.findMany({ where: { projectId: project.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
  return { ai, project, newJob, contextFor, rows, notes };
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
      'Batch answered 1 of 3; asking the other 2 at the normal price',
    ]);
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
    expect(rows[0]).toMatchObject({ jobId: stopped.id, status: 'SUCCEEDED', providerJobId: 'simbatch_1', costNote: expect.stringMatching(/batch price.*answered after its job had stopped, so nothing used it/) });
    expect(rows[0]!.estimatedCostUsd?.toNumber()).toBe(0.001);
    expect(rows[0]!.response).toBeNull();
    expect(rows[1]).toMatchObject({ jobId: ctx.job.id, status: 'SUCCEEDED', providerJobId: 'simbatch_2' });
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
