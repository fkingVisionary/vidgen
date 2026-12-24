import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN_BACKSTOP_MS, runDeadlineOf } from '@docengine/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownerFailure } from '../sample/service.ts';
import { narrationArgs, outputMsOf, runFfmpeg } from './audio.ts';

/**
 * The run that places a narration on a video's timeline has a deadline, and is killed outright when it or its job's
 * signal stops it (review: it was a bare process with neither). No ffmpeg: a program stands in for it that ignores
 * being asked to end and never finishes, and the deadline's timer is moved by hand.
 */

const MIN = 60_000;
/** The real clock's wait, kept from before a test replaces the timers. */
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

/** True once the process is gone (waits up to 3 s). */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 120 && alive(pid); i++) await pause(25);
  return !alive(pid);
}

/** A program in ffmpeg's place for one test: `script` is what it does after noting its pid. */
async function inPlaceOfFfmpeg(script: string) {
  const dir = await mkdtemp(join(tmpdir(), 'audio-stand-in-'));
  const pids = join(dir, 'pids');
  await mkdir(pids);
  const bin = join(dir, 'never-ends');
  await writeFile(bin, `#!/bin/sh\ntrap "" TERM\necho $$ > "${pids}/$$"\n${script}\n`);
  await chmod(bin, 0o755);
  const before = process.env.FFMPEG_PATH;
  process.env.FFMPEG_PATH = bin;
  const started = async () => (await readdir(pids)).map(Number);
  return {
    /** The pid of the one process, once it has started. */
    async pid(): Promise<number> {
      for (let i = 0; i < 400; i++) {
        const [pid] = await started();
        if (pid) return pid;
        await pause(25);
      }
      throw new Error('the process never started');
    },
    /** Puts the real program back and leaves nothing behind, whatever the test did. */
    async end() {
      if (before === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = before;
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

/** It ignores SIGTERM (set before this line) and never ends by itself. */
const NEVER_ENDS = 'exec sleep 600';

/** The outcome of a run that should fail, or 'still running' when it has not ended five real seconds on. */
const outcomeOf = (work: Promise<unknown>) => {
  const ended = work.then(() => new Error('it ended well'), (e: unknown) => e as Error);
  return () => Promise.race([ended, pause(5_000).then(() => 'still running' as const)]);
};

afterEach(() => {
  vi.useRealTimers();
});

describe('placing a narration: a run with a deadline, killed outright when stopped (review)', () => {
  it('reads the length of what a run writes from its arguments', () => {
    expect(outputMsOf(narrationArgs('in.mp3', 'out.wav', 3000, 9000))).toBe(9000);
    expect(outputMsOf(narrationArgs('in.mp3', 'out.wav', -500, 8 * MIN))).toBe(8 * MIN);
    expect(outputMsOf(['-i', 'in.mp3', 'out.wav'])).toBeNull();
    expect(outputMsOf(['-i', 'in.mp3', '-t', 'soon', 'out.wav'])).toBeNull();
    expect(outputMsOf(['-i', 'in.mp3', '-t'])).toBeNull();
  });

  it('a run that never ends is stopped at six times the narration it places (30 minutes at least), in plain words, and no process is left', async () => {
    const cases = [
      // An eight-minute story.
      { args: narrationArgs('in.mp3', 'out.wav', 3000, 8 * MIN), minutes: 48, says: 'Getting the narration ready took more than 48 minutes and was stopped.' },
      // A sample of twenty seconds.
      { args: narrationArgs('in.mp3', 'out.wav', 0, 20_000), minutes: 30, says: 'Getting the narration ready took more than 30 minutes and was stopped.' },
      // Arguments that give no length: the render package's backstop for a run nobody sized.
      { args: ['-i', 'in.mp3', 'out.wav'], minutes: RUN_BACKSTOP_MS / MIN, says: 'Getting the narration ready took more than 6 hours and was stopped.' },
    ];
    for (const { args, minutes, says } of cases) {
      const stub = await inPlaceOfFfmpeg(NEVER_ENDS);
      try {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const outcome = outcomeOf(runFfmpeg(args));
        const pid = await stub.pid();
        await vi.advanceTimersByTimeAsync((minutes - 1) * MIN);
        await pause(50);
        expect(alive(pid), `${says}: a minute before its deadline it still runs`).toBe(true);
        await vi.advanceTimersByTimeAsync(MIN);
        const err = await outcome();
        expect(err, says).not.toBe('still running');
        expect((err as Error).message).toBe(says);
        expect(says).not.toMatch(/ffmpeg/i);
        // As the Sample page tells a job that failed with it: the sentence itself, under the narration's heading.
        expect(ownerFailure(String(err))).toBe(`It stopped while making the narration: ${says}`);
        expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'never-ends', timeoutMs: minutes * MIN, step: 'getting the narration ready' });
        expect(await gone(pid)).toBe(true);
      } finally {
        vi.useRealTimers();
        await stub.end();
      }
    }
  });

  it("is killed outright when its job's signal stops it, though it ignores being asked to end, and that is told as a stop", async () => {
    const stub = await inPlaceOfFfmpeg(NEVER_ENDS);
    try {
      const job = new AbortController();
      const outcome = outcomeOf(runFfmpeg(narrationArgs('in.mp3', 'out.wav', 0, 20_000), job.signal));
      const pid = await stub.pid();
      job.abort();
      const err = await outcome();
      expect(err).toMatchObject({ name: 'AbortError' });
      expect(runDeadlineOf(err)).toBeNull();
      // Only asked to end (as it was), it would still be there.
      expect(await gone(pid)).toBe(true);
    } finally {
      await stub.end();
    }
  });

  it('the Sample page tells a run stopped at its deadline in that run\'s own plain words, never as a spending limit or a fault of the files', () => {
    // The sentences of the render's other runs, as the render package says them (run-deadline.test.ts holds each to
    // its run). It read "ffmpeg did not finish in 60 minutes", which the page told as an unnamed technical fault.
    for (const says of [
      'Mixing the sound took more than 30 minutes and was stopped.',
      'Putting picture and sound together took more than 60 minutes and was stopped.',
      'Reading the video file took more than 10 minutes and was stopped.',
      'Measuring the sound took more than 6 hours and was stopped.',
      'Reading a sound file took more than 6 hours and was stopped.',
      'Looking through the finished video took more than 6 hours and was stopped.',
      'Checking the video tools took more than 6 hours and was stopped.',
      'One step of making the video took more than 6 hours and was stopped.',
    ]) {
      expect(ownerFailure(`Error: ${says}`)).toBe(`It stopped: ${says}`);
    }
    expect(ownerFailure('Error: Measuring the narration took more than 6 hours and was stopped.')).toBe('It stopped while making the narration: Measuring the narration took more than 6 hours and was stopped.');
  });

  it('a run that ends well resolves, and one that fails says why with the end of its log', async () => {
    const well = await inPlaceOfFfmpeg('exit 0');
    try {
      await expect(runFfmpeg(narrationArgs('in.mp3', 'out.wav', 0, 20_000))).resolves.toBeUndefined();
    } finally {
      await well.end();
    }
    const badly = await inPlaceOfFfmpeg('echo "in.mp3: No such file or directory" >&2; exit 3');
    try {
      await expect(runFfmpeg(narrationArgs('in.mp3', 'out.wav', 0, 20_000))).rejects.toThrow(/exited with 3: in\.mp3: No such file or directory$/);
    } finally {
      await badly.end();
    }
  });
});
