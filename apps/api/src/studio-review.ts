import type { StudioReviewAssignment, StudioReviewOptions, StudioReviewPage, StudioTimedNote } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import { sendStored } from './media.ts';
import { studioUser } from './studio-auth.ts';
import { studioDeliveryRoutes } from './studio-review-delivery.ts';
import { filmLabel, filmSelect, finished, finishedFilm, label, labelSelect } from './studio-review-versions.ts';

const Id = z.object({ id: z.uuid() });
const Assign = z.union([
  z.strictObject({ cutId: z.uuid(), reviewerId: z.uuid() }),
  z.strictObject({ renderId: z.uuid(), reviewerId: z.uuid() }),
]);
const Note = z.strictObject({ atMs: z.number().int().nonnegative(), text: z.string().trim().min(1).max(2000) });
const Page = z.object({ before: z.uuid().optional() });
const PAGE_SIZE = 50;
const BASE = '/api/studio/reviews';

function actor(req: FastifyRequest, mode: 'read' | 'manage' | 'note' = 'read') {
  const member = studioUser(req);
  const manager = member?.role === 'OWNER' || member?.role === 'PRODUCER';
  if (!member || (!manager && member.role !== 'REVIEWER') || (mode === 'manage' && !manager) || (mode === 'note' && manager)) {
    throw new DomainError('This account cannot perform that review action.', 403, 'FORBIDDEN');
  }
  return { id: member.id, manager };
}

const available: Prisma.StudioReviewWhereInput = { OR: [{ cut: finished }, { render: finishedFilm }] };

function visible(user: ReturnType<typeof actor>): Prisma.StudioReviewWhereInput {
  // Managers retain the feedback history, even after a cut is withdrawn.
  return user.manager ? {} : {
    reviewerId: user.id, revokedAt: null, reviewer: { active: true, role: 'REVIEWER' }, ...available,
  };
}

function page<T extends { id: string }>(rows: T[]): StudioReviewPage<T> {
  return { items: rows.slice(0, PAGE_SIZE), before: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1]!.id : null };
}

