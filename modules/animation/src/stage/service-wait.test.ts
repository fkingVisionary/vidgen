import { NonRetryableError } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';
import { describe, expect, it, vi } from 'vitest';
import { askBatches, type BatchAsked } from './look.ts';
import {
  SERVICE_WAIT_MS,
  ServiceWait,
  answerAgain,
  isPassing,
  mayBeCharged,
  pauseFor,
  pauseWords,
  type ServiceClock,
} from './service-wait.ts';

/** KI-969: a render waits for a service that is not answering. Every clock here is a fake: no test waits. */

const MIN = 60_000;
const busy = (provider = 'images') => new ProviderError(provider, 'HTTP 503: busy', true, { status: 503 });
const mismatch = () => new ProviderError('ai', 'task: output did not match the schema: scenes: too small', true);

/** What a request that never got its answer fails with, by its network code. */
const unfetched = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

/** A clock whose sleeps end at once and are written down; `pass` lets time go by outside them (a call that hangs). */
function fakeClock() {
  let at = 1_000;
  const slept: number[] = [];
  const clock: ServiceClock = {
    now: () => at,
    sleep: async (ms) => {
      slept.push(ms);
      at += ms;
    },
  };
  return { clock, slept, pass: (ms: number) => void (at += ms) };
}

function waits(clock?: ServiceClock) {
  const stop = new AbortController();
  const fake = fakeClock();
  const lines: string[] = [];
  const wait = new ServiceWait({
    signal: stop.signal,
    service: (provider) => (provider === 'images' ? 'drawing service' : 'AI service'),
    say: async (line) => lines.push(line),
    clock: clock ?? fake.clock,
  });
  return { wait, stop, lines, slept: fake.slept, pass: fake.pass };
}

/** A call that fails with each of these in turn, then answers. */
const failing = (...errs: Error[]) => {
  const left = [...errs];
  return vi.fn(async () => {
    const err = left.shift();
    if (err) throw err;
    return 'answer';
  });
};

describe('how long a render waits', () => {
  it('30 seconds, 1, 2, 5, 10 and 15 minutes, 45 minutes in all, then no more', () => {
    const pauses: number[] = [];
    let waited = 0;
    for (let failures = 1; ; failures++) {
      const ms = pauseFor(failures, waited);
      if (ms === null) break;
      pauses.push(ms);
      waited += ms;
    }
    expect(pauses).toEqual([30_000, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 11.5 * MIN]);
    expect(waited).toBe(SERVICE_WAIT_MS);
    // Long down after a short trouble: what is left is one pause, never more.
    expect(pauseFor(1, SERVICE_WAIT_MS - 10_000)).toBe(10_000);
    expect(pauseFor(1, SERVICE_WAIT_MS)).toBeNull();
  });

  it.each([
    [30_000, '30 seconds'],
    [MIN, '1 minute'],
    [2 * MIN, '2 minutes'],
    [11.5 * MIN, '12 minutes'],
  ])('says %i ms as "%s"', (ms, words) => expect(pauseWords(ms)).toBe(words));
});

describe('which failures are waited for', () => {
  it.each([
    ['a busy service', busy(), true],
    ['no answer', new ProviderError('images', 'the request timed out', true), true],
    ['a rate limit', new ProviderError('ai', 'HTTP 429', true, { status: 429 }), true],
    ['an answer that does not match its schema', mismatch(), false],
    ['an answer that is not JSON', new ProviderError('ai', 'task: output was not valid JSON', true), false],
    ['a refusal', new ProviderError('images', 'HTTP 400', false, { status: 400 }), false],
    ['a failure of the system', new Error('boom'), false],
    ['nothing', undefined, false],
  ])('%s: %s', (_what, err, passes) => expect(isPassing(err)).toBe(passes));

  it.each([
    ['no answer came back', new ProviderError('images', 'timed out', true), true],
    ['it answered that it is busy', busy(), false],
    [
      'its usage is known, and in the ledger',
      new ProviderError('ai', 'cut off', true, { meta: { provider: 'ai', mock: false, latencyMs: 1 } as never }),
      false,
    ],
    ['no connection was made', new ProviderError('images', 'down', true, { cause: unfetched('ECONNREFUSED') }), false],
    ['the connection was cut', new ProviderError('images', 'down', true, { cause: unfetched('ECONNRESET') }), true],
  ])('may have been charged for when %s: %s', (_what, err, charged) => expect(mayBeCharged(err)).toBe(charged));
});

