import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BRAND_REGISTRY,
  SAY_WHAT_BRAND_FILES,
  SAY_WHAT_BRAND_SET,
  SAY_WHAT_CHANNEL,
  SAY_WHAT_PRESENTER,
  SAY_WHAT_PRESENTER_LOOK,
  SAY_WHAT_VOICE,
  brandRole,
  channelBrandAssets,
  sayWhatGuide,
  sayWhatProfile,
  type BrandAssetMetadata,
  type BrandFile,
} from '@docengine/channel';
import { DEFAULT_VOICE_PROFILE_CONFIG, type EffectiveVoiceConfig } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { ELEVENLABS_SETTINGS, normalizeVoiceSettings, type ProviderInfo, type StorageProvider } from '@docengine/providers';
import { ensureVisualPreset } from '@docengine/storyboard';
import { createProfileFamilyIn } from '@docengine/voice';
import { VECTOR_MASTER_IMPORT, importPresenterMaster, isImportedVectorMaster } from '../cast/import.ts';
import { checkProfileReferences, createChannel, getEffectiveGuide } from './service.ts';

/**
 * The Say What? seed (Stage 3; every deploy runs it, after History &
 * Economics'): the channel's real configuration from its canonical profile
 * (@docengine/channel, from docs/channels/SAY_WHAT.md), its brand asset
 * registry, its own voice and its presenter.
 *
 * Channel absent: it is created with guide version 1 (the canonical guide and
 * profile, naming its stored brand assets and the illustrated look's visual
 * profile family) and autonomy L0; every approved brand file is registered as
 * a library asset of the channel (VECTOR or FONT, with its provenance), the
 * channel's own voice profile family (v1) is made and bound (SW-011), and the
 * presenter's cast item is imported from the vector master (SW-006). The
 * profile's references are checked as setChannelProfile checks them, with
 * nothing pending, before anything is committed.
 *
 * Channel present: no new guide version, no profile change, the autonomy
 * level and the voice binding left as a person set them. Only what is missing
 * is filled in: a brand file not registered yet (by role), the stored copy of
 * a registered file that storage no longer has (the same file under the same
 * key; the row is left as it is), the voice family and its binding when the
 * channel has no voice and the seed never made its family (a family it made
 * that is no longer bound was unbound by a person), the presenter's imported
 * item when its key is free.
 *
 * It refuses loudly (throws) when it cannot finish, and leaves nothing
 * half-written: every row is written in one transaction. The brand files are
 * uploaded before it, under deterministic keys (their role and checksum), so
 * a retry finds them stored and reuses them.
 */

export const SAY_WHAT_SEED_ACTOR = 'seed';
/** The storyboard library's preset the channel's look resolves to (KI-54). */
export const SAY_WHAT_VISUAL_PRESET = 'illustrated-documentary';
/** The registry's storage folder for the brand set's files. */
const STORAGE_PREFIX = `library/brand/${SAY_WHAT_BRAND_SET.name}/v${SAY_WHAT_BRAND_SET.version}`;

export interface SeedSayWhatOptions {
  /** The deployment's voice model and output format (its configured defaults): the voice family's version 1 is made with them. */
  voice: { model: string; outputFormat: string };
  /** The repository root the brand files are read from (default: found beside this source file or the working directory). */
  root?: string;
}

export interface SayWhatSeedResult {
  channelId: string;
  created: boolean;
  /** Brand files written to storage by this run (the others were found stored, or registered already). */
  uploaded: number;
  /** Brand files registered by this run. */
  registered: number;
  voiceFamilyId: string | null;
  voiceFamilyCreated: boolean;
  presenterImported: boolean;
  visualProfileFamilyId: string;
  /** What was found and left as it is (a person's change, a file that differs from its registered asset). */
  notes: string[];
}

