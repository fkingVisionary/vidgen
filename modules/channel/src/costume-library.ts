import { createHash, randomUUID } from 'node:crypto';
import { COSTUME_KEY, GENERATED_COSTUME_PREFIX, THUMBNAIL_COSTUMES } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { BRAND_REGISTRY, brandRole, channelBrandAssets, type BrandAssetMetadata } from './brand.ts';
import { ChannelConfigError, notFound } from './errors.ts';

/**
 * A channel's costume library (COSTUME-2): the topic costumes its brand registry holds for thumbnails. The hand-made
 * pieces (registered by the seed: THUMB-1's eight, approved by the owner, and COSTUME-2's twelve) and the pieces
 * designed for the channel (every episode's own costume, designed for its theme and setting, checked by code and
 * judged; registered here as "generated, awaiting the owner's approval"; or one the owner kept from the Sample page's
 * Costume preview, approved). On the Brand page the owner approves one or removes it: a removed costume stays
 * registered, marked removed, so it is never drawn again.
 *
 * LEARN-0's hook: every owner decision on a costume goes through decideCostume (one costume) or approveAllCostumes
 * (every one waiting), and a kept preview candidate through registerGeneratedCostume with `decidedBy`; each writes
 * `decidedBy` and `decidedAt` onto the row, next to how the costume was made (its brief, its Judge's scores), so a
 * reader can pair the owner's choices with what was asked and judged. Nothing learns from them yet.
 */

type Db = Database | Tx;

const COSTUME_ROLE = 'costume.';

export interface CostumeEntry {
  /** Its key ("top-hat", "gen-1920s-aviators-leather-helmet"). */
  key: string;
  role: string;
  origin: 'hand-made' | 'generated';
  /** A generated costume's name as asked for; null for a hand-made one (its name is the studio's). */
  name: string | null;
  status: 'approved' | 'awaiting-owner' | 'removed';
  assetId: string;
}

/** The channel's costumes, every one registered (removed ones too, so a removed name is never drawn again), by key. */
export async function costumeLibrary(db: Db, channelId: string): Promise<CostumeEntry[]> {
  const registry = await channelBrandAssets(db, channelId);
  return [...registry.values()]
    .filter((a) => a.role.startsWith(COSTUME_ROLE) && a.mimeType === 'image/svg+xml')
    .map((a) => ({
      key: a.role.slice(COSTUME_ROLE.length),
      role: a.role,
      origin: a.origin,
      name: a.name,
      status: a.removed ? ('removed' as const) : a.awaitingApproval ? ('awaiting-owner' as const) : ('approved' as const),
      assetId: a.assetId,
    }))
    .sort((a, b) => Number(a.origin === 'generated') - Number(b.origin === 'generated') || handOrder(a.key) - handOrder(b.key) || a.key.localeCompare(b.key));
}
const handOrder = (key: string) => {
  const i = (THUMBNAIL_COSTUMES as readonly string[]).indexOf(key);
  return i < 0 ? THUMBNAIL_COSTUMES.length : i;
};

/** A name as words: lower case, no article, no punctuation ("A 1920s aviator's leather helmet" → "1920s aviators leather helmet"). */
export function costumeWords(name: string): string[] {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .filter((w, i) => !(i === 0 && ['a', 'an', 'the'].includes(w)));
}

/**
 * The key a generated costume of this name gets ("gen-" and its first words, at most 44 characters), made unique in
 * the library given (removed ones included) with "-2", "-3", …: every episode's costume is its own.
 */
export function generatedCostumeKey(name: string, library: readonly Pick<CostumeEntry, 'key'>[] = []): string {
  let key = GENERATED_COSTUME_PREFIX.replace(/-$/, '');
  for (const w of costumeWords(name)) {
    if (`${key}-${w}`.length > 44) break;
    key = `${key}-${w}`;
  }
  if (key === GENERATED_COSTUME_PREFIX.replace(/-$/, '')) key = `${key}-costume`;
  const taken = new Set(library.map((e) => e.key));
  if (!taken.has(key)) return key;
  for (let n = 2; ; n++) if (!taken.has(`${key}-${n}`)) return `${key}-${n}`;
}

/**
 * The library's entry a requested costume is: the hand-made one of that key or whose key its words make ("a crown" →
 * crown), or the generated one of that name (its key); null when the library has none.
 */
