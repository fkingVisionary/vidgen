import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { wellFormed, type Rate, type UsageItem } from '@docengine/core';
import type {
  AIBatchAnswer,
  AIBatchExpectation,
  AIBatchRequest,
  AIBatchService,
  AIProvider,
  ChatMessage,
  ObjectGenerationRequest,
  ObjectGenerationResult,
  TextGenerationRequest,
  TextGenerationResult,
} from '../ai.ts';
import { jsonFault, mendAnswer, repairJson, repairNote, storable, storableText, type SlipAt } from '../mend.ts';
import { guardGeneration, orderManaged, OrderSpendError, refuseBatch, type OrderSpendRequest } from '../order-guard.ts';
import { ProviderError, answerAgain, type CallMeta, type ProviderInfo } from '../types.ts';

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
 * - Batch service (SW-044): the same structured requests sent together through Message Batches, billed at half
 *   the list price for every token type, not streamed and without the refusal fallback; each answer is validated
 *   exactly as `generateObject` validates a direct reply.
 * - A schema the API refuses to compile (D25) is remembered for the life of the process: direct calls give it in the
 *   instructions at once, and so do batch requests, which cannot fall back by themselves; a batch request refused for
 *   it is reported as worth sending again (KI-686).
 */

const PRICING_SOURCE = 'Anthropic list prices per MTok (Claude API reference, cached 2026-09-25); cache write = 5-minute TTL';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const DEFAULT_MAX_TOKENS = 32_000;
/** Message Batches bill every token type at half the list price. */
const BATCH_PRICE_FACTOR = 0.5;
const CUSTOM_ID = /^[A-Za-z0-9_-]{1,64}$/;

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

/** The SDK's Message Batches calls this provider uses (`client.beta.messages.batches`). */
export interface AnthropicBatchesLike {
  create(
    params: { requests: { custom_id: string; params: Record<string, unknown> }[] },
    options?: { signal?: AbortSignal },
  ): Promise<{ id: string }>;
  retrieve(batchId: string, params?: undefined, options?: { signal?: AbortSignal }): Promise<{ id: string; processing_status: string }>;
  cancel(batchId: string, params?: undefined, options?: { signal?: AbortSignal }): Promise<unknown>;
  results(
    batchId: string,
    params?: undefined,
    options?: { signal?: AbortSignal },
  ): Promise<AsyncIterable<Anthropic.Beta.Messages.BetaMessageBatchIndividualResponse>>;
}

/** The subset of the SDK client this provider uses (lets tests inject a fake). */
export interface AnthropicClientLike {
  beta: {
    messages: {
      stream(
        params: Anthropic.Beta.Messages.MessageCreateParamsStreaming | Record<string, unknown>,
        options?: { signal?: AbortSignal; maxRetries?: number; fetchOptions?: { redirect: 'error' } },
      ): { finalMessage(): Promise<Anthropic.Beta.Messages.BetaMessage> };
      /** Absent on a client without the batch service: the provider then has none. */
      batches?: AnthropicBatchesLike;
    };
  };
}

export interface AnthropicOptions {
  apiKey?: string;
  model: string;
  maxRetries?: number;
  client?: AnthropicClientLike;
  /** false: no batch service (AI_BATCH=off), so every request is asked call by call at the normal price. */
  batch?: boolean;
}

/** The Messages API parameters of one request, as a direct call and a batch request both send them. */
type MessageParams = Record<string, unknown> & { max_tokens: number };

export class AnthropicAIProvider implements AIProvider {
  readonly info: ProviderInfo = { kind: 'AI', name: 'anthropic', mock: false, rates: ANTHROPIC_RATES };
  private readonly batchService?: AnthropicBatchService;

  get batch(): AIBatchService | undefined {
    return orderManaged(this) ? undefined : this.batchService;
  }

  private readonly client: AnthropicClientLike;
  /**
   * The JSON Schemas the API refused to compile for constrained decoding (D25), by `schemaKey`: from then on asked
   * with the schema in the instructions, by direct calls (no refused first try) and by the batch service (KI-686).
   */
  private readonly tooComplex = new Set<string>();

