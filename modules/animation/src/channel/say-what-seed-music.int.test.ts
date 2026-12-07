import { CHANNEL_GUIDE_EVENTS, SAY_WHAT_PROFILE, sayWhatGuide, sayWhatMusic } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { SAY_WHAT_MUSIC_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, setProjectChannel } from './service.ts';

/**
 * The seed's music step (SW-045, MUSIC-2) against a real database with MOCK storage. A channel the seed made whose
 * newest version does not hold a track per section (production before SW-045) gets SAY_WHAT_MUSIC once, as one new
 * version on top of its newest, last of the seed's steps, and the work in progress on the version before it (projects
 * and episodes not yet approved) moves to it, as MODERN-1 moved its work. Approved work, work pinned to an older
 * version, music a person set afterwards, a channel made with the music and a person's channel are left as they are.
 * Nothing is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

/** Production's music before SW-045: the classical pieces only (novelty banned), a cue per tone, 20 dB under the voice. */
const BEFORE = { allowedTones: ['curious', 'wonder', 'dramatic', 'tense', 'serious', 'melancholy', 'playful', 'uplifting'], bannedTones: ['novelty'], underSpeechDbBelowVoice: 20, betweenSpeechDbBelowVoice: 8, wallToWall: false };

const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
const holds = (g: { musicTone: unknown }) => (g.musicTone as { holdPerSection?: unknown }).holdPerSection === true;

/** Production before SW-045: a channel the seed made, every version with the music it had. */
async function beforeTheMusic(storage: StorageProvider) {
  const { channelId } = await seed(storage);
  await db.channelStyleGuide.updateMany({ where: { channelId }, data: { musicTone: BEFORE as Prisma.InputJsonValue } });
  const guides = await guidesOf(channelId);
  expect(guides.some(holds)).toBe(false);
  return { channelId, guides };
}

/** A project in the channel (pinned to its newest version), approved if asked. */
async function project(status?: 'APPROVED'): Promise<string> {
  const p = await new ProjectService({ db }).createProject(tulipInput, 'test');
  await setProjectChannel(db, p.id, 'say-what');
  if (status) await db.project.update({ where: { id: p.id }, data: { status } });
  return p.id;
}

/** An episode on a version of the channel, with its frame project (approved with it when the episode is). */
async function episode(channelId: string, guideId: string, status: 'COMMISSIONING' | 'APPROVED') {
  const frameProjectId = await project(status === 'APPROVED' ? 'APPROVED' : undefined);
  await db.project.update({ where: { id: frameProjectId }, data: { channelGuideId: guideId } });
  return db.episode.create({ data: { channelId, channelGuideId: guideId, frameProjectId, status, storyCapUsd: 16, episodeCapUsd: 88, createdBy: 'test' } });
}

const pinOf = async (projectId: string) => (await db.project.findUniqueOrThrow({ where: { id: projectId } })).channelGuideId;

