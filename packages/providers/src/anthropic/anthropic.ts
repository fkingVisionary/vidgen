import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { Rate, UsageItem } from '@docengine/core';
import type {
  AIProvider,
  ChatMessage,
  ObjectGenerationRequest,
  ObjectGenerationResult,
  TextGenerationRequest,
  TextGenerationResult,
} from '../ai.ts';
import { ProviderError, type CallMeta, type ProviderInfo } from '../types.ts';

/**
 * Anthropic Claude via the official SDK.
 *
 * - Streaming for every request (long syntheses would hit HTTP timeouts otherwise).
 * - Structured output through `output_config.format` (JSON Schema from zod),
 *   validated with zod on our side so usage is still recorded if validation fails.
 *   If the API rejects a schema as too complex to compile, the same request is
 *   repeated with the schema stated in the system prompt; same validation.
 * - Thinking is adaptive (always on for Claude Opus 5.5); `effort` controls depth.
 * - Server-side refusal fallbacks (`fallbacks: "default"`): if a safety
 *   classifier declines, Anthropic re-runs the request on its recommended
 *   fallback model inside the same call. The served model is recorded and priced.
 * - The API reports tokens, not dollars, so cost is an ESTIMATE from the rate card below.
 */

const PRICING_SOURCE = 'Anthropic list prices per MTok (Claude API reference, cached 2026-09-25); cache write = 5-minute TTL';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** USD per million tokens: [input, output, cache read, cache write (5 min)]. */
const PRICES: Record<string, [number, number, number, number]> = {
  'claude-opus-5-5': [4, 20, 0.2, 5],
  'claude-opus-5': [5, 25, 0.5, 6.25],
  'claude-opus-4-8': [5, 25, 0.5, 6.25],
  'claude-sonnet-5-5': [2, 10, 0.2, 2.5],
  'claude-haiku-4-5': [1, 5, 0.1, 1.25],
  // Up to 100K-token prompts (the vision checks' size); cache prices at the usual 0.1× / 1.25× of input.
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
  'claude-fable-5-1': [10, 50, 0.25, 12.5],
};

export const ANTHROPIC_RATES: Rate[] = Object.entries(PRICES).flatMap(([model, [input, output, cacheRead, cacheWrite]]) => [
  { provider: 'anthropic', model, unit: 'INPUT_TOKENS' as const, usdPerUnit: input / 1e6, source: PRICING_SOURCE },
  { provider: 'anthropic', model, unit: 'OUTPUT_TOKENS' as const, usdPerUnit: output / 1e6, source: PRICING_SOURCE },
  { provider: 'anthropic', model, unit: 'CACHED_INPUT_TOKENS' as const, usdPerUnit: cacheRead / 1e6, source: PRICING_SOURCE },
  { provider: 'anthropic', model, unit: 'CACHE_WRITE_TOKENS' as const, usdPerUnit: cacheWrite / 1e6, source: PRICING_SOURCE },
]);

/** The subset of the SDK client this provider uses (lets tests inject a fake). */
export interface AnthropicClientLike {
  beta: {
    messages: {
      stream(
        params: Anthropic.Beta.Messages.MessageCreateParamsStreaming | Record<string, unknown>,
        options?: { signal?: AbortSignal },
      ): { finalMessage(): Promise<Anthropic.Beta.Messages.BetaMessage> };
    };
  };
}

export interface AnthropicOptions {
  apiKey?: string;
  model: string;
  maxRetries?: number;
  client?: AnthropicClientLike;
}

export class AnthropicAIProvider implements AIProvider {
  readonly info: ProviderInfo = { kind: 'AI', name: 'anthropic', mock: false, rates: ANTHROPIC_RATES };
  private readonly client: AnthropicClientLike;

  constructor(private readonly opts: AnthropicOptions) {
    if (!opts.client && !opts.apiKey) throw new ProviderError('anthropic', 'ANTHROPIC_API_KEY is not set', false);
    this.client =
      opts.client ??
      (new Anthropic({
        apiKey: opts.apiKey,
        maxRetries: opts.maxRetries ?? 2, // SDK retries 408/409/429/5xx/connection errors with backoff
        timeout: 30 * 60_000, // long structured syntheses
      }) as unknown as AnthropicClientLike);
  }

