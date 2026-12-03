import { describe, expect, it } from 'vitest';
import { runImageContract } from '../contract/index.ts';
import { ImageRefusedError } from '../image.ts';
import { mockPainting } from '../mock/image.ts';
import { ProviderError } from '../types.ts';
import { RUNWARE_DEFAULT_MODEL, RUNWARE_PRICES, RunwareImageProvider, runwarePriceUsd } from './runware.ts';

/**
 * The Runware adapter against a fake endpoint and a fake CDN: no key, no
 * network, nothing spent. Nothing here may reach api.runware.ai.
 */

const KEY = 'fake-runware-key';
const CDN = 'https://im.runware.ai/image/ws/2/ii/';

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

type Answer = (task: Record<string, unknown>) => Response | Promise<Response>;

/** A fake Runware: `answer` replies to the inference POST; the CDN serves a real PNG of the task's size (or `cdnSize`). */
function fake(answer?: Answer, opts: { cdnSize?: [number, number]; cdnStatus?: number } = {}) {
  const sent: Sent[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ url, method: init?.method ?? 'GET', headers, body });
    if (url.startsWith(CDN)) {
      if (opts.cdnStatus) return new Response('nope', { status: opts.cdnStatus });
      const [w, h] = opts.cdnSize ?? (url.split('/').pop()!.replace('.png', '').split('x').map(Number) as [number, number]);
      return new Response(Buffer.from(await mockPainting('cdn', 1, w, h)), { status: 200, headers: { 'content-type': 'image/png' } });
    }
    if (url !== 'https://api.runware.ai/v1') throw new Error(`unexpected URL ${url}`);
    const task = (body as Record<string, unknown>[])[0]!;
    if (answer) return answer(task);
    return ok(task);
  };
  return { sent, fetchImpl, provider: (extra: Partial<ConstructorParameters<typeof RunwareImageProvider>[0]> = {}) => new RunwareImageProvider({ apiKey: KEY, fetch: fetchImpl, ...extra }) };
}

const ok = (task: Record<string, unknown>, extra: Record<string, unknown> = { cost: 0.0019 }) =>
  Response.json({ data: [{ taskType: 'imageInference', taskUUID: task.taskUUID, imageUUID: 'img-123', imageURL: `${CDN}${task.width}x${task.height}.png`, seed: task.seed, NSFWContent: false, ...extra }] });

const req = { prompt: 'A tulip auction in a Haarlem tavern, oil painting', width: 1920, height: 1088, seed: 1234 };

runImageContract('runware (fake endpoint)', () => fake().provider());

