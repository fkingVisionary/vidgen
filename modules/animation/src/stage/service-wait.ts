import { ProviderError, noSuchObject } from '@docengine/providers';

/**
 * KI-969: a render waits out a service that is not answering.
 *
 * One passing fault at the drawing service (no answer, a rate limit, a 5xx) left people out of a video for good after
 * twelve seconds of trying, and one at the AI service was saved as the answer of the step in hand ("simply staged",
 * "not read"). The call is now made again after 30 seconds, then 1, 2, 5, 10 and 15 minutes, until 45 minutes of one
 * try of the render are lost to it. A service that came back is given two minutes more where fewer are left, so that
 * its next busy moment does not end the try (SERVICE_AGAIN_MS). A service still down after that ends the try with the
 * failure it gave, which the job's own retry takes up: the drawings made and the steps saved are kept.
 *
 * The time a call hung before it failed counts too, but no call is cut short: the AI client alone lets one request hang
 * for half an hour, and sends it again twice. One made as the time runs out still takes that long. Where a render goes
 * on without what a call was for, it stops asking after two such calls in a row (SilentCalls).
 *
 * One picture the service does not make while it makes others is not a service that is down: a render asks for it a few
 * times and goes on with the next one, which tells the two apart (PictureFaults).
 *
 * The waits are ordinary timers, so the job's heartbeat goes on, and they end at once when the job is stopped.
 */

/** The pauses before a service is asked again, in order; the last one is used again until the time is up. */
export const SERVICE_PAUSES_MS: readonly number[] = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000];

/** How long one try of a render waits in all, whichever services it waits for, its failed calls' time included. */
export const SERVICE_WAIT_MS = 45 * 60_000;

/**
 * What a render has left to wait, at the least, once a service it waited for answers again: room for the three pauses
 * of FEW_ASKS, the last one cut short. One busy reply of a service just back from a long outage ended a try that had
 * waited the outage out.
 */
export const SERVICE_AGAIN_MS = 2 * 60_000;

/** The most one try of a render waits with all of that time given again. */
export const SERVICE_MOST_MS = 2 * SERVICE_WAIT_MS;

/** How often one picture is asked for before it is left: each time without an answer, or each time not usable. */
export interface PictureAsks {
  /** Asks that got no answer. */
  unanswered: number;
  /** Asks the service answered, and charged for, with a file that cannot be fetched or is no picture. */
  unusable: number;
}

/** A picture asked for a few times only: some minutes, after which the next one is tried (PictureFaults). */
export const FEW_ASKS: Readonly<PictureAsks> = { unanswered: 4, unusable: 3 };

/** One sound effect: asked for as often as a picture while it gets no answer, and never bought twice. */
export const SOUND_ASKS: Readonly<PictureAsks> = { unanswered: 4, unusable: 1 };

/**
 * The pause after a service failed `failures` times in a row, `waitedMs` waited already of `limitMs`; null: the time is
 * used up.
 */
export function pauseFor(failures: number, waitedMs: number, limitMs = SERVICE_WAIT_MS): number | null {
  const left = limitMs - waitedMs;
  if (left <= 0) return null;
  return Math.min(left, SERVICE_PAUSES_MS[Math.min(Math.max(1, failures), SERVICE_PAUSES_MS.length) - 1]!);
}

/**
 * Whether the AI answered, and its answer is not what its schema asks for.
 * KI-904: an answer that is not JSON at all ("<task>: output was not valid JSON", "<task>: structured output was not
 * valid JSON") is a mismatch too, asked again with the error: unmatched, it used up one of the render's attempts.
 *
 * Only the AI's own answers read so (KI-969). A reply cut off on its way ("HTTP 200 response was not valid JSON", from
 * the drawing service) is no answer at all, and is waited for as any other failure that passes: taken for a mismatch,
 * one such reply left a story's only person out of its video, asked for once.
 */
export const isSchemaMismatch = (err: ProviderError) =>
  err.status === undefined &&
  /output did not match|did not match the schema|output was not valid json/i.test(err.message);

/**
 * Whether a failure is the service's and passes: no answer, a rate limit, a 5xx. An answer that does not match its
 * schema is marked as worth asking again too, but the service did answer: there is nothing to wait for.
 */
export const isPassing = (err: unknown): boolean =>
  err instanceof ProviderError && err.retryable && !isSchemaMismatch(err);

