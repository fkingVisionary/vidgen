import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { masterRuns } from './qa.ts';
import { runDeadlineOf } from './tools.ts';

/**
 * The QA's runs over the master have a deadline (KI-933, review), with no ffmpeg: each run of the render package is
 * replaced by one that never ends until its signal says so, or that answers at once.
 */

const world = vi.hoisted(() => ({
  /** Whether the replaced runs never end. */
  hangs: true,
  /** The signal each run was given, by the run's name. */
  given: {} as Record<string, AbortSignal | undefined>,
  /** Resolved when a hanging run has started. */
  hung: null as (() => void) | null,
}));

function ran<T>(name: string, signal: AbortSignal | undefined, result: T): Promise<T> {
  world.given[name] = signal;
  if (!world.hangs) return Promise.resolve(result);
  return new Promise<T>((_, rej) => {
    signal!.addEventListener('abort', () => rej(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    world.hung?.();
  });
}

vi.mock('@docengine/render', async (original) => ({
  ...(await original<typeof import('@docengine/render')>()),
  probeVideo: (_file: string, _expected: unknown, signal?: AbortSignal) => ran('probe', signal, { durationSec: 1920 }),
  detectMaster: (_file: string, _ms: number, signal?: AbortSignal) => ran('detect', signal, []),
  extractFrames: (_file: string, _samples: unknown, _dir: string, o: { signal?: AbortSignal }) => ran('frames', o.signal, []),
}));

const MIN = 60_000;

beforeEach(() => {
  Object.assign(world, { hangs: true, given: {}, hung: null });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the QA's runs over the master have a deadline (KI-933, review)", () => {
  it('every run is given a signal of its own, which follows the job\'s, and a run that ends is not touched', async () => {
    world.hangs = false;
    const job = new AbortController();
    const runs = masterRuns(job.signal);
    expect(await runs.probe('master.mp4', 32 * MIN)).toEqual({ durationSec: 1920 });
    expect(await runs.detect('master.mp4', 32 * MIN)).toEqual([]);
    expect(await runs.frames('master.mp4', [], 'frames', { width: 512, masterMs: 32 * MIN })).toEqual([]);
    const given = Object.values(world.given);
    expect(Object.keys(world.given)).toEqual(['probe', 'detect', 'frames']);
    expect(given.every((s) => s !== undefined && s !== job.signal && !s.aborted)).toBe(true);
    job.abort();
    expect(given.every((s) => s!.aborted)).toBe(true);
  });

  it('a run that never ends is stopped at six times the master\'s length (30 minutes at least), and says what it was doing', async () => {
    const cases: { run: (r: ReturnType<typeof masterRuns>) => Promise<unknown>; minutes: number; step: string; says: string }[] = [
      // A 32-minute episode: 192 minutes for each run over it.
      { run: (r) => r.probe('master.mp4', 32 * MIN), minutes: 192, step: 'reading the finished video', says: 'Reading the finished video took more than 3 hours and was stopped.' },
      { run: (r) => r.detect('master.mp4', 32 * MIN), minutes: 192, step: 'looking through the finished video', says: 'Looking through the finished video took more than 3 hours and was stopped.' },
      { run: (r) => r.frames('master.mp4', [], 'frames', { width: 512, masterMs: 32 * MIN }), minutes: 192, step: 'taking pictures from the finished video', says: 'Taking pictures from the finished video took more than 3 hours and was stopped.' },
      // A short cut: never under 30 minutes. A cut that records no length: two hours for the probe that measures it.
      { run: (r) => r.detect('master.mp4', 2 * MIN), minutes: 30, step: 'looking through the finished video', says: 'Looking through the finished video took more than 30 minutes and was stopped.' },
      { run: (r) => r.probe('master.mp4', null), minutes: 120, step: 'reading the finished video', says: 'Reading the finished video took more than 2 hours and was stopped.' },
    ];
    for (const c of cases) {
      const reached = new Promise<void>((res) => (world.hung = res));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const outcome = c.run(masterRuns(new AbortController().signal)).then(() => null, (e: unknown) => e);
      await reached;
      // A minute before the deadline it still runs.
      await vi.advanceTimersByTimeAsync((c.minutes - 1) * MIN);
      expect(await Promise.race([outcome, Promise.resolve('running')]), c.says).toBe('running');
      await vi.advanceTimersByTimeAsync(MIN);
      const err = await outcome;
      expect((err as Error).message).toBe(c.says);
      expect(c.says).not.toMatch(/ffmpeg|ffprobe/i);
      expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'ffmpeg', timeoutMs: c.minutes * MIN, step: c.step });
      vi.useRealTimers();
    }
  });

  it("the job's own stop is told as a stop, not as a deadline", async () => {
    const job = new AbortController();
    const reached = new Promise<void>((res) => (world.hung = res));
    const outcome = masterRuns(job.signal).detect('master.mp4', 32 * MIN).then(() => null, (e: unknown) => e);
    await reached;
    job.abort();
    const err = await outcome;
    expect(err).toMatchObject({ name: 'AbortError' });
    expect(runDeadlineOf(err)).toBeNull();
  });
});