/** A brand file read from disk, ready to store and register. */
interface ReadFile {
  file: BrandFile;
  bytes: Uint8Array;
  sha256: string;
  storageKey: string;
  width: number | null;
  height: number | null;
  viewBox: string | null;
  licenceFile: { path: string; sha256: string } | null;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (v: unknown) => v as Prisma.InputJsonValue;

/**
 * The repository root that holds the brand files: the one this source file is in (development, tests), else the
 * working directory or two above it (the bundled API runs from /app in the image, which copies the brand set).
 */
export function brandRoot(): string {
  const probe = SAY_WHAT_BRAND_FILES[0]!.path;
  const candidates = [fileURLToPath(new URL('../../../../', import.meta.url)), process.cwd(), join(process.cwd(), '../..')].map((c) => resolve(c));
  const found = candidates.find((c) => existsSync(join(c, probe)));
  if (!found) throw new Error(`The Say What? brand files are not here (looked for ${probe} under ${candidates.join(', ')})`);
  return found;
}

/** The SVG's own size: its root's viewBox ("min-x min-y width height"). */
function viewBoxOf(svg: string): { viewBox: string; width: number; height: number } | null {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0];
  const m = root ? /\bviewBox="\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(root) : null;
  if (!m) return null;
  return { viewBox: `${m[1]} ${m[2]} ${m[3]} ${m[4]}`, width: Math.round(Number(m[3])), height: Math.round(Number(m[4])) };
}

/** Every brand file of the set, read and checked (a missing or unreadable file refuses the seed before anything is written). */
async function readBrandFiles(root: string): Promise<ReadFile[]> {
  const out: ReadFile[] = [];
  for (const file of SAY_WHAT_BRAND_FILES) {
    const bytes = new Uint8Array(await readFile(join(root, file.path)));
    const sum = sha256(bytes);
    let box: ReturnType<typeof viewBoxOf> = null;
    if (file.kind === 'VECTOR') {
      box = viewBoxOf(new TextDecoder().decode(bytes));
      if (!box) throw new Error(`${file.path} has no viewBox on its root <svg>: it is not a brand vector file`);
    }
    const licenceFile = file.licenceFile ? { path: file.licenceFile, sha256: sha256(new Uint8Array(await readFile(join(root, file.licenceFile)))) } : null;
    const ext = file.kind === 'VECTOR' ? 'svg' : 'ttf';
    out.push({ file, bytes, sha256: sum, storageKey: `${STORAGE_PREFIX}/${file.role}.${sum.slice(0, 16)}.${ext}`, width: box?.width ?? null, height: box?.height ?? null, viewBox: box?.viewBox ?? null, licenceFile });
  }
  return out;
}

/** Stores each file that is not stored yet under its key (a retry finds the earlier run's uploads); how many it wrote. */
async function upload(storage: StorageProvider, files: readonly ReadFile[]): Promise<number> {
  let written = 0;
  for (const f of files) {
    const stored = await storage.head(f.storageKey);
    if (stored && stored.size === f.bytes.byteLength) continue;
    await storage.put(f.storageKey, f.bytes, { contentType: f.file.mimeType, metadata: { role: f.file.role, sha256: f.sha256 } });
    written++;
  }
  return written;
}

/** The registry's provenance of a file. */
function metadataOf(f: ReadFile): BrandAssetMetadata {
  return {
    registry: BRAND_REGISTRY,
    role: f.file.role,
    brandSet: SAY_WHAT_BRAND_SET.name,
    version: SAY_WHAT_BRAND_SET.version,
    licence: f.file.licence,
    ...(f.licenceFile ? { licenceFile: f.licenceFile } : {}),
    source: f.file.path,
    approval: f.file.approval,
    ...(f.file.approval === 'approved' ? { approvedBy: `${SAY_WHAT_BRAND_SET.decision} (${SAY_WHAT_BRAND_SET.approved})` } : {}),
    ...(f.file.role === brandRole.mascotMaster ? { castImport: VECTOR_MASTER_IMPORT } : {}),
    ...(f.viewBox ? { viewBox: f.viewBox } : {}),
  };
}

async function register(tx: Tx, channelId: string, f: ReadFile, id: string, mock: boolean): Promise<void> {
  await tx.mediaAsset.create({
    data: {
      id,
      channelId,
      projectId: null,
      kind: f.file.kind,
      storageKey: f.storageKey,
      mimeType: f.file.mimeType,
      sizeBytes: BigInt(f.bytes.byteLength),
      width: f.width,
      height: f.height,
      checksumSha256: f.sha256,
      provider: 'brand',
      isMock: mock,
      metadata: json(metadataOf(f)),
    },
  });
}

/** The voice provider's name and how its settings are normalised (from its descriptors: no provider is configured or called). */
const VOICE_SETTINGS = { info: { kind: 'VOICE', name: SAY_WHAT_VOICE.provider, mock: false, rates: [] } satisfies ProviderInfo, normalizeSettings: (input: Readonly<Record<string, unknown>>) => normalizeVoiceSettings(ELEVENLABS_SETTINGS, input) };

