import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BlockMeter, SAMPLE_RATE } from './loudness.ts';
import { meterFrames } from './meter.ts';
import { MOUTH_RULE } from './mouth.ts';

/**
 * meterFrames on real ffmpeg: a narration file metered one K-weighted block
 * per video frame (the presenter's and the narrator's mouth read it). A float
 * WAV made from known samples meters to exactly the BlockMeter's energies of
 * those samples; a file ffmpeg cannot read, or a cancelled meter, rejects.
 */

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
let dir = '';

/** 2 s of stereo float samples: a 440 Hz "syllable" burst every quarter second over the first second, then silence. */
const samples = (() => {
  const n = 2 * SAMPLE_RATE;
  const out = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const v = t < 1 && t % 0.25 < 0.15 ? 0.2 * Math.sin(2 * Math.PI * 440 * t) : 0;
    out[2 * i] = v;
    out[2 * i + 1] = 0.5 * v;
  }
  return out;
})();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-meter-int-'));
  await writeFile(join(dir, 'speech.f32'), Buffer.from(samples.buffer));
  // The same samples as a float WAV: the meter's ffmpeg decode returns them bit for bit.
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-i', join(dir, 'speech.f32'), '-c:a', 'pcm_f32le', join(dir, 'speech.wav')]);
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('meterFrames', () => {
  it('meters a file one block per video frame, exactly as the BlockMeter meters its samples', async () => {
    const envelope = await meterFrames(join(dir, 'speech.wav'));
    expect(envelope.blockMs).toBe(1000 / MOUTH_RULE.fps);
    expect(envelope.energies).toHaveLength(2 * MOUTH_RULE.fps);
    const meter = new BlockMeter(MOUTH_RULE.blockSamples);
    meter.push(samples);
    expect(Array.from(envelope.energies)).toEqual(Array.from(meter.energies()));
    // Loud while the bursts play, silent after (the K-weighting filters' ringing aside).
    const mean = (from: number, to: number) => Array.from(envelope.energies).slice(from, to).reduce((a, b) => a + b, 0) / (to - from);
    expect(mean(0, 30)).toBeGreaterThan(1e-3);
    expect(mean(32, 60)).toBeLessThan(1e-12);
  });

  it('rejects a file ffmpeg cannot read, and a cancelled meter', async () => {
    await expect(meterFrames(join(dir, 'missing.wav'))).rejects.toThrow(/ffmpeg exited with \d+: .*No such file/s);
    const controller = new AbortController();
    controller.abort();
    await expect(meterFrames(join(dir, 'speech.wav'), controller.signal)).rejects.toThrow();
  });
});
