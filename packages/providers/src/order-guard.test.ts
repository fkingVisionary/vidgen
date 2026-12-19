import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ALL_MOCK, AnthropicAIProvider, createProviders, ElevenLabsMusicProvider, ElevenLabsVoiceProvider,
  OrderSpendError, requireOrderGuardFor, RunwareImageProvider, TavilyResearchProvider, withOrderGuard,
  type AnthropicClientLike, type CallMeta, type OrderGuard, type OrderSpendRequest,
} from './index.ts';

const model = 'claude-opus-5-5';
const prompt = { task: 'sample', messages: [{ role: 'user' as const, content: 'private text' }], maxTokens: 300 };
const image = { prompt: 'private text', width: 1024, height: 1024, seed: 1 };
const speech = { text: 'hello', language: 'en', settings: { voiceId: 'test', model: 'eleven_v4' } };
const voice = (fetch: typeof globalThis.fetch) => new ElevenLabsVoiceProvider({ apiKey: 'test', model: 'eleven_v4', outputFormat: 'mp3_44100_128', fetch, sleep: async () => {} });
const research = (fetch: typeof globalThis.fetch) => new TavilyResearchProvider({ apiKey: 'test', usdPerCredit: 0.008, fetch });
const client = (stream: ReturnType<typeof vi.fn>, create = vi.fn()) => new AnthropicAIProvider({
  model, client: { beta: { messages: { stream, batches: { create } } } } as unknown as AnthropicClientLike,
});

function recorder() {
  const requests: OrderSpendRequest[] = [];
  const settled: CallMeta[] = [];
  const guard: OrderGuard = async request => {
    requests.push(request);
    return async meta => { settled.push(meta); };
  };
  return { requests, settled, guard };
}

