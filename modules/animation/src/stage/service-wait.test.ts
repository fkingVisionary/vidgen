import { NonRetryableError } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';
import { describe, expect, it, vi } from 'vitest';
import { askBatches, type BatchAsked } from './look.ts';
import {
  FEW_ASKS,
  LEFT_OUT,
  PictureFaults,
  SERVICE_AGAIN_MS,
  SERVICE_MOST_MS,
  SERVICE_WAIT_MS,
  SOUND_ASKS,
  ServiceWait,
  SilentCalls,
  UNMADE_TRIES,
  answerAgain,
  isPassing,
  isSchemaMismatch,
  mayBeCharged,
  orStopped,
  pauseFor,
  pauseWords,
  storageFailed,
  type ServiceClock,
  type Unmade,
} from './service-wait.ts';

/** KI-969: a render waits for a service that is not answering. Every clock here is a fake: no test waits. */

const MIN = 60_000;
const busy = (provider = 'images') => new ProviderError(provider, 'HTTP 503: busy', true, { status: 503 });
const mismatch = () => new ProviderError('ai', 'task: output did not match the schema: scenes: too small', true);
/** The drawing service's reply cut off on its way, in the words its provider has for it (runware.ts, post). */
const cutReply = () =>
  new ProviderError('images', 'imageInference: HTTP 200 response was not valid JSON', true, { status: 200 });
/** A picture that was made, and charged for, but could not be used (runware.ts, billed). */
const unusable = () =>
  new ProviderError('images', 'Downloading the image failed: HTTP 404', true, {
    status: 200,
    meta: { provider: 'images', model: 'x', mock: false, usage: [] },
  });

/** The AI service overloaded in mid-answer, as its provider reports it (KI-971): its client's error has no status. */
const midAnswer = () =>
  new ProviderError('ai', 'HTTP 529 in mid-answer: Overloaded', true, {
    status: 529,
    cause: Object.assign(new Error('Overloaded'), { status: undefined }),
  });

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

describe('what may have been charged without an answer (KI-969)', () => {
  it('is told each time it grows, to be kept for the next try, which counts it with its own', async () => {
    const owed: number[] = [];
    const lost = () => new ProviderError('images', 'timed out', true);
    const { clock } = fakeClock();
    const of = (wait: ServiceWait) =>
      wait.outlast(failing(lost(), busy(), lost()), { usd: 0.25 }).then(() => wait.unsureUsd);
    const o = {
      signal: new AbortController().signal, service: () => 'drawing service', say: async () => undefined, clock,
      owed: async (usd: number) => void owed.push(usd),
    };
    expect(await of(new ServiceWait(o))).toBe(0.5);
    expect(owed).toEqual([0.25, 0.5]);
    const next = new ServiceWait(o);
    next.carry(owed.at(-1)!);
    expect(next.unsureUsd).toBe(0.5);
    expect(await of(next)).toBe(1);
    expect(owed.at(-1)).toBe(1);
  });
});

