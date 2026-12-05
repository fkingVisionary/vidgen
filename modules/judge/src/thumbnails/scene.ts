import { createHash } from 'node:crypto';
import { roundUsd } from '@docengine/core';
import type { CallProvider } from '@docengine/animation';
import type { ImageProvider } from '@docengine/providers';
import { FRAME } from './compose.ts';

/**
 * The painted scene of an episode's thumbnails (THUMB-1, SW-035): ONE image-model call per package, through the ledger
 * on the episode's frame project (so the episode's budget counts it like every other paid step), on the channel's
 * image model (its profile's production.imageModel; null: the provider's default). Both new layouts reuse it.
 *
 * - Its own cap: SCENE_PAINT_CAP_USD a package. A call whose price is unknown (a real provider with no rate) or over
 *   the cap is never made.
 * - The picture is the episode's most striking moment or subject as a detailed, dramatic comic-ink illustration in
 *   rich colour, with no text or lettering, no large human faces, at 16:9, its left ~35% and upper-left band kept
 *   simpler (the presenter and the banner go there).
 * - A call refused, failed or not made falls back to today's base (the story's own key art) and says why; both
 *   layouts are still made.
 */

/** The most a package spends on its painted scene (US$). */
export const SCENE_PAINT_CAP_USD = 0.3;
/** The ledger's task for the call. */
export const SCENE_PAINT_TASK = 'studio.package.scene';
export const SCENE_PROMPT_VERSION = 'thumbnail-scene-1.0-2026-12-06';
/** The painting's size: the thumbnail's own (multiples of 16, 16:9). */
export const SCENE_SIZE = { width: FRAME.width, height: FRAME.height } as const;

export interface ScenePromptInput {
  theme: string;
  /** The story the thumbnails show: its title and the claims its words rest on (their statements). */
  story: { title: string; moments: readonly string[] };
}

const clean = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The painting's prompt and what to avoid (deterministic: never narration text, only the theme, a title and claims). */
export function scenePrompt(a: ScenePromptInput): { prompt: string; negativePrompt: string } {
  const moments = a.story.moments.slice(0, 2).map((m) => clean(m, 220));
  return {
    prompt: [
      `A detailed, dramatic comic-ink illustration of the most striking moment of a true story: ${clean(a.story.title, 160)}${moments.length ? ` (${moments.join('; ')})` : ''}.`,
      `The episode's theme: ${clean(a.theme, 160)}.`,
      'Bold black ink linework with painted textures, rich saturated colour, cinematic light, strong depth and atmosphere, a wide 16:9 composition with the subject large on the right two-thirds.',
      'Keep the left third of the picture and the band across its upper left simpler and calmer (sky, shadow, wall, mist or open ground): a character and a title are added there later.',
      'No text, no letters, no words, no numbers, no signs with writing, no logos, no watermark; no large human faces or portraits (people small, seen from afar or from behind); no cartoon mascot.',
    ].join(' '),
    negativePrompt: 'text, letters, words, numbers, writing, caption, signage, logo, watermark, signature, close-up face, portrait, large face, photograph, photorealistic, 3d render, mascot, television character',
  };
}

export interface PaintedScene {
  png: Uint8Array | null;
  /** 'painted' (the call's picture), or 'fallback' (today's base: the story's key art). */
  source: 'painted' | 'fallback';
  mock: boolean;
  costUsd: number | null;
  providerCallId: string | null;
  /** Why it fell back, or the MOCK label (null: a real painting). */
  note: string | null;
}

/** The price of the painting before it is bought (null: none known). */
export function scenePriceUsd(image: Pick<ImageProvider, 'estimateCostUsd'>, model: string | null): number | null {
  return image.estimateCostUsd({ ...SCENE_SIZE, ...(model ? { model } : {}) }).usd;
}

/**
 * The package's one painting: refused before the call when it cannot be priced or is over the cap; else one call
 * through the ledger (task SCENE_PAINT_TASK). Never throws: a failure is a fallback with why.
 */
export async function paintScene(
  call: CallProvider,
  image: ImageProvider | null | undefined,
  input: ScenePromptInput & { model: string | null; seedKey: string; capUsd?: number },
): Promise<PaintedScene> {
  const fallback = (why: string, extra: Partial<PaintedScene> = {}): PaintedScene => ({ png: null, source: 'fallback', mock: false, costUsd: null, providerCallId: null, note: `${why}: the thumbnails are drawn on the story's own picture instead`, ...extra });
  if (!image) return fallback('No image model is configured here');
  const cap = input.capUsd ?? SCENE_PAINT_CAP_USD;
  const price = scenePriceUsd(image, input.model);
  if (price === null && !image.info.mock) return fallback(`The painted scene cannot be priced on ${input.model ?? image.defaults.model}, so it is not painted (a spend that cannot be bounded is never made)`);
  if (price !== null && price > cap) return fallback(`The painted scene would cost about $${price.toFixed(2)}, more than its $${cap.toFixed(2)} cap`);
  const p = scenePrompt(input);
  const seed = createHash('sha256').update(`thumbnail-scene:${input.seedKey}`).digest().readUInt32LE(0) % 2_147_483_647;
  let callId: string | null = null;
  try {
    const r = await call('image', 'image.generate', () => image.generate({ prompt: p.prompt, negativePrompt: p.negativePrompt, ...SCENE_SIZE, seed, ...(input.model ? { model: input.model } : {}) }), {
      request: { task: SCENE_PAINT_TASK, promptVersion: SCENE_PROMPT_VERSION, prompt: p.prompt, negativePrompt: p.negativePrompt, ...SCENE_SIZE, seed, model: input.model ?? image.defaults.model, capUsd: cap },
      summarize: (x) => ({ width: x.width, height: x.height, seed: x.seed, costUsd: x.costUsd, notes: x.notes }),
      onRecorded: (id) => (callId = id),
    });
    const costUsd = r.costUsd ?? price;
    return { png: r.bytes, source: 'painted', mock: r.meta.mock, costUsd: costUsd === null ? null : roundUsd(costUsd), providerCallId: callId, note: r.meta.mock ? 'MOCK painted scene: a placeholder picture from the mock image provider, not a painting' : null };
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    return fallback(`The painted scene could not be made (${why})`, { providerCallId: callId });
  }
}
