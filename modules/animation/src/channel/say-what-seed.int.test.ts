import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  BRAND_REGISTRY,
  SAY_WHAT_BRAND_FILES,
  SAY_WHAT_CHANNEL,
  SAY_WHAT_COSTUME_FILES,
  SAY_WHAT_FIRST_LOOK,
  SAY_WHAT_NARRATOR,
  SAY_WHAT_NARRATOR_LIVING,
  SAY_WHAT_NARRATOR_MODES,
  SAY_WHAT_OPENING,
  SAY_WHAT_PRESENTER,
  SAY_WHAT_PROFILE,
  SAY_WHAT_STAGING,
  SAY_WHAT_STYLE_PACK,
  SAY_WHAT_VOICE,
  brandAssetKey,
  brandRole,
  channelBrandAssets,
  channelConfigById,
  presenterMascotAssets,
  resolveChannelConfig,
  sayWhatBrandFile,
  sayWhatGuide,
  sayWhatProfile,
} from '@docengine/channel';
import {
  CARTOON_STYLE_PACK,
  DEFAULT_PACING_RULES,
  HISTORY_ECONOMICS_CHANNEL,
  HISTORY_ECONOMICS_PROFILE,
  NewChannelProfile,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_POSE_FILES,
  PresenterMascotFiles,
  VoiceProfileOrigin,
  presenterMascotFilesIn,
  formatOf,
  openingStyleOf,
  readProfileConfig,
  type ChannelProfileInput,
} from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, MockStorageProvider, createProviders, type PutOptions, type StorageProvider } from '@docengine/providers';
import { ensureVisualPreset } from '@docengine/storyboard';
import { libraryDefault } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { PAINTED_ROW_FREES_KEY, importPresenterMaster, isImportedVectorMaster } from '../cast/import.ts';
import { NARRATOR_DIR, mascotDownloads } from '../stage/job.ts';
import { CARTOON_ANCHOR_FILES } from './anchor-files.ts';
import { SAY_WHAT_LOOK_NOTE, SAY_WHAT_NARRATOR_NOTE, SAY_WHAT_OPENING_NOTE, SAY_WHAT_SCENES_NOTE, SAY_WHAT_SFX_FLAIR, SAY_WHAT_SFX_FLAIR_NOTE, SAY_WHAT_SFX_NOTE, SAY_WHAT_SFX_V1, SAY_WHAT_TEASER_OPENING, brandRoot, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { seedAnimationLibrary } from './seed.ts';
import { createChannel, getEffectiveGuide, setChannelProfile, setProjectChannel } from './service.ts';

/**
 * The Say What? seed against a real database with MOCK storage (in memory, or
 * failing as a bucket can): what a fresh deploy makes, what a second deploy
 * leaves alone, what it fills in, what it notes and goes on from (storage
 * that fails, a person's later edits, a file missing from the image), what it
 * refuses (a defect only), and that History & Economics is untouched. The
 * voice family is made from the provider's settings descriptors; no provider
 * is called.
 */

const db = useTestDatabase();
/** The deployment's voice defaults (a placeholder model: nothing is called). */
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };
const ROOT = brandRoot();
const FILES = SAY_WHAT_BRAND_FILES.length;
/** The thumbnails' costumes (SW-035): registered beside the brand set by their own step (say-what-seed-thumbnails.int.test.ts). */
const COSTUMES = SAY_WHAT_COSTUME_FILES.length;
const fileSha = (path: string) => createHash('sha256').update(readFileSync(`${ROOT}/${path}`)).digest('hex');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const meta = (row: { metadata: unknown }) => row.metadata as Record<string, Prisma.InputJsonValue>;

/** A deploy's Say What? seed that ran (a test that expects it not to be skipped). */
async function seed(storage: StorageProvider = new MockStorageProvider(), root?: string): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE, ...(root ? { root } : {}) });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

const counts = async () => ({
  channels: await db.channel.count(),
  guides: await db.channelStyleGuide.count(),
  assets: await db.mediaAsset.count(),
  voiceFamilies: await db.voiceProfileFamily.count(),
  voiceVersions: await db.voiceProfile.count(),
  visualFamilies: await db.visualProfileFamily.count(),
  visualVersions: await db.visualProfile.count(),
  cast: await db.castCharacter.count(),
});
const EMPTY = { channels: 0, guides: 0, assets: 0, voiceFamilies: 0, voiceVersions: 0, visualFamilies: 0, visualVersions: 0, cast: 0 };

/** Storage that fails every write after `ok` of them (a deploy that loses its storage half way); `ok` raised, it works again. */
class FailingStorage extends MockStorageProvider {
  writes = 0;
  constructor(public ok: number) {
    super();
  }
  override async put(key: string, body: Uint8Array | string, opts: PutOptions) {
    if (++this.writes > this.ok) throw new Error('storage is unreachable');
    return super.put(key, body, opts);
  }
}

/** Storage briefly unavailable while `down`: every check and every write fails, as a bucket answering 503 does. */
class BlipStorage extends MockStorageProvider {
  down = false;
  private blip(op: string): void {
    if (this.down) throw new Error(`${op}: HTTP 503 Service Unavailable (the bucket is briefly down)`);
  }
  override async head(key: string) {
    this.blip('HEAD');
    return super.head(key);
  }
  override async put(key: string, body: Uint8Array | string, opts: PutOptions) {
    this.blip('PUT');
    return super.put(key, body, opts);
  }
}

/** A copy of the image's brand files (and the fonts' licences) under a root of its own, to take files away from. */
function brandTree(): string {
  const tree = mkdtempSync(join(tmpdir(), 'say-what-brand-'));
  for (const p of new Set([...SAY_WHAT_BRAND_FILES, ...SAY_WHAT_COSTUME_FILES].flatMap((f) => [f.path, ...(f.licenceFile ? [f.licenceFile] : [])]))) {
    mkdirSync(join(tree, dirname(p)), { recursive: true });
    cpSync(join(ROOT, p), join(tree, p));
  }
  return tree;
}

/** The fill-in's note when storage fails it (the key it failed on, and why). */
const STORAGE_FAILED = /^Storage could not be checked or written \(library\/brand\/say-what\/v1\/\S+: .+\): left for the next deploy$/;
/** The thumbnails' step's note when storage fails it (SW-035). */
const COSTUMES_STORAGE_FAILED = /^Storage could not take the thumbnails' costumes \(library\/brand\/say-what\/v1\/costume\.\S+: .+\): left for the next deploy$/;
const registeredNote = (roles: readonly string[]) => `${roles.length} brand file(s) registered (${roles.join(', ')}); the channel's profile is a person's, so it names them only once they set it`;
const presenterWhere = (channelId: string) => ({ channelId_key: { channelId, key: SAY_WHAT_PRESENTER.castKey } });
const personMade = () => createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide() }, 'editor');
/** The look's two approved anchor drawings, imported into the channel's library beside the brand files. */
const ANCHORS = 2;
const anchorSha = (role: 'character' | 'set') => createHash('sha256').update(readFileSync(CARTOON_ANCHOR_FILES[role])).digest('hex');

/** The narrator's mascot folder: every file a story render with him fetches (master, heads, poses, talking mouths). */
const NARRATOR_FILES = 1 + PRESENTER_HEAD_EXPRESSIONS.length + PRESENTER_POSE_FILES.length + PRESENTER_MOUTH_KEYS.length;

/**
 * Every file the narrator's render asks for (the animation job's mascotDownloads over presenterMascotAssets, the way
 * its mascot step reads the channel's registry before it stages anything) resolves: registered by its role, approved
 * (none awaiting the owner, which would stop every story render: KI-249), stored under its key with the registered
 * checksum, and the brand folder's file of the same name under brand/say-what/.
 */
async function expectNarratorFilesResolve(channelId: string, storage: StorageProvider): Promise<void> {
  const registry = await channelBrandAssets(db, channelId);
  const downloads = mascotDownloads(presenterMascotAssets(registry));
  const want = presenterMascotFilesIn(NARRATOR_DIR);
  expect(downloads.map((d) => d.path).sort()).toEqual([want.master, ...Object.values(want.heads), ...Object.values(want.poses), ...Object.values(want.mouths)].sort());
  expect(downloads).toHaveLength(NARRATOR_FILES);
  const byAsset = new Map([...registry.values()].map((a) => [a.assetId, a]));
  for (const { path, ref } of downloads) {
    expect(ref.awaitingApproval, path).toBe(false);
    const registered = byAsset.get(ref.assetId)!;
    expect(registered.storageKey, path).toBe(ref.storageKey);
    const file = sayWhatBrandFile(registered.role);
    expect(file.path, registered.role).toBe(`brand/say-what/${path}`);
    expect(file).toMatchObject({ kind: 'VECTOR', approval: 'approved' });
    const row = await db.mediaAsset.findUniqueOrThrow({ where: { id: ref.assetId } });
    expect(row.metadata, registered.role).toMatchObject({ approval: 'approved', approvedBy: `${file.approvedBy!.decision} (${file.approvedBy!.date})`, source: file.path });
    expect(row.checksumSha256, registered.role).toBe(fileSha(file.path));
    expect(createHash('sha256').update(await storage.get(ref.storageKey)).digest('hex'), registered.role).toBe(fileSha(file.path));
  }
}

