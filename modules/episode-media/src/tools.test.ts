import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUN_BACKSTOP_MS, deadlineWords as renderDeadlineWords, runWithDeadline as renderRun } from '@docengine/render';
import { RUN_TIMEOUT_MS, deadlineWords, encodeTimeoutMs, run, runDeadlineOf, runTimeoutMs, withDeadline } from './tools.ts';

/** A run as the render package makes it: a signal, and no deadline of its own. */
const plainRun = (bin: string, args: string[], signal: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const child = spawn(bin, args, { stdio: 'ignore', signal });
    child.on('error', rej);
    child.on('close', (code) => (code === 0 ? res() : rej(new Error(`${bin} exited with ${code}`))));
  });

/** Whether a process is still there. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A process that writes its own pid to the file named after the script, ignores SIGTERM, and waits. */
const DEAF = ['-c', 'trap "" TERM; echo $$ > "$0"; while :; do sleep 1; done'];

/** The pid a DEAF process wrote, waited for (review: the file was read once, right after a 400 ms deadline). */
async function pidIn(file: string): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const pid = Number((await readFile(file, 'utf8').catch(() => '')).trim());
    if (pid > 0) return pid;
    await pause(50);
  }
  throw new Error('The process never wrote its pid');
}

/** Whether the process is gone, given ten seconds to go. */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 200 && alive(pid); i++) await pause(50);
  return !alive(pid);
}

