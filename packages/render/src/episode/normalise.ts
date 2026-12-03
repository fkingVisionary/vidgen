import { mkdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { ffmpegBin, ffprobeBin, probeVideo, run, type VideoProbe } from '../mix.ts';

/**
 * Episode segments brought to one stream (design §8.1–§8.3): every segment is
 * an H.264 MP4; its picture becomes a video-only MPEG-TS (stream copy, or a
 * re-encode when it is not the target stream) and its sound a PCM WAV of
 * exactly the picture's length. The picture's frame count is the clock for
 * the audio, the chapters and the captions. Pure argument builders, then the
 * runners; ffmpeg is spawned with argument arrays, never a shell, and writes
 * with +bitexact (no version strings), so a re-run on the same machine makes
 * the same bytes. A re-encoded picture can differ between machines: x264's
 * output depends on its thread count.
 */

/**
 * The stream every segment must match, and the master is: H.264 High
 * 1920×1080, SAR 1:1, yuv420p, 30 fps CFR on a 1/15360 timescale (what
 * ffmpeg picks for 30 fps); AAC-LC 48 kHz stereo 192 kb/s.
 */
export const TARGET_STREAM = {
  video: { codec: 'h264', profile: 'High', width: 1920, height: 1080, sar: '1:1', pixFmt: 'yuv420p', fps: 30, timescale: 15_360 },
  audio: { codec: 'aac', profile: 'LC', sampleRate: 48_000, channels: 2, bitrate: '192k' },
} as const;

export interface VideoTarget {
  codec: string;
  profile: string;
  width: number;
  height: number;
  sar: string;
  pixFmt: string;
  fps: number;
  timescale: number;
}

export interface AudioTarget {
  sampleRate: number;
  channels: number;
}

/** The roles of an episode's parts (the episode_segments roles). */
export type SegmentRole = 'COLD_OPEN' | 'INTRO' | 'STORY' | 'TRANSITION' | 'CONCLUSION';

/** One part of the assembled episode on the master's timeline. */
export interface SegmentTiming {
  segmentKey: string;
  role: SegmentRole;
  startMs: number;
  durationMs: number;
}

/** Fade at each segment edge of the audio (removes clicks at the joins). */
export const JOIN_FADE_SEC = 0.015;

const num = (n: number) => String(+n.toFixed(6));

/** Why a segment cannot be stream-copied: each property that differs from the target (empty: copy it). */
export const reencodeReasons = (probe: VideoProbe, target: VideoTarget = TARGET_STREAM.video): string[] => {
  const p: string[] = [];
  if (probe.videoCodec !== target.codec) p.push(`codec ${probe.videoCodec || 'unknown'}, expected ${target.codec}`);
  if (probe.videoProfile !== target.profile) p.push(`profile ${probe.videoProfile ?? 'unknown'}, expected ${target.profile}`);
  if (probe.width !== target.width || probe.height !== target.height) p.push(`size ${probe.width}x${probe.height}, expected ${target.width}x${target.height}`);
  if (probe.sar !== target.sar) p.push(`sample aspect ratio ${probe.sar || 'unset'}, expected ${target.sar}`);
  if (probe.pixFmt !== target.pixFmt) p.push(`pixel format ${probe.pixFmt || 'unknown'}, expected ${target.pixFmt}`);
  if (probe.fps !== target.fps) p.push(`${probe.fps} fps, expected ${target.fps}`);
  return p;
};

/** True when any of codec, profile, size, SAR, pixel format or frame rate differs from the target. */
export const needsReencode = (probe: VideoProbe, target: VideoTarget = TARGET_STREAM.video): boolean => reencodeReasons(probe, target).length > 0;

/**
 * The fallback: the picture re-encoded to the target (video only; the sound
 * is taken from the original). x264 CRF 18 High, yuv420p, CFR at the target
 * rate and timescale, tagged BT.709 limited range like a render. Non-square
 * pixels are first made square at the picture's display shape (its SAR),
 * then the picture is fitted inside the frame (letterboxed, never
 * stretched). The first frame is put at 0, as the stream copy's TS starts at
 * it too: the WAV is aligned to that frame (soundAlignment).
 */
export const reencodeArgs = (input: string, out: string, target: VideoTarget = TARGET_STREAM.video) => {
  const { width: w, height: h } = target;
  return [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-an',
    '-vf',
    `setpts=PTS-STARTPTS,scale=trunc(iw*sar/2)*2:ih,scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-profile:v',
    target.profile.toLowerCase(),
    '-pix_fmt',
    target.pixFmt,
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-color_range',
    'tv',
    '-r',
    String(target.fps),
    '-fps_mode',
    'cfr',
    '-video_track_timescale',
    String(target.timescale),
    '-fflags',
    '+bitexact',
    out,
  ];
};

/**
 * The picture as a video-only MPEG-TS, stream-copied with the parameter sets
 * in band (Annex B): segments whose encoder headers differ (level, x264
 * options) then join cleanly, where an MP4 concat would keep only the first
 * file's headers.
 */
export const tsArgs = (input: string, out: string) => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-i',
  input,
  '-map',
  '0:v:0',
  '-c:v',
  'copy',
  '-bsf:v',
  'h264_mp4toannexb',
  '-fflags',
  '+bitexact',
  '-f',
  'mpegts',
  out,
];

/**
 * The exact frame count of the first video stream. H.264 in MP4 or TS has one
 * packet per frame, so the packets are counted (no decode; the same number
 * `-count_frames` gives, in a fraction of the time).
 */
export const frameCountArgs = (file: string) => ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'json', file];

/** The count from frameCountArgs' JSON (a TS lists its streams twice, under programs too; the first is the same). */
export const parseFrameCount = (json: string): number => {
  const p = JSON.parse(json) as { streams?: { nb_read_packets?: string }[] };
  const n = Number(p.streams?.[0]?.nb_read_packets);
  if (!Number.isInteger(n) || n <= 0) throw new Error('ffprobe counted no video frames');
  return n;
};

/**
 * Whether the counted frames are the picture as it plays: more than a frame
 * away from the probed length × fps means they are not. An MP4 edit list
 * (a stream-copy cut) hides pre-roll frames that a TS copy keeps; a variable
 * frame rate that probes as 30/1 has fewer or more frames than its length.
 * Either way the picture is re-encoded. Null when the count agrees.
 */
export const frameCountProblem = (frames: number, probe: VideoProbe, fps: number = TARGET_STREAM.video.fps): string | null => {
  const sec = probe.videoDurationSec ?? probe.durationSec;
  const plays = Math.round(sec * fps);
  if (Math.abs(frames - plays) <= 1) return null;
  return `${frames} frames in the stream but ${plays} in its ${num(sec)} s at ${fps} fps (an edit list or a variable frame rate)`;
};

/** Where the picture's first frame and the sound start on the clock ffmpeg decodes the file to (its start at 0). */
export interface SoundAlignment {
  /** The picture's first frame: the WAV's sample 0. */
  startSec: number;
  /** The sound's first sample; later than startSec means silence first, earlier means the sound before the picture is cut. */
  audioStartSec: number;
}

/**
 * The picture's and the sound's starts when they are more than a frame
 * apart (a delayed or early sound track; null otherwise, or when the probe
 * does not give both). Every segment's picture starts the master at its
 * first frame, so its WAV must start there too, or the sound plays early or
 * late by the difference.
 */
export const soundAlignment = (probe: VideoProbe, fps: number = TARGET_STREAM.video.fps): SoundAlignment | null => {
  const { videoStartSec: v, audioStartSec: a } = probe;
  if (!probe.hasAudio || v === undefined || a === undefined || Math.abs(a - v) <= 1 / fps) return null;
  const fileStart = probe.startSec ?? Math.min(v, a);
  return { startSec: v - fileStart, audioStartSec: a - fileStart };
};

/** Audio samples in a picture of `frames` frames (48 kHz at 30 fps: exactly 1600 per frame). */
export const samplesForFrames = (frames: number, fps: number = TARGET_STREAM.video.fps, sampleRate: number = TARGET_STREAM.audio.sampleRate) =>
  Math.round((frames * sampleRate) / fps);

export interface WavOptions {
  /** Exact length of the output in samples (samplesForFrames of the picture). */
  samples: number;
  /** The sound's own length, when known (probe): its end is faded where it really ends if that is before the picture's. */
  audioSec?: number;
  /** False: the segment has no sound, so the output is that many samples of silence. Default true. */
  hasAudio?: boolean;
  audio?: AudioTarget;
  /** The sound starts more than a frame away from the picture: start the WAV at the picture's first frame. */
  align?: SoundAlignment;
}

/**
 * The segment's sound as 32-bit float PCM of exactly `samples` samples:
 * resampled to 48 kHz, faded in and out over 15 ms, padded with silence or
 * cut to the picture's length. That removes AAC priming gaps and drift at the
 * joins, so the concatenated WAVs are sample-exact. Float keeps a decoded
 * peak over full scale (AAC overshoot) intact for the master's limiter, where
 * 16-bit would clip it.
 */
export const wavArgs = (input: string, out: string, o: WavOptions) => {
  const { sampleRate, channels } = o.audio ?? TARGET_STREAM.audio;
  const trim = `atrim=end_sample=${o.samples}`;
  const tail = ['-c:a', 'pcm_f32le', '-ar', String(sampleRate), '-ac', String(channels), '-fflags', '+bitexact', out];
  if (o.hasAudio === false) {
    return ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=stereo`, '-af', trim, ...tail];
  }
  const pictureSec = o.samples / sampleRate;
  if (o.align) {
    // On the picture's clock: shifted so its first frame is 0, then filled with silence up to the sound's first
    // sample, or cut where the sound starts before the picture (async=1 fills and trims, never stretches).
    const lead = o.align.audioStartSec - o.align.startSec;
    const soundEnd = o.audioSec !== undefined ? lead + o.audioSec : pictureSec;
    const fadeOutAt = Math.max(0, Math.min(soundEnd, pictureSec) - JOIN_FADE_SEC);
    const chain = [
      ...(o.align.startSec !== 0 ? [`asetpts=PTS-${num(o.align.startSec)}/TB`] : []),
      `aresample=${sampleRate}:async=1:first_pts=0`,
      `afade=t=in:st=${num(Math.max(0, lead))}:d=${JOIN_FADE_SEC}`,
      `afade=t=out:st=${num(fadeOutAt)}:d=${JOIN_FADE_SEC}`,
      'apad',
      trim,
    ].join(',');
    return ['-hide_banner', '-v', 'error', '-y', '-i', input, '-map', '0:a:0', '-af', chain, ...tail];
  }
  const fadeOutAt = Math.max(0, Math.min(o.audioSec ?? pictureSec, pictureSec) - JOIN_FADE_SEC);
  const chain = `aresample=${sampleRate},afade=t=in:d=${JOIN_FADE_SEC},afade=t=out:st=${num(fadeOutAt)}:d=${JOIN_FADE_SEC},apad,${trim}`;
  return ['-hide_banner', '-v', 'error', '-y', '-i', input, '-map', '0:a:0', '-af', chain, ...tail];
};