describe('a sound effect is waited for as one picture is (KI-969)', () => {
  const sound = { by: 'voice', asks: SOUND_ASKS };

  it('asks four times, some minutes in all, then lets the next one be tried; it says nothing of the pictures', async () => {
    const { wait, slept } = waits();
    const ask = failing(...Array.from({ length: 9 }, () => busy('voice')));
    await expect(wait.outlast(ask, { usd: 0.01, sound })).rejects.toThrow('HTTP 503');
    expect(ask).toHaveBeenCalledTimes(4);
    expect(slept).toEqual([30_000, MIN, 2 * MIN]);
    expect(await wait.outlast(failing(busy('voice')), { usd: 0.01, sound })).toBe('answer');
    expect([wait.made, wait.late]).toEqual([0, 0]);
  });

  it('is not bought twice when what came back cannot be used', async () => {
    const { wait, slept } = waits();
    const ask = failing(unusable(), unusable());
    await expect(wait.outlast(ask, { usd: 0.01, sound })).rejects.toThrow('HTTP 404');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(slept).toEqual([]);
  });
});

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
    ['a reply cut off on its way', cutReply(), true],
    ['an overload once the reply had begun', midAnswer(), true],
    ['a picture that cannot be used', unusable(), true],
    ['a refusal', new ProviderError('images', 'HTTP 400', false, { status: 400 }), false],
    ['a failure of the system', new Error('boom'), false],
    ['nothing', undefined, false],
  ])('%s: %s', (_what, err, passes) => expect(isPassing(err)).toBe(passes));

  it("only the AI's own answers can fail to match a schema", () => {
    expect([mismatch(), cutReply(), unusable(), busy()].map(isSchemaMismatch)).toEqual([true, false, false, false]);
  });

  it.each([
    ['no answer came back', new ProviderError('images', 'timed out', true), true],
    ['it answered that it is busy', busy(), false],
    ['it did the work, and its reply was cut off', cutReply(), true],
    ['it was overloaded once its reply had begun', midAnswer(), true],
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

  it('a service that came back when the time was used up is given some again for its next busy moment', async () => {
    const t = waits();
    const total = () => t.slept.reduce((a, b) => a + b, 0);
    // Seven pauses are the whole of the 45 minutes: it answers just then.
    await expect(t.wait.outlast(failing(...Array.from({ length: 7 }, () => busy())))).resolves.toBe('answer');
    expect(total()).toBe(SERVICE_WAIT_MS);
    await expect(t.wait.outlast(failing(busy()))).resolves.toBe('answer');
    expect(total()).toBe(SERVICE_WAIT_MS + 30_000);
    // Down again for good, it has that little time and no more.
    await expect(t.wait.outlast(vi.fn(async () => Promise.reject(busy())))).rejects.toMatchObject({ status: 503 });
    expect(total()).toBe(SERVICE_WAIT_MS + 30_000 + SERVICE_AGAIN_MS);
    // However often it comes and goes, the try of the render ends in the end.
    const on = waits();
    let answered = 0;
    await expect(
      (async () => {
        for (;; answered++) await on.wait.outlast(failing(busy(), busy()));
      })(),
    ).rejects.toMatchObject({ status: 503 });
    expect(answered).toBeGreaterThan(SERVICE_WAIT_MS / (1.5 * MIN));
    expect(on.slept.reduce((a, b) => a + b, 0)).toBe(SERVICE_MOST_MS);
  });

  it('a failure the render went on without is over once its service answers another call', async () => {
    const t = waits();
    await expect(t.wait.outlast(vi.fn(async () => Promise.reject(busy('ai'))), { by: 'ai' })).rejects.toThrow('busy');
    await t.wait.outlast(failing(), { by: 'ai' });
    expect(t.lines.at(-1)).toBe('The AI service is answering again; going on');
    await expect(t.wait.outlast(failing(busy('ai')), { by: 'ai' })).resolves.toBe('answer');
    expect(t.slept.at(-1)).toBe(30_000);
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
    // Nor has it one whose reply was cut off after the work was done.
    await t.wait.outlast(failing(cutReply()), { usd: 0.05 });
    expect(t.wait.unsureUsd).toBeCloseTo(0.15, 9);
  });

  it('calls made at the same time wait for the service together', async () => {
    const t = waits();
    await Promise.all([1, 2, 3].map(() => t.wait.outlast(failing(busy()))));
    expect(t.slept).toEqual([30_000]);
    expect(t.lines.filter((l) => l.includes('not answering'))).toHaveLength(1);
  });
});