/** Private version-specific feedback and delivery. No job, budget or publication state changes. */
export async function studioReviewRoutes(app: FastifyInstance, c: Pick<AppContainer, 'db' | 'env' | 'providers'>): Promise<void> {
  const { db } = c;
  studioDeliveryRoutes(app, c);

  app.get(BASE, async (req): Promise<StudioReviewPage<StudioReviewAssignment>> => {
    const user = actor(req);
    const { before } = Page.parse(req.query);
    const rows = await db.studioReview.findMany({
      where: { ...visible(user), ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: 'desc' }, take: PAGE_SIZE + 1,
      select: { id: true, revokedAt: true, cut: { select: labelSelect }, render: { select: filmSelect }, reviewer: { select: { name: true } }, _count: { select: { notes: true } } },
    });
    return page(rows.map((r) => ({ id: r.id, ...(r.cut ? label(r.cut) : filmLabel(r.render!)), reviewer: r.reviewer.name, revokedAt: r.revokedAt?.toISOString() ?? null, noteCount: r._count.notes })));
  });

  app.get(BASE + '/options', async (req): Promise<StudioReviewOptions> => {
    actor(req, 'manage');
    const [films, cuts, reviewers] = await Promise.all([
      db.animationRender.findMany({ where: finishedFilm, orderBy: { finishedAt: 'desc' }, take: 100, select: { id: true, ...filmSelect } }),
      db.episodeCut.findMany({ where: finished, orderBy: { finishedAt: 'desc' }, take: 100, select: { id: true, ...labelSelect } }),
      db.studioMember.findMany({ where: { role: 'REVIEWER', active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, email: true } }),
    ]);
    const options = [...cuts.map((cut) => ({ id: cut.id, ...label(cut) })), ...films.map((film) => ({ id: film.id, ...filmLabel(film) }))];
    return { cuts: options.sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? '')).slice(0, 100), reviewers };
  });

  app.post(BASE, async (req) => {
    actor(req, 'manage');
    const input = Assign.parse(req.body);
    const { reviewerId } = input;
    return db.$transaction(async (tx) => {
      // Serialize with role changes and removals. An explicit reassignment restores the existing thread.
      await tx.$queryRaw`SELECT id FROM studio_members WHERE id = ${reviewerId}::uuid FOR UPDATE`;
      const reviewer = await tx.studioMember.findFirst({ where: { id: reviewerId, active: true, role: 'REVIEWER' }, select: { id: true } });
      if (!reviewer) throw new NotFoundError('Reviewer', reviewerId);
      if ('renderId' in input) {
        const render = await tx.animationRender.findFirst({ where: { id: input.renderId, ...finishedFilm }, select: { id: true } });
        if (!render) throw new NotFoundError('Finished film', input.renderId);
        return tx.studioReview.upsert({
          where: { renderId_reviewerId: input }, create: input, update: { revokedAt: null }, select: { id: true },
        });
      }
      const cut = await tx.episodeCut.findFirst({ where: { id: input.cutId, ...finished }, select: { id: true } });
      if (!cut) throw new NotFoundError('Finished cut', input.cutId);
      return tx.studioReview.upsert({
        where: { cutId_reviewerId: input }, create: input, update: { revokedAt: null }, select: { id: true },
      });
    });
  });

  app.delete(BASE + '/:id', async (req, reply) => {
    actor(req, 'manage');
    const { id } = Id.parse(req.params);
    await db.studioReview.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
    return reply.code(204).send();
  });

  app.route({
    method: ['GET', 'HEAD'],
    url: BASE + '/:id/master',
    // sendStored normally caches media for an hour. Authorise every new Range request instead.
    onSend: async (_req, reply, body) => {
      reply.header('cache-control', 'private, no-store');
      return body;
    },
    handler: async (req, reply) => {
      const user = actor(req);
      const { id } = Id.parse(req.params);
      const source = { select: { asset: { select: { storageKey: true, isMock: true } } } };
      const row = await db.studioReview.findFirst({
        where: { id, ...visible(user), revokedAt: null, ...available },
        select: { cut: source, render: source },
      });
      const master = row?.cut?.asset ?? row?.render?.asset;
      if (!master) throw new NotFoundError('Review', id);
      return sendStored(req, reply, c.providers.storage, master.storageKey, 'video/mp4', {
        mock: master.isMock, missing: () => new ConflictError('The master is temporarily unavailable.'),
      });
    },
  });

  app.get(BASE + '/:id/notes', async (req): Promise<StudioReviewPage<StudioTimedNote>> => {
    const user = actor(req);
    const { id } = Id.parse(req.params);
    const { before } = Page.parse(req.query);
    const row = await db.studioReview.findFirst({
      where: { id, ...visible(user) },
      select: { notes: {
        where: before ? { id: { lt: before } } : {}, orderBy: { id: 'desc' }, take: PAGE_SIZE + 1,
        select: { id: true, text: true, atMs: true, createdAt: true },
      } },
    });
    if (!row) throw new NotFoundError('Review', id);
    return page(row.notes.map((note) => ({ ...note, createdAt: note.createdAt.toISOString() })));
  });

  app.post(BASE + '/:id/notes', async (req, reply) => {
    const user = actor(req, 'note');
    const { id } = Id.parse(req.params);
    const input = Note.parse(req.body);
    await db.$transaction(async (tx) => {
      // Lock only the caller's assignment. If removal wins the race, no feedback can follow it.
      await tx.$queryRaw`SELECT id FROM studio_reviews WHERE id = ${id}::uuid AND reviewer_id = ${user.id}::uuid FOR UPDATE`;
      const row = await tx.studioReview.findFirst({
        where: { id, ...visible(user) },
        select: { cut: { select: { durationMs: true } }, render: { select: { asset: { select: { durationMs: true } } } } },
      });
      const duration = row?.cut?.durationMs ?? row?.render?.asset?.durationMs;
      if (!duration) throw new NotFoundError('Review', id);
      if (input.atMs > duration) throw new DomainError('Choose a time within this cut.', 400, 'INVALID_TIMECODE');
      await tx.studioReviewNote.create({ data: { reviewId: id, ...input } });
    });
    return reply.code(201).send({ saved: true });
  });
}
