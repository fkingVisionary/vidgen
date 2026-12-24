import { EPISODE_LOOPS, microsToUsd, usdToMicros, type AnimationEstimateView, type ChannelProfile, type JobType, type JudgeGate } from '@docengine/core';
import { resolveChannelConfig } from '@docengine/channel';
import type { Database, Tx } from '@docengine/database';

/**
 * The per-video budget (STUDIO_PLAN §7: $15 for a finished long video, all
 * stages) and the send-back bound. Before the autopilot starts a paid step
 * it adds the step's estimate to what the project has spent so far (the
 * provider_calls ledger) and escalates instead when that would pass the cap.
 * A channel's profile may set lower caps (per video, per render); the
 * environment's values stay the platform's ceilings above them.
 */

/**
 * The paid steps the autopilot starts. JUDGE is the Judge's own call; PACKAGE is the Packager's (titles, description,
 * thumbnails: one call, and a second, the pays-off check, for a channel with honest titles); FACT_CHECK is a SCRIPT job
 * that only asks the fact checker (a version checked again as it stands: no writer, no editor). RESEARCH is a story's
 * further research round after a COMMISSION send-back (KI-61): budget-checked with researchEstimateUsd.
 */
export type PaidStep = Extract<JobType, 'RESEARCH' | 'STORY_MINING' | 'STORY_ARCHITECTURE' | 'SCRIPT' | 'VOICE' | 'VISUAL_PLAN' | 'ANIMATION_RENDER'> | 'JUDGE' | 'PACKAGE' | 'FACT_CHECK';

/**
 * The paid steps that run as a project's jobs, each its own type of job, that a send-back revises with (REVISION_STEP).
 * RESEARCH runs as a job too, but its estimate is its own (researchEstimateUsd), not stepEstimateUsd's.
 */
export type JobStep = Exclude<PaidStep, 'JUDGE' | 'PACKAGE' | 'FACT_CHECK' | 'RESEARCH'>;

/**
 * What a model-only step typically costs (USD), used when nothing better is
 * known: the step's own estimate wins where it has one (a voice plan, a
 * render estimate), and a step this project already ran is estimated at no
 * less than its last run's recorded spend.
 */
export const STEP_ESTIMATES_USD: Readonly<Record<PaidStep, number>> = {
  RESEARCH: 4.5,
  STORY_MINING: 1.5,
  STORY_ARCHITECTURE: 1.5,
  SCRIPT: 2,
  VOICE: 2,
  VISUAL_PLAN: 1,
  ANIMATION_RENDER: 1,
  JUDGE: 0.15,
  PACKAGE: 0.3,
  FACT_CHECK: 0.5,
};

/** The pays-off check's call, the second call of packaging for a channel with honest titles. */
export const PAY_OFF_CHECK_ESTIMATE_USD = 0.15;

/** What packaging a render costs: its call, and the pays-off check's for a channel with honest titles. */
export function packagingEstimateUsd(publishing: Pick<ChannelProfile['publishing'], 'honestTitles'>): number {
  return STEP_ESTIMATES_USD.PACKAGE + (publishing.honestTitles === true ? PAY_OFF_CHECK_ESTIMATE_USD : 0);
}

/** Default cap per video (STUDIO_MAX_VIDEO_COST_USD). */
export const DEFAULT_VIDEO_CAP_USD = 15;

type Db = Database | Tx;

/** Where a cap comes from: the channel's profile (production section), or the platform's ceiling (the environment). */
export type CapSource = 'channel' | 'platform';

/** The platform's ceilings: STUDIO_MAX_VIDEO_COST_USD per video, ANIMATION_MAX_COST_USD per render. */
export interface PlatformCaps {
  videoUsd: number;
  animationUsd: number;
}

/** The caps a project is held to, and which applied. */
export interface ProjectCaps {
  videoUsd: number;
  video: CapSource;
  animationUsd: number;
  animation: CapSource;
}

