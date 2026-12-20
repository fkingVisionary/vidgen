import { randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';
import { flushStudioMail, queueDelivery } from './studio-mail.ts';
import type { StudioMessage } from './studio-mail-transport.ts';

const db = useTestDatabase();
const studio = '/api/studio/';
const access = studio + 'access/';
const prospects = '/api/billing/prospects';
const email = 'reader@example.test';
const initial = 'temporary-test-phrase';
const password = 'chosen-from-my-inbox';
const replacement = 'replacement-test-phrase';
const owner = randomUUID();
const ownerCookie = 'studio=' + owner;
const mail = {
  STUDIO_PUBLIC_URL: 'https://studio.example.test', STUDIO_MAIL_FROM: 'test@example.test',
  STUDIO_MAIL_API_KEY: 're_testOnlyExampleKey', STUDIO_MAIL_LINK_SECRET: 'x'.repeat(48),
};
const sandbox = {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-identity-build',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'access-test', STUDIO_BILLING: 'sandbox',
  STUDIO_BOOTSTRAP_EMAIL: 'setup@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(), STUDIO_STOREFRONT: 'open',
  STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Paper', episodeMinutes: 2, sampleCents: 550, episodeCents: 4500, revisionLimit: 1, deliveryDays: 2 }),
  STUDIO_FULFILLMENT: 'rehearsal', STUDIO_COST_PER_MINUTE_CENTS: '400', STUDIO_CALL_CAP_CENTS: '1000',
  STUDIO_ORDER_CAP_CENTS: '2000', STUDIO_MONTHLY_CAP_CENTS: '18000', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
};

let c: AppContainer;
let app: FastifyInstance;
async function setup(mode: 'open' | 'beta' | 'no-mail' = 'open') {
  const env = parseEnv({ ...sandbox, ...(mode === 'no-mail' ? {} : { ...mail, STUDIO_STOREFRONT: mode }) });
  await assertStudioBinding(db, env);
  await db.studioMember.create({ data: {
    id: owner, role: 'OWNER', name: 'Owner', email: 'owner@example.test', passwordHash: 'unused',
    sessions: { create: { tokenHash: tokenHash(owner), expiresAt: new Date(Date.now() + 3600_000) } },
  } });
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
  await app.ready();
}
afterEach(async () => { await app?.close(); await c?.close(); });

const call = (url: string, payload?: object, cookie = '') => app.inject({
  method: payload ? 'POST' : 'GET', url, ...(payload && { payload }),
  headers: { cookie, 'x-studio-action': '1', ...(cookie === ownerCookie && { 'x-studio-member': owner }) },
});
async function ok(...args: Parameters<typeof call>) {
  const res = await call(...args);
  expect(res.statusCode, res.body).toBe(200);
  return res;
}
function sessionCookie(res: Awaited<ReturnType<typeof ok>>) {
  expect(res.headers['set-cookie']).toBeTruthy();
  return String(res.headers['set-cookie']).split(';')[0]!;
}
async function join() {
  const { token } = (await ok('/api/showcase/visit', { source: '', campaign: '', segment: 'channels', referral: '' })).json();
  const config = { name: 'Coast', niche: 'Travel', topic: 'A trip by rail', look: 'paper', voice: 'warm', episodes: 1 };
  await ok('/api/showcase/plan', { token, config });
  return ok('/api/showcase/join', { token, email, displayName: 'Reader', contact: false, password: initial });
}
const forgot = (address = email) => ok(access + 'forgot', { email: address });
const member = () => db.studioMember.findUniqueOrThrow({ where: { email } });
async function drain() {
  const messages: StudioMessage[] = [];
  await flushStudioMail(c, async (_env, message) => { messages.push(message); });
  return messages;
}
async function link(kind: StudioMessage['kind']) {
  const messages = await drain();
  expect(messages).toEqual([expect.objectContaining({ kind, to: email, token: expect.stringMatching(/^[\w-]{43}$/) })]);
  return messages[0]!.token!;
}

describe('customer email access', () => {
  it('keeps unconfigured studios on the original login flow and rejects partial or untrusted mail settings', async () => {
    for (const override of [{ STUDIO_MAIL_LINK_SECRET: '' }, { STUDIO_MAIL_API_KEY: '' }, { STUDIO_MAIL_FROM: '' },
      { STUDIO_PUBLIC_URL: 'https://name:secret@example.test' }, { STUDIO_PUBLIC_URL: 'http://studio.example.test' },
      { STUDIO_PUBLIC_URL: 'https://studio.example.test/path' }, { STUDIO_STOREFRONT: 'closed' }]) {
      expect(() => parseEnv({ ...sandbox, ...mail, ...override })).toThrow();
    }
    await setup('no-mail');
    const cookie = sessionCookie(await join());
    expect((await ok(studio + 'session', undefined, cookie)).json().workspace.accountMail).not.toBe(true);
    await ok('/api/billing/onboarding', undefined, cookie);
    expect((await call(access + 'forgot', { email })).statusCode).not.toBe(200);
    expect(await db.studioMail.count()).toBe(0);
  });

  it('gates the new session, coalesces resends and verifies an address once with a fresh password', async () => {
    await setup();
    const joined = await join();
    const cookie = sessionCookie(joined);
    const session = await ok(studio + 'session', undefined, cookie);
    expect(session.json()).toMatchObject({ workspace: { accountMail: true }, user: { role: 'CLIENT', emailVerified: false } });
    expect((await call('/api/billing/onboarding', undefined, cookie)).statusCode).toBe(403);
    expect((await call('/api/billing/orders', undefined, cookie)).statusCode).toBe(403);
    expect((await call(access + 'resend', {})).statusCode).not.toBe(200);
    await ok(access + 'resend', {}, cookie);
    const token = await link('verify');
    const stored = await db.studioMail.findFirstOrThrow({ where: { kind: 'verify' } });
    for (const privateValue of [token, email, initial, mail.STUDIO_MAIL_LINK_SECRET]) {
      expect(JSON.stringify(stored)).not.toContain(privateValue);
    }
    expect(joined.body + session.body).not.toContain(token);
    expect(await drain()).toEqual([]);
    const body = { token, password };
    expect((await call(access + 'reset', body)).statusCode).toBe(409);
    expect((await call(access + 'verify', { token, password: 'too short' })).statusCode).toBe(400);
    expect((await call(access + 'verify', body, ownerCookie)).statusCode).toBe(409);
    const result = await ok(access + 'verify', body, cookie);
    expect(result.json()).toEqual({ ok: true });
    expect((await ok(studio + 'session', undefined, cookie)).json().user).toBeNull();
    expect((await call(access + 'verify', body)).statusCode).toBe(409);
    expect((await call(studio + 'login', { email, password: initial })).statusCode).toBe(401);
    const signedIn = await ok(studio + 'login', { email, password });
    expect(signedIn.json().user.emailVerified).toBe(true);
    const saved = await ok('/api/billing/onboarding', undefined, sessionCookie(signedIn));
    expect(saved.json().config.topic).toBe('A trip by rail');
    expect(await db.billingOrder.count()).toBe(0);
  });

  it('uses the same public recovery response for staff, unknown and client addresses, and revokes every old session', async () => {
    await setup();
    await join();
    await ok(access + 'verify', { token: await link('verify'), password });
    const one = sessionCookie(await ok(studio + 'login', { email, password }));
    const two = sessionCookie(await ok(studio + 'login', { email, password }));
    for (const address of ['owner@example.test', 'missing@example.test', email.toUpperCase(), email]) {
      const response = await forgot(address);
      expect(response.json()).toEqual({ ok: true });
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers['cache-control']).toContain('no-store');
    }
    const token = await link('reset');
    const input = { token, password: replacement };
    expect((await call(access + 'verify', input)).statusCode).toBe(409);
    const results = await Promise.all([call(access + 'reset', input), call(access + 'reset', input)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    for (const res of results) expect(res.headers['set-cookie']).toBeUndefined();
    for (const cookie of [one, two]) expect((await ok(studio + 'session', undefined, cookie)).json().user).toBeNull();
    expect((await ok(studio + 'session', undefined, ownerCookie)).json().user.role).toBe('OWNER');
    expect((await call(studio + 'login', { email, password })).statusCode).toBe(401);
    await ok(studio + 'login', { email, password: replacement });
  });

  it('frees abandoned places and rechecks both activation routes under the client limit', async () => {
    await setup();
    const capacity = (limit: number, paused = false) => db.studioBinding.update({
      where: { slot: 1 }, data: { registrationLimit: limit, registrationPaused: paused },
    });
    const remaining = async () => (await ok(prospects, undefined, ownerCookie)).json().registration.remaining;
    await capacity(1);
    await join();
    expect(await remaining()).toBe(0);
    await db.studioMember.update({ where: { email }, data: { createdAt: new Date(0) } });
    expect(await remaining()).toBe(1);
    const verify = await link('verify');
    await forgot();
    const reset = await link('reset');
    await db.studioMember.create({ data: {
      role: 'CLIENT', name: 'Other', email: 'other@example.test', passwordHash: 'unused', emailVerifiedAt: new Date(),
    } });
    for (const [action, token] of [['reset', reset], ['verify', verify]]) {
      const blocked = await call(access + action, { token, password });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error).toBe('PLACE_EXPIRED');
    }
    await capacity(2, true);
    expect((await call(access + 'verify', { token: verify, password })).statusCode).toBe(409);
    expect((await member()).verificationPending).toBe(true);
    await capacity(2);
    await ok(access + 'verify', { token: verify, password });
    expect((await member()).verificationPending).toBe(false);
    expect(await remaining()).toBe(0);
    expect(await db.billingReceipt.count()).toBe(0);
  });

  it('enrols an existing client once without rotating a current verification link on login', async () => {
    await setup();
    await join();
    await db.studioMember.update({ where: { email }, data: { verificationPending: false, createdAt: new Date(0) } });
    await db.studioMail.deleteMany();
    await db.studioBinding.update({ where: { slot: 1 }, data: { registrationLimit: 1, registrationPaused: true } });
    await ok(studio + 'login', { email, password: initial });
    const token = await link('verify');
    await db.studioMail.updateMany({ data: { createdAt: new Date(0) } });
    await ok(studio + 'login', { email, password: initial });
    expect(await drain()).toEqual([]);
    await ok(access + 'verify', { token, password });
  });

  it('reports delayed and exhausted deliveries only to the owner and retires expired messages', async () => {
    await setup();
    const cookie = sessionCookie(await join());
    const status = async () => (await ok(prospects, undefined, ownerCookie)).json().mailQueue;
    expect(await status()).toEqual({ pending: 1, delayed: 0, unconfirmed: 0 });
    expect((await call(prospects, undefined, cookie)).statusCode).toBe(403);
    await db.studioMail.updateMany({ data: { createdAt: new Date(0), attempts: 4 } });
    expect(await status()).toEqual({ pending: 1, delayed: 1, unconfirmed: 0 });
    await flushStudioMail(c, async () => { throw new Error('unconfirmed'); });
    expect(await status()).toEqual({ pending: 1, delayed: 1, unconfirmed: 1 });
    expect(await drain()).toEqual([]);
    await db.studioMail.updateMany({ data: { expiresAt: new Date(1) } });
    expect(await status()).toEqual({ pending: 0, delayed: 0, unconfirmed: 0 });
    expect(await drain()).toEqual([]);
    expect(await db.studioMail.count()).toBe(0);
  });

  it('rotates a pending link after the cooldown and rejects expired and reassigned links', async () => {
    await setup();
    const cookie = sessionCookie(await join());
    const first = await link('verify');
    await db.studioMail.updateMany({ data: { createdAt: new Date(Date.now() - 90_000) } });
    await Promise.all([ok(access + 'resend', {}, cookie), ok(access + 'resend', {}, cookie)]);
    const second = await link('verify');
    expect(second).not.toBe(first);
    const verify = (token: string) => call(access + 'verify', { token, password });
    expect((await verify(first)).statusCode).toBe(409);
    await db.studioMail.updateMany({ data: { expiresAt: new Date(0) } });
    expect((await verify(second)).statusCode).toBe(409);
    await forgot();
    const token = await link('reset');
    const id = (await member()).id;
    await db.studioMember.update({ where: { id }, data: { email: 'changed@example.test' } });
    expect((await call(access + 'reset', { token, password })).statusCode).toBe(409);
    expect((await db.studioMember.findUniqueOrThrow({ where: { id } })).emailVerifiedAt).toBeNull();
  });

  it('lets the mailbox owner recover a pending account and cancels the earlier verification link', async () => {
    await setup();
    const old = sessionCookie(await join());
    const verification = await link('verify');
    await forgot();
    const expired = await link('reset');
    await db.studioMail.updateMany({ where: { kind: 'reset' }, data: { createdAt: new Date(0), expiresAt: new Date(1) } });
    expect((await call(access + 'reset', { token: expired, password })).statusCode).toBe(409);
    await forgot();
    await ok(access + 'reset', { token: await link('reset'), password });
    expect((await call(access + 'verify', { token: verification, password: replacement })).statusCode).toBe(409);
    expect((await ok(studio + 'session', undefined, old)).json().user).toBeNull();
    expect((await ok(studio + 'login', { email, password })).json().user.emailVerified).toBe(true);
  });

  it('only delivers notices for approved orders and never includes a private download capability', async () => {
    await setup();
    const buyer = await db.studioMember.create({ data: {
      email, name: 'Reader', role: 'CLIENT', passwordHash: 'unused', emailVerifiedAt: new Date(),
    } });
    const order = await db.billingOrder.create({ data: {
      memberId: buyer.id, kind: 'SAMPLE', status: 'IN_REVIEW', previewVersion: 1,
      targetSeconds: 30, style: 'Paper', acceptedAt: new Date(), brief: 'Private story',
    } });
    const notify = () => db.$transaction(tx => queueDelivery(tx, c.env, order.id, buyer.id));
    await notify();
    expect(await drain()).toEqual([]);
    await db.billingOrder.update({ where: { id: order.id }, data: { status: 'DELIVERED', approvedVersion: 1, deliveredAt: new Date() } });
    await notify();
    expect(await drain()).toEqual([{ id: expect.any(String), to: email, kind: 'delivery' }]);
    expect(await drain()).toEqual([]);
  });

  it('suppresses pending mail and denies recovery for an inactive client', async () => {
    await setup();
    await join();
    const token = await link('verify');
    await forgot();
    await db.studioMember.update({ where: { email }, data: { active: false } });
    expect(await drain()).toEqual([]);
    expect((await forgot()).json()).toEqual({ ok: true });
    expect(await drain()).toEqual([]);
    expect((await call(access + 'verify', { token, password })).statusCode).toBe(409);
    expect((await member()).emailVerifiedAt).toBeNull();
  });

  it('delivers only the current invitation and verifies the accepting client before revealing the saved brief', async () => {
    await setup('beta');
    expect((await join()).json()).toEqual({ status: 'waitlisted' });
    expect(await drain()).toEqual([]);
    const [lead] = (await ok(prospects, undefined, ownerCookie)).json().leads;
    const route = prospects + '/' + lead.id + '/invite';
    const original = (await ok(route, {}, ownerCookie)).json();
    const rotated = (await ok(route, { expectedInviteId: original.inviteId }, ownerCookie)).json();
    const token = await link('invite');
    expect(token).toBe(rotated.token);
    expect(token).not.toBe(original.token);
    const accepted = await ok(studio + 'accept', { token, name: 'Reader', password: initial });
    expect(accepted.json().user).toMatchObject({ role: 'CLIENT', emailVerified: false });
    const cookie = sessionCookie(accepted);
    expect((await call('/api/billing/onboarding', undefined, cookie)).statusCode).toBe(403);
    await ok(access + 'verify', { token: await link('verify'), password });
    const fresh = sessionCookie(await ok(studio + 'login', { email, password }));
    expect((await ok('/api/billing/onboarding', undefined, fresh)).json().config.name).toBe('Coast');
    expect(await db.billingReceipt.count()).toBe(0);
  });

  it('never sends expired client links or staff invitations from Team', async () => {
    await setup('beta');
    await ok(studio + 'invites', { role: 'REVIEWER', email: 'staff@example.test' }, ownerCookie);
    await ok(studio + 'invites', { role: 'CLIENT', email }, ownerCookie);
    expect(await db.studioMail.count({ where: { kind: 'invite' } })).toBe(1);
    await db.studioInvite.update({ where: { email }, data: { expiresAt: new Date(0) } });
    expect(await drain()).toEqual([]);
    const fresh = (await ok(studio + 'invites', { role: 'CLIENT', email }, ownerCookie)).json();
    expect(await link('invite')).toBe(fresh.token);
  });

  it('leases an outbound message once and reuses its delivery key and link after an ambiguous failure', async () => {
    await setup();
    await join();
    const attempts: StudioMessage[] = [];
    const fail = async () => flushStudioMail(c, async (_env, message) => {
      attempts.push(message);
      throw new Error('unconfirmed delivery');
    });
    await Promise.all([fail(), fail()]);
    expect(attempts).toHaveLength(1);
    const current = await db.studioMail.findFirstOrThrow();
    expect(current).toMatchObject({ sentAt: null, attempts: 1 });
    expect(await drain()).toEqual([]);
    await db.studioMail.update({ where: { id: current.id }, data: { nextAttemptAt: new Date(0) } });
    const sent = (await Promise.all([drain(), drain()])).flat();
    expect(sent).toEqual(attempts);
    expect(await drain()).toEqual([]);
  });
});