/**
 * KI-970: whether a failure is the file storage's own: it did not answer, or it refused. Not that a file is missing,
 * which is an answer. A render goes on without what some files are read for (the light of a place, its furniture, its
 * sky, the white left in a drawing): right for a file that is not there or cannot be read, but an outage taken for one
 * made a plainer video, and nobody was told. This failure ends the try instead, and the job waits for the storage.
 */
export const storageFailed = (err: unknown, storage: { info: { name: string } }): boolean =>
  err instanceof ProviderError && err.provider === storage.info.name && !noSuchObject(err);

/**
 * What is asked for, or the job's stop where that comes first (KI-970). For what is read by another part of the system,
 * which knows no job: the narration, whose storage may take minutes to say that it does not answer.
 */
export function orStopped<T>(asked: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    asked.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** After so many calls in a row that got no answer, all their waiting done, the rest of a list is not asked for. */
const SILENT_CALLS = 2;

/**
 * KI-969: the calls of a list whose failures a render goes on without (the look judge's batches, the surfaces of its
 * places, the re-checks of its people). Each is waited for, and once the time is used up each of the rest was still
 * made, for a service known to be down: one that hangs can take the AI client an hour and a half a call.
 */
export class SilentCalls {
  private inARow = 0;

  /** What came of the last call: its failure, or nothing where it was answered. */
  note(failed?: unknown): void {
    this.inARow = isPassing(failed) ? this.inARow + 1 : 0;
  }

  /** Whether the service is down, so that no more of the list is asked for. */
  get down(): boolean {
    return this.inARow >= SILENT_CALLS;
  }
}

/** What the network says when no connection was made, so that nothing asked for can have been done or charged. */
const NEVER_SENT: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Whether a failure with a status came once the reply had begun. A streamed answer opens with HTTP 200, so the AI
 * client's own failure there has no status, and the provider's is the one that kind of failure stands for (KI-971).
 */
const inAnswer = (err: ProviderError): boolean =>
  !!err.cause && typeof err.cause === 'object' && 'status' in err.cause && err.cause.status === undefined;

/**
 * Whether the service may have done, and charged for, a call that failed: no usage came back, and either nothing came
 * back at all and nothing says the request never left, or the service had begun its reply (HTTP 2xx) and it was cut
 * off. The ledger books such a call at nothing, so the render counts its estimate itself.
 */
export function mayBeCharged(err: ProviderError): boolean {
  if (err.meta) return false;
  if (err.status !== undefined) return (err.status >= 200 && err.status < 300) || inAnswer(err);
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
  /** Told what may have been charged without an answer, each time it grows: the job keeps it for its next try. */
  owed?: (usd: number) => Promise<unknown>;
  clock?: ServiceClock;
}

/** What `outlast` is told of a call: its estimate, and whether one more still fits under the render's ceiling. */
export interface OutlastOptions {
  usd?: number | null;
  /** The provider called, where an earlier call's failure may have been gone on without: an answer says it is back. */
  by?: string;
  /** Asked before each repeat (the first ask is the caller's to allow); false: the call is not made again. */
  fits?: () => Promise<boolean>;
  /** The call paints one picture: the provider that does, and after how many asks it is left (ServiceWait.left). */
  picture?: { by: string; asks: Readonly<PictureAsks> };
  /** The call makes one sound effect: the same, but it says nothing of the drawing service (`made`, `late`). */
  sound?: { by: string; asks: Readonly<PictureAsks> };
}

/** The waits of one try of a render: one budget of time for all its services. */
export class ServiceWait {
  private waited = 0;
  /** How much may be waited in all: more than at first once a service has come back (SERVICE_AGAIN_MS). */
  private limit = SERVICE_WAIT_MS;
  /** The moment up to which time is counted in `waited`: calls and waits that overlap are counted once. */
  private countedTo = 0;
  private unsure = 0;
  private pictures = 0;
  private latePictures = 0;
  /**
   * The failures already given on, so that a call which waits around another one never waits for the same failure
   * again; `left`: there was still time to wait, but another picture is to be tried first.
   */
  private readonly given = new WeakMap<Error, 'left' | 'down'>();
  /** Failures in a row, by provider. */
  private readonly failures = new Map<string, number>();
  /** The providers said to be not answering, until they answer. */
  private readonly silent = new Set<string>();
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
   * What the job's earlier tries may have been charged so (KI-969): counted under the render's ceiling with this
   * try's own. Forgotten at each new try, it let up to eight tries pass the ceiling by it, each time by as much.
   */
  carry(usd: number): void {
    this.unsure += usd;
  }

  /** How many usable pictures were made in this try of the render: one more says that their service is not down. */
  get made(): number {
    return this.pictures;
  }

  /** How many pictures came, usable or not, only after the service had not answered for them: it was down before. */
  get late(): number {
    return this.latePictures;
  }

  /** Whether this failure is of a picture left after a few asks, with time still left to wait for its service. */
  left(err: unknown): boolean {
    return err instanceof Error && this.given.get(err) === 'left';
  }

  /**
   * The call's answer, the call made again for as long as its service is only not answering. Throws the job's stop, any
   * failure that does not pass, and the service's own failure once the time is used up, the ceiling has no room for
   * another ask, or the one picture has been asked for often enough (`picture`).
   */
  async outlast<T>(call: () => Promise<T>, opts: OutlastOptions = {}): Promise<T> {
    const { picture } = opts;
    const one = picture ?? opts.sound;
    let failed: string | null = null;
    const asked: PictureAsks = { unanswered: 0, unusable: 0 };
    const came = () => {
      if (picture && asked.unanswered && !asked.unusable) this.latePictures += 1;
    };
    for (;;) {
      const from = this.clock.now();
      try {
        const answer = await call();
        came();
        if (picture) this.pictures += 1;
        const back = one?.by ?? opts.by ?? failed;
        if (back) await this.answers(back);
        return answer;
      } catch (err) {
        this.o.signal.throwIfAborted();
        if (!(err instanceof ProviderError) || !isPassing(err)) {
          // It answered, though not with what was asked for. Any other failure (the ceiling's) says nothing of it.
          if (failed && err instanceof ProviderError && err.provider === failed) await this.answers(failed);
          throw err;
        }
        if (this.given.has(err)) throw err;
        this.count(from);
        if (opts.usd && mayBeCharged(err)) {
          this.unsure += opts.usd;
          await this.o.owed?.(this.unsure);
        }
        // A picture's failure that carries its usage: it was made, and what came back cannot be used.
        const how = one && err.meta ? 'unusable' : 'unanswered';
        // The service answers, whatever is wrong with the picture: its pauses start from the shortest again.
        if (how === 'unusable' && this.silent.has(err.provider)) await this.answers(err.provider);
        if (how === 'unusable') came();
        asked[how] += 1;
        if (one && asked[how] >= one.asks[how]) throw this.givenOn(err, 'left');
        // One left after a few asks without an answer starts from the shortest pause, whatever failed before it: only
        // minutes go by before the next picture. (One that is paid for each time is given the longer pauses.)
        const few = how === 'unanswered' && one && one.asks.unanswered !== Infinity;
        if (few) this.failures.set(err.provider, asked.unanswered - 1);
        if (!(await this.pause(err.provider, how))) throw this.givenOn(err, 'down');
        if (opts.fits && !(await opts.fits())) throw this.givenOn(err, 'down');
        failed = err.provider;
      }
    }
  }

  private givenOn(err: ProviderError, how: 'left' | 'down'): ProviderError {
    this.given.set(err, how);
    return err;
  }

  /** Waits for a service that failed once more; false: the time is used up, nothing was waited. */
  private pause(provider: string, how: keyof PictureAsks): Promise<boolean> {
    const going = this.waiting.get(provider);
    if (going) return going;
    const wait = this.once(provider, how).finally(() => this.waiting.delete(provider));
    this.waiting.set(provider, wait);
    return wait;
  }

  private async once(provider: string, how: keyof PictureAsks): Promise<boolean> {
    const failures = (this.failures.get(provider) ?? 0) + 1;
    const ms = pauseFor(failures, this.waited, this.limit);
    if (ms === null) return false;
    this.failures.set(provider, failures);
    const service = this.o.service(provider);
    if (how === 'unanswered') this.silent.add(provider);
    const line =
      how === 'unanswered'
        ? `The ${service} is not answering; waiting, nothing is lost (it is asked again in ${pauseWords(ms)})`
        : `The ${service} made a picture that cannot be used; it is asked for again in ${pauseWords(ms)}`;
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

  /** The service answered after it had failed: its next failure starts from the shortest pause, with time for some. */
  private async answers(provider: string): Promise<void> {
    this.failures.delete(provider);
    if (!this.silent.delete(provider)) return;
    this.limit = Math.max(this.limit, Math.min(this.waited + SERVICE_AGAIN_MS, SERVICE_MOST_MS));
    const service = this.o.service(provider);
    await this.o.say(`The ${service} is answering again; going on`, { answering: service });
  }
}

/** The pictures the tries of a job ended at, by how many did: kept with the job for its next try. */
export type Unmade = Readonly<Record<string, number>>;

/** After so many tries that waited all their time and ended at one same picture, a render leaves it out. */
export const UNMADE_TRIES = 3;
/** What is kept of a picture once it is left out: more than any count of tries, so every later try knows it. */
export const LEFT_OUT = 1_000;

/**
 * KI-969: one picture its service does not make, told from a service that is down. A picture whose request always
 * failed ended every try of its render after 45 minutes, and every Retry, though the service made all the others.
 *
 * A picture not made after FEW_ASKS is asked for again after the others. If the next one came at its first ask, the
 * service was up and the fault is the picture's own: not made then either, it is left out as one the service refused.
 * If the next one had to be waited for too, the service was down for both, which says nothing of the first: it is asked
 * for again as if for the first time. While none is made, the service counts as down: the next picture is waited for
 * with all the time there is, and the try ends if it does not come. Nobody is lost to a service that is down, but in
 * three cases, each with no other picture left to tell by:
 * - A picture that came each time and could not be used. Each ask is paid for, so it is left out after twice FEW_ASKS.
 * - A picture that ended UNMADE_TRIES tries. A Retry of the render gets further than the tries before it; the job's
 *   own next try does not: it may have eight of them (KI-970), and a service that is down for the fourth is down.
 * - A picture both of whose rounds of FEW_ASKS (some four minutes each) fell into a trouble of their own, the first
 *   over by the time the next picture was asked for.
 * One left out in one try of the job is known in the next (`unmade`), which may have no other picture to draw.
 */
export class PictureFaults {
  /** The picture not made, and the counts of those made by then: until one more is, nobody knows whose fault it is. */
  private held: { path: string; made: number; late: number; unusable: boolean } | null = null;
  private readonly own = new Set<string>();
  /** The pictures the render goes on without: not asked for again in this try. */
  readonly without = new Set<string>();

  /** `tries`: the tries the job has had, this one counted. A Retry is a new job, with the counts of the old one. */
  constructor(
    private readonly wait: Pick<ServiceWait, 'made' | 'late' | 'left'>,
    private known: Unmade = {},
    private readonly tries = 1,
  ) {}

  /** What the job keeps for its next try. */
  get unmade(): Unmade {
    return this.known;
  }

  /** A pass over the cast begins: what the pass before it did not settle is asked for as if for the first time. */
  begin(): void {
    this.held = null;
    this.own.clear();
  }

  /** How often the picture that comes now is asked for before it is left. */
  asks(path: string): Readonly<PictureAsks> {
    if (this.held && this.wait.made > this.held.made) this.release();
    const { held } = this;
    if (!held || this.own.has(path) || this.ended(path)) return FEW_ASKS;
    // Of pictures that cannot be used, two in a row are the service's fault (none of its files can be fetched).
    return { unanswered: Infinity, unusable: held.unusable && held.path !== path ? Infinity : FEW_ASKS.unusable };
  }

  /**
   * What becomes of a picture that failed in a way that passes: it is asked for `again` after the others, or left out
   * (`without`), or the service is down and the try of the render `ends`.
   */
  failed(path: string, err: ProviderError): 'again' | 'without' | 'ends' {
    if (!this.wait.left(err)) {
      this.known = { ...this.known, [path]: (this.known[path] ?? 0) + 1 };
      return 'ends';
    }
    if (this.own.has(path) || this.held?.path === path) {
      this.known = { ...this.known, [path]: LEFT_OUT };
      this.without.add(path);
      return 'without';
    }
    if (this.ended(path)) this.own.add(path);
    else {
      // This one was made, if not usable, which tells of the one before it, which got no answer.
      this.release();
      this.held = { path, made: this.wait.made, late: this.wait.late, unusable: !!err.meta };
    }
    return 'again';
  }

  /** One more picture came: the fault of the one before it is its own, unless the service was down for this one too. */
  private release(): void {
    if (this.held && this.wait.late === this.held.late) this.own.add(this.held.path);
    this.held = null;
  }

  /** Ended enough tries to be left out; where the job's own tries make up the count, it has not been retried yet. */
  private ended(path: string): boolean {
    return (this.known[path] ?? 0) >= Math.max(UNMADE_TRIES, this.tries);
  }
}
