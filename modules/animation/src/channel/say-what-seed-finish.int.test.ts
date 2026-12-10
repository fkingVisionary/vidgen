import { CHANNEL_GUIDE_EVENTS, SAY_WHAT_FINISH_DECISION, SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { masterResolutionOf, subscribeAskOf, type ChannelPublishing } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { SAY_WHAT_FINISH_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, setProjectChannel } from './service.ts';

/**
 * The seed's finished-episode step (SW-055) against a real database with MOCK storage. A channel the seed made whose
 * versions set neither the ask to subscribe nor the master's picture (production before SW-055) gets the one ask
 * straight after the first story and the 2160p master once, as one new version on top of its newest, last of the
 * seed's steps, and the work in progress on the version before it moves to it, as the drawing model's step moved its
 * work. A setting a person gave is kept, settings a person changes afterwards are left as they are, a channel made
 * with them and a person's channel are left as they are. Nothing is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };
const { subscribeAsk, resolution } = SAY_WHAT_FINISH_DECISION;

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
type Publishing = Partial<Pick<ChannelPublishing, 'subscribeAsk' | 'resolution'>> & Record<string, unknown>;
const publishingOf = (g: { profile: unknown }) => (g.profile as { publishing: Publishing }).publishing;
/** A stored version's profile as the episode's writer and assembler read it. */
const read = (g: { profile: unknown }) => g.profile as { publishing: Publishing };

/** Production before SW-055: a channel the seed made, no version with either setting (a person's own given, if asked). */
async function beforeTheFinish(storage: StorageProvider, theirs: Partial<Publishing> = {}) {
  const { channelId } = await seed(storage);
  for (const g of await guidesOf(channelId)) {
    const profile = g.profile as { publishing: Publishing };
    const { subscribeAsk: _a, resolution: _r, ...rest } = profile.publishing;
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...profile, publishing: { ...rest, ...theirs } } as Prisma.InputJsonValue } });
  }
  const guides = await guidesOf(channelId);
  expect(guides.every((g) => publishingOf(g).subscribeAsk === theirs.subscribeAsk && publishingOf(g).resolution === theirs.resolution)).toBe(true);
  return { channelId, guides };
}

/** A project in the channel (pinned to its newest version), approved if asked. */
async function project(status?: 'APPROVED'): Promise<string> {
  const p = await new ProjectService({ db }).createProject(tulipInput, 'test');
  await setProjectChannel(db, p.id, 'say-what');
  if (status) await db.project.update({ where: { id: p.id }, data: { status } });
  return p.id;
}

/** An episode on a version of the channel, with its frame project (approved with it). */
async function episode(channelId: string, guideId: string, status: 'COMMISSIONING' | 'APPROVED' = 'COMMISSIONING') {
  const frameProjectId = await project();
  await db.project.update({ where: { id: frameProjectId }, data: { channelGuideId: guideId, ...(status === 'APPROVED' ? { status: 'APPROVED' as const } : {}) } });
  return db.episode.create({ data: { channelId, channelGuideId: guideId, frameProjectId, status, storyCapUsd: 16, episodeCapUsd: 88, createdBy: 'test' } });
}

const pinOf = async (projectId: string) => (await db.project.findUniqueOrThrow({ where: { id: projectId } })).channelGuideId;

