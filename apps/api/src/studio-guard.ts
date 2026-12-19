import { createHash } from 'node:crypto';
import type { GuardAction, GuardAlert, GuardView } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';
import { lockSafety, stopStudio } from './order-safety.ts';
import { predictedDelays, protectionWindow } from './order-schedule.ts';
import { commandBinding, studioCommand } from './studio-command.ts';
import { orders } from './studio-growth.ts';

const root = '/api/billing/command';
const day = 86_400_000;
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('review'), key: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ action: z.literal('schedule'), title: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}]+$/u),
    dueAt: z.iso.datetime(), minutes: z.int().min(1).max(180) }),
  z.strictObject({ action: z.enum(['remove', 'finish']), id: z.uuid() }),
  z.strictObject({ action: z.literal('outage'), provider: z.enum(['voice', 'storage', 'image', 'language', 'other']) }),
]);

function advisory(item: Omit<GuardAlert, 'key' | 'reviewed'>, evidence: unknown): GuardAlert {
  const key = createHash('sha256').update(JSON.stringify([item.reason, item.orderId, item.memberId, evidence])).digest('hex');
  return { ...item, key, reviewed: false };
}

/** Use the same queue simulation as order acceptance, even for work outside
 * the first 20 dashboard rows. No quoted deadline is changed or promised. */
async function deliveryAlerts(tx: Tx, env: Env, at: Date, paused: boolean) {
  const risk = await predictedDelays(tx, env, at);
  const open = await tx.$queryRaw<{
    id: string; version: number; due: Date; held: boolean;
  }[]>`
    SELECT o.id, o.revisions_used + 1 AS version, o.accepted_at + o.delivery_days * interval '24 hours' AS due,
      coalesce(p.state = 'HELD', o.fulfillment_mode IS NOT NULL) AS held
    FROM billing_orders o LEFT JOIN order_productions p ON p.order_id = o.id AND p.version = o.revisions_used + 1
    WHERE o.status IN ('RESERVED','IN_PROGRESS','REVISION_REQUESTED')
      AND o.accepted_at IS NOT NULL AND o.delivery_days IS NOT NULL
    ORDER BY due, o.id`;
  return open.flatMap(o => {
    const late = o.due <= at;
    if (!late && !risk.has(o.id) && !((paused || o.held) && +o.due <= +at + day)) return [];
    const when = o.due.toISOString();
    return [advisory({
      reason: 'DELIVERY', urgent: true, canReview: true, orderId: o.id,
      title: late ? 'Preview overdue' : 'Preview at risk',
      detail: `Order ${o.id.slice(0, 8)} · Version ${o.version} due ${when.slice(0, 16).replace('T', ' ')} UTC. Check progress before sharing this draft.`,
      draft: `Hi, I’m checking on the preview for order ${o.id.slice(0, 8)}. ${late
        ? 'We’ve missed the original preview window and I’m sorry for the delay.'
        : 'There’s a risk we may miss the original preview window.'} I’ll update you as soon as I can confirm the timing.`,
    }, [o.version, when, late, o.held, paused])];
  });
}

/** Human review only. Group actual revision events, never the words in a
 * customer's notes. Count each closed order once including all its revisions. */
