import { encodeWav } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { AudioMeasureError, measureAudio, parseLoudnorm } from './measure.ts';

/** A sine tone WAV generated here (no download): 3 s at 22.05 kHz, peak ≈ −12 dBFS. */
function tone(seconds: number, amplitude = 0.25): Uint8Array {
  const rate = 22_050;
  const samples = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 32_767 * amplitude);
  return encodeWav(samples, rate);
}

describe('measureAudio (local ffmpeg)', () => {
  it('measures duration and integrated loudness of a generated WAV', async () => {
    const m = await measureAudio(tone(3));
    expect(m.format).toBe('wav');
    expect(m.durationMs).toBeGreaterThanOrEqual(2990);
    expect(m.durationMs).toBeLessThanOrEqual(3010);
    expect(m.sampleRate).toBe(22_050);
    // A −12 dBFS-peak sine is about −15 LUFS.
    expect(m.loudnessLufs).not.toBeNull();
    expect(m.loudnessLufs!).toBeGreaterThan(-20);
    expect(m.loudnessLufs!).toBeLessThan(-10);
    const quieter = await measureAudio(tone(3, 0.025));
    expect(quieter.loudnessLufs!).toBeLessThan(m.loudnessLufs! - 15);
  });

  it('refuses what is not audio', async () => {
    await expect(measureAudio(new TextEncoder().encode('not audio at all'))).rejects.toBeInstanceOf(AudioMeasureError);
  });

  it('reads the loudnorm block, and silence as unmeasurable', () => {
    expect(parseLoudnorm('[Parsed_loudnorm_0] \n{\n "input_i" : "-23.45",\n "input_tp" : "-1.00"\n}\n')).toBe(-23.45);
    expect(parseLoudnorm('{ "input_i" : "-inf" }')).toBeNull();
    expect(parseLoudnorm('nothing')).toBeNull();
  });
});
