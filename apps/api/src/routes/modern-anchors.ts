import { drawModernCandidates, findChannel, modernAnchorsView, pickModernAnchors } from '@docengine/animation';
import type { ModernAnchorsPage, ModernAnchorsPickedView, ModernDrawLast, ModernDrawRunning } from '@docengine/core';
import { ConflictError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';

const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });
const PickBody = z.strictObject({ character: z.uuid(), set: z.uuid() });

/**
 * The channel's modern samples (MODERN-1, SW-043), from the channel page:
 *
 *   GET  /api/channels/:ref/modern-anchors        the samples drawn, the two picked, and a draw running or the last one
 *   POST /api/channels/:ref/modern-anchors/draw   draw a new set (a few cents, in the background) → 202 (409: one is running, or the channel has no anchors)
 *   PUT  /api/channels/:ref/modern-anchors        { character, set } → the pick: a new guide version, stories in progress moved to it
 *
 * A draw runs in this process, one per channel; what it keeps is in the
 * channel's library, so a restart loses only the running draw (its pictures
 * so far are kept). A draw still running when the server stops is stopped.
 */
export async function modernAnchorRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const running = new Map<string, ModernDrawRunning & { stop: AbortController }>();
  const last = new Map<string, ModernDrawLast>();

  const page = async (ref: string): Promise<ModernAnchorsPage> => {
    const view = await modernAnchorsView(c.db, ref);
    const r = running.get(view.channel.id);
    return { ...view, drawing: r ? { startedAt: r.startedAt, startedBy: r.startedBy, done: r.done, total: r.total } : null, last: last.get(view.channel.id) ?? null };
  };

  app.get('/api/channels/:ref/modern-anchors', async (req): Promise<ModernAnchorsPage> => page(ChannelParams.parse(req.params).ref));

  app.post('/api/channels/:ref/modern-anchors/draw', async (req, reply): Promise<ModernAnchorsPage> => {
    const { ref } = ChannelParams.parse(req.params);
    const channel = await findChannel(c.db, ref);
    if (running.has(channel.id)) throw new ConflictError('Samples are being drawn already: they show here in a minute or two');
    const view = await modernAnchorsView(c.db, channel.id);
    if (!view.hasAnchors) throw new ConflictError(`${channel.name} has no style anchors yet: its look comes first, then its modern samples`);
    const actor = actorOf(req);
    const run = { startedAt: new Date().toISOString(), startedBy: actor, done: 0, total: 0, stop: new AbortController() };
    running.set(channel.id, run);
    const log = req.log.child({ channel: channel.slug, modernAnchors: true });
    void drawModernCandidates({
      db: c.db,
      providers: c.providers,
      channelRef: channel.id,
      actor,
      signal: run.stop.signal,
      ...(c.env.ANIMATION_QA_MODEL ? { qaModel: c.env.ANIMATION_QA_MODEL } : {}),
      onProgress: (done, total) => {
        run.done = done;
        run.total = total;
      },
    })
      .then((result) => {
        last.set(channel.id, { finishedAt: new Date().toISOString(), error: null, result });
        log.info({ batch: result.batch, kept: result.kept.length, missed: result.missed.map((m) => `${m.label}: ${m.status}`), spentUsd: result.spentUsd, actor }, 'modern samples drawn');
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        last.set(channel.id, { finishedAt: new Date().toISOString(), error: message, result: null });
        log.error({ err, actor }, 'modern samples: the draw failed');
      })
      .finally(() => running.delete(channel.id));
    void reply.code(202);
    return page(channel.id);
  });

  app.put('/api/channels/:ref/modern-anchors', async (req): Promise<ModernAnchorsPickedView> => {
    const { ref } = ChannelParams.parse(req.params);
    const body = PickBody.parse(req.body);
    const actor = actorOf(req);
    const picked = await pickModernAnchors(c.db, ref, body, actor);
    req.log.info({ channel: picked.guide.channelSlug, guideVersion: picked.guide.version, figure: body.character, place: body.set, projects: picked.projects, episodes: picked.episodes, actor }, 'modern samples picked');
    return { page: await page(picked.guide.channelId), guideVersion: picked.guide.version, projects: picked.projects, episodes: picked.episodes };
  });

  app.addHook('onClose', async () => {
    for (const r of running.values()) r.stop.abort(new Error('the server stopped'));
  });
}
