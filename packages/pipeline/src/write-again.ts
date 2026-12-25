import { transactionMayPass } from './retry.ts';

/** The pauses before what could not be written is written again: a database restart is over within them (KI-970). */
export const WRITE_PAUSES_MS: readonly number[] = [1_000, 3_000, 10_000, 30_000, 60_000];

export interface WriteAgainOptions {
  /** A stop ends the pause and leaves one last run. Absent: nothing stops it (a test's context). */
  signal?: AbortSignal | undefined;
  pausesMs?: readonly number[] | undefined;
  /** Told before each pause. */
  onPause?: ((err: unknown, pauseMs: number) => void) | undefined;
}

/**
 * One write (or one transaction), done again after each pause while the database is away, busy, or met another
 * transaction (KI-970). For what stands for work already done or paid for: a job's outcome, the answer of a paid call,
 * a job's saved progress. It must be right to do twice, since the answer to a write that was saved can be lost.
 */
export async function writeAgain<T>(write: () => Promise<T>, o: WriteAgainOptions = {}): Promise<T> {
  const pausesMs = o.pausesMs ?? WRITE_PAUSES_MS;
  for (let run = 0; ; run++) {
    const stopping = o.signal?.aborted;
    try {
      return await write();
    } catch (err) {
      const pause = pausesMs[run];
      if (pause === undefined || stopping || !transactionMayPass(err)) throw err;
      o.onPause?.(err, pause);
      await sleep(pause, o.signal);
    }
  }
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}
