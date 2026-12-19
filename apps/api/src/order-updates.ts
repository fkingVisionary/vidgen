import { createHash } from 'node:crypto';
import type { BillingOrderKind, StudioUpdatesView } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import { dailyReport } from './order-updates-daily.ts';

const root = '/api/billing/orders';
type Actor = (req: FastifyRequest, role: 'CLIENT' | 'OWNER') => { id: string };
const seen = z.strictObject({ through: z.iso.datetime({ precision: 3 }).refine(at => !at.startsWith('0000-')) });
const period = z.strictObject({
  days: z.coerce.number().int().min(2).max(90).default(7),
  end: z.iso.date().refine(value => value >= '2000-01-01').optional(),
});

// Never pass through a provider error, event details, creative brief or customer-supplied text.
const messages = {
  SUPPORT_RESOLVED: 'The studio replied to your support request. Open your project to read the response.',
  REQUESTED: 'Your brief was received.',
  QUOTED: 'The studio sent a quote.',
  RESERVED: 'Your order was accepted.',
  STARTED: 'Work started on your video.',
  PRODUCTION_STARTED: 'Production started.',
  PREVIEW: 'The studio shared a private preview.',
  QA_PASSED: 'A preview passed its checks and was shared for review.',
  REVISION_REQUESTED: 'Your revision request was received.',
  DELIVERED: 'Your approved video is ready to download.',
  CANCELLED: 'This order was cancelled.',
  RECOVERY_SCHEDULED: 'A production step was interrupted. A retry was scheduled.',
  RETRY_PRODUCTION: 'The studio scheduled another production attempt.',
  PRODUCTION_HELD: 'Production paused for a studio check.',
  EXPIRES_SOON: 'Your quote expires within 24 hours.',
  EXPIRED: 'This quote has expired. Request an updated quote to continue.',
  DELAYED: 'The preview is running late. The studio can check its progress.',
  research: 'Research and source checks started.',
  writing: 'Work started on your script.',
  voice: 'Narration started.',
  artwork: 'Work started on the illustrations.',
  review: 'Visual review started.',
} as const;
const milestones = ['SUPPORT_RESOLVED', 'REQUESTED', 'QUOTED', 'RESERVED', 'STARTED', 'PRODUCTION_STARTED', 'PREVIEW', 'QA_PASSED',
  'REVISION_REQUESTED', 'DELIVERED', 'CANCELLED', 'RECOVERY_SCHEDULED', 'RETRY_PRODUCTION', 'PRODUCTION_HELD'];

/**
 * The order history already commits atomically with the order. Derive its inbox
 * from that history, plus the first authorised operation per stage of the current
 * run and clock-based reminders. An expired reminder or finished stage needs no
 * maintenance job. No write on poll, including when a browser asks for alerts.
 */
