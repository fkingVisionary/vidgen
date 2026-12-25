import { silentLogger, type StageContext } from '@docengine/pipeline';
import { ProviderError, type FetchResponse, type ResearchProvider, type SearchResponse } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import type { ResearchCheckpoint, SavedCandidate } from './checkpoint.ts';
import { ResearchInsufficientError, accountRefusal, providerFailure, researchFailureKind } from './failure.ts';
import { PROMPT_VERSION } from './prompts.ts';
import { ASK_AGAIN_MS, createResearchStage, leftOpen, mayPass, type AskAgainWaits, type Asked } from './stage.ts';

/**
 * KI-924: the retrieval step of the research stage, with its plan, searches and triage restored from a saved
 * checkpoint (no paid call, no database): what a job fails with when the research provider fails a whole call, against
 * what it does when URLs fail inside a call that succeeded.
 */

/** What the runner stores for a failed job (runner.ts errorMessage), which the Director classifies. */
const stored = (err: Error) => `${err.name}: ${err.message}`;

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://site-${i + 1}.example.org/page`);

/** Long text that differs from page to page, so no two read as copies of each other. */
const page = (url: string) => Array.from({ length: 60 }, (_, i) => `Paragraph ${i} of ${url} records detail ${i * 7 + url.length} in its own words.`).join(' ');

function checkpoint(selected: string[]): ResearchCheckpoint {
  const candidates: SavedCandidate[] = selected.map((url, i) => ({
    id: `C${i + 1}`,
    url,
    normalizedUrl: url.replace('https://', ''),
    domain: new URL(url).hostname,
    title: `Page ${i + 1}`,
    snippet: 'snippet',
    score: 0.5,
    publishedDate: null,
    hint: 'GENERAL_WEB', // not a scholarly work: no open-access lookup
    questionIds: ['Q1'],
    queries: ['query'],
  }));
  return {
    version: 1,
    promptVersion: PROMPT_VERSION,
    plan: ['Q1', 'Q2', 'Q3'].map((id) => ({ id, category: 'general', question: `${id}?`, rationale: '', queries: ['query'] })),
    candidates,
    selection: candidates.map((c) => ({ id: c.id, hint: c.hint })),
  };
}

/** The retrieval reached its end: its documents were saved as the job's progress. */
class RetrievedSaved extends Error {}

type Search = (query: string, call: number) => Promise<Omit<SearchResponse, 'meta'>>;

/** Asked again as often as the real run, without the waits. */
const NO_WAITS: AskAgainWaits = {
  searchMs: ASK_AGAIN_MS.searchMs.map(() => 0),
  readMs: ASK_AGAIN_MS.readMs.map(() => 0),
};

