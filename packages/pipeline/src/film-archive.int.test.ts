import type { JobType } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ConflictError } from './errors.ts';
import { assertProjectOpen, projectHold } from './holds.ts';
import { ProjectService } from './project-service.ts';
import { PostgresJobQueue } from './queue.ts';
import { JobRunner } from './runner.ts';
import { createMockStageHandlers } from './stages/mock-stages.ts';

/**
 * Archiving a film (dashboard package S2, the audit's F3): an archived film
 * starts nothing and is rewound nowhere until a person brings it back; it
 * then behaves as before; and a film that was never archived goes through
 * the same statuses with the same events as it always did.
 */

const db = useTestDatabase();

function setup() {
  const projects = new ProjectService({ db });
  const queue = new PostgresJobQueue(db);
  const runner = new JobRunner({ db, queue, projects, handlers: createMockStageHandlers(), providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0 });
  return { projects, queue, runner };
}

const row = (id: string) => db.project.findUniqueOrThrow({ where: { id } });
const sentence = (words: string) => `"Tulip Mania" is archived: bring it back to ${words}.`;
const WORK = sentence('start, approve, retry or rewind work on it');

describe('an archived film', () => {
  it('refuses enqueue, retry, rewind, restart and an approval onward, and behaves as before once brought back', async () => {
    const { projects, runner, queue } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await runner.drain();
    expect((await row(p.id)).status).toBe('RESEARCH_REVIEW');

    const archived = await projects.archiveProject(p.id, { reason: 'the old channel is folded' }, 'owner');
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.status).toBe('RESEARCH_REVIEW'); // where it was: archiving moves nothing
    expect(await db.projectEvent.findFirstOrThrow({ where: { projectId: p.id, type: 'PROJECT_ARCHIVED' } })).toMatchObject({ message: 'Archived by owner: the old channel is folded', data: { actor: 'owner', reason: 'the old channel is folded' } });

    const refusal = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test').catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ConflictError);
    expect((refusal as ConflictError).message).toBe(WORK);
    await expect(projects.rewind(p.id, { to: 'IDEA', reason: 'again' }, 'test')).rejects.toThrow(WORK);
    await expect(projects.restartPhase(p.id, 'RESEARCH', {}, 'test', 'again')).rejects.toThrow(WORK);
    await expect(projects.recordApproval(p.id, { gate: 'RESEARCH', decision: 'APPROVED' }, 'test')).rejects.toThrow(WORK);
    await expect(projects.exploreAngles(p.id, {} as never, 'test')).rejects.toThrow(WORK);
    // The paid paths that pass no lock ask the same thing.
    await expect(assertProjectOpen(db, p.id, 'PACKAGE')).rejects.toThrow(sentence('package it'));
    expect(await projectHold(db, p.id, 'JUDGE')).toBe(sentence('ask the Judge about it'));
    expect(await projectHold(db, p.id, 'PUBLISH')).toBe(sentence('publish it'));
    expect(await row(p.id)).toMatchObject({ status: 'RESEARCH_REVIEW', archivedAt: archived.archivedAt });
    expect(await queue.claim('w')).toBeNull();
    expect(await db.approval.count({ where: { projectId: p.id } })).toBe(0);

    // Archived again: nothing changes, and no second event.
    expect((await projects.archiveProject(p.id, { reason: 'again' }, 'owner')).archivedAt).toEqual(archived.archivedAt);
    expect(await db.projectEvent.count({ where: { projectId: p.id, type: 'PROJECT_ARCHIVED' } })).toBe(1);

    // Brought back: where it was, and everything works.
    const back = await projects.unarchiveProject(p.id, { reason: 'one more film first' }, 'owner');
    expect(back).toMatchObject({ archivedAt: null, status: 'RESEARCH_REVIEW' });
    expect(await db.projectEvent.findFirstOrThrow({ where: { projectId: p.id, type: 'PROJECT_UNARCHIVED' } })).toMatchObject({ message: 'Brought back by owner: one more film first', data: { actor: 'owner', reason: 'one more film first' } });
    expect((await projects.unarchiveProject(p.id, {}, 'owner')).archivedAt).toBeNull();
    expect(await db.projectEvent.count({ where: { projectId: p.id, type: 'PROJECT_UNARCHIVED' } })).toBe(1);
    await projects.recordApproval(p.id, { gate: 'RESEARCH', decision: 'APPROVED' }, 'test');
    await projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'test');
    expect(await runner.drain()).toBe(1);
    expect((await row(p.id)).status).toBe('STORY_SELECTION');
    await projects.rewind(p.id, { to: 'RESEARCH_REVIEW', reason: 'look again' }, 'test');
    expect((await row(p.id)).status).toBe('RESEARCH_REVIEW');
  });

  it('retries nothing: a failed job of it waits for the film to be brought back', async () => {
    const { projects, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    const job = await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'the vendor timed out', completedAt: new Date() } });
    await db.project.update({ where: { id: p.id }, data: { status: 'FAILED', failedFromStatus: 'RESEARCHING' } });
    await projects.archiveProject(p.id, { reason: 'not worth another try' }, 'owner');
    await expect(projects.retryJob(job.id, 'test')).rejects.toThrow(WORK);
    await projects.unarchiveProject(p.id, {}, 'owner');
    const retry = await projects.retryJob(job.id, 'test');
    await runner.drain();
    expect(await db.job.findUniqueOrThrow({ where: { id: retry.id } })).toMatchObject({ status: 'SUCCEEDED' });
    expect((await row(p.id)).status).toBe('RESEARCH_REVIEW');
  });

  it('still takes a rejection at its gate (it starts nothing)', async () => {
    const { projects, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await runner.drain();
    await projects.archiveProject(p.id, { reason: 'folded' }, 'owner');
    await projects.recordApproval(p.id, { gate: 'RESEARCH', decision: 'FLAGGED', notes: 'thin sources' }, 'test');
    expect(await db.approval.findFirstOrThrow({ where: { projectId: p.id } })).toMatchObject({ decision: 'FLAGGED', notes: 'thin sources' });
    expect(await db.job.count({ where: { projectId: p.id, status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
  });
});

describe('archiving a film', () => {
  it('is refused while a job is queued or running, or a video of it waits to upload', async () => {
    const { projects, queue, runner } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await expect(projects.archiveProject(p.id, { reason: 'folded' }, 'owner')).rejects.toThrow('"Tulip Mania" cannot be archived yet: a RESEARCH job is queued. Wait for it to finish, then archive it.');
    const claimed = await queue.claim('other-worker');
    await expect(projects.archiveProject(p.id, { reason: 'folded' }, 'owner')).rejects.toThrow('"Tulip Mania" cannot be archived yet: a RESEARCH job is running. Wait for it to finish, then archive it.');
    // The job that was running completes as it would have (the runner marks the job, then settles the project).
    await db.job.update({ where: { id: claimed!.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await db.$transaction((tx) => projects.onJobSucceeded(tx, { ...claimed!, status: 'SUCCEEDED' }));
    expect((await row(p.id)).status).toBe('RESEARCH_REVIEW');

    const channel = await db.channel.create({ data: { slug: 'history-economics', name: 'History & Economics' } });
    const publication = await db.publication.create({ data: { projectId: p.id, channelId: channel.id, renderId: '01a51000-0000-7000-8000-000000000001', title: 'Tulip Mania', approvedBy: 'owner' } });
    for (const status of ['SCHEDULED', 'UPLOADING', 'WAITING']) {
      await db.publication.update({ where: { id: publication.id }, data: { status } });
      await expect(projects.archiveProject(p.id, { reason: 'folded' }, 'owner')).rejects.toThrow('"Tulip Mania" cannot be archived yet: a video of it is approved for publishing and not uploaded yet. Wait for the upload, then archive it.');
    }
    expect((await row(p.id)).archivedAt).toBeNull();
    expect(await db.projectEvent.count({ where: { projectId: p.id, type: 'PROJECT_ARCHIVED' } })).toBe(0);
    // Uploaded, or failed: nothing is under way.
    for (const status of ['PUBLISHED', 'FAILED']) {
      await db.publication.update({ where: { id: publication.id }, data: { status } });
      expect((await projects.archiveProject(p.id, { reason: 'folded' }, 'owner')).archivedAt).not.toBeNull();
      await projects.unarchiveProject(p.id, {}, 'owner');
    }
    expect(runner).toBeDefined();
  });

  it('is for films only, needs a reason, and a project that does not exist is not found', async () => {
    const { projects } = setup();
    const p = await projects.createProject(tulipInput, 'test');
    await db.project.update({ where: { id: p.id }, data: { kind: 'EPISODE_STORY' } });
    await expect(projects.archiveProject(p.id, { reason: 'folded' }, 'owner')).rejects.toThrow(/only a film is archived here/);
    await expect(projects.unarchiveProject(p.id, {}, 'owner')).rejects.toThrow(/only a film is brought back here/);
    await db.project.update({ where: { id: p.id }, data: { kind: 'FILM' } });
    await expect(projects.archiveProject(p.id, { reason: '  ' }, 'owner')).rejects.toThrow();
    await expect(projects.archiveProject(p.id, {} as never, 'owner')).rejects.toThrow();
    await expect(projects.archiveProject('01a51000-0000-7000-8000-000000000009', { reason: 'folded' }, 'owner')).rejects.toThrow(/not found/i);
    expect((await row(p.id)).archivedAt).toBeNull();
  });
});

describe('a film that was never archived', () => {
  it('goes through the same statuses with the same events as one archived and brought back on the way (less the two archive events)', async () => {
    const { projects, runner } = setup();
    /** Research, its gate, story mining; archived and brought back between each step when asked. */
    const make = async (title: string, archiveOnTheWay: boolean) => {
      const p = await projects.createProject({ ...tulipInput, title }, 'test');
      const pause = async () => {
        if (!archiveOnTheWay) return;
        await projects.archiveProject(p.id, { reason: 'on hold' }, 'owner');
        await projects.unarchiveProject(p.id, {}, 'owner');
      };
      const run = async (type: JobType) => {
        await projects.enqueueJob(p.id, { type }, 'test');
        await runner.drain();
        await pause();
      };
      await pause();
      await run('RESEARCH');
      await projects.recordApproval(p.id, { gate: 'RESEARCH', decision: 'APPROVED' }, 'test');
      await pause();
      await run('STORY_MINING');
      await run('STORY_ARCHITECTURE');
      const project = await row(p.id);
      // Each event with its message (less the project's own title, its ids and how long a job took, which differ between the two films).
      const events = (await db.projectEvent.findMany({ where: { projectId: p.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map(
        (e) => `${e.type}: ${e.message.replaceAll(title, 'the film').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').replace(/ in \d+ms$/, ' in <n>ms')}`,
      );
      const jobs = (await db.job.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'asc' } })).map((j) => `${j.type} ${j.status} ${j.attempts} ${j.phaseSeq}`);
      return { status: project.status, phaseSeq: project.phaseSeq, failedFromStatus: project.failedFromStatus, archivedAt: project.archivedAt, events, jobs };
    };
    const never = await make('Never archived', false);
    const archived = await make('Archived on the way', true);
    expect(never.status).toBe('STORY_REVIEW');
    expect(never.events.some((e) => e.startsWith('PROJECT_ARCHIVED') || e.startsWith('PROJECT_UNARCHIVED'))).toBe(false);
    expect(archived.events.filter((e) => e.startsWith('PROJECT_ARCHIVED'))).toHaveLength(5);
    expect({ ...archived, events: archived.events.filter((e) => !e.startsWith('PROJECT_ARCHIVED') && !e.startsWith('PROJECT_UNARCHIVED')) }).toEqual(never);
  });
});
