import type { ProviderKind, Rate, UsageItem } from '@docengine/core';

/** Static description of a provider implementation. */
export interface ProviderInfo {
  kind: ProviderKind;
  /** Implementation name, e.g. "mock", "elevenlabs", "higgsfield". */
  name: string;
  /** True for MOCK implementations. Everything they return is labelled MOCK. */
  mock: boolean;
  /** Price list used to estimate the cost of reported usage. */
  rates: readonly Rate[];
}

/**
 * Metadata returned with every billable provider call. The pipeline records it
 * in the provider_calls ledger (duration, usage, cost, mock flag).
 */
export interface CallMeta {
  provider: string;
  model?: string;
  mock: boolean;
  usage: UsageItem[];
  /** Cost reported by the vendor itself, when it reports one. */
  actualCostUsd?: number;
  /** Vendor request id, for support tickets and debugging. */
  providerRequestId?: string;
  /** Vendor-side id of what the call produced (e.g. a history item), when the vendor returns one. */
  providerJobId?: string;
  /** How usage/cost was determined when it was not reported directly (recorded in the ledger). */
  costNote?: string;
  /** Whether `usage` is the vendor's own figure or what was counted as sent. */
  usageSource?: 'REPORTED' | 'COUNTED';
  /** Figures the vendor reported about the call (e.g. ElevenLabs' character-cost header), raw, under their own name: their unit is the vendor's, so they are recorded and never priced. */
  reportedUsage?: { name: string; quantity: number }[];
  /** HTTP attempts the call took, retries included. */
  attempts?: number;
  /** The share of the list price the call is billed at, when it is not the whole (0.5: an answer from the AI's batch service). */
  priceFactor?: number;
}

/**
 * Typed, validated provider configuration (built from environment variables
 * by the app). Credentials live here and never leave the server.
 */
export interface ProviderSettings {
  anthropic?: {
    apiKey?: string;
    /** Default model for every task unless a request overrides it. */
    model: string;
    maxRetries?: number;
    /** The batch service at half price (AI_BATCH, on unless `off`); false asks everything call by call. */
    batch?: boolean;
  };
  tavily?: {
    apiKey?: string;
    /** Free, rate-limited access without a key (development/evaluation). */
    keyless: boolean;
    /** Price used to estimate cost from reported credits. */
    usdPerCredit: number;
  };
  elevenlabs?: {
    apiKey?: string;
    /** Default model for new voice profiles (eleven_v4). */
    model: string;
    /** Default voice for new voice profiles; voices are chosen per profile, never hard-coded. */
    voiceId?: string;
    outputFormat: string;
    /** Overrides the documented list price (USD per 1,000 characters). */
    usdPer1kChars?: number;
  };
  runware?: {
    apiKey?: string;
    /** Default image model (FLUX.2 [klein] 4B, runware:400@4). */
    model: string;
  };
  /** Music generation (ElevenLabs Music uses the elevenlabs API key). Off unless `enabled`. */
  music?: {
    enabled: boolean;
  };
  s3?: {
    endpoint?: string;
    region: string;
    bucket?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    forcePathStyle: boolean;
    signedUrlTtlSec: number;
  };
}

export class ProviderError extends Error {
  /** Usage already billed before the failure (e.g. a truncated or invalid LLM response), so it is still costed. */
  readonly meta?: CallMeta;
  /** The vendor's HTTP status, when a response arrived (401 rejected key, 402 no credits, 404 unknown voice…). */
  readonly status?: number;
  /** HTTP attempts made before giving up, retries included. */
  readonly attempts?: number;

  constructor(
    readonly provider: string,
    message: string,
    /** Whether retrying the same request may succeed (rate limit, timeout, 5xx). */
    readonly retryable: boolean,
    options?: { cause?: unknown; meta?: CallMeta; status?: number; attempts?: number },
  ) {
    super(`[${provider}] ${message}`, options);
    this.name = 'ProviderError';
    if (options?.meta) this.meta = options.meta;
    if (options?.status !== undefined) this.status = options.status;
    if (options?.attempts !== undefined) this.attempts = options.attempts;
  }
}