describe('seedSayWhat on an empty database', () => {
  it('creates the channel at L0 with its voice bound, its look and the look\'s anchors, its brand files registered and its presenter imported', async () => {
    const storage = new MockStorageProvider();
    const r = await seed(storage);
    // Made with the narrator on screen (SW-024), the sound effects (SW-030) and the scenes (SW-031) in its version 1: no version of their own.
    expect(r).toMatchObject({ skipped: false, slug: 'say-what', created: true, uploaded: FILES, registered: FILES, voiceFamilyCreated: true, presenterImported: true, look: { version: 2, lookChanged: false }, narrator: null, sfx: null, scenes: null, notes: [] });

    // The channel: guide version 1, autonomy L0, its own voice bound.
    const channel = await db.channel.findUniqueOrThrow({ where: { slug: 'say-what' } });
    expect(channel).toMatchObject({ id: r.channelId, name: 'Say What?', niche: SAY_WHAT_CHANNEL.niche, autonomyLevel: 'L0', voiceProfileFamilyId: r.voiceFamilyId });
    // Guide version 1 is the canonical guide with the cartoon look; version 2 only adds the look's approved anchors
    // (they are library assets of the channel, so the channel is made first).
    const guides = await db.channelStyleGuide.findMany({ where: { channelId: channel.id }, orderBy: { version: 'asc' } });
    expect(guides).toHaveLength(2);
    expect(guides[0]).toMatchObject({ version: 1, note: 'first version', createdBy: 'seed', scriptStyle: 'CURIOSITY_DOCUMENTARY', visualStyle: SAY_WHAT_STYLE_PACK });
    expect(guides[1]).toMatchObject({ version: 2, createdBy: 'seed', basedOnId: guides[0]!.id, note: expect.stringMatching(/^look SW-021: the cartoon look's approved style anchors set/) });
    const guide = await getEffectiveGuide(db, 'say-what');
    expect(guide.version).toBe(2);
    expect(guide.content.visualStyle).toEqual({ ...SAY_WHAT_STYLE_PACK, anchors: r.look!.anchors });
    expect(guide.content.visualStyle.promptFragment).toBe(CARTOON_STYLE_PACK.promptFragment);
    expect(guide.content.pacing.onScreenText).toBe('none');
    expect(guide.content.profile.visual).toMatchObject({ medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none', presence: 'presenter-only', narrator: SAY_WHAT_NARRATOR, staging: SAY_WHAT_STAGING });
    expect((guides[0]!.profile as { visual: { narrator?: unknown } }).visual.narrator).toEqual({ ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: SAY_WHAT_NARRATOR_MODES });
    expect(sfxOf(guides[0]!)).toEqual(SAY_WHAT_SFX_FLAIR);
    expect(guide.content.profile.sfx).toEqual(SAY_WHAT_SFX_FLAIR);
    // The anchors: the cartoon look's approved drawings (the files History & Economics was seeded with), in this channel's library.
    for (const role of ['character', 'set'] as const) {
      const anchor = await db.mediaAsset.findUniqueOrThrow({ where: { id: r.look!.anchors[role] } });
      expect(anchor).toMatchObject({ channelId: channel.id, projectId: null, kind: 'IMAGE', mimeType: 'image/png', provider: 'style-anchor', checksumSha256: anchorSha(role), metadata: { role: 'style-anchor', anchor: role } });
      expect(createHash('sha256').update(await storage.get(anchor.storageKey)).digest('hex')).toBe(anchorSha(role));
    }

    // The brand registry: every approved file, as the channel's own library asset, with its provenance and checksum.
    const registry = await channelBrandAssets(db, channel.id);
    expect(registry.size).toBe(FILES + COSTUMES);
    expect(await db.mediaAsset.count({ where: { channelId: channel.id, projectId: null } })).toBe(FILES + COSTUMES + ANCHORS);
    for (const f of SAY_WHAT_BRAND_FILES) {
      const a = registry.get(f.role)!;
      const row = await db.mediaAsset.findUniqueOrThrow({ where: { id: a.assetId } });
      const sha = fileSha(f.path);
      expect(row).toMatchObject({ channelId: channel.id, projectId: null, kind: f.kind, mimeType: f.mimeType, checksumSha256: sha, sizeBytes: BigInt(readFileSync(`${ROOT}/${f.path}`).byteLength), provider: 'brand' });
      expect(createHash('sha256').update(await storage.get(row.storageKey)).digest('hex')).toBe(sha);
      expect(row.metadata).toMatchObject({ registry: BRAND_REGISTRY, role: f.role, brandSet: 'say-what', version: 1, licence: f.licence, source: f.path, approval: 'approved', approvedBy: `${f.approvedBy!.decision} (${f.approvedBy!.date})` });
      expect(a).toMatchObject({ sizeBytes: Number(row.sizeBytes), width: row.width, height: row.height, source: f.path, awaitingApproval: false });
      if (f.kind === 'VECTOR') expect(row.width! * row.height!).toBeGreaterThan(0);
      if (f.licenceFile) expect(row.metadata).toMatchObject({ licenceFile: { path: f.licenceFile, sha256: fileSha(f.licenceFile) } });
    }
    // Every file is approved art: the set with SW-013, the talking mouths on their own with SW-014.
    expect((await db.mediaAsset.findUniqueOrThrow({ where: { id: registry.get('mascot.mouth.default_open')!.assetId } })).metadata).toMatchObject({ approval: 'approved', approvedBy: 'SW-014 (2026-12-03)' });
    expect((await db.mediaAsset.findUniqueOrThrow({ where: { id: registry.get('mascot.master')!.assetId } })).metadata).toMatchObject({ approval: 'approved', approvedBy: 'SW-013 (2026-12-03)', castImport: 'vector-master', viewBox: '0 0 1000 1400' });

    // The profile is the canonical one, naming each stored asset and the cartoon look's family, with the sound effects' flair (SOUND-2).
    const ids = new Map([...registry.values()].map((a) => [a.role, a.assetId]));
    expect(guide.content.profile).toEqual(NewChannelProfile.parse({ ...sayWhatProfile({ assets: ids, visualProfileFamilyId: r.visualProfileFamilyId }), sfx: SAY_WHAT_SFX_FLAIR }));
    for (const a of guide.content.profile.brand.assets) expect(a.assetId).toBe(ids.get(SAY_WHAT_BRAND_FILES.find((f) => brandAssetKey(f.role) === a.key)!.role));
    // The look: the storyboard library's cut-out cartoon preset (KI-54), never the library default.
    const visual = await db.visualProfileFamily.findUniqueOrThrow({ where: { id: r.visualProfileFamilyId! }, include: { versions: true } });
    expect(visual).toMatchObject({ name: 'Cut-out Cartoon', isDefault: false, archivedAt: null });
    expect(visual.versions.map((v) => [v.version, v.origin])).toEqual([[1, { kind: 'PRESET', preset: 'cut-out-cartoon' }]]);
    expect(await db.visualProfileFamily.count()).toBe(1);

    // The voice (SW-011): the channel's own family, v1, the owner's voice, the bible's delivery; not the library default.
    const family = await db.voiceProfileFamily.findUniqueOrThrow({ where: { id: r.voiceFamilyId! }, include: { versions: true } });
    expect(family).toMatchObject({ name: 'Say What? presenter', isDefault: false, description: expect.stringContaining('a lift on reveals; measured and respectful on tragedies'), createdBy: 'seed' });
    expect(family.versions).toHaveLength(1);
    const v1 = family.versions[0]!;
    expect(v1).toMatchObject({ version: 1, provider: SAY_WHAT_VOICE.provider, voiceId: 'c6SfcYrb2t09NHXiT80T', modelId: VOICE.model, outputFormat: VOICE.outputFormat, language: 'en', active: false });
    expect(VoiceProfileOrigin.parse(v1.origin)).toEqual({ kind: 'LIBRARY' });
    const config = readProfileConfig(v1.config);
    expect(config.legacy).toBe(false);
    expect(config.config).toMatchObject({ strategy: 'EXPRESSIVE', chunking: { minWords: 20, maxWords: 30 }, numberStyle: 'UK', providerSettings: { stability: 0.5, similarity: 0.75, style: 0, speakerBoost: true, speed: 1 } });

    // The presenter: imported from the vector master, never painted, and it counts.
    const presenter = await db.castCharacter.findUniqueOrThrow({ where: presenterWhere(channel.id), include: { baseAsset: true } });
    expect(presenter).toMatchObject({ role: 'presenter', status: 'APPROVED', baseAssetId: registry.get('mascot.master')!.assetId, baseOriginalAssetId: registry.get('mascot.master')!.assetId, styleGuideId: guides[0]!.id, seed: 0, providerCallId: null, bbox: { x: 0, y: 0, width: 1000, height: 1400 } });
    expect(isImportedVectorMaster(presenter, channel.id)).toBe(true);
    expect(await db.castPose.count()).toBe(0);
    // setChannelProfile's checks hold for the seeded profile, with nothing pending.
    expect(await setChannelProfile(db, 'say-what', { profile: guide.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });

    // A project put in the channel reads the profile.
    const project = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, project.id, 'say-what');
    const resolved = await resolveChannelConfig(db, project.id);
    expect(resolved).toMatchObject({ pinned: true, guide: { version: 2 }, format: { key: 'ANTHOLOGY' }, channel: { slug: 'say-what', autonomyLevel: 'L0', voiceProfileFamilyId: r.voiceFamilyId } });
    expect(resolved.profile).toEqual(guide.content.profile);
  });

  it("resolves every file of the presenter's vector set from the registry by role", async () => {
    const r = await seed();
    const registry = await channelBrandAssets(db, r.channelId);
    const files = presenterMascotAssets(registry);
    // The master, each head, each pose and each mouth, as the presenter rig takes them.
    const keys = PresenterMascotFiles.parse({
      master: files.master.storageKey,
      heads: Object.fromEntries(Object.entries(files.heads).map(([k, v]) => [k, v.storageKey])),
      poses: Object.fromEntries(Object.entries(files.poses).map(([k, v]) => [k, v.storageKey])),
      mouths: Object.fromEntries(Object.entries(files.mouths).map(([k, v]) => [k, v.storageKey])),
    });
    expect(Object.keys(keys.heads)).toHaveLength(6);
    expect(Object.keys(keys.poses)).toHaveLength(5);
    expect(Object.keys(keys.mouths)).toHaveLength(18);
    expect(files.master.assetId).toBe(registry.get(brandRole.mascotMaster)!.assetId);
    expect(files.mouths.skeptical_open).toEqual({ assetId: registry.get('mascot.mouth.skeptical_open')!.assetId, storageKey: registry.get('mascot.mouth.skeptical_open')!.storageKey, awaitingApproval: false });
    // Every file of the rig is approved art (the talking mouths since SW-014).
    expect([files.master, ...Object.values(files.heads), ...Object.values(files.poses), ...Object.values(files.mouths)].some((f) => f.awaitingApproval)).toBe(false);
    expect(keys.poses.reading_question).toMatch(/^library\/brand\/say-what\/v1\/mascot\.pose\.reading_question\.[0-9a-f]{16}\.svg$/);
    // A file registered ahead of its owner's approval is flagged, so the rig can tell with no lookup of its own (none is today).
    const mouth = registry.get('mascot.mouth.thinking_open')!;
    const row = await db.mediaAsset.findUniqueOrThrow({ where: { id: mouth.assetId } });
    await db.mediaAsset.update({ where: { id: mouth.assetId }, data: { metadata: { ...meta(row), approval: 'awaiting-owner' } } });
    const flagged = presenterMascotAssets(await channelBrandAssets(db, r.channelId));
    expect(Object.entries(flagged.mouths).filter(([, m]) => m.awaitingApproval).map(([k]) => k)).toEqual(['thinking_open']);
    expect([flagged.master, ...Object.values(flagged.heads), ...Object.values(flagged.poses)].some((f) => f.awaitingApproval)).toBe(false);
    // A registry without one of them names what is missing.
    const partial = new Map(registry);
    partial.delete('mascot.head.skeptical');
    partial.delete('mascot.mouth.thinking_half');
    expect(() => presenterMascotAssets(partial)).toThrow("The brand registry lacks 2 file(s) of the presenter's vector set: mascot.head.skeptical, mascot.mouth.thinking_half");
  });

  it("registers every file the narrator's render asks for, approved and stored: his mascot folder resolves (KI-249)", async () => {
    const storage = new MockStorageProvider();
    const r = await seed(storage);
    await expectNarratorFilesResolve(r.channelId, storage);
    // The mouths are approved on their own (SW-014), the rest with the set (SW-013): 18 and 12 of the 30.
    const approvals = (await Promise.all(mascotDownloads(presenterMascotAssets(await channelBrandAssets(db, r.channelId))).map((d) => db.mediaAsset.findUniqueOrThrow({ where: { id: d.ref.assetId } })))).map((row) => meta(row).approvedBy);
    expect(approvals.filter((a) => a === 'SW-014 (2026-12-03)')).toHaveLength(PRESENTER_MOUTH_KEYS.length);
    expect(approvals.filter((a) => a === 'SW-013 (2026-12-03)')).toHaveLength(NARRATOR_FILES - PRESENTER_MOUTH_KEYS.length);
    // A deploy after storage lost one of them stores it again under its key: the folder resolves again.
    const lost = (await channelBrandAssets(db, r.channelId)).get('mascot.mouth.shocked_open')!;
    await storage.delete(lost.storageKey);
    expect(await seed(storage)).toMatchObject({ uploaded: 1, narrator: null });
    await expectNarratorFilesResolve(r.channelId, storage);
  });

  it('skips this deploy when storage cannot take the brand files as it makes the channel: nothing written, and the next deploy makes it', async () => {
    // Storage lost half way: nothing in the database, and the deploy goes on.
    const storage = new FailingStorage(10);
    expect(await seedSayWhat(db, storage, { voice: VOICE })).toEqual({
      skipped: true,
      reason: expect.stringMatching(/^storage could not take its brand files \(library\/brand\/say-what\/v1\/\S+: storage is unreachable\): nothing of it was written, and the next deploy creates it$/),
    });
    expect(await counts()).toEqual(EMPTY);
    // Storage down altogether (its checks fail too): the same.
    const blip = new BlipStorage();
    blip.down = true;
    expect(await seedSayWhat(db, blip, { voice: VOICE })).toEqual({ skipped: true, reason: expect.stringContaining('HTTP 503 Service Unavailable') });
    expect(await counts()).toEqual(EMPTY);
    // The next deploy, with storage back: the channel made, the files the failed run stored found and not written again.
    storage.ok = Infinity;
    expect(await seed(storage)).toMatchObject({ created: true, uploaded: FILES - 10, registered: FILES, notes: [] });
  });

  it('refuses a defect loudly and leaves nothing half-written: a brand file missing from the image, a storage key another asset holds', async () => {
    // An image without its brand files (or a wrong root): the error names the file and where it looked.
    const none = mkdtempSync(join(tmpdir(), 'say-what-none-'));
    try {
      await expect(seedSayWhat(db, new MockStorageProvider(), { voice: VOICE, root: none })).rejects.toThrow(`The Say What? brand file ${SAY_WHAT_BRAND_FILES[0]!.path} cannot be read under ${none} (ENOENT`);
    } finally {
      rmSync(none, { recursive: true, force: true });
    }
    expect(await counts()).toEqual(EMPTY);

    // A write refused inside the transaction (a storage key already taken): every row of it rolled back.
    const he = await seedAnimationLibrary(db);
    const font = SAY_WHAT_BRAND_FILES.find((f) => f.role === 'font.montserrat-italic-100-900')!;
    const taken = await db.mediaAsset.create({ data: { channelId: he.channelId, kind: 'FONT', mimeType: 'font/ttf', storageKey: `library/brand/say-what/v1/${font.role}.${fileSha(font.path).slice(0, 16)}.ttf` } });
    const working = new MockStorageProvider();
    await expect(seedSayWhat(db, working, { voice: VOICE })).rejects.toThrow();
    expect(await db.channel.findUnique({ where: { slug: 'say-what' } })).toBeNull();
    expect(await counts()).toEqual({ ...EMPTY, channels: 1, guides: 1, assets: 1 });

    // The retry finds every file stored by the failed run and uploads nothing again.
    await db.mediaAsset.delete({ where: { id: taken.id } });
    expect(await seed(working)).toMatchObject({ created: true, uploaded: 0, registered: FILES });
  });
});

describe('seedSayWhat again (every deploy)', () => {
  it('creates nothing new, and a guide version, the autonomy level and the voice choice a person made after it survive', async () => {
    const storage = new MockStorageProvider();
    const first = await seed(storage);
    const seeded = await counts();
    const again = await seed(storage);
    expect(again).toEqual({ ...first, created: false, uploaded: 0, registered: 0, voiceFamilyCreated: false, presenterImported: false, look: null, notes: [] });
    expect(await counts()).toEqual(seeded);
    // A stored copy lost from storage is stored again under its key; its row is left as it is.
    const lost = (await channelBrandAssets(db, first.channelId)).get('mascot.head.thinking')!;
    await storage.delete(lost.storageKey);
    const healed = await seed(storage);
    expect(healed).toMatchObject({ created: false, uploaded: 1, registered: 0, notes: ['1 registered brand file(s) were missing from storage and were stored again under their keys'] });
    expect(createHash('sha256').update(await storage.get(lost.storageKey)).digest('hex')).toBe(lost.checksumSha256);
    expect(await counts()).toEqual(seeded);

    // A person writes a new guide version (a profile edit and a rule), raises the autonomy and unbinds the voice.
    const v2 = await getEffectiveGuide(db, 'say-what');
    const edited = { ...v2.content.profile, thumbnail: { ...v2.content.profile.thumbnail, maxWords: 3 } };
    expect((await setChannelProfile(db, 'say-what', { profile: edited }, 'editor')).guide.version).toBe(3);
    await db.channel.update({ where: { id: first.channelId }, data: { autonomyLevel: 'L2', voiceProfileFamilyId: null } });
    const before = await db.channelStyleGuide.findMany({ where: { channelId: first.channelId }, orderBy: { version: 'asc' } });
    const third = await seed(storage);
    expect(third).toMatchObject({ created: false, registered: 0, voiceFamilyCreated: false, voiceFamilyId: null, presenterImported: false, visualProfileFamilyId: first.visualProfileFamilyId, look: null });
    expect(third.notes).toEqual([`The channel has no voice bound; its family "Say What? presenter" exists, so a person unbound it: left as it is`]);
    // Untouched: the versions (v3 the newest, as the person wrote it), the autonomy level, the voice left unbound.
    expect(await db.channelStyleGuide.findMany({ where: { channelId: first.channelId }, orderBy: { version: 'asc' } })).toEqual(before);
    expect((await getEffectiveGuide(db, 'say-what')).content.profile.thumbnail.maxWords).toBe(3);
    expect(await db.channel.findUniqueOrThrow({ where: { id: first.channelId } })).toMatchObject({ autonomyLevel: 'L2', voiceProfileFamilyId: null });
    expect(await counts()).toEqual({ ...seeded, guides: seeded.guides + 1 });
  });

  it('fills in only what is missing on a channel a person made: the brand files, its voice, its presenter; never its profile or its look', async () => {
    const made = await personMade();
    await db.channel.update({ where: { id: made.channelId }, data: { autonomyLevel: 'L1' } });
    const r = await seed();
    // The visual profile family reported is the one its profile names (none): the seed makes no look of its own here.
    expect(r).toMatchObject({ channelId: made.channelId, slug: 'say-what', created: false, registered: FILES, voiceFamilyCreated: true, presenterImported: true, visualProfileFamilyId: null, look: null });
    expect(r.notes).toEqual([registeredNote(SAY_WHAT_BRAND_FILES.map((f) => f.role))]);
    const guide = await getEffectiveGuide(db, 'say-what');
    expect(guide).toMatchObject({ version: 1, guideId: made.guideId });
    expect(guide.content.profile).toEqual(NewChannelProfile.parse(SAY_WHAT_PROFILE));
    expect(await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).toMatchObject({ autonomyLevel: 'L1', voiceProfileFamilyId: r.voiceFamilyId });
    expect(await db.castCharacter.findUniqueOrThrow({ where: presenterWhere(made.channelId) })).toMatchObject({ styleGuideId: made.guideId, status: 'APPROVED' });
    expect(await db.visualProfileFamily.count()).toBe(0);
    // Nor are the look's anchors imported into a channel a person made: its guide is theirs.
    expect(guide.content.visualStyle.anchors).toEqual({ character: null, set: null });
    expect(await db.mediaAsset.count({ where: { channelId: made.channelId, provider: 'style-anchor' } })).toBe(0);
  });

  it('two deploys at once on an empty database: one creates the channel, the other finds it; nothing is made twice', async () => {
    const storage = new MockStorageProvider();
    const [a, b] = await Promise.all([seed(storage), seed(storage)]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(b.channelId).toBe(a.channelId);
    // The look's version is made once too (one of the two runs made it), and each anchor is imported once.
    expect([a.look, b.look].filter(Boolean)).toHaveLength(1);
    expect(await counts()).toEqual({ channels: 1, guides: 2, assets: FILES + COSTUMES + ANCHORS, voiceFamilies: 1, voiceVersions: 1, visualFamilies: 1, visualVersions: 1, cast: 1 });
  });

  it('two deploys at once on a channel a person made: its brand files, its voice family and its presenter, each filled in once', async () => {
    const made = await personMade();
    const storage = new MockStorageProvider();
    const runs = await Promise.all([seed(storage), seed(storage)]);
    // The one that took the channel's lock first fills everything in; the other finds it done.
    expect(runs.map((r) => r.registered).sort((x, y) => x - y)).toEqual([0, FILES]);
    expect(runs.filter((r) => r.voiceFamilyCreated)).toHaveLength(1);
    expect(runs.filter((r) => r.presenterImported)).toHaveLength(1);
    expect(runs[0]!.voiceFamilyId).toBe(runs[1]!.voiceFamilyId);
    expect(await counts()).toEqual({ channels: 1, guides: 1, assets: FILES + COSTUMES, voiceFamilies: 1, voiceVersions: 1, visualFamilies: 0, visualVersions: 0, cast: 1 });
    expect(await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).toMatchObject({ voiceProfileFamilyId: runs[0]!.voiceFamilyId });
  });
});

/**
 * A database as the seed left it before the owner decided the look (SW-021): Say What? at guide version 1 with the
 * first look (the realistic "graphic novel" look: dramatic light, cel shading, its own style pack and banned looks, no
 * words on the picture, the illustrated-documentary visual family) and no style anchors. Made by seeding and then
 * putting version 1 back to what that seed wrote: the look's version and the anchors it imported are taken away.
 */
const FIRST_BANNED_LOOKS = ['flat vector clipart', 'photorealistic background', 'photograph', 'cartoon character pasted on a photo'];
async function seededBeforeTheDecision(storage: StorageProvider): Promise<{ channelId: string; v1: Awaited<ReturnType<typeof db.channelStyleGuide.findFirstOrThrow>>; cartoon: Awaited<ReturnType<typeof getEffectiveGuide>>['content'] }> {
  const r = await seed(storage);
  const cartoon = (await getEffectiveGuide(db, r.channelId)).content;
  const illustrated = await ensureVisualPreset(db, SAY_WHAT_FIRST_LOOK.visualPreset, 'seed');
  await db.channelStyleGuide.deleteMany({ where: { channelId: r.channelId, version: { gt: 1 } } });
  await db.mediaAsset.deleteMany({ where: { channelId: r.channelId, provider: 'style-anchor' } });
  await db.visualProfile.deleteMany({ where: { familyId: r.visualProfileFamilyId! } });
  await db.visualProfileFamily.delete({ where: { id: r.visualProfileFamilyId! } });
  const row = await db.channelStyleGuide.findFirstOrThrow({ where: { channelId: r.channelId, version: 1 } });
  const profile = row.profile as { visual: Record<string, unknown> };
  const v1 = await db.channelStyleGuide.update({
    where: { id: row.id },
    data: {
      visualStyle: { ...SAY_WHAT_FIRST_LOOK.stylePack, bannedLooks: FIRST_BANNED_LOOKS, anchors: { character: null, set: null } },
      pacing: DEFAULT_PACING_RULES,
      profile: { ...profile, visual: { ...profile.visual, ...SAY_WHAT_FIRST_LOOK.visual, visualProfileFamilyId: illustrated.id } } as Prisma.InputJsonValue,
    },
  });
  return { channelId: r.channelId, v1, cartoon };
}

describe("seedSayWhat and the look the owner decided (SW-021)", () => {
  it('gives a channel seeded with the first look the cartoon look and its anchors once, as guide v2; v1 and what is pinned to it are untouched', async () => {
    const storage = new MockStorageProvider();
    const { channelId, v1, cartoon } = await seededBeforeTheDecision(storage);
    expect((await getEffectiveGuide(db, channelId)).content.profile.visual).toMatchObject({ medium: 'fully illustrated graphic-novel documentary', lighting: 'dramatic', shading: 'cel' });
    // A project pinned to version 1 before the deploy.
    const project = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, project.id, 'say-what');
    const before = await counts();

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, uploaded: 0, registered: 0, voiceFamilyCreated: false, presenterImported: false, look: { version: 2, lookChanged: true }, notes: [] });
    // One new version, the seed's, marked with the decision; version 1 is byte for byte what it was.
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides).toHaveLength(2);
    expect(guides[0]).toEqual(v1);
    expect(guides[1]).toMatchObject({ version: 2, createdBy: 'seed', basedOnId: v1.id });
    expect(guides[1]!.note).toBe(`${SAY_WHAT_LOOK_NOTE}: the cut-out cartoon look and its approved style anchors (the owner's decision of 2026-12-04); the earlier versions keep the first look for whatever is pinned to them`);
    // Its content is what a fresh database ends with: the cartoon style pack, flat even light, no shading, words on
    // the picture, the cut-out cartoon visual family, and the look's two anchors in the channel's own library.
    const now = await getEffectiveGuide(db, channelId);
    const family = await db.visualProfileFamily.findUniqueOrThrow({ where: { id: r.visualProfileFamilyId! }, include: { versions: true } });
    expect(family.versions.map((v) => v.origin)).toEqual([{ kind: 'PRESET', preset: 'cut-out-cartoon' }]);
    expect(now.content).toEqual({ ...cartoon, visualStyle: { ...cartoon.visualStyle, anchors: r.look!.anchors }, profile: { ...cartoon.profile, visual: { ...cartoon.profile.visual, visualProfileFamilyId: family.id } } });
    expect(now.content.visualStyle).toMatchObject({ name: 'Say What? cartoon', promptFragment: CARTOON_STYLE_PACK.promptFragment });
    expect(now.content.visualStyle.bannedLooks).not.toContain('flat vector clipart');
    for (const role of ['character', 'set'] as const) {
      const anchor = await db.mediaAsset.findUniqueOrThrow({ where: { id: r.look!.anchors[role] } });
      expect(anchor).toMatchObject({ channelId, kind: 'IMAGE', provider: 'style-anchor', checksumSha256: anchorSha(role) });
      expect((await storage.get(anchor.storageKey)).byteLength).toBe(Number(anchor.sizeBytes));
    }
    // setChannelProfile's checks hold for the new version, with nothing pending.
    expect(await setChannelProfile(db, 'say-what', { profile: now.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1, assets: before.assets + ANCHORS, visualFamilies: before.visualFamilies + 1, visualVersions: before.visualVersions + 1 });
    // The project pinned to version 1 keeps it, first look and all; a project put in the channel now gets version 2.
    expect(await resolveChannelConfig(db, project.id)).toMatchObject({ pinned: true, guide: { version: 1 }, profile: { visual: { lighting: 'dramatic', shading: 'cel' } } });
    const later = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Tulip Mania, again' }, 'test');
    await setProjectChannel(db, later.id, 'say-what');
    expect(await resolveChannelConfig(db, later.id)).toMatchObject({ pinned: true, guide: { version: 2 }, profile: { visual: { lighting: 'flat-even', shading: 'none' } } });

    // Idempotent: the next deploys change nothing.
    const after = await counts();
    for (let i = 0; i < 2; i++) expect(await seed(storage)).toMatchObject({ created: false, look: null, notes: [] });
    expect(await counts()).toEqual(after);
    expect(await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } })).toEqual(guides);
  });

  it('does it once: a look a person sets afterwards is theirs, even the first look again', async () => {
    const storage = new MockStorageProvider();
    const { channelId, v1 } = await seededBeforeTheDecision(storage);
    expect((await seed(storage)).look).toMatchObject({ version: 2, lookChanged: true });
    // A person puts the first look back (a new version of their own), and clears the anchors.
    const v2 = await getEffectiveGuide(db, channelId);
    await db.channelStyleGuide.create({ data: { channelId, version: 3, visualStyle: v1.visualStyle as Prisma.InputJsonValue, captionStyle: v1.captionStyle as Prisma.InputJsonValue, musicTone: v1.musicTone as Prisma.InputJsonValue, pacing: v1.pacing as Prisma.InputJsonValue, rules: v1.rules as Prisma.InputJsonValue, scriptStyle: v1.scriptStyle, profile: v1.profile as Prisma.InputJsonValue, note: 'the first look again', basedOnId: v2.guideId, createdBy: 'editor' } });
    const before = await counts();
    const r = await seed(storage);
    expect(r.look).toBeNull();
    expect(r.notes).toContain("The seed gave the channel its look in guide v2 (SW-021); its newest version (v3) differs, a person's change: left as it is");
    expect(await counts()).toEqual(before);
    expect((await getEffectiveGuide(db, channelId)).version).toBe(3);
  });

  it("leaves a look that is a person's own (neither the first look nor the cartoon look), saying so", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await seededBeforeTheDecision(storage);
    const row = await db.channelStyleGuide.findFirstOrThrow({ where: { channelId, version: 1 } });
    await db.channelStyleGuide.update({ where: { id: row.id }, data: { visualStyle: { ...(row.visualStyle as object), promptFragment: 'a look of the editor\'s own' } } });
    const before = await counts();
    const r = await seed(storage);
    expect(r.look).toBeNull();
    expect(r.notes).toEqual(["The channel's look is a person's (neither the look the seed first gave it nor the cartoon look decided on 2026-12-04, SW-021): left as it is"]);
    expect(await counts()).toEqual(before);
  });

  it('storage that cannot take the anchors: noted, the look left for the next deploy, which sets it', async () => {
    const storage = new FailingStorage(Number.POSITIVE_INFINITY);
    const { channelId } = await seededBeforeTheDecision(storage);
    const before = await counts();
    storage.ok = storage.writes;
    const failed = await seed(storage);
    expect(failed.look).toBeNull();
    expect(failed.notes).toEqual(["The cartoon look's style anchors could not be read or stored (storage is unreachable): the channel's look (SW-021) is left for the next deploy"]);
    expect(await counts()).toEqual(before);
    expect((await getEffectiveGuide(db, channelId)).version).toBe(1);
    storage.ok = Number.POSITIVE_INFINITY;
    expect(await seed(storage)).toMatchObject({ look: { version: 2, lookChanged: true }, notes: [] });
    expect((await getEffectiveGuide(db, channelId)).content.profile.visual).toMatchObject({ lighting: 'flat-even', shading: 'none' });
  });

  it('two deploys at once on a channel with the first look: one version, each anchor imported once', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await seededBeforeTheDecision(storage);
    const before = await counts();
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.look)).toHaveLength(1);
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1, assets: before.assets + ANCHORS, visualFamilies: before.visualFamilies + 1, visualVersions: before.visualVersions + 1 });
    expect((await getEffectiveGuide(db, channelId)).version).toBe(2);
  });
});

