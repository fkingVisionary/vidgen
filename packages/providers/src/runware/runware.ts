import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Rate } from '@docengine/core';
import { ImageRefusedError, sniffImage, type ImageCheck, type ImageCostEstimate, type ImageProvider, type ImageRequest, type ImageResult } from '../image.ts';
import { guardGeneration, orderManaged, OrderSpendError } from '../order-guard.ts';
import { ProviderError, type CallMeta, type ProviderInfo } from '../types.ts';

/**
 * Runware image inference (https://runware.ai/docs) — the only place in the
 * codebase that knows Runware's API. Checked against the docs on 2026-11-29:
 *
 * - REST: POST https://api.runware.ai/v1 with a JSON array of tasks and
 *   `Authorization: Bearer <key>`. One `imageInference` task per call here.
 *   The answer is `{data: [{taskUUID, imageUUID, imageURL, seed, cost,
 *   NSFWContent}]}` or `{errors: [{code, message, …}]}`.
 * - Each model is sent only what its page documents (RUNWARE_MODELS, one
 *   row per model, checked against runware.ai/docs/models on the date its
 *   source says): its steps, guidance and seed where it takes them, its own
 *   size rules and reference limit, and its own settings. A model without a
 *   row is never bought (no price: CastUnpricedError upstream).
 * - FLUX.2 [klein] 4B (`runware:400@4`) is step-distilled: 4 steps, CFG 1.
 *   At CFG 1 a negative prompt has no effect, so it is only sent when a
 *   CFGScale above 1 is configured; otherwise it is left out and the result
 *   says so (it is never folded into the prompt). The newer models take no
 *   guidance and no negative prompt at all: it is left out, and said so.
 * - FLUX 3.1 Image and Seedream 5.5 take no seed: none is sent, and their
 *   pictures cannot be painted again the same (the result says so).
 * - `includeCost: true` makes Runware report each task's cost in USD: that
 *   is the ledger's VENDOR_REPORTED amount. Without it the ledger estimates
 *   from the price card below (the 2048² price: an upper bound).
 * - `outputType: 'URL'`: the image is downloaded from Runware's CDN (no
 *   authorisation is sent there) and checked to be a PNG/JPEG of the
 *   requested size. A model whose page does not promise the exact size
 *   (FLUX 3.1) may answer a picture of the same shape a few pixels off: it
 *   is resized to the requested size, and the result says so; any other
 *   size is refused.
 * - There is no documented free request, so `check()` only checks the
 *   configuration and calls nothing.
 *
 * Retries: a request that failed before any response arrived is sent once
 * more (a dropped connection may still have been served, so that retry may
 * bill twice); nothing else is retried here — 5xx and rate limits are
 * reported retryable for the job to decide.
 */

