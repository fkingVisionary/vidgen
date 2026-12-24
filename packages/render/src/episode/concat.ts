import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { ffmpegBin, LOUDNESS_TOLERANCE_LU, limiterChain, type Loudness, measureFileArgs, muxArgs, parseLoudnorm, run } from '../mix.ts';
import { TARGET_STREAM } from './normalise.ts';

/**
 * Assembly (design §8.2–§8.3): the segments' TS pictures and PCM sounds are
 * joined by the concat demuxer with stream copy (sample-exact for the WAVs),
 * the joined sound is brought to −14 LUFS / −1 dBTP by the loudness pass and
 * encoded AAC at MASTER_AUDIO_BITRATE and 48 kHz, and the picture and sound
 * are muxed into the master MP4. Everything is written with +bitexact.
 */

/**
 * The master's sound: AAC-LC at 384 kb/s, what YouTube recommends for stereo. It was the segments' 192 kb/s
 * (TARGET_STREAM.audio.bitrate), which the segments and the stories keep: they are decoded and joined as PCM, and only
 * the master is what is uploaded. QA holds the master's codec, sample rate and channels, not its bit rate.
 */
export const MASTER_AUDIO_BITRATE = '384k';

/** Render passes of the master loudness (each followed by a measurement). */
export const MASTER_MAX_PASSES = 4;
/**
 * When the encoded master's true peak is over the ceiling, the next pass's
 * limiter ceiling comes down by the overshoot plus this much: the AAC
 * encoder's overshoot over the limiter does not shrink one for one.
 */
export const MASTER_PEAK_STEP_DB = 0.3;
/** The lowest limiter ceiling the pass goes to (dBTP); alimiter's own floor is −24 dBFS. */
export const MASTER_CEILING_FLOOR_DB = -20;
/** A secant step needs its two passes within this many dB of gain: across a wider span the gate's jumps make the slope meaningless. */
const SECANT_SPAN_DB = 8;
/** The slopes (LU of loudness per dB of gain) a secant step believes: the limiter only ever takes gain away, so above 1 is noise and below 0.25 a stall. */
const SECANT_SLOPE = { min: 0.25, max: 1 } as const;
/** The slope assumed for a ceiling drop's make-up gain until two passes at one ceiling show the real one (peaky sound: the limiter is at work). */
const PEAKY_SLOPE = 0.75;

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

/**
 * Join the files of a concat script by stream copy (the output's format
 * follows its extension: .ts, .wav). Warnings are printed: a join whose
 * timestamps ffmpeg had to patch (non-monotonic DTS, when two segments'
 * B-frame delays differ) says so.
 */