describe('seedSayWhat and the music (SW-045)', () => {
  it('gives a seeded channel the music once, as a new version on top of its newest, and moves the work in progress on that version to it', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheMusic(storage);
    const newest = was.at(-1)!;
    const open = await project();
    const approved = await project('APPROVED');
    const older = await project();
    await db.project.update({ where: { id: older }, data: { channelGuideId: was[0]!.id } });
    const making = await episode(channelId, newest.id, 'COMMISSIONING');
    const done = await episode(channelId, newest.id, 'APPROVED');
    expect(await pinOf(open)).toBe(newest.id);

    const r = await seed(storage);
    const v = newest.version + 1;
    // Moved: the open project and the episode in progress with its frame project.
    expect(r).toMatchObject({ created: false, modes: null, music: { version: v, music: sayWhatMusic(), projects: 2, episodes: 1 } });
    expect(r.notes).toEqual([
      `Gave the channel its music as guide v${v} (the owner's words of 2026-12-07, SW-045: Lud and Schlatt's Musical Emporium in full, under the whole story, one track held through each section, as heard, never closer than 18 dB under the voice while he talks); 2 project(s) and 1 episode(s) in progress moved to it; its earlier versions are unchanged, so anything else pinned to one keeps its music`,
    ]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: v, basedOnId: newest.id, createdBy: 'seed' });
    expect(made.note).toMatch(new RegExp(`^${SAY_WHAT_MUSIC_NOTE}: Lud and Schlatt's Musical Emporium in full, its originals with its classical pieces, under the whole story`));
    expect(made.note).toContain("the owner's words of 2026-12-07, SW-045");
    expect(made.musicTone).toEqual(sayWhatMusic());
    // Everything else of the newest version is kept.
    for (const k of ['visualStyle', 'captionStyle', 'pacing', 'rules', 'scriptStyle', 'profile'] as const) expect(made[k], k).toEqual(newest[k]);
    expect((await getEffectiveGuide(db, channelId)).content.musicTone).toEqual(sayWhatMusic());

    // The work in progress on the version before is on the new one, each project's move an event naming the seed.
    expect(await pinOf(open)).toBe(made.id);
    expect(await pinOf(making.frameProjectId)).toBe(made.id);
    expect((await db.episode.findUniqueOrThrow({ where: { id: making.id } })).channelGuideId).toBe(made.id);
    const moved = await db.projectEvent.findMany({ where: { projectId: open, type: CHANNEL_GUIDE_EVENTS.ADOPTED }, orderBy: { createdAt: 'asc' } });
    expect(moved.at(-1)).toMatchObject({ message: `Moved from Say What?'s guide v${newest.version} to v${v}`, data: expect.objectContaining({ actor: 'seed' }) });
    // Approved work and work pinned to an older version stay where they are.
    expect(await pinOf(approved)).toBe(newest.id);
    expect(await pinOf(done.frameProjectId)).toBe(newest.id);
    expect((await db.episode.findUniqueOrThrow({ where: { id: done.id } })).channelGuideId).toBe(newest.id);
    expect(await pinOf(older)).toBe(was[0]!.id);

    // Once: the next deploys make nothing and move nothing.
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ music: null, notes: [] });
    expect((await guidesOf(channelId)).length).toBe(guides.length);
  });

  it('does it once: music a person sets afterwards stays as they left it', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheMusic(storage);
    await seed(storage);
    const given = (await guidesOf(channelId)).at(-1)!;
    const { id: _id, createdAt: _at, ...row } = given;
    await db.channelStyleGuide.create({ data: { ...row, version: given.version + 1, musicTone: BEFORE as Prisma.InputJsonValue, note: "the owner's own music", basedOnId: given.id, createdBy: 'owner' } as Prisma.ChannelStyleGuideUncheckedCreateInput });
    const theirs = await guidesOf(channelId);
    expect((await seed(storage)).music).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(theirs.length);
    expect(theirs.at(-1)!.musicTone).toEqual(BEFORE);
  });

  it('a channel made from now on has the music from its version 1, and no music version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, music: null });
    const guides = await guidesOf(r.channelId);
    for (const g of guides) expect(g.musicTone, `v${g.version}`).toEqual(sayWhatMusic());
    expect(guides.every((g) => !g.note?.startsWith(SAY_WHAT_MUSIC_NOTE))).toBe(true);
  });

  it('leaves a channel a person made as they made it', async () => {
    const made = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: { ...sayWhatGuide(SAY_WHAT_PROFILE), musicTone: BEFORE as never } }, 'owner');
    const r = await seed();
    expect(r.music ?? null).toBeNull();
    const guides = await guidesOf(made.channelId);
    expect(guides.some(holds)).toBe(false);
  });

  it('two deploys at once give one version', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheMusic(storage);
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.music)).toHaveLength(1);
    expect((await guidesOf(channelId)).length).toBe(was.length + 1);
  });
});