describe('one picture its service does not make is no service that is down', () => {
  /** What one picture is asked for with, and how it fails; none: it is made. */
  type Fails = () => ProviderError | null;

  /**
   * Draws these pictures in turn as a render's pass over its cast does (ensureCast): one to be asked for `again` comes
   * after the rest. What became of it, and how often each picture was asked for.
   */
  async function draw(t: ReturnType<typeof waits>, pictures: Record<string, Fails>, before: Unmade = {}, tries = 1) {
    const faults = new PictureFaults(t.wait, before, tries);
    const asked: Record<string, number> = {};
    const made: string[] = [];
    const queue = Object.keys(pictures);
    for (const path of queue) {
      const call = async () => {
        asked[path] = (asked[path] ?? 0) + 1;
        const err = pictures[path]!();
        if (err) throw err;
        return path;
      };
      try {
        // Around it, as the library's calls are: the wait outside never repeats what the one inside has given up on.
        const picture = { by: 'images', asks: faults.asks(path) };
        made.push(await t.wait.outlast(() => t.wait.outlast(call, { usd: 0.04, picture })));
      } catch (err) {
        const next = faults.failed(path, err as ProviderError);
        if (next === 'ends') return { made, asked, without: [...faults.without], ended: path, unmade: faults.unmade };
        if (next === 'again') queue.push(path);
      }
    }
    return { made, asked, without: [...faults.without], ended: null, unmade: faults.unmade };
  }
  const fine: Fails = () => null;
  const times = (n: number, err: () => ProviderError): Fails => {
    let left = n;
    return () => (left-- > 0 ? err() : null);
  };
  const waited = (t: ReturnType<typeof waits>) => t.slept.reduce((a, b) => a + b, 0);

  it('one that never gets an answer is left out once another is made, after some minutes', async () => {
    const t = waits();
    expect(await draw(t, { a: () => busy(), b: fine, c: fine })).toEqual({
      made: ['b', 'c'],
      asked: { a: 2 * FEW_ASKS.unanswered, b: 1, c: 1 },
      without: ['a'],
      ended: null,
      unmade: { a: LEFT_OUT },
    });
    expect(waited(t)).toBe(7 * MIN);
    // The job's next try has the others already: this one is known, not waited for as if the service were down.
    const next = waits();
    expect(await draw(next, { a: () => busy() }, { a: LEFT_OUT }, 5)).toMatchObject({ without: ['a'], ended: null });
    expect(waited(next)).toBe(7 * MIN);
  });

  it('one that comes each time and cannot be used is paid for a few times, whatever comes after it', async () => {
    for (const rest of [{ b: fine }, {}] as Record<string, Fails>[]) {
      const t = waits();
      const r = await draw(t, { first: fine, a: unusable, ...rest });
      expect(r).toMatchObject({ without: ['a'], ended: null });
      expect(r.asked.a).toBe(2 * FEW_ASKS.unusable);
      // With no other one to tell by, the same asks are spread over more time.
      expect(waited(t)).toBe(rest.b ? 3 * MIN : 8.5 * MIN);
      // Its service is never said to be silent, nor to be answering again.
      const line = 'The drawing service made a picture that cannot be used; it is asked for again in 30 seconds';
      expect(t.lines[0]).toBe(line);
      expect(t.lines.filter((l) => l.includes('answering'))).toEqual([]);
      // The ledger has what each of them cost.
      expect(t.wait.unsureUsd).toBe(0);
    }
  });

  it('one without an answer and one not usable after it: the service made that one, so both are left out', async () => {
    const t = waits();
    const r = await draw(t, { a: () => busy(), b: unusable });
    expect(r).toMatchObject({ without: ['a', 'b'], ended: null });
    expect(r.asked).toEqual({ a: 2 * FEW_ASKS.unanswered, b: 2 * FEW_ASKS.unusable });
    expect(waited(t)).toBe(10 * MIN);
    expect(t.lines.filter((l) => l.includes('answering again'))).toHaveLength(2);
  });

  it('nobody is left out while the service is down: the next picture is waited for with all the time', async () => {
    for (const err of [() => busy(), unusable]) {
      const t = waits();
      const r = await draw(t, { a: err, b: err, c: err });
      expect(r).toMatchObject({ made: [], without: [], ended: 'b', unmade: { b: 1 } });
      expect(r.asked.c).toBeUndefined();
      expect(waited(t)).toBe(SERVICE_WAIT_MS);
    }
  });

  it('a service back in time makes them all, the first as well', async () => {
    for (const err of [() => busy(), unusable]) {
      const t = waits();
      // Down for all of the first one's asks and three of the next one's.
      const r = await draw(t, { a: times(4, err), b: times(3, err), c: fine });
      expect(r).toMatchObject({ without: [], ended: null });
      expect([...r.made].sort()).toEqual(['a', 'b', 'c']);
    }
  });

  it('one that met two outages is not left out: the next one had to wait for the service as well', async () => {
    const t = waits();
    // The first outage takes all its asks and one of the next one's; the second takes all its asks again.
    const r = await draw(t, { a: times(9, busy), b: times(1, busy), c: fine });
    expect(r).toMatchObject({ made: ['b', 'c', 'a'], without: [], ended: null });
    // Nor where what came next after the wait could not be used at first.
    const bad = [busy(), unusable()];
    const other = await draw(waits(), { a: times(9, busy), b: () => bad.shift() ?? null, c: fine });
    expect(other).toMatchObject({ made: ['b', 'c', 'a'], without: [], ended: null });
    // One that never comes at all is then the last one, with none to tell by: it ends its try, as the next test has it.
    const never = await draw(waits(), { a: () => busy(), b: times(1, busy), c: fine, d: fine });
    expect(never).toMatchObject({ made: ['b', 'c', 'd'], ended: 'a', without: [] });
  });

  it('the last one alone ends each try of its job, eight at most, and is left out by a Retry after three', async () => {
    let before: Unmade = {};
    // KI-970: a job has more than three tries where some got something done. A service down for all of them is down.
    for (let tries = 1; tries <= 8; tries++) {
      const t = waits();
      const r = await draw(t, { a: fine, b: () => busy() }, before, tries);
      expect(r).toMatchObject({ made: ['a'], without: [], ended: 'b', unmade: { b: tries } });
      expect(waited(t)).toBe(SERVICE_WAIT_MS);
      before = r.unmade;
    }
    const last = await draw(waits(), { a: fine, b: () => busy() }, before);
    expect(last).toMatchObject({ made: ['a'], without: ['b'], ended: null });
    // One that is made after all is not left out for the tries before it.
    expect(await draw(waits(), { a: fine, b: fine }, before)).toMatchObject({ made: ['a', 'b'], without: [] });
  });

  it('two that are never made, one after the other, do not end every try: the one after them tells', async () => {
    const pictures = { a: () => busy(), b: () => busy(), c: fine };
    let before: Unmade = {};
    for (let tries = 1; tries <= UNMADE_TRIES; tries++) before = (await draw(waits(), pictures, before)).unmade;
    expect(before).toEqual({ b: UNMADE_TRIES });
    expect(await draw(waits(), pictures, before)).toMatchObject({ made: ['c'], without: ['a', 'b'], ended: null });
    // Not where the service is down for all of them: then the try ends at the third.
    const down = await draw(waits(), { ...pictures, c: () => busy() }, before);
    expect(down).toMatchObject({ made: [], without: [], ended: 'c', unmade: { b: UNMADE_TRIES, c: 1 } });
  });
});

