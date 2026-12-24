import { BlockMeter, SAMPLE_RATE } from './loudness.ts';
import { ffmpegBin, RUN_BACKSTOP_MS, spawnWithin } from './mix.ts';
import { MOUTH_RULE, type LoudnessEnvelope } from './mouth.ts';

/**
 * A narration file metered into K-weighted block energies, one block per
 * video frame (MOUTH_RULE.blockSamples at 48 kHz): the envelope the
 * presenter's mouth reads, on the file's own clock. A connective segment's
 * presenter and a story's narrator (timedMouthLevels over the whole video)
 * are metered the same way.
 */
export const meterFrames = (file: string, signal?: AbortSignal): Promise<LoudnessEnvelope> =>
  new Promise((res, rej) => {
    const args = ['-hide_banner', '-nostats', '-v', 'error', '-i', file, '-f', 'f32le', '-acodec', 'pcm_f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-'];
    // KI-933: under the package's deadline, and killed outright when stopped (spawnWithin).
    const { child, ended, done } = spawnWithin(ffmpegBin(), args, signal, RUN_BACKSTOP_MS, 'measuring the narration');
    const meter = new BlockMeter(MOUTH_RULE.blockSamples);
    let rest = Buffer.alloc(0);
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      const buf = rest.length ? Buffer.concat([rest, d]) : d;
      const whole = buf.length - (buf.length % 8);
      const aligned = Buffer.from(buf.subarray(0, whole));
      meter.push(new Float32Array(aligned.buffer, aligned.byteOffset, whole / 4));
      rest = Buffer.from(buf.subarray(whole));
    });
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => rej(ended(err)));
    child.on('close', (code) => {
      if (code !== 0) return rej(ended(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-6).join('\n')}`)));
      done();
      res({ energies: meter.energies(), blockMs: 1000 / MOUTH_RULE.fps });
    });
  });
