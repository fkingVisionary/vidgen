import {
  ATTENTION_WORDS,
  aimMaxMinutes,
  sumUsd,
  type CostBasis,
  computeProgress,
  deriveStages,
  getAvailableActions,
  type ApprovalView,
  type CostSummaryView,
  type JobView,
  type OpenEpisodes,
  type ProjectDetailView,
  type ProjectEventView,
  type ProjectSummaryView,
} from '@docengine/core';
import type { Approval, Database, Job, Project, ProjectEvent } from '@docengine/database';
import type { Autopilot } from '@docengine/judge';
import { filmArchiveBlockers, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import type { StoryboardService } from '@docengine/storyboard';
import { loadNarrationSummary } from '@docengine/voice';
import { JOB_FIRST_RENDER, JOB_STARTED_AGAIN, episodeTitle } from './episode-views.ts';
import { loadScriptSummary } from './script-views.ts';
import { loadStorySummary } from './story-views.ts';

/** Maps database rows to the JSON shapes in @docengine/core/views. */

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function findProject(db: Database, idOrSlug: string): Promise<Project | null> {
  return UUID.test(idOrSlug)
    ? db.project.findUnique({ where: { id: idOrSlug } })
    : db.project.findUnique({ where: { slug: idOrSlug } });
}

/** Job columns the API reads; `checkpoint` (a running job's saved progress, up to ~1 MB) is never sent or needed. */
export const JOB_VIEW_OMIT = { checkpoint: true } as const;

export function toJobView(j: Omit<Job, 'checkpoint'>): JobView {
  return {
    id: j.id,
    type: j.type,
    status: j.status,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    isMock: j.isMock,
    languageVersionId: j.languageVersionId,
    error: j.error,
    result: j.result,
    createdAt: j.createdAt.toISOString(),
    startedAt: iso(j.startedAt),
    completedAt: iso(j.completedAt),
  };
}

const toApprovalView = (a: Approval): ApprovalView => ({
  id: a.id,
  gate: a.gate,
  decision: a.decision,
  notes: a.notes,
  decidedBy: a.decidedBy,
  createdAt: a.createdAt.toISOString(),
});

const toEventView = (e: ProjectEvent): ProjectEventView => ({
  id: e.id,
  type: e.type,
  message: e.message,
  createdAt: e.createdAt.toISOString(),
});

/** The channel columns a project's summary names its channel by. */
const SUMMARY_CHANNEL = { id: true, slug: true, name: true, status: true } as const;
type SummaryChannel = ProjectSummaryView['channel'];

function toSummary(p: Project, channel: SummaryChannel, runtimeSec: number | null, phaseJobsComplete = false): ProjectSummaryView {
  const stages = deriveStages(p.status, { failedFrom: p.failedFromStatus, phaseJobsComplete });
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    workingTitle: p.workingTitle,
    topic: p.topic,
    category: p.category,
    status: p.status,
    progress: computeProgress(stages),
    targetMinutesMin: p.targetMinutesMin,
    targetMinutesMax: p.targetMinutesMax,
    aimMaxMinutes: aimMaxMinutes(p),
    runtimeSec,
    masterLanguage: p.masterLanguage,
    channel,
    kind: p.kind,
    archivedAt: iso(p.archivedAt),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

async function runtimes(db: Database, projectIds: string[]): Promise<Map<string, number>> {
  const renders = await db.render.findMany({
    where: { projectId: { in: projectIds }, status: 'SUCCEEDED', durationMs: { not: null } },
    orderBy: { completedAt: 'desc' },
    select: { projectId: true, durationMs: true },
  });
  const out = new Map<string, number>();
  for (const r of renders) if (!out.has(r.projectId)) out.set(r.projectId, Math.round(r.durationMs! / 1000));
  return out;
}

/** An archived film: what the default project list leaves out. (An episode's projects are archived by their episode, and listed as before.) */
const ARCHIVED_FILM = { kind: 'FILM', archivedAt: { not: null } } as const;

/**
 * The projects, newest change first. Archived films are left out unless `archived` is asked for; `hiddenArchived`
 * says how many the list left out.
 */
export async function listProjects(db: Database, opts: { archived?: boolean } = {}): Promise<{ projects: ProjectSummaryView[]; hiddenArchived: number }> {
  const [projects, archivedFilms] = await Promise.all([
    db.project.findMany({ where: opts.archived ? {} : { NOT: ARCHIVED_FILM }, orderBy: { updatedAt: 'desc' }, include: { channel: { select: SUMMARY_CHANNEL } } }),
    db.project.count({ where: ARCHIVED_FILM }),
  ]);
  const rt = await runtimes(db, projects.map((p) => p.id));
  return { projects: projects.map(({ channel, ...p }) => toSummary(p, channel, rt.get(p.id) ?? null)), hiddenArchived: opts.archived ? 0 : archivedFilms };
}

async function costSummary(db: Database, project: Project): Promise<CostSummaryView> {
  const rows = await db.$queryRaw<
    { provider: string; calls: bigint; failed: bigint; mock: bigint; unpriced: bigint; reported: string | null; estimated: string | null; bases: (string | null)[] }[]
  >`
    SELECT provider,
           COUNT(*) AS calls,
           COUNT(*) FILTER (WHERE status = 'FAILED') AS failed,
           COUNT(*) FILTER (WHERE is_mock) AS mock,
           COUNT(*) FILTER (WHERE cost_basis = 'UNPRICED') AS unpriced,
           SUM(actual_cost_usd)::text AS reported,
           SUM(estimated_cost_usd) FILTER (WHERE actual_cost_usd IS NULL)::text AS estimated,
           ARRAY_AGG(DISTINCT cost_basis::text) AS bases
      FROM provider_calls WHERE project_id = ${project.id}::uuid
     GROUP BY provider ORDER BY provider`;
  const num = (v: string | null) => (v ? Number(v) : 0);
  const byProvider = rows.map((r) => ({
    provider: r.provider,
    calls: Number(r.calls),
    totalUsd: sumUsd([num(r.reported), num(r.estimated)]),
    costBases: r.bases.filter((b): b is CostBasis => b !== null),
  }));
  const vendorReportedUsd = sumUsd(rows.map((r) => num(r.reported)));
  const estimatedUsd = sumUsd(rows.map((r) => num(r.estimated)));
  return {
    planningEstimateUsd: project.estimatedCostUsd ? project.estimatedCostUsd.toNumber() : null,
    totalUsd: sumUsd([vendorReportedUsd, estimatedUsd]),
    vendorReportedUsd,
    estimatedUsd,
    includesEstimates: rows.some((r) => r.bases.includes('ESTIMATED')),
    unpricedCalls: rows.reduce((n, r) => n + Number(r.unpriced), 0),
    providerCalls: rows.reduce((n, r) => n + Number(r.calls), 0),
    mockCalls: rows.reduce((n, r) => n + Number(r.mock), 0),
    failedCalls: rows.reduce((n, r) => n + Number(r.failed), 0),
    byProvider,
  };
}

/**
 * KI-976: the episode a story or the presenter's lines belong to, and what its own page says waits for its owner on
 * this project: read by that page's loader (`open`: the reading Home shares), never worked out again here. A film reads
 * nothing. Without `open` (episodes are switched off: they have no page) there is no way back to give. A reading that
 * fails leaves the way back and says no step.
 */
async function episodeOf(
  db: Database,
  project: Pick<Project, 'id' | 'kind'>,
  open: (() => Promise<OpenEpisodes>) | null,
): Promise<Pick<ProjectDetailView, 'episode' | 'ownerStep'>> {
  if (project.kind === 'FILM' || !open) return { episode: null, ownerStep: null };
  const [e, read] = await Promise.all([
    db.episode.findFirst({
      where: {
        channel: { internal: false },
        OR: [{ frameProjectId: project.id }, { projects: { some: { id: project.id } } }],
      },
      select: { id: true, theme: true, settings: true },
    }),
    open().catch(() => null),
  ]);
  if (!e) return { episode: null, ownerStep: null };
  const href = `/episodes/${e.id}`;
  const need = read?.read.find((x) => x.id === e.id)?.progress.needsYou.find((n) => n.projectId === project.id);
  const episode = { id: e.id, title: episodeTitle(e), href };
  if (!need) return { episode, ownerStep: null };
  // A hold is answered on the episode's page: its item gives no page of its own.
  const action = need.href ? need.action : ATTENTION_WORDS.actions.OPEN_EPISODE;
  return { episode, ownerStep: { title: need.title, detail: need.detail, href: need.href ?? href, action } };
}

/**
 * KI-976: of the project's running jobs, which were worked on before their present start and which makes a story's
 * first animated video, by the rules its episode's lanes go by.
 */
async function runningJobFacts(
  db: Database,
  projectId: string,
): Promise<Map<string, Pick<JobView, 'startedAgain' | 'firstRender'>>> {
  const rows = await db.$queryRaw<{ id: string; again: boolean; first: boolean }[]>`
    SELECT j.id, ${JOB_STARTED_AGAIN} AS again, ${JOB_FIRST_RENDER} AS first
      FROM jobs j JOIN projects p ON p.id = j.project_id
     WHERE j.project_id = ${projectId}::uuid AND j.status = 'RUNNING'`;
  const facts = (r: (typeof rows)[number]) => ({
    ...(r.again ? { startedAgain: true } : {}),
    ...(r.first ? { firstRender: true } : {}),
  });
  return new Map(rows.map((r) => [r.id, facts(r)]));
}

export async function loadProjectDetail(
  db: Database,
  projects: ProjectService,
  storyboards: Pick<StoryboardService, 'summary'>,
  providers: Pick<ProviderSet, 'voice'>,
  autopilot: Pick<Autopilot, 'state'>,
  idOrSlug: string,
  open: (() => Promise<OpenEpisodes>) | null = null,
): Promise<ProjectDetailView | null> {
  const project = await findProject(db, idOrSlug);
  if (!project) return null;

  const [languageVersions, jobs, approvals, events, costs, phaseJobsComplete, rt, latestDossier, story, script, storyboard, narration, autopilotState, channel, archiveBlockers, episode, running] = await Promise.all([
    db.languageVersion.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'asc' } }),
    db.job.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' }, take: 50, omit: JOB_VIEW_OMIT }),
    db.approval.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
    db.projectEvent.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
    costSummary(db, project),
    projects.phaseJobsComplete(db, project),
    runtimes(db, [project.id]),
    db.researchDossier.findFirst({ where: { projectId: project.id }, orderBy: { version: 'desc' }, include: { _count: { select: { claims: true } } } }),
    loadStorySummary(db, project.id),
    loadScriptSummary(db, project.id),
    storyboards.summary(project.id),
    loadNarrationSummary({ db, providers }, project),
    autopilot.state(project.id),
    project.channelId ? db.channel.findUnique({ where: { id: project.channelId }, select: SUMMARY_CHANNEL }) : null,
    project.kind === 'FILM' && !project.archivedAt ? filmArchiveBlockers(db, project.id) : [],
    episodeOf(db, project, open),
    runningJobFacts(db, project.id),
  ]);

  // An episode's frame project is offered only its own jobs and rewinds (a film's kind changes nothing).
  const actions = getAvailableActions(project.status, { failedFrom: project.failedFromStatus, projectKind: project.kind });
  return {
    ...toSummary(project, channel, rt.get(project.id) ?? null, phaseJobsComplete),
    archiveBlockers,
    description: project.description,
    style: project.style,
    failedFromStatus: project.failedFromStatus,
    stages: deriveStages(project.status, { failedFrom: project.failedFromStatus, phaseJobsComplete }),
    phaseJobsComplete,
    actions: { ...actions, canApprove: actions.gate !== null && phaseJobsComplete },
    languageVersions: languageVersions.map((lv) => ({
      id: lv.id,
      language: lv.language,
      isMaster: lv.language === project.masterLanguage,
      status: lv.status,
    })),
    jobs: jobs.map((j) => ({ ...toJobView(j), ...(j.status === 'RUNNING' ? running.get(j.id) : undefined) })),
    approvals: approvals.map(toApprovalView),
    events: events.map(toEventView),
    costs,
    research: latestDossier
      ? {
          id: latestDossier.id,
          version: latestDossier.version,
          status: latestDossier.status,
          qualityPassed: latestDossier.qualityPassed,
          claimCount: latestDossier._count.claims,
          createdAt: latestDossier.createdAt.toISOString(),
        }
      : null,
    story,
    script,
    storyboard,
    narration,
    autopilot: autopilotState,
    ...episode,
  };
}