  constructor(private readonly opts: AnthropicOptions) {
    if (!opts.client && !opts.apiKey) throw new ProviderError('anthropic', 'ANTHROPIC_API_KEY is not set', false);
    this.client =
      opts.client ??
      (new Anthropic({
        apiKey: opts.apiKey,
        maxRetries: opts.maxRetries ?? 2, // SDK retries 408/409/429/5xx/connection errors with backoff
        timeout: 30 * 60_000, // long structured syntheses
      }) as unknown as AnthropicClientLike);
    const batches = this.client.beta.messages.batches;
    if (opts.batch !== false && batches) {
      this.batchService = new AnthropicBatchService(
        batches,
        () => refuseBatch(this),
        (req, format) => this.params(req, format),
        (msg) => this.meta(msg),
        this.tooComplex,
      );
    }
  }

  async generateText(req: TextGenerationRequest): Promise<TextGenerationResult> {
    const request = { ...req, model: req.model ?? this.opts.model };
    return guardGeneration(this, () => this.quote(request), async () => {
      const msg = await this.run(request, undefined);
      const { text, places } = storableText(textOf(msg));
      const meta = this.meta(msg);
      if (places.length) meta.costNote = `${meta.costNote}; ${charactersNote(places)}`;
      return { text, stopReason: 'end' as const, meta };
    });
  }

  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const request = { ...req, model: req.model ?? this.opts.model };
    return guardGeneration(this, () => this.quote(request), () => this.object(request));
  }

  /** Reserve the whole input window, including schema, images and possible cache writes.
   * Models whose prices are known for only a shorter input tier are deliberately excluded. */
  private quote(req: TextGenerationRequest & { model: string }): OrderSpendRequest {
    const model = req.model;
    const units = 1_000_000;
    const outputUnits = req.maxTokens ?? DEFAULT_MAX_TOKENS;
    if (!['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-sonnet-5-5', 'claude-haiku-4-5', 'claude-fable-5-1'].includes(model)
        || outputUnits > units) throw new OrderSpendError('Unsupported order model or output limit.');
    const [input, output, read, write] = PRICES[model]!;
    // USD / million tokens equals micro-USD / token.
    return { service: 'anthropic', operation: 'messages', model, units, outputUnits,
      maxCostMicros: Math.ceil(units * Math.max(input, read, write) + outputUnits * output) };
  }

  private async object<T>(asked: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    // KI-998: what the batch service's answer to this very request had wrong is told here, on the first direct call. It
    // was asked blind, at the full price, and only a second direct call was told what was wrong with the first.
    const wrong = this.batchService?.wrongWith(asked) ?? null;
    const req = wrong === null ? asked : { ...asked, messages: withNote(asked.messages, answerAgain(wrong)) };
    // JSON Schema derived from the zod schema (the SDK adapts it to what structured outputs support).
    const { schema } = betaZodOutputFormat(req.schema);
    const key = schemaKey(schema);
    let msg: Anthropic.Beta.Messages.BetaMessage | null = null;
    if (!this.tooComplex.has(key)) {
      try {
        msg = await this.run(req, { type: 'json_schema', schema });
      } catch (err) {
        if (orderManaged(this) || !isSchemaTooComplex(err)) throw err;
        // Structured outputs compile the schema into a grammar, and the API refuses grammars over an
        // internal size limit it does not publish (the request is rejected before any generation, so
        // nothing is billed). Ask for the same JSON with the schema stated in the instructions; the
        // answer is validated against the same zod schema below. Remembered: the next call with this
        // schema, and the batch service's requests, give it in the instructions at once (KI-686).
        this.tooComplex.add(key);
      }
    }
    const constrained = msg !== null;
    msg ??= await this.run(withSchemaInstructions(req, schema), undefined);
    const meta = this.meta(msg);
    if (!constrained) meta.costNote = `${meta.costNote}; ${INSTRUCTIONS_NOTE}`;
    if (wrong !== null) {
      this.batchService!.told(asked);
      meta.costNote = `${meta.costNote}; asked again, told what was wrong with the batch service's answer`;
    }
    return { object: structuredObject(req, msg, meta, constrained), meta };
  }

  /**
   * The request's Messages API parameters, without the streaming-only refusal fallback (see `run`). KI-971: its texts
   * go out well formed: half a character, cut from a web page, can have the whole request refused every time.
   */
  private params(req: TextGenerationRequest, format: Record<string, unknown> | undefined): MessageParams {
    return {
      model: req.model ?? this.opts.model,
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(req.system
        ? {
            system: [
              { type: 'text', text: wellFormed(req.system), ...(req.cacheSystemPrompt ? { cache_control: { type: 'ephemeral' } } : {}) },
            ],
          }
        : {}),
      messages: req.messages.map(toMessageParam),
      output_config: { ...(req.effort ? { effort: req.effort } : {}), ...(format ? { format } : {}) },
    };
  }

  private async run(req: TextGenerationRequest, format: Record<string, unknown> | undefined): Promise<Anthropic.Beta.Messages.BetaMessage> {
    const guarded = orderManaged(this);
    const params = { ...this.params(req, format), ...(!guarded && { betas: [FALLBACK_BETA], fallbacks: 'default' }) };
    const options = guarded
      ? { ...(req.signal && { signal: req.signal }), maxRetries: 0, fetchOptions: { redirect: 'error' as const } }
      : req.signal ? { signal: req.signal } : undefined;

    let msg: Anthropic.Beta.Messages.BetaMessage;
    try {
      msg = await this.client.beta.messages.stream(params, options).finalMessage();
    } catch (err) {
      throw toProviderError(req.task, err);
    }

    const stopped = stopFailure(req.task, msg, params.max_tokens, () => this.meta(msg));
    if (stopped) throw stopped;
    return msg;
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

/**
 * Message Batches through the SDK. A request is sent with the parameters a direct call sends (so its custom id,
 * a hash of the request, means the same thing in both), minus streaming and the refusal fallback.
 */
class AnthropicBatchService implements AIBatchService {
  readonly priceFactor = BATCH_PRICE_FACTOR;
  /**
   * KI-998: the request each custom id was sent for, and what was wrong with an answer that did not match its schema,
   * by request, until it is asked for again. Kept by this process only: after a restart it is asked again blind.
   */
  private readonly sent = new Map<string, string>();
  private readonly wrong = new Map<string, string>();

  constructor(
    private readonly batches: AnthropicBatchesLike,
    private readonly checkScope: () => void,
    private readonly paramsOf: (req: TextGenerationRequest, format: Record<string, unknown> | undefined) => MessageParams,
    private readonly metaOf: (msg: Anthropic.Beta.Messages.BetaMessage) => CallMeta,
    /** The provider's: schemas the API refused to compile, shared with its direct calls. */
    private readonly tooComplex: Set<string>,
  ) {}

  async submit(requests: readonly AIBatchRequest[], signal?: AbortSignal): Promise<{ batchId: string }> {
    this.checkScope();
    if (requests.length === 0) throw new ProviderError('anthropic', 'batch: no requests to send', false);
    const seen = new Set<string>();
    for (const { customId } of requests) {
      if (!CUSTOM_ID.test(customId)) throw new ProviderError('anthropic', `batch: custom id "${customId.slice(0, 80)}" is not 1-64 characters of A-Z, a-z, 0-9, _ and -`, false);
      if (seen.has(customId)) throw new ProviderError('anthropic', `batch: custom id ${customId} is used twice`, false);
      seen.add(customId);
    }
    const body = {
      requests: requests.map(({ customId, request }) => {
        // A schema the API refused to compile goes in the instructions, as a direct call's second try sends it.
        const { schema } = betaZodOutputFormat(request.schema);
        this.sent.set(customId, this.requestKey(request));
        const params = this.tooComplex.has(schemaKey(schema)) ? this.paramsOf(withSchemaInstructions(request, schema), undefined) : this.paramsOf(request, { type: 'json_schema', schema });
        return { custom_id: customId, params };
      }),
    };
    try {
      const created = await this.batches.create(body, signal ? { signal } : undefined);
      return { batchId: created.id };
    } catch (err) {
      throw toProviderError('batch', err);
    }
  }

  async poll(batchId: string, signal?: AbortSignal): Promise<{ ended: boolean }> {
    try {
      const batch = await this.batches.retrieve(batchId, undefined, signal ? { signal } : undefined);
      return { ended: batch.processing_status === 'ended' };
    } catch (err) {
      throw toProviderError('batch', err);
    }
  }

  async cancel(batchId: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.batches.cancel(batchId, undefined, signal ? { signal } : undefined);
    } catch (err) {
      throw toProviderError('batch', err);
    }
  }

  async results(batchId: string, expected: ReadonlyMap<string, AIBatchExpectation>, signal?: AbortSignal): Promise<Map<string, AIBatchAnswer>> {
    const answers = new Map<string, AIBatchAnswer>();
    try {
      // Results come back in any order; the custom id says whose each one is.
      for await (const line of await this.batches.results(batchId, undefined, signal ? { signal } : undefined)) {
        const req = expected.get(line.custom_id);
        if (req) answers.set(line.custom_id, this.answer(req, line.result, line.custom_id));
      }
    } catch (err) {
      throw toProviderError('batch', err);
    }
    return answers;
  }

  /** What was wrong with the answer to this request, where it did not match its schema and was not asked for since. */
  wrongWith(req: TextGenerationRequest): string | null {
    return this.wrong.size ? (this.wrong.get(this.requestKey(req)) ?? null) : null;
  }

  /** The request was asked again, told what was wrong: from here on its caller has the newer answer to go by. */
  told(req: TextGenerationRequest): void {
    this.wrong.delete(this.requestKey(req));
  }

  /** A request's identity, however its schema is given and whoever asks it. */
  private requestKey(req: TextGenerationRequest): string {
    return jsonKey(this.paramsOf(req, undefined));
  }

  private answer(
    req: AIBatchExpectation,
    result: Anthropic.Beta.Messages.BetaMessageBatchResult,
    customId: string,
  ): AIBatchAnswer {
    switch (result.type) {
      case 'succeeded': {
        const msg = result.message;
        const meta: CallMeta = { ...this.metaOf(msg), priceFactor: this.priceFactor };
        const stopped = stopFailure(req.task, msg, req.maxTokens ?? DEFAULT_MAX_TOKENS, () => meta);
        if (stopped) return { answered: false, reason: stopped.message, meta };
        // Asked with the schema in the instructions when the API refused to compile it; "any JSON" (the sweep of a
        // stopped job's batch, `zodSchemaKey` null) does not know how it was asked: both read as such a reply.
        const key = zodSchemaKey(req.schema);
        const constrained = key !== null && !this.tooComplex.has(key);
        if (!constrained && key !== null) meta.costNote = `${meta.costNote}; ${INSTRUCTIONS_NOTE}`;
        try {
          return { answered: true, object: structuredObject(req, msg, meta, constrained), meta };
        } catch (err) {
          // Sent with the schema in the instructions by a process that has since restarted (and forgotten the
          // refusal): the JSON in the reply is read as such a reply's is. A constrained reply is only JSON, so this
          // changes nothing for one; its own error stands.
          if (constrained) {
            try {
              const object = structuredObject(req, msg, meta, false);
              meta.costNote = `${meta.costNote}; ${INSTRUCTIONS_NOTE}`;
              return { answered: true, object, meta };
            } catch {
              // the first error says why
            }
          }
          const reason = err instanceof Error ? err.message : String(err);
          const request = this.sent.get(customId);
          if (request) this.wrong.set(request, reason);
          return { answered: false, reason, meta };
        }
      }
      case 'errored': {
        const error = (result.error as { error?: { type?: string; message?: string } } | undefined)?.error;
        const reason = `[anthropic] ${req.task}: errored in the batch (${error?.type ?? 'error'}: ${error?.message ?? 'no message'})`;
        // Refused because its schema is too complex to compile (D25): nothing was billed, the schema is remembered,
        // and the same request sent again goes with the schema in its instructions (KI-686).
        const key = SCHEMA_TOO_COMPLEX.test(error?.message ?? '') ? zodSchemaKey(req.schema) : null;
        if (key === null) return { answered: false, reason };
        this.tooComplex.add(key);
        return { answered: false, reason, resend: 'the service could not enforce its JSON schema, so it now goes in the instructions' };
      }
      case 'canceled':
        return { answered: false, reason: `[anthropic] ${req.task}: cancelled in the batch before it was answered` };
      case 'expired':
        return { answered: false, reason: `[anthropic] ${req.task}: expired in the batch before it was answered` };
      default:
        return { answered: false, reason: `[anthropic] ${req.task}: unknown batch result ${String((result as { type?: unknown }).type)}` };
    }
  }
}