/** The channel's own voice family with its version 1 (SW-011), in the seed's transaction. */
async function makeVoiceFamily(tx: Tx, voice: SeedSayWhatOptions['voice']): Promise<string> {
  const config: EffectiveVoiceConfig = {
    ...structuredClone(DEFAULT_VOICE_PROFILE_CONFIG),
    strategy: SAY_WHAT_VOICE.strategy,
    providerSettings: VOICE_SETTINGS.normalizeSettings({}).settings,
    provider: SAY_WHAT_VOICE.provider,
    voiceId: SAY_WHAT_VOICE.voiceId,
    model: voice.model,
    language: SAY_WHAT_VOICE.language,
    outputFormat: voice.outputFormat,
  };
  const row = await createProfileFamilyIn(tx, VOICE_SETTINGS, { name: SAY_WHAT_VOICE.familyName, description: SAY_WHAT_VOICE.description, notes: SAY_WHAT_VOICE.notes, config }, SAY_WHAT_SEED_ACTOR);
  return row.familyId!;
}

/** The family this seed made for the channel (by who made it and its first version's voice), even renamed. */
const seededFamily = (tx: Tx) =>
  tx.voiceProfileFamily.findFirst({ where: { createdBy: SAY_WHAT_SEED_ACTOR, versions: { some: { version: 1, provider: SAY_WHAT_VOICE.provider, voiceId: SAY_WHAT_VOICE.voiceId } } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } });

const presenterImport = (channelId: string, styleGuideId: string, master: ReadFile, assetId: string, presenter: { castKey: string; name: string; look: string | null }) => ({
  channelId,
  styleGuideId,
  castKey: presenter.castKey,
  name: presenter.name,
  description: presenter.look ?? SAY_WHAT_PRESENTER.look,
  features: SAY_WHAT_PRESENTER_LOOK.features,
  costume: SAY_WHAT_PRESENTER_LOOK.costume,
  master: { assetId, width: master.width!, height: master.height!, source: master.file.path },
});

const TX = { timeout: 60_000, maxWait: 15_000 };

/** Seeds Say What? (idempotent; see the module's comment). */
export async function seedSayWhat(db: Database, storage: StorageProvider, opts: SeedSayWhatOptions): Promise<SayWhatSeedResult> {
  const files = await readBrandFiles(opts.root ?? brandRoot());
  const master = files.find((f) => f.file.role === brandRole.mascotMaster)!;
  for (let attempt = 0; ; attempt++) {
    const existing = await db.channel.findUnique({ where: { slug: SAY_WHAT_CHANNEL.slug }, select: { id: true } });
    try {
      return existing ? await complete(db, storage, opts, files, master, existing.id) : await create(db, storage, opts, files, master);
    } catch (err) {
      // Created at the same time by another process (the slug is taken now): complete theirs instead.
      if (!existing && attempt === 0 && err instanceof ConflictError && (await db.channel.findUnique({ where: { slug: SAY_WHAT_CHANNEL.slug }, select: { id: true } }))) continue;
      throw err;
    }
  }
}

/** The channel absent: everything, in one transaction, after the uploads. */
async function create(db: Database, storage: StorageProvider, opts: SeedSayWhatOptions, files: readonly ReadFile[], master: ReadFile): Promise<SayWhatSeedResult> {
  const uploaded = await upload(storage, files);
  const ids = new Map(files.map((f) => [f.file.role, randomUUID()]));
  return db.$transaction(async (tx) => {
    const visual = await ensureVisualPreset(tx, SAY_WHAT_VISUAL_PRESET, SAY_WHAT_SEED_ACTOR);
    const profile = sayWhatProfile({ assets: ids, visualProfileFamilyId: visual.id });
    const guide = await createChannel(tx, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide(profile) }, SAY_WHAT_SEED_ACTOR);
    const channel = { id: guide.channelId, slug: guide.channelSlug };
    for (const f of files) await register(tx, channel.id, f, ids.get(f.file.role)!, storage.info.mock);
    const voiceFamilyId = await makeVoiceFamily(tx, opts.voice);
    await tx.channel.update({ where: { id: channel.id }, data: { voiceProfileFamilyId: voiceFamilyId } });
    await importPresenterMaster(tx, presenterImport(channel.id, guide.guideId, master, ids.get(master.file.role)!, SAY_WHAT_PRESENTER));
    // What setChannelProfile would check, with nothing left pending: the brand assets, the look, the presenter.
    const pending = await checkProfileReferences(tx, channel, guide.content.profile);
    if (pending.length) throw new ConflictError(`The Say What? seed would leave the profile incomplete: ${pending.join('; ')}`);
    return { channelId: channel.id, created: true, uploaded, registered: files.length, voiceFamilyId, voiceFamilyCreated: true, presenterImported: true, visualProfileFamilyId: visual.id, notes: [] };
  }, TX);
}

