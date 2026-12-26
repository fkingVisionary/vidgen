import { describe, expect, it } from 'vitest';
import { runImageContract } from '../contract/index.ts';
import { ImageRefusedError } from '../image.ts';
import { mockPainting } from '../mock/image.ts';
import { ProviderError, outOfCredit, stopsTheJob } from '../types.ts';
import { RUNWARE_DEFAULT_MODEL, RUNWARE_MODELS, RunwareImageProvider, runwarePriceUsd, runwareSizeProblem } from './runware.ts';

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

/**
 * A fake Runware: `answer` replies to the inference POST; the CDN serves a real PNG of the task's size (or `cdnSize`),
 * or whatever `cdn` answers.
 */
function fake(answer?: Answer, opts: { cdnSize?: [number, number]; cdnStatus?: number; cdn?: () => Response | Promise<Response> } = {}) {
  const sent: Sent[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ url, method: init?.method ?? 'GET', headers, body });
    if (url.startsWith(CDN)) {
      if (opts.cdnStatus) return new Response('nope', { status: opts.cdnStatus });
      if (opts.cdn) return opts.cdn();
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

  it("runs each priced model at its own steps and guidance (its row), whichever model the request names", async () => {
    const f = fake();
    // A second model with guidance, for this test only.
    RUNWARE_MODELS['test:2@1'] = { ...RUNWARE_MODELS[RUNWARE_DEFAULT_MODEL]!, steps: 28, cfgScale: 3.5 };
    try {
      await f.provider().generate({ ...req, model: 'test:2@1', negativePrompt: 'text' });
      await f.provider().generate({ ...req, negativePrompt: 'text' });
      expect(f.provider().tuningOf('test:2@1')).toEqual({ steps: 28, cfgScale: 3.5 });
      // Configured steps and guidance still win for every model.
      expect(f.provider({ steps: 8, cfgScale: 2 }).tuningOf('test:2@1')).toEqual({ steps: 8, cfgScale: 2 });
    } finally {
      delete RUNWARE_MODELS['test:2@1'];
    }
    const [own, byDefault] = f.sent.filter((s) => s.method === 'POST').map((s) => (s.body as Record<string, unknown>[])[0]!);
    expect(own).toMatchObject({ model: 'test:2@1', steps: 28, CFGScale: 3.5, negativePrompt: 'text' });
    expect(byDefault).toMatchObject({ model: RUNWARE_DEFAULT_MODEL, steps: 4 });
    expect(byDefault).not.toHaveProperty('CFGScale');
    expect(byDefault).not.toHaveProperty('negativePrompt');
    // A model without a row: the configured steps and guidance, else 4 and 1; a model that takes none: none, configured or not.
    expect(f.provider().tuningOf('other:1@1')).toEqual({ steps: 4, cfgScale: 1 });
    expect(f.provider({ steps: 8, cfgScale: 2 }).tuningOf('bfl:flux@3.1-image')).toEqual({ steps: null, cfgScale: null });
    expect(f.provider({ steps: 8 }).tuningOf('bfl:flux@3-image-klein')).toEqual({ steps: 8, cfgScale: null });
  });

  it('sends FLUX 3.1 no seed, steps or guidance, its quality mode, and up to 10 references; the result says what was left out', async () => {
    const f = fake();
    const png = await mockPainting('ref', 1, 32, 32);
    const r = await f.provider().generate({ ...req, model: 'bfl:flux@3.1-image', negativePrompt: 'text', referenceImages: Array.from({ length: 10 }, () => png) });
    const task = (f.sent[0]!.body as Record<string, unknown>[])[0]!;
    expect(task).toMatchObject({ model: 'bfl:flux@3.1-image', width: 1920, height: 1088, settings: { mode: 'quality' }, outputFormat: 'PNG', includeCost: true });
    for (const key of ['seed', 'steps', 'CFGScale', 'negativePrompt']) expect(task).not.toHaveProperty(key);
    expect((task.inputs as { referenceImages: unknown[] }).referenceImages).toHaveLength(10);
    expect(r.notes).toEqual([expect.stringMatching(/negative prompt not sent: bfl:flux@3\.1-image takes none/), expect.stringMatching(/seed not sent: .* cannot be painted again the same/)]);
    // The seed it reports is the one asked for (none was used).
    expect(r.seed).toBe(1234);
  });

  it('sends FLUX 3 Klein its 16 steps and the seed, and Seedream 5.5 neither; each model is held to its own limits', async () => {
    const f = fake();
    await f.provider().generate({ ...req, width: 1024, height: 1024, model: 'bfl:flux@3-image-klein' });
    await f.provider().generate({ ...req, width: 1024, height: 1024, model: 'bytedance:seedream@5.5' });
    const [klein, seedream] = f.sent.filter((s) => s.method === 'POST').map((s) => (s.body as Record<string, unknown>[])[0]!);
    expect(klein).toMatchObject({ model: 'bfl:flux@3-image-klein', steps: 16, seed: 1234 });
    expect(klein).not.toHaveProperty('CFGScale');
    expect(klein).not.toHaveProperty('settings');
    expect(seedream).toMatchObject({ model: 'bytedance:seedream@5.5', width: 1024, height: 1024 });
    for (const key of ['seed', 'steps', 'CFGScale', 'settings']) expect(seedream).not.toHaveProperty(key);
    const p = f.provider();
    await expect(p.generate({ ...req, model: 'bfl:flux@3-image-klein', referenceImages: ['a', 'b', 'c', 'd', 'e'] })).rejects.toThrow(/at most 4/);
    await expect(p.generate({ ...req, width: 512, height: 512, model: 'bytedance:seedream@5.5' })).rejects.toThrow(/0\.26 MP: Seedream 5\.5 takes 0\.92 to 8\.29 MP; not sent/);
    expect(runwareSizeProblem('bfl:flux@3-image-klein', 4096, 2304)).toBeNull();
    expect(runwareSizeProblem(RUNWARE_DEFAULT_MODEL, 4096, 2304)).toMatch(/width must be a multiple of 16 from 128 to 2048/);
    expect(runwareSizeProblem('bfl:flux@3.1-image', 1921, 1080)).toBeNull();
    expect(f.sent.filter((s) => s.method === 'POST')).toHaveLength(2);
  });

  it('resizes a picture a few pixels off from a model that does not promise the exact size, and says so; refuses any other', async () => {
    const near = await fake(undefined, { cdnSize: [1920, 1072] }).provider().generate({ ...req, model: 'bfl:flux@3.1-image' });
    expect(near).toMatchObject({ width: 1920, height: 1088, mimeType: 'image/png' });
    expect(near.notes).toContainEqual(expect.stringMatching(/answered 1920×1072: resized to the requested 1920×1088/));
    const { sniffImage } = await import('../image.ts');
    expect(sniffImage(near.bytes)).toMatchObject({ width: 1920, height: 1088 });
    // Another shape is refused, billed; and a model that promises the size is held to it.
    await expect(fake(undefined, { cdnSize: [1024, 1024] }).provider().generate({ ...req, model: 'bfl:flux@3.1-image' })).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/1024×1024, not the requested 1920×1088/) });
    await expect(fake(undefined, { cdnSize: [1920, 1072] }).provider().generate(req)).rejects.toThrow(/1920×1072, not the requested 1920×1088/);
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
    // The ledger's fallback rate (no cost reported) is the 2048² price per image, with references: an upper bound.
    expect(p.info.rates).toContainEqual(expect.objectContaining({ provider: 'runware', model: RUNWARE_DEFAULT_MODEL, unit: 'IMAGES', usdPerUnit: 0.0033 }));
    expect(p.info.rates.map((r) => r.model).sort()).toEqual(Object.keys(RUNWARE_MODELS).sort());
  });

  it("prices each candidate model by its own page: FLUX 3 Klein by size, FLUX 3.1 and Seedream 5.5 by size band (Seedream's references too)", () => {
    expect(runwarePriceUsd('bfl:flux@3-image-klein', 1024, 1024)).toBe(0.0024);
    expect(runwarePriceUsd('bfl:flux@3-image-klein', 2048, 2048)).toBe(0.0132);
    expect(runwarePriceUsd('bfl:flux@3-image-klein', 1920, 1088)).toBeCloseTo(0.006, 3);
    // FLUX 3.1 at full price (half price on sale until 17 December 2026: Runware reports what it charged); references are free.
    expect(runwarePriceUsd('bfl:flux@3.1-image', 1024, 1024, 2)).toBe(0.03);
    expect(runwarePriceUsd('bfl:flux@3.1-image', 1920, 1088)).toBe(0.042);
    expect(runwarePriceUsd('bfl:flux@3.1-image', 4096, 4096)).toBeNull();
    expect(runwarePriceUsd('bytedance:seedream@5.5', 1024, 1024)).toBe(0.02);
    expect(runwarePriceUsd('bytedance:seedream@5.5', 1024, 1024, 2)).toBe(0.036);
    expect(runwarePriceUsd('bytedance:seedream@5.5', 1920, 1088, 1)).toBe(0.028);
    const p = fake().provider();
    expect(p.estimateCostUsd({ width: 1024, height: 1024, model: 'bytedance:seedream@5.5', references: 2 })).toEqual({ usd: 0.036, source: expect.stringMatching(/seedream-5-5.*2026-12-07.*1024×1024 with 2 reference images/) });
    expect(p.estimateCostUsd({ width: 4096, height: 4096, model: 'bfl:flux@3.1-image' })).toEqual({ usd: null, source: expect.stringMatching(/no price known for 4096×4096/) });
    // The ledger's upper bound counts Seedream's references.
    expect(p.info.rates).toContainEqual(expect.objectContaining({ model: 'bytedance:seedream@5.5', usdPerUnit: 0.035 + 4 * 0.008 }));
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
    expect(err).toMatchObject({ retryable: false, status: 402 });
    expect(outOfCredit(err)).toBe(true);
    expect((err as Error).message).toMatch(/insufficient credits — add credit at my\.runware\.ai\/wallet/);
  });

  it('a balance too low for the requests in progress is out of credit too, whatever its code and status (KI-893)', async () => {
    const said = 'Insufficient available balance. 0.2 credits are currently reserved for requests in progress, and this request needs 0.2 credits. Please wait for those requests to complete before submitting another request.';
    for (const status of [400, 429]) {
      const err = await fake(errors(status, 'concurrentRequestLimitExceeded', said)).provider().generate(req).catch((e: unknown) => e);
      expect(err).toMatchObject({ retryable: false, status: 402 });
      expect(outOfCredit(err)).toBe(true);
      expect((err as Error).message).toMatch(/insufficient credits — add credit .*concurrentRequestLimitExceeded: Insufficient available balance/);
    }
    const plain = await fake(errors(402, 'somethingElse', 'Payment Required')).provider().generate(req).catch((e: unknown) => e);
    expect(outOfCredit(plain)).toBe(true);
    // A real rate limit is not out of credit.
    const limited = await fake(errors(429, 'concurrentRequestLimitExceeded', 'Too many concurrent requests')).provider().generate(req).catch((e: unknown) => e);
    expect(outOfCredit(limited)).toBe(false);
    expect(limited).toMatchObject({ retryable: true });
  });

  it('a refused key is not retryable; 5xx and rate limits are, and are not retried here', async () => {
    const f401 = fake(errors(401, 'invalidApiKey', 'Invalid API key'));
    await expect(f401.provider().generate(req)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/refused the API key/) });
    // Told by its code whatever status it came with: a job stops on it (KI-969).
    const f400 = fake(errors(400, 'invalidApiKey', 'Invalid API key'));
    const key400 = await f400.provider().generate(req).catch((e: unknown) => e);
    expect(key400).toMatchObject({ retryable: false, status: 401 });
    expect(stopsTheJob(key400)).toBe(true);
    const f403 = fake(errors(403, 'accessDenied', 'No'));
    const said = expect.stringMatching(/refused the API key/);
    await expect(f403.provider().generate(req)).rejects.toMatchObject({ retryable: false, status: 403, message: said });
    const f500 = fake(() => new Response('upstream error', { status: 502 }));
    await expect(f500.provider().generate(req)).rejects.toMatchObject({ retryable: true, status: 502 });
    expect(f500.sent).toHaveLength(1);
    // A reply cut off on its way may be tried again. Its status tells a render that it is no answer of the AI's, and
    // that it has no usage, that it is no picture which came and cannot be used (KI-969).
    const cut = fake(() => new Response('{"data":[{"taskUUID', { status: 200 }));
    const half = await cut.provider().generate(req).catch((e: unknown) => e);
    const text = '[runware] imageInference: HTTP 200 response was not valid JSON';
    expect(half).toMatchObject({ retryable: true, status: 200, message: text });
    expect((half as ProviderError).meta).toBeUndefined();
    expect(cut.sent).toHaveLength(1);
    await expect(fake(errors(429, 'rateLimitExceeded')).provider().generate(req)).rejects.toMatchObject({ retryable: true });
    await expect(fake(errors(400, 'invalidModel', 'Unknown model')).provider().generate(req)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/invalidModel: Unknown model/) });
  });

  it('content refusals are ImageRefusedError (the scene falls back), keeping what was billed', async () => {
    await expect(fake(errors(400, 'contentModerationFailed')).provider().generate(req)).rejects.toBeInstanceOf(ImageRefusedError);
    // Whatever status it came with it costs one picture: only a refused key stops a job (KI-969).
    const f403 = fake(errors(403, 'contentModerationFailed'));
    const refused = await f403.provider().generate(req).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ImageRefusedError);
    expect(stopsTheJob(refused)).toBe(false);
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

  it('KI-923: a download over 40 MB is refused by its declared length before it is read, keeps the billed usage and is not fetched again', async () => {
    const CAP = 40 * 1024 * 1024;
    const seen = { sent: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        seen.sent++;
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        seen.cancelled = true;
      },
    }, { highWaterMark: 0 });
    const f = fake(undefined, { cdn: () => new Response(stream, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(CAP + 1) } }) });
    const err = await f.provider().generate(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ retryable: true, meta: { actualCostUsd: 0.0019 } });
    expect((err as Error).message).toBe(`[runware] Downloading the image failed: the file is larger than ${CAP} bytes`);
    expect(seen).toEqual({ sent: 0, cancelled: true });
    // The inference POST and one GET: unlike a dropped connection, a file that is too large is not asked for twice.
    expect(f.sent.map((s) => s.method)).toEqual(['POST', 'GET']);
  });

  it('KI-923: a download over 40 MB is refused while it arrives when its length is missing or a lie', async () => {
    const CAP = 40 * 1024 * 1024;
    const block = new Uint8Array(1024 * 1024);
    for (const declared of [undefined, '2048', '0', 'not-a-number']) {
      const seen = { sent: 0, cancelled: false };
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (seen.sent >= 200) return controller.close();
          seen.sent++;
          controller.enqueue(block);
        },
        cancel() {
          seen.cancelled = true;
        },
      }, { highWaterMark: 0 });
      const f = fake(undefined, { cdn: () => new Response(stream, { status: 200, headers: { 'content-type': 'image/png', ...(declared === undefined ? {} : { 'content-length': declared }) } }) });
      const err = await f.provider().generate(req).catch((e: unknown) => e);
      expect(err, String(declared)).toBeInstanceOf(ProviderError);
      expect(err, String(declared)).toMatchObject({ retryable: true, meta: { actualCostUsd: 0.0019 } });
      expect((err as Error).message, String(declared)).toBe(`[runware] Downloading the image failed: the file is larger than ${CAP} bytes`);
      // Stopped at the block that crossed the cap: the other 159 MB were never read.
      expect(seen, String(declared)).toEqual({ sent: 41, cancelled: true });
      expect(f.sent.map((s) => s.method), String(declared)).toEqual(['POST', 'GET']);
    }
  });

  it('KI-923: an image under the cap arrives whole, whatever blocks it comes in and whether or not its length is declared', async () => {
    const png = new Uint8Array(await mockPainting('cdn', 1, req.width, req.height));
    for (const declared of [true, false]) {
      const blocks: Uint8Array[] = [];
      for (let at = 0, n = 1; at < png.byteLength; at += n, n = n * 3 + 7) blocks.push(png.subarray(at, Math.min(png.byteLength, at + n)));
      let next = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (next >= blocks.length) controller.close();
          else controller.enqueue(blocks[next++]!);
        },
      });
      const f = fake(undefined, { cdn: () => new Response(stream, { status: 200, headers: { 'content-type': 'image/png', ...(declared ? { 'content-length': String(png.byteLength) } : {}) } }) });
      const r = await f.provider().generate(req);
      expect(blocks.length).toBeGreaterThan(3);
      expect(r.bytes.constructor).toBe(Uint8Array);
      expect(Buffer.from(r.bytes).equals(Buffer.from(png))).toBe(true);
      expect(r).toMatchObject({ mimeType: 'image/png', width: req.width, height: req.height });
    }
  });

  it('KI-998: a picture that arrives damaged is refused, billed and worth asking for again; a whole one comes as it was', async () => {
    const png = await mockPainting('cdn', 1, req.width, req.height);
    const changed = Uint8Array.from(png);
    changed[Math.floor(png.byteLength / 2)]! ^= 0xff;
    for (const damaged of [png.subarray(0, Math.floor(png.byteLength * 0.6)), changed]) {
      const f = fake(undefined, { cdn: () => new Response(Buffer.from(damaged), { status: 200, headers: { 'content-type': 'image/png' } }) });
      const err = await f.provider().generate(req).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect(err).toMatchObject({ retryable: true, message: expect.stringMatching(/The downloaded picture is damaged/), meta: { usage: [{ unit: 'IMAGES', quantity: 1 }] } });
    }
    const good = fake(undefined, { cdn: () => new Response(Buffer.from(png), { status: 200, headers: { 'content-type': 'image/png' } }) });
    expect(Buffer.from((await good.provider().generate(req)).bytes).equals(Buffer.from(png))).toBe(true);
  });

  it('check() calls nothing and reports the configuration only', async () => {
    const f = fake();
    expect(await f.provider().check()).toEqual({ ok: true, detail: 'configured (not called): model runware:400@4, priced, key set' });
    expect(f.sent).toEqual([]);
    expect(JSON.stringify(await f.provider().check())).not.toContain(KEY);
  });
});