/** With `search`, only the plan is restored: the searches run (three, one a question) and the run is watched up to them. */
async function retrieve(
  selected: string[],
  fetchDocuments: (urls: string[], call: number) => Promise<Omit<FetchResponse, 'meta'>>,
  search?: Search,
  o: { attempts?: number; waits?: AskAgainWaits; signal?: AbortSignal } = {},
) {
  const failed = new Map<string, string>();
  const stores: string[] = [];
  let ids = 0;
  let calls = 0;
  let searches = 0;
  let candidatesSaved = false;
  let found: string[] = [];
  const progress: string[] = [];
  const research: ResearchProvider = {
    info: { kind: 'RESEARCH', name: 'test-search', mock: false, rates: [] },
    maxBatchSize: 3,
    search: async ({ query }) => {
      if (!search) throw new Error('not used: the searches are restored');
      return { ...(await search(query, ++searches)), meta: { provider: 'test-search', model: 'search', mock: false, usage: [] } };
    },
    fetchDocuments: async (batch) => ({ ...(await fetchDocuments(batch, ++calls)), meta: { provider: 'test-search', model: 'extract', mock: false, usage: [] } }),
  };
  const urlOf = new Map<string, string>();
  const db = {
    project: { findUnique: async () => ({ slug: 'story', channelGuideId: null, format: null, channel: null }) },
    job: {
      findUnique: async () => ({ checkpoint: search ? { ...checkpoint(selected), candidates: undefined, selection: undefined } : checkpoint(selected) }),
      update: async ({ data }: { data: { checkpoint: ResearchCheckpoint } }) => {
        if (data.checkpoint.retrieved) throw new RetrievedSaved();
        if (data.checkpoint.candidates) {
          candidatesSaved = true;
          found = [...new Set(data.checkpoint.candidates.flatMap((c) => c.questionIds))].sort();
        }
      },
    },
    source: {
      findUnique: async () => null,
      findMany: async () => [],
      create: async ({ data }: { data: { url: string } }) => {
        const id = `source-${++ids}`;
        urlOf.set(id, data.url);
        return { id };
      },
      update: async ({ where, data }: { where: { id: string }; data: { retrievalStatus?: string; retrievalError?: string | null } }) => {
        if (data.retrievalStatus === 'FAILED') failed.set(urlOf.get(where.id)!, data.retrievalError ?? '');
        if (data.retrievalStatus === 'RETRIEVED') stores.push(urlOf.get(where.id)!);
      },
    },
    sourceDocument: { create: async ({ data }: { data: { text: string; sha256: string } }) => ({ id: `document-${++ids}`, text: data.text, sha256: data.sha256 }) },
    approval: { findMany: async () => [] },
    $queryRaw: async () => [{ spent: '0' }],
  };
  const ctx = {
    job: { id: 'job-1', projectId: 'project-1', attempts: o.attempts ?? 1, maxAttempts: 3 },
    project: { id: 'project-1', title: 'A story', topic: 'A story', metadata: {}, targetMinutesExplicit: false, targetMinutesMin: 8, targetMinutesMax: 15 },
    db,
    providers: { research },
    logger: silentLogger,
    signal: o.signal ?? new AbortController().signal,
    callProvider: (_slot: string, _operation: string, fn: () => Promise<unknown>) => fn(),
    usedMockProvider: () => false,
    progress: async (message: string) => {
      progress.push(message);
    },
  } as unknown as StageContext;
  const error = await createResearchStage({}, o.waits ?? NO_WAITS).run(ctx).then(
    () => null,
    (err: Error) => err,
  );
  return {
    error,
    failed,
    stores,
    calls: () => calls,
    searches: () => searches,
    candidatesSaved: () => candidatesSaved,
    /** The questions the saved candidates were found for. */
    found: () => found,
    progress,
  };
}

const all = (batch: string[]) => ({ documents: batch.map((url) => ({ url, contentType: 'text/markdown', text: page(url) })), failed: [] });

