import { ProviderError } from '@docengine/providers';

/**
 * KI-969: a render waits out a service that is not answering.
 *
 * One passing fault at the drawing service (no answer, a rate limit, a 5xx) left people out of a video for good after
 * twelve seconds of trying, and one at the AI service was saved as the answer of the step in hand ("simply staged",
 * "not read"). The call is now made again after 30 seconds, then 1, 2, 5, 10 and 15 minutes, until 45 minutes of one
 * try of the render are lost to it. The time a call hung before it failed counts among them: the AI client alone lets
 * one request hang for half an hour, and sends it again. A service still down after that ends the try with the failure
 * it gave, which the job's own retry takes up: the drawings made and the steps saved are kept.
 *
 * The waits are ordinary timers, so the job's heartbeat goes on, and they end at once when the job is stopped.
 */

/** The pauses before a service is asked again, in order; the last one is used again until the time is up. */
export const SERVICE_PAUSES_MS: readonly number[] = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000];

/** How long one try of a render waits in all, whichever services it waits for, its failed calls' time included. */
export const SERVICE_WAIT_MS = 45 * 60_000;

/** The pause after a service failed `failures` times in a row, `waitedMs` waited already; null: the time is used up. */
export function pauseFor(failures: number, waitedMs: number): number | null {
  const left = SERVICE_WAIT_MS - waitedMs;
  if (left <= 0) return null;
  return Math.min(left, SERVICE_PAUSES_MS[Math.min(Math.max(1, failures), SERVICE_PAUSES_MS.length) - 1]!);
}

/**
 * KI-904: an answer that is not JSON at all ("<task>: output was not valid JSON", "<task>: structured output was not
 * valid JSON") is a mismatch too, asked again with the error: unmatched, it used up one of the render's attempts.
 */
export const isSchemaMismatch = (err: ProviderError) =>
  /output did not match|did not match the schema|invalid json|not valid json/i.test(err.message);

/**
 * Whether a failure is the service's and passes: no answer, a rate limit, a 5xx. An answer that does not match its
 * schema is marked as worth asking again too, but the service did answer: there is nothing to wait for.
 */
export const isPassing = (err: unknown): boolean =>
  err instanceof ProviderError && err.retryable && !isSchemaMismatch(err);

/** What the network says when no connection was made, so that nothing asked for can have been done or charged. */
const NEVER_SENT: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Whether the service may have done, and charged for, a call that failed: no status and no usage came back, and nothing
 * says the request never left. The ledger books such a call at nothing, so the render counts its estimate itself.
 */
export function mayBeCharged(err: ProviderError): boolean {
  if (err.status !== undefined || err.meta) return false;
  let cause: unknown = err.cause;
  for (let depth = 0; depth < 5 && cause && typeof cause === 'object'; depth++) {
    if (NEVER_SENT.has(String((cause as { code?: unknown }).code))) return false;
    cause = (cause as { cause?: unknown }).cause;
  }
  return true;
}

/** The note an ask made again carries when the answer before it did not match its schema. */
export const answerAgain = (message: string): string =>
  `YOUR PREVIOUS ANSWER WAS REJECTED by validation: ${message.slice(0, 1500)}. ` +
  'Answer the same question again, with every field exactly as the schema defines it.';

/** "30 seconds", "1 minute", "12 minutes". */
export function pauseWords(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)} seconds`;
  const minutes = Math.round(ms / 60_000);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** Resolves after `ms`, or as soon as the job is stopped. */
const sleepFor = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

/** The clock of the waits (the real one unless given: tests never wait). */
export interface ServiceClock {
  now: () => number;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface ServiceWaitOptions {
  /** The job's stop: a wait ends on it at once, and throws it. */
  signal: AbortSignal;
  /** What the provider with this name is called to the owner ("drawing service"). */
  service: (provider: string) => string;
  /** Writes a progress line. */
  say: (line: string, data: Record<string, unknown>) => Promise<unknown>;
  clock?: ServiceClock;
}

/** What `outlast` is told of a call: its estimate, and whether one more still fits under the render's ceiling. */
export interface OutlastOptions {
  usd?: number | null;
  /** Asked before each repeat (the first ask is the caller's to allow); false: the call is not made again. */
  fits?: () => Promise<boolean>;
}

/** The waits of one try of a render: one budget of time for all its services. */
export class ServiceWait {
  private waited = 0;
  /** The moment up to which time is counted in `waited`: calls and waits that overlap are counted once. */
  private countedTo = 0;
  private unsure = 0;
  /** Failures in a row, by provider. */
  private readonly failures = new Map<string, number>();
  /** The wait in progress, by provider: calls made at the same time wait for the service together, once. */
  private readonly waiting = new Map<string, Promise<boolean>>();
  private readonly clock: ServiceClock;

  constructor(private readonly o: ServiceWaitOptions) {
    this.clock = o.clock ?? { now: () => performance.now(), sleep: sleepFor };
  }

  /** What the calls that failed without an answer may have cost, though the ledger has them at nothing. */
  get unsureUsd(): number {
    return this.unsure;
  }

  /**
   * The call's answer, the call made again for as long as its service is only not answering. Throws the job's stop, any
   * failure that does not pass, and the service's own failure once the time is used up or the ceiling has no room for
   * another ask.
   */
  async outlast<T>(call: () => Promise<T>, opts: OutlastOptions = {}): Promise<T> {
    let failed: string | null = null;
    for (;;) {
      const from = this.clock.now();
      try {
        const answer = await call();
        if (failed) await this.answers(failed);
        return answer;
      } catch (err) {
        this.o.signal.throwIfAborted();
        if (!(err instanceof ProviderError) || !isPassing(err)) {
          // It answered, though not with what was asked for. Any other failure (the ceiling's) says nothing of it.
          if (failed && err instanceof ProviderError && err.provider === failed) await this.answers(failed);
          throw err;
        }
        this.count(from);
        if (mayBeCharged(err)) this.unsure += opts.usd ?? 0;
        if (!(await this.pause(err.provider))) throw err;
        if (opts.fits && !(await opts.fits())) throw err;
        failed = err.provider;
      }
    }
  }

  /** Waits for a service that failed once more; false: the time is used up, nothing was waited. */
  private pause(provider: string): Promise<boolean> {
    const going = this.waiting.get(provider);
    if (going) return going;
    const wait = this.once(provider).finally(() => this.waiting.delete(provider));
    this.waiting.set(provider, wait);
    return wait;
  }

  private async once(provider: string): Promise<boolean> {
    const failures = (this.failures.get(provider) ?? 0) + 1;
    const ms = pauseFor(failures, this.waited);
    if (ms === null) return false;
    this.failures.set(provider, failures);
    const service = this.o.service(provider);
    const line = `The ${service} is not answering; waiting, nothing is lost (it is asked again in ${pauseWords(ms)})`;
    await this.o.say(line, { waitingFor: service, waitMs: ms });
    const from = this.clock.now();
    await this.clock.sleep(ms, this.o.signal);
    this.o.signal.throwIfAborted();
    this.count(from);
    return true;
  }

  /** Counts the time since `from` as lost to a service, but for what is counted already. */
  private count(from: number): void {
    const now = this.clock.now();
    this.waited += Math.max(0, now - Math.max(from, this.countedTo));
    this.countedTo = Math.max(this.countedTo, now);
  }

  /** The service answered after it had failed: its next failure starts from the shortest pause again. */
  private async answers(provider: string): Promise<void> {
    if (!this.failures.delete(provider)) return;
    const service = this.o.service(provider);
    await this.o.say(`The ${service} is answering again; going on`, { answering: service });
  }
}
