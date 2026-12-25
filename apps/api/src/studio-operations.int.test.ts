import { randomUUID } from 'node:crypto';
import type { EpisodeNeedView, OpenEpisode, OpenEpisodes, StudioOperationsView } from '@docengine/core';
import Fastify from 'fastify';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedEpisodeFrame } from '../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { episodeAlerts, studioOperationsRoutes, studioOperationsSnapshot } from './studio-operations.ts';

const db = useTestDatabase();
// Use the same clock as PostgreSQL's lock, heartbeat and work timestamps.
let now: Date;
beforeEach(async () => {
  const [row] = await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
  now = row!.at;
});
const ago = (ms: number) => new Date(+now - ms);
const old = 31 * 86_400_000;
const snapshot = (uptime = 10) => studioOperationsSnapshot(db, 900_000, uptime);
const call = { kind: 'AI', provider: 'writer', operation: 'generateObject', status: 'SUCCEEDED' } as const;

describe('studio operations', () => {
  it('returns a private empty snapshot, with a grace period for the first heartbeat', async () => {
    const app = Fastify();
    try {
      await studioOperationsRoutes(app, { db, env: { NODE_ENV: 'test', JOB_LOCK_TIMEOUT_MS: 900_000 } });
      const res = await app.inject('/api/studio/operations');
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toContain('no-store');
      const view = res.json<StudioOperationsView>();
      expect(view).toMatchObject({ totals: { calls: 0, spentUsd: 0 }, alerts: [], jobs: [], costPerApprovedMinuteUsd: null, byProject: [], byStage: [], byProvider: [] });
      expect(Date.parse(view.generatedAt) - Date.parse(view.since)).toBe(30 * 86_400_000);
      expect((await snapshot(61_000)).alerts.map((a) => a.kind)).toEqual(['heartbeat', 'heartbeat']);
    } finally {
      await app.close();
    }
  });

  it('reconciles estimates, vendor overrides, failed and unassigned work, with no raw provider or progress data', async () => {
    const sentinel = 'PRIVATE_PROMPT_OR_TOKEN';
    const { id: projectId } = await db.project.create({ data: { slug: 'test', title: 'Film', topic: sentinel } });
    const { id: jobId } = await db.job.create({ data: { projectId, type: 'SCRIPT', phaseSeq: 1, status: 'RUNNING', attempts: 3, lockedAt: ago(1_000), startedAt: ago(90_000), checkpoint: { steps: { result: sentinel } }, input: { prompt: sentinel } } });
    const job = { ...call, projectId, jobId, completedAt: ago(100), request: { prompt: sentinel }, response: { token: sentinel } };
    await db.providerCall.createMany({ data: [
      { ...job, actualCostUsd: 1.2, estimatedCostUsd: 20, costBasis: 'VENDOR_REPORTED' },
      { ...job, status: 'FAILED', error: sentinel, estimatedCostUsd: 0.123456, costBasis: 'ESTIMATED' },
      { ...call, costBasis: 'UNPRICED' },
      { ...call, status: 'RUNNING' },
      { ...call, estimatedCostUsd: 0.1, provider: 'image', kind: 'IMAGE', costBasis: 'ESTIMATED' },
      { ...call, estimatedCostUsd: 99, isMock: true },
      { ...call, actualCostUsd: 100, startedAt: ago(old) },
    ] });
    await db.projectEvent.create({ data: { projectId, jobId, type: 'JOB_PROGRESS', data: { secret: sentinel }, message: sentinel } });
    const v = await snapshot();
    expect(v.totals).toEqual({ calls: 5, actualUsd: 1.2, estimatedUsd: 0.223456, spentUsd: 1.423456, failedCalls: 1, failedUsd: 0.123456, unpricedCalls: 1, pendingCalls: 1 });
    expect(v.byProvider.map((r) => [r.key, r.spentUsd])).toEqual([['writer', 1.323456], ['image', 0.1]]);
    expect(v.byStage[0]).toMatchObject({ key: 'SCRIPT', calls: 2 });
    expect(v.byProject.map((r) => [r.key, r.label, r.spentUsd])).toEqual([[projectId, 'Film', 1.323456], [null, 'Unassigned', 0.1]]);
    expect(v).toMatchObject({ retryAttempts: 2, retriedJobs: 1, queue: { running: 1, stalled: 0 }, jobs: [{ id: jobId, checkpoint: 'Checkpoint saved · 2 provider calls completed', checkpointAt: expect.any(String) }] });
    expect(v.alerts.map((a) => a.kind)).toEqual(['unpriced']);
    expect(JSON.stringify(v)).not.toContain(sentinel);
  });

  it('counts one accepted cut and its lifetime story costs, independently of other 30-day spend', async () => {
    const f = await seedEpisodeFrame(db, { episodeStatus: 'APPROVED' });
    const { id } = await db.episodeCut.create({ data: { episodeId: f.episodeId, version: 1, orderVersion: 1, status: 'APPROVED', durationMs: 120_000, manifest: {}, manifestHash: 'hash' } });
    const decision = { projectId: f.frameProjectId, episodeCutId: id, gate: 'FINAL_VIDEO', decision: 'APPROVED', projectStatus: 'APPROVED' } as const;
    await db.approval.createMany({ data: [decision, decision] });
    await db.providerCall.createMany({ data: [
      { ...call, projectId: f.frameProjectId, estimatedCostUsd: 4 },
      { ...call, projectId: f.stories[0]!.projectId, actualCostUsd: 6, startedAt: ago(old), status: 'FAILED' },
      { ...call, estimatedCostUsd: 45 },
    ] });
    expect(await snapshot()).toMatchObject({ totals: { spentUsd: 49 }, approvedMinutes: 2, approvedEpisodes: 1, approvedUsd: 10, costPerApprovedMinuteUsd: 5 });
    await db.providerCall.create({ data: { ...call, projectId: f.frameProjectId, costBasis: 'UNPRICED' } });
    expect((await snapshot()).costPerApprovedMinuteUsd).toBeNull();
  });

  it('reports active conditions and clears them on recovery without changing the queue', async () => {
    const f = await seedEpisodeFrame(db);
    const projectId = f.frameProjectId;
    const j = await db.job.create({ data: { projectId, type: 'SCRIPT', status: 'RUNNING', attempts: 1, phaseSeq: 1, startedAt: ago(4_000_000), lockedAt: ago(950_000) } });
    await db.job.create({ data: { projectId, type: 'VOICE', phaseSeq: 1, status: 'FAILED', attempts: 1, completedAt: ago(1_000) } });
    await db.job.create({ data: { projectId, type: 'VOICE', phaseSeq: 1, status: 'QUEUED', runAfter: ago(-10_000) } });
    const pub = await db.publication.create({ data: { projectId, channelId: f.channel.channelId, renderId: randomUUID(), title: 'Upload', publishAt: ago(20_000), approvedBy: 'Test' } });
    await db.episode.update({ where: { id: f.episodeId }, data: { holdReason: 'budget: PRIVATE_HOLD', heldAt: ago(10_000) } });
    await db.studioHeartbeat.createMany({ data: [
      { id: 'worker-old', role: 'worker', seenAt: ago(200_000), startedAt: ago(300_000) },
      { id: 'worker-new', role: 'worker', seenAt: ago(1_000), startedAt: ago(2_000) },
      { id: 'scheduler', role: 'scheduler', seenAt: ago(55_000), startedAt: ago(60_000) },
    ] });
    const v = await snapshot();
    expect(v).toMatchObject({ queue: { running: 1, stalled: 1, queued: 1 }, failedJobs: 1, heartbeats: [{ status: 'healthy' }, { status: 'stale' }] });
    expect(v.alerts.map((a) => a.kind).sort()).toEqual(['budget', 'heartbeat', 'overdue', 'stalled']);
    expect(v.alerts.map((a) => a.id)).toEqual((await snapshot()).alerts.map((a) => a.id));
    expect(JSON.stringify(v)).not.toContain('PRIVATE_HOLD');
    await db.job.update({ where: { id: j.id }, data: { lockedAt: now } });
    await db.episode.update({ where: { id: f.episodeId }, data: { holdReason: null, heldAt: null, status: 'AWAITING_APPROVAL' } });
    await db.studioHeartbeat.update({ where: { id: 'scheduler' }, data: { seenAt: now } });
    await db.publication.update({ where: { id: pub.id }, data: { status: 'FAILED' } });
    expect((await snapshot()).alerts.map((a) => a.kind)).toEqual(['delivery', 'approval']);
  });

  it('bounds project and job detail without truncating totals or losing unassigned costs', async () => {
    const projects = Array.from({ length: 45 }, (_, i) => ({ id: randomUUID(), slug: `film-${i}`, title: `Film ${i}`, topic: 'Subject' }));
    await db.project.createMany({ data: projects });
    await db.job.createMany({ data: projects.map((p) => ({ type: 'SCRIPT' as const, phaseSeq: 1, projectId: p.id })) });
    await db.providerCall.createMany({ data: [...projects.map((p) => ({ ...call, projectId: p.id, estimatedCostUsd: 1 })), { ...call, actualCostUsd: 0.05 }] });
    const s = await snapshot();
    expect(s.jobs).toHaveLength(32);
    expect(s.queue.queued).toBe(45);
    expect(s.byProject).toHaveLength(42);
    expect(s.byProject.find((r) => r.key === 'other')).toMatchObject({ calls: 5, spentUsd: 5 });
    expect(s.byProject.find((r) => r.key === null)?.spentUsd).toBe(0.05);
    expect(s.totals.spentUsd).toBe(45.05);
  });

  it('respects publication backoff, paused channels, fresh uploads and replacement publications', async () => {
    const f = await seedEpisodeFrame(db, { episodeStatus: 'APPROVED' });
    const channelId = f.channel.channelId;
    const base = { projectId: f.frameProjectId, channelId, renderId: randomUUID(), title: 'Deliver', approvedBy: 'Test' };
    const pub = await db.publication.create({ data: { ...base, createdAt: ago(20 * 60_000), publishAt: null } });
    const alerts = async () => (await snapshot()).alerts.map((a) => a.kind);
    expect(await alerts()).toEqual(['overdue']);
    await db.channel.update({ where: { id: channelId }, data: { status: 'PAUSED' } });
    expect(await alerts()).toEqual([]);
    await db.channel.update({ where: { id: channelId }, data: { status: 'ACTIVE' } });
    const where = { id: pub.id };
    await db.publication.update({ where, data: { status: 'WAITING', notBefore: ago(-60_000) } });
    expect(await alerts()).toEqual([]);
    await db.publication.update({ where, data: { notBefore: ago(60_000) } });
    expect(await alerts()).toEqual([]);
    await db.publication.update({ where, data: { notBefore: ago(18 * 60_000) } });
    expect(await alerts()).toEqual(['overdue']);
    await db.publication.update({ where, data: { status: 'UPLOADING', updatedAt: ago(30_000), publishAt: ago(15_000) } });
    expect(await alerts()).toEqual([]);
    await db.publication.update({ where, data: { updatedAt: ago(31 * 60_000) } });
    expect(await alerts()).toEqual(['overdue']);
    expect((await db.publication.findUniqueOrThrow({ where })).status).toBe('UPLOADING');
    await db.publication.update({ where, data: { status: 'FAILED' } });
    await db.publication.create({ data: { ...base, status: 'PUBLISHED' } });
    expect(await alerts()).toEqual([]);
  });

  it('matches lifetime spend and stage retries to one episode without multiplying job time or exposing private data', async () => {
    const f = await seedEpisodeFrame(db, { stories: 3 });
    const projectId = f.stories[0]!.projectId;
    await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, segmentKey: { in: ['S1', 'INTRO'] } }, data: { status: 'RENDERED' } });
    const prev = await db.job.create({ data: { projectId, type: 'SCRIPT', phaseSeq: 1, status: 'FAILED', attempts: 1, startedAt: ago(35_000), completedAt: ago(30_000) } });
    const retry = await db.job.create({ data: { projectId, type: 'SCRIPT', phaseSeq: 1, status: 'SUCCEEDED', attempts: 2, startedAt: ago(24_000), completedAt: ago(11_000) } });
    await db.projectEvent.create({ data: { projectId, jobId: retry.id, type: 'JOB_QUEUED', data: { retryOf: prev.id }, message: 'PRIVATE_RETRY' } });
    await db.providerCall.createMany({ data: [
      { ...call, projectId, jobId: prev.id, status: 'FAILED', actualCostUsd: 1.5, estimatedCostUsd: 4 },
      { ...call, projectId, jobId: retry.id, estimatedCostUsd: 0.5, request: { episodeId: f.episodeId } },
      { ...call, projectId: null, jobId: retry.id, estimatedCostUsd: 1, request: { episodeId: f.episodeId } },
      { ...call, projectId: f.frameProjectId, actualCostUsd: 3, durationMs: 500, startedAt: ago(old) },
      { ...call, projectId: null, actualCostUsd: 2, durationMs: 50, request: { episodeId: f.episodeId, prompt: 'PRIVATE_PROMPT' } },
      { ...call, projectId: null, estimatedCostUsd: 90 },
      { ...call, projectId, estimatedCostUsd: 50, isMock: true },
    ] });
    const view = await snapshot();
    expect(view.recentEpisodes).toHaveLength(1);
    expect(view.recentEpisodes![0]).toMatchObject({
      id: f.episodeId, spentUsd: 8, estimatedUsd: 1.5, actualUsd: 6.5, calls: 5, failedCalls: 1, failedUsd: 1.5,
      renderedStories: 1, totalStories: 3, retryAttempts: 2, failedJobs: 1,
      lastRecovery: 'Script retry completed', lastRecoveryAt: ago(11_000).toISOString(),
      stages: [
        { label: 'Script', jobCount: 2, failedJobs: 1, retryAttempts: 2, elapsedMs: 18_000, spentUsd: 3 },
        { label: 'Direct calls', jobCount: 0, elapsedMs: 550, spentUsd: 5 },
      ],
    });
    expect(JSON.stringify(view)).not.toContain('PRIVATE_');
    const { id: jobId } = await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'RUNNING', attempts: 1, phaseSeq: 1, startedAt: ago(8_000), lockedAt: ago(100) } });
    const asset = await db.mediaAsset.create({ data: { projectId, kind: 'IMAGE', storageKey: 'PRIVATE_KEY', mimeType: 'image/png' } });
    await db.providerCall.create({ data: { ...call, projectId, jobId, outputAssetId: asset.id, actualCostUsd: 0.2 } });
    await db.projectEvent.create({ data: { projectId, jobId, type: 'JOB_PROGRESS', data: { step: 'render', progress: 0.238, note: 'PRIVATE_NOTE' }, message: 'PRIVATE_NOTE' } });
    const running = await snapshot();
    expect(running.jobs[0]?.checkpoint).toContain('Rendering 24% · 1 asset saved');
    expect(JSON.stringify(running)).not.toContain('PRIVATE_');
  });

  it('reports only the three newest episodes and keeps zero-spend jobs', async () => {
    const f = await seedEpisodeFrame(db);
    await db.episode.update({ where: { id: f.episodeId }, data: { createdAt: ago(old) } });
    for (let i = 1; i <= 3; i++) {
      const frame = await db.project.create({ data: { title: 'Frame', slug: 'f-' + i, topic: 'Theme', kind: 'EPISODE_FRAME' } });
      await db.episode.create({ data: {
        frameProjectId: frame.id, channelId: f.channel.channelId, channelGuideId: f.channel.guideId, createdBy: 'test', theme: 'Episode ' + i,
        status: 'PUBLISHED', storyCapUsd: 10, episodeCapUsd: 60, createdAt: ago(i * 60_000), updatedAt: ago(30_000),
      } });
      await db.job.create({ data: { type: 'SCRIPT', phaseSeq: 1, projectId: frame.id } });
    }
    const episodes = (await snapshot()).recentEpisodes!;
    expect(episodes.map((e) => e.title)).toEqual(['Episode 1', 'Episode 2', 'Episode 3']);
    expect(episodes[0]).toMatchObject({ elapsedMs: 30_000, calls: 0, lastRecovery: null, stages: [{ label: 'Script', spentUsd: 0, elapsedMs: null, jobCount: 1 }] });
  });

  it('KI-976: what waits inside an open episode is said beside its hold, failures first, each once with an id that lasts as long as the wait', async () => {
    const f = await seedEpisodeFrame(db);
    await db.episode.update({ where: { id: f.episodeId }, data: { theme: 'Tiny causes', holdReason: 'order: PRIVATE_HOLD', heldAt: ago(10_000) } });
    const need = (o: Partial<EpisodeNeedView>): EpisodeNeedView => ({ kind: 'STEP', title: '“The Edict”: approve its script', detail: 'PRIVATE_DETAIL', story: 2, href: '/projects/p2/script', action: 'Open the script', since: ago(5_000).toISOString(), projectId: 'p2', card: 'STAGE_GATE', ...o });
    const open = (needsYou: EpisodeNeedView[], unread: OpenEpisodes['unread'] = []): OpenEpisodes => ({ unread, read: [{ id: f.episodeId, title: 'Tiny causes', progress: { needsYou, channelNote: null } } as unknown as OpenEpisode] });
    const hold: EpisodeNeedView = { kind: 'HOLD', title: 'On hold', detail: null, story: null, href: null, action: 'Answer', since: null };
    const waits = open([hold, need({}), need({ title: '“Stone Money”: try its animation again', projectId: 'p3', card: 'RENDER_FAILED' })]);

    const v = await studioOperationsSnapshot(db, 900_000, 10, waits);
    expect(v.alerts.map((a) => [a.kind, a.severity, a.projectId, a.message])).toEqual([
      ['failed', 'critical', 'p3', 'Tiny causes: “Stone Money”: try its animation again.'],
      ['approval', 'info', null, 'Review the hold for Tiny causes.'],
      ['approval', 'info', 'p2', 'Tiny causes: “The Edict”: approve its script.'],
    ]);
    expect(JSON.stringify(v)).not.toContain('PRIVATE_');
    // The same wait keeps its id; a new one (the story came to its gate again) is a new alert.
    const [id] = episodeAlerts(open([need({})])).map((a) => a.id);
    expect(episodeAlerts(open([need({ detail: null })]))[0]!.id).toBe(id);
    expect(episodeAlerts(open([need({ since: ago(1_000).toISOString() })]))[0]!.id).not.toBe(id);
  });

  it('KI-976: no more than sixteen of them, the longest waiting kept; one that could not be read is said; none while episodes are off', () => {
    const need = (i: number): EpisodeNeedView => ({ kind: 'STEP', title: `Story ${i}`, detail: null, story: i, href: null, action: 'Open', since: new Date(1_000 * i).toISOString(), projectId: `p${i}`, card: 'STAGE_GATE' });
    const channel = { id: 'c1', slug: 'say-what', name: 'Say What?' };
    const read = [{ id: 'e1', title: 'Tiny causes', progress: { needsYou: Array.from({ length: 20 }, (_, i) => need(20 - i)), channelNote: null } } as unknown as OpenEpisode];
    const alerts = episodeAlerts({ read, unread: [{ id: 'e2', title: 'Laws that backfired', href: '/episodes/e2', channel }] });
    expect(alerts).toHaveLength(17);
    expect(alerts[0]).toMatchObject({ kind: 'stalled', severity: 'warning', episodeId: 'e2', message: 'What waits for you on Laws that backfired could not be read just now. Open Making to see.' });
    expect(alerts[1]).toMatchObject({ projectId: 'p1' });
    expect(alerts.at(-1)).toMatchObject({ projectId: 'p16' });
    expect(episodeAlerts('failed')).toMatchObject([{ kind: 'stalled', episodeId: null, projectId: null }]);
    expect(episodeAlerts(null)).toEqual([]);
  });
});
