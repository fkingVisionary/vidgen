/** Offline evidence from one closed MP4. No worker, storage or provider access. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { FileHandle } from 'node:fs/promises';
import type { AnthologyCut } from '@docengine/core';
import { z } from 'zod';
import { EpisodeError, execute, marker, regular } from './studio-episode-media.ts';

export const anthologyMarker = 'studio-anthology-v1-demo';
const maxSize = 32 * 1024 ** 3;
const fileArgs = ['-protocol_whitelist', 'fd', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-fd', '3'];
const decode = [
  '-nostdin', '-copyts', '-xerror', '-err_detect', 'explode', '-threads', '1', '-filter_threads', '1',
  '-max_pixels', String(4096 * 2160), ...fileArgs, '-i', 'fd:',
];
const floatPcm = ['-c:a', 'pcm_f32le', '-threads:a', '1'];
const invalid = () => new EpisodeError('Missing or inconsistent decoded samples or timestamps.');
const changed = () => new EpisodeError('The MP4 changed. Inspect a new copy of the closed export.');
const sha = () => createHash('sha256');

const metadata = z.object({
  streams: z.array(z.object({
    codec_type: z.string(), width: z.int().optional(), height: z.int().optional(),
    sample_rate: z.coerce.number().int().positive().optional(), channels: z.int().positive().optional(),
  })).max(8),
  chapters: z.array(z.object({
    start_time: z.coerce.number().nonnegative(), tags: z.object({ title: z.string().optional() }).optional(),
  })).max(1000),
  format: z.object({
    duration: z.coerce.number().positive().max(3600),
    tags: z.object({ comment: z.string().optional() }).optional(),
  }),
});

async function probe(file: FileHandle, source: AnthologyCut['source']) {
  let text = '';
  await execute('ffprobe', [
    '-threads', '1', ...fileArgs, '-show_entries',
    'format=duration:format_tags=comment:stream=codec_type,width,height,sample_rate,channels:chapter=start_time:chapter_tags=title',
    '-of', 'json', 'fd:',
  ], line => {
    text += line + '\n';
    if (text.length > 1024 ** 2) throw new EpisodeError('The chapter table is too large.');
  }, file);
  const info = metadata.parse(JSON.parse(text));
  const videos = info.streams.filter(s => s.codec_type === 'video');
  const audios = info.streams.filter(s => s.codec_type === 'audio');
  const video = videos[0];
  const audio = audios[0];
  if (videos.length !== 1 || audios.length !== 1 || !video?.width || !video.height ||
      video.width * video.height > 4096 * 2160 || !audio?.sample_rate || !audio.channels ||
      audio.sample_rate > 192000 || audio.channels > 8) {
    throw new EpisodeError('Expected one video up to 4K and one audio track up to eight channels at 192 kHz.');
  }
  if (source !== 'demo' && [marker, anthologyMarker].includes(info.format.tags?.comment ?? '')) {
    throw new EpisodeError('Synthetic video requires a demo plan.');
  }
  return { info, rate: audio.sample_rate, channels: audio.channels };
}

// Each child needs its own seek position. Check every descriptor against the
// original open inode and modification time before and after each pass.
async function identity(file: FileHandle) {
  const s = await file.stat({ bigint: true });
  return [s.dev, s.ino, s.size, s.ctimeNs].join('/');
}

async function pinned<T>(path: string, original: string, run: (file: FileHandle) => Promise<T>) {
  const f = await regular(path, maxSize);
  try {
    if (await identity(f) !== original) throw changed();
    const result = await run(f);
    if (await identity(f) !== original) throw changed();
    return result;
  } finally {
    await f.close();
  }
}

/** Read video frame hashes on segment-relative clocks. Audio timestamps and
 * sample counts come from framehash too, but packet hashes depend on arbitrary
 * codec boundaries. Split the decoded PCM byte stream at the actual sample
 * indices instead. This preserves every sample, including across a split
 * inside an audio frame or a pipe chunk. No full stream is kept in memory. */