/**
 * Why a reply cannot be used, when it stopped anywhere but at the end of its turn (null when it can be used). Direct
 * calls throw it; the batch service reports the request as not answered with it.
 */
function stopFailure(task: string, msg: Anthropic.Beta.Messages.BetaMessage, maxTokens: number, meta: () => CallMeta): ProviderError | null {
  switch (msg.stop_reason) {
    case 'end_turn':
    case 'stop_sequence':
      return null;
    case 'refusal': {
      const details = (msg as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details;
      return new ProviderError('anthropic', `${task}: declined (refusal${details?.category ? `, ${details.category}` : ''})`, false, { meta: meta() });
    }
    case 'max_tokens':
      return new ProviderError('anthropic', `${task}: output truncated at max_tokens=${maxTokens}`, false, { meta: meta() });
    case 'model_context_window_exceeded':
      return new ProviderError('anthropic', `${task}: input exceeds the model's context window`, false, { meta: meta() });
    default:
      return new ProviderError('anthropic', `${task}: unexpected stop_reason ${String(msg.stop_reason)}`, false, { meta: meta() });
  }
}

/**
 * The object in a structured reply, validated against the request's schema; a ProviderError carrying the billed
 * `meta` otherwise. Shared by `generateObject` and the batch service, so a batch answer passes exactly when the same
 * reply to a direct call would.
 *
 * KI-998: a small slip in it is mended first (mend.ts), and the note on the call's ledger row says what and where. An
 * answer that cannot be mended is refused as before, in the words its callers know it by (isSchemaMismatch).
 */
function structuredObject<T>(req: AIBatchExpectation<T>, msg: Anthropic.Beta.Messages.BetaMessage, meta: CallMeta, constrained: boolean): T {
  const text = constrained ? textOf(msg) : jsonPart(textOf(msg));
  const refused = (why: string) => new ProviderError('anthropic', `${req.task}: ${why}`, true, { meta });
  const notes: string[] = [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    const fault = jsonFault(text, err);
    const repaired = repairedJson(text);
    if (!repaired) throw refused(`${constrained ? 'structured output' : 'output'} was not valid JSON (${fault})`);
    json = repaired.json;
    const { slips } = repaired;
    notes.push(`JSON repaired at ${slips.length} place(s): ${slipWords(slips)}, first fault ${fault}`);
  }
  const clean = storable(json);
  if (clean.places.length) notes.push(charactersNote(clean.places));
  const { parsed, notes: mended } = mendAnswer(req.schema, clean.json);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw refused([`output did not match ${req.schemaName} (${issues})`, ...notes].join('; '));
  }
  notes.push(...mended);
  if (notes.length) meta.costNote = `${meta.costNote}; ${notes.join('; ')}`;
  return parsed.data;
}