describe('retrieval when the research provider fails (KI-924)', () => {
  it('fails the job with the provider failure, never as too few documents, when the provider refuses a whole call', async () => {
    const refusal = new ProviderError('test-search', "/extract HTTP 432: This request exceeds your plan's set usage limit", false);
    const r = await retrieve(urls(6), async () => {
      throw refusal;
    });
    expect(r.error).not.toBeInstanceOf(ResearchInsufficientError);
    expect(r.error).toMatchObject({ name: 'NonRetryableError', cause: refusal });
    expect(r.error!.message).toBe("The research provider refused the request: its plan limit or credit is used up ([test-search] /extract HTTP 432: This request exceeds your plan's set usage limit)");
    // The Director reads no research quality failure from it: the owner is asked to retry or replace.
    expect(researchFailureKind(stored(r.error!))).toBeNull();
    // It stopped at the first call, and no source was written off as unretrievable.
    expect(r.calls()).toBe(1);
    expect(r.failed.size).toBe(0);
  });

  it('fails the same way when a later call is refused, however few documents the earlier calls brought', async () => {
    const r = await retrieve(urls(6), async (batch, call) => {
      if (call === 2) throw new ProviderError('test-search', '/extract HTTP 401: Unauthorized: missing or invalid API key.', false);
      return all(batch);
    });
    expect(r.error).not.toBeInstanceOf(ResearchInsufficientError);
    expect(r.error!.message).toBe('The research provider refused the request ([test-search] /extract HTTP 401: Unauthorized: missing or invalid API key.)');
    expect(researchFailureKind(stored(r.error!))).toBeNull();
    expect(r.stores).toHaveLength(3);
  });

  it('throws a transient provider failure as it is, for the runner to retry', async () => {
    const outage = new ProviderError('test-search', '/extract HTTP 503: unavailable', true);
    const r = await retrieve(urls(6), async () => {
      throw outage;
    });
    expect(r.error).toBe(outage);
    expect(researchFailureKind(stored(outage))).toBeNull();
  });

  it('still counts URLs that fail inside a call that succeeded as unretrievable sources: too few of them is the evidence', async () => {
    const r = await retrieve(urls(6), async (batch) => {
      const lost = batch.filter((url) => /site-[246]\./.test(url));
      return { documents: all(batch.filter((url) => !lost.includes(url))).documents, failed: lost.map((url) => ({ url, error: 'Failed to fetch url' })) };
    });
    expect(r.error).toBeInstanceOf(ResearchInsufficientError);
    expect(r.error).toMatchObject({ kind: 'TOO_FEW_DOCUMENTS', message: 'Only 3 source documents could be retrieved; not enough to research from' });
    expect(researchFailureKind(stored(r.error!))).toBe('TOO_FEW_DOCUMENTS');
    expect([...r.failed]).toEqual([2, 4, 6].map((n) => [`https://site-${n}.example.org/page`, 'Failed to fetch url']));
  });

  it('goes on with the documents it has when a few URLs fail inside calls that succeeded', async () => {
    const r = await retrieve(urls(8), async (batch) => {
      const lost = batch.filter((url) => /site-[25]\./.test(url));
      return { documents: all(batch.filter((url) => !lost.includes(url))).documents, failed: lost.map((url) => ({ url, error: 'Failed to fetch url' })) };
    });
    expect(r.error).toBeInstanceOf(RetrievedSaved);
    expect(r.stores).toHaveLength(6);
    expect([...r.failed.keys()]).toEqual(['https://site-2.example.org/page', 'https://site-5.example.org/page']);
    expect(r.calls()).toBe(3);
  });
});

