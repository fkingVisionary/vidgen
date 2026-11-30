import { ProviderError, type CallMeta, type ProviderInfo } from './types.ts';

/** The lengths a music request may ask for (ElevenLabs Music takes 3 s – 10 min; the engine asks for ≤ 5 min per cue). */
export const MUSIC_MIN_LENGTH_MS = 3_000;
export const MUSIC_MAX_LENGTH_MS = 300_000;

export interface MusicRequest {
  /** The cue's mood and style in words (no lyrics: beds are instrumental). */
  prompt: string;
  lengthMs: number;
  instrumental: boolean;
  /** Recorded; sent only where the vendor takes a seed with a prompt. */
  seed?: number;
  signal?: AbortSignal;
}

export interface MusicResult {
  bytes: Uint8Array;
  mimeType: string;
  /** Measured from the returned audio. */
  durationMs: number;
  /** The vendor-reported cost in USD; null when the vendor reported none (the ledger then estimates it from `info.rates`). */
  costUsd: number | null;
  /** What the request asked for that was not sent (e.g. a seed). */
  notes: string[];
  meta: CallMeta;
}

export interface MusicCheck {
  ok: boolean;
  detail: string;
}

/**
 * Generated music beds. Off unless explicitly enabled (A6): the library is
 * the first source; generation only fills a mood the library lacks.
 */
export interface MusicProvider {
  readonly info: ProviderInfo;
  /** Why music generation is off (null: on). `compose` refuses while it is off: never call it then. */
  readonly disabled: string | null;
  /** The price of a cue of this length before it is bought. Pure. */
  estimateCostUsd(req: { lengthMs: number }): { usd: number | null; source: string };
  compose(req: MusicRequest): Promise<MusicResult>;
  /** Free: never generates, never throws. */
  check(): Promise<MusicCheck>;
}

/** The request checks every music provider applies before anything is sent. */
export function checkMusicRequest(provider: string, req: MusicRequest): void {
  if (!req.prompt.trim()) throw new ProviderError(provider, 'Music prompt is empty', false);
  if (!Number.isInteger(req.lengthMs) || req.lengthMs < MUSIC_MIN_LENGTH_MS || req.lengthMs > MUSIC_MAX_LENGTH_MS) {
    throw new ProviderError(provider, `Music length must be a whole number of ms from ${MUSIC_MIN_LENGTH_MS} to ${MUSIC_MAX_LENGTH_MS} (got ${req.lengthMs})`, false);
  }
}
