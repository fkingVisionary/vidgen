import type { Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import { tokenHash } from './studio-binding.ts';
import { mailToken, queueAccess } from './studio-mail.ts';
import { requireActivationPlace } from './studio-registration.ts';

const root = '/api/studio/access/';
const email = z.strictObject({ email: z.email().max(254).toLowerCase() });
const complete = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), password: z.string().min(12).max(128) });
const invalid = () => new ConflictError('This link is invalid or expired. Request another one from the sign-in page.');
const small = { bodyLimit: 2048 };
const publicRoutes = new Set([root + 'forgot', root + 'verify', root + 'reset']);
export const publicAccess = (route: string) => publicRoutes.has(route);

type Identity = {
  user: (req: FastifyRequest) => { id: string; role: string } | null;
  guard: <T>(req: FastifyRequest, key: string, work: () => Promise<T>) => Promise<T>;
  hashPassword: (password: string) => Promise<string>;
};

async function lockedClient(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM studio_members WHERE id = ${id}::uuid FOR UPDATE`;
  const member = await tx.studioMember.findUnique({ where: { id }, select: {
    id: true, email: true, role: true, active: true, emailVerifiedAt: true, verificationPending: true, createdAt: true,
    billingProfile: { select: { closedAt: true, closingAt: true } },
  } });
  return member?.role === 'CLIENT' && member.active && !member.billingProfile?.closedAt && !member.billingProfile?.closingAt ? member : null;
}

export function registerAccess(app: FastifyInstance, c: AppContainer, auth: Identity) {
  app.post(root + 'forgot', small, async req => {
    const input = email.parse(req.body);
    return auth.guard(req, input.email, async () => {
      // Lookup by the submitted address only. Neither the HTTP response nor
      // the rate limiter reveals account, staff or delivery status.
      await c.db.$transaction(async tx => {
        const found = await tx.studioMember.findUnique({ where: { email: input.email }, select: { id: true } });
        if (!found) return;
        const member = await lockedClient(tx, found.id);
        if (member?.email === input.email) await queueAccess(tx, c.env, 'reset', member);
      });
      return { ok: true };
    });
  });
  app.post(root + 'resend', small, async req => {
    z.strictObject({}).parse(req.body);
    const user = auth.user(req);
    if (user?.role !== 'CLIENT') throw new DomainError('Sign in as a client to request another link.', 403, 'FORBIDDEN');
    return auth.guard(req, user.id, async () => {
      await c.db.$transaction(async tx => {
        const member = await lockedClient(tx, user.id);
        if (member && !member.emailVerifiedAt) await queueAccess(tx, c.env, 'verify', member);
      });
      return { ok: true };
    });
  });
  for (const kind of ['verify', 'reset'] as const) {
    app.post(root + kind, small, async req => {
      const input = complete.parse(req.body);
      const key = tokenHash(input.token);
      return auth.guard(req, key, async () => {
        const actor = auth.user(req);
        const link = await c.db.studioMail.findUnique({ where: { tokenHash: key } });
        if (!link || link.kind !== kind || (actor && (actor.role !== 'CLIENT' || actor.id !== link.targetId))) throw invalid();
        const passwordHash = await auth.hashPassword(input.password);
        await c.db.$transaction(async tx => {
          await tx.$executeRaw`LOCK TABLE studio_members IN SHARE ROW EXCLUSIVE MODE`;
          const member = await lockedClient(tx, link.targetId);
          if (!member || (kind === 'verify' && member.emailVerifiedAt) ||
            tokenHash(mailToken(c.env, link, member.email)) !== key) throw invalid();
          // Recheck after waiting for other resends, password changes and
          // login attempts. Only one request can consume this capability.
          const consumed = await tx.$executeRaw`DELETE FROM studio_mail WHERE id = ${link.id}::uuid
            AND token_hash = ${key} AND kind = ${kind} AND expires_at > clock_timestamp()`;
          if (consumed !== 1) throw invalid();
          if (member.verificationPending) await requireActivationPlace(tx, member.createdAt);
          await tx.studioMember.update({ where: { id: member.id }, data: {
            passwordHash, emailVerifiedAt: member.emailVerifiedAt ?? new Date(), verificationPending: false,
          } });
          await tx.studioMail.deleteMany({ where: { targetId: member.id, kind: { in: ['reset', 'verify'] } } });
          await tx.studioSession.deleteMany({ where: { memberId: member.id } });
        });
        return { ok: true };
      });
    });
  }
}
