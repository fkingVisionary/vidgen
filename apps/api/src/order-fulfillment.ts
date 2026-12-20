import { randomUUID } from 'node:crypto';
import type { Database, OrderProduction, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { OrderSpendError } from '@docengine/providers';
import { attachDelivery, prepareDelivery } from './billing-delivery.ts';
import type { AppContainer } from './container.ts';
import { funded, managed, monthSpend, postSpend, productionCap, productionEnabled, reserveSpend, spending } from './order-budget.ts';
import { inspectOrderMediaReport } from './order-media-qa.ts';
import { launchNativeOrder, pollNativeOrder } from './order-native.ts';
import { checkReadiness, ProductionInterrupted, recordFailure, unresolvedSpend } from './order-recovery.ts';
import { isBoardSandbox } from './order-create.ts';
import { planRehearsal, renderRehearsal } from './order-rehearsal.ts';
import { renderOrderSample } from './order-sample.ts';
import { nextProduction } from './order-schedule.ts';

// Service identity, never impersonate the client or the operator in the order history.
const actorId = '00000000-0000-4000-8000-000000000001';
const working = ['QUEUED', 'RUNNING', 'QA'];
const leaseMs = 120_000;
type Claim = OrderProduction & { lease: string; interrupted?: boolean };
const fence = (run: Claim) => ({ id: run.id, lease: run.lease, state: { in: working } });
const release = { lease: null, leaseUntil: null };

async function claim(c: AppContainer): Promise<Claim | null> {
  return c.db.$transaction(async tx => {
    const candidate = await nextProduction(tx, c.env);
    if (!candidate) return null;
    const prior = await tx.orderProduction.findUniqueOrThrow({ where: candidate, select: { lease: true } });
    const lease = randomUUID();
    const run = await tx.orderProduction.update({ where: candidate, data: {
      lease, leaseUntil: new Date(Date.now() + leaseMs), attempts: { increment: 1 },
    } });
    return { ...run, lease, interrupted: prior.lease !== null };
  });
}

async function authority(tx: Tx, c: AppContainer, run: Claim) {
  const order = await funded(tx, run.orderId);
  await productionEnabled(tx, c.env);
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM order_productions WHERE id = ${run.id}::uuid AND lease = ${run.lease}::uuid
      AND lease_until > clock_timestamp() AND state IN ('QUEUED','RUNNING','QA') FOR UPDATE`;
  if (!locked || order.revisionsUsed + 1 !== run.version || order.fulfillmentMode !== run.mode) {
    throw new OrderSpendError('Production ownership changed.');
  }
  return order;
}

async function start(c: AppContainer, run: Claim) {
  const saved = await c.db.$transaction(async tx => {
    const order = await authority(tx, c, run);
    if (run.mode === 'native' && order.kind === 'SAMPLE' && (!c.env.STUDIO_NATIVE_SAMPLES || !order.creative ||
        run.channelSlug !== c.env.STUDIO_ORDER_CHANNEL || c.env.STUDIO_STANDARD_OFFER?.style !== order.style || order.targetSeconds !== 30)) {
      throw new OrderSpendError('The sample settings changed. Check the studio format before resuming.');
    }
    const link = run.mode === 'native' && order.kind === 'EPISODE' && !run.projectId
      ? await launchNativeOrder(c, tx, order, { channelSlug: run.channelSlug!, revision: run.version - 1, budgetCents: run.capCents })
      : {};
    if (order.status === 'RESERVED') {
      await tx.billingOrder.update({ where: { id: order.id }, data: { status: 'IN_PROGRESS', startedAt: new Date() } });
    }
    if (run.state === 'QUEUED') await tx.billingOrderEvent.create({ data: {
      orderId: order.id, actorId, action: 'PRODUCTION_STARTED', details: { version: run.version },
    } });
    const updated = await tx.orderProduction.update({ where: { id: run.id }, data: {
      state: run.assetId ? 'QA' : 'RUNNING', reason: null, ...link,
    } });
    return { order, run: { ...updated, lease: run.lease } };
  }, { timeout: 15_000 });
  if (!run.jobId && saved.run.jobId) await c.projects.jobQueued(await c.db.job.findUniqueOrThrow({ where: { id: saved.run.jobId } }));
  return saved;
}

async function later(db: Database, run: Claim) {
  await db.orderProduction.updateMany({ where: { ...fence(run), leaseUntil: { gt: new Date() } }, data: { ...release, nextRunAt: new Date(Date.now() + 15_000) } });
}

async function work(c: AppContainer, initial: Claim, signal: AbortSignal) {
  if (initial.interrupted) {
    // A separate film job may still be working. Polling it never repeats a request.
    if (initial.jobId && initial.projectId && await c.db.job.count({
      where: { projectId: initial.projectId, status: { in: ['RUNNING', 'QUEUED'] } },
    })) return later(c.db, initial);
    throw new ProductionInterrupted('A production worker stopped before finishing this version.');
  }
  if (initial.mode === 'native' && !initial.projectId && !initial.assetId) await checkReadiness(c);
  signal.throwIfAborted();
  const { run, order } = await start(c, initial);
  const { db, env } = c;
  let selection: { kind: 'film' | 'sample' | 'rehearsal' | 'commission'; id: string; assetId: string; checksum: string; sizeBytes: string };
  if (run.mode === 'rehearsal') {
    // A deterministic, local-only operation. This line is simulated exposure,
    // never a second customer debit. Recovery reuses its original receipt.
    const plan = await planRehearsal(db, order, run.version);
    if (plan.reuse && !isBoardSandbox(env)) throw new OrderSpendError('Story revisions require the rehearsal sandbox.');
    const seconds = plan.reuse?.seconds ?? order.targetSeconds;
    const maximum = Math.ceil(seconds * env.STUDIO_REHEARSAL_CENTS_PER_MINUTE / 60) * 10000;
    // Preserve existing camera receipt identities. A retry may never change
    // to a different type of edit, even on the same part at the same rate.
    const scope = plan.reuse?.kind === 'camera' ? 'part' : plan.reuse?.kind;
    const model = plan.reuse ? 'test-' + scope + '-' + plan.reuse.index + '-' + seconds : 'test';
    const key = 'rehearsal';
    const prior = await db.orderSpend.findUnique({ where: { productionId_operationKey: { productionId: run.id, operationKey: key } } });
    if (prior) {
      // A retry cannot create new headroom or switch an existing receipt
      // between one part and a whole episode, even if the rates happen to match.
      const totals = await spending(db, order.id);
      if (prior.model !== model || prior.maximumMicros !== BigInt(maximum) ||
        prior.service !== 'local' || prior.operation !== key ||
        (prior.spentMicros !== null && (prior.spentMicros !== prior.maximumMicros || prior.basis !== 'SIMULATED')) ||
        maximum > env.STUDIO_CALL_CAP_CENTS * 10000 ||
        totals.spent + totals.pending > BigInt(Math.min(run.capCents, productionCap(env, order))) * 10000n ||
        await monthSpend(db) > BigInt(env.STUDIO_MONTHLY_CAP_CENTS) * 10000n) {
        throw new OrderSpendError('The rehearsal scope, rate or limit changed. Check its existing receipt.');
      }
    }
    const receipt = prior ?? await reserveSpend(c, run, { lease: run.lease }, key, {
      service: 'local', model, operation: 'rehearsal', maxCostMicros: maximum,
    });
    if (!plan.reuse && receipt.spentMicros === null) await postSpend(db, receipt.id, maximum, 'SIMULATED');
    signal.throwIfAborted();
    const file = await renderRehearsal(c, order, run.version, run.id, signal, plan);
    // A damaged source must not report an unfinished story revision as spent.
    // Its pending maximum remains counted until the same revision succeeds.
    if (plan.reuse && receipt.spentMicros === null) await postSpend(db, receipt.id, maximum, 'SIMULATED');
    selection = { id: run.id, kind: 'rehearsal', assetId: file.assetId, sizeBytes: file.sizeBytes, checksum: file.checksum };
  } else if (order.kind === 'SAMPLE') {
    if (run.assetId) {
      const saved = await db.mediaAsset.findUniqueOrThrow({ where: { id: run.assetId } });
      if (!saved.sizeBytes || !saved.checksumSha256) throw new ConflictError('The sample master is incomplete.');
      selection = { kind: 'commission', id: run.id, assetId: saved.id, sizeBytes: String(saved.sizeBytes), checksum: saved.checksumSha256 };
    } else {
      const sample = await renderOrderSample(c, order, run, signal);
      selection = { id: run.id, kind: 'commission', assetId: sample.assetId, sizeBytes: sample.sizeBytes, checksum: sample.checksum };
    }
  } else {
    if (!run.projectId || !run.jobId) throw new OrderSpendError('The production link is missing.');
    const projectId = run.projectId;
    const jobId = run.jobId;
    if (await db.job.count({ where: { projectId, status: { in: ['RUNNING', 'QUEUED'] } } })) return later(db, run);
    if (run.assetId) {
      const render = await db.animationRender.findFirstOrThrow({ where: { projectId, assetId: run.assetId }, include: { asset: true } });
      selection = { kind: 'film', id: render.id, assetId: run.assetId, sizeBytes: String(render.asset!.sizeBytes), checksum: render.asset!.checksumSha256! };
    } else {
      const result = await managed(c, run, { lease: run.lease }, () => pollNativeOrder(c, projectId, jobId));
      if (result.state === 'held') throw new OrderSpendError(result.reason);
      if (result.state === 'running') return later(db, run);
      selection = result.selection;
    }
  }

  signal.throwIfAborted();
  await db.$transaction(async tx => {
    await authority(tx, c, run);
    if (await unresolvedSpend(tx, run)) throw new OrderSpendError('Outstanding provider requests require review.');
    let projectId = run.projectId;
    if (selection.kind === 'commission') {
      const asset = await tx.mediaAsset.findUniqueOrThrow({ where: { id: selection.assetId } });
      const meta = asset.metadata as { qa?: { model?: string; checksum?: string; passed?: boolean }; runId?: string } | null;
      if (!asset.projectId || (run.projectId && run.projectId !== asset.projectId) || asset.isMock ||
          asset.provider !== 'order-sample' || meta?.runId !== run.id || meta.qa?.passed !== true ||
          !env.ANIMATION_QA_MODEL || meta.qa.model !== env.ANIMATION_QA_MODEL || meta.qa.checksum !== selection.checksum) {
        throw new ConflictError('The sample needs an independent review of the current cut.');
      }
      projectId = asset.projectId;
    }
    await tx.orderProduction.update({ where: { id: run.id }, data: { state: 'QA', assetId: selection.assetId, projectId } });
  });
  const file = await db.mediaAsset.findUniqueOrThrow({ where: { id: selection.assetId } });
  const checked = await inspectOrderMediaReport(c.providers.storage, {
    key: file.storageKey, size: Number(selection.sizeBytes), checksum: selection.checksum,
  }, order.targetSeconds, signal);
  const proof = await prepareDelivery(c, order.id, selection);
  if (Math.abs(checked.durationMs - proof.bundle.durationMs) > 150 || proof.bundle.mock !== (run.mode === 'rehearsal')) {
    throw new OrderSpendError('The master does not match the expected runtime or provider mode.');
  }
  signal.throwIfAborted();
  // Private review only. The client's explicit approval still settles the hold
  // and installs the download grant in the existing approval transaction.
  await db.$transaction(async tx => {
    await authority(tx, c, run);
    const { version } = await attachDelivery(tx, order.id, selection, proof);
    if (version !== run.version) throw new ConflictError('The requested version has changed.');
    await tx.orderProduction.update({ where: { id: run.id }, data: { ...release, state: 'REVIEW', quality: checked } });
    await tx.billingOrder.update({ where: { id: order.id }, data: {
      status: 'IN_REVIEW', previewVersion: version,
      events: { create: { actorId, action: 'QA_PASSED', details: { version, durationMs: checked.durationMs, width: checked.width, height: checked.height } } },
    } });
  }, { timeout: 15_000 });
}

/** Claim one order. No database locks are held across a render, provider call or media inspection. */
export async function runOrderProduction(c: AppContainer, shutdown?: AbortSignal) {
  if (!['rehearsal', 'native'].includes(c.env.STUDIO_FULFILLMENT) || c.env.STUDIO_KIND !== 'customer' ||
    c.env.STUDIO_AUTH !== 'accounts' || c.env.STUDIO_BILLING === 'off' || c.env.WORKER_LANE === 'preview' || shutdown?.aborted) return;
  const run = await claim(c);
  if (!run) return;
  const lost = new AbortController();
  const signal = shutdown ? AbortSignal.any([lost.signal, shutdown]) : lost.signal;
  const beat = setInterval(() => {
    c.db.orderProduction.updateMany({ where: { ...fence(run), leaseUntil: { gt: new Date() } },
      data: { leaseUntil: new Date(Date.now() + leaseMs) } })
      .then(changed => { if (!changed.count) lost.abort(); }).catch(() => lost.abort());
  }, 15_000);
  beat.unref();
  try {
    await work(c, run, signal);
  } catch (err) {
    if (signal.aborted) return; // Another worker may safely claim the same identity after lease expiry.
    const action = await recordFailure(c, run, actorId, err);
    if (action) c.logger.warn({ productionId: run.id, action, category: err instanceof Error ? err.name : 'error' }, 'Order production interrupted');
  } finally {
    clearInterval(beat);
  }
}
