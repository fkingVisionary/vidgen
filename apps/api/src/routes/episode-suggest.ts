import type { EpisodeSuggestMoreInput } from '@docengine/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';

const Params = z.object({ id: z.uuid() });

/**
 * "Suggest more" (EpisodeService.suggestMore): the owner asks for `count` more stories (1 to 8, with an optional note
 * of up to 500 characters) while an episode's pitch waits for Gate 1. 202 `{episodeId, asked}`: the ask is recorded and
 * the Director finds the stories (a TOP_UP pitch job); they join the pickable ones. A 409 says in plain words why not
 * (a double tap: "We're already finding more stories: they will appear here"); a body the contract refuses is a 400.
 * With EPISODES_ENABLED off: a plain 404.
 */
export async function episodeSuggestRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  app.post('/api/episodes/:id/suggest', async (req, reply) => {
    if (!c.episodes) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Episodes are switched off' });
    const { id } = Params.parse(req.params);
    const done = await c.episodes.suggestMore(id, (req.body ?? {}) as EpisodeSuggestMoreInput, actorOf(req));
    return reply.code(202).send({ episodeId: done.episodeId, asked: done.asked });
  });
}
