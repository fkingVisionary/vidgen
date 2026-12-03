import { decodeMouthLevels, encodeMouthLevels, MOUTH_LEVEL, RenderPresenterParams, presenterMascotFilesIn } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BlockMeter, SAMPLE_RATE } from './loudness.ts';
import { frameEnergies, MOUTH_RULE, mouthLevels } from './mouth.ts';

/** The presenter's lip-sync: a narration loudness envelope → closed / half / open per frame, rest without speech. */

const R = MOUTH_LEVEL.rest;
const FRAME_MS = 1000 / 30;

/** An envelope of one block per frame from per-frame amplitudes (RMS, full scale 1). */
const envelope = (amps: number[]) => ({ energies: amps.map((a) => a * a), blockMs: FRAME_MS });

/** Runs of equal levels: [level, length][]. */
const runs = (levels: Uint8Array) => {
  const out: [number, number][] = [];
  for (const l of levels) {
    const last = out[out.length - 1];
    if (last && last[0] === l) last[1]++;
    else out.push([l, 1]);
  }
  return out;
};

/** Syllables at 4.5 Hz between pauses: speech-like amplitudes per frame, peak `peak`. */
const speechLike = (frames: number, peak: number, pauses: [number, number][] = []) =>
  Array.from({ length: frames }, (_, f) => {
    if (pauses.some(([a, b]) => f >= a && f < b)) return 0;
    const syllable = Math.max(0, Math.sin((2 * Math.PI * 4.5 * f) / 30));
    const stress = 0.6 + 0.4 * Math.abs(Math.sin((2 * Math.PI * 0.7 * f) / 30));
    return peak * (0.1 + syllable * stress);
  });

