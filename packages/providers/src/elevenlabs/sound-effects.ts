import type { Rate } from '@docengine/core';
import { audioMetadata } from '../audio.ts';
import { orderManaged } from '../order-guard.ts';
import { ProviderError, type CallMeta } from '../types.ts';
import { saysOutOfCredits } from './credits.ts';
import { soundEffectProblem, type SoundEffectRequest, type SoundEffectResult } from '../voice.ts';

/**
 * The voice provider's sound effects, with the narration's own account and
 * key. Checked against the provider's documentation on 2026-12-05:
 *
 * - The endpoint (https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert):
 *   POST /v1/sound-generation?output_format=mp3_44100_128 with `xi-api-key`;
 *   body {text, duration_seconds (0.5-30), loop}. No model is sent: the
 *   provider's default makes it. The answer is the audio file itself.
 * - The price (https://elevenlabs.io/pricing/api): $0.12 per minute generated,
 *   reported in no dollars, so the cost is an ESTIMATE = the requested length
 *   × that list price. A credit plan bills 40 credits a second instead
 *   (https://elevenlabs.io/docs/overview/capabilities/sound-effects).
 * - The licence: every paid plan includes commercial use
 *   (https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform);
 *   the sound-effects terms (https://elevenlabs.io/sound-effects-terms) allow
 *   a sound in a video, combined with other material, and forbid offering it
 *   on its own (as a file, a sample or part of a sound library).
 * - A generation is billed, so a POST is never sent again here.
 */

/** List price, USD per minute of sound generated. */
export const SOUND_EFFECTS_USD_PER_MINUTE = 0.12;
/** The rate card's label for a sound effect (a price key, never sent). */
export const SOUND_EFFECTS_RATE_MODEL = 'sound-effects';
const PRICING_SOURCE = 'elevenlabs.io/pricing/api (checked 2026-12-05; list price $0.12 per minute of sound effects)';
const OUTPUT_FORMAT = 'mp3_44100_128';

/** The licence every generated sound is kept with. */
export const SOUND_EFFECTS_LICENCE = {
  text: "Generated with the narration's voice provider on a paid plan (commercial use included). Used only inside our own videos, combined with the narration, picture and music; never offered, shared or sold as a sound on its own (the provider's sound-effects terms).",
  url: 'https://elevenlabs.io/sound-effects-terms',
} as const;

/** The sound effects' rate (USD per second generated). */
export const soundEffectsRate = (provider: string): Rate => ({ provider, model: SOUND_EFFECTS_RATE_MODEL, unit: 'AUDIO_SECONDS', usdPerUnit: SOUND_EFFECTS_USD_PER_MINUTE / 60, source: PRICING_SOURCE });

/** A sound effect's estimated cost at the list price (USD, micro-dollar precision). */
export const soundEffectUsd = (seconds: number): number => Math.round(seconds * (SOUND_EFFECTS_USD_PER_MINUTE / 60) * 1e6) / 1e6;

export interface SoundEffectCall {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  fetch: typeof fetch;
  /** The provider's error body as one readable line. */
  detail: (text: string) => string;
}

/** Generates one sound effect. Throws a ProviderError (the key never in it): retryable for a timeout, a rate limit or a server error. */
export async function generateSoundEffect(call: SoundEffectCall, req: SoundEffectRequest): Promise<SoundEffectResult> {
  const problem = soundEffectProblem(req);
  if (problem) throw new ProviderError('elevenlabs', `/v1/sound-generation: ${problem}`, false);
  const seconds = +req.seconds.toFixed(2);
  const body = { text: req.description.trim(), duration_seconds: seconds, ...(req.loop ? { loop: true } : {}) };
  const redact = (text: string) => text.split(call.apiKey).join('[redacted]');
  const metaFrom = (headers: Headers | null, unusable = false): CallMeta => {
    const requestId = headers?.get('request-id') ?? headers?.get('x-trace-id') ?? undefined;
    return {
      provider: 'elevenlabs',
      model: SOUND_EFFECTS_RATE_MODEL,
      mock: false,
      usage: [{ unit: 'AUDIO_SECONDS', quantity: seconds }],
      usageSource: 'COUNTED',
      attempts: 1,
      costNote: `${unusable ? 'Response unusable; the sound may have been billed. ' : ''}${seconds} s of sound requested (the estimate's basis); the provider reports no cost`,
      ...(requestId ? { providerRequestId: requestId } : {}),
    };
  };
  const timeout = AbortSignal.timeout(call.timeoutMs);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  const failure = (err: unknown) => {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return redact(timedOut ? `timed out after ${call.timeoutMs} ms` : `failed: ${err instanceof Error ? err.message : String(err)}`);
  };

  let res: Response;
  try {
    res = await call.fetch(`${call.baseUrl}/v1/sound-generation?output_format=${OUTPUT_FORMAT}`, {
      method: 'POST',
      ...(orderManaged(call) && { redirect: 'error' }),
      headers: { 'xi-api-key': call.apiKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (req.signal?.aborted) throw new ProviderError('elevenlabs', '/v1/sound-generation: cancelled', false, { cause: err, attempts: 1 });
    throw new ProviderError('elevenlabs', `/v1/sound-generation: request ${failure(err)}`, true, { cause: err, attempts: 1 });
  }
  if (!res.ok) {
    const detail = redact(call.detail(await res.text().catch(() => '')));
    const details = { status: res.status, attempts: 1 };
    // Credits first: ElevenLabs answers "quota exceeded" with 401 too, and that is not a refused key (KI-913). It is
    // carried as status 402 whatever it came with, which is how every provider says "out of credit" (outOfCredit, KI-915).
    if (saysOutOfCredits(res.status, detail, /quota|credit|payment|insufficient/i)) throw new ProviderError('elevenlabs', `/v1/sound-generation: not enough credits for this sound (add credits or upgrade the plan): ${detail}`, false, { ...details, status: 402 });
    if (res.status === 401) throw new ProviderError('elevenlabs', `/v1/sound-generation: the provider refused the API key: ${detail}`, false, details);
    throw new ProviderError('elevenlabs', `/v1/sound-generation: HTTP ${res.status}: ${detail}`, res.status === 429 || res.status >= 500, details);
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    throw new ProviderError('elevenlabs', `/v1/sound-generation: HTTP ${res.status}, then reading the audio ${failure(err)}`, true, { cause: err, status: res.status, attempts: 1, meta: metaFrom(res.headers, true) });
  }
  let durationMs: number;
  try {
    durationMs = audioMetadata(bytes, 'audio/mpeg').durationMs;
  } catch (err) {
    throw new ProviderError('elevenlabs', `/v1/sound-generation: the returned audio could not be read as ${OUTPUT_FORMAT}: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err, status: res.status, attempts: 1, meta: metaFrom(res.headers, true) });
  }
  return { bytes, mimeType: 'audio/mpeg', durationMs, licence: { ...SOUND_EFFECTS_LICENCE }, meta: metaFrom(res.headers) };
}
