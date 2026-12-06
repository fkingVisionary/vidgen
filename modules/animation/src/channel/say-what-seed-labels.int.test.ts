import { SAY_WHAT_HONESTY_LABELS, SAY_WHAT_PROFILE, resolveChannelConfig, sayWhatGuide } from '@docengine/channel';
import { honestyLabelsOf, type ChannelProfile } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { SAY_WHAT_LABELS_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, setChannelProfile, setProjectChannel } from './service.ts';

/**
 * The seed's spoken-labels step (LABEL-1, SW-039) against a real database with MOCK storage. A channel the seed made
 * whose newest version says nothing of honesty labels (production before SW-039) gets visual.honestyLabels 'spoken'
 * once, as one new version on top of its newest, after the era mix; the earlier versions, and what is pinned to them,
 * keep their tags. A setting a person chose afterwards, a channel made with the setting, and a person's channel are
 * left as they are. Nothing is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

type StoredProfile = { visual: { honestyLabels?: unknown } };
const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
const labelsOf = (g: { profile: unknown }) => (g.profile as StoredProfile).visual.honestyLabels;

/** Production before SW-039: a channel the seed made, no version saying anything of honesty labels (every one tags). */
async function beforeTheSpokenLabels(storage: StorageProvider) {
  const { channelId } = await seed(storage);
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    const profile = g.profile as StoredProfile;
    const { honestyLabels: _labels, ...visual } = profile.visual;
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...profile, visual } as Prisma.InputJsonValue } });
  }
  const guides = await guidesOf(channelId);
  expect(guides.every((g) => labelsOf(g) === undefined)).toBe(true);
  return { channelId, guides };
}

describe('seedSayWhat and the spoken honesty labels (SW-039)', () => {
  it('makes a seeded channel spoken once, as a new version on top of its newest; the earlier versions and what is pinned to them keep their tags', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheSpokenLabels(storage);
    const newest = was.at(-1)!;
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    const pinnedTo = (await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId;
    expect(pinnedTo).toBe(newest.id);

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, era: null, labels: { version: newest.version + 1, honestyLabels: 'spoken' } });
    expect(r.notes.filter((n) => n.includes('honesty labels'))).toEqual([
      `Made the channel's honesty labels spoken as guide v${newest.version + 1} (the owner's words of 2026-12-05, SW-039: no later-tale, reconstruction or fiction tag on a story scene; the narration says it); its earlier versions are unchanged, so a project pinned to one keeps its tags, and the next sample reads the new version`,
    ]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: newest.version + 1, basedOnId: newest.id, createdBy: 'seed' });
    expect(made.note).toMatch(new RegExp(`^${SAY_WHAT_LABELS_NOTE}: no "A later tale", "Reconstruction" or "Imagined" tag on a story scene`));
    expect(made.note).toContain('a drawn document keeps its "Illustration" label');
    expect(labelsOf(made)).toBe(SAY_WHAT_HONESTY_LABELS);
    // Everything else of the newest version is kept.
    const strip = (p: unknown) => {
      const x = structuredClone(p) as StoredProfile;
      delete x.visual.honestyLabels;
      return x;
    };
    expect(strip(made.profile)).toEqual(strip(newest.profile));
    expect(made.rules).toEqual(newest.rules);
    expect(made.visualStyle).toEqual(newest.visualStyle);
    // The pinned project stays on its version, and tags.
    expect((await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId).toBe(pinnedTo);
    expect(honestyLabelsOf((await resolveChannelConfig(db, pinned.id)).profile)).toBe('tag');
    // The newest guide (what the sample and a project from now on read) is spoken.
    expect(honestyLabelsOf((await getEffectiveGuide(db, channelId)).content.profile)).toBe('spoken');

    // Once: the next deploy makes nothing.
    const again = await seed(storage);
    expect(again.labels).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(guides.length);
  });

  it("does it once: a person's later choice stays, whether they set 'tag' again or take the setting out", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheSpokenLabels(storage);
    await seed(storage);
    const spoken = (await getEffectiveGuide(db, channelId)).content.profile as ChannelProfile;
    await setChannelProfile(db, 'say-what', { profile: { ...spoken, visual: { ...spoken.visual, honestyLabels: 'tag' } } }, 'owner');
    const tagged = await guidesOf(channelId);
    expect(labelsOf(tagged.at(-1)!)).toBe('tag');
    expect((await seed(storage)).labels).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(tagged.length);

    const { honestyLabels: _labels, ...visual } = spoken.visual;
    await setChannelProfile(db, 'say-what', { profile: { ...spoken, visual } }, 'owner');
    const off = await guidesOf(channelId);
    expect(labelsOf(off.at(-1)!)).toBeUndefined();
    expect((await seed(storage)).labels).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(off.length);
  });

  it('a channel made from now on is spoken from its version 1, and has no labels version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, labels: null });
    const guides = await guidesOf(r.channelId);
    expect(guides.every((g) => labelsOf(g) === 'spoken')).toBe(true);
    expect(guides.every((g) => !g.note?.startsWith(SAY_WHAT_LABELS_NOTE))).toBe(true);
  });

  it('leaves a channel a person made as they made it', async () => {
    const { honestyLabels: _labels, ...visual } = SAY_WHAT_PROFILE.visual!;
    const made = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: sayWhatGuide({ ...SAY_WHAT_PROFILE, visual }) }, 'owner');
    const r = await seed();
    expect(r.labels ?? null).toBeNull();
    const guides = await guidesOf(made.channelId);
    expect(guides.every((g) => labelsOf(g) === undefined)).toBe(true);
  });
});
