import { randomBytes, randomUUID } from 'node:crypto';
import { EPISODE_ESCALATED, EPISODE_LOOPS, EpisodeEscalatedData, type EpisodeStatus } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ConflictError, ProjectService } from '@docengine/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import { seedEpisodeFrame, type EpisodeFrameFixture } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { EPISODE_ASSEMBLER_VERSION, cutManifestHash } from '../../../episode-media/src/assemble.ts';
import { EPISODE_BUDGET_GRANTED, episodeBudget } from './budget.ts';
import { seedCall } from './cost-fixtures.ts';
import type { DirectorDeps } from './director-ctx.ts';
import { EpisodeDirector, type AdvanceResult } from './director.ts';
import { EpisodeService } from './service.ts';
import { ASSEMBLER_VERSION, MAX_ASSEMBLE_JOBS, manifestHashOf } from './steps/assembling.ts';
import { EPISODE_PACKAGING_ESTIMATE_USD } from './steps/qa.ts';

/**
 * ASSEMBLING and QA in the EpisodeDirector on a real database (A5b3): one cut per manifest hash however many looks,
 * a cut left ASSEMBLING with no live job taken over by a new job (KI-134) at most MAX_ASSEMBLE_JOBS times, a FAILED
 * cut held for the owner, QA run again while its vision review is incomplete (EPISODE_LOOPS.qaReruns), the
 * Packager's 409 waited out, and packaging refused over the frame's cap until the owner grants it. The jobs are
 * simulated (their rows written as the episode media stages would leave them) and the Packager is scripted: nothing
 * is paid. After every look the episode's committed cost stays within its cap.
 */

const db = useTestDatabase();
let directors: EpisodeDirector[] = [];

afterEach(async () => {
  for (const d of directors) {
    d.stop();
    await d.settled();
  }
  directors = [];
});

const json = (v: unknown) => v as Prisma.InputJsonValue;
const hex = () => randomBytes(16).toString('hex');

/** A scripted Packager: each call recorded; `conflict` makes it answer as a run that is paying for the cut already. */
function fakePackager(o: { conflict?: boolean } = {}) {
  const calls: string[] = [];
  const packaged = new Set<string>();
  const packager: NonNullable<DirectorDeps['packager']> = {
    packageEpisode: async (_episodeId: string, cutId: string) => {
      calls.push(cutId);
      if (o.conflict) throw new ConflictError('Cut v1 is being packaged by another run (its call to the Packager started 3 s ago): ask again once its package is stored, or after 12:00 if that run stopped');
      packaged.add(cutId);
      return {} as never;
    },
    forEpisodeCut: async (cutId: string) => (packaged.has(cutId) ? ({ shortfall: null } as never) : null),
  };
  return { packager, calls };
}

function director(o: { packager?: DirectorDeps['packager'] } = {}): EpisodeDirector {
  const d = new EpisodeDirector({ db, projects: new ProjectService({ db }), nudgeMember: () => undefined, ...(o.packager ? { packager: o.packager } : {}) });
  directors.push(d);
  return d;
}

const service = () => new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 20 });

/** An advance, then the budget rule: what the episode has committed never passes its cap. */
async function look(d: EpisodeDirector, episodeId: string): Promise<AdvanceResult> {
  const r = await d.advance(episodeId, 'test');
  const b = await episodeBudget(db, episodeId);
  expect(b.committedUsd).toBeLessThanOrEqual(b.episodeCapUsd);
  return r;
}

async function fakeAsset(projectId: string, durationMs: number) {
  const id = randomUUID();
  return db.mediaAsset.create({ data: { id, projectId, kind: 'RENDER', storageKey: `test/episode/${id}.mp4`, mimeType: 'video/mp4', sizeBytes: BigInt(1024), checksumSha256: hex(), durationMs, isMock: true } });
}