/** A stored profile (as a row holds it) without the narrator on screen: every version written before the switch-on. */
function withoutNarrator(profile: unknown): Prisma.InputJsonValue {
  const p = profile as { visual: Record<string, unknown> };
  const { narrator: _narrator, ...visual } = p.visual;
  return { ...p, visual } as Prisma.InputJsonValue;
}
const narratorOf = (row: { profile: unknown }) => (row.profile as { visual: { narrator?: unknown } }).visual.narrator;
const LOOK_VERSION_NOTE = `${SAY_WHAT_LOOK_NOTE}: the cut-out cartoon look and its approved style anchors (the owner's decision of 2026-12-04); the earlier versions keep the first look for whatever is pinned to them`;
const NARRATOR_VERSION_NOTE = `${SAY_WHAT_NARRATOR_NOTE}: the presenter narrates every story from his corner of the frame (the owner's decision of 2026-12-04, SW-024, with the defaults of SW-027); the earlier versions keep him to his own segments for whatever is pinned to them`;
const gaveNarrator = (version: number) =>
  `Gave the channel its narrator on screen as guide v${version} (SW-024, with the defaults of SW-027: on screen for 75% of each story with a 60% floor, 0.42 of the frame's height, away at most 15 s by choice); its earlier versions are unchanged, so a project pinned to one renders without him`;

