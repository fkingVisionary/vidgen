import { spawn } from 'node:child_process';

/** The ffmpeg helpers the render's mix step and the Sample page's sound preview share (SOUND-3 moved them out of job.ts). */

const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';
export const AUDIO_EXT: Record<string, string> = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/ogg': 'ogg' };

export function runFfmpeg(args: readonly string[], signal?: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-4).join('\n')}`))));
  });
}

/** The narration placed on the output timeline: shifted by the title card (or cut at the front), padded or cut to the length, 48 kHz stereo WAV. */
export const narrationArgs = (src: string, out: string, offsetMs: number, durationMs: number) => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-i',
  src,
  '-af',
  `${offsetMs >= 0 ? `adelay=delays=${offsetMs}:all=1` : `atrim=start=${(-offsetMs / 1000).toFixed(3)},asetpts=N/SR/TB`},apad`,
  '-t',
  (durationMs / 1000).toFixed(3),
  '-ar',
  '48000',
  '-ac',
  '2',
  out,
];
