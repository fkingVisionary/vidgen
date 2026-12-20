import { channelConfigById } from '@docengine/channel';
import type { StudioHealthView } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { durableStorageReady, publicRehearsal, publicWorkerReady, workerHeartbeat } from './studio-availability.ts';
import { billingAudit } from './billing-audit.ts';
import type { AppContainer } from './container.ts';
import { orderChannel } from './order-channel.ts';
import { capacitySnapshot } from './order-capacity.ts';
import { nativeSetupProblem } from './order-native.ts';
import { safetyView } from './order-safety.ts';
import { customerSlotLimit } from './order-schedule.ts';

const findings = {
  UNSETTLED: 'Verify the outstanding provider charge before retrying or closing this order.',
  HELD: 'Production is on hold. Check the reason and remaining budget.',
  MISSING: 'The current production record is missing. Check the order history.',
  LATE: 'The preview is overdue. Check progress and update the customer.',
  STALLED: 'The worker missed a scheduled check by over five minutes. Inspect the queue.',
  DUE: 'The preview is due in the next 24 hours.',
  MANUAL: 'This order needs manual production or revision.',
  REVIEW: 'The client has had the preview for three days. Check whether they need help.',
  BRIEF: 'A custom brief is waiting for a quote.',
};

/** Highest priority action per order. Never return client text, processor IDs or internal worker errors. */
async function attentionQueue(tx: Tx, paused: boolean) {
  const rows = await tx.$queryRaw<{
    orderId: string; code: keyof typeof findings; urgent: boolean; total: number;
  }[]>`
    WITH candidates AS (
      SELECT o.id, o.updated_at, o.status, o.fulfillment_mode, p.state, p.next_run_at, p.lease_until,
        o.accepted_at + o.delivery_days * interval '24 hours' AS due,
        EXISTS (
          SELECT FROM order_productions r JOIN order_spend s ON s.production_id = r.id
          WHERE r.order_id = o.id AND s.spent_micros IS NULL
            AND (r.state IN ('HELD', 'CANCELLED') OR s.created_at < now() - interval '30 minutes')
        ) AS uncertain
      FROM billing_orders o LEFT JOIN order_productions p ON p.order_id = o.id AND p.version = o.revisions_used + 1
      WHERE o.status NOT IN ('QUOTED', 'DELIVERED')
    ), ranked AS (
      SELECT *, CASE
        WHEN uncertain THEN 'UNSETTLED'
        WHEN status = 'CANCELLED' THEN NULL
        WHEN state = 'HELD' THEN 'HELD'
        WHEN fulfillment_mode IS NOT NULL AND due IS NOT NULL AND state IS NULL THEN 'MISSING'
        WHEN status = 'IN_REVIEW' THEN CASE WHEN updated_at < now() - interval '3 days' THEN 'REVIEW' END
        WHEN due < now() THEN 'LATE'
        WHEN NOT ${paused} AND state IN ('QUEUED', 'RUNNING', 'QA') AND
          greatest(next_run_at, lease_until) < now() - interval '5 minutes' THEN 'STALLED'
        WHEN due <= now() + interval '24 hours' THEN 'DUE'
        WHEN status = 'REQUESTED' THEN 'BRIEF'
        WHEN fulfillment_mode IS NULL AND status IN ('RESERVED', 'REVISION_REQUESTED') THEN 'MANUAL'
      END AS code FROM candidates
    )
    SELECT id AS "orderId", code, code IN ('UNSETTLED','HELD','LATE','MISSING','STALLED') AS urgent,
      count(*) OVER ()::int AS total
    FROM ranked WHERE code IS NOT NULL
    ORDER BY urgent DESC, (code = 'UNSETTLED') DESC, due ASC NULLS LAST, updated_at ASC, id LIMIT 20`;
  return {
    attentionCount: rows[0]?.total ?? 0,
    attention: rows.map(({ orderId, code, urgent }) => ({ orderId, code, urgent, message: findings[code] })),
  };
}

async function nativeChannelReady(tx: Tx, slug: string | undefined) {
  if (!slug) return false;
  const channel = await tx.channel.findUnique({ where: { slug }, select: { id: true, status: true, internal: true, autonomyLevel: true } });
  if (!channel || channel.internal || channel.status !== 'ACTIVE' || channel.autonomyLevel !== 'L1') return false;
  const config = await channelConfigById(tx, channel.id);
  return !!config.guide && config.format.key !== 'ANTHOLOGY';
}

function startupProblem(c: AppContainer) {
  const status = c.connectivity.current();
  if (status.voice !== 'ok' || status.storage !== 'ok') return 'Voice or storage has not passed its startup check. Verify the connections before accepting production.';
  return nativeSetupProblem(c);
}

