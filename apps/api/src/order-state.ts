import type { OrderProductionView } from '@docengine/core';
import type { BillingOrder, OrderProduction, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { Env } from './env.ts';
import { cents, monthSpend, productionCap, spending } from './order-budget.ts';

const stage: Record<OrderProductionView['state'], string> = {
  QUEUED: 'Waiting for a production worker.',
  RUNNING: 'Producing the video for this brief.',
  QA: 'Checking the master, runtime, picture and sound.',
  REVIEW: 'Ready for your review.',
  HELD: 'Production is on hold for studio review.',
  DELIVERED: 'Approved and available to download.',
  CANCELLED: 'Production has stopped.',
};

export function autoMode(env: Env, kind: string) {
  return env.STUDIO_FULFILLMENT === 'rehearsal' || (env.STUDIO_FULFILLMENT === 'native' && kind === 'EPISODE')
    ? env.STUDIO_FULFILLMENT : null;
}

export async function queueProduction(tx: Tx, env: Env, order: BillingOrder) {
  if (!order.fulfillmentMode) return;
  if (autoMode(env, order.kind) !== order.fulfillmentMode) throw new ConflictError('Production settings changed. Ask for an updated quote.');
  const first = order.revisionsUsed ? await tx.orderProduction.findUniqueOrThrow({ where: { orderId_version: { orderId: order.id, version: 1 } } }) : null;
  const capCents = Math.min(first?.capCents ?? Infinity, productionCap(env, order));
  if (!first && order.fulfillmentMode === 'native' && !capCents) {
    throw new ConflictError('This quote does not cover production. Ask the studio to review it.');
  }
  await tx.orderProduction.create({ data: {
    orderId: order.id, version: order.revisionsUsed + 1, mode: order.fulfillmentMode,
    channelSlug: first?.channelSlug ?? env.STUDIO_ORDER_CHANNEL ?? null, capCents,
  } });
}

export async function showProduction(db: Tx, env: Env, order: BillingOrder, staff: boolean, monthly?: bigint): Promise<OrderProductionView | undefined> {
  if (!order.fulfillmentMode || !order.acceptedAt) return undefined;
  const run = await db.orderProduction.findUnique({ where: { orderId_version: { orderId: order.id, version: order.revisionsUsed + 1 } } });
  if (!run) return undefined;
  const totals = staff ? await spending(db, order.id) : null;
  const state = run.state as OrderProductionView['state'];
  const review = !!totals?.pending && (state === 'HELD' || state === 'CANCELLED') && run.mode === 'native';
  const pendingRequests = review ? (await db.orderSpend.findMany({
    where: { productionId: run.id, spentMicros: null }, orderBy: { createdAt: 'asc' }, take: 20,
    select: { id: true, service: true, operation: true, maximumMicros: true, createdAt: true },
  })).map(r => ({ ...r, maximumMicros: String(r.maximumMicros), createdAt: r.createdAt.toISOString() })) : undefined;
  return {
    state, version: run.version, mode: run.mode as OrderProductionView['mode'], stage: stage[state], pendingRequests,
    capCents: staff ? Math.min(run.capCents, productionCap(env, order)) : null,
    reason: staff ? run.reason : null, projectId: staff ? run.projectId : null,
    spentCents: totals ? cents(totals.spent) : null, pendingCents: totals ? cents(totals.pending) : null,
    monthlyCents: staff ? cents(monthly ?? await monthSpend(db)) : null,
    monthlyCapCents: staff ? env.STUDIO_MONTHLY_CAP_CENTS : null,
    canRetry: staff && state === 'HELD' && totals?.pending === 0n,
  };
}

export async function transition(tx: Tx, order: BillingOrder, state: 'DELIVERED' | 'CANCELLED') {
  if (!order.fulfillmentMode || !order.acceptedAt) return;
  const result = await tx.orderProduction.updateMany({
    where: { orderId: order.id, version: order.revisionsUsed + 1, ...(state === 'DELIVERED' ? { state: 'REVIEW' } : {}) },
    data: { state, lease: null, leaseUntil: null, reason: null },
  });
  if (result.count !== 1) throw new ConflictError('Production changed. Refresh to continue.');
}

export async function retryProduction(tx: Tx, env: Env, order: BillingOrder): Promise<OrderProduction> {
  if ((await tx.studioBinding.findUniqueOrThrow({ where: { slot: 1 } })).productionPaused) throw new ConflictError('Resume automation before retrying.');
  const current = await tx.orderProduction.findFirst({ where: { orderId: order.id, version: order.revisionsUsed + 1, state: 'HELD' } });
  if (!current || current.mode !== env.STUDIO_FULFILLMENT || (await spending(tx, order.id)).pending > 0n) {
    throw new ConflictError('Review the production state and any pending charges before retrying.');
  }
  return tx.orderProduction.update({ where: { id: current.id }, data: {
    state: current.assetId ? 'QA' : current.projectId ? 'RUNNING' : 'QUEUED',
    nextRunAt: new Date(), reason: null, lease: null, leaseUntil: null,
  } });
}
