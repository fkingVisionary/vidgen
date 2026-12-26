import Anthropic from '@anthropic-ai/sdk';
import { estimateCost } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mayMend } from '../mend.ts';
import { ProviderError, isSchemaMismatch, outOfCredit } from '../types.ts';
import { ANTHROPIC_RATES, AnthropicAIProvider, type AnthropicClientLike } from './anthropic.ts';

type Msg = Anthropic.Beta.Messages.BetaMessage;

function message(over: Partial<Msg> & { text?: string } = {}): Msg {
  const { text = 'hello', ...rest } = over;
  return {
    id: 'msg_123',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 's' },
      { type: 'text', text, citations: null },
    ],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 },
    ...rest,
  } as unknown as Msg;
}

function fakeClient(result: Msg | Error) {
  const calls: { params: Record<string, unknown>; options?: { signal?: AbortSignal } }[] = [];
  const client: AnthropicClientLike = {
    beta: {
      messages: {
        stream(params, options) {
          calls.push({ params: params as Record<string, unknown>, options });
          return { finalMessage: async () => (result instanceof Error ? Promise.reject(result) : result) };
        },
      },
    },
  };
  return { client, calls };
}

describe('AnthropicAIProvider', () => {
  it('requires an API key', () => {
    expect(() => new AnthropicAIProvider({ model: 'claude-opus-5-5' })).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('streams a request with effort, a cached system prompt and server-side fallbacks', async () => {
    const f = fakeClient(message());
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: f.client });
    const signal = new AbortController().signal;
    const r = await ai.generateText({
      task: 't',
      system: 'You are a research analyst.',
      cacheSystemPrompt: true,
      messages: [{ role: 'user', content: 'Hi' }],
      effort: 'high',
      maxTokens: 64_000,
      signal,
    });
    expect(r.text).toBe('hello'); // thinking blocks are ignored
    expect(f.calls[0]!.params).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 64_000,
      system: [{ type: 'text', text: 'You are a research analyst.', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'Hi' }],
      output_config: { effort: 'high' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    expect(f.calls[0]!.params).not.toHaveProperty('thinking'); // adaptive by default; disabling is a 400 on Opus 5.5
    expect(f.calls[0]!.options?.signal).toBe(signal);
  });

  it('sends images as base64 image blocks, each after its label, before the text (vision input to structured output)', async () => {
    const f = fakeClient(message({ text: '{"ok":true}' }));
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: f.client });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const r = await ai.generateObject({
      task: 'qa',
      schema: z.object({ ok: z.boolean() }),
      schemaName: 'Qa',
      model: 'claude-haiku-5-5',
      messages: [{ role: 'user', content: 'Judge it.', images: [{ mimeType: 'image/png', data: png, label: 'STYLE ANCHOR' }, { mimeType: 'image/png', data: png }] }],
    });
    expect(r.object).toEqual({ ok: true });
    const params = f.calls[0]!.params as { model: string; messages: { content: unknown }[] };
    expect(params.model).toBe('claude-haiku-5-5');
    expect(params.messages[0]!.content).toEqual([
      { type: 'text', text: 'STYLE ANCHOR' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(png).toString('base64') } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(png).toString('base64') } },
      { type: 'text', text: 'Judge it.' },
    ]);
  });

  it('sends no half of an emoji cut out of a web page, and pictures and whole text as they are (KI-971)', async () => {
    const f = fakeClient(message({ text: '{"ok":true}' }));
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: f.client });
    const [half, rat] = ['\ud83d', '\u{1f400}'];
    const png = new Uint8Array(Array.from({ length: 256 }, (_, i) => i));
    await ai.generateObject({
      task: 'qa',
      schema: z.object({ ok: z.boolean() }),
      schemaName: 'Qa',
      system: `Whole ${rat}, half ${half}`,
      messages: [
        { role: 'user', content: `Title cut ${half} | whole ${rat}` },
        {
          role: 'user',
          content: `Look ${half}`,
          images: [{ mimeType: 'image/png', data: png, label: `Label ${half}` }],
        },
      ],
    });
    const params = f.calls[0]!.params as { system: { text: string }[]; messages: { content: unknown }[] };
    expect(params.system[0]!.text).toBe(`Whole ${rat}, half \ufffd`);
    expect(params.messages[0]!.content).toBe(`Title cut \ufffd | whole ${rat}`);
    expect(params.messages[1]!.content).toEqual([
      { type: 'text', text: 'Label \ufffd' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(png).toString('base64') } },
      { type: 'text', text: 'Look \ufffd' },
    ]);
    // What the service refuses is the lone escape a half becomes in the body.
    expect(JSON.stringify(params)).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
  });

  it('reports token usage, request id and the served model; cost is estimable from the rate card', async () => {
    const f = fakeClient(message({ usage: { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 200_000 } as Msg['usage'] }));
    const r = await new AnthropicAIProvider({ model: 'claude-opus-5-5', client: f.client }).generateText({ task: 't', messages: [{ role: 'user', content: 'x' }] });
    expect(r.meta).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', mock: false, providerRequestId: 'msg_123' });
    expect(r.meta.usage).toEqual([
      { unit: 'INPUT_TOKENS', quantity: 1_000_000 },
      { unit: 'OUTPUT_TOKENS', quantity: 100_000 },
      { unit: 'CACHED_INPUT_TOKENS', quantity: 1_000_000 },
      { unit: 'CACHE_WRITE_TOKENS', quantity: 200_000 },
    ]);
    // $4 input + $2 output + $0.20 cache read + $1 cache write
    expect(estimateCost('anthropic', r.meta.model, r.meta.usage, ANTHROPIC_RATES)).toEqual({ costUsd: 7.2, unpriced: [] });
  });

  it('prices by the model that actually served a fallback, and notes it', async () => {
    const msg = message({ model: 'claude-opus-4-8' });
    (msg.usage as unknown as { iterations: unknown[] }).iterations = [{ type: 'fallback_message' }];
    const r = await new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(msg).client }).generateText({ task: 't', messages: [] });
    expect(r.meta.model).toBe('claude-opus-4-8');
    expect(r.meta.costNote).toMatch(/refusal fallback/);
  });

  it('returns structured output validated by zod and sends a JSON schema', async () => {
    const schema = z.object({ verdict: z.enum(['MYTH', 'ESTABLISHED']), note: z.string() });
    const f = fakeClient(message({ text: '{"verdict":"MYTH","note":"Mackay, 1841"}' }));
    const r = await new AnthropicAIProvider({ model: 'claude-opus-5-5', client: f.client }).generateObject({ task: 'x', schemaName: 'V', schema, messages: [] });
    expect(r.object).toEqual({ verdict: 'MYTH', note: 'Mackay, 1841' });
    const format = (f.calls[0]!.params.output_config as { format: { type: string; schema: { type: string; properties: object } } }).format;
    expect(format.type).toBe('json_schema');
    expect(format.schema.properties).toHaveProperty('verdict');
  });

  it('falls back to schema-in-instructions when the API rejects the schema as too complex, with the same validation', async () => {
    const tooComplex = new Anthropic.BadRequestError(
      400,
      { type: 'error', error: { type: 'invalid_request_error', message: 'The compiled grammar is too large, which would cause performance issues.' } },
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."}}',
      new Headers(),
    );
    const replies: (Msg | Error)[] = [tooComplex, message({ text: 'Here it is:\n```json\n{"verdict":"MYTH","note":"Mackay, 1841"}\n```' })];
    const calls: Record<string, unknown>[] = [];
    const client: AnthropicClientLike = {
      beta: {
        messages: {
          stream(params) {
            calls.push(params as Record<string, unknown>);
            const next = replies.shift()!;
            return { finalMessage: async () => (next instanceof Error ? Promise.reject(next) : next) };
          },
        },
      },
    };
    const schema = z.object({ verdict: z.enum(['MYTH', 'ESTABLISHED']), note: z.string() });
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client });
    const r = await ai.generateObject({ task: 'research.synthesize', schemaName: 'V', schema, system: 'You are an editor.', messages: [{ role: 'user', content: 'go' }], effort: 'high' });
    expect(r.object).toEqual({ verdict: 'MYTH', note: 'Mackay, 1841' });
    expect(calls).toHaveLength(2);
    expect((calls[0]!.output_config as { format?: unknown }).format).toBeDefined();
    expect(calls[1]!.output_config).toEqual({ effort: 'high' }); // no format: unconstrained, same effort
    const system = (calls[1]!.system as { text: string }[])[0]!.text;
    expect(system).toMatch(/^You are an editor\.\n\nOutput format: reply with one JSON object/);
    expect(system).toContain('"verdict"');
    expect(r.meta.costNote).toMatch(/JSON schema given as instructions/);

    // The fallback output is held to the same schema.
    const replies2: (Msg | Error)[] = [tooComplex, message({ text: '{"verdict":"MAYBE","note":"x"}' })];
    const client2: AnthropicClientLike = {
      beta: { messages: { stream: () => { const next = replies2.shift()!; return { finalMessage: async () => (next instanceof Error ? Promise.reject(next) : next) }; } } },
    };
    await expect(new AnthropicAIProvider({ model: 'claude-opus-5-5', client: client2 }).generateObject({ task: 't', schemaName: 'V', schema, messages: [] })).rejects.toThrow(/did not match V/);

    // Other 400s are not retried this way.
    const other = new Anthropic.BadRequestError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }, 'bad', new Headers());
    const f = fakeClient(other);
    await expect(new AnthropicAIProvider({ model: 'claude-opus-5-5', client: f.client }).generateObject({ task: 't', schemaName: 'V', schema, messages: [] })).rejects.toMatchObject({ retryable: false });
    expect(f.calls).toHaveLength(1);
  });

  it('asks with the schema in the instructions at once once the API has refused to compile it, and only that schema (KI-686)', async () => {
    const tooComplex = new Anthropic.BadRequestError(
      400,
      { type: 'error', error: { type: 'invalid_request_error', message: 'The compiled grammar is too large, which would cause performance issues.' } },
      '400 The compiled grammar is too large, which would cause performance issues.',
      new Headers(),
    );
    const replies: (Msg | Error)[] = [tooComplex, message({ text: '{"verdict":"MYTH","note":"a"}' }), message({ text: '```json\n{"verdict":"ESTABLISHED","note":"b"}\n```' }), message({ text: '{"ok":true}' })];
    const calls: Record<string, unknown>[] = [];
    const client: AnthropicClientLike = {
      beta: {
        messages: {
          stream(params) {
            calls.push(params as Record<string, unknown>);
            const next = replies.shift()!;
            return { finalMessage: async () => (next instanceof Error ? Promise.reject(next) : next) };
          },
        },
      },
    };
    const schema = z.object({ verdict: z.enum(['MYTH', 'ESTABLISHED']), note: z.string() });
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client });
    const ask = (s: z.ZodType, content: string) => ai.generateObject({ task: 'research.synthesize', schemaName: 'V', schema: s, system: 'You are an editor.', messages: [{ role: 'user', content }] });
    expect((await ask(schema, 'one')).object).toEqual({ verdict: 'MYTH', note: 'a' });
    expect(calls).toHaveLength(2); // refused, then asked with the schema in the instructions

    // The same schema again (another request): one call, with the schema in the instructions, read as such.
    const second = await ask(schema, 'two');
    expect(second.object).toEqual({ verdict: 'ESTABLISHED', note: 'b' });
    expect(second.meta.costNote).toMatch(/JSON schema given as instructions/);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.output_config).toEqual({});
    expect((calls[2]!.system as { text: string }[])[0]!.text).toContain('<json_schema>');

    // Another schema is still asked with its output format.
    expect((await ask(z.object({ ok: z.boolean() }), 'three')).object).toEqual({ ok: true });
    expect((calls[3]!.output_config as { format?: { type: string } }).format?.type).toBe('json_schema');
  });

  it('clips over-long strings to their schema limits instead of failing the call (KI-597)', async () => {
    const schema = z.object({ shots: z.array(z.object({ key: z.string(), composition: z.string().max(40) })), note: z.string().max(12) });
    const long = 'A wide shot of the courthouse steps at dawn, reporters waiting in the rain';
    const reply = JSON.stringify({ shots: [{ key: 'SH001', composition: 'short' }, { key: 'SH002', composition: long }], note: 'fine' });
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(message({ text: reply })).client });
    const r = await ai.generateObject({ task: 'storyboard.shots', schemaName: 'S', schema, messages: [] });
    const clipped = r.object.shots[1]!.composition;
    expect(clipped.length).toBeLessThanOrEqual(40);
    expect(clipped).toBe('A wide shot of the courthouse steps at…');
    expect(r.object.shots[0]!.composition).toBe('short');
    expect(r.meta.costNote).toMatch(/1 over-long text field\(s\) clipped to their limits \(shots\.1\.composition\)$/);

    // Any other issue still fails the call (and length clipping does not hide it).
    const mixed = JSON.stringify({ shots: [{ key: 7, composition: long }], note: 'fine' });
    const bad = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(message({ text: mixed })).client });
    await expect(bad.generateObject({ task: 't', schemaName: 'S', schema, messages: [] })).rejects.toThrow(/did not match S \(shots\.0\.key: /);
  });

  // KI-998: a schema the service will not hold the answer to. The first call is refused for it, the second is answered.
  const mending = (text: string, schema: z.ZodType, taskName = 'storyboard.shots') => {
    const refusal = 'The compiled grammar is too large, which would cause performance issues.';
    const error = { type: 'error', error: { type: 'invalid_request_error', message: refusal } };
    const replies: (Msg | Error)[] = [new Anthropic.BadRequestError(400, error, `400 ${refusal}`, new Headers()), message({ text })];
    const client: AnthropicClientLike = {
      beta: {
        messages: {
          stream() {
            const next = replies.shift()!;
            return { finalMessage: async () => (next instanceof Error ? Promise.reject(next) : next) };
          },
        },
      },
    };
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client });
    return ai.generateObject({ task: taskName, schemaName: 'S', schema, messages: [] });
  };
  const Claims = z.object({ claims: z.array(z.object({ text: z.string(), kind: z.enum(['FACT', 'IN_DISPUTE']) })), note: z.string() });

  it.each<[name: string, text: string, claims: { text: string; kind: string }[], note: RegExp]>([
    [
      'a quote not escaped',
      '{"claims":[{"text":"The sign read "closed" that day","kind":"FACT"},{"text":"b","kind":"FACT"}],"note":"n"}',
      [{ text: 'The sign read "closed" that day', kind: 'FACT' }, { text: 'b', kind: 'FACT' }],
      /JSON repaired at 2 place\(s\): 2 quote\(s\) not escaped, first fault at character 36 of 107, near: .{60}$/,
    ],
    [
      'a comma after the last claim',
      '{"claims":[{"text":"a","kind":"FACT"},],"note":"n"}',
      [{ text: 'a', kind: 'FACT' }],
      /JSON repaired at 1 place\(s\): 1 comma\(s\) too many, first fault at character 39 of 51, near: /,
    ],
    [
      'a line break in a claim, and a word of the list written another way',
      'Here it is:\n```json\n{"claims":[{"text":"a\nb","kind":"In dispute"}],"note":"n"}\n```',
      [{ text: 'a\nb', kind: 'IN_DISPUTE' }],
      /JSON repaired at 1 place\(s\): 1 raw line break\(s\) .*; 1 word\(s\) matched to their list \(claims\.0\.kind: "In dispute" as IN_DISPUTE\)$/,
    ],
  ])('KI-998: mends %s in a paid answer, and its cost note says what and where', async (_name, text, claims, note) => {
    const r = await mending(text, Claims);
    expect(r.object).toEqual({ claims, note: 'n' });
    expect(r.meta.costNote).toMatch(/JSON schema given as instructions/);
    expect(r.meta.costNote).toMatch(note);
  });

  it('KI-998: an answer that cannot be mended is refused in the words its callers know, with the place, and billed', async () => {
    const cut = `{"claims":[{"text":"${'a'.repeat(300)}","kind":"FACT"},{"text":"b","ki`;
    const err = (await mending(cut, Claims).catch((e: unknown) => e)) as ProviderError;
    expect(err.message).toMatch(/^\[anthropic\] storyboard\.shots: output was not valid JSON \(at character 336 of 336, near: a+","kind":"FACT"\}\)$/);
    expect(err).toMatchObject({ retryable: true, meta: { usage: expect.arrayContaining([{ unit: 'OUTPUT_TOKENS', quantity: 500 }]) } });
    expect(isSchemaMismatch(err)).toBe(true);
    // JSON put right, and still not what was asked for: the error says both.
    const wrong = '{"claims":[{"text":"The "one" there","kind":"RUMOUR"}],"note":"n"}';
    await expect(mending(wrong, Claims)).rejects.toThrow(/output did not match S \(claims\.0\.kind: .*\); JSON repaired at 2 place\(s\)/);
  });

  it('KI-998: a list too long is cut only where its module says so, and a claim is never lost', async () => {
    const Script = z.object({ claims: z.array(z.string()).max(2), notes: z.array(z.string()).max(2) });
    const reply = (over: object) => JSON.stringify({ claims: ['a', 'b'], notes: ['n'], ...over });
    const Marked = mayMend(Script.clone(), { cut: ['notes'] });
    const r = await mending(reply({ notes: ['n', 'm', 'o'] }), Marked);
    expect(r).toMatchObject({ object: { claims: ['a', 'b'], notes: ['n', 'm'] }, meta: { costNote: expect.stringMatching(/; 1 list\(s\) cut to their maximum \(notes: 3 to 2\)$/) } });
    await expect(mending(reply({ claims: ['a', 'b', 'c'] }), Marked)).rejects.toThrow(/did not match S \(claims: /);
    await expect(mending(reply({ notes: ['n', 'm', 'o'] }), Script)).rejects.toThrow(/did not match S \(notes: /);
  });

  it('KI-998: characters the database cannot store are put right in an object and in plain text', async () => {
    const text = '{"claims":[{"text":"V\\u0000e4stberga \\ud83d","kind":"FACT"}],"note":"n"}';
    const r = await mending(text, Claims);
    expect(r.object).toEqual({ claims: [{ text: 'V\u00e4stberga \ufffd', kind: 'FACT' }], note: 'n' });
    expect(r.meta.costNote).toMatch(/; 2 character\(s\) the database cannot store put right \(claims\.0\.text: read as \u00e4 in "V\u00e4stberga", claims\.0\.text: in "stberga \ufffd"\)$/);
    const plain = (text: string) => new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(message({ text })).client }).generateText({ task: 't', messages: [] });
    expect(await plain('V\u0000e4st')).toMatchObject({ text: 'V\u00e4st', meta: { costNote: expect.stringMatching(/; 1 character\(s\) the database cannot store put right \(read as \u00e4 in "V\u00e4st"\)$/) } });
    expect((await plain('V\u00e4st')).meta.costNote).not.toMatch(/character/);
  });

  it('keeps billed usage on errors when output is invalid JSON or fails the schema', async () => {
    const schema = z.object({ n: z.number() });
    const bad = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(message({ text: '{"n":"seven"}' })).client });
    const err = await bad.generateObject({ task: 'x', schemaName: 'N', schema, messages: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ retryable: true });
    expect((err as ProviderError).meta?.usage[0]).toEqual({ unit: 'INPUT_TOKENS', quantity: 1000 });

    const notJson = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(message({ text: 'Sure! Here you go' })).client });
    await expect(notJson.generateObject({ task: 'x', schemaName: 'N', schema, messages: [] })).rejects.toThrow(/not valid JSON/);
  });

  it.each([
    ['refusal', /declined/],
    ['max_tokens', /truncated/],
    ['model_context_window_exceeded', /context window/],
  ] as const)('treats stop_reason=%s as a non-retryable error with usage', async (stop, re) => {
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(message({ stop_reason: stop })).client });
    const err = (await ai.generateText({ task: 't', messages: [] }).catch((e: unknown) => e)) as ProviderError;
    expect(err.message).toMatch(re);
    expect(err.retryable).toBe(false);
    expect(err.meta?.usage.length).toBeGreaterThan(0);
  });

  it.each([
    [new Anthropic.RateLimitError(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 'slow down', new Headers()), true],
    [new Anthropic.InternalServerError(529, { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }, 'busy', new Headers()), true],
    [new Anthropic.AuthenticationError(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } }, 'bad key', new Headers()), false],
    [new Anthropic.BadRequestError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }, 'bad', new Headers()), false],
    [new Anthropic.APIConnectionError({ message: 'socket hang up' }), true],
  ])('classifies %s (retryable=%s)', async (sdkError, retryable) => {
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(sdkError).client });
    await expect(ai.generateText({ task: 't', messages: [] })).rejects.toMatchObject({ retryable });
  });

  // Built as the SDK builds an error from a reply: its status, and the body's error type.
  const reply = (status: number, type: string, text: string, code?: string) =>
    Anthropic.APIError.generate(status, { type: 'error', error: { type, message: text, ...(code ? { details: { error_code: code } } : {}) } }, text, new Headers());
  const failure = async (sdkError: Error) =>
    (await new AnthropicAIProvider({ model: 'claude-opus-5-5', client: fakeClient(sdkError).client }).generateText({ task: 't', messages: [] }).catch((e: unknown) => e)) as ProviderError;

  it.each([
    ['HTTP 402', reply(402, 'billing_error', 'There is a problem with your billing')],
    ['a billing error under another status', reply(400, 'billing_error', 'There is a problem with your billing')],
    ["the API's sentence for an empty balance (HTTP 400)", reply(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.')],
    // A spending limit: nothing more is answered until the limit is raised or its month ends, so it is the same stop.
    ["the limit the account's admin set (HTTP 400)", reply(400, 'invalid_request_error', 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.')],
    ["the limit set for a workspace (HTTP 400)", reply(400, 'invalid_request_error', 'You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.')],
    ["the monthly cap of the usage tier (HTTP 429 with its code)", reply(429, 'rate_limit_error', 'You have reached your API usage limits: your organization has crossed its monthly API usage threshold.', 'enforced_spend_limit_reached')],
  ])('carries a reply that says the account has no credit left, or is at a spending limit, as status 402, not worth asking again: %s', async (_name, sdkError) => {
    const err = await failure(sdkError);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ status: 402, retryable: false });
    expect(outOfCredit(err)).toBe(true);
  });

  it.each([
    ['a refused key', reply(401, 'authentication_error', 'invalid x-api-key'), 401, false],
    ['a key without permission', reply(403, 'permission_error', 'Your API key does not have permission to use the specified resource'), 403, false],
    // A key refused with words about credit is still a refused key; a rate limit is worth asking again, whatever its
    // words or its code: only the code of the monthly cap is the stop.
    ['a refused key whose words mention credit', reply(403, 'permission_error', 'Your credit balance is too low to access the Anthropic API'), 403, false],
    ['a rate limit whose words mention a spend limit', reply(429, 'rate_limit_error', 'This request would exceed your spend limit'), 429, true],
    ['a rate limit with another code', reply(429, 'rate_limit_error', 'This request would exceed your ramp limit', 'ramp_limit_exceeded'), 429, true],
    ['a rate limit whose words are the monthly cap\'s, without its code', reply(429, 'rate_limit_error', 'You have reached your API usage limits'), 429, true],
    ['a bad request', reply(400, 'invalid_request_error', 'messages: at least one message is required'), 400, false],
    ['an overloaded service', reply(529, 'overloaded_error', 'Overloaded'), 529, true],
  ])('carries the status of %s and does not call it out of credit', async (_name, sdkError, status, retryable) => {
    const err = await failure(sdkError);
    expect(err).toMatchObject({ status, retryable });
    expect(outOfCredit(err)).toBe(false);
  });

  // KI-971: an error sent once the answer has begun comes from a stream opened with HTTP 200, so the SDK builds it with
  // its type and no status (core/streaming), and does not ask again by itself.
  const inAnswer = (type: Anthropic.ErrorType, text: string, code?: string) => {
    const { error } = reply(400, type, text, code);
    return new Anthropic.APIError(undefined, error, undefined, new Headers(), type);
  };

  it.each([
    ['an overloaded service', inAnswer('overloaded_error', 'Overloaded'), 529, true],
    ['a fault of the service', inAnswer('api_error', 'Internal server error'), 500, true],
    ['a rate limit', inAnswer('rate_limit_error', 'slow down'), 429, true],
    ['a time-out', inAnswer('timeout_error', 'Request timed out'), 504, true],
    ['a bad request', inAnswer('invalid_request_error', 'bad'), 400, false],
    ['a refused key', inAnswer('authentication_error', 'invalid x-api-key'), 401, false],
  ])('tells %s by its type when it comes in mid-answer (KI-971)', async (_name, sdkError, status, retryable) => {
    const err = await failure(sdkError);
    expect(err).toMatchObject({ status, retryable });
    expect(err.message).toContain(`HTTP ${status} in mid-answer`);
    expect(outOfCredit(err)).toBe(false);
  });

  it.each([
    ['a billing error', inAnswer('billing_error', 'There is a problem with your billing')],
    ['an empty balance', inAnswer('invalid_request_error', 'Your credit balance is too low.')],
    ['the monthly cap', inAnswer('rate_limit_error', 'over the monthly threshold', 'enforced_spend_limit_reached')],
  ])('still stops for the account when %s comes in the middle of the answer', async (_name, sdkError) => {
    expect(await failure(sdkError)).toMatchObject({ status: 402, retryable: false });
  });

  it('asks again for an answer the overloaded service broke off, as the SDK itself reports one (KI-971)', async () => {
    // The real SDK over a transport of our own: no request leaves the machine.
    const events = [
      ['message_start', { type: 'message_start', message: message({ content: [], stop_reason: null }) }],
      ['error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }],
    ];
    const body = events.map(([name, data]) => `event: ${name as string}\ndata: ${JSON.stringify(data)}\n\n`).join('');
    let calls = 0;
    const client = new Anthropic({
      apiKey: 'test-key',
      maxRetries: 2,
      fetch: async () => {
        calls++;
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      },
    }) as unknown as AnthropicClientLike;
    const ai = new AnthropicAIProvider({ model: 'claude-opus-5-5', client });
    const err = await ai.generateText({ task: 't', messages: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ status: 529, retryable: true });
    expect(calls).toBe(1); // the SDK does not ask again for it: the caller has to
  });

  it('carries no status when no reply arrived', async () => {
    expect((await failure(new Anthropic.APIConnectionError({ message: 'socket hang up' }))).status).toBeUndefined();
    expect((await failure(new Anthropic.APIUserAbortError())).status).toBeUndefined();
  });
});
