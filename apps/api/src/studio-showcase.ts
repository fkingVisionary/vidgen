import { randomBytes } from 'node:crypto';
import { Prisma, type StudioMember, type StudioProspect, type Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import { accountMail, queueAccess } from './studio-mail.ts';
import { storefrontStatus } from './studio-registration.ts';
import { tokenHash } from './studio-binding.ts';
import { planCapacity, plansEnabled } from './studio-plans-offers.ts';

const code = z.string().regex(/^[a-z0-9_-]{0,64}$/);
const visit = z.strictObject({
  source: code, campaign: code, referral: code, segment: z.enum(['creators', 'channels', 'agencies']),
});
const field = (max: number) => z.string().trim().min(1).max(max).refine(s => !s.includes('\0'));
export const channelConfig = z.strictObject({
  name: field(60), niche: field(80), topic: field(200), look: z.enum(['editorial', 'paper', 'cinematic']),
  voice: z.enum(['studio', 'warm', 'bright']), episodes: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]),
});
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const save = z.strictObject({ token, email: z.email().max(254).toLowerCase(), contact: z.boolean() });
const join = save.extend({ displayName: field(80), password: z.string().min(12).max(128).optional() });
const plan = z.strictObject({ token, config: channelConfig });
const visitLifetime = 24 * 3600_000;

// Once an application is submitted, consume the editable capability. Its
// replacement can acknowledge only the same form in the original 24-hour
// window. Apply this to both accepted and redacted duplicate requests so
// retrying after a lost response cannot disclose an existing account.
// Never retain a password or use the receipt to start an account/session.
function applicationReceipt(input: z.infer<typeof join>) {
  return tokenHash(JSON.stringify(['application-v1', input.token, input.email, input.displayName, input.contact]));
}

type Identity = {
  guard: <T>(req: FastifyRequest, key: string, work: () => Promise<T>) => Promise<T>;
  hashPassword: (password: string) => Promise<string>;
  signIn: (reply: FastifyReply, member: StudioMember) => Promise<void>;
};

const root = '/api/showcase';
const publicRoutes = new Set([root, root + '/visit', root + '/plan', root + '/save', root + '/join']);
export function publicShowcase(route: string) { return publicRoutes.has(route); }

async function availability(tx: Tx, c: AppContainer) {
  const { offer, registration } = await storefrontStatus(tx, c);
  if (!offer) throw new ConflictError('Standard pricing is temporarily unavailable. Please check back later.');
  return { offer, open: registration.hold === null };
}

async function catalogue(tx: Tx, c: AppContainer) {
  const { env } = c;
  const { offer, open } = await availability(tx, c);
  return { ...(accountMail(env) && { accountMail: true }), name: env.STUDIO_NAME, mode: env.STUDIO_STOREFRONT, open,
    remaining: open ? await planCapacity(tx, env, c.connectivity.current().storage) : 0, offer };
}

export function prospectKit(config: z.infer<typeof channelConfig>) {
  return { name: config.name, audience: config.niche, look: config.look, voice: config.voice, tone: '', color: '#087867' };
}

async function editable(tx: Tx, raw: string) {
  const key = tokenHash(raw);
  await tx.$queryRaw`SELECT id FROM studio_prospects WHERE token_hash = ${key} FOR UPDATE`;
  const row = await tx.studioProspect.findUnique({ where: { tokenHash: key } });
  if (!row || row.memberId || row.inviteId || !['visited', 'configured', 'saved'].includes(row.status) ||
      +row.createdAt < Date.now() - visitLifetime) throw new ConflictError('Start a fresh visit to continue. Sign in if you already joined.');
  return row;
}

export async function claimProspect(tx: Tx, row: StudioProspect, member: StudioMember) {
  const config = channelConfig.parse(row.config);
  await tx.studioMember.update({ where: { id: member.id }, data: { brandKit: prospectKit(config) } });
  await tx.studioProspect.update({ where: { id: row.id }, data: {
    memberId: member.id, status: 'joined', joinedAt: new Date(), inviteId: null, email: member.email, displayName: member.name,
  } });
}

