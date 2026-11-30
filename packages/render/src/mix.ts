import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

/**
 * Audio mix, mux and the post-render check, on ffmpeg/ffprobe (spawned with
 * argument arrays, never a shell). Binaries: env FFMPEG_PATH / FFPROBE_PATH,
 * else `ffmpeg` / `ffprobe` on PATH.
 *
 * Mix: narration + optional music bed, the music trimmed to the timeline,
 * faded in and out of each segment and sidechain-ducked under the voice;
 * then loudness: measure (loudnorm), apply the linear gain to the target
 * through an oversampled limiter at the true-peak ceiling, measure the
 * result and correct the gain until it is within LOUDNESS_TOLERANCE_LU.
 * Output: 48 kHz stereo AAC 192k.
 */

export const LOUDNESS_TOLERANCE_LU = 0.3;
const MAX_GAIN_PASSES = 4;
/** Headroom under the true-peak ceiling for AAC overshoot. */
const LIMITER_MARGIN_DB = 0.5;
const SAMPLE_RATE = 48_000;

const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobeBin = () => process.env.FFPROBE_PATH ?? 'ffprobe';

export interface MusicSegment {
  startMs: number;
  endMs: number;
}

export interface MusicBed {
  file: string;
  /** Gain on the bed before ducking, e.g. -14. */
  gainDb: number;
  /** Output-timeline windows where the bed plays (default: the whole timeline); the track loops as needed. */
  segments?: MusicSegment[];
}

export interface MixAudioOptions {
  narration: string;
  music?: MusicBed;
  out: string;
  targetLufs?: number;
  truePeak?: number;
  /** Length of the mix (default: the narration's); the narration is padded with silence or cut to it. */
  durationMs?: number;
  signal?: AbortSignal;
}

export interface Loudness {
  integratedLufs: number;
  truePeakDb: number;
  lra: number;
  thresholdLufs: number;
}

export interface MixAudioResult {
  out: string;
  durationSec: number;
  /** Measured on the encoded output. */
  loudness: Loudness;
  gainDb: number;
  passes: number;
}

// ── Process helper ───────────────────────────────────────────────────────────

const run = (bin: string, args: readonly string[], signal?: AbortSignal) =>
  new Promise<{ stdout: string; stderr: string }>((res, rej) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], signal });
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

// ── Argument construction (pure) ─────────────────────────────────────────────

const sec = (ms: number) => +(ms / 1000).toFixed(3);
const num = (n: number) => String(+n.toFixed(4));
const STEREO = `aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`;

/** The bed's gain envelope: 1 inside each segment, ramping in (≤ 1.5 s) and out (≤ 2.5 s), 0 elsewhere. */
export const musicEnvelope = (segments: readonly MusicSegment[]) =>
  segments
    .map(({ startMs, endMs }) => {
      const a = sec(startMs);
      const b = sec(endMs);
      const len = b - a;
      const fi = num(Math.max(0.05, Math.min(1.5, len / 4)));
      const fo = num(Math.max(0.05, Math.min(2.5, len / 4)));
      return `clip((t-${num(a)})/${fi},0,1)*clip((${num(b)}-t)/${fo},0,1)`;
    })
    .join('+');

/** The filter graph up to the label [mix]: narration (input 0) fitted to the duration, plus the ducked bed (input 1) when given. */
export const mixGraph = (durationSec: number, music?: Pick<MusicBed, 'gainDb' | 'segments'>) => {
  const d = num(durationSec);
  const voice = `[0:a]${STEREO},apad,atrim=0:${d},asetpts=N/SR/TB`;
  if (!music) return `${voice}[mix]`;
  const segments = music.segments?.length ? music.segments : [{ startMs: 0, endMs: durationSec * 1000 }];
  return [
    `${voice},asplit=2[v][sc]`,
    `[1:a]${STEREO},atrim=0:${d},asetpts=N/SR/TB,volume=${num(music.gainDb)}dB,volume='${musicEnvelope(segments)}':eval=frame[m]`,
    `[m][sc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[md]`,
    `[v][md]amix=inputs=2:normalize=0:duration=first[mix]`,
  ].join(';');
};

