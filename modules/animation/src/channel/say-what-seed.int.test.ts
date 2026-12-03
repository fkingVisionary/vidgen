import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  BRAND_REGISTRY,
  SAY_WHAT_BRAND_FILES,
  SAY_WHAT_CHANNEL,
  SAY_WHAT_PRESENTER,
  SAY_WHAT_PROFILE,
  SAY_WHAT_STYLE_PACK,
  SAY_WHAT_VOICE,
  brandAssetKey,
  brandRole,
  channelBrandAssets,
  presenterMascotAssets,
  resolveChannelConfig,
  sayWhatGuide,
  sayWhatProfile,
} from '@docengine/channel';
import { HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_PROFILE, NewChannelProfile, PresenterMascotFiles, VoiceProfileOrigin, readProfileConfig } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, MockStorageProvider, createProviders, type PutOptions } from '@docengine/providers';
import { libraryDefault } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { isImportedVectorMaster } from '../cast/import.ts';
import { brandRoot, seedSayWhat } from './say-what-seed.ts';
import { seedAnimationLibrary } from './seed.ts';
import { createChannel, getEffectiveGuide, setChannelProfile, setProjectChannel } from './service.ts';

/**
 * The Say What? seed against a real database with MOCK storage (in memory):
 * what a fresh deploy makes, what a second deploy leaves alone, what it fills
 * in, what it refuses, and that History & Economics is untouched. The voice
 * family is made from the provider's settings descriptors; no provider is
 * called.
 */

const db = useTestDatabase();
/** The deployment's voice defaults (a placeholder model: nothing is called). */
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };
const ROOT = brandRoot();
const fileSha = (path: string) => createHash('sha256').update(readFileSync(`${ROOT}/${path}`)).digest('hex');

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

/** Storage that fails after `ok` writes (a deploy that loses its storage half way). */
class FailingStorage extends MockStorageProvider {
  writes = 0;
  constructor(private readonly ok: number) {
    super();
  }
  override async put(key: string, body: Uint8Array | string, opts: PutOptions) {
    if (++this.writes > this.ok) throw new Error('storage is unreachable');
    return super.put(key, body, opts);
  }
}