async function accountAlerts(tx: Tx, env: Env, at: Date) {
  const since = new Date(+at - 30 * day);
  const changes = await tx.$queryRaw<{ memberId: string; count: number; latest: string }[]>`
    SELECT o.member_id AS "memberId", count(*)::int AS count,
      (array_agg(e.id ORDER BY e.created_at DESC, e.id DESC))[1] AS latest
    FROM billing_order_events e JOIN billing_orders o ON o.id = e.order_id
    WHERE e.action = 'REVISION_REQUESTED' AND e.created_at BETWEEN ${since} AND ${at}
    GROUP BY o.member_id HAVING count(*) >= 3`;
  const members = await tx.studioMember.findMany({
    where: { role: 'CLIENT', active: true }, select: { id: true, email: true,
      billingProfile: { select: { closedAt: true, closingAt: true, deletionRequestedAt: true } } },
  });
  const clients = new Map(members.filter(({ billingProfile: p }) =>
    !p?.closedAt && !p?.closingAt && !p?.deletionRequestedAt).map(m => [m.id, m.email]));
  const alerts: GuardAlert[] = [];
  for (const row of changes) {
    if (!clients.has(row.memberId)) continue;
    alerts.push(advisory({
      reason: 'REVISIONS', memberId: row.memberId, urgent: false, canReview: true,
      title: 'Check revision scope',
      detail: `${clients.get(row.memberId)} requested ${row.count} revisions in 30 days. Check the brief and included rounds before quoting again.`,
    }, [row.count, row.latest]));
  }
  const closed = new Map<string, { count: number; contribution: number }>();
  for (const sale of await orders(tx, since, env.STUDIO_OVERHEAD_CENTS)) {
    if (!clients.has(sale.memberId) || !['DELIVERED', 'CANCELLED'].includes(sale.status)) continue;
    const row = closed.get(sale.memberId) ?? { count: 0, contribution: 0 };
    row.count++;
    row.contribution += (sale.status === 'DELIVERED' ? sale.net : 0) - sale.cost;
    closed.set(sale.memberId, row);
  }
  for (const [memberId, row] of closed) {
    if (row.contribution >= 0) continue;
    alerts.push(advisory({
      reason: 'PRICING', memberId, urgent: false, canReview: true, title: 'Review pricing',
      detail: `${clients.get(memberId)} · Recorded costs exceed delivered revenue by US$${(-row.contribution / 100).toFixed(2)} across all closed orders. Check the costs before changing future quotes.`,
    }, row));
  }
  return alerts;
}