export function anthologyReader(starts: number[], rate: number, channels: number) {
  if (starts[0] !== 0 || starts.some((s, i) => !Number.isSafeInteger(s) || (i > 0 && s <= starts[i - 1]!))) throw invalid();
  const frameBytes = channels * 4;
  const sample = (ms: number) => Math.round(ms * rate / 1000);
  const cuts = starts.map(start => ({ start, sample: sample(start), video: sha(), audio: sha(), frames: 0, bytes: 0 }));
  let videoTick = 0;
  let audioClock = false;
  let videoStart = NaN;
  let videoLast = NaN;
  let videoEnd = NaN;
  let audioStart = NaN;
  let audioEnd = NaN;
  let videoIndex = 0;
  let audioIndex = 0;
  let received = 0;
  let rows = 0;
  let format = '';

  function frame(line: string) {
    if (line.startsWith('#')) {
      const tb = /^#tb ([01]): (\d+)\/(\d+)$/.exec(line);
      if (tb?.[1] === '0') videoTick = 1000 * Number(tb[2]) / Number(tb[3]);
      if (tb?.[1] === '1') audioClock = Number(tb[2]) === 1 && Number(tb[3]) === rate;
      if (/^#(?:dimensions|sar|sample_rate|channel_layout_name|codec_id) [01]: /.test(line)) format += line + '\n';
      return;
    }
    if (++rows > 2_000_000) throw invalid();
    const fields = line.split(',').map(s => s.trim());
    const pts = Number(fields[2]);
    const length = Number(fields[3]);
    const bytes = Number(fields[4]);
    if (!Number.isSafeInteger(pts) || !Number.isSafeInteger(length) || length <= 0 ||
        !Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/.test(fields[5] ?? '')) throw invalid();
    if (fields[0] === '1') {
      if (!audioClock || bytes !== length * frameBytes || Math.abs(pts + length) > rate * 3601) throw invalid();
      if (!Number.isFinite(audioStart)) audioStart = pts;
      else if (pts !== audioEnd) throw new EpisodeError('The decoded audio has a gap or overlap. Check the export.');
      audioEnd = pts + length;
      return;
    }
    const at = pts * videoTick;
    if (fields[0] !== '0' || !(videoTick > 0) || !Number.isFinite(at) || at <= videoLast) throw invalid();
    if (!Number.isFinite(videoStart)) videoStart = at;
    videoLast = at;
    videoEnd = at + length * videoTick;
    while (videoIndex < cuts.length - 1 && at >= cuts[videoIndex + 1]!.start - 1e-6) videoIndex++;
    const cut = cuts[videoIndex]!;
    cut.frames++;
    cut.video.update([Math.round((at - cut.start) * 1000), Math.round(length * videoTick * 1000), bytes, fields[5]].join(',') + '\n');
  }

  function pcm(chunk: Buffer) {
    if (!Number.isFinite(audioEnd) || received + chunk.length > (audioEnd - audioStart) * frameBytes) throw invalid();
    let index = 0;
    while (index < chunk.length) {
      const position = audioStart * frameBytes + received;
      while (audioIndex < cuts.length - 1 && position >= cuts[audioIndex + 1]!.sample * frameBytes) audioIndex++;
      const cut = cuts[audioIndex]!;
      const end = (cuts[audioIndex + 1]?.sample ?? audioEnd) * frameBytes;
      const n = Math.min(end - position, chunk.length - index);
      if (n <= 0) throw invalid();
      cut.audio.update(chunk.subarray(index, index + n));
      cut.bytes += n;
      received += n;
      index += n;
    }
  }

  function finish() {
    if (!Number.isFinite(videoEnd) || received !== (audioEnd - audioStart) * frameBytes) throw invalid();
    const fingerprints = cuts.map((cut, i) => {
      if (!cut.frames || !cut.bytes) throw invalid();
      const first = i === 0 ? audioStart : Math.max(0, audioStart - cut.sample);
      const components = ['decoded-v1', format, rate, channels, first, cut.frames, cut.bytes,
        cut.video.digest('hex'), cut.audio.digest('hex')];
      return sha().update(JSON.stringify(components)).digest('hex');
    });
    return {
      fingerprints, videoStartMs: Math.round(videoStart), videoEndMs: Math.round(videoEnd),
      audioStartMs: Math.round(audioStart * 1000 / rate), audioEndMs: Math.round(audioEnd * 1000 / rate),
    };
  }
  return { frame, pcm, finish };
}

async function streamAudio(file: FileHandle, receive: (chunk: Buffer) => void) {
  const cmd = process.env.FFMPEG_PATH || 'ffmpeg';
  const child = spawn(cmd, [
    '-v', 'error', '-max_alloc', '268435456', ...decode, '-map', '0:a:0', ...floatPcm, '-f', 'f32le', 'pipe:1',
  ], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore', file.fd], timeout: 1800_000, killSignal: 'SIGKILL' });
  const done = once(child, 'close').catch(() => [null]);
  try {
    for await (const chunk of child.stdout!) receive(chunk);
    if ((await done)[0] !== 0) throw new EpisodeError('Local audio decode failed.');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await done;
  }
}

type Annotated = Omit<AnthologyCut, 'media'> & { media?: AnthologyCut['media'] | null };

export async function measureAnthology(run: Annotated, path: string, expectedHash: string): Promise<AnthologyCut> {
  const anchor = await regular(path, maxSize);
  try {
    const pin = await identity(anchor);
    const { info, rate, channels } = await pinned(path, pin, f => probe(f, run.source));
    const reader = anthologyReader(run.segments.map(s => s.startMs), rate, channels);
    await pinned(path, pin, f => execute('ffmpeg', [
      ...decode, '-map', '0:v:0', '-map', '0:a:0', '-fps_mode', 'passthrough', '-enc_time_base:v', 'demux',
      '-c:v', 'rawvideo', '-threads:v', '1', ...floatPcm, '-f', 'framehash', '-hash', 'sha256', '-',
    ], reader.frame, f));
    await pinned(path, pin, f => streamAudio(f, reader.pcm));
    const digest = sha();
    const { size } = await anchor.stat();
    if (size < 1 || size > maxSize) throw changed();
    for await (const chunk of anchor.createReadStream({ start: 0, end: size - 1, autoClose: false })) digest.update(chunk);
    if (digest.digest('hex') !== expectedHash || await identity(anchor) !== pin) throw changed();
    const { fingerprints, ...timing } = reader.finish();
    let chapterIndex = 0;
    return {
      ...run,
      media: { sha256: expectedHash, durationMs: Math.round(info.format.duration * 1000), chapterCount: info.chapters.length, ...timing },
      segments: run.segments.map((segment, i) => {
        const chapter = ['cold', 'story', 'conclusion'].includes(segment.kind) ? info.chapters[chapterIndex++] : undefined;
        return { ...segment, sha256: fingerprints[i]!, chapterTitle: chapter?.tags?.title || null,
          chapterMs: chapter ? Math.round(chapter.start_time * 1000) : null };
      }),
    };
  } finally {
    await anchor.close();
  }
}