describe('a run ends at its deadline (KI-933)', () => {
  it('sizes a deadline from the length of what is read: six times it, never under 30 minutes, two hours when nobody knows', () => {
    expect(runTimeoutMs(32 * 60_000)).toBe(192 * 60_000);
    expect(runTimeoutMs(7.5 * 60_000)).toBe(45 * 60_000);
    expect(runTimeoutMs(20_000)).toBe(30 * 60_000);
    expect(runTimeoutMs(null)).toBe(RUN_TIMEOUT_MS);
    expect(runTimeoutMs(undefined)).toBe(RUN_TIMEOUT_MS);
    expect(runTimeoutMs(0)).toBe(RUN_TIMEOUT_MS);
    expect(RUN_TIMEOUT_MS).toBe(2 * 3_600_000);
  });

  it('gives an encode of the whole picture 24 times its length, 30 minutes at least and never over the six-hour backstop (review)', () => {
    // An 8-minute episode: 3.2 hours, where six times gave 48 minutes (a 2160p encode on 2 cores took 42 of them).
    expect(encodeTimeoutMs(8 * 60_000)).toBe(192 * 60_000);
    expect(encodeTimeoutMs(8 * 60_000)).toBe(4 * runTimeoutMs(8 * 60_000));
    expect(encodeTimeoutMs(60_000)).toBe(30 * 60_000);
    expect(encodeTimeoutMs(20_000)).toBe(30 * 60_000);
    // From 15 minutes on, the render package's own backstop for one run: asking for more would change nothing.
    expect(RUN_BACKSTOP_MS).toBe(6 * 3_600_000);
    expect(encodeTimeoutMs(15 * 60_000)).toBe(RUN_BACKSTOP_MS);
    expect(encodeTimeoutMs(32 * 60_000)).toBe(RUN_BACKSTOP_MS);
    expect(encodeTimeoutMs(95 * 60_000)).toBe(RUN_BACKSTOP_MS);
    // Never shorter than any other run over the same media gets, up to that backstop.
    for (const minutes of [0.5, 2, 5, 8, 15, 32, 60]) expect(encodeTimeoutMs(minutes * 60_000), `${minutes} min`).toBeGreaterThanOrEqual(Math.min(RUN_BACKSTOP_MS, runTimeoutMs(minutes * 60_000)));
    // A length nobody knows: as any run's.
    expect(encodeTimeoutMs(null)).toBe(RUN_TIMEOUT_MS);
    expect(encodeTimeoutMs(undefined)).toBe(RUN_TIMEOUT_MS);
    expect(encodeTimeoutMs(0)).toBe(RUN_TIMEOUT_MS);
  });

  it('kills a run that does not finish in time, and says so in plain words that name no program (review)', async () => {
    const started = Date.now();
    const err = await run('sleep', ['30'], undefined, 150).then(() => null, (e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((err as Error).message).toBe('One step of making the video took more than 0.15 seconds and was stopped.');
    // What a program reads is on the error, for the logs: which program, and its deadline.
    expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: null });
    expect(runDeadlineOf(new Error('sleep exited with 1'))).toBeNull();
    expect(runDeadlineOf(null)).toBeNull();
  });

  it('says a deadline in minutes up to 90 and in hours past it, never more than it was (review)', () => {
    expect(deadlineWords(30 * 60_000)).toBe('30 minutes');
    expect(deadlineWords(45 * 60_000)).toBe('45 minutes');
    expect(deadlineWords(90 * 60_000)).toBe('90 minutes');
    expect(deadlineWords(91 * 60_000)).toBe('1.5 hours');
    expect(deadlineWords(96 * 60_000)).toBe('1.5 hours');
    expect(deadlineWords(RUN_TIMEOUT_MS)).toBe('2 hours');
    expect(deadlineWords(149 * 60_000)).toBe('2 hours');
    // A 32-minute episode's runs: 192 minutes.
    expect(deadlineWords(runTimeoutMs(32 * 60_000))).toBe('3 hours');
    expect(deadlineWords(60_000)).toBe('1 minute');
    expect(deadlineWords(1_000)).toBe('1 second');
    expect(deadlineWords(150)).toBe('0.15 seconds');
    expect(deadlineWords(encodeTimeoutMs(32 * 60_000))).toBe('6 hours');
  });

  it('the render package says its deadlines in the same words (it has its own copy: it cannot read this module)', () => {
    for (const ms of [150, 999, 1_000, 59_999, 60_000, 90_000, 10 * 60_000, 30 * 60_000, 45 * 60_000, 60 * 60_000, 90 * 60_000, 91 * 60_000, 96 * 60_000, 119 * 60_000, RUN_TIMEOUT_MS, 149 * 60_000, 192 * 60_000, RUN_BACKSTOP_MS]) {
      expect(renderDeadlineWords(ms), `${ms} ms`).toBe(deadlineWords(ms));
    }
  });

  it('leaves no process behind, even one that ignores being asked to end', { timeout: 30_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'run-deadline-'));
    try {
      const pidFile = join(dir, 'pid');
      // Two seconds for the shell to start and write its pid; the file is waited for, not assumed (review).
      const outcome = run('sh', [...DEAF, pidFile], undefined, 2_000).then(() => null, (e: Error) => e);
      const pid = await pidIn(pidFile);
      expect((await outcome)?.message).toBe('One step of making the video took more than 2 seconds and was stopped.');
      expect(await gone(pid)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("leaves none behind when the caller's abort comes first: a shutdown kills it outright too (review)", { timeout: 30_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'run-abort-'));
    try {
      const pidFile = join(dir, 'pid');
      const stop = new AbortController();
      const outcome = run('sh', [...DEAF, pidFile], stop.signal, 60_000).then(() => null, (e: Error) => e);
      const pid = await pidIn(pidFile);
      stop.abort();
      expect(await outcome).toMatchObject({ name: 'AbortError' });
      expect(await gone(pid)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a run that ends in time is not touched, and one that fails says why as before', async () => {
    await expect(run('sh', ['-c', 'echo out; echo err >&2'], undefined, 5_000)).resolves.toEqual({ stdout: 'out\n', stderr: 'err\n' });
    await expect(run('sh', ['-c', 'echo broken >&2; exit 3'], undefined, 5_000)).rejects.toThrow(/^sh exited with 3: broken$/);
    await expect(run('sh', ['-c', 'exit 0'])).resolves.toEqual({ stdout: '', stderr: '' });
  });

  it("the caller's own abort is told as an abort, not as a deadline", async () => {
    const stop = new AbortController();
    const running = run('sleep', ['30'], stop.signal, 60_000);
    setTimeout(() => stop.abort(), 100);
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    // And the deadline still ends a run whose caller never aborts.
    await expect(run('sleep', ['30'], new AbortController().signal, 150)).rejects.toThrow(/took more than 0\.15 seconds and was stopped/);
  });
});

describe('a deadline for the runs of another package (KI-933)', () => {
  it('stops work that takes a signal and has no deadline, and says so in the same words, naming the step (review)', async () => {
    const started = Date.now();
    const err = await withDeadline(undefined, 150, (signal) => plainRun('sleep', ['30'], signal), 'burning in the captions').then(() => null, (e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((err as Error).message).toBe('Burning in the captions took more than 0.15 seconds and was stopped.');
    expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'ffmpeg', timeoutMs: 150, step: 'burning in the captions' });
    // No step said: the same words as a run's own deadline, and no program's name either.
    await expect(withDeadline(undefined, 150, (signal) => plainRun('sleep', ['30'], signal))).rejects.toThrow(/^One step of making the video took more than 0\.15 seconds and was stopped\.$/);
    await expect(withDeadline(new AbortController().signal, 30 * 60_000, async () => 'done')).resolves.toBe('done');
  });

  it("stops this module's own run of a process that ignores being asked to end, and leaves no process behind (review)", { timeout: 30_000 }, async () => {
    // The case the review found: the outer deadline aborts first, the run's 'error' clears the run's own timer (the
    // only thing that killed), and a process that ignored SIGTERM lived on. The run's own deadline is a minute away.
    const dir = await mkdtemp(join(tmpdir(), 'with-deadline-'));
    try {
      const pidFile = join(dir, 'pid');
      const outcome = withDeadline(undefined, 2_000, (signal) => run('sh', [...DEAF, pidFile], signal, 60_000), 'joining the picture').then(() => null, (e: Error) => e);
      const pid = await pidIn(pidFile);
      const err = await outcome;
      expect(err?.message).toBe('Joining the picture took more than 2 seconds and was stopped.');
      expect(runDeadlineOf(err)).toMatchObject({ timeoutMs: 2_000, step: 'joining the picture' });
      expect(await gone(pid)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("names the step when this module's own run reaches its own, shorter deadline first (review)", async () => {
    const err = await withDeadline(undefined, 60_000, (signal) => run('sleep', ['30'], signal, 150), 'joining the sound').then(() => null, (e: unknown) => e);
    expect((err as Error).message).toBe('Joining the sound took more than 0.15 seconds and was stopped.');
    // The run's own deadline is the one that is told: the one that was reached.
    expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: 'joining the sound' });
  });

  it("reads a deadline of the render package's own runs as its own: named here when that run named no step, kept when it did", async () => {
    // The burn and the enlargement are runs of the render package that name no step and end at its backstop.
    const unnamed = await withDeadline(undefined, 60_000, (signal) => renderRun('sleep', ['30'], signal, 150), 'burning in the captions').then(() => null, (e: unknown) => e);
    expect((unnamed as Error).message).toBe('Burning in the captions took more than 0.15 seconds and was stopped.');
    expect(runDeadlineOf(unnamed)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: 'burning in the captions' });
    // A probe names its own step and its own, shorter deadline: said as it is, and read for the log.
    const named = await withDeadline(undefined, 60_000, (signal) => renderRun('sleep', ['30'], signal, 150, 'reading the video file'), 'checking the finished video').then(() => null, (e: unknown) => e);
    expect((named as Error).message).toBe('Reading the video file took more than 0.15 seconds and was stopped.');
    expect(runDeadlineOf(named)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: 'reading the video file' });
  });

  it('passes on a failure and the caller’s abort as they are', async () => {
    await expect(withDeadline(undefined, 5_000, (signal) => plainRun('sh', ['-c', 'exit 2'], signal))).rejects.toThrow('sh exited with 2');
    const stop = new AbortController();
    const running = withDeadline(stop.signal, 60_000, (signal) => plainRun('sleep', ['30'], signal));
    setTimeout(() => stop.abort(), 100);
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('the signal it hands over follows both the caller and the deadline', async () => {
    const stop = new AbortController();
    let seen: AbortSignal | null = null;
    await withDeadline(stop.signal, 60_000, async (signal) => void (seen = signal));
    expect(seen).not.toBe(stop.signal);
    expect(seen!.aborted).toBe(false);
    stop.abort();
    expect(seen!.aborted).toBe(true);
  });
});
