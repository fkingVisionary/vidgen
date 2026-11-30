import { createHash, randomUUID } from 'node:crypto';
import type { AssetKind } from '@docengine/core';
import type { Database, MediaAsset, Prisma, Tx } from '@docengine/database';
import { assertValidKey, type StorageProvider } from '@docengine/providers';

/**
 * Library assets: media assets that belong to no project (project_id null)
 * but to a channel's cast library (channel_id) or to the shared music
 * library (neither). Bytes live in object storage under
 *   library/channels/{channelId}/{kind}/{assetId}.{ext}
 *   library/music/{assetId}.{ext}
 */

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/ogg': 'ogg' };

export function libraryAssetKey(parts: { channelId: string | null; kind: AssetKind; assetId: string; mimeType: string }): string {
  const ext = EXT[parts.mimeType] ?? 'bin';
  const key = parts.channelId ? `library/channels/${parts.channelId}/${parts.kind.toLowerCase()}/${parts.assetId}.${ext}` : `library/${parts.kind.toLowerCase()}/${parts.assetId}.${ext}`;
  assertValidKey(key);
  return key;
}

export interface StoreLibraryAsset {
  channelId: string | null;
  kind: AssetKind;
  bytes: Uint8Array;
  mimeType: string;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  provider?: string | null;
  isMock: boolean;
  metadata?: Record<string, unknown>;
}

/** Puts the bytes in storage, then records the asset row (storage first: a row never names a missing object). */
export async function storeLibraryAsset(db: Database | Tx, storage: StorageProvider, a: StoreLibraryAsset): Promise<MediaAsset> {
  const id = randomUUID();
  const storageKey = libraryAssetKey({ channelId: a.channelId, kind: a.kind, assetId: id, mimeType: a.mimeType });
  await storage.put(storageKey, a.bytes, { contentType: a.mimeType, metadata: { library: a.channelId ?? 'shared' } });
  return db.mediaAsset.create({
    data: {
      id,
      projectId: null,
      channelId: a.channelId,
      kind: a.kind,
      storageKey,
      mimeType: a.mimeType,
      sizeBytes: BigInt(a.bytes.byteLength),
      durationMs: a.durationMs ?? null,
      width: a.width ?? null,
      height: a.height ?? null,
      checksumSha256: createHash('sha256').update(a.bytes).digest('hex'),
      provider: a.provider ?? null,
      isMock: a.isMock,
      metadata: (a.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}
