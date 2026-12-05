import { type InboxView } from '@docengine/core';
import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { EPISODE_PART_REFUSAL } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { frameRenderingStage } from '../../../test/fixtures/episode-progress.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * KI-377: an episode's story (or its frame) is never offered or taken as a single film. Home's "Videos to watch" and
 * the board list single films only, however a project's place in an episode is recorded (its kind, its episode, an
 * episode naming it as its frame); the film routes behind "Package it" and "Approve and publish" refuse such a project
 * with a 409 in the owner's words, and a single film is still offered and taken.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai: new FakeStudioAI() } });
  const app = await buildApp(c);
  open.push({ app, c });
  return (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
}

/** A single film of the history channel with a finished render (STORYBOARD_APPROVED), as the film-archive test makes one. */
async function finishedFilm(channelId: string, title: string) {
  const p = await db.project.create({ data: { slug: `film-${Math.random().toString(36).slice(2, 10)}`, title, topic: tulipInput.topic, targetMinutesMin: 2, targetMinutesMax: 4, status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  await setProjectChannel(db, p.id, channelId);
  return { id: p.id, renderId: await finishedRender(p.id) };
}

async function finishedRender(projectId: string): Promise<string> {
  const script = await db.script.create({ data: { projectId, version: (await db.script.count({ where: { projectId } })) + 1, status: 'APPROVED' } });
  const version = (await db.storyboard.count({ where: { projectId } })) + 1;
  const board = await db.storyboard.create({ data: { projectId, scriptId: script.id, version, status: 'APPROVED', scope: 'FULL' } });
  const asset = await db.mediaAsset.create({ data: { projectId, kind: 'RENDER', storageKey: `test/${projectId}.mp4`, mimeType: 'video/mp4', durationMs: 240_000 } });
  const render = await db.animationRender.create({ data: { projectId, storyboardId: board.id, storyboardVersion: version, status: 'SUCCEEDED', assetId: asset.id, report: { durationMs: 4000 }, maxCostUsd: 3, costUsd: 0.03, checksPassed: true, finishedAt: new Date() } });
  return render.id;
}

/** A package of the project's render, as one made before the routes refused it would be. */
const packageOf = (projectId: string, renderId: string) =>
  db.videoPackage.create({ data: { projectId, renderId, titles: ['A title', 'Another title'], description: 'A description (test).', chapters: [], tags: [], thumbnails: [{ layout: 'subject-dominant', assetId: null, text: 'WORDS', paysOff: true, reason: 'test' }] } });

describe('KI-377: an episode story is never offered or taken as a single film', () => {
  it('Home and the board offer the single film, never a story, the frame, or a film an episode claims', async () => {
    const call = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const film = await finishedFilm(channelId, 'The South Sea Bubble');
    const stage = await frameRenderingStage(db);
    await finishedRender(stage.frameProjectId);
    // A project of kind FILM that its episode claims all the same (however membership is recorded, it is the episode's).
    const claimed = await finishedFilm(channelId, 'Claimed by an episode');
    await db.project.update({ where: { id: claimed.id }, data: { episodeId: stage.episodeId } });

    const inbox = (await call('GET', '/api/inbox')).json<InboxView>();
    const offered = inbox.videos.map((v) => v.projectId);
    expect(offered).toContain(film.id);
    for (const id of [...stage.stories, stage.frameProjectId, claimed.id]) expect(offered).not.toContain(id);

    const board = (await call('GET', '/api/productions')).json<{ items: { id: string }[] }>();
    const listed = board.items.map((i) => i.id);
    expect(listed).toContain(film.id);
    for (const id of [...stage.stories, stage.frameProjectId, claimed.id]) expect(listed).not.toContain(id);
  });

  it('"Package it" and "Approve and publish" refuse a story and the frame in the owner’s words, and take a single film', async () => {
    const call = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const film = await finishedFilm(channelId, 'The South Sea Bubble');
    const stage = await frameRenderingStage(db);
    const story = stage.stories[0]!;
    const claimed = await finishedFilm(channelId, 'Claimed by an episode');
    await db.project.update({ where: { id: claimed.id }, data: { episodeId: stage.episodeId } });

    const refused = async (res: Awaited<ReturnType<typeof call>>, sentence: string) => {
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json<{ message: string }>().message).toBe(sentence);
    };
    for (const id of [story, claimed.id]) {
      await refused(await call('POST', `/api/projects/${id}/package`, {}), EPISODE_PART_REFUSAL.STORY);
      await refused(await call('POST', `/api/projects/${id}/publish`, { privacy: 'private' }), EPISODE_PART_REFUSAL.STORY);
    }
    await refused(await call('POST', `/api/projects/${stage.frameProjectId}/publish`, { privacy: 'private' }), EPISODE_PART_REFUSAL.FRAME);
    await refused(await call('POST', `/api/projects/${stage.frameProjectId}/package`, {}), EPISODE_PART_REFUSAL.FRAME);
    // Nothing was packaged or approved for the story.
    expect(await db.videoPackage.count({ where: { projectId: story } })).toBe(0);
    expect(await db.publication.count({ where: { projectId: story } })).toBe(0);

    // A story's package made before (by hand here): its title and thumbnail cannot be chosen either.
    const storyRender = await db.animationRender.findFirstOrThrow({ where: { projectId: story, status: 'SUCCEEDED' } });
    const storyPkg = await packageOf(story, storyRender.id);
    await refused(await call('PUT', `/api/packages/${storyPkg.id}/title`, { title: 'Another title' }), EPISODE_PART_REFUSAL.STORY);
    await refused(await call('PUT', `/api/packages/${storyPkg.id}/thumbnail`, { layout: 'subject-dominant' }), EPISODE_PART_REFUSAL.STORY);

    // The single film: packaged, its title chosen, and its approval not refused as an episode's (the channel is not
    // connected, so the publisher answers for itself).
    const packaged = await call('POST', `/api/projects/${film.id}/package`, {});
    expect(packaged.statusCode, packaged.body).toBe(201);
    const pkg = packaged.json<{ id: string; titles: string[] }>();
    expect((await call('PUT', `/api/packages/${pkg.id}/title`, { title: pkg.titles[0] })).statusCode).toBe(200);
    const approve = await call('POST', `/api/projects/${film.id}/publish`, { privacy: 'private' });
    expect(Object.values(EPISODE_PART_REFUSAL)).not.toContain(approve.json<{ message?: string }>().message);
  });
});
