import { ProviderError, type CallMeta, type ProviderInfo } from './types.ts';

/** A reference image: the bytes themselves, or an https URL the vendor can fetch. */
export type ImageReference = Uint8Array | string;

export interface ImageRequest {
  /** What to paint (deterministic prompt; never narration text). */
  prompt: string;
  /** What to avoid. A model that cannot take one (e.g. no classifier-free guidance) leaves it out and says so in `notes`. */
  negativePrompt?: string;
  width: number;
  height: number;
  /** Explicit seed, recorded, so the same request paints the same picture (best effort at the vendor). */
  seed: number;
  /** The provider's default model when omitted. */
  model?: string;
  /** Recurring characters / objects (≤ 4 on the default model; each model has its own limit). */
  referenceImages?: readonly ImageReference[];
  /** Cancels the request (the job was cancelled). */
  signal?: AbortSignal;
}

export type ImageMimeType = 'image/png' | 'image/jpeg';

export interface ImageResult {
  bytes: Uint8Array;
  mimeType: ImageMimeType;
  /** Measured from the returned file (always the requested size: anything else is refused). */
  width: number;
  height: number;
  /** The seed the vendor used (the requested one unless it says otherwise). */
  seed: number;
  /** The vendor-reported cost in USD; null when the vendor reported none (the ledger then estimates it from `info.rates`). */
  costUsd: number | null;
  /** What the request asked for that was not sent (e.g. a negative prompt the model cannot take). */
  notes: string[];
  meta: CallMeta;
}

/** What a cost estimate before a call rests on. */
export interface ImageCostEstimate {
  /** null: no price is known for this model (never $0). */
  usd: number | null;
  source: string;
}

/** What a check found. Never contains a secret; never spends anything. */
export interface ImageCheck {
  ok: boolean;
  detail: string;
}

/** Still images (paintings). Synchronous: one call, one finished image. */
export interface ImageProvider {
  readonly info: ProviderInfo;
  readonly defaults: { model: string };
  /** The price of one image of this size, with this many reference images (where a model charges for them), before it is bought (budget checks). Pure. */
  estimateCostUsd(req: { width: number; height: number; model?: string; references?: number }): ImageCostEstimate;
  generate(req: ImageRequest): Promise<ImageResult>;
  /** Free: never generates, never throws. */
  check(): Promise<ImageCheck>;
}

/** The vendor refused the content (moderation): the caller falls back (a labelled motion card) and flags the scene. */
export class ImageRefusedError extends ProviderError {
  constructor(provider: string, message: string, options?: ConstructorParameters<typeof ProviderError>[3]) {
    super(provider, message, false, options);
    this.name = 'ImageRefusedError';
  }
}

/** The type and size of a PNG or JPEG file, read from its header (null: neither). */
export function sniffImage(bytes: Uint8Array): { mimeType: ImageMimeType; width: number; height: number } | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG: signature, then the IHDR chunk.
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && String.fromCharCode(...bytes.subarray(12, 16)) === 'IHDR') {
    return { mimeType: 'image/png', width: v.getUint32(16), height: v.getUint32(20) };
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1]!;
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const length = v.getUint16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mimeType: 'image/jpeg', height: v.getUint16(i + 5), width: v.getUint16(i + 7) };
      }
      i += 2 + length;
    }
  }
  return null;
}
