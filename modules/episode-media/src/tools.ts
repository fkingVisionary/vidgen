import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MOUTH_RULE, RUN_BACKSTOP_MS } from '@docengine/render';

/**
 * Small helpers the episode stages share: running ffmpeg (argument arrays,
 * never a shell), canonical hashing, and metering a narration one block per
 * video frame for the presenter's mouth.
 */

export const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';
export const ffprobeBin = () => process.env.FFPROBE_PATH ?? 'ffprobe';

/** KI-933: a run nobody sized ends after this long: no single run of this module is meant to take two hours. */
export const RUN_TIMEOUT_MS = 2 * 3_600_000;

/**
 * KI-933: how long a run over media of this length may take: six times the length and never under 30 minutes (a
 * 32-minute episode's runs get 3.2 hours each). A length nobody knows gets RUN_TIMEOUT_MS.
 */
export const runTimeoutMs = (mediaMs?: number | null) => (mediaMs && mediaMs > 0 ? Math.max(30 * 60_000, 6 * mediaMs) : RUN_TIMEOUT_MS);

/**
 * How long an encode of the whole picture may take (the caption burn, the enlargement to the master's size, the copy
 * to watch): 24 times the length and never under 30 minutes. Six times was sized on 4 cores, where a 2160p encode
 * takes about 2.5 times its length; 2 cores measured 5.2 times on a busy picture, and slower shared ones leave nothing
 * (review): the encode was stopped while it was still working, on every attempt, and the cut failed. A deadline is
 * there to stop a run that hangs, never one that is slow and still working. Never over the render package's backstop:
 * each of these encodes is one run of that package, which ends there whatever is asked here. A length nobody knows
 * gets RUN_TIMEOUT_MS, as any run's.
 */
export const encodeTimeoutMs = (mediaMs?: number | null) => (mediaMs && mediaMs > 0 ? Math.min(RUN_BACKSTOP_MS, Math.max(30 * 60_000, 24 * mediaMs)) : RUN_TIMEOUT_MS);

/**
 * How long a deadline was, as it is said (review): hours once it is over 90 minutes, in half hours and never rounded
 * up, so that "took more than …" is true of the run ("3 hours" of 192 minutes, "1.5 hours" of 96).
 */
export function deadlineWords(timeoutMs: number): string {
  const minutes = timeoutMs / 60_000;
  if (minutes > 90) return `${Math.floor(minutes / 30) / 2} hours`;
  if (minutes >= 1) return Math.floor(minutes) === 1 ? '1 minute' : `${Math.floor(minutes)} minutes`;
  const seconds = Math.floor(timeoutMs / 10) / 100;
  return seconds === 1 ? '1 second' : `${seconds} seconds`;
}

/** A run that was stopped at its deadline (KI-933), as code reads it: which program, which deadline, which step (the assembly logs it). */
export interface RunDeadline {
  code: 'RUN_DEADLINE';
  /** The program that was stopped ("ffmpeg"): for the logs, never in the words. */
  tool: string;
  timeoutMs: number;
  /** What was being done, in plain words ("burning in the captions"); null when the caller did not say. */
  step: string | null;
}

/** The deadline an error is about, or null: any other failure. */
export const runDeadlineOf = (err: unknown): RunDeadline | null => {
  const e = err as Partial<RunDeadline> | null;
  return e instanceof Error && e.code === 'RUN_DEADLINE' && typeof e.tool === 'string' && typeof e.timeoutMs === 'number' ? { code: e.code, tool: e.tool, timeoutMs: e.timeoutMs, step: e.step ?? null } : null;
};

/** What the words say was being done when nobody named the step. */
const SOME_STEP = 'one step of making the video';

/**
 * What a run stopped by its deadline fails with: a plain error, as any failed run's (its job is retried as before).
 * Its words can end up in front of the owner (a failed cut's hold keeps its job's error), so they are a plain sentence
 * that names what was being done and no program (review: it read "ffmpeg did not finish in 192 minutes"). What a
 * program needs is on the error itself (RunDeadline), for the logs.
 */
const lateError = (step: string | null, tool: string, timeoutMs: number): Error => {
  const doing = step ?? SOME_STEP;
  const deadline: RunDeadline = { code: 'RUN_DEADLINE', tool, timeoutMs, step };
  return Object.assign(new Error(`${doing[0]!.toUpperCase()}${doing.slice(1)} took more than ${deadlineWords(timeoutMs)} and was stopped.`), deadline);
};