describe('a look batch whose call failed is asked about once more, after the rest', () => {
  type Ask = (batch: string, before: ProviderError | null) => Promise<BatchAsked<string>>;
  const run = async (answers: Record<string, BatchAsked<string>[]>, kept: Record<string, string> = {}) => {
    const asked: string[] = [];
    const ask: Ask = async (batch, before) => {
      asked.push(before ? `${batch} again` : batch);
      return answers[batch]!.shift()!;
    };
    return { ...(await askBatches(Object.keys(answers), ask, (batch) => kept[batch])), asked };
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
    // It did answer for another one after the first failed: that batch's fault is its own, and nothing waits for it.
    expect(r.down).toBeNull();
  });

  it('says the service is down where it answered for none since, whatever it had answered before', async () => {
    const last = busy('ai');
    const r = await run({
      a: [{ answer: 'A' }],
      b: [{ failed: busy('ai') }, { failed: busy('ai') }],
      c: [{ failed: refused }],
    });
    expect(r.asked).toEqual(['a', 'b', 'c', 'b again']);
    expect(r.down).toMatchObject({ provider: 'ai', status: 503 });
    // Asked once more by the next try: only those it has no answer for, and what it kept says nothing of the service.
    const next = await run({ a: [], b: [{ answer: 'B' }], c: [{ failed: last }, { answer: 'C' }] }, { a: 'A' });
    expect(next.asked).toEqual(['b', 'c', 'c again']);
    expect(next.got).toEqual([{ answer: 'A' }, { answer: 'B' }, { answer: 'C' }]);
    expect(next.down).toBeNull();
    const still = await run({ a: [], b: [{ failed: last }, { failed: last }], c: [] }, { a: 'A', c: 'C' });
    expect(still.down).toBe(last);
  });

  it('asks for no more once it did not answer for two in a row, which may each have hung for hours', async () => {
    const last = busy('ai');
    const r = await run(
      { a: [{ failed: busy('ai') }], b: [{ failed: last }], c: [], d: [{ answer: 'D' }], e: [] },
      { d: 'D' },
    );
    expect(r.asked).toEqual(['a', 'b']);
    // The rest stand as the last one failed; what an earlier try kept is still used.
    expect(r.got.slice(1)).toEqual([{ failed: last }, { failed: last }, { answer: 'D' }, { failed: last }]);
    expect(r.down).toMatchObject({ provider: 'ai', status: 503 });
  });

  it.each([
    ['one', [busy()], false],
    ['two in a row', [busy(), busy()], true],
    ['two with an answer between them', [busy(), undefined, busy()], false],
    ['two with a refusal between them', [busy(), refused, busy()], false],
    ['two answers that match no schema', [mismatch(), mismatch()], false],
  ])('a service that gave no answer to %s', (_what, calls, down) => {
    const silent = new SilentCalls();
    for (const failed of calls) silent.note(failed);
    expect(silent.down).toBe(down);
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
    expect(r.down).toBeNull();
  });

  it('a mismatch is told what was wrong with the answer before it', () => {
    const said = answerAgain(mismatch().message);
    expect(said).toMatch(/^YOUR PREVIOUS ANSWER WAS REJECTED by validation: \[ai\] task: output did not match/);
    expect(answerAgain('x'.repeat(9_000)).length).toBeLessThan(1_800);
  });
});