const inputs = (narration: string, music?: MusicBed) => ['-i', narration, ...(music ? ['-stream_loop', '-1', '-i', music.file] : [])];

const loudnormJson = (targetLufs: number, truePeak: number) => `loudnorm=I=${num(targetLufs)}:TP=${num(truePeak)}:LRA=11:print_format=json`;

/** Pass 1: measure the mix. */
export const measureMixArgs = (o: { narration: string; music?: MusicBed; durationSec: number; targetLufs: number; truePeak: number }) => [
  '-hide_banner',
  '-nostats',
  ...inputs(o.narration, o.music),
  '-filter_complex',
  `${mixGraph(o.durationSec, o.music)};[mix]${loudnormJson(o.targetLufs, o.truePeak)}[out]`,
  '-map',
  '[out]',
  '-f',
  'null',
  '-',
];

/** Pass 2: the mix at a linear gain through an oversampled (≈ true-peak) limiter, encoded. */
export const renderMixArgs = (o: { narration: string; music?: MusicBed; durationSec: number; gainDb: number; truePeak: number; out: string }) => {
  const limit = num(Math.min(1, 10 ** ((o.truePeak - LIMITER_MARGIN_DB) / 20)));
  const chain = `volume=${num(o.gainDb)}dB,aresample=192000,alimiter=limit=${limit}:attack=1:release=60:level=false:latency=true,aresample=${SAMPLE_RATE}`;
  return [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    ...inputs(o.narration, o.music),
    '-filter_complex',
    `${mixGraph(o.durationSec, o.music)};[mix]${chain}[out]`,
    '-map',
    '[out]',
    '-t',
    num(o.durationSec),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    String(SAMPLE_RATE),
    o.out,
  ];
};

/** Measure a file's loudness. */
export const measureFileArgs = (file: string, targetLufs: number, truePeak: number) => ['-hide_banner', '-nostats', '-i', file, '-af', loudnormJson(targetLufs, truePeak), '-f', 'null', '-'];

/** Mux the silent render with the mix: streams copied, SAR stamped 1:1, moov atom first. */
export const muxArgs = (video: string, audio: string, out: string) => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-i',
  video,
  '-i',
  audio,
  '-map',
  '0:v:0',
  '-map',
  '1:a:0',
  '-c:v',
  'copy',
  '-bsf:v',
  'h264_metadata=sample_aspect_ratio=1/1',
  '-c:a',
  'copy',
  '-movflags',
  '+faststart',
  out,
];

export const probeArgs = (file: string) => [
  '-v',
  'error',
  '-show_entries',
  'stream=codec_type,codec_name,width,height,sample_aspect_ratio,pix_fmt,r_frame_rate,sample_rate,channels:format=duration',
  '-of',
  'json',
  file,
];

/** loudnorm's measurement JSON, the last {...} block of ffmpeg's log. */
export const parseLoudnorm = (stderr: string): Loudness => {
  const start = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('ffmpeg printed no loudness measurement');
  const j = JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
  const n = (k: string) => {
    const v = Number(j[k]);
    if (!Number.isFinite(v)) throw new Error(`Loudness measurement "${k}" is ${j[k]} (silent input?)`);
    return v;
  };
  return { integratedLufs: n('input_i'), truePeakDb: n('input_tp'), lra: n('input_lra'), thresholdLufs: n('input_thresh') };
};

// ── Mix, mux, probe ──────────────────────────────────────────────────────────

const mediaDuration = async (file: string, signal?: AbortSignal) => {
  const { stdout } = await run(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], signal);
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`Cannot read the duration of ${file}`);
  return d;
};

