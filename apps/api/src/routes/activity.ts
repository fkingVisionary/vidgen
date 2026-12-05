import { findChannel } from '@docengine/animation';
import { ACTIVITY_KINDS, type ActivityView } from '@docengine/core';
import { ACTIVITY_PAGE_MAX, activityFeed, parseCursor, parseKinds, unknownKinds } from '@docengine/judge';
import { NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';

const Query = z.object({
  /** Only this channel's lines (its slug or id). A channel that does not exist, or an internal one, is 404. */
  channel: z.string().trim().min(1).max(100).optional(),
  /** Only lines at or after this time (ISO). */
  since: z.iso.datetime({ offset: true }).optional(),
  /** The kinds of line, comma-separated (APPROVAL, AUTOPILOT, JUDGEMENT, JOB_FAILED, JOB_DONE, PUBLICATION, STATUS, IDEAS, CHANNEL). */
  kinds: z
    .string()
    .trim()
    .max(300)
    .superRefine((v, ctx) => {
      const unknown = unknownKinds(v);
      if (unknown.length > 0) ctx.addIssue({ code: 'custom', message: `unknown kind ${unknown.join(', ')}: the kinds are ${ACTIVITY_KINDS.join(', ')}` });
    })
    .optional(),
  /** The `next` of the page before: the older page. */
  before: z
    .string()
    .trim()
    .max(200)
    .refine((v) => parseCursor(v) !== null, { message: 'not a cursor of the activity feed (pass the `next` of a page)' })
    .optional(),
  limit: z.coerce.number().int().min(1).max(ACTIVITY_PAGE_MAX).optional(),
});

/**
 * The activity feed (dashboard S5, owner-controls OC-6): what the studio did, newest first, paged by time. Read-only:
 * it reads what is already stored and writes nothing.
 */
export async function activityRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  app.get('/api/activity', async (req): Promise<ActivityView> => {
    const q = Query.parse(req.query ?? {});
    const channel = q.channel ? await findChannel(c.db, q.channel) : null;
    if (channel?.internal) throw new NotFoundError('Channel', q.channel!);
    return activityFeed(c.db, { channelId: channel?.id ?? null, since: q.since ? new Date(q.since) : null, kinds: parseKinds(q.kinds), before: q.before ?? null, limit: q.limit, episodes: c.env.EPISODES_ENABLED });
  });
}
