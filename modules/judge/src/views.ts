import type { AutopilotAction, AutopilotActionView, JudgeFix, JudgeGate, JudgePanelView, JudgeRisk, JudgeScore, JudgementView } from '@docengine/core';
import type { Database, Judgement, ProjectEvent } from '@docengine/database';
import { EVENT, NotFoundError } from '@docengine/pipeline';
import type { Autopilot } from './autopilot.ts';

/** Judgements and autopilot actions as the dashboard's Judge panel reads them. */

/**
 * The columns of a judgement its view is made of. Not the rubric it was scored with (the whole rubric, kept on every
 * judgement), which no view returns: the panel reads fifty judgements at a time.
 */
export const JUDGEMENT_VIEW_SELECT = {
  id: true,
  gate: true,
  artifactKind: true,
  artifactId: true,
  artifactVersion: true,
  verdict: true,
  summary: true,
  score: true,
  scores: true,
  fixes: true,
  risks: true,
  precheck: true,
  rubricVersion: true,
  model: true,
  costUsd: true,
  advisory: true,
  createdAt: true,
} as const satisfies { [K in keyof Judgement]?: true };

export function toJudgementView(j: Pick<Judgement, keyof typeof JUDGEMENT_VIEW_SELECT>): JudgementView {
  return {
    id: j.id,
    gate: j.gate,
    artifactKind: j.artifactKind,
    artifactId: j.artifactId,
    artifactVersion: j.artifactVersion,
    verdict: j.verdict,
    summary: j.summary,
    score: j.score,
    scores: j.scores as unknown as JudgeScore[],
    fixes: j.fixes as unknown as JudgeFix[],
    risks: j.risks as unknown as JudgeRisk[],
    precheck: j.precheck,
    rubricVersion: j.rubricVersion,
    model: j.model,
    costUsd: j.costUsd === null ? null : Number(j.costUsd),
    advisory: j.advisory,
    createdAt: j.createdAt.toISOString(),
  };
}

export function toActionView(e: ProjectEvent): AutopilotActionView {
  const d = (e.data ?? {}) as { action?: AutopilotAction; gate?: JudgeGate | null; judgementId?: string | null };
  return { id: e.id, action: d.action ?? 'ESCALATED', gate: d.gate ?? null, judgementId: d.judgementId ?? null, message: e.message, createdAt: e.createdAt.toISOString() };
}

/** A project's Judge panel: where the autopilot stands, its channel's level, judgements and actions (newest first). */
export async function loadJudgePanel(db: Database, autopilot: Pick<Autopilot, 'state'>, projectId: string, limit = 50): Promise<JudgePanelView> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { channel: { select: { id: true, slug: true, name: true, autonomyLevel: true } } } });
  if (!project) throw new NotFoundError('Project', projectId);
  const [judgements, events, state] = await Promise.all([
    db.judgement.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: limit, select: JUDGEMENT_VIEW_SELECT }),
    db.projectEvent.findMany({ where: { projectId, type: EVENT.AUTOPILOT_ACTION }, orderBy: { createdAt: 'desc' }, take: limit }),
    autopilot.state(projectId),
  ]);
  return { autopilot: state, channel: project.channel, judgements: judgements.map(toJudgementView), actions: events.map(toActionView) };
}
