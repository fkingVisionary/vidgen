import { createHmac, randomUUID } from 'node:crypto';
import type { StudioMail, Tx } from '@docengine/database';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';
import { tokenHash } from './studio-binding.ts';
import { deliverStudioMessage, type StudioMessage } from './studio-mail-transport.ts';

type Kind = StudioMessage['kind'];
const lifetime = { verify: 30, reset: 20, invite: 48 * 60, delivery: 12 * 60 } satisfies Record<Kind, number>;

export function accountMail(env: Env) {
  return !!(env.STUDIO_MAIL_LINK_SECRET && env.STUDIO_MAIL_API_KEY && env.STUDIO_MAIL_FROM &&
    env.STUDIO_PUBLIC_URL && env.STUDIO_STOREFRONT !== 'closed' && env.STUDIO_KIND === 'customer' &&
    env.STUDIO_AUTH === 'accounts' && env.STUDIO_FULFILLMENT === 'rehearsal' && env.STUDIO_BILLING === 'sandbox');
}

// Reconstruct the same one-time capability on retries without storing it or
// an address in the outbox. Bind it to this origin, recipient and purpose.
export function mailToken(env: Env, item: Pick<StudioMail, 'id' | 'kind' | 'targetId'>, email: string) {
  return createHmac('sha256', env.STUDIO_MAIL_LINK_SECRET!).update(JSON.stringify([
    'studio-mail-v1', env.STUDIO_ID, env.STUDIO_PUBLIC_URL, item.kind, item.id, item.targetId, email,
  ])).digest('base64url');
}

async function enqueue(tx: Tx, env: Env, kind: Kind, targetId: string, email: string) {
  const item = { id: randomUUID(), kind, targetId };
  const raw = mailToken(env, item, email);
  await tx.studioMail.create({ data: { ...item, tokenHash: tokenHash(raw), expiresAt: new Date(Date.now() + lifetime[kind] * 60_000) } });
  return raw;
}

// The caller holds the member row or has just created it. Keep the cooldown
// in PostgreSQL so a second API replica can't invalidate the first message.
export async function queueAccess(tx: Tx, env: Env, kind: 'verify' | 'reset', member: { id: string; email: string }) {
  if (!accountMail(env)) return;
  const where = { targetId: member.id, kind };
  if (await tx.studioMail.count({ where: { ...where, createdAt: { gt: new Date(Date.now() - 60_000) } } })) return;
  await tx.studioMail.deleteMany({ where });
  await enqueue(tx, env, kind, member.id, member.email);
}

export async function queueInvitation(tx: Tx, env: Env, inviteId: string, email: string) {
  await tx.studioMail.deleteMany({ where: { kind: 'invite', targetId: inviteId } });
  return enqueue(tx, env, 'invite', inviteId, email);
}

export async function queueDelivery(tx: Tx, env: Env, orderId: string, memberId: string) {
  if (!accountMail(env)) return;
  const member = await tx.studioMember.findUnique({ where: { id: memberId }, select: { email: true, emailVerifiedAt: true } });
  if (member?.emailVerifiedAt) await enqueue(tx, env, 'delivery', orderId, member.email);
}

async function resolve(c: AppContainer, item: StudioMail): Promise<StudioMessage | null> {
  const { kind, id, targetId } = item;
  let to: string;
  if (kind === 'invite') {
    const link = await c.db.studioInvite.findUnique({ where: { id: targetId } });
    if (link?.role !== 'CLIENT' || link.expiresAt <= new Date() || link.tokenHash !== item.tokenHash) return null;
    to = link.email;
  } else {
    if (kind !== 'reset' && kind !== 'verify' && kind !== 'delivery') return null;
    const memberId = kind === 'delivery' ? (await c.db.billingOrder.findFirst({
      where: { id: targetId, status: 'DELIVERED' }, select: { memberId: true },
    }))?.memberId : targetId;
    if (!memberId) return null;
    const member = await c.db.studioMember.findUnique({ where: { id: memberId }, select: {
      active: true, role: true, email: true, emailVerifiedAt: true, billingProfile: { select: { closedAt: true, closingAt: true } },
    } });
    if (!member?.active || member.role !== 'CLIENT' || member.billingProfile?.closedAt || member.billingProfile?.closingAt ||
        (kind === 'verify' && member.emailVerifiedAt) || (kind === 'delivery' && !member.emailVerifiedAt)) return null;
    to = member.email;
  }
  const token = mailToken(c.env, item, to);
  if (item.tokenHash !== tokenHash(token)) return null;
  return { id, kind, to, ...(kind !== 'delivery' && { token }) };
}

// Atomically claim each item, then release the database connection before
// network I/O. A crash leaves a short lease. A lost acknowledgement retries
// with the same provider idempotency key. No mail body reaches the logger.
export async function flushStudioMail(c: AppContainer, deliver = deliverStudioMessage) {
  if (!accountMail(c.env)) return;
  await c.db.studioMail.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  for (let n = 0; n < 10; n++) {
    const [lease] = await c.db.$queryRaw<{ id: string; attempts: number }[]>`
      UPDATE studio_mail SET attempts = attempts + 1, next_attempt_at = clock_timestamp() + interval '60 seconds'
      WHERE id = (SELECT id FROM studio_mail WHERE sent_at IS NULL AND attempts < 5
        AND next_attempt_at <= clock_timestamp() AND expires_at > clock_timestamp()
        ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, attempts`;
    if (!lease) break;
    const where = { id: lease.id, attempts: lease.attempts, sentAt: null };
    const item = await c.db.studioMail.findFirst({ where });
    if (!item) continue;
    const message = await resolve(c, item);
    if (!message || item.expiresAt <= new Date()) {
      await c.db.studioMail.deleteMany({ where });
      continue;
    }
    try {
      await deliver(c.env, message);
    } catch {
      await c.db.studioMail.updateMany({ where, data: { nextAttemptAt: lease.attempts >= 5 ? new Date() : new Date(Date.now() + 30_000 * 2 ** (lease.attempts - 1)) } });
      c.logger.warn({ kind: item.kind, attempt: lease.attempts }, 'Studio email delivery unconfirmed');
      continue;
    }
    await c.db.studioMail.updateMany({ where, data: { sentAt: new Date() } });
  }
}
