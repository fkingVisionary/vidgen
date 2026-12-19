import { randomBytes } from 'node:crypto';
import { Prisma, type StudioMember, type StudioProspect, type Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import { productionFull } from './order-schedule.ts';
import { catalogueOffer } from './order-create.ts';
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

type Identity = {
  guard: <T>(req: FastifyRequest, key: string, work: () => Promise<T>) => Promise<T>;
  hashPassword: (password: string) => Promise<string>;
  signIn: (reply: FastifyReply, member: StudioMember) => Promise<void>;
};

const root = '/api/showcase';
const publicRoutes = new Set([root, root + '/visit', root + '/plan', root + '/save', root + '/join']);
export function publicShowcase(route: string) { return publicRoutes.has(route); }

async function accepting(tx: Tx) {
  const studio = await tx.studioBinding.findUnique({ where: { slot: 1 } });
  return !!studio && !studio.safetyStopId && studio.kind === 'customer' && studio.fulfillmentMode === 'rehearsal' && studio.billingMode === 'sandbox' &&
    !studio.intakeClosed && !studio.productionPaused && !!await tx.studioMember.count({ where: { role: 'OWNER', active: true } });
}
async function catalogue(tx: Tx, c: AppContainer) {
  const env = c.env;
  const offer = await catalogueOffer(tx, env);
  if (!offer) throw new ConflictError('Standard pricing is temporarily unavailable. Please check back later.');
  const [{ at }] = await tx.$queryRaw<[{ at: Date }]>`SELECT clock_timestamp() AS at`;
  const open = await accepting(tx) && !await productionFull(tx, env, at);
  return { name: env.STUDIO_NAME, mode: env.STUDIO_STOREFRONT, open, remaining: open ? await planCapacity(tx, env) : 0, offer };
}

export function prospectKit(config: z.infer<typeof channelConfig>) {
  return { name: config.name, audience: config.niche, look: config.look, voice: config.voice, tone: '', color: '#087867' };
}

async function editable(tx: Tx, raw: string) {
  const key = tokenHash(raw);
  await tx.$queryRaw`SELECT id FROM studio_prospects WHERE token_hash = ${key} FOR UPDATE`;
  const row = await tx.studioProspect.findUnique({ where: { tokenHash: key } });
  if (!row || row.memberId || row.inviteId || !['visited', 'configured', 'saved'].includes(row.status) ||
      +row.createdAt < Date.now() - 24 * 3600_000) throw new ConflictError('Start a fresh visit to continue. Sign in if you already joined.');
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
  app.get(root, () => db.$transaction(tx => catalogue(tx, c)));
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
        const row = await editable(tx, input.token);
        if (!row.config) throw new ConflictError('Plan your channel first.');
        const data = { email: input.email, contact: input.contact, displayName: input.displayName, appliedAt: new Date() };
        // Serialize the final channel decision with order acceptance and personal reservations.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-capacity', 0))`;
        await tx.$queryRaw`SELECT slot FROM studio_binding WHERE slot = 1 FOR SHARE`;
        const admit = env.STUDIO_STOREFRONT === 'open' && (await catalogue(tx, c)).open;
        const existing = await tx.studioMember.findUnique({ where: { email: input.email } });
        const invite = await tx.studioInvite.findUnique({ where: { email: input.email } });
        const waiting = await tx.studioProspect.findFirst({ where: { email: input.email, status: { in: ['invited', 'waitlisted'] } } });
        if (!admit) {
          // Give an identical response for duplicate applications. Never let
          // someone replace an existing invitation or change its recipient.
          await tx.studioProspect.update({ where: { id: row.id }, data:
            existing || invite || waiting ? archived : { ...data, status: 'waitlisted' } });
          return null;
        }
        if (!passwordHash) throw new DomainError('Choose a password with at least twelve characters.', 400, 'PASSWORD_REQUIRED');
        if (existing || invite || waiting) throw new ConflictError('Use your existing sign-in or invitation, or contact the studio.');
        const client = await tx.studioMember.create({ data: { name: input.displayName, email: input.email, role: 'CLIENT', passwordHash } });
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
  const stale = [{ status: { in: ['visited','configured'] }, updatedAt: { lt: new Date(Date.now() - day) } },
    { status: { in: ['saved', 'waitlisted', 'invited'] }, updatedAt: { lt: new Date(Date.now() - 30 * day) } }];
  await c.db.studioProspect.updateMany({ where: { memberId: null, OR: stale }, data: archived });
  await c.db.studioProspect.deleteMany({ where: { status: 'archived', updatedAt: { lt: new Date(Date.now() - 90 * day) } } });
}
