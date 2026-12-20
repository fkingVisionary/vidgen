import { randomUUID } from 'node:crypto';
import type { StudioEstimate } from '@docengine/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { studioFixture, type StudioFixture } from './order-studio-estimate-fixture.ts';

const db = useTestDatabase();
const endpoint = '/api/billing/orders/estimate';
const proposal = { minutes: 2, structure: 'anthology', parts: [33, 47, 40] };
const standard = { minutes: 2, priceCents: 3200, totalCents: 3200, creditCents: 0, revisionLimit: 1, deliveryDays: 4 };
let app: StudioFixture['app'];
let env: StudioFixture['env'];
let client: StudioFixture['client'];
let account: StudioFixture['account'];

beforeEach(async () => { ({ app, env, client, account } = await studioFixture(db)); });
afterEach(async () => { await app.close(); });

const post = (payload: object, cookie = client.cookie, url = endpoint) =>
  app.inject({ method: 'POST', url, headers: { cookie, 'x-studio-action': '1' }, payload });
async function estimate(payload: object = proposal, cookie = client.cookie) {
  const result = await post(payload, cookie);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.headers['cache-control']).toContain('no-store');
  return result.json<StudioEstimate>();
}

it('checks the exact board duration and the standard comparison without reserving funds, starting work or leaking costs', async () => {
  const long = { minutes: 30, structure: 'anthology', parts: Array(5).fill(360) };
  const short = { minutes: 1, structure: 'single', parts: [60] };
  expect(await estimate(long)).toEqual({ minutes: 30, status: 'over_limit', maxMinutes: 2, standard });
  expect(await estimate(short)).toEqual({ minutes: 1, status: 'custom', maxMinutes: 2, standard });
  for (const result of await Promise.all([estimate(), estimate()])) {
    expect(result).toEqual({ minutes: 2, status: 'standard', maxMinutes: 2, standard });
  }
  expect(await db.billingOrder.count()).toBe(0);
  expect(await db.billingOrderEvent.count()).toBe(0);
  expect(await db.billingReservation.count()).toBe(0);
  expect(await db.billingReceipt.count()).toBe(0);
  expect(await db.orderProduction.count()).toBe(0);
  expect(await db.orderSpend.count()).toBe(0);
  expect(await db.job.count()).toBe(0);
  expect(await db.providerCall.count()).toBe(0);
});

it('applies only the signed-in buyer’s settled sample and matches a subsequent adaptive quote', async () => {
  env.STUDIO_COST_PER_MINUTE_CENTS = 400;
  const sample = await db.billingOrder.create({ data: {
    memberId: client.id, kind: 'SAMPLE', status: 'DELIVERED', style: 'Flat cartoon',
    targetSeconds: 30, brief: 'Private example', deliveredAt: new Date(), priceCents: 1800,
  } });
  await db.billingReservation.create({ data: { orderId: sample.id, memberId: client.id, status: 'SETTLED', amountCents: 1800 } });
  const result = await estimate();
  expect(result.standard).toEqual({ ...standard, priceCents: 3720, creditCents: 1800, totalCents: 1920 });
  expect((await estimate(proposal, (await account('CLIENT')).cookie)).standard)
    .toEqual({ ...standard, priceCents: 3720, totalCents: 3720 });
  const quoted = await post({ standard: true, kind: 'EPISODE', brief: 'Synthetic project' }, client.cookie, '/api/billing/orders');
  expect(quoted.statusCode, quoted.body).toBe(201);
  expect(quoted.json()).toMatchObject({ status: 'QUOTED', priceCents: 3720, creditCents: 1800, totalCents: 1920 });
  expect((await estimate()).standard).toEqual(result.standard);
  await db.billingOrder.update({ where: { id: quoted.json().id }, data: { acceptedAt: new Date(), status: 'RESERVED' } });
  expect((await estimate()).standard?.creditCents).toBe(0);
});

it('uses revisions, call, burst, per-order, monthly and price limits with exact fits and no unpriced fallback', async () => {
  env.STUDIO_CALL_CAP_CENTS = 1000;
  env.STUDIO_ORDER_CAP_CENTS = 192; // 160 for the 2-minute cut, plus 20% buffer.
  expect(await estimate()).toEqual({ minutes: 2, status: 'standard', maxMinutes: 2, standard });
  const blocked = { minutes: 2, status: 'over_limit', maxMinutes: 1, standard: null };
  env.STUDIO_ORDER_CAP_CENTS = 191;
  expect(await estimate()).toEqual(blocked);
  env.STUDIO_ORDER_CAP_CENTS = 1000;
  env.STUDIO_MONTHLY_CAP_CENTS = 191;
  expect(await estimate()).toEqual(blocked);
  env.STUDIO_MONTHLY_CAP_CENTS = 2000;
  env.STUDIO_BURST_CAP_CENTS = 159;
  expect(await estimate()).toEqual(blocked);
  env.STUDIO_BURST_CAP_CENTS = 0;
  env.STUDIO_CALL_CAP_CENTS = 79;
  expect(await estimate()).toEqual({ ...blocked, maxMinutes: null });
  env.STUDIO_CALL_CAP_CENTS = 200;
  env.STUDIO_COST_PER_MINUTE_CENTS = 9_999_999;
  expect(await estimate()).toEqual({ ...blocked, maxMinutes: null });
  env.STUDIO_COST_PER_MINUTE_CENTS = 250;
  env.STUDIO_CALL_CAP_CENTS = 0;
  expect(await estimate()).toEqual({ minutes: 2, status: 'paused', maxMinutes: null, standard: null });
});

it('blocks unauthorised, stale, paused and malformed requests, including attempts to send creative text or set prices', async () => {
  expect((await post(proposal, '')).statusCode).toBe(401);
  for (const role of ['OWNER', 'PRODUCER', 'REVIEWER']) {
    expect((await post(proposal, (await account(role)).cookie)).statusCode).toBe(403);
  }
  expect((await app.inject({ method: 'POST', url: endpoint, headers: { cookie: client.cookie }, payload: proposal })).statusCode).toBe(403);
  expect((await app.inject({ method: 'POST', url: endpoint, payload: proposal,
    headers: { cookie: client.cookie, 'x-studio-action': '1', 'x-studio-member': randomUUID() } })).statusCode).toBe(401);
  for (const patch of [{ memberId: client.id }, { priceCents: 100 }, { title: 'Private' }, { script: 'Secret' },
    { minutes: 2.5 }, { parts: [60, 59] }, { parts: [111, 9] }, { parts: [120] }, { structure: 'single' }]) {
    expect((await post({ ...proposal, ...patch })).statusCode).toBe(400);
  }
  await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: true } });
  expect(await estimate()).toEqual({ minutes: 2, status: 'paused', maxMinutes: null, standard: null });
  await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: false, intakeClosed: true } });
  expect((await post(proposal)).statusCode).toBe(409);
  await db.studioBinding.update({ where: { slot: 1 }, data: { intakeClosed: false } });
  await db.studioMember.update({ where: { id: client.id }, data: { ordersBlocked: true } });
  expect((await post(proposal)).statusCode).toBe(409);
  env.STUDIO_FULFILLMENT = 'native';
  expect((await post(proposal)).statusCode).toBe(409);
});
