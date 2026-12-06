import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_PROFILE, resolveChannelConfig, sayWhatGuide } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { renderLookOf } from '../stage/spec.ts';
import { SAY_WHAT_CAPTIONS_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, projectGuide, reviseGuide, setProjectChannel } from './service.ts';

/**
 * The seed's caption look step (CAPS-1, SW-041) against a real database with MOCK storage. A channel the seed made,
 * none of whose versions has a caption look (production before SW-041), gets the one look once, as one new version on
 * top of its newest; the earlier versions, and what is pinned to them, are untouched. A person's channel, a channel
 * made with the look and a look a person took off are left as they are; two deploys at once make one version. Nothing
 * is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

type StoredProfile = { visual: { captionLook?: unknown } };
const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
const lookOf = (g: { profile: unknown }) => (g.profile as StoredProfile).visual.captionLook;
const withoutLook = (p: unknown) => {
  const x = structuredClone(p) as StoredProfile;
  delete x.visual.captionLook;
  return x;
};

/** Production before SW-041: a channel the seed made, no version with a caption look. */
async function beforeTheLook(storage: StorageProvider) {
  const { channelId } = await seed(storage);
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: withoutLook(g.profile) as Prisma.InputJsonValue } });
  }
  const guides = await guidesOf(channelId);
  expect(guides.every((g) => lookOf(g) === undefined)).toBe(true);
  return { channelId, guides };
}

describe('seedSayWhat and the caption look (SW-041)', () => {
  it('gives a seeded channel the look once, as a new version on top of its newest; the earlier versions and what is pinned to them are untouched', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheLook(storage);
    const newest = was.at(-1)!;
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    const pinnedTo = (await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId;
    expect(pinnedTo).toBe(newest.id);

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, captions: { version: newest.version + 1, look: SAY_WHAT_CAPTION_LOOK } });
    expect(r.notes.filter((n) => n.includes('caption look'))).toEqual([
      `Gave the channel its caption look as guide v${newest.version + 1} (SW-041: Montserrat ExtraBold, white with the spoken word yellow, outlined, no box, two short lines in a fixed band); its earlier versions are unchanged, so a project pinned to one keeps its captions as they were, and every render and episode made on it from now on draws the look`,
    ]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: newest.version + 1, basedOnId: newest.id, createdBy: 'seed' });
    expect(made.note).toMatch(new RegExp(`^${SAY_WHAT_CAPTIONS_NOTE}: one caption look`));
    expect(lookOf(made)).toEqual(SAY_WHAT_CAPTION_LOOK);
    // Everything else of the newest version is kept.
    expect(withoutLook(made.profile)).toEqual(withoutLook(newest.profile));
    expect(made.rules).toEqual(newest.rules);
    expect(made.visualStyle).toEqual(newest.visualStyle);
    expect(made.captionStyle).toEqual(newest.captionStyle);
    // The pinned project keeps its captions as they were (the subtitle box); the newest guide draws the look.
    expect((await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId).toBe(pinnedTo);
    expect((await resolveChannelConfig(db, pinned.id)).profile.visual.captionLook).toBeUndefined();
    const before = renderLookOf((await projectGuide(db, pinned.id))!.content);
    expect(before.captions).toBe('subtitle');
    expect(before).not.toHaveProperty('captionLook');
    const now = renderLookOf((await getEffectiveGuide(db, channelId)).content);
    expect(now).toMatchObject({ captions: 'bold', captionLook: SAY_WHAT_CAPTION_LOOK });

    // Once: the next deploy makes nothing.
    const again = await seed(storage);
    expect(again.captions).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(guides.length);
  });

  it('two deploys at once make one version', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheLook(storage);
    const [a, b] = await Promise.all([seed(storage), seed(storage)]);
    expect([a.captions, b.captions].filter(Boolean)).toHaveLength(1);
    const guides = await guidesOf(channelId);
    expect(guides.length).toBe(was.length + 1);
    expect(guides.filter((g) => g.note?.startsWith(SAY_WHAT_CAPTIONS_NOTE))).toHaveLength(1);
  });

  it('does it once: a look a person takes off afterwards stays off', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheLook(storage);
    await seed(storage);
    await reviseGuide(db, channelId, (content) => ({ content: { ...content, profile: withoutLook(content.profile) as typeof content.profile }, note: 'captions as they were' }), 'owner');
    const off = await guidesOf(channelId);
    expect(lookOf(off.at(-1)!)).toBeUndefined();
    const r = await seed(storage);
    expect(r.captions).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(off.length);
  });

  it('a channel made from now on has the look from its version 1, and no captions version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, captions: null });
    const guides = await guidesOf(r.channelId);
    expect(guides.every((g) => JSON.stringify(lookOf(g)) === JSON.stringify(SAY_WHAT_CAPTION_LOOK))).toBe(true);
    expect(guides.every((g) => !g.note?.startsWith(SAY_WHAT_CAPTIONS_NOTE))).toBe(true);
  });

  it('leaves a channel a person made as they made it', async () => {
    const { captionLook: _look, ...visual } = SAY_WHAT_PROFILE.visual!;
    const made = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: sayWhatGuide({ ...SAY_WHAT_PROFILE, visual }) }, 'owner');
    const r = await seed();
    expect(r.captions ?? null).toBeNull();
    expect((await guidesOf(made.channelId)).every((g) => lookOf(g) === undefined)).toBe(true);
  });
});
