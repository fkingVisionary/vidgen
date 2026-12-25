import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NonRetryableError, isRetryable } from '@docengine/pipeline';
import { ProviderError, outOfCredit, stopsTheJob } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { AI_CREDIT_STOP, INTERRUPTED_NOTE, aiCreditStop, asReported, askArtDirector, creditStopOf, rowAfterTry, writeRowAfterTry } from './job.ts';

/**
 * What stops a render instead of being carried on without: the job being stopped (a deploy), and an account with no
 * credit left, or that refuses this system (KI-969). A model call that either cut short was taken for a call that
 * failed, and the stand-in for its answer ("the call failed: simply staged") was saved as the step's answer, which a
 * job carried on never asks for again.
 */

const AI = 'the-ai';
const providers = {
  ai: { info: { name: AI, mock: false } },
  image: { info: { name: 'runware' } },
  storage: { info: { name: 's3' } },
};
const noAiCredit = new ProviderError(AI, 'animation.direct: HTTP 402: 402 {"type":"error","error":{"type":"billing_error","message":"no credit"}}', false, { status: 402 });
const noImageCredit = new ProviderError('runware', 'Runware account has insufficient credits', false, { status: 402 });

describe('the stop for an account with no credit left', () => {
  it("says the AI account's in plain words, with nothing of the provider's answer in it, and is not tried again", () => {
    const stop = aiCreditStop(noAiCredit);
    expect(stop).toBeInstanceOf(NonRetryableError);
    expect(isRetryable(stop)).toBe(false);
    // True of both things the AI provider reports as this stop: no credit left, and a spending limit reached.
    expect(stop.message).toBe(
      'The AI account is out of credit or has reached its spending limit, so this render stopped. Everything it has made so far is kept. Add credit or raise the limit in the AI account, then retry it: it goes on from where it stopped.',
    );
    expect(stop.message).toBe(AI_CREDIT_STOP);
    expect(stop.message).not.toMatch(/HTTP|402|\{|the-ai/);
    // It names no button and no place: the render's page says once where Retry is.
    expect(stop.message).not.toMatch(/press|Retry on|Jobs list|this render:/);
    // The provider's own words stay with the failure it was made from, for the log.
    expect(stop.cause).toBe(noAiCredit);
  });

  it("is the AI account's for the AI provider's failure and the image provider's for any other, where a drawing's catch sees both", () => {
    expect(creditStopOf(noAiCredit, providers).message).toBe(AI_CREDIT_STOP);
    expect(creditStopOf(noImageCredit, providers).message).toBe(
      "The image provider has no credit left, so this render stopped. Everything it has made so far is kept. Add credit to the image provider's account, then retry it: it goes on from where it stopped. The provider said: Runware account has insufficient credits",
    );
    expect(creditStopOf(noImageCredit, providers).message).not.toMatch(/press|Retry on|Jobs list/);
    // One name for both (the MOCK providers): as it always was, the image provider's.
    const mock = { ai: { info: { name: 'mock', mock: true } }, image: { info: { name: 'mock' } } };
    expect(creditStopOf(new ProviderError('mock', 'no credit', false, { status: 402 }), mock).message).toMatch(/^The image provider has no credit left/);
  });

  it("turns an account's refusal that reached the render's end into the stop, and leaves every other failure as it is", () => {
    expect((asReported(noAiCredit, providers, true) as Error).message).toBe(AI_CREDIT_STOP);
    expect((asReported(noImageCredit, providers, true) as Error).message).toMatch(/^The image provider has no credit left/);
    const badRequest = new ProviderError(AI, 'animation.direct: HTTP 400: bad request', false, { status: 400 });
    // The service answered, though not as its schema says: nothing about it is down.
    const mismatch = new ProviderError(AI, 'animation.direct: output did not match the schema: x', true);
    for (const err of [badRequest, mismatch, new Error('boom'), 'text']) expect(asReported(err, providers, true)).toBe(err);
  });

  // KI-969: each drawing of a story was counted as missing, one by one, for a key the service did not take.
  it.each([
    ['runware', 401, "The drawing service refused this system's key (HTTP 401), so this render stopped."],
    ['runware', 403, "The drawing service refused this system's key (HTTP 403), so this render stopped."],
    [AI, 401, "The AI service refused this system's key (HTTP 401), so this render stopped."],
    [AI, 404, 'The AI service does not have the model this render asks for (HTTP 404), so this render stopped.'],
    ['s3', 403, "The file storage refused this system's key (HTTP 403), so this render stopped."],
    ['elevenlabs', 401, "The elevenlabs service refused this system's key (HTTP 401), so this render stopped."],
  ])('says which service refuses this system and what to do: %s, HTTP %i', (provider, status, says) => {
    const err = new ProviderError(provider, 'invalid x-api-key', false, { status });
    const stop = asReported(err, providers, true) as Error;
    expect(stop).toBeInstanceOf(NonRetryableError);
    expect(isRetryable(stop)).toBe(false);
    expect(stop.message.startsWith(says)).toBe(true);
    expect(stop.message).toMatch(/it has made so far is kept\. (Check the key|Set a model) .*, then retry it: /);
    expect(stop.message).toMatch(/: it goes on from where it stopped\.$/);
    expect(stop.message).not.toMatch(/x-api-key|press|Jobs list/);
    expect(stop.cause).toBe(err);
  });

  it('says a service that is not answering in plain words, still to be tried again, with the status it gave', () => {
    const down = new ProviderError('runware', 'HTTP 503: busy', true, { status: 503, attempts: 2 });
    const said = asReported(down, providers, true) as ProviderError;
    expect(said).toBeInstanceOf(ProviderError);
    expect(isRetryable(said)).toBe(true);
    expect(said).toMatchObject({ provider: 'runware', status: 503, attempts: 2, cause: down });
    expect(said.message).toMatch(/The drawing service is not answering, so this try of the render ended\. Every/);
    expect(rowAfterTry(said, { interrupted: false, attempts: 1, maxAttempts: 3 })).toMatchObject({
      status: 'QUEUED',
      error: expect.stringMatching(/^Retrying: The drawing service is not answering/),
    });
    // No answer at all has no status: the runner's pause reads that as the service's fault too.
    const silent = asReported(new ProviderError(AI, 'no answer', true), providers, true) as ProviderError;
    expect(silent.status).toBeUndefined();
  });

  it('promises no next try after the last one: the render stopped, and goes on when it is retried', () => {
    const down = new ProviderError('runware', 'HTTP 503: busy', true, { status: 503 });
    const said = (asReported(down, providers, false) as ProviderError).message;
    expect(said).toContain(
      'The drawing service is not answering, so this render stopped. Everything it has made so far is kept. Retry it ' +
        'when the service works again: it goes on from where it stopped. The service said: HTTP 503: busy',
    );
    expect(said).not.toMatch(/next try|press|Jobs list/);
    // The owner reads the render's error, not the tag its provider puts in front of every failure.
    const last = { interrupted: false, attempts: 3, maxAttempts: 3 };
    const stopped = rowAfterTry(asReported(down, providers, false), last);
    expect(stopped).toMatchObject({ error: expect.stringMatching(/^The drawing service is not answering, so this/) });
    const refused = new ProviderError(AI, 'animation.direct: HTTP 400: too long', false, { status: 400 });
    expect(rowAfterTry(refused, last).error).toBe('animation.direct: HTTP 400: too long');
    // The service did make the pictures, and charged for them: it is not said to be silent.
    const meta = { provider: 'runware', model: 'x', mock: false, usage: [] };
    const unusable = new ProviderError('runware', 'Downloading the image failed: HTTP 404', true, { meta });
    expect((asReported(unusable, providers, false) as Error).message).toMatch(
      /The drawing service makes pictures that cannot be used, so this render stopped\. Everything/,
    );
  });

  it.each([
    ['no credit left', 'runware', 402, true],
    ['a refused key', 'runware', 401, true],
    ['a key that may not do this', 's3', 403, true],
    ['a model the AI provider does not have', AI, 404, true],
    ['one missing file', 's3', 404, false],
    ['one model the image provider does not have', 'runware', 404, false],
    ['a request it refuses', AI, 400, false],
    ['too many requests', AI, 429, false],
    ['an error of its own', 'runware', 503, false],
    ['no answer', 'runware', undefined, false],
  ] as const)('stopsTheJob: %s (%s, HTTP %s) is %s', (_what, provider, status, stops) => {
    const err = new ProviderError(provider, 'x', false, status === undefined ? {} : { status });
    expect(stopsTheJob(err, providers)).toBe(stops);
    // Without the providers nobody says which of them is the AI: a 404 is one missing thing.
    expect(stopsTheJob(err)).toBe(stops && status !== 404);
  });

  it('stopsTheJob: never a failure that is no provider\'s, nor a 404 of a MOCK AI (MOCK storage has its name)', () => {
    expect(stopsTheJob(Object.assign(new Error('x'), { status: 401 }), providers)).toBe(false);
    const mock = { ai: { info: { name: 'mock', mock: true } } };
    expect(stopsTheJob(new ProviderError('mock', 'no such object', false, { status: 404 }), mock)).toBe(false);
  });

  // The render's own run needs a database (render.int.test.ts): this reads that its code reports the stop, twice.
  it("is what a render's run, and a sample's, reports for an account's refusal", () => {
    const text = readFileSync(join(here, 'job.ts'), 'utf8');
    expect(text.match(/asReported\((caught|err), ctx\.providers, this\.triesLeft\(\)\)/g)).toHaveLength(2);
  });

  it('is thrown on by the art director, whose plan is not derived for it (a call that failed for good still is)', async () => {
    let asks = 0;
    const ask = (err: Error) =>
      askArtDirector<{ ok: true }>({
        fits: async () => true,
        refused: 'over the ceiling',
        correct: (m) => m,
        ask: async () => {
          asks++;
          throw err;
        },
      });
    const thrown = await ask(noAiCredit).catch((e: unknown) => e);
    expect(thrown).toBe(noAiCredit);
    expect(outOfCredit(thrown)).toBe(true);
    expect(asks).toBe(1);
    await expect(ask(new ProviderError(AI, 'animation.direct: HTTP 400: bad request', false, { status: 400 }))).resolves.toMatchObject({ output: null, note: expect.stringMatching(/the art director call failed/) });
  });
});

describe("a render's row after a try of it failed", () => {
  const first = { interrupted: false, attempts: 1, maxAttempts: 3 };

  it("says the stop's own sentence and is failed for good when the stop is not tried again; waits for the next try otherwise", () => {
    expect(rowAfterTry(aiCreditStop(noAiCredit), first)).toEqual({ status: 'FAILED', error: AI_CREDIT_STOP, finishedAt: expect.any(Date) });
    expect(rowAfterTry(creditStopOf(noImageCredit, providers), first)).toMatchObject({ status: 'FAILED', error: expect.stringMatching(/^The image provider has no credit left, so this render stopped\./) });
    expect(rowAfterTry(new Error('transient'), first)).toEqual({ status: 'QUEUED', error: 'Retrying: transient' });
    expect(rowAfterTry(new Error('transient'), { ...first, attempts: 3 })).toEqual({ status: 'FAILED', error: 'transient', finishedAt: expect.any(Date) });
    expect(rowAfterTry('text', { ...first, attempts: 3 })).toMatchObject({ status: 'FAILED', error: 'text' });
    // A deploy stops the job: handed back without using a try, it is never the last one, whatever failed and when.
    expect(rowAfterTry(aiCreditStop(noAiCredit), { interrupted: true, attempts: 3, maxAttempts: 3 })).toEqual({ status: 'QUEUED', error: INTERRUPTED_NOTE });
  });

  /** A render's row and its job's, answering the one write the render's catch makes as the database does. */
  function tables(job: Record<string, unknown>, render: Record<string, unknown> = {}) {
    const jobs = [{ id: 'job-1', status: 'RUNNING', attempts: 1, lockedBy: 'worker-1', ...job }];
    const row: Record<string, unknown> = { id: 'render-1', jobId: 'job-1', status: 'RUNNING', error: null, ...render };
    const wheres: Record<string, unknown>[] = [];
    const db = {
      animationRender: {
        updateMany: async ({ where, data }: { where: { id: string; job?: Record<string, unknown> }; data: Record<string, unknown> }) => {
          wheres.push(where);
          const itsJob = jobs.find((j) => j.id === row.jobId) as Record<string, unknown> | undefined;
          const hit = where.id === row.id && (where.job === undefined || (!!itsJob && Object.entries(where.job).every(([k, v]) => itsJob[k] === v)));
          if (hit) Object.assign(row, data);
          return { count: hit ? 1 : 0 };
        },
      },
    } as unknown as Parameters<typeof writeRowAfterTry>[0];
    return { db, row, wheres };
  }
  const mine = { id: 'job-1', attempts: 1, lockedBy: 'worker-1' };
  const interrupted = () => rowAfterTry(new Error('aborted'), { interrupted: true, attempts: 1, maxAttempts: 3 });

  it("is written while the job is still this try's", async () => {
    const t = tables({});
    expect(await writeRowAfterTry(t.db, mine, 'render-1', interrupted())).toBe(true);
    expect(t.row).toMatchObject({ status: 'QUEUED', error: INTERRUPTED_NOTE });
    // The runner's own guard: running, the same attempt, held by the same worker.
    expect(t.wheres).toEqual([{ id: 'render-1', job: { id: 'job-1', status: 'RUNNING', attempts: 1, lockedBy: 'worker-1' } }]);
    const failed = tables({});
    expect(await writeRowAfterTry(failed.db, mine, 'render-1', rowAfterTry(aiCreditStop(noAiCredit), first))).toBe(true);
    expect(failed.row).toMatchObject({ status: 'FAILED', error: AI_CREDIT_STOP, finishedAt: expect.any(Date) });
  });

  it.each([
    ['the runner failed the job for good, and closed the render', { status: 'FAILED', lockedBy: null }, { status: 'FAILED', error: 'closed by the runner' }],
    ['the job waits for its next try', { status: 'QUEUED', lockedBy: null }, { status: 'QUEUED', error: 'Retrying: Error: earlier' }],
    ['another try of the job runs, on the same worker', { attempts: 2 }, { status: 'RUNNING', error: null }],
    ['another worker runs the job, at the same attempt', { lockedBy: 'worker-2' }, { status: 'RUNNING', error: null }],
    ["the owner's Retry runs the render as another job", { status: 'FAILED', lockedBy: null }, { status: 'RUNNING', error: null, jobId: 'job-2' }],
  ])('is left as it is by a try that lost its job and is still alive: %s', async (_what, job, render) => {
    const t = tables(job, render);
    const before = { ...t.row };
    // It went back to queued, "Interrupted by a restart", over a render that had failed for good.
    expect(await writeRowAfterTry(t.db, mine, 'render-1', interrupted())).toBe(false);
    expect(t.row).toEqual(before);
  });

  // The render's own run needs a database (render.int.test.ts): this reads that its catch writes its row through these.
  it("is how the render's own catch writes its row, and no other way", () => {
    const text = readFileSync(join(here, 'job.ts'), 'utf8');
    expect(text).toContain('await writeRowAfterTry(ctx.db, ctx.job, row.id, rowAfterTry(err, { interrupted: ctx.signal.aborted, attempts: ctx.job.attempts, maxAttempts: ctx.job.maxAttempts }));');
    // Its other writes of the row are the start of a try and the finished render's.
    expect(text.match(/animationRender\.updateMany\(/g)).toHaveLength(1);
    expect(text.match(/animationRender\.update\(/g)).toHaveLength(2);
  });
});

describe('a list of calls whose failures a render goes on without', () => {
  // The look judge's batches and the re-checks have tests of their own (service-wait.test.ts, recheck.test.ts). A
  // render of the tests has no place too many to read, so this reads that the reading of its places counts the same.
  it('is left where its service is down: the surfaces of its places, each read after all the waiting is done', () => {
    const text = readFileSync(join(here, 'job.ts'), 'utf8');
    const reads = text.slice(text.indexOf('private async readSurfaces('));
    const body = reads.slice(0, reads.indexOf('\n  }\n'));
    expect(body).toContain('if (silent.down || !(await this.fitsVision(');
    expect(body.match(/silent\.note\(\);/g)).toHaveLength(1);
    expect(body.match(/silent\.note\(err\);/g)).toHaveLength(1);
  });

  it('names the service in each wait for the AI, so that an answer after such a failure says it is back', () => {
    const text = readFileSync(join(here, 'job.ts'), 'utf8');
    const waits = text.split('\n').filter((l) => /\b(wait\.outlast|askTwice)\(\w+, /.test(l) && !l.includes('picture'));
    expect(waits.length).toBeGreaterThanOrEqual(6);
    expect(waits.filter((l) => !/\bby: |(vision|ai)Ask\(/.test(l))).toEqual([]);
  });
});

describe("a render's chunks", () => {
  // The job's own run needs a database (render.int.test.ts); this reads what its code does with a failed render's chunks.
  it('are deleted only once its video is stored: a render that failed keeps them, and Retry on its job takes them', () => {
    const lines = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'job.ts'), 'utf8').split('\n');
    const deletes = lines.flatMap((l, i) => (l.includes('deleteChunks(') ? [i] : []));
    expect(deletes).toHaveLength(1);
    // The one deletion is the finished render's, beside the other leftovers of its stored video.
    expect(lines[deletes[0]! - 1]).toMatch(/silentKeys.*storage\.delete\(key\)/);
  });
});

// ── Every catch that carries on after a provider's failure ───────────────────

const here = dirname(fileURLToPath(import.meta.url));
const FILES = ['job.ts', 'gap-reader.ts', '../cast/service.ts'];

interface Catch {
  at: string;
  body: string[];
}

/** The catch blocks of a file (its code is formatted: a block ends at the first line as far in as the line that opens it). */
function catchesOf(file: string): Catch[] {
  const lines = readFileSync(join(here, file), 'utf8').split('\n');
  const out: Catch[] = [];
  lines.forEach((line, i) => {
    if (!/\bcatch \((err|caught)[^)]*\) \{$|\.catch\(\((err|caught)[^)]*\) => \{$/.test(line)) return;
    const indent = line.length - line.trimStart().length;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (l.trim() && l.length - l.trimStart().length <= indent) break;
      body.push(l.trim());
    }
    out.push({ at: `${file}:${i + 1}`, body });
  });
  return out;
}

const code = (c: Catch) => c.body.filter((l) => l && !l.startsWith('//'));
/** A catch that carries on after a provider's failure: it names one, and does not simply throw everything on. */
const carriesOn = (c: Catch) => code(c).some((l) => /instanceof ProviderError|stopsTheJob\(/.test(l)) && code(c).some((l) => /\breturn\b|\bcontinue\b|\.push\(|\.set\(|\.warn\(/.test(l));

describe("a render's catches that carry on after a provider's failure", () => {
  const found = FILES.flatMap(catchesOf).filter(carriesOn);
  // The art director's ask is a function of its own with no job to ask: a stop while it runs is caught by the step that
  // saves its answer (StepCheckpoint.step saves nothing a job worked out while it was being stopped).
  const noJob = (c: Catch) => code(c).some((l) => l.includes('the art director call failed'));

  it('finds them: the model calls of the render, its drawings and their checks', () => {
    const texts = found.map((c) => code(c).join('\n'));
    for (const marker of ['not read by the director', 'the choreographer call failed', 'the review call failed', 'return { failed: err }', 'the art director call failed', 'miss(kind, key, err.message)', "return 'unchecked'", 'the gap reader could not be asked', 'set surfaces could not be read']) {
      expect(texts.some((t) => t.includes(marker)), marker).toBe(true);
    }
    expect(found.length).toBeGreaterThanOrEqual(14);
  });

  it('throw first when the job is being stopped: a call the stop cut short is not a call that failed', () => {
    const unguarded = found.filter((c) => !noJob(c) && !/^(this\.)?(ctx|deps)\.signal\??\.throwIfAborted\(\);$/.test(code(c)[0] ?? '')).map((c) => `${c.at}: ${code(c)[0]}`);
    expect(unguarded).toEqual([]);
  });

  it("throw on an account that refuses every call, before the provider's failure is looked at for anything else", () => {
    const swallowed = found
      .filter((c) => {
        const lines = code(c);
        const stops = /^if \(stopsTheJob\(err, [\w.]+\)( \|\| (isPassing|ending)\(err\))?\) throw /;
        const stop = lines.findIndex((l) => stops.test(l));
        const named = lines.findIndex((l) => l.includes('instanceof ProviderError'));
        return stop < 0 || (named >= 0 && named < stop);
      })
      .map((c) => c.at);
    expect(swallowed).toEqual([]);
  });
});
