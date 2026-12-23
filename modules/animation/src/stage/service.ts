import { randomUUID } from 'node:crypto';
import { AnimationRenderReport, AnimationRenderRequest, type AnimationEstimateView, type AnimationRenderStatus, type AnimationRenderView } from '@docengine/core';
import type { AnimationRender, Database, Job, Project } from '@docengine/database';
import { ConflictError, NotFoundError, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { CastLibrary } from '../cast/service.ts';
import { eligibleTracks } from '../music/library.ts';
import { estimateRender, unpricedImageModel } from './estimate.ts';
import { loadRenderInputs } from './inputs.ts';
import { loadKeptCast } from './keep.ts';
import { withoutOwed } from './owed.ts';

/**
 * Animated renders for the API: the estimate shown before a render is
 * confirmed, the confirmed request (refused for a version that is not this
 * project's, not that version, or not approved; above the server ceiling or
 * above the request's own; while another render runs), and the read models.
 * A render never moves the project.
 */

export interface AnimationServiceDeps {
  db: Database;
  projects: ProjectService;
  providers: ProviderSet;
  /** ANIMATION_MAX_COST_USD: the most one render may spend. */
  ceilingUsd: number;
  /** The ANIMATION_RENDER stage is real here (the AI provider is configured); else a render is refused. */
  realStage: boolean;
  /** ANIMATION_QA_MODEL (the vision checks' model), for the estimate. */
  qaModel?: string;
  /** The model the render's AI calls run on (ANIMATION_MODEL, else AI_MODEL): the estimate is priced at it. */
  aiModel?: string;
  /** ANIMATION_DIRECTOR_REVIEW is on: the estimate counts the director's reads and the most re-staging it may ask for (SW-133). */
  directReview?: boolean;  /**
   * ANIMATION_KEY_GUARD as the render has it (KI-895): the estimate then counts a story's drawings as its render will
   * see them (a new story's people, places and things are new pictures, whatever the library holds under their plain
   * keys). Absent: off, the library as it is found by plain keys.
   */
  keyGuard?: 'on' | 'off';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

type RenderRow = AnimationRender & { job: Pick<Job, 'status' | 'error'> | null };

/** A render row as the dashboard reads it (a queued render whose job was cancelled or failed reads FAILED, with the job's error). */
export function toRenderView(r: RenderRow): AnimationRenderView {
  const jobGone = r.job && (r.job.status === 'CANCELLED' || r.job.status === 'FAILED') && (r.status === 'QUEUED' || r.status === 'RUNNING');
  const report = r.report === null ? null : AnimationRenderReport.safeParse(r.report);
  return {
    id: r.id,
    projectId: r.projectId,
    storyboardId: r.storyboardId,
    storyboardVersion: r.storyboardVersion,
    voiceAssemblyId: r.voiceAssemblyId,
    status: (jobGone ? 'FAILED' : r.status) as AnimationRenderStatus,
    jobId: r.jobId,
    assetId: r.assetId,
    videoUrl: r.assetId ? `/api/media/${r.assetId}` : null,
    estimateUsd: num(r.estimatedCostUsd),
    maxCostUsd: Number(r.maxCostUsd),
    costUsd: num(r.costUsd),
    error: jobGone ? (r.job!.error ?? `The render's job was ${r.job!.status.toLowerCase()}`) : r.error,
    checksPassed: r.checksPassed,
    report: report?.success ? report.data : null,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
  };
}

export class AnimationService {
  constructor(private readonly deps: AnimationServiceDeps) {}

  private async project(ref: string): Promise<Project> {
    const { db } = this.deps;
    const p = UUID.test(ref) ? await db.project.findUnique({ where: { id: ref } }) : await db.project.findUnique({ where: { slug: ref } });
    if (!p) throw new NotFoundError('Project', ref);
    return p;
  }

  /** The project's storyboard version (by id, at the version given). */
  private async version(project: Project, storyboardId: string, version?: number) {
    const row = await this.deps.db.storyboard.findUnique({ where: { id: storyboardId }, select: { id: true, projectId: true, version: true, status: true, voiceAssemblyId: true } });
    if (!row || row.projectId !== project.id) throw new NotFoundError('Storyboard', storyboardId);
    if (version !== undefined && row.version !== version) throw new ConflictError(`Storyboard ${storyboardId} is v${row.version}, not v${version}: reload the page`);
    return row;
  }

  private async running(projectId: string): Promise<Job | null> {
    return this.deps.db.job.findFirst({ where: { projectId, type: 'ANIMATION_RENDER', status: { in: ['QUEUED', 'RUNNING'] } } });
  }

  /** What a render of the version would cost, and why it would be refused now (if it would). */
  async estimate(projectRef: string, storyboardId: string, version?: number): Promise<AnimationEstimateView> {
    const { db, providers, ceilingUsd } = this.deps;
    const project = await this.project(projectRef);
    const row = await this.version(project, storyboardId, version);
    const channel = project.channelId ? await db.channel.findUnique({ where: { id: project.channelId }, select: { id: true, slug: true, name: true } }) : null;
    const base: AnimationEstimateView = {
      storyboardId: row.id,
      version: row.version,
      status: row.status,
      shots: 0,
      stageShots: 0,
      mappedShots: 0,
      sections: 0,
      aiCalls: 0,
      aiUsd: null,
      newImages: 0,
      imageUsdEach: null,
      imagesUsd: null,
      totalUsd: null,
      modelRedraws: 0,
      ceilingUsd,
      channel,
      eligibleTracks: 0,
      blocked: null,
      mock: { ai: providers.ai.info.mock, image: providers.image.info.mock, storage: providers.storage.info.mock },
    };
    const blocked: string[] = [];
    if (!this.deps.realStage) blocked.push('An animated render needs the real choreographer: configure the AI provider (it is a MOCK stage here)');
    if (row.status !== 'APPROVED') blocked.push(`Storyboard v${row.version} is ${row.status.toLowerCase().replace('_', ' ')}: only an approved version is rendered`);
    const active = await this.running(project.id);
    if (active) blocked.push(`An animated render is already ${active.status.toLowerCase()} (job ${active.id})`);
    try {
      const loaded = await loadRenderInputs(db, { projectId: project.id, storyboardId: row.id, version: row.version });
      // The approved pictures drawn with another image model are drawn again by the render: counted as new (KI-680).
      const lib = await CastLibrary.forChannel({ db, providers, guide: loaded.guide }, loaded.guide.channelId);
      const owed = await withoutOwed(db, lib, loaded.guide.channelId, loaded.cast);
      const inputs = owed.owed ? { ...loaded, cast: owed.cast } : loaded;
      // The story's own drawings as its render decides them (KI-895): the switch, and the kept plan's mark where one is kept.
      const guard = this.deps.keyGuard === 'on' ? { keyGuard: 'on' as const, kept: await loadKeptCast(providers.storage, project.id) } : { keyGuard: 'off' as const };
      const opts = { ...(this.deps.qaModel ? { qaModel: this.deps.qaModel } : {}), ...(this.deps.aiModel ? { model: this.deps.aiModel } : {}), ...(this.deps.directReview ? { directReview: true } : {}), ...guard };
      const e = estimateRender(inputs, providers, project.title, opts);
      // Of those, the ones this story would use (the library's other pictures are drawn again when a story asks for them).
      const modelRedraws = owed.owed ? e.newImages - estimateRender(loaded, providers, project.title, opts).newImages : 0;
      const tracks = await eligibleTracks(db, inputs.guide);
      Object.assign(base, { shots: inputs.shots.length, stageShots: e.stageShots, mappedShots: e.mappedShots, sections: e.sections, aiCalls: e.aiCalls, aiUsd: e.aiUsd, newImages: e.newImages, imageUsdEach: e.imageUsdEach, imagesUsd: e.imagesUsd, totalUsd: e.totalUsd, modelRedraws, eligibleTracks: tracks.length });
      const unpriced = unpricedImageModel(inputs.guide, providers.image);
      if (unpriced) blocked.push(unpriced);
      else if (e.totalUsd === null) blocked.push('The render cannot be priced (the AI or image provider has no price for it): a render whose spend cannot be bounded is not started');
      else if (e.totalUsd > ceilingUsd) blocked.push(`The estimate ($${e.totalUsd.toFixed(2)}) is above the ceiling per render ($${ceilingUsd}, ANIMATION_MAX_COST_USD)`);
    } catch (err) {
      if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
      blocked.push(err.message);
    }
    return { ...base, blocked: blocked.length ? blocked.join('; ') : null };
  }

  /** Start a confirmed render of an approved version: the job and its render row, in one transaction. */
  async render(projectRef: string, raw: AnimationRenderRequest, actor: string, opts: { fixes?: Record<string, string[]> } = {}): Promise<{ render: AnimationRenderView; job: Job }> {
    const input = AnimationRenderRequest.parse(raw);
    const { db, ceilingUsd } = this.deps;
    if (!this.deps.realStage) throw new ConflictError('An animated render needs the real choreographer: configure the AI provider (it is a MOCK stage here)');
    if (input.maxCostUsd > ceilingUsd) throw new ConflictError(`maxCostUsd $${input.maxCostUsd} is above the ceiling per render ($${ceilingUsd}, ANIMATION_MAX_COST_USD)`);
    const project = await this.project(projectRef);
    const estimate = await this.estimate(project.id, input.storyboardId, input.version);
    if (estimate.blocked) throw new ConflictError(estimate.blocked);
    if (estimate.totalUsd !== null && estimate.totalUsd > input.maxCostUsd) throw new ConflictError(`The estimate ($${estimate.totalUsd.toFixed(2)}) is above the render's maxCostUsd ($${input.maxCostUsd}): raise it (up to $${ceilingUsd}) or render a shorter storyboard`);
    const renderId = randomUUID();
    const job = await this.deps.projects.animationRenderJob(project.id, actor, `Animated render of storyboard v${estimate.version} confirmed (estimate $${(estimate.totalUsd ?? 0).toFixed(2)}, ceiling $${input.maxCostUsd})`, async (tx) => {
      // Checked again under the project's lock: the version is still approved.
      const row = await tx.storyboard.findUnique({ where: { id: input.storyboardId }, select: { status: true, version: true, voiceAssemblyId: true } });
      if (!row || row.version !== input.version) throw new NotFoundError('Storyboard', `v${input.version} (${input.storyboardId})`);
      if (row.status !== 'APPROVED') throw new ConflictError(`Storyboard v${row.version} is ${row.status.toLowerCase()}: only an approved version is rendered`);
      return {
        input: { renderId, storyboardId: input.storyboardId, version: input.version, maxCostUsd: input.maxCostUsd, estimateUsd: estimate.totalUsd, requestedBy: actor, ...(opts.fixes && Object.keys(opts.fixes).length ? { fixes: opts.fixes } : {}) },
        data: { renderId, storyboardId: input.storyboardId, version: input.version, estimateUsd: estimate.totalUsd, maxCostUsd: input.maxCostUsd },
        onQueued: async (t, j) => {
          await t.animationRender.create({
            data: { id: renderId, projectId: project.id, storyboardId: input.storyboardId, storyboardVersion: input.version, voiceAssemblyId: row.voiceAssemblyId, status: 'QUEUED', jobId: j.id, estimatedCostUsd: estimate.totalUsd, maxCostUsd: input.maxCostUsd, createdBy: actor },
          });
        },
      };
    });
    return { render: await this.get(renderId), job };
  }

  /** A project's renders, newest first. */
  async list(projectRef: string): Promise<AnimationRenderView[]> {
    const project = await this.project(projectRef);
    const rows = await this.deps.db.animationRender.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' }, include: { job: { select: { status: true, error: true } } } });
    return rows.map(toRenderView);
  }

  async get(renderId: string): Promise<AnimationRenderView> {
    const row = await this.deps.db.animationRender.findUnique({ where: { id: renderId }, include: { job: { select: { status: true, error: true } } } });
    if (!row) throw new NotFoundError('Animated render', renderId);
    return toRenderView(row);
  }
}
