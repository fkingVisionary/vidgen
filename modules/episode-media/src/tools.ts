import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { BlockMeter, MOUTH_RULE, SAMPLE_RATE, type LoudnessEnvelope } from '@docengine/render';

/**
 * Small helpers the episode stages share: running ffmpeg (argument arrays,
 * never a shell), canonical hashing, and metering a narration one block per
 * video frame for the presenter's mouth.
 */

export const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';
export const ffprobeBin = () => process.env.FFPROBE_PATH ?? 'ffprobe';

/** Runs a binary with an argument array; resolves with its output, rejects with the last lines of stderr. */
export const run = (bin: string, args: readonly string[], signal?: AbortSignal) =>
  new Promise<{ stdout: string; stderr: string }>((res, rej) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], ...(signal ? { signal } : {}) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => {
      if (code === 0) res({ stdout, stderr });
      else rej(new Error(`${bin} exited with ${code}: ${stderr.trim().split('\n').slice(-6).join('\n')}`));
    });
  });

export const runFfmpeg = (args: readonly string[], signal?: AbortSignal) => run(ffmpegBin(), args, signal);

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

/**
 * A narration file metered into K-weighted block energies, one block per
 * video frame (MOUTH_RULE.blockSamples at 48 kHz): the envelope the
 * presenter's mouth reads, on the file's own clock.
 */
export const meterFrames = (file: string, signal?: AbortSignal): Promise<LoudnessEnvelope> =>
  new Promise((res, rej) => {
    const args = ['-hide_banner', '-nostats', '-v', 'error', '-i', file, '-f', 'f32le', '-acodec', 'pcm_f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-'];
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'pipe', 'pipe'], ...(signal ? { signal } : {}) });
    const meter = new BlockMeter(MOUTH_RULE.blockSamples);
    let rest = Buffer.alloc(0);
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      const buf = rest.length ? Buffer.concat([rest, d]) : d;
      const whole = buf.length - (buf.length % 8);
      const aligned = Buffer.from(buf.subarray(0, whole));
      meter.push(new Float32Array(aligned.buffer, aligned.byteOffset, whole / 4));
      rest = Buffer.from(buf.subarray(whole));
    });
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => {
      if (code === 0) res({ energies: meter.energies(), blockMs: 1000 / MOUTH_RULE.fps });
      else rej(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-6).join('\n')}`));
    });
  });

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