describe('seedSayWhat on an empty database', () => {
  it('creates the channel at guide v1 and L0 with its voice bound, its look, its brand files registered and its presenter imported', async () => {
    const storage = new MockStorageProvider();
    const r = await seedSayWhat(db, storage, { voice: VOICE });
    expect(r).toMatchObject({ created: true, uploaded: SAY_WHAT_BRAND_FILES.length, registered: SAY_WHAT_BRAND_FILES.length, voiceFamilyCreated: true, presenterImported: true, notes: [] });

    // The channel: guide version 1, autonomy L0, its own voice bound.
    const channel = await db.channel.findUniqueOrThrow({ where: { slug: 'say-what' } });
    expect(channel).toMatchObject({ id: r.channelId, name: 'Say What?', niche: SAY_WHAT_CHANNEL.niche, autonomyLevel: 'L0', voiceProfileFamilyId: r.voiceFamilyId });
    const guides = await db.channelStyleGuide.findMany({ where: { channelId: channel.id } });
    expect(guides).toHaveLength(1);
    expect(guides[0]).toMatchObject({ version: 1, note: 'first version', createdBy: 'seed', scriptStyle: 'CURIOSITY_DOCUMENTARY' });
    const guide = await getEffectiveGuide(db, 'say-what');
    expect(guide.content.visualStyle).toEqual(SAY_WHAT_STYLE_PACK);

    // The brand registry: every approved file, as the channel's own library asset, with its provenance and checksum.
    const registry = await channelBrandAssets(db, channel.id);
    expect(registry.size).toBe(SAY_WHAT_BRAND_FILES.length);
    expect(await db.mediaAsset.count({ where: { channelId: channel.id, projectId: null } })).toBe(SAY_WHAT_BRAND_FILES.length);
    for (const f of SAY_WHAT_BRAND_FILES) {
      const a = registry.get(f.role)!;
      const row = await db.mediaAsset.findUniqueOrThrow({ where: { id: a.assetId } });
      const sha = fileSha(f.path);
      expect(row).toMatchObject({ channelId: channel.id, projectId: null, kind: f.kind, mimeType: f.mimeType, checksumSha256: sha, sizeBytes: BigInt(readFileSync(`${ROOT}/${f.path}`).byteLength), provider: 'brand' });
      expect(createHash('sha256').update(await storage.get(row.storageKey)).digest('hex')).toBe(sha);
      expect(row.metadata).toMatchObject({ registry: BRAND_REGISTRY, role: f.role, brandSet: 'say-what', version: 1, licence: f.licence, source: f.path, approval: f.approval });
      if (f.kind === 'VECTOR') expect(row.width! * row.height!).toBeGreaterThan(0);
      if (f.licenceFile) expect(row.metadata).toMatchObject({ licenceFile: { path: f.licenceFile, sha256: fileSha(f.licenceFile) } });
    }
    // The mouths are registered awaiting the owner's approval; nothing else is.
    expect([...registry.values()].filter((a) => a.awaitingApproval).map((a) => a.role)).toEqual(SAY_WHAT_BRAND_FILES.filter((f) => f.role.startsWith('mascot.mouth.')).map((f) => f.role));
    expect((await db.mediaAsset.findUniqueOrThrow({ where: { id: registry.get('mascot.mouth.default_open')!.assetId } })).metadata).toMatchObject({ approval: 'awaiting-owner' });
    expect((await db.mediaAsset.findUniqueOrThrow({ where: { id: registry.get('mascot.master')!.assetId } })).metadata).toMatchObject({ approval: 'approved', approvedBy: 'SW-013 (2026-12-03)', castImport: 'vector-master', viewBox: '0 0 1000 1400' });

    // The profile is the canonical one, naming each stored asset and the illustrated look's family.
    const ids = new Map([...registry.values()].map((a) => [a.role, a.assetId]));
    expect(guide.content.profile).toEqual(NewChannelProfile.parse(sayWhatProfile({ assets: ids, visualProfileFamilyId: r.visualProfileFamilyId })));
    for (const a of guide.content.profile.brand.assets) expect(a.assetId).toBe(ids.get(SAY_WHAT_BRAND_FILES.find((f) => brandAssetKey(f.role) === a.key)!.role));
    // The look: the storyboard library's illustrated preset (KI-54), never the library default.
    const visual = await db.visualProfileFamily.findUniqueOrThrow({ where: { id: r.visualProfileFamilyId }, include: { versions: true } });
    expect(visual).toMatchObject({ name: 'Illustrated Documentary', isDefault: false, archivedAt: null });
    expect(visual.versions.map((v) => [v.version, v.origin])).toEqual([[1, { kind: 'PRESET', preset: 'illustrated-documentary' }]]);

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
    const presenter = await db.castCharacter.findUniqueOrThrow({ where: { channelId_key: { channelId: channel.id, key: SAY_WHAT_PRESENTER.castKey } }, include: { baseAsset: true } });
    expect(presenter).toMatchObject({ role: 'presenter', status: 'APPROVED', baseAssetId: registry.get('mascot.master')!.assetId, baseOriginalAssetId: registry.get('mascot.master')!.assetId, styleGuideId: guide.guideId, seed: 0, providerCallId: null, bbox: { x: 0, y: 0, width: 1000, height: 1400 } });
    expect(isImportedVectorMaster(presenter, channel.id)).toBe(true);
    expect(await db.castPose.count()).toBe(0);
    // setChannelProfile's checks hold for the seeded profile, with nothing pending.
    expect(await setChannelProfile(db, 'say-what', { profile: guide.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });

    // A project put in the channel reads the profile.
    const project = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, project.id, 'say-what');
    const resolved = await resolveChannelConfig(db, project.id);
    expect(resolved).toMatchObject({ pinned: true, guide: { version: 1 }, format: { key: 'ANTHOLOGY' }, channel: { slug: 'say-what', autonomyLevel: 'L0', voiceProfileFamilyId: r.voiceFamilyId } });
    expect(resolved.profile).toEqual(guide.content.profile);
  });

  it("resolves every file of the presenter's vector set from the registry by role", async () => {
    const r = await seedSayWhat(db, new MockStorageProvider(), { voice: VOICE });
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
    expect(files.mouths.skeptical_open).toEqual({ assetId: registry.get('mascot.mouth.skeptical_open')!.assetId, storageKey: registry.get('mascot.mouth.skeptical_open')!.storageKey, awaitingApproval: true });
    // Only the talking mouths await the owner's approval: the rig can tell, with no lookup of its own.
    expect(Object.values(files.mouths).every((m) => m.awaitingApproval)).toBe(true);
    expect([files.master, ...Object.values(files.heads), ...Object.values(files.poses)].some((f) => f.awaitingApproval)).toBe(false);
    expect(keys.poses.reading_question).toMatch(/^library\/brand\/say-what\/v1\/mascot\.pose\.reading_question\.[0-9a-f]{16}\.svg$/);
    // A registry without one of them names what is missing.
    const partial = new Map(registry);
    partial.delete('mascot.head.skeptical');
    partial.delete('mascot.mouth.thinking_half');
    expect(() => presenterMascotAssets(partial)).toThrow("The brand registry lacks 2 file(s) of the presenter's vector set: mascot.head.skeptical, mascot.mouth.thinking_half");
  });
});