/** Competes with the owner's close switch. Keep the share lock until the new brief or hold commits. */
export async function requireIntake(tx: Tx, c: AppContainer, order?: { id?: string; memberId?: string; fulfillmentMode: string | null; kind: string; style: string; targetSeconds: number }) {
  const [binding] = await tx.$queryRaw<{ closed: boolean; paused: boolean; mode: string | null }[]>`
    SELECT intake_closed AS closed, production_paused AS paused, fulfillment_mode AS mode
    FROM studio_binding WHERE slot = 1 AND workspace_id = ${c.env.STUDIO_ID} AND kind = 'customer'
      AND accounts AND billing_mode = ${c.env.STUDIO_BILLING} FOR SHARE`;
  if (!binding || binding.closed) throw new ConflictError('The studio is closed to new orders. Existing projects can still be reviewed and downloaded.');
  // A customer can keep drafting or access a past purchase during an
  // outage. Recheck automated reservations under the same lock as intake.
  if (order?.fulfillmentMode === 'rehearsal' && c.env.NODE_ENV === 'production' && c.env.STUDIO_STOREFRONT !== 'closed' &&
      (binding.mode !== 'rehearsal' || c.env.STUDIO_FULFILLMENT !== 'rehearsal' || binding.paused ||
        !await publicWorkerReady(tx, c.env, c.connectivity.current().storage))) {
    throw new ConflictError('Production is temporarily unavailable. No funds were reserved. Try again later.');
  }
  if (order?.fulfillmentMode !== 'native') return;
  const offer = c.env.STUDIO_STANDARD_OFFER;
  if (!offer || order.style !== offer.style || order.targetSeconds !== (order.kind === 'SAMPLE' ? 30 : offer.episodeMinutes * 60)) {
    throw new ConflictError('The production format has changed. Ask the studio for an updated quote.');
  }
  if (binding.mode !== 'native' || binding.paused || startupProblem(c)
      || !await workerHeartbeat(tx) || (order.kind === 'EPISODE' && !await nativeChannelReady(tx, await orderChannel(tx, c.env, order)))) {
    throw new ConflictError('Production is temporarily unavailable. No funds were reserved. Try again later.');
  }
}

/** An internally consistent view, with no writes, invocations or storage reads. */
export async function studioHealth(c: AppContainer): Promise<StudioHealthView> {
  const { env } = c;
  const mode = env.STUDIO_FULFILLMENT;
  return c.db.$transaction(async tx => {
    const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT now() AS at`;
    const b = await tx.studioBinding.findUniqueOrThrow({ where: { slot: 1 } });
    const checks: StudioHealthView['checks'] = [];
    const bound = b.workspaceId === env.STUDIO_ID && b.accounts && b.kind === 'customer'
      && b.billingMode === env.STUDIO_BILLING && b.fulfillmentMode === (mode === 'off' ? null : mode);
    checks.push(bound
      ? { label: 'Workspace', state: 'ok', message: 'This database matches the customer studio and its billing and production modes.' }
      : { label: 'Workspace', state: 'blocked', message: 'Check the workspace binding before accepting orders.' });
    if (b.safetyStopId) checks.push({ label: 'Spending stop', state: 'blocked', message: 'Review the incident before reopening intake or resuming production.' });
    const slots = { limit: await customerSlotLimit(tx, env, at), used: await tx.billingOrder.count({
      where: { acceptedAt: { not: null }, status: { notIn: ['CANCELLED', 'DELIVERED'] } },
    }) };
    let capacity: StudioHealthView['capacity'] = null;
    if (mode !== 'off') {
      const alive = publicRehearsal(env) ? await publicWorkerReady(tx, env, c.connectivity.current().storage) : await workerHeartbeat(tx);
      checks.push(alive
        ? { label: 'Worker and scheduler', state: 'ok', message: 'Both have checked in recently.' }
        : { label: 'Worker and scheduler', state: 'blocked', message: publicRehearsal(env)
          ? 'Check worker and scheduler activity and confirm they can access the same media bucket as the API.'
          : 'A production heartbeat is missing or stale. Check the worker before taking orders.' });
      if (publicRehearsal(env)) {
        const ready = durableStorageReady(env, c.connectivity.current().storage);
        checks.push({ label: 'Durable media storage', state: ready ? 'ok' : 'blocked',
          message: ready ? 'Durable storage passed its latest check.' : 'Configure S3-compatible storage and verify its latest check before taking orders.' });
      }
      if (mode === 'native') {
        const problem = startupProblem(c);
        checks.push({ label: 'Provider setup', state: problem ? 'blocked' : 'ok',
          message: problem ?? 'Production providers are configured. Credentials and rates still need separate verification.' });
        const ready = await nativeChannelReady(tx, env.STUDIO_ORDER_CHANNEL);
        checks.push({ label: 'Episode channel', state: ready ? 'ok' : 'blocked',
          message: ready ? 'An active L1 channel has a single-film guide.' : 'Assign an active L1 channel with a single-film guide before accepting episodes.' });
      }
      try {
        capacity = await capacitySnapshot(tx, env.STUDIO_MONTHLY_CAP_CENTS);
      } catch (err) {
        if (!(err instanceof ConflictError)) throw err;
        checks.push({ label: 'Budget', state: 'blocked', message: err.message });
      }
      if (capacity && !capacity.freeCents) checks.push({ label: 'Budget', state: 'warning', message: 'No uncommitted budget remains for new automated orders this month.' });
    }
    return {
      checkedAt: at.toISOString(), intake: { closed: b.intakeClosed, version: b.intakeVersion },
      mode, paused: b.productionPaused, slots, capacity, checks,
      safety: mode === 'off' ? undefined : await safetyView(tx, env, b.safetyStopId, at),
      ...await attentionQueue(tx, b.productionPaused), audit: await billingAudit(tx),
    };
  }, { isolationLevel: 'RepeatableRead', timeout: 10_000 });
}
