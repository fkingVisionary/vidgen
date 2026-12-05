import { encodeWav } from './wav.ts';

/** What a MOCK sound is kept with: no rights are involved in test noise. */
export const MOCK_SOUND_LICENCE = { text: 'MOCK: synthetic test noise made by the mock voice provider; no rights involved', url: null } as const;

const RATE = 22_050;

/** A small seeded generator, so the same description always gives the same sound. */
function seeded(text: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A MOCK sound effect as a real WAV (22.05 kHz mono) of the asked length: a
 * loop is a steady soft rumble of filtered noise (an ambience bed); a spot
 * effect is three short decaying knocks. Deterministic per description.
 */
export function synthesizeMockSoundEffect(description: string, seconds: number, loop: boolean): Uint8Array {
  const random = seeded(description);
  const total = Math.max(1, Math.round(seconds * RATE));
  const out = new Int16Array(total);
  if (loop) {
    let low = 0;
    for (let i = 0; i < total; i++) {
      low += 0.08 * (random() * 2 - 1 - low);
      out[i] = Math.round(Math.max(-1, Math.min(1, low * 2.5)) * 6_000);
    }
  } else {
    const knocks = [0, total / 3, (2 * total) / 3].map(Math.round);
    const decay = 0.04 * RATE;
    for (let i = 0; i < total; i++) {
      let x = 0;
      for (const k of knocks) if (i >= k) x += Math.exp(-(i - k) / decay) * (random() * 2 - 1);
      out[i] = Math.round(Math.max(-1, Math.min(1, x * 0.6)) * 32_767);
    }
  }
  return encodeWav(out, RATE);
}
