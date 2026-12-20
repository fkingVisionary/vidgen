import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { StudioMember, Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { claimProspect, publicShowcase, registerShowcase } from './studio-showcase.ts';
import { registerBasicAuth } from './auth.ts';
import type { AppContainer } from './container.ts';
import { publicAccess, registerAccess } from './studio-access.ts';
import { accountMail, queueAccess, queueInvitation } from './studio-mail.ts';
import { requireClientPlace } from './studio-registration.ts';
import { inviteLifetime, tokenHash } from './studio-binding.ts';

const Role = z.enum(['OWNER', 'PRODUCER', 'REVIEWER', 'CLIENT']);
const Email = z.email().max(254).toLowerCase();
const Password = z.string().min(12).max(128);
const Login = z.strictObject({ email: Email, password: Password });
const Accept = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/), name: z.string().trim().min(1).max(80), password: Password });
const Invite = z.strictObject({ email: Email, role: Role });
const Change = z.strictObject({ role: Role.optional(), active: z.boolean().optional() }).refine(x => Object.keys(x).length > 0);
const Id = z.object({ id: z.uuid().toLowerCase() });
const Member = z.object({ emailVerified: z.boolean().optional(), id: z.uuid(), email: Email, name: z.string(), role: Role });
type Member = z.infer<typeof Member>;
type Request = FastifyRequest & { studioUser?: Member; actor?: string };
export const studioUser = (req: FastifyRequest) => (req as Request).studioUser ?? null;
const token = () => randomBytes(32).toString('base64url');
const maxAge = 12 * 3600;
const denied = () => new DomainError('Your account cannot perform this action.', 403, 'FORBIDDEN');

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key)));
}
async function hashPassword(password: string) {
  const salt = token();
  return ['scrypt-v1', salt, (await derive(password, salt)).toString('base64url')].join('.');
}
async function verify(password: string, member: StudioMember | null) {
  const [version, salt, saved] = member?.passwordHash.split('.') ?? [];
  const actual = await derive(password, salt ?? token());
  const expected = saved ? Buffer.from(saved, 'base64url') : Buffer.alloc(actual.length);
  return version === 'scrypt-v1' && actual.length === expected.length && timingSafeEqual(actual, expected) && member?.active;
}

/** Bound both CPU/memory and the per-process throttle map. Never keep raw addresses or emails as keys. */
function loginGuard() {
  const attempts = new Map<string, { until: number; count: number }>();
  let pending = 0;
  return async <T>(req: FastifyRequest, identity: string, work: () => Promise<T>) => {
    const now = Date.now();
    const busy = () => new DomainError('Please wait before trying again.', 429, 'RATE_LIMITED');
    if (pending >= 3) throw busy();
    for (const [value, max] of [[req.ip, 40], [identity, 10]] as const) {
      const key = tokenHash(value);
      let entry = attempts.get(key);
      if (!entry || entry.until <= now) {
        if (attempts.size >= 4000) {
          for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
          if (attempts.size >= 4000) throw busy();
        }
        entry = { until: now + 5 * 60_000, count: 0 };
        attempts.set(key, entry);
      }
      if (++entry.count > max) throw busy();
    }
    pending++;
    try { return await work(); } finally { pending--; }
  };
}

const sensitiveGuard = loginGuard();

/** Repeat authentication for sensitive self-service actions without creating a second session. */
export async function confirmStudioPassword(c: AppContainer, req: FastifyRequest, password: string) {
  const user = studioUser(req);
  if (!user) throw denied();
  await sensitiveGuard(req, user.id, async () => {
    const member = await c.db.studioMember.findUnique({ where: { id: user.id } });
    if (!await verify(Password.parse(password), member)) throw new DomainError('Check your password and try again.', 403, 'PASSWORD_REQUIRED');
  });
}

// Use Fastify's matched route patterns, never a client-supplied path or role.
function canAccess(role: Member['role'], method: string, route: string) {
  if (role === 'OWNER') return true;
  if (route === '/api/billing' || route.startsWith('/api/billing/')) return role === 'CLIENT';
  if (role === 'CLIENT') return route === '/api/studio/logout';
  if (route === '/api/studio/logout' || route === '/api/studio/reviews' || route.startsWith('/api/studio/reviews/')) return true;
  if (role === 'REVIEWER') return false;
  if (route.startsWith('/api/studio/')) return route === '/api/studio/operations';
  if (/^\/api\/(ops\/|oauth\/|animation\/(model-trial|look-bench))/.test(route)) return false;
  if (route.endsWith('/youtube/connect')) return false;
  if (method === 'GET' || method === 'HEAD') return true;
  return !['/connection', '/publish', '/final', '/cap', '/autonomy'].some(s => route.endsWith(s));
}

