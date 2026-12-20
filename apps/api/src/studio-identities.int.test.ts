import { randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const path = '/api/billing/orders/identities';
const buyer = randomUUID(), other = randomUUID(), owner = randomUUID(), producer = randomUUID();
const kit = { name: 'Field notes', tone: 'Light', audience: 'Travellers', look: 'paper', voice: 'warm', color: '#124521' };
const identity = {
  style: 'coast', host: null, accent: 'en-AU', speed: 'relaxed', format: 'instagram', captions: 'boxed',
  transition: 'cut', score: 'piano', mix: 80, sfx: 'tap',
};
const entry = { id: randomUUID(), name: 'Private channel', kit, identity };
const create = { ...entry, action: 'create', version: 0 };
let app: FastifyInstance;
let c: AppContainer;

async function setup(fulfillment = 'rehearsal') {
  const offer = { style: 'Illustrated', episodeMinutes: 2, episodeCents: 3200, sampleCents: 500, deliveryDays: 4, revisionLimit: 1 };
  const env = parseEnv({
    NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/no-identity-build', DATABASE_URL: process.env.TEST_DATABASE_URL!,
    STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'identities-test', STUDIO_BILLING: 'sandbox',
    STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: fulfillment, WORKER_ENABLED: 'false',
    STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
    STUDIO_CALL_CAP_CENTS: '50', STUDIO_ORDER_CAP_CENTS: '500', STUDIO_MONTHLY_CAP_CENTS: '5000',
  });
  await assertStudioBinding(db, env);
  for (const id of [buyer, other, owner, producer]) {
    await db.studioMember.create({ data: {
      id, email: id + '@example.test', role: id === owner ? 'OWNER' : id === producer ? 'PRODUCER' : 'CLIENT',
      name: 'Test', passwordHash: 'unused',
      sessions: { create: { tokenHash: tokenHash(id), expiresAt: new Date(Date.now() + 300_000) } },
    } });
  }
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
}
afterEach(async () => { await app?.close(); await c?.close(); });

function call(id: string, payload?: object, url = path, expected = id) {
  return app.inject({
    url, method: payload ? 'POST' : 'GET',
    headers: { cookie: 'studio=' + id, 'x-studio-action': '1', 'x-studio-member': expected },
    ...(payload && { payload }),
  });
}

it('keeps saved identities private, distinct from the default kit, exportable and erasable', async () => {
  await setup();
  expect((await app.inject({ url: path })).statusCode).toBe(401);
  for (const id of [owner, producer]) {
    expect((await call(id)).statusCode).toBe(403);
    expect((await call(id, create)).statusCode).toBe(403);
  }
  const original = { ...kit, name: 'Default brand' };
  const kitPath = '/api/billing/orders/kit';
  expect((await call(buyer, { kit: original }, kitPath)).statusCode).toBe(200);
  const saved = await call(buyer, create);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json()).toEqual({ version: 1, items: [entry] });
  expect((await call(buyer, undefined, kitPath)).json()).toEqual({ kit: original });
  expect((await call(other)).json()).toEqual({ version: 0, items: [] });
  expect((await call(other, create, path, buyer)).statusCode).toBe(401);
  expect((await call(other, { ...create, memberId: buyer })).statusCode).toBe(400);
  expect((await call(other, { ...create, action: 'update' })).statusCode).toBe(409);
  expect((await call(owner, undefined, '/api/billing')).body).not.toContain(entry.name);
  const download = '/api/billing/export';
  expect((await call(buyer, undefined, download)).json().identities).toEqual([entry]);
  expect((await call(other, undefined, download)).body).not.toContain(entry.name);
  await db.billingProfile.create({ data: { memberId: buyer, deletionRequestedAt: new Date() } });
  expect((await call(buyer, { action: 'delete', version: 1, id: entry.id })).statusCode).toBe(409);
  const closed = await call(owner, { confirm: true }, '/api/billing/deletion/' + buyer);
  expect(closed.statusCode, closed.body).toBe(200);
  expect((await db.studioMember.findUniqueOrThrow({ where: { id: buyer } })).identityLibrary).toBeNull();
});

it('serialises concurrent saves and rejects stale edits, duplicate names, extraneous fields and overflows', async () => {
  await setup();
  for (const bad of [{ name: ' ' }, { name: 'x'.repeat(61) }, { identity: { ...identity, research: 'secret' } },
    { identity: { ...identity, mix: 101 } }, { kit: { ...kit, script: 'secret' } }]) {
    expect((await call(buyer, { ...create, ...bad })).statusCode).toBe(400);
  }
  const writes = await Promise.all([call(buyer, create), call(buyer, create)]);
  for (const reply of writes) expect(reply.json()).toEqual({ version: 1, items: [entry] });
  expect((await call(buyer, { ...create, id: randomUUID(), name: '  PRIVATE   channel ', version: 1 })).statusCode).toBe(409);
  const edits = await Promise.all(['Arctic', 'Pacific'].map(name => call(buyer, { ...entry, name, action: 'update', version: 1 })));
  expect(edits.map(reply => reply.statusCode).sort()).toEqual([200, 409]);
  expect((await call(buyer, create)).statusCode).toBe(409);
  for (let version = 2; version < 9; version++) {
    expect((await call(buyer, { ...create, version, name: 'Channel ' + version, id: randomUUID() })).statusCode).toBe(200);
  }
  expect((await call(buyer, { ...create, version: 9, name: 'Too many', id: randomUUID() })).statusCode).toBe(409);
  const remove = { action: 'delete', version: 9, id: entry.id };
  const removed = await call(buyer, remove);
  expect(removed.json().items).toHaveLength(7);
  expect(removed.body).not.toContain(entry.id);
  expect((await call(buyer, remove)).json()).toEqual(removed.json());
  expect((await call(buyer)).json()).toEqual(removed.json());
});

it('does not register identity endpoints when rehearsal is off', async () => {
  await setup('off');
  // Without the literal GET handler this path falls through to the UUID-only order detail route.
  expect((await call(buyer)).statusCode).toBe(400);
  expect((await call(buyer, create)).statusCode).toBe(404);
});
