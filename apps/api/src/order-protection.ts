import type { AccountJournal, SupportHistory } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lockMember } from './billing-ledger.ts';
import type { AppContainer } from './container.ts';
import { protectionSummary } from './order-protection-report.ts';

type Actor = (req: FastifyRequest, role: 'OWNER' | 'CLIENT') => { id: string };
const root = '/api/billing/orders';
const queue = root + '/protection';
const id = z.uuid().toLowerCase();
const params = z.object({ id });
const text = z.string().trim().min(1).max(1000).refine(value => !value.includes('\0'));
const kind = z.enum(['REFUND', 'DISPUTE', 'RIGHTS']);
const action = z.enum(['NOTE', 'BLOCK', 'UNBLOCK']);
const report = z.strictObject({ category: kind, message: text, previousId: id.nullable() });
const decision = z.strictObject({ action, message: text, version: z.int().nonnegative() });
const response = z.strictObject({ caseId: id, resolution: text });
const pagination = z.strictObject({ page: z.coerce.number().int().min(0).max(1_000_000).default(0) });
const pageSize = 20;
const bump = { protectionVersion: { increment: 1 } };

/** Call inside the same member lock as a new brief or acceptance. This does not
 * cancel, debit or block a buyer from reviewing already committed work. */
export async function requireUnblocked(tx: Tx, memberId: string) {
  const client = await tx.studioMember.findFirst({
    where: { id: memberId, role: 'CLIENT', active: true }, select: { ordersBlocked: true },
  });
  if (!client || client.ordersBlocked) throw new ConflictError('The studio paused new orders for this account. Existing projects and support remain available.');
}

async function account(tx: Tx, memberId: string) {
  const row = await tx.studioMember.findFirst({
    where: { id: memberId, role: 'CLIENT' },
    select: { ordersBlocked: true, protectionVersion: true,
      billingProfile: { select: { closingAt: true, closedAt: true, deletionRequestedAt: true } } },
  });
  if (!row || row.billingProfile?.closedAt) throw new NotFoundError('Client', memberId);
  return row;
}

async function journal(tx: Tx, memberId: string, page: number, env: AppContainer['env']): Promise<AccountJournal> {
  const row = await account(tx, memberId);
  const profiles = await tx.$queryRaw<Omit<AccountJournal['channels'][number], 'destination'>[]>`
    SELECT c.id, c.profile->>'name' AS name, c.paused,
      count(*) FILTER (WHERE s.state = 'PLANNED')::int AS scheduled,
      count(*) FILTER (WHERE s.state = 'HELD')::int AS held
    FROM studio_series c LEFT JOIN studio_series_slots s ON s.series_id = c.id
    WHERE c.member_id = ${memberId}::uuid GROUP BY c.id ORDER BY c.created_at, c.id`;
  const cases = await tx.studioCase.findMany({
    where: { memberId }, skip: page * pageSize, take: pageSize + 1,
    orderBy: [{ resolvedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }, { id: 'desc' }],
  });
  return {
    memberId, version: row.protectionVersion, blocked: row.ordersBlocked, closing: !!row.billingProfile?.deletionRequestedAt,
    channels: profiles.map(p => ({
      ...p, destination: (env.STUDIO_SERIES_CHANNELS ? env.STUDIO_SERIES_CHANNELS[p.id] : env.STUDIO_ORDER_CHANNEL) ?? null,
    })),
    hasMore: cases.length > pageSize,
    entries: cases.slice(0, pageSize).map(c => ({
      id: c.id, orderId: c.orderId, category: kind.or(action).parse(c.category), actorId: c.actorId,
      message: c.message, createdAt: c.createdAt.toISOString(), resolvedAt: c.resolvedAt?.toISOString() ?? null,
      resolvedBy: c.resolvedBy, resolution: c.resolution,
    })),
  };
}

