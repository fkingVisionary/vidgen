import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { ORDER_MASTER_MARKER_LIMIT, orderMasterReportSchema, type OrderMasterReport } from '@docengine/core';
import { ProviderError, type StorageProvider } from '@docengine/providers';
import { DETECT_FILTERS, DETECT_THRESHOLDS, parseDetections } from '@docengine/render';
import { z } from 'zod';

type File = { key: string; size: number; checksum: string };
const run = promisify(execFile);
export class MediaFailure extends Error {}
export class TransientMediaFailure extends MediaFailure {}
const damaged = () => new MediaFailure('The complete master could not be decoded.');
const changed = () => new MediaFailure('The stored master does not match this version.');
const maxDrift = 0.15;

// Force the local MP4 demuxer for both passes. A mislabeled playlist or external track must never be followed.
const input = ['-f', 'mov', '-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0'];
const Stream = z.object({
  codec_type: z.string(), codec_name: z.string().optional(), pix_fmt: z.string().optional(), duration: z.string().optional(), start_time: z.string().optional(),
  width: z.number().int().optional(), height: z.number().int().optional(), nb_frames: z.string().optional(),
  sample_rate: z.string().optional(), channels: z.number().int().optional(),
  disposition: z.object({ attached_pic: z.number() }).optional(),
});
const Probe = z.object({
  streams: z.array(Stream),
  format: z.object({ duration: z.string(), start_time: z.string(), format_name: z.string() }),
});

