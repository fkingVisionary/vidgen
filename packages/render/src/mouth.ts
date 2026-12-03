import { MOUTH_LEVEL, RENDER_LIMITS } from '@docengine/core';
import { SAMPLE_RATE } from './loudness.ts';

/**
 * The presenter's lip-sync as pure maths: the narration's loudness envelope
 * (BlockMeter energies, ideally one block per video frame) → one mouth level
 * per frame for `mouth.levels` (encode with encodeMouthLevels):
 *
 * - rest where there is no speech: before the first word, after the last and
 *   in pauses of restAfterFrames or longer (the face shows its approved
 *   mouth exactly as drawn);
 * - closed / half / open during speech, from the frame's amplitude relative
 *   to the speech's own reference level (so the narration's absolute level
 *   does not matter), with hysteresis and a minimum hold so the mouth does
 *   not chatter, and a one-frame lead (the mouth shapes before the syllable
 *   is heard).
 *
 * Thresholds follow mouths/README.md's mapping of normalised loudness:
 * closed below 0.20, half below 0.55, open from 0.55.
 */
export const MOUTH_RULE = {
  fps: RENDER_LIMITS.fps,
  /** BlockMeter blocks of one video frame at 48 kHz. */
  blockSamples: SAMPLE_RATE / RENDER_LIMITS.fps,
  /** The speech's reference amplitude: this quantile of the voiced frames' amplitudes. */
  referenceQuantile: 0.9,
  /** Frames quieter than this (fraction of the reference amplitude, about −26 dB) are silent. */
  silence: 0.05,
  /** Absolute floor (RMS, full scale 1): quieter frames never count as voiced. */
  floor: 1e-4,
  /** closed below `half`, half below `open`, open from `open` (fractions of the reference amplitude). */
  half: 0.2,
  open: 0.55,
  /** A level changes only once the amplitude clears the threshold by this much. */
  hysteresis: 0.05,
  /** A speech state holds at least this many frames. */
  minHoldFrames: 2,
  /** Silence this long (frames) or longer inside speech is rest; a shorter pause is a closed mouth. */
  restAfterFrames: 8,
  /** The mouth leads the sound by this many frames. */
  leadFrames: 1,
} as const;
export type MouthRule = typeof MOUTH_RULE;

export interface LoudnessEnvelope {
  /** Mean-square energies of consecutive blocks from the narration's start (BlockMeter.energies()). */
  energies: ArrayLike<number>;
  /** Each block's length, ms. */
  blockMs: number;
}

/** The envelope's mean energy over each video frame (blocks weighted by their overlap; past the end: silence). */
export const frameEnergies = (envelope: LoudnessEnvelope, frames: number, fps: number = MOUTH_RULE.fps): Float64Array => {
  const out = new Float64Array(frames);
  const { energies, blockMs } = envelope;
  if (!(blockMs > 0)) throw new Error(`A block lasts more than 0 ms (got ${blockMs})`);
  const frameMs = 1000 / fps;
  for (let f = 0; f < frames; f++) {
    const a = f * frameMs;
    const b = a + frameMs;
    let sum = 0;
    for (let k = Math.floor(a / blockMs); k * blockMs < b && k < energies.length; k++) {
      const overlap = Math.min(b, (k + 1) * blockMs) - Math.max(a, k * blockMs);
      if (overlap > 0) sum += energies[k]! * overlap;
    }
    out[f] = sum / frameMs;
  }
  return out;
};

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]!;
};

/** Merges each state shorter than `hold` frames in levels[from, to) into its neighbour (the previous, or for the first the next). */
const settle = (levels: Uint8Array, from: number, to: number, hold: number) => {
  for (let start = from; start < to; ) {
    let end = start;
    while (end < to && levels[end] === levels[start]) end++;
    if (end - start < hold) {
      if (start > from) levels.fill(levels[start - 1]!, start, end);
      else if (end < to) levels.fill(levels[end]!, start, end);
    }
    start = end;
  }
};

/** One mouth level (MOUTH_LEVEL) per frame of a scene `frames` long, from the narration's loudness envelope. */
export function mouthLevels(envelope: LoudnessEnvelope, frames: number, rule: MouthRule = MOUTH_RULE): Uint8Array {
  const energy = frameEnergies(envelope, frames, rule.fps);
  const amp = Array.from(energy, (e) => Math.sqrt(Math.max(0, e)));
  const out = new Uint8Array(frames).fill(MOUTH_LEVEL.rest);
  const audible = amp.filter((a) => a > rule.floor);
  if (!audible.length) return out;
  const ref = quantile(audible, rule.referenceQuantile);
  const x = amp.map((a) => (a > rule.floor ? a / ref : 0));

  // Voiced frames, without blips shorter than the minimum hold.
  const voiced = x.map((v) => v >= rule.silence);
  for (let f = 0; f < frames; ) {
    if (!voiced[f]) {
      f++;
      continue;
    }
    let e = f;
    while (e < frames && voiced[e]) e++;
    if (e - f < rule.minHoldFrames) for (let k = f; k < e; k++) voiced[k] = false;
    f = e;
  }

  // Speech: from the first voiced frame to the last, minus pauses of restAfterFrames or more.
  const speech = new Array<boolean>(frames).fill(false);
  const first = voiced.indexOf(true);
  const last = voiced.lastIndexOf(true);
  if (first < 0) return out;
  for (let f = first; f <= last; f++) speech[f] = true;
  for (let f = first; f <= last; ) {
    if (voiced[f]) {
      f++;
      continue;
    }
    let e = f;
    while (e <= last && !voiced[e]) e++;
    if (e - f >= rule.restAfterFrames) for (let k = f; k < e; k++) speech[k] = false;
    f = e;
  }

  // Quantise speech with hysteresis and a minimum hold; each speech run starts closed.
  const h = rule.hysteresis;
  const levels = new Uint8Array(frames).fill(MOUTH_LEVEL.rest);
  let cur: number = MOUTH_LEVEL.closed;
  let held = 0;
  for (let f = 0; f < frames; f++) {
    if (!speech[f]) {
      cur = MOUTH_LEVEL.closed;
      held = rule.minHoldFrames;
      continue;
    }
    const v = voiced[f] ? x[f]! : 0;
    const up = v >= rule.open + h ? MOUTH_LEVEL.open : v >= rule.half + h ? MOUTH_LEVEL.half : MOUTH_LEVEL.closed;
    const down = v < rule.half - h ? MOUTH_LEVEL.closed : v < rule.open - h ? MOUTH_LEVEL.half : MOUTH_LEVEL.open;
    const next = up > cur ? up : down < cur ? down : cur;
    if (next !== cur && held >= rule.minHoldFrames) {
      cur = next;
      held = 0;
    }
    levels[f] = cur;
    held++;
  }
  // The first and last states of a stretch of speech hold the minimum too.
  for (let f = 0; f < frames; ) {
    if (levels[f] === MOUTH_LEVEL.rest) {
      f++;
      continue;
    }
    let e = f;
    while (e < frames && levels[e] !== MOUTH_LEVEL.rest) e++;
    settle(levels, f, e, rule.minHoldFrames);
    f = e;
  }

  // The mouth leads the sound.
  for (let f = 0; f < frames; f++) out[f] = levels[Math.min(frames - 1, f + rule.leadFrames)]!;
  return out;
}
