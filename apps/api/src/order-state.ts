import type { OrderProductionView } from '@docengine/core';
import type { BillingOrder, OrderProduction, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { Env } from './env.ts';
import { cents, monthSpend, productionCap, spending } from './order-budget.ts';
import { assertOrderCapacity } from './order-capacity.ts';
import { orderChannel } from './order-channel.ts';
import { scheduledReason, unresolvedSpend } from './order-recovery.ts';

const stage: Record<OrderProductionView['state'], string> = {
  QUEUED: 'Waiting for a production worker.',
  RUNNING: 'Producing the video for this brief.',
  QA: 'Checking the master, runtime, picture and sound.',
  REVIEW: 'Ready for your review.',
  HELD: 'Production is on hold for studio review.',
  DELIVERED: 'Approved and available to download.',
  CANCELLED: 'Production has stopped.',
};

export function autoMode(env: Env, kind: string, creative = false) {
  const native = kind === 'EPISODE' || (kind === 'SAMPLE' && creative && env.STUDIO_NATIVE_SAMPLES);
  return env.STUDIO_FULFILLMENT === 'rehearsal' || (env.STUDIO_FULFILLMENT === 'native' && native)
    ? env.STUDIO_FULFILLMENT : null;
}

export async function queueProduction(tx: Tx, env: Env, order: BillingOrder) {
  if (!order.fulfillmentMode) return;
  if (autoMode(env, order.kind, !!order.creative) !== order.fulfillmentMode) throw new ConflictError('Production settings changed. Ask for an updated quote.');
  const first = order.revisionsUsed ? await tx.orderProduction.findUniqueOrThrow({ where: { orderId_version: { orderId: order.id, version: 1 } } }) : null;
  const capCents = Math.min(first?.capCents ?? Infinity, productionCap(env, order));
  if (!first && order.fulfillmentMode === 'native' && !capCents) {
    throw new ConflictError('This quote does not cover production. Ask the studio to review it.');
  }
  await tx.orderProduction.create({ data: {
    orderId: order.id, version: order.revisionsUsed + 1, mode: order.fulfillmentMode,
    channelSlug: first?.channelSlug ?? (order.fulfillmentMode === 'native'
      ? await orderChannel(tx, env, order) : env.STUDIO_ORDER_CHANNEL) ?? null, capCents,
  } });
  // Revisions keep the original commitment. A new order must fit before its hold can commit.
  if (!first) await assertOrderCapacity(tx, env.STUDIO_MONTHLY_CAP_CENTS);
}

const publicStage: Record<string, string> = {
  research: 'Checking sources and planning the story.', writing: 'Writing and timing the narration.',
  voice: 'Recording the soundtrack.', artwork: 'Illustrating and assembling scenes.', review: 'Reviewing the latest cut.',
};

// Estimate time to the private preview, excluding the time a buyer spends deciding.
// Use matching mode, format and runtime, and never turn an overdue prediction into a rolling promise.
async function progress(db: Tx, run: OrderProduction, order: BillingOrder) {
  const latest = await db.orderSpend.findFirst({ where: { productionId: run.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { stage: true } });
  const label = latest && publicStage[latest.stage];
  const rows = await db.$queryRaw<{ elapsed: number }[]>`
    SELECT extract(epoch FROM (e.created_at - p.created_at))::float8 AS elapsed
    FROM billing_order_events e JOIN billing_orders o ON o.id = e.order_id
    JOIN order_productions p ON p.order_id = e.order_id AND p.version::text = e.details->>'version'
    WHERE e.action = 'QA_PASSED' AND o.kind = ${order.kind} AND o.target_seconds = ${order.targetSeconds}
      AND p.mode = ${run.mode} AND e.created_at > p.created_at AND o.id <> ${order.id}::uuid
    ORDER BY e.created_at DESC LIMIT 20`;
  const sorted = rows.map(row => row.elapsed).sort((a, b) => a - b);
  const eta = sorted.length >= 3 ? +run.createdAt + 1000 * sorted[Math.ceil(sorted.length * 0.75) - 1]! : 0;
  return { label, etaAt: eta > Date.now() ? new Date(eta).toISOString() : undefined };
}

export async function showProduction(db: Tx, env: Env, order: BillingOrder, staff: boolean, monthly?: bigint, partSeconds?: number): Promise<OrderProductionView | undefined> {
  if (!order.fulfillmentMode || !order.acceptedAt) return undefined;
  const run = await db.orderProduction.findUnique({ where: { orderId_version: { orderId: order.id, version: order.revisionsUsed + 1 } } });
  if (!run) return undefined;
  const totals = staff ? await spending(db, order.id) : null;
  const state = run.state as OrderProductionView['state'];
  const scheduled = !run.lease && run.reason === scheduledReason && ['QUEUED', 'RUNNING', 'QA'].includes(state);
  const status = !scheduled && state === 'RUNNING' ? await progress(db, run, order) : undefined;
  const review = staff && (state === 'HELD' || state === 'CANCELLED') && run.mode === 'native';
  const pendingRequests = review ? (await db.orderSpend.findMany({
    where: { productionId: run.id, spentMicros: null }, orderBy: { createdAt: 'asc' }, take: 20,
    select: { id: true, service: true, operation: true, maximumMicros: true, createdAt: true },
  })).map(r => ({ ...r, maximumMicros: String(r.maximumMicros), createdAt: r.createdAt.toISOString() })) : undefined;
  const cost = staff && partSeconds && run.mode === 'rehearsal' ? await db.orderSpend.findUnique({
    where: { productionId_operationKey: { productionId: run.id, operationKey: 'rehearsal' } },
    select: { model: true, maximumMicros: true, spentMicros: true },
  }) : null;
  return {
    ...(cost && partSeconds && { partExpense: {
      ...(cost.model?.startsWith('test-narration-') && { kind: 'narration' as const }),
      ...(cost.model?.startsWith('test-artwork-') && { kind: 'artwork' as const }),
      seconds: partSeconds, pendingCents: cost.spentMicros === null ? cents(cost.maximumMicros) : 0,
      spentCents: cents(cost.spentMicros ?? 0n),
    } }),
    state, version: run.version, mode: run.mode as OrderProductionView['mode'], pendingRequests,
    stage: scheduled ? scheduledReason : status?.label || stage[state],
    recoveryCount: run.recoveryCount || undefined, retryAt: scheduled ? run.nextRunAt.toISOString() : undefined,
    etaAt: status?.etaAt,
    capCents: staff ? Math.min(run.capCents, productionCap(env, order)) : null,
    reason: staff && !scheduled ? run.reason : null, projectId: staff ? run.projectId : null,
    spentCents: totals ? cents(totals.spent) : null, pendingCents: totals ? cents(totals.pending) : null,
    monthlyCents: staff ? cents(monthly ?? await monthSpend(db)) : null,
    monthlyCapCents: staff ? env.STUDIO_MONTHLY_CAP_CENTS : null,
    canRetry: staff && state === 'HELD' && !await unresolvedSpend(db, run),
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
  if (!current || current.mode !== env.STUDIO_FULFILLMENT || await unresolvedSpend(tx, current)) {
    throw new ConflictError('Review the production state and any pending charges before retrying.');
  }
  return tx.orderProduction.update({ where: { id: current.id }, data: {
    state: current.assetId ? 'QA' : current.projectId ? 'RUNNING' : 'QUEUED',
    nextRunAt: new Date(), reason: null, lease: null, leaseUntil: null,
  } });
}