/** An episode whose every segment is RENDERED (a fake file each), its stories rendered on their projects. */
async function renderedEpisode(status: EpisodeStatus = 'ASSEMBLING'): Promise<EpisodeFrameFixture> {
  const f = await seedEpisodeFrame(db, { stories: 2, frameStatus: 'VOICE_COMPLETE', episodeStatus: status });
  for (const s of f.stories) await db.project.update({ where: { id: s.projectId }, data: { status: 'STORYBOARD_APPROVED' } });
  const segments = await db.episodeSegment.findMany({ where: { episodeId: f.episodeId, orderVersion: 1 }, orderBy: { position: 'asc' } });
  for (const s of segments) {
    const asset = await fakeAsset(s.storyProjectId ?? f.frameProjectId, s.role === 'STORY' ? 300_000 : 20_000);
    await db.episodeSegment.update({ where: { id: s.id }, data: { status: 'RENDERED', assetId: asset.id, inputHash: hex(), durationMs: asset.durationMs } });
  }
  return f;
}

const cuts = (episodeId: string) => db.episodeCut.findMany({ where: { episodeId }, orderBy: { version: 'asc' } });
const jobsOf = (projectId: string, type: 'EPISODE_ASSEMBLE' | 'EPISODE_QA') => db.job.findMany({ where: { projectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const escalations = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_ESCALATED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => EpisodeEscalatedData.parse(e.data));

/** The cut's live assembly job ends as the stage ends it: SUCCEEDED with the cut READY (a master), or FAILED. */
async function assembled(f: EpisodeFrameFixture, cutId: string, outcome: 'READY' | 'FAILED' | 'LOST' = 'READY') {
  const job = await db.job.findFirstOrThrow({ where: { projectId: f.frameProjectId, type: 'EPISODE_ASSEMBLE', status: { in: ['QUEUED', 'RUNNING'] }, input: { path: ['cutId'], equals: cutId } } });
  if (outcome === 'READY') {
    const master = await fakeAsset(f.frameProjectId, 700_000);
    await db.episodeCut.update({ where: { id: cutId }, data: { status: 'READY', assetId: master.id, durationMs: 700_000, assembleJobId: job.id, chapters: json([{ startMs: 0, title: 'The cold open', segmentKey: 'COLD_OPEN' }]) } });
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    return;
  }
  // FAILED: the stage failed the cut (failCut). LOST: the job died before it claimed the cut (the cut stays ASSEMBLING).
  if (outcome === 'FAILED') await db.episodeCut.update({ where: { id: cutId }, data: { status: 'FAILED', assembleJobId: job.id } });
  await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error: outcome === 'FAILED' ? 'ffmpeg could not join the segments (test)' : 'the worker stopped (test)', completedAt: new Date() } });
}

/** The cut's live QA job ends with its report (one per cut and QA version: a rerun replaces it). */
async function qaDone(f: EpisodeFrameFixture, cutId: string, blocking: { check: string; target: string; segmentKey?: string | null; detail: string }[]) {
  const job = await db.job.findFirstOrThrow({ where: { projectId: f.frameProjectId, type: 'EPISODE_QA', status: { in: ['QUEUED', 'RUNNING'] }, input: { path: ['cutId'], equals: cutId } } });
  const findings = json({ overallScore: blocking.length ? 40 : 90, categoryScores: {}, warnings: [], blockingErrors: blocking.map((b) => ({ ...b, segmentKey: b.segmentKey ?? null, message: b.detail })), review: { status: blocking.some((b) => b.target === 'QA') ? 'incomplete' : 'done' } });
  const report = await db.qaReport.upsert({
    where: { episodeCutId_qaVersion: { episodeCutId: cutId, qaVersion: 'episode-qa.1' } },
    create: { projectId: f.frameProjectId, episodeCutId: cutId, qaVersion: 'episode-qa.1', findings, hasBlockingErrors: blocking.length > 0, overallScore: blocking.length ? 40 : 90 },
    update: { findings, hasBlockingErrors: blocking.length > 0 },
  });
  await db.episodeCut.update({ where: { id: cutId }, data: { qaReportId: report.id } });
  await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
}

/** An episode at QA with cut v1 READY, its QA job queued (the Director's own looks: a cut, then QA). */
async function atQa(d: EpisodeDirector): Promise<{ f: EpisodeFrameFixture; cutId: string }> {
  const f = await renderedEpisode();
  await look(d, f.episodeId);
  const [cut] = await cuts(f.episodeId);
  await assembled(f, cut!.id);
  expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
  return { f, cutId: cut!.id };
}