/** How a budget refusal names the per-video cap that applied. */
export const VIDEO_CAP_NAMES: Readonly<Record<CapSource, string>> = { channel: "the channel's video cap", platform: 'STUDIO_MAX_VIDEO_COST_USD' };
/** How a refusal names the per-render cap that applied. */
export const ANIMATION_CAP_NAMES: Readonly<Record<CapSource, string>> = { channel: "the channel's cap per render", platform: 'ANIMATION_MAX_COST_USD' };

const bounded = (channel: number | null | undefined, ceiling: number): [number, CapSource] => (channel !== null && channel !== undefined && channel <= ceiling ? [channel, 'channel'] : [ceiling, 'platform']);

/**
 * The caps of a channel's production section, each bounded above by the platform's ceiling: a channel can
 * lower its budget, never raise it past the environment's (no cap set: the platform's, as before profiles).
 */
export function capsFor(production: Pick<ChannelProfile['production'], 'videoCapUsd' | 'animationCapUsd'> | null | undefined, platform: PlatformCaps): ProjectCaps {
  const [videoUsd, video] = bounded(production?.videoCapUsd, platform.videoUsd);
  const [animationUsd, animation] = bounded(production?.animationCapUsd, platform.animationUsd);
  return { videoUsd, video, animationUsd, animation };
}

/**
 * A render estimate under the project's caps: the channel's lower cap per render is the ceiling the form offers,
 * and an estimate above it is blocked (the platform's ceiling, already in the estimate, is left as it is).
 */
export function withRenderCap(estimate: AnimationEstimateView, caps: Pick<ProjectCaps, 'animationUsd' | 'animation'>): AnimationEstimateView {
  if (caps.animation === 'platform') return estimate;
  const over = estimate.totalUsd !== null && estimate.totalUsd > caps.animationUsd && estimate.totalUsd <= estimate.ceilingUsd;
  // KI-937: as the owner reads it, in the words of the render's own refusals (RENDER_COST_REFUSALS): no setting's name.
  const blocked = over
    ? `This render is estimated at ${usd(estimate.totalUsd!)}, more than the most one render may cost on this channel (${usd(caps.animationUsd)}): shorten the storyboard, or raise the channel's limit for one render`
    : null;
  return { ...estimate, ceilingUsd: caps.animationUsd, blocked: [estimate.blocked, blocked].filter(Boolean).join('; ') || null };
}

/** A project's caps: its channel's (resolved: the pinned guide's profile) within the platform's; a ChannelConfigError when they cannot be read. */
export async function projectCaps(db: Db, projectId: string, platform: PlatformCaps): Promise<ProjectCaps> {
  const config = await resolveChannelConfig(db, projectId);
  return capsFor(config.channel ? config.profile.production : null, platform);
}

export type BudgetCheck = { ok: true; spentUsd: number; estimateUsd: number; remainingUsd: number } | { ok: false; spentUsd: number; estimateUsd: number | null; remainingUsd: number; reason: string };

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * Spent so far + the step's estimate against the cap, at micro-dollar precision (an estimate that cannot be
 * priced is refused: its spend could not be bounded). `capName` names the cap that applied in a refusal.
 */
export function budgetCheck(spentUsd: number, estimateUsd: number | null, capUsd: number, what = 'the next step', capName = VIDEO_CAP_NAMES.platform): BudgetCheck {
  const remainingUsd = microsToUsd(Math.max(0, usdToMicros(capUsd) - usdToMicros(spentUsd)));
  if (estimateUsd === null) return { ok: false, spentUsd, estimateUsd, remainingUsd, reason: `${what} cannot be priced: a step whose spend cannot be bounded is not started under the per-video budget` };
  const after = usdToMicros(spentUsd) + usdToMicros(Math.max(0, estimateUsd));
  if (after > usdToMicros(capUsd)) {
    return { ok: false, spentUsd, estimateUsd, remainingUsd, reason: `${what} (about ${usd(estimateUsd)}) would take this video to ${usd(microsToUsd(after))}, over its budget of ${usd(capUsd)} (${capName}; ${usd(spentUsd)} spent so far)` };
  }
  return { ok: true, spentUsd, estimateUsd, remainingUsd };
}