/**
 * Runs a binary with an argument array; resolves with its output, rejects with the last lines of stderr. KI-933: a
 * run had no deadline, so one that hung (a stalled read, a filter that never ends) held its job and its work
 * directory for ever. It now ends after `timeoutMs`: the process is killed and the run fails saying so.
 *
 * Every abort kills outright (review). An abort used to ask the process to end (SIGTERM), and only this run's own
 * timer killed it: when a caller's deadline (withDeadline) or a shutdown aborted first, the 'error' that followed
 * cleared that timer, and a process that did not listen lived on with its job's work files. The abort itself now
 * kills, and a process still there when the run is given up is killed again.
 */
export const run = (bin: string, args: readonly string[], signal?: AbortSignal, timeoutMs: number = RUN_TIMEOUT_MS) =>
  new Promise<{ stdout: string; stderr: string }>((res, rej) => {
    const deadline = new AbortController();
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal, killSignal: 'SIGKILL' });
    const timer = setTimeout(() => {
      deadline.abort();
      child.kill('SIGKILL');
    }, timeoutMs);
    // The caller's own abort (a shutdown) is told as it always was.
    const late = () => deadline.signal.aborted && !signal?.aborted;
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => {
      clearTimeout(timer);
      // The run is given up here: nothing of it stays (a process that never started has no pid, and nothing to kill).
      try {
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      } catch {
        // A process that cannot be signalled is gone or not ours: the run's own failure is what is told.
      }
      rej(late() ? lateError(null, basename(bin), timeoutMs) : err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) res({ stdout, stderr });
      else rej(late() ? lateError(null, basename(bin), timeoutMs) : new Error(`${bin} exited with ${code}: ${stderr.trim().split('\n').slice(-6).join('\n')}`));
    });
  });

export const runFfmpeg = (args: readonly string[], signal?: AbortSignal, timeoutMs?: number) => run(ffmpegBin(), args, signal, timeoutMs);

/**
 * KI-933: the render package's runs (the joins, the burn, the mux) take a signal and no deadline. `work` is given the
 * caller's signal joined with a deadline, and work the deadline stopped fails with the words `run` uses. `step`: what
 * the work does, in plain words that start a sentence once capitalised ("burning in the captions"): the failure names
 * it (review).
 */
export async function withDeadline<T>(signal: AbortSignal | undefined, timeoutMs: number, work: (signal: AbortSignal) => Promise<T>, step: string | null = null): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    return await work(signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal);
  } catch (err) {
    if (deadline.signal.aborted && !signal?.aborted) throw lateError(step, 'ffmpeg', timeoutMs);
    // A run of this module's own, or of the render package's (the same fields), that reached its own, shorter deadline
    // first and named no step: the same failure, with the step named.
    const own = runDeadlineOf(err);
    if (own && own.step === null && step !== null && !signal?.aborted) throw lateError(step, own.tool, own.timeoutMs);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** JSON with every object's keys sorted (arrays keep their order; undefined members are dropped): the same value always hashes the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortKeys(x);
    }
    return out;
  }
  return v;
}

export const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

/** sha256 of a file, streamed (a video is never held in memory). */
export async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** sha256 of a value's canonical JSON. */
export const hashOf = (value: unknown) => sha256(canonicalJson(value));

/** ms → seconds as ffmpeg reads them (3 decimals). */
export const secs = (ms: number) => String(+(ms / 1000).toFixed(3));

/** The video frame (30 fps) a time falls on, as the renderer counts it. */
export const frameAt = (ms: number, fps: number = MOUTH_RULE.fps) => Math.round((ms * fps) / 1000);
/** A frame's start time (ms, unrounded). */
export const frameMs = (frame: number, fps: number = MOUTH_RULE.fps) => (frame * 1000) / fps;

/** A narration metered one block per video frame (the presenter's mouth): it lives in the render package, which meters a story's narrator too. */
export { meterFrames } from '@docengine/render';

/** Bytes written to a file atomically (a partial file never passes for a whole one). */
export async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.part`;
  await pipeline(async function* () {
    yield bytes;
  }, createWriteStream(tmp));
  await rename(tmp, path);
}

/** Removes a directory tree, ignoring one that is not there. */
export const removeDir = (dir: string) => rm(dir, { recursive: true, force: true });

/** The `@remotion/*` version the renderer pins (an input of a connective segment's hash), or null when it cannot be read. */
export async function rendererVersion(): Promise<string | null> {
  try {
    const { createRequire } = await import('node:module');
    const { readFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const entry = createRequire(import.meta.url).resolve('@docengine/render');
    const pkg = JSON.parse(await readFile(join(dirname(entry), '..', 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    const deps = pkg.dependencies ?? {};
    const remotion = Object.entries(deps)
      .filter(([name]) => name === 'remotion' || name.startsWith('@remotion/'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, v]) => `${name}@${v}`);
    return remotion.length ? remotion.join(',') : null;
  } catch {
    return null;
  }
}
