import type { ChannelBrandView } from '@docengine/core';
import { findChannel } from '@docengine/animation';
import { channelBrandView } from '@docengine/channel';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';
import { servedMediaType } from './animation.ts';

const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });

/**
 * The brand board: a channel's registered brand set as the dashboard shows it
 * (its files by group with their approval, and the palette, the fonts and the
 * tagline of its newest guide version). This route reads and writes nothing,
 * and no route uploads, approves, replaces or deletes a brand FILE. It does
 * not follow that the identity cannot change: the tagline, the palette and
 * the fonts' uses are read from the channel's profile, which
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
}