/**
 * The database as production has it before the switch-on: Say What? seeded before the owner decided the look (v1,
 * the first look, by the seed), given the cartoon look and its anchors by a later deploy (v2, the seed's, marked with
 * the look's decision), no version with a narrator, its 45 brand files registered and approved. Made by seeding, then
 * putting both versions back to what those deploys wrote.
 */
async function asProductionHasIt(storage: StorageProvider): Promise<{ channelId: string; v1: Awaited<ReturnType<typeof db.channelStyleGuide.findFirstOrThrow>>; v2: Awaited<ReturnType<typeof db.channelStyleGuide.findFirstOrThrow>> }> {
  const r = await seed(storage);
  const illustrated = await ensureVisualPreset(db, SAY_WHAT_FIRST_LOOK.visualPreset, 'seed');
  const [first, second] = await db.channelStyleGuide.findMany({ where: { channelId: r.channelId }, orderBy: { version: 'asc' } });
  const firstVisual = (withoutNarrator(first!.profile) as { visual: Record<string, unknown> }).visual;
  const v1 = await db.channelStyleGuide.update({
    where: { id: first!.id },
    data: {
      visualStyle: { ...SAY_WHAT_FIRST_LOOK.stylePack, bannedLooks: FIRST_BANNED_LOOKS, anchors: { character: null, set: null } },
      pacing: DEFAULT_PACING_RULES,
      profile: { ...(withoutNarrator(first!.profile) as object), visual: { ...firstVisual, ...SAY_WHAT_FIRST_LOOK.visual, visualProfileFamilyId: illustrated.id } } as Prisma.InputJsonValue,
    },
  });
  const v2 = await db.channelStyleGuide.update({ where: { id: second!.id }, data: { profile: withoutNarrator(second!.profile), note: LOOK_VERSION_NOTE } });
  expect([narratorOf(v1), narratorOf(v2)]).toEqual([undefined, undefined]);
  return { channelId: r.channelId, v1, v2 };
}

describe('seedSayWhat and the narrator on screen (SW-024, the defaults of SW-027)', () => {
  it("gives production's channel the narrator once, as guide v3 on top of the look's v2; v1, v2 and what is pinned to them are untouched", async () => {
    const storage = new MockStorageProvider();
    const { channelId, v1, v2 } = await asProductionHasIt(storage);
    // A project pinned to version 2 before the deploy (a story already under way).
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    expect(await resolveChannelConfig(db, pinned.id)).toMatchObject({ guide: { version: 2 } });
    const before = await counts();

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, uploaded: 0, registered: 0, voiceFamilyCreated: false, presenterImported: false, look: null, narrator: { version: 3, narrator: SAY_WHAT_NARRATOR } });
    // The deploy log says what it did (the API's seed prints each note).
    expect(r.notes).toEqual([gaveNarrator(3)]);
    // One new version, the seed's, marked with the decision, on top of v2; v1 and v2 are byte for byte what they were.
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides).toHaveLength(3);
    expect(guides[0]).toEqual(v1);
    expect(guides[1]).toEqual(v2);
    expect(guides[2]).toMatchObject({ version: 3, createdBy: 'seed', basedOnId: v2.id, note: NARRATOR_VERSION_NOTE });
    // Its content is v2's with the narrator: nothing else of the guide changes.
    const before2 = await getEffectiveGuide(db, channelId);
    expect(before2.version).toBe(3);
    const was = (await db.channelStyleGuide.findUniqueOrThrow({ where: { id: v2.id } })).profile as { visual: object };
    expect(JSON.parse(JSON.stringify(guides[2]!.profile))).toEqual({ ...was, visual: { ...was.visual, narrator: SAY_WHAT_NARRATOR } });
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(guides[2]![k], k).toEqual(v2[k]);
    // setChannelProfile's checks hold for it, with nothing pending; every file his render fetches resolves.
    expect(await setChannelProfile(db, 'say-what', { profile: before2.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });
    await expectNarratorFilesResolve(channelId, storage);
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });

    // The project pinned to version 2 keeps it, and renders without him; a project put in the channel now has him.
    const kept = await resolveChannelConfig(db, pinned.id);
    expect(kept).toMatchObject({ pinned: true, guide: { version: 2 } });
    expect(kept.profile.visual.narrator).toBeUndefined();
    const later = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Tulip Mania, again' }, 'test');
    await setProjectChannel(db, later.id, 'say-what');
    expect(await resolveChannelConfig(db, later.id)).toMatchObject({ pinned: true, guide: { version: 3 }, profile: { visual: { narrator: SAY_WHAT_NARRATOR, presence: 'presenter-only' } } });

    // Every later deploy writes nothing.
    const after = await counts();
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ created: false, look: null, narrator: null, notes: [] });
    expect(await counts()).toEqual(after);
    expect(await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } })).toEqual(guides);
  });

  it('a channel seeded before the look was decided gets both in one deploy (v2 the look, v3 the narrator), then nothing', async () => {
    const storage = new MockStorageProvider();
    const { channelId, v1 } = await seededBeforeTheDecision(storage);
    const plain = await db.channelStyleGuide.update({ where: { id: v1.id }, data: { profile: withoutNarrator(v1.profile) } });
    const r = await seed(storage);
    expect(r).toMatchObject({ look: { version: 2, lookChanged: true }, narrator: { version: 3, narrator: SAY_WHAT_NARRATOR } });
    expect(r.notes).toEqual([gaveNarrator(3)]);
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides.map((g) => [g.version, g.createdBy, g.note?.split(':')[0] ?? null, narratorOf(g) ?? null])).toEqual([
      [1, 'seed', 'first version', null],
      [2, 'seed', SAY_WHAT_LOOK_NOTE, null],
      [3, 'seed', SAY_WHAT_NARRATOR_NOTE, SAY_WHAT_NARRATOR],
    ]);
    expect(guides[0]).toEqual(plain);
    expect((await getEffectiveGuide(db, channelId)).content.profile.visual).toMatchObject({ lighting: 'flat-even', shading: 'none', narrator: SAY_WHAT_NARRATOR });
    const after = await counts();
    expect(await seed(storage)).toMatchObject({ look: null, narrator: null, notes: [] });
    expect(await counts()).toEqual(after);
  });

  it('does it once: a narrator a person takes out afterwards stays out', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionHasIt(storage);
    expect((await seed(storage)).narrator).toMatchObject({ version: 3 });
    // A person takes him off the story scenes (a new version of their own).
    const v3 = await getEffectiveGuide(db, channelId);
    const { narrator: _narrator, ...visual } = v3.content.profile.visual;
    expect((await setChannelProfile(db, 'say-what', { profile: { ...v3.content.profile, visual } }, 'editor')).guide.version).toBe(4);
    const before = await counts();
    const r = await seed(storage);
    expect(r).toMatchObject({ narrator: null, look: null });
    expect(r.notes).toEqual(["The channel had its narrator on screen in guide v3 (SW-024); its newest version (v4) has none, a person's change: left as it is"]);
    expect(await counts()).toEqual(before);
    expect((await getEffectiveGuide(db, channelId)).content.profile.visual.narrator).toBeUndefined();
  });

  it('a narrator a person set with their own numbers before the switch-on is theirs: no version, nothing to say', async () => {
    const storage = new MockStorageProvider();
    const again = await asProductionHasIt(storage);
    const own = { targetCoverage: 0.8, minCoverage: 0.5, height: 0.35, maxAwayMs: 10_000 };
    const v2 = await getEffectiveGuide(db, again.channelId);
    await setChannelProfile(db, 'say-what', { profile: { ...v2.content.profile, visual: { ...v2.content.profile.visual, narrator: own } } }, 'editor');
    const mine = await counts();
    expect(await seed(storage)).toMatchObject({ narrator: null, notes: [] });
    expect(await counts()).toEqual(mine);
    expect((await getEffectiveGuide(db, again.channelId)).content.profile.visual.narrator).toEqual(own);
  });

  it('leaves a channel a person made without him as they made it, saying why', async () => {
    // A channel a person made (its version 1 is theirs), with no narrator: its files filled in, its guide left as it is.
    const plain = JSON.parse(JSON.stringify(SAY_WHAT_PROFILE)) as ChannelProfileInput & { visual: { narrator?: unknown } };
    delete plain.visual.narrator;
    const made = await createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide(plain) }, 'editor');
    const r = await seed();
    expect(r).toMatchObject({ channelId: made.channelId, registered: FILES, presenterImported: true, narrator: null });
    expect(r.notes).toEqual([registeredNote(SAY_WHAT_BRAND_FILES.map((f) => f.role)), 'The channel was made by a person, not by the seed: its narrator on screen (SW-024) is theirs to set, and is left as it is']);
    expect(await db.channelStyleGuide.count({ where: { channelId: made.channelId } })).toBe(1);
  });

  it("leaves the seed's channel whose stage a person changed (characters acting in every scene), saying why", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionHasIt(storage);
    const v2 = await getEffectiveGuide(db, channelId);
    await setChannelProfile(db, 'say-what', { profile: { ...v2.content.profile, visual: { ...v2.content.profile.visual, presence: 'every-scene' } } }, 'editor');
    const before = await counts();
    const staged = await seed(storage);
    expect(staged.narrator).toBeNull();
    expect(staged.notes).toEqual(['The channel\'s stage is a person\'s (its presence is "every-scene"): the narrator on screen (SW-024) needs a presenter-only stage and a presenter, and is left for them to set']);
    expect(await counts()).toEqual(before);
  });

  it('waits for every file his render needs: one awaiting approval, or one not registered while storage is down, is noted and left for the next deploy', async () => {
    const storage = new BlipStorage();
    const { channelId } = await asProductionHasIt(storage);
    const registry = await channelBrandAssets(db, channelId);
    // A talking mouth registered ahead of its approval: every story render with him would stop (KI-249).
    const mouth = registry.get('mascot.mouth.thinking_open')!;
    const row = await db.mediaAsset.findUniqueOrThrow({ where: { id: mouth.assetId } });
    await db.mediaAsset.update({ where: { id: mouth.assetId }, data: { metadata: { ...meta(row), approval: 'awaiting-owner' } } });
    const before = await counts();
    const waiting = await seed(storage);
    expect(waiting.narrator).toBeNull();
    expect(waiting.notes).toEqual(["The narrator on screen (SW-024) is left for the next deploy: 1 file(s) of the presenter's vector set await the owner's approval: mascot.mouth.thinking_open, and a story render with him needs every one registered and approved"]);
    expect(await counts()).toEqual(before);
    await db.mediaAsset.update({ where: { id: mouth.assetId }, data: { metadata: meta(row) } });

    // A head's row deleted, with storage down: it cannot be registered again this deploy, so he waits too.
    const head = registry.get('mascot.head.skeptical')!;
    await db.mediaAsset.delete({ where: { id: head.assetId } });
    storage.down = true;
    const down = await seed(storage);
    expect(down.narrator).toBeNull();
    expect(down.notes).toEqual([
      expect.stringMatching(STORAGE_FAILED),
      `The profile's reference does not hold: Media asset ${head.assetId} not found`,
      "The narrator on screen (SW-024) is left for the next deploy: the brand registry lacks 1 file(s) of the presenter's vector set: mascot.head.skeptical, and a story render with him needs every one registered and approved",
    ]);
    expect((await getEffectiveGuide(db, channelId)).version).toBe(2);
    // Storage back: the head is registered again and the narrator given in the same deploy.
    storage.down = false;
    const next = await seed(storage);
    expect(next).toMatchObject({ registered: 1, narrator: { version: 3 } });
    expect(next.notes).toEqual([registeredNote(['mascot.head.skeptical']), `The profile's reference does not hold: Media asset ${head.assetId} not found`, gaveNarrator(3)]);
    await expectNarratorFilesResolve(channelId, storage);
  });

  it('a look a person archived is noted, never a failed deploy; two deploys at once make one version', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionHasIt(storage);
    const family = (await getEffectiveGuide(db, channelId)).content.profile.visual.visualProfileFamilyId!;
    await db.visualProfileFamily.update({ where: { id: family }, data: { archivedAt: new Date() } });
    const archived = await seed(storage);
    expect(archived.narrator).toBeNull();
    expect(archived.notes).toEqual(['The profile\'s reference does not hold: The visual profile "Cut-out Cartoon" is archived', 'The narrator on screen (SW-024) could not be set: The visual profile "Cut-out Cartoon" is archived']);
    expect((await getEffectiveGuide(db, channelId)).version).toBe(2);
    await db.visualProfileFamily.update({ where: { id: family }, data: { archivedAt: null } });

    const before = await counts();
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.narrator)).toHaveLength(1);
    expect(runs.find((r) => r.narrator)!.narrator).toEqual({ version: 3, narrator: SAY_WHAT_NARRATOR });
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });
    expect((await getEffectiveGuide(db, channelId)).version).toBe(3);
  });
});