export function findCostume(library: readonly CostumeEntry[], request: string): CostumeEntry | null {
  const r = request.trim().toLowerCase();
  const exact = library.find((c) => c.key === r);
  if (exact) return exact;
  const slug = costumeWords(request).join('-');
  return library.find((c) => c.key === slug) ?? library.find((c) => c.key === generatedCostumeKey(request)) ?? library.find((c) => c.name !== null && costumeWords(c.name).join('-') === slug) ?? null;
}

/** What a generated costume is registered with: its drawing and how it was made. */
export interface GeneratedCostume {
  key: string;
  name: string;
  svg: string;
  /** What it was asked for (the episode's theme, the words), for the owner. */
  topic: string | null;
  /** The ledger rows of its calls, and what they cost together (US$). */
  providerCallIds: string[];
  costUsd: number | null;
  /** The Judge's last words on it. */
  judgeNotes: string[];
  /** Where it was asked for: an episode cut's package or the Sample page's preview. */
  requestedFor: string;
  mock: boolean;
  /** Which designer made it ('drawn': a vector drawing; 'painted': an image edit of his head) and the Judge's scores. */
  generator?: string;
  scores?: Record<string, number> | null;
  /** The brief it was designed to (the costume, the setting and period, the episode's theme). */
  brief?: Record<string, unknown> | null;
  /** The owner kept it from the Costume preview: registered approved, with who and when (LEARN-0 reads it). */
  keptBy?: string | null;
}

export interface StoredBytes {
  put(key: string, bytes: Uint8Array, opts: { contentType: string; metadata?: Record<string, string> }): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

/**
 * A generated costume registered in the channel's library, awaiting the owner's approval, under the channel's lock: a
 * costume of its key registered meanwhile (another run drew the same) is the one kept, and this one's stored file is
 * removed. Returns the entry the library now has for the key.
 */
export async function registerGeneratedCostume(db: Database, storage: StoredBytes, channelId: string, c: GeneratedCostume): Promise<CostumeEntry> {
  if (!c.key.startsWith(GENERATED_COSTUME_PREFIX) || !COSTUME_KEY.test(c.key)) throw new ChannelConfigError(`"${c.key}" is not a generated costume's key`);
  const bytes = new TextEncoder().encode(c.svg);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const role = brandRole.costume(c.key);
  const channel = await db.channel.findUnique({ where: { id: channelId }, select: { slug: true } });
  if (!channel) throw notFound('Channel', channelId);
  const storageKey = `library/brand/${channel.slug}/generated/${role}.${sha.slice(0, 16)}.svg`;
  await storage.put(storageKey, bytes, { contentType: 'image/svg+xml', metadata: { role, sha256: sha } });
  const made = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const registry = await channelBrandAssets(tx, channelId);
    if (registry.has(role)) return false;
    const holder = await tx.mediaAsset.findUnique({ where: { storageKey }, select: { id: true } });
    if (holder) return false;
    const brandSet = await brandSetOf(tx, channelId, channel.slug);
    const metadata: BrandAssetMetadata & Record<string, unknown> = {
      registry: BRAND_REGISTRY,
      role,
      brandSet,
      version: 1,
      licence: "Designed for the channel by the studio's models (COSTUME-2); the channel's own",
      source: `generated on demand: "${c.name}" (${c.requestedFor})`,
      approval: c.keptBy ? 'approved' : 'awaiting-owner',
      ...(c.keptBy ? { approvedBy: `kept from the Costume preview (${new Date().toISOString().slice(0, 10)})`, decidedBy: c.keptBy, decidedAt: new Date().toISOString() } : {}),
      origin: 'generated',
      name: c.name,
      generator: c.generator ?? 'drawn',
      scores: c.scores ?? null,
      brief: c.brief ?? null,
      viewBox: '0 0 1000 1400',
      topic: c.topic,
      providerCallIds: c.providerCallIds,
      costUsd: c.costUsd,
      judgeNotes: c.judgeNotes,
      generatedAt: new Date().toISOString(),
    };
    await tx.mediaAsset.create({
      data: { id: randomUUID(), channelId, projectId: null, kind: 'VECTOR', storageKey, mimeType: 'image/svg+xml', sizeBytes: BigInt(bytes.byteLength), width: 1000, height: 1400, checksumSha256: sha, provider: 'costume-designer', isMock: c.mock, metadata: metadata as Prisma.InputJsonValue },
    });
    return true;
  });
  if (!made) await storage.delete(storageKey).catch(() => undefined);
  const entry = (await costumeLibrary(db, channelId)).find((e) => e.key === c.key);
  if (!entry) throw new ChannelConfigError(`The costume ${c.key} could not be registered`);
  return entry;
}

