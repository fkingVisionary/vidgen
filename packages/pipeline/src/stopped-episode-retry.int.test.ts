import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import type { StageHandler } from './handlers.ts';
import { ProjectService } from './project-service.ts';
import { PostgresJobQueue } from './queue.ts';
import { JobRunner, RENDER_STOPPED_NOTE } from './runner.ts';
import { createMockStageHandlers } from './stages/mock-stages.ts';

/**
 * KI-381: a job running when its episode is stopped, which then fails with retries left, is never queued again (it
 * ends CANCELLED, as the stop leaves a queued one); nor is one of a member archived while it ran. A live member's
 * retry, and a film's, are as before.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
/** A five-story anthology format, as Say What?'s guide states it. */
const ANTHOLOGY = {
  key: 'ANTHOLOGY',
  label: 'Five-story anthology',
  totalMinutes: { min: 25, max: 36 },
  stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } },
  parts: [
    { part: 'COLD_OPEN', seconds: { min: 30, max: 60 } },
    { part: 'INTRO', seconds: { min: 20, max: 40 } },
    { part: 'STORY', seconds: null },
    { part: 'TRANSITION', seconds: { min: 5, max: 15 } },
    { part: 'CONCLUSION', seconds: { min: 45, max: 90 } },
  ],
};
const PROFILE = { editorial: { formats: [ANTHOLOGY, HISTORY_ECONOMICS_PROFILE.editorial.formats[0]!], defaultFormat: 'ANTHOLOGY' } };

function setup(handler: StageHandler) {
  const projects = new ProjectService({ db });
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects, handlers: { ...createMockStageHandlers(), RESEARCH: handler }, providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0 });
  return { projects, runner };
}

let n = 0;
/** An episode with its frame and one story, as the pitch and the commissioning make them. */
async function episodeWithStory(projects: ProjectService) {
  n += 1;
  const channel = await db.channel.create({ data: { slug: `stopped-${n}`, name: `Stopped ${n}`, niche: null } });
  const g = await db.channelStyleGuide.create({ data: { channelId: channel.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules), profile: json(PROFILE) } });
  const pin = { channelId: channel.id, channelGuideId: g.id, format: 'ANTHOLOGY' };
  const frame = await projects.createProject({ title: 'Episode (producing)', topic: 'An anthology episode of true stories' }, 'director', { kind: 'EPISODE_FRAME', ...pin });
  const episode = await db.episode.create({ data: { channelId: channel.id, channelGuideId: g.id, frameProjectId: frame.id, status: 'PRODUCING', storyCapUsd: 16, episodeCapUsd: 90, createdBy: 'director' } });
  await db.project.update({ where: { id: frame.id }, data: { episodeId: episode.id } });
  const story = await projects.createProject({ title: 'The Great Stink', topic: 'London, summer 1858', targetMinutesMin: 4, targetMinutesMax: 7 }, 'director', { kind: 'EPISODE_STORY', episodeId: episode.id, ...pin });
  return { episodeId: episode.id, frameId: frame.id, storyId: story.id };
}

/** A research step that fails with a transient error `failures` times, doing `during` first on each try (what happens while it runs). */
function failing(failures: number, during: () => Promise<unknown> = async () => {}): StageHandler & { calls: number } {
  const h = {
    type: 'RESEARCH' as const,
    mock: true,
    calls: 0,
    async run() {
      h.calls++;
      await during();
      if (h.calls <= failures) throw new Error('transient (test)');
      return { ok: true };
    },
  };
  return h;
}

