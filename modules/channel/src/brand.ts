import { PRESENTER_HEAD_EXPRESSIONS, PRESENTER_MOUTH_KEYS, PRESENTER_POSE_FILES, type PresenterHeadExpression, type PresenterMouthKey, type PresenterPoseFile } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { brandRole } from './brand-roles.ts';

export { brandAssetKey, brandRole } from './brand-roles.ts';

/**
 * The brand asset registry (Stage 3): a channel's own files (the mascot's
 * vector set, the logos, the fonts) as library media assets of the channel,
 * each with its provenance in `metadata`: the registry marker, its role, the
 * brand set and version it belongs to, its licence and source, and its
 * approval: the decision that approved it (SW-013 for the set, SW-014 for the
 * talking mouths), or that it awaits the owner's. Nothing in the registry is
 * generated.
 *
 * A role names what a file is, so a reader needs no lookup table of its own:
 * `mascot.master`, `mascot.head.<expression>`, `mascot.pose.<pose>`,
 * `mascot.mouth.<expression>_<state>`, `mascot.view.<view>`, `logo.<name>`,
 * `logo.outlined.<name>` and `font.<family>-<weight>`. The expression, pose and
 * mouth names are the presenter rig's (PRESENTER_HEAD_EXPRESSIONS,
 * PRESENTER_POSE_FILES, PRESENTER_MOUTH_KEYS).
 */

type Db = Database | Tx;

/** The marker every registered brand asset carries in its metadata (`registry`). */
export const BRAND_REGISTRY = 'brand';

/** A registered brand file as a reader needs it. */
export interface RegisteredBrandAsset {
  role: string;
  assetId: string;
  storageKey: string;
  kind: string;
  mimeType: string;
  checksumSha256: string | null;
  /** Its size in bytes, as registered. */
  sizeBytes: number | null;
  /** A vector file's own size (its viewBox), as registered. */
  width: number | null;
  height: number | null;
  /** The file it was registered from, relative to the repository root. */
  source: string | null;
  /** The brand set's version the file belongs to. */
  version: number;
  /** Registered while it awaits the owner's approval: a reader must not use it as approved art. A removed file awaits too. */
  awaitingApproval: boolean;
  /** Removed by the owner (a topic costume, COSTUME-2): never drawn again; kept so its name is never drawn again either. */
  removed: boolean;
  /** Who drew it: the brand set or the studio by hand ('hand-made'), or a model on demand ('generated', COSTUME-2). */
  origin: 'hand-made' | 'generated';
  /** A generated costume's name as the Packager asked for it ("a 1920s aviator's leather helmet"); null otherwise. */
  name: string | null;
}

