import type { EpisodePageView, ProjectDetailView, ResearchView } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { seedEpisodeFrame, type EpisodeFrameFixture } from '../../../test/fixtures/episode-frame.ts';
import { rendered } from '../../../test/fixtures/episode-production.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * KI-995: a story's title comes from its pitch and is shown in the finished video. The owner can change it from the
 * Research page until the presenter's parts that show it are made. The stories are invented and nothing is generated
 * (MOCK providers): what a render leaves is written by hand.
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

async function start(more: Record<string, string> = {}) {
  const env = parseEnv({
    DATABASE_URL: process.env.TEST_DATABASE_URL!,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WEB_DIST_DIR: '/nonexistent',
    EPISODES_ENABLED: 'true',
    QA_MODEL: 'a-model-of-its-own',
    ...more,
  });
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  const app = await buildApp(c);
  open.push({ app, c });
  const rename = (id: string, payload: object) =>
    app.inject({ method: 'PATCH', url: `/api/projects/${id}/title`, payload, headers: { 'x-studio-action': '1' } });
  const research = async (id: string) => {
    const res = await app.inject({ url: `/api/projects/${id}/research` });
    return res.json<ResearchView>();
  };
  return { app, c, rename, research };
}

const NEW = 'One Box Was Lighter Than the Others';
const story = (id: string) => db.project.findUniqueOrThrow({ where: { id }, select: { title: true, slug: true } });
const changes = (projectId: string) => db.projectEvent.findMany({ where: { projectId, type: 'STORY_TITLE_CHANGED' } });
/** The presenter's part before the second story, as its render leaves it. */
const partMade = (f: EpisodeFrameFixture) =>
  db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, segmentKey: 'T1' }, data: { status: 'RENDERED' } });

/** The presenter's lines written, as the episode's writer leaves them: one part with this text. */
async function linesWritten(f: EpisodeFrameFixture, text: string, status: 'IN_REVIEW' | 'REJECTED' = 'IN_REVIEW') {
  const version = (await db.script.count({ where: { projectId: f.frameProjectId } })) + 1;
  const script = await db.script.create({ data: { projectId: f.frameProjectId, version, status } });
  const scene = await db.scene.create({ data: { scriptId: script.id, sceneKey: 'seq-1', sortOrder: 0, title: 'T1' } });
  const narration = await db.sceneNarration.create({
    data: {
      sceneId: scene.id,
      languageVersionId: f.frameLanguageVersionId,
      text,
      wordCount: 5,
      estimatedDurationSec: 2,
    },
  });
  await db.scriptBlock.create({
    data: {
      scriptId: script.id,
      narrationId: narration.id,
      blockKey: '1.1',
      sortOrder: 0,
      text,
      generatedText: text,
      infoClass: 'FRAMING',
      delivery: {},
      visual: {},
      wordCount: 5,
      estimatedDurationSec: 2,
    },
  });
}

