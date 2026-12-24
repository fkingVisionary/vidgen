import { mixTimeoutMs, runWithDeadline } from '@docengine/render';

/** The ffmpeg helpers the render's mix step and the Sample page's sound preview share (SOUND-3 moved them out of job.ts). */

const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';
export const AUDIO_EXT: Record<string, string> = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/ogg': 'ogg' };

/** How long a run's output is, from its own arguments (`-t` and its seconds, as narrationArgs writes them); null when they do not say. */
export const outputMsOf = (args: readonly string[]): number | null => {
  const at = args.lastIndexOf('-t');
  const seconds = at >= 0 ? Number(args[at + 1]) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
};

/** What these runs do, as a run stopped at its deadline says it: each places a narration on a video's timeline. */
const PLACING = 'getting the narration ready';

/**
 * Runs ffmpeg under a deadline, killed outright when the deadline or the job's signal stops it (review). It was a bare
 * process with no deadline, only asked to end on an abort: one that hung held its render for ever, and one that did
 * not listen lived on after its job was told it was gone. The deadline is the render package's for sound of the
 * output's length (six times it, 30 minutes at least, where placing a narration takes seconds), read from the
 * arguments; its backstop when they give no length. One stopped there fails in plain words that name `step`.
 */
export async function runFfmpeg(args: readonly string[], signal?: AbortSignal, timeoutMs: number = mixTimeoutMs(outputMsOf(args)), step: string = PLACING): Promise<void> {
  await runWithDeadline(ffmpegBin(), args, signal, timeoutMs, step);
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
