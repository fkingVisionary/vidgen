import { SAY_WHAT_APPROVED_COSTUMES, SAY_WHAT_CHANNEL, SAY_WHAT_COSTUME_FILES, SAY_WHAT_COSTUMES_APPROVAL, brandRole, costumeLibrary, decideCostume, SAY_WHAT_THUMBNAIL_LAYOUTS, SAY_WHAT_THUMBNAIL_LAYOUTS_V1, channelBrandAssets, resolveChannelConfig, sayWhatGuide } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { SAY_WHAT_THUMBNAILS_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, setChannelProfile, setProjectChannel } from './service.ts';

/**
 * The seed's thumbnails step (THUMB-1, SW-035) against a real database with MOCK storage: a channel the seed made, whose
 * newest guide version still has the layouts the seed first gave it, gets the owner's thumbnails once, as one new
 * version; a person's own layouts and a person's channel are left alone; the costumes are registered awaiting the
 * owner's approval. Nothing is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

const layoutsOf = (g: { profile: unknown }) => (g.profile as { thumbnail?: { layouts?: string[] } }).thumbnail?.layouts;
const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
/** Every stored version's thumbnail layouts set to the given ones (as production's channel was stored before SW-035). */
async function setStoredLayouts(channelId: string, layouts: readonly string[]) {
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    const profile = g.profile as { thumbnail: object };
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...profile, thumbnail: { ...profile.thumbnail, layouts } } as Prisma.InputJsonValue } });
  }
}
const gave = (version: number) =>
  `Gave the channel its thumbnails as guide v${version} (the owner's drafts of 2026-12-06, SW-035: banner-scene, big-reaction, subject-dominant); its earlier versions are unchanged, so a project pinned to one keeps its thumbnails`;

/** Production before SW-035: a channel the seed made, every version with the three layouts the seed first gave it. */
async function beforeTheThumbnails(storage: StorageProvider) {
  const { channelId } = await seed(storage);
  await setStoredLayouts(channelId, SAY_WHAT_THUMBNAIL_LAYOUTS_V1);
  const guides = await guidesOf(channelId);
  expect(guides.map(layoutsOf).every((l) => l?.join() === SAY_WHAT_THUMBNAIL_LAYOUTS_V1.join())).toBe(true);
  return { channelId, guides };
}