describe('an outage of the file storage is not a file that cannot be read (KI-970)', () => {
  const storage = { info: { name: 'store' } };
  it.each<[string, unknown, boolean]>([
    ['no answer', new ProviderError('store', 'GET a.png: fetch failed', true), true],
    ['trouble of its own', new ProviderError('store', 'GET a.png: HTTP 503', true, { status: 503 }), true],
    ['a refusal, which every file would get', new ProviderError('store', 'HTTP 403', false, { status: 403 }), true],
    ['a missing file: an answer', new ProviderError('store', 'HTTP 404', false, { status: 404 }), false],
    ["another service's failure", new ProviderError('images', 'HTTP 503', true, { status: 503 }), false],
    ['a file that arrived and is no picture', new Error('Input buffer contains unsupported image format'), false],
  ])('%s', (_what, err, failed) => expect(storageFailed(err, storage)).toBe(failed));
});

describe('what another part of the system reads for the job ends with the job (KI-970)', () => {
  it('gives the answer or its failure, and the stop at once where that comes first', async () => {
    const job = new AbortController();
    expect(await orStopped(Promise.resolve('narration'), job.signal)).toBe('narration');
    await expect(orStopped(Promise.reject(busy('store')), job.signal)).rejects.toMatchObject({ provider: 'store' });
    const never = orStopped(new Promise<string>(() => {}), job.signal);
    const stop = new Error('stopped');
    job.abort(stop);
    await expect(never).rejects.toBe(stop);
    await expect(orStopped(new Promise<string>(() => {}), job.signal)).rejects.toBe(stop);
  });
});
