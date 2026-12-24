import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProviderError, isOutputCutOff } from '../types.ts';
import { AnthropicAIProvider, type AnthropicClientLike } from './anthropic.ts';

/** An answer cut off at the output limit is known by the words this provider fails it with (NS-6, isOutputCutOff). */
describe('an answer cut off at the output limit', () => {
  it('is known by the words the provider fails it with, and by nothing else', async () => {
    const reply = (over: Record<string, unknown>) => ({ id: 'msg_1', type: 'message', role: 'assistant', model: 'a-model', content: [{ type: 'text', text: '{"n":', citations: null }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...over });
    const client = (message: unknown): AnthropicClientLike => ({ beta: { messages: { stream: () => ({ finalMessage: async () => message }) } } }) as unknown as AnthropicClientLike;
    const ask = (message: unknown) => new AnthropicAIProvider({ model: 'a-model', client: client(message) }).generateObject({ task: 'test.plan', schemaName: 'N', schema: z.object({ n: z.number() }), messages: [], maxTokens: 64_000 }).catch((e: unknown) => e);
    const cut = await ask(reply({ stop_reason: 'max_tokens' }));
    expect(cut).toBeInstanceOf(ProviderError);
    expect((cut as ProviderError).message).toBe('[anthropic] test.plan: output truncated at max_tokens=64000');
    expect(isOutputCutOff(cut)).toBe(true);
    // An answer that is whole but wrong, a refusal, and an error of another kind are not cut-offs: they fail as before.
    expect(isOutputCutOff(await ask(reply({ content: [{ type: 'text', text: '{"n":"seven"}', citations: null }] })))).toBe(false);
    expect(isOutputCutOff(await ask(reply({ stop_reason: 'refusal' })))).toBe(false);
    expect(isOutputCutOff(new Error('test.plan: output truncated at max_tokens=64000'))).toBe(false);
  });
});
