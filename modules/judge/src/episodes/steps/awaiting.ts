import { EPISODE_STATUS_CHANGED } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { freezeCostReport, frozenCostReport } from '../costs.ts';
import { DIRECTOR_ACTOR, lockEpisode, type Applied, type Decision, type DirectorCtx, type EpisodeSnapshot, type Handler } from '../director-ctx.ts';
import { recordEpisodeStatus } from '../status-events.ts';
import { applyFix, fixDecision, loadFinish, manifestOf, newestCut, type FinishState, type FixAction } from './assembling.ts';

/**
 * AWAITING_APPROVAL, APPROVED and PUBLISHED (docs/design/ANTHOLOGY_EPISODES.md §9.5, §10.6): Gate 2 and after.
 *
 * AWAITING_APPROVAL waits for the owner. Their approval is the Publisher's (approveEpisode moves the cut and the
 * episode to APPROVED); their rejection (EpisodeService.decideFinal: the cut REJECTED by them, GATE2_REJECTED) is
 * routed here: the fix is started under the Director's lease (the commitment is the Director's, §11.2), each route
 * asked for, then the episode goes back to production or assembly. A story reopened meanwhile (the rewound-story
 * hold's REOPEN) sends the episode back to production.
 *
 * APPROVED records the Publisher's move (EPISODE_STATUS_CHANGED, which approveEpisode does not write), routes an
 * owner's rejection of the approved cut (its publication withdrawn first, by decideFinal), and moves to PUBLISHED once
 * the cut's publication is PUBLISHED, freezing the episode's cost report in the same transaction. PUBLISHED freezes
 * the report if it is not frozen yet.
 */

export type AwaitAction = FixAction | { type: 'record-approved'; approvalId: string } | { type: 'published'; cutId: string; publicationId: string } | { type: 'freeze' };

export interface AwaitExtra extends FinishState {
  /** The newest Gate 2 approval of the newest cut, and whether its move to APPROVED is recorded. */
  approval: { id: string; decidedBy: string | null; notes: string | null; createdAt: Date; recorded: boolean } | null;
  publication: { id: string; status: string; externalVideoId: string | null; url: string | null; error: string | null } | null;
  frozen: boolean;
}

export async function loadAwaiting(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<AwaitExtra> {
  const s = await loadFinish(ctx.db, snap);
  const cut = newestCut(s);
  const frame = snap.episode.frameProjectId;
  const a = cut ? await ctx.db.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO', decision: 'APPROVED' }, orderBy: { createdAt: 'desc' } }) : null;
  const recorded = a ? !!(await ctx.db.projectEvent.findFirst({ where: { projectId: frame, type: EPISODE_STATUS_CHANGED, createdAt: { gte: a.createdAt }, data: { path: ['to'], equals: 'APPROVED' } }, select: { id: true } })) : false;
  const p = cut ? await ctx.db.publication.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' } }) : null;
  const row = snap.episode.status === 'PUBLISHED' ? await ctx.db.episode.findUnique({ where: { id: ctx.episodeId }, select: { settings: true } }) : null;
  return {
    ...s,
    approval: a ? { id: a.id, decidedBy: a.decidedBy, notes: a.notes, createdAt: a.createdAt, recorded } : null,
    publication: p ? { id: p.id, status: p.status, externalVideoId: p.externalVideoId, url: p.url, error: p.error } : null,
    frozen: row ? frozenCostReport(row.settings, ctx.episodeId) !== null : false,
  };
}

export function decideAwaiting(snap: EpisodeSnapshot, x: AwaitExtra): Decision<AwaitAction> {
  const status = snap.episode.status;
  if (status === 'PUBLISHED') return x.frozen ? { kind: 'wait', why: 'the episode is published: its cost report is frozen' } : { kind: 'act', action: { type: 'freeze' }, why: "freeze the published episode's cost report" };
  const fix = fixDecision(snap, x, status);
  if (fix) return fix;
  const cut = newestCut(x);
  if (status === 'AWAITING_APPROVAL') {
    const m = manifestOf(x);
    if ('missing' in m) return { kind: 'status', to: 'PRODUCING', reason: `The cut at Gate 2 no longer stands for the episode: ${m.missing}. It goes back to production for a new cut` };
    return { kind: 'wait', why: cut ? `cut v${cut.version} waits for the owner's decision at Gate 2` : 'the episode has no cut' };
  }
  // APPROVED.
  if (x.approval && !x.approval.recorded) return { kind: 'act', action: { type: 'record-approved', approvalId: x.approval.id }, why: "record the owner's approval at Gate 2" };
  const p = x.publication;
  if (cut && p?.status === 'PUBLISHED') return { kind: 'act', action: { type: 'published', cutId: cut.id, publicationId: p.id }, why: `cut v${cut.version} is published` };
  if (p?.status === 'FAILED') return { kind: 'wait', why: `the publication of cut v${cut?.version ?? '?'} failed (${(p.error ?? 'no reason recorded').slice(0, 300)}): approve it again at Gate 2 once the cause is fixed` };
  return { kind: 'wait', why: p ? `the publication of cut v${cut?.version ?? '?'} is ${p.status.toLowerCase()}` : 'the approved cut waits for its publication' };
}

export async function applyAwaiting(ctx: DirectorCtx, snap: EpisodeSnapshot, action: AwaitAction, x: AwaitExtra): Promise<Applied> {
  if (action.type === 'start-fix' || action.type === 'request-fix') return applyFix(ctx, snap, x, action);
  if (action.type === 'freeze') {
    await freezeCostReport(ctx.db, ctx.episodeId);
    return 'did';
  }
  if (action.type === 'record-approved') {
    const a = x.approval!;
    const done = await ctx.db.$transaction(async (tx: Tx) => {
      const e = await lockEpisode(tx, ctx.episodeId);
      if (!e || e.status !== 'APPROVED') return false;
      await recordEpisodeStatus(tx, { frameProjectId: e.frameProjectId, episodeId: ctx.episodeId, from: 'AWAITING_APPROVAL', to: 'APPROVED', reason: (a.notes ?? 'Approved for publishing at Gate 2').slice(0, 1000), by: a.decidedBy ?? 'owner' });
      return true;
    });
    return done ? 'did' : { wait: 'the episode moved on' };
  }
  const p = x.publication!;
  const moved = await ctx.db.$transaction(async (tx: Tx) => {
    const now = await tx.publication.findUnique({ where: { id: action.publicationId }, select: { status: true } });
    if (now?.status !== 'PUBLISHED') return false;
    const ok = await ctx.setStatus('APPROVED', 'PUBLISHED', `The episode is published${p.url ? ` (${p.url})` : p.externalVideoId ? ` (video ${p.externalVideoId})` : ''}: its cost report is frozen`, tx);
    if (ok) await freezeCostReport(tx, ctx.episodeId);
    return ok;
  });
  if (moved) ctx.logger.info({ episodeId: ctx.episodeId, by: DIRECTOR_ACTOR, publicationId: action.publicationId }, 'the episode is published');
  return moved ? 'did' : { wait: 'the publication or the episode moved on' };
}

export const awaiting: Handler<AwaitAction, AwaitExtra> = { load: loadAwaiting, decide: decideAwaiting, apply: applyAwaiting };
