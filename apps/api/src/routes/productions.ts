import type { ProductionProgress, ProductionsBoardView } from '@docengine/core';
import { BOARD_VIEWS, productionProgress, productionsBoard, type ProgressDeps } from '@docengine/judge';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';
import { findProject } from '../views.ts';

const ProjectParams = z.object({ id: z.string().trim().min(1).max(100) });
const Flag = z.enum(['true', 'false']).optional();

const BoardQuery = z.object({
  /** Only this channel's films (its slug or id). */
  channel: z.string().trim().min(1).max(100).optional(),
  view: z.enum(BOARD_VIEWS).default('all'),
  /** Include archived films. */
  archived: Flag,
  /** Include the films of internal and archived channels. */
  internal: Flag,
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

/** What the progress routes read of the container: raw reads and four settings. No stage, no provider. */
export function progressDeps(c: AppContainer): ProgressDeps {
  return {
    db: c.db,
    config: { videoCapUsd: c.env.STUDIO_MAX_VIDEO_COST_USD, autopilotEnabled: c.env.AUTOPILOT_ENABLED, workerConcurrency: c.env.WORKER_CONCURRENCY, lockTimeoutMs: c.env.JOB_LOCK_TIMEOUT_MS },
  };
}

/**
 * The progress model over HTTP (docs/design/STUDIO_DASHBOARD_AND_CHANNELS.md §4): where each video is, how far along,
 * who or what it is waiting on, since when, and what it has cost. Read-only: nothing here starts, decides or spends.
 *
 * - GET /api/productions: the board. Every film with its progress, in the board's order, with the counts of all of
 *   them (how many need the owner) and the same per channel.
 * - GET /api/projects/:id/progress: one film's card, with each step's start and end.
 */
export async function productionRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const deps = progressDeps(c);

  app.get('/api/productions', async (req): Promise<ProductionsBoardView> => {
    const q = BoardQuery.parse(req.query ?? {});
    return productionsBoard(deps, { ...(q.channel ? { channel: q.channel } : {}), view: q.view, archived: q.archived === 'true', internal: q.internal === 'true', limit: q.limit });
  });

  app.get('/api/projects/:id/progress', async (req): Promise<ProductionProgress> => {
    const { id } = ProjectParams.parse(req.params);
    const project = await findProject(c.db, id);
    if (!project) throw new NotFoundError('Project', id);
    // An episode's story or frame is part of its episode's card, which is not built yet.
    if (project.kind !== 'FILM') throw new ConflictError(`${project.title} is part of an anthology episode: its progress is shown on its episode, which is not built yet`);
    const progress = await productionProgress(deps, project.id);
    if (!progress) throw new NotFoundError('Project', id);
    return progress;
  });
}
