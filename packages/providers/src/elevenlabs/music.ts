import type { Rate } from '@docengine/core';
import { audioMetadata } from '../audio.ts';
import { checkMusicRequest, type MusicCheck, type MusicProvider, type MusicRequest, type MusicResult } from '../music.ts';
import { guardGeneration, orderManaged, OrderSpendError } from '../order-guard.ts';
import { ProviderError, type CallMeta, type ProviderInfo } from '../types.ts';
import { saysOutOfCredits } from './credits.ts';
import { errorDetail } from './elevenlabs.ts';

/**
 * ElevenLabs Music (https://elevenlabs.io/docs/api-reference/music/compose),
 * checked 2026-11-30:
 *
 * - POST /v1/music?output_format=mp3_44100_128 with `xi-api-key`; body
 *   {prompt, music_length_ms (3,000–600,000; the engine asks ≤ 300,000),
 *   model_id, force_instrumental}. The answer is the audio file itself.
 * - `seed` cannot be combined with a prompt, so a requested seed is recorded
 *   in `notes`, never sent.
 * - Billed per minute of music and reported in no dollars: the cost is an
 *   ESTIMATE = the requested length × the list price ($0.15/min).
 * - A generation is billed, so a POST is never sent again here; failures say
 *   whether the job may retry.
 * - GET /v1/user costs nothing: `check()` uses it to confirm the key.
 *
 * Built by the registry only when MUSIC_PROVIDER=elevenlabs and
 * MUSIC_GENERATION_ENABLED=true; otherwise a disabled mock stands in.
 */

export interface ElevenLabsMusicOptions {
  apiKey?: string;
  model?: string;
  /** mp3 only (the mix measures and decodes it). */
  outputFormat?: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

export const ELEVENLABS_MUSIC_DEFAULT_MODEL = 'music_v2_5';
const PRICING_SOURCE = 'elevenlabs.io/pricing (checked 2026-11-30; list price $0.15 per minute of music)';
/** Documented list prices, USD per minute of generated music. */
export const ELEVENLABS_MUSIC_PRICES_PER_MINUTE: Record<string, number> = { [ELEVENLABS_MUSIC_DEFAULT_MODEL]: 0.15 };

const CHECK_TIMEOUT_MS = 10_000;

export class ElevenLabsMusicProvider implements MusicProvider {
  readonly info: ProviderInfo;
  readonly disabled = null;
  readonly model: string;
  private readonly outputFormat: string;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly opts: ElevenLabsMusicOptions) {
    if (!opts.apiKey) throw new ProviderError('elevenlabs', 'ELEVENLABS_API_KEY is not set', false);
    this.model = opts.model ?? ELEVENLABS_MUSIC_DEFAULT_MODEL;
    this.outputFormat = opts.outputFormat ?? 'mp3_44100_128';
    if (!/^mp3_\d+_\d+$/.test(this.outputFormat)) throw new ProviderError('elevenlabs', `Music output format "${this.outputFormat}" is not supported here (use mp3_*)`, false);
    const rates: Rate[] = Object.entries(ELEVENLABS_MUSIC_PRICES_PER_MINUTE).map(([model, usd]) => ({ provider: 'elevenlabs', model, unit: 'AUDIO_SECONDS', usdPerUnit: usd / 60, source: PRICING_SOURCE }));
    this.info = { kind: 'MUSIC', name: 'elevenlabs', mock: false, rates };
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.baseUrl = (opts.baseUrl ?? 'https://api.elevenlabs.io').replace(/\/$/, '');
    this.timeoutMs = opts.timeoutMs ?? 300_000;
  }

  estimateCostUsd(req: { lengthMs: number }): { usd: number | null; source: string } {
    const perMinute = ELEVENLABS_MUSIC_PRICES_PER_MINUTE[this.model];
    if (perMinute === undefined) return { usd: null, source: `no price known for ElevenLabs music model ${this.model}` };
    return { usd: Math.round((req.lengthMs / 60_000) * perMinute * 1e6) / 1e6, source: PRICING_SOURCE };
  }

  async compose(req: MusicRequest): Promise<MusicResult> {
    checkMusicRequest('elevenlabs', req);
    const request = { ...req };
    return guardGeneration(this, () => {
      const units = request.lengthMs;
      if (this.model !== ELEVENLABS_MUSIC_DEFAULT_MODEL) throw new OrderSpendError('No verified price for this music model.');
      return { service: 'elevenlabs', operation: 'music', model: this.model, units,
        maxCostMicros: Math.ceil(units * ELEVENLABS_MUSIC_PRICES_PER_MINUTE[this.model]! * 1e6 / 60_000) };
    }, () => this.generate(request));
  }

