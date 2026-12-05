import type { EpisodeDecisionInput, EpisodePageView, EpisodePitchInput, EpisodeReadinessView, EpisodeResumeInput, EpisodeSummaryView } from '@docengine/core';
import type { EpisodeResumption, EpisodeService, PitchedEpisode, ThemeDecision } from '@docengine/judge';
import { NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { episodeReadiness, loadEpisodePage, loadEpisodeSummaries } from '../episode-views.ts';

/** What every episode route answers while EPISODES_ENABLED is off. */
export const EPISODES_OFF = 'Episodes are switched off';

const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });
const EpisodeParams = z.object({ id: z.string().trim().min(1).max(100) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ListQuery = z.object({ open: z.enum(['true', 'false']).optional() });

/** An episode's id from the path: anything that is not one is an episode that does not exist. */
function episodeId(params: unknown): string {
  const { id } = EpisodeParams.parse(params);
  if (!UUID.test(id)) throw new NotFoundError('Episode', id);
  return id;
}

/**
 * Anthology episodes from the dashboard (V3, SW-028: one start-to-finish path). The owner starts one from the New
 * video sheet (readiness, then the pitch), picks its stories (Gate 1: the decision), and answers its holds (resume).
 * Every route is behind EPISODES_ENABLED: off, each answers a plain 404. Each POST nudges the Director; nothing here
 * spends money (the Director's pitch job does). Refusals are the episode service's own 409s, in its words.
 */
export async function episodeRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  /** The episode service, or the plain 404 when episodes are switched off. */
  const service = (reply: FastifyReply): EpisodeService | null => {
    if (c.episodes) return c.episodes;
    void reply.code(404).send({ error: 'NOT_FOUND', message: EPISODES_OFF });
    return null;
  };

  /** Whether the channel can start an episode now, and what the New video sheet offers for it. */
  app.get('/api/channels/:ref/episodes/readiness', async (req, reply): Promise<EpisodeReadinessView | undefined> => {
    if (!service(reply)) return;
    const { ref } = ChannelParams.parse(req.params);
    return episodeReadiness({ db: c.db, videoCeilingUsd: c.env.STUDIO_MAX_VIDEO_COST_USD, connection: (channelId) => c.publisher.connection(channelId), autopilotEnabled: c.env.AUTOPILOT_ENABLED }, ref);
  });

  /** Starts an episode: EpisodePitchInput ({ stories?, topic?, named?, brief?, runtimeMinutes?, capUsd? }). 201 with the episode. */
  app.post('/api/channels/:ref/episodes/pitch', async (req, reply): Promise<(PitchedEpisode & { href: string }) | undefined> => {
    const episodes = service(reply);
    if (!episodes) return;
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const episode = await episodes.pitch(ref, actor, (req.body ?? {}) as EpisodePitchInput);
    req.log.info({ actor, episodeId: episode.id, channelId: episode.channelId, stories: episode.storiesTarget }, 'episode started from the dashboard');
    c.director?.nudge(episode.id);
    return reply.code(201).send({ ...episode, href: `/episodes/${episode.id}` });
  });

  /** The episodes: open ones first, then the newest first (`?open=true`: the open ones alone). */
  app.get('/api/episodes', async (req, reply): Promise<{ items: EpisodeSummaryView[] } | undefined> => {
    if (!service(reply)) return;
    const { open } = ListQuery.parse(req.query ?? {});
    return { items: await loadEpisodeSummaries(c.db, { open: open === 'true' }) };
  });

  /** One episode, as its page shows it. */
  app.get('/api/episodes/:id', async (req, reply): Promise<EpisodePageView | undefined> => {
    if (!service(reply)) return;
    return loadEpisodePage(c.db, episodeId(req.params));
  });

  /** Gate 1: { decision: 'APPROVE', first?, strike? } or { decision: 'DENY', reason }. */
  app.post('/api/episodes/:id/decision', async (req, reply): Promise<ThemeDecision | undefined> => {
    const episodes = service(reply);
    if (!episodes) return;
    const id = episodeId(req.params);
    const actor = actorOf(req);
    const decided = await episodes.decide(id, (req.body ?? {}) as EpisodeDecisionInput, actor);
    req.log.info({ actor, episodeId: id, decision: decided.decision }, 'episode Gate 1 decided from the dashboard');
    // The service nudges the Director once the decision is committed (onDecided).
    return decided;
  });

  /** The owner's answer to the open hold: one of the choices it offers ({ action, named?, candidateKey?, note? }). */
  app.post('/api/episodes/:id/resume', async (req, reply): Promise<EpisodeResumption | undefined> => {
    const episodes = service(reply);
    if (!episodes) return;
    const id = episodeId(req.params);
    const actor = actorOf(req);
    const resumed = await episodes.resume(id, (req.body ?? {}) as EpisodeResumeInput, actor);
    req.log.info({ actor, episodeId: id, action: resumed.action }, 'episode hold answered from the dashboard');
    return resumed;
  });
}
