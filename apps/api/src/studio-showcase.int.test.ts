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
