import { EpisodeCancelInput, FirstStoryTermSampleInput, type EpisodeCapChange, type EpisodeCapInput, type EpisodeDecisionInput, type EpisodeFirstStoryView, type EpisodePageView, type EpisodePitchInput, type EpisodeReadinessView, type EpisodeResumeInput, type EpisodeSummaryView, type TopicIdeasFreshView } from '@docengine/core';
import { TopicIdeasService, type EpisodeCancellation, type EpisodeResumption, type EpisodeService, type PitchedEpisode, type ThemeDecision } from '@docengine/judge';
import { NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { episodeReadiness, loadEpisodePage, loadEpisodeSummaries, type EpisodeViewOptions } from '../episode-views.ts';
import { loadFirstStory, sampleFirstStoryTerm, startCaptionPreview, type TermSampleResult } from '../first-story.ts';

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
 * video sheet (readiness, then the pitch), picks its stories (Gate 1: the decision), answers its holds (resume), and
 * changes its budget (cap).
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
  /**
   * The channels' topic ideas (TOPICS-1), with episodes on: made by the AI slot with the Ideas agent's model, in the
   * ledger. The legacy owner can refill on read. In accounts mode only an explicit Fresh ideas action can start a set.
   */
  const topics = c.episodes ? new TopicIdeasService({ db: c.db, providers: c.providers, logger: c.logger, ...(c.env.IDEAS_MODEL ? { model: c.env.IDEAS_MODEL } : {}) }) : null;
  app.addHook('onClose', async () => topics?.settled());

  /** Whether the channel can start an episode now, and what the New video sheet offers for it (its topic ideas among it). */
  app.get('/api/channels/:ref/episodes/readiness', async (req, reply): Promise<EpisodeReadinessView | undefined> => {
    if (!service(reply)) return;
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    // This read can start a paid set of ideas, and a read needs no x-studio-action (KI-917). So it starts one only for
    // the studio's own page: a request the browser marks as coming from another site (a link or a picture on someone
    // else's page, sent with the password the browser holds) still gets its answer, and makes nothing.
    const site = req.headers['sec-fetch-site'];
    const fromStudio = site === undefined || site === 'same-origin';
    return episodeReadiness(
      {
        db: c.db,
        videoCeilingUsd: c.env.STUDIO_MAX_VIDEO_COST_USD,
        connection: (channelId) => c.publisher.connection(channelId),
        autopilotEnabled: c.env.AUTOPILOT_ENABLED,
        ...(topics ? { topicIdeas: (channel, ready) => topics.view(channel, { ready: ready && fromStudio && c.env.STUDIO_AUTH === 'legacy', actor }) } : {}),
      },
      ref,
    );
  });

  /**
   * "Fresh ideas": a new set of the channel's topic ideas, made now (one AI call, a second for a bad answer), replacing
   * the stored set. { topics, mock, costUsd }. 409 for an archived channel, or while a set is being made; 503 in plain
   * words when none could be made (the stored set is kept).
   */
  app.post('/api/channels/:ref/topic-ideas', async (req, reply): Promise<TopicIdeasFreshView | undefined> => {
    if (!service(reply) || !topics) return;
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const fresh = await topics.fresh(ref, actor);
    req.log.info({ actor, channel: ref, topics: fresh.topics.length, mock: fresh.mock, costUsd: fresh.costUsd }, 'fresh topic ideas from the dashboard');
    return fresh;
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
    return { items: await loadEpisodeSummaries(c.db, { open: open === 'true', autopilotEnabled: c.env.AUTOPILOT_ENABLED }) };
  });

  /** One episode, as its page shows it. */
  app.get('/api/episodes/:id', async (req, reply): Promise<EpisodePageView | undefined> => {
    if (!service(reply)) return;
    // KI-988: a finished story with no lighter copy to watch has one made; the page does not wait for it.
    const makePreviews: EpisodeViewOptions['makePreviews'] = (renders) => {
      for (const r of renders) void startCaptionPreview(c.db, c.providers, r);
    };
    return loadEpisodePage(c.db, episodeId(req.params), { autopilotEnabled: c.env.AUTOPILOT_ENABLED, makePreviews });
  });

  /**
   * "Make one story first" (PILOT-SAFE-1, SW-040): the first story's section of the page at either stop (its script as
   * it will be spoken with the Judge's scores and notes, the names to hear, the finished story, the owner's notes). A
   * 409 for an episode that was not started with the option. The stops are answered through resume, and stopped
   * through cancel.
   */
  app.get('/api/episodes/:id/first-story', async (req, reply): Promise<EpisodeFirstStoryView | undefined> => {
    if (!service(reply)) return;
    return loadFirstStory(c.db, c.providers, episodeId(req.params));
  });

  /** One name of the first story's script, voiced in the channel's voice ({ term, maxCostUsd? }): priced before the call, on the story's ledger, kept. */
  app.post('/api/episodes/:id/first-story/terms/sample', async (req, reply): Promise<TermSampleResult | undefined> => {
    if (!service(reply)) return;
    const id = episodeId(req.params);
    const input = FirstStoryTermSampleInput.parse(req.body ?? {});
    const made = await sampleFirstStoryTerm(c.db, c.providers, id, input);
    req.log.info({ actor: actorOf(req), episodeId: id, term: made.term, usd: made.usd, reused: made.reused }, "a name of the episode's first story was voiced");
    return made;
  });

  /** Gate 1: { decision: 'APPROVE', first?, strike?, oneStoryFirst? } or { decision: 'DENY', reason }. */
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

  /**
   * The owner stops the episode ({ reason? }, KI-367): its queued jobs are cancelled, a hold is closed, it is
   * CANCELLED and the fact recorded; a job already running finishes or fails. A 409 in plain words at Gate 2 or after
   * it, or once it is over.
   */
  app.post('/api/episodes/:id/cancel', async (req, reply): Promise<EpisodeCancellation | undefined> => {
    const episodes = service(reply);
    if (!episodes) return;
    const id = episodeId(req.params);
    const input = EpisodeCancelInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const stopped = await episodes.cancel(id, actor, input.reason ?? null);
    req.log.info({ actor, episodeId: id, from: stopped.from, cancelledJobs: stopped.cancelledJobs, runningJobs: stopped.runningJobs }, 'episode stopped from the dashboard');
    return stopped;
  });

  /**
   * The owner changes the episode's budget ({ capUsd, reason? }, BUDGET-1): raised, or lowered as far as what it has
   * committed. A 409 in plain words below that, or once the episode is over. A budget hold is still answered through
   * resume ("Go on: I have raised its budget"): this answers none.
   */
  app.post('/api/episodes/:id/cap', async (req, reply): Promise<EpisodeCapChange | undefined> => {
    const episodes = service(reply);
    if (!episodes) return;
    const id = episodeId(req.params);
    const actor = actorOf(req);
    const changed = await episodes.setCap(id, (req.body ?? {}) as EpisodeCapInput, actor);
    req.log.info({ actor, episodeId: id, fromUsd: changed.fromUsd, toUsd: changed.toUsd, committedUsd: changed.committedUsd }, 'episode budget changed from the dashboard');
    // The service nudges the Director once the change is committed (onDecided).
    return changed;
  });
}
