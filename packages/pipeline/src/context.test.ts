import type { Database, Job, LanguageVersion, Project } from '@docengine/database';
import { ElevenLabsVoiceProvider, ProviderError, type ProviderSet } from '@docengine/providers';
import { describe, expect, it, vi } from 'vitest';
import { createStageContext, priceCall } from './context.ts';
import { silentLogger } from './logger.ts';

/**
 * The provider_calls ledger as callProvider writes it, against the real
 * ElevenLabs provider on a fake endpoint and a ledger that only records
 * (no database, no network, no key).
 */

/** Two MPEG-1 layer III frames (128 kbps, 44.1 kHz). */
const MP3 = (() => {
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  const out = new Uint8Array(834);
  out.set(frame, 0);
  out.set(frame, 417);
  return Buffer.from(out).toString('base64');
})();

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** 184 characters: at eleven_v4's list price ($0.08 per 1,000) they cost $0.01472. */
const LINE = 'In the winter of 1636, a single tulip bulb could change hands several times in one day, each buyer certain that the next would pay more. Nobody at the table had seen the flower itself.';

function setup(responses: Response[]) {
  const rows: Record<string, unknown>[] = [];
  const db = {
    providerCall: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        rows.push({ ...data });
        return { id: `call-${rows.length}` };
      },
      update: async ({ data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(rows.at(-1)!, data),
    },
  } as unknown as Database;
  const voice = new ElevenLabsVoiceProvider({ apiKey: 'test-key', model: 'eleven_v4', outputFormat: 'mp3_44100_128', fetch: async () => responses.shift()!, sleep: async () => undefined });
  const ctx = createStageContext({
    job: { id: 'job-1', projectId: 'project-1', languageVersionId: 'lv-1' } as Job,
    project: { id: 'project-1' } as Project,
    languageVersion: { id: 'lv-1' } as LanguageVersion,
    db,
    providers: { voice } as unknown as ProviderSet,
    logger: silentLogger,
    signal: new AbortController().signal,
  });
  const narrate = (summarize: (r: { durationMs: number }) => unknown = (r) => ({ durationMs: r.durationMs }), text = 'Short line.') =>
    ctx.callProvider('voice', 'generateNarration', () => voice.generateNarration({ text, language: 'en', settings: { voiceId: 'voice-abc', model: 'eleven_v4', provider: voice.normalizeSettings({}).settings }, withTimestamps: true }), { summarize });
  return { rows, narrate };
}

describe('the ledger row of a paid call outlives a database that is away (KI-970)', () => {
  const away = () => new Error('Connection terminated unexpectedly');
  const meta = { provider: 'llm', model: 'm', mock: false, usage: [], actualCostUsd: 0.2 };

  /** One paid call; each write of its row meets the next of `faults` first. What it was asked, and its row's writes. */
  function paid(faults: Error[], signal = new AbortController().signal) {
    const row: Record<string, unknown> = {};
    const writes: unknown[] = [];
    const update = async ({ data }: { data: Record<string, unknown> }) => {
      writes.push(data.status);
      const fault = faults.shift();
      if (fault) throw fault;
      return Object.assign(row, data);
    };
    const ctx = createStageContext({
      job: { id: 'job-1', projectId: 'project-1', languageVersionId: 'lv-1' } as Job,
      project: { id: 'project-1' } as Project,
      languageVersion: { id: 'lv-1' } as LanguageVersion,
      db: { providerCall: { create: async () => ({ id: 'call-1' }), update } } as unknown as Database,
      providers: { ai: { info: { name: 'llm', mock: false, rates: [] } } } as unknown as ProviderSet,
      logger: silentLogger,
      signal,
      writePausesMs: [1, 1],
    });
    let asked = 0;
    const call = (answer: () => Promise<{ meta: typeof meta }> = async () => ({ meta })) =>
      ctx.callProvider('ai', 'generateObject', () => {
        asked++;
        return answer();
      });
    return { call, row, writes, asked: () => asked };
  }

  it('writes a paid answer again until it is saved: the answer is used and its cost counted, and nothing asked twice', async () => {
    const p = paid([away(), away()]);
    expect(await p.call()).toEqual({ meta });
    expect(p.writes).toEqual(['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED']);
    expect(p.row).toMatchObject({ status: 'SUCCEEDED', actualCostUsd: 0.2 });
    expect(p.asked()).toBe(1);
  });

  it('ends the try when the pauses are used up, and writes the cost beside it as soon as the database answers', async () => {
    const p = paid([away(), away(), away(), away()]);
    await expect(p.call()).rejects.toThrow('Connection terminated');
    await vi.waitFor(() => expect(p.row).toMatchObject({ status: 'SUCCEEDED', actualCostUsd: 0.2 }));
    expect(new Set(p.writes)).toEqual(new Set(['SUCCEEDED']));
  });

  it("tells the job of the call's own failure, not of a row that could not be written", async () => {
    const p = paid([away()]);
    const busy = new ProviderError('llm', 'HTTP 503', true, { status: 503 });
    await expect(p.call(async () => { throw busy; })).rejects.toBe(busy);
    expect(p.row).toMatchObject({ status: 'FAILED', error: '[llm] HTTP 503' });
    const never = paid([new Error('value too long'), new Error('value too long')]);
    await expect(never.call(async () => { throw busy; })).rejects.toBe(busy);
  });

  it('keeps the cost of an answer whose row the database refuses for what it holds', async () => {
    const p = paid([new Error('unsupported Unicode escape sequence')]);
    await expect(p.call()).rejects.toThrow('unsupported Unicode');
    expect(p.writes).toEqual(['SUCCEEDED', 'FAILED']);
    expect(p.row).toMatchObject({ status: 'FAILED', actualCostUsd: 0.2, error: 'unsupported Unicode escape sequence' });
  });
});

