import { findChannel } from '@docengine/animation';
import type { DisplayCurrencyView, ProductionWithJourney, ProductionsJourneyBoardView, ProgressDurationsView } from '@docengine/core';
import { BOARD_VIEWS, ProgressDurations, productionProgress, productionsBoard, type ProgressDeps } from '@docengine/judge';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';
import { withJourney } from '../progress/journey.ts';
import { findProject } from '../views.ts';
import { boardCacheOf } from '../board-cache.ts';

const ProjectParams = z.object({ id: z.string().trim().min(1).max(100) });
const Flag = z.enum(['true', 'false']).optional();

const BoardQuery = z.object({
  /** Only this channel's films (its slug or id). A channel that does not exist is 404, never an empty board. */
  channel: z.string().trim().min(1).max(100).optional(),
  view: z.enum(BOARD_VIEWS).default('all'),
  /** Include archived films. */
  archived: Flag,
  /** Include the films of internal and archived channels. */
  internal: Flag,
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

const DurationsQuery = z.object({
  /** Resolve each unit for this channel's films (its slug or id). Absent: for films in no channel. */
  channel: z.string().trim().min(1).max(100).optional(),
});

/**
 * What the progress routes read of the container: raw reads and four settings. No stage, no provider. With
 * `durations`, a card's weights, its estimate of the work left and its "slower than usual" flag use the measured run
 * times; without, the seeds.
 */
export function progressDeps(c: AppContainer, durations?: ProgressDurations): ProgressDeps {
  return {
    db: c.db,
    config: { videoCapUsd: c.env.STUDIO_MAX_VIDEO_COST_USD, autopilotEnabled: c.env.AUTOPILOT_ENABLED, workerConcurrency: c.env.WORKER_CONCURRENCY, lockTimeoutMs: c.env.JOB_LOCK_TIMEOUT_MS },
    ...(durations ? { durations: (channelId: string | null) => durations.unitsFor(channelId) } : {}),
    warn: (message, err) => c.logger.warn({ err }, message),
  };
}

const durationTables = new WeakMap<AppContainer, ProgressDurations>();

/** The process's one measured table (the board, the card, the durations route and the inbox's "Needs you" queue read the same). */
export function progressDurations(c: AppContainer): ProgressDurations {
  let table = durationTables.get(c);
  if (!table) {
    table = new ProgressDurations(c.db, { warn: (message, err) => c.logger.warn({ err }, message) });
    durationTables.set(c, table);
  }
  return table;
}

/**
 * The progress model over HTTP (docs/design/STUDIO_DASHBOARD_AND_CHANNELS.md §4): where each video is, how far along,
 * who or what it is waiting on, since when, and what it has cost. Read-only: nothing here starts, decides or spends.
 *
 * - GET /api/productions: the board. Every film with its progress, in the board's order, with the counts of all of
 *   them (how many need the owner) and the same per channel.
 * - GET /api/projects/:id/progress: one film's card, with each step's start and end.
 * - GET /api/progress/durations: where the estimates come from. Each unit of machine work with the time expected of
 *   it, marked MEASURED (from how many real runs, of which channel or of every film) or SEED, and every measured row.
 * - GET /api/display: the owner's own currency and the rate the dashboard shows "about A$X" beside a US-dollar
 *   amount with (DISPLAY_CURRENCY, DISPLAY_FX_RATE); without a rate, nothing extra is shown.
 *
 * Each card of the board and the film's own card also carry its journey (the six plain steps and Out, a lane per
 * story, the one-line "now" sentence: packages/core journey.ts) and its newest frame, both added beside the progress
 * model's fields (nothing of the card is removed or changed).
 */
export async function productionRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  // One measured table for the process, kept ten minutes: the board, the card and the durations route share it. When
  // it cannot be measured the board and the card use the seeds (said once in the log); only the durations route fails.
  const durations = progressDurations(c);
  const deps = progressDeps(c, durations);

  app.get('/api/productions', async (req): Promise<ProductionsJourneyBoardView> => {
    const q = BoardQuery.parse(req.query ?? {});
    // A misspelt channel is not "nothing needs you": it is no such channel (404, as the durations route answers).
    const channel = q.channel ? await findChannel(c.db, q.channel) : null;
    const board = await productionsBoard(deps, { ...(channel ? { channel: channel.id } : {}), view: q.view, archived: q.archived === 'true', internal: q.internal === 'true', limit: q.limit }, boardCacheOf(c));
    return { ...board, items: await withJourney(c.db, board.items) };
  });

  app.get('/api/projects/:id/progress', async (req): Promise<ProductionWithJourney> => {
    const { id } = ProjectParams.parse(req.params);
    const project = await findProject(c.db, id);
    if (!project) throw new NotFoundError('Project', id);
    // An episode's story or frame is part of its episode's card, which is not built yet.
    if (project.kind !== 'FILM') throw new ConflictError(`${project.title} is part of an anthology episode: its progress is shown on its episode, which is not built yet`);
    const progress = await productionProgress(deps, project.id);
    if (!progress) throw new NotFoundError('Project', id);
    return (await withJourney(c.db, [progress]))[0]!;
  });

  app.get('/api/progress/durations', async (req): Promise<ProgressDurationsView> => {
    const q = DurationsQuery.parse(req.query ?? {});
    const channel = q.channel ? await findChannel(c.db, q.channel) : null;
    return durations.view(channel ? { id: channel.id, slug: channel.slug, name: channel.name } : null);
  });

  app.get('/api/display', async (): Promise<DisplayCurrencyView> => ({ currency: c.env.DISPLAY_CURRENCY, rate: c.env.DISPLAY_FX_RATE ?? null }));
}
