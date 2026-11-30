import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

/**
 * What a music file measures: its duration (ffprobe) and integrated
 * loudness (ffmpeg loudnorm's first pass, EBU R128), both local and free.
 * FFMPEG_PATH / FFPROBE_PATH override the binaries.
 */

const run = promisify(execFile);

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

export async function measureAudio(bytes: Uint8Array): Promise<AudioMeasurement> {
  const dir = await mkdtemp(join(tmpdir(), 'docengine-music-'));
  const file = join(dir, 'input');
  try {
    await writeFile(file, bytes);
    let probe: { format?: { duration?: string; format_name?: string }; streams?: { codec_type?: string; sample_rate?: string; channels?: number }[] };
    try {
      const { stdout } = await run(process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration,format_name:stream=codec_type,sample_rate,channels', '-of', 'json', file], { maxBuffer: 1 << 20 });
      probe = JSON.parse(stdout) as typeof probe;
    } catch (err) {
      throw new AudioMeasureError(`Not a readable audio file (ffprobe: ${err instanceof Error ? err.message.split('\n').slice(-2).join(' ') : String(err)})`, { cause: err });
    }
    const audio = probe.streams?.find((s) => s.codec_type === 'audio');
    const seconds = Number(probe.format?.duration);
    if (!audio || !Number.isFinite(seconds) || seconds <= 0) throw new AudioMeasureError('Not an audio file with a duration');
    const { stderr } = await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], { maxBuffer: 16 << 20 });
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