export function registerShowcase(app: FastifyInstance, c: AppContainer, auth: Identity) {
  const { db, env } = c;
  if (!plansEnabled(env)) return;
  // Public writes share the studio's bounded IP guard, have small bodies, and
  // can only modify an unclaimed plan via its high-entropy visit capability.
  const small = { bodyLimit: 4096 };
  app.get(root, () => db.$transaction(tx => catalogue(tx, c), { isolationLevel: 'RepeatableRead' }));
  app.post(root + '/visit', small, req => {
    const input = visit.parse(req.body);
    return auth.guard(req, 'visit:' + req.ip, async () => {
      const raw = randomBytes(32).toString('base64url');
      await db.studioProspect.create({ data: { ...input, tokenHash: tokenHash(raw) } });
      return { token: raw };
    });
  });
  app.post(root + '/plan', small, req => {
    const { token, config } = plan.parse(req.body);
    return auth.guard(req, token, () => db.$transaction(async tx => {
      const row = await editable(tx, token);
      await tx.studioProspect.update({ where: { id: row.id }, data: {
        config, niche: config.niche, configuredAt: row.configuredAt ?? new Date(), status: row.contact ? 'saved' : 'configured',
      } });
      return { ok: true };
    }));
  });
  app.post(root + '/save', small, req => {
    const { token, email, contact } = save.parse(req.body);
    return auth.guard(req, token, () => db.$transaction(async tx => {
      const row = await editable(tx, token);
      if (!row.config) throw new ConflictError('Plan your channel first.');
      await tx.studioProspect.update({ where: { id: row.id }, data: {
        email: contact ? email : null, contact, status: contact ? 'saved' : 'configured',
      } });
      return { ok: true };
    }));
  });
  app.post(root + '/join', small, (req, reply) => {
    const input = join.parse(req.body);
    return auth.guard(req, input.email, async () => {
      // Hash outside the transaction. The admission decision is rechecked
      // under the same team lock as invitation creation and acceptance.
      const passwordHash = input.password && env.STUDIO_STOREFRONT === 'open' ? await auth.hashPassword(input.password) : null;
      const member = await db.$transaction(async tx => {
        await tx.$executeRaw`LOCK TABLE studio_members IN SHARE ROW EXCLUSIVE MODE`;
        const receipt = applicationReceipt(input);
        const replay = await tx.studioProspect.findUnique({ where: { tokenHash: receipt }, select: { createdAt: true } });
        if (replay && +replay.createdAt >= Date.now() - visitLifetime) return null;
        const row = await editable(tx, input.token);
        if (!row.config) throw new ConflictError('Plan your channel first.');
        const data = { email: input.email, contact: input.contact, displayName: input.displayName, appliedAt: new Date() };
        // Serialize the final channel decision with order acceptance and personal reservations.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-capacity', 0))`;
        await tx.$queryRaw`SELECT slot FROM studio_binding WHERE slot = 1 FOR SHARE`;
        const admit = env.STUDIO_STOREFRONT === 'open' && (await availability(tx, c)).open;
        const existing = await tx.studioMember.findUnique({ where: { email: input.email } });
        // A stale client link must not block a fresh application until the
        // next daily sweep. A pending application or staff address stays protected.
        const invite = await tx.studioInvite.findFirst({ where: { email: input.email,
          OR: [{ role: { not: 'CLIENT' } }, { expiresAt: { gt: new Date() } }] } });
        const waiting = await tx.studioProspect.findFirst({ where: { email: input.email, status: { in: ['invited', 'waitlisted'] } } });
        if (!admit) {
          // Give an identical response for duplicate applications. Never let
          // someone replace an existing invitation or change its recipient.
          await tx.studioProspect.update({ where: { id: row.id }, data: {
            ...(existing || invite || waiting ? archived : { ...data, status: 'waitlisted' }), tokenHash: receipt,
          } });
          return null;
        }
        if (!passwordHash) throw new DomainError('Choose a password with at least twelve characters.', 400, 'PASSWORD_REQUIRED');
        if (existing || invite || waiting) throw new ConflictError('Use your existing sign-in or invitation, or contact the studio.');
        const client = await tx.studioMember.create({ data: { name: input.displayName, email: input.email, role: 'CLIENT', passwordHash, verificationPending: accountMail(env) } });
        await queueAccess(tx, env, 'verify', client);
        const applied = await tx.studioProspect.update({ where: { id: row.id }, data });
        await claimProspect(tx, applied, client);
        return client;
      });
      if (!member) return { status: 'waitlisted' };
      await auth.signIn(reply, member);
      return { status: 'joined' };
    });
  });
}

export const archived = { status: 'archived', email: null, displayName: null, contact: false, inviteId: null,
  config: Prisma.DbNull, niche: null, referral: '' };

/** Remove unattended drafts and expire old beta applications. No mail is sent. */
export async function expireProspects(c: AppContainer) {
  const day = 86400_000;
  const applicationCutoff = new Date(Date.now() - 30 * day);
  const stale = [{ status: { in: ['visited','configured'] }, updatedAt: { lt: new Date(Date.now() - day) } },
    { status: { in: ['saved', 'waitlisted', 'invited'] }, updatedAt: { lt: applicationCutoff } }];
  await c.db.$transaction(async tx => {
    // Match the lock used by admission, invitation rotation and acceptance.
    // Stale applications lose the link along with their identifying details.
    await tx.$executeRaw`LOCK TABLE studio_members IN SHARE ROW EXCLUSIVE MODE`;
    await tx.$executeRaw`
      DELETE FROM studio_invites i
      WHERE i.role = 'CLIENT' AND (i.expires_at <= clock_timestamp() OR EXISTS (
        SELECT 1 FROM studio_prospects p WHERE p.invite_id = i.id AND p.email = i.email
          AND p.status = 'invited' AND p.member_id IS NULL AND p.updated_at < ${applicationCutoff}
      ))`;
    await tx.studioProspect.updateMany({ where: { memberId: null, OR: stale }, data: archived });
    // Preserve updated_at so an expired or missing link cannot extend the
    // lifetime of a saved application. Also repair older orphaned records.
    await tx.$executeRaw`
      UPDATE studio_prospects p SET status = 'waitlisted', invite_id = NULL
      WHERE p.status = 'invited' AND p.member_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM studio_invites i WHERE i.id = p.invite_id AND i.email = p.email AND i.role = 'CLIENT'
      )`;
  });
  await c.db.studioProspect.deleteMany({ where: { status: 'archived', updatedAt: { lt: new Date(Date.now() - 90 * day) } } });
}