  async generateText(req: TextGenerationRequest): Promise<TextGenerationResult> {
    const msg = await this.run(req, undefined);
    return { text: textOf(msg), stopReason: 'end', meta: this.meta(msg) };
  }

  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    // JSON Schema derived from the zod schema (the SDK adapts it to what structured outputs support).
    const { schema } = betaZodOutputFormat(req.schema);
    let msg: Anthropic.Beta.Messages.BetaMessage;
    let constrained = true;
    try {
      msg = await this.run(req, { type: 'json_schema', schema });
    } catch (err) {
      if (!isSchemaTooComplex(err)) throw err;
      // Structured outputs compile the schema into a grammar, and the API refuses grammars over an
      // internal size limit it does not publish (the request is rejected before any generation, so
      // nothing is billed). Ask for the same JSON with the schema stated in the instructions; the
      // answer is validated against the same zod schema below.
      constrained = false;
      msg = await this.run(withSchemaInstructions(req, schema), undefined);
    }
    const meta = this.meta(msg);
    if (!constrained) meta.costNote = `${meta.costNote}; JSON schema given as instructions (too complex for constrained decoding)`;
    const text = constrained ? textOf(msg) : jsonPart(textOf(msg));
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ProviderError('anthropic', `${req.task}: ${constrained ? 'structured output' : 'output'} was not valid JSON`, true, { meta });
    }
    let parsed = req.schema.safeParse(json);
    if (!parsed.success) {
      // Structured outputs do not enforce string maxLength, so a sentence over a field's limit would
      // otherwise fail (and re-bill) the whole call (KI-597). Clip those strings and validate again.
      const clipped = clipOverlongStrings(json, parsed.error.issues);
      if (clipped.count > 0) {
        const again = req.schema.safeParse(clipped.json);
        if (again.success) meta.costNote = `${meta.costNote}; ${clipped.count} over-long text field(s) clipped to their limits`;
        parsed = again;
      }
    }
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new ProviderError('anthropic', `${req.task}: output did not match ${req.schemaName} (${issues})`, true, { meta });
    }
    return { object: parsed.data, meta };
  }

  private async run(req: TextGenerationRequest, format: Record<string, unknown> | undefined): Promise<Anthropic.Beta.Messages.BetaMessage> {
    const params = {
      model: req.model ?? this.opts.model,
      max_tokens: req.maxTokens ?? 32_000,
      ...(req.system
        ? {
            system: [
              { type: 'text', text: req.system, ...(req.cacheSystemPrompt ? { cache_control: { type: 'ephemeral' } } : {}) },
            ],
          }
        : {}),
      messages: req.messages.map(toMessageParam),
      output_config: { ...(req.effort ? { effort: req.effort } : {}), ...(format ? { format } : {}) },
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
    };

    let msg: Anthropic.Beta.Messages.BetaMessage;
    try {
      msg = await this.client.beta.messages.stream(params, req.signal ? { signal: req.signal } : undefined).finalMessage();
    } catch (err) {
      throw toProviderError(req.task, err);
    }

    switch (msg.stop_reason) {
      case 'end_turn':
      case 'stop_sequence':
        return msg;
      case 'refusal': {
        const details = (msg as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details;
        throw new ProviderError('anthropic', `${req.task}: declined (refusal${details?.category ? `, ${details.category}` : ''})`, false, { meta: this.meta(msg) });
      }
      case 'max_tokens':
        throw new ProviderError('anthropic', `${req.task}: output truncated at max_tokens=${params.max_tokens}`, false, { meta: this.meta(msg) });
      case 'model_context_window_exceeded':
        throw new ProviderError('anthropic', `${req.task}: input exceeds the model's context window`, false, { meta: this.meta(msg) });
      default:
        throw new ProviderError('anthropic', `${req.task}: unexpected stop_reason ${String(msg.stop_reason)}`, false, { meta: this.meta(msg) });
    }
  }

  private meta(msg: Anthropic.Beta.Messages.BetaMessage): CallMeta {
    const u = msg.usage;
    const usage: UsageItem[] = [
      { unit: 'INPUT_TOKENS', quantity: u.input_tokens ?? 0 },
      { unit: 'OUTPUT_TOKENS', quantity: u.output_tokens ?? 0 },
    ];
    if (u.cache_read_input_tokens) usage.push({ unit: 'CACHED_INPUT_TOKENS', quantity: u.cache_read_input_tokens });
    if (u.cache_creation_input_tokens) usage.push({ unit: 'CACHE_WRITE_TOKENS', quantity: u.cache_creation_input_tokens });
    const fallback = ((u as { iterations?: { type?: string }[] | null }).iterations ?? []).some((i) => i.type === 'fallback_message');
    return {
      provider: 'anthropic',
      model: msg.model, // the model that actually served the request
      mock: false,
      usage,
      providerRequestId: msg.id,
      costNote: `Estimated from token usage × list price for ${msg.model}${fallback ? ` (served by refusal fallback; requested ${this.opts.model})` : ''}`,
    };
  }
}

