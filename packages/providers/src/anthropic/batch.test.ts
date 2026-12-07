import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AIBatchAnswer, AIBatchExpectation, ObjectGenerationRequest } from '../ai.ts';
import { ProviderError } from '../types.ts';
import { AnthropicAIProvider, type AnthropicBatchesLike, type AnthropicClientLike } from './anthropic.ts';

/**
 * The Anthropic provider's batch service (SW-044) against a fake SDK client: what it sends, how it reads the results
 * back by custom id, and that each answer passes or fails exactly as the same reply to `generateObject` would.
 */

type Msg = Anthropic.Beta.Messages.BetaMessage;
type Line = Anthropic.Beta.Messages.BetaMessageBatchIndividualResponse;

const MODEL = 'house-model-9';

function reply(text: string, over: Partial<Msg> = {}): Msg {
  return {
    id: `msg_${text.length}`,
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [
      { type: 'thinking', thinking: '', signature: 's' },
      { type: 'text', text, citations: null },
    ],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 },
    ...over,
  } as unknown as Msg;
}

/** A client with the batch calls (answering with `lines`) and a stream that answers every direct call with `direct`. */
function fakeClient(lines: Line[] = [], direct?: Msg) {
  const created: { params: { requests: { custom_id: string; params: Record<string, unknown> }[] }; options?: { signal?: AbortSignal } }[] = [];
  const streamed: Record<string, unknown>[] = [];
  const calls: string[] = [];
  const state = { status: 'in_progress' };
  const batches: AnthropicBatchesLike = {
    async create(params, options) {
      created.push({ params, ...(options ? { options } : {}) });
      return { id: 'msgbatch_test_1' };
    },
    async retrieve(id) {
      calls.push(`retrieve ${id}`);
      return { id, processing_status: state.status };
    },
    async cancel(id) {
      calls.push(`cancel ${id}`);
      return { id, processing_status: 'canceling' };
    },
    async results(id) {
      calls.push(`results ${id}`);
      return (async function* () {
        yield* lines;
      })();
    },
  };
  const client: AnthropicClientLike = {
    beta: {
      messages: {
        stream(params) {
          streamed.push(params as Record<string, unknown>);
          return { finalMessage: async () => direct ?? reply('{}') };
        },
        batches,
      },
    },
  };
  return { client, created, streamed, calls, state };
}

const Verdict = z.object({ verdict: z.enum(['yes', 'no']), reason: z.string().max(24) });
const request = (n: number, over: Partial<ObjectGenerationRequest<z.infer<typeof Verdict>>> = {}): ObjectGenerationRequest<z.infer<typeof Verdict>> => ({
  task: 'test.judge',
  schema: Verdict,
  schemaName: 'Verdict',
  system: 'Judge the case.',
  cacheSystemPrompt: true,
  messages: [{ role: 'user', content: `case ${n}` }],
  effort: 'low',
  maxTokens: 2_000,
  ...over,
});
const expected = (ids: string[]): Map<string, AIBatchExpectation> => new Map(ids.map((id) => [id, { task: 'test.judge', schema: Verdict, schemaName: 'Verdict', maxTokens: 2_000 }]));

const succeeded = (customId: string, message: Msg): Line => ({ custom_id: customId, result: { type: 'succeeded', message } });