describe('a call outlasts its service', () => {
  it('is made again after each pause until the service answers, and says so', async () => {
    const t = waits();
    const call = failing(busy(), busy(), busy());
    await expect(t.wait.outlast(call)).resolves.toBe('answer');
    expect(call).toHaveBeenCalledTimes(4);
    expect(t.slept).toEqual([30_000, MIN, 2 * MIN]);
    expect(t.lines).toEqual([
      'The drawing service is not answering; waiting, nothing is lost (it is asked again in 30 seconds)',
      'The drawing service is not answering; waiting, nothing is lost (it is asked again in 1 minute)',
      'The drawing service is not answering; waiting, nothing is lost (it is asked again in 2 minutes)',
      'The drawing service is answering again; going on',
    ]);
    // It answered: a later failure starts from the shortest pause again, its time still counted with the first's.
    await t.wait.outlast(failing(busy()));
    expect(t.slept.slice(3)).toEqual([30_000]);
  });

  it('gives a service still down after 45 minutes as it failed, and no later call is waited for', async () => {
    const t = waits();
    const last = busy();
    const down = vi.fn(async () => {
      throw last;
    });
    await expect(t.wait.outlast(down)).rejects.toBe(last);
    expect(down).toHaveBeenCalledTimes(8);
    expect(t.slept.reduce((a, b) => a + b, 0)).toBe(SERVICE_WAIT_MS);
    // One budget for the whole try of the render, whichever service it is.
    const ai = failing(busy('ai'));
    await expect(t.wait.outlast(ai)).rejects.toMatchObject({ provider: 'ai' });
    expect(ai).toHaveBeenCalledTimes(1);
    expect(t.slept).toHaveLength(7);
  });

  it('counts the time a call hung before it failed: a hanging service does not hold the render for hours', async () => {
    const t = waits();
    const hung = (ms: number) =>
      vi.fn(async () => {
        t.pass(ms);
        throw busy('ai');
      });
    const minutes = hung(4 * MIN);
    await expect(t.wait.outlast(minutes)).rejects.toMatchObject({ provider: 'ai' });
    // 4 minutes for each call, and the pauses between them; the last pause is what was left of the 45 minutes.
    expect(t.slept).toEqual([30_000, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 2.5 * MIN]);
    expect(minutes).toHaveBeenCalledTimes(7);
    // One that hung longer than the whole of it is not waited for: the job's own retry takes it up.
    const long = waits();
    const hour = vi.fn(async () => {
      long.pass(60 * MIN);
      throw busy('ai');
    });
    await expect(long.wait.outlast(hour)).rejects.toMatchObject({ provider: 'ai' });
    expect(hour).toHaveBeenCalledTimes(1);
    expect(long.slept).toEqual([]);
  });

  it('counts time once where calls overlap, and never the time a call that answered took', async () => {
    const t = waits();
    const slow = async () => {
      t.pass(20 * MIN);
      return 'answer';
    };
    // Its own work is long, and only then does the service fail for a moment, inside a call that waits by itself.
    const inner = failing(busy());
    await t.wait.outlast(async () => {
      await slow();
      return t.wait.outlast(inner);
    });
    await t.wait.outlast(slow);
    // Half a minute is counted so far: the next failure has all the rest.
    const down = vi.fn(async () => {
      throw busy();
    });
    await expect(t.wait.outlast(down)).rejects.toMatchObject({ provider: 'images' });
    expect(t.slept.reduce((a, b) => a + b, 0)).toBe(SERVICE_WAIT_MS);
  });

  it('says a service answers again only when it did: not when the ceiling had no room for another ask', async () => {
    const t = waits();
    await expect(t.wait.outlast(failing(busy(), new Error('over the ceiling')))).rejects.toThrow('over the ceiling');
    expect(t.lines.filter((l) => l.includes('answering again'))).toEqual([]);
    await expect(t.wait.outlast(failing(busy('ai'), mismatch()))).rejects.toThrow('did not match');
    expect(t.lines.at(-1)).toBe('The AI service is answering again; going on');
  });

  it('throws at once what waiting does not mend', async () => {
    for (const err of [mismatch(), new ProviderError('ai', 'HTTP 401', false, { status: 401 }), new Error('boom')]) {
      const t = waits();
      const call = failing(err);
      await expect(t.wait.outlast(call)).rejects.toBe(err);
      expect(call).toHaveBeenCalledTimes(1);
      expect(t.slept).toEqual([]);
    }
  });

  it('ends at once when the job is stopped, with the stop and not the failure', async () => {
    const t = waits({ now: Date.now, sleep: async () => t.stop.abort(new NonRetryableError('stopped')) });
    const call = failing(busy(), busy());
    await expect(t.wait.outlast(call)).rejects.toThrow('stopped');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("the render's own sleep ends when the job is stopped, not when its pause is over", async () => {
    const stop = new AbortController();
    const wait = new ServiceWait({
      signal: stop.signal,
      service: () => 'AI service',
      say: async () => setTimeout(() => stop.abort(new Error('the worker is shutting down')), 5),
    });
    const from = Date.now();
    await expect(wait.outlast(failing(busy()))).rejects.toThrow('the worker is shutting down');
    expect(Date.now() - from).toBeLessThan(5_000);
  });

  it('asks the ceiling before each repeat, and gives the failure where it has no room', async () => {
    const t = waits();
    const room = [true, false];
    const fits = vi.fn(async () => room.shift()!);
    const last = busy();
    const call = failing(busy(), last, busy());
    await expect(t.wait.outlast(call, { usd: 0.1, fits })).rejects.toBe(last);
    expect(call).toHaveBeenCalledTimes(2);
    expect(fits).toHaveBeenCalledTimes(2);
    // The service answered each time: nothing it may have charged for.
    expect(t.wait.unsureUsd).toBe(0);
  });

  it('counts a call that got no answer at what it may have cost, which the ledger does not have', async () => {
    const t = waits();
    const silent = () => new ProviderError('images', 'the request timed out', true);
    await t.wait.outlast(failing(silent(), busy(), silent()), { usd: 0.05 });
    expect(t.wait.unsureUsd).toBeCloseTo(0.1, 9);
  });

  it('calls made at the same time wait for the service together', async () => {
    const t = waits();
    await Promise.all([1, 2, 3].map(() => t.wait.outlast(failing(busy()))));
    expect(t.slept).toEqual([30_000]);
    expect(t.lines.filter((l) => l.includes('not answering'))).toHaveLength(1);
  });
});

describe('a look batch whose call failed is asked about once more, after the rest', () => {
  type Ask = (batch: string, before: ProviderError | null) => Promise<BatchAsked<string>>;
  const run = async (answers: Record<string, BatchAsked<string>[]>) => {
    const asked: string[] = [];
    const ask: Ask = async (batch, before) => {
      asked.push(before ? `${batch} again` : batch);
      return answers[batch]!.shift()!;
    };
    return { got: await askBatches(Object.keys(answers), ask), asked };
  };
  const refused = new ProviderError('ai', 'HTTP 400', false, { status: 400 });

  it('in the order of the scenes, whichever answered first', async () => {
    const r = await run({
      a: [{ failed: mismatch() }, { answer: 'A' }],
      b: [{ answer: 'B' }],
      c: [{ failed: busy('ai') }, { answer: 'C' }],
    });
    expect(r.asked).toEqual(['a', 'b', 'c', 'a again', 'c again']);
    expect(r.got).toEqual([{ answer: 'A' }, { answer: 'B' }, { answer: 'C' }]);
  });

  it('no batch after one the service does not answer for a second time: it is down after all the waiting', async () => {
    const r = await run({
      a: [{ failed: busy('ai') }, { failed: busy('ai') }],
      b: [{ answer: 'B' }],
      c: [{ failed: mismatch() }, { answer: 'C' }],
    });
    expect(r.asked).toEqual(['a', 'b', 'c', 'a again']);
    expect(r.got.map((g) => ('answer' in g ? g.answer : 'failed'))).toEqual(['failed', 'B', 'failed']);
  });

  it('never a third time, nor one refused for good or over the ceiling; it is never thrown for', async () => {
    const twice = [mismatch(), mismatch()] as const;
    const r = await run({
      a: [{ failed: twice[0] }, { failed: twice[1] }],
      b: [{ failed: refused }],
      c: [{ notAsked: 'c: over the ceiling' }],
      d: [{ failed: twice[0] }, { notAsked: 'd: over the ceiling' }],
    });
    expect(r.asked).toEqual(['a', 'b', 'c', 'd', 'a again', 'd again']);
    const [a, b, d] = [{ failed: twice[0] }, { failed: refused }, { failed: twice[0] }];
    expect(r.got).toEqual([a, b, { notAsked: 'c: over the ceiling' }, d]);
  });

  it('a mismatch is told what was wrong with the answer before it', () => {
    const said = answerAgain(mismatch().message);
    expect(said).toMatch(/^YOUR PREVIOUS ANSWER WAS REJECTED by validation: \[ai\] task: output did not match/);
    expect(answerAgain('x'.repeat(9_000)).length).toBeLessThan(1_800);
  });
});
