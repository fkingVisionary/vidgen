import { ChooseThumbnailInput, ChooseTitleInput, GenerateIdeasInput, IDEA_STATUSES, IdeaDecisionInput, type AttentionSummary } from '@docengine/core';
import { findChannel } from '@docengine/animation';
import { ApprovePublishInput, attentionSummary, refuseEpisodePart, refuseEpisodePartPackage, unavailableAttention } from '@docengine/judge';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { boardCacheOf } from '../board-cache.ts';
import { progressDeps, progressDurations } from './productions.ts';

/**
 * Studio routes (STUDIO_PLAN §3, §6): each channel's Ideas agent, Gate 1 (approve or deny an idea; an approval
 * starts the project and its research) and the approvals inbox (ideas waiting, finished videos waiting).
 */
const ChannelParams = z.object({ ref: z.string().min(1).max(200) });
const IdParams = z.object({ id: z.uuid() });
const ListQuery = z.object({ channel: z.string().max(200).optional(), status: z.enum(IDEA_STATUSES).optional() });
const LengthInput = z
  .object({ targetMinutesMin: z.number().int().min(1).max(180), targetMinutesMax: z.number().int().min(1).max(180) })
  .strict()
  .refine((v) => v.targetMinutesMin <= v.targetMinutesMax, { message: 'targetMinutesMin must be ≤ targetMinutesMax', path: ['targetMinutesMin'] });

