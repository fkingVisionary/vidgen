import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ConflictError } from './errors.ts';
import type { StageHandler, StageHandlers } from './handlers.ts';
import { assertChannelAllows, assertProjectOpen, projectHold } from './holds.ts';
import { ProjectService } from './project-service.ts';
import { PostgresJobQueue } from './queue.ts';
import { JobRunner } from './runner.ts';
import { createMockStageHandlers } from './stages/mock-stages.ts';

/**
 * The channel lifecycle's holds where the pipeline keeps them (dashboard
 * package S2): the project change lock, the approval that moves a project
 * onward, and the job claim. The status is written straight to the row here:
 * what changes it (and records the change) is the channel service's
 * setChannelStatus, tested with the API.
 */

const db = useTestDatabase();

function setup(overrides: Partial<StageHandlers> = {}) {
  const projects = new ProjectService({ db });
  const queue = new PostgresJobQueue(db);
  const runner = new JobRunner({ db, queue, projects, handlers: { ...createMockStageHandlers(), ...overrides }, providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0 });
  return { projects, queue, runner };
}

const statusOf = async (id: string) => (await db.project.findUniqueOrThrow({ where: { id } })).status;
const setStatus = (channelId: string, status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED') => db.channel.update({ where: { id: channelId }, data: { status, autonomyLevel: 'L0' } });

/** A film of a channel (the pipeline's mock stages read no guide, so the channel has none). */
async function filmInChannel(projects: ProjectService, slug = 'history-economics', title = 'Tulip Mania') {
  const channel = await db.channel.findUnique({ where: { slug } }) ?? (await db.channel.create({ data: { slug, name: 'History & Economics' } }));
  const p = await projects.createProject({ ...tulipInput, title }, 'test');
  await db.project.update({ where: { id: p.id }, data: { channelId: channel.id } });
  return { channelId: channel.id, projectId: p.id };
}

const PAUSED = 'History & Economics is paused: resume it to start, approve, retry or rewind work on its films.';
const ARCHIVED = 'History & Economics is archived: bring it back to start, approve, retry or rewind work on its films.';

describe('a job that was running when its channel was paused', () => {
  it('completes and keeps its result; the next step does not start; after resume it can', async () => {
    let channelId = '';
    // The pause lands while the job runs: the handler is the job, already claimed and RUNNING.
    const research: StageHandler = {
      type: 'RESEARCH',
      mock: true,
      run: async () => {
        await setStatus(channelId, 'PAUSED');
        return { dossier: 'kept', claims: 12 };
      },
    };
    const { projects, runner, queue } = setup({ RESEARCH: research });
    const film = await filmInChannel(projects);
    channelId = film.channelId;
    const job = await projects.enqueueJob(film.projectId, { type: 'RESEARCH' }, 'test');

    expect(await runner.drain()).toBe(1);
    // Its completion was not refused: the job succeeded, its result is stored, the project moved to the review of it.
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'SUCCEEDED', error: null, result: { dossier: 'kept', claims: 12 } });
    expect(await statusOf(film.projectId)).toBe('RESEARCH_REVIEW');
    expect((await db.channel.findUniqueOrThrow({ where: { id: channelId } })).status).toBe('PAUSED');

    // The next step does not start: not approved onward, not rewound, nothing queued.
    await expect(projects.recordApproval(film.projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'test')).rejects.toThrow(PAUSED);
    await expect(projects.rewind(film.projectId, { to: 'IDEA', reason: 'again' }, 'test')).rejects.toThrow(PAUSED);
    await expect(projects.restartPhase(film.projectId, 'RESEARCH', {}, 'test', 'again')).rejects.toThrow(PAUSED);
    expect(await statusOf(film.projectId)).toBe('RESEARCH_REVIEW');
    expect(await db.approval.count({ where: { projectId: film.projectId } })).toBe(0);
    expect(await db.job.count({ where: { projectId: film.projectId, status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
    expect(await queue.claim('worker')).toBeNull();

    // After resume it can.
    await setStatus(channelId, 'ACTIVE');
    await projects.recordApproval(film.projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'test');
    expect(await statusOf(film.projectId)).toBe('RESEARCH_COMPLETE');
    await projects.enqueueJob(film.projectId, { type: 'STORY_MINING' }, 'test');
    expect(await runner.drain()).toBe(1);
    expect(await statusOf(film.projectId)).toBe('STORY_SELECTION');
  });

  it('fails as it would have: the failure is recorded, and the retry waits for the channel', async () => {
    let channelId = '';
    const research: StageHandler = {
      type: 'RESEARCH',
      mock: true,
      run: async () => {
        await setStatus(channelId, 'PAUSED');
        throw new Error('the vendor timed out');
      },
    };
    const { projects, runner } = setup({ RESEARCH: research });
    const film = await filmInChannel(projects);
    channelId = film.channelId;
    const job = await projects.enqueueJob(film.projectId, { type: 'RESEARCH' }, 'test');

    // The failed attempt is recorded and the job goes back to the queue, where it waits: it is not claimed while paused.
    expect(await runner.drain()).toBe(1);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'QUEUED', attempts: 1 });
    expect(await db.projectEvent.count({ where: { jobId: job.id, type: 'JOB_RETRY_SCHEDULED' } })).toBe(1);
    expect(await runner.drain()).toBe(0);
    // A person's retry of a job is refused too.
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED' } });
    await db.project.update({ where: { id: film.projectId }, data: { status: 'FAILED', failedFromStatus: 'RESEARCHING' } });
    await expect(projects.retryJob(job.id, 'test')).rejects.toThrow(PAUSED);
  });
});

describe('the job claim', () => {
  it('leaves a queued job of a paused channel where it is, takes the others, and takes it after resume', async () => {
    const { projects, queue, runner } = setup();
    const held = await filmInChannel(projects);
    const heldJob = await projects.enqueueJob(held.projectId, { type: 'RESEARCH' }, 'test');
    // Queued after it: a film of no channel, and a film of another, active channel.
    const free = await projects.createProject({ ...tulipInput, title: 'No channel' }, 'test');
    const freeJob = await projects.enqueueJob(free.id, { type: 'RESEARCH' }, 'test');
    const other = await filmInChannel(projects, 'say-what', 'Another channel');
    const otherJob = await projects.enqueueJob(other.projectId, { type: 'RESEARCH' }, 'test');

    await setStatus(held.channelId, 'PAUSED');
    // The paused channel's job is the oldest, and does not block the queue behind it.
    expect((await queue.claim('w1'))?.id).toBe(freeJob.id);
    expect((await queue.claim('w1'))?.id).toBe(otherJob.id);
    expect(await queue.claim('w1')).toBeNull();
    expect(await db.job.findUniqueOrThrow({ where: { id: heldJob.id } })).toMatchObject({ status: 'QUEUED', attempts: 0, lockedBy: null });

    // Archived: the same.
    await setStatus(held.channelId, 'ARCHIVED');
    expect(await queue.claim('w1')).toBeNull();
    expect(await runner.drain()).toBe(0);

    // Resumed: claimed and run as normal.
    await setStatus(held.channelId, 'ACTIVE');
    expect(await runner.drain()).toBe(1);
    expect(await db.job.findUniqueOrThrow({ where: { id: heldJob.id } })).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(await statusOf(held.projectId)).toBe('RESEARCH_REVIEW');
  });
});

describe('the change lock and the approval', () => {
  it('refuse every start in a channel that is paused or archived, in one sentence, and take a rejection', async () => {
    const { projects, runner } = setup();
    const film = await filmInChannel(projects);
    await projects.enqueueJob(film.projectId, { type: 'RESEARCH' }, 'test');
    await runner.drain();

    for (const [status, sentence] of [['PAUSED', PAUSED], ['ARCHIVED', ARCHIVED]] as const) {
      await setStatus(film.channelId, status);
      const refusal = await projects.enqueueJob(film.projectId, { type: 'RESEARCH' }, 'test').catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ConflictError);
      expect((refusal as ConflictError).message).toBe(sentence);
      await expect(projects.recordApproval(film.projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'test')).rejects.toThrow(sentence);
      await expect(projects.animationRenderJob(film.projectId, 'test', 'a render', async () => ({ input: {}, data: {} }) as never)).rejects.toThrow(sentence);
      await expect(projects.exploreAngles(film.projectId, {} as never, 'test')).rejects.toThrow(sentence);
    }
    // A rejection starts nothing: it is taken, with its note.
    await projects.recordApproval(film.projectId, { gate: 'RESEARCH', decision: 'REJECTED', notes: 'thin sources' }, 'test');
    expect(await db.approval.findFirstOrThrow({ where: { projectId: film.projectId } })).toMatchObject({ decision: 'REJECTED', notes: 'thin sources' });
    expect(await db.job.count({ where: { projectId: film.projectId, status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
  });

  it('hold nothing of a film in no channel, or in an active one', async () => {
    const { projects } = setup();
    const film = await filmInChannel(projects);
    const free = await projects.createProject({ ...tulipInput, title: 'No channel' }, 'test');
    await assertProjectOpen(db, film.projectId, 'JUDGE');
    await assertProjectOpen(db, free.id, 'PUBLISH');
    expect(await projectHold(db, film.projectId, 'PACKAGE')).toBeNull();
    await assertChannelAllows(db, film.channelId, 'IDEAS_BATCH');
    await assertChannelAllows(db, 'history-economics', 'GUIDE_VERSION');

    await setStatus(film.channelId, 'PAUSED');
    expect(await projectHold(db, film.projectId, 'PACKAGE')).toBe('History & Economics is paused: resume it to package its videos.');
    expect(await projectHold(db, free.id, 'PACKAGE')).toBeNull();
    // What only an archived channel refuses.
    await assertChannelAllows(db, film.channelId, 'GUIDE_VERSION');
    await assertChannelAllows(db, 'history-economics', 'SIGN_IN');
    await setStatus(film.channelId, 'ARCHIVED');
    await expect(assertChannelAllows(db, 'history-economics', 'SIGN_IN')).rejects.toThrow('History & Economics is archived: bring it back to connect a publishing account.');
    await expect(assertChannelAllows(db, film.channelId, 'GUIDE_VERSION')).rejects.toThrow('History & Economics is archived: bring it back to change its guide.');
  });
});