describe('AnthropicAIProvider: the batch service', () => {
  it('is there unless the options turn it off, and only on a client that has the batch calls', () => {
    const on = new AnthropicAIProvider({ model: MODEL, client: fakeClient().client });
    expect(on.batch?.priceFactor).toBe(0.5);
    expect(new AnthropicAIProvider({ model: MODEL, client: fakeClient().client, batch: true }).batch).toBeDefined();
    expect(new AnthropicAIProvider({ model: MODEL, client: fakeClient().client, batch: false }).batch).toBeUndefined();
    const streamOnly: AnthropicClientLike = { beta: { messages: { stream: () => ({ finalMessage: async () => reply('{}') }) } } };
    expect(new AnthropicAIProvider({ model: MODEL, client: streamOnly }).batch).toBeUndefined();
  });

  it('sends each request with the parameters of a direct call, not streamed and without the refusal fallback', async () => {
    const f = fakeClient([], reply('{"verdict":"yes","reason":"fine"}'));
    const ai = new AnthropicAIProvider({ model: MODEL, client: f.client });
    await ai.generateObject(request(1));
    const { batchId } = await ai.batch!.submit([
      { customId: 'case-1', request: request(1, { signal: new AbortController().signal }) },
      { customId: 'case_2', request: request(2, { model: 'other-model-3', cacheSystemPrompt: false, effort: 'high' }) },
    ]);
    expect(batchId).toBe('msgbatch_test_1');
    const [first, second] = f.created[0]!.params.requests;
    const { betas, fallbacks, ...direct } = f.streamed[0]!;
    expect([betas, fallbacks]).toEqual([['server-side-fallback-2026-07-01'], 'default']);
    expect(first).toEqual({ custom_id: 'case-1', params: direct });
    expect(first!.params).toMatchObject({ model: MODEL, max_tokens: 2_000, system: [{ type: 'text', text: 'Judge the case.', cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: 'case 1' }], output_config: { effort: 'low', format: { type: 'json_schema' } } });
    expect(first!.params).not.toHaveProperty('stream');
    expect(second).toMatchObject({ custom_id: 'case_2', params: { model: 'other-model-3', system: [{ type: 'text', text: 'Judge the case.' }], output_config: { effort: 'high' } } });
    expect((second!.params.system as Record<string, unknown>[])[0]).not.toHaveProperty('cache_control');
    expect(f.created[0]!.options).toBeUndefined();
  });

  it('refuses custom ids the service would refuse, before sending anything', async () => {
    const f = fakeClient();
    const batch = new AnthropicAIProvider({ model: MODEL, client: f.client }).batch!;
    for (const ids of [['has space'], ['x'.repeat(65)], [''], ['dup', 'dup']]) {
      const err = await batch.submit(ids.map((customId, n) => ({ customId, request: request(n) }))).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect(err).toMatchObject({ retryable: false });
    }
    await expect(batch.submit([])).rejects.toThrow(/no requests/);
    expect(f.created).toEqual([]);
  });

  it('says a batch has ended only once the service says so, and cancels it on request', async () => {
    const f = fakeClient();
    const batch = new AnthropicAIProvider({ model: MODEL, client: f.client }).batch!;
    expect(await batch.poll('msgbatch_test_1')).toEqual({ ended: false });
    f.state.status = 'canceling';
    expect(await batch.poll('msgbatch_test_1')).toEqual({ ended: false });
    await batch.cancel('msgbatch_test_1');
    f.state.status = 'ended';
    expect(await batch.poll('msgbatch_test_1')).toEqual({ ended: true });
    expect(f.calls).toEqual(['retrieve msgbatch_test_1', 'retrieve msgbatch_test_1', 'cancel msgbatch_test_1', 'retrieve msgbatch_test_1']);
  });

  it('reads the results by custom id, in any order, each validated as a direct call validates it and priced at half', async () => {
    const replies: Record<string, Msg> = {
      good: reply('{"verdict":"yes","reason":"the ledger agrees"}'),
      long: reply('{"verdict":"no","reason":"the dates in the letters do not agree at all"}'),
      notJson: reply('Sure! Here it is'),
      mismatch: reply('{"verdict":"maybe","reason":"unsure"}'),
      truncated: reply('{"verdict":"ye', { stop_reason: 'max_tokens' }),
      refused: reply('', { stop_reason: 'refusal' }),
    };
    const lines: Line[] = [
      succeeded('mismatch', replies.mismatch!),
      { custom_id: 'errored', result: { type: 'errored', error: { type: 'error', request_id: null, error: { type: 'overloaded_error', message: 'busy' } } } },
      succeeded('good', replies.good!),
      { custom_id: 'cancelled', result: { type: 'canceled' } },
      succeeded('truncated', replies.truncated!),
      succeeded('notJson', replies.notJson!),
      { custom_id: 'expired', result: { type: 'expired' } },
      succeeded('long', replies.long!),
      succeeded('refused', replies.refused!),
      succeeded('not-ours', replies.good!),
    ];
    const batch = new AnthropicAIProvider({ model: MODEL, client: fakeClient(lines).client }).batch!;
    const answers = await batch.results('msgbatch_test_1', expected([...Object.keys(replies), 'errored', 'cancelled', 'expired', 'never-reported']));

    expect([...answers.keys()].sort()).toEqual(['cancelled', 'errored', 'expired', 'good', 'long', 'mismatch', 'notJson', 'refused', 'truncated']);
    expect(answers.get('good')).toEqual({
      answered: true,
      object: { verdict: 'yes', reason: 'the ledger agrees' },
      meta: {
        provider: 'anthropic',
        model: MODEL,
        mock: false,
        usage: [
          { unit: 'INPUT_TOKENS', quantity: 1200 },
          { unit: 'OUTPUT_TOKENS', quantity: 300 },
          { unit: 'CACHED_INPUT_TOKENS', quantity: 800 },
        ],
        providerRequestId: replies.good!.id,
        costNote: `Estimated from token usage × list price for ${MODEL}`,
        priceFactor: 0.5,
      },
    });
    expect(answers.get('long')).toMatchObject({ answered: true, object: { verdict: 'no' }, meta: { costNote: expect.stringMatching(/1 over-long text field\(s\) clipped to their limits$/), priceFactor: 0.5 } });
    expect(answers.get('errored')).toEqual({ answered: false, reason: '[anthropic] test.judge: errored in the batch (overloaded_error: busy)' });
    expect(answers.get('cancelled')).toEqual({ answered: false, reason: '[anthropic] test.judge: cancelled in the batch before it was answered' });
    expect(answers.get('expired')).toEqual({ answered: false, reason: '[anthropic] test.judge: expired in the batch before it was answered' });

    // Every reply that came back passes or fails exactly as the same reply to a direct call; a billed one keeps its usage.
    for (const [id, msg] of Object.entries(replies)) {
      const direct = new AnthropicAIProvider({ model: MODEL, client: fakeClient([], msg).client });
      const outcome = await direct.generateObject(request(0)).then(
        (r) => ({ answered: true, object: r.object, note: r.meta.costNote }),
        (e: ProviderError) => ({ answered: false, reason: e.message, usage: e.meta?.usage }),
      );
      const answer = answers.get(id) as AIBatchAnswer;
      if (answer.answered) expect(outcome).toEqual({ answered: true, object: answer.object, note: answer.meta.costNote });
      else expect(outcome).toEqual({ answered: false, reason: answer.reason, usage: answer.meta?.usage });
      if (!answer.answered) expect(answer.meta).toMatchObject({ priceFactor: 0.5, usage: expect.arrayContaining([{ unit: 'OUTPUT_TOKENS', quantity: 300 }]) });
    }
    expect((answers.get('truncated') as { reason: string }).reason).toBe('[anthropic] test.judge: output truncated at max_tokens=2000');
    expect((answers.get('refused') as { reason: string }).reason).toMatch(/declined \(refusal\)/);
  });

  it('turns a failure of the service itself into a ProviderError that says whether trying again may help', async () => {
    const f = fakeClient();
    f.client.beta.messages.batches!.create = async () => {
      throw new Anthropic.InternalServerError(529, { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }, 'busy', new Headers());
    };
    f.client.beta.messages.batches!.results = async () => {
      throw new Anthropic.NotFoundError(404, { type: 'error', error: { type: 'not_found_error', message: 'no such batch' } }, 'no such batch', new Headers());
    };
    const batch = new AnthropicAIProvider({ model: MODEL, client: f.client }).batch!;
    await expect(batch.submit([{ customId: 'a', request: request(1) }])).rejects.toMatchObject({ retryable: true, message: expect.stringMatching(/^\[anthropic\] batch: HTTP 529/) });
    await expect(batch.results('msgbatch_gone', expected(['a']))).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/^\[anthropic\] batch: HTTP 404/) });
  });
});