/**
 * The most a render is given (its maxCostUsd): what it may spend (the cap per render, the budget left) in whole
 * cents rounded down, so a fractional cap is never passed, and never under its estimate (checked to fit already:
 * an estimate between the rounded cents and the cap is given as it is).
 */
export function renderMaxCostUsd(allowedUsd: number, estimateUsd: number): number {
  const cents = Math.floor(Math.max(0, usdToMicros(allowedUsd)) / 10_000) / 100;
  return Math.max(cents, microsToUsd(usdToMicros(Math.max(0, estimateUsd))));
}

/**
 * Packaging's budget check for a project (Gate 2 packages a render that has no package yet): its estimate (one call,
 * two with honest titles) against the per-video cap that applies, the channel's when lower, named in a refusal. A
 * ChannelConfigError when the channel's configuration cannot be read.
 */
export async function packagingBudget(db: Db, projectId: string, platformVideoUsd: number): Promise<BudgetCheck> {
  const config = await resolveChannelConfig(db, projectId);
  const caps = capsFor(config.channel ? config.profile.production : null, { videoUsd: platformVideoUsd, animationUsd: Number.POSITIVE_INFINITY });
  return budgetCheck(await spentUsd(db, projectId), packagingEstimateUsd(config.profile.publishing), caps.videoUsd, 'packaging', VIDEO_CAP_NAMES[caps.video]);
}

/**
 * How many times one gate's artifact is sent back before it escalates (the narration: new takes once). A finished
 * render is never sent back for a new render (0): the channel owner decided (2026-12-07) that faults are fixed while a
 * render is made, not by rendering again until nothing fails, so what the Judge finds in one goes to the owner
 * (renderPrecheck, the autopilot's render-faults). The anthology episode's gates take theirs from EPISODE_LOOPS: a
 * story's one more research round at COMMISSION, the running order's send-backs at EPISODE and the cut's at
 * EPISODE_FINAL.
 */
export const SEND_BACK_LIMITS: Readonly<Record<JudgeGate, number>> = {
  RESEARCH: 2,
  STORY_SELECTION: 2,
  STORY: 2,
  SCRIPT: 2,
  VOICE: 1,
  STORYBOARD: 2,
  ANIMATION: 0,
  COMMISSION: EPISODE_LOOPS.moreResearch,
  EPISODE: EPISODE_LOOPS.episodeSendBacks,
  EPISODE_FINAL: EPISODE_LOOPS.finalSendBacks,
};

/** Whether another send-back is allowed after `used` of them in this gate's cycle. */
export function sendBackAllowed(gate: JudgeGate, used: number): boolean {
  return used < SEND_BACK_LIMITS[gate];
}

/** What the project has spent so far: every ledger row's vendor-reported cost, else its estimate (mock and unpriced rows count as recorded: usually nothing). */
export async function spentUsd(db: Db, projectId: string): Promise<number> {
  const rows = await db.$queryRaw<{ total: string | null }[]>`
    SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0))::text AS total FROM provider_calls WHERE project_id = ${projectId}::uuid`;
  return rows[0]?.total ? microsToUsd(usdToMicros(Number(rows[0].total))) : 0;
}

/** The recorded spend of the project's latest job of a type (null: it has not run). */
export async function lastJobSpendUsd(db: Db, projectId: string, type: JobType): Promise<number | null> {
  const job = await db.job.findFirst({ where: { projectId, type, status: { in: ['SUCCEEDED', 'FAILED'] } }, orderBy: { createdAt: 'desc' }, select: { id: true } });
  if (!job) return null;
  const rows = await db.$queryRaw<{ total: string | null }[]>`
    SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0))::text AS total FROM provider_calls WHERE job_id = ${job.id}::uuid`;
  return rows[0]?.total ? Number(rows[0].total) : 0;
}

