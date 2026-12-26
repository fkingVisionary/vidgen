import { USAGE_UNITS } from '../../packages/core/src/index.ts';
import {
  MockVoiceProvider,
  ProviderError,
  encodeWav,
  type CallMeta,
  type NarrationRequest,
  type NarrationResult,
  type ProviderInfo,
  type SoundEffectRequest,
  type SoundEffectResult,
  type WordTiming,
} from '../../packages/providers/src/index.ts';
import { pace, RehearsalMemory } from './faults.ts';

/**
 * The rehearsal's scripted voice (PILOT-DRY): the app's MOCK voice in every respect (its timings at 150 words a minute,
 * its settings, its sound effects), except that it reports itself as a voice that is not MOCK and its takes carry a
 * speech-like signal on the words' timings instead of a beep and silence.
 *
 * Why: a storyboard timed against MOCK narration can never pass its gate (MOCK_NARRATION: "never acceptable for
 * approval"), so with the MOCK voice every story of the episode stops at its storyboard, and nothing after it (the
 * renders, the frame, the cut, QA, Gate 2) can be rehearsed. The signal (a voiced tone with harmonics on each word, silence
 * between) lets the render's own audio reports measure a narration: its presence, its loudness, the effects under it.
 * Nothing is synthesised from the text and nothing leaves the machine. It is priced as a voice service would be
 * (KI-985): the price shown before a recording and what the ledger holds after it can only be compared when neither is
 * zero. Nobody is paid. A rehearsal device, never wired into the app.
 */
export const SCRIPTED_VOICE = 'scripted-voice';

/** US$0.10 for 1,000 characters, and US$0.002 for a second of a sound effect. */
const USD_PER_CHARACTER = 0.0001;
const USD_PER_SOUND_SECOND = 0.002;
/** Per unit; a unit the voice never reports is priced at nothing. */
const PRICES: Partial<Record<(typeof USAGE_UNITS)[number], number>> = {
  CHARACTERS: USD_PER_CHARACTER,
  AUDIO_SECONDS: USD_PER_SOUND_SECOND,
};

/** The MOCK voice reports that a call cost nothing, which the ledger would believe before any price of ours. */
function priced({ actualCostUsd: _free, ...meta }: CallMeta): CallMeta {
  return { ...meta, provider: SCRIPTED_VOICE, mock: false };
}

export class ScriptedVoice extends MockVoiceProvider {
  override readonly info: ProviderInfo = {
    kind: 'VOICE',
    name: SCRIPTED_VOICE,
    mock: false,
    rates: USAGE_UNITS.map((unit) => ({ provider: SCRIPTED_VOICE, unit, usdPerUnit: PRICES[unit] ?? 0 })),
  };

  constructor(private readonly memory = new RehearsalMemory()) {
    super();
  }

  override async generateNarration(req: NarrationRequest): Promise<NarrationResult> {
    if (this.memory.faultStands('voice-down')) {
      throw new ProviderError(SCRIPTED_VOICE, 'the service does not answer (rehearsal)', true, { status: 503 });
    }
    // One of about thirty parts.
    await pace(0.1);
    const r = await super.generateNarration({ ...req, withTimestamps: true });
    const audio = speechLike(r.alignment ?? [], r.durationMs);
    return {
      ...r,
      audio,
      alignment: req.withTimestamps ? r.alignment : null,
      characters: req.withTimestamps ? r.characters : null,
      requestId: r.requestId?.replace(/^mock-/, 'scripted-'),
      meta: { ...priced(r.meta), costNote: 'rehearsal: scripted voice, nobody is paid' },
    };
  }

  override async soundEffect(req: SoundEffectRequest): Promise<SoundEffectResult> {
    const r = await super.soundEffect(req);
    return { ...r, meta: priced(r.meta) };
  }

  override soundEffectUsd(seconds: number): number {
    return seconds * USD_PER_SOUND_SECOND;
  }
}

/** A voiced tone (about 110 Hz, ten harmonics, a slow vibrato) on each word's span, with soft edges; silence between words. */
export function speechLike(words: readonly WordTiming[], durationMs: number, sampleRate = 22_050): Uint8Array {
  const total = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const out = new Int16Array(total);
  let seed = 7;
  const noise = () => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
    return seed / 0x7fffffff - 0.5;
  };
  words.forEach((w, wi) => {
    const a = Math.max(0, Math.round((w.startMs / 1000) * sampleRate));
    const b = Math.min(total, Math.round((w.endMs / 1000) * sampleRate));
    const n = b - a;
    if (n <= 0) return;
    const f0 = 110 + 18 * Math.sin(wi * 0.7);
    const edge = Math.max(1, Math.min(Math.floor(n / 2), Math.round(0.02 * sampleRate)));
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / edge, (n - i) / edge);
      phase += (2 * Math.PI * f0 * (1 + 0.04 * Math.sin((2 * Math.PI * 5 * i) / sampleRate))) / sampleRate;
      let v = 0;
      for (let k = 1; k <= 10; k++) v += Math.sin(k * phase) / k;
      v = v * 0.45 + noise() * 0.12;
      out[a + i] = Math.max(-32_767, Math.min(32_767, Math.round(v * env * 9_000)));
    }
  });
  return encodeWav(out, sampleRate);
}
