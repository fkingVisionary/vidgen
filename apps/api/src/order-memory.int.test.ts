import { randomBytes, randomUUID } from 'node:crypto';
import type { StudioDirection } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding } from './studio-binding.ts';

const db = useTestDatabase();
const root = '/api/billing/orders';
const memory = root + '/memory';
const experience = (id: string) => root + '/' + id + '/experience';
const profile: StudioDirection = {
  structure: 'mystery', pace: 'brisk', characters: 'A silver fox in a blue coat', visuals: 'Flat illustrations',
  narration: 'Sound curious', avoid: ['Neon'],
};
const kit = { name: 'Field notes', tone: 'Light', audience: 'Travellers', look: 'paper', voice: 'warm', color: '#124521' };
const creative = { kit, script: 'Meet the fox.', direction: profile };
const brief = { kind: 'SAMPLE', brief: 'The winter fox', style: 'Paper', targetSeconds: 30 };
const feedback = { score: 5, note: 'Private feedback', dislikes: ['neon', 'Hard cuts', 'Hard  cuts'] };
const password = randomBytes(24).toString('hex');
type Member = { id: string; cookie: string };
let c: AppContainer;
let app: FastifyInstance;
afterEach(async () => { await app?.close(); await c?.close(); });

function call(user: Member | null, url: string, payload?: object) {
  return app.inject({
    method: payload ? 'POST' : 'GET', url, headers: { cookie: user?.cookie ?? '', 'x-studio-action': '1' },
    ...(payload && { payload }),
  });
}

async function join(token: string): Promise<Member> {
  const res = await call(null, '/api/studio/accept', { token, name: 'Member', password });
  expect(res.statusCode, res.body).toBe(200);
  return { id: res.json().user.id, cookie: String(res.headers['set-cookie']).split(';')[0]! };
}

async function invite(owner: Member, role = 'CLIENT') {
  const res = await call(owner, '/api/studio/invites', { email: randomUUID() + '@example.test', role });
  expect(res.statusCode, res.body).toBe(200);
  return join(res.json().token);
}

async function setup() {
  const bootstrap = randomBytes(24).toString('hex');
  const env = parseEnv({
    NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/no-memory-build', DATABASE_URL: process.env.TEST_DATABASE_URL!,
    STUDIO_AUTH: 'accounts', STUDIO_ID: 'studio-memory', STUDIO_KIND: 'customer', STUDIO_BILLING: 'sandbox',
    STUDIO_BOOTSTRAP_EMAIL: 'owner@example.test', STUDIO_BOOTSTRAP_TOKEN: bootstrap, WORKER_ENABLED: 'false',
  });
  await assertStudioBinding(db, env);
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
  const owner = await join(bootstrap);
  return { owner, user: await invite(owner) };
}

async function delivery(user: Member) {
  return db.billingOrder.create({ data: {
    ...brief, memberId: user.id, creative, status: 'DELIVERED', acceptedAt: new Date(), deliveredAt: new Date(),
    priceCents: 1000, previewVersion: 1, approvedVersion: 1,
  } });
}

