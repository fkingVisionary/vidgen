import type { AIBatchAnswer, AIBatchExpectation, AIBatchRequest, AIBatchService, AIProvider, ObjectGenerationRequest } from '../ai.ts';
import { ProviderError } from '../types.ts';

export interface SimulatedBatchOptions {
  /** Requests the batch leaves unanswered: errored, or cancelled when the batch was cancelled. */
  unanswered?: (customId: string, request: ObjectGenerationRequest<unknown>) => boolean;
  /** The batch never ends by itself, only once cancelled; it then answers only what `unanswered` spares (nothing without it). */
  neverEnds?: boolean;
  /** Polls that find the batch still running before it ends (default 0: ended at the first poll). */
  pollsBeforeEnd?: number;
  /** A batch answer's price as a share of the normal price (default 0.5). */
  priceFactor?: number;
  /** `submit` throws this (the service refused the batch, or could not be reached). */
  failSubmit?: Error;
  /**
   * Requests the service refuses the first time they are sent, as worth sending again (`resend`, with this note): as
   * the real service refuses a JSON schema it will not enforce until the provider gives it in the instructions. Sent
   * again (in any later batch), they are answered.
   */
  refuseFirst?: (customId: string, request: ObjectGenerationRequest<unknown>) => string | undefined;
  /** With `refuseFirst`: refused every time they are sent, not only the first. */
  refuseAlways?: boolean;
}

interface SimulatedBatch {
  id: string;
  requests: AIBatchRequest[];
  polls: number;
  cancelled: boolean;
  answers?: Map<string, AIBatchAnswer>;
}

/**
 * A batch service for tests, answering through any AI provider's `generateObject` (each answer at the batch price).
 * It can leave chosen requests unanswered, or never end until it is cancelled. Batches live in the instance, so a
 * job that stops and resumes finds its batch where it left it.
 */
export class SimulatedAIBatch implements AIBatchService {
  readonly priceFactor: number;
  readonly batches = new Map<string, SimulatedBatch>();
  /** Every call, in order. */
  readonly calls: { op: 'submit' | 'poll' | 'cancel' | 'results'; batchId: string }[] = [];
  private seq = 0;
  /** Custom ids `refuseFirst` has refused once. */
  private readonly refused = new Set<string>();

  constructor(
    private readonly ai: AIProvider,
    private readonly opts: SimulatedBatchOptions = {},
  ) {
    this.priceFactor = opts.priceFactor ?? 0.5;
  }

  /** How many batches were submitted. */
  get submitted(): number {
    return this.calls.filter((c) => c.op === 'submit').length;
  }

  async submit(requests: readonly AIBatchRequest[], signal?: AbortSignal): Promise<{ batchId: string }> {
    signal?.throwIfAborted();
    if (this.opts.failSubmit) throw this.opts.failSubmit;
    const ids = new Set(requests.map((r) => r.customId));
    if (requests.length === 0 || ids.size !== requests.length) throw new ProviderError('simulated-batch', 'batch: no requests, or a custom id used twice', false);
    const id = `simbatch_${++this.seq}`;
    this.batches.set(id, { id, requests: [...requests], polls: 0, cancelled: false });
    this.calls.push({ op: 'submit', batchId: id });
    return { batchId: id };
  }

  async poll(batchId: string, signal?: AbortSignal): Promise<{ ended: boolean }> {
    signal?.throwIfAborted();
    const batch = this.get(batchId);
    this.calls.push({ op: 'poll', batchId });
    batch.polls++;
    return { ended: this.ended(batch) };
  }

  async cancel(batchId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    this.calls.push({ op: 'cancel', batchId });
    this.get(batchId).cancelled = true;
  }

  async results(batchId: string, expected: ReadonlyMap<string, AIBatchExpectation>, signal?: AbortSignal): Promise<Map<string, AIBatchAnswer>> {
    signal?.throwIfAborted();
    const batch = this.get(batchId);
    this.calls.push({ op: 'results', batchId });
    if (!this.ended(batch)) throw new ProviderError('simulated-batch', `batch ${batchId} has not ended`, false);
    // Answered once, as the service does: reading the results again returns the same answers.
    if (!batch.answers) {
      batch.answers = new Map();
      for (const { customId, request } of batch.requests) batch.answers.set(customId, await this.answer(batch, customId, request));
    }
    const out = new Map<string, AIBatchAnswer>();
    for (const [customId, answer] of batch.answers) {
      const want = expected.get(customId);
      if (!want) continue;
      if (!answer.answered) out.set(customId, answer);
      else {
        // Checked against what the caller expects, as the real service checks each answer.
        const parsed = want.schema.safeParse(answer.object);
        out.set(customId, parsed.success ? { ...answer, object: parsed.data } : { answered: false, reason: `${want.task}: output did not match ${want.schemaName}`, meta: answer.meta });
      }
    }
    return out;
  }

  private async answer(batch: SimulatedBatch, customId: string, request: ObjectGenerationRequest<unknown>): Promise<AIBatchAnswer> {
    const note = this.opts.refuseFirst?.(customId, request);
    if (note !== undefined && (this.opts.refuseAlways === true || !this.refused.has(customId))) {
      this.refused.add(customId);
      return { answered: false, reason: `${request.task}: errored in the batch (refused as sent)`, resend: note };
    }
    const leave = this.opts.unanswered ? this.opts.unanswered(customId, request) : batch.cancelled && this.opts.neverEnds === true;
    if (leave) return { answered: false, reason: `${request.task}: ${batch.cancelled ? 'cancelled' : 'errored'} in the batch before it was answered` };
    try {
      // A batch request carries no signal: the job that sent it may have stopped since.
      const r = await this.ai.generateObject({ ...request, signal: undefined });
      return { answered: true, object: r.object, meta: { ...r.meta, priceFactor: this.priceFactor } };
    } catch (err) {
      const meta = err instanceof ProviderError && err.meta ? { ...err.meta, priceFactor: this.priceFactor } : undefined;
      return { answered: false, reason: err instanceof Error ? err.message : String(err), ...(meta ? { meta } : {}) };
    }
  }

  private ended(batch: SimulatedBatch): boolean {
    return batch.cancelled || (!this.opts.neverEnds && batch.polls > (this.opts.pollsBeforeEnd ?? 0));
  }

  private get(batchId: string): SimulatedBatch {
    const batch = this.batches.get(batchId);
    if (!batch) throw new ProviderError('simulated-batch', `no batch ${batchId}`, false);
    return batch;
  }
}

/** Gives `ai` a simulated batch service (the same instance, so its call counts and prompts stay where tests read them). */
export function withSimulatedBatch<P extends AIProvider>(ai: P, opts: SimulatedBatchOptions = {}): P & { readonly batch: SimulatedAIBatch } {
  const batch = new SimulatedAIBatch(ai, opts);
  Object.defineProperty(ai, 'batch', { value: batch, configurable: true, enumerable: false, writable: false });
  return ai as P & { readonly batch: SimulatedAIBatch };
}
