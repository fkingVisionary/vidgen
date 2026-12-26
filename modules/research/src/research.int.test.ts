import { ProjectService, PostgresJobQueue, JobRunner, createMockStageHandlers } from '@docengine/pipeline';
import {
  ALL_MOCK,
  ProviderError,
  createProviders,
  type ObjectGenerationRequest,
  type ObjectGenerationResult,
  type ProviderSet,
  type ResearchQuery,
  type SearchResponse,
} from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import type { ResearchConfig } from './config.ts';
import { buildDossierReport } from './report.ts';
import { createResearchStage } from './stage.ts';
import type { ReadOutput } from './schemas.ts';
import { FAKE_CORPUS, FAKE_CORPUS_GATE, FakeResearchAI, FakeResearchProvider } from './testing.ts';

const db = useTestDatabase();

/** Searches that do not get through (KI-971): `down` says so for a query and the time it is asked, from 1. */
class FlakySearch extends FakeResearchProvider {
  private readonly asked = new Map<string, number>();

  constructor(
    private readonly down: (query: string, time: number) => boolean,
    /** Which of the pages found a query returns (all of them unless said). */
    private readonly finds: (query: string, url: string) => boolean = () => true,
  ) {
    super();
  }

  override async search(q: ResearchQuery): Promise<SearchResponse> {
    const time = (this.asked.get(q.query) ?? 0) + 1;
    this.asked.set(q.query, time);
    if (this.down(q.query, time)) {
      throw new ProviderError('fake-search', '/search HTTP 429: slow down (test)', true, { status: 429 });
    }
    const found = await super.search(q);
    return { ...found, results: found.results.filter((x) => this.finds(q.query, x.url)) };
  }

  /** How often it was asked in all, answered or not. */
  times(): number {
    return [...this.asked.values()].reduce((n, x) => n + x, 0);
  }
}

/** Readings that do not get through: `down` says so for a page and the time it is asked for. Keeps every prompt. */
class FlakyReader extends FakeResearchAI {
  readonly users: Record<string, string[]> = {};
  readonly reads = new Map<string, number>();

  constructor(private readonly down: (url: string, time: number) => boolean = () => false) {
    super();
  }

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const user = req.messages.map((m) => m.content).join('\n');
    (this.users[req.task] ??= []).push(user);
    if (req.task === 'research.read') {
      const url = /^URL: (.*)$/m.exec(user)![1]!;
      const time = (this.reads.get(url) ?? 0) + 1;
      this.reads.set(url, time);
      if (this.down(url, time)) {
        throw new ProviderError('fake-ai', 'HTTP 529: overloaded (test)', true, { status: 529 });
      }
    }
    return super.generateObject(req);
  }

  times(): number {
    return [...this.reads.values()].reduce((n, x) => n + x, 0);
  }
}

/** Reads the page of the notarial records as one passage longer than the review used to see of a quote. */
class LongQuotes extends FlakyReader {
  static readonly PASSAGE = FAKE_CORPUS.find((e) => e.url.includes('jstor.org'))!.facts.join(' ');

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const answer = await super.generateObject(req);
    if (req.task === 'research.read' && this.users[req.task]!.at(-1)!.includes('URL: https://www.jstor.org/'))
      (answer.object as ReadOutput).evidence[0]!.quote = LongQuotes.PASSAGE;
    return answer;
  }
}

/** Search results that hold half a character on its own, as a service that cuts its excerpts anywhere may send them. */
class BrokenText extends FakeResearchProvider {
  override async search(q: ResearchQuery): Promise<SearchResponse> {
    const found = await super.search(q);
    // The titles only of the open-access copies: a paywalled page's own title is what its copy is looked up by.
    const title = (t: string) => (q.query.startsWith('"') ? `${t} \ud83d` : t);
    const snippet = (r: { url: string; snippet: string }) =>
      r.url.includes('metmuseum.org') ? `${'x'.repeat(1_999)}\u{1f337} more` : `${r.snippet} \ud83d`;
    return { ...found, results: found.results.map((r) => ({ ...r, title: title(r.title), snippet: snippet(r) })) };
  }
}

