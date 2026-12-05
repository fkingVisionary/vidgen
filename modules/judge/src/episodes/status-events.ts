import { EPISODE_STATUS_CHANGED, EpisodeStatusChangedData, type EpisodeStatus } from '@docengine/core';
import type { Prisma, Tx } from '@docengine/database';

/**
 * Records a change of an episode's status (dashboard PM5): one EPISODE_STATUS_CHANGED event on its frame project, in
 * the transaction that changes the status (the pitch, Gate 1, every Director transition). `from` is null when the
 * episode is made.
 */
export async function recordEpisodeStatus(
  tx: Tx,
  e: { frameProjectId: string; episodeId: string; from: EpisodeStatus | null; to: EpisodeStatus; reason: string; by: string; jobId?: string },
): Promise<void> {
  const data = EpisodeStatusChangedData.parse({ episodeId: e.episodeId, from: e.from, to: e.to, reason: e.reason, by: e.by });
  const message = `Episode ${e.from ? `${e.from.toLowerCase()} → ` : ''}${e.to.toLowerCase()}: ${e.reason}`.slice(0, 2000);
  await tx.projectEvent.create({ data: { projectId: e.frameProjectId, type: EPISODE_STATUS_CHANGED, message, data: data as Prisma.InputJsonValue, ...(e.jobId ? { jobId: e.jobId } : {}) } });
}
