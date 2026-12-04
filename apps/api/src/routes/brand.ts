import type { ChannelBrandView } from '@docengine/core';
import { findChannel } from '@docengine/animation';
import { channelBrandView } from '@docengine/channel';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from '../container.ts';

const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });

/**
 * The brand board: a channel's registered brand set as the dashboard shows it
 * (its files by group with their approval, the palette, the fonts and the
 * tagline). Read-only on purpose: there is no route here, or anywhere, that
 * uploads, approves, replaces or deletes a brand file, so the approved
 * identity cannot change from the dashboard. The files themselves are served
 * by the media route (GET /api/media/:id), which allows a vector or font
 * asset only when it is a registered brand file.
 */
export async function brandRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  /** The channel's brand board. A channel with no brand set gets an empty view (`set: null`, no groups); an unknown channel is a 404. */
  app.get('/api/channels/:ref/brand', async (req): Promise<ChannelBrandView> => {
    const { ref } = ChannelParams.parse(req.params);
    const channel = await findChannel(c.db, ref);
    return channelBrandView(c.db, channel.id);
  });
}