export const mixAudio = async (opts: MixAudioOptions): Promise<MixAudioResult> => {
  const targetLufs = opts.targetLufs ?? -14;
  const truePeak = opts.truePeak ?? -1;
  const durationSec = opts.durationMs !== undefined ? opts.durationMs / 1000 : await mediaDuration(opts.narration, opts.signal);
  await mkdir(dirname(resolve(opts.out)), { recursive: true });
  const base = { narration: opts.narration, music: opts.music, durationSec };
  const measured = parseLoudnorm((await run(ffmpegBin(), measureMixArgs({ ...base, targetLufs, truePeak }), opts.signal)).stderr);
  let gainDb = targetLufs - measured.integratedLufs;
  let loudness = measured;
  let passes = 0;
  while (passes < MAX_GAIN_PASSES) {
    passes++;
    await run(ffmpegBin(), renderMixArgs({ ...base, gainDb, truePeak, out: opts.out }), opts.signal);
    loudness = parseLoudnorm((await run(ffmpegBin(), measureFileArgs(opts.out, targetLufs, truePeak), opts.signal)).stderr);
    const miss = targetLufs - loudness.integratedLufs;
    if (Math.abs(miss) <= LOUDNESS_TOLERANCE_LU) break;
    gainDb += miss;
  }
  return { out: opts.out, durationSec, loudness, gainDb: +gainDb.toFixed(2), passes };
};

export const muxVideo = async (video: string, audio: string, out: string, signal?: AbortSignal): Promise<void> => {
  await mkdir(dirname(resolve(out)), { recursive: true });
  await run(ffmpegBin(), muxArgs(video, audio, out), signal);
};

export interface VideoProbe {
  width: number;
  height: number;
  /** As ffprobe reports it, e.g. "1:1" ("" when absent). */
  sar: string;
  durationSec: number;
  videoCodec: string;
  pixFmt: string;
  fps: number;
  hasAudio: boolean;
  audioCodec: string | null;
  sampleRate: number | null;
}

export interface VideoExpectation {
  width: number;
  height: number;
  durationMs: number;
  /** Default true. */
  audio?: boolean;
}

export interface VideoCheck {
  ok: boolean;
  problems: string[];
}

export const DURATION_TOLERANCE_SEC = 0.15;

interface FfprobeJson {
  streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; sample_aspect_ratio?: string; pix_fmt?: string; r_frame_rate?: string; sample_rate?: string }[];
  format?: { duration?: string };
}

export const parseProbe = (json: string): VideoProbe => {
  const p = JSON.parse(json) as FfprobeJson;
  const v = p.streams?.find((s) => s.codec_type === 'video');
  const a = p.streams?.find((s) => s.codec_type === 'audio');
  if (!v) throw new Error('The file has no video stream');
  const [fn, fd] = (v.r_frame_rate ?? '0/1').split('/').map(Number);
  return {
    width: v.width ?? 0,
    height: v.height ?? 0,
    sar: v.sample_aspect_ratio ?? '',
    durationSec: Number(p.format?.duration ?? 0),
    videoCodec: v.codec_name ?? '',
    pixFmt: v.pix_fmt ?? '',
    fps: fd ? +((fn ?? 0) / fd).toFixed(3) : 0,
    hasAudio: a !== undefined,
    audioCodec: a?.codec_name ?? null,
    sampleRate: a?.sample_rate ? Number(a.sample_rate) : null,
  };
};

/** The post-render check: exact size, SAR 1:1, duration within 0.15 s, audio present (unless not expected). */
export const checkVideo = (probe: VideoProbe, expect: VideoExpectation): VideoCheck => {
  const problems: string[] = [];
  if (probe.width !== expect.width || probe.height !== expect.height) problems.push(`size ${probe.width}x${probe.height}, expected ${expect.width}x${expect.height}`);
  if (probe.sar !== '1:1') problems.push(`sample aspect ratio ${probe.sar || 'unset'}, expected 1:1`);
  const want = expect.durationMs / 1000;
  if (Math.abs(probe.durationSec - want) > DURATION_TOLERANCE_SEC) problems.push(`duration ${probe.durationSec.toFixed(3)} s, expected ${want.toFixed(3)} s ± ${DURATION_TOLERANCE_SEC}`);
  if ((expect.audio ?? true) && !probe.hasAudio) problems.push('no audio stream');
  return { ok: problems.length === 0, problems };
};

/** ffprobe a file; with an expectation, the post-render check too (null without one). */
export const probeVideo = async (file: string, expect?: VideoExpectation, signal?: AbortSignal): Promise<VideoProbe & { check: VideoCheck | null }> => {
  const probe = parseProbe((await run(ffprobeBin(), probeArgs(file), signal)).stdout);
  return { ...probe, check: expect ? checkVideo(probe, expect) : null };
};