function setup<A extends FakeResearchAI = FakeResearchAI, S extends FakeResearchProvider = FakeResearchProvider>(
  gate = FAKE_CORPUS_GATE,
  overrides: Partial<ResearchConfig> = {},
  fakes: { ai?: A; research?: S } = {},
) {
  const ai = fakes.ai ?? (new FakeResearchAI() as A);
  const research = fakes.research ?? (new FakeResearchProvider() as S);
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research };
  const projects = new ProjectService({ db });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: {
      ...createMockStageHandlers(),
      // Asked again as often as the real run (KI-971), without the waits.
      RESEARCH: createResearchStage(
        { gate, readConcurrency: 3, searchConcurrency: 3, ...overrides },
        { searchMs: [0, 0], readMs: [0] },
      ),
    },
    retryBaseDelayMs: 0,
  });
  return { ai, research, projects, runner };
}

async function runResearch(s: ReturnType<typeof setup>, projectId?: string) {
  const id = projectId ?? (await s.projects.createProject(tulipInput, 'test')).id;
  const job = await s.projects.enqueueJob(id, { type: 'RESEARCH' }, 'test');
  await s.runner.drain();
  return { projectId: id, job: await db.job.findUniqueOrThrow({ where: { id: job.id } }) };
}

describe('research stage (fake providers, real database)', () => {
  it('builds a versioned, source-backed dossier and moves the project to RESEARCH_REVIEW', async () => {
    const s = setup();
    const { projectId, job } = await runResearch(s);

    expect(job.status).toBe('SUCCEEDED');
    expect(job.isMock).toBe(false);
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).status).toBe('RESEARCH_REVIEW');

    // Discovery: multiple focused searches, deduplicated; social media excluded.
    expect(s.research.searches).toBe(9); // 8 topic searches + 1 open-access lookup
    const sources = await db.source.findMany({ where: { projectId }, include: { document: true } });
    expect(sources).toHaveLength(16);
    expect(sources.some((x) => x.domain === 'instagram.com')).toBe(false);
    expect(sources.find((x) => x.domain === 'broken-site.org')).toMatchObject({ retrievalStatus: 'FAILED', retrievalError: 'Failed to fetch url' });

    // A scholarly source that could not be retrieved is replaced by an open-access copy of the same work (title must match).
    expect(s.research.queries.at(-1)).toBe('"Paywalled article (test)" pdf');
    const paywalled = sources.find((x) => x.domain === 'paywalled-journal.org')!;
    expect(paywalled.retrievalStatus).toBe('FAILED');
    expect(paywalled.retrievalError).toMatch(/paywall, stub or blocked page\) — open-access copy retrieved instead: https:\/\/repository\.test-university\.edu\//);
    const oaCopy = sources.find((x) => x.domain === 'repository.test-university.edu')!;
    expect(oaCopy).toMatchObject({ retrievalStatus: 'RETRIEVED', sourceType: 'ACADEMIC', author: 'Test Historian E' });
    expect(oaCopy.discoveredBy).toEqual([expect.objectContaining({ openAccessFor: [paywalled.id], sameWorkScore: 1 })]);
    // The best-matching copy failed to download, so the next one was used; the unrelated page was never fetched.
    expect(s.research.fetched).toContain('https://www.researchgate.net/publication/test-paywalled-article');
    expect(s.research.fetched).not.toContain('https://garden-tips.example.com/growing-tulips.pdf');
    expect(sources.some((x) => x.domain === 'researchgate.net' || x.domain === 'garden-tips.example.com')).toBe(false);
    expect(s.ai.readPrompts.find((p) => p.includes(oaCopy.url!))).toMatch(/Note: Found as an open-access copy of "Paywalled article \(test\)" \(https:\/\/paywalled-journal\.org\/abstract\)/);
    const mirror = sources.find((x) => x.domain === 'mirror-site.com')!;
    const jstor = sources.find((x) => x.domain === 'jstor.org')!;
    expect(mirror.duplicateOfId).toBe(jstor.id);
    // Source metadata comes from reading the page, not the domain.
    expect(sources.find((x) => x.domain === 'dbnl.org')).toMatchObject({ sourceType: 'PRIMARY', reliability: 'HIGH' });
    expect(sources.find((x) => x.domain === 'archive.org')).toMatchObject({ sourceType: 'BOOK', author: 'Charles Mackay' });
    expect(jstor.document?.text).toMatch(/never settled in full/);
    // Extracted text with NUL characters (as some PDFs produce) is cleaned and stored; PostgreSQL rejects NUL.
    const nber = sources.find((x) => x.domain === 'nber.org')!;
    expect(nber).toMatchObject({ retrievalStatus: 'RETRIEVED' });
    expect(nber.document!.text).not.toContain('\u0000');
    expect(jstor.document?.analysisVersion).toMatch(/^research-v1:/);

    // Dossier v1 and its gate.
    const dossier = await db.researchDossier.findFirstOrThrow({ where: { projectId }, include: { claims: { include: { citations: { include: { source: true } } } } } });
    expect(dossier).toMatchObject({ version: 1, status: 'IN_REVIEW', qualityPassed: true, jobId: job.id });
    const report = dossier.qualityReport as { passed: boolean; checks: { id: string; status: string }[]; normalizations: string[]; coherenceIssues: { resolution: string }[] };
    expect(report.checks.filter((c) => c.status === 'FAIL')).toEqual([]);
    expect(report.normalizations.join('\n')).toMatch(/C012: ESTABLISHED → PROBABLE/);
    expect(report.normalizations.join('\n')).toMatch(/C013: MYTH → UNVERIFIED/);
    expect(report.normalizations.join('\n')).toMatch(/unknown evidence ID "S77.E1"/);
    // KI-995: a critical remark that only marked its claim is a question to the person who decides (no channel here).
    expect(report.coherenceIssues[0]!.resolution).toMatch(/^For you to decide; marked to be checked: C007/);

    const byKey = new Map(dossier.claims.map((c) => [c.claimKey, c]));
    expect(dossier.claims).toHaveLength(14);
    expect(Object.fromEntries(['ESTABLISHED', 'PROBABLE', 'DISPUTED', 'UNVERIFIED', 'MYTH'].map((v) => [v, dossier.claims.filter((c) => c.verdict === v).length]))).toEqual({
      ESTABLISHED: 6, PROBABLE: 3, DISPUTED: 1, UNVERIFIED: 2, MYTH: 2, // C012 demoted: one reputable-secondary source is not enough
    });
    // A myth records the popular version and both sides.
    const myth = byKey.get('C003')!;
    expect(myth).toMatchObject({ verdict: 'MYTH', importance: 'KEY', popularVersion: 'Mackay (1841): commerce suffered a severe shock' });
    expect(myth.citations.filter((c) => c.stance === 'SUPPORTS').map((c) => c.source.domain).sort()).toEqual(['archive.org', 'tulip-facts-blog.com']);
    expect(myth.citations.filter((c) => c.stance === 'CONTRADICTS').map((c) => c.source.domain).sort()).toEqual(['economist.com', 'jstor.org']);
    expect(byKey.get('C005')).toMatchObject({ verdict: 'DISPUTED', needsVerification: true });
    expect(byKey.get('C006')!.citations.map((c) => c.source.domain).sort()).toEqual(['press.uchicago.edu', 'repository.test-university.edu']);
    expect(byKey.get('C007')).toMatchObject({ needsVerification: true }); // review fix applied
    // Every stored citation quote was verified against retrieved full text; the fabricated quote never made it.
    const citations = dossier.claims.flatMap((c) => c.citations);
    expect(citations.every((c) => c.basis === 'FULL_TEXT' && c.quoteVerified && c.source.retrievalStatus === 'RETRIEVED')).toBe(true);
    expect(citations.some((c) => c.quote?.includes('invented'))).toBe(false);
    expect(citations.some((c) => c.sourceId === mirror.id)).toBe(false);

    const content = dossier.content as { questions: unknown[]; timeline: unknown[]; myths: unknown[] };
    expect(content.questions).toHaveLength(4);
    expect(content.timeline).toHaveLength(3);
    expect(dossier.stats).toMatchObject({
      searches: 9, duplicates: 1, retrievalFailed: 2, openAccessLookups: 1, openAccessRecovered: 1, evidenceVerified: 23, evidenceRejected: 1, promptVersion: 'research-v1',
    });

    // Ledger: every provider call recorded with an estimated cost and its basis.
    const calls = await db.providerCall.findMany({ where: { jobId: job.id } });
    const ops = calls.map((c) => `${c.provider}:${c.operation}`);
    expect(ops.filter((o) => o === 'fake-search:search')).toHaveLength(9);
    expect(ops.filter((o) => o === 'fake-search:fetchDocuments')).toHaveLength(3 + 1); // 15 selected sources in batches of 5, then the open-access copy
    expect(ops.filter((o) => o === 'fake-ai:generateObject')).toHaveLength(4 + 13); // plan, triage, synthesis, review + 13 reads
    expect(calls.every((c) => c.status === 'SUCCEEDED' && c.costBasis === 'ESTIMATED' && c.estimatedCostUsd !== null)).toBe(true);

    // Progress is visible on the activity log.
    const progress = await db.projectEvent.findMany({ where: { projectId, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } });
    expect(progress.map((p) => p.message.split(':')[0])).toEqual(['Research plan', 'Discovery', 'Triage', 'Retrieval', 'Reading', 'Synthesis', 'Research dossier v1 saved']);
    expect(job.result).toMatchObject({ dossierId: dossier.id, version: 1, qualityPassed: true, claims: 14 });
    expect(job.checkpoint).toBeNull(); // saved progress is cleared once the dossier is saved
    expect(dossier.stats).toMatchObject({ resumedSteps: [] });

    // The plain-text evidence report reads straight from the database.
    const text = await buildDossierReport(db, dossier.id);
    expect(text).toMatch(/Research dossier v1 — status IN_REVIEW — quality gate PASSED/);
    expect(text).toMatch(/Considered: 16 · retrieved: 14 · failed: 2 · duplicates: 1 · cited: 13/);
    expect(text).toMatch(/MYTH\s+2/);
    expect(text).toMatch(/\[C003\] Tulip mania ruined the Dutch economy\.\n\s+commonly claimed: Mackay/);
    expect(text).toMatch(/fake-ai .*calls .*estimated/);
  });

  it('an AI account out of credit at the review stops the job: no dossier is saved without it, and Retry asks only for the review (KI-967)', async () => {
    const s = setup();
    s.ai.creditTask = 'research.review';
    const { projectId, job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'FAILED', attempts: 1, error: expect.stringContaining('no credit left (test)') });
    expect(await db.researchDossier.count({ where: { projectId } })).toBe(0);
    s.ai.creditTask = null;
    const retry = await s.projects.retryJob(job.id, 'test');
    await s.runner.drain();
    expect((await db.job.findUniqueOrThrow({ where: { id: retry.id } })).status).toBe('SUCCEEDED');
    expect(s.ai.calls).toMatchObject({ 'research.plan': 1, 'research.triage': 1, 'research.synthesize': 1, 'research.review': 2 });
  });

  it('fails the job, keeps the dossier as DRAFT and fails the project when the quality gate fails', async () => {
    const s = setup({ ...FAKE_CORPUS_GATE, minCitedSources: 50 });
    const { projectId, job } = await runResearch(s);
    expect(job.status).toBe('FAILED');
    expect(job.attempts).toBe(1); // a quality failure is not retried automatically
    expect(job.error).toMatch(/Research quality gate failed: Minimum source count/);
    expect(await db.project.findUniqueOrThrow({ where: { id: projectId } })).toMatchObject({ status: 'FAILED', failedFromStatus: 'RESEARCHING' });
    const dossier = await db.researchDossier.findFirstOrThrow({ where: { projectId } });
    expect(dossier).toMatchObject({ status: 'DRAFT', qualityPassed: false });

    // A manual Retry is a new job that inherits the saved progress: nothing paid for is repeated.
    const searches = s.research.searches;
    const fetched = s.research.fetched.length;
    const retry = await s.projects.retryJob(job.id, 'test');
    expect(retry.id).not.toBe(job.id);
    await s.runner.drain();
    expect(await db.job.findUniqueOrThrow({ where: { id: retry.id } })).toMatchObject({ status: 'FAILED' }); // same evidence, same gate
    expect(s.research.searches).toBe(searches);
    expect(s.research.fetched.length).toBe(fetched);
    expect(s.ai.calls).toMatchObject({ 'research.plan': 1, 'research.triage': 1, 'research.read': 13, 'research.synthesize': 1, 'research.review': 1 });
    const v2 = await db.researchDossier.findFirstOrThrow({ where: { projectId, version: 2 } });
    expect(v2.stats).toMatchObject({ resumedSteps: ['plan', 'candidates', 'selection', 'retrieved', 'synthesis', 'review'], readFromCache: 13, searches: 9 });
  });

  it('a retry after a failed model call resumes from saved progress instead of repeating searches and model calls', async () => {
    const s = setup();
    s.ai.failNextTask = 'research.review'; // transient failure late in the run, after the expensive steps
    const { projectId, job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2, checkpoint: null });
    expect(s.research.searches).toBe(9); // not 18
    expect(s.research.fetched).toHaveLength(17); // 15 selected + 2 open-access candidates, each fetched once
    expect(s.ai.calls).toMatchObject({ 'research.plan': 1, 'research.triage': 1, 'research.read': 13, 'research.synthesize': 1, 'research.review': 2 });
    const dossier = await db.researchDossier.findFirstOrThrow({ where: { projectId } });
    expect(dossier).toMatchObject({ version: 1, status: 'IN_REVIEW', qualityPassed: true });
    expect(dossier.stats).toMatchObject({ resumedSteps: ['plan', 'candidates', 'selection', 'retrieved', 'synthesis'], searches: 9, readFromCache: 13 });
    const progress = (await db.projectEvent.findMany({ where: { projectId, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((p) => p.message);
    expect(progress.filter((m) => m.includes('reused from an earlier attempt')).map((m) => m.split(':')[0])).toEqual(['Research plan', 'Discovery', 'Triage', 'Retrieval', 'Synthesis']);
  });

  it('a retry after a failure during retrieval reuses the plan, searches and triage, and documents already stored', async () => {
    const s = setup();
    s.research.failNextFetch = true; // transient outage on the first extraction batch
    const { job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(s.research.searches).toBe(9); // 8 topic searches (attempt 1) + 1 open-access lookup (attempt 2)
    expect(s.ai.calls).toMatchObject({ 'research.plan': 1, 'research.triage': 1, 'research.synthesize': 1 });
    const dossier = await db.researchDossier.findFirstOrThrow({ where: { jobId: job.id } });
    expect(dossier.stats).toMatchObject({ resumedSteps: ['plan', 'candidates', 'selection'] });
  });

  it('stops mid-reading when the run passes its cost ceiling, without retrying or saving a dossier', async () => {
    const s = setup(FAKE_CORPUS_GATE, { maxCostUsd: 0.25 }); // fake prices: ≈ $0.21 before reading, ≈ $0.01 per read
    const { projectId, job } = await runResearch(s);
    expect(job.status).toBe('FAILED');
    expect(job.attempts).toBe(1);
    expect(job.error).toMatch(/Research stopped: estimated spend \$0\.2\d exceeds the per-run ceiling of \$0\.25$/);
    expect(s.ai.calls['research.read']).toBeGreaterThan(0);
    expect(s.ai.calls['research.read']).toBeLessThan(13);
    expect(s.ai.calls['research.synthesize']).toBeUndefined();
    expect(await db.researchDossier.count({ where: { projectId } })).toBe(0);
    const [row] = await db.$queryRaw<{ spent: string }[]>`SELECT SUM(estimated_cost_usd)::text AS spent FROM provider_calls WHERE job_id = ${job.id}::uuid`;
    expect(Number(row!.spent)).toBeLessThan(0.25 + 0.04); // overshoot bounded by the reads already in flight
  });

  it('links the human decision to the dossier, and a re-run creates v2 reusing retrieved and read sources', async () => {
    const s = setup();
    const { projectId } = await runResearch(s);
    expect(s.ai.calls['research.read']).toBe(13);

    // The reviewer rejects v1.
    await s.projects.recordApproval(projectId, { gate: 'RESEARCH', decision: 'REJECTED', notes: 'Need more on prices' }, 'reviewer');
    const v1 = await db.researchDossier.findFirstOrThrow({ where: { projectId, version: 1 } });
    expect(v1.status).toBe('REJECTED');
    expect((await db.approval.findFirstOrThrow({ where: { projectId } })).dossierId).toBe(v1.id);

    // Re-run: retrieved documents (the open-access copy included) are not fetched or read again; only the two earlier failures are retried.
    const fetchedBefore = s.research.fetched.length;
    await runResearch(s, projectId);
    expect(s.research.fetched.slice(fetchedBefore).sort()).toEqual(['https://broken-site.org/tulips', 'https://paywalled-journal.org/abstract']);
    expect(s.ai.calls['research.read']).toBe(13);
    const v2 = await db.researchDossier.findFirstOrThrow({ where: { projectId, version: 2 } });
    expect(v2).toMatchObject({ status: 'IN_REVIEW', qualityPassed: true });
    expect(v2.stats).toMatchObject({ readFromCache: 13, retrievedFromCache: 14, openAccessRecovered: 1 });
    expect(await db.source.count({ where: { projectId } })).toBe(16); // sources are shared across versions, not duplicated

    await s.projects.recordApproval(projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'reviewer');
    expect((await db.researchDossier.findUniqueOrThrow({ where: { id: v2.id } })).status).toBe('APPROVED');
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).status).toBe('RESEARCH_COMPLETE');
    expect((await db.researchDossier.findUniqueOrThrow({ where: { id: v1.id } })).status).toBe('REJECTED');
  });
});

