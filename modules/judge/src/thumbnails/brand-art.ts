import { createHash } from 'node:crypto';
import { channelBrandAssets } from '@docengine/channel';
import type { Database } from '@docengine/database';
import type { StorageProvider } from '@docengine/providers';

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/**
 * A vector file of the channel's brand registry, read from storage and checked against its registered checksum, or why
 * it cannot be drawn. A file awaiting the owner's approval is refused unless `awaitingOk` (the thumbnails' costumes,
 * SW-035, which may be drawn while they wait).
 */
export async function readBrandSvg(db: Database, storage: StorageProvider, channelId: string, role: string, what: string, awaitingOk = false): Promise<{ svg: string } | { reason: string }> {
  const file = (await channelBrandAssets(db, channelId)).get(role);
  if (!file) return { reason: `The brand registry has no ${what} (${role})` };
  if (file.awaitingApproval && !awaitingOk) return { reason: `The ${what} awaits the owner's approval` };
  if (file.mimeType !== 'image/svg+xml') return { reason: `The ${what} is not a vector file (${file.mimeType})` };
  try {
    const bytes = await storage.get(file.storageKey);
    if (!file.checksumSha256 || createHash('sha256').update(bytes).digest('hex') !== file.checksumSha256) return { reason: `The ${what}'s stored file does not match its registered checksum, so it is not drawn` };
    return { svg: Buffer.from(bytes).toString('utf8') };
  } catch (err) {
    return { reason: `The ${what} could not be read (${errText(err)})` };
  }
}
