import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanFile } from './episode/detect.ts';
import { rawOutput } from './episode/selftest.ts';
import { meterFrames } from './meter.ts';
import { MUX_TIMEOUT_MS, PROBE_TIMEOUT_MS, deadlineWords, duckFactors, mixAudio, mixTimeoutMs, muxVideo, probeVideo, RUN_BACKSTOP_MS, run, runDeadlineOf, spawnWithin, withinDeadline } from './mix.ts';

/**
 * KI-933: every run of this package ends at a deadline, and a run that is stopped (by its deadline, or by its
 * caller's signal: a shutdown, a deadline the caller sized) is killed outright, never only asked to end. Real
 * processes, no ffmpeg needed: `sleep`, a shell that ignores being asked to end, and a stand-in for ffmpeg that does
 * the same.
 */

const MIN = 60_000;

/** The real clock's wait, kept from before any test replaces the timers (a deadline is then moved by hand). */
const realTimeout = globalThis.setTimeout;
const pause = (ms: number) => new Promise<void>((r) => realTimeout(r, ms));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits until the file holds a pid (the shell has started) and returns it. */
async function pidIn(file: string): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const text = await readFile(file, 'utf8').catch(() => '');
    if (/^\d+\s*$/.test(text)) return Number(text.trim());
    await pause(25);
  }
  throw new Error('the test process never started');
}

/** True once the process is gone (waits up to 3 s). */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 120 && alive(pid); i++) await pause(25);
  return !alive(pid);
}

/** A shell that writes its pid to its first argument, ignores SIGTERM, and waits for ever. */
const STUBBORN = 'trap "" TERM; echo $$ > "$0"; while :; do sleep 1; done';

afterEach(() => {
  vi.useRealTimers();
});