/** The JSON of a text that was not JSON, its slips put right; null where that is not all that is wrong with it. */
function repairedJson(text: string): { json: unknown; slips: SlipAt[] } | null {
  const repaired = repairJson(text);
  if (!repaired) return null;
  try {
    return { json: JSON.parse(repaired.text), slips: repaired.slips };
  } catch {
    return null;
  }
}

const SLIP_WORDS: Readonly<Record<SlipAt['kind'], string>> = {
  quote: 'quote(s) not escaped',
  comma: 'comma(s) too many',
  control: 'raw line break(s) or control character(s)',
};

/** What was put right in a text that was not JSON: "2 quote(s) not escaped, 1 comma(s) too many". */
const slipWords = (slips: readonly SlipAt[]): string =>
  (Object.keys(SLIP_WORDS) as SlipAt['kind'][])
    .map((kind) => [slips.filter((s) => s.kind === kind).length, SLIP_WORDS[kind]] as const)
    .filter(([n]) => n > 0)
    .map(([n, words]) => `${n} ${words}`)
    .join(', ');

const charactersNote = (places: readonly string[]): string =>
  repairNote('character(s) the database cannot store put right', places);

/**
 * A chat message as the Messages API takes it: plain text, or (with images) image blocks, each after its label, then
 * the text. Its texts are well formed (KI-971); a picture's base64 is only ever plain letters and is sent as it is.
 */
