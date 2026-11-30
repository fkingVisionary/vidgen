import {
  CAST_SET_PAINT_SIZE,
  CAST_SET_SIZE,
  CAST_SPRITE_SIZE,
  CastCharacterSpec,
  CastPropSpec,
  CastSetSpec,
  PoseKey,
  type SpriteBox,
} from '@docengine/core';
import type { CastCharacter, CastPose, CastProp, CastSet, Database, MediaAsset, Prisma } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { ImageReference, ImageResult, ProviderSet } from '@docengine/providers';
// The key-out alone (pure pixel work): the vision index would load onnxruntime, which the cast library never needs.
import { keyoutWhite } from '@docengine/providers/keyout';
import sharp from 'sharp';
import { storeLibraryAsset } from '../assets.ts';
import { getEffectiveGuide, type EffectiveGuide } from '../channel/service.ts';
import { libraryCaller, type CallProvider } from '../ledger.ts';
import { castSeed, characterPrompt, defaultLikenessRule, poseDescription, posePrompt, propPrompt, setPrompt, type CastPrompt } from './prompts.ts';

/**
 * The cast library of one channel (R2): characters with poses, props and
 * sets, generated through the ImageProvider only when missing and reused by
 * every video after. A character's base is painted from the channel's
 * current style pack and its description on a plain white background; each
 * pose is painted with the base as reference image; sprites are keyed out
 * of the white (edge flood fill) and trimmed. Both the generated original
 * and the keyed sprite are stored as library media assets. Every paid call
 * is recorded in the provider_calls ledger (operation "image.generate",
 * usage IMAGES) and its cost kept on the row. Real people are never given a
 * likeness: a REAL_LABELLED character is drawn as its generic figure and
 * always carries a name label.
 *
 * Two requests for the same missing item at the same moment may both paint
 * it; the first saved wins and the other's images are discarded (one wasted
 * image at worst, never two rows).
 */

export interface CastLibraryDeps {
  db: Database;
  providers: ProviderSet;
  /** The job's ledger call inside a job; by default the library's own (no job). */
  callProvider?: CallProvider;
  /** The project the generation is for (ledger attribution), if any. */
  projectId?: string | null;
}

export interface Ensured<T> {
  item: T;
  /** False: it was already in the library (nothing generated, nothing spent). */
  created: boolean;
}

const json = (v: unknown) => v as Prisma.InputJsonValue;
const isUniqueViolation = (err: unknown): boolean => !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';

interface Painted {
  result: ImageResult;
  callId: string | null;
  costUsd: number | null;
}

export class CastLibrary {
  private readonly call: CallProvider;

  private constructor(
    private readonly deps: CastLibraryDeps,
    readonly channelId: string,
  ) {
    this.call = deps.callProvider ?? libraryCaller(deps.db, deps.providers, { projectId: deps.projectId ?? null });
  }

  /** The library of a channel (by id or slug). */
  static async forChannel(deps: CastLibraryDeps, channelRef: string): Promise<CastLibrary> {
    const guide = await getEffectiveGuide(deps.db, channelRef);
    return new CastLibrary(deps, guide.channelId);
  }

  private guide(): Promise<EffectiveGuide> {
    return getEffectiveGuide(this.deps.db, this.channelId);
  }

  // ── Characters and poses ───────────────────────────────────────────────────