describe('one web address the provider will not read (KI-924)', () => {
  const BAD = /site-2\./;
  const badRequest = () => new ProviderError('test-search', '/extract HTTP 400: Invalid URL in the request', false, { status: 400 });

  it('never fails the research: the refused batch is asked for one by one and only the bad address is unretrievable', async () => {
    const asked: string[][] = [];
    const r = await retrieve(urls(6), async (batch) => {
      asked.push(batch);
      if (batch.some((url) => BAD.test(url))) throw badRequest();
      return all(batch);
    });
    expect(r.error).toBeInstanceOf(RetrievedSaved);
    expect(asked.map((b) => b.length)).toEqual([3, 1, 1, 1, 3]);
    expect(r.stores).toEqual([1, 3, 4, 5, 6].map((n) => `https://site-${n}.example.org/page`));
    expect([...r.failed]).toEqual([['https://site-2.example.org/page', '[test-search] /extract HTTP 400: Invalid URL in the request']]);
  });

  it('is the evidence, not the provider, when too few of the others could be read either', async () => {
    const r = await retrieve(urls(6), async (batch) => {
      if (batch.some((url) => BAD.test(url))) throw badRequest();
      const lost = batch.filter((url) => /site-[46]\./.test(url));
      return { documents: all(batch.filter((url) => !lost.includes(url))).documents, failed: lost.map((url) => ({ url, error: 'Failed to fetch url' })) };
    });
    expect(r.error).toMatchObject({ kind: 'TOO_FEW_DOCUMENTS' });
    expect(researchFailureKind(stored(r.error!))).toBe('TOO_FEW_DOCUMENTS');
  });

  it('is the provider failure when every address of a batch is refused one by one: no source is written off', async () => {
    const r = await retrieve(urls(6), async (batch, call) => {
      if (call > 1) throw badRequest();
      return all(batch);
    });
    expect(r.error).not.toBeInstanceOf(ResearchInsufficientError);
    expect(r.error!.message).toBe('The research provider refused the request ([test-search] /extract HTTP 400: Invalid URL in the request)');
    expect(researchFailureKind(stored(r.error!))).toBeNull();
    // The second batch, then each of its three addresses.
    expect(r.calls()).toBe(5);
    expect(r.failed.size).toBe(0);
  });

  it('is the provider failure when the only address asked for is refused before any call was answered', async () => {
    const r = await retrieve(urls(1), async () => {
      throw badRequest();
    });
    expect(r.error!.message).toBe('The research provider refused the request ([test-search] /extract HTTP 400: Invalid URL in the request)');
    expect(r.calls()).toBe(1);
    expect(r.failed.size).toBe(0);
  });

  it('writes off a last address asked for alone and refused, once other calls were answered', async () => {
    const r = await retrieve(urls(7), async (batch) => {
      if (batch.length === 1) throw badRequest();
      return all(batch);
    });
    expect(r.error).toBeInstanceOf(RetrievedSaved);
    expect(r.stores).toHaveLength(6);
    expect([...r.failed.keys()]).toEqual(['https://site-7.example.org/page']);
  });

  it('does not ask one by one when the refusal is about the account, nor when the failure may pass', async () => {
    for (const [refusal, calls] of [
      [new ProviderError('test-search', '/extract HTTP 401: Unauthorized', false, { status: 401 }), 1],
      [new ProviderError('test-search', '/extract HTTP 433: pay-as-you-go limit', false), 1],
      [new ProviderError('test-search', '/extract HTTP 429: slow down', true, { status: 429 }), 1],
    ] as const) {
      const r = await retrieve(urls(6), async () => {
        throw refusal;
      });
      expect(r.calls()).toBe(calls);
      expect(r.failed.size).toBe(0);
      expect(r.error).not.toBeInstanceOf(ResearchInsufficientError);
    }
  });
});

describe("what a provider's refusal is about (KI-924)", () => {
  const refusal = (message: string, status?: number) => new ProviderError('test-search', message, false, status === undefined ? undefined : { status });

  it('reads the status the error carries, else the one its message opens with', () => {
    expect(accountRefusal(refusal('/search HTTP 401: Unauthorized'))).toBe(true);
    expect(accountRefusal(refusal('/search refused', 402))).toBe(true);
    expect(accountRefusal(refusal('/extract HTTP 432: plan limit'))).toBe(true);
    expect(accountRefusal(refusal('/extract HTTP 433: pay-as-you-go limit'))).toBe(true);
    for (const status of [400, 403, 404, 413, 422]) expect(accountRefusal(refusal(`/extract HTTP ${status}: no`, status))).toBe(false);
    // A failure that may pass is never a refusal.
    expect(accountRefusal(new ProviderError('test-search', '/extract HTTP 429: slow down', true, { status: 429 }))).toBe(false);
    expect(accountRefusal(new ProviderError('test-search', '/extract request failed: socket hang up', true))).toBe(false);
  });

  it("never reads a status out of the provider's own words", () => {
    const quoted = refusal('/extract HTTP 400: the page answered HTTP 402 Payment Required; an earlier call said HTTP 401', 400);
    expect(accountRefusal(quoted)).toBe(false);
    expect(providerFailure(quoted).message).toBe(`The research provider refused the request (${quoted.message})`);
    const unset = refusal('/extract HTTP 422: could not read https://example.org/HTTP 432');
    expect(accountRefusal(unset)).toBe(false);
    expect(providerFailure(unset).message).not.toContain('plan limit or credit');
    // Its own status says so, whatever the words.
    expect(providerFailure(refusal('/extract HTTP 432: over the limit')).message).toContain(': its plan limit or credit is used up (');
    expect(providerFailure(refusal('/extract refused', 402)).message).toContain(': its plan limit or credit is used up (');
  });
});

