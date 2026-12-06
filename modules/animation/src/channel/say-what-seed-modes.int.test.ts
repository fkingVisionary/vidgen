import { SAY_WHAT_NARRATOR_MODES, SAY_WHAT_PROFILE, resolveChannelConfig, sayWhatGuide } from '@docengine/channel';
import type { ChannelProfile } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { SAY_WHAT_MODES_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, setChannelProfile, setProjectChannel } from './service.ts';

/**
 * The seed's narrator-modes step (SW-042) against a real database with MOCK storage. A channel the seed made whose
 * newest version has the living narrator without modes (production before SW-042) gets visual.narrator.modes once, as
 * one new version on top of its newest, last of the seed's steps; the earlier versions, and what is pinned to them,
 * keep him in his corner. Modes a person changed or took out afterwards, a narrator that is not the living one, a
 * channel made with the modes, and a person's channel are left as they are. Nothing is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

type StoredNarrator = { motion?: unknown; modes?: unknown };
type StoredProfile = { visual: { narrator?: StoredNarrator } };
const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
const modesOf = (g: { profile: unknown }) => (g.profile as StoredProfile).visual.narrator?.modes;
const withoutModes = (p: unknown): StoredProfile => {
  const x = structuredClone(p) as StoredProfile;
  if (x.visual.narrator) delete x.visual.narrator.modes;
  return x;
};
const gaveModes = (version: number) =>
  `Gave the narrator his modes as guide v${version} (the owner's words of 2026-12-06, SW-042: 3 to 5 presenter beats a story at 0.83 of the frame's height, at most 4 pop-up reactions 30 s apart, at most 2 peeks and 12 small actions; the scene behind him stays still); its earlier versions are unchanged, so a project pinned to one keeps him in his corner`;

/** Production before SW-042: a channel the seed made, its living narrator (SW-031) in his corner in every version. */
async function beforeTheModes(storage: StorageProvider) {
  const { channelId } = await seed(storage);
  for (const g of await db.channelStyleGuide.findMany({ where: { channelId } })) {
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: withoutModes(g.profile) as unknown as Prisma.InputJsonValue } });
  }
  const guides = await guidesOf(channelId);
  expect(guides.every((g) => modesOf(g) === undefined)).toBe(true);
  expect((guides.at(-1)!.profile as StoredProfile).visual.narrator?.motion).toBe('living');
  return { channelId, guides };
}

describe("seedSayWhat and the narrator's modes (SW-042)", () => {
  it('gives a seeded channel the modes once, as a new version on top of its newest; the earlier versions and what is pinned to them keep him in his corner', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheModes(storage);
    const newest = was.at(-1)!;
    const pinned = await new ProjectService({ db }).createProject(tulipInput, 'test');
    await setProjectChannel(db, pinned.id, 'say-what');
    const pinnedTo = (await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId;
    expect(pinnedTo).toBe(newest.id);

    const r = await seed(storage);
    expect(r).toMatchObject({ created: false, labels: null, era: null, modes: { version: newest.version + 1, modes: SAY_WHAT_NARRATOR_MODES } });
    expect(r.notes).toEqual([gaveModes(newest.version + 1)]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: newest.version + 1, basedOnId: newest.id, createdBy: 'seed' });
    expect(made.note).toMatch(new RegExp(`^${SAY_WHAT_MODES_NOTE}: the narrator steps out of his corner as the story asks, never by a fade`));
    expect(made.note).toContain("the owner's words of 2026-12-06, SW-042");
    expect(modesOf(made)).toEqual(SAY_WHAT_NARRATOR_MODES);
    // Everything else of the newest version is kept.
    expect(withoutModes(made.profile)).toEqual(withoutModes(newest.profile));
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(made[k], k).toEqual(newest[k]);
    // setChannelProfile's checks hold for it, with nothing pending.
    const now = await getEffectiveGuide(db, channelId);
    expect(await setChannelProfile(db, 'say-what', { profile: now.content.profile }, 'editor')).toMatchObject({ changed: false, pending: [] });
    // The pinned project stays on its version, without modes; the newest guide (a project from now on) has them.
    expect((await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId).toBe(pinnedTo);
    expect((await resolveChannelConfig(db, pinned.id)).profile.visual.narrator?.modes).toBeUndefined();
    expect(now.content.profile.visual.narrator?.modes).toEqual(SAY_WHAT_NARRATOR_MODES);

    // Once: the next deploys make nothing.
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ modes: null, notes: [] });
    expect((await guidesOf(channelId)).length).toBe(guides.length);
  });

  it("does it once: modes a person changes or takes out afterwards stay as they left them", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheModes(storage);
    await seed(storage);
    const given = (await getEffectiveGuide(db, channelId)).content.profile as ChannelProfile;
    const narrator = given.visual.narrator!;
    // Their own numbers: fewer presenter beats.
    const own = { ...narrator.modes!, presenter: { ...narrator.modes!.presenter, perStory: { min: 1, max: 2 } } };
    await setChannelProfile(db, 'say-what', { profile: { ...given, visual: { ...given.visual, narrator: { ...narrator, modes: own } } } }, 'owner');
    const theirs = await guidesOf(channelId);
    expect(modesOf(theirs.at(-1)!)).toEqual(own);
    expect((await seed(storage)).modes).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(theirs.length);

    // Taken out: he stays in his corner.
    const { modes: _modes, ...plain } = narrator;
    await setChannelProfile(db, 'say-what', { profile: { ...given, visual: { ...given.visual, narrator: plain } } }, 'owner');
    const off = await guidesOf(channelId);
    expect(modesOf(off.at(-1)!)).toBeUndefined();
    expect((await seed(storage)).modes).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(off.length);
  });

  it('leaves a narrator that is not the living one, and a channel with no narrator, as they are', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheModes(storage);
    const v = (await getEffectiveGuide(db, channelId)).content.profile as ChannelProfile;
    const { motion: _motion, ...still } = v.visual.narrator!;
    await setChannelProfile(db, 'say-what', { profile: { ...v, visual: { ...v.visual, narrator: still } } }, 'owner');
    const stillGuides = await guidesOf(channelId);
    expect((await seed(storage)).modes).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(stillGuides.length);

    const { narrator: _narrator, ...visual } = v.visual;
    await setChannelProfile(db, 'say-what', { profile: { ...v, visual } }, 'owner');
    const none = await guidesOf(channelId);
    expect((await seed(storage)).modes).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(none.length);
  });

  it('a channel made from now on has the modes from its version 1, and no modes version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, modes: null });
    const guides = await guidesOf(r.channelId);
    for (const g of guides) expect(modesOf(g), `v${g.version}`).toEqual(SAY_WHAT_NARRATOR_MODES);
    expect(guides.every((g) => !g.note?.startsWith(SAY_WHAT_MODES_NOTE))).toBe(true);
  });

  it('leaves a channel a person made as they made it', async () => {
    const profile = structuredClone(SAY_WHAT_PROFILE) as typeof SAY_WHAT_PROFILE & { visual: { narrator: StoredNarrator } };
    delete profile.visual.narrator.modes;
    const made = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: sayWhatGuide(profile) }, 'owner');
    const r = await seed();
    expect(r.modes ?? null).toBeNull();
    const guides = await guidesOf(made.channelId);
    expect(guides.every((g) => modesOf(g) === undefined)).toBe(true);
  });

  it('two deploys at once give one version', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheModes(storage);
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.modes)).toHaveLength(1);
    expect((await guidesOf(channelId)).length).toBe(was.length + 1);
  });
});