describe('seedSayWhat again (every deploy)', () => {
  it('creates nothing new, and a guide version, the autonomy level and the voice choice a person made after it survive', async () => {
    const storage = new MockStorageProvider();
    const first = await seedSayWhat(db, storage, { voice: VOICE });
    const seeded = await counts();
    const again = await seedSayWhat(db, storage, { voice: VOICE });
    expect(again).toEqual({ ...first, created: false, uploaded: 0, registered: 0, voiceFamilyCreated: false, presenterImported: false, notes: [] });
    expect(await counts()).toEqual(seeded);
    // A stored copy lost from storage is stored again under its key; its row is left as it is.
    const lost = (await channelBrandAssets(db, first.channelId)).get('mascot.head.thinking')!;
    await storage.delete(lost.storageKey);
    const healed = await seedSayWhat(db, storage, { voice: VOICE });
    expect(healed).toMatchObject({ created: false, uploaded: 1, registered: 0, notes: ['1 registered brand file(s) were missing from storage and were stored again under their keys'] });
    expect(createHash('sha256').update(await storage.get(lost.storageKey)).digest('hex')).toBe(lost.checksumSha256);
    expect(await counts()).toEqual(seeded);

    // A person writes a new guide version (a profile edit and a rule), raises the autonomy and unbinds the voice.
    const v1 = await getEffectiveGuide(db, 'say-what');
    const edited = { ...v1.content.profile, thumbnail: { ...v1.content.profile.thumbnail, maxWords: 3 } };
    expect((await setChannelProfile(db, 'say-what', { profile: edited }, 'editor')).guide.version).toBe(2);
    await db.channel.update({ where: { id: first.channelId }, data: { autonomyLevel: 'L2', voiceProfileFamilyId: null } });
    const before = await db.channelStyleGuide.findMany({ where: { channelId: first.channelId }, orderBy: { version: 'asc' } });
    const third = await seedSayWhat(db, storage, { voice: VOICE });
    expect(third).toMatchObject({ created: false, registered: 0, voiceFamilyCreated: false, voiceFamilyId: null, presenterImported: false });
    expect(third.notes).toEqual([`The channel has no voice bound; its family "Say What? presenter" exists, so a person unbound it: left as it is`]);
    // Untouched: the versions (v2 the newest, as the person wrote it), the autonomy level, the voice left unbound.
    expect(await db.channelStyleGuide.findMany({ where: { channelId: first.channelId }, orderBy: { version: 'asc' } })).toEqual(before);
    expect((await getEffectiveGuide(db, 'say-what')).content.profile.thumbnail.maxWords).toBe(3);
    expect(await db.channel.findUniqueOrThrow({ where: { id: first.channelId } })).toMatchObject({ autonomyLevel: 'L2', voiceProfileFamilyId: null });
    expect(await counts()).toEqual({ ...seeded, guides: seeded.guides + 1 });
  });

  it("fills in only what is missing on a channel a person made: the brand files, its voice, its presenter; never its profile", async () => {
    const made = await createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide() }, 'editor');
    await db.channel.update({ where: { id: made.channelId }, data: { autonomyLevel: 'L1' } });
    const r = await seedSayWhat(db, new MockStorageProvider(), { voice: VOICE });
    expect(r).toMatchObject({ channelId: made.channelId, created: false, registered: SAY_WHAT_BRAND_FILES.length, voiceFamilyCreated: true, presenterImported: true });
    expect(r.notes).toEqual([`${SAY_WHAT_BRAND_FILES.length} brand file(s) registered (${SAY_WHAT_BRAND_FILES.map((f) => f.role).join(', ')}); the channel's profile is a person's, so it names them only once they set it`]);
    const guide = await getEffectiveGuide(db, 'say-what');
    expect(guide).toMatchObject({ version: 1, guideId: made.guideId });
    expect(guide.content.profile).toEqual(NewChannelProfile.parse(SAY_WHAT_PROFILE));
    expect(await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).toMatchObject({ autonomyLevel: 'L1', voiceProfileFamilyId: r.voiceFamilyId });
    expect(await db.castCharacter.findUniqueOrThrow({ where: { channelId_key: { channelId: made.channelId, key: SAY_WHAT_PRESENTER.castKey } } })).toMatchObject({ styleGuideId: made.guideId, status: 'APPROVED' });
  });

  it('two deploys at once on an empty database: one creates the channel, the other finds it; nothing is made twice', async () => {
    const storage = new MockStorageProvider();
    const [a, b] = await Promise.all([seedSayWhat(db, storage, { voice: VOICE }), seedSayWhat(db, storage, { voice: VOICE })]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(b.channelId).toBe(a.channelId);
    expect(await counts()).toEqual({ channels: 1, guides: 1, assets: SAY_WHAT_BRAND_FILES.length, voiceFamilies: 1, voiceVersions: 1, visualFamilies: 1, visualVersions: 1, cast: 1 });
  });

  it("two deploys at once on a channel a person made: its brand files, its voice family and its presenter, each filled in once", async () => {
    const made = await createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide() }, 'editor');
    const storage = new MockStorageProvider();
    const runs = await Promise.all([seedSayWhat(db, storage, { voice: VOICE }), seedSayWhat(db, storage, { voice: VOICE })]);
    // The one that took the channel's lock first fills everything in; the other finds it done.
    expect(runs.map((r) => r.registered).sort((x, y) => x - y)).toEqual([0, SAY_WHAT_BRAND_FILES.length]);
    expect(runs.filter((r) => r.voiceFamilyCreated)).toHaveLength(1);
    expect(runs.filter((r) => r.presenterImported)).toHaveLength(1);
    expect(runs[0]!.voiceFamilyId).toBe(runs[1]!.voiceFamilyId);
    expect(await counts()).toEqual({ channels: 1, guides: 1, assets: SAY_WHAT_BRAND_FILES.length, voiceFamilies: 1, voiceVersions: 1, visualFamilies: 1, visualVersions: 1, cast: 1 });
    expect(await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).toMatchObject({ voiceProfileFamilyId: runs[0]!.voiceFamilyId });
  });

  it('refuses loudly and leaves nothing half-written; a retry reuses what reached storage', async () => {
    // Storage lost half way: nothing in the database.
    const storage = new FailingStorage(10);
    await expect(seedSayWhat(db, storage, { voice: VOICE })).rejects.toThrow('storage is unreachable');
    const empty = { channels: 0, guides: 0, assets: 0, voiceFamilies: 0, voiceVersions: 0, visualFamilies: 0, visualVersions: 0, cast: 0 };
    expect(await counts()).toEqual(empty);

    // A write refused inside the transaction (a storage key already taken): every row of it rolled back.
    const he = await seedAnimationLibrary(db);
    const master = SAY_WHAT_BRAND_FILES.find((f) => f.role === 'font.montserrat-italic-100-900')!;
    const taken = await db.mediaAsset.create({ data: { channelId: he.channelId, kind: 'FONT', mimeType: 'font/ttf', storageKey: `library/brand/say-what/v1/${master.role}.${fileSha(master.path).slice(0, 16)}.ttf` } });
    const working = new MockStorageProvider();
    await expect(seedSayWhat(db, working, { voice: VOICE })).rejects.toThrow();
    expect(await db.channel.findUnique({ where: { slug: 'say-what' } })).toBeNull();
    expect(await counts()).toEqual({ ...empty, channels: 1, guides: 1, assets: 1 });

    // The retry finds every file stored by the failed run and uploads nothing again.
    await db.mediaAsset.delete({ where: { id: taken.id } });
    const retried = await seedSayWhat(db, working, { voice: VOICE });
    expect(retried).toMatchObject({ created: true, uploaded: 0, registered: SAY_WHAT_BRAND_FILES.length });
  });
});