describe('the cut', () => {
  it('is made once per manifest hash, whatever the looks and Directors, with the hash the assembler makes', async () => {
    const f = await renderedEpisode();
    const [a, b] = [director(), director()];
    const both = await Promise.all([look(a, f.episodeId), look(b, f.episodeId)]);
    expect(both.map((r) => r.outcome).sort()).toEqual(['ADVANCED', 'LEASED']);
    expect(await look(a, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'ASSEMBLING', waiting: 'cut v1 is being assembled' });
    expect(await look(b, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v1 is being assembled' });

    const [cut, ...more] = await cuts(f.episodeId);
    expect(more).toHaveLength(0);
    expect(cut).toMatchObject({ version: 1, orderVersion: 1, status: 'ASSEMBLING' });
    const jobs = await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.input).toEqual({ episodeId: f.episodeId, cutId: cut!.id });

    // The manifest: the running order's segments in playback order, hashed as @docengine/episode-media hashes it.
    const manifest = cut!.manifest as { assemblerVersion: string; segments: { key: string; assetId: string; inputHash: string }[] };
    expect(manifest.segments.map((s) => s.key)).toEqual(f.order);
    expect(ASSEMBLER_VERSION).toBe(EPISODE_ASSEMBLER_VERSION);
    expect(cut!.manifestHash).toBe(cutManifestHash(manifest));
    const reencode = { ...manifest, reencode: ['S2', 'INTRO', 'S2'] };
    expect(manifestHashOf(reencode)).toBe(cutManifestHash(reencode));
    expect(manifestHashOf(reencode)).not.toBe(cut!.manifestHash);

    // Assembled: QA reviews it, and a later look (another Director) makes no other cut of the same segments.
    await assembled(f, cut!.id);
    expect(await look(b, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
    expect(await look(a, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
    expect(await cuts(f.episodeId)).toHaveLength(1);
    expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(1);
  });

  it('left ASSEMBLING with no live job is taken over by a new job naming it (KI-134), at most MAX_ASSEMBLE_JOBS, then held; the owner gets a new cut', async () => {
    const f = await renderedEpisode();
    const d = director();
    await look(d, f.episodeId);
    const [cut] = await cuts(f.episodeId);
    for (let n = 2; n <= MAX_ASSEMBLE_JOBS; n++) {
      await assembled(f, cut!.id, 'LOST');
      expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'ASSEMBLING', waiting: 'cut v1 is being assembled' });
      const jobs = await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE');
      expect(jobs).toHaveLength(n);
      expect(jobs.every((j) => (j.input as { cutId: string }).cutId === cut!.id)).toBe(true);
      expect(await cuts(f.episodeId)).toHaveLength(1);
    }
    await assembled(f, cut!.id, 'LOST');
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'ASSEMBLING' });
    expect(held.waiting).toContain(`${MAX_ASSEMBLE_JOBS} assembly jobs did not finish it`);
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `cut-failed:${cut!.id}` });
    expect(await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE')).toHaveLength(MAX_ASSEMBLE_JOBS);

    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(d, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v2 is being assembled' });
    const after = await cuts(f.episodeId);
    expect(after.map((c) => [c.version, c.status])).toEqual([
      [1, 'ASSEMBLING'],
      [2, 'ASSEMBLING'],
    ]);
    expect(after[1]!.manifestHash).toBe(cut!.manifestHash);
    expect((await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE')).at(-1)!.input).toEqual({ episodeId: f.episodeId, cutId: after[1]!.id });
  });

  it('FAILED holds the episode and is never assembled again by itself; the owner\'s "go on" makes a new cut', async () => {
    const f = await renderedEpisode();
    const d = director();
    await look(d, f.episodeId);
    const [cut] = await cuts(f.episodeId);
    await assembled(f, cut!.id, 'FAILED');
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'ASSEMBLING' });
    expect(held.waiting).toContain('ffmpeg could not join the segments (test)');
    expect((await escalations(f.frameProjectId)).map((e) => e.key)).toEqual([`cut-failed:${cut!.id}`]);
    expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect(await cuts(f.episodeId)).toHaveLength(1);
    expect(await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE')).toHaveLength(1);

    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', waiting: 'cut v2 is being assembled' });
    expect((await cuts(f.episodeId)).map((c) => [c.version, c.status])).toEqual([
      [1, 'FAILED'],
      [2, 'ASSEMBLING'],
    ]);
    // The new cut assembled: on to QA, the failed one left as it is.
    await assembled(f, (await cuts(f.episodeId))[1]!.id);
    expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v2' });
  });

  it('goes back to production when a segment is not rendered', async () => {
    const f = await renderedEpisode();
    await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, segmentKey: 'T1' }, data: { status: 'PLANNED', assetId: null } });
    const r = await look(director(), f.episodeId);
    expect(r.status).toBe('PRODUCING');
    expect(await cuts(f.episodeId)).toHaveLength(0);
  });
});

