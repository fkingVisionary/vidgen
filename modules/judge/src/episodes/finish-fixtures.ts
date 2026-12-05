import { randomBytes, randomUUID } from 'node:crypto';
import type { EpisodeStatus } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { seedEpisodeFrame, type EpisodeFrameFixture } from '../../../../test/fixtures/episode-frame.ts';
import type { DirectorDeps } from './director-ctx.ts';
import { applyFix, loadProducingFix, producingFixDecision, type FinishState, type FixAction } from './steps/assembling.ts';
import type { AnyHandler } from './steps/index.ts';
import { watched } from './steps/waiting.ts';

/**
 * Rows and fakes for the integration tests of the episode's last steps (assembly.int.test.ts, final.int.test.ts): an
 * episode whose segments are rendered, the episode media jobs ended as their stages end them (a cut READY or FAILED, a
 * QA report), a scripted Packager and animation service, and a stand-in for production (A5b2's PRODUCING) that moves
 * the episode on once every segment is rendered. Test code only; nothing in production imports it.
 */

const json = (v: unknown) => v as Prisma.InputJsonValue;
const hex = () => randomBytes(16).toString('hex');

export const QA_VERSION = 'episode-qa.1';

/** A fake file (no bytes stored: the Director reads only its row). */
export async function fakeAsset(db: Database, projectId: string, durationMs: number) {
  const id = randomUUID();
  return db.mediaAsset.create({ data: { id, projectId, kind: 'RENDER', storageKey: `test/episode/${id}.mp4`, mimeType: 'video/mp4', sizeBytes: BigInt(1024), checksumSha256: hex(), durationMs, isMock: true } });
}

/** A segment rendered again (a new file and input hash), as production leaves it. */
export async function segmentRendered(db: Database, episodeId: string, key: string, projectId: string, durationMs = 300_000) {
  const asset = await fakeAsset(db, projectId, durationMs);
  await db.episodeSegment.updateMany({ where: { episodeId, segmentKey: key }, data: { status: 'RENDERED', assetId: asset.id, inputHash: hex(), durationMs } });
  return asset;
}

/** An episode of `stories` stories at `status` whose every segment is RENDERED (a fake file each), its stories rendered on their projects. */
export async function renderedEpisode(db: Database, o: { stories?: number; status?: EpisodeStatus } = {}): Promise<EpisodeFrameFixture> {
  const f = await seedEpisodeFrame(db, { stories: o.stories ?? 2, frameStatus: 'VOICE_COMPLETE', episodeStatus: o.status ?? 'ASSEMBLING' });
  for (const s of f.stories) await db.project.update({ where: { id: s.projectId }, data: { status: 'STORYBOARD_APPROVED' } });
  const segments = await db.episodeSegment.findMany({ where: { episodeId: f.episodeId, orderVersion: 1 }, orderBy: { position: 'asc' } });
  for (const s of segments) await segmentRendered(db, f.episodeId, s.segmentKey, s.storyProjectId ?? f.frameProjectId, s.role === 'STORY' ? 300_000 : 20_000);
  return f;
}

/** The cut's live assembly job ends as the stage ends it: SUCCEEDED with the cut READY (a master), FAILED with the cut FAILED (failCut), or LOST (it died before it claimed the cut, which stays ASSEMBLING). */
export async function assembled(db: Database, f: Pick<EpisodeFrameFixture, 'frameProjectId'>, cutId: string, outcome: 'READY' | 'FAILED' | 'LOST' = 'READY') {
  const job = await db.job.findFirstOrThrow({ where: { projectId: f.frameProjectId, type: 'EPISODE_ASSEMBLE', status: { in: ['QUEUED', 'RUNNING'] }, input: { path: ['cutId'], equals: cutId } } });
  if (outcome === 'READY') {
    const master = await fakeAsset(db, f.frameProjectId, 700_000);
    await db.episodeCut.update({ where: { id: cutId }, data: { status: 'READY', assetId: master.id, durationMs: 700_000, assembleJobId: job.id, chapters: json([{ startMs: 0, title: 'The cold open', segmentKey: 'COLD_OPEN' }]) } });
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    return;
  }
  if (outcome === 'FAILED') await db.episodeCut.update({ where: { id: cutId }, data: { status: 'FAILED', assembleJobId: job.id } });
  await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error: outcome === 'FAILED' ? 'ffmpeg could not join the segments (test)' : 'the worker stopped (test)', completedAt: new Date() } });
}