/** A stored profile (as a row holds it) without the sound effects: every version written before their switch-on. */
function withoutSfx(profile: unknown): Prisma.InputJsonValue {
  const { sfx: _sfx, ...rest } = profile as Record<string, unknown>;
  return rest as Prisma.InputJsonValue;
}
const sfxOf = (row: { profile: unknown }) => (row.profile as { sfx?: unknown }).sfx;
/** Takes the sound effects out of every stored version of the channel (as production has them before the deploy). */
async function beforeTheSfx(channelId: string) {
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: withoutSfx(g.profile) } });
  const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
  expect(guides.map(sfxOf)).toEqual(guides.map(() => undefined));
  return guides;
}
const SFX_VERSION_NOTE = `${SAY_WHAT_SFX_NOTE}: subtle ambience and spot effects under every story (the owner's decision of 2026-12-05, SW-030, with the lead's defaults); the earlier versions keep the stories without them for whatever is pinned to them`;
// The step gives the channel the newest numbers (SOUND-3's since this change), so its line says them.
const gaveSfx = (version: number) =>
  `Gave the channel its sound effects as guide v${version} (SW-030, with the lead's defaults: ambience 26 dB under the voice under speech and 18 dB between, spot effects 16 dB under it and at most 6 a minute); its earlier versions are unchanged, so a project pinned to one renders without them`;

describe('seedSayWhat and the sound effects (SW-030)', () => {
  it("gives production's channel its sound effects once, as a guide version on top of its narrator's; the earlier versions and what is pinned to them are untouched", async () => {
    const storage = new MockStorageProvider();
    // Production now: the first look (v1), the cartoon look (v2), the narrator (v3), none with sound effects.
    const { channelId } = await asProductionHasIt(storage);
    expect((await seed(storage)).narrator).toMatchObject({ version: 3 });
    const was = await beforeTheSfx(channelId);
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    const before = await counts();

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, uploaded: 0, registered: 0, look: null, narrator: null, sfx: { version: 4, sfx: SAY_WHAT_SFX_FLAIR } });
    expect(r.notes).toEqual([gaveSfx(4)]);
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides.slice(0, 3)).toEqual(was);
    expect(guides[3]).toMatchObject({ version: 4, createdBy: 'seed', basedOnId: was[2]!.id, note: SFX_VERSION_NOTE });
    // Its content is v3's with the sound effects: nothing else of the guide changes.
    expect(JSON.parse(JSON.stringify(guides[3]!.profile))).toEqual({ ...(was[2]!.profile as object), sfx: SAY_WHAT_SFX_FLAIR });
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(guides[3]![k], k).toEqual(was[2]![k]);
    const now = await getEffectiveGuide(db, channelId);
    expect(await setChannelProfile(db, 'say-what', { profile: now.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });

    // The project pinned to version 3 keeps it, and renders without them; a project put in the channel now has them.
    const kept = await resolveChannelConfig(db, pinned.id);
    expect(kept).toMatchObject({ pinned: true, guide: { version: 3 } });
    expect(kept.profile.sfx).toBeUndefined();
    const later = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Tulip Mania, again' }, 'test');
    await setProjectChannel(db, later.id, 'say-what');
    expect(await resolveChannelConfig(db, later.id)).toMatchObject({ guide: { version: 4 }, profile: { sfx: SAY_WHAT_SFX_FLAIR, visual: { narrator: SAY_WHAT_NARRATOR } } });

    // Every later deploy writes nothing.
    const after = await counts();
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ look: null, narrator: null, sfx: null, notes: [] });
    expect(await counts()).toEqual(after);
  });

  it('a channel before the narrator and the sound effects gets both in one deploy (v3 the narrator, v4 the sound effects), then nothing', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionHasIt(storage);
    await beforeTheSfx(channelId);
    const r = await seed(storage);
    expect(r).toMatchObject({ narrator: { version: 3 }, sfx: { version: 4, sfx: SAY_WHAT_SFX_FLAIR } });
    expect(r.notes).toEqual([gaveNarrator(3), gaveSfx(4)]);
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides.map((g) => [g.version, g.note?.split(':')[0] ?? null, narratorOf(g) ?? null, sfxOf(g) ?? null])).toEqual([
      [1, 'first version', null, null],
      [2, SAY_WHAT_LOOK_NOTE, null, null],
      [3, SAY_WHAT_NARRATOR_NOTE, SAY_WHAT_NARRATOR, null],
      [4, SAY_WHAT_SFX_NOTE, SAY_WHAT_NARRATOR, SAY_WHAT_SFX_FLAIR],
    ]);
    expect(await seed(storage)).toMatchObject({ narrator: null, sfx: null, notes: [] });
  });

  it('does it once: sound effects a person takes out afterwards stay out', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionHasIt(storage);
    await beforeTheSfx(channelId);
    expect((await seed(storage)).sfx).toMatchObject({ version: 4 });
    const v4 = await getEffectiveGuide(db, channelId);
    const { sfx: _sfx, ...plain } = v4.content.profile;
    expect((await setChannelProfile(db, 'say-what', { profile: plain }, 'editor')).guide.version).toBe(5);
    const before = await counts();
    const r = await seed(storage);
    expect(r).toMatchObject({ sfx: null, narrator: null });
    expect(r.notes).toEqual(["The channel had its sound effects in guide v4 (SW-030); its newest version (v5) has none, a person's change: left as it is"]);
    expect(await counts()).toEqual(before);
    expect((await getEffectiveGuide(db, channelId)).content.profile.sfx).toBeUndefined();
  });

  it('sound effects a person set with their own numbers before the switch-on are theirs: no version, nothing to say', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionHasIt(storage);
    await beforeTheSfx(channelId);
    const own = { ambience: { underSpeechDbBelowVoice: 34, betweenSpeechDbBelowVoice: 22 }, spot: { dbBelowVoice: 24, maxPerMinute: 2 }, fadeMs: { min: 400, max: 700 }, toleranceDb: 2, sectionClearMs: 3000 };
    const v2 = await getEffectiveGuide(db, channelId);
    await setChannelProfile(db, 'say-what', { profile: { ...v2.content.profile, sfx: own } }, 'editor');
    const mine = await counts();
    expect(await seed(storage)).toMatchObject({ sfx: null, notes: [gaveNarrator(4)] });
    expect(await counts()).toEqual({ ...mine, guides: mine.guides + 1 });
    expect((await getEffectiveGuide(db, channelId)).content.profile.sfx).toEqual(own);
  });

  it('leaves a channel a person made without them as they made it, saying why; two deploys at once make one version', async () => {
    const plain = JSON.parse(JSON.stringify(SAY_WHAT_PROFILE)) as ChannelProfileInput & { sfx?: unknown };
    delete plain.sfx;
    const made = await createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide(plain) }, 'editor');
    const r = await seed();
    expect(r).toMatchObject({ channelId: made.channelId, narrator: null, sfx: null });
    expect(r.notes).toEqual([registeredNote(SAY_WHAT_BRAND_FILES.map((f) => f.role)), 'The channel was made by a person, not by the seed: its sound effects (SW-030) are theirs to set, and are left as they are']);
    expect(await db.channelStyleGuide.count({ where: { channelId: made.channelId } })).toBe(1);
  });

  it('two deploys at once give one version', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionHasIt(storage);
    expect((await seed(storage)).narrator).toMatchObject({ version: 3 });
    await beforeTheSfx(channelId);
    const before = await counts();
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.sfx)).toHaveLength(1);
    expect(runs.find((r) => r.sfx)!.sfx).toEqual({ version: 4, sfx: SAY_WHAT_SFX_FLAIR });
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });
  });
});