export async function studioAuth(app: FastifyInstance, c: AppContainer) {
  const { db, env } = c;
  const mail = accountMail(env);
  const workspace = { ...(mail && { accountMail: true }), id: env.STUDIO_ID, name: env.STUDIO_NAME, kind: env.STUDIO_KIND, billing: env.STUDIO_BILLING,
    ...(env.STUDIO_STOREFRONT !== 'closed' && { storefront: env.STUDIO_STOREFRONT }) };
  const mode = env.STUDIO_AUTH;
  const root = '/api/studio';
  if (mode === 'legacy') {
    registerBasicAuth(app, env.DASHBOARD_USER, env.DASHBOARD_PASSWORD);
    app.get(root + '/session', async () => ({ mode, workspace, user: null }));
    return;
  }
  const secure = env.NODE_ENV === 'production';
  const cookieName = secure ? '__Host-studio' : 'studio';
  const cookie = (value: string, seconds: number) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
  const sessionToken = (req: FastifyRequest) => req.headers.cookie?.split(';').map(k => k.trim()).find(k => k.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const guard = loginGuard();
  function identity(row: Pick<StudioMember, 'id' | 'role' | 'name' | 'email' | 'emailVerifiedAt'>) {
    return Member.parse({ ...row, ...(mail && row.role === 'CLIENT' && { emailVerified: !!row.emailVerifiedAt }) });
  }
  const sessionView = (user: Member | null) => ({ mode, workspace, user });
  app.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url;
    if (!route?.startsWith('/api/')) return;
    reply.header('cache-control', 'private, no-store');
    // The only cookie-free payment endpoint authenticates the exact raw body in its own handler.
    if (env.STUDIO_BILLING === 'stripe_test' && route === '/api/billing/stripe/webhook' && req.method === 'POST') return;
    if (!['GET', 'HEAD'].includes(req.method) && (req.headers['x-studio-action'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site')) throw denied();
    if (route === root + '/login' || route === root + '/accept') return;
    const raw = sessionToken(req);
    const session = raw ? await db.studioSession.findUnique({
      where: { tokenHash: tokenHash(raw) },
      select: { expiresAt: true, member: { select: { id: true, name: true, email: true, role: true, active: true, emailVerifiedAt: true, verificationPending: true } } },
    }) : null;
    if (env.STUDIO_STOREFRONT !== 'closed' && publicShowcase(route)) {
      if (session?.member.active && session.expiresAt.getTime() > Date.now()) throw new ConflictError('Sign out before starting another account.');
      return;
    }
    if (session?.member.active && session.expiresAt.getTime() > Date.now()) {
      const user = identity(session.member);
      if (user.role === 'CLIENT' && (session.member.verificationPending || (mail && !user.emailVerified))
          && route !== root + '/logout' && !(mail && (route === root + '/session' || publicAccess(route) || route === root + '/access/resend'))) {
        throw new DomainError('Confirm your email before continuing.', 403, 'EMAIL_REQUIRED');
      }
      const expected = req.headers['x-studio-member'];
      if (route.startsWith('/api/billing') && expected !== undefined && expected !== user.id) {
        return reply.code(401).send({ error: 'SESSION_CHANGED', message: 'Your studio account changed. Refresh and try again.' });
      }
      if (user.role === 'CLIENT' && env.STUDIO_BILLING === 'off' && route !== root + '/logout') {
        if (route === root + '/session' || route === '/api/health') return;
        throw denied();
      }
      (req as Request).studioUser = user;
      (req as Request).actor = 'member:' + user.id;
      if (mail && (publicAccess(route) || route === root + '/access/resend')) return;
      if (route !== '/api/health' && route !== root + '/session' && !canAccess(user.role, req.method, route)) throw denied();
    } else if (!(mail && publicAccess(route)) && route !== '/api/health' && route !== root + '/session' && route !== root + '/logout') {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: 'Sign in to this studio.' });
    }
  });
  // Some older routes accept both everyday production commands and owner decisions.
  // Authorise the parsed request before those handlers run.
  app.addHook('preHandler', async req => {
    if (studioUser(req)?.role !== 'PRODUCER' || req.method === 'GET' || req.method === 'HEAD') return;
    const route = req.routeOptions.url;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if ((route === '/api/channels/:ref/status' && body.restoreLevel)
      || (route === '/api/channels/:ref/episodes/pitch' && body.capUsd !== undefined)
      || (route === '/api/episodes/:id/resume' && body.action === 'GRANT')
      || (route === '/api/projects/:id/approvals' && body.gate === 'FINAL_VIDEO')
      || (route === '/api/projects/:id/jobs' && body.type === 'PUBLISH')) throw denied();
    if (route === '/api/jobs/:id/retry') {
      const id = Id.parse(req.params).id;
      if ((await db.job.findUnique({ where: { id }, select: { type: true } }))?.type === 'PUBLISH') throw denied();
    }
  });
  // Ensure the media helper's cache policy cannot outlive membership on a shared device.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.routeOptions.url?.startsWith('/api/')) reply.header('cache-control', 'private, no-store');
    return payload;
  });
  async function start(reply: FastifyReply, authenticated: StudioMember) {
    const raw = token();
    const user = await db.$transaction(async tx => {
      // A password replacement may have committed during the scrypt check.
      // Serialize issuance with revocation and compare the credential again.
      await tx.$queryRaw`SELECT id FROM studio_members WHERE id = ${authenticated.id}::uuid FOR UPDATE`;
      const current = await tx.studioMember.findUnique({ where: { id: authenticated.id } });
      if (!current?.active || current.passwordHash !== authenticated.passwordHash || current.role !== authenticated.role ||
          (current.verificationPending && !mail)) throw denied();
      // On first login after enabling mail, send an existing customer a
      // verification link. Repeated logins leave the current link valid.
      if (mail && current.role === 'CLIENT' && !current.emailVerifiedAt && !await tx.studioMail.count({
        where: { kind: 'verify', targetId: current.id, expiresAt: { gt: new Date() } },
      })) await queueAccess(tx, env, 'verify', current);
      await tx.studioSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
      await tx.studioSession.create({ data: { memberId: current.id, tokenHash: tokenHash(raw), expiresAt: new Date(Date.now() + maxAge * 1000) } });
      return identity(current);
    });
    reply.header('set-cookie', cookie(raw, maxAge));
    return sessionView(user);
  }
  if (mail) registerAccess(app, c, { guard: loginGuard(), hashPassword, user: studioUser });
  registerShowcase(app, c, { guard: loginGuard(), hashPassword,
    signIn: async (reply, user) => { await start(reply, user); } });
  app.get(root + '/session', async req => sessionView(studioUser(req)));
  app.post(root + '/login', async (req, reply) => {
    const input = Login.parse(req.body);
    return guard(req, input.email, async () => {
      const member = await db.studioMember.findUnique({ where: { email: input.email } });
      if (!await verify(input.password, member)) throw new DomainError('Email or password is incorrect.', 401, 'INVALID_LOGIN');
      if (!member || (member.role === 'CLIENT' && env.STUDIO_BILLING === 'off')) throw denied();
      return start(reply, member);
    });
  });
  app.post(root + '/logout', async (req, reply) => {
    const raw = sessionToken(req);
    if (raw) await db.studioSession.deleteMany({ where: { tokenHash: tokenHash(raw) } });
    return reply.header('set-cookie', cookie('', 0)).code(204).send();
  });
  app.post(root + '/accept', async (req, reply) => {
    const input = Accept.parse(req.body);
    return guard(req, input.token, async () => {
      const passwordHash = await hashPassword(input.password);
      const { member, restoreSample } = await db.$transaction(async tx => {
        // Match the lock order used by teamChange when an owner replaces or revokes an invitation.
        await tx.$executeRaw`LOCK TABLE studio_members IN SHARE ROW EXCLUSIVE MODE`;
        const [invite] = await tx.$queryRaw<{ id: string; email: string; role: string }[]>`
          DELETE FROM studio_invites WHERE token_hash = ${tokenHash(input.token)} AND expires_at > clock_timestamp()
          RETURNING id, email, role`;
        if (invite?.role === 'CLIENT' && env.STUDIO_BILLING === 'off') throw denied();
        if (!invite) throw new ConflictError('This invitation is no longer valid. Ask the studio owner for a new link.');
        const client = await tx.studioMember.create({ data: { email: invite.email, role: invite.role, name: input.name, passwordHash, verificationPending: invite.role === 'CLIENT' && mail } });
        if (client.role === 'CLIENT') {
          await queueAccess(tx, env, 'verify', client);
          const row = await tx.studioProspect.findUnique({ where: { inviteId: invite.id } });
          if (row?.status === 'invited' && row.email === client.email) {
            await claimProspect(tx, row, client);
            return { member: client, restoreSample: true };
          }
        }
        return { member: client, restoreSample: false };
      });
      const session = await start(reply, member);
      return restoreSample && workspace.storefront ? { ...session, restoreSample: true } : session;
    });
  });
  app.get(root + '/team', async () => {
    const [members, invites] = await Promise.all([
      db.studioMember.findMany({ where: { OR: [{ billingProfile: null }, { billingProfile: { closedAt: null } }] }, select: { id: true, email: true, name: true, role: true, active: true }, orderBy: { createdAt: 'asc' } }),
      db.studioInvite.findMany({ where: { expiresAt: { gt: new Date() } }, select: { id: true, email: true, role: true, expiresAt: true }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { members, invites };
  });
  // Serialize team changes and recheck ownership after waiting for another administrator.
  const teamChange = async <T>(req: FastifyRequest, fn: (tx: Tx, actor: string) => Promise<T>) => db.$transaction(async tx => {
    await tx.$executeRaw`LOCK TABLE studio_members IN SHARE ROW EXCLUSIVE MODE`;
    const actor = studioUser(req);
    if (!actor || !await tx.studioMember.count({ where: { id: actor.id, role: 'OWNER', active: true } })) throw denied();
    return fn(tx, actor.id);
  });
  app.post(root + '/invites', async req => {
    const input = Invite.parse(req.body);
    if (input.role === 'CLIENT' && env.STUDIO_BILLING === 'off') throw denied();
    return teamChange(req, async (tx, actor) => {
      if (await tx.studioMember.count({ where: { email: input.email } })) throw new ConflictError('That email already belongs to this team.');
      if (input.role === 'CLIENT') await requireClientPlace(tx, env, input.email);
      const raw = token();
      const data = { ...input, invitedBy: actor, tokenHash: tokenHash(raw), expiresAt: new Date(Date.now() + inviteLifetime) };
      // Replacing an invitation through Team detaches the original application.
      await tx.studioProspect.updateMany({ where: { email: input.email, status: 'invited' }, data: { status: 'waitlisted', inviteId: null } });
      const invite = await tx.studioInvite.upsert({ where: { email: input.email }, create: data, update: data });
      if (input.role !== 'CLIENT' || !mail) return { token: raw };
      const link = await queueInvitation(tx, env, invite.id, input.email);
      await tx.studioInvite.update({ where: { id: invite.id }, data: { tokenHash: tokenHash(link) } });
      return { token: link, emailQueued: true };
    });
  });
  app.delete(root + '/invites/:id', async (req, reply) => {
    const { id } = Id.parse(req.params);
    await teamChange(req, async tx => {
      await tx.studioInvite.deleteMany({ where: { id } });
      await tx.studioProspect.updateMany({ where: { inviteId: id, status: 'invited' },
        data: { inviteId: null, status: 'waitlisted' } });
    });
    return reply.code(204).send();
  });
  app.patch(root + '/members/:id', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const patch = Change.parse(req.body);
    await teamChange(req, async (tx, actor) => {
      if (id === actor) throw new ConflictError('Another owner must change your own access.');
      const member = await tx.studioMember.findUnique({ where: { id } });
      if (!member) throw new DomainError('No such member.', 404, 'NOT_FOUND');
      if (patch.role && patch.role !== member.role && (member.role === 'CLIENT' || patch.role === 'CLIENT')) {
        throw new ConflictError('Client accounts are separate from staff accounts. Invite a new email instead.');
      }
      if (member.role === 'CLIENT' && (await tx.billingProfile.findUnique({ where: { memberId: id } }))?.closedAt) throw denied();
      if ((patch.active ?? member.active) === member.active && (patch.role ?? member.role) === member.role) return;
      await tx.studioMember.update({ where: { id }, data: patch });
      await tx.studioSession.deleteMany({ where: { memberId: id } });
      await tx.studioMail.deleteMany({ where: { targetId: id, kind: { in: ['verify', 'reset'] } } });
      // Return affected applications to Access in the same transaction as
      // revoking the issuer. Keep the original application retention date.
      await tx.$executeRaw`
        UPDATE studio_prospects p SET status = 'waitlisted', invite_id = NULL
        FROM studio_invites i WHERE i.id = p.invite_id AND i.invited_by = ${id}
          AND i.role = 'CLIENT' AND p.status = 'invited' AND p.member_id IS NULL`;
      await tx.studioInvite.deleteMany({ where: { invitedBy: id } });
      await tx.studioReview.updateMany({ where: { reviewerId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      req.log.info({ actor, memberId: id, role: patch.role, active: patch.active }, 'studio access changed');
    });
    return reply.code(204).send();
  });
}
