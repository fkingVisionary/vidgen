import { randomUUID } from 'node:crypto';
import type { Rate } from '@docengine/core';
import { ImageRefusedError, sniffImage, type ImageCheck, type ImageCostEstimate, type ImageProvider, type ImageRequest, type ImageResult } from '../image.ts';
import { ProviderError, type CallMeta, type ProviderInfo } from '../types.ts';

/**
 * Runware image inference (https://runware.ai/docs) — the only place in the
 * codebase that knows Runware's API. Checked against the docs on 2026-11-29:
 *
 * - REST: POST https://api.runware.ai/v1 with a JSON array of tasks and
 *   `Authorization: Bearer <key>`. One `imageInference` task per call here.
 *   The answer is `{data: [{taskUUID, imageUUID, imageURL, seed, cost,
 *   NSFWContent}]}` or `{errors: [{code, message, …}]}`.
 * - FLUX.2 [klein] 4B (`runware:400@4`) is step-distilled: 4 steps, CFG 1.
 *   At CFG 1 a negative prompt has no effect, so it is only sent when a
 *   CFGScale above 1 is configured; otherwise it is left out and the result
 *   says so (it is never folded into the prompt).
 * - Width and height: multiples of 16 from 128 to 2048.
 * - `includeCost: true` makes Runware report each task's cost in USD: that
 *   is the ledger's VENDOR_REPORTED amount. Without it the ledger estimates
 *   from the price card below (the 2048² price: an upper bound).
 * - `outputType: 'URL'`: the image is downloaded from Runware's CDN (no
 *   authorisation is sent there) and checked to be a PNG/JPEG of the
 *   requested size.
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
  /** Inference steps for every model (unset: each priced model's own, else 4). */
  steps?: number;
  /** Classifier-free guidance for every model (unset: each priced model's own, else 1). Above 1 a negative prompt is sent; at 1 it would do nothing. */
  cfgScale?: number;
  baseUrl?: string;
  timeoutMs?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

export const RUNWARE_DEFAULT_MODEL = 'runware:400@4';
const PRICING_SOURCE = 'runware.ai/docs/models/bfl-flux-2-klein-4b.md (checked 2026-11-29; LIST_PRICE)';

/**
 * The models with a list price: per image at 1024² and 2048² (interpolated by
 * megapixels between them), and the inference steps and guidance each model
 * is run at (a model is only usable once it has its row: an image without a
 * price is never bought, and a model run at another model's steps paints
 * badly).
 */
export const RUNWARE_PRICES: Record<string, { usdAt1024: number; usdAt2048: number; source: string; confidence: 'LIST_PRICE'; steps: number; cfgScale: number }> = {
  [RUNWARE_DEFAULT_MODEL]: { usdAt1024: 0.0011, usdAt2048: 0.0033, source: PRICING_SOURCE, confidence: 'LIST_PRICE', steps: 4, cfgScale: 1 },
};

const MP_1024 = (1024 * 1024) / 1e6;
const MP_2048 = (2048 * 2048) / 1e6;
const MIN_SIDE = 128;
const MAX_SIDE = 2048;
const MAX_REFERENCES = 4;