export async function studioRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  /**
   * The approvals inbox: ideas waiting for a decision (best first), finished videos waiting to be watched, and the
   * "Needs you" queue, read with the board's own settings and measured durations (the board and the badge agree).
   */
  app.get('/api/inbox', async () => c.ideas.inbox(progressDeps(c, progressDurations(c)), boardCacheOf(c)));

  /**
   * The badge's count alone (every page polls it): the queue's summary without its cards, from the board's shared
   * reading. A queue that cannot be read answers `unavailable` with no count, as the inbox does.
   */
  app.get('/api/inbox/count', async (req): Promise<AttentionSummary> =>
    attentionSummary(progressDeps(c, progressDurations(c)), { cache: boardCacheOf(c), episodes: c.env.EPISODES_ENABLED }).catch((err: unknown) => {
      req.log.error({ err: err instanceof Error ? err.message : String(err) }, 'the Needs-you count could not be read');
      return unavailableAttention().attention;
    }),
  );

  app.get('/api/ideas', async (req) => c.ideas.list(ListQuery.parse(req.query ?? {})));

  /** A batch of the channel's Ideas agent (a model call in the background): 202 with the batch to poll. */
  app.post('/api/channels/:ref/ideas/generate', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const input = GenerateIdeasInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const batch = await c.ideas.generate(ref, input, actor);
    req.log.info({ actor, channel: ref, batchId: batch.id, count: batch.requested }, 'ideas batch started');
    return reply.code(202).send(batch);
  });

  app.get('/api/idea-batches/:id', async (req) => c.ideas.batch(IdParams.parse(req.params).id));

  /** Gate 1: approve (the project and its research start) or deny with a reason (the next batch learns from it). */
  app.post('/api/ideas/:id/decision', async (req) => {
    const { id } = IdParams.parse(req.params);
    const input = IdeaDecisionInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const idea = await c.ideas.decide(id, input, actor);
    req.log.info({ actor, ideaId: id, decision: input.decision, projectId: idea.projectId }, 'idea decided');
    return idea;
  });

  /** The project's YouTube package (null: none yet). */
  app.get('/api/projects/:id/package', async (req) => c.packager.latest(IdParams.parse(req.params).id));

  /**
   * Packages the project's newest finished render (one model call; the thumbnail composed from its set and cast). A
   * single film's only: a story or the frame of an episode is refused (409), before anything is paid (KI-377).
   */
  app.post('/api/projects/:id/package', async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    await refuseEpisodePart(c.db, id);
    const pkg = await c.packager.package(id);
    req.log.info({ actor: actorOf(req), projectId: id, packageId: pkg.id }, 'video packaged');
    return reply.code(201).send(pkg);
  });

  /** The title the person picked at Gate 2 (never on a package of one story of an episode: 409). */
  app.put('/api/packages/:id/title', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { title } = ChooseTitleInput.parse(req.body ?? {});
    await refuseEpisodePartPackage(c.db, id);
    return c.packager.chooseTitle(id, title);
  });

  /** The thumbnail (by its layout) the person picked at Gate 2: one of the package's variants, a flagged one too. */
  app.put('/api/packages/:id/thumbnail', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { layout } = ChooseThumbnailInput.parse(req.body ?? {});
    await refuseEpisodePartPackage(c.db, id);
    const pkg = await c.packager.chooseThumbnail(id, layout);
    req.log.info({ actor: actorOf(req), packageId: id, layout }, 'thumbnail chosen');
    return pkg;
  });

  // ── Publishing ─────────────────────────────────────────────────────────────

  /** The channel's publishing account (never its token). */
  app.get('/api/channels/:ref/connection', async (req) => c.publisher.connection(ChannelParams.parse(req.params).ref));

  /** Starts the sign-in: a redirect to the consent page (offline access), back to the callback below. */
  app.get('/api/channels/:ref/youtube/connect', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol).split(',')[0]!.trim();
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
    const url = await c.publisher.connectUrl(ref, `${proto}://${host}/api/oauth/youtube/callback`);
    return reply.redirect(url);
  });

  /** The sign-in came back: store the account for the channel, back to the channel page. */
  app.get('/api/oauth/youtube/callback', async (req, reply) => {
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(req.query ?? {});
    if (q.error || !q.code || !q.state) return reply.redirect(`/channels?connectError=${encodeURIComponent(q.error ?? 'the sign-in was cancelled')}`);
    try {
      const slug = await c.publisher.completeConnect(q.code, q.state, actorOf(req));
      return reply.redirect(`/channels/${encodeURIComponent(slug)}?connected=1`);
    } catch (err) {
      req.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'channel connection failed');
      return reply.redirect(`/channels?connectError=${encodeURIComponent(err instanceof Error ? err.message.slice(0, 300) : 'the connection failed')}`);
    }
  });

  app.delete('/api/channels/:ref/connection', async (req, reply) => {
    await c.publisher.disconnect(ChannelParams.parse(req.params).ref);
    return reply.code(204).send();
  });

  /**
   * Gate 2 of a single film: approve the project's newest finished render for publishing (packaged first if it is
   * not). A story or the frame of an episode is refused (409): it is approved with the episode (KI-377).
   */
  app.post('/api/projects/:id/publish', async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    // Validated here; passed as sent, so a privacy not given is the channel's default (not the schema's).
    ApprovePublishInput.parse(req.body ?? {});
    await refuseEpisodePart(c.db, id);
    const actor = actorOf(req);
    const pub = await c.publisher.approve(id, (req.body ?? {}) as ApprovePublishInput, actor);
    req.log.info({ actor, projectId: id, publicationId: pub.id, privacy: pub.privacy, publishAt: pub.publishAt }, 'approved for publishing');
    return reply.code(201).send(pub);
  });

  app.get('/api/publications', async (req) => c.publisher.list(z.object({ projectId: z.uuid().optional() }).parse(req.query ?? {})));

  /** The length the channel's ideas are pitched at (an approved idea's project follows its format's minutes; in a channel without a guide it gets this length). */
  app.put('/api/channels/:ref/length', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const input = LengthInput.parse(req.body ?? {});
    const channel = await findChannel(c.db, ref);
    const updated = await c.db.channel.update({ where: { id: channel.id }, data: input, select: { slug: true, targetMinutesMin: true, targetMinutesMax: true } });
    req.log.info({ actor: actorOf(req), channel: updated.slug, ...input }, 'channel length set');
    return updated;
  });
}