/** The rule the fill-in keeps: a deploy fails only on a defect of the code, never on storage that fails or a person's later edit. */
describe('seedSayWhat when storage fails on a channel that exists', () => {
  it('a blip at the bucket on a seeded channel: noted, nothing written, and the deploy goes on', async () => {
    const storage = new BlipStorage();
    await seed(storage);
    const seeded = await counts();
    storage.down = true;
    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, uploaded: 0, registered: 0, voiceFamilyCreated: false, presenterImported: false });
    expect(r.notes).toEqual([expect.stringMatching(STORAGE_FAILED)]);
    expect(r.notes[0]).toContain('HEAD: HTTP 503 Service Unavailable');
    expect(await counts()).toEqual(seeded);
    // Back up: the next deploy has nothing to say.
    storage.down = false;
    expect(await seed(storage)).toMatchObject({ uploaded: 0, registered: 0, notes: [] });
  });

  it('a channel a person made, with storage down: no file registered, its voice made; the next deploy registers them and imports the presenter', async () => {
    const made = await personMade();
    const storage = new BlipStorage();
    storage.down = true;
    const r = await seed(storage);
    expect(r).toMatchObject({ channelId: made.channelId, created: false, uploaded: 0, registered: 0, voiceFamilyCreated: true, presenterImported: false });
    expect(r.notes).toEqual([
      expect.stringMatching(STORAGE_FAILED),
      'The vector master is not registered yet: the presenter is imported once it is',
      'Pending: the presenter The Say What? presenter (say-what-presenter) is not in the say-what cast library yet',
      expect.stringMatching(COSTUMES_STORAGE_FAILED),
    ]);
    expect(await db.mediaAsset.count()).toBe(0);
    storage.down = false;
    const next = await seed(storage);
    expect(next).toMatchObject({ uploaded: FILES, registered: FILES, voiceFamilyCreated: false, voiceFamilyId: r.voiceFamilyId, presenterImported: true });
    expect(next.notes).toEqual([registeredNote(SAY_WHAT_BRAND_FILES.map((f) => f.role))]);
  });

  it('storage that fails half way: only the files it stored are registered, the rest left for the next deploy', async () => {
    const made = await personMade();
    const storage = new FailingStorage(10);
    const r = await seed(storage);
    const stored = SAY_WHAT_BRAND_FILES.slice(0, 10).map((f) => f.role);
    expect(stored[0]).toBe(brandRole.mascotMaster);
    expect(r).toMatchObject({ uploaded: 10, registered: 10, presenterImported: true });
    expect(r.notes).toEqual([expect.stringMatching(STORAGE_FAILED), registeredNote(stored), expect.stringMatching(COSTUMES_STORAGE_FAILED)]);
    expect(r.notes[0]).toContain('storage is unreachable');
    const registry = await channelBrandAssets(db, made.channelId);
    expect([...registry.keys()].sort()).toEqual([...stored].sort());
    for (const a of registry.values()) expect(await storage.head(a.storageKey)).toMatchObject({ size: a.sizeBytes });
    storage.ok = Infinity;
    const next = await seed(storage);
    expect(next).toMatchObject({ uploaded: FILES - 10, registered: FILES - 10 });
    expect(next.notes).toEqual([registeredNote(SAY_WHAT_BRAND_FILES.slice(10).map((f) => f.role))]);
    expect((await channelBrandAssets(db, made.channelId)).size).toBe(FILES + COSTUMES);
  });
});

describe("seedSayWhat after a person's edits, and with files missing from the image", () => {
  it('fills in the channel a person gave another slug (the one holding the brand set), never a second Say What?', async () => {
    const storage = new MockStorageProvider();
    const first = await seed(storage);
    const seeded = await counts();
    await db.channel.update({ where: { id: first.channelId }, data: { slug: 'say-what-classic' } });
    const renamed = `The channel's slug is "say-what-classic" (a person changed it from "say-what"): it holds the brand set's registered files, so it is filled in as Say What?, and no second channel is made`;
    for (let deploy = 0; deploy < 2; deploy++) {
      const r = await seed(storage);
      expect(r).toMatchObject({ channelId: first.channelId, slug: 'say-what-classic', created: false, uploaded: 0, registered: 0, voiceFamilyCreated: false, presenterImported: false });
      expect(r.notes).toEqual([renamed]);
    }
    expect(await counts()).toEqual(seeded);

    // Two channels holding the brand set, neither of them say-what: both left as they are, and none made.
    const other = await createChannel(db, { ...SAY_WHAT_CHANNEL, slug: 'say-what-shorts', name: 'Say What? Shorts', guide: sayWhatGuide() }, 'editor');
    await db.mediaAsset.create({ data: { channelId: other.channelId, kind: 'VECTOR', mimeType: 'image/svg+xml', storageKey: `test/${randomUUID()}.svg`, metadata: { registry: BRAND_REGISTRY, role: 'logo.extra', brandSet: 'say-what', version: 1 } } });
    const before = await counts();
    expect(await seedSayWhat(db, storage, { voice: VOICE })).toEqual({
      skipped: true,
      reason: `the brand set's registered files are in 2 channels ("say-what-classic", "say-what-shorts") and none has the slug "say-what": they are left as they are, and no channel is made`,
    });
    expect(await counts()).toEqual(before);
  });

  it('notes every reference of the profile that no longer holds, not only the first, and goes on', async () => {
    const storage = new MockStorageProvider();
    const first = await seed(storage);
    const logo = (await channelBrandAssets(db, first.channelId)).get(SAY_WHAT_BRAND_FILES.find((f) => f.role.startsWith('logo.'))!.role)!;
    // A person deletes a logo row the profile names, archives the look, and rejects the imported presenter.
    await db.mediaAsset.delete({ where: { id: logo.assetId } });
    await db.visualProfileFamily.update({ where: { id: first.visualProfileFamilyId! }, data: { archivedAt: new Date() } });
    await db.castCharacter.update({ where: presenterWhere(first.channelId), data: { status: 'REJECTED' } });
    const r = await seed(storage);
    // The file is registered again (it was missing; its copy is still stored), and each reference that does not hold is said.
    expect(r).toMatchObject({ created: false, uploaded: 0, registered: 1, presenterImported: false, visualProfileFamilyId: first.visualProfileFamilyId });
    expect(r.notes).toEqual([
      registeredNote([logo.role]),
      `The profile's reference does not hold: Media asset ${logo.assetId} not found`,
      `The profile's reference does not hold: The visual profile "Cut-out Cartoon" is archived`,
      `The profile's reference does not hold: The presenter say-what-presenter was rejected in the say-what cast library`,
    ]);
    expect(await db.castCharacter.findUniqueOrThrow({ where: presenterWhere(first.channelId) })).toMatchObject({ status: 'REJECTED' });
  });

  it("imports the presenter from the registered master's own values, whatever the image's file is now", async () => {
    const storage = new MockStorageProvider();
    const first = await seed(storage);
    const master = (await channelBrandAssets(db, first.channelId)).get(brandRole.mascotMaster)!;
    // A person deleted the imported item; the master was registered from an earlier drawing (another size, another file).
    await db.castCharacter.delete({ where: presenterWhere(first.channelId) });
    const row = await db.mediaAsset.findUniqueOrThrow({ where: { id: master.assetId } });
    await db.mediaAsset.update({ where: { id: master.assetId }, data: { width: 900, height: 1260, metadata: { ...meta(row), source: 'brand/say-what/mascot/mascot_front_v0.svg' } } });
    expect(await seed(storage)).toMatchObject({ presenterImported: true, notes: [] });
    expect(await db.castCharacter.findUniqueOrThrow({ where: presenterWhere(first.channelId) })).toMatchObject({
      baseAssetId: master.assetId,
      bbox: { x: 0, y: 0, width: 900, height: 1260 },
      prompt: 'Imported from the canonical vector master (brand/say-what/mascot/mascot_front_v0.svg); never painted.',
    });
  });

  it('reads only the files it needs: one missing from the image is noted on a seeded channel, never a failure', async () => {
    const tree = brandTree();
    try {
      const storage = new MockStorageProvider();
      const first = await seed(storage, tree);
      rmSync(join(tree, 'brand/say-what/logo/outlined'), { recursive: true });
      // Every file registered and stored: none is read, and there is nothing to say.
      expect(await seed(storage, tree)).toMatchObject({ created: false, uploaded: 0, registered: 0, notes: [] });
      // A row a person deleted, and a stored copy storage lost, of files this image lacks: each noted, the rest goes on.
      const registry = await channelBrandAssets(db, first.channelId);
      const [gone, lost] = SAY_WHAT_BRAND_FILES.filter((f) => f.path.startsWith('brand/say-what/logo/outlined/'));
      const goneId = registry.get(gone!.role)!.assetId;
      const lostKey = registry.get(lost!.role)!.storageKey;
      await db.mediaAsset.delete({ where: { id: goneId } });
      await storage.delete(lostKey);
      const r = await seed(storage, tree);
      expect(r).toMatchObject({ created: false, uploaded: 0, registered: 0, presenterImported: false });
      const unreadable = (path: string) => `The Say What\\? brand file ${esc(path)} cannot be read under ${esc(tree)} \\(ENOENT[^)]*\\)`;
      expect(r.notes).toEqual([
        expect.stringMatching(new RegExp(`^${unreadable(gone!.path)}: ${esc(gone!.role)} is left unregistered$`)),
        expect.stringMatching(new RegExp(`^The stored copy of ${esc(lost!.role)} \\(${esc(lostKey)}\\) is gone and cannot be stored again: ${unreadable(lost!.path)}$`)),
        `The profile's reference does not hold: Media asset ${goneId} not found`,
      ]);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });
});

describe('History & Economics beside Say What?', () => {
  it('keeps its seed output, its guide, its voice and the library default exactly as they were', async () => {
    const storage = new MockStorageProvider();
    const he = await seedAnimationLibrary(db, storage);
    expect(he).toMatchObject({ created: true, anchorsSet: true });
    // As production has them: the library default voice, and History & Economics narrating with it.
    const voice = createProviders(ALL_MOCK).voice;
    const house = (await libraryDefault(db, voice, 'en', { create: true, actor: 'system' }))!;
    await db.channel.update({ where: { id: he.channelId }, data: { voiceProfileFamilyId: house.familyId } });
    const snapshot = async () => ({
      channel: await db.channel.findUniqueOrThrow({ where: { id: he.channelId } }),
      guides: await db.channelStyleGuide.findMany({ where: { channelId: he.channelId }, orderBy: { version: 'asc' } }),
      assets: await db.mediaAsset.findMany({ where: { channelId: he.channelId }, orderBy: { id: 'asc' } }),
      families: await db.voiceProfileFamily.findMany({ where: { id: house.familyId! } }),
      versions: await db.voiceProfile.findMany({ where: { familyId: house.familyId } }),
    });
    const before = await snapshot();
    expect(before.guides.map((g) => [g.version, g.note])).toEqual([
      [1, 'first version'],
      [2, 'rules visual-style-anchors-every-picture, visual-one-person-period-costume, visual-sprites-white-light-tinted, pacing-staged-never-text-cards added (seed)'],
      [3, expect.stringMatching(/^style anchors set \(character [0-9a-f-]{36}, set [0-9a-f-]{36}\)$/)],
    ]);
    expect(before.guides[0]!.profile).toEqual(JSON.parse(JSON.stringify(HISTORY_ECONOMICS_PROFILE)));

    const sw = await seed(storage);
    expect(await snapshot()).toEqual(before);
    // The library default is still the house family; Say What?'s is its own.
    expect((await libraryDefault(db, voice, 'en', { create: false, actor: 'system' }))!.familyId).toBe(house.familyId);
    expect(sw.voiceFamilyId).not.toBe(house.familyId);
    expect(await db.voiceProfileFamily.count({ where: { isDefault: true } })).toBe(1);
    // History & Economics' seed, run again after Say What?'s, does what it did before.
    expect(await seedAnimationLibrary(db, storage)).toEqual({ channelId: he.channelId, created: false, anchorsSet: false });
    expect(await snapshot()).toEqual(before);
    expect(await db.channel.findUniqueOrThrow({ where: { slug: HISTORY_ECONOMICS_CHANNEL.slug } })).toMatchObject({ voiceProfileFamilyId: house.familyId });
  });
});

/**
 * KNOWN_ISSUES KI-57: the presenter readiness check counted any row under the
 * presenter's key. Only the item imported from its vector master counts now;
 * a row painted before painting the presenter was refused does not, whatever
 * its status, and it keeps the key until a person deletes it: neither the seed
 * nor the importer ever takes it.
 */
describe("the presenter's readiness (setChannelProfile)", () => {
  it('counts only the presenter imported from its vector master: a painted row under its key does not, and only deleting it frees the key', async () => {
    const made = await personMade();
    const png = await db.mediaAsset.create({ data: { channelId: made.channelId, kind: 'IMAGE', storageKey: `test/${randomUUID()}.png`, mimeType: 'image/png' } });
    const painted = await db.castCharacter.create({
      data: { channelId: made.channelId, key: SAY_WHAT_PRESENTER.castKey, name: SAY_WHAT_PRESENTER.name, description: 'painted before painting the presenter was refused', role: 'host', basis: 'FICTION', likenessRule: 'Invented character', styleGuideId: made.guideId, prompt: 'a retro television presenter', seed: 7, baseAssetId: png.id, baseOriginalAssetId: png.id, bbox: { x: 0, y: 0, width: 10, height: 10 }, status: 'APPROVED' },
    });
    await db.castPose.create({ data: { characterId: painted.id, poseKey: 'neutral', description: 'standing', prompt: 'standing', seed: 7, spriteAssetId: png.id, originalAssetId: png.id, bbox: { x: 0, y: 0, width: 10, height: 10 } } });
    const set = (maxWords: number) => setChannelProfile(db, 'say-what', { profile: { ...SAY_WHAT_PROFILE, thumbnail: { ...SAY_WHAT_PROFILE.thumbnail, maxWords } } }, 'editor');
    const paintedPending = `the presenter The Say What? presenter (say-what-presenter) is not in the say-what cast library yet: the row under its key was painted, and only the item imported from its vector master counts`;
    expect((await set(3)).pending).toEqual([paintedPending]);
    // Rejected, a painted row is still not the presenter: pending, not refused.
    await db.castCharacter.update({ where: { id: painted.id }, data: { status: 'REJECTED' } });
    expect((await set(2)).pending).toEqual([paintedPending]);

    // The seed leaves the painted row to the person, says what frees the key, and fills in the rest.
    const paintedNote = (status: string) =>
      `The presenter's key say-what-presenter is held by a painted row (${status}), which never counts as the presenter (KI-57) and keeps the vector master from being imported. ${PAINTED_ROW_FREES_KEY}; the next deploy then imports the master`;
    const storage = new MockStorageProvider();
    const seeded = await seed(storage);
    expect(seeded).toMatchObject({ created: false, presenterImported: false });
    expect(seeded.notes).toEqual([registeredNote(SAY_WHAT_BRAND_FILES.map((f) => f.role)), paintedNote('REJECTED'), `Pending: ${paintedPending}`]);
    // Retired, it still holds the key: never taken, deploy after deploy, by the seed or the importer.
    await db.castCharacter.update({ where: { id: painted.id }, data: { status: 'RETIRED' } });
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ presenterImported: false, notes: [paintedNote('RETIRED'), `Pending: ${paintedPending}`] });
    const master = (await channelBrandAssets(db, made.channelId)).get(brandRole.mascotMaster)!;
    const importIt = () =>
      db.$transaction((tx) =>
        importPresenterMaster(tx, { channelId: made.channelId, styleGuideId: made.guideId, castKey: SAY_WHAT_PRESENTER.castKey, name: SAY_WHAT_PRESENTER.name, description: 'the presenter', features: 'its traits', costume: 'its hoodie', master: { assetId: master.assetId, width: 1000, height: 1400, source: 'brand/say-what/mascot/mascot_front.svg' } }),
      );
    await expect(importIt()).rejects.toThrow(`(RETIRED): `);
    await expect(importIt()).rejects.toThrow(`${PAINTED_ROW_FREES_KEY}, then import again`);
    expect(await db.castCharacter.findUniqueOrThrow({ where: { id: painted.id } })).toMatchObject({ status: 'RETIRED', baseAssetId: png.id });

    // Deleted (its poses with it), the key is free: the next deploy imports the master, and it counts.
    await db.castCharacter.delete({ where: { id: painted.id } });
    expect(await db.castPose.count()).toBe(0);
    expect(await seed(storage)).toMatchObject({ presenterImported: true, notes: [] });
    expect((await set(1)).pending).toEqual([]);
    // An imported master a person rejected or retired is refused (it is not ready), and the seed says so.
    await db.castCharacter.update({ where: presenterWhere(made.channelId), data: { status: 'REJECTED' } });
    await expect(set(4)).rejects.toThrow('The presenter say-what-presenter was rejected in the say-what cast library');
    await db.castCharacter.update({ where: presenterWhere(made.channelId), data: { status: 'RETIRED' } });
    await expect(set(5)).rejects.toThrow('The presenter say-what-presenter was retired in the say-what cast library');
    expect(await seed(storage)).toMatchObject({ presenterImported: false, notes: ["The profile's reference does not hold: The presenter say-what-presenter was retired in the say-what cast library"] });
  });
});