async function history(tx: Tx, memberId: string, orderId: string): Promise<SupportHistory> {
  const order = await tx.billingOrder.findFirst({ where: { id: orderId, memberId }, select: { id: true } });
  if (!order) throw new NotFoundError('Order', orderId);
  // Owner actions and private notes are intentionally excluded even if a
  // future operator action stores an order identifier.
  const cases = await tx.studioCase.findMany({
    where: { orderId, memberId, category: { in: kind.options } },
    select: { id: true, category: true, message: true, resolution: true, resolvedAt: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
  });
  return {
    orderId, cases: cases.map(c => ({
      ...c, category: kind.parse(c.category), createdAt: c.createdAt.toISOString(), resolvedAt: c.resolvedAt?.toISOString() ?? null,
    })),
  };
}

async function lockOrder(tx: Tx, memberId: string, orderId: string) {
  // Match the order-then-member sequence in acceptance and account closure.
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM billing_orders WHERE id = ${orderId}::uuid AND member_id = ${memberId}::uuid FOR UPDATE`;
  if (!row) throw new NotFoundError('Order', orderId);
  await lockMember(tx, memberId);
  const { billingProfile } = await account(tx, memberId);
  if (billingProfile?.closingAt) throw new ConflictError('This account is being closed.');
}

export function registerProtection(app: FastifyInstance, c: AppContainer, actor: Actor) {
  const { db } = c;
  app.get(queue, async req => {
    actor(req, 'OWNER');
    return protectionSummary(db);
  });
  app.get(queue + '/:id', async req => {
    actor(req, 'OWNER');
    const { id: memberId } = params.parse(req.params);
    const { page } = pagination.parse(req.query);
    return db.$transaction(tx => journal(tx, memberId, page, c.env), { isolationLevel: 'RepeatableRead' });
  });
  app.post(queue + '/:id/decision', async req => {
    const { id: actorId } = actor(req, 'OWNER');
    const { id: memberId } = params.parse(req.params);
    const { action, version, message } = decision.parse(req.body);
    return db.$transaction(async tx => {
      await lockMember(tx, memberId);
      const row = await account(tx, memberId);
      if (row.billingProfile?.deletionRequestedAt || row.billingProfile?.closingAt) throw new ConflictError('This client requested account closure.');
      if (row.protectionVersion !== version || (action !== 'NOTE' && row.ordersBlocked === (action === 'BLOCK'))) {
        throw new ConflictError('Client activity changed. Review the latest journal before continuing.');
      }
      const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
      await tx.studioMember.update({ where: { id: memberId }, data: {
        ...bump, ...(action !== 'NOTE' && { ordersBlocked: action === 'BLOCK' }),
      } });
      await tx.studioCase.create({ data: {
        memberId, actorId, category: action, message, createdAt: at, resolvedAt: at, resolvedBy: actorId,
      } });
      return { saved: true };
    });
  });

  app.get(root + '/:id/cases', async req => {
    const { id: memberId } = actor(req, 'CLIENT');
    const { id: orderId } = params.parse(req.params);
    return db.$transaction(tx => history(tx, memberId, orderId), { isolationLevel: 'RepeatableRead' });
  });
  app.post(root + '/:id/cases', async req => {
    const { id: memberId } = actor(req, 'CLIENT');
    const { id: orderId } = params.parse(req.params);
    const { category, message, previousId } = report.parse(req.body);
    return db.$transaction(async tx => {
      await lockOrder(tx, memberId, orderId);
      const latest = (await history(tx, memberId, orderId)).cases[0];
      if (latest && !latest.resolvedAt && latest.category === category && latest.message === message) return { saved: true };
      if ((latest?.id ?? null) !== previousId || (latest && !latest.resolvedAt)) {
        throw new ConflictError('Read the latest response before opening another request on this project.');
      }
      const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
      const recent = await tx.studioCase.count({ where: {
        memberId, category: { in: kind.options }, createdAt: { gte: new Date(+at - 86_400_000) },
      } });
      if (recent >= 5) throw new DomainError('You can open five support requests in 24 hours.', 429, 'RATE_LIMITED');
      await tx.studioCase.create({ data: { memberId, orderId, actorId: memberId, category, message, createdAt: at } });
      await tx.studioMember.update({ where: { id: memberId }, data: bump });
      return { saved: true };
    });
  });

  app.post(queue + '/:id/resolve', async req => {
    const { id: owner } = actor(req, 'OWNER');
    const { id: memberId } = params.parse(req.params);
    const { caseId, resolution } = response.parse(req.body);
    return db.$transaction(async tx => {
      const item = await tx.studioCase.findFirst({
        where: { id: caseId, memberId, category: { in: kind.options } }, select: { orderId: true },
      });
      if (!item?.orderId) throw new NotFoundError('Support request', caseId);
      await lockOrder(tx, memberId, item.orderId);
      const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
      const done = await tx.studioCase.updateMany({
        where: { id: caseId, memberId, resolvedAt: null },
        data: { resolvedAt: at, resolvedBy: owner, resolution },
      });
      if (done.count !== 1) throw new ConflictError('This support request has already been resolved.');
      // Hand off financial action to Billing. A response never credits or debits a wallet.
      await tx.billingOrderEvent.create({ data: { orderId: item.orderId, actorId: owner, action: 'SUPPORT_RESOLVED', createdAt: at } });
      await tx.studioMember.update({ where: { id: memberId }, data: bump });
      return { saved: true };
    });
  });
}
