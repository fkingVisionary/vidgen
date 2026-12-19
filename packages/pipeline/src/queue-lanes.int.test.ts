import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ProjectService } from './project-service.ts';
import { PostgresJobQueue } from './queue.ts';
import { JobRunner } from './runner.ts';
import { createMockStageHandlers } from './stages/mock-stages.ts';

const db = useTestDatabase();
const projects = new ProjectService({ db });
const preview = new PostgresJobQueue(db, 'preview');
const production = new PostgresJobQueue(db, 'production');
const runner = (queue: PostgresJobQueue) => new JobRunner({
  db, queue, projects, handlers: createMockStageHandlers(), providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0, lockTimeoutMs: 10_000,
});
const sample = { sample: { channelId: 'test', fixture: 'dancing-plague' } };

describe('preview lane', () => {
  it('routes only sample renders to the preview worker and recovers expired attempts on their own lane', async () => {
    const project = await projects.createProject(tulipInput, 'test');
    const base = { projectId: project.id, phaseSeq: 0 };
    const first = await db.job.create({ data: { ...base, type: 'ANIMATION_RENDER', input: sample } });
    const regular = await db.job.create({ data: { ...base, type: 'ANIMATION_RENDER', input: { storyboardId: 'full' } } });
    expect(await production.claim('film')).toMatchObject({ id: regular.id, attempts: 1 });
    expect(await production.claim('film')).toBeNull();
    expect(await preview.claim('preview')).toMatchObject({ id: first.id, attempts: 1 });
    await db.job.updateMany({ data: { lockedAt: new Date(0) } });
    expect(await runner(preview).recoverAbandoned()).toBe(1);
    expect(await db.job.findUnique({ where: { id: regular.id } })).toMatchObject({ status: 'RUNNING', lockedBy: 'film', attempts: 1 });
    expect(await runner(production).recoverAbandoned()).toBe(1);
    expect(await production.claim('film2')).toMatchObject({ id: regular.id, attempts: 2 });
    expect(await preview.claim('preview2')).toMatchObject({ id: first.id, attempts: 2 });
  });

  it('prevents two overlapping preview replicas from claiming two queued samples', async () => {
    const project = await projects.createProject(tulipInput, 'test');
    const row = { projectId: project.id, phaseSeq: 0, type: 'ANIMATION_RENDER' as const, input: sample };
    await db.job.createMany({ data: [row, row] });
    const claims = await Promise.all(['a', 'b', 'c'].map((id) => preview.claim(id)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await preview.claim('next')).toBeNull();
    await db.job.updateMany({ where: { status: 'RUNNING' }, data: { status: 'SUCCEEDED' } });
    expect(await preview.claim('next')).toMatchObject({ attempts: 1 });
  });

  it('keeps other previews and episode media on production, and preserves the shared queue by default', async () => {
    const project = await projects.createProject(tulipInput, 'test');
    const base = { projectId: project.id, phaseSeq: 0 };
    await db.job.createMany({ data: [
      { ...base, type: 'ANIMATION_RENDER', input: { soundPreview: {} } },
      { ...base, type: 'EPISODE_FRAME_RENDER', input: sample },
      { ...base, type: 'EPISODE_ASSEMBLE' },
      { ...base, type: 'ANIMATION_RENDER', input: ['sample'] },
    ] });
    expect(await preview.claim('preview')).toBeNull();
    for (let i = 0; i < 4; i++) expect(await production.claim('film')).toBeTruthy();
    const job = await db.job.create({ data: { ...base, type: 'ANIMATION_RENDER', input: sample } });
    expect(await new PostgresJobQueue(db).claim('shared')).toMatchObject({ id: job.id });
  });
});
