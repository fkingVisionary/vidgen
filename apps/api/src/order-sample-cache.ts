import { createHash } from 'node:crypto';
import type { MediaAsset, Prisma } from '@docengine/database';
import { buildAssetKey, OrderSpendError } from '@docengine/providers';
import type { AppContainer } from './container.ts';

export const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// PostgreSQL jsonb does not preserve insertion order.
export const digest = (v: unknown) => hash(JSON.stringify(v, (_, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value));
export function ensure(value: unknown, message = 'The saved sample no longer matches this order. Review the production before continuing.'): asserts value {
  if (!value) throw new OrderSpendError(message);
}

type Context = Pick<AppContainer, 'db' | 'providers'>;
type Identity = { orderId: string; runId: string; version: number; fingerprint: string };
type Content = { bytes: Uint8Array; mimeType: string; durationMs?: number; extra?: Prisma.InputJsonObject };
type Stage = 'plan' | 'voice' | 'image' | 'scene' | 'qa' | 'master';
export type Checkpoint = { asset: MediaAsset; bytes: Buffer; meta: Record<string, unknown> };
const limits: Record<Stage, number> = {
  plan: 64_000, voice: 2_000_000, image: 16_000_000, scene: 34_000_000, qa: 64_000, master: 100_000_000,
};
const kinds = { plan: 'DOCUMENT', voice: 'NARRATION_AUDIO', image: 'IMAGE', scene: 'VIDEO_CLIP', qa: 'DOCUMENT', master: 'VIDEO_CLIP' } as const;
const provider = (stage: Stage) => stage === 'master' ? 'order-sample' : stage === 'scene' ? 'order-sample-scene' : 'order-sample-source';
const identity = (fingerprint: string, stage: Stage, index: number) => {
  const h = digest([fingerprint, stage, index]);
  return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-');
};

/** A cache hit must belong to the expected order, version, provider, private project and exact input.
 * Re-read the actual bytes on every hit. A corrupted checkpoint must never silently trigger a second purchase. */
export async function loadCheckpoint(c: Context, id: string, orderId: string, stage: Stage, index: number): Promise<Checkpoint | null> {
  const row = await c.db.mediaAsset.findUnique({ where: { id }, include: {
    project: { select: { archivedAt: true, metadata: true } },
  } });
  if (!row) return null;
  ensure(row.project?.archivedAt && row.projectId && row.kind === kinds[stage] && row.provider === provider(stage) && !row.isMock);
  const { proof, ...meta } = row.metadata as Record<string, unknown>;
  const project = row.project.metadata as Record<string, unknown>;
  ensure(project.orderId === orderId && meta.orderId === orderId && meta.runId === project.runId && meta.version === project.version
    && meta.stage === stage && meta.index === index && meta.fingerprint === project.fingerprint && typeof meta.fingerprint === 'string'
    && id === identity(meta.fingerprint, stage, index) && proof === digest([meta, row.mimeType, row.storageKey, row.checksumSha256])
    && row.sizeBytes && row.sizeBytes > 0n && row.sizeBytes <= BigInt(limits[stage]));
  const storage = c.providers.storage;
  ensure((await storage.head(row.storageKey))?.size === Number(row.sizeBytes));
  const bytes = Buffer.from(await storage.get(row.storageKey));
  ensure(bytes.length === Number(row.sizeBytes) && hash(bytes) === row.checksumSha256);
  return { asset: row, bytes, meta };
}

export function sampleCache(c: Context, projectId: string, scope: Identity, signal: AbortSignal) {
  async function read(stage: Stage, index: number) {
    signal.throwIfAborted();
    const result = await loadCheckpoint(c, identity(scope.fingerprint, stage, index), scope.orderId, stage, index);
    if (result) ensure(result.asset.projectId === projectId && result.meta.runId === scope.runId);
    return result;
  }
  async function acquire(stage: Stage, index: number, make: () => Promise<Content>): Promise<Checkpoint> {
    const cached = await read(stage, index);
    if (cached) return cached;
    const { bytes, mimeType, durationMs, extra } = await make();
    ensure(bytes.length > 0 && bytes.length <= limits[stage], 'The sample output exceeded the allowed size.');
    const id = identity(scope.fingerprint, stage, index);
    const checksum = hash(bytes);
    const kind = kinds[stage];
    // Content-addressed objects cannot overwrite different bytes from a concurrent worker.
    const storageKey = buildAssetKey({ projectId, kind, assetId: id + '-' + checksum, ext: mimeType.split('/')[1]! });
    const meta = { ...extra, ...scope, stage, index };
    const metadata = { ...meta, proof: digest([meta, mimeType, storageKey, checksum]) };
    const upload = await c.providers.storage.put(storageKey, bytes, { contentType: mimeType, metadata: { sha256: checksum } });
    ensure(upload.size === bytes.length);
    const asset = await c.db.mediaAsset.upsert({ where: { id }, update: {}, create: {
      id, projectId, kind, provider: provider(stage), mimeType, isMock: false,
      storageKey, metadata, durationMs, sizeBytes: bytes.length, checksumSha256: checksum,
      ...(stage === 'scene' || stage === 'master' ? { width: 1280, height: 720 } : {}),
    } });
    ensure(asset.projectId === projectId && asset.storageKey === storageKey && asset.checksumSha256 === checksum);
    const saved = await read(stage, index);
    ensure(saved && digest(saved.meta) === digest(meta));
    return saved;
  }
  return { read, acquire };
}
