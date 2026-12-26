import { randomUUID } from 'node:crypto';
import { ANIMATION_RENDER_LIST_LIMIT, AnimationRenderJobInput, AnimationRenderReport, AnimationRenderRequest, StoryLookChoice, type AnimationEstimateView, type AnimationRenderStatus, type AnimationRenderSummaryView, type AnimationRenderView } from '@docengine/core';
import type { AnimationRender, Database, Job, Prisma, Project } from '@docengine/database';
import { ConflictError, EVENT, NotFoundError, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { CastLibrary } from '../cast/service.ts';
import { projectGuide } from '../channel/service.ts';
import { eligibleTracks } from '../music/library.ts';
import { storyLook } from './direction.ts';
import { askedNeeds, estimateRender, storyInputs, unpricedImageModel } from './estimate.ts';
import { loadRenderInputs } from './inputs.ts';
import { loadKeptCast } from './keep.ts';
import { withoutOwed } from './owed.ts';
import { lastRenderLike } from './render-history.ts';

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
/** An amount as a refusal says it: "$3", "$4.10". */
const usd = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);

/**
 * Why a render does not start for what it would cost, as its owner reads it (the Animation page and an episode's hold
 * show these words as they are): what it is estimated at, the limit that is in its way, and what can be done about it.
 * No setting's or field's name is in them. The figures stay in the estimate's own fields (totalUsd, ceilingUsd) and in
 * the request, for whoever reads the record.
 */
export const RENDER_COST_REFUSALS = {
  /** The estimate is over the most any render may cost here (the server's ceiling per render). */
  overCeiling: (estimateUsd: number, ceilingUsd: number) =>
    `This render is estimated at ${usd(estimateUsd)}, more than the most one render may cost (${usd(ceilingUsd)}): shorten the storyboard, or raise that limit in the studio's server settings`,
  /** The limit asked for this one render is itself over that ceiling. */
  limitOverCeiling: (limitUsd: number, ceilingUsd: number) => `The limit set for this render (${usd(limitUsd)}) is more than the most one render may cost (${usd(ceilingUsd)}): set it to ${usd(ceilingUsd)} or less`,
  /** The estimate is over the limit asked for this one render. */
  overLimit: (estimateUsd: number, limitUsd: number, ceilingUsd: number) =>
    `This render is estimated at ${usd(estimateUsd)}, more than the limit set for it (${usd(limitUsd)}): raise that limit (up to ${usd(ceilingUsd)}) or shorten the storyboard`,
} as const;

/**
 * The columns of a render that every view of it reads, with its job's status: all but the two large ones. The report
 * (the whole film's scene list and checks) is read for one render at a time (get); the spec only where it is asked for.
 */
const RENDER_COLUMNS = {
  id: true,
  projectId: true,
  storyboardId: true,
  storyboardVersion: true,
  voiceAssemblyId: true,
  status: true,
  jobId: true,
  assetId: true,
  estimatedCostUsd: true,
  maxCostUsd: true,
  costUsd: true,
  checksPassed: true,
  error: true,
  createdBy: true,
  createdAt: true,
  finishedAt: true,
  job: { select: { status: true, error: true } },
} as const;

type SummaryRow = Pick<AnimationRender, Exclude<keyof typeof RENDER_COLUMNS, 'job'>> & { job: Pick<Job, 'status' | 'error'> | null };
type RenderRow = SummaryRow & Pick<AnimationRender, 'report'>;

/** A project's renders in the order its list shows them (ids are made in time order, so they settle a tie). */
const NEWEST_FIRST = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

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

/** The same render as its project's list carries it: without its report, of which only the video's length is said. */
export function toRenderSummary(r: SummaryRow, durationMs: number | null): AnimationRenderSummaryView {
  const { report: _unread, ...fields } = toRenderView({ ...r, report: null });
  return { ...fields, durationMs };
}

