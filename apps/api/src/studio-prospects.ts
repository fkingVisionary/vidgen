import { randomBytes } from 'node:crypto';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import { lockMember } from './billing-ledger.ts';
import { checkProfile } from './order-create.ts';
import { studioUser } from './studio-auth.ts';
import { accountMail, queueInvitation } from './studio-mail.ts';
import { requireClientPlace, storefrontStatus } from './studio-registration.ts';
import { inviteLifetime, tokenHash } from './studio-binding.ts';
import { archived, channelConfig, prospectKit } from './studio-showcase.ts';

const root = '/api/billing/prospects';
const id = z.object({ id: z.uuid().toLowerCase() });
const empty = z.strictObject({});
const registrationChange = z.strictObject({
  version: z.int().min(0).max(2147483646), paused: z.boolean(), limit: z.int().min(1).max(100000).nullable(),
});
// The owner must have seen the link being replaced or revoked. Its database
// ID is a revision marker only. It cannot be used to accept an invitation.
const decision = z.strictObject({ expectedInviteId: z.uuid().nullable().default(null) });
const spend = z.strictObject({ id: z.string().regex(/^[a-z0-9_-]{1,64}$/), costCents: z.int().min(0).max(99_999_999) });

function actor(req: FastifyRequest, role: 'OWNER' | 'CLIENT') {
  const user = studioUser(req);
  if (!user || user.role !== role || (req.method === 'POST' && req.headers['x-studio-member'] !== user.id)) {
    throw new DomainError('Refresh your account before continuing.', 403, 'FORBIDDEN');
  }
  return user.id;
}

