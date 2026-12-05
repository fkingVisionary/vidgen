import type { ChannelBrandView } from '@docengine/core';
import { findChannel } from '@docengine/animation';
import { approveAllCostumes, channelBrandView, decideCostume } from '@docengine/channel';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { servedMediaType } from './animation.ts';

const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });
const CostumeParams = ChannelParams.extend({ key: z.string().trim().min(1).max(60), decision: z.enum(['approve', 'remove']) });

/**
 * The brand board: a channel's registered brand set as the dashboard shows it
 * (its files by group with their approval, and the palette, the fonts and the
 * tagline of its newest guide version). No route uploads, replaces or deletes
 * a brand FILE, and the brand set's own files (the mascot, the logos, the
 * fonts) are approved only by a decision recorded in code (the seed). The one
 * exception is the topic costumes (COSTUME-2): the owner approves or removes
 * each on this page, or approves every one waiting at once, and the row
 * records who and when (a removed costume is never drawn again). The
 * identity can still change elsewhere: the tagline, the palette and the
 * fonts' uses are read from the channel's profile, which
 * PUT /api/channels/:ref/profile edits with no approval record (KI-155). So
 * the view names the guide version they come from and calls only files
 * approved. The files themselves are served by the media route
 * (GET /api/media/:id); the board lists a file only when that route's own
 * rule serves it.
 */
export async function brandRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  /** The channel's brand board. A channel with no brand set gets an empty view (`set: null`, no groups); an unknown channel is a 404. */
  app.get('/api/channels/:ref/brand', async (req): Promise<ChannelBrandView> => {
    const { ref } = ChannelParams.parse(req.params);
    const channel = await findChannel(c.db, ref);
    return channelBrandView(c.db, channel.id, servedMediaType);
  });

  // The costumes (COSTUME-2), decided by the owner:
  //   POST /api/channels/:ref/brand/costumes/:key/approve → 200 ChannelBrandView (409: already approved, or removed)
  //   POST /api/channels/:ref/brand/costumes/:key/remove  → 200 ChannelBrandView (409: already removed; never drawn again)
  //   POST /api/channels/:ref/brand/costumes/approve-all  → 200 ChannelBrandView (every costume waiting approved)
  app.post('/api/channels/:ref/brand/costumes/approve-all', async (req): Promise<ChannelBrandView> => {
    const { ref } = ChannelParams.parse(req.params);
    const channel = await findChannel(c.db, ref);
    const actor = actorOf(req);
    const keys = await approveAllCostumes(c.db, channel.id, actor);
    req.log.info({ channel: channel.slug, costumes: keys, actor }, 'costumes approved');
    return channelBrandView(c.db, channel.id, servedMediaType);
  });

  app.post('/api/channels/:ref/brand/costumes/:key/:decision', async (req): Promise<ChannelBrandView> => {
    const { ref, key, decision } = CostumeParams.parse(req.params);
    const channel = await findChannel(c.db, ref);
    const actor = actorOf(req);
    await decideCostume(c.db, channel.id, key, decision, actor);
    req.log.info({ channel: channel.slug, costume: key, decision, actor }, 'costume decided');
    return channelBrandView(c.db, channel.id, servedMediaType);
  });
}
