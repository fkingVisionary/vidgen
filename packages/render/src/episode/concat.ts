import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { ffmpegBin, LOUDNESS_TOLERANCE_LU, limiterChain, type Loudness, measureFileArgs, muxArgs, parseLoudnorm, run } from '../mix.ts';
import { TARGET_STREAM } from './normalise.ts';

/**
 * Assembly (design §8.2–§8.3): the segments' TS pictures and PCM sounds are
 * joined by the concat demuxer with stream copy (sample-exact for the WAVs),
 * the joined sound is brought to −14 LUFS / −1 dBTP in one loudness pass and
 * encoded AAC 192k at 48 kHz, and the picture and sound are muxed into the
 * master MP4. Everything is written with +bitexact.
 */

/** Render passes of the master loudness (each followed by a measurement). */
export const MASTER_MAX_PASSES = 2;

export interface ConcatEntry {
  path: string;
  /** The file's exact duration (frames / fps). Given for the pictures, so each segment starts exactly where the previous one ends. */
  durationSec?: number;
}

/** A path quoted for a concat script: single quotes, an embedded quote closed, escaped and reopened. */
const quote = (path: string) => `'${path.replace(/'/g, "'\\''")}'`;

/**
 * The concat demuxer's script for the files, in order. Paths are written
 * absolute (resolved against the working directory): the demuxer would read
 * a relative one against the script's own directory. Absolute paths need
 * `-safe 0`, which concatArgs passes.
 */
export const concatList = (entries: readonly ConcatEntry[]): string =>
  [
    'ffconcat version 1.0',
    ...entries.flatMap((e) => {
      if (/[\r\n]/.test(e.path)) throw new Error(`A concat path cannot contain a line break: ${JSON.stringify(e.path)}`);
      return [`file ${quote(resolve(e.path))}`, ...(e.durationSec !== undefined ? [`duration ${e.durationSec.toFixed(6)}`] : [])];
    }),
    '',
  ].join('\n');

/** Join the files of a concat script by stream copy (the output's format follows its extension: .ts, .wav). */
export const concatArgs = (list: string, out: string) => ['-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-fflags', '+bitexact', out];

/** The joined sound at a linear gain through the true-peak limiter (the mix's chain), encoded AAC 192k 48 kHz stereo. */
export const masterAudioArgs = (o: { input: string; gainDb: number; truePeak: number; out: string }) => {
  const { sampleRate, channels, bitrate } = TARGET_STREAM.audio;
  return [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-i',
    o.input,
    '-af',
    limiterChain(o.gainDb, o.truePeak),
    '-c:a',
    'aac',
    '-b:a',
    bitrate,
    '-ar',
    String(sampleRate),
    '-ac',
    String(channels),
    '-fflags',
    '+bitexact',
    '-flags:a',
    '+bitexact',
    o.out,
  ];
};

/**
 * The master: the joined TS picture and the mastered sound, as muxArgs does
 * for a render (streams copied, SAR stamped 1:1, index first), plus the
 * target's video timescale and +bitexact.
 */
export const masterMuxArgs = (video: string, audio: string, out: string) => {
  const args = muxArgs(video, audio, out);
  return [...args.slice(0, -1), '-video_track_timescale', String(TARGET_STREAM.video.timescale), '-fflags', '+bitexact', out];
};

// ── Runners ──────────────────────────────────────────────────────────────────

/** Writes the concat script to `list` and joins the files into `out`. */
export const concatFiles = async (entries: readonly ConcatEntry[], list: string, out: string, signal?: AbortSignal): Promise<string> => {
  if (!entries.length) throw new Error('Nothing to concatenate');
  await mkdir(dirname(resolve(list)), { recursive: true });
  await mkdir(dirname(resolve(out)), { recursive: true });
  await writeFile(list, concatList(entries));
  await run(ffmpegBin(), concatArgs(list, out), signal);
  return out;
};

export interface MasterLoudnessOptions {
  targetLufs?: number;
  truePeak?: number;
  signal?: AbortSignal;
}

export interface MasterLoudnessResult {
  out: string;
  /** Measured on the encoded output. */
  loudness: Loudness;
  /** The joined sound as it came in. */
  input: Loudness;
  gainDb: number;
  passes: number;
  /** Whether the output is within LOUDNESS_TOLERANCE_LU of the target. */
  ok: boolean;
}

/**
 * The episode's one loudness pass: measure the joined sound (loudnorm),
 * apply the gain to the target through the oversampled limiter at the
 * true-peak ceiling, encode AAC 192k 48 kHz, measure the result, and correct
 * the gain once more if it missed by more than LOUDNESS_TOLERANCE_LU (at most
 * MASTER_MAX_PASSES encodes). Every segment is already at −14 LUFS, so the
 * gain is normally small; the pass holds the target across the joins.
 */
export const masterLoudness = async (input: string, out: string, opts: MasterLoudnessOptions = {}): Promise<MasterLoudnessResult> => {
  const targetLufs = opts.targetLufs ?? -14;
  const truePeak = opts.truePeak ?? -1;
  await mkdir(dirname(resolve(out)), { recursive: true });
  const measured = parseLoudnorm((await run(ffmpegBin(), measureFileArgs(input, targetLufs, truePeak), opts.signal)).stderr);
  let gainDb = targetLufs - measured.integratedLufs;
  let loudness = measured;
  let passes = 0;
  let ok = false;
  while (passes < MASTER_MAX_PASSES) {
    passes++;
    await run(ffmpegBin(), masterAudioArgs({ input, gainDb, truePeak, out }), opts.signal);
    loudness = parseLoudnorm((await run(ffmpegBin(), measureFileArgs(out, targetLufs, truePeak), opts.signal)).stderr);
    const miss = targetLufs - loudness.integratedLufs;
    ok = Math.abs(miss) <= LOUDNESS_TOLERANCE_LU;
    if (ok) break;
    if (passes < MASTER_MAX_PASSES) gainDb += miss;
  }
  return { out, loudness, input: measured, gainDb: +gainDb.toFixed(2), passes, ok };
};

/** Mux the joined picture and the mastered sound into the master MP4. */
export const muxMaster = async (video: string, audio: string, out: string, signal?: AbortSignal): Promise<string> => {
  await mkdir(dirname(resolve(out)), { recursive: true });
  await run(ffmpegBin(), masterMuxArgs(video, audio, out), signal);
  return out;
};