async function updates(tx: Tx, memberId: string): Promise<StudioUpdatesView> {
  type Row = {
    key: string; orderId: string; kind: BillingOrderKind; action: keyof typeof messages;
    at: Date; attention: boolean; unread: boolean; count: number;
  };
  const [account] = await tx.$queryRaw<{ cutoff: Date; seen: Date | null }[]>`
    SELECT date_trunc('milliseconds', statement_timestamp()) AS cutoff, updates_seen_at AS seen
    FROM studio_members WHERE id = ${memberId}::uuid AND active AND role = 'CLIENT'`;
  if (!account) throw new DomainError('Client account unavailable.', 403, 'FORBIDDEN');
  const rows = await tx.$queryRaw<Row[]>`
    WITH mine AS (
      SELECT o.id, o.kind, o.status, o.created_at, o.expires_at, o.quote_version, p.id AS run_id, p.state,
        o.accepted_at + o.delivery_days * interval '24 hours' AS due
      FROM billing_orders o
      LEFT JOIN order_productions p ON p.order_id = o.id AND p.version = o.revisions_used + 1
      WHERE o.member_id = ${memberId}::uuid
    ), entries AS (
      SELECT e.id::text AS key, o.id AS order_id, o.kind, e.action, e.created_at AS at,
        CASE
          WHEN e.action = 'QUOTED' THEN o.status = 'QUOTED' AND o.expires_at > ${account.cutoff}
          WHEN e.action IN ('PREVIEW','QA_PASSED') THEN o.status = 'IN_REVIEW'
          WHEN e.action = 'PRODUCTION_HELD' THEN o.state = 'HELD'
          ELSE false
        END AND row_number() OVER (PARTITION BY o.id, e.action ORDER BY e.created_at DESC, e.id DESC) = 1 AS attention
      FROM mine o JOIN billing_order_events e ON e.order_id = o.id
      WHERE e.action = ANY(${milestones}::text[]) AND e.created_at <= ${account.cutoff}
      UNION ALL
      SELECT o.run_id::text || '-' || s.stage, o.id, o.kind, s.stage, min(s.created_at), false
      FROM mine o JOIN order_spend s ON s.production_id = o.run_id
      WHERE o.state IN ('RUNNING','QA') AND s.created_at <= ${account.cutoff}
        AND s.stage IN ('research','writing','voice','artwork','review')
      GROUP BY o.id, o.kind, o.run_id, s.stage
      UNION ALL
      SELECT o.id::text || '-due', o.id, o.kind, 'DELAYED', o.due, true FROM mine o
      WHERE o.status IN ('RESERVED','IN_PROGRESS','REVISION_REQUESTED') AND o.due <= ${account.cutoff}
      UNION ALL
      SELECT o.id::text || '-quote-' || o.quote_version, o.id, o.kind,
        CASE WHEN o.expires_at <= ${account.cutoff} THEN 'EXPIRED' ELSE 'EXPIRES_SOON' END,
        CASE WHEN o.expires_at <= ${account.cutoff} THEN o.expires_at ELSE o.expires_at - interval '24 hours' END, true
      FROM mine o WHERE o.status = 'QUOTED' AND o.expires_at <= ${account.cutoff}::timestamptz + interval '24 hours'
        -- A custom quote valid for under one day already has its issue alert.
        -- Do not invent another reminder dated before the quote existed.
        AND (o.expires_at <= ${account.cutoff} OR o.expires_at - interval '24 hours' > coalesce((
          SELECT max(e.created_at) FROM billing_order_events e WHERE e.order_id = o.id AND e.action = 'QUOTED'
        ), o.created_at))
    ), inbox AS (
      SELECT *, at > coalesce(${account.seen}::timestamptz, '-infinity'::timestamptz) AS unread FROM entries
    )
    SELECT key, order_id AS "orderId", kind, action, at, unread, coalesce(attention, false) AS attention,
      (count(*) FILTER (WHERE unread) OVER ())::int AS count
    FROM inbox ORDER BY at DESC, key DESC LIMIT 40`;
  return {
    asOf: account.cutoff.toISOString(),
    unread: rows[0]?.count ?? 0,
    items: rows.map(({ key, orderId, kind, action, at, unread, attention }) => ({
      id: createHash('sha256').update(key + ':' + action).digest('hex').slice(0, 32),
      orderId, kind, at: at.toISOString(), message: messages[action], unread, attention,
    })),
  };
}

export function registerUpdates(app: FastifyInstance, c: AppContainer, actor: Actor) {
  app.get(root + '/updates', async req => {
    const { id } = actor(req, 'CLIENT');
    z.strictObject({}).parse(req.query);
    return c.db.$transaction(tx => updates(tx, id), { isolationLevel: 'RepeatableRead' });
  });

  app.post(root + '/updates/seen', async req => {
    const { id } = actor(req, 'CLIENT');
    const through = new Date(seen.parse(req.body).through);
    // A delayed acknowledgement from an older tab must neither move the cursor
    // backwards nor acknowledge activity that arrived after that tab's snapshot.
    const [row] = await c.db.$queryRaw<{ at: Date }[]>`
      UPDATE studio_members SET updates_seen_at = greatest(updates_seen_at, ${through}::timestamptz)
      WHERE id = ${id}::uuid AND role = 'CLIENT' AND active AND ${through}::timestamptz <= statement_timestamp()
      RETURNING updates_seen_at AS at`;
    if (!row) throw new DomainError('Refresh your updates before marking them read.', 409, 'STALE_UPDATES');
    return { seenAt: row.at.toISOString() };
  });

  app.get(root + '/daily', async req => {
    actor(req, 'OWNER');
    const { days, end } = period.parse(req.query);
    return c.db.$transaction(tx => dailyReport(tx, c.env, days, end), { isolationLevel: 'RepeatableRead', timeout: 10_000 });
  });
}