describe('seedSayWhat and the finished episode (SW-055)', () => {
  it('gives a seeded channel the one ask to subscribe and the 2160p master once, as a new version on top of its newest, and moves the work in progress to it', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheFinish(storage);
    const newest = was.at(-1)!;
    const open = await project();
    const approved = await project('APPROVED');
    const making = await episode(channelId, newest.id);
    const done = await episode(channelId, newest.id, 'APPROVED');

    const r = await seed(storage);
    const v = newest.version + 1;
    // The finish is the only version this deploy makes (every earlier step had been done).
    expect(r).toMatchObject({ created: false, music: null, drawingModel: null, finish: { version: v, subscribeAsk, resolution, projects: 2, episodes: 1 } });
    expect(r.notes).toEqual([
      `Gave the channel its finished episode as guide v${v} (the owner's words of 2026-12-10, SW-055: a 2160p master, and one ask to subscribe straight after the first story); 2 project(s) and 1 episode(s) in progress moved to it; its earlier versions are unchanged, so anything else pinned to one keeps its 1080p master and no ask`,
    ]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    expect(guides.length).toBe(was.length + 1);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: v, basedOnId: newest.id, createdBy: 'seed' });
    expect(made.note).toBe(
      `${SAY_WHAT_FINISH_NOTE}: each episode's master is made at 3840×2160 (2160p), its captions drawn at that size, and the presenter asks the viewer to subscribe once, in his own words, at the start of the first transition, straight after the first story (the owner's words of 2026-12-10, SW-055); the earlier versions keep the 1080p master and no ask for whatever is pinned to them`,
    );
    expect(publishingOf(made)).toMatchObject({ subscribeAsk, resolution });
    // Everything else of the newest version is kept, its publishing's two settings aside.
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(made[k], k).toEqual(newest[k]);
    const { publishing: pub, ...rest } = made.profile as { publishing: Publishing } & Record<string, unknown>;
    const { publishing: pubBefore, ...restBefore } = newest.profile as { publishing: Publishing } & Record<string, unknown>;
    expect(rest).toEqual(restBefore);
    const { subscribeAsk: _a, resolution: _r, ...pubRest } = pub;
    expect(pubRest).toEqual(pubBefore);
    // What the episode's writer and assembler read from it.
    const effective = (await getEffectiveGuide(db, channelId)).content.profile;
    expect(subscribeAskOf(effective)).toBe('after-first-story');
    expect(masterResolutionOf(effective)).toBe('2160p');
    // The versions before it read as before: no ask, the 1080p master.
    for (const g of was) {
      expect(subscribeAskOf(read(g)), `v${g.version}`).toBeNull();
      expect(masterResolutionOf(read(g)), `v${g.version}`).toBe('1080p');
    }

    // The work in progress on the version before is on the new one; approved work stays.
    expect(await pinOf(open)).toBe(made.id);
    expect(await pinOf(making.frameProjectId)).toBe(made.id);
    expect((await db.episode.findUniqueOrThrow({ where: { id: making.id } })).channelGuideId).toBe(made.id);
    expect((await db.episode.findUniqueOrThrow({ where: { id: done.id } })).channelGuideId).toBe(newest.id);
    expect(await pinOf(done.frameProjectId)).toBe(newest.id);
    const moved = await db.projectEvent.findMany({ where: { projectId: open, type: CHANNEL_GUIDE_EVENTS.ADOPTED }, orderBy: { createdAt: 'asc' } });
    expect(moved.at(-1)).toMatchObject({ message: `Moved from Say What?'s guide v${newest.version} to v${v}`, data: expect.objectContaining({ actor: 'seed' }) });
    expect(await pinOf(approved)).toBe(newest.id);

    // Once: the next deploys make nothing and move nothing.
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ finish: null, notes: [] });
    expect((await guidesOf(channelId)).length).toBe(guides.length);
  });

  it('keeps a setting a person gave, and leaves the settings a person changes afterwards as they left them', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheFinish(storage, { resolution: '1080p' });
    const r = await seed(storage);
    expect(r.finish).toMatchObject({ subscribeAsk, resolution: '1080p' });
    expect(r.notes.at(-1)).toContain('a 1080p master, and one ask to subscribe straight after the first story');
    const given = (await guidesOf(channelId)).at(-1)!;
    expect(publishingOf(given)).toMatchObject({ subscribeAsk, resolution: '1080p' });
    expect(given.note).toContain("each episode's master is made at 1080p, and the presenter asks the viewer to subscribe once");

    // A person takes the ask out afterwards (a version of their own without it): the seed never puts it back.
    const { id: _id, createdAt: _at, ...row } = given;
    const { subscribeAsk: _a, ...noAsk } = publishingOf(given);
    const theirs = { ...(given.profile as Record<string, unknown>), publishing: noAsk };
    await db.channelStyleGuide.create({ data: { ...row, version: given.version + 1, profile: theirs as Prisma.InputJsonValue, note: "the owner's own: no ask", basedOnId: given.id, createdBy: 'owner' } as Prisma.ChannelStyleGuideUncheckedCreateInput });
    const count = (await guidesOf(channelId)).length;
    expect((await seed(storage)).finish).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(count);
    expect(publishingOf((await guidesOf(channelId)).at(-1)!).subscribeAsk).toBeUndefined();
  });

  it('leaves a seeded channel whose newest version has both settings as it is (a person set them)', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheFinish(storage, { subscribeAsk: 'after-first-story', resolution: '1080p' });
    const count = (await guidesOf(channelId)).length;
    expect((await seed(storage)).finish).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(count);
  });

  it('a channel made from now on has both settings from its version 1, and no finish version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, finish: null });
    const guides = await guidesOf(r.channelId);
    for (const g of guides) expect(publishingOf(g), `v${g.version}`).toMatchObject({ subscribeAsk, resolution });
    expect(guides.every((g) => !g.note?.startsWith(SAY_WHAT_FINISH_NOTE))).toBe(true);
  });

  it('leaves a channel a person made as they made it', async () => {
    const { subscribeAsk: _a, resolution: _r, ...publishing } = SAY_WHAT_PROFILE.publishing!;
    const own = { ...SAY_WHAT_PROFILE, publishing };
    const made = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: sayWhatGuide(own) }, 'owner');
    const r = await seed();
    expect(r.finish ?? null).toBeNull();
    for (const g of await guidesOf(made.channelId)) expect(publishingOf(g).subscribeAsk).toBeUndefined();
  });

  it('two deploys at once give one version', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheFinish(storage);
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.finish)).toHaveLength(1);
    expect((await guidesOf(channelId)).length).toBe(was.length + 1);
  });
});
