import { randomUUID } from 'node:crypto';
import type { OrderProduction } from '@docengine/database';
import { ALL_MOCK, createProviders, OrderSpendError, TavilyResearchProvider } from '@docengine/providers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { creditPayment, refundPayment, releaseOrder, reserveOrder } from './billing-ledger.ts';
import { cents, managed, monthSpend, postSpend, productionCap, reserveSpend, spending } from './order-budget.ts';

const db = useTestDatabase();
const limits = {
  STUDIO_FULFILLMENT: 'native' as const, STUDIO_ORDER_CAP_CENTS: 1_000, STUDIO_MONTHLY_CAP_CENTS: 5_000,
  STUDIO_CALL_CAP_CENTS: 800, STUDIO_MAX_VIDEO_COST_USD: 20, STUDIO_MIN_MARGIN_PERCENT: 25, STUDIO_OVERHEAD_CENTS: 10,
};
const CENT = 10_000;
const request = (maxCostMicros: number) => ({ service: 'runware', operation: 'image', model: 'runware:400@4', maxCostMicros });

beforeEach(async () => {
  await db.studioBinding.create({ data: {
    slot: 1, workspaceId: 'spend-test', kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: 'native',
  } });
});

async function production(orderId: string, version: number, capCents: number) {
  const project = await db.project.create({ data: { slug: randomUUID(), title: 'Budget test', topic: 'Test' } });
  const job = await db.job.create({ data: {
    projectId: project.id, type: 'RESEARCH', phaseSeq: 0, status: 'RUNNING', lockedBy: randomUUID(), attempts: 1, lockedAt: new Date(),
  } });
  const lease = randomUUID();
  const run = await db.orderProduction.create({ data: {
    orderId, projectId: project.id, jobId: job.id, mode: 'native', version, capCents,
    state: 'RUNNING', lease, leaseUntil: new Date(Date.now() + 300_000),
  } });
  return { run, job, lease };
}

async function fundedRun({ priceCents = 4_000, creditCents = 0, operatorCostCents = 0, capCents = 1_000 } = {}) {
  const { id: memberId } = await db.studioMember.create({ data: {
    email: randomUUID() + '@example.test', name: 'Test buyer', role: 'CLIENT', passwordHash: 'unused',
  } });
  const { id: orderId } = await db.billingOrder.create({ data: {
    memberId, status: 'IN_PROGRESS', fulfillmentMode: 'native', quoteVersion: 1, acceptedAt: new Date(), startedAt: new Date(),
    kind: 'EPISODE', brief: 'Budget test', style: 'Paper', targetSeconds: 600, priceCents, creditCents, operatorCostCents, revisionLimit: 1,
  } });
  const paymentId = randomUUID();
  const amountCents = priceCents - creditCents;
  await db.$transaction(async tx => {
    await creditPayment(tx, { memberId, paymentId, eventId: randomUUID(), amountCents });
    await reserveOrder(tx, { memberId, orderId, amountCents });
  });
  return { ...(await production(orderId, 1, capCents)), memberId, orderId, paymentId };
}

const authorize = (run: OrderProduction, key: string, maximum: number, env = limits) =>
  reserveSpend({ db, env }, run, { lease: run.lease! }, key, request(maximum));

async function onlyOne(promises: Promise<unknown>[]) {
  const results = await Promise.allSettled(promises);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  for (const result of results) if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(OrderSpendError);
}