describe('seedSayWhat and the thumbnails (SW-035)', () => {
  it('gives a seeded channel the thumbnails once, as a new version on top of its newest; the earlier versions and what is pinned to them are untouched', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheThumbnails(storage);
    const newest = was.at(-1)!;
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, thumbnails: { version: newest.version + 1, layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS] } });
    expect(r.notes).toEqual([gave(newest.version + 1)]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: newest.version + 1, createdBy: 'seed', basedOnId: newest.id, note: expect.stringMatching(new RegExp(`^${SAY_WHAT_THUMBNAILS_NOTE}: the thumbnails drawn as the owner's drafts`)) });
    // The newest version's content with the new layouts: nothing else changes, the other thumbnail settings included.
    const before = newest.profile as { thumbnail: object };
    expect(JSON.parse(JSON.stringify(made.profile))).toEqual({ ...before, thumbnail: { ...before.thumbnail, layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS] } });
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(made[k], k).toEqual(newest[k]);

    // Pinned: the layouts before; a project put in the channel now: the new ones.
    expect(await resolveChannelConfig(db, pinned.id)).toMatchObject({ pinned: true, guide: { version: newest.version }, profile: { thumbnail: { layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS_V1] } } });
    const later = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Tulip Mania, in a banner' }, 'test');
    await setProjectChannel(db, later.id, 'say-what');
    expect(await resolveChannelConfig(db, later.id)).toMatchObject({ guide: { version: made.version }, profile: { thumbnail: { layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS] } } });

    // Once: a person putting the old layouts back keeps them, deploy after deploy.
    const now = await getEffectiveGuide(db, channelId);
    const theirs = await setChannelProfile(db, 'say-what', { profile: { ...now.content.profile, thumbnail: { ...now.content.profile.thumbnail, layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS_V1] } } }, 'editor');
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ thumbnails: null, notes: [] });
    expect((await guidesOf(channelId)).at(-1)!.version).toBe(theirs.guide.version);
  });

  it("keeps a person's other thumbnail settings when it gives the layouts", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheThumbnails(storage);
    // The words a person changed: the layouts are still the seed's, so they are given; the words stay theirs.
    for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
      const p = g.profile as { thumbnail: object };
      await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...p, thumbnail: { ...p.thumbnail, maxWords: 3 } } as Prisma.InputJsonValue } });
    }
    expect((await seed(storage)).thumbnails).toMatchObject({ layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS] });
    expect((await getEffectiveGuide(db, channelId)).content.profile.thumbnail).toMatchObject({ maxWords: 3, layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS] });
  });

  it("leaves a person's own layouts as they are", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheThumbnails(storage);
    await setStoredLayouts(channelId, ['subject-dominant', 'character-side']);
    const versions = (await guidesOf(channelId)).length;
    expect(await seed(storage)).toMatchObject({ thumbnails: null, notes: [] });
    expect(await guidesOf(channelId)).toHaveLength(versions);
  });

  it('leaves a channel a person made as it is', async () => {
    const made = await createChannel(db, { ...SAY_WHAT_CHANNEL, guide: sayWhatGuide() }, 'editor');
    await setStoredLayouts(made.channelId, SAY_WHAT_THUMBNAIL_LAYOUTS_V1);
    const versions = (await guidesOf(made.channelId)).length;
    const r = await seed();
    expect(r).toMatchObject({ channelId: made.channelId, thumbnails: null });
    expect(await guidesOf(made.channelId)).toHaveLength(versions);
    expect(layoutsOf((await guidesOf(made.channelId)).at(-1)!)).toEqual([...SAY_WHAT_THUMBNAIL_LAYOUTS_V1]);
  });

  it('a channel made from now on has the thumbnails from its version 1, and its costumes registered (THUMB-1\'s approved, the rest awaiting the owner), once', async () => {
    const storage = new MockStorageProvider();
    const r = await seed(storage);
    expect(r).toMatchObject({ created: true, thumbnails: null, notes: [] });
    const [v1] = await guidesOf(r.channelId);
    expect(layoutsOf(v1!)).toEqual([...SAY_WHAT_THUMBNAIL_LAYOUTS]);
    const registry = await channelBrandAssets(db, r.channelId);
    for (const f of SAY_WHAT_COSTUME_FILES) {
      expect(registry.get(f.role), f.role).toMatchObject({ kind: 'VECTOR', mimeType: 'image/svg+xml', source: f.path, awaitingApproval: f.approval === 'awaiting-owner' });
      expect(await storage.head(registry.get(f.role)!.storageKey), f.role).not.toBeNull();
    }
    const assets = await db.mediaAsset.count();
    expect(await seed(storage)).toMatchObject({ created: false, thumbnails: null, notes: [] });
    expect(await db.mediaAsset.count()).toBe(assets);
  });

  it("records the owner's approval of THUMB-1's eight costumes on rows a deploy registered awaiting, once, touching nothing else", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await seed(storage);
    // Production after 5c99183: every costume registered awaiting the owner; and one THUMB-1 costume the owner since removed.
    const rows = await db.mediaAsset.findMany({ where: { channelId, metadata: { path: ['registry'], equals: 'brand' } } });
    for (const row of rows) {
      const m = row.metadata as Record<string, unknown>;
      if (typeof m.role === 'string' && m.role.startsWith('costume.')) {
        const { approvedBy: _a, ownerWords: _w, ...rest } = m;
        await db.mediaAsset.update({ where: { id: row.id }, data: { metadata: { ...rest, approval: 'awaiting-owner' } as Prisma.InputJsonValue } });
      }
    }
    await decideCostume(db, channelId, 'top-hat', 'remove', 'owner');
    const before = await db.mediaAsset.findMany({ where: { channelId }, orderBy: { id: 'asc' } });
    const r = await seed(storage);
    const approved = SAY_WHAT_APPROVED_COSTUMES.filter((c) => c !== 'top-hat');
    expect(r.notes).toEqual([`Recorded the owner's approval of ${approved.length} costume(s) (SW-035 (2026-12-06), "${SAY_WHAT_COSTUMES_APPROVAL.words}"): ${approved.join(', ')}`]);
    const library = await costumeLibrary(db, channelId);
    for (const e of library) expect(e.status, e.key).toBe(e.key === 'top-hat' ? 'removed' : (approved as string[]).includes(e.key) ? 'approved' : 'awaiting-owner');
    const after = await db.mediaAsset.findMany({ where: { channelId }, orderBy: { id: 'asc' } });
    expect(after).toHaveLength(before.length);
    for (const [i, row] of after.entries()) {
      const was = before[i]!;
      const role = (row.metadata as { role?: string }).role ?? '';
      if (!approved.some((c) => brandRole.costume(c) === role)) expect(row, role).toEqual(was);
      else {
        expect(row.metadata).toMatchObject({ approval: 'approved', approvedBy: 'SW-035 (2026-12-06)', ownerWords: SAY_WHAT_COSTUMES_APPROVAL.words });
        expect({ ...row, metadata: null }).toEqual({ ...was, metadata: null });
      }
    }
    // Once: the next deploy changes nothing.
    const again = await seed(storage);
    expect(again.notes).toEqual([]);
    expect(await db.mediaAsset.findMany({ where: { channelId }, orderBy: { id: 'asc' } })).toEqual(after);
  });
});