describe('Order spend guard with fake transports', () => {
  it('reserves a full context and requested output before streaming once, bypassing fallback and automatic retries', async () => {
    const r = recorder();
    const stream = vi.fn(() => {
      expect(r.requests).toEqual([{ operation: 'messages', service: 'anthropic', model, units: 1_000_000, outputUnits: 300, maxCostMicros: 5_006_000 }]);
      return { finalMessage: async () => ({ id: 'msg', model, content: [{ type: 'text', text: 'yes' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 1 } }) };
    });
    await withOrderGuard(r.guard, () => client(stream).generateText(prompt));
    expect(stream).toHaveBeenCalledWith(expect.not.objectContaining({ fallbacks: 'default' }), { maxRetries: 0, fetchOptions: { redirect: 'error' } });
    expect(r.settled).toHaveLength(1);
  });

  it('never submits a cached batch and refuses unscoped spend on a dedicated provider set', async () => {
    const create = vi.fn();
    const stream = vi.fn();
    const ai = client(stream, create);
    const cached = ai.batch!;
    const fetch = vi.fn();
    const providers = requireOrderGuardFor({ ...createProviders(ALL_MOCK), ai, voice: voice(fetch), research: research(fetch) });
    expect(ai.batch).toBeUndefined();
    await expect(cached.submit([])).rejects.toThrow(OrderSpendError);
    await expect(ai.generateText(prompt)).rejects.toThrow(OrderSpendError);
    await expect(providers.voice.generateNarration(speech)).rejects.toThrow(OrderSpendError);
    await expect(providers.research.search({ query: 'query' })).rejects.toThrow(OrderSpendError);
    expect(create).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses unknown models, unbounded pricing tiers, compute-priced images and invalid limits', async () => {
    const f = vi.fn();
    const ai = client(f);
    const paint = new RunwareImageProvider({ apiKey: 'test', fetch: f });
    const r = recorder();
    for (const id of ['unknown', 'claude-haiku-5-5', '__proto__']) {
      await expect(withOrderGuard(r.guard, () => ai.generateText({ ...prompt, model: id }))).rejects.toThrow(OrderSpendError);
    }
    await expect(withOrderGuard(r.guard, () => ai.generateText({ ...prompt, maxTokens: -1 }))).rejects.toThrow(OrderSpendError);
    await expect(withOrderGuard(r.guard, () => paint.generate({ ...image, model: 'bfl:flux@3-image-klein' }))).rejects.toThrow(OrderSpendError);
    await expect(withOrderGuard(r.guard, () => paint.generate({ ...image, model: 'unknown' }))).rejects.toThrow(OrderSpendError);
    expect(r.requests).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });

  it('prices credits for all requested extraction groups and keeps simultaneous order scopes separate', async () => {
    const a = recorder();
    const b = recorder();
    const tavily = research(async () => Response.json({ results: [], usage: { credits: 1 } }));
    await Promise.all([
      withOrderGuard(a.guard, () => tavily.fetchDocuments(Array(6).fill('https://example.invalid'))),
      withOrderGuard(b.guard, () => tavily.search({ query: 'private text', depth: 'basic' })),
    ]);
    expect(a.requests).toEqual([{ service: 'tavily', operation: 'extract', model: 'extract:advanced', units: 4, maxCostMicros: 32_000 }]);
    expect(b.requests).toEqual([{ service: 'tavily', operation: 'search', model: 'search:basic', units: 1, maxCostMicros: 8000 }]);
    expect(a.settled[0]).toMatchObject({ model: 'extract:advanced', usageSource: 'REPORTED' });
    expect(b.settled[0]).toMatchObject({ model: 'search:basic' });
  });

  it('denies every generation operation before egress and only supplies bounded, non-sensitive quantities', async () => {
    const fetch = vi.fn();
    const v = voice(fetch);
    const m = new ElevenLabsMusicProvider({ apiKey: 'test', fetch });
    const paint = new RunwareImageProvider({ apiKey: 'test', fetch });
    const denied = vi.fn(async (_: OrderSpendRequest) => { throw new OrderSpendError('denied'); });
    const calls: (() => Promise<unknown>)[] = [
      () => v.generateNarration(speech),
      () => v.soundEffect({ description: 'private text', seconds: 2.56, loop: false }),
      () => m.compose({ prompt: 'private text', lengthMs: 3001, instrumental: true }),
      () => paint.generate({ ...image, model: 'bytedance:seedream@5.5', referenceImages: ['https://example.invalid'] }),
      () => research(fetch).search({ query: 'private text' }),
      () => client(fetch).generateObject({ ...prompt, schemaName: 'answer', schema: z.object({ answer: z.string() }) }),
    ];
    for (const call of calls) await expect(withOrderGuard(denied, call)).rejects.toThrow('denied');
    expect(denied.mock.calls.map(([q]) => [q.operation, q.maxCostMicros])).toEqual([
      ['speech', 400], ['sound', 5120], ['music', 7503], ['image', 87000], ['search', 16_000], ['messages', 5_006_000],
    ]);
    expect(JSON.stringify(denied.mock.calls)).not.toMatch(/private text|example.invalid|hello/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed if settlement fails, even if a stage tries to convert it into a retryable error', async () => {
    const fetch = vi.fn(async () => Response.json({ results: [], usage: { credits: 1 } }));
    const guard: OrderGuard = async () => async () => { throw new Error('settlement unavailable'); };
    await expect(withOrderGuard(guard, async () => {
      try {
        await research(fetch).search({ query: 'test' });
      } catch {
        throw new Error('stage would retry');
      }
    })).rejects.toMatchObject({ retryable: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not authorize delayed jobs inherited from an order after its scope finishes', async () => {
    const r = recorder();
    const fetch = vi.fn();
    let proceed!: () => void;
    const resume = new Promise<void>(resolve => { proceed = resolve; });
    let detached!: Promise<unknown>;
    await withOrderGuard(r.guard, async () => {
      detached = resume.then(() => research(fetch).search({ query: 'test' }));
    });
    proceed();
    await expect(detached).rejects.toThrow(OrderSpendError);
    expect(r.requests).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps uncertain reservations and suppresses retries even when a stage catches the failure', async () => {
    const fetch = vi.fn(async () => { throw new Error('connection lost'); });
    const r = recorder();
    const paint = new RunwareImageProvider({ apiKey: 'test', fetch });
    const v = voice(fetch);
    for (const call of [() => paint.generate(image), () => v.generateNarration(speech)]) {
      await expect(withOrderGuard(r.guard, async () => {
        await call().catch(() => {});
        await call().catch(() => {});
      })).rejects.toMatchObject({ retryable: false });
    }
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(r.requests.map(r => r.operation)).toEqual(['image', 'speech']);
    expect(r.settled).toEqual([]);
  });
});
