import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeWav } from '@docengine/providers';
import { runDeadlineOf } from '@docengine/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioMeasureError, measureAudio } from './measure.ts';

/**
 * Measuring a music file runs ffprobe and ffmpeg over an upload or a download: each run has a deadline and is killed
 * outright at it (review: neither had one). A program stands in for the tool under test that ignores being asked to
 * end and never finishes; the deadline's timer is moved by hand.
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

/** A program in the place of ffprobe or ffmpeg for one test: `script` is what it does after noting its pid. */
async function inPlaceOf(tool: 'FFPROBE_PATH' | 'FFMPEG_PATH', script: string) {
  const dir = await mkdtemp(join(tmpdir(), 'measure-stand-in-'));
  const pids = join(dir, 'pids');
  await mkdir(pids);
  const bin = join(dir, 'never-ends');
  await writeFile(bin, `#!/bin/sh\ntrap "" TERM\necho $$ > "${pids}/$$"\n${script}\n`);
  await chmod(bin, 0o755);
  const before = process.env[tool];
  process.env[tool] = bin;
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
      if (before === undefined) delete process.env[tool];
      else process.env[tool] = before;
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

/** A sine tone WAV generated here: 3 s at 22.05 kHz. */
function tone(seconds: number): Uint8Array {
  const rate = 22_050;
  const samples = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8_000);
  return encodeWav(samples, rate);
}

/** The outcome of a measurement that should fail, or 'still running' when it has not ended five real seconds on. */
const outcomeOf = (work: Promise<unknown>) => {
  const ended = work.then(() => new Error('it ended well'), (e: unknown) => e as Error);
  return () => Promise.race([ended, pause(5_000).then(() => 'still running' as const)]);
};

afterEach(() => {
  vi.useRealTimers();
});

describe('measuring a music file: each run has a deadline and is killed outright at it (review)', () => {
  /** Holds the one stand-in process to its deadline: running a minute before it, stopped at it with these words, gone. */
  async function stoppedAt(tool: 'FFPROBE_PATH' | 'FFMPEG_PATH', minutes: number, says: string, step: string) {
    const stub = await inPlaceOf(tool, 'exec sleep 600');
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const outcome = outcomeOf(measureAudio(tone(3)));
      const pid = await stub.pid();
      await vi.advanceTimersByTimeAsync((minutes - 1) * MIN);
      await pause(50);
      expect(alive(pid), 'a minute before its deadline it still runs').toBe(true);
      await vi.advanceTimersByTimeAsync(MIN);
      const err = await outcome();
      expect(err, says).not.toBe('still running');
      expect((err as Error).message).toBe(says);
      expect(says).not.toMatch(/ffmpeg|ffprobe/i);
      // No verdict on the file: the import says the measurement could not be made, not that the file is no audio.
      expect(err).not.toBeInstanceOf(AudioMeasureError);
      expect(runDeadlineOf(err)).toEqual({ code: 'RUN_DEADLINE', tool: 'never-ends', timeoutMs: minutes * MIN, step });
      expect(await gone(pid)).toBe(true);
    } finally {
      vi.useRealTimers();
      await stub.end();
    }
  }

  it('reading the file (ffprobe) is stopped after ten minutes', async () => {
    await stoppedAt('FFPROBE_PATH', 10, 'Reading the music file took more than 10 minutes and was stopped.', 'reading the music file');
  });

  it('measuring its loudness (ffmpeg, after the real ffprobe has read it) is stopped at six times its length, 30 minutes at least', async () => {
    await stoppedAt('FFMPEG_PATH', 30, 'Measuring how loud the music is took more than 30 minutes and was stopped.', 'measuring how loud the music is');
  });

  it('a tool that writes more than it may is stopped too, and the file is refused as before', async () => {
    // ffprobe may write one megabyte: this one writes two and then waits for ever.
    const stub = await inPlaceOf('FFPROBE_PATH', 'head -c 2000000 /dev/zero\nexec sleep 600');
    try {
      const outcome = outcomeOf(measureAudio(tone(1)));
      const pid = await stub.pid();
      const err = await outcome();
      expect(err).toBeInstanceOf(AudioMeasureError);
      expect((err as Error).message).toBe('Not a readable audio file (ffprobe: never-ends wrote more than 1048576 bytes on stdout)');
      expect(await gone(pid)).toBe(true);
    } finally {
      await stub.end();
    }
  });
});