// ── The scenes (SW-031) ─────────────────────────────────────────────────────

type StoredProfile = { visual: { staging?: unknown; narrator?: Record<string, unknown> } } & Record<string, unknown>;
const stagingOf = (row: { profile: unknown }) => (row.profile as StoredProfile).visual.staging;
const motionOf = (row: { profile: unknown }) => (row.profile as StoredProfile).visual.narrator?.motion;
/** A stored profile (as a row holds it) as it was before the scenes: no staging, a narrator without motion. */
function withoutScenes(profile: unknown): Prisma.InputJsonValue {
  const p = profile as StoredProfile;
  const { staging: _staging, ...visual } = p.visual;
  const narrator = visual.narrator ? (({ motion: _motion, ...n }) => n)(visual.narrator) : undefined;
  return { ...p, visual: { ...visual, ...(narrator ? { narrator } : {}) } } as Prisma.InputJsonValue;
}
/**
 * Production as it is before the deploy: the first look (v1), the cartoon look (v2), the narrator (v3), the sound
 * effects (v4) and one more version of a person's (v5), none with a staging, the cartoon versions drawing short words.
 */
async function beforeTheScenes(storage: StorageProvider) {
  const { channelId } = await asProductionHasIt(storage);
  expect((await seed(storage)).narrator).toMatchObject({ version: 3 });
  await beforeTheSfx(channelId);
  expect((await seed(storage)).sfx).toMatchObject({ version: 4 });
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: withoutScenes(g.profile), pacing: { ...(g.pacing as object), onScreenText: g.version === 1 ? 'none' : 'words' } } });
  }
  // A person's version on top (a rule added): production's v5.
  const v4 = await getEffectiveGuide(db, channelId);
  expect((await setChannelProfile(db, 'say-what', { profile: { ...v4.content.profile, identity: { ...v4.content.profile.identity, audience: 'curious adults, and their teenagers' } } }, 'editor')).guide.version).toBe(5);
  const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
  expect(guides.map(stagingOf)).toEqual(guides.map(() => undefined));
  expect(guides.map(motionOf)).toEqual(guides.map(() => undefined));
  return { channelId, guides };
}
const SCENES_VERSION_NOTE = `${SAY_WHAT_SCENES_NOTE}: people in every shot, no floating words, props on the floor or a table, and the narrator alive in his corner, larger and leaning in from it, his lips following the words (the owner's decision of 2026-12-05, SW-031, the owner's notes on the first sample); the earlier versions keep their scenes for whatever is pinned to them`;
const gaveScenes = (version: number) =>
  `Gave the channel its scenes as guide v${version} (SW-031, the owner's notes on the first sample: people in every shot, no words on the picture, props on the floor or a table, the narrator larger and moving in his corner, his lips following the words); its earlier versions are unchanged, so a project pinned to one renders as it did`;

describe('seedSayWhat and the scenes (SW-031)', () => {
  it("gives production's channel its scenes once, as guide v6 on top of v5; the earlier versions and what is pinned to them are untouched", async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheScenes(storage);
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    expect(await resolveChannelConfig(db, pinned.id)).toMatchObject({ guide: { version: 5 } });
    const before = await counts();

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, uploaded: 0, registered: 0, look: null, narrator: null, sfx: null, scenes: { version: 6, staging: SAY_WHAT_STAGING, narratorMotion: 'living' } });
    expect(r.notes).toEqual([gaveScenes(6)]);
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides.slice(0, 5)).toEqual(was);
    expect(guides[5]).toMatchObject({ version: 6, createdBy: 'seed', basedOnId: was[4]!.id, note: SCENES_VERSION_NOTE });
    // Its content is v5's with the staging, the living narrator and no words on the picture: nothing else changes.
    const v5 = was[4]!.profile as StoredProfile;
    // The living narrator given now has his modes with it (SW-042): no modes version of its own.
    expect(JSON.parse(JSON.stringify(guides[5]!.profile))).toEqual({ ...v5, visual: { ...v5.visual, staging: SAY_WHAT_STAGING, narrator: { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: SAY_WHAT_NARRATOR_MODES } } });
    expect(guides[5]!.pacing).toEqual({ ...(was[4]!.pacing as object), onScreenText: 'none' });
    expect((was[4]!.pacing as { onScreenText: string }).onScreenText).toBe('words');
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'rules', 'scriptStyle'] as const) expect(guides[5]![k], k).toEqual(was[4]![k]);
    const now = await getEffectiveGuide(db, channelId);
    expect(await setChannelProfile(db, 'say-what', { profile: now.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });

    // The project pinned to version 5 keeps it (no staging, a still narrator); a project put in the channel now has v6.
    const kept = await resolveChannelConfig(db, pinned.id);
    expect(kept).toMatchObject({ pinned: true, guide: { version: 5 } });
    expect(kept.profile.visual.staging).toBeUndefined();
    expect(kept.profile.visual.narrator?.motion).toBeUndefined();
    const later = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Tulip Mania, again' }, 'test');
    await setProjectChannel(db, later.id, 'say-what');
    expect(await resolveChannelConfig(db, later.id)).toMatchObject({ guide: { version: 6 }, profile: { visual: { staging: SAY_WHAT_STAGING, narrator: SAY_WHAT_NARRATOR_LIVING } } });

    // Every later deploy writes nothing.
    const after = await counts();
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ look: null, narrator: null, sfx: null, scenes: null, notes: [] });
    expect(await counts()).toEqual(after);
  });

  it('does it once: a staging a person takes out afterwards stays out', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheScenes(storage);
    expect((await seed(storage)).scenes).toMatchObject({ version: 6 });
    const v6 = await getEffectiveGuide(db, channelId);
    const { staging: _staging, ...visual } = v6.content.profile.visual;
    expect((await setChannelProfile(db, 'say-what', { profile: { ...v6.content.profile, visual } }, 'editor')).guide.version).toBe(7);
    const before = await counts();
    const r = await seed(storage);
    expect(r).toMatchObject({ scenes: null, sfx: null, narrator: null });
    expect(r.notes).toEqual(["The channel had its scenes with people and no floating words in guide v6 (SW-031); its newest version (v7) has none, a person's change: left as it is"]);
    expect(await counts()).toEqual(before);
    expect((await getEffectiveGuide(db, channelId)).content.profile.visual.staging).toBeUndefined();
  });

  it('a channel whose narrator a person took off gets the staging and no narrator', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheScenes(storage);
    const v5 = await getEffectiveGuide(db, channelId);
    const { narrator: _narrator, ...visual } = v5.content.profile.visual;
    await setChannelProfile(db, 'say-what', { profile: { ...v5.content.profile, visual } }, 'editor');
    const r = await seed(storage);
    expect(r.scenes).toEqual({ version: 7, staging: SAY_WHAT_STAGING, narratorMotion: null });
    const now = await getEffectiveGuide(db, channelId);
    expect(now.content.profile.visual.narrator).toBeUndefined();
    expect(now.content.pacing.onScreenText).toBe('none');
    expect(r.notes.at(-1)).toContain('the newest version has no narrator, so none is given one');
  });

  it('leaves a channel a person made without them as they made it, saying why', async () => {
    const plain = JSON.parse(JSON.stringify(SAY_WHAT_PROFILE)) as ChannelProfileInput & { visual: { staging?: unknown } };
    delete plain.visual.staging;
    const made = await createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide(plain) }, 'editor');
    const r = await seed();
    expect(r).toMatchObject({ channelId: made.channelId, scenes: null });
    expect(r.notes.at(-1)).toBe('The channel was made by a person, not by the seed: its scenes with people, no floating words and the living narrator (SW-031) are theirs to set, and are left as they are');
    expect(await db.channelStyleGuide.count({ where: { channelId: made.channelId } })).toBe(1);
  });

  it('two deploys at once give one version', async () => {
    const storage = new MockStorageProvider();
    await beforeTheScenes(storage);
    const before = await counts();
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.scenes)).toHaveLength(1);
    expect(runs.find((r) => r.scenes)!.scenes).toEqual({ version: 6, staging: SAY_WHAT_STAGING, narratorMotion: 'living' });
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });
  });
});

// ── The sound effects' flair (SOUND-2, changed in place by SOUND-3) ──────────────────────────────────────

const gaveFlair = (version: number) =>
  `Gave the channel's sound effects their flair as guide v${version} (the owner's words of 2026-12-06, "a little more flair" and "make sure they make sense and fit the script and story", with the lead's numbers (SOUND-2, SOUND-3): ambience 26 dB under the voice under speech and 18 dB between, spot effects on their words 20 dB under it under the talking and 16 dB in a pause, at most 6 a minute); its earlier versions are unchanged, so a project pinned to one keeps the subtle mix`;
/** Every stored version's sound effects set to the given numbers (absent where a version has none). */
async function setStoredSfx(channelId: string, sfx: object) {
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    if (sfxOf(g) !== undefined) await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...(g.profile as object), sfx } as Prisma.InputJsonValue } });
  }
}
/** Production now: v6 (the scenes) on top of v5, v4 and v5 with SW-030's first numbers. */
async function asProductionAtV6(storage: StorageProvider) {
  const { channelId } = await beforeTheScenes(storage);
  expect((await seed(storage)).scenes).toMatchObject({ version: 6 });
  await setStoredSfx(channelId, SAY_WHAT_SFX_V1);
  const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
  expect(guides.map(sfxOf)).toEqual([undefined, undefined, undefined, SAY_WHAT_SFX_V1, SAY_WHAT_SFX_V1, SAY_WHAT_SFX_V1]);
  return { channelId, guides };
}

