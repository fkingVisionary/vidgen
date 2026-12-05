import { DecisionReasonInput, type OwnerDecision } from '@docengine/core';
import { NotFoundError, giveReason, listDecisions } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';

/**
 * The owner's decisions as the learning loop records them (docs/design/LEARNING_LOOP.md §3, Phase 0).
 *
 *   GET   /api/decisions[?episodeId=&channelId=&projectId=&limit=]  → { items: OwnerDecision[] }, newest first
 *   PATCH /api/decisions/:id/reason  { reason?, tags?, skip? }      → OwnerDecision: the "Why?" row's answer, or a
 *                                     reason added or changed later; 409 after seven days. Changes no decision.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IdParams = z.object({ id: z.string().trim().min(1).max(100) });
const ListQuery = z.object({
  episodeId: z.uuid().optional(),
  channelId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function decisionRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  app.get('/api/decisions', async (req): Promise<{ items: OwnerDecision[] }> => {
    const q = ListQuery.parse(req.query ?? {});
    return { items: await listDecisions(c.db, q) };
  });

  app.patch('/api/decisions/:id/reason', async (req): Promise<OwnerDecision> => {
    const { id } = IdParams.parse(req.params);
    if (!UUID.test(id)) throw new NotFoundError('Decision', id);
    const input = DecisionReasonInput.parse(req.body ?? {});
    const out = await giveReason(c.db, id, input);
    req.log.info({ actor: actorOf(req), decisionId: id, kind: out.kind, skip: input.skip === true, tags: out.reasonTags.length, words: !!input.reason }, 'a reason was given for a decision');
    return out;
  });
}
