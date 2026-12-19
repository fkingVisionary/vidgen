import { randomBytes, randomUUID } from 'node:crypto';
import type { BillingOrder } from '@docengine/core';
import { DomainError } from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { useTestDatabase } from '../../../test/helpers.ts';
import { reserveOrder, settleOrder } from './billing-ledger.ts';
import { billingRoutes } from './billing.ts';
import type { AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { studioAuth } from './studio-auth.ts';
import { assertStudioBinding } from './studio-binding.ts';

const db = useTestDatabase();
const root = '/api/billing/orders';
const offer = { style: 'Cutouts', sampleCents: 900, episodeCents: 400, episodeMinutes: 2, revisionLimit: 1, deliveryDays: 2 };
const standard = { kind: 'EPISODE', standard: true, brief: 'A miniature documentary' };
const token = () => randomBytes(24).toString('hex');
const quote = (priceCents: number) => ({
  priceCents, revisionLimit: 1, deliveryDays: 2, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const internal = /"(ownerEconomics|forecast|generationCents|bufferCents|overheadCents|suggestedCents|observations|stages|fulfillmentMode)"/;
type Account = { id: string; cookie: string };
let app: FastifyInstance;

afterEach(async () => { await app?.close(); });

function call(user: Account | null, url: string, payload?: object) {
  return app.inject({
    method: payload ? 'POST' : 'GET', url, headers: { cookie: user?.cookie ?? '', 'x-studio-action': '1' },
    ...(payload && { payload }),
  });
}

async function session(invite: string): Promise<Account> {
  const response = await call(null, '/api/studio/accept', { token: invite, name: 'Test user', password: token() });
  expect(response.statusCode, response.body).toBe(200);
  return { id: response.json().user.id, cookie: String(response.headers['set-cookie']).split(';')[0]! };
}

/** Use real invitations, session checks and sandbox ledger. No production worker or external service is started. */
async function setup(overrides: Record<string, string> = {}) {
  const bootstrap = token();
  const env = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, STUDIO_ID: 'order-pricing',
    STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox', STUDIO_FULFILLMENT: 'rehearsal',
    STUDIO_BOOTSTRAP_EMAIL: 'owner@example.test', STUDIO_BOOTSTRAP_TOKEN: bootstrap, STUDIO_STANDARD_OFFER: JSON.stringify(offer),
    STUDIO_PRICING: 'adaptive', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '100', STUDIO_OVERHEAD_CENTS: '15',
    STUDIO_MIN_MARGIN_PERCENT: '50', STUDIO_REVISION_BUFFER_PERCENT: '20', STUDIO_CALL_CAP_CENTS: '200',
    STUDIO_ORDER_CAP_CENTS: '240', STUDIO_MONTHLY_CAP_CENTS: '1000', ...overrides,
  });
  await assertStudioBinding(db, env);
  const c = { db, env, providers: createProviders(ALL_MOCK) } as AppContainer;
  app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof DomainError) return reply.code(err.httpStatus).send({ error: err.code, message: err.message });
    if (err instanceof ZodError) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    return reply.code(500).send({ error: String(err) });
  });
  await studioAuth(app, c);
  await billingRoutes(app, c);
  const owner = await session(bootstrap);
  const invite = await call(owner, '/api/studio/invites', { role: 'CLIENT', email: 'client@example.test' });
  expect(invite.statusCode, invite.body).toBe(200);
  const client = await session(invite.json().token);
  const funds = await call(owner, '/api/billing/sandbox', { action: 'TOP_UP', memberId: client.id, requestId: randomUUID() });
  expect(funds.statusCode, funds.body).toBe(200);
  return { owner, client };
}

async function deliveredSample(memberId: string) {
  // A prior purchase costs more than this offer's base episode price.
  return db.$transaction(async tx => {
    const sample = await tx.billingOrder.create({ data: {
      memberId, kind: 'SAMPLE', style: offer.style, brief: 'Previous sample', targetSeconds: 30,
      status: 'DELIVERED', acceptedAt: new Date(), deliveredAt: new Date(), priceCents: offer.sampleCents, quoteVersion: 1,
    } });
    const order = { memberId, orderId: sample.id };
    await reserveOrder(tx, { ...order, amountCents: offer.sampleCents });
    await settleOrder(tx, order);
    return sample.id;
  });
}

async function wallet(client: Account) {
  const result = await call(client, '/api/billing');
  expect(result.statusCode).toBe(200);
  return result.json().accounts[0];
}