/**
 * The segment clock: each segment's offset and duration on the master, from
 * frame counts. Offsets are rounded from the cumulative frame count, so
 * rounding never drifts and the durations add up to the total exactly.
 */
export const segmentClock = (frames: readonly number[], fps: number = TARGET_STREAM.video.fps) => {
  const at = (f: number) => Math.round((f * 1000) / fps);
  let cum = 0;
  const offsetsMs: number[] = [];
  const durationsMs: number[] = [];
  for (const f of frames) {
    offsetsMs.push(at(cum));
    durationsMs.push(at(cum + f) - at(cum));
    cum += f;
  }
  return { offsetsMs, durationsMs, totalFrames: cum, totalMs: at(cum) };
};

/** The segments laid end to end on the master's timeline, from their keys, roles and frame counts. */
export const segmentTimeline = (parts: readonly { segmentKey: string; role: SegmentRole; frames: number }[], fps: number = TARGET_STREAM.video.fps): SegmentTiming[] => {
  const clock = segmentClock(
    parts.map((p) => p.frames),
    fps,
  );
  return parts.map((p, i) => ({ segmentKey: p.segmentKey, role: p.role, startMs: clock.offsetsMs[i]!, durationMs: clock.durationsMs[i]! }));
};

// ── Runners ──────────────────────────────────────────────────────────────────