export function toMessageParam(m: ChatMessage): { role: 'user' | 'assistant'; content: string | Record<string, unknown>[] } {
  const text = wellFormed(m.content);
  if (!m.images?.length) return { role: m.role, content: text };
  const blocks: Record<string, unknown>[] = [];
  for (const img of m.images) {
    if (img.label) blocks.push({ type: 'text', text: wellFormed(img.label) });
    blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: Buffer.from(img.data).toString('base64') } });
  }
  blocks.push({ type: 'text', text });
  return { role: m.role, content: blocks };
}

const SCHEMA_TOO_COMPLEX = /compiled grammar is too large|schema is too complex/i;

function isSchemaTooComplex(err: unknown): boolean {
  return err instanceof ProviderError && !err.retryable && SCHEMA_TOO_COMPLEX.test(err.message);
}

const INSTRUCTIONS_NOTE = 'JSON schema given as instructions (too complex for constrained decoding)';

const jsonKey = (json: Record<string, unknown>): string =>
  createHash('sha256').update(JSON.stringify(json)).digest('base64url');

/** A JSON Schema's identity, to remember that the API refused to compile it. */
const schemaKey = jsonKey;

/** The messages with a note at the end of the last one. */
const withNote = (messages: readonly ChatMessage[], note: string): ChatMessage[] =>
  messages.map((m, i) => (i === messages.length - 1 ? { ...m, content: `${m.content}\n\n${note}` } : m));