/**
 * Whether a call failed because its answer ran into the output limit. An AI provider says so in words only (an error
 * that is not retried and carries the billed usage), so the words are what is read; cut-off.test.ts keeps them its own.
 */
export const isOutputCutOff = (err: unknown): boolean => err instanceof ProviderError && /output truncated at max_tokens/.test(err.message);

/**
 * Whether the AI answered, and its answer is not what its schema asks for.
 * KI-904: an answer that is not JSON at all ("<task>: output was not valid JSON", "<task>: structured output was not
 * valid JSON") is a mismatch too, asked again with the error: unmatched, it used up one of the render's attempts.
 *
 * Only the AI's own answers read so (KI-969). A reply cut off on its way ("HTTP 200 response was not valid JSON", from
 * the drawing service) is no answer at all, and is waited for as any other failure that passes: taken for a mismatch,
 * one such reply left a story's only person out of its video, asked for once.
 */
export const isSchemaMismatch = (err: ProviderError): boolean =>
  err.status === undefined &&
  /output did not match|did not match the schema|output was not valid json/i.test(err.message);

/** The note an ask made again carries when the answer before it did not match its schema. */
export const answerAgain = (message: string): string =>
  `YOUR PREVIOUS ANSWER WAS REJECTED by validation: ${message.slice(0, 1500)}. ` +
  'Answer the same question again, with every field exactly as the schema defines it.';

/**
 * KI-998: a call to the AI, made once more where its answer did not match its schema and could not be mended, told
 * what was wrong with it (`correction`, to add to the question): asked again blind, the job's next try paid for the
 * same question and could get the same slip. `before` runs ahead of the second call: the job's cost ceiling and its
 * line in the log belong there. Any other failure, and that of the second answer, is the caller's as it was.
 *
 * `known`: what an earlier try of the job was told was wrong with the answer to this question. The call then says so at
 * once and is the only one: a slip that never goes away is paid for twice in a job's first try, and once in each later.
 */
export async function askedAgain<T>(
  ask: (correction: string | null) => Promise<T>,
  before: (message: string) => Promise<unknown>,
  known: string | null = null,
): Promise<T> {
  if (known !== null) return ask(answerAgain(known));
  try {
    return await ask(null);
  } catch (err) {
    if (!(err instanceof ProviderError) || !isSchemaMismatch(err)) throw err;
    await before(err.message);
    return ask(answerAgain(err.message));
  }
}

/**
 * Whether a provider failure means the account has no credit left, or (the AI provider) has reached a spending limit:
 * its status 402, which each provider sets for every answer that says so, whatever HTTP status it came with. Nothing
 * more can be bought until someone adds credit or raises the limit, so a job stops and says so rather than going on
 * without what it could not buy (KI-893).
 */
export const outOfCredit = (err: unknown): err is ProviderError => err instanceof ProviderError && err.status === 402;

/**
 * Whether a provider's failure is about the account or its set-up, not about what was asked (KI-969): no credit left
 * (outOfCredit), a key it does not take (HTTP 401) or does not let do this (403), or, from the AI provider alone, a
 * model it does not have (404: from any other provider that is one missing file or voice). Every call after it would
 * be refused the same way, so a job stops on it and says so, where any other refusal costs it one item. `providers`
 * says who the AI provider is; without it a 404 is never one of these. A MOCK AI has no account. A picture refused for
 * what it would show (ImageRefusedError, told by its name: that file imports this one) is about what was asked,
 * whatever status it came with.
 */
export const stopsTheJob = (
  err: unknown,
  providers?: { ai: { info: Pick<ProviderInfo, 'name' | 'mock'> } },
): err is ProviderError => {
  if (outOfCredit(err)) return true;
  if (!(err instanceof ProviderError) || err.name === 'ImageRefusedError') return false;
  if (err.status === 401 || err.status === 403) return true;
  const ai = providers?.ai.info;
  return err.status === 404 && !!ai && !ai.mock && err.provider === ai.name;
};

/** Async generation lifecycle shared by video, image and render providers. */
export type GenerationState = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
