import { BATCH_OPERATION, ProjectService, PostgresJobQueue, JobRunner, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, withSimulatedBatch, type ProviderSet, type SimulatedBatchOptions } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import type { ResearchConfig } from './config.ts';
import { createResearchStage } from './stage.ts';
import { FAKE_CORPUS_GATE, FakeResearchAI, FakeResearchProvider } from './testing.ts';

/**
 * The research reads through the AI's batch service (SW-044), against the fake corpus: the same dossier as when every
 * source is read call by call, each answer in the ledger at half price, and what the batch does not answer read at the
 * normal price. Without a batch service the run is the one research.int.test.ts checks.
 */

const db = useTestDatabase();

function setup(batch: SimulatedBatchOptions | null, overrides: Partial<ResearchConfig> = {}) {
  const fake = new FakeResearchAI();
  const sim = batch ? withSimulatedBatch(fake, batch) : null;
  const research = new FakeResearchProvider();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai: sim ?? fake, research };
  const projects = new ProjectService({ db });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: { ...createMockStageHandlers(), RESEARCH: createResearchStage({ gate: FAKE_CORPUS_GATE, readConcurrency: 3, searchConcurrency: 3, ...overrides }) },
    retryBaseDelayMs: 0,
  });
  return { fake, sim, projects, runner };
}

async function runResearch(s: ReturnType<typeof setup>) {
  const { id } = await s.projects.createProject(tulipInput, 'test');
  const job = await s.projects.enqueueJob(id, { type: 'RESEARCH' }, 'test');
  await s.runner.drain();
  return { projectId: id, job: await db.job.findUniqueOrThrow({ where: { id: job.id } }) };
}

/** The dossier without ids or times: what the evidence made of it. */
async function dossierOf(projectId: string) {
  const d = await db.researchDossier.findFirstOrThrow({ where: { projectId }, include: { claims: { include: { citations: { include: { source: true } } } } } });
  const stats = d.stats as Record<string, unknown>;
  return {
    status: d.status,
    qualityPassed: d.qualityPassed,
    claims: d.claims
      .map((c) => ({ key: c.claimKey, statement: c.statement, verdict: c.verdict, importance: c.importance, citations: c.citations.map((x) => `${x.source.url} ${x.stance} ${x.quote}`).sort() }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    stats: Object.fromEntries(['read', 'readFailed', 'readFromCache', 'evidenceVerified', 'evidenceRejected', 'truncatedDocuments', 'models'].map((k) => [k, stats[k]])),
  };
}

/** Each source's reading cost in the ledger, by URL. */
async function readCosts(jobId: string, operation: string) {
  const rows = await db.providerCall.findMany({ where: { jobId, operation } });
  return new Map(rows.filter((r) => (r.request as { task?: string }).task === 'research.read').map((r) => [(r.request as { source: string }).source, r]));
}

const progressOf = async (projectId: string) => (await db.projectEvent.findMany({ where: { projectId, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);

describe('research reads through the batch service', () => {
  it('reads every source in one batch at half price and makes the same dossier as reading them call by call', async () => {
    const plain = setup(null);
    const before = await runResearch(plain);
    expect(before.job.status).toBe('SUCCEEDED');

    const batched = setup({});
    const after = await runResearch(batched);
    expect(after.job.status).toBe('SUCCEEDED');
    expect(await dossierOf(after.projectId)).toEqual(await dossierOf(before.projectId));
    expect(batched.fake.calls).toEqual(plain.fake.calls); // the same questions asked of the model, 13 reads among them

    // One batch of 13; every answer in the ledger at half the price of the same reading asked directly.
    expect(batched.sim!.batch.submitted).toBe(1);
    const direct = await readCosts(before.job.id, 'generateObject');
    const batch = await readCosts(after.job.id, BATCH_OPERATION);
    expect(direct.size).toBe(13);
    expect([...batch.keys()].sort()).toEqual([...direct.keys()].sort());
    for (const [url, row] of batch) {
      expect(row).toMatchObject({ status: 'SUCCEEDED', provider: 'fake-ai', model: 'fake-model', costBasis: 'ESTIMATED', providerJobId: 'simbatch_1', request: { task: 'research.read', source: url, batch: { id: 'simbatch_1' } } });
      expect(row.costNote).toMatch(/at the batch price, 0\.5 × the list price/);
      expect(row.response).toEqual(direct.get(url)!.response);
      expect(Math.abs(row.estimatedCostUsd!.toNumber() - direct.get(url)!.estimatedCostUsd!.toNumber() / 2)).toBeLessThanOrEqual(1e-6);
    }
    expect((await readCosts(after.job.id, 'generateObject')).size).toBe(0); // nothing read call by call
    expect(await db.providerCall.count({ where: { jobId: after.job.id, operation: 'generateObject' } })).toBe(4); // plan, triage, synthesis, review as before
    const notes = await progressOf(after.projectId);
    expect(notes).toContain("Sent 13 requests to the AI's batch service (half price), waiting at most 60 minutes");
    expect(notes).toContain('Batch answered 13 of 13');
  });

  it('reads what the batch did not answer at the normal price, and still makes the same dossier', async () => {
    const plain = setup(null);
    const before = await runResearch(plain);

    const missed = ['https://archive.org/details/test-mackay-1841', 'https://www.jstor.org/stable/test-tulip-contracts'];
    const batched = setup({ unanswered: (_id, req) => missed.includes(/^URL: (.*)$/m.exec(req.messages[0]!.content)![1]!) });
    const after = await runResearch(batched);
    expect(after.job.status).toBe('SUCCEEDED');
    expect(await dossierOf(after.projectId)).toEqual(await dossierOf(before.projectId));

    const batch = await readCosts(after.job.id, BATCH_OPERATION);
    expect(batch.size).toBe(13);
    expect([...batch.values()].filter((r) => r.status === 'FAILED').map((r) => (r.request as { source: string }).source).sort()).toEqual(missed);
    expect(batch.get(missed[0]!)!.error).toMatch(/research\.read: errored in the batch/);
    const direct = await readCosts(after.job.id, 'generateObject');
    expect([...direct.keys()].sort()).toEqual(missed);
    for (const url of missed) {
      // Asked as before, at the full price.
      expect(direct.get(url)).toMatchObject({ status: 'SUCCEEDED', costNote: null });
      expect(direct.get(url)!.estimatedCostUsd!.toNumber()).toBe((await readCosts(before.job.id, 'generateObject')).get(url)!.estimatedCostUsd!.toNumber());
    }
    expect(await progressOf(after.projectId)).toContain('Batch answered 11 of 13; asking the other 2 at the normal price; not answered: 2 × errored in the batch before it was answered');
  });

  it('reads one by one, as without a batch service, when the batch could pass the cost ceiling', async () => {
    // Fake prices: about $0.21 before reading and $0.01 a read; at its most (24,000 tokens out each) the batch could cost about $0.8.
    const s = setup({}, { maxCostUsd: 0.5 });
    const { projectId, job } = await runResearch(s);
    expect(job.status).toBe('SUCCEEDED');
    expect(await db.providerCall.count({ where: { jobId: job.id, operation: BATCH_OPERATION } })).toBe(0);
    expect((await readCosts(job.id, 'generateObject')).size).toBe(13);
    expect((await progressOf(projectId)).find((m) => m.startsWith('Reading 13 sources one by one'))).toMatch(
      /^Reading 13 sources one by one: as one batch they could cost up to US\$0\.\d\d, more than is left under the US\$0\.5 ceiling$/,
    );
  });
});