/** A chat message as the Messages API takes it: plain text, or (with images) image blocks, each after its label, then the text. */
export function toMessageParam(m: ChatMessage): { role: 'user' | 'assistant'; content: string | Record<string, unknown>[] } {
  if (!m.images?.length) return { role: m.role, content: m.content };
  const blocks: Record<string, unknown>[] = [];
  for (const img of m.images) {
    if (img.label) blocks.push({ type: 'text', text: img.label });
    blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: Buffer.from(img.data).toString('base64') } });
  }
  blocks.push({ type: 'text', text: m.content });
  return { role: m.role, content: blocks };
}

const SCHEMA_TOO_COMPLEX = /compiled grammar is too large|schema is too complex/i;

function isSchemaTooComplex(err: unknown): boolean {
  return err instanceof ProviderError && !err.retryable && SCHEMA_TOO_COMPLEX.test(err.message);
}

function withSchemaInstructions(req: TextGenerationRequest, schema: Record<string, unknown>): TextGenerationRequest {
  const instructions =
    'Output format: reply with one JSON object and nothing else (no prose, no code fences). It must conform to this JSON Schema; ' +
    'a description of the form {enum: [...]} lists the only allowed values for that field.\n<json_schema>\n' +
    `${JSON.stringify(schema)}\n</json_schema>`;
  return { ...req, system: req.system ? `${req.system}\n\n${instructions}` : instructions };
}

/** The JSON object in an unconstrained reply (tolerates code fences or a stray sentence around it). */
function jsonPart(text: string): string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

interface LengthIssue {
  code: string;
  origin?: string;
  maximum?: number | bigint;
  inclusive?: boolean;
  path: PropertyKey[];
}

/**
 * A copy of `json` with every string the validator found over its maximum length cut to fit, at a
 * word break where one is near, ending in "…". Other issues are left for the validator to report.
 */
export function clipOverlongStrings(json: unknown, issues: readonly LengthIssue[]): { json: unknown; count: number } {
  const targets = issues.filter((i) => i.code === 'too_big' && i.origin === 'string' && typeof i.maximum === 'number' && i.path.length > 0);
  if (targets.length === 0) return { json, count: 0 };
  const copy: unknown = structuredClone(json);
  let count = 0;
  for (const issue of targets) {
    const limit = (issue.maximum as number) - (issue.inclusive === false ? 1 : 0);
    let parent: unknown = copy;
    for (const key of issue.path.slice(0, -1)) parent = parent !== null && typeof parent === 'object' ? (parent as Record<PropertyKey, unknown>)[key] : undefined;
    const last = issue.path[issue.path.length - 1]!;
    if (parent === null || typeof parent !== 'object') continue;
    const value = (parent as Record<PropertyKey, unknown>)[last];
    if (typeof value !== 'string' || value.length <= limit || limit < 1) continue;
    (parent as Record<PropertyKey, unknown>)[last] = clipText(value, limit);
    count++;
  }
  return { json: copy, count };
}

function clipText(text: string, limit: number): string {
  let cut = text.slice(0, limit - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1); // never split a surrogate pair
  const space = cut.search(/\s\S*$/);
  if (space > limit * 0.6) cut = cut.slice(0, space);
  return `${cut.replace(/[\s,;:–—-]+$/, '')}…`;
}

function textOf(msg: Anthropic.Beta.Messages.BetaMessage): string {
  return msg.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

function toProviderError(task: string, err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.APIConnectionError) {
    return new ProviderError('anthropic', `${task}: connection failed: ${err.message}`, true, { cause: err });
  }
  if (err instanceof Anthropic.APIError) {
    const status = err.status ?? 0;
    // 429 rate limit, 529 overloaded, other 5xx: transient. 400/401/403/404/413/422: fix the request or config.
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
    return new ProviderError('anthropic', `${task}: HTTP ${status || '?'}: ${err.message}`, retryable, { cause: err });
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new ProviderError('anthropic', `${task}: aborted`, false, { cause: err });
  }
  return new ProviderError('anthropic', `${task}: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err });
}