describe('server-calculated order pricing', () => {
  it('applies the full eligible sample credit, reserves the approved net once and keeps costs owner-only', async () => {
    const { owner, client } = await setup();
    const original = (await call(client, root, standard)).json<BillingOrder>();
    expect(original).toMatchObject({ priceCents: 1410, totalCents: 1410, creditCents: 0 });
    const sampleOrderId = await deliveredSample(client.id);
    const before = await wallet(client);
    const result = await call(client, root, standard);
    expect(result.statusCode, result.body).toBe(201);
    expect(result.body).not.toMatch(internal);
    const order = result.json<BillingOrder>();
    expect(order.priceCents).toBe(original.priceCents);
    expect(order.totalCents).toBe(original.totalCents! - 900);
    // 200 generation + 40 revision buffer + 15 overhead requires 510 net at 50% margin.
    expect(order).toMatchObject({ status: 'QUOTED', priceCents: 1410, sampleOrderId, creditCents: 900, totalCents: 510 });
    const path = root + '/' + order.id;
    const ownerView = await call(owner, path);
    expect(ownerView.json()).toMatchObject({ ownerEconomics: { forecast: {
      pricing: 'adaptive', source: 'simulation', observations: 0, generationCents: 200, bufferCents: 40,
      overheadCents: 15, suggestedCents: 1410, stages: { other: 200 },
    } } });
    expect((await call(owner, root)).json().orders.find((o: BillingOrder) => o.id === order.id).ownerEconomics).toEqual(ownerView.json().ownerEconomics);
    expect(await wallet(client)).toMatchObject({ availableCents: before.availableCents, reservedCents: 0 });
    const accepted = await Promise.all([1, 2].map(() => call(client, path + '/accept', { quoteVersion: 1 })));
    for (const reply of accepted) {
      expect(reply.statusCode, reply.body).toBe(200);
      expect(reply.body).not.toMatch(internal);
      expect(reply.json()).toMatchObject({ status: 'RESERVED', totalCents: 510, production: { state: 'QUEUED', capCents: null } });
    }
    expect(await wallet(client)).toMatchObject({ availableCents: before.availableCents - 510, reservedCents: 510 });
    expect(await db.orderProduction.count({ where: { orderId: order.id, capCents: 240 } })).toBe(1);
    expect(await db.orderSpend.count()).toBe(0);
    for (const url of [root, path, '/api/billing/export']) {
      const reply = await call(client, url);
      expect(reply.statusCode).toBe(200);
      expect(reply.body).not.toMatch(internal);
    }
    expect((await call(client, path + '/cancel', { reason: 'Changed plans' })).statusCode).toBe(200);
    expect(await wallet(client)).toMatchObject({ availableCents: before.availableCents, reservedCents: 0 });
    expect((await call(client, root, standard)).json()).toMatchObject({ sampleOrderId, creditCents: 900, totalCents: 510 });
  });

  it('rejects forged terms and a stale quote after costs change, requiring fresh approval at the exact threshold', async () => {
    const { owner, client } = await setup();
    expect((await call(null, root, standard)).statusCode).toBe(401);
    for (const forged of [{ priceCents: 1 }, { creditCents: 500 }, { forecast: { generationCents: 0 } }, { fulfillmentMode: null }]) {
      expect((await call(client, root, { ...standard, ...forged })).statusCode).toBe(400);
    }
    expect(await db.billingOrder.count()).toBe(0);
    const created = await call(client, root, standard);
    expect(created.statusCode, created.body).toBe(201);
    const order = created.json<BillingOrder>();
    const path = root + '/' + order.id;
    expect(order).toMatchObject({ priceCents: 1410, totalCents: 1410, creditCents: 0, quoteVersion: 1 });
    expect((await call(client, path + '/accept', { quoteVersion: 1, totalCents: 1 })).statusCode).toBe(400);
    expect((await call(client, path + '/quote', quote(1))).statusCode).toBe(403);
    expect((await call(owner, path + '/support', { operatorCostCents: 500, supportMinutes: 5 })).statusCode).toBe(200);
    expect((await call(client, path + '/accept', { quoteVersion: 1 })).statusCode).toBe(409);
    expect((await call(owner, path + '/quote', quote(1509))).statusCode).toBe(409);
    expect((await call(client, path)).json()).toMatchObject({ priceCents: 1410, status: 'QUOTED', quoteVersion: 1, operatorCostCents: null });
    expect(await db.billingReservation.count()).toBe(0);
    expect(await db.orderProduction.count()).toBe(0);
    const updated = await call(owner, path + '/quote', quote(1510));
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toMatchObject({ quoteVersion: 2, ownerEconomics: { forecast: { overheadCents: 515, suggestedCents: 1510 } } });
    expect((await call(client, path + '/accept', { quoteVersion: 1 })).statusCode).toBe(409);
    expect((await call(client, path + '/accept', { quoteVersion: 2 })).json()).toMatchObject({ status: 'RESERVED', totalCents: 1510 });
    expect(await wallet(client)).toMatchObject({ reservedCents: 1510 });
    // Owner-issued custom terms do not queue automatic work.
    expect(await db.orderProduction.count()).toBe(0);
  });

  it('rolls back an automatic quote that cannot fund its revision buffer under the order ceiling', async () => {
    const { client } = await setup({ STUDIO_ORDER_CAP_CENTS: '239' });
    expect((await call(client, root, standard)).statusCode).toBe(409);
    expect(await db.billingOrder.count()).toBe(0);
    expect(await db.billingOrderEvent.count()).toBe(0);
    expect(await db.billingReservation.count()).toBe(0);
  });

  it('keeps fixed offers unchanged while showing the higher recommendation privately', async () => {
    const { client, owner } = await setup({ STUDIO_PRICING: 'fixed' });
    const result = await call(client, root, standard);
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json()).toMatchObject({ priceCents: 400, totalCents: 400 });
    expect(result.body).not.toMatch(internal);
    expect((await call(owner, root + '/' + result.json().id)).json()).toMatchObject({
      ownerEconomics: { forecast: { pricing: 'fixed', suggestedCents: 510 } },
    });
  });
});
