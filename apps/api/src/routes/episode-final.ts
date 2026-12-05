import { EPISODE_FINAL_WORDS, EpisodeFinalDecisionInput, type EpisodeFinalView, type EpisodesOutView } from '@docengine/core';
import { isPilot, type EpisodeService, type FinalDecision } from '@docengine/judge';
import { NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { loadEpisodeFinal, loadEpisodesOut, type FinalDeps } from '../episode-final.ts';
import { EPISODES_OFF } from './episodes.ts';

const EpisodeParams = z.object({ id: z.string().trim().min(1).max(100) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * From the channel's second episode Approve means public on a date (SW-028): the card sends the privacy explicitly, so
 * an approval without one, which would go out as the channel's default (Say What?'s is private), is refused here.
 */
export const PRIVACY_REQUIRED = 'Say how it goes out: send the privacy (public, unlisted or private), and the date for a public one';

function episodeId(params: unknown): string {
  const { id } = EpisodeParams.parse(params);
  if (!UUID.test(id)) throw new NotFoundError('Episode', id);
  return id;
}

/**
 * Watch and approve (V5, Gate 2 of an anthology episode). The owner watches the finished episode, picks its title and
 * thumbnail and approves it (it uploads), or says what is wrong ("Not this one": it goes back to be fixed); then sees
 * what went out. Behind EPISODES_ENABLED: off, each route answers a plain 404. The decision is
 * EpisodeService.decideFinal's, unchanged: its refusals (409, 400) pass through in its words, and the pilot goes out
 * private with no public date whatever is sent (it enforces SW-028).
 */
export async function episodeFinalRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const service = (reply: FastifyReply): EpisodeService | null => {
    if (c.episodes) return c.episodes;
    void reply.code(404).send({ error: 'NOT_FOUND', message: EPISODES_OFF });
    return null;
  };
  const deps: FinalDeps = { db: c.db, packageOf: (cutId) => c.packager.forEpisodeCut(cutId), connection: (channelId) => c.publisher.connection(channelId) };

  /** Making's Out tab: the episodes going out next and the ones out, each with its link and final cost. */
  app.get('/api/episodes/out', async (_req, reply): Promise<EpisodesOutView | undefined> => {
    if (!service(reply)) return;
    return loadEpisodesOut(c.db);
  });

  /** Everything Watch and approve shows and sends: the cut, the Judge, the final check, the package, the privacy, the account. */
  app.get('/api/episodes/:id/final', async (req, reply): Promise<EpisodeFinalView | undefined> => {
    if (!service(reply)) return;
    return loadEpisodeFinal(deps, episodeId(req.params));
  });

  /**
   * Gate 2: { decision: 'APPROVE', cutId, title?, thumbnail?, privacy?, publishAt? } or { decision: 'REJECT', cutId,
   * reason, target, kind? } (EpisodeFinalDecisionInput). Answers the decision and the page as it now stands.
   */
  app.post('/api/episodes/:id/final', async (req, reply): Promise<{ decision: FinalDecision; final: EpisodeFinalView } | undefined> => {
    const episodes = service(reply);
    if (!episodes) return;
    const id = episodeId(req.params);
    const actor = actorOf(req);
    const input = EpisodeFinalDecisionInput.parse(req.body ?? {});
    if (input.decision === 'APPROVE') {
      const episode = await c.db.episode.findUnique({ where: { id }, select: { channelId: true } });
      if (!episode) throw new NotFoundError('Episode', id);
      // A server with no publishing client cannot upload: the approval is refused in the page's words (PILOT-DRY), not
      // recorded and left waiting on an upload that is never tried.
      if (!(await c.publisher.connection(episode.channelId)).configured) return reply.code(409).send({ error: 'CONFLICT', message: EPISODE_FINAL_WORDS.cannot.notConfigured });
      if (!input.privacy && !(await isPilot(c.db, episode.channelId, id))) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: PRIVACY_REQUIRED });
    }
    const decision = await episodes.decideFinal(id, input, actor);
    req.log.info({ actor, episodeId: id, decision: decision.decision, cutId: decision.cutId }, 'episode Gate 2 decided from the dashboard');
    return { decision, final: await loadEpisodeFinal(deps, id) };
  });
}