describe('what research keeps and shows of web text (KI-971; fake providers)', () => {
  it('half a character in a search result is replaced: the progress is saved, and the job needs one try', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { research: new BrokenText() });
    const { projectId, job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 1, error: null });
    expect(s.research.searches).toBe(9);
    const snippetOf = async (domain: string) =>
      (await db.source.findFirstOrThrow({ where: { projectId, domain } })).searchSnippet;
    expect(await snippetOf('jstor.org')).toMatch(/ \ufffd$/);
    expect(await snippetOf('repository.test-university.edu')).toMatch(/ \ufffd$/);
    // A long excerpt is stored cut at 2,000: not through the middle of an emoji.
    expect(await snippetOf('metmuseum.org')).toBe('x'.repeat(1_999));
  });

  it('the review sees each quote whole: what a claim is judged by may stand at its end', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new LongQuotes() });
    const { job } = await runResearch(s);
    expect(job.status).toBe('SUCCEEDED');
    expect(LongQuotes.PASSAGE.length).toBeGreaterThan(250);
    expect(s.ai.users['research.review']).toHaveLength(1);
    expect(s.ai.users['research.review']![0]).toContain(`<quote>${LongQuotes.PASSAGE}</quote>`);
  });
});

const progressOf = async (projectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map(
    (e) => e.message,
  );
/** Five of the thirteen pages that are read. */
const FIVE = ['rijksmuseum.nl', 'metmuseum.org', 'historytoday.com', 'wikipedia.org', 'tulip-facts-blog.com'];
const isOneOf = (hosts: readonly string[], url: string) => hosts.some((h) => url.includes(h));

describe('a service that falters during research (KI-971; fake providers)', () => {
  it('a search that fails twice and then answers gives the full research, in one try of the job', async () => {
    const s = setup(
      FAKE_CORPUS_GATE,
      {},
      { research: new FlakySearch((q, time) => q.startsWith('prices') && time <= 2) },
    );
    const { projectId, job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(s.research.times()).toBe(9 + 4); // both searches about the prices, twice more each
    const dossier = await db.researchDossier.findFirstOrThrow({ where: { projectId } });
    expect(dossier).toMatchObject({ version: 1, qualityPassed: true });
    expect(dossier.stats).toMatchObject({ searches: 9 });
    const progress = await progressOf(projectId);
    expect(progress.filter((m) => m.includes('asking again'))).toHaveLength(2);
    expect(progress.join('\n')).toContain('Discovery: 8 searches (0 failed)');
  });

  it('a question whose searches never get through has the job try again, and the last try goes on without it', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { research: new FlakySearch((q) => q.startsWith('prices')) });
    const { projectId, job } = await runResearch(s);
    // Two tries were ended by the search service's own error (the runner retries it); the third ends as it always did.
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 3 });
    const retried = await db.projectEvent.findMany({ where: { projectId, type: 'JOB_RETRY_SCHEDULED' } });
    expect(retried).toHaveLength(2);
    expect(retried.every((e) => e.message.includes('HTTP 429: slow down (test)'))).toBe(true);
    expect(s.ai.calls['research.plan']).toBe(1); // the plan was kept
    expect(s.ai.calls['research.triage']).toBe(1); // nothing was paid for on the part of the searches that ran
    expect((await progressOf(projectId)).filter((m) => m.includes('(2 failed)'))).toHaveLength(1);
  });

  it('readings that fail once are asked again in the same try, and no source is lost', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new FlakyReader((url, time) => isOneOf(FIVE, url) && time === 1) });
    const { projectId, job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(s.ai.times()).toBe(13 + 5);
    expect(s.ai.calls['research.read']).toBe(13);
    expect((await db.researchDossier.findFirstOrThrow({ where: { projectId } })).stats).toMatchObject({
      evidenceVerified: 23,
    });
    expect((await progressOf(projectId)).filter((m) => m.includes('5 of 13 sources did not get through'))).toHaveLength(
      1,
    );
  });

  it('readings that keep failing have the job try again, which reads only what is missing', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new FlakyReader((url, time) => isOneOf(FIVE, url) && time <= 2) });
    const { projectId, job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(
      [...s.ai.reads]
        .filter(([, times]) => times === 3)
        .map(([url]) => url)
        .every((url) => isOneOf(FIVE, url)),
    ).toBe(true);
    expect(s.ai.times()).toBe(13 + 5 + 5);
    expect(s.ai.calls).toMatchObject({
      'research.plan': 1,
      'research.triage': 1,
      'research.read': 13,
      'research.synthesize': 1,
    });
    expect((await db.researchDossier.findFirstOrThrow({ where: { projectId } })).stats).toMatchObject({
      evidenceVerified: 23,
      readFromCache: 8,
    });
  });

  it('one reading that never gets through is done without, as before', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new FlakyReader((url) => url.includes('metmuseum.org')) });
    const { job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(s.ai.times()).toBe(13 + 1);
    expect(s.ai.calls['research.read']).toBe(12);
  });

  it('but not where it is all there is to one question: the job tries again for it', async () => {
    const only = 'metmuseum.org';
    const s = setup(
      FAKE_CORPUS_GATE,
      {},
      {
        ai: new FlakyReader((url, time) => url.includes(only) && time <= 2),
        research: new FlakySearch(
          () => false,
          (query, url) => query.startsWith('prices') === url.includes(only) || query.startsWith('"'),
        ),
      },
    );
    const { job } = await runResearch(s);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(s.ai.times()).toBe(13 + 2);
    expect(s.ai.calls['research.read']).toBe(13);
  });

  it('readings that never get through end on the last try by the rule there was: a dossier while most were read', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new FlakyReader((url) => isOneOf(FIVE, url)) });
    const { projectId, job } = await runResearch(s);
    expect(job.attempts).toBe(3);
    expect(s.ai.times()).toBe(8 + 5 * 2 * 3); // eight read once, the five asked for twice in each of three tries
    expect(s.ai.calls['research.synthesize']).toBe(1);
    expect(await db.researchDossier.count({ where: { projectId } })).toBe(1);
  });
});