async function brandSetOf(tx: Db, channelId: string, fallback: string): Promise<string> {
  const row = await tx.mediaAsset.findFirst({ where: { channelId, projectId: null, metadata: { path: ['registry'], equals: BRAND_REGISTRY } }, orderBy: { createdAt: 'asc' }, select: { metadata: true } });
  const m = (row?.metadata ?? {}) as Record<string, unknown>;
  return typeof m.brandSet === 'string' ? m.brandSet : fallback;
}

/** The owner's choice on the Brand page for a costume: approve it, or remove it (never drawn again). */
export type CostumeDecision = 'approve' | 'remove';

/**
 * The owner approves or removes a costume of the channel's library, under the channel's lock. Approve: a costume
 * awaiting the owner becomes approved ("approved on the Brand page (<date>)"). Remove: any costume not removed yet is
 * marked removed: never drawn again. A removed costume is never approved again, and an approved one is not approved
 * twice (409). Who decided and when are written on the row (LEARN-0's hook).
 */
export async function decideCostume(db: Database, channelId: string, key: string, decision: CostumeDecision, actor: string, now: Date = new Date()): Promise<CostumeEntry> {
  if (!COSTUME_KEY.test(key)) throw notFound('Costume', key);
  const role = brandRole.costume(key);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const file = (await channelBrandAssets(tx, channelId)).get(role);
    if (!file) throw notFound('Costume', key);
    const row = await tx.mediaAsset.findUniqueOrThrow({ where: { id: file.assetId }, select: { metadata: true } });
    const m = decided({ ...((row.metadata ?? {}) as Record<string, unknown>) }, key, decision, actor, now);
    await tx.mediaAsset.update({ where: { id: file.assetId }, data: { metadata: m as Prisma.InputJsonValue } });
  });
  const entry = (await costumeLibrary(db, channelId)).find((e) => e.key === key);
  if (!entry) throw notFound('Costume', key);
  return entry;
}

function decided(m: Record<string, unknown>, key: string, decision: CostumeDecision, actor: string, now: Date): Record<string, unknown> {
  if (m.approval === 'removed') throw new ChannelConfigError(`The costume ${key} was removed: it is never drawn again`);
  if (decision === 'approve') {
    if (m.approval === 'approved') throw new ChannelConfigError(`The costume ${key} is already approved`);
    m.approval = 'approved';
    m.approvedBy = `approved on the Brand page (${now.toISOString().slice(0, 10)})`;
  } else {
    m.approval = 'removed';
    m.removedAt = now.toISOString();
    delete m.approvedBy;
  }
  m.decidedBy = actor;
  m.decidedAt = now.toISOString();
  return m;
}

/** Every costume of the channel's library awaiting the owner approved at once (the Brand page's "Approve all"); the keys approved. */
export async function approveAllCostumes(db: Database, channelId: string, actor: string, now: Date = new Date()): Promise<string[]> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const waiting = (await costumeLibrary(tx, channelId)).filter((e) => e.status === 'awaiting-owner');
    for (const e of waiting) {
      const row = await tx.mediaAsset.findUniqueOrThrow({ where: { id: e.assetId }, select: { metadata: true } });
      await tx.mediaAsset.update({ where: { id: e.assetId }, data: { metadata: decided({ ...((row.metadata ?? {}) as Record<string, unknown>) }, e.key, 'approve', actor, now) as Prisma.InputJsonValue } });
    }
    return waiting.map((e) => e.key);
  });
}

/** How many costumes of the channel's library wait for the owner (the channel page's line and the Needs-you card). */
export async function costumesAwaiting(db: Db, channelId: string): Promise<number> {
  return (await costumeLibrary(db, channelId)).filter((e) => e.status === 'awaiting-owner').length;
}