describe('order production authorization with isolated ledger rows', () => {
  it('compares measured costs with similar receipts and preserves the first unusual response before stopping', async () => {
    const { run, orderId } = await fundedRun();
    for (let i = 0; i < 8; i++) {
      const row = await authorize(run, 'base' + i, 50 * CENT);
      await postSpend(db, row.id, 50 * CENT, 'VENDOR');
    }
    const boundary = await authorize(run, 'boundary', 150 * CENT);
    await postSpend(db, boundary.id, 150 * CENT, 'VENDOR');
    const estimate = await authorize(run, 'estimate', 151 * CENT);
    await postSpend(db, estimate.id, 151 * CENT, 'MAXIMUM');
    expect(await db.studioSafetyEvent.count()).toBe(0);
    const high = await authorize(run, 'high', 200 * CENT);
    await postSpend(db, high.id, 151 * CENT, 'VENDOR');
    await postSpend(db, high.id, 151 * CENT, 'VENDOR');
    const incidents = await db.studioSafetyEvent.findMany();
    expect(incidents).toMatchObject([{ orderId, reason: 'SPIKE', limitMicros: 1_500_000n, observedMicros: 1_510_000n }]);
    expect(await db.studioBinding.findFirst()).toMatchObject({
      productionPaused: true, intakeClosed: true, safetyStopId: incidents[0]!.id,
    });
    await expect(authorize(run, 'blocked', 1)).rejects.toThrow(OrderSpendError);
    expect((await spending(db, orderId)).spent).toBe(8_520_000n);
  });

  it('stops a concurrent burst before issuing the second receipt and retains the first charge', async () => {
    const env = { ...limits, STUDIO_BURST_CAP_CENTS: 100 };
    const [a, b] = await Promise.all([fundedRun(), fundedRun()]);
    await onlyOne([authorize(a.run, 'one', 500_001, env), authorize(b.run, 'two', 500_001, env)]);
    expect(await db.orderSpend.count()).toBe(1);
    expect(await db.studioSafetyEvent.findMany()).toMatchObject([{
      reason: 'BURST', limitMicros: 1_000_000n, observedMicros: 1_000_002n,
    }]);
    await postSpend(db, (await db.orderSpend.findFirstOrThrow()).id, 400_000, 'VENDOR');
    expect(await monthSpend(db)).toBe(400_000n);
    await expect(authorize(b.run, 'blocked', 1, env)).rejects.toThrow(OrderSpendError);
  });

  it('carries unresolved requests across burst windows while allowing expired settled usage to roll off', async () => {
    const env = { ...limits, STUDIO_BURST_CAP_CENTS: 100 };
    const { run } = await fundedRun();
    const charged = await authorize(run, 'charged', 40 * CENT, env);
    await postSpend(db, charged.id, 40 * CENT, 'VENDOR');
    await authorize(run, 'pending', 60 * CENT, env);
    await db.orderSpend.updateMany({ data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    await authorize(run, 'allowed', 40 * CENT, env);
    await expect(authorize(run, 'rejected', 1, env)).rejects.toThrow(/15-minute/);
    expect(await db.orderSpend.count()).toBe(3);
  });

  it('requires a separate owner retry after accounting for a lost sample response and charges both bounds', async () => {
    const { run, orderId } = await fundedRun();
    await db.billingOrder.update({ where: { id: orderId }, data: { kind: 'SAMPLE', targetSeconds: 30 } });
    const key = 'sample:image:1:1';
    const prior = await authorize(run, key, CENT);
    await postSpend(db, prior.id, CENT, 'REVIEWED_MAXIMUM');
    await expect(authorize(run, key, CENT)).rejects.toThrow(/approval/);
    await db.billingOrderEvent.create({ data: {
      orderId, actorId: randomUUID(), action: 'RETRY_PRODUCTION', details: { version: 1 },
    } });
    await onlyOne([authorize(run, key, CENT), authorize(run, key, CENT)]);
    expect(await spending(db, orderId)).toEqual({ spent: BigInt(CENT), pending: BigInt(CENT) });
    expect(await db.orderSpend.count()).toBe(2);
  });

  it('stops repeated cheap operations per stage and order, including simultaneous revisions', async () => {
    const { run, orderId, lease } = await fundedRun();
    const c = { db, env: { ...limits, STUDIO_MAX_ORDER_CALLS: 2, STUDIO_MAX_STAGE_CALLS: 1 } };
    await onlyOne(['one', 'two'].map(key => reserveSpend(c, run, { lease }, key, request(1))));
    const receipt = await db.orderSpend.findFirstOrThrow();
    expect(receipt.stage).toBe('artwork');
    await postSpend(db, receipt.id, 1, 'VENDOR');
    const v2 = await production(orderId, 2, 1000);
    await db.billingOrder.update({ where: { id: orderId }, data: { revisionsUsed: 1 } });
    await expect(reserveSpend(c, v2.run, { lease: v2.lease }, 'third', request(1))).rejects.toThrow(/request limit/);
    const judge = { service: 'anthropic', model: 'test', operation: 'messages', maxCostMicros: 5 };
    const review = await reserveSpend(c, v2.run, { lease: v2.lease }, 'sample:qa:1', judge);
    expect(review.stage).toBe('review');
    await expect(reserveSpend(c, v2.run, { lease: v2.lease }, 'sample:plan:1', judge)).rejects.toThrow(/request limit/);
    expect(await db.orderSpend.count()).toBe(2);
  });

  it('does not repay a completed gate request when a replacement worker resumes the same phase', async () => {
    const { run, job } = await fundedRun();
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    const fetch = vi.fn(async () => Response.json({ results: [] }));
    const research = new TavilyResearchProvider({ apiKey: 'test', usdPerCredit: 0.008, fetch });
    const c = { db, env: limits, providers: { ...createProviders(ALL_MOCK), research } };
    const query = () => research.search({ query: 'restart' });
    await managed(c, run, { lease: run.lease! }, query);
    const lease = randomUUID();
    await db.orderProduction.update({ where: { id: run.id }, data: { lease } });
    await expect(managed(c, run, { lease }, query)).rejects.toThrow(OrderSpendError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('serializes monthly authorizations across clients, including a final fraction of a cent', async () => {
    const env = { ...limits, STUDIO_MONTHLY_CAP_CENTS: 100 };
    const [a, b] = await Promise.all([fundedRun(), fundedRun()]);
    await onlyOne([authorize(a.run, 'one', 500_001, env), authorize(b.run, 'two', 500_001, env)]);
    expect(await monthSpend(db)).toBe(500_001n);
    await authorize(a.run, 'last', 499_999, env);
    await expect(authorize(b.run, 'extra', 1, env)).rejects.toThrow(/monthly/i);
    expect(await monthSpend(db)).toBe(1_000_000n);
  });

  it('counts all revisions against one order cap and rejects a concurrent overspend', async () => {
    const { run, orderId } = await fundedRun({ capCents: 100 });
    const first = await authorize(run, 'first', 60 * CENT);
    await postSpend(db, first.id, 40 * CENT, 'VENDOR');
    await db.orderProduction.update({ where: { id: run.id }, data: { state: 'REVIEW' } });
    await db.billingOrder.update({ where: { id: orderId }, data: { status: 'REVISION_REQUESTED', revisionsUsed: 1 } });
    const next = await production(orderId, 2, 100);
    await expect(authorize(run, 'old', 1)).rejects.toThrow(OrderSpendError);
    await onlyOne(['second', 'third'].map(key => authorize(next.run, key, 30 * CENT + 1)));
    await authorize(next.run, 'last', 30 * CENT - 1);
    expect(await spending(db, orderId)).toEqual({ spent: 400_000n, pending: 600_000n });
    await expect(authorize(next.run, 'excess', 1)).rejects.toThrow(OrderSpendError);
  });

  it('uses net price after credit, staff costs and overhead, and obeys falling studio and video limits', async () => {
    const deal = { priceCents: 1_001, creditCents: 200, operatorCostCents: 90 };
    const { run } = await fundedRun(deal);
    expect(productionCap(limits, deal)).toBe(500);
    expect(productionCap(limits, { ...deal, creditCents: 1_001 })).toBe(0);
    expect(cents(1n)).toBe(1);
    expect(cents(10_001n)).toBe(2);
    await expect(authorize(run, 'margin', 500 * CENT + 1)).rejects.toThrow(OrderSpendError);
    await expect(authorize(run, 'video', 301 * CENT, { ...limits, STUDIO_MAX_VIDEO_COST_USD: 3 })).rejects.toThrow(OrderSpendError);
    await expect(authorize(run, 'studio', 301 * CENT, { ...limits, STUDIO_ORDER_CAP_CENTS: 300 })).rejects.toThrow(OrderSpendError);
    await authorize(run, 'exact', 500 * CENT);
    expect(await db.orderSpend.count()).toBe(1);
  });

  it('refuses non-integer, unsafe and above-call maximums before creating a receipt', async () => {
    const { run } = await fundedRun();
    for (const bad of [-1, 0.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 800 * CENT + 1]) {
      await expect(authorize(run, 'bad', bad)).rejects.toThrow(OrderSpendError);
    }
    await authorize(run, 'boundary', 800 * CENT);
    expect(await db.orderSpend.count()).toBe(1);
  });

  it('keeps old unresolved charges in the new UTC month until they are reconciled', async () => {
    const { run, orderId } = await fundedRun();
    const previous = await authorize(run, 'settled', 30 * CENT);
    await postSpend(db, previous.id, 29 * CENT, 'VENDOR');
    const unresolved = await authorize(run, 'unknown', 70 * CENT);
    await db.$executeRaw`UPDATE order_spend SET created_at =
      (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 millisecond'`;
    const env = { ...limits, STUDIO_MONTHLY_CAP_CENTS: 100 };
    expect(await monthSpend(db)).toBe(700_000n);
    await expect(authorize(run, 'blocked', 30 * CENT + 1, env)).rejects.toThrow(OrderSpendError);
    await postSpend(db, unresolved.id, 55 * CENT, 'VENDOR');
    expect(await monthSpend(db)).toBe(0n);
    await authorize(run, 'new', 100 * CENT, env);
    expect(await monthSpend(db)).toBe(1_000_000n);
    expect(await spending(db, orderId)).toEqual({ spent: 840_000n, pending: 1_000_000n });
  });

  it('deduplicates competing operation keys and accepts only identical settlement replays', async () => {
    const { run } = await fundedRun();
    await onlyOne([authorize(run, 'same', 10_000), authorize(run, 'same', 10_000)]);
    const receipt = await db.orderSpend.findFirstOrThrow();
    await Promise.all([postSpend(db, receipt.id, 70, 'VENDOR'), postSpend(db, receipt.id, 70, 'VENDOR')]);
    await expect(postSpend(db, receipt.id, 71, 'VENDOR')).rejects.toThrow(OrderSpendError);
    await expect(postSpend(db, receipt.id, 70, 'MAXIMUM')).rejects.toThrow(OrderSpendError);
    await expect(authorize(run, 'same', 10_000)).rejects.toThrow(OrderSpendError);
    expect(await monthSpend(db)).toBe(70n);
  });

  it('blocks stale leases, worker changes and old attempt numbers', async () => {
    const { run, job } = await fundedRun();
    const c = { env: limits, db };
    await expect(reserveSpend(c, run, { lease: randomUUID() }, 'changed', request(100))).rejects.toThrow(OrderSpendError);
    await db.orderProduction.update({ where: { id: run.id }, data: { leaseUntil: new Date(0) } });
    await expect(authorize(run, 'expired', 100)).rejects.toThrow(OrderSpendError);
    await expect(reserveSpend(c, run, { job: { ...job, lockedBy: randomUUID() } }, 'wrong', request(100))).rejects.toThrow(OrderSpendError);
    const current = await db.job.update({ where: { id: job.id }, data: { attempts: { increment: 1 } } });
    await expect(reserveSpend(c, run, { job }, 'stale', request(100))).rejects.toThrow(OrderSpendError);
    await reserveSpend(c, run, { job: current }, 'active', request(100));
    expect(await db.orderSpend.count()).toBe(1);
  });

  it('rechecks buyer debt, pending closure and released holds at authorization time', async () => {
    const { run, memberId, paymentId, orderId } = await fundedRun();
    await db.billingProfile.create({ data: { memberId, deletionRequestedAt: new Date() } });
    await expect(authorize(run, 'closing', 100)).rejects.toThrow(OrderSpendError);
    await db.billingProfile.update({ where: { memberId }, data: { deletionRequestedAt: null } });
    await db.$transaction(tx => refundPayment(tx, { memberId, paymentId, amountCents: 1, refundId: randomUUID(), eventId: randomUUID() }));
    await expect(authorize(run, 'debt', 100)).rejects.toThrow();
    await db.$transaction(tx => releaseOrder(tx, { memberId, orderId }));
    await expect(authorize(run, 'hold', 100)).rejects.toThrow(OrderSpendError);
    expect(await db.orderSpend.count()).toBe(0);
  });

  it('stops new authorizations on cancellation but settles work dispatched before it', async () => {
    const { run, orderId, memberId } = await fundedRun();
    const receipt = await authorize(run, 'sent', 100);
    await db.billingOrder.update({ where: { id: orderId }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await db.$transaction(tx => releaseOrder(tx, { memberId, orderId }));
    await expect(authorize(run, 'after', 100)).rejects.toThrow(OrderSpendError);
    await postSpend(db, receipt.id, 99, 'VENDOR');
    expect(await spending(db, orderId)).toEqual({ spent: 99n, pending: 0n });
  });

  it('raises a reviewed maximum for a late overage after cancellation, without replaying or reducing the charge', async () => {
    const { run, orderId } = await fundedRun();
    const receipt = await authorize(run, 'late', 100);
    await db.orderProduction.update({ where: { id: run.id }, data: { state: 'CANCELLED' } });
    await db.billingOrder.update({ where: { id: orderId }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await postSpend(db, receipt.id, 100, 'REVIEWED_MAXIMUM');
    await expect(postSpend(db, receipt.id, 101, 'VENDOR')).rejects.toThrow(/exceeded/);
    expect((await db.studioBinding.findFirstOrThrow()).productionPaused).toBe(true);
    await expect(postSpend(db, receipt.id, 99, 'VENDOR')).rejects.toThrow(/different charge/);
    expect(await spending(db, orderId)).toEqual({ spent: 101n, pending: 0n });
    expect(await db.orderSpend.count()).toBe(1);
  });

  it('records an overrun in full and pauses unrelated buyers until reviewed', async () => {
    const [a, b] = await Promise.all([fundedRun(), fundedRun()]);
    const receipt = await authorize(a.run, 'sent', 100);
    await expect(postSpend(db, receipt.id, 101, 'VENDOR')).rejects.toThrow(OrderSpendError);
    expect(await monthSpend(db)).toBe(101n);
    expect((await db.studioBinding.findUniqueOrThrow({ where: { slot: 1 } })).productionPaused).toBe(true);
    await expect(authorize(b.run, 'after', 1)).rejects.toThrow(/paused/i);
  });

  it('commits the maximum before dispatch, accounts for missing usage and blocks replay of settled jobs', async () => {
    const { run, job, orderId } = await fundedRun();
    const fetch = vi.fn(async () => {
      expect(await spending(db, orderId)).toEqual({ spent: 0n, pending: 16_000n });
      return Response.json({ results: [] });
    });
    const research = new TavilyResearchProvider({ apiKey: 'test', usdPerCredit: 0.008, fetch });
    const c = { db, env: limits, providers: { ...createProviders(ALL_MOCK), research } };
    const execute = () => managed(c, run, { job }, () => research.search({ query: 'private test request' }));
    await execute();
    expect(await spending(db, orderId)).toEqual({ spent: 16_000n, pending: 0n });
    await expect(execute()).rejects.toThrow(OrderSpendError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retains the full reservation on a lost response, blocking blind job retries before transport', async () => {
    const { run, job, orderId } = await fundedRun();
    const fetch = vi.fn(async () => { throw new Error('simulated timeout'); });
    const research = new TavilyResearchProvider({ apiKey: 'test', usdPerCredit: 0.008, fetch });
    const c = { db, env: limits, providers: { ...createProviders(ALL_MOCK), research } };
    const execute = () => managed(c, run, { job }, () => research.search({ query: 'private test request' }));
    await expect(execute()).rejects.toThrow(OrderSpendError);
    expect(await spending(db, orderId)).toEqual({ spent: 0n, pending: 16_000n });
    await expect(execute()).rejects.toThrow(OrderSpendError);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(await db.orderSpend.findFirst({ select: { model: true, operationKey: true, operation: true } }))).not.toContain('private test request');
  });
});