export function registerProspects(app: FastifyInstance, c: AppContainer) {
  const { db, env } = c;
  app.get(root, async req => {
    actor(req, 'OWNER');
    const [leads, campaigns, contacts, status, mail] = await Promise.all([
      db.studioProspect.findMany({
        where: { status: { in: ['waitlisted', 'invited'] } }, orderBy: { appliedAt: 'asc' },
        select: { id: true, inviteId: true, email: true, displayName: true, status: true, appliedAt: true, segment: true, niche: true,
          source: true, campaign: true, referral: true, contact: true },
      }),
      db.studioCampaign.findMany({ select: { id: true, costCents: true }, orderBy: { updatedAt: 'desc' } }),
      db.studioProspect.findMany({ where: { contact: true, email: { not: null } }, select: { id: true, email: true } }),
      db.$transaction(tx => storefrontStatus(tx, c), { isolationLevel: 'RepeatableRead' }),
      accountMail(env) ? db.$queryRaw<{ pending: number; delayed: number; unconfirmed: number }[]>`
        WITH snapshot AS (SELECT clock_timestamp() AS checked_at)
        SELECT count(*)::int AS pending,
          count(*) FILTER (WHERE created_at <= checked_at - interval '2 minutes')::int AS delayed,
          count(*) FILTER (WHERE attempts >= 5 AND next_attempt_at <= checked_at)::int AS unconfirmed
        FROM studio_mail CROSS JOIN snapshot
        WHERE sent_at IS NULL AND expires_at > checked_at` : null,
    ]);
    const ids = leads.flatMap(lead => lead.inviteId ? [lead.inviteId] : []);
    const expiries = new Map((ids.length ? await db.studioInvite.findMany({
      where: { id: { in: ids }, role: 'CLIENT' }, select: { id: true, expiresAt: true },
    }) : []).map(i => [i.id, i.expiresAt]));
    return { ...(mail && { accountMail: true, mailQueue: mail[0] }), mode: env.STUDIO_STOREFRONT,
      registration: status.registration, campaigns, contacts, leads: leads.map(lead => ({
        ...lead, expiresAt: lead.inviteId ? expiries.get(lead.inviteId) ?? null : null,
      })) };
  });
  app.post(root + '/registration', async req => {
    const owner = actor(req, 'OWNER');
    const { version, limit, paused } = registrationChange.parse(req.body);
    const result = await db.$transaction(async tx => {
      await tx.$executeRaw`LOCK TABLE studio_members IN SHARE ROW EXCLUSIVE MODE`;
      if (!await tx.studioMember.count({ where: { id: owner, role: 'OWNER', active: true } })) throw new ConflictError('Owner access changed.');
      const updated = await tx.studioBinding.updateMany({
        where: { slot: 1, workspaceId: env.STUDIO_ID, accounts: true, kind: 'customer',
          fulfillmentMode: 'rehearsal', billingMode: 'sandbox', registrationVersion: version },
        data: { registrationLimit: limit, registrationPaused: paused, registrationVersion: { increment: 1 } },
      });
      if (!updated.count) throw new ConflictError('Registration settings changed. Refresh Access and check the latest limit.');
      return { version: version + 1, limit, paused };
    });
    req.log.info({ actor: owner, ...result }, 'Customer registration settings changed');
    return result;
  });
  app.post('/api/billing/campaigns', req => {
    actor(req, 'OWNER');
    const data = spend.parse(req.body);
    return db.studioCampaign.upsert({ where: { id: data.id }, create: data, update: { costCents: data.costCents } }).then(() => ({ ok: true }));
  });
  for (const action of ['invite', 'archive', 'unsubscribe'] as const) {
    app.post(root + '/:id/' + action, req => {
      const owner = actor(req, 'OWNER');
      const where = id.parse(req.params);
      const input = action === 'unsubscribe' ? empty.parse(req.body) : decision.parse(req.body);
      return db.$transaction(async tx => {
        await tx.$executeRaw`LOCK TABLE studio_members IN SHARE ROW EXCLUSIVE MODE`;
        if (!await tx.studioMember.count({ where: { id: owner, role: 'OWNER', active: true } })) throw new ConflictError('Owner access changed.');
        const row = await tx.studioProspect.findUnique({ where });
        if (!row?.email) throw new ConflictError('This request is unavailable.');
        if (action === 'unsubscribe') {
          await tx.studioProspect.updateMany({ where: { email: row.email }, data: { contact: false } });
          return { ok: true };
        }
        if (row.memberId || !['waitlisted','invited'].includes(row.status)) throw new ConflictError('Refresh the applications list.');
        if (!('expectedInviteId' in input) || row.inviteId !== input.expectedInviteId) {
          throw new ConflictError('This invitation changed. Refresh Access and check the latest link before trying again.');
        }
        if (action === 'invite') await requireClientPlace(tx, env, row.email);
        if (row.inviteId) await tx.studioInvite.deleteMany({ where: { id: row.inviteId, email: row.email, role: 'CLIENT' } });
        if (action === 'archive') {
          await tx.studioProspect.update({ where, data: archived });
          return { ok: true };
        }
        // A separate Team link may have expired since this application was
        // received. Only the owner may replace it here, and only for a client.
        await tx.studioInvite.deleteMany({ where: { email: row.email, role: 'CLIENT', expiresAt: { lte: new Date() } } });
        if (await tx.studioInvite.count({ where: { email: row.email } }) || await tx.studioMember.count({ where: { email: row.email } })) {
          throw new ConflictError('An account or a separate team invitation already exists for this address.');
        }
        const raw = randomBytes(32).toString('base64url');
        const invitation = await tx.studioInvite.create({ data: { email: row.email, role: 'CLIENT', invitedBy: owner,
          tokenHash: tokenHash(raw), expiresAt: new Date(Date.now() + inviteLifetime) } });
        await tx.studioProspect.update({ where, data: { status: 'invited', inviteId: invitation.id } });
        if (!accountMail(env)) return { token: raw, inviteId: invitation.id, expiresAt: invitation.expiresAt };
        const link = await queueInvitation(tx, env, invitation.id, row.email);
        await tx.studioInvite.update({ where: { id: invitation.id }, data: { tokenHash: tokenHash(link) } });
        return { token: link, inviteId: invitation.id, expiresAt: invitation.expiresAt, emailQueued: true };
      });
    });
  }
  app.get('/api/billing/onboarding', async req => {
    const memberId = actor(req, 'CLIENT');
    const row = await db.studioProspect.findUnique({ where: { memberId }, select: { config: true, contact: true } });
    const config = row && channelConfig.parse(row.config);
    return { config, kit: config && prospectKit(config), contact: row?.contact ?? false,
      referral: 'client-' + tokenHash(env.STUDIO_ID + ':' + memberId).slice(0, 16) };
  });
  app.post('/api/billing/onboarding', req => {
    const memberId = actor(req, 'CLIENT');
    const { contact } = z.strictObject({ contact: z.boolean() }).parse(req.body);
    return db.$transaction(async tx => {
      await lockMember(tx, memberId);
      await checkProfile(tx, memberId);
      const row = await tx.studioProspect.findUnique({ where: { memberId } });
      if (!row) throw new ConflictError('No marketing preferences are registered.');
      await tx.studioProspect.updateMany({ where: !contact && row.email ? { email: row.email } : { memberId }, data: { contact } });
      return { contact };
    });
  });
}