  /** The character with this key, painted (base sprite) only when the library lacks it. */
  async ensureCharacter(input: CastCharacterSpec): Promise<Ensured<CastCharacter>> {
    const spec = CastCharacterSpec.parse(input);
    const { db } = this.deps;
    const existing = await db.castCharacter.findUnique({ where: { channelId_key: { channelId: this.channelId, key: spec.key } } });
    if (existing) return { item: existing, created: false };
    const guide = await this.guide();
    const style = guide.content.visualStyle;
    const p = characterPrompt(style, spec);
    const seed = castSeed(this.channelId, 'character', spec.key);
    const painted = await this.paint(p, seed, CAST_SPRITE_SIZE, [], { item: `character:${spec.key}` });
    const { sprite, original, bbox } = await this.keyed(painted, `character:${spec.key}`);
    try {
      const item = await db.castCharacter.create({
        data: {
          channelId: this.channelId,
          key: spec.key,
          name: spec.name,
          description: spec.description,
          role: spec.role,
          basis: spec.basis,
          likenessRule: spec.basis === 'REAL_LABELLED' ? defaultLikenessRule('REAL_LABELLED') : (spec.likenessRule ?? defaultLikenessRule(spec.basis)),
          nameLabel: spec.basis === 'REAL_LABELLED',
          genericFigure: spec.genericFigure ?? null,
          styleGuideId: guide.guideId,
          prompt: p.prompt,
          negativePrompt: p.negativePrompt,
          seed,
          baseAssetId: sprite.id,
          baseOriginalAssetId: original.id,
          bbox: json(bbox),
          costUsd: painted.costUsd,
          providerCallId: painted.callId,
        },
      });
      return { item, created: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([sprite, original]);
      return { item: await db.castCharacter.findUniqueOrThrow({ where: { channelId_key: { channelId: this.channelId, key: spec.key } } }), created: false };
    }
  }

  /** A character's pose, painted from its base image only when the library lacks it. */
  async ensurePose(characterId: string, poseKey: string, opts: { description?: string } = {}): Promise<Ensured<CastPose>> {
    const key = PoseKey.parse(poseKey);
    const { db, providers } = this.deps;
    const character = await db.castCharacter.findUnique({ where: { id: characterId }, include: { baseOriginalAsset: true } });
    if (!character || character.channelId !== this.channelId) throw new NotFoundError('Cast character', characterId);
    const existing = await db.castPose.findUnique({ where: { characterId_poseKey: { characterId, poseKey: key } } });
    if (existing) return { item: existing, created: false };
    if (character.status === 'RETIRED') throw new ConflictError(`${character.name} is retired: no new poses`);
    const guide = await this.guide();
    const description = poseDescription(key, opts.description);
    const p = posePrompt(guide.content.visualStyle, character, description);
    const seed = castSeed(this.channelId, 'pose', character.key, key);
    const reference = await providers.storage.get(character.baseOriginalAsset.storageKey);
    const painted = await this.paint(p, seed, CAST_SPRITE_SIZE, [reference], { item: `pose:${character.key}/${key}` });
    const { sprite, original, bbox } = await this.keyed(painted, `pose:${character.key}/${key}`);
    try {
      const item = await db.castPose.create({
        data: {
          characterId,
          poseKey: key,
          description,
          prompt: p.prompt,
          negativePrompt: p.negativePrompt,
          seed,
          spriteAssetId: sprite.id,
          originalAssetId: original.id,
          referenceAssetId: character.baseOriginalAssetId,
          bbox: json(bbox),
          costUsd: painted.costUsd,
          providerCallId: painted.callId,
        },
      });
      return { item, created: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([sprite, original]);
      return { item: await db.castPose.findUniqueOrThrow({ where: { characterId_poseKey: { characterId, poseKey: key } } }), created: false };
    }
  }

  // ── Props and sets ────────────────────────────────────────────────────────

  async ensureProp(input: CastPropSpec): Promise<Ensured<CastProp>> {
    const spec = CastPropSpec.parse(input);
    const { db } = this.deps;
    const where = { channelId_key: { channelId: this.channelId, key: spec.key } };
    const existing = await db.castProp.findUnique({ where });
    if (existing) return { item: existing, created: false };
    const guide = await this.guide();
    const p = propPrompt(guide.content.visualStyle, spec.description);
    const seed = castSeed(this.channelId, 'prop', spec.key);
    const painted = await this.paint(p, seed, CAST_SPRITE_SIZE, [], { item: `prop:${spec.key}` });
    const { sprite, original, bbox } = await this.keyed(painted, `prop:${spec.key}`);
    try {
      const item = await db.castProp.create({
        data: { channelId: this.channelId, key: spec.key, name: spec.name, description: spec.description, styleGuideId: guide.guideId, prompt: p.prompt, negativePrompt: p.negativePrompt, seed, spriteAssetId: sprite.id, originalAssetId: original.id, bbox: json(bbox), costUsd: painted.costUsd, providerCallId: painted.callId },
      });
      return { item, created: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([sprite, original]);
      return { item: await db.castProp.findUniqueOrThrow({ where }), created: false };
    }
  }

  /** A set (background): painted at 1920×1088 with no characters, people or text, cropped to 1920×1080. */
  async ensureSet(input: CastSetSpec): Promise<Ensured<CastSet>> {
    const spec = CastSetSpec.parse(input);
    const { db, providers } = this.deps;
    const where = { channelId_key: { channelId: this.channelId, key: spec.key } };
    const existing = await db.castSet.findUnique({ where });
    if (existing) return { item: existing, created: false };
    const guide = await this.guide();
    const p = setPrompt(guide.content.visualStyle, spec.description);
    const seed = castSeed(this.channelId, 'set', spec.key);
    const painted = await this.paint(p, seed, CAST_SET_PAINT_SIZE, [], { item: `set:${spec.key}` });
    const cropped = await cropToFrame(painted.result.bytes);
    const original = await this.store(painted.result.bytes, painted.result.mimeType, painted.result, { role: 'original', item: `set:${spec.key}`, seed });
    const image = await storeLibraryAsset(db, providers.storage, {
      channelId: this.channelId,
      kind: 'IMAGE',
      bytes: cropped,
      mimeType: 'image/png',
      width: CAST_SET_SIZE.width,
      height: CAST_SET_SIZE.height,
      provider: painted.result.meta.provider,
      isMock: painted.result.meta.mock,
      metadata: { role: 'set', item: `set:${spec.key}`, croppedFrom: original.id },
    });
    await this.linkCall(painted.callId, image.id);
    try {
      const item = await db.castSet.create({
        data: { channelId: this.channelId, key: spec.key, name: spec.name, description: spec.description, styleGuideId: guide.guideId, prompt: p.prompt, negativePrompt: p.negativePrompt, seed, imageAssetId: image.id, originalAssetId: original.id, costUsd: painted.costUsd, providerCallId: painted.callId },
      });
      return { item, created: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([image, original]);
      return { item: await db.castSet.findUniqueOrThrow({ where }), created: false };
    }
  }

  /** A character with its poses, by key. */
  async character(key: string): Promise<(CastCharacter & { poses: CastPose[] }) | null> {
    return this.deps.db.castCharacter.findUnique({ where: { channelId_key: { channelId: this.channelId, key } }, include: { poses: { orderBy: { createdAt: 'asc' } } } });
  }

  // ── Generation ────────────────────────────────────────────────────────────

  private async paint(p: CastPrompt, seed: number, size: { width: number; height: number }, references: ImageReference[], summary: { item: string }): Promise<Painted> {
    const image = this.deps.providers.image;
    let callId: string | null = null;
    const result = await this.call('image', 'image.generate', () => image.generate({ prompt: p.prompt, negativePrompt: p.negativePrompt, width: size.width, height: size.height, seed, ...(references.length ? { referenceImages: references } : {}) }), {
      request: { ...summary, prompt: p.prompt, negativePrompt: p.negativePrompt, width: size.width, height: size.height, seed, model: image.defaults.model, referenceImages: references.length },
      summarize: (r) => ({ width: r.width, height: r.height, seed: r.seed, costUsd: r.costUsd, notes: r.notes }),
      onRecorded: (id) => (callId = id),
    });
    const costUsd = result.costUsd ?? image.estimateCostUsd({ width: size.width, height: size.height }).usd;
    return { result, callId, costUsd };
  }

  private store(bytes: Uint8Array, mimeType: string, r: ImageResult, metadata: Record<string, unknown>): Promise<MediaAsset> {
    return storeLibraryAsset(this.deps.db, this.deps.providers.storage, { channelId: this.channelId, kind: 'IMAGE', bytes, mimeType, width: r.width, height: r.height, provider: r.meta.provider, isMock: r.meta.mock, metadata });
  }

  /** Stores the original and its keyed sprite; the ledger call is linked to the sprite. */
  private async keyed(painted: Painted, item: string): Promise<{ sprite: MediaAsset; original: MediaAsset; bbox: SpriteBox }> {
    const r = painted.result;
    const key = await keyoutWhite(r.bytes);
    const original = await this.store(r.bytes, r.mimeType, r, { role: 'original', item, seed: r.seed });
    const sprite = await storeLibraryAsset(this.deps.db, this.deps.providers.storage, {
      channelId: this.channelId,
      kind: 'IMAGE',
      bytes: key.png,
      mimeType: 'image/png',
      width: key.bbox.width,
      height: key.bbox.height,
      provider: r.meta.provider,
      isMock: r.meta.mock,
      metadata: { role: 'sprite', item, keyedFrom: original.id, bbox: key.bbox },
    });
    await this.linkCall(painted.callId, sprite.id);
    return { sprite, original, bbox: key.bbox };
  }

  private async linkCall(callId: string | null, assetId: string): Promise<void> {
    if (callId) await this.deps.db.providerCall.updateMany({ where: { id: callId, outputAssetId: null }, data: { outputAssetId: assetId } });
  }

  /** Removes assets made for an item someone else saved first (best effort). */
  private async discard(assets: MediaAsset[]): Promise<void> {
    const ids = assets.map((a) => a.id);
    await this.deps.db.providerCall.updateMany({ where: { outputAssetId: { in: ids } }, data: { outputAssetId: null } });
    await this.deps.db.mediaAsset.deleteMany({ where: { id: { in: ids } } });
    for (const a of assets) await this.deps.providers.storage.delete(a.storageKey).catch(() => undefined);
  }
}

/** The painted 1920×1088 set cropped to the 1920×1080 frame (centred: 4 px off the top and bottom). */
export async function cropToFrame(bytes: Uint8Array): Promise<Uint8Array> {
  const meta = await sharp(bytes).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < CAST_SET_SIZE.width || height < CAST_SET_SIZE.height) throw new Error(`A set must be at least ${CAST_SET_SIZE.width}×${CAST_SET_SIZE.height} (got ${width}×${height})`);
  const left = Math.floor((width - CAST_SET_SIZE.width) / 2);
  const top = Math.floor((height - CAST_SET_SIZE.height) / 2);
  return new Uint8Array(await sharp(bytes).extract({ left, top, width: CAST_SET_SIZE.width, height: CAST_SET_SIZE.height }).png().toBuffer());
}

