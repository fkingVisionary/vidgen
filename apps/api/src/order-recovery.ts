import type { OrderProduction, Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import { OrderSpendError, probeStorage, ProviderError } from '@docengine/providers';
import type { AppContainer } from './container.ts';
import { funded, monthSpend, productionCap, productionEnabled, spending } from './order-budget.ts';
import { lockSafety, stopStudio } from './order-safety.ts';
import { MediaFailure, TransientMediaFailure } from './order-media-qa.ts';

export const scheduledReason = 'Production was interrupted. The studio will try again automatically.';
export class ProductionInterrupted extends Error {}
class ReadinessFailure extends ProductionInterrupted {}

// Startup checks are cached. Recheck only failing dependencies, outside the
// claim transaction, using storage probes and free voice lookups, never generation.
export async function checkReadiness(c: AppContainer) {
  const status = await c.connectivity.done;
  if (status.storage !== 'error' && status.voice !== 'error') return;
  const { voice, storage } = c.providers;
  let timeout: NodeJS.Timeout | undefined;
  const checks = Promise.all([
    status.storage === 'error' ? probeStorage(storage) : null,
    status.voice === 'error' ? voice.check?.() ?? { ok: false } : null,
  ]).then(results => results.every(check => check === null || check.ok));
  try {
    const ready = await Promise.race([checks, new Promise<boolean>(resolve => {
      timeout = setTimeout(() => resolve(false), 15_000);
      timeout.unref();
    })]).catch(() => false);
    if (!ready) throw new ReadinessFailure('Storage or narration is unavailable. Check provider connectivity.');
  } finally {
    clearTimeout(timeout);
  }
}

// A request with a zero estimate can still be in flight. Only deterministic
// local rehearsal receipts can be completed without a provider response.
export async function unresolvedSpend(tx: Tx, run: OrderProduction) {
  return tx.orderSpend.count({ where: {
    production: { orderId: run.orderId }, spentMicros: null,
    ...(run.mode === 'rehearsal' && { NOT: {
      productionId: run.id, operationKey: 'rehearsal', service: 'local', operation: 'rehearsal',
    } }),
  } });
}

function reason(error: unknown) {
  return error instanceof OrderSpendError || error instanceof MediaFailure || error instanceof ConflictError ||
    error instanceof ProductionInterrupted ? error.message.slice(0, 350) :
    'Production stopped. Check the project, storage and payment records before retrying.';
}

// Keep the same production, checkpoints, spend keys and authorization limits.
// A retryable transport flag alone says nothing about whether a vendor charged.
export async function recordFailure(c: AppContainer, run: OrderProduction & { lease: string }, actorId: string, error: unknown) {
  const transient = error instanceof ProductionInterrupted || error instanceof TransientMediaFailure ||
    (error instanceof ProviderError && error.provider === c.providers.storage.info.name && error.retryable && !error.meta);
  return c.db.$transaction(async tx => {
    // Same lock order as spend authorization and cancellation. A late worker
    // must never publish a hold or recovery for a cancelled or superseded cut.
    const [active] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM billing_orders WHERE id = ${run.orderId}::uuid AND revisions_used + 1 = ${run.version}
        AND status IN ('RESERVED','IN_PROGRESS','REVISION_REQUESTED') AND accepted_at IS NOT NULL
        AND fulfillment_mode = ${run.mode} FOR UPDATE`;
    if (!active) return;
    // Only a failed recheck on an actual native order qualifies. Never infer an
    // outage from a stale lease, ambiguous charge, media failure or generic 5xx.
    const outage = c.env.STUDIO_PROVIDER_STOP && run.mode === 'native' && error instanceof ReadinessFailure;
    const existingStop = outage && await lockSafety(tx);
    let retry = !outage && transient && run.recoveryCount < c.env.STUDIO_AUTO_RECOVERIES;
    let message = reason(error);
    if (retry) {
      try {
        const order = await funded(tx, run.orderId);
        await productionEnabled(tx, c.env);
        if (await unresolvedSpend(tx, run)) throw new OrderSpendError('Outstanding provider requests require review.');
        const { spent, pending } = await spending(tx, order.id);
        if (spent + pending > BigInt(Math.min(run.capCents, productionCap(c.env, order))) * 10_000n ||
            await monthSpend(tx) > BigInt(c.env.STUDIO_MONTHLY_CAP_CENTS) * 10_000n) {
          throw new OrderSpendError('Review the production spending limits before retrying.');
        }
      } catch (err) {
        if (!(err instanceof OrderSpendError || err instanceof DomainError)) throw err;
        retry = false;
        message = reason(err);
      }
    }
    const [current] = await tx.$queryRaw<{ at: Date }[]>`
      SELECT date_trunc('milliseconds', clock_timestamp()) AS at FROM order_productions
      WHERE id = ${run.id}::uuid AND lease = ${run.lease}::uuid AND lease_until > clock_timestamp()
        AND recovery_count = ${run.recoveryCount} AND state IN ('QUEUED','RUNNING','QA') FOR UPDATE`;
    if (!current) return;
    if (outage && !existingStop) {
      await stopStudio(tx, { reason: 'EMERGENCY', provider: 'readiness', orderId: run.orderId });
    }
    const recoveryCount = run.recoveryCount + (retry ? 1 : 0);
    const retryAt = retry ? new Date(+current.at + 30_000 * 2 ** run.recoveryCount) : null;
    const action = retryAt ? 'RECOVERY_SCHEDULED' : 'PRODUCTION_HELD';
    await tx.orderProduction.update({ where: { id: run.id }, data: {
      lease: null, leaseUntil: null,
      ...(retryAt ? { nextRunAt: retryAt, reason: scheduledReason, recoveryCount } : { state: 'HELD', reason: message }),
    } });
    await tx.billingOrderEvent.create({ data: {
      orderId: run.orderId, actorId, action,
      details: { version: run.version, recoveryCount, ...(retryAt && { retryAt: retryAt.toISOString() }) },
    } });
    return action;
  });
}
