import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as Ort from 'onnxruntime-node';
import sharp, { type Metadata } from 'sharp';

export { KeyoutEmptyError, keyoutWhite, type KeyoutBox, type KeyoutOptions, type KeyoutResult } from './keyout.ts';
export { GAP_COLOURS, PAPER_GAPS_VERSION, READER_LEAD_FLOOR, findPaperGaps, type DepthReader, type GapColour, type GapQuestion, type GapReader, type GapVerdict, type PaperGaps, type PaperGapsOptions, type PaperRegion, type PaperTest } from './gaps.ts';

/**
 * Local vision tools on onnxruntime-node (CPU), free to run:
 *
 * - `estimateDepth`: Depth Anything V2 Small (Apache-2.0), quantised ONNX
 *   from onnx-community. A relative depth map: near = bright.
 * - `cutout`: BiRefNet_lite (MIT), ONNX from onnx-community. The subject on
 *   a transparent background. (RMBG models are not used: non-commercial.)
 *
 * The models are files, never fetched at runtime: VISION_MODELS_DIR
 * (default <repo>/models/vision) holds them under the names below;
 * scripts/fetch-vision-models.sh downloads and verifies them. Each model's
 * session is created once and reused until releaseVision lets it go;
 * inference runs one call at a time (CPU-bound — running two at once would
 * only slow both).
 *
 * onnxruntime itself is loaded at the first call, never on import: a process
 * that imports these tools and never runs a model (the API serving a page)
 * does not load the native library. Its sessions run without onnxruntime's
 * memory arena and pattern: with them, one BiRefNet run on a 1920×1080 set held
 * 8–13 GB; without, about 1.1 GB, as fast.
 */

export const VISION_MODEL_FILES = {
  depth: 'depth-anything-v2-small.onnx',
  cutout: 'birefnet-lite.onnx',
} as const;
export type VisionModel = keyof typeof VISION_MODEL_FILES;

/** Input side of each model and its normalisation (ImageNet mean/std for both). */
const DEPTH_SIZE = 518;
/** Depth Anything's patch: its input sides are multiples of it. */
const DEPTH_PATCH = 14;
const CUTOUT_SIZE = 1024;
const MEAN = [0.485, 0.456, 0.406] as const;
const STD = [0.229, 0.224, 0.225] as const;

export class VisionModelMissingError extends Error {
  constructor(readonly model: VisionModel, readonly path: string) {
    super(`Vision model "${model}" not found at ${path} — run scripts/fetch-vision-models.sh (or set VISION_MODELS_DIR)`);
    this.name = 'VisionModelMissingError';
  }
}

export interface VisionOptions {
  /** Overrides VISION_MODELS_DIR / the default directory. */
  modelsDir?: string;
}

export interface DepthOptions extends VisionOptions {
  /**
   * Reads the picture at its own shape, its longer side about this many pixels (each side a multiple of the model's
   * 14-pixel patch), instead of squeezed into 518 × 518: finer where the picture is tall or wide (a standing drawing
   * is read at about twice the height). Costs in proportion to the pixels read.
   */
  longSide?: number;
}

/** <repo>/models/vision, from this file's place in packages/providers/src/vision. */
const DEFAULT_MODELS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../models/vision');

export function visionModelsDir(opts: VisionOptions = {}): string {
  return opts.modelsDir ?? (process.env.VISION_MODELS_DIR || DEFAULT_MODELS_DIR);
}

export function visionModelPath(model: VisionModel, opts: VisionOptions = {}): string {
  return join(visionModelsDir(opts), VISION_MODEL_FILES[model]);
}

/** Which models are present (nothing is loaded). */
export function visionModelsAvailable(opts: VisionOptions = {}): Record<VisionModel, boolean> {
  return { depth: existsSync(visionModelPath('depth', opts)), cutout: existsSync(visionModelPath('cutout', opts)) };
}

let runtime: Promise<typeof Ort> | null = null;
/** onnxruntime, loaded once at the first call (a failed load is tried again at the next). */
function onnxRuntime(): Promise<typeof Ort> {
  if (!runtime) {
    runtime = import('onnxruntime-node');
    runtime.catch(() => {
      runtime = null;
    });
  }
  return runtime;
}

const sessions = new Map<string, Promise<Ort.InferenceSession>>();

function session(model: VisionModel, opts: VisionOptions): Promise<Ort.InferenceSession> {
  const path = visionModelPath(model, opts);
  let s = sessions.get(path);
  if (!s) {
    if (!existsSync(path)) return Promise.reject(new VisionModelMissingError(model, path));
    s = onnxRuntime().then((ort) => ort.InferenceSession.create(path, { graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false }));
    s.catch(() => sessions.delete(path));
    sessions.set(path, s);
  }
  return s;
}

