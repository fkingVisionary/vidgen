import { SAY_WHAT_ERA, SAY_WHAT_PROFILE, resolveChannelConfig, sayWhatGuide } from '@docengine/channel';
import { EraPolicy, type ChannelProfile } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { SAY_WHAT_ERA_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, setChannelEra, setProjectChannel } from './service.ts';

/**
 * The seed's era step (ERA-1, SW-036) and the channel's "Story eras" (setChannelEra) against a real database with
 * MOCK storage. A channel the seed made, none of whose versions has an era policy (production before SW-036), gets the
 * mixed policy and costumes of the story's own time and place once, as one new version on top of its newest; the
 * earlier versions, and what is pinned to them (the pilot), are untouched. A person's channel, a channel made with the
 * policy, and a policy a person took off are left as they are. Nothing is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

type StoredProfile = { editorial: { commissioning: { era?: unknown } }; visual: { periodCostume?: boolean } };
const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
const eraOf = (g: { profile: unknown }) => (g.profile as StoredProfile).editorial.commissioning.era;
const costumeOf = (g: { profile: unknown }) => (g.profile as StoredProfile).visual.periodCostume;

/** Production before SW-036: a channel the seed made, every version without an era policy and in period costume. */
async function beforeTheEraMix(storage: StorageProvider) {
  const { channelId } = await seed(storage);
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    const profile = g.profile as StoredProfile;
    const { era: _era, ...commissioning } = profile.editorial.commissioning;
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...profile, editorial: { ...profile.editorial, commissioning }, visual: { ...profile.visual, periodCostume: true } } as Prisma.InputJsonValue } });
  }
  const guides = await guidesOf(channelId);
  expect(guides.every((g) => eraOf(g) === undefined && costumeOf(g) === true)).toBe(true);
  return { channelId, guides };
}

describe('seedSayWhat and the era mix (SW-036)', () => {
  it('gives a seeded channel the mixed policy once, as a new version on top of its newest; the earlier versions and what is pinned to them are untouched', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheEraMix(storage);
    const newest = was.at(-1)!;
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    const pinnedTo = (await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId;
    expect(pinnedTo).toBe(newest.id);

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, era: { version: newest.version + 1, era: SAY_WHAT_ERA, periodCostume: false } });
    expect(r.notes.filter((n) => n.includes('era mix'))).toEqual([
      `Gave the channel its era mix as guide v${newest.version + 1} (the owner's words of 2026-12-06, SW-036: modern, historic or a mix; topic ideas spread and labelled by era; costumes of the story's own time and place); its earlier versions are unchanged, so a project pinned to one (the pilot's) keeps its prompts, and every episode pitched from now on reads the policy`,
    ]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: newest.version + 1, basedOnId: newest.id, createdBy: 'seed' });
    expect(made.note).toMatch(new RegExp(`^${SAY_WHAT_ERA_NOTE}: modern, historic or a mix`));
    expect(eraOf(made)).toEqual(SAY_WHAT_ERA);
    expect(costumeOf(made)).toBe(false);
    // Everything else of the newest version is kept: the look, its anchors, the rules, the sound, the thumbnails.
    const strip = (p: unknown) => {
      const x = structuredClone(p) as StoredProfile;
      delete x.editorial.commissioning.era;
      delete x.visual.periodCostume;
      return x;
    };
    expect(strip(made.profile)).toEqual(strip(newest.profile));
    expect(made.rules).toEqual(newest.rules);
    expect(made.visualStyle).toEqual(newest.visualStyle);
    // The pilot's project stays on the version it was pinned to: its prompts, costumes and saved progress as they were.
    expect((await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId).toBe(pinnedTo);
    const config = await resolveChannelConfig(db, pinned.id);
    expect(config.profile.editorial.commissioning.era).toBeUndefined();
    expect(config.profile.visual.periodCostume).toBe(true);
    // The newest guide (what a pitch from now on snapshots) has the policy.
    expect((await getEffectiveGuide(db, channelId)).content.profile.editorial.commissioning.era).toEqual(SAY_WHAT_ERA);

    // Once: the next deploy makes nothing.
    const again = await seed(storage);
    expect(again.era).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(guides.length);
  });

  it('does it once: a policy a person takes off afterwards stays off', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheEraMix(storage);
    await seed(storage);
    await setChannelEra(db, 'say-what', null, 'owner');
    const off = await guidesOf(channelId);
    expect(eraOf(off.at(-1)!)).toBeUndefined();
    const r = await seed(storage);
    expect(r.era).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(off.length);
  });

  it('a channel made from now on has the policy from its version 1, and no era version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, era: null });
    const guides = await guidesOf(r.channelId);
    expect(guides.every((g) => JSON.stringify(eraOf(g)) === JSON.stringify(SAY_WHAT_ERA))).toBe(true);
    expect(guides.every((g) => !g.note?.startsWith(SAY_WHAT_ERA_NOTE))).toBe(true);
  });

  it('leaves a channel a person made as they made it', async () => {
    const { era: _era, ...commissioning } = SAY_WHAT_PROFILE.editorial!.commissioning!;
    const profile = { ...SAY_WHAT_PROFILE, editorial: { ...SAY_WHAT_PROFILE.editorial!, commissioning } };
    const made = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: sayWhatGuide(profile) }, 'owner');
    const r = await seed();
    expect(r.era ?? null).toBeNull();
    const guides = await guidesOf(made.channelId);
    expect(guides.every((g) => eraOf(g) === undefined)).toBe(true);
  });
});

