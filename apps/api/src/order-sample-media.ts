import { execFile } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { OrderSpendError } from '@docengine/providers';
import sharp from 'sharp';
import { z } from 'zod';

const exec = promisify(execFile);
const word = z.strictObject({ word: z.string().min(1), startMs: z.int().nonnegative(), endMs: z.int().positive() });
export const words = z.array(word).min(1).max(150);
export type Words = z.infer<typeof words>;
const maxClip = 32 * 1024 * 1024;
const rate = 48_000;
const safe = ['-protocol_whitelist', 'file'];

async function ffmpeg(dir: string, signal: AbortSignal, ...args: string[]) {
  signal.throwIfAborted();
  await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    '-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-xerror', '-threads', '1',
    '-filter_complex_threads', '1', '-filter_threads', '1', ...args,
  ], { cwd: dir, signal, timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 65536 });
}

/** Use the decoded audio clock. Speed up a slightly long take without changing
 * pitch. Never clip the end of a line or stretch a very short take into place. */
export async function encodeScene(
  dir: string, index: number, color: string, image: Uint8Array, voice: Uint8Array, alignment: Words, signal: AbortSignal,
) {
  if (!/^#[0-9a-f]{6}$/i.test(color) || ![0, 1, 2].includes(index)) throw new OrderSpendError('Invalid visual settings.');
  const frame = join(dir, 'art-' + index + '.png');
  const speech = join(dir, 'speech-' + index + '.mp3');
  const pcm = join(dir, 'speech-' + index + '.pcm');
  const clip = join(dir, 'scene-' + index + '.mov');
  await sharp(image, { limitInputPixels: 4096 * 4096 }).resize(1536, 864, { fit: 'cover' }).png().toFile(frame);
  await writeFile(speech, voice, { mode: 0o600 });
  await ffmpeg(dir, signal, ...safe, '-f', 'mp3', '-i', speech, '-map', '0:a:0', '-t', '14', '-ar', String(rate),
    '-ac', '1', '-f', 's16le', pcm);
  const duration = (await stat(pcm)).size / (2 * rate);
  if (duration < 5 || duration > 11.9 || alignment.some((w, i) => w.endMs <= w.startMs
    || w.startMs < (alignment[i - 1]?.startMs ?? 0) || w.endMs > duration * 1000 + 100)) {
    throw new OrderSpendError('A narration line needs retiming for its ten-second scene.');
  }
  const tempo = Math.min(1.25, Math.max(0.84, duration / 9.25));
  if (duration / tempo > 9.55) throw new OrderSpendError('A narration line is too long.');
  const timings = alignment.map(w => ({
    word: w.word, startMs: Math.round(w.startMs / tempo) + 200, endMs: Math.round(w.endMs / tempo) + 200,
  }));
  // Each camera move is deterministic and the accent rail follows the full
  // 30-second timeline. All text stays out of the filter expressions.
  const progress = '(1-cos(PI*on/239))/2';
  const zoom = index === 1 ? '1.14-0.11*' + progress : '1.02+0.11*' + progress;
  const x = '(iw-iw/zoom)*' + (index === 2 ? '(0.75-0.5*' + progress + ')' : '(0.25+0.5*' + progress + ')');
  const filters = [
    `[0:v]scale=2560:1440,zoompan=z='${zoom}':x='${x}':y='(ih-ih/zoom)/2':d=240:fps=24:s=1280x720,setsar=1[art]`,
    `color=c=0x${color.slice(1)}:s=1280x6:r=24:d=10[rail]`,
    `[art][rail]overlay=x='-w+w*(${index * 10}+t)/30':y=714:shortest=1,format=yuv420p[v]`,
    `[1:a]atempo=${tempo},adelay=200:all=1,loudnorm=I=-17:TP=-2:LRA=8,aresample=${rate},`
      + `asetpts=N/SR/TB,apad=whole_len=${rate * 10},atrim=end_sample=${rate * 10}[a]`,
  ];
  // PCM survives concatenation without introducing AAC priming at each cut.
  await ffmpeg(dir, signal, ...safe, '-f', 'image2', '-i', frame,
    ...safe, '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', pcm,
    '-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-t', '10',
    '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '20', '-g', '48', '-bf', '0',
    '-c:a', 'pcm_s16le', '-ar', String(rate), '-ac', '1', '-fs', String(maxClip), clip);
  const bytes = await readFile(clip);
  if (bytes.length >= maxClip) throw new OrderSpendError('A sample segment exceeded its size limit.');
  return { bytes, words: timings };
}

/** All three clips must already be locally encoded or restored from a verified cache. */
export async function assembleScenes(dir: string, signal: AbortSignal) {
  await writeFile(join(dir, 'scenes.txt'), [0, 1, 2].map(i => `file scene-${i}.mov\nduration 10\n`).join(''));
  await ffmpeg(dir, signal, ...safe, '-f', 'concat', '-safe', '1', '-i', 'scenes.txt',
    '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
    '-ar', String(rate), '-threads', '1', '-movflags', '+faststart', '-t', '30', 'master.mp4');
  // Review frames decoded from the actual delivery bytes, at 2 and 7 seconds in each scene.
  await ffmpeg(dir, signal, ...safe, '-f', 'mov', '-enable_drefs', '0', '-i', 'master.mp4', '-an',
    '-vf', "select='eq(mod(n,120),48)',scale=640:360", '-fps_mode', 'vfr', '-frames:v', '6',
    '-q:v', '3', '-threads', '1', 'review-%d.jpg');
  const frames = await Promise.all(Array.from({ length: 6 }, async (_, i) => ({
    label: `Scene ${1 + Math.floor(i / 2)}, second ${i * 5 + 2}`,
    mimeType: 'image/jpeg' as const, data: await readFile(join(dir, `review-${i + 1}.jpg`)),
  })));
  return { bytes: await readFile(join(dir, 'master.mp4')), frames };
}