describe('research done again after a person rejected it (KI-971; fake providers)', () => {
  it('asks for what the reviewer wrote, in the plan, the triage and the synthesis', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new FlakyReader() });
    const { projectId } = await runResearch(s);
    for (const task of ['research.plan', 'research.triage', 'research.synthesize'])
      expect(s.ai.users[task]![0]).not.toContain('What the reviewer asked for');

    await s.projects.recordApproval(
      projectId,
      { gate: 'RESEARCH', decision: 'REJECTED', notes: 'Need more on prices:\nwhat did a house cost?' },
      'dashboard',
    );
    await runResearch(s, projectId);
    for (const task of ['research.plan', 'research.triage', 'research.synthesize']) {
      expect(s.ai.users[task]![1]).toContain(
        '\nWhat the reviewer asked for (newest first):\n- Need more on prices: what did a house cost?\n',
      );
    }
    // The pages are read as before: their readings are kept, and not paid for again.
    expect(s.ai.calls['research.read']).toBe(13);
    expect(
      (await progressOf(projectId)).filter((m) => m.includes('with what the reviewer asked for (1 note)')),
    ).toHaveLength(1);
    // Nothing is written for it: the project's own brief stays as it was.
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).metadata).not.toHaveProperty(
      'editorialBrief',
    );
  });

  it('asks for what was written with the other buttons too: one box serves Approve, Reject and Flag', async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new FlakyReader() });
    const { projectId } = await runResearch(s);
    await s.projects.recordApproval(
      projectId,
      { gate: 'RESEARCH', decision: 'FLAGGED', notes: 'What did a house cost?' },
      'dashboard',
    );
    await s.projects.recordApproval(
      projectId,
      { gate: 'RESEARCH', decision: 'APPROVED', notes: 'Good, but the court file is missing' },
      'dashboard',
    );
    // The owner thinks again, takes the film back and rejects with an empty box.
    await s.projects.rewind(projectId, { to: 'RESEARCH_REVIEW', reason: 'test' }, 'dashboard');
    await s.projects.recordApproval(projectId, { gate: 'RESEARCH', decision: 'REJECTED' }, 'dashboard');
    await runResearch(s, projectId);
    for (const task of ['research.plan', 'research.triage', 'research.synthesize'])
      expect(s.ai.users[task]![1]).toContain(
        '\nWhat the reviewer asked for (newest first):\n' +
          '- Good, but the court file is missing\n- What did a house cost?\n',
      );
  });

  it("leaves out the Judge's own decisions", async () => {
    const s = setup(FAKE_CORPUS_GATE, {}, { ai: new FlakyReader() });
    const { projectId } = await runResearch(s);
    await s.projects.recordApproval(
      projectId,
      { gate: 'RESEARCH', decision: 'REJECTED', notes: 'Judge (test): more research — sources' },
      'judge',
    );
    await runResearch(s, projectId);
    expect(s.ai.users['research.plan']).toHaveLength(2);
    expect(s.ai.users['research.plan']![1]).toBe(s.ai.users['research.plan']![0]);
  });
});
