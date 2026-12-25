import { SetChannelStatusInput, type ChannelView } from '@docengine/core';
import { loadChannelView, setChannelStatus } from '@docengine/animation';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import { channelAutonomy, levelMoves } from '../channel-autonomy.ts';
import type { AppContainer } from '../container.ts';

const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });

/**
 * A channel's lifecycle: one channel whatever its status (the list leaves archived and internal channels out), and
 * its status. Pausing is the brake and is never refused; archiving is refused while something of the channel is
 * still under way (409, with the reasons); resuming and bringing back return it ACTIVE. Every change leaves the
 * autonomy level at L0, unless the owner resumes with `restoreLevel` (the level the pause recorded), and is recorded
 * with who, when and why. Nothing is deleted.
 */
export async function channelRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  /**
   * One channel, by id or slug, whatever its status: with its status changes, what would refuse an archive now, and
   * what a raise of its autonomy level would set going (KI-975: the page asks with it before it saves).
   */
  app.get('/api/channels/:ref', async (req): Promise<ChannelView> => {
    const view = await loadChannelView(c.db, ChannelParams.parse(req.params).ref);
    return { ...view, autonomy: await channelAutonomy(c.db, view.id, c.autopilot.enabled) };
  });

  /**
   * Pause, resume, archive or bring back: { status, reason?, foldedInto?, restoreLevel? }. The same status again changes
   * nothing. `restoreLevel: true` (with ACTIVE) is the owner's choice to resume at the level the pause recorded
   * (KI-365); the Autopilot then looks at the channel's productions now, as when the level is raised on its page.
   */
  app.put('/api/channels/:ref/status', async (req): Promise<ChannelView> => {
    const { ref } = ChannelParams.parse(req.params);
    const input = SetChannelStatusInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const { channel, changed, restoredLevel } = await setChannelStatus(c.db, ref, input, actor);
    if (changed) req.log.info({ actor, channelId: channel.id, slug: channel.slug, status: channel.status, reason: input.reason ?? null, level: channel.autonomyLevel, restoredLevel }, 'channel status set');
    if (restoredLevel) {
      // Not at a project with an archive date, of any kind, nor a published one (LEVEL_MOVES).
      for (const p of await levelMoves(c.db, channel.id)) void c.autopilot.advance(p.id, 'autonomy level restored on resume');
    }
    return loadChannelView(c.db, channel.id);
  });
}
