import { createHash } from 'node:crypto';
import { checkMusicRequest, type MusicCheck, type MusicProvider, type MusicRequest, type MusicResult } from '../music.ts';
import { ProviderError } from '../types.ts';
import { MOCK_FAIL_MARKER, MOCK_LABEL, mockId, mockInfo, mockMeta } from './common.ts';
import { encodeWav, parseWav } from './wav.ts';

const SAMPLE_RATE = 22_050;

/**
 * MOCK music: a quiet, steady chord (about −24 dBFS, faded in and out) as a
 * WAV of exactly the requested length; the chord's root follows the prompt
 * and seed. No music is composed and nothing is spent. Built `disabled`, it
 * refuses to compose, as the real provider does when generation is off.
 */
export class MockMusicProvider implements MusicProvider {
  readonly info = mockInfo('MUSIC');
  readonly disabled: string | null;

  constructor(opts: { disabled?: string | null } = {}) {
    this.disabled = opts.disabled ?? null;
  }

  estimateCostUsd(): { usd: number; source: string } {
    return { usd: 0, source: MOCK_LABEL };
  }

  async compose(req: MusicRequest): Promise<MusicResult> {
    if (this.disabled) throw new ProviderError('mock', `Music generation is off: ${this.disabled}`, false);
    if (req.prompt.includes(MOCK_FAIL_MARKER)) throw new ProviderError('mock', 'Simulated music failure', true);
    checkMusicRequest('mock', req);
    req.signal?.throwIfAborted();
    const bytes = mockTone(req.prompt, req.seed ?? 0, req.lengthMs);
    return {
      bytes,
      mimeType: 'audio/wav',
      durationMs: parseWav(bytes).durationMs,
      costUsd: 0,
      notes: [],
      meta: { ...mockMeta([{ unit: 'AUDIO_SECONDS', quantity: req.lengthMs / 1000 }], 'mock'), providerJobId: mockId('music') },
    };
  }

  async check(): Promise<MusicCheck> {
    return this.disabled ? { ok: true, detail: `${MOCK_LABEL}; music generation off: ${this.disabled}` } : { ok: true, detail: `${MOCK_LABEL}: no music provider to reach` };
  }
}

function mockTone(prompt: string, seed: number, lengthMs: number): Uint8Array {
  const total = Math.round((lengthMs / 1000) * SAMPLE_RATE);
  const h = createHash('sha256').update(`${prompt}\u0000${seed}`).digest();
  const root = 110 * 2 ** ((h[0]! % 12) / 12); // A2 … G#3
  const partials = [root, root * 1.25, root * 1.5]; // a major triad
  const amplitude = 32_767 * 0.063 / partials.length; // ≈ −24 dBFS together
  const fade = Math.min(Math.round(0.5 * SAMPLE_RATE), Math.floor(total / 2));
  const samples = new Int16Array(total);
  for (let i = 0; i < total; i++) {
    const env = Math.min(1, i / Math.max(1, fade), (total - 1 - i) / Math.max(1, fade));
    let v = 0;
    for (const f of partials) v += Math.sin((2 * Math.PI * f * i) / SAMPLE_RATE);
    samples[i] = Math.round(v * amplitude * env);
  }
  return encodeWav(samples, SAMPLE_RATE);
}