describe('QA', () => {
  it(`runs again while its vision review is incomplete, at most ${EPISODE_LOOPS.qaReruns} times, then holds the episode`, async () => {
    const d = director();
    const { f, cutId } = await atQa(d);
    const incomplete = [{ check: 'vision-review', target: 'QA', detail: 'The vision review stopped after 4 of 9 frames (test).' }];
    for (let n = 2; n <= EPISODE_LOOPS.qaReruns + 1; n++) {
      await qaDone(f, cutId, incomplete);
      expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
      expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(n);
    }
    await qaDone(f, cutId, incomplete);
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'QA' });
    const runs = EPISODE_LOOPS.qaReruns + 1;
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'qa', code: 'rounds-exhausted', key: `qa-reruns:${cutId}:${runs}`, numbers: { runs, reruns: EPISODE_LOOPS.qaReruns } });
    expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(runs);

    // The owner's "once more": one more run.
    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
    expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(runs + 1);
  });

  it('waits out the Packager\'s 409 (another run pays for the cut) and asks again at the next look', async () => {
    const { packager, calls } = fakePackager({ conflict: true });
    const d = director({ packager });
    const { f, cutId } = await atQa(d);
    await qaDone(f, cutId, []);
    const r = await look(d, f.episodeId);
    expect(r).toMatchObject({ outcome: 'ADVANCED', status: 'QA' });
    expect(r.waiting).toMatch(/being packaged by another run/);
    expect(calls).toEqual([cutId]);
    expect(await escalations(f.frameProjectId)).toHaveLength(0);
    await look(d, f.episodeId);
    expect(calls).toEqual([cutId, cutId]);
    expect((await db.episode.findUniqueOrThrow({ where: { id: f.episodeId } })).holdReason).toBeNull();
  });

  it('does not package over the frame\'s cap: a budget hold, and the owner\'s grant pays for it', async () => {
    const { packager, calls } = fakePackager();
    const d = director({ packager });
    const { f, cutId } = await atQa(d);
    await seedCall(db, { projectId: f.frameProjectId, task: 'episode.qa.vision', actualUsd: 5.5 });
    await qaDone(f, cutId, []);
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'QA' });
    expect(calls).toHaveLength(0);
    const need = Math.ceil((5.5 + EPISODE_PACKAGING_ESTIMATE_USD - 6) * 100) / 100;
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'budget', code: 'budget', key: `package-budget:${cutId}`, choices: [{ action: 'CONTINUE', label: `Grant the frame $${need.toFixed(2)} and package it` }] });

    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    const r = await look(d, f.episodeId);
    expect(calls).toEqual([cutId]);
    const grants = await db.projectEvent.findMany({ where: { projectId: f.frameProjectId, type: EPISODE_BUDGET_GRANTED } });
    expect(grants.map((g) => (g.data as { usd: number }).usd)).toEqual([need]);
    // Packaged: FINAL is next, and this Director has no Judge.
    expect(r).toMatchObject({ status: 'QA', waiting: 'the FINAL verdict needs the Judge, and none is wired to the Director' });
  });
});