describe("PATCH /api/projects/:id/title: a story's title is the owner's to change (KI-995)", () => {
  it('changes the title alone, with its history: the address and the pitch keep theirs', async () => {
    const s = await start();
    const f = await seedEpisodeFrame(db);
    const { projectId } = f.stories[1]!;
    const before = await story(projectId);
    expect((await s.research(projectId)).titleClosed).toBeNull();

    const res = await s.rename(projectId, { title: `  One Box Was\n Lighter Than the Others ` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<ProjectDetailView>().title).toBe(NEW);
    expect(await story(projectId)).toEqual({ title: NEW, slug: before.slug });
    const pitched = await db.episodeCandidate.findUniqueOrThrow({ where: { projectId }, select: { title: true } });
    expect(pitched.title).toBe(before.title);
    const [change] = await changes(projectId);
    expect(change!.message).toBe(`Its owner changed the title from "${before.title}" to "${NEW}"`);
    expect(change!.data).toMatchObject({ from: before.title, to: NEW });

    // The same title again is no change, and a title nobody could read whole is refused.
    expect((await s.rename(projectId, { title: NEW })).statusCode).toBe(200);
    for (const title of ['', '   ', 'x'.repeat(101)]) {
      expect((await s.rename(projectId, { title })).statusCode).toBe(400);
    }
    expect(await changes(projectId)).toHaveLength(1);
    expect((await story(projectId)).title).toBe(NEW);
  });

  it("is closed while the presenter's parts are made, and once they are, until a new order is to be made", async () => {
    const s = await start();
    const f = await seedEpisodeFrame(db);
    const { projectId } = f.stories[1]!;
    const { title } = await story(projectId);
    const refused = async (why: RegExp) => {
      const res = await s.rename(projectId, { title: NEW });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json<{ message: string }>().message).toMatch(why);
      expect((await s.research(projectId)).titleClosed).toMatch(why);
      expect((await story(projectId)).title).toBe(title);
    };
    const job = await db.job.create({
      data: { projectId: f.frameProjectId, type: 'EPISODE_FRAME_RENDER', status: 'RUNNING', phaseSeq: 1, input: {} },
    });
    await refused(/are being made now/);
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED' } });
    await partMade(f);
    await refused(/are made already/);
    // A new running order: its parts are planned again, and read the title when they are made.
    await db.episode.update({ where: { id: f.episodeId }, data: { orderVersion: 2 } });
    expect((await s.rename(projectId, { title: NEW })).statusCode).toBe(200);
  });

  it("refuses a film and the presenter's own lines, and shows no such field for a film", async () => {
    const s = await start();
    const f = await seedEpisodeFrame(db);
    const film = await s.c.projects.createProject(tulipInput, 'test');
    for (const id of [film.id, f.frameProjectId]) {
      const res = await s.rename(id, { title: NEW });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json<{ message: string }>().message).toContain('Only the title of a story in an episode');
    }
    expect(await s.research(film.id)).not.toHaveProperty('titleClosed');
  });
});

describe("a story's new title on its episode's page (KI-995)", () => {
  it('is on its lane, and the pitch list keeps the one it was pitched with', async () => {
    const s = await start();
    const f = await seedEpisodeFrame(db);
    const { projectId } = f.stories[1]!;
    const { title } = await story(projectId);
    await s.rename(projectId, { title: NEW });
    const res = await s.app.inject({ url: `/api/episodes/${f.episodeId}` });
    const page = res.json<EpisodePageView>();
    expect(page.progress.stories.map((x) => x.title)).toContain(NEW);
    expect(page.progress.stories.map((x) => x.title)).not.toContain(title);
    expect(page.candidates.find((c) => c.projectId === projectId)!.title).toBe(title);
  });
});

describe('what is said beside the title before it is changed, and after (KI-995)', () => {
  const notes = async (s: Awaited<ReturnType<typeof start>>, id: string) => (await s.research(id)).titleNotes;

  it('that the presenter says it already, and then that they still say the earlier one', async () => {
    const s = await start();
    const f = await seedEpisodeFrame(db);
    const { projectId } = f.stories[1]!;
    const { title } = await story(projectId);
    expect(await notes(s, projectId)).toEqual([]);
    await linesWritten(f, `Next up, a story I call: ${title.toUpperCase()}!`);
    expect(await notes(s, projectId)).toEqual([expect.stringMatching(/^The presenter says this title in the lines/)]);
    // Another story's page says nothing of it.
    expect(await notes(s, f.stories[0]!.projectId)).toEqual([]);

    await s.rename(projectId, { title: NEW });
    const after = [
      `The presenter still says an earlier title, “${title}”, in the lines already written.`,
      `On the episode's page you may still see “${title}”: that is the title it was pitched with.`,
    ];
    expect(await notes(s, projectId)).toEqual(after);
    // Lines turned down are written again, and new ones that do not say it say nothing wrong.
    await linesWritten(f, `Next up: ${title}.`, 'REJECTED');
    expect(await notes(s, projectId)).toEqual(after.slice(1));
    await linesWritten(f, 'Next up, a box that weighed too little.');
    expect(await notes(s, projectId)).toEqual(after.slice(1));
    // Where the title cannot be changed any more there is no field to say it beside.
    await partMade(f);
    expect(await notes(s, projectId)).toEqual([]);
  });

  it('that a finished video is staged anew under another title, only where its scenes would be kept', async () => {
    const f = await seedEpisodeFrame(db);
    const { projectId } = f.stories[1]!;
    const off = await start();
    const on = await start({ ANIMATION_KEEP_STAGING: 'on' });
    expect(await notes(on, projectId)).toEqual([]);
    await rendered(db, projectId);
    expect(await notes(off, projectId)).toEqual([]);
    expect(await notes(on, projectId)).toEqual([expect.stringContaining('its next video is made from new scenes')]);
  });
});
