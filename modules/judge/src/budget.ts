import { microsToUsd, usdToMicros, type JobType, type JudgeGate } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';

/**
 * The per-video budget (STUDIO_PLAN §7: $15 for a finished long video, all
 * stages) and the send-back bound. Before the autopilot starts a paid step
 * it adds the step's estimate to what the project has spent so far (the
 * provider_calls ledger) and escalates instead when that would pass the cap.
 */

/** The paid steps the autopilot starts. JUDGE is the Judge's own call. */
export type PaidStep = Extract<JobType, 'STORY_MINING' | 'STORY_ARCHITECTURE' | 'SCRIPT' | 'VOICE' | 'VISUAL_PLAN' | 'ANIMATION_RENDER'> | 'JUDGE';

/**
 * What a model-only step typically costs (USD), used when nothing better is
 * known: the step's own estimate wins where it has one (a voice plan, a
 * render estimate), and a step this project already ran is estimated at no
 * less than its last run's recorded spend.
 */
export const STEP_ESTIMATES_USD: Readonly<Record<PaidStep, number>> = {
  STORY_MINING: 1.5,
  STORY_ARCHITECTURE: 1.5,
  SCRIPT: 2,
  VOICE: 2,
  VISUAL_PLAN: 1,
  ANIMATION_RENDER: 1,
  JUDGE: 0.15,
};

/** Default cap per video (STUDIO_MAX_VIDEO_COST_USD). */
export const DEFAULT_VIDEO_CAP_USD = 15;

export type BudgetCheck = { ok: true; spentUsd: number; estimateUsd: number; remainingUsd: number } | { ok: false; spentUsd: number; estimateUsd: number | null; remainingUsd: number; reason: string };

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Spent so far + the step's estimate against the cap, at micro-dollar precision (an estimate that cannot be priced is refused: its spend could not be bounded). */
export function budgetCheck(spentUsd: number, estimateUsd: number | null, capUsd: number, what = 'the next step'): BudgetCheck {
  const remainingUsd = microsToUsd(Math.max(0, usdToMicros(capUsd) - usdToMicros(spentUsd)));
  if (estimateUsd === null) return { ok: false, spentUsd, estimateUsd, remainingUsd, reason: `${what} cannot be priced: a step whose spend cannot be bounded is not started under the per-video budget` };
  const after = usdToMicros(spentUsd) + usdToMicros(Math.max(0, estimateUsd));
  if (after > usdToMicros(capUsd)) {
    return { ok: false, spentUsd, estimateUsd, remainingUsd, reason: `${what} (about ${usd(estimateUsd)}) would take this video to ${usd(microsToUsd(after))}, over its budget of ${usd(capUsd)} (STUDIO_MAX_VIDEO_COST_USD; ${usd(spentUsd)} spent so far)` };
  }
  return { ok: true, spentUsd, estimateUsd, remainingUsd };
}

/** How many times the autopilot sends one gate's artifact back before it escalates (the narration: new takes once). */
export const SEND_BACK_LIMITS: Readonly<Record<JudgeGate, number>> = { RESEARCH: 2, STORY_SELECTION: 2, STORY: 2, SCRIPT: 2, VOICE: 1, STORYBOARD: 2, ANIMATION: 1 };

/** Whether another send-back is allowed after `used` of them in this gate's cycle. */
export function sendBackAllowed(gate: JudgeGate, used: number): boolean {
  return used < SEND_BACK_LIMITS[gate];
}

type Db = Database | Tx;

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

/** A model-only step's estimate: the default, or its last run on this project when that cost more. */
export async function stepEstimateUsd(db: Db, projectId: string, step: Exclude<PaidStep, 'JUDGE'>): Promise<number> {
  const last = await lastJobSpendUsd(db, projectId, step);
  return Math.max(STEP_ESTIMATES_USD[step], last ?? 0);
}