export async function saveMaster(storage: StorageProvider, file: File, path: string, signal: AbortSignal) {
  const range = await storage.getRange(file.key, 0, file.size - 1, { signal });
  if (range.start !== 0 || range.end !== file.size - 1 || range.size !== file.size) {
    range.body.destroy();
    throw changed();
  }
  let size = 0;
  const hash = createHash('sha256');
  await pipeline(range.body, async function* (chunks: AsyncIterable<Buffer>) {
    for await (const chunk of chunks) {
      size += chunk.length;
      if (size > file.size) throw changed();
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal });
  if (size !== file.size || (await stat(path)).size !== file.size || hash.digest('hex') !== file.checksum) throw changed();
}

async function inspectTracks(path: string, targetSeconds: number, signal: AbortSignal) {
  const { stdout, stderr } = await run(process.env.FFPROBE_PATH ?? 'ffprobe', [
    '-v', 'error', ...input, '-show_entries',
    'format=format_name,duration,start_time:stream=codec_type,codec_name,pix_fmt,width,height,sample_rate,channels,duration,start_time,nb_frames:stream_disposition=attached_pic',
    '-of', 'json', path,
  ], { signal, timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
  if (stderr.trim()) throw damaged();
  const { streams, format } = Probe.parse(JSON.parse(stdout));
  const videos = streams.filter((s) => s.codec_type === 'video');
  const sound = streams.filter((s) => s.codec_type === 'audio');
  const [video] = videos;
  const [audio] = sound;
  if (!format.format_name.split(',').includes('mp4') || !video?.codec_name || !audio?.codec_name
    || videos.length !== 1 || sound.length !== 1 || video.disposition?.attached_pic !== 0
    || !audio.channels || !(Number(audio.sample_rate) > 0)) {
    throw new MediaFailure('The master must have one video track and one audio track.');
  }
  const { width, height } = video;
  if (!width || !height || Math.min(width, height) < 720 || Math.max(width, height) < 1280) {
    throw new MediaFailure('The master must be at least 1280 × 720 in landscape or portrait.');
  }
  // MP4 is a container, not a playback guarantee. In particular HEVC and
  // 10-bit/4:4:4 H.264 can decode on the server but fail on customer devices.
  if (video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p' || audio.codec_name !== 'aac' ||
    audio.channels > 2 || width % 2 || height % 2) {
    throw new MediaFailure('The master must use browser-compatible H.264 (8-bit 4:2:0) and mono or stereo AAC.');
  }
  const duration = Number(format.duration);
  const frames = Number(video.nb_frames);
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isSafeInteger(frames) || frames < 2) throw damaged();
  const tolerance = targetSeconds === 30 ? 5 : Math.max(2, targetSeconds * 0.1);
  if (Math.abs(duration - targetSeconds) > tolerance) throw new MediaFailure('The runtime is outside the ordered duration window.');
  const starts = [format, video, audio].map((s) => Number(s.start_time));
  const lengths = [duration, Number(video.duration), Number(audio.duration)];
  if (starts.some((t) => !Number.isFinite(t) || Math.abs(t) > maxDrift) || lengths.some((t) => !Number.isFinite(t) || t <= 0)
    || Math.max(...starts) - Math.min(...starts) > maxDrift || Math.max(...lengths) - Math.min(...lengths) > maxDrift) {
    throw new MediaFailure('The audio and video tracks are out of sync.');
  }
  const trackDifferenceMs = Math.round(1000 * Math.max(...starts.map(Math.abs),
    Math.max(...starts) - Math.min(...starts), Math.max(...lengths) - Math.min(...lengths)));
  return { width, height, durationMs: Math.round(duration * 1000), frames,
    videoCodec: 'h264' as const, audioCodec: 'aac' as const,
    audioChannels: audio.channels, sampleRate: Number(audio.sample_rate), trackDifferenceMs };
}

async function decode(path: string, frames: number, durationMs: number, signal: AbortSignal) {
  // Decode both streams through EOF. Progress and frame count detect a short read even if the decoder exited zero.
  const { stdout, stderr } = await run(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    '-hide_banner', '-nostdin', '-nostats', '-loglevel', 'level+info', '-progress', 'pipe:1', '-stats_period', '5',
    '-xerror', '-err_detect', 'explode', '-max_error_rate', '0', '-abort_on', 'empty_output+empty_output_stream',
    '-threads', '2', '-filter_threads', '1', ...input, '-i', path,
    '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', [DETECT_FILTERS.black, DETECT_FILTERS.freeze].join(','),
    '-af', [DETECT_FILTERS.silence, DETECT_FILTERS.loudness].join(','), '-f', 'null', '-',
  ], { signal, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
  const progress = new Map<string, string>();
  for (const entry of stdout.trim().split(/\r?\n/)) {
    const [key, value] = entry.split('=', 2);
    if (key && value) progress.set(key, value);
  }
  const end = Number(progress.get('out_time_us')) / 1000;
  if (progress.get('progress') !== 'end' || Number(progress.get('frame')) !== frames
    || !Number.isFinite(end) || Math.abs(durationMs - end) > 250 || /\[(error|fatal|panic)\]/.test(stderr)) throw damaged();
  const { black, freeze, silence, loudness } = parseDetections(stderr, durationMs);
  const length = (span: { startMs: number; endMs: number }) => span.endMs - span.startMs;
  const thresholds = DETECT_THRESHOLDS;
  const clock = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  };
  const blackBlock = black.find(span => length(span) >= thresholds.black.blockingMs);
  if (blackBlock
    || black.reduce((total, span) => total + length(span), 0) >= thresholds.black.totalMs) {
    throw new MediaFailure(blackBlock ? 'The master contains a sustained black screen at ' + clock(blackBlock.startMs) + '.' : 'The master contains too much black screen in total.');
  }
  const freezeBlock = freeze.find(span => length(span) >= Math.min(thresholds.freeze.blockingMs, durationMs * 0.9));
  if (freezeBlock) throw new MediaFailure('The master contains frozen video at ' + clock(freezeBlock.startMs) + '.');
  const silentBlock = silence.find(span => length(span) >= thresholds.silence.blockingMs);
  if (!loudness || !Number.isFinite(loudness.truePeakDb) || !Number.isFinite(loudness.integratedLufs)
    || loudness.integratedLufs <= -50 || silentBlock) {
    throw new MediaFailure(silentBlock ? 'The master contains missing or silent audio at ' + clock(silentBlock.startMs) + '.' : 'The master contains missing or silent audio.');
  }
  // Flag shorter runs for manual review without automatically throwing away
  // an otherwise checked cut (a fade, hold or deliberate pause may be valid).
  const spans = [
    ...black.map(span => ({ ...span, kind: 'black' as const })),
    ...freeze.map(span => ({ ...span, kind: 'freeze' as const })),
    ...silence.map(span => ({ ...span, kind: 'silence' as const })),
  ].map(span => ({ ...span, startMs: Math.max(0, Math.min(durationMs, span.startMs)),
    endMs: Math.max(0, Math.min(durationMs, span.endMs)) }))
    .filter(span => span.endMs > span.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.kind.localeCompare(b.kind));
  return {
    integratedLufs: loudness.integratedLufs, truePeakDb: loudness.truePeakDb,
    loudnessWarning: Math.abs(loudness.integratedLufs - thresholds.loudness.targetLufs) > thresholds.loudness.warningLu,
    peakWarning: loudness.truePeakDb > thresholds.truePeak.warningDb,
    warningCount: spans.length, markers: spans.slice(0, ORDER_MASTER_MARKER_LIMIT),
  };
}

export type OrderMasterProof = OrderMasterReport & { checksum: string; sizeBytes: number };

/** Independent final check of the exact bytes being offered for an automated order. Never expose tool logs or keys. */
export async function inspectOrderMediaReport(
  storage: StorageProvider,
  file: File,
  targetSeconds: number,
  signal?: AbortSignal,
): Promise<OrderMasterProof> {
  try {
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || !/^[a-f0-9]{64}$/.test(file.checksum)
      || !Number.isFinite(targetSeconds) || targetSeconds <= 0 || targetSeconds > 7200) throw changed();
    const deadline = AbortSignal.timeout(Math.ceil(120_000 + 2_000 * targetSeconds));
    const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
    active.throwIfAborted();
    const dir = await mkdtemp(join(tmpdir(), 'order-media-qa-'));
    try {
      const path = join(dir, 'master.mp4');
      await saveMaster(storage, file, path, active);
      const { frames, ...result } = await inspectTracks(path, targetSeconds, active);
      const measurements = await decode(path, frames, result.durationMs, active);
      active.throwIfAborted();
      return { ...orderMasterReportSchema.parse({ ...result, ...measurements, reportVersion: 1, decodedFrames: frames }),
        checksum: file.checksum, sizeBytes: file.size };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } catch (error) {
    if (signal?.aborted) throw new MediaFailure('The media check was cancelled.');
    if (error instanceof MediaFailure) throw error;
    if (error instanceof ProviderError && error.retryable && !error.meta) {
      throw new TransientMediaFailure('The stored master was temporarily unavailable.');
    }
    if (error instanceof Error && 'code' in error && ['EAGAIN', 'EMFILE', 'ENFILE'].includes(String(error.code))) {
      throw new TransientMediaFailure('The media worker was temporarily unavailable.');
    }
    throw new MediaFailure('The master could not be verified. Check the stored file and media tools.');
  }
}

// Preserve the offline editor handoff's established dimensions/runtime shape.
export async function inspectOrderMedia(storage: StorageProvider, file: File, targetSeconds: number, signal?: AbortSignal) {
  const { durationMs, width, height } = await inspectOrderMediaReport(storage, file, targetSeconds, signal);
  return { durationMs, width, height };
}