describe('RunwareImageProvider request', () => {
  it('sends one imageInference task as the docs describe, with the key as a Bearer token, and none to the CDN', async () => {
    const f = fake();
    const r = await f.provider().generate({ ...req, negativePrompt: 'text, watermark' });
    const [post, cdn] = f.sent;
    expect(f.sent).toHaveLength(2);
    expect(post).toMatchObject({ url: 'https://api.runware.ai/v1', method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' } });
    expect(Array.isArray(post!.body)).toBe(true);
    const task = (post!.body as Record<string, unknown>[])[0]!;
    expect(task).toEqual({
      taskType: 'imageInference',
      taskUUID: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
      model: RUNWARE_DEFAULT_MODEL,
      positivePrompt: req.prompt,
      width: 1920,
      height: 1088,
      steps: 4,
      seed: 1234,
      outputType: 'URL',
      outputFormat: 'PNG',
      includeCost: true,
      numberResults: 1,
    });
    // At CFG 1 the negative prompt is left out (not folded into the prompt) and the result says so.
    expect(r.notes).toEqual([expect.stringMatching(/negative prompt not sent: runware:400@4 runs at CFG 1/)]);
    expect(cdn!.method).toBe('GET');
    expect(cdn!.headers.authorization).toBeUndefined();
    expect(r).toMatchObject({ mimeType: 'image/png', width: 1920, height: 1088, seed: 1234, costUsd: 0.0019 });
    expect(r.meta).toMatchObject({ provider: 'runware', model: RUNWARE_DEFAULT_MODEL, mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: 0.0019, providerRequestId: task.taskUUID, providerJobId: 'img-123', attempts: 1 });
    expect(r.meta.costNote).toBeUndefined();
  });

  it('sends a negative prompt and CFGScale only above CFG 1, a configured model, and reference images (bytes as data URIs)', async () => {
    const f = fake();
    const png = await mockPainting('ref', 1, 32, 32);
    await f.provider({ cfgScale: 3.5, model: 'runware:101@1' }).generate({ ...req, negativePrompt: 'text', referenceImages: [png, 'https://example.org/ref.png'] });
    const task = (f.sent[0]!.body as Record<string, unknown>[])[0]!;
    expect(task).toMatchObject({ model: 'runware:101@1', CFGScale: 3.5, negativePrompt: 'text', inputs: { referenceImages: [expect.stringMatching(/^data:image\/png;base64,iVBOR/), 'https://example.org/ref.png'] } });
  });

  it("runs each priced model at its own steps and guidance (its price row), whichever model the request names", async () => {
    const f = fake();
    // A second priced model, for this test only.
    RUNWARE_PRICES['test:2@1'] = { ...RUNWARE_PRICES[RUNWARE_DEFAULT_MODEL]!, steps: 28, cfgScale: 3.5 };
    try {
      await f.provider().generate({ ...req, model: 'test:2@1', negativePrompt: 'text' });
      await f.provider().generate({ ...req, negativePrompt: 'text' });
      expect(f.provider().tuningOf('test:2@1')).toEqual({ steps: 28, cfgScale: 3.5 });
      // Configured steps and guidance still win for every model.
      expect(f.provider({ steps: 8, cfgScale: 2 }).tuningOf('test:2@1')).toEqual({ steps: 8, cfgScale: 2 });
    } finally {
      delete RUNWARE_PRICES['test:2@1'];
    }
    const [own, byDefault] = f.sent.filter((s) => s.method === 'POST').map((s) => (s.body as Record<string, unknown>[])[0]!);
    expect(own).toMatchObject({ model: 'test:2@1', steps: 28, CFGScale: 3.5, negativePrompt: 'text' });
    expect(byDefault).toMatchObject({ model: RUNWARE_DEFAULT_MODEL, steps: 4 });
    expect(byDefault).not.toHaveProperty('CFGScale');
    expect(byDefault).not.toHaveProperty('negativePrompt');
    // A model without a row: the configured steps and guidance, else 4 and 1.
    expect(f.provider().tuningOf('other:1@1')).toEqual({ steps: 4, cfgScale: 1 });
  });

  it('refuses what Runware would reject before sending anything', async () => {
    const f = fake();
    const p = f.provider();
    await expect(p.generate({ ...req, height: 1080 })).rejects.toThrow(/height must be a multiple of 16 from 128 to 2048 \(got 1080\)/);
    await expect(p.generate({ ...req, width: 4096 })).rejects.toMatchObject({ retryable: false });
    await expect(p.generate({ ...req, prompt: ' ' })).rejects.toThrow(/empty/);
    await expect(p.generate({ ...req, referenceImages: ['a', 'b', 'c', 'd', 'e'] })).rejects.toThrow(/at most 4/);
    expect(f.sent).toEqual([]);
    expect(() => new RunwareImageProvider({})).toThrow(/RUNWARE_API_KEY is not set/);
  });
});

describe('RunwareImageProvider cost', () => {
  it('interpolates the list price by megapixels: $0.0011 at 1024², $0.0033 at 2048²', () => {
    expect(runwarePriceUsd(RUNWARE_DEFAULT_MODEL, 1024, 1024)).toBe(0.0011);
    expect(runwarePriceUsd(RUNWARE_DEFAULT_MODEL, 2048, 2048)).toBe(0.0033);
    expect(runwarePriceUsd(RUNWARE_DEFAULT_MODEL, 512, 512)).toBe(0.0011);
    const fhd = runwarePriceUsd(RUNWARE_DEFAULT_MODEL, 1920, 1088)!;
    expect(fhd).toBeGreaterThan(0.0016);
    expect(fhd).toBeLessThan(0.0021);
    expect(runwarePriceUsd('someone:1@1', 1024, 1024)).toBeNull();
    const p = fake().provider();
    expect(p.estimateCostUsd({ width: 1920, height: 1088 })).toEqual({ usd: fhd, source: expect.stringMatching(/bfl-flux-2-klein-4b.*2026-11-29.*LIST_PRICE.*1920×1088/) });
    expect(p.estimateCostUsd({ width: 1024, height: 1024, model: 'other:1@1' }).usd).toBeNull();
    // The ledger's fallback rate (no cost reported) is the 2048² price per image: an upper bound.
    expect(p.info.rates).toEqual([expect.objectContaining({ provider: 'runware', model: RUNWARE_DEFAULT_MODEL, unit: 'IMAGES', usdPerUnit: 0.0033 })]);
  });

  it('records no vendor cost when Runware reports none (the ledger then estimates), noting the size price', async () => {
    const r = await fake((task) => ok(task, {})).provider().generate(req);
    expect(r.costUsd).toBeNull();
    expect(r.meta.actualCostUsd).toBeUndefined();
    expect(r.meta.costNote).toMatch(/Runware reported no cost; list price for 1920×1088 ≈ \$0\.00/);
  });
});

describe('RunwareImageProvider errors', () => {
  const errors = (status: number, code: string, message = 'details') => () => Response.json({ errors: [{ code, message, taskUUID: 'x' }] }, { status });

  it('insufficient credits: stop, and say where to add credit', async () => {
    const err = await fake(errors(400, 'insufficientCredits', 'Not enough credits')).provider().generate(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ retryable: false, status: 400 });
    expect((err as Error).message).toMatch(/insufficient credits — add credit at my\.runware\.ai\/wallet/);
  });

  it('a refused key is not retryable; 5xx and rate limits are, and are not retried here', async () => {
    const f401 = fake(errors(401, 'invalidApiKey', 'Invalid API key'));
    await expect(f401.provider().generate(req)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/refused the API key/) });
    const f500 = fake(() => new Response('upstream error', { status: 502 }));
    await expect(f500.provider().generate(req)).rejects.toMatchObject({ retryable: true, status: 502 });
    expect(f500.sent).toHaveLength(1);
    await expect(fake(errors(429, 'rateLimitExceeded')).provider().generate(req)).rejects.toMatchObject({ retryable: true });
    await expect(fake(errors(400, 'invalidModel', 'Unknown model')).provider().generate(req)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/invalidModel: Unknown model/) });
  });

  it('content refusals are ImageRefusedError (the scene falls back), keeping what was billed', async () => {
    await expect(fake(errors(400, 'contentModerationFailed')).provider().generate(req)).rejects.toBeInstanceOf(ImageRefusedError);
    const nsfw = await fake((task) => ok(task, { cost: 0.0019, NSFWContent: true })).provider().generate(req).catch((e: unknown) => e);
    expect(nsfw).toBeInstanceOf(ImageRefusedError);
    expect((nsfw as ProviderError).meta).toMatchObject({ actualCostUsd: 0.0019, usage: [{ unit: 'IMAGES', quantity: 1 }] });
  });

  it('retries once when no response arrived at all (noting a possible second bill), never after one did', async () => {
    let calls = 0;
    const flaky = fake((task) => {
      calls++;
      if (calls === 1) throw new TypeError('fetch failed');
      return ok(task);
    });
    const r = await flaky.provider().generate(req);
    expect(r.meta.attempts).toBe(2);
    expect(r.meta.costNote).toMatch(/sent 2 times after a connection failure: an earlier attempt may also have been billed/);
    const down = fake(() => {
      throw new TypeError('fetch failed');
    });
    await expect(down.provider().generate(req)).rejects.toMatchObject({ retryable: true, attempts: 2, message: expect.stringMatching(/request failed: fetch failed/) });
    expect(down.sent).toHaveLength(2);
  });

  it('a download that fails or is not the requested image keeps the billed usage', async () => {
    const gone = await fake(undefined, { cdnStatus: 404 }).provider().generate(req).catch((e: unknown) => e);
    expect(gone).toMatchObject({ retryable: true, meta: { actualCostUsd: 0.0019 } });
    expect((gone as Error).message).toMatch(/Downloading the image failed: HTTP 404/);
    const small = await fake(undefined, { cdnSize: [1024, 576] }).provider().generate(req).catch((e: unknown) => e);
    expect(small).toMatchObject({ retryable: false, meta: { actualCostUsd: 0.0019 } });
    expect((small as Error).message).toMatch(/1024×576, not the requested 1920×1088/);
    await expect(fake((task) => ok(task, { imageURL: undefined })).provider().generate(req)).rejects.toThrow(/no image URL/);
  });

  it('check() calls nothing and reports the configuration only', async () => {
    const f = fake();
    expect(await f.provider().check()).toEqual({ ok: true, detail: 'configured (not called): model runware:400@4, priced, key set' });
    expect(f.sent).toEqual([]);
    expect(JSON.stringify(await f.provider().check())).not.toContain(KEY);
  });
});