async function guardView(tx: Tx, env: Env): Promise<GuardView> {
  const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT current_timestamp AS at`;
  const binding = await commandBinding(tx, env);
  const entries = await tx.studioDeadline.findMany({
    where: { closedAt: null }, select: { id: true, dueAt: true, title: true, minutes: true },
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
  });
  const open = await tx.billingOrder.count({
    where: { acceptedAt: { not: null }, status: { notIn: ['CANCELLED', 'DELIVERED'] } },
  });
  const window = protectionWindow(at);
  const near = entries.filter(e => e.dueAt > window.gt && e.dueAt <= window.lte);
  const reserved = env.STUDIO_RESERVED_SLOTS;
  const protectedSlots = Math.min(env.STUDIO_ORDER_LIMIT, Math.max(reserved, near.length));
  const full = open + protectedSlots >= env.STUDIO_ORDER_LIMIT;
  const alerts: GuardAlert[] = [];
  const stopId = binding.safetyStopId;
  if (stopId) {
    const stop = await tx.studioSafetyEvent.findUnique({ where: { id: stopId } });
    const provider = stop?.provider;
    const cost = stop && stop.reason !== 'EMERGENCY';
    alerts.push(advisory({
      reason: provider ? 'PROVIDER' : cost ? 'COST' : 'STOP', urgent: true, canReview: false,
      title: provider ? 'Provider safety stop' : cost ? 'Spending stopped' : 'Emergency stop',
      detail: (provider ? (provider === 'readiness' ? 'Storage or voice failed a repeat check.' : `Reported outage (${provider}).`)
        : cost ? `Spending limit triggered (${stop.reason.toLowerCase()}).` : 'An owner stopped production.') +
        ' Intake and new production are paused. Review the incident in Orders before resuming.',
    }, stopId));
  }
  if (full) alerts.push(advisory({
    reason: 'CAPACITY', canReview: false, urgent: false, title: 'No open production slots',
    detail: `${open} committed and ${protectedSlots} protected out of ${env.STUDIO_ORDER_LIMIT}. New orders cannot reserve funds. ` +
      (env.STUDIO_STOREFRONT === 'closed' ? 'Public registration is closed.' : 'New storefront applications go to the waitlist.'),
  }, [open, protectedSlots]));
  if (near.length) {
    const conflict = open + near.length > env.STUDIO_ORDER_LIMIT;
    alerts.push(advisory({
      reason: 'PERSONAL', urgent: conflict || near[0]!.dueAt <= at, canReview: false,
      title: conflict ? 'Personal schedule conflict' : 'Personal capacity protected',
      detail: `${near.length} personal ${near.length === 1 ? 'deadline' : 'deadlines'} in the protected window. ` +
        (conflict ? 'Existing commitments take priority. Review the calendar.' : `${protectedSlots} of ${env.STUDIO_ORDER_LIMIT} slots set aside.`),
    }, near.map(e => e.id)));
  }
  alerts.push(...await deliveryAlerts(tx, env, at, binding.productionPaused), ...await accountAlerts(tx, env, at));
  const reviews = await tx.studioAdvisoryReview.findMany({
    where: { key: { in: alerts.filter(a => a.canReview).map(a => a.key) } }, select: { key: true },
  });
  const seen = new Set(reviews.map(r => r.key));
  for (const item of alerts) item.reviewed = seen.has(item.key);
  alerts.sort((a, b) => Number(a.reviewed) - Number(b.reviewed) || Number(b.urgent) - Number(a.urgent));
  return {
    asOf: at.toISOString(), alerts: alerts.slice(0, 50), total: alerts.length, reserved, protectedSlots,
    paused: binding.productionPaused, stopId, full, automation: env.STUDIO_FULFILLMENT !== 'off',
    episodes: entries.map(item => ({ ...item, dueAt: item.dueAt.toISOString() })),
  };
}

async function change(tx: Tx, env: Env, actorId: string, input: GuardAction) {
  if (input.action === 'outage') {
    if (env.STUDIO_FULFILLMENT === 'off') throw new ConflictError('Automatic production is disabled.');
    const active = await lockSafety(tx);
    await commandBinding(tx, env);
    if (!active) await stopStudio(tx, { actorId, provider: input.provider, reason: 'EMERGENCY' });
    return;
  }
  if (input.action === 'review') {
    const active = (await guardView(tx, env)).alerts.some(a => a.canReview && a.key === input.key);
    if (!active) throw new ConflictError('This advisory changed. Refresh before reviewing it.');
    await tx.studioAdvisoryReview.upsert({ where: { key: input.key }, create: { key: input.key, reviewedBy: actorId }, update: {} });
    return;
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-capacity', 0))`;
  await commandBinding(tx, env);
  const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
  if (input.action === 'schedule') {
    const dueAt = new Date(input.dueAt);
    if (!(dueAt > at && +dueAt <= +at + 365 * day)) throw new ConflictError('Choose a future deadline within 365 days.');
    if (await tx.studioDeadline.count({ where: { closedAt: null } }) >= 52) throw new ConflictError('Close a deadline before adding another.');
    if (await tx.studioDeadline.findFirst({ where: { closedAt: null, dueAt } })) throw new ConflictError('This deadline already exists.');
    await tx.studioDeadline.create({ data: {
      title: input.title, dueAt, minutes: input.minutes, createdAt: at, createdBy: actorId,
    } });
  } else {
    const result = await tx.studioDeadline.updateMany({
      where: { id: input.id, closedAt: null },
      data: { closedAt: at, closedBy: actorId, outcome: input.action, ...(input.action === 'remove' && { title: 'Removed' }) },
    });
    if (!result.count) throw new ConflictError('This deadline is no longer active.');
  }
}

export function registerCommand(app: FastifyInstance, c: AppContainer, actor: (req: FastifyRequest, role: 'OWNER') => { id: string }) {
  app.get(root, async req => {
    actor(req, 'OWNER');
    return studioCommand(c);
  });
  app.get(root + '/guard', async req => {
    actor(req, 'OWNER');
    return c.db.$transaction(tx => guardView(tx, c.env), { isolationLevel: 'RepeatableRead', timeout: 15_000 });
  });
  app.post(root + '/guard', { bodyLimit: 2048 }, async req => {
    const { id } = actor(req, 'OWNER');
    if (req.headers['x-studio-member'] !== id) throw new DomainError('Confirm the active owner account.', 403, 'FORBIDDEN');
    const input = action.parse(req.body);
    await c.db.$transaction(tx => change(tx, c.env, id, input), { timeout: 15_000 });
    return { saved: true };
  });
}