  private async generate(req: MusicRequest): Promise<MusicResult> {
    const notes: string[] = [];
    if (req.seed !== undefined) notes.push(`seed ${req.seed} not sent: ElevenLabs Music takes no seed with a prompt`);
    const body = { prompt: req.prompt, music_length_ms: req.lengthMs, model_id: this.model, force_instrumental: req.instrumental };
    const seconds = req.lengthMs / 1000;
    const metaFrom = (headers: Headers | null, unusable = false): CallMeta => {
      const requestId = headers?.get('request-id') ?? headers?.get('x-trace-id') ?? undefined;
      const songId = headers?.get('song-id') ?? undefined;
      return {
        provider: 'elevenlabs',
        model: this.model,
        mock: false,
        usage: [{ unit: 'AUDIO_SECONDS', quantity: seconds }],
        usageSource: 'COUNTED',
        attempts: 1,
        costNote: `${unusable ? 'Response unusable; the music may have been billed. ' : ''}${seconds} s of music requested (the estimate's basis); ElevenLabs reports no cost`,
        ...(requestId ? { providerRequestId: requestId } : {}),
        ...(songId ? { providerJobId: songId } : {}),
      };
    };

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/music?output_format=${encodeURIComponent(this.outputFormat)}`, {
        method: 'POST',
        ...(orderManaged(this) && { redirect: 'error' }),
        headers: { 'xi-api-key': this.opts.apiKey!, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify(body),
        signal: this.signal(this.timeoutMs, req.signal),
      });
    } catch (err) {
      if (req.signal?.aborted) throw new ProviderError('elevenlabs', '/v1/music: cancelled', false, { cause: err, attempts: 1 });
      throw new ProviderError('elevenlabs', `/v1/music: request ${describeFailure(err, this.timeoutMs)}`, true, { cause: err, attempts: 1 });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw this.redactError(musicError(res.status, errorDetail(text)));
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      throw new ProviderError('elevenlabs', `/v1/music: HTTP ${res.status}, then reading the audio ${describeFailure(err, this.timeoutMs)}`, true, { cause: err, status: res.status, attempts: 1, meta: metaFrom(res.headers, true) });
    }
    let durationMs: number;
    try {
      durationMs = audioMetadata(bytes, 'audio/mpeg').durationMs;
    } catch (err) {
      throw new ProviderError('elevenlabs', `/v1/music: the returned audio could not be read as ${this.outputFormat}: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err, status: res.status, attempts: 1, meta: metaFrom(res.headers, true) });
    }
    return { bytes, mimeType: 'audio/mpeg', durationMs, costUsd: null, notes, meta: metaFrom(res.headers) };
  }

  /** Confirms the key with a free lookup; generates nothing, never throws, never shows the key. */
  async check(): Promise<MusicCheck> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/v1/user`, { method: 'GET', headers: { 'xi-api-key': this.opts.apiKey!, accept: 'application/json' }, signal: this.signal(CHECK_TIMEOUT_MS) });
      if (!res.ok) return { ok: false, detail: this.redact(`key not confirmed: /v1/user: HTTP ${res.status}: ${errorDetail(await res.text().catch(() => ''))}`) };
      return { ok: true, detail: `key accepted; music generation on, model ${this.model} (not called)` };
    } catch (err) {
      return { ok: false, detail: this.redact(`key not confirmed: /v1/user: ${describeFailure(err, CHECK_TIMEOUT_MS)}`) };
    }
  }

  private signal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  private redact(text: string): string {
    return this.opts.apiKey ? text.split(this.opts.apiKey).join('[redacted]') : text;
  }

  private redactError(err: ProviderError): ProviderError {
    if (!this.opts.apiKey || !err.message.includes(this.opts.apiKey)) return err;
    return new ProviderError('elevenlabs', this.redact(err.message.replace(/^\[elevenlabs\] /, '')), err.retryable, { ...(err.status !== undefined ? { status: err.status } : {}), attempts: 1 });
  }
}

function describeFailure(err: unknown, timeoutMs: number): string {
  const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
  return timedOut ? `timed out after ${timeoutMs} ms` : `failed: ${err instanceof Error ? err.message : String(err)}`;
}

function musicError(status: number, detail: string): ProviderError {
  const details = { status, attempts: 1 };
  // Credits first: ElevenLabs answers "quota exceeded" with 401 too, and that is not a refused key (KI-913). It is
  // carried as status 402 whatever it came with, which is how every provider says "out of credit" (outOfCredit, KI-915).
  if (saysOutOfCredits(status, detail, /quota|credit|payment|insufficient/i)) return new ProviderError('elevenlabs', `/v1/music: not enough ElevenLabs credits for this music — add credits or upgrade the plan (${detail})`, false, { ...details, status: 402 });
  if (status === 401) return new ProviderError('elevenlabs', `/v1/music: ElevenLabs refused the API key (ELEVENLABS_API_KEY): ${detail}`, false, details);
  const retryable = status === 429 || status >= 500;
  return new ProviderError('elevenlabs', `/v1/music: HTTP ${status}: ${detail}`, retryable, details);
}