describe('mouthLevels', () => {
  it('is rest throughout silence', () => {
    expect([...mouthLevels(envelope(new Array(30).fill(0)), 30)]).toEqual(new Array(30).fill(R));
    expect([...mouthLevels(envelope(new Array(30).fill(1e-5)), 30)]).toEqual(new Array(30).fill(R));
    expect([...mouthLevels({ energies: [], blockMs: 100 }, 12)]).toEqual(new Array(12).fill(R));
  });

  it('opens, half-opens and closes through speech, and rests before, after and in long pauses', () => {
    const amps = [...new Array(15).fill(0), ...speechLike(120, 0.3, [[50, 54], [80, 95]]), ...new Array(15).fill(0)];
    const levels = mouthLevels(envelope(amps), amps.length);
    const counts = [0, 0, 0, 0];
    for (const l of levels) counts[l]!++;
    expect(counts[MOUTH_LEVEL.closed]).toBeGreaterThan(5);
    expect(counts[MOUTH_LEVEL.half]).toBeGreaterThan(5);
    expect(counts[MOUTH_LEVEL.open]).toBeGreaterThan(5);
    // Rest before the first word and after the last (the mouth leads the sound by one frame).
    expect([...levels.slice(0, 14)].every((l) => l === R)).toBe(true);
    expect(levels[14]).not.toBe(R);
    expect([...levels.slice(-14)].every((l) => l === R)).toBe(true);
    // A 4-frame pause is a closed mouth; a 15-frame pause is rest.
    expect([...levels.slice(15 + 50, 15 + 53)].every((l) => l === MOUTH_LEVEL.closed)).toBe(true);
    expect([...levels.slice(15 + 81, 15 + 93)].every((l) => l === R)).toBe(true);
    // No chatter: every speech state holds at least two frames.
    const speechRuns = runs(levels).slice(1, -1).filter(([l]) => l !== R);
    expect(speechRuns.every(([, n]) => n >= MOUTH_RULE.minHoldFrames)).toBe(true);
  });

  it('does not chatter on an amplitude that hovers at a threshold', () => {
    const ref = 0.5;
    // Mostly at the reference, then a stretch hovering at the open threshold ± 0.03.
    const amps = [...new Array(40).fill(ref), ...Array.from({ length: 40 }, (_, f) => ref * (MOUTH_RULE.open + (f % 2 ? 0.03 : -0.03)))];
    const levels = mouthLevels(envelope(amps), amps.length);
    const hovering = levels.slice(42, 79);
    expect(new Set(hovering).size).toBe(1);
  });

  it('reads the speech relative to its own level: a louder narration gives the same mouth', () => {
    const amps = speechLike(150, 0.05, [[60, 75]]);
    const quiet = mouthLevels(envelope(amps), 150);
    const loud = mouthLevels(envelope(amps.map((a) => a * 10)), 150);
    expect([...loud]).toEqual([...quiet]);
  });

  it('leads the sound by one frame', () => {
    const amps = [...new Array(10).fill(0), ...new Array(10).fill(0.5), ...new Array(20).fill(0)];
    const levels = mouthLevels(envelope(amps), 40);
    expect(levels[8]).toBe(R);
    expect(levels[9]).toBe(MOUTH_LEVEL.open);
    expect(levels[18]).toBe(MOUTH_LEVEL.open);
    expect(levels[19]).toBe(R);
  });

  it('ignores a blip shorter than the minimum hold', () => {
    const amps = new Array(30).fill(0);
    amps[12] = 0.5;
    expect([...mouthLevels(envelope(amps), 30)]).toEqual(new Array(30).fill(R));
  });

  it('resamples coarser blocks onto the frame clock', () => {
    // 100 ms blocks (BlockMeter's default): 0.3 s silence, 0.6 s loud, silence.
    const energies = [0, 0, 0, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0, 0, 0];
    expect([...frameEnergies({ energies, blockMs: 100 }, 6, 30)]).toEqual([0, 0, 0, 0, 0, 0]);
    const per = frameEnergies({ energies, blockMs: 100 }, 36, 30);
    expect(per[9]).toBeCloseTo(0.25, 9);
    expect(per[26]).toBeCloseTo(0.25, 9);
    expect(per[27]).toBe(0);
    const levels = mouthLevels({ energies, blockMs: 100 }, 36);
    expect(levels[8]).toBe(MOUTH_LEVEL.open);
    expect(levels[30]).toBe(R);
  });

  it('meters a PCM narration one block per frame and fits a presenter spec', () => {
    // 2 s of 48 kHz stereo: a 220 Hz tone in syllable bursts after 0.5 s of silence.
    const seconds = 2;
    const samples = new Float32Array(SAMPLE_RATE * seconds * 2);
    for (let i = 0; i < SAMPLE_RATE * seconds; i++) {
      const t = i / SAMPLE_RATE;
      const gate = t < 0.5 ? 0 : Math.max(0, Math.sin(2 * Math.PI * 4 * t));
      const v = 0.3 * gate * Math.sin(2 * Math.PI * 220 * t);
      samples[2 * i] = v;
      samples[2 * i + 1] = v;
    }
    const meter = new BlockMeter(MOUTH_RULE.blockSamples);
    meter.push(samples);
    const energies = meter.energies();
    expect(energies.length).toBe(60);
    const levels = mouthLevels({ energies, blockMs: FRAME_MS }, 60);
    expect([...levels.slice(0, 13)].every((l) => l === R)).toBe(true);
    expect(levels.slice(15).some((l) => l === MOUTH_LEVEL.open)).toBe(true);
    expect(levels.slice(15).some((l) => l === MOUTH_LEVEL.closed)).toBe(true);
    const encoded = encodeMouthLevels(levels);
    expect([...decodeMouthLevels(encoded)]).toEqual([...levels]);
    const params = RenderPresenterParams.safeParse({
      backdrop: { image: 'studio.png', darken: 0, blurPx: 0 },
      placement: 'left',
      scale: 1,
      mascot: presenterMascotFilesIn('mascot'),
      track: [{ fromMs: 0, expression: 'default', pose: 'presenting' }],
      mouth: { fps: 30, levels: encoded },
    });
    expect(params.success).toBe(true);
  });
});