export const countFrames = async (file: string, signal?: AbortSignal): Promise<number> => parseFrameCount((await run(ffprobeBin(), frameCountArgs(file), signal)).stdout);

export interface NormalisedSegment {
  /** Video-only MPEG-TS, ready for the stream-copy concat. */
  ts: string;
  /** PCM WAV of exactly `samples` samples. */
  wav: string;
  frames: number;
  samples: number;
  /** frames / fps, in ms (unrounded). */
  durationMs: number;
  /** How the picture got to the target stream. */
  video: 'copy' | 'reencode';
  /** Why it was re-encoded (empty for a copy). */
  reasons: string[];
  /** The sound's own length before padding or trimming (null without sound): QA's A/V check. */
  audioSec: number | null;
  /** Where the sound started against the picture's first frame (seconds, later positive) when more than a frame apart: the WAV was aligned to the picture. Null otherwise. */
  soundOffsetSec: number | null;
  probe: VideoProbe;
}

/**
 * One segment through §8.2–§8.3 step 1: probe, re-encode only if it is not
 * the target stream, the TS intermediate, the exact frame count (re-encoding
 * after all when it is not what plays: frameCountProblem), and the WAV of
 * exactly that length, starting at the picture's first frame. Outputs are
 * named after `name` (default: the input's base name) in `dir`.
 */