/** The look the owner chose for the project's story (metadata.look), or null: none, or one that cannot be read. */
export function lookChoiceOf(metadata: unknown): StoryLookChoice | null {
  const look = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>).look : undefined;
  return StoryLookChoice.safeParse(look).data ?? null;
}

/** What is asked for with a render, or not at all: all of it is written in the transaction that queues the render. */
export interface RenderAsked {
  /** What to fix, by scene ("*": every scene). */
  fixes?: Record<string, string[]>;
  /** KI-984: done before the render is checked and queued (an episode's part given up for the new video). */
  before?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** KI-984: done once it is queued (the owner's words kept as a note). */
  after?: (tx: Prisma.TransactionClient) => Promise<void>;
}

/** Why a render's job could not read what it was asked with, in the owner's words. */
const unreadable = (issue?: { path: readonly PropertyKey[]; message: string }): string =>
  issue?.path[0] === 'fixes'
    ? 'a note sent with it is empty or too long, or there are too many notes for one scene'
    : `its ${issue?.path.join('.') || 'input'} cannot be read (${issue?.message ?? 'unknown'})`;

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
      const asked = askedNeeds(storyInputs(inputs, guard)).length;
      if (asked) base.askedRedraws = asked;
      // NS-2: the look the render will pick, as the render itself reads it (its period from the same words).
      const chosen = lookChoiceOf(project.metadata);
      base.look = {
        ...storyLook(inputs.subjects, project.topic ?? project.title, inputs.guide.content, undefined, chosen),
        chosen,
        choosable: !!inputs.guide.content.visualStyle.modernAnchors.character && !(await this.drawnBefore(project.id)),
      };
      // NS-4: what the last render like this one really cost, beside the estimate. Shown only: nothing below reads it.
      if (project.channelId && e.totalUsd !== null) base.lastLike = await lastRenderLike(db, project.channelId, e.newImages);
      const unpriced = unpricedImageModel(inputs.guide, providers.image);
      if (unpriced) blocked.push(unpriced);
      else if (e.totalUsd === null) blocked.push('The render cannot be priced (the AI or image provider has no price for it): a render whose spend cannot be bounded is not started');
      else if (e.totalUsd > ceilingUsd) blocked.push(RENDER_COST_REFUSALS.overCeiling(e.totalUsd, ceilingUsd));
    } catch (err) {
      if (!(err instanceof ConflictError || err instanceof NotFoundError)) throw err;
      blocked.push(err.message);
    }
    return { ...base, blocked: blocked.length ? blocked.join('; ') : null };
  }

  /** Whether a render of the story ever started: its people and places are drawn, in the look that render picked. */
  private async drawnBefore(projectId: string): Promise<boolean> {
    return !!(await this.deps.db.animationRender.findFirst({ where: { projectId, startedAt: { not: null } }, select: { id: true } }));
  }

  /**
   * NS-2: the look the owner chooses for a story (null: the story's time and place decide again). Only before its first
   * render starts: from then on its people and places are drawn, a later render uses them again, and another look would
   * mix the two. The choice is kept with the project; a render carries it in its job.
   */
  async chooseLook(projectRef: string, look: StoryLookChoice | null, actor: string): Promise<StoryLookChoice | null> {
    const project = await this.project(projectRef);
    const guide = await projectGuide(this.deps.db, project.id);
    if (!guide?.content.visualStyle.modernAnchors.character) throw new ConflictError('The channel has one look only: there is nothing to choose until it has a modern figure');
    return this.deps.db.$transaction(async (tx) => {
      // Read under the project's lock: a render asked for in the same moment (which takes it too) is seen or waits.
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${project.id}::uuid FOR UPDATE`;
      const render = await tx.animationRender.findFirst({ where: { projectId: project.id, OR: [{ startedAt: { not: null } }, { status: { in: ['QUEUED', 'RUNNING'] }, job: { status: { in: ['QUEUED', 'RUNNING'] } } }] }, select: { id: true } });
      if (render) throw new ConflictError('The look can be chosen only before the first render of a story: its people and places are drawn in the look of that render');
      const { metadata } = await tx.project.findUniqueOrThrow({ where: { id: project.id }, select: { metadata: true } });
      if (lookChoiceOf(metadata) === look) return look;
      const { look: _before, ...rest } = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
      await tx.project.update({ where: { id: project.id }, data: { metadata: look ? { ...rest, look } : rest } });
      const said = look === 'MODERN' ? 'a story of today' : look === 'PERIOD' ? 'a story of the past' : null;
      await tx.projectEvent.create({ data: { projectId: project.id, type: EVENT.STORY_LOOK_CHOSEN, message: said ? `Its owner chose the look: drawn as ${said}` : 'Its owner left the look to the story again', data: { look, by: actor } } });
      return look;
    });
  }

  /** Start a confirmed render of an approved version: the job and its render row, in one transaction. */
  async render(projectRef: string, raw: AnimationRenderRequest, actor: string, opts: RenderAsked = {}): Promise<{ render: AnimationRenderView; job: Job }> {
    const input = AnimationRenderRequest.parse(raw);
    const { db, ceilingUsd } = this.deps;
    if (!this.deps.realStage) throw new ConflictError('An animated render needs the real choreographer: configure the AI provider (it is a MOCK stage here)');
    if (input.maxCostUsd > ceilingUsd) throw new ConflictError(RENDER_COST_REFUSALS.limitOverCeiling(input.maxCostUsd, ceilingUsd));
    const project = await this.project(projectRef);
    const estimate = await this.estimate(project.id, input.storyboardId, input.version);
    if (estimate.blocked) throw new ConflictError(estimate.blocked);
    if (estimate.totalUsd !== null && estimate.totalUsd > input.maxCostUsd) throw new ConflictError(RENDER_COST_REFUSALS.overLimit(estimate.totalUsd, input.maxCostUsd, ceilingUsd));
    const renderId = randomUUID();
    const job = await this.deps.projects.animationRenderJob(project.id, actor, `Animated render of storyboard v${estimate.version} confirmed (estimate $${(estimate.totalUsd ?? 0).toFixed(2)}, ceiling $${input.maxCostUsd})`, async (tx) => {
      // Checked again under the project's lock: the version is still approved.
      const row = await tx.storyboard.findUnique({ where: { id: input.storyboardId }, select: { status: true, version: true, voiceAssemblyId: true } });
      if (!row || row.version !== input.version) throw new NotFoundError('Storyboard', `v${input.version} (${input.storyboardId})`);
      if (row.status !== 'APPROVED') throw new ConflictError(`Storyboard v${row.version} is ${row.status.toLowerCase()}: only an approved version is rendered`);
      const look = lookChoiceOf((await tx.project.findUniqueOrThrow({ where: { id: project.id }, select: { metadata: true } })).metadata);
      const asked = {
        renderId,
        storyboardId: input.storyboardId,
        version: input.version,
        maxCostUsd: input.maxCostUsd,
        estimateUsd: estimate.totalUsd,
        requestedBy: actor,
        ...(look ? { look } : {}),
        ...(opts.fixes && Object.keys(opts.fixes).length ? { fixes: opts.fixes } : {}),
      };
      // KI-968: read as the job will read it, before anything is written. An input the job cannot read failed it as it
      // began, after the render was already counted as asked for.
      const read = AnimationRenderJobInput.safeParse(asked);
      if (!read.success) {
        throw new ConflictError(`This render cannot be started: ${unreadable(read.error.issues[0])}. Nothing was started`);
      }
      return {
        input: asked,
        data: { renderId, storyboardId: input.storyboardId, version: input.version, estimateUsd: estimate.totalUsd, maxCostUsd: input.maxCostUsd },
        onQueued: async (t, j) => {
          await t.animationRender.create({
            data: { id: renderId, projectId: project.id, storyboardId: input.storyboardId, storyboardVersion: input.version, voiceAssemblyId: row.voiceAssemblyId, status: 'QUEUED', jobId: j.id, estimatedCostUsd: estimate.totalUsd, maxCostUsd: input.maxCostUsd, createdBy: actor },
          });
          await opts.after?.(t);
        },
      };
    }, opts.before);
    return { render: await this.get(renderId), job };
  }

  /**
   * A project's renders as its list shows them, newest first: the newest ANIMATION_RENDER_LIST_LIMIT, each without its
   * report or its spec (the page asks every two seconds while a render runs, and a film's report is large).
   *
   * The page also shows the render under way, and opens on the newest finished one, whatever their age. Where the list
   * is full and holds neither, each is added after it (they are older than all of it, so it stays newest first).
   */
  async list(projectRef: string): Promise<AnimationRenderSummaryView[]> {
    const { db } = this.deps;
    const project = await this.project(projectRef);
    const rows = await db.animationRender.findMany({ where: { projectId: project.id }, orderBy: NEWEST_FIRST, take: ANIMATION_RENDER_LIST_LIMIT, select: RENDER_COLUMNS });
    if (rows.length === ANIMATION_RENDER_LIST_LIMIT) {
      // As the page reads a row: one left QUEUED or RUNNING by a job that was cancelled or failed reads FAILED.
      const reads = (r: SummaryRow, ...statuses: AnimationRenderStatus[]) => statuses.includes(toRenderSummary(r, null).status);
      const older = { projectId: project.id, id: { notIn: rows.map((r) => r.id) } };
      const underWay = rows.some((r) => reads(r, 'QUEUED', 'RUNNING'))
        ? undefined
        : (await db.animationRender.findMany({ where: { ...older, status: { in: ['QUEUED', 'RUNNING'] } }, orderBy: NEWEST_FIRST, take: ANIMATION_RENDER_LIST_LIMIT, select: RENDER_COLUMNS })).find((r) => reads(r, 'QUEUED', 'RUNNING'));
      const finished = rows.some((r) => reads(r, 'SUCCEEDED')) ? null : await db.animationRender.findFirst({ where: { ...older, status: 'SUCCEEDED' }, orderBy: NEWEST_FIRST, select: RENDER_COLUMNS });
      const added = [underWay, finished].filter((r): r is NonNullable<typeof r> => !!r);
      rows.push(...added.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)));
    }
    const lengths = await this.videoLengths(rows.map((r) => r.id));
    return rows.map((r) => toRenderSummary(r, lengths.get(r.id) ?? null));
  }

  /**
   * The length of each of these renders' videos as its report says it (ms), picked out of the report by the database:
   * the report itself is not read. A render with no report, or whose report does not give a whole number of
   * milliseconds (such a report cannot be read: get shows none), has no length here.
   */
  private async videoLengths(ids: readonly string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.deps.db.$queryRaw<{ id: string; durationMs: number | null }[]>`
      SELECT id::text AS id, (report->>'durationMs')::float8 AS "durationMs"
        FROM animation_renders
       WHERE id = ANY(${ids}::uuid[]) AND jsonb_typeof(report->'durationMs') = 'number'`;
    return new Map(rows.flatMap((r) => (typeof r.durationMs === 'number' && Number.isSafeInteger(r.durationMs) && r.durationMs >= 0 ? [[r.id, r.durationMs] as const] : [])));
  }

  /** One render with its report. Not its spec, the other large column: the route reads that only where asked. */
  async get(renderId: string): Promise<AnimationRenderView> {
    const row = await this.deps.db.animationRender.findUnique({ where: { id: renderId }, select: { ...RENDER_COLUMNS, report: true } });
    if (!row) throw new NotFoundError('Animated render', renderId);
    return toRenderView(row);
  }
}