/**
 * A research run's estimate before it is measured live (KI-102): no clean run has been measured, so this is the
 * conservative constant, the design's ceiling for one story's research (§4.2: about $3.10 a run, held to $4.50).
 */
export const RESEARCH_ESTIMATE_USD = STEP_ESTIMATES_USD.RESEARCH;

/**
 * A further research round's estimate from what the research stage recorded. A measured run: the constant, or that
 * run when it cost more (a further round re-reads only new sources, so the last run is the upper end), and never less
 * than it: the stage checks its ceiling only between phases, so a run can pass the ceiling and the next can too.
 * Nothing measured: the constant, held to the run's recorded ceiling (the channel's research config scaled to the
 * story's minutes, as the dossier recorded it) when that is lower.
 */
export function researchEstimateFrom(lastRunUsd: number | null, ceilingUsd: number | null): number {
  if (lastRunUsd !== null) return microsToUsd(usdToMicros(Math.max(RESEARCH_ESTIMATE_USD, lastRunUsd)));
  return microsToUsd(usdToMicros(ceilingUsd !== null && ceilingUsd > 0 ? Math.min(RESEARCH_ESTIMATE_USD, ceilingUsd) : RESEARCH_ESTIMATE_USD));
}

/** The ceiling a research run was held to (its stats.config.maxCostUsd, the scaled config it ran with); null: not recorded. */
export function recordedCeilingUsd(stats: unknown): number | null {
  const v = (stats as { config?: { maxCostUsd?: unknown } } | null)?.config?.maxCostUsd;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * What a further research round of the project is estimated to cost (KI-61), for the Autopilot's budget check before a
 * COMMISSION send-back: the last RESEARCH job's recorded spend, else the constant held to the newest dossier's recorded
 * ceiling (researchEstimateFrom). Not yet called by anything: the Autopilot's COMMISSION send-back is.
 */
export async function researchEstimateUsd(db: Db, projectId: string): Promise<number> {
  const last = await lastJobSpendUsd(db, projectId, 'RESEARCH');
  const dossier = await db.researchDossier.findFirst({ where: { projectId }, orderBy: { version: 'desc' }, select: { stats: true } });
  return researchEstimateFrom(last, recordedCeilingUsd(dossier?.stats));
}

/** A model-only step's estimate: the default, or its last run on this project when that cost more. */
export async function stepEstimateUsd(db: Db, projectId: string, step: JobStep): Promise<number> {
  const last = await lastJobSpendUsd(db, projectId, step);
  return Math.max(STEP_ESTIMATES_USD[step], last ?? 0);
}

/** The ledger task of the script's fact checker. */
const FACT_CHECK_TASK = 'script.factCheck';

/**
 * The recorded spend of the project's latest fact check of a script: the fact checker's calls of the latest job that
 * made one (a draft's or a revision's own fact check counts: it reads a script of the same length), never the writer's
 * (null: no fact check has run).
 */
export async function lastFactCheckSpendUsd(db: Db, projectId: string): Promise<number | null> {
  const last = await db.providerCall.findFirst({ where: { projectId, jobId: { not: null }, request: { path: ['task'], equals: FACT_CHECK_TASK } }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], select: { jobId: true } });
  if (!last?.jobId) return null;
  const rows = await db.$queryRaw<{ total: string | null }[]>`
    SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0))::text AS total FROM provider_calls WHERE job_id = ${last.jobId}::uuid AND request->>'task' = ${FACT_CHECK_TASK}`;
  return rows[0]?.total ? Number(rows[0].total) : 0;
}

/** A fact check of a script version as it stands: the default, or the project's last fact check when that cost more. */
export async function factCheckEstimateUsd(db: Db, projectId: string): Promise<number> {
  const last = await lastFactCheckSpendUsd(db, projectId);
  return Math.max(STEP_ESTIMATES_USD.FACT_CHECK, last ?? 0);
}