describe('the deadlines of this package (KI-933)', () => {
  it('a run nobody sized has a backstop longer than any sized deadline; a mix is sized by its length', () => {
    expect(RUN_BACKSTOP_MS).toBe(6 * 3_600_000);
    expect(mixTimeoutMs(8 * 60_000)).toBe(48 * 60_000);
    expect(mixTimeoutMs(32 * 60_000)).toBe(192 * 60_000);
    expect(mixTimeoutMs(20_000)).toBe(30 * 60_000);
    // Never over the backstop, and the backstop when nobody knows the length.
    expect(mixTimeoutMs(5 * 3_600_000)).toBe(RUN_BACKSTOP_MS);
    expect(mixTimeoutMs(undefined)).toBe(RUN_BACKSTOP_MS);
    expect(mixTimeoutMs(null)).toBe(RUN_BACKSTOP_MS);
    expect(mixTimeoutMs(0)).toBe(RUN_BACKSTOP_MS);
    // A mux copies and a probe reads headers: each has its own short deadline, well under the backstop.
    expect(MUX_TIMEOUT_MS).toBe(60 * 60_000);
    expect(PROBE_TIMEOUT_MS).toBe(10 * 60_000);
    expect(Math.max(MUX_TIMEOUT_MS, PROBE_TIMEOUT_MS)).toBeLessThan(RUN_BACKSTOP_MS);
  });

  it('kills a run that does not finish in time, and says so in plain words that name the step and no program (review)', async () => {
    const started = Date.now();
    const err = await run('sleep', ['30'], undefined, 150, 'mixing the sound').then(() => null, (e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((err as Error).message).toBe('Mixing the sound took more than 0.15 seconds and was stopped.');
    // What a program reads is on the error: which program, its deadline, the step.
    expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: 'mixing the sound' });
    // A run whose caller named no step still names no program.
    const unnamed = await run('sleep', ['30'], undefined, 150).then(() => null, (e: unknown) => e);
    expect((unnamed as Error).message).toBe('One step of making the video took more than 0.15 seconds and was stopped.');
    expect(runDeadlineOf(unnamed)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: null });
    expect(runDeadlineOf(new Error('sleep exited with 1'))).toBeNull();
    expect(runDeadlineOf(null)).toBeNull();
  });

  it('says a deadline in minutes up to 90 and in hours past it, never more than it was', () => {
    expect(deadlineWords(PROBE_TIMEOUT_MS)).toBe('10 minutes');
    expect(deadlineWords(mixTimeoutMs(60_000))).toBe('30 minutes');
    expect(deadlineWords(MUX_TIMEOUT_MS)).toBe('60 minutes');
    expect(deadlineWords(90 * MIN)).toBe('90 minutes');
    expect(deadlineWords(91 * MIN)).toBe('1.5 hours');
    expect(deadlineWords(mixTimeoutMs(32 * MIN))).toBe('3 hours');
    expect(deadlineWords(RUN_BACKSTOP_MS)).toBe('6 hours');
    expect(deadlineWords(MIN)).toBe('1 minute');
    expect(deadlineWords(1_000)).toBe('1 second');
    expect(deadlineWords(150)).toBe('0.15 seconds');
  });

  it('a run that ends in time is not touched, and one that fails says why as before', async () => {
    await expect(run('sh', ['-c', 'echo out; echo err >&2'], undefined, 5_000)).resolves.toEqual({ stdout: 'out\n', stderr: 'err\n' });
    await expect(run('sh', ['-c', 'echo broken >&2; exit 3'], undefined, 5_000)).rejects.toThrow(/^sh exited with 3: broken$/);
    await expect(run('sh', ['-c', 'exit 0'])).resolves.toEqual({ stdout: '', stderr: '' });
  });

  it("the caller's own abort is told as an abort, not as a deadline", async () => {
    const stop = new AbortController();
    const running = run('sleep', ['30'], stop.signal, 60_000).then(() => null, (e: unknown) => e);
    setTimeout(() => stop.abort(), 100);
    const err = await running;
    expect(err).toMatchObject({ name: 'AbortError' });
    expect(runDeadlineOf(err)).toBeNull();
    await expect(run('sleep', ['30'], new AbortController().signal, 150)).rejects.toThrow(/took more than 0\.15 seconds and was stopped\.$/);
  });

  it('leaves no process behind at its deadline, even one that ignores being asked to end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'render-deadline-'));
    try {
      const pidFile = join(dir, 'pid');
      const running = run('sh', ['-c', STUBBORN, pidFile], undefined, 1_500);
      const failed = expect(running).rejects.toThrow(/^One step of making the video took more than 1\.5 seconds and was stopped\.$/);
      const pid = await pidIn(pidFile);
      await failed;
      expect(await gone(pid)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("leaves no process behind when its caller's signal stops it (a deadline the caller sized, a shutdown): killed outright (review)", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'render-deadline-'));
    try {
      const pidFile = join(dir, 'pid');
      const stop = new AbortController();
      const running = run('sh', ['-c', STUBBORN, pidFile], stop.signal, 60_000);
      const failed = expect(running).rejects.toMatchObject({ name: 'AbortError' });
      const pid = await pidIn(pidFile);
      stop.abort();
      await failed;
      // It ignores SIGTERM: only a kill ends it. Before, the caller was told it was gone while it ran on.
      expect(await gone(pid)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('every process this package starts goes the same way (spawnWithin): the deadline names its step, the program is on the error', async () => {
    const { child, ended } = spawnWithin('sleep', ['30'], undefined, 150, 'measuring the sound');
    const err = await new Promise<Error>((resolve) => {
      child.on('error', (e) => resolve(ended(e)));
      child.on('close', (code) => resolve(ended(new Error(`sleep exited with ${code}`))));
    });
    expect(err.message).toBe('Measuring the sound took more than 0.15 seconds and was stopped.');
    expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: 'measuring the sound' });
    // A failure of its own, in time, is passed on as it is; and a missing binary is told as before.
    const own = spawnWithin('sh', ['-c', 'exit 4'], undefined, 5_000);
    const said = await new Promise<Error>((resolve) => own.child.on('close', (code) => resolve(own.ended(new Error(`sh exited with ${code}`)))));
    expect(said.message).toBe('sh exited with 4');
    await expect(run('no-such-binary-of-this-package', [])).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('several runs under one deadline (KI-933)', () => {
  it('stops the work at the deadline, saying in plain words what took too long', async () => {
    const started = Date.now();
    const err = await withinDeadline(undefined, 150, 'mixing the sound', (signal) => run('sleep', ['30'], signal)).then(() => null, (e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((err as Error).message).toBe('Mixing the sound took more than 0.15 seconds and was stopped.');
    expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'ffmpeg', timeoutMs: 150, step: 'mixing the sound' });
    await expect(withinDeadline(new AbortController().signal, 30 * 60_000, 'mixing the sound', async () => 'done')).resolves.toBe('done');
  });

  it('a run of the work that reaches its own, shorter deadline first is said with the work named; one that named its step keeps it', async () => {
    const unnamed = await withinDeadline(undefined, 60_000, 'mixing the sound', (signal) => run('sleep', ['30'], signal, 150)).then(() => null, (e: unknown) => e);
    expect((unnamed as Error).message).toBe('Mixing the sound took more than 0.15 seconds and was stopped.');
    expect(runDeadlineOf(unnamed)).toEqual({ code: 'RUN_DEADLINE', tool: 'sleep', timeoutMs: 150, step: 'mixing the sound' });
    const named = await withinDeadline(undefined, 60_000, 'mixing the sound', (signal) => run('sleep', ['30'], signal, 150, 'reading a sound file')).then(() => null, (e: unknown) => e);
    expect((named as Error).message).toBe('Reading a sound file took more than 0.15 seconds and was stopped.');
  });

  it("passes on a failure and the caller's abort as they are", async () => {
    await expect(withinDeadline(undefined, 5_000, 'mixing the sound', (signal) => run('sh', ['-c', 'exit 2'], signal))).rejects.toThrow('sh exited with 2');
    const stop = new AbortController();
    const running = withinDeadline(stop.signal, 60_000, 'mixing the sound', (signal) => run('sleep', ['30'], signal));
    setTimeout(() => stop.abort(), 100);
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('the signal it hands over follows both the caller and the deadline', async () => {
    const stop = new AbortController();
    let seen: AbortSignal | null = null;
    await withinDeadline(stop.signal, 60_000, 'mixing the sound', async (signal) => void (seen = signal));
    expect(seen).not.toBe(stop.signal);
    expect(seen!.aborted).toBe(false);
    stop.abort();
    expect(seen!.aborted).toBe(true);
  });

  it("a mix and a narration's metering fail as before on a file that is not there (no deadline in the way)", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'render-deadline-'));
    try {
      const missing = join(dir, 'no-such.wav');
      await expect(mixAudio({ narration: missing, out: join(dir, 'out.m4a'), durationMs: 1_000 })).rejects.toThrow(/exited with|ENOENT/);
      await expect(meterFrames(missing)).rejects.toThrow(/exited with|ENOENT/);
      await expect(stat(join(dir, 'out.m4a'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Each caller's own deadline, held to the caller (review: only the constants were pinned, and a caller that dropped
 * its deadline, or went back to a bare process, passed every test). ffmpeg and ffprobe are replaced by a program that
 * ignores being asked to end and never finishes; the deadline's timer is moved by hand, so nothing waits real minutes.
 */
describe('each run of this package keeps its own deadline, and is killed outright when stopped (review)', () => {
  /** A stand-in for ffmpeg and ffprobe: it notes its pid in `pids`, ignores SIGTERM and never ends by itself. */
  async function standIn() {
    const dir = await mkdtemp(join(tmpdir(), 'render-stand-in-'));
    const pids = join(dir, 'pids');
    await mkdir(pids);
    const bin = join(dir, 'never-ends');
    await writeFile(bin, `#!/bin/sh\ntrap "" TERM\necho $$ > "${pids}/$$"\nexec sleep 600\n`);
    await chmod(bin, 0o755);
    const before = { ffmpeg: process.env.FFMPEG_PATH, ffprobe: process.env.FFPROBE_PATH };
    process.env.FFMPEG_PATH = bin;
    process.env.FFPROBE_PATH = bin;
    const started = async () => (await readdir(pids)).map(Number);
    return {
      dir,
      /** The pids of the processes started so far, once there are `n` of them. */
      async pids(n: number): Promise<number[]> {
        for (let i = 0; i < 400; i++) {
          const now = await started();
          if (now.length >= n) return now;
          await pause(25);
        }
        throw new Error(`fewer than ${n} processes were started`);
      },
      /** Puts the real programs back and leaves nothing behind, whatever the test did. */
      async end() {
        if (before.ffmpeg === undefined) delete process.env.FFMPEG_PATH;
        else process.env.FFMPEG_PATH = before.ffmpeg;
        if (before.ffprobe === undefined) delete process.env.FFPROBE_PATH;
        else process.env.FFPROBE_PATH = before.ffprobe;
        for (const pid of await started()) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // Gone already, as it should be.
          }
        }
        await rm(dir, { recursive: true, force: true });
      },
    };
  }

  /** The outcome of work that should fail, or 'still running' when it has not ended five real seconds on. */
  const outcomeOf = (work: Promise<unknown>) => {
    const ended = work.then(() => new Error('it ended well'), (e: unknown) => e as Error);
    return { ended, soon: () => Promise.race([ended, pause(5_000).then(() => 'still running' as const)]) };
  };

  /**
   * Starts `work` (one process), and holds it to its deadline: still running a minute before it, stopped at it with
   * these words, and no process left.
   */
  async function stoppedAt(timeoutMs: number, says: string, step: string, work: (dir: string) => Promise<unknown>, tool = 'never-ends') {
    const stub = await standIn();
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const outcome = outcomeOf(work(stub.dir));
      const [pid] = await stub.pids(1);
      await vi.advanceTimersByTimeAsync(timeoutMs - MIN);
      await pause(50);
      expect(alive(pid!), 'a minute before its deadline it still runs').toBe(true);
      await vi.advanceTimersByTimeAsync(MIN);
      const err = await outcome.soon();
      expect(err, `not stopped at ${deadlineWords(timeoutMs)}`).not.toBe('still running');
      expect((err as Error).message).toBe(says);
      expect(says).not.toMatch(/ffmpeg|ffprobe/i);
      expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool, timeoutMs, step });
      expect(await gone(pid!)).toBe(true);
    } finally {
      vi.useRealTimers();
      await stub.end();
    }
  }

  /** Starts `work` (`n` processes) under a signal, stops it, and holds every process to being gone: told as an abort. */
  async function killedByItsCaller(n: number, work: (signal: AbortSignal, dir: string) => Promise<unknown>) {
    const stub = await standIn();
    try {
      const stop = new AbortController();
      const outcome = outcomeOf(work(stop.signal, stub.dir));
      const pids = await stub.pids(n);
      stop.abort();
      const err = await outcome.soon();
      expect(err).toMatchObject({ name: 'AbortError' });
      expect(runDeadlineOf(err)).toBeNull();
      // Each ignores SIGTERM: a process only asked to end would still be there.
      for (const pid of pids) expect(await gone(pid), `process ${pid} was left running`).toBe(true);
    } finally {
      await stub.end();
    }
  }

  it('a mux is stopped after an hour, not at the six-hour backstop', async () => {
    await stoppedAt(MUX_TIMEOUT_MS, 'Putting picture and sound together took more than 60 minutes and was stopped.', 'putting picture and sound together', (dir) => muxVideo(join(dir, 'silent.mp4'), join(dir, 'mix.m4a'), join(dir, 'out.mp4')));
  });

  it('a probe is stopped after ten minutes, not at the six-hour backstop', async () => {
    await stoppedAt(PROBE_TIMEOUT_MS, 'Reading the video file took more than 10 minutes and was stopped.', 'reading the video file', (dir) => probeVideo(join(dir, 'out.mp4')));
  });

  it("a mix is stopped at the deadline its length gives it, whichever of its runs hangs, and its caller's signal is left alone", async () => {
    // A one-minute mix: 30 minutes for all its runs together. Its own runs would each go on to the backstop.
    const job = new AbortController();
    await stoppedAt(mixTimeoutMs(MIN), 'Mixing the sound took more than 30 minutes and was stopped.', 'mixing the sound', (dir) => mixAudio({ narration: join(dir, 'narration.wav'), out: join(dir, 'mix.m4a'), durationMs: MIN, signal: job.signal }), 'ffmpeg');
    // The job is not stopped by it: what it does next (a mix without the sound effects, a retry) gets a deadline of its own.
    expect(job.signal.aborted).toBe(false);
    await stoppedAt(mixTimeoutMs(MIN), 'Mixing the sound took more than 30 minutes and was stopped.', 'mixing the sound', (dir) => mixAudio({ narration: join(dir, 'narration.wav'), out: join(dir, 'mix.m4a'), durationMs: MIN, signal: job.signal }), 'ffmpeg');
  });

  it("a narration's metering, a file's scan, the self-test's raw read and a mix's own metering each end at the backstop, saying what they were doing", async () => {
    await stoppedAt(RUN_BACKSTOP_MS, 'Measuring the narration took more than 6 hours and was stopped.', 'measuring the narration', (dir) => meterFrames(join(dir, 'narration.wav')));
    await stoppedAt(RUN_BACKSTOP_MS, 'Looking through the finished video took more than 6 hours and was stopped.', 'looking through the finished video', (dir) => scanFile(join(dir, 'render.mp4'), MIN));
    await stoppedAt(RUN_BACKSTOP_MS, 'Checking the video tools took more than 6 hours and was stopped.', 'checking the video tools', (dir) => rawOutput(['-i', join(dir, 'master.mp4'), '-f', 'rawvideo', '-'], new AbortController().signal));
  });

  it("each of them is killed outright when its caller's signal stops it, though it ignores being asked to end", async () => {
    await killedByItsCaller(1, (signal, dir) => meterFrames(join(dir, 'narration.wav'), signal));
    await killedByItsCaller(1, (signal, dir) => scanFile(join(dir, 'render.mp4'), MIN, signal));
    await killedByItsCaller(1, (signal, dir) => rawOutput(['-i', join(dir, 'master.mp4'), '-f', 'rawvideo', '-'], signal));
    // A mix's own metering (two processes at once: the tone through the duck, and the tone alone).
    await killedByItsCaller(2, (signal, dir) => duckFactors(join(dir, 'narration.wav'), MIN, signal));
    await killedByItsCaller(1, (signal, dir) => muxVideo(join(dir, 'silent.mp4'), join(dir, 'mix.m4a'), join(dir, 'out.mp4'), signal));
    await killedByItsCaller(1, (signal, dir) => probeVideo(join(dir, 'out.mp4'), undefined, signal));
    await killedByItsCaller(1, (signal, dir) => mixAudio({ narration: join(dir, 'narration.wav'), out: join(dir, 'mix.m4a'), durationMs: MIN, signal }));
  });

  it("a mix's own metering ends at the backstop too, both of its processes", async () => {
    const stub = await standIn();
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const outcome = outcomeOf(duckFactors(join(stub.dir, 'narration.wav'), MIN));
      const pids = await stub.pids(2);
      await vi.advanceTimersByTimeAsync(RUN_BACKSTOP_MS);
      const err = await outcome.soon();
      expect((err as Error).message).toBe('Measuring the sound took more than 6 hours and was stopped.');
      for (const pid of pids) expect(await gone(pid)).toBe(true);
    } finally {
      vi.useRealTimers();
      await stub.end();
    }
  });
});
