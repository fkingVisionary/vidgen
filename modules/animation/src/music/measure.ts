import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { mixTimeoutMs, PROBE_TIMEOUT_MS, runDeadlineOf, spawnWithin } from '@docengine/render';

/**
 * What a music file measures: its duration (ffprobe) and integrated
 * loudness (ffmpeg loudnorm's first pass, EBU R128), both local and free.
 * FFMPEG_PATH / FFPROBE_PATH override the binaries.
 */

/**
 * One run of ffprobe or ffmpeg over the file, under a deadline, and killed outright when it is reached (review). These
 * were runs with no deadline at all: a file that made either tool hang held its import, and its copy on the disk, for
 * ever. One stopped there fails in plain words that name `step`. `maxBuffer`: the most the tool may write on either
 * pipe, as before; one that writes more is stopped and the run fails.
 */
const run = (bin: string, args: readonly string[], o: { maxBuffer: number; timeoutMs: number; step: string }) =>
  new Promise<{ stdout: string; stderr: string }>((res, rej) => {
    const { child, ended, done } = spawnWithin(bin, args, undefined, o.timeoutMs, o.step);
    let over: string | null = null;
    const pipe = (name: string, from: NodeJS.ReadableStream) => {
      const parts: Buffer[] = [];
      let bytes = 0;
      from.on('data', (d: Buffer) => {
        bytes += d.length;
        if (bytes <= o.maxBuffer) return void parts.push(d);
        over ??= name;
        child.kill('SIGKILL');
      });
      return () => Buffer.concat(parts).toString();
    };
    const stdout = pipe('stdout', child.stdout);
    const stderr = pipe('stderr', child.stderr);
    child.on('error', (err) => rej(ended(err)));
    child.on('close', (code) => {
      if (over) return rej(ended(new Error(`${basename(bin)} wrote more than ${o.maxBuffer} bytes on ${over}`)));
      // The failure on its first line, then the end of the tool's own log as it wrote it (the caller says its last line).
      if (code !== 0) return rej(ended(new Error(`${basename(bin)} exited with ${code}:\n${stderr().trimEnd().split('\n').slice(-6).join('\n')}\n`)));
      done();
      res({ stdout: stdout(), stderr: stderr() });
    });
  });

export interface AudioMeasurement {
  durationMs: number;
  /** Integrated loudness, LUFS (null: silence, too short or unmeasurable). */
  loudnessLufs: number | null;
  /** Sniffed container, e.g. "wav". */
  format: string;
  sampleRate: number | null;
  channels: number | null;
}

export class AudioMeasureError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AudioMeasureError';
  }
}

/** The loudnorm JSON block at the end of ffmpeg's log. */
export function parseLoudnorm(stderr: string): number | null {
  const at = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (at < 0 || end < at) return null;
  try {
    const v = Number((JSON.parse(stderr.slice(at, end + 1)) as { input_i?: string }).input_i);
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  } catch {
    return null;
  }
}

/**
 * KI-923: the file is an upload or a download, so it may be a playlist that names other places to read. Both tools
 * are told to open local files only; current FFmpeg builds default to that for a local input, this does not rely on it.
 */
const LOCAL_FILES_ONLY = ['-protocol_whitelist', 'file'] as const;

/** ffprobe's arguments for the duration and the audio stream of `file`. */
export const probeArgs = (file: string): string[] => ['-v', 'error', ...LOCAL_FILES_ONLY, '-show_entries', 'format=duration,format_name:stream=codec_type,sample_rate,channels', '-of', 'json', file];

/** ffmpeg's arguments for loudnorm's first pass over `file` (nothing is written). */
export const loudnessArgs = (file: string): string[] => ['-hide_banner', '-nostats', ...LOCAL_FILES_ONLY, '-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'];

export async function measureAudio(bytes: Uint8Array): Promise<AudioMeasurement> {
  const dir = await mkdtemp(join(tmpdir(), 'docengine-music-'));
  const file = join(dir, 'input');
  try {
    await writeFile(file, bytes);
    let probe: { format?: { duration?: string; format_name?: string }; streams?: { codec_type?: string; sample_rate?: string; channels?: number }[] };
    try {
      // A probe reads a file's headers and decodes nothing: the render package's deadline for one.
      const { stdout } = await run(process.env.FFPROBE_PATH || 'ffprobe', probeArgs(file), { maxBuffer: 1 << 20, timeoutMs: PROBE_TIMEOUT_MS, step: 'reading the music file' });
      probe = JSON.parse(stdout) as typeof probe;
    } catch (err) {
      // A probe stopped at its deadline says so itself: that is no verdict on the file.
      if (runDeadlineOf(err)) throw err;
      throw new AudioMeasureError(`Not a readable audio file (ffprobe: ${err instanceof Error ? err.message.split('\n').slice(-2).join(' ') : String(err)})`, { cause: err });
    }
    const audio = probe.streams?.find((s) => s.codec_type === 'audio');
    const seconds = Number(probe.format?.duration);
    if (!audio || !Number.isFinite(seconds) || seconds <= 0) throw new AudioMeasureError('Not an audio file with a duration');
    // One decode of the whole track, many times faster than it plays: the render package's deadline for sound of its
    // length (six times it, 30 minutes at least).
    const { stderr } = await run(process.env.FFMPEG_PATH || 'ffmpeg', loudnessArgs(file), { maxBuffer: 16 << 20, timeoutMs: mixTimeoutMs(seconds * 1000), step: 'measuring how loud the music is' });
    return {
      durationMs: Math.round(seconds * 1000),
      loudnessLufs: parseLoudnorm(stderr),
      format: (probe.format?.format_name ?? 'unknown').split(',')[0]!,
      sampleRate: audio.sample_rate ? Number(audio.sample_rate) : null,
      channels: audio.channels ?? null,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