describe("the channel's story eras (setChannelEra: a general per-channel setting)", () => {
  async function plainChannel() {
    const { era: _era, ...commissioning } = SAY_WHAT_PROFILE.editorial!.commissioning!;
    const profile = { ...SAY_WHAT_PROFILE, editorial: { ...SAY_WHAT_PROFILE.editorial!, commissioning }, visual: { ...SAY_WHAT_PROFILE.visual!, periodCostume: true } };
    return createChannel(db, { slug: 'tales', name: 'Tales', niche: null, guide: sayWhatGuide(profile) }, 'owner');
  }
  const newest = async (channelId: string) => (await getEffectiveGuide(db, channelId)).content.profile as ChannelProfile;

  it('history only "before 1900": a new version, the figures in period costume; modern only: their own time; null takes it off; the same twice makes nothing', async () => {
    const ch = await plainChannel();
    const v1 = (await guidesOf(ch.channelId)).length;
    const historic = EraPolicy.parse({ mix: 'historic', years: { from: null, to: 1899 } });
    const g = await setChannelEra(db, 'tales', historic, 'owner');
    expect(g.version).toBe(v1 + 1);
    expect((await newest(ch.channelId)).editorial.commissioning.era).toEqual(historic);
    expect((await newest(ch.channelId)).visual.periodCostume).toBe(true);
    expect((await guidesOf(ch.channelId)).at(-1)!.note).toBe('story eras: history only, up to 1899 (the modern band the last 50 years)');
    expect((await setChannelEra(db, 'tales', historic, 'owner')).version).toBe(v1 + 1);

    const modern = EraPolicy.parse({ mix: 'modern', recentYears: 30 });
    await setChannelEra(db, 'tales', modern, 'owner');
    expect((await newest(ch.channelId)).editorial.commissioning.era).toEqual(modern);
    expect((await newest(ch.channelId)).visual.periodCostume).toBe(false);

    await setChannelEra(db, 'tales', null, 'owner');
    const off = await newest(ch.channelId);
    expect(off.editorial.commissioning.era).toBeUndefined();
    // Taking the setting off leaves the costume as it is.
    expect(off.visual.periodCostume).toBe(false);
    expect((await guidesOf(ch.channelId)).at(-1)!.note).toBe('story eras: no setting');
  });

  it('refuses a setting the contract does not take', async () => {
    await plainChannel();
    await expect(setChannelEra(db, 'tales', { mix: 'historic', recentYears: 50, maxBandShare: 0.6, years: { from: 1900, to: 1800 } }, 'owner')).rejects.toThrow(/the first year comes before the last/);
  });
});