describe('the searches when the research provider fails (KI-924)', () => {
  const hits = (query: string, n: number) => ({ results: [{ title: `Result ${n} for ${query}`, url: `https://found-${n}.example.org/page`, snippet: 'snippet', score: 0.5 }] });

  it('fails the job with the provider failure when one search is refused for the account, and saves no part of the searches', async () => {
    const r = await retrieve([], async () => all([]), async (query, call) => {
      if (call === 3) throw new ProviderError('test-search', "/search HTTP 432: This request exceeds your plan's set usage limit", false, { status: 432 });
      return hits(query, call);
    });
    expect(r.searches()).toBe(3);
    expect(r.error).not.toBeInstanceOf(ResearchInsufficientError);
    expect(r.error!.message).toBe("The research provider refused the request: its plan limit or credit is used up ([test-search] /search HTTP 432: This request exceeds your plan's set usage limit)");
    expect(researchFailureKind(stored(r.error!))).toBeNull();
    expect(r.candidatesSaved()).toBe(false);
  });

  it('says a refusal of every search as the provider failure, in plain words', async () => {
    const r = await retrieve([], async () => all([]), async () => {
      throw new ProviderError('test-search', '/search HTTP 400: Query is too long', false, { status: 400 });
    });
    expect(r.error).toMatchObject({ name: 'NonRetryableError', message: 'The research provider refused the request ([test-search] /search HTTP 400: Query is too long)' });
    expect(r.candidatesSaved()).toBe(false);
  });

  it('goes on past a search refused for what it asked: the other searches are the candidates', async () => {
    const r = await retrieve([], async () => all([]), async (query, call) => {
      if (call === 2) throw new ProviderError('test-search', '/search HTTP 400: Query is too long', false, { status: 400 });
      return hits(query, call);
    });
    // The run went on to the triage, which this harness has no model for: the candidates were saved first.
    expect(r.candidatesSaved()).toBe(true);
    expect(r.error).not.toMatchObject({ name: 'NonRetryableError' });
  });
});