/** The channel present: only what is missing, never a new guide version, the profile, the autonomy level or a person's voice choice. */
async function complete(db: Database, storage: StorageProvider, opts: SeedSayWhatOptions, files: readonly ReadFile[], master: ReadFile, channelId: string): Promise<SayWhatSeedResult> {
  const notes: string[] = [];
  const before = await channelBrandAssets(db, channelId);
  const unregistered = files.filter((f) => !before.has(f.file.role));
  // A registered file whose row names this very file (its key is the file's checksum) but whose stored copy is gone.
  const restored = await upload(storage, files.filter((f) => before.get(f.file.role)?.storageKey === f.storageKey));
  if (restored) notes.push(`${restored} registered brand file(s) were missing from storage and were stored again under their keys`);
  const uploaded = restored + (await upload(storage, unregistered));
  return db.$transaction(async (tx) => {
    // The channel's lock first (as every guide write takes it): a seed run at the same time waits, then finds this one's
    // rows, so nothing is registered, made or imported twice.
    await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const registered = await channelBrandAssets(tx, channelId);
    for (const f of files) {
      const have = registered.get(f.file.role);
      if (have && have.checksumSha256 !== f.sha256) notes.push(`${f.file.path} differs from its registered asset ${have.assetId} (${f.file.role}): left as registered`);
    }
    // Only what was missing before the uploads and still is (a file registered meanwhile is left to its row).
    const missing = unregistered.filter((f) => !registered.has(f.file.role));
    const visual = await ensureVisualPreset(tx, SAY_WHAT_VISUAL_PRESET, SAY_WHAT_SEED_ACTOR);
    const channel = await tx.channel.findUniqueOrThrow({ where: { id: channelId }, select: { id: true, slug: true, voiceProfileFamilyId: true } });
    const guide = await getEffectiveGuide(tx, channelId);
    const profile = guide.content.profile;
    const ids = new Map<string, string>();
    for (const f of missing) {
      const id = randomUUID();
      await register(tx, channelId, f, id, storage.info.mock);
      ids.set(f.file.role, id);
    }
    if (missing.length) notes.push(`${missing.length} brand file(s) registered (${missing.map((f) => f.file.role).join(', ')}); the channel's profile is a person's, so it names them only once they set it`);

    let voiceFamilyId = channel.voiceProfileFamilyId;
    let voiceFamilyCreated = false;
    if (!voiceFamilyId) {
      const made = await seededFamily(tx);
      if (made) notes.push(`The channel has no voice bound; its family "${made.name}" exists, so a person unbound it: left as it is`);
      else {
        voiceFamilyId = await makeVoiceFamily(tx, opts.voice);
        voiceFamilyCreated = true;
        await tx.channel.update({ where: { id: channelId }, data: { voiceProfileFamilyId: voiceFamilyId } });
      }
    }

    let presenterImported = false;
    const presenter = profile.identity.presenter;
    if (!presenter) notes.push('The profile names no presenter: no cast item imported');
    else {
      const row = await tx.castCharacter.findUnique({ where: { channelId_key: { channelId, key: presenter.castKey } }, include: { baseAsset: { select: { kind: true, channelId: true, metadata: true } } } });
      if (row && !isImportedVectorMaster(row, channelId)) notes.push(`The presenter's key ${presenter.castKey} is held by a painted row (${row.status}): it does not count as the presenter (KI-57), and it is a person's to retire`);
      else if (!row) {
        const assetId = ids.get(master.file.role) ?? registered.get(master.file.role)?.assetId;
        await importPresenterMaster(tx, presenterImport(channelId, guide.guideId, master, assetId!, presenter));
        presenterImported = true;
      }
    }
    // The profile is a person's: what it names that does not hold is reported, never fixed here.
    try {
      notes.push(...(await checkProfileReferences(tx, channel, profile)).map((p) => `Pending: ${p}`));
    } catch (err) {
      notes.push(`The profile's references do not hold: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { channelId, created: false, uploaded, registered: missing.length, voiceFamilyId, voiceFamilyCreated, presenterImported, visualProfileFamilyId: visual.id, notes };
  }, TX);
}
