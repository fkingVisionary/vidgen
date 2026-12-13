import { z } from 'zod';
import type { CallMeta, ProviderInfo } from './types.ts';

/** An image a message shows the model (vision input), provider-neutral: the bytes and their type. */
export interface ChatImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: Uint8Array;
  /** Said just before the image ("STYLE ANCHOR", "CANDIDATE"), so the text can refer to it. */
  label?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Images shown before the text (user messages only). A provider without vision refuses the request. */
  images?: readonly ChatImage[];
}

/** How hard the model should think. Higher = better on hard tasks, slower and more expensive. */
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface TextGenerationRequest {
  /** Logical task name for logs, cost attribution and mock fixtures, e.g. "research.dossier". */
  task: string;
  system?: string;
  /** The system prompt is identical across many calls (e.g. per-source reading): let the provider cache it. */
  cacheSystemPrompt?: boolean;
  messages: ChatMessage[];
  /** Overrides the provider's default model. */
  model?: string;
  maxTokens?: number;
  effort?: ReasoningEffort;
  signal?: AbortSignal;
}

export interface TextGenerationResult {
  text: string;
  stopReason: 'end' | 'max_tokens' | 'refusal' | 'other';
  meta: CallMeta;
}

export interface ObjectGenerationRequest<T> extends TextGenerationRequest {
  /** Output must validate against this schema; real providers send it as a JSON Schema (structured outputs). */
  schema: z.ZodType<T>;
  schemaName: string;
}

export interface ObjectGenerationResult<T> {
  object: T;
  meta: CallMeta;
}

/** Large language model. Planned implementation: Anthropic (Claude). */
export interface AIProvider {
  readonly info: ProviderInfo;
  generateText(req: TextGenerationRequest): Promise<TextGenerationResult>;
  generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>>;
  /** The batch service, when the provider has one and it is on (SW-044). */
  readonly batch?: AIBatchService;
}

/** One request of a batch, under the id its answer comes back with (1-64 characters of A-Z, a-z, 0-9, _ and -; unique in the batch). */
export interface AIBatchRequest<T = unknown> {
  customId: string;
  request: ObjectGenerationRequest<T>;
}

/** What a batch's answers are checked against: the request's task, schema and limit (the orphan sweep has no more than this). */
export type AIBatchExpectation<T = unknown> = Pick<ObjectGenerationRequest<T>, 'task' | 'schema' | 'schemaName' | 'maxTokens'>;

/** Takes any JSON answer: for settling a batch whose requests are no longer at hand (their job has stopped). */
export function anyAnswerExpected(task: string): AIBatchExpectation {
  return { task, schema: z.unknown(), schemaName: 'any JSON' };
}

/**
 * One request's outcome in an ended batch. Not answered: the request errored, was cancelled or expired, stopped
 * for any reason but the end of its turn, or failed validation; `meta` is there when its usage was billed all the same.
 * `resend` says why the same request sent again in a new batch can be answered (the provider now sends it otherwise:
 * a JSON schema the service refused to enforce goes in the instructions, KI-686).
 */
export type AIBatchAnswer<T = unknown> = { answered: true; object: T; meta: CallMeta } | { answered: false; reason: string; meta?: CallMeta; resend?: string };

/**
 * The AI's batch service: structured requests sent together, answered within 24 hours at a reduced price (each
 * answer's meta carries `priceFactor`), and validated exactly as `generateObject` validates them. Optional: a
 * provider without one (the MOCK, or `AI_BATCH=off`) is asked call by call.
 */
export interface AIBatchService {
  /** A batch answer's price as a share of the normal price. */
  readonly priceFactor: number;
  submit(requests: readonly AIBatchRequest[], signal?: AbortSignal): Promise<{ batchId: string }>;
  /** `ended` once every request has an outcome; its results can be read only then. */
  poll(batchId: string, signal?: AbortSignal): Promise<{ ended: boolean }>;
  /** Asks the service to stop: it may still answer what it had started, so poll until it has ended. */
  cancel(batchId: string, signal?: AbortSignal): Promise<void>;
  /** The outcome of each expected request of an ended batch, by custom id; one the service did not report is missing. */
  results(batchId: string, expected: ReadonlyMap<string, AIBatchExpectation>, signal?: AbortSignal): Promise<Map<string, AIBatchAnswer>>;
}
