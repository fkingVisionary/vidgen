import { createHash } from 'node:crypto';
import { anchorsFor, DEFAULT_RECENT_YEARS, type ChannelStyleAnchors, type ChannelStyleGuideContent, type StoryLookChoice } from '@docengine/core';
import type { Database, MediaAsset, Tx } from '@docengine/database';
import { noSuchObject, sniffImage, type StorageProvider } from '@docengine/providers';
import sharp from 'sharp';
import { storeLibraryAsset } from '../assets.ts';

/**
 * Style anchors (Revision 2, Q1): the approved reference images of a channel
 * (one character anchor, optionally one set anchor). They are library image
 * assets of the channel, named on the guide's visual style; every cast
 * generation passes them as reference images and every vision check sees
 * them.
 */

type Db = Database | Tx;

/** Imports an approved anchor image into the channel's library once (by checksum): the existing asset when it is there. */
export async function importStyleAnchor(db: Db, storage: StorageProvider, channelId: string, bytes: Uint8Array, role: 'character' | 'set'): Promise<MediaAsset> {
  const image = sniffImage(bytes);
  if (!image) throw new Error('A style anchor must be a PNG or JPEG image');
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const existing = await db.mediaAsset.findFirst({ where: { channelId, projectId: null, kind: 'IMAGE', checksumSha256: checksum } });
  if (existing) return existing;
  return storeLibraryAsset(db, storage, { channelId, kind: 'IMAGE', bytes, mimeType: image.mimeType, width: image.width, height: image.height, provider: 'style-anchor', isMock: false, metadata: { role: 'style-anchor', anchor: role } });
}

export interface LoadedAnchor {
  assetId: string;
  bytes: Uint8Array;
}

export interface LoadedAnchors {
  character: LoadedAnchor | null;
  set: LoadedAnchor | null;
  /** Anchors named on the guide that are not there (the generation goes on without them, flagged). */
  problems: string[];
}

/**
 * The anchor files read so far, by the storage they came from (KI-970). A render reads its anchors before anything is
 * painted, where a storage that does not answer stops the attempt. Its cast library asks for the same ones again while
 * it makes the first drawing, where the same failure would be taken for that drawing's: the render would go on without
 * the person or place, and say the drawing service was at fault. A stored picture never changes (another anchor is
 * another file), so each is read once.
 */
const filesRead = new WeakMap<object, Map<string, Uint8Array>>();
/** How many are held: two channels' (one has four at most, its figure and its place and the modern ones). */
const FILES_HELD = 8;

async function anchorBytes(storage: StorageProvider, key: string): Promise<Uint8Array> {
  const files = filesRead.get(storage) ?? new Map<string, Uint8Array>();
  const had = files.get(key);
  if (had) return had;
  const bytes = await storage.get(key);
  if (files.size >= FILES_HELD) files.clear();
  filesRead.set(storage, files.set(key, bytes));
  return bytes;
}

/**
 * The guide's anchors with their bytes. One whose asset or file is not there is left out and reported. Any other
 * failure is thrown (KI-970): for a storage that did not answer for a moment a whole story would be drawn, and paid
 * for, from words only.
 */
export async function loadAnchors(db: Db, storage: StorageProvider, anchors: ChannelStyleAnchors): Promise<LoadedAnchors> {
  const out: LoadedAnchors = { character: null, set: null, problems: [] };
  for (const role of ['character', 'set'] as const) {
    const id = anchors[role];
    if (!id) continue;
    const missing = (why: string) => out.problems.push(`the ${role} style anchor ${id} cannot be read (${why})`);
    const asset = await db.mediaAsset.findUnique({ where: { id }, select: { storageKey: true } });
    if (!asset) {
      missing('no such asset');
      continue;
    }
    try {
      out[role] = { assetId: id, bytes: await anchorBytes(storage, asset.storageKey) };
    } catch (err) {
      if (!noSuchObject(err)) throw err;
      missing((err as Error).message);
    }
  }
  return out;
}

/** Recorded in the saved progress of a render drawn with the modern anchors (MODERN-1). */
export const MODERN_ANCHORS_SUFFIX = 'modern-1';

/**
 * The anchors a story is drawn with under a guide (MODERN-1, SW-043): the modern figure and place for a story whose
 * time and place name a year in the channel's modern band (its era setting's recentYears, else 50), once the channel
 * has them; the channel's anchors otherwise. What the owner chose for the story (NS-2) stands over both.
 */
export function storyAnchors(content: Pick<ChannelStyleGuideContent, 'visualStyle' | 'profile'>, period: string | null | undefined, chosen?: StoryLookChoice | null): { anchors: ChannelStyleAnchors; modern: boolean } {
  return anchorsFor(content.visualStyle, period, content.profile.editorial.commissioning.era?.recentYears ?? DEFAULT_RECENT_YEARS, undefined, chosen);
}

/** The side of a style swatch, px. */
export const STYLE_SWATCH_SIZE = 768;

/**
 * A set anchor as a style swatch: its central square, reduced. A set painted
 * on a channel whose anchors are style only gets this as its reference, not
 * the whole anchor: passed whole, at the shape of the picture being painted,
 * an image model treats the anchor as the picture to rework (every place came
 * out as the anchor's street). A square detail still shows the line, the
 * colouring and the level of detail, and is no longer a layout to keep.
 */
export async function styleSwatch(bytes: Uint8Array): Promise<Uint8Array> {
  const meta = await sharp(bytes).metadata();
  const side = Math.min(meta.width ?? 0, meta.height ?? 0);
  if (!side) return bytes;
  const left = Math.floor(((meta.width ?? side) - side) / 2);
  const top = Math.floor(((meta.height ?? side) - side) / 2);
  return new Uint8Array(await sharp(bytes).extract({ left, top, width: side, height: side }).resize({ width: STYLE_SWATCH_SIZE, height: STYLE_SWATCH_SIZE, fit: 'inside', withoutEnlargement: true }).png().toBuffer());
}

/** The anchor a sprite (character, pose, prop) is drawn and judged against; the one a set is (its own, else the character's). */
export const spriteAnchor = (a: LoadedAnchors) => a.character;
export const setAnchor = (a: LoadedAnchors) => a.set ?? a.character;