/** The registry metadata of a brand asset (what the seed writes and the reader reads). */
export interface BrandAssetMetadata {
  registry: typeof BRAND_REGISTRY;
  role: string;
  brandSet: string;
  version: number;
  licence: string;
  /** The licence's own file, for a font (the SIL OFL travels with the font). */
  licenceFile?: { path: string; sha256: string };
  /** The file it was registered from, relative to the repository root. */
  source: string;
  /** 'removed': a topic costume the owner removed on the Brand page (COSTUME-2), never drawn again. */
  approval: 'approved' | 'awaiting-owner' | 'removed';
  /** The decision that approved it and its date (e.g. "SW-014 (2026-12-03)"), for an approved file. */
  approvedBy?: string;
  /** The owner's own words approving it, when the approval was given in words (SW-035's costumes, 2026-12-06). */
  ownerWords?: string;
  /** Who decided it on the Brand page or the Costume preview, and when (ISO): the record LEARN-0 reads (COSTUME-2). */
  decidedBy?: string;
  decidedAt?: string;
  /** When the owner removed it (ISO), for a removed costume. */
  removedAt?: string;
  /** 'generated': drawn by a model on demand and checked by code and the Judge (COSTUME-2); absent: by hand. */
  origin?: 'generated';
  /** A generated costume's name, as asked for. */
  name?: string;
  /** Set on the presenter's vector master: the cast library's presenter item is imported from it (never painted). */
  castImport?: string;
  viewBox?: string;
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * Whether a media asset row is a registered brand file: a library asset of a channel (no project) that carries the
 * registry marker and a role that says something (a blank role names nothing). The media route serves a VECTOR or FONT
 * asset only when this holds, and the brand board lists no other row.
 */
export function isBrandRegistryAsset(row: { channelId: string | null; projectId: string | null; metadata: unknown }): boolean {
  const m = record(row.metadata);
  return row.channelId !== null && row.projectId === null && m.registry === BRAND_REGISTRY && typeof m.role === 'string' && m.role.trim() !== '';
}

/**
 * The channel's registered brand assets by role: for a role registered more than once (a later brand set version), the
 * newest version, then the newest row.
 */
export async function channelBrandAssets(db: Db, channelId: string): Promise<Map<string, RegisteredBrandAsset>> {
  const rows = await db.mediaAsset.findMany({
    where: { channelId, projectId: null, metadata: { path: ['registry'], equals: BRAND_REGISTRY } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, storageKey: true, kind: true, mimeType: true, checksumSha256: true, sizeBytes: true, width: true, height: true, metadata: true },
  });
  const byRole = new Map<string, RegisteredBrandAsset>();
  for (const row of rows) {
    const m = record(row.metadata);
    if (typeof m.role !== 'string') continue;
    const version = typeof m.version === 'number' ? m.version : 1;
    const seen = byRole.get(m.role);
    if (seen && seen.version > version) continue;
    byRole.set(m.role, {
      role: m.role,
      assetId: row.id,
      storageKey: row.storageKey,
      kind: row.kind,
      mimeType: row.mimeType,
      checksumSha256: row.checksumSha256,
      sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
      width: row.width,
      height: row.height,
      source: typeof m.source === 'string' ? m.source : null,
      version,
      awaitingApproval: m.approval === 'awaiting-owner' || m.approval === 'removed',
      removed: m.approval === 'removed',
      origin: m.origin === 'generated' ? 'generated' : 'hand-made',
      name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : null,
    });
  }
  return byRole;
}

/** A registered file as the presenter rig takes it: the asset, where it is stored, and whether it still awaits the owner's approval. */
export interface BrandFileRef {
  assetId: string;
  storageKey: string;
  /**
   * Registered before the owner approved it: a render must not use such a file as approved art. None is today (the
   * talking mouths were approved with SW-014); the flag is there for the next file registered ahead of its approval.
   */
  awaitingApproval: boolean;
}

/** The presenter's vector set (PresenterMascotFiles' shape) from the registry. */
export interface PresenterMascotAssets {
  master: BrandFileRef;
  heads: Record<PresenterHeadExpression, BrandFileRef>;
  poses: Record<PresenterPoseFile, BrandFileRef>;
  mouths: Record<PresenterMouthKey, BrandFileRef>;
}

/** Thrown when a channel's registry lacks files of the presenter's vector set (named by role). */
export class BrandRegistryError extends Error {
  constructor(readonly missing: readonly string[]) {
    super(`The brand registry lacks ${missing.length} file(s) of the presenter's vector set: ${missing.join(', ')}`);
    this.name = 'BrandRegistryError';
  }
}

/** The presenter's master, heads, poses and mouths from a channel's registry, every one by its role; a missing one is a BrandRegistryError naming each. */
export function presenterMascotAssets(registry: ReadonlyMap<string, RegisteredBrandAsset>): PresenterMascotAssets {
  const missing: string[] = [];
  const ref = (role: string): BrandFileRef => {
    const a = registry.get(role);
    if (!a) {
      missing.push(role);
      return { assetId: '', storageKey: '', awaitingApproval: false };
    }
    return { assetId: a.assetId, storageKey: a.storageKey, awaitingApproval: a.awaitingApproval };
  };
  const each = <K extends string>(keys: readonly K[], role: (k: K) => string) => Object.fromEntries(keys.map((k) => [k, ref(role(k))])) as Record<K, BrandFileRef>;
  const files: PresenterMascotAssets = {
    master: ref(brandRole.mascotMaster),
    heads: each(PRESENTER_HEAD_EXPRESSIONS, brandRole.mascotHead),
    poses: each(PRESENTER_POSE_FILES, brandRole.mascotPose),
    mouths: each(PRESENTER_MOUTH_KEYS, brandRole.mascotMouth),
  };
  if (missing.length) throw new BrandRegistryError(missing);
  return files;
}
