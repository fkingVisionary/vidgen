import { CHANNEL_GUIDE_EVENTS, SAY_WHAT_MODEL_DECISION, SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { MockStorageProvider, type StorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { SAY_WHAT_MODEL_NOTE, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';
import { createChannel, getEffectiveGuide, setProjectChannel } from './service.ts';

/**
 * The seed's drawing model step (SW-050, MODEL-2) against a real database with MOCK storage. A channel the seed made
 * whose versions name no image model (production before SW-050) gets Seedream 5.5 and the look's pass mark 8 once, as
 * one new version on top of its newest, last of the seed's steps, and the work in progress on the version before it
 * moves to it, as the music's step moved its work. A model a person names afterwards, a channel made with the model
 * and a person's channel are left as they are. Nothing is called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };
const { imageModel, lookThreshold } = SAY_WHAT_MODEL_DECISION;

async function seed(storage: StorageProvider = new MockStorageProvider()): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

const guidesOf = (channelId: string) => db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } });
const productionOf = (g: { profile: unknown }) => (g.profile as { production: { imageModel: string | null; lookThreshold: number | null } }).production;

/** Production before SW-050: a channel the seed made, every version without an image model or a look bar of its own. */
async function beforeTheModel(storage: StorageProvider, bar: number | null = null) {
  const { channelId } = await seed(storage);
  for (const g of await guidesOf(channelId)) {
    const profile = g.profile as { production: Record<string, unknown> };
    await db.channelStyleGuide.update({ where: { id: g.id }, data: { profile: { ...profile, production: { ...profile.production, imageModel: null, lookThreshold: bar } } as Prisma.InputJsonValue } });
  }
  const guides = await guidesOf(channelId);
  expect(guides.every((g) => productionOf(g).imageModel === null)).toBe(true);
  return { channelId, guides };
}

/** A project in the channel (pinned to its newest version), approved if asked. */
async function project(status?: 'APPROVED'): Promise<string> {
  const p = await new ProjectService({ db }).createProject(tulipInput, 'test');
  await setProjectChannel(db, p.id, 'say-what');
  if (status) await db.project.update({ where: { id: p.id }, data: { status } });
  return p.id;
}

/** An episode on a version of the channel, with its frame project. */
async function episode(channelId: string, guideId: string) {
  const frameProjectId = await project();
  await db.project.update({ where: { id: frameProjectId }, data: { channelGuideId: guideId } });
  return db.episode.create({ data: { channelId, channelGuideId: guideId, frameProjectId, status: 'COMMISSIONING', storyCapUsd: 16, episodeCapUsd: 88, createdBy: 'test' } });
}

const pinOf = async (projectId: string) => (await db.project.findUniqueOrThrow({ where: { id: projectId } })).channelGuideId;

describe('seedSayWhat and the drawing model (SW-050)', () => {
  it('gives a seeded channel Seedream 5.5 and the pass mark 8 once, as a new version on top of its newest, and moves the work in progress to it', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheModel(storage);
    const newest = was.at(-1)!;
    const open = await project();
    const approved = await project('APPROVED');
    const making = await episode(channelId, newest.id);

    const r = await seed(storage);
    const v = newest.version + 1;
    expect(r).toMatchObject({ created: false, music: null, drawingModel: { version: v, imageModel, lookThreshold, projects: 2, episodes: 1 } });
    expect(r.notes).toEqual([
      `Gave the channel its drawing model as guide v${v} (the owner's words of 2026-12-07, SW-050: Seedream 5.5, and the look's pass mark 8 of 10); 2 project(s) and 1 episode(s) in progress moved to it; its earlier versions are unchanged, so anything else pinned to one keeps its model`,
    ]);
    const guides = await guidesOf(channelId);
    expect(guides.slice(0, was.length)).toEqual(was);
    const made = guides.at(-1)!;
    expect(made).toMatchObject({ version: v, basedOnId: newest.id, createdBy: 'seed' });
    expect(made.note).toMatch(new RegExp(`^${SAY_WHAT_MODEL_NOTE}: people, poses, props and places drawn with Seedream 5\\.5`));
    expect(made.note).toContain("the owner's words of 2026-12-07, SW-050");
    expect(productionOf(made)).toMatchObject({ imageModel, lookThreshold });
    // Everything else of the newest version is kept, its profile's production aside.
    for (const k of ['visualStyle', 'captionStyle', 'musicTone', 'pacing', 'rules', 'scriptStyle'] as const) expect(made[k], k).toEqual(newest[k]);
    const { production: _p, ...rest } = made.profile as Record<string, unknown>;
    const { production: _q, ...restBefore } = newest.profile as Record<string, unknown>;
    expect(rest).toEqual(restBefore);
    expect((await getEffectiveGuide(db, channelId)).content.profile.production).toMatchObject({ imageModel, lookThreshold });

    // The work in progress on the version before is on the new one; approved work stays.
    expect(await pinOf(open)).toBe(made.id);
    expect(await pinOf(making.frameProjectId)).toBe(made.id);
    expect((await db.episode.findUniqueOrThrow({ where: { id: making.id } })).channelGuideId).toBe(made.id);
    const moved = await db.projectEvent.findMany({ where: { projectId: open, type: CHANNEL_GUIDE_EVENTS.ADOPTED }, orderBy: { createdAt: 'asc' } });
    expect(moved.at(-1)).toMatchObject({ message: `Moved from Say What?'s guide v${newest.version} to v${v}`, data: expect.objectContaining({ actor: 'seed' }) });
    expect(await pinOf(approved)).toBe(newest.id);

    // Once: the next deploys make nothing and move nothing.
    for (let deploy = 0; deploy < 2; deploy++) expect(await seed(storage)).toMatchObject({ drawingModel: null, notes: [] });
    expect((await guidesOf(channelId)).length).toBe(guides.length);
  });

  it("keeps a higher look bar a person set, and leaves a model a person names afterwards as they left it", async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await beforeTheModel(storage, 9);
    expect((await seed(storage)).drawingModel).toMatchObject({ imageModel, lookThreshold: 9 });
    const given = (await guidesOf(channelId)).at(-1)!;
    const { id: _id, createdAt: _at, ...row } = given;
    const theirs = { ...(given.profile as Record<string, unknown>), production: { ...productionOf(given), imageModel: 'runware:400@4' } };
    await db.channelStyleGuide.create({ data: { ...row, version: given.version + 1, profile: theirs as Prisma.InputJsonValue, note: "the owner's own model", basedOnId: given.id, createdBy: 'owner' } as Prisma.ChannelStyleGuideUncheckedCreateInput });
    const count = (await guidesOf(channelId)).length;
    expect((await seed(storage)).drawingModel).toBeNull();
    expect((await guidesOf(channelId)).length).toBe(count);
    expect(productionOf((await guidesOf(channelId)).at(-1)!).imageModel).toBe('runware:400@4');
  });

  it('a channel made from now on has the model and the bar from its version 1, and no model version', async () => {
    const r = await seed();
    expect(r).toMatchObject({ created: true, drawingModel: null });
    const guides = await guidesOf(r.channelId);
    for (const g of guides) expect(productionOf(g), `v${g.version}`).toMatchObject({ imageModel, lookThreshold });
    expect(guides.every((g) => !g.note?.startsWith(SAY_WHAT_MODEL_NOTE))).toBe(true);
  });

  it('leaves a channel a person made as they made it', async () => {
    const own = { ...SAY_WHAT_PROFILE, production: { ...SAY_WHAT_PROFILE.production, imageModel: null, lookThreshold: null } };
    const made = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: sayWhatGuide(own) }, 'owner');
    const r = await seed();
    expect(r.drawingModel ?? null).toBeNull();
    for (const g of await guidesOf(made.channelId)) expect(productionOf(g).imageModel).toBeNull();
  });

  it('two deploys at once give one version', async () => {
    const storage = new MockStorageProvider();
    const { channelId, guides: was } = await beforeTheModel(storage);
    const runs = await Promise.all([seed(storage), seed(storage)]);
    expect(runs.filter((r) => r.drawingModel)).toHaveLength(1);
    expect((await guidesOf(channelId)).length).toBe(was.length + 1);
  });
});