const jobOf = (id: string) => db.job.findUniqueOrThrow({ where: { id } });
const eventsOf = (jobId: string) => db.projectEvent.findMany({ where: { jobId, type: { not: 'JOB_QUEUED' } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { type: true, message: true } });

describe("a job of a stopped episode's member that fails with retries left (KI-381)", () => {
  it('is not queued again when its episode is stopped while it runs: it ends CANCELLED, the error kept', async () => {
    let stop: () => Promise<unknown> = async () => undefined;
    const handler = failing(5, () => stop());
    const { projects, runner } = setup(handler);
    const ep = await episodeWithStory(projects);
    // The owner stops the episode while the story's job runs (EpisodeService.cancel leaves a RUNNING job alone).
    stop = () => db.episode.update({ where: { id: ep.episodeId }, data: { status: 'CANCELLED' } });
    const job = await projects.enqueueJob(ep.storyId, { type: 'RESEARCH' }, 'test');
    await runner.drain();

    expect(handler.calls).toBe(1);
    expect(await jobOf(job.id)).toMatchObject({ status: 'CANCELLED', attempts: 1, error: 'Error: transient (test)', lockedBy: null, completedAt: expect.any(Date) });
    expect(await eventsOf(job.id)).toEqual([{ type: 'JOB_CANCELLED', message: 'RESEARCH attempt 1/3 failed and is not tried again: its episode was stopped: Error: transient (test)' }]);
    expect(await db.job.count({ where: { projectId: ep.storyId, status: 'QUEUED' } })).toBe(0);
    // Nothing failed the story: its status is as the job left it.
    expect((await db.project.findUniqueOrThrow({ where: { id: ep.storyId } })).status).not.toBe('FAILED');
  });

  it("is not queued again for the episode's frame either, nor for a member archived while it ran", async () => {
    let during: () => Promise<unknown> = async () => undefined;
    const handler = failing(5, () => during());
    const { projects, runner } = setup(handler);

    const stopped = await episodeWithStory(projects);
    during = () => db.episode.update({ where: { id: stopped.episodeId }, data: { status: 'CANCELLED' } });
    // The frame's own jobs are written by the Director, not enqueued through the service: a row as it writes them.
    const frameRow = await db.job.create({ data: { projectId: stopped.frameId, type: 'RESEARCH', status: 'QUEUED', phaseSeq: 0 } });
    await runner.drain();
    expect(await jobOf(frameRow.id)).toMatchObject({ status: 'CANCELLED', attempts: 1 });

    const replaced = await episodeWithStory(projects);
    during = () => db.project.update({ where: { id: replaced.storyId }, data: { archivedAt: new Date() } });
    const job = await projects.enqueueJob(replaced.storyId, { type: 'RESEARCH' }, 'test');
    await runner.drain();
    expect(await jobOf(job.id)).toMatchObject({ status: 'CANCELLED', attempts: 1 });
    expect((await eventsOf(job.id)).map((e) => e.message)).toEqual(['RESEARCH attempt 1/3 failed and is not tried again: its project is archived: Error: transient (test)']);
  });

  it("closes the render of a story whose episode is stopped while a try of the render fails: no row waits for a try nobody makes", async () => {
    const projects = new ProjectService({ db });
    const ep = await episodeWithStory(projects);
    const script = await db.script.create({ data: { projectId: ep.storyId, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: ep.storyId, scriptId: script.id, version: 1 } });
    const job = await db.job.create({ data: { projectId: ep.storyId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 0 } });
    const render = await db.animationRender.create({ data: { projectId: ep.storyId, storyboardId: board.id, storyboardVersion: 1, status: 'RUNNING', jobId: job.id, maxCostUsd: 1 } });
    const handler: StageHandler = {
      type: 'ANIMATION_RENDER',
      mock: true,
      async run() {
        // The owner stops the episode while the render runs; the try then fails with tries left, and the render's own
        // code leaves its row waiting for the next one.
        await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'CANCELLED' } });
        await db.animationRender.update({ where: { id: render.id }, data: { status: 'QUEUED', error: 'Retrying: Error: transient (test)' } });
        throw new Error('transient (test)');
      },
    };
    const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects, handlers: { ...createMockStageHandlers(), ANIMATION_RENDER: handler }, providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0 });
    await runner.drain();

    expect(await jobOf(job.id)).toMatchObject({ status: 'CANCELLED', attempts: 1, error: 'Error: transient (test)' });
    const closed = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
    expect(closed).toMatchObject({ status: 'FAILED', error: 'This render was not finished: its episode was stopped while the render was being made.', finishedAt: expect.any(Date) });
    expect(closed.error).toBe(RENDER_STOPPED_NOTE.EPISODE_CANCELLED);
  });

  it("is retried as before while its episode goes on, and a film's is retried as it always was", async () => {
    const handler = failing(1);
    const { projects, runner } = setup(handler);
    const live = await episodeWithStory(projects);
    const job = await projects.enqueueJob(live.storyId, { type: 'RESEARCH' }, 'test');
    await runner.drain();
    expect(handler.calls).toBe(2);
    expect(await jobOf(job.id)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect((await eventsOf(job.id)).map((e) => e.type)).toEqual(['JOB_RETRY_SCHEDULED', 'JOB_SUCCEEDED']);

    const filmHandler = failing(1);
    const film = setup(filmHandler);
    const p = await film.projects.createProject(tulipInput, 'test');
    const filmJob = await film.projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await film.runner.drain();
    expect(filmHandler.calls).toBe(2);
    expect(await jobOf(filmJob.id)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
  });
});