/** The identity of a zod schema's JSON Schema; null for one structured outputs cannot take ("any JSON"). */
function zodSchemaKey(schema: ObjectGenerationRequest<unknown>['schema']): string | null {
  try {
    return schemaKey(betaZodOutputFormat(schema).schema);
  } catch {
    return null;
  }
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

function textOf(msg: Anthropic.Beta.Messages.BetaMessage): string {
  return msg.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

/**
 * KI-971: the HTTP status the API gives each of its error types. An answer is streamed, so an error that comes once it
 * has begun arrives under HTTP 200, and the SDK reports it with its type and no status, and does not ask again by
 * itself. Read by its status alone, an overload in the middle of an answer was a failure no later try would help.
 */
const STATUS_OF_TYPE: Readonly<Record<Anthropic.ErrorType, number>> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529,
};

/** The reply's own status, else the one its error type stands for; undefined where no reply said either. */
const statusOf = (err: InstanceType<typeof Anthropic.APIError>): number | undefined =>
  err.status ?? (err.type ? STATUS_OF_TYPE[err.type] : undefined);

/** What a reply's body says beyond its type: its own sentence, and the code some errors carry (error.details.error_code). */
function replyOf(err: InstanceType<typeof Anthropic.APIError>): { message: string; code: string | null } {
  const body = err.error as { error?: { message?: unknown; details?: { error_code?: unknown } } } | undefined;
  const said = body?.error?.message;
  const code = body?.error?.details?.error_code;
  return { message: `${typeof said === 'string' ? said : ''} ${err.message}`, code: typeof code === 'string' ? code : null };
}

/** The API's code for the monthly cap of the account's usage tier: no retry gets past it before the next month. */
const SPEND_CAP_CODE = 'enforced_spend_limit_reached';

/**
 * Whether the API's reply says the account pays for no further call until someone acts on the account, and nothing
 * else. Its credit is used up: HTTP 402, the error type the API gives a billing problem, or its own sentence for an
 * empty balance (which has come with HTTP 400). Or a spending limit is reached: the limit the account's admin set
 * (HTTP 400, whose sentence starts "You have reached your specified API usage limits", or "…specified workspace API
 * usage limits"), or the monthly cap of its usage tier (HTTP 429 with the code enforced_spend_limit_reached, sent with
 * no time to try again at). A refused key (401, 403) and a rate limit (any other 429) are not this: neither credit nor
 * a higher limit would help them.
 */
function saysOutOfCredit(err: InstanceType<typeof Anthropic.APIError>): boolean {
  const status = statusOf(err);
  if (status === 401 || status === 403) return false;
  const said = replyOf(err);
  if (status === 429) return said.code === SPEND_CAP_CODE;
  if (status === 402 || err.type === 'billing_error') return true;
  return status === 400 && /credit balance is too low|You have reached your specified (?:workspace )?API usage limits/i.test(said.message);
}

function toProviderError(task: string, err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.APIConnectionError) {
    return new ProviderError('anthropic', `${task}: connection failed: ${err.message}`, true, { cause: err });
  }
  if (err instanceof Anthropic.APIError) {
    const status = statusOf(err) ?? 0;
    const said = `${task}: HTTP ${status || '?'}${status && !err.status ? ' in mid-answer' : ''}: ${err.message}`;
    // The account has no credit left, or is at a spending limit: carried as status 402 whatever status the reply came
    // with, as every provider does (outOfCredit in types.ts), so a job stops and says so instead of going on without
    // the answer, or asking again for nothing.
    if (saysOutOfCredit(err)) return new ProviderError('anthropic', said, false, { cause: err, status: 402 });
    // 429 rate limit, 529 overloaded, other 5xx: transient. 400/401/403/404/413/422: fix the request or config.
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
    // The reply's status goes with the error (a refused key stays 401 or 403): callers tell failures apart by it.
    return new ProviderError('anthropic', said, retryable, { cause: err, ...(status ? { status } : {}) });
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new ProviderError('anthropic', `${task}: aborted`, false, { cause: err });
  }
  return new ProviderError('anthropic', `${task}: ${err instanceof Error ? err.message : String(err)}`, true, { cause: err });
}