export const concatArgs = (list: string, out: string) => ['-hide_banner', '-nostats', '-v', 'warning', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-fflags', '+bitexact', out];

/** The joined sound at a linear gain through the true-peak limiter (the mix's chain) at the ceiling `truePeak` (dBTP), encoded AAC at MASTER_AUDIO_BITRATE, 48 kHz stereo. */
export const masterAudioArgs = (o: { input: string; gainDb: number; truePeak: number; out: string }) => {
  const { sampleRate, channels } = TARGET_STREAM.audio;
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
    MASTER_AUDIO_BITRATE,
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

export interface ConcatResult {
  out: string;
  /** ffmpeg's warnings, a line each: empty for a clean join. */
  warnings: string[];
}

/** Writes the concat script to `list` and joins the files into `out`. */
export const concatFiles = async (entries: readonly ConcatEntry[], list: string, out: string, signal?: AbortSignal): Promise<ConcatResult> => {
  if (!entries.length) throw new Error('Nothing to concatenate');
  await mkdir(dirname(resolve(list)), { recursive: true });
  await mkdir(dirname(resolve(out)), { recursive: true });
  await writeFile(list, concatList(entries));
  const { stderr } = await run(ffmpegBin(), concatArgs(list, out), signal);
  return { out, warnings: stderr.split('\n').map((l) => l.trim()).filter(Boolean) };
};

export interface MasterLoudnessOptions {
  targetLufs?: number;
  /** The true-peak ceiling (dBTP); the limiter starts there and comes down when the encoder overshoots it. */
  truePeak?: number;
  signal?: AbortSignal;
}

/** One render of the master sound and what it measured. */
export interface MasterPass {
  gainDb: number;
  /** The limiter's ceiling (dBTP) on this pass. */
  ceilingDb: number;
  /** Measured on the encoded output. */
  loudness: Loudness;
}

export interface MasterTargets {
  targetLufs: number;
  truePeak: number;
}

export interface MasterLoudnessResult {
  out: string;
  /** Measured on the encoded output. */
  loudness: Loudness;
  /** The joined sound as it came in. */
  input: Loudness;
  gainDb: number;
  /** The limiter's ceiling on the last pass: the true-peak target, or lower when the encoder's overshoot had to be taken off. */
  ceilingDb: number;
  passes: number;
  /**
   * Both targets met: loudness within LOUDNESS_TOLERANCE_LU of the target and
   * the true peak at or under the ceiling (0.5 dB under QA's blocking limit,
   * §9.1). False means the master is off target after MASTER_MAX_PASSES and
   * must not go out as is: `problems` says what missed.
   */
  ok: boolean;
  /** Each target the last pass missed, with the measured value (empty when ok). */
  problems: string[];
}

const db = (n: number) => +n.toFixed(2);
/** How far a pass's loudness is from the target, in LU to loudnorm's 0.01 (so −14.30 is within 0.3 of −14). */
const loudnessMiss = (pass: MasterPass, t: MasterTargets) => db(Math.abs(t.targetLufs - pass.loudness.integratedLufs));

/** The targets a pass missed (empty: the master is on target). */
export const masterProblems = (pass: MasterPass, t: MasterTargets): string[] => {
  const problems: string[] = [];
  const { integratedLufs, truePeakDb } = pass.loudness;
  const miss = loudnessMiss(pass, t);
  if (miss > LOUDNESS_TOLERANCE_LU) problems.push(`loudness ${integratedLufs} LUFS, ${miss} LU from the ${t.targetLufs} LUFS target (tolerance ${LOUDNESS_TOLERANCE_LU} LU)`);
  if (truePeakDb > t.truePeak) {
    const limiter = pass.ceilingDb < t.truePeak ? ` with the limiter down at ${db(pass.ceilingDb)} dBTP` : '';
    problems.push(`true peak ${truePeakDb} dBTP, over the ${t.truePeak} dBTP ceiling${limiter}`);
  }
  return problems;
};

/** The believable secant slope (LU per dB of gain) through the last two passes, or NaN: they need one ceiling, gains within SECANT_SPAN_DB, and loudness rising with gain. */
export const masterSlope = (passes: readonly MasterPass[]): number => {
  const [prev, last] = passes.slice(-2);
  if (!prev || !last || prev.ceilingDb !== last.ceilingDb) return Number.NaN;
  const span = last.gainDb - prev.gainDb;
  if (span === 0 || Math.abs(span) > SECANT_SPAN_DB) return Number.NaN;
  const slope = (last.loudness.integratedLufs - prev.loudness.integratedLufs) / span;
  return slope > 0 ? Math.min(SECANT_SLOPE.max, Math.max(SECANT_SLOPE.min, slope)) : Number.NaN;
};

/**
 * The gain for the next pass: a secant step through the last two passes
 * (masterSlope) when it is believable; otherwise a unit step
 * (gain += miss), which covers the first correction, a pass that moved the
 * ceiling, and a loudness that fell as the gain rose (the gate letting in
 * quieter blocks).
 */
export const nextMasterGain = (passes: readonly MasterPass[], targetLufs: number): number => {
  const last = passes.at(-1);
  if (!last) throw new Error('nextMasterGain needs a measured pass');
  const slope = masterSlope(passes);
  return last.gainDb + (targetLufs - last.loudness.integratedLufs) / (Number.isNaN(slope) ? 1 : slope);
};

/**
 * The next pass after the last one measured. The gain by nextMasterGain while
 * the loudness is off. The limiter's ceiling lowered by the encoded true
 * peak's overshoot plus MASTER_PEAK_STEP_DB while that is over (never under
 * MASTER_CEILING_FLOOR_DB), with make-up gain for the loudness the lower
 * ceiling takes: at slope s a drop of D costs D × (1 − s), which D × (1 − s) / s
 * of gain buys back.
 */
export const nextMasterPass = (passes: readonly MasterPass[], t: MasterTargets): { gainDb: number; ceilingDb: number } => {
  const last = passes.at(-1);
  if (!last) throw new Error('nextMasterPass needs a measured pass');
  const gainDb = loudnessMiss(last, t) > LOUDNESS_TOLERANCE_LU ? nextMasterGain(passes, t.targetLufs) : last.gainDb;
  const overshoot = last.loudness.truePeakDb - t.truePeak;
  if (overshoot <= 0) return { gainDb, ceilingDb: last.ceilingDb };
  const ceilingDb = Math.max(MASTER_CEILING_FLOOR_DB, last.ceilingDb - overshoot - MASTER_PEAK_STEP_DB);
  const known = masterSlope(passes);
  const slope = Number.isNaN(known) ? PEAKY_SLOPE : known;
  return { gainDb: gainDb + ((last.ceilingDb - ceilingDb) * (1 - slope)) / slope, ceilingDb };
};

/**
 * The episode's loudness pass: measure the joined sound (loudnorm), apply the
 * gain to the target through the oversampled limiter at the true-peak
 * ceiling, encode AAC (MASTER_AUDIO_BITRATE) 48 kHz, and measure the result. While it misses
 * (loudness outside LOUDNESS_TOLERANCE_LU, or a true peak over the ceiling,
 * which the AAC encoder can overshoot by several dB on hard transients) the
 * next pass corrects it (nextMasterPass), at most MASTER_MAX_PASSES encodes.
 * Every segment is already at −14 LUFS, so the gain is normally small and one
 * pass does; the pass holds the targets across the joins. A miss after the
 * last pass comes back as ok false with its problems.
 */
export const masterLoudness = async (input: string, out: string, opts: MasterLoudnessOptions = {}): Promise<MasterLoudnessResult> => {
  const t: MasterTargets = { targetLufs: opts.targetLufs ?? -14, truePeak: opts.truePeak ?? -1 };
  await mkdir(dirname(resolve(out)), { recursive: true });
  const measured = parseLoudnorm((await run(ffmpegBin(), measureFileArgs(input, t.targetLufs, t.truePeak), opts.signal)).stderr);
  const passes: MasterPass[] = [];
  let next = { gainDb: t.targetLufs - measured.integratedLufs, ceilingDb: t.truePeak };
  for (;;) {
    await run(ffmpegBin(), masterAudioArgs({ input, gainDb: next.gainDb, truePeak: next.ceilingDb, out }), opts.signal);
    const loudness = parseLoudnorm((await run(ffmpegBin(), measureFileArgs(out, t.targetLufs, t.truePeak), opts.signal)).stderr);
    passes.push({ ...next, loudness });
    if (passes.length >= MASTER_MAX_PASSES || !masterProblems(passes.at(-1)!, t).length) break;
    next = nextMasterPass(passes, t);
  }
  const last = passes.at(-1)!;
  const problems = masterProblems(last, t);
  return { out, loudness: last.loudness, input: measured, gainDb: db(last.gainDb), ceilingDb: db(last.ceilingDb), passes: passes.length, ok: problems.length === 0, problems };
};

/** Mux the joined picture and the mastered sound into the master MP4. */
export const muxMaster = async (video: string, audio: string, out: string, signal?: AbortSignal): Promise<string> => {
  await mkdir(dirname(resolve(out)), { recursive: true });
  await run(ffmpegBin(), masterMuxArgs(video, audio, out), signal);
  return out;
};