/** The list price of one image of this size (null: no price for the model). Below 1024² the 1024² price applies. */
export function runwarePriceUsd(model: string, width: number, height: number): number | null {
  const p = RUNWARE_PRICES[model];
  if (!p) return null;
  const mp = Math.min(MP_2048, Math.max(MP_1024, (width * height) / 1e6));
  const usd = p.usdAt1024 + ((mp - MP_1024) / (MP_2048 - MP_1024)) * (p.usdAt2048 - p.usdAt1024);
  return Math.round(usd * 1e6) / 1e6;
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
    // The ledger's estimate when Runware reports no cost: the 2048² price per image (an upper bound for every allowed size).
    const rates: Rate[] = Object.entries(RUNWARE_PRICES).map(([model, p]) => ({ provider: 'runware', model, unit: 'IMAGES', usdPerUnit: p.usdAt2048, source: `${p.source}; 2048² price, an upper bound` }));
    this.info = { kind: 'IMAGE', name: 'runware', mock: false, rates };
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.baseUrl = opts.baseUrl ?? 'https://api.runware.ai/v1';
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  /** The steps and guidance a model is run at: the configured ones, else the model's own (its price row), else 4 and 1. */
  tuningOf(model: string): { steps: number; cfgScale: number } {
    const row = RUNWARE_PRICES[model];
    return { steps: this.opts.steps ?? row?.steps ?? 4, cfgScale: this.opts.cfgScale ?? row?.cfgScale ?? 1 };
  }

  estimateCostUsd(req: { width: number; height: number; model?: string }): ImageCostEstimate {
    const model = req.model ?? this.defaults.model;
    const usd = runwarePriceUsd(model, req.width, req.height);
    return usd === null ? { usd: null, source: `no price known for Runware model ${model}` } : { usd, source: `${RUNWARE_PRICES[model]!.source}; interpolated for ${req.width}×${req.height}` };
  }

  /** Configuration only: Runware documents no free request, so nothing is called. */
  async check(): Promise<ImageCheck> {
    const priced = RUNWARE_PRICES[this.defaults.model] ? 'priced' : 'no list price known (costs as Runware reports them)';
    return { ok: true, detail: `configured (not called): model ${this.defaults.model}, ${priced}, key set` };
  }

  async generate(req: ImageRequest): Promise<ImageResult> {
    const model = req.model ?? this.defaults.model;
    if (!req.prompt.trim()) throw new ProviderError('runware', 'Image prompt is empty', false);
    for (const [name, value] of [['width', req.width], ['height', req.height]] as const) {
      if (!Number.isInteger(value) || value % 16 !== 0 || value < MIN_SIDE || value > MAX_SIDE) {
        throw new ProviderError('runware', `${name} must be a multiple of 16 from ${MIN_SIDE} to ${MAX_SIDE} (got ${value}); not sent`, false);
      }
    }
    if (!Number.isSafeInteger(req.seed) || req.seed < 0) throw new ProviderError('runware', `seed must be a non-negative whole number (got ${req.seed}); not sent`, false);
    const refs = req.referenceImages ?? [];
    if (refs.length > MAX_REFERENCES) throw new ProviderError('runware', `${refs.length} reference images: at most ${MAX_REFERENCES}; not sent`, false);

    const notes: string[] = [];
    const { steps, cfgScale } = this.tuningOf(model);
    const taskUUID = randomUUID();
    const task: Record<string, unknown> = {
      taskType: 'imageInference',
      taskUUID,
      model,
      positivePrompt: req.prompt,
      width: req.width,
      height: req.height,
      steps,
      seed: req.seed,
      outputType: 'URL',
      outputFormat: 'PNG',
      includeCost: true,
      numberResults: 1,
    };
    if (cfgScale > 1) task.CFGScale = cfgScale;
    if (req.negativePrompt?.trim()) {
      if (cfgScale > 1) task.negativePrompt = req.negativePrompt;
      else notes.push(`negative prompt not sent: ${model} runs at CFG 1, where a negative prompt has no effect`);
    }
    if (refs.length) task.inputs = { referenceImages: refs.map(referenceInput) };

    const metaFor = (attempts: number, found?: RunwareImage): CallMeta => {
      const cost = typeof found?.cost === 'number' && Number.isFinite(found.cost) && found.cost >= 0 ? found.cost : undefined;
      const imageUUID = typeof found?.imageUUID === 'string' ? found.imageUUID : undefined;
      const note = [
        cost === undefined ? `Runware reported no cost; list price for ${req.width}×${req.height} ≈ ${priceText(runwarePriceUsd(model, req.width, req.height))}` : null,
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
      throw billed(`Downloading the image failed: ${err instanceof Error ? err.message : String(err)}`, true, err);
    }
    const image = sniffImage(bytes);
    if (!image) throw billed('The downloaded file is not a PNG or JPEG image', true);
    if (image.width !== req.width || image.height !== req.height) throw billed(`The image is ${image.width}×${image.height}, not the requested ${req.width}×${req.height}`, false);
    const meta = metaFor(attempts, found);
    const seed = typeof found.seed === 'number' && Number.isSafeInteger(found.seed) ? found.seed : req.seed;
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
          headers: { authorization: `Bearer ${this.opts.apiKey!}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(tasks),
          signal: this.signal(signal),
        });
      } catch (err) {
        if (signal?.aborted) throw new ProviderError('runware', 'imageInference: cancelled', false, { cause: err, attempts });
        if (attempt < 1) continue;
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
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.fetchImpl(url, { method: 'GET', signal: this.signal(signal) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      } catch (err) {
        if (signal?.aborted || attempt >= 1 || (err instanceof Error && /^HTTP 4/.test(err.message))) throw err;
      }
    }
  }

  private signal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }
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
  if (/insufficient.?credit|insufficient.?balance|payment/i.test(code) || status === 402) {
    return new ProviderError('runware', `Runware account has insufficient credits — add credit at my.runware.ai/wallet (${detail})`, false, details);
  }
  if (/api.?key|auth|unauthori[sz]ed|forbidden/i.test(code) || status === 401 || status === 403) {
    return new ProviderError('runware', `Runware refused the API key (RUNWARE_API_KEY): ${detail}`, false, details);
  }
  if (/nsfw|moderat|content.?polic|safety|prohibited/i.test(code)) {
    return new ImageRefusedError('runware', `Runware refused the content: ${detail}`, details);
  }
  const retryable = status === 429 || status >= 500 || /timeout|unavailable|overload|rate.?limit|internal/i.test(code);
  return new ProviderError('runware', `imageInference failed: ${detail}`, retryable, details);
}