describe('the provider_calls ledger', () => {
  // Pinned behaviour changed on purpose: the usage was the character-cost figure (REPORTED); it is now the characters sent (COUNTED), with that figure kept raw as `reported`.
  it('records the attempts a call took, its usage counted as sent, and what the vendor reported raw beside it', async () => {
    const { rows, narrate } = setup([
      json(429, { detail: { code: 'concurrent_limit_exceeded', message: 'busy' } }),
      json(200, { audio_base64: MP3, alignment: null }, { 'character-cost': '20', 'request-id': 'req-1', 'history-item-id': 'hist-1' }),
    ]);
    expect(LINE).toHaveLength(184);
    await narrate(undefined, LINE);
    expect(rows[0]).toMatchObject({
      status: 'SUCCEEDED',
      providerRequestId: 'req-1',
      providerJobId: 'hist-1',
      usage: [{ unit: 'CHARACTERS', quantity: 184 }],
      response: { durationMs: 52, attempts: 2, usageSource: 'COUNTED', reported: [{ name: 'character-cost', quantity: 20 }] },
      costBasis: 'ESTIMATED',
      // Priced from the 184 characters sent, never from the 20 reported.
      estimatedCostUsd: 0.01472,
      costNote: "184 characters sent (the estimate's basis: an upper bound); ElevenLabs reported 20 (character-cost header; its unit is unverified, so it is not priced)",
    });
  });

  it('costs a failure after a 2xx (the characters may have been billed) as an ESTIMATE, not as nothing, and records what was reported', async () => {
    const { rows, narrate } = setup([json(200, { alignment: null }, { 'request-id': 'req-2', 'character-cost': '20' })]);
    await expect(narrate(undefined, LINE)).rejects.toThrow(/Response had no audio/);
    expect(rows[0]).toMatchObject({
      status: 'FAILED',
      error: '[elevenlabs] Response had no audio',
      providerRequestId: 'req-2',
      usage: [{ unit: 'CHARACTERS', quantity: 184 }],
      response: { attempts: 1, usageSource: 'COUNTED', reported: [{ name: 'character-cost', quantity: 20 }] },
      costBasis: 'ESTIMATED',
      estimatedCostUsd: 0.01472,
      costNote: "Response unusable; characters may have been billed. 184 characters sent (the estimate's basis: an upper bound); ElevenLabs reported 20 (character-cost header; its unit is unverified, so it is not priced)",
    });
  });

  it('records nothing reported when the vendor reports nothing', async () => {
    const { rows, narrate } = setup([json(200, { alignment: null }, { 'request-id': 'req-3' })]);
    await expect(narrate()).rejects.toThrow(/Response had no audio/);
    expect(rows[0]).toMatchObject({ usage: [{ unit: 'CHARACTERS', quantity: 11 }], estimatedCostUsd: 0.00088, costNote: "Response unusable; characters may have been billed. 11 characters sent (the estimate's basis: an upper bound); ElevenLabs reported no character cost" });
    expect(rows[0]!.response).toEqual({ attempts: 1, usageSource: 'COUNTED' });
  });

  it('records the attempts of a failure that was never served, and costs nothing for it', async () => {
    const down = () => json(503, { detail: { code: 'service_unavailable', message: 'down' } });
    const { rows, narrate } = setup([down(), down(), down()]);
    await expect(narrate()).rejects.toBeInstanceOf(ProviderError);
    expect(rows[0]).toMatchObject({ status: 'FAILED', response: { attempts: 3 } });
    expect(rows[0]).not.toHaveProperty('costBasis');
    expect(rows[0]).not.toHaveProperty('usage');
  });

  it('keeps a summary that is not an object next to the call facts', async () => {
    const { rows, narrate } = setup([json(200, { audio_base64: MP3, alignment: null })]);
    await narrate((r) => [r.durationMs]);
    expect(rows[0]!.response).toEqual({ summary: [52], attempts: 1, usageSource: 'COUNTED' });
  });

  it("logs a call's cost as the vendor's own charge when it reports one, with our estimate beside it", async () => {
    const logged: { obj: Record<string, unknown>; msg?: string }[] = [];
    const logger = { ...silentLogger, info: (obj: object, msg?: string) => void logged.push({ obj: obj as Record<string, unknown>, msg }) };
    const db = { providerCall: { create: async () => ({ id: 'call-1' }), update: async () => ({}) } } as unknown as Database;
    const image = { info: { name: 'runware', mock: false, rates: [{ provider: 'runware', model: 'seedream', unit: 'IMAGES' as const, usdPerUnit: 0.067 }] } };
    const ctx = createStageContext({
      job: { id: 'job-1', projectId: 'project-1', languageVersionId: 'lv-1' } as Job,
      project: { id: 'project-1' } as Project,
      languageVersion: { id: 'lv-1' } as LanguageVersion,
      db,
      providers: { image } as unknown as ProviderSet,
      logger,
      signal: new AbortController().signal,
    });
    const meta = { provider: 'runware', model: 'seedream', mock: false, usage: [{ unit: 'IMAGES' as const, quantity: 1 }] };
    await ctx.callProvider('image', 'image.generate', async () => ({ meta: { ...meta, actualCostUsd: 0.035 } }));
    await ctx.callProvider('image', 'image.generate', async () => ({ meta }));
    const lines = logged.filter((l) => l.msg === 'provider call succeeded').map((l) => l.obj);
    // Runware charged US$0.035 where the list-price estimate (an upper bound) says US$0.067: the line says what was charged.
    expect(lines[0]).toMatchObject({ costUsd: 0.035, estimatedCostUsd: 0.067, costBasis: 'VENDOR_REPORTED' });
    // No charge reported: the estimate, labelled as one.
    expect(lines[1]).toMatchObject({ costUsd: 0.067, costBasis: 'ESTIMATED' });
    expect(lines[1]).not.toHaveProperty('estimatedCostUsd');
  });

  it('prices characters counted as sent as an ESTIMATE', () => {
    expect(priceCall({ provider: 'elevenlabs', model: 'eleven_v4', mock: false, usage: [{ unit: 'CHARACTERS', quantity: 1000 }], usageSource: 'COUNTED', attempts: 1 }, [{ provider: 'elevenlabs', model: 'eleven_v4', unit: 'CHARACTERS', usdPerUnit: 0.00008 }])).toMatchObject({ costBasis: 'ESTIMATED', estimatedCostUsd: 0.08 });
  });

  it('prices a batch answer at its share of the list price and says so (SW-044)', () => {
    const rates = [
      { provider: 'llm', model: 'model-x', unit: 'INPUT_TOKENS' as const, usdPerUnit: 3e-6 },
      { provider: 'llm', model: 'model-x', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: 15e-6 },
    ];
    const usage = [{ unit: 'INPUT_TOKENS' as const, quantity: 10_001 }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }];
    const meta = { provider: 'llm', model: 'model-x', mock: false, usage, costNote: 'Estimated from token usage × list price for model-x' };
    // 10,001 × $3/MTok + 2,000 × $15/MTok = $0.060003, so $0.0300015 at half: rounded to the micro-dollar.
    expect(priceCall(meta, rates)).toMatchObject({ costBasis: 'ESTIMATED', estimatedCostUsd: 0.060003, costNote: 'Estimated from token usage × list price for model-x' });
    expect(priceCall({ ...meta, priceFactor: 0.5 }, rates)).toMatchObject({
      costBasis: 'ESTIMATED',
      estimatedCostUsd: 0.030002,
      actualCostUsd: null,
      costNote: 'Estimated from token usage × list price for model-x; at the batch price, 0.5 × the list price',
    });
    // Billed usage with no price stays UNPRICED, with both notes.
    expect(priceCall({ ...meta, model: 'model-y', priceFactor: 0.5 }, rates)).toMatchObject({ costBasis: 'UNPRICED', costNote: expect.stringMatching(/batch price.*No price configured for/) });
  });
});
