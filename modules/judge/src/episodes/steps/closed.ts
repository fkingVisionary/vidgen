import type { Applied, Decision, DirectorCtx, EpisodeSnapshot, Handler } from '../director-ctx.ts';

/**
 * DENIED, REJECTED and CANCELLED (docs/design/ANTHOLOGY_EPISODES.md §1.3): terminal. A denied theme made no story
 * project. A rejected or cancelled episode's member projects (its frame and its stories) are archived, except a story
 * already in the channel's catalogue (its render passed: the story outlives its episode); the Autopilot spends nothing
 * on a member of an episode that is over (memberOut) in the meantime.
 */

export type CloseAction = { kind: 'ARCHIVE_MEMBERS'; projectIds: string[] };

/** The episode's member projects that are not archived and not in the catalogue (load). */
export interface ClosedExtra {
  open: string[];
}

export async function loadClosed(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<ClosedExtra> {
  if (snap.episode.status === 'DENIED') return { open: [] };
  const ids = [snap.episode.frameProjectId, ...snap.members.map((m) => m.projectId)];
  const catalogued = await ctx.db.catalogueStory.findMany({ where: { projectId: { in: ids } }, select: { projectId: true } });
  const kept = new Set(catalogued.map((c) => c.projectId));
  const archived = new Set(snap.members.filter((m) => m.archived).map((m) => m.projectId));
  if (snap.frame.archived) archived.add(snap.episode.frameProjectId);
  return { open: ids.filter((id) => !kept.has(id) && !archived.has(id)) };
}

export function decideClosed(snap: EpisodeSnapshot, extra: ClosedExtra): Decision<CloseAction> {
  if (!extra.open.length) return { kind: 'wait', why: `the episode is ${snap.episode.status.toLowerCase()}: nothing more is made` };
  return { kind: 'act', action: { kind: 'ARCHIVE_MEMBERS', projectIds: extra.open }, why: `the episode is ${snap.episode.status.toLowerCase()}: archive its ${extra.open.length} member projects` };
}

export async function applyClosed(ctx: DirectorCtx, _snap: EpisodeSnapshot, action: CloseAction): Promise<Applied> {
  const done = await ctx.db.project.updateMany({ where: { id: { in: action.projectIds }, archivedAt: null }, data: { archivedAt: ctx.now() } });
  if (!done.count) return { wait: 'its member projects are archived' };
  ctx.logger.info({ episodeId: ctx.episodeId, archived: done.count }, "the Director archived a closed episode's member projects");
  return 'did';
}

export const closed: Handler<CloseAction, ClosedExtra> = { load: loadClosed, decide: decideClosed, apply: applyClosed };