describe('a search that does not get through (KI-971)', () => {
  const hits = (query: string, n: number) => ({
    results: [
      { title: `Result ${n} for ${query}`, url: `https://found-${n}.example.org/page`, snippet: 'snippet', score: 0.5 },
    ],
  });
  const busy = () => new ProviderError('test-search', '/search HTTP 429: slow down', true, { status: 429 });
  const none = async () => all([]);

  it('is asked again in the same run, so a short outage leaves no question without its searches', async () => {
    // The first search fails in the first pass and in the second (call 4), and is answered in the third (call 5).
    const r = await retrieve([], none, async (query, call) => {
      if (call === 1 || call === 4) throw busy();
      return hits(query, call);
    });
    expect(r.searches()).toBe(5);
    expect(r.candidatesSaved()).toBe(true);
    expect(r.found()).toEqual(['Q1', 'Q2', 'Q3']);
    expect(r.progress.filter((m) => m.includes('asking again'))).toEqual([
      '1 of 3 searches did not get through; asking again in 0 s',
      '1 of 3 searches did not get through; asking again in 0 s',
    ]);
  });

  it('waits 5 and then 20 seconds before it asks again, and a stopped run does not wait them out', async () => {
    expect(ASK_AGAIN_MS.searchMs).toEqual([5_000, 20_000]);
    const stop = new AbortController();
    const started = Date.now();
    const r = await retrieve(
      [],
      none,
      async (query, call) => {
        if (call === 3) setTimeout(() => stop.abort(new Error('stopped (test)')), 5);
        if (call === 1) throw busy();
        return hits(query, call);
      },
      { waits: ASK_AGAIN_MS, signal: stop.signal },
    );
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(r.searches()).toBe(3);
    expect(r.error).not.toBeNull();
    expect(r.candidatesSaved()).toBe(false);
  });

  it("throws the provider's failure as it is when a question still has no answered search: the job tries again and nothing is saved", async () => {
    const down = busy();
    const r = await retrieve([], none, async (query, call) => {
      if (call === 2 || call > 3) throw down;
      return hits(query, call);
    });
    expect(r.searches()).toBe(3 + 1 + 1);
    expect(r.error).toBe(down);
    expect(researchFailureKind(stored(r.error!))).toBeNull(); // the Director reads no fault of the story's research from it
    expect(r.candidatesSaved()).toBe(false);
  });

  it("goes on without that question on the job's last try, so it always ends", async () => {
    const r = await retrieve(
      [],
      none,
      async (query, call) => {
        if (call === 2 || call > 3) throw busy();
        return hits(query, call);
      },
      { attempts: 3 },
    );
    expect(r.candidatesSaved()).toBe(true);
    expect(r.found()).toEqual(['Q1', 'Q3']);
  });

  it('but not without most of the questions: that is an outage, and no research to pay for', async () => {
    const down = busy();
    const r = await retrieve(
      [],
      none,
      async (query, call) => {
        if (call > 1) throw down;
        return hits(query, call);
      },
      { attempts: 3 },
    );
    expect(r.error).toBe(down);
    expect(r.candidatesSaved()).toBe(false);
  });

  it('stops at once when the account is refused while it asks again', async () => {
    const r = await retrieve([], none, async (query, call) => {
      if (call === 1) throw busy();
      if (call === 4)
        throw new ProviderError('test-search', '/search HTTP 432: over the plan limit', false, { status: 432 });
      return hits(query, call);
    });
    expect(r.searches()).toBe(4);
    expect(r.error).toMatchObject({
      name: 'NonRetryableError',
      message: expect.stringMatching(/^The research provider refused the request: its plan limit or credit is used up/),
    });
    expect(r.candidatesSaved()).toBe(false);
  });
});

describe('what is asked again, and what leaves a question open (KI-971)', () => {
  const outage = new ProviderError('test', 'HTTP 503: unavailable', true, { status: 503 });
  const refused = new ProviderError('test', 'HTTP 400: too long', false, { status: 400 });
  const paid = new ProviderError('test', 'output did not match', true, {
    meta: { provider: 'test', model: 'm', mock: false, usage: [] },
  });

  it('is a failure that may pass: never a refusal, an answer already paid for, or an error of our own', () => {
    expect([outage, refused, paid, new Error('bug'), undefined].map(mayPass)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it.each<[string, Asked[], string[]]>([
    ['all answered', [{ questions: ['Q1'] }, { questions: ['Q2'] }], []],
    ['one of a question’s two answered', [{ questions: ['Q1'], error: outage }, { questions: ['Q1'] }], []],
    [
      'none of a question’s two answered',
      [{ questions: ['Q1'], error: outage }, { questions: ['Q1'], error: outage }, { questions: ['Q2'] }],
      ['Q1'],
    ],
    [
      'refused and out: a later try may still answer one',
      [
        { questions: ['Q1'], error: refused },
        { questions: ['Q1'], error: outage },
      ],
      ['Q1'],
    ],
    [
      'only refused: asking again would not help',
      [
        { questions: ['Q1'], error: refused },
        { questions: ['Q1'], error: paid },
      ],
      [],
    ],
    [
      'a source of several questions',
      [{ questions: ['Q1', 'Q2', 'Q3'], error: outage }, { questions: ['Q2'] }],
      ['Q1', 'Q3'],
    ],
    ['progress saved without its questions', [{ questions: [], error: outage }], []],
  ])('%s', (_name, asked, open) => {
    expect([...leftOpen(asked).keys()]).toEqual(open);
  });
});
