/** Local files only. Probe and decode a bounded regular MP4 on inherited fd 3.
 * No input URLs, protocol fallback, sidecars or external references from media. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { EpisodeRun } from '@docengine/core';
import { z } from 'zod';

export class EpisodeError extends Error {}
export const marker = 'studio-episode-v1-demo';
const input = ['-protocol_whitelist', 'fd', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-fd', '3'];
const limits = ['-v', 'error', '-max_alloc', '268435456'];
const mediaLimit = 32 * 1024 ** 3;
const changed = () => new EpisodeError('The MP4 changed. Prepare a new observation sheet.');

export async function regular(path: string, limit: number) {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await f.stat();
    if (info.isFile() && info.size > 0 && info.size <= limit) return f;
    throw new EpisodeError('Expected a nonempty regular file within the size limit.');
  } catch (error) {
    await f.close();
    throw error;
  }
}

// Re-read the exact descriptor decoded by FFmpeg. Positional reads avoid
// consuming or depending on the child process's final seek position.
async function fingerprint(file: FileHandle) {
  const hash = createHash('sha256');
  const { size } = await file.stat();
  if (size <= 0 || size > mediaLimit) throw changed();
  for await (const chunk of file.createReadStream({ start: 0, end: size - 1, autoClose: false })) hash.update(chunk);
  return hash.digest('hex');
}

export async function mediaDigest(path: string) {
  const file = await regular(path, mediaLimit);
  try {
    return await fingerprint(file);
  } finally {
    await file.close();
  }
}

/** Keep stderr private. Consume frame checksums as a stream, regardless of runtime. */
export async function execute(kind: 'ffprobe' | 'ffmpeg', args: string[], onLine: (line: string) => void, file?: FileHandle) {
  const command = kind === 'ffmpeg' ? process.env.FFMPEG_PATH || 'ffmpeg' : process.env.FFPROBE_PATH || 'ffprobe';
  const child = spawn(command, [...limits, ...args], {
    shell: false, windowsHide: true, timeout: 1800_000, killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'ignore', ...(file ? [file.fd] : [])],
  });
  const closed = once(child, 'close').catch(() => [null]);
  try {
    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    for await (const line of lines) onLine(line);
    if ((await closed)[0] !== 0) throw new EpisodeError('Media command failed. Check the MP4 and local FFmpeg 7+ tools.');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

const metadata = z.object({
  streams: z.array(z.object({
    codec_type: z.string(), width: z.int().optional(), height: z.int().optional(),
    sample_rate: z.coerce.number().optional(), channels: z.int().optional(),
  })).max(8),
  chapters: z.array(z.object({
    start_time: z.coerce.number().min(0), tags: z.object({ title: z.string().optional() }).optional(),
  })).max(10_000),
  format: z.object({
    duration: z.coerce.number().positive().max(7500),
    tags: z.object({ comment: z.string().optional() }).optional(),
  }),
});

async function identity(file: FileHandle) {
  const info = await file.stat({ bigint: true });
  return [info.dev, info.ino, info.size, info.ctimeNs].join('/');
}

async function probe(path: string, source: EpisodeRun['source'], pin: string) {
  const f = await regular(path, mediaLimit);
  let text = '';
  try {
    if (await identity(f) !== pin) throw changed();
    await execute('ffprobe', [
      '-threads', '1', ...input, '-show_entries', 'format=duration:format_tags=comment:stream=codec_type,width,height,sample_rate,channels:chapter=start_time:chapter_tags=title',
      '-of', 'json', 'fd:',
    ], line => {
      text += line + '\n';
      if (text.length > 1024 ** 2) throw new EpisodeError('The chapter table is too large.');
    }, f);
  } finally {
    await f.close();
  }
  const data = metadata.parse(JSON.parse(text));
  const video = data.streams.filter(s => s.codec_type === 'video');
  const audio = data.streams.filter(s => s.codec_type === 'audio');
  if (video.length !== 1 || audio.length !== 1 || !video[0]?.width || !video[0].height ||
      video[0].width * video[0].height > 4096 * 2160 || !audio[0]?.sample_rate || !audio[0].channels ||
      audio[0].sample_rate > 192000 || audio[0].channels > 8) {
    throw new EpisodeError('Expected one video track up to 4K and one audio track up to 8 channels at 192 kHz.');
  }
  if (data.format.tags?.comment === marker && source !== 'demo') {
    throw new EpisodeError('Synthetic video requires a demo plan.');
  }
  return data;
}

function track() {
  return { scale: 0, cursor: 0, first: NaN, last: NaN, end: NaN, format: '' };
}

/** Hash decoded frames plus timing in separate streams, never the muxer's
 * arbitrary audio/video interleave. Fingerprint fixed plan intervals, so
 * moving an embedded chapter cannot hide a revision spill. */
export function frameReader(starts: number[]) {
  const tracks = [track(), track()];
  const stories = starts.map(() => [
    { pts: NaN, count: 0, hash: createHash('sha256') },
    { pts: NaN, count: 0, hash: createHash('sha256') },
  ]);
  let rows = 0;
  const malformed = () => new EpisodeError('Unexpected decode timing or missing stream data.');
  function read(line: string) {
    if (line.startsWith('#')) {
      const scale = /^#tb ([01]): (\d+)\/(\d+)$/.exec(line);
      if (scale) tracks[Number(scale[1])]!.scale = 1000 * Number(scale[2]) / Number(scale[3]);
      const descriptor = /^#(?:dimensions|sar|sample_rate|channel_layout_name|codec_id) ([01]): /.exec(line);
      if (descriptor) tracks[Number(descriptor[1])]!.format += line + '\n';
      return;
    }
    if (++rows > 2_000_000) throw new EpisodeError('Too many decoded frames.');
    const fields = line.split(',').map(s => s.trim());
    const [index, , pts, duration, size] = fields.map(Number);
    const kind = tracks[index!];
    if (!kind || !Number.isFinite(kind.scale) || kind.scale <= 0 || !Number.isSafeInteger(pts) ||
        !Number.isSafeInteger(duration) || duration! <= 0 || !size || !/^[0-9a-f]{64}$/.test(fields[5] ?? '')) throw malformed();
    const at = pts! * kind.scale;
    if (at <= kind.last) throw malformed();
    if (!Number.isFinite(kind.first)) kind.first = at;
    kind.last = at;
    kind.end = at + duration! * kind.scale;
    while (kind.cursor < starts.length - 1 && at >= starts[kind.cursor + 1]! - 1e-6) kind.cursor++;
    const segment = stories[kind.cursor]![index!]!;
    if (!segment.count++) segment.pts = Math.round(at);
    segment.hash.update(`${pts},${duration},${size},${fields[5]}\n`);
  }
  function finish() {
    if (tracks.some(t => !Number.isFinite(t.first) || !Number.isFinite(t.end))) throw malformed();
    return {
      videoStartMs: Math.round(tracks[0]!.first), audioStartMs: Math.round(tracks[1]!.first),
      videoEndMs: Math.round(tracks[0]!.end), audioEndMs: Math.round(tracks[1]!.end),
      slices: stories.map(parts => {
        const sum = createHash('sha256');
        parts.forEach((p, i) => sum.update(tracks[i]!.format + tracks[i]!.scale + ':' + p.hash.digest('hex')));
        return {
          videoMs: parts[0]!.count ? parts[0]!.pts : null,
          audioMs: parts[1]!.count ? parts[1]!.pts : null,
          sha256: parts.every(p => p.count) ? sum.digest('hex') : null,
        };
      }),
    };
  }
  return { read, finish };
}

export async function measure(run: EpisodeRun, path: string, expectedHash: string): Promise<EpisodeRun> {
  const reader = frameReader(run.stories.map(s => s.startMs));
  const f = await regular(path, mediaLimit);
  let info: z.infer<typeof metadata>;
  try {
    const pin = await identity(f);
    info = await probe(path, run.source, pin);
    await execute('ffmpeg', [
      '-nostdin', '-copyts', '-xerror', '-err_detect', 'explode', '-threads', '1', '-filter_threads', '1',
      '-max_pixels', String(4096 * 2160), ...input, '-i', 'fd:',
      '-map', '0:v:0', '-map', '0:a:0', '-fps_mode', 'passthrough', '-enc_time_base:v', 'demux',
      '-c:v', 'rawvideo', '-threads:v', '1', '-c:a', 'pcm_f32le', '-threads:a', '1', '-f', 'framehash', '-hash', 'sha256', '-',
    ], reader.read, f);
    if (await fingerprint(f) !== expectedHash || await identity(f) !== pin) throw changed();
  } finally {
    await f.close();
  }
  const { slices, ...timing } = reader.finish();
  return {
    ...run,
    media: { sha256: expectedHash, durationMs: Math.round(info.format.duration * 1000), chapterCount: info.chapters.length, ...timing },
    stories: run.stories.map((s, i) => {
      const chapter = info.chapters[i];
      return {
        ...s, ...slices[i]!, chapterMs: chapter ? Math.round(chapter.start_time * 1000) : null,
        chapterTitle: chapter?.tags?.title || null,
      };
    }),
  };
}