/** One inference at a time, across both models. */
let queue: Promise<unknown> = Promise.resolve();
function serialised<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Lets go of the models' sessions once the runs asked for before it end (it waits its turn with them): a process done
 * with them (a render, before its video) frees their memory, about the size of the model files. A run asked for after
 * it loads its model again.
 */
export function releaseVision(): Promise<void> {
  return serialised(async () => {
    const open = [...sessions.values()];
    sessions.clear();
    for (const s of open) {
      try {
        await (await s).release();
      } catch {
        // A session that never loaded has nothing to let go of.
      }
    }
  });
}

/** The image as a normalised NCHW float tensor of width × height (stretched to fill). */
async function inputTensor(image: Uint8Array, width: number, height: number = width): Promise<Ort.Tensor> {
  const rgb = await sharp(image).removeAlpha().toColourspace('srgb').resize(width, height, { fit: 'fill' }).raw().toBuffer();
  const plane = width * height;
  const f = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) f[c * plane + i] = (rgb[i * 3 + c]! / 255 - MEAN[c]!) / STD[c]!;
  const ort = await onnxRuntime();
  return new ort.Tensor('float32', f, [1, 3, height, width]);
}

/** The depth model's input for a picture of this size read at its own shape (DepthOptions.longSide). */
export function depthInputSize(width: number, height: number, longSide: number): { width: number; height: number } {
  const s = longSide / Math.max(width, height);
  const side = (v: number) => Math.max(DEPTH_PATCH, Math.round((v * s) / DEPTH_PATCH) * DEPTH_PATCH);
  return { width: side(width), height: side(height) };
}

async function imageSize(image: Uint8Array): Promise<{ width: number; height: number }> {
  let meta: Metadata;
  try {
    meta = await sharp(image).metadata();
  } catch (err) {
    throw new Error(`Not a readable image: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (!meta.width || !meta.height) throw new Error('Not a readable image: no size');
  return { width: meta.width, height: meta.height };
}

async function run(model: VisionModel, input: Ort.Tensor, opts: VisionOptions): Promise<{ data: Float32Array; dims: readonly number[] }> {
  // The session is taken in turn, so a release asked for before this run never lets go of it under it.
  return serialised(async () => {
    const s = await session(model, opts);
    const out = (await s.run({ [s.inputNames[0]!]: input }))[s.outputNames[0]!]!;
    return { data: out.data as Float32Array, dims: out.dims };
  });
}

/**
 * A depth map of the image: an 8-bit greyscale PNG of the same size, near =
 * bright (min–max normalised), lightly blurred so parallax edges stay soft.
 */
export async function estimateDepth(image: Uint8Array, opts: DepthOptions = {}): Promise<Uint8Array> {
  const { width, height } = await imageSize(image);
  const input = opts.longSide ? depthInputSize(width, height, opts.longSide) : { width: DEPTH_SIZE, height: DEPTH_SIZE };
  const { data, dims } = await run('depth', await inputTensor(image, input.width, input.height), opts);
  const h = dims[dims.length - 2]!;
  const w = dims[dims.length - 1]!;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of data) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = hi - lo || 1;
  const px = Buffer.alloc(w * h);
  // Depth Anything predicts relative inverse depth: larger = nearer = brighter.
  for (let i = 0; i < w * h; i++) px[i] = Math.round((255 * (data[i]! - lo)) / span);
  const sigma = Math.max(0.5, Math.min(width, height) / 540);
  const out = await sharp(px, { raw: { width: w, height: h, channels: 1 } }).resize(width, height, { fit: 'fill' }).blur(sigma).toColourspace('b-w').png().toBuffer();
  return new Uint8Array(out);
}

/** The subject cut out: a PNG of the same size with the background transparent (soft alpha from the model's mask). */
export async function cutout(image: Uint8Array, opts: VisionOptions = {}): Promise<Uint8Array> {
  const { width, height } = await imageSize(image);
  const { data, dims } = await run('cutout', await inputTensor(image, CUTOUT_SIZE), opts);
  const h = dims[dims.length - 2]!;
  const w = dims[dims.length - 1]!;
  // The model's output may be logits or probabilities: logits are squashed.
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of data) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const logits = lo < 0 || hi > 1;
  const mask = Buffer.alloc(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = logits ? 1 / (1 + Math.exp(-data[i]!)) : data[i]!;
    mask[i] = Math.round(255 * Math.min(1, Math.max(0, p)));
  }
  // (sharp writes a one-channel raw image back as three channels: the first is kept.)
  const alpha = await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).resize(width, height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
  // RGB first, then the mask as its alpha (sharp would drop a joined channel if both happened in one pipeline).
  const rgb = await sharp(image).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const out = await sharp(rgb, { raw: { width, height, channels: 3 } }).joinChannel(alpha, { raw: { width, height, channels: 1 } }).png().toBuffer();
  return new Uint8Array(out);
}