describe("seedSayWhat and the sound effects' flair (SOUND-2, SOUND-3)", () => {
  it("gives production's channel its flair once, as guide v7 on top of v6; the earlier versions and what is pinned to them are untouched", async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await asProductionAtV6(storage);
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    expect(await resolveChannelConfig(db, pinned.id)).toMatchObject({ guide: { version: 6 } });
    const before = await counts();

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, look: null, narrator: null, sfx: null, scenes: null, sfxFlair: { version: 7, sfx: SAY_WHAT_SFX_FLAIR } });
    expect(r.notes).toEqual([gaveFlair(7)]);
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides.slice(0, 6)).toEqual(was);
    expect(guides[6]).toMatchObject({ version: 7, createdBy: 'seed', basedOnId: was[5]!.id, note: expect.stringMatching(new RegExp(`^${SAY_WHAT_SFX_FLAIR_NOTE} SOUND-3: sound effects that mean something`)) });
    // v6's content with the flair numbers: nothing else changes.
    expect(JSON.parse(JSON.stringify(guides[6]!.profile))).toEqual({ ...(was[5]!.profile as object), sfx: SAY_WHAT_SFX_FLAIR });
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(guides[6]![k], k).toEqual(was[5]![k]);
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });

    // Pinned to v6: SW-030's subtle mix; a project put in the channel now: v7.
    expect(await resolveChannelConfig(db, pinned.id)).toMatchObject({ pinned: true, guide: { version: 6 }, profile: { sfx: SAY_WHAT_SFX_V1 } });
    const later = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Tulip Mania, louder' }, 'test');
    await setProjectChannel(db, later.id, 'say-what');
    expect(await resolveChannelConfig(db, later.id)).toMatchObject({ guide: { version: 7 }, profile: { sfx: SAY_WHAT_SFX_FLAIR } });

    // Once: every later deploy writes nothing, even when a person puts the first numbers back.
    const now = await getEffectiveGuide(db, channelId);
    expect((await setChannelProfile(db, 'say-what', { profile: { ...now.content.profile, sfx: { ...SAY_WHAT_SFX_V1 } } }, 'editor')).guide.version).toBe(8);
    const after = await counts();
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ sfxFlair: null, notes: [] });
    expect(await counts()).toEqual(after);
  });

  it("leaves a person's own numbers, and a channel without sound effects, as they are", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionAtV6(storage);
    await setStoredSfx(channelId, { ...SAY_WHAT_SFX_V1, spot: { dbBelowVoice: 18, maxPerMinute: 3 } });
    const before = await counts();
    expect(await seed(storage)).toMatchObject({ sfxFlair: null, notes: [] });
    expect(await counts()).toEqual(before);
  });

  it('a channel made from now on has the flair numbers from its version 1, and no flair version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, sfxFlair: null });
    const [v1] = await db.channelStyleGuide.findMany({ where: { channelId: r.channelId }, orderBy: { version: 'asc' } });
    expect(sfxOf(v1!)).toEqual(SAY_WHAT_SFX_FLAIR);
  });
});

// ── The opening (SW-033, KI-387) ────────────────────────────────────────────

type StoredFormats = { editorial: { formats: { key: string; parts: { part: string; seconds: unknown; style?: string }[] }[] } } & Record<string, unknown>;
/** A stored version's anthology opening: its COLD_OPEN and INTRO parts. */
const openingOf = (row: { profile: unknown }) => {
  const parts = (row.profile as StoredFormats).editorial.formats.find((f) => f.key === 'ANTHOLOGY')!.parts;
  return parts.filter((p) => p.part === 'COLD_OPEN' || p.part === 'INTRO');
};
const TEASER_PARTS: object[] = [
  { part: 'COLD_OPEN', seconds: { ...SAY_WHAT_TEASER_OPENING.coldOpen } },
  { part: 'INTRO', seconds: { ...SAY_WHAT_TEASER_OPENING.intro } },
];
const FLASH_PARTS: object[] = [
  { part: 'COLD_OPEN', seconds: { min: 3, max: 5 }, style: 'TITLE_FLASH' },
  { part: 'INTRO', seconds: { min: 15, max: 25 } },
];
/** Every stored version's anthology opening set to the given COLD_OPEN and INTRO parts (the rest of each format as it is). */
async function setStoredOpening(channelId: string, opening: readonly object[]) {
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    const p = g.profile as StoredFormats;
    const formats = p.editorial.formats.map((f) => (f.key === 'ANTHOLOGY' ? { ...f, parts: f.parts.map((x) => (x.part === 'COLD_OPEN' ? opening[0] : x.part === 'INTRO' ? opening[1] : x)) } : f));
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...p, editorial: { ...p.editorial, formats } } as Prisma.InputJsonValue } });
  }
}
/** Production now: v6 (the scenes), SW-030's first sound effects from v4, and the teaser opening in every version (the seed's before SW-033). */
async function asProductionBeforeTheOpening(storage: StorageProvider) {
  const { channelId } = await asProductionAtV6(storage);
  await setStoredOpening(channelId, TEASER_PARTS);
  const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
  expect(guides.map(openingOf)).toEqual(guides.map(() => TEASER_PARTS));
  return { channelId, guides };
}
const OPENING_VERSION_NOTE = `${SAY_WHAT_OPENING_NOTE}: each episode opens on a 3–5 s title flash that reads its title, then a 15–25 s intro that spoils no story (the owner's decision of 2026-12-06, SW-033); the earlier versions keep the teaser for whatever is pinned to them`;
const gaveOpening = (version: number) =>
  `Gave the channel its opening as guide v${version} (the owner's decision of 2026-12-06, SW-033: a 3–5 s title flash that reads the episode's title, then a 15–25 s intro that spoils no story); its earlier versions are unchanged, so an episode pitched on one keeps the teaser, and every episode pitched from now on opens on the title flash`;

describe('seedSayWhat and the opening (SW-033, KI-387)', () => {
  it("gives production's channel the flair as v7 and the opening as v8 in one deploy; the earlier versions and what is pinned to them are untouched, and a pitch from now on reads v8", async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await asProductionBeforeTheOpening(storage);
    // A project pinned to v6 before the deploy (an episode's frame already pitched).
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    expect(await resolveChannelConfig(db, pinned.id)).toMatchObject({ guide: { version: 6 } });
    const before = await counts();

    const r = await seed(storage);
    // Two versions, one for each decision, in this order: the flair (SOUND-2) as v7, then the opening (SW-033) as v8.
    expect(r).toMatchObject({ created: false, look: null, narrator: null, sfx: null, scenes: null, sfxFlair: { version: 7, sfx: SAY_WHAT_SFX_FLAIR }, opening: { version: 8 } });
    expect(r.opening!.format.parts.slice(0, 2)).toEqual(FLASH_PARTS);
    expect(r.notes).toEqual([gaveFlair(7), gaveOpening(8)]);
    expect(await counts()).toEqual({ ...before, guides: before.guides + 2 });
    const guides = await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
    expect(guides.slice(0, 6)).toEqual(was);
    expect(guides.map(openingOf)).toEqual([...was.map(() => TEASER_PARTS), TEASER_PARTS, FLASH_PARTS]);
    expect(guides.map(sfxOf)).toEqual([undefined, undefined, undefined, SAY_WHAT_SFX_V1, SAY_WHAT_SFX_V1, SAY_WHAT_SFX_V1, SAY_WHAT_SFX_FLAIR, SAY_WHAT_SFX_FLAIR]);
    expect(guides[7]).toMatchObject({ version: 8, createdBy: 'seed', basedOnId: guides[6]!.id, note: OPENING_VERSION_NOTE });
    // v8 is v7 with the anthology's opening: every other part, format and field as v7 has it.
    const v7 = JSON.parse(JSON.stringify(guides[6]!.profile)) as StoredFormats;
    const anthology = v7.editorial.formats.find((f) => f.key === 'ANTHOLOGY')!;
    expect(JSON.parse(JSON.stringify(guides[7]!.profile))).toEqual({
      ...v7,
      editorial: { ...v7.editorial, formats: v7.editorial.formats.map((f) => (f.key === 'ANTHOLOGY' ? { ...anthology, parts: [...FLASH_PARTS, ...anthology.parts.slice(2)] } : f)) },
    });
    expect(anthology.parts.slice(2).map((p) => p.part)).toEqual(['STORY', 'TRANSITION', 'CONCLUSION']);
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(guides[7]![k], k).toEqual(guides[6]![k]);
    // The channel's profile is still one setChannelProfile accepts as it is.
    const now = await getEffectiveGuide(db, channelId);
    expect(await setChannelProfile(db, 'say-what', { profile: now.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });

    // What a pitch reads (EpisodeService.pitch: channelConfigById, the newest version, its anthology format): v8, the title flash.
    const pitched = await channelConfigById(db, channelId);
    expect(pitched.guide?.version).toBe(8);
    const format = formatOf(pitched.profile, 'ANTHOLOGY');
    expect(openingStyleOf(format)).toBe('TITLE_FLASH');
    expect(format.parts.slice(0, 2)).toEqual([SAY_WHAT_OPENING.coldOpen, SAY_WHAT_OPENING.intro]);
    // Pinned to v6: the teaser; a project put in the channel now: v8.
    const kept = await resolveChannelConfig(db, pinned.id);
    expect(kept).toMatchObject({ pinned: true, guide: { version: 6 } });
    expect(openingStyleOf(formatOf(kept.profile, 'ANTHOLOGY'))).toBe('TEASER');
    const later = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Tulip Mania, with a title flash' }, 'test');
    await setProjectChannel(db, later.id, 'say-what');
    expect(await resolveChannelConfig(db, later.id)).toMatchObject({ guide: { version: 8 } });

    // Once: every later deploy writes nothing.
    const after = await counts();
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ sfxFlair: null, opening: null, notes: [] });
    expect(await counts()).toEqual(after);
  });

  it('a channel that has had its flair already gets the opening alone, as the next version', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionAtV6(storage);
    expect((await seed(storage)).sfxFlair).toMatchObject({ version: 7 });
    await setStoredOpening(channelId, TEASER_PARTS);
    const r = await seed(storage);
    expect(r).toMatchObject({ sfxFlair: null, opening: { version: 8 } });
    expect(r.notes).toEqual([gaveOpening(8)]);
  });

  it('does it once: a title flash a person takes out afterwards stays out', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionBeforeTheOpening(storage);
    expect((await seed(storage)).opening).toMatchObject({ version: 8 });
    const v8 = await getEffectiveGuide(db, channelId);
    const formats = v8.content.profile.editorial.formats.map((f) => (f.key === 'ANTHOLOGY' ? { ...f, parts: f.parts.map((p) => (p.part === 'COLD_OPEN' ? { part: 'COLD_OPEN' as const, seconds: { min: 30, max: 60 } } : p.part === 'INTRO' ? { part: 'INTRO' as const, seconds: { min: 20, max: 40 } } : p)) } : f));
    expect((await setChannelProfile(db, 'say-what', { profile: { ...v8.content.profile, editorial: { ...v8.content.profile.editorial, formats } } }, 'editor')).guide.version).toBe(9);
    const before = await counts();
    expect(await seed(storage)).toMatchObject({ opening: null, notes: [] });
    expect(await counts()).toEqual(before);
    expect(openingStyleOf(formatOf((await getEffectiveGuide(db, channelId)).content.profile, 'ANTHOLOGY'))).toBe('TEASER');
  });

  it("leaves a person's own opening as it is, and says so in the deploy log", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await asProductionAtV6(storage);
    await setStoredOpening(channelId, [{ part: 'COLD_OPEN', seconds: { min: 20, max: 40 } }, TEASER_PARTS[1]!]);
    const before = await counts();
    const r = await seed(storage);
    expect(r).toMatchObject({ sfxFlair: { version: 7 }, opening: null });
    expect(r.notes).toEqual([
      gaveFlair(7),
      "The channel's anthology opening in guide v7 is not the one the seed gave (a 30–60 s teaser and a 20–40 s intro), a person's change: the title flash (SW-033) is theirs to set, and is left as it is",
    ]);
    expect(await counts()).toEqual({ ...before, guides: before.guides + 1 });
  });

  it('a channel made from now on has the opening from its version 1, and no opening version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, opening: null, notes: [] });
    const guides = await db.channelStyleGuide.findMany({ where: { channelId: r.channelId }, orderBy: { version: 'asc' } });
    expect(guides.map(openingOf)).toEqual(guides.map(() => FLASH_PARTS));
  });

  it('leaves a channel a person made with the teaser as they made it', async () => {
    const made = await personMade();
    await setStoredOpening(made.channelId, TEASER_PARTS);
    const r = await seed();
    expect(r).toMatchObject({ channelId: made.channelId, opening: null });
    expect(await db.channelStyleGuide.count({ where: { channelId: made.channelId } })).toBe(1);
  });

  it('two deploys at once give one version of each', async () => {
    const storage = new MockStorageProvider();
    await asProductionBeforeTheOpening(storage);
    const before = await counts();
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.opening)).toHaveLength(1);
    expect(runs.filter((r) => r.sfxFlair)).toHaveLength(1);
    expect(await counts()).toEqual({ ...before, guides: before.guides + 2 });
  });
});
