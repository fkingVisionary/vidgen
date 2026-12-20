import { randomUUID } from 'node:crypto';
import type { BillingOrder } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { useTestDatabase } from '../../../test/helpers.ts';
import { verifyPreview } from './billing-delivery.ts';
import { creditPayment, ledgerBalance, refundPayment } from './billing-ledger.ts';
import { billingOrderRoutes } from './billing-orders.ts';
import type { AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { studioAuth } from './studio-auth.ts';
import { tokenHash } from './studio-binding.ts';

// Exercise the real request authentication, order, ledger and row lock paths.
// Media proofs and download streams have their own integration tests.
vi.mock('./billing-delivery.ts', () => ({
  prepareDelivery: vi.fn(async () => ({})),
  attachDelivery: vi.fn(async (tx: Tx, id: string) => {
    const o = await tx.billingOrder.findUniqueOrThrow({ where: { id } });
    return { version: (o.previewVersion ?? 0) + 1 };
  }),
  approveDelivery: vi.fn(async () => {}),
  verifyPreview: vi.fn(async () => {}),
}));

const db = useTestDatabase();
const base = '/api/billing/orders';
const defaults = parseEnv({
  DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test',
  STUDIO_ID: 'pilot', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
});
const sample = { kind: 'SAMPLE', brief: 'An excerpt on vintage cameras', style: 'Flat cartoon', targetSeconds: 30 };
const episode = { ...sample, kind: 'EPISODE', targetSeconds: 1_200 };
const quote = (priceCents = 2_000) => ({ priceCents, revisionLimit: 1, deliveryDays: 3, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
const accept = { quoteVersion: 1 };
const cancel = { reason: 'No longer needed' };
let app: FastifyInstance;
let env: typeof defaults;
type Identity = { id: string; cookie: string };
let buyer: Identity, other: Identity, owner: Identity;
async function identity(role: string) {
  const token = randomUUID();
  const m = await db.studioMember.create({
    data: {
      role, name: 'Test', email: token + '@example.com', passwordHash: 'unused',
      sessions: { create: { tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 3600_000) } },
    },
  });
  return { id: m.id, cookie: 'studio=' + token };
}
beforeEach(async () => {
  env = { ...defaults };
  const c = { db, env } as AppContainer;
  app = Fastify();
  app.setErrorHandler((e, _req, reply) => {
    if (e instanceof DomainError) return reply.code(e.httpStatus).send({ error: e.code });
    if (e instanceof ZodError) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    return reply.code(500).send({ error: String(e) });
  });
  await db.studioBinding.create({ data: { workspaceId: env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox' } });
  await studioAuth(app, c);
  await billingOrderRoutes(app, c);
  [buyer, other, owner] = await Promise.all([identity('CLIENT'), identity('CLIENT'), identity('OWNER')]);
});
afterEach(async () => { await app.close(); vi.clearAllMocks(); });

const fund = (amountCents = 100_000, paymentId: string = randomUUID()) =>
  db.$transaction(tx => creditPayment(tx, { memberId: buyer.id, amountCents, paymentId, eventId: randomUUID() }));
const balance = () => db.$transaction(tx => ledgerBalance(tx, buyer.id));
const get = (u: Identity, id = '') => app.inject({ method: 'GET', url: base + (id ? '/' + id : ''), headers: { cookie: u.cookie } });
const post = (u: Identity, path: string, payload: object = {}) =>
  app.inject({ method: 'POST', url: base + (path ? '/' + path : ''), headers: { cookie: u.cookie, 'x-studio-action': '1' }, payload });
async function save(u: Identity, path: string, payload: object = {}): Promise<BillingOrder> {
  const r = await post(u, path, payload);
  expect(r.statusCode, r.body).toBe(path ? 200 : 201);
  return r.json();
}
async function quoted(priceCents: number, brief = sample) {
  const draft = await save(buyer, '', brief);
  return save(owner, draft.id + '/quote', quote(priceCents));
}
async function preview(id: string) {
  await save(buyer, id + '/accept', accept);
  await save(owner, id + '/start');
  return save(owner, id + '/preview');
}

async function rehearsalCreative(minutes?: number) {
  env.STUDIO_FULFILLMENT = 'rehearsal';
  env.STUDIO_STANDARD_OFFER = {
    style: sample.style, sampleCents: 1_500, episodeCents: 20_000, episodeMinutes: 10, revisionLimit: 1, deliveryDays: 3,
  };
  env.STUDIO_PRICING = 'adaptive';
  env.STUDIO_REHEARSAL_CENTS_PER_MINUTE = minutes ? 2 : 10;
  env.STUDIO_CALL_CAP_CENTS = 5;
  env.STUDIO_ORDER_CAP_CENTS = 20;
  env.STUDIO_MONTHLY_CAP_CENTS = 20;
  await db.studioBinding.update({ where: { slot: 1 }, data: { fulfillmentMode: 'rehearsal' } });
  const scenes = ['Light', 'Lens', 'Print'].map(narration => ({
    visual: 'Camera', narration, caption: '', host: false, shot: 'wide', motion: 'still',
  }));
  return {
    kit: { name: 'Analogue', look: 'paper', color: '#abcdef', voice: 'warm', audience: '', tone: '' },
    script: 'Light\nLens\nPrint',
    board: {
      version: 1, mode: 'auto', approved: 0, title: 'Film', style: 'coast', research: '', host: null, accent: 'auto',
      speed: 'natural', format: 'shorts', captions: 'boxed', transition: 'cut', score: 'quiet', mix: 0,
      sfx: 'off', lettering: 'serif', outro: '', scenes,
      ...(minutes ? { episode: {
        minutes, structure: 'anthology',
        parts: ['First light', 'After dark'].map(title => ({ title, synopsis: 'Stories on film', seconds: minutes * 30 })),
      } } : {}),
    },
  };
}

describe('private prepaid order workflow', () => {
  it('scopes orders and costs, rejects forged prices and prevents non-buyers or wrong clients from accepting', async () => {
    const order = await quoted(1_100);
    expect((await get(other)).json()).toEqual({ orders: [], metrics: null });
    expect((await get(other, order.id)).statusCode).toBe(404);
    expect((await post(other, order.id + '/accept', accept)).statusCode).toBe(404);
    expect((await post(other, order.id + '/cancel', cancel)).statusCode).toBe(404);
    expect((await post(owner, order.id + '/accept', accept)).statusCode).toBe(403);
    expect((await post(buyer, order.id + '/quote', quote())).statusCode).toBe(403);
    expect((await post(buyer, order.id + '/accept', { ...accept, priceCents: 1 })).statusCode).toBe(400);
    expect((await post(owner, order.id + '/quote', quote(1.5))).statusCode).toBe(400);
    expect((await post(buyer, '', { ...sample, memberId: other.id })).statusCode).toBe(400);
    expect((await post(buyer, '', { ...sample, targetSeconds: 45 })).statusCode).toBe(400);
    expect((await post(buyer, '', { kind: 'SAMPLE', brief: 'A pilot', standard: true })).statusCode).toBe(409);
    expect((await get(await identity('PRODUCER'))).statusCode).toBe(403);
    expect((await get(await identity('REVIEWER'))).statusCode).toBe(403);
    const support = { supportMinutes: 15, operatorCostCents: 390 };
    await save(owner, order.id + '/support', support);
    await save(owner, order.id + '/support', support);
    expect((await get(owner)).json().metrics).toMatchObject(support);
    expect((await get(buyer, order.id)).json()).toMatchObject({ supportMinutes: null, operatorCostCents: null });
    expect((await get(buyer)).json().metrics).toBeNull();
    expect(await db.billingReceipt.count()).toBe(0);
  });

  it('reserves only the current quote and rejects expired, unfunded and closing accounts', async () => {
    const { id } = await quoted(1_750);
    expect((await post(buyer, id + '/accept', accept)).json().error).toBe('INSUFFICIENT_CREDIT');
    await fund(2_000);
    const updated = await save(owner, id + '/quote', quote(1_800));
    expect(updated.quoteVersion).toBe(2);
    expect((await post(buyer, id + '/accept', accept)).statusCode).toBe(409);
    await db.billingOrder.update({ where: { id }, data: { expiresAt: new Date(0) } });
    expect((await post(buyer, id + '/accept', { quoteVersion: 2 })).statusCode).toBe(409);
    await save(owner, id + '/quote', quote(1_650));
    await db.billingProfile.create({ data: { memberId: buyer.id, deletionRequestedAt: new Date() } });
    expect((await post(buyer, id + '/accept', { quoteVersion: 3 })).statusCode).toBe(409);
    expect((await post(buyer, '', sample)).statusCode).toBe(409);
    expect((await save(buyer, id + '/cancel', cancel)).status).toBe('CANCELLED');
    expect(await balance()).toMatchObject({ reservedCents: 0, availableCents: 2_000 });
  });

  it('keeps a storyboard on the rehearsal worker through re-quoting, stale acceptance and retries', async () => {
    const creative = await rehearsalCreative();
    await fund(2_000);
    const { id } = await save(buyer, '', { kind: 'SAMPLE', standard: true, requestId: randomUUID(), brief: sample.brief, creative });
    expect((await get(other, id)).statusCode).toBe(404);
    env.STUDIO_FULFILLMENT = 'off';
    expect((await post(owner, id + '/quote', quote(1_600))).statusCode).toBe(409);
    expect((await post(buyer, id + '/accept', accept)).statusCode).toBe(409);
    env.STUDIO_FULFILLMENT = 'rehearsal';
    env.STUDIO_CALL_CAP_CENTS = 4;
    expect((await post(owner, id + '/quote', quote(1_600))).statusCode).toBe(409);
    env.STUDIO_CALL_CAP_CENTS = 5;
    const updated = await save(owner, id + '/quote', quote(1_600));
    expect(updated).toMatchObject({ quoteVersion: 2, creative });
    expect((await post(buyer, id + '/accept', accept)).statusCode).toBe(409);
    expect(await balance()).toMatchObject({ reservedCents: 0, availableCents: 2_000 });
    for (let attempt = 0; attempt < 2; attempt++) {
      const reserved = await save(buyer, id + '/accept', { quoteVersion: 2 });
      expect(reserved.production).toMatchObject({ mode: 'rehearsal', state: 'QUEUED' });
    }
    expect(await db.orderProduction.count({ where: { orderId: id } })).toBe(1);
    expect((await post(owner, id + '/start')).statusCode).toBe(409);
    expect(await balance()).toMatchObject({ reservedCents: 1_600, availableCents: 400 });
  });

  it('keeps a long custom storyboard available for review or cancellation without enabling funding or manual work', async () => {
    const creative = await rehearsalCreative(30);
    env.STUDIO_PRICING = 'fixed';
    const request = {
      requestId: randomUUID(), kind: 'EPISODE', brief: sample.brief, creative, style: 'Storyboard episode', targetSeconds: 1800,
    };
    const pending = await save(buyer, '', request);
    expect(pending).toMatchObject({ status: 'REQUESTED', targetSeconds: 1800, creative, priceCents: null, quoteVersion: 0 });
    const { id } = pending;
    expect(await db.billingOrder.findUniqueOrThrow({ where: { id } })).toMatchObject({ fulfillmentMode: 'rehearsal' });
    expect((await save(buyer, '', request)).id).toBe(id);
    expect((await post(owner, id + '/quote', quote(90_000))).statusCode).toBe(409);
    expect((await post(buyer, id + '/accept', accept)).statusCode).toBe(409);
    expect((await post(owner, id + '/start')).statusCode).toBe(409);
    expect((await save(buyer, id + '/cancel', cancel)).status).toBe('CANCELLED');
    expect(await db.orderProduction.count()).toBe(0);
    expect(await db.billingReservation.count()).toBe(0);
  });

  it('quotes and re-quotes a custom running order only inside the current sandbox limits', async () => {
    const creative = await rehearsalCreative(2);
    env.STUDIO_PRICING = 'fixed';
    const request = {
      requestId: randomUUID(), kind: 'EPISODE', brief: sample.brief, creative, style: 'Storyboard episode', targetSeconds: 120,
    };
    await fund(2_000);
    const { id } = await save(buyer, '', request);
    const initial = await save(owner, id + '/quote', quote(1_500));
    expect(initial).toMatchObject({ status: 'QUOTED', quoteVersion: 1, targetSeconds: 120, creative });
    const revised = await save(owner, id + '/quote', quote(1_600));
    expect(revised).toMatchObject({ quoteVersion: 2, targetSeconds: 120, creative });
    expect((await post(buyer, id + '/accept', accept)).statusCode).toBe(409);
    env.STUDIO_BURST_CAP_CENTS = 3;
    expect((await post(buyer, id + '/accept', { quoteVersion: 2 })).statusCode).toBe(409);
    expect(await balance()).toMatchObject({ reservedCents: 0, availableCents: 2_000 });
    env.STUDIO_BURST_CAP_CENTS = 5;
    const held = await save(buyer, id + '/accept', { quoteVersion: 2 });
    expect(held.production).toMatchObject({ mode: 'rehearsal', state: 'QUEUED' });
    expect(await balance()).toMatchObject({ reservedCents: 1_600, availableCents: 400 });
    expect((await post(owner, id + '/start')).statusCode).toBe(409);
  });

  it('requires an exact catalogue duration and preserves an existing standard episode on retry', async () => {
    const creative = await rehearsalCreative(2);
    const request = { requestId: randomUUID(), kind: 'EPISODE', brief: sample.brief, creative };
    const standard = { ...request, standard: true };
    expect((await post(buyer, '', standard)).statusCode).toBe(409);
    env.STUDIO_STANDARD_OFFER!.episodeMinutes = 2;
    expect((await post(buyer, '', { ...request, style: 'Storyboard episode', targetSeconds: 120 })).statusCode).toBe(409);
    const order = await save(buyer, '', standard);
    expect(order).toMatchObject({ status: 'QUOTED', quoteVersion: 1, targetSeconds: 120, creative });
    env.STUDIO_STANDARD_OFFER!.episodeMinutes = 10;
    expect(await save(buyer, '', standard)).toMatchObject({ id: order.id, targetSeconds: 120, creative });
    expect((await post(buyer, '', { ...standard, brief: 'Changed brief' })).statusCode).toBe(409);
    expect((await post(buyer, '', { ...standard, requestId: randomUUID() })).statusCode).toBe(409);
    expect(await db.billingOrder.count()).toBe(1);
  });

  it('preserves private episode narration on retry without copying it to the trailer, alerts or event log', async () => {
    const creative = await rehearsalCreative(2);
    env.STUDIO_STANDARD_OFFER!.episodeMinutes = 2;
    const plan = creative.board.episode!;
    const marker = 'Synthetic backstage narration';
    const first = { ...plan.parts[0]!, narration: marker + '\nFrame by frame. 🎞️', pace: 'relaxed', style: 'noir', host: false };
    const requestId = randomUUID();
    function request(changes: Partial<typeof first> = {}) {
      const episode = { ...plan, parts: [{ ...first, ...changes }, plan.parts[1]] };
      return { requestId, kind: 'EPISODE', standard: true, brief: sample.brief,
        creative: { ...creative, board: { ...creative.board, episode } } };
    }
    const payload = request();
    const { id } = await save(buyer, '', payload);
    expect(await save(buyer, '', payload)).toMatchObject({ id, creative: payload.creative, quoteVersion: 1 });
    for (const edit of [{ narration: first.narration + '!' }, { pace: 'energetic' }, { style: 'paper' }, { host: true }]) {
      const conflict = await post(buyer, '', request(edit));
      expect(conflict.statusCode).toBe(409);
      expect(conflict.body).not.toContain(marker);
    }
    for (const reader of [buyer, owner]) {
      const detail = await get(reader, id);
      expect(detail.headers['cache-control']).toBe('private, no-store');
      expect(detail.json().creative).toEqual(payload.creative);
      expect(detail.json().creative.script).toBe('Light\nLens\nPrint');
    }
    expect((await get(other, id)).statusCode).toBe(404);
    expect((await get(other)).json().orders).toEqual([]);
    expect((await get(await identity('REVIEWER'), id)).statusCode).toBe(403);
    const inbox = await get(buyer, 'updates');
    expect(inbox.json().items).toContainEqual(expect.objectContaining({ orderId: id, message: 'The studio sent a quote.' }));
    expect(inbox.body).not.toContain(marker);
    const events = await db.billingOrderEvent.findMany({ where: { orderId: id } });
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain(marker);
    expect(await db.billingOrder.count()).toBe(1);
    expect(await db.billingReservation.count()).toBe(0);
    expect(await db.orderProduction.count()).toBe(0);
  });

  it('omits only episode narration on compact polls and requires the same permissions for the full script', async () => {
    const creative = await rehearsalCreative(30);
    const plan = creative.board.episode!;
    const input = { kind: 'EPISODE', brief: sample.brief, style: 'Storyboard episode', targetSeconds: 1800 };
    const marker = 'Synthetic opening line';
    const parts = plan.parts.map((part, i) => ({
      ...part, narration: marker + ' ' + i, pace: 'natural', style: 'paper', host: false,
    }));
    const scripted = { ...creative, board: { ...creative.board, episode: { ...plan, parts } } };
    const payload = { ...input, requestId: randomUUID(), creative: scripted };
    expect((await post(buyer, '', { ...payload, episodeScriptOmitted: true })).statusCode).toBe(400);
    const { id } = await save(buyer, '', payload);
    const plain = await save(buyer, '', { ...input, requestId: randomUUID(), creative });
    const poll = (user: Identity, value = '1') => app.inject({
      method: 'GET', url: base + '?omitScripts=' + value, headers: { cookie: user.cookie },
    });
    for (const reader of [buyer, owner]) {
      const compact = await poll(reader);
      expect(compact.statusCode).toBe(200);
      expect(compact.headers['cache-control']).toBe('private, no-store');
      expect(compact.body).not.toContain(marker);
      const rows: BillingOrder[] = compact.json().orders;
      const summary = rows.find(row => row.id === id)!;
      expect(summary.episodeScriptOmitted).toBe(true);
      expect(summary.creative).toEqual({ ...creative, board: { ...creative.board, episode: {
        ...plan, parts: parts.map(({ narration: _, ...part }) => part),
      } } });
      expect(rows.find(row => row.id === plain.id)).not.toHaveProperty('episodeScriptOmitted');
      const detail = (await get(reader, id)).json();
      expect(detail).not.toHaveProperty('episodeScriptOmitted');
      expect(detail.creative).toEqual(scripted);
    }
    expect((await get(buyer)).json().orders).toContainEqual(expect.objectContaining({ id, creative: scripted }));
    expect((await poll(other)).json().orders).toEqual([]);
    expect((await get(other, id)).statusCode).toBe(404);
    expect((await poll(await identity('PRODUCER'))).statusCode).toBe(403);
    expect((await poll(buyer, '1&omitScripts=1')).statusCode).toBe(400);
  });

  it('limits new briefs without counting old expired quotes as active work', async () => {
    await db.billingOrder.createMany({
      data: Array.from({ length: 20 }, () => ({
        ...sample, memberId: buyer.id, status: 'QUOTED', quoteVersion: 1, priceCents: 100, expiresAt: new Date(0),
      })),
    });
    expect((await post(buyer, '', sample)).statusCode).toBe(429);
    await db.billingOrder.updateMany({ where: { memberId: buyer.id }, data: { createdAt: new Date(0), status: 'REQUESTED' } });
    expect((await post(buyer, '', sample)).statusCode).toBe(429);
    await db.billingOrder.updateMany({ where: { memberId: buyer.id }, data: { status: 'QUOTED' } });
    expect((await save(buyer, '', sample)).status).toBe('REQUESTED');
  });

  it('leaves overdue holds visible until the client cancels before production, releasing only once', async () => {
    await fund(2_000);
    const { id } = await quoted(1_750);
    await save(buyer, id + '/accept', accept);
    await db.billingOrder.update({ where: { id }, data: { acceptedAt: new Date(0), expiresAt: new Date(0) } });
    expect((await get(buyer, id)).json()).toMatchObject({ status: 'RESERVED', dueAt: '1970-01-04T00:00:00.000Z' });
    expect(await balance()).toMatchObject({ reservedCents: 1_750, availableCents: 250 });
    await db.billingProfile.create({ data: { memberId: buyer.id, deletionRequestedAt: new Date() } });
    await Promise.all([save(buyer, id + '/cancel', cancel), save(buyer, id + '/cancel', cancel)]);
    expect(await balance()).toMatchObject({ reservedCents: 0, availableCents: 2_000 });
    expect(await db.billingOrderEvent.count({ where: { orderId: id, action: 'CANCELLED' } })).toBe(1);
    expect((await post(owner, id + '/start')).statusCode).toBe(409);
  });

  it('checks the current preview, bounds revisions and charges once on explicit approval, never on timeout', async () => {
    await fund(10_000);
    const { id } = await quoted(2_750);
    const holds = await Promise.all([save(buyer, id + '/accept', accept), save(buyer, id + '/accept', accept)]);
    expect(holds[0].dueAt).toBeTruthy();
    expect(await balance()).toMatchObject({ reservedCents: 2_750, availableCents: 7_250 });
    await save(owner, id + '/start');
    expect((await post(buyer, id + '/cancel', cancel)).statusCode).toBe(409);
    const first = await save(owner, id + '/preview');
    expect(first).toMatchObject({ previewVersion: 1, status: 'IN_REVIEW', downloadUrl: null });
    expect((await post(other, id + '/approve', { version: 1 })).statusCode).toBe(404);
    expect(verifyPreview).not.toHaveBeenCalled();
    await save(buyer, id + '/revise', { version: 1, notes: 'Change the opening.' });
    const second = await save(owner, id + '/preview');
    expect(second).toMatchObject({ revisionsUsed: 1, previewVersion: 2 });
    expect((await post(buyer, id + '/revise', { version: 2, notes: 'One more.' })).statusCode).toBe(409);
    expect((await post(buyer, id + '/approve', { version: 1 })).statusCode).toBe(409);
    vi.mocked(verifyPreview).mockRejectedValueOnce(new ConflictError('Missing master'));
    expect((await post(buyer, id + '/approve', { version: 2 })).statusCode).toBe(409);
    await db.billingOrder.update({ where: { id }, data: { acceptedAt: new Date(0), expiresAt: new Date(0) } });
    expect((await get(buyer, id)).json()).toMatchObject({ status: 'IN_REVIEW', downloadUrl: null });
    expect(await balance()).toMatchObject({ reservedCents: 2_750 });
    await db.billingProfile.create({ data: { memberId: buyer.id, deletionRequestedAt: new Date() } });
    expect((await post(buyer, id + '/approve', { version: 2 })).statusCode).toBe(409);
    await db.billingProfile.update({ where: { memberId: buyer.id }, data: { deletionRequestedAt: null } });
    const approved = await Promise.all([1, 2].map(() => save(buyer, id + '/approve', { version: 2 })));
    for (const result of approved) expect(result).toMatchObject({ status: 'DELIVERED', approvedVersion: 2, downloadUrl: base + '/' + id + '/delivery/2/master' });
    expect(await balance()).toMatchObject({ reservedCents: 0, availableCents: 7_250 });
    expect(await db.billingReceipt.count({ where: { orderId: id } })).toBe(2);
    expect(await db.billingOrderEvent.count({ where: { orderId: id, action: 'DELIVERED' } })).toBe(1);
    expect((await post(owner, id + '/cancel', cancel)).statusCode).toBe(409);
  });

  it('allocates one paid sample across concurrent quotes and restores it when the winning order is cancelled', async () => {
    await fund(100_000);
    for (const price of [1_900, 1_200]) {
      const { id } = await quoted(price);
      await preview(id);
      await save(buyer, id + '/approve', { version: 1 });
    }
    const first = await quoted(20_000, episode);
    const otherQuote = await quoted(20_000, episode);
    expect(first).toMatchObject({ creditCents: 1_900, totalCents: 18_100 });
    const competing = await Promise.all([first, otherQuote].map(q => post(buyer, q.id + '/accept', accept)));
    expect(competing.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const winner = competing.find(r => r.statusCode === 200)!.json().id;
    const next = winner === first.id ? otherQuote : first;
    expect(await balance()).toMatchObject({ reservedCents: 18_100 });
    await save(buyer, winner + '/cancel', cancel);
    expect(await balance()).toMatchObject({ reservedCents: 0 });
    await preview(next.id);
    await save(buyer, next.id + '/approve', { version: 1 });
    expect(await quoted(22_000, episode)).toMatchObject({ creditCents: 0, totalCents: 22_000 });
    expect((await get(owner)).json().metrics).toMatchObject({
      revenueCents: 21_200, reservedCents: 0, sampleCreditsCents: 1_900, deliveredOrders: 3,
      repeatClients: 1, repeatEpisodeClients: 0, deliveredEpisodes: 1, cancelledOrders: 1,
    });
  });

  it('caps sample credit at the episode price and blocks delivery when funding was reversed', async () => {
    await fund(2_000, 'one');
    const sampleOrder = await quoted(2_000);
    await preview(sampleOrder.id);
    await save(buyer, sampleOrder.id + '/approve', { version: 1 });
    const free = await quoted(1_500, episode);
    expect(free).toMatchObject({ totalCents: 0, creditCents: 1_500 });
    await preview(free.id);
    await db.$transaction(tx => refundPayment(tx, { paymentId: 'one', eventId: 'reversed', amountCents: 2_000, refundId: 'refund', reason: 'CHARGEBACK' }));
    expect((await post(buyer, free.id + '/approve', { version: 1 })).json().error).toBe('CREDIT_REVERSED');
    expect((await get(buyer, free.id)).json().downloadUrl).toBeNull();
    await save(owner, free.id + '/cancel', cancel);
    await fund(2_000);
    const replacement = await quoted(1_500, episode);
    await preview(replacement.id);
    await save(buyer, replacement.id + '/approve', { version: 1 });
    expect(await db.billingReservation.count()).toBe(1);
    expect(await balance()).toMatchObject({ availableCents: 0, reservedCents: 0, owedCents: 0 });
  });
});