export interface QaFindingSeed {
  check: string;
  target: string;
  segmentKey?: string | null;
  detail: string;
}

/** The cut's live QA job ends with its report (one per cut and QA version: a rerun replaces it). */
export async function qaDone(db: Database, f: Pick<EpisodeFrameFixture, 'frameProjectId'>, cutId: string, blocking: QaFindingSeed[] = [], warnings: { ref: string; message: string }[] = []) {
  const job = await db.job.findFirstOrThrow({ where: { projectId: f.frameProjectId, type: 'EPISODE_QA', status: { in: ['QUEUED', 'RUNNING'] }, input: { path: ['cutId'], equals: cutId } } });
  const score = blocking.length ? 40 : 90;
  const findings = json({
    overallScore: score,
    categoryScores: {},
    warnings: warnings.map((w) => ({ ...w, source: 'vision' })),
    blockingErrors: blocking.map((b) => ({ ...b, segmentKey: b.segmentKey ?? null, message: b.detail })),
    review: { status: blocking.some((b) => b.target === 'QA') ? 'incomplete' : 'done' },
  });
  const report = await db.qaReport.upsert({
    where: { episodeCutId_qaVersion: { episodeCutId: cutId, qaVersion: QA_VERSION } },
    create: { projectId: f.frameProjectId, episodeCutId: cutId, qaVersion: QA_VERSION, findings, hasBlockingErrors: blocking.length > 0, overallScore: score },
    update: { findings, hasBlockingErrors: blocking.length > 0, overallScore: score },
  });
  await db.episodeCut.update({ where: { id: cutId }, data: { qaReportId: report.id } });
  await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
}

/** A scripted Packager: each call recorded; `conflict` answers as a run that pays for the cut already (409). */
export function fakePackager(o: { conflict?: boolean } = {}) {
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

/** A scripted animation service: every render asked for is recorded and gets its AnimationRender row (QUEUED), as the real one leaves it. */
export function fakeAnimation(db: Database, o: { totalUsd?: number | null; blocked?: string | null } = {}) {
  const renders: { projectId: string; storyboardId: string; maxCostUsd: number; fixes: Record<string, string[]> | undefined; renderId: string }[] = [];
  const animation: NonNullable<DirectorDeps['fixes']>['animation'] = {
    estimate: async (_projectRef: string, storyboardId: string, version?: number) => ({ storyboardId, version: version ?? 1, totalUsd: o.totalUsd === undefined ? 1.5 : o.totalUsd, blocked: o.blocked ?? null }) as never,
    render: async (projectId, req, actor, opts) => {
      const row = await db.animationRender.create({ data: { projectId, storyboardId: req.storyboardId, storyboardVersion: req.version, maxCostUsd: req.maxCostUsd, createdBy: actor } });
      renders.push({ projectId, storyboardId: req.storyboardId, maxCostUsd: req.maxCostUsd, fixes: opts?.fixes, renderId: row.id });
      return { render: { id: row.id }, job: {} } as never;
    },
  };
  return { animation, renders };
}

/** An approved storyboard of a story (what its render again is made from). */
export async function approvedStoryboard(db: Database, story: { projectId: string; scriptId: string }) {
  return db.storyboard.create({ data: { projectId: story.projectId, scriptId: story.scriptId, version: 1, status: 'APPROVED', scope: 'FULL' } });
}

/**
 * A stand-in for production (A5b2's PRODUCING, with no frame script or narration to make here): on a sent-back cut it
 * first does what PRODUCING does for the fix (producingFixDecision: its routes asked for, a failed one again once),
 * then the episode goes on to assembly once every segment of its running order is RENDERED. Watched as PRODUCING is
 * (steps/waiting.ts): a fix production never takes up is held `stalled`.
 */
export const PRODUCING_STAND_IN: AnyHandler = watched<FixAction, FinishState>({
  load: (ctx, snap) => loadProducingFix(ctx.db, snap),
  decide: (snap, s) => {
    const fix = producingFixDecision(snap, s);
    if (fix) return fix;
    const open = s.segments.filter((x) => x.status !== 'RENDERED');
    return open.length ? { kind: 'wait', why: `production renders ${open.map((x) => x.key).join(', ')} (test stand-in)` } : { kind: 'status', to: 'ASSEMBLING', reason: 'Every segment is rendered (test stand-in for production)' };
  },
  apply: (ctx, snap, action, s) => applyFix(ctx, snap, s, action),
});