export const normaliseSegment = async (
  input: string,
  dir: string,
  opts: { name?: string; target?: VideoTarget; audio?: AudioTarget; signal?: AbortSignal } = {},
): Promise<NormalisedSegment> => {
  const target = opts.target ?? TARGET_STREAM.video;
  const audio = opts.audio ?? TARGET_STREAM.audio;
  const name = opts.name ?? basename(input, extname(input));
  await mkdir(dir, { recursive: true });
  const probe = await probeVideo(input, undefined, opts.signal);
  const reasons = reencodeReasons(probe, target);
  const ts = join(dir, `${name}.ts`);
  /** The picture as a TS (re-encoded first when there are reasons) and its frame count. */
  const picture = async () => {
    let source = input;
    if (reasons.length) {
      source = join(dir, `${name}.reencoded.mp4`);
      await run(ffmpegBin(), reencodeArgs(input, source, target), opts.signal);
    }
    await run(ffmpegBin(), tsArgs(source, ts), opts.signal);
    return countFrames(ts, opts.signal);
  };
  let frames = await picture();
  const timing = reasons.length ? null : frameCountProblem(frames, probe, target.fps);
  if (timing) {
    reasons.push(timing);
    frames = await picture();
  }
  const samples = samplesForFrames(frames, target.fps, audio.sampleRate);
  const audioSec = probe.hasAudio ? (probe.audioDurationSec ?? null) : null;
  const align = soundAlignment(probe, target.fps);
  const wav = join(dir, `${name}.wav`);
  await run(ffmpegBin(), wavArgs(input, wav, { samples, audio, hasAudio: probe.hasAudio, ...(audioSec !== null ? { audioSec } : {}), ...(align ? { align } : {}) }), opts.signal);
  return {
    ts,
    wav,
    frames,
    samples,
    durationMs: (frames * 1000) / target.fps,
    video: reasons.length ? 'reencode' : 'copy',
    reasons,
    audioSec,
    soundOffsetSec: align ? +(align.audioStartSec - align.startSec).toFixed(6) : null,
    probe,
  };
};
