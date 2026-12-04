import type { CastCharacter, Prisma, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { PRESENTER_NEVER_PAINTED } from '../visual-policy.ts';

/**
 * The cast library's imported vector master (Stage 3, SW-006): a channel's
 * presenter is never painted from a prompt; its cast item is imported from
 * the channel's canonical vector master, a VECTOR library asset of the
 * channel registered with the brand set. The item is marked as imported by
 * its base asset: an asset whose registry metadata carries the import marker
 * (`castImport: "vector-master"`), which painting never makes (a painted
 * item's base is the keyed PNG sprite). Its row says so too: the presenter
 * role, no prompt, no seed, no provider call, nothing spent, and the brand
 * set's approval (SW-013) instead of the asset QA.
 *
 * Only such an item counts as the presenter (setChannelProfile's readiness
 * check, KNOWN_ISSUES KI-57); a row painted under the presenter's key before
 * painting it was refused does not, and it keeps the key until it is deleted.
 * The importer never takes the key from a row, whatever its status.
 */

/** The import marker on a vector master asset's metadata (`castImport`). */
export const VECTOR_MASTER_IMPORT = 'vector-master';
/** The role of an imported presenter item. */
export const PRESENTER_CAST_ROLE = 'presenter';
/**
 * What frees a presenter's key held by a painted row: deleting the row (cast items are unique by channel and key, so a
 * retired or rejected row keeps holding it). Its poses are deleted with it. No route deletes a cast item yet.
 */
export const PAINTED_ROW_FREES_KEY = 'Only deleting that row frees the key (its poses are deleted with it; retiring or rejecting it does not, and no route deletes a cast item yet)';

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** A cast row as the check reads it: its base asset's kind, library and metadata. */
export interface CastImportProbe {
  baseAssetId: string;
  baseOriginalAssetId: string;
  baseAsset: { kind: string; channelId: string | null; metadata: unknown };
}

/** The select that gives a CastImportProbe. */
export const CAST_IMPORT_SELECT = { baseAssetId: true, baseOriginalAssetId: true, baseAsset: { select: { kind: true, channelId: true, metadata: true } } } as const;

/** Whether a cast row of the channel is an imported vector master: its base (and original) the channel's own VECTOR asset carrying the import marker. */
export function isImportedVectorMaster(row: CastImportProbe, channelId: string): boolean {
  return row.baseAsset.kind === 'VECTOR' && row.baseAsset.channelId === channelId && row.baseOriginalAssetId === row.baseAssetId && record(row.baseAsset.metadata).castImport === VECTOR_MASTER_IMPORT;
}

/** What importing the presenter needs: who it is, the guide version it is imported under, and its vector master. */
export interface PresenterImport {
  channelId: string;
  /** The guide version the item is recorded against (the channel's newest when imported). */
  styleGuideId: string;
  castKey: string;
  name: string;
  /** How it looks (the profile's presenter look). */
  description: string;
  /** What sets it apart and what it wears (the locked traits). */
  features: string;
  costume: string;
  /** The registered vector master: a VECTOR asset of the channel carrying the import marker. */
  master: { assetId: string; width: number; height: number; source: string };
}

/**
 * The presenter's cast item, imported from its vector master (APPROVED with the brand set): made when the key is free,
 * returned when it is already the imported master, refused when another row holds the key (a painted one is a person's:
 * it is never overwritten or taken here, whatever its status, and only deleting it frees the key).
 */
export async function importPresenterMaster(tx: Tx, a: PresenterImport): Promise<{ item: CastCharacter; created: boolean }> {
  const where = { channelId_key: { channelId: a.channelId, key: a.castKey } };
  const existing = await tx.castCharacter.findUnique({ where, include: { baseAsset: { select: { kind: true, channelId: true, metadata: true } } } });
  if (existing) {
    if (isImportedVectorMaster(existing, a.channelId)) return { item: existing, created: false };
    throw new ConflictError(`The cast key ${a.castKey} is held by a row that was not imported from the vector master (${existing.status}): ${PRESENTER_NEVER_PAINTED}. ${PAINTED_ROW_FREES_KEY}, then import again`);
  }
  const asset = await tx.mediaAsset.findUnique({ where: { id: a.master.assetId }, select: { kind: true, channelId: true, metadata: true } });
  if (!asset || !isImportedVectorMaster({ baseAssetId: a.master.assetId, baseOriginalAssetId: a.master.assetId, baseAsset: asset }, a.channelId)) {
    throw new ConflictError(`Asset ${a.master.assetId} is not a vector master of the channel's library marked for the cast import (${VECTOR_MASTER_IMPORT})`);
  }
  const item = await tx.castCharacter.create({
    data: {
      channelId: a.channelId,
      key: a.castKey,
      name: a.name,
      description: a.description,
      role: PRESENTER_CAST_ROLE,
      basis: 'FICTION',
      likenessRule: "The channel's presenter, drawn only from its canonical vector master: never painted from a prompt, never re-drawn.",
      nameLabel: false,
      genericFigure: null,
      costume: a.costume,
      features: a.features,
      styleGuideId: a.styleGuideId,
      prompt: `Imported from the canonical vector master (${a.master.source}); never painted.`,
      negativePrompt: null,
      seed: 0,
      baseAssetId: a.master.assetId,
      baseOriginalAssetId: a.master.assetId,
      bbox: { x: 0, y: 0, width: a.master.width, height: a.master.height } as Prisma.InputJsonValue,
      costUsd: 0,
      providerCallId: null,
      // No asset QA: the brand set was approved by the owner (SW-013).
      status: 'APPROVED',
    },
  });
  return { item, created: true };
}