export interface RunwareOptions {
  apiKey?: string;
  /** Default model (FLUX.2 [klein] 4B). */
  model?: string;
  /** Inference steps for every model that takes steps (unset: each model's own, else 4). */
  steps?: number;
  /** Classifier-free guidance for every model that takes it (unset: each model's own, else 1). Above 1 a negative prompt is sent; at 1 it would do nothing. */
  cfgScale?: number;
  baseUrl?: string;
  timeoutMs?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

export const RUNWARE_DEFAULT_MODEL = 'runware:400@4';

/** How a model's list price is worked out (USD). */
export type RunwarePrice =
  /** Billed by compute time: interpolated by megapixels between the measured 1024² and 2048² prices (below 1024², the 1024² price). */
  | { by: 'size'; usdAt1024: number; usdAt2048: number }
  /** A price per picture by its size band (megapixels up to), plus a price per reference image. */
  | { by: 'band'; bands: readonly { upToMp: number; usd: number }[]; usdPerReference: number };

/** A model as it is sent: what its page documents, and its list price. */
export interface RunwareModel {
  /** Its name as people know it. */
  label: string;
  source: string;
  confidence: 'LIST_PRICE';
  price: RunwarePrice;
  /** The inference steps it is run at (null: it takes none, and none is sent). */
  steps: number | null;
  /** The guidance it is run at (null: it takes none, and no negative prompt either). */
  cfgScale: number | null;
  /** Whether it takes a seed (false: none is sent, and the same request paints a new picture each time). */
  seed: boolean;
  /** Width and height: whole pixels from `min` to `max`, multiples of `multiple`. */
  sides: { min: number; max: number; multiple: number };
  /** The picture's megapixels it accepts, where its page limits them. */
  areaMp?: { min: number; max: number };
  maxReferences: number;
  /** Its page promises the requested size exactly (false: a picture of the same shape a few pixels off is resized). */
  exactSize: boolean;
  /** Its own settings, sent as they are (FLUX 3.1's quality mode). */
  settings?: Record<string, unknown>;
}

const CHECKED = 'checked 2026-12-07; LIST_PRICE';

/**
 * The models that can be bought, each with what its page documents (a model
 * is only usable once it has its row: an image without a price is never
 * bought, and a model sent another model's parameters paints badly or is
 * refused). FLUX.2 [klein] 4B is the default; the others are the candidates
 * of the drawing model comparison (MODEL-1). FLUX 3.1's estimate is its full
 * price (it is at half price until 17 December 2026: Runware reports what it
 * charged, and the ledger records that).
 */
export const RUNWARE_MODELS: Record<string, RunwareModel> = {
  [RUNWARE_DEFAULT_MODEL]: {
    label: 'FLUX.2 [klein] 4B',
    source: 'runware.ai/docs/models/bfl-flux-2-klein-4b.md (checked 2026-11-29; LIST_PRICE)',
    confidence: 'LIST_PRICE',
    price: { by: 'size', usdAt1024: 0.0011, usdAt2048: 0.0033 },
    steps: 4,
    cfgScale: 1,
    seed: true,
    sides: { min: 128, max: 2048, multiple: 16 },
    maxReferences: 4,
    exactSize: true,
  },
  'bfl:flux@3-image-klein': {
    label: 'FLUX 3 Klein',
    source: `runware.ai/docs/models/bfl-flux-3-image-klein.md (${CHECKED}; billed by compute time, measured at 16 steps)`,
    confidence: 'LIST_PRICE',
    price: { by: 'size', usdAt1024: 0.0024, usdAt2048: 0.0132 },
    steps: 16,
    cfgScale: null,
    seed: true,
    sides: { min: 128, max: 4096, multiple: 16 },
    maxReferences: 4,
    exactSize: true,
  },
  'bfl:flux@3.1-image': {
    label: 'FLUX 3.1',
    source: `runware.ai/docs/models/bfl-flux-3-1-image.md (${CHECKED}; quality mode at full price, per picture: 1K $0.03, 1.5K $0.042, 2K $0.06)`,
    confidence: 'LIST_PRICE',
    price: {
      by: 'band',
      bands: [
        { upToMp: 1.05, usd: 0.03 },
        { upToMp: 2.36, usd: 0.042 },
        { upToMp: 4.2, usd: 0.06 },
      ],
      usdPerReference: 0,
    },
    steps: null,
    cfgScale: null,
    seed: false,
    sides: { min: 177, max: 11600, multiple: 1 },
    areaMp: { min: 0.25, max: 16.82 },
    maxReferences: 10,
    exactSize: false,
    settings: { mode: 'quality' },
  },
  'bytedance:seedream@5.5': {
    label: 'Seedream 5.5',
    source: `runware.ai/docs/models/bytedance-seedream-5-5.md (${CHECKED}; per picture up to 2.61 MP $0.02, to 4.63 MP $0.035, to 8.29 MP $0.079, plus $0.008 per reference image)`,
    confidence: 'LIST_PRICE',
    price: {
      by: 'band',
      bands: [
        { upToMp: 2.61, usd: 0.02 },
        { upToMp: 4.63, usd: 0.035 },
        { upToMp: 8.29, usd: 0.079 },
      ],
      usdPerReference: 0.008,
    },
    steps: null,
    cfgScale: null,
    seed: false,
    sides: { min: 256, max: 16383, multiple: 1 },
    areaMp: { min: 0.92, max: 8.29 },
    maxReferences: 10,
    exactSize: true,
  },
};

const MP_1024 = (1024 * 1024) / 1e6;
const MP_2048 = (2048 * 2048) / 1e6;
/** The references the ledger's fallback rate counts (the most the library sends: a pose's base drawing and the style anchor, with room). */
const RATE_REFERENCES = 4;

/** The list price of one image of this size with this many reference images (null: no price for the model, or a size it has no price for). Below 1024² the 1024² price applies. */
export function runwarePriceUsd(model: string, width: number, height: number, references = 0): number | null {
  const p = RUNWARE_MODELS[model]?.price;
  if (!p) return null;
  const mp = (width * height) / 1e6;
  let usd: number;
  if (p.by === 'size') {
    const at = Math.min(MP_2048, Math.max(MP_1024, mp));
    usd = p.usdAt1024 + ((at - MP_1024) / (MP_2048 - MP_1024)) * (p.usdAt2048 - p.usdAt1024);
  } else {
    const band = p.bands.find((b) => mp <= b.upToMp + 1e-9);
    if (!band) return null;
    usd = band.usd + Math.max(0, references) * p.usdPerReference;
  }
  return Math.round(usd * 1e6) / 1e6;
}

/** Why Runware would refuse this size for this model (null: it is accepted). A model without a row has the default's rules. */
export function runwareSizeProblem(model: string, width: number, height: number): string | null {
  const m = RUNWARE_MODELS[model] ?? RUNWARE_MODELS[RUNWARE_DEFAULT_MODEL]!;
  const { min, max, multiple } = m.sides;
  for (const [name, value] of [['width', width], ['height', height]] as const) {
    if (!Number.isInteger(value) || value % multiple !== 0 || value < min || value > max) {
      return multiple > 1 ? `${name} must be a multiple of ${multiple} from ${min} to ${max} (got ${value})` : `${name} must be a whole number from ${min} to ${max} (got ${value})`;
    }
  }
  const mp = (width * height) / 1e6;
  if (m.areaMp && (mp < m.areaMp.min - 1e-9 || mp > m.areaMp.max + 1e-9)) return `${width}×${height} is ${Math.round(mp * 100) / 100} MP: ${m.label} takes ${m.areaMp.min} to ${m.areaMp.max} MP`;
  return null;
}

interface RunwareImage {
  taskUUID?: unknown;
  imageUUID?: unknown;
  imageURL?: unknown;
  seed?: unknown;
  cost?: unknown;
  NSFWContent?: unknown;
}

interface RunwareError {
  code?: unknown;
  message?: unknown;
}

export class RunwareImageProvider implements ImageProvider {
  readonly info: ProviderInfo;
  readonly defaults: { model: string };
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly opts: RunwareOptions) {
    if (!opts.apiKey) throw new ProviderError('runware', 'RUNWARE_API_KEY is not set', false);
    this.defaults = { model: opts.model ?? RUNWARE_DEFAULT_MODEL };
    // The ledger's estimate when Runware reports no cost: an upper bound per image (2048², with references), for every allowed size.
    const rates: Rate[] = Object.entries(RUNWARE_MODELS).map(([model, m]) => ({ provider: 'runware', model, unit: 'IMAGES', usdPerUnit: upperBoundUsd(model), source: `${m.source}; 2048² price with ${RATE_REFERENCES} references, an upper bound` }));
    this.info = { kind: 'IMAGE', name: 'runware', mock: false, rates };
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.baseUrl = opts.baseUrl ?? 'https://api.runware.ai/v1';
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  /** The steps and guidance a model is run at: the configured ones, else the model's own (its row), else 4 and 1; null where the model takes none. */
  tuningOf(model: string): { steps: number | null; cfgScale: number | null } {
    const row = RUNWARE_MODELS[model];
    return {
      steps: row && row.steps === null ? null : (this.opts.steps ?? row?.steps ?? 4),
      cfgScale: row && row.cfgScale === null ? null : (this.opts.cfgScale ?? row?.cfgScale ?? 1),
    };
  }

  estimateCostUsd(req: { width: number; height: number; model?: string; references?: number }): ImageCostEstimate {
    const model = req.model ?? this.defaults.model;
    const refs = req.references ?? 0;
    const usd = runwarePriceUsd(model, req.width, req.height, refs);
    if (usd === null) return { usd: null, source: RUNWARE_MODELS[model] ? `no price known for ${req.width}×${req.height} on Runware model ${model}` : `no price known for Runware model ${model}` };
    return { usd, source: `${RUNWARE_MODELS[model]!.source}; for ${req.width}×${req.height}${refs ? ` with ${refs} reference image${refs === 1 ? '' : 's'}` : ''}` };
  }

  /** Configuration only: Runware documents no free request, so nothing is called. */
  async check(): Promise<ImageCheck> {
    const priced = RUNWARE_MODELS[this.defaults.model] ? 'priced' : 'no list price known (costs as Runware reports them)';
    return { ok: true, detail: `configured (not called): model ${this.defaults.model}, ${priced}, key set` };
  }

  async generate(req: ImageRequest): Promise<ImageResult> {
    const model = req.model ?? this.defaults.model;
    if (!req.prompt.trim()) throw new ProviderError('runware', 'Image prompt is empty', false);
    const row = RUNWARE_MODELS[model];
    const size = runwareSizeProblem(model, req.width, req.height);
    if (size) throw new ProviderError('runware', `${size}; not sent`, false);
    if (!Number.isSafeInteger(req.seed) || req.seed < 0) throw new ProviderError('runware', `seed must be a non-negative whole number (got ${req.seed}); not sent`, false);
    const refs = req.referenceImages ?? [];
    const maxReferences = row?.maxReferences ?? RUNWARE_MODELS[RUNWARE_DEFAULT_MODEL]!.maxReferences;
    if (refs.length > maxReferences) throw new ProviderError('runware', `${refs.length} reference images: at most ${maxReferences}; not sent`, false);

    const request = { ...req, model, referenceImages: [...refs] };
    return guardGeneration(this, () => {
      // Never interpolate a price or accept a measured compute-time estimate for orders.
      // Use the most expensive approved band.
      let maxCostMicros: number;
      if (model === RUNWARE_DEFAULT_MODEL && this.tuningOf(model).steps === 4 && this.tuningOf(model).cfgScale === 1) {
        maxCostMicros = 3300;
      } else if (model === 'bfl:flux@3.1-image' && runwarePriceUsd(model, request.width, request.height) !== null) {
        maxCostMicros = 60_000;
      } else if (model === 'bytedance:seedream@5.5' && runwarePriceUsd(model, request.width, request.height) !== null) {
        maxCostMicros = 79_000 + 8000 * request.referenceImages.length;
      } else {
        throw new OrderSpendError('No verified price bound for this image model, size or settings.');
      }
      return { service: 'runware', operation: 'image', model, units: 1, maxCostMicros };
    }, () => this.paint(request));
  }

  private async paint(req: ImageRequest & { model: string; referenceImages: NonNullable<ImageRequest['referenceImages']> }): Promise<ImageResult> {
    const model = req.model;
    const row = RUNWARE_MODELS[model];
    const refs = req.referenceImages;
    const notes: string[] = [];
    const { steps, cfgScale } = this.tuningOf(model);
    const sendsSeed = row?.seed ?? true;
    const taskUUID = randomUUID();
    const task: Record<string, unknown> = {
      taskType: 'imageInference',
      taskUUID,
      model,
      positivePrompt: req.prompt,
      width: req.width,
      height: req.height,
      ...(steps === null ? {} : { steps }),
      ...(sendsSeed ? { seed: req.seed } : {}),
      outputType: 'URL',
      outputFormat: 'PNG',
      includeCost: true,
      numberResults: 1,
      ...(row?.settings ? { settings: row.settings } : {}),
    };
    if (cfgScale !== null && cfgScale > 1) task.CFGScale = cfgScale;
    if (req.negativePrompt?.trim()) {
      if (cfgScale !== null && cfgScale > 1) task.negativePrompt = req.negativePrompt;
      else notes.push(cfgScale === null ? `negative prompt not sent: ${model} takes none` : `negative prompt not sent: ${model} runs at CFG 1, where a negative prompt has no effect`);
    }
    if (!sendsSeed) notes.push(`seed not sent: ${model} takes none, so this picture cannot be painted again the same`);
    if (refs.length) task.inputs = { referenceImages: refs.map(referenceInput) };

    const metaFor = (attempts: number, found?: RunwareImage): CallMeta => {
      const cost = typeof found?.cost === 'number' && Number.isFinite(found.cost) && found.cost >= 0 ? found.cost : undefined;
      const imageUUID = typeof found?.imageUUID === 'string' ? found.imageUUID : undefined;
      const note = [
        cost === undefined ? `Runware reported no cost; list price for ${req.width}×${req.height} ≈ ${priceText(runwarePriceUsd(model, req.width, req.height, refs.length))}` : null,
        attempts > 1 ? `sent ${attempts} times after a connection failure: an earlier attempt may also have been billed` : null,
      ].filter(Boolean);
      return {
        provider: 'runware',
        model,
        mock: false,
        usage: [{ unit: 'IMAGES', quantity: 1 }],
        usageSource: 'COUNTED',
        attempts,
        providerRequestId: taskUUID,
        ...(imageUUID ? { providerJobId: imageUUID } : {}),
        ...(cost !== undefined ? { actualCostUsd: cost } : {}),
        ...(note.length ? { costNote: note.join('; ') } : {}),
      };
    };

    const { body, status, attempts } = await this.post([task], req.signal);
    const errors = Array.isArray((body as { errors?: unknown }).errors) ? ((body as { errors: RunwareError[] }).errors) : [];
    const data = (body as { data?: unknown }).data;
    // Runware has answered a non-2xx status carrying a finished, billed image: an image in the response wins over the status.
    const hasImage = Array.isArray(data) && data.some((d) => d && typeof (d as RunwareImage).imageURL === 'string' && (d as RunwareImage).imageURL);
    if (errors.length || ((status < 200 || status >= 300) && !hasImage)) throw mapError(status, errors, body, attempts);

    const found = Array.isArray(data) ? (data as RunwareImage[]).find((d) => d && d.taskUUID === taskUUID) ?? (data[0] as RunwareImage | undefined) : undefined;
    // From here the image may already be billed: failures keep the usage so the ledger still costs it.
    const billed = (message: string, retryable: boolean, cause?: unknown) =>
      new ProviderError('runware', message, retryable, { status, attempts, meta: metaFor(attempts, found), ...(cause === undefined ? {} : { cause }) });
    if (!found || typeof found.imageURL !== 'string' || !found.imageURL) throw billed('Response had no image URL', true);
    if (found.NSFWContent === true) throw new ImageRefusedError('runware', 'Runware flagged the image as NSFW content (refused)', { status, attempts, meta: metaFor(attempts, found) });

    let bytes: Uint8Array;
    try {
      bytes = await this.download(found.imageURL, req.signal);
    } catch (err) {
      if (req.signal?.aborted) throw billed('Cancelled while downloading the image', false, err);
      // Retryable also where the file was over the size cap (KI-923): the next generation is a new picture at a new
      // address, and a drawing left out of a render costs more than the few cents another one does. A render tells a
      // failure that carries its usage from no answer at all: it asks for such a picture a few times only, under its
      // ceiling, and then goes on without it (KI-969, PictureFaults).
      throw billed(`Downloading the image failed: ${err instanceof Error ? err.message : String(err)}`, true, err);
    }
    let image = sniffImage(bytes);
    if (!image) throw billed('The downloaded file is not a PNG or JPEG image', true);
    // KI-998: decoded once in full. A damaged picture can have a good header, and then ended the render's try at its
    // key-out; refused here, it is asked for again like any other picture that cannot be used (KI-969).
    try {
      await sharp(bytes).raw().toBuffer();
    } catch (err) {
      throw billed('The downloaded picture is damaged', true, err);
    }
    if (image.width !== req.width || image.height !== req.height) {
      // A model that does not promise the exact size may answer the same shape a few pixels off: resized, and said so.
      if (row?.exactSize !== false || !sameShape(image, req)) throw billed(`The image is ${image.width}×${image.height}, not the requested ${req.width}×${req.height}`, false);
      notes.push(`${model} answered ${image.width}×${image.height}: resized to the requested ${req.width}×${req.height}`);
      bytes = new Uint8Array(await sharp(bytes).resize(req.width, req.height, { fit: 'fill' }).png().toBuffer());
      image = { mimeType: 'image/png', width: req.width, height: req.height };
    }
    const meta = metaFor(attempts, found);
    const seed = sendsSeed && typeof found.seed === 'number' && Number.isSafeInteger(found.seed) ? found.seed : req.seed;
    return { bytes, mimeType: image.mimeType, width: image.width, height: image.height, seed, costUsd: meta.actualCostUsd ?? null, notes, meta };
  }

  /** One POST; sent once more only when no response arrived at all. */
  private async post(tasks: unknown[], signal?: AbortSignal): Promise<{ body: unknown; status: number; attempts: number }> {
    for (let attempt = 0; ; attempt++) {
      const attempts = attempt + 1;
      let res: Response;
      try {
        res = await this.fetchImpl(this.baseUrl, {
          method: 'POST',
          ...(orderManaged(this) && { redirect: 'error' }),
          headers: { authorization: `Bearer ${this.opts.apiKey!}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(tasks),
          signal: this.signal(signal),
        });
      } catch (err) {
        if (signal?.aborted) throw new ProviderError('runware', 'imageInference: cancelled', false, { cause: err, attempts });
        if (attempt < 1 && !orderManaged(this)) continue;
        throw new ProviderError('runware', `imageInference: request ${describeFailure(err, this.timeoutMs)}`, true, { cause: err, attempts });
      }
      let text: string;
      try {
        text = await res.text();
      } catch (err) {
        // Served, so possibly billed: not sent again.
        throw new ProviderError('runware', `imageInference: HTTP ${res.status}, then reading the response ${describeFailure(err, this.timeoutMs)}`, true, { cause: err, status: res.status, attempts });
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch (err) {
        if (!res.ok) throw mapError(res.status, [], text, attempts);
        throw new ProviderError('runware', `imageInference: HTTP ${res.status} response was not valid JSON`, true, { cause: err, status: res.status, attempts });
      }
      return { body: body ?? {}, status: res.status, attempts };
    }
  }

  /** The CDN needs no authorisation (none is sent there). A GET is safe to repeat: once more on a connection failure. */
  private async download(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    if (!/^https:\/\//i.test(url)) throw new Error(`not an https URL: ${url.slice(0, 80)}`);
    // KI-923: a painted picture is a few MB, and the body used to be read whole whatever its size. A declared length
    // over the cap is refused unread, and the bytes are counted as they arrive: the length can be absent or wrong.
    const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
    const tooLarge = () => new Error(`the file is larger than ${MAX_IMAGE_BYTES} bytes`);
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.fetchImpl(url, { method: 'GET', signal: this.signal(signal) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) {
          await res.body?.cancel().catch(() => undefined);
          throw tooLarge();
        }
        if (!res.body) return new Uint8Array(await res.arrayBuffer());
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_IMAGE_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw tooLarge();
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(total);
        let at = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, at);
          at += chunk.byteLength;
        }
        return bytes;
      } catch (err) {
        // Too large is the file, not the connection: it is not fetched a second time.
        if (signal?.aborted || attempt >= 1 || (err instanceof Error && /^(HTTP 4|the file is larger than )/.test(err.message))) throw err;
      }
    }
  }

  private signal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }
}

/** The 2048² price with RATE_REFERENCES references (the dearest band where 2048² has none): the ledger's upper bound per image. */
function upperBoundUsd(model: string): number {
  const m = RUNWARE_MODELS[model]!;
  const at2048 = runwarePriceUsd(model, 2048, 2048, RATE_REFERENCES);
  if (at2048 !== null) return at2048;
  return m.price.by === 'band' ? Math.max(...m.price.bands.map((b) => b.usd)) + RATE_REFERENCES * m.price.usdPerReference : 0;
}

/** Within 2% of the requested width-to-height ratio, and within a fifth of its size: the requested picture, sized a little off. */
function sameShape(got: { width: number; height: number }, asked: { width: number; height: number }): boolean {
  const ratio = got.width / got.height / (asked.width / asked.height);
  const scale = got.width / asked.width;
  return Math.abs(ratio - 1) <= 0.02 && scale >= 0.8 && scale <= 1.25;
}

/** A reference image as Runware takes it: a URL as is, bytes as a data URI. */
function referenceInput(ref: string | Uint8Array): string {
  if (typeof ref === 'string') return ref;
  const type = sniffImage(ref)?.mimeType;
  if (!type) throw new ProviderError('runware', 'A reference image is not a PNG or JPEG; not sent', false);
  return `data:${type};base64,${Buffer.from(ref).toString('base64')}`;
}

const priceText = (usd: number | null) => (usd === null ? 'unknown (no list price for this model)' : `$${usd}`);

function describeFailure(err: unknown, timeoutMs: number): string {
  const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
  return timedOut ? `timed out after ${timeoutMs} ms` : `failed: ${err instanceof Error ? err.message : String(err)}`;
}

/** Runware's error (an `errors` list, else the HTTP status) as a ProviderError saying whether retrying can help. */
function mapError(status: number, errors: RunwareError[], body: unknown, attempts: number): ProviderError {
  const first = errors[0] ?? {};
  const code = typeof first.code === 'string' ? first.code : '';
  const message =
    typeof first.message === 'string' ? first.message : typeof body === 'string' ? body.slice(0, 300) : body && typeof body === 'object' ? JSON.stringify(body).slice(0, 300) : '';
  const detail = [code, message].filter(Boolean).join(': ') || `HTTP ${status}`;
  const details = { status, attempts };
  // Out of credit, whatever HTTP status and code it came with: render 8 of story 1 was told
  // "concurrentRequestLimitExceeded: Insufficient available balance. 0.4 credits are currently reserved for requests in
  // progress…" (the balance within cents of nothing) and went on without 19 pictures. Status 402 for all of them, so a
  // job stops on it (KI-893).
  if (/insufficient.?credit|insufficient.?(available.?)?balance|payment/i.test(code) || /insufficient (available )?(credit|balance)|balance is too low/i.test(message) || status === 402) {
    return new ProviderError('runware', `Runware account has insufficient credits — add credit at my.runware.ai/wallet (${detail})`, false, { ...details, status: 402 });
  }
  const aboutContent = /nsfw|moderat|content.?polic|safety|prohibited/i.test(code);
  // A bare 403 is the key's refusal, but not one whose code says it is about the picture: that costs one picture.
  if (/api.?key|auth|unauthori[sz]ed|forbidden/i.test(code) || status === 401 || (status === 403 && !aboutContent)) {
    // A refused key is a 401 whatever status it came with (as a 402 above), so a job stops on it (KI-969).
    return new ProviderError('runware', `Runware refused the API key (RUNWARE_API_KEY): ${detail}`, false, { ...details, status: status === 403 ? 403 : 401 });
  }
  if (aboutContent) {
    return new ImageRefusedError('runware', `Runware refused the content: ${detail}`, details);
  }
  const retryable = status === 429 || status >= 500 || /timeout|unavailable|overload|rate.?limit|internal/i.test(code);
  return new ProviderError('runware', `imageInference failed: ${detail}`, retryable, details);
}