describe("History & Economics beside Say What?", () => {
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

    const sw = await seedSayWhat(db, storage, { voice: VOICE });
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
 * its status.
 */
describe("the presenter's readiness (setChannelProfile)", () => {
  it('counts only the presenter imported from its vector master: a painted row under its key does not', async () => {
    const made = await createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide() }, 'editor');
    const png = await db.mediaAsset.create({ data: { channelId: made.channelId, kind: 'IMAGE', storageKey: `test/${randomUUID()}.png`, mimeType: 'image/png' } });
    const painted = await db.castCharacter.create({
      data: { channelId: made.channelId, key: SAY_WHAT_PRESENTER.castKey, name: SAY_WHAT_PRESENTER.name, description: 'painted before painting the presenter was refused', role: 'host', basis: 'FICTION', likenessRule: 'Invented character', styleGuideId: made.guideId, prompt: 'a retro television presenter', seed: 7, baseAssetId: png.id, baseOriginalAssetId: png.id, bbox: { x: 0, y: 0, width: 10, height: 10 }, status: 'APPROVED' },
    });
    const set = (maxWords: number) => setChannelProfile(db, 'say-what', { profile: { ...SAY_WHAT_PROFILE, thumbnail: { ...SAY_WHAT_PROFILE.thumbnail, maxWords } } }, 'editor');
    const paintedPending = `the presenter The Say What? presenter (say-what-presenter) is not in the say-what cast library yet: the row under its key was painted, and only the item imported from its vector master counts`;
    expect((await set(3)).pending).toEqual([paintedPending]);
    // Rejected, a painted row is still not the presenter: pending, not refused.
    await db.castCharacter.update({ where: { id: painted.id }, data: { status: 'REJECTED' } });
    expect((await set(2)).pending).toEqual([paintedPending]);

    // The seed leaves the painted row to the person (and says so), filling in the rest.
    const storage = new MockStorageProvider();
    const seeded = await seedSayWhat(db, storage, { voice: VOICE });
    expect(seeded).toMatchObject({ created: false, presenterImported: false });
    expect(seeded.notes).toContain(`The presenter's key say-what-presenter is held by a painted row (REJECTED): it does not count as the presenter (KI-57), and it is a person's to retire`);
    expect(seeded.notes).toContain(`Pending: ${paintedPending}`);
    // Once the person removes it, the next deploy imports the master, and it counts.
    await db.castCharacter.delete({ where: { id: painted.id } });
    expect(await seedSayWhat(db, storage, { voice: VOICE })).toMatchObject({ presenterImported: true, notes: [] });
    expect((await set(1)).pending).toEqual([]);
    // An imported master a person rejected is refused, as before.
    await db.castCharacter.update({ where: { channelId_key: { channelId: made.channelId, key: SAY_WHAT_PRESENTER.castKey } }, data: { status: 'REJECTED' } });
    await expect(set(4)).rejects.toThrow('The presenter say-what-presenter was rejected in the say-what cast library');
  });
});