describe('private creative memory', () => {
  it('scopes creative profiles to a buyer and snapshots direction only when explicitly included', async () => {
    const { user, owner } = await setup();
    const second = await invite(owner);
    expect((await call(null, memory)).statusCode).toBe(401);
    for (const staff of [owner, await invite(owner, 'PRODUCER'), await invite(owner, 'REVIEWER')]) {
      expect((await call(staff, memory)).statusCode).toBe(403);
      expect((await call(staff, memory, { version: 0, profile })).statusCode).toBe(403);
    }
    const res = await call(user, memory, { version: 0, profile });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.json()).toMatchObject({ version: 1, profile });
    expect((await call(second, memory)).json()).toEqual({ version: 0, profile: null, suggestions: [], ratings: { average: null, count: 0 } });
    const standalone = await call(user, root, { ...brief, creative: { kit, script: '' } });
    expect(standalone.statusCode, standalone.body).toBe(201);
    expect(standalone.body).not.toContain(profile.characters);
    const project = await call(user, root, { ...brief, creative });
    expect(project.statusCode, project.body).toBe(201);
    expect((await call(user, memory, { version: 1, profile: null })).json()).toMatchObject({ profile: null, version: 2 });
    expect((await call(user, root + '/' + project.json().id)).json().creative).toEqual(creative);
    expect((await call(second, root)).body).not.toContain(profile.characters);
    expect(await db.orderSpend.count()).toBe(0);
  });

  it('limits ratings to the buyer’s delivered orders, merges selected exclusions and keeps notes private', async () => {
    const { user, owner } = await setup();
    const other = await invite(owner);
    const project = await delivery(user);
    const path = experience(project.id);
    const payload = { version: 0, feedback, remember: false };
    expect((await call(other, path)).statusCode).toBe(404);
    expect((await call(other, path, payload)).statusCode).toBe(404);
    expect((await call(owner, path)).statusCode).toBe(403);
    expect((await call(owner, path, payload)).statusCode).toBe(403);
    const open = (await call(user, root, brief)).json();
    expect((await call(user, experience(open.id), payload)).statusCode).toBe(409);
    const first = (await call(user, path, payload)).json();
    expect(first).toMatchObject({ version: 1, profile: null, ratings: { count: 1, average: 5 } });
    expect(first.suggestions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kit }), expect.objectContaining({ direction: { structure: 'mystery' } }),
    ]));
    expect(JSON.stringify(first)).not.toMatch(/Private feedback|Hard cuts/);
    expect((await call(user, path)).json()).toEqual({ id: project.id, version: 1, feedback, revisions: [] });
    for (const viewer of [owner, user]) expect((await call(viewer, root)).body).not.toMatch(/Private feedback|satisfaction|Hard cuts/);
    expect((await call(other, memory)).json().ratings.count).toBe(0);
    await call(user, memory, { profile, version: 1 });
    const updated = (await call(user, path, { version: 2, feedback: { ...feedback, score: 2 }, remember: true })).json();
    expect(updated).toMatchObject({
      version: 3, profile: { ...profile, avoid: ['Neon', 'Hard cuts'] }, ratings: { count: 1, average: 2 }, suggestions: [],
    });
    const deleted = (await call(user, path, { version: 3, feedback: null, remember: false })).json();
    expect(deleted).toMatchObject({ version: 4, ratings: { count: 0, average: null }, profile: updated.profile });
    const saved = await db.billingOrder.findUniqueOrThrow({ where: { id: project.id } });
    expect(saved).toMatchObject({ satisfaction: null, status: 'DELIVERED', updatedAt: project.updatedAt });
    expect(await db.billingReceipt.count()).toBe(0);
  });

  it('preserves notes by cut, recovers only available legacy notes and suggests pacing without copying unrelated fields', async () => {
    const { user } = await setup();
    const oldEdits = [{ second: 1, note: 'Begin with the harbour.' }];
    const saved = await db.billingOrder.create({ data: {
      ...brief, memberId: user.id, status: 'IN_REVIEW', previewVersion: 2, revisionsUsed: 1, revisionLimit: 3, revisionNotes: 'Old note',
      events: { create: [
        { actorId: user.id, action: 'REVISION_REQUESTED', details: { version: 1, sceneEdits: oldEdits } },
        { actorId: user.id, action: 'REVIEWED_MAXIMUM', details: { receipt: 'Secrets' } },
      ] },
    } });
    const path = experience(saved.id);
    expect((await call(user, path)).json().revisions).toMatchObject([{ version: 1, notes: 'Old note', sceneEdits: oldEdits }]);
    const change = { version: 2, notes: 'Please slow it down.', sceneEdits: [{ second: 13, note: 'Show the village.' }] };
    const revised = await call(user, root + '/' + saved.id + '/revise', change);
    expect(revised.statusCode, revised.body).toBe(200);
    await db.billingOrder.update({ where: { id: saved.id }, data: { previewVersion: 3, status: 'IN_REVIEW' } });
    const third = { version: 3, notes: 'Change the title.', sceneEdits: [] };
    expect((await call(user, root + '/' + saved.id + '/revise', third)).statusCode).toBe(200);
    const history = await call(user, path);
    expect(history.json().revisions).toMatchObject([{ version: 1, notes: null, sceneEdits: oldEdits }, change, third]);
    expect(history.body).not.toMatch(/Secrets|receipt/);
    expect((await call(user, memory)).json().suggestions).toEqual([]);
    await db.billingOrder.update({ where: { id: saved.id }, data: {
      previewVersion: 4, approvedVersion: 4, deliveredAt: new Date(), status: 'DELIVERED',
    } });
    const suggested = (await call(user, memory)).json();
    expect(suggested.suggestions).toMatchObject([{ direction: { pace: 'measured' }, reason: expect.any(String) }]);
    expect(JSON.stringify(suggested)).not.toMatch(/harbour|village|slow it down/);
    expect(suggested.profile).toBeNull();
    expect((await call(user, memory, { version: 0, profile })).json().suggestions).toEqual([]);
  });

  it('rejects oversized or forged fields, rolls back overflow and serializes simultaneous edits with ratings', async () => {
    const { user } = await setup();
    const { id } = await delivery(user);
    const path = experience(id);
    for (const patch of [{ score: 6 }, { score: 1.5 }, { score: 0 }, { ratedAt: '2025' }, { dislikes: ['two\nlines'] }, { note: 'x'.repeat(1001) }]) {
      expect((await call(user, path, { version: 0, remember: false, feedback: { ...feedback, ...patch } })).statusCode).toBe(400);
    }
    for (const patch of [{ narrator: 'forged' }, { pace: 'faster' }, { characters: 'x'.repeat(501) }, { avoid: [' '] }, { avoid: ['two\rlines'] }]) {
      expect((await call(user, memory, { version: 0, profile: { ...profile, ...patch } })).statusCode).toBe(400);
      expect((await call(user, root, { ...brief, creative: { ...creative, direction: { ...profile, ...patch } } })).statusCode).toBe(400);
    }
    const full = { ...profile, avoid: Array.from({ length: 12 }, (_, i) => 'Already saved ' + i) };
    const initial = await call(user, memory, { profile: full, version: 0 });
    expect(initial.statusCode).toBe(200);
    expect((await call(user, path, { version: 1, feedback, remember: true })).statusCode).toBe(409);
    expect((await call(user, path)).json()).toMatchObject({ version: 1, feedback: null });
    const two = await Promise.all([
      call(user, path, { version: 1, feedback, remember: false }),
      call(user, memory, { version: 1, profile: null }),
    ]);
    expect(two.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const final = (await call(user, path)).json();
    expect(final.version).toBe(2);
    expect(final.feedback).toEqual(two[0]!.statusCode === 200 ? feedback : null);
    expect((await call(user, memory)).json().profile).toEqual(two[1]!.statusCode === 200 ? null : full);
    expect(await db.providerCall.count()).toBe(0);
  });

  it('exports only personal memory, freezes changes during closure and redacts feedback and creative direction on deletion', async () => {
    const { user, owner } = await setup();
    const other = await invite(owner);
    const project = await delivery(user);
    const path = experience(project.id);
    await call(user, memory, { profile, version: 0 });
    await call(user, path, { version: 1, feedback, remember: false });
    const exported = await call(user, '/api/billing/export');
    expect(exported.json()).toMatchObject({ creativeMemory: profile, orders: [{ satisfaction: feedback }] });
    expect((await call(other, '/api/billing/export')).body).not.toMatch(/Private feedback|silver fox/);
    expect((await call(user, '/api/billing/deletion', { password })).statusCode).toBe(200);
    expect((await call(user, path, { version: 2, feedback, remember: false })).statusCode).toBe(409);
    expect((await call(user, memory, { version: 2, profile: null })).statusCode).toBe(409);
    expect((await call(owner, '/api/billing/deletion/' + user.id, { confirm: true })).statusCode).toBe(200);
    expect((await call(user, memory)).statusCode).toBe(401);
    expect((await db.studioMember.findUniqueOrThrow({ where: { id: user.id } })).creativeMemory).toBeNull();
    expect(await db.billingOrder.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({ creative: null, satisfaction: null });
  });
});
