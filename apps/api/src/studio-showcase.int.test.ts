import { randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { mediaTarget } from './studio-availability.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';
import { expireProspects } from './studio-showcase.ts';

const db = useTestDatabase();
const root = '/api/showcase';
const owner = randomUUID();
const text = 'A slow trip to the end of the railway';
const config = { name: 'Line One', niche: 'Travel', topic: text, look: 'paper', voice: 'warm', episodes: 4 };
const visit = { source: 'journal', campaign: 'summer', segment: 'channels', referral: 'blue' };
const form = { displayName: 'Example', contact: true, email: 'client@example.test' };
const password = 'rehearsal-only-password';
const sandbox = {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-showcase-build',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'studio-demo', STUDIO_BILLING: 'sandbox',
  STUDIO_BOOTSTRAP_EMAIL: 'setup@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
  STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Paper', episodeMinutes: 2, sampleCents: 550, episodeCents: 4500, revisionLimit: 1, deliveryDays: 2 }),
  STUDIO_FULFILLMENT: 'rehearsal', STUDIO_PLAN_CAPACITY: '10', STUDIO_PLAN_PROTECTED: '2', STUDIO_PLAN_RECOVERY: '2',
  STUDIO_COST_PER_MINUTE_CENTS: '400', STUDIO_CALL_CAP_CENTS: '1000', STUDIO_ORDER_CAP_CENTS: '2000', STUDIO_MONTHLY_CAP_CENTS: '18000', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
};
let c: AppContainer;
let app: FastifyInstance;
const prospects = '/api/billing/prospects';
const onboarding = '/api/billing/onboarding';
const call = (url: string, body?: object, who?: string, cookie = 'studio=' + who) => app.inject({
  method: body ? 'POST' : 'GET', url, headers: { 'x-studio-action': '1', ...(who && { cookie, 'x-studio-member': who }) },
  ...(body && { payload: body }),
});
async function ok(...args: Parameters<typeof call>) {
  const res = await call(...args);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
async function setup(mode: 'closed' | 'beta' | 'open') {
  const env = parseEnv({ ...sandbox, STUDIO_STOREFRONT: mode });
  await assertStudioBinding(db, env);
  await db.studioMember.create({ data: {
    id: owner, role: 'OWNER', name: 'Owner', email: 'owner@example.test', passwordHash: 'unused',
    sessions: { create: { expiresAt: new Date(Date.now() + 3600_000), tokenHash: tokenHash(owner) } },
  } });
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
  await app.ready();
}
afterEach(async () => { await app.close(); await c.close(); });
async function draft() {
  const { token } = await ok(root + '/visit', visit);
  await ok(root + '/plan', { token, config });
  return token as string;
}
describe('public registration limits', () => {
  const limits = prospects + '/registration';
  const team = '/api/studio/invites';
  const access = () => ok(prospects, undefined, owner);
  const change = (version: number, limit: number | null, paused = false) => ok(limits, { version, limit, paused }, owner);

  it('keeps operational details private and rechecks worker readiness at signup', async () => {
    await setup('open');
    const token = await draft();
    c.env.NODE_ENV = 'production';
    const status = c.connectivity.current();
    const check = async (hold: string | null) => {
      expect((await access()).registration.hold).toBe(hold);
      const publicOffer = await ok(root);
      expect(publicOffer.open).toBe(hold === null);
      if (hold) expect(publicOffer.remaining).toBe(0);
      expect(Object.keys(publicOffer).sort()).toEqual(['mode', 'name', 'offer', 'open', 'remaining']);
    };
    await check('storage');
    c.env.STORAGE_PROVIDER = 's3';
    c.env.S3_ENDPOINT = 'https://media.example.test';
    c.env.S3_BUCKET = 'customer-test';
    c.connectivity.current = () => ({ ...status, storage: 'ok' });
    await check('workers');
    const at = new Date(Date.now() - 1000);
    await db.studioHeartbeat.createMany({ data: ['worker', 'scheduler'].map(role => ({ id: role, role, startedAt: at, seenAt: at, mediaTarget: mediaTarget(c.env, 'ok') })) });
    await check(null);
    await db.studioHeartbeat.update({ where: { id: 'worker' }, data: { seenAt: new Date(0) } });
    expect(await ok(root + '/join', { ...form, token, password })).toEqual({ status: 'waitlisted' });
    expect(await db.studioMember.count({ where: { role: 'CLIENT' } })).toBe(0);
    expect((await access()).leads).toHaveLength(1);
    await db.studioHeartbeat.update({ where: { id: 'worker' }, data: { seenAt: at } });
    await check(null);
    c.connectivity.current = () => ({ ...status, storage: 'error' });
    await check('storage');
    expect(await db.billingOrder.count()).toBe(0);
    expect(await db.billingReceipt.count()).toBe(0);
  });

  it('keeps the sample budget independent of membership availability and the owner limit', async () => {
    await setup('open');
    c.env.STUDIO_PLAN_CAPACITY = 0;
    expect(await ok(root)).toMatchObject({ remaining: 0, open: true });
    // Invalid pricing hides the offer. A valid offer with the monthly
    // budget already committed must instead leave applications open.
    c.env.STUDIO_MONTHLY_CAP_CENTS = 1;
    expect((await access()).registration.hold).toBe('pricing');
    expect((await call(root)).statusCode).toBe(409);
    c.env.STUDIO_MONTHLY_CAP_CENTS = 2000;
    c.env.STUDIO_ORDER_LIMIT = 2;
    const buyer = await db.studioMember.create({ data: {
      email: 'existing@example.test', role: 'CLIENT', name: 'Existing', passwordHash: 'unused',
    } });
    const order = await db.billingOrder.create({ data: {
      memberId: buyer.id, status: 'IN_PROGRESS', acceptedAt: new Date(), fulfillmentMode: 'rehearsal',
      kind: 'EPISODE', brief: 'An existing episode', style: 'Paper', targetSeconds: 120, priceCents: 4500,
    } });
    await db.orderProduction.create({ data: {
      orderId: order.id, version: 1, mode: 'rehearsal', state: 'QUEUED', capCents: 2000,
    } });
    expect((await access()).registration.hold).toBe('budget');
    const token = await draft();
    expect(await ok(root + '/join', { token, ...form, password })).toEqual({ status: 'waitlisted' });
    c.env.STUDIO_MONTHLY_CAP_CENTS = 18000;
    c.env.STUDIO_ORDER_LIMIT = 1;
    expect((await access()).registration.hold).toBe('slots');
    await change(0, 10, true);
    await change(1, 10);
    expect((await access()).registration.hold).toBe('slots');
    c.env.STUDIO_ORDER_LIMIT = 2;
    expect((await access()).registration.hold).toBeNull();
    expect(await db.billingOrder.count()).toBe(1);
  });

  it('restricts policy changes to the current owner session and rejects stale or invalid edits', async () => {
    await setup('open');
    const policy = { version: 0, limit: 2, paused: false };
    expect((await access()).registration).toMatchObject({
      version: 0, limit: null, remaining: null, clients: 0, invited: 0, paused: false, hold: null,
    });
    expect((await call(limits, policy)).statusCode).toBe(401);
    const signedUp = await call(root + '/join', { token: await draft(), ...form, password });
    expect(signedUp.statusCode, signedUp.body).toBe(200);
    const client = await db.studioMember.findUniqueOrThrow({ where: { email: form.email } });
    const cookie = String(signedUp.headers['set-cookie']).split(';')[0]!;
    expect((await call(limits, policy, client.id, cookie)).statusCode).toBe(403);
    expect((await call(limits, policy, owner, cookie)).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: limits, payload: policy,
      headers: { 'x-studio-action': '1', cookie: 'studio=' + owner } })).statusCode).toBe(403);
    for (const limit of [0, -1, 1.5, 100001, '2']) {
      expect((await call(limits, { ...policy, limit }, owner)).statusCode).toBe(400);
    }
    const clicks = await Promise.all([call(limits, policy, owner), call(limits, policy, owner)]);
    expect(clicks.map(res => res.statusCode).sort()).toEqual([200, 409]);
    expect((await call(limits, { ...policy, limit: null, paused: true }, owner)).statusCode).toBe(409);
    expect((await access()).registration).toMatchObject({ ...policy, version: 1, remaining: 1, clients: 1, invited: 0 });
    expect(await change(1, null)).toEqual({ version: 2, paused: false, limit: null });
    expect((await access()).registration).toMatchObject({ limit: null, remaining: null, clients: 1 });
  });

  it('allows exactly one client into the last open place and returns the other form to the waitlist', async () => {
    await setup('open');
    await change(0, 1);
    expect((await access()).registration).toMatchObject({ limit: 1, clients: 0, invited: 0, remaining: 1 });
    const forms = [
      { ...form, token: await draft(), password },
      { ...form, token: await draft(), password, email: 'second@example.test' },
    ];
    const replies = await Promise.all(forms.map(body => call(root + '/join', body)));
    expect(replies.map(res => res.statusCode)).toEqual([200, 200]);
    expect(replies.map(res => res.json().status).sort()).toEqual(['joined', 'waitlisted']);
    const waiting = replies.findIndex(res => res.json().status === 'waitlisted');
    expect(replies[waiting]!.headers['set-cookie']).toBeUndefined();
    expect(replies[1 - waiting]!.headers['set-cookie']).toBeTruthy();
    expect((await access())).toMatchObject({
      registration: { remaining: 0, clients: 1, invited: 0, hold: 'full' }, leads: [{ email: forms[waiting]!.email }],
    });
    const show = await ok(root);
    expect(show).toMatchObject({ mode: 'open', open: false, remaining: 0 });
    expect(JSON.stringify(show)).not.toMatch(/registration|clients|invited|hold|@example/);
    // Freeing a place cannot turn a lost waitlist response into a new sign-up.
    await change(1, 2);
    expect(await ok(root + '/join', forms[waiting]!)).toEqual({ status: 'waitlisted' });
    expect((await access()).registration).toMatchObject({ remaining: 1, clients: 1, invited: 0, hold: null });
    expect(await db.billingReceipt.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('counts Team and Access links together, rotates at capacity and honours outstanding links through a pause', async () => {
    await setup('beta');
    await change(0, 2);
    const teamEmail = 'teammate@example.test';
    await ok(team, { email: 'reviewer@example.test', role: 'REVIEWER' }, owner);
    expect((await access()).registration).toMatchObject({ remaining: 2, invited: 0 });
    const teamLink = await ok(team, { email: teamEmail, role: 'CLIENT' }, owner);
    await ok(root + '/join', { ...form, token: await draft() });
    const one = await access();
    expect(one.registration).toMatchObject({ remaining: 1, invited: 1, clients: 0 });
    const path = prospects + '/' + one.leads[0].id + '/invite';
    const sent = await ok(path, {}, owner);
    expect((await access()).registration).toMatchObject({ remaining: 0, invited: 2, clients: 0, hold: 'full' });
    const next = { email: 'waiting@example.test', role: 'CLIENT' };
    expect((await call(team, next, owner)).statusCode).toBe(409);
    await ok(root + '/join', { ...form, email: next.email, token: await draft() });
    const waiting = await db.studioProspect.findFirstOrThrow({ where: { email: next.email } });
    const waitingPath = prospects + '/' + waiting.id + '/invite';
    expect((await call(waitingPath, {}, owner)).statusCode).toBe(409);
    const replaced = await ok(path, { expectedInviteId: sent.inviteId }, owner);
    expect(replaced.inviteId).not.toBe(sent.inviteId);
    const rotated = await ok(team, { email: teamEmail, role: 'CLIENT' }, owner);
    expect(rotated.token).not.toBe(teamLink.token);
    expect((await access()).registration).toMatchObject({ remaining: 0, invited: 2 });
    await change(1, 3, true);
    expect((await access()).registration).toMatchObject({ remaining: 1, hold: 'paused', paused: true });
    expect((await call(team, next, owner)).statusCode).toBe(409);
    expect((await call(waitingPath, {}, owner)).statusCode).toBe(409);
    await ok(team, { email: 'producer@example.test', role: 'PRODUCER' }, owner);
    for (const token of [sent.token, teamLink.token]) {
      expect((await call('/api/studio/accept', { token, name: 'Old', password })).statusCode).toBe(409);
    }
    for (const token of [replaced.token, rotated.token]) {
      expect(await ok('/api/studio/accept', { token, name: 'Guest', password })).toMatchObject({ user: { role: 'CLIENT' } });
    }
    expect((await access()).registration).toMatchObject({ remaining: 1, clients: 2, invited: 0, hold: 'paused' });
    await change(2, 3);
    expect(await ok(root)).toMatchObject({ mode: 'beta', open: true });
    const late = await call(root + '/join', { ...form, email: 'late@example.test', token: await draft(), password });
    expect(late.json()).toEqual({ status: 'waitlisted' });
    expect(late.headers['set-cookie']).toBeUndefined();
    expect((await access()).registration).toMatchObject({ remaining: 1, clients: 2, invited: 0, hold: null });
    await ok(waitingPath, {}, owner);
    expect((await access()).registration).toMatchObject({ remaining: 0, clients: 2, invited: 1, hold: 'full' });
    expect(await db.billingReceipt.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });
});

describe('commercial rehearsal entry', () => {
  it('stays private by default and cannot be enabled for native production or a processor', async () => {
    expect(parseEnv(sandbox).STUDIO_STOREFRONT).toBe('closed');
    for (const values of [{ STUDIO_FULFILLMENT: 'off' }, { STUDIO_FULFILLMENT: 'native' }, { STUDIO_BILLING: 'stripe_test' }]) {
      expect(() => parseEnv({ ...sandbox, STUDIO_STOREFRONT: 'open', ...values })).toThrow(/storefront/i);
    }
    await setup('closed');
    expect((await call(root)).statusCode).not.toBe(200);
    expect((await call(prospects, undefined, owner)).statusCode).not.toBe(200);
    expect((await ok('/api/studio/session')).workspace).not.toHaveProperty('storefront');
    expect(await db.studioProspect.count()).toBe(0);
  });
  it('binds the brief and attribution to a new client exactly once without funding anything', async () => {
    await setup('open');
    expect(await ok(root)).toMatchObject({ mode: 'open', open: true, remaining: 6, offer: { episodeCents: 4500 } });
    const token = await draft();
    const body = { ...form, token, password };
    expect((await call(root + '/join', { ...body, role: 'OWNER' })).statusCode).toBe(400);
    expect((await call(root + '/plan', { token, config: { ...config, priceCents: 1 } })).statusCode).toBe(400);
    const replies = await Promise.all([call(root + '/join', body), call(root + '/join', body)]);
    expect(replies.map(r => r.statusCode).sort()).toEqual([200,409]);
    const cookie = replies.find(r => r.statusCode === 200)!.headers['set-cookie']!.toString().split(';')[0]!;
    const buyer = await db.studioMember.findUniqueOrThrow({ where: { email: form.email } });
    expect(buyer.role).toBe('CLIENT');
    const access = [buyer.id, cookie] as const;
    expect(await ok(onboarding, undefined, ...access)).toMatchObject({ contact: true, config, kit: { voice: 'warm', name: config.name } });
    expect((await call(root + '/visit', visit, ...access)).statusCode).toBe(409);
    expect((await call(root + '/save', { token, email: form.email, contact: true })).statusCode).toBe(409);
    expect((await call(prospects, undefined, ...access)).statusCode).toBe(403);
    expect((await call('/api/billing/growth', undefined, ...access)).statusCode).toBe(403);
    await ok('/api/billing/campaigns', { id: 'summer', costCents: 100 }, owner);
    expect(await ok(prospects, undefined, owner)).toMatchObject({ leads: [], contacts: [{ email: form.email }], campaigns: [{ id: 'summer', costCents: 100 }] });
    await ok(onboarding, { contact: false }, ...access);
    const archive = await ok('/api/billing/export', undefined, ...access);
    expect(archive.onboarding).toMatchObject({ config, contact: false, source: 'journal', referral: 'blue' });
    expect(archive.onboarding).not.toHaveProperty('tokenHash');
    expect(await db.billingOrder.count()).toBe(0);
    expect(await db.billingLot.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
    await ok('/api/billing/deletion', { password }, ...access);
    await ok('/api/billing/deletion/' + buyer.id, { confirm: true }, owner);
    expect(await db.studioProspect.count({ where: { email: form.email } })).toBe(0);
    expect((await call(onboarding, undefined, ...access)).statusCode).toBe(401);
  });
  it('preserves private beta attribution across rotation and denies duplicate applications and old invitations', async () => {
    await setup('beta');
    const token = await draft();
    await ok(root + '/save', { token, email: form.email, contact: true });
    await ok(root + '/save', { token, email: form.email, contact: false });
    expect((await ok(prospects, undefined, owner)).contacts).toHaveLength(0);
    for (const raw of [token, await draft()]) {
      expect(await ok(root + '/join', { ...form, token: raw })).toEqual({ status: 'waitlisted' });
    }
    expect(await db.studioMember.count({ where: { role: 'CLIENT' } })).toBe(0);
    const { leads } = await ok(prospects, undefined, owner);
    expect(leads).toHaveLength(1);
    const path = prospects + '/' + leads[0].id;
    await ok(path + '/unsubscribe', {}, owner);
    const first = await ok(path + '/invite', {}, owner);
    const pending = (await ok(prospects, undefined, owner)).leads[0];
    expect(pending).toMatchObject({ inviteId: first.inviteId, expiresAt: first.expiresAt, status: 'invited' });
    expect(JSON.stringify(pending)).not.toContain(first.token);
    const second = await ok(path + '/invite', { expectedInviteId: first.inviteId }, owner);
    expect(second.inviteId).not.toBe(first.inviteId);
    for (const op of ['/invite', '/archive']) {
      expect((await call(path + op, { expectedInviteId: first.inviteId }, owner)).statusCode).toBe(409);
    }
    const accept = '/api/studio/accept';
    expect((await call(accept, { name: 'Guest', password, token: first.token })).statusCode).toBe(409);
    const { user, restoreSample } = await ok(accept, { name: 'Guest', password, token: second.token });
    expect(restoreSample).toBe(true);
    expect(user.role).toBe('CLIENT');
    expect(await db.studioProspect.findUnique({ where: { memberId: user.id } })).toMatchObject({ config, contact: false, status: 'joined' });
    expect((await call(path + '/archive', {}, owner)).statusCode).toBe(409);
    expect((await ok(prospects, undefined, owner)).leads).toHaveLength(0);
  });
  it('acknowledges a lost waitlist response once per form without reopening, rewriting or exposing the account', async () => {
    await setup('beta');
    const url = root + '/join';
    const token = await draft();
    const original = { ...form, token };
    const replies = await Promise.all([call(url, original), call(url, original)]);
    for (const res of replies) {
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ status: 'waitlisted' });
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    const saved = await db.studioProspect.findFirstOrThrow({ where: { email: form.email } });
    expect(saved).toMatchObject({ status: 'waitlisted', contact: true, config });
    expect(await db.studioProspect.count({ where: { email: form.email } })).toBe(1);
    expect(await ok(url, { ...original, email: form.email.toUpperCase() })).toEqual({ status: 'waitlisted' });
    for (const change of [{ email: 'another@example.test' }, { displayName: 'Other' }, { contact: false }]) {
      expect((await call(url, { ...original, ...change })).statusCode).toBe(409);
    }
    expect((await call(root + '/plan', { token, config })).statusCode).toBe(409);
    expect((await call(root + '/save', { token, email: form.email, contact: false })).statusCode).toBe(409);
    expect(await db.studioProspect.findUnique({ where: { id: saved.id } })).toEqual(saved);
    const link = await ok(prospects + '/' + saved.id + '/invite', {}, owner);
    expect(await ok(url, original)).toEqual({ status: 'waitlisted' });
    expect(await db.studioInvite.count({ where: { id: link.inviteId } })).toBe(1);
    // Even a duplicate for an existing account has the same retry behaviour.
    const repeated = { ...form, token: await draft(), email: 'owner@example.test' };
    for (let i = 0; i < 2; i++) expect(await ok(url, repeated)).toEqual({ status: 'waitlisted' });
    expect(await db.studioProspect.findFirst({ where: { status: 'archived' } })).toMatchObject({
      email: null, contact: false, displayName: null, config: null,
    });
    await db.studioProspect.update({ where: { id: saved.id }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } });
    expect((await call(url, original)).statusCode).toBe(409);
    expect(await db.studioMember.count({ where: { role: 'CLIENT' } })).toBe(0);
    expect(await db.billingReceipt.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('reclaims expired client links without reserving staff addresses for customers or extending application retention', async () => {
    await setup('beta');
    const old = new Date(Date.now() - 3 * 86400_000);
    const create = async (email: string, role: string) => {
      const { token } = await ok('/api/studio/invites', { email, role }, owner);
      await db.studioInvite.update({ where: { email }, data: { expiresAt: old } });
      return token;
    };
    const oldToken = await create(form.email, 'CLIENT');
    const staffEmail = 'staff@example.test';
    await create(staffEmail, 'PRODUCER');
    for (const email of [form.email, staffEmail]) {
      expect(await ok(root + '/join', { ...form, email, token: await draft() })).toEqual({ status: 'waitlisted' });
    }
    const { leads } = await ok(prospects, undefined, owner);
    expect(leads).toMatchObject([{ email: form.email }]);
    const path = prospects + '/' + leads[0].id + '/invite';
    const current = await ok(path, {}, owner);
    expect((await call('/api/studio/accept', { name: 'Guest', token: oldToken, password })).statusCode).toBe(409);
    await db.studioInvite.update({ where: { id: current.inviteId }, data: { expiresAt: old } });
    const where = { id: leads[0].id };
    await db.studioProspect.update({ where, data: { updatedAt: old } });
    await expireProspects(c);
    expect(await db.studioProspect.findUnique({ where })).toMatchObject({
      status: 'waitlisted', inviteId: null, updatedAt: old, email: form.email, config,
    });
    expect((await call(path, { expectedInviteId: current.inviteId }, owner)).statusCode).toBe(409);
    expect(await db.studioInvite.count({ where: { email: staffEmail, role: 'PRODUCER' } })).toBe(1);
    const replacement = await ok(path, {}, owner);
    expect(replacement.inviteId).not.toBe(current.inviteId);
    await db.studioProspect.update({ where, data: { updatedAt: new Date(Date.now() - 31 * 86400_000) } });
    await expireProspects(c);
    expect(await db.studioInvite.count({ where: { email: form.email } })).toBe(0);
    expect(await db.studioProspect.findUnique({ where })).toMatchObject({ status: 'archived', email: null, config: null });
    expect((await call('/api/studio/accept', { name: 'Guest', token: replacement.token, password })).statusCode).toBe(409);
    await ok(root + '/join', { ...form, token: await draft() });
    expect((await ok(prospects, undefined, owner)).leads).toMatchObject([{ email: form.email }]);
  });

  it('returns applications to the waitlist immediately when the issuing owner loses access', async () => {
    await setup('beta');
    const second = randomUUID();
    await db.studioMember.create({ data: {
      id: second, role: 'OWNER', email: 'second@example.test', name: 'Second', passwordHash: 'unused',
      sessions: { create: { tokenHash: tokenHash(second), expiresAt: new Date(Date.now() + 3600_000) } },
    } });
    await ok(root + '/join', { ...form, token: await draft() });
    const [lead] = (await ok(prospects, undefined, owner)).leads;
    const path = prospects + '/' + lead.id + '/invite';
    const sent = await ok(path, {}, second);
    const changed = await app.inject({ url: '/api/studio/members/' + second, method: 'PATCH',
      headers: { cookie: 'studio=' + owner, 'x-studio-action': '1' }, payload: { active: false } });
    expect(changed.statusCode, changed.body).toBe(204);
    expect((await ok(prospects, undefined, owner)).leads).toMatchObject([{ status: 'waitlisted', inviteId: null, expiresAt: null }]);
    expect((await call('/api/studio/accept', { name: 'Guest', token: sent.token, password })).statusCode).toBe(409);
    const { token } = await ok(path, {}, owner);
    expect(await ok('/api/studio/accept', { name: 'Guest', token, password })).toMatchObject({ restoreSample: true });
  });
  it('serialises concurrent approvals, reflects revocation and keeps team invitations separate', async () => {
    await setup('beta');
    await ok(root + '/join', { ...form, token: await draft() });
    const [lead] = (await ok(prospects, undefined, owner)).leads;
    expect(lead).toMatchObject({ status: 'waitlisted', inviteId: null, expiresAt: null });
    const path = prospects + '/' + lead.id + '/invite';
    const results = await Promise.all([call(path, {}, owner), call(path, {}, owner)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const created = results.find(r => r.statusCode === 200)!.json();
    expect(await db.studioInvite.count({ where: { email: form.email } })).toBe(1);
    const revoked = await app.inject({ method: 'DELETE', url: '/api/studio/invites/' + created.inviteId,
      headers: { 'x-studio-action': '1', cookie: 'studio=' + owner } });
    expect(revoked.statusCode).toBe(204);
    expect((await ok(prospects, undefined, owner)).leads[0]).toMatchObject({
      status: 'waitlisted', inviteId: null, expiresAt: null,
    });
    const accept = '/api/studio/accept';
    expect((await call(accept, { token: created.token, name: 'Guest', password })).statusCode).toBe(409);
    const team = await ok('/api/studio/invites', { email: form.email, role: 'CLIENT' }, owner);
    const joined = await ok(accept, { token: team.token, name: 'Guest', password });
    expect(joined.restoreSample).toBeUndefined();
  });
  it('respects an intake stop, revokes archived invites and redacts abandoned plans', async () => {
    await setup('open');
    const token = await draft();
    await db.studioBinding.update({ where: { slot: 1 }, data: { intakeClosed: true } });
    expect((await ok(root)).open).toBe(false);
    expect(await ok(root + '/join', { token, ...form, password })).toEqual({ status: 'waitlisted' });
    const { leads } = await ok(prospects, undefined, owner);
    const path = prospects + '/' + leads[0].id;
    const invitation = await ok(path + '/invite', {}, owner);
    await ok(path + '/archive', { expectedInviteId: invitation.inviteId }, owner);
    expect((await call('/api/studio/accept', { token: invitation.token, name: 'Guest', password })).statusCode).toBe(409);
    const abandoned = await draft();
    await ok(root + '/save', { token: abandoned, email: form.email, contact: true });
    const expired = new Date(Date.now() - 31 * 86400_000);
    const where = { tokenHash: tokenHash(abandoned) };
    await db.studioProspect.update({ where, data: { createdAt: expired, updatedAt: expired } });
    expect((await call(root + '/plan', { token: abandoned, config })).statusCode).toBe(409);
    await expireProspects(c);
    expect(await db.studioProspect.findUnique({ where })).toMatchObject({ status: 'archived', email: null, contact: false, niche: null, config: null });
  });
  it('prices a sample and credited episode against commercial costs without inflating local generation spend', async () => {
    await setup('open');
    const token = await draft();
    const joined = await call(root + '/join', { ...form, token, password });
    const cookie = joined.headers['set-cookie']!.toString().split(';')[0]!;
    const mine = (await db.studioMember.findUniqueOrThrow({ where: { email: form.email } })).id;
    c.env.STUDIO_COST_PER_MINUTE_CENTS = 1000;
    expect((await call(root)).statusCode).toBe(409);
    c.env.STUDIO_PRICING = 'adaptive';
    // 50% margin on 2 minutes at $10/min + 20% revisions, plus $12 for the sample.
    const { offer } = await ok(root);
    expect(offer).toMatchObject({ sampleCents: 1200, episodeCents: 6000 });
    expect((await ok('/api/billing/orders', undefined, mine, cookie)).standardOffer).toEqual(offer);
    const quote = await call('/api/billing/orders', { kind: 'SAMPLE', standard: true, brief: 'A train' }, mine, cookie);
    expect(quote.json()).toMatchObject({ status: 'QUOTED', priceCents: 1200 });
    expect(await db.billingOrder.findFirst()).toMatchObject({ forecast: { generationCents: 40 } });
    c.env.STUDIO_COST_PER_MINUTE_CENTS = 1200;
    const stale = await call('/api/billing/orders/' + quote.json().id + '/accept', { quoteVersion: 1, rights: true }, mine, cookie);
    expect(stale.statusCode).toBe(409);
    expect(stale.body).toContain('margin');
    expect(await db.billingReceipt.count()).toBe(0);
  });
  it('rejects cross-site mutations, unissued capabilities and email replacement of a staff invitation', async () => {
    await setup('open');
    expect((await app.inject({ method: 'POST', url: root + '/visit', payload: visit, headers: { 'x-studio-action': '1', 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
    expect((await call(root + '/plan', { token: 'a'.repeat(43), config })).statusCode).toBe(409);
    const token = await draft();
    expect((await call(root + '/join', { ...form, token, password, email: sandbox.STUDIO_BOOTSTRAP_EMAIL })).statusCode).toBe(409);
    expect(await db.studioInvite.count({ where: { role: 'OWNER' } })).toBe(1);
  });
});
