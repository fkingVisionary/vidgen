import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { creditPayment, refundPayment, reserveOrder, settleOrder } from './billing-ledger.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding } from './studio-binding.ts';
import { studioCommand } from './studio-command.ts';

const db = useTestDatabase();
const id = randomUUID();
const owner = randomUUID();
const day = 86_400_000;
const env = parseEnv({
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!,
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'command', STUDIO_BILLING: 'sandbox',
  STUDIO_FULFILLMENT: 'rehearsal', STUDIO_ORDER_LIMIT: '5', STUDIO_RESERVED_SLOTS: '1',
  STUDIO_MONTHLY_CAP_CENTS: '5000', STUDIO_OVERHEAD_CENTS: '50',
  STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(), WORKER_ENABLED: 'false',
  STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Cartoon', episodeMinutes: 2, episodeCents: 32000, sampleCents: 1800,
    deliveryDays: 4, revisionLimit: 1 }),
});
const member = (id: string, role = 'CLIENT') => ({ id, role, email: id + '@example.test', name: 'Secret name', passwordHash: 'Secret hash' });
const order = { memberId: id, kind: 'SAMPLE', brief: 'Secret brief', targetSeconds: 30, style: 'Secret style' };
const run = { mode: 'rehearsal', capCents: 500, version: 1 };
const operation = { service: 'Secret vendor', operation: 'Secret operation', model: 'Secret model', operationKey: 'Secret key' };
async function read() {
  const result = await studioCommand({ db, env });
  expect(JSON.stringify(result)).not.toMatch(/secret|@example|paymentId|tokenHash|password|lease|provider/i);
  return result;
}

describe('customer studio command centre', () => {
  beforeEach(async () => {
    await assertStudioBinding(db, env);
    await db.studioMember.createMany({ data: [member(owner, 'OWNER'), member(id)] });
  });

  it('recognises settled net deliveries only, includes cancellations and unresolved charges, and separates reversals', async () => {
    const now = new Date();
    const sale = await db.billingOrder.create({ data: {
      ...order, status: 'DELIVERED', deliveredAt: now, priceCents: 2000, creditCents: 200, operatorCostCents: 100, fulfillmentMode: 'rehearsal',
      productions: { create: [1, 2].map(version => ({
        ...run, version, state: 'DELIVERED',
        expenses: { create: { ...operation, maximumMicros: 8000n, spentMicros: 5000n, settledAt: now } },
      })) },
    } });
    await db.billingOrder.create({ data: {
      ...order, status: 'CANCELLED', cancelledAt: now, operatorCostCents: 10,
      productions: { create: { ...run, state: 'CANCELLED', expenses: { create: [
        { ...operation, maximumMicros: 90_000n, spentMicros: 80_001n, settledAt: now },
        { ...operation, operationKey: 'Secret lost', maximumMicros: 100_000n },
      ] } } },
    } });
    const paymentId = randomUUID();
    await db.$transaction(async tx => {
      await creditPayment(tx, { memberId: id, eventId: randomUUID(), paymentId, amountCents: 5000 });
      await reserveOrder(tx, { memberId: id, orderId: sale.id, amountCents: 1800 });
      await settleOrder(tx, { memberId: id, orderId: sale.id });
      await refundPayment(tx, { memberId: id, eventId: randomUUID(), paymentId, refundId: randomUUID(), amountCents: 200 });
      await refundPayment(tx, { memberId: id, eventId: randomUUID(), paymentId, refundId: randomUUID(), amountCents: 50, reason: 'CHARGEBACK' });
    });
    const report = await read();
    for (const period of Object.values(report.periods)) {
      expect(period).toMatchObject({ revenueCents: 1800, delivered: 1, cancelled: 1, generationCents: 1, pendingCents: 10,
        cancellationCostCents: 9, operatorCents: 110, overheadCents: 100, unverified: 0, contributionCents: 1570 });
    }
    expect(report.support).toMatchObject({ refunds: 1, refundCents: 200, chargebacks: 1, chargebackCents: 50 });
    await db.billingReceipt.updateMany({ where: { orderId: sale.id, kind: 'SETTLE' }, data: { amountCents: 500 } });
    expect((await read()).periods.today).toMatchObject({ revenueCents: 0, unverified: 1, contributionCents: -230 });
  });

  it('separates open complaints, blocked accounts, mirrored plans and pending applicants', async () => {
    const blocked = randomUUID(), closing = randomUUID(), late = randomUUID();
    await db.studioMember.createMany({ data: [{ ...member(blocked), ordersBlocked: true }, member(closing), member(late)] });
    const periodEnd = new Date(Date.now() + day);
    await db.billingProfile.createMany({ data: [
      { memberId: id, sandboxStatus: 'active', sandboxPeriodEnd: periodEnd },
      { memberId: closing, deletionRequestedAt: new Date() },
    ] });
    await db.studioPlan.createMany({ data: [id, blocked, closing, late].map(memberId => ({
      memberId, tier: 'creator', status: memberId === late ? 'past_due' : 'active', slots: 2, priceCents: 64000, periodEnd,
    })) });
    await db.studioProspect.create({ data: { tokenHash: 'Secret token', status: 'waitlisted', source: 'web',
      campaign: 'Secret', segment: 'Secret', referral: '' } });
    await db.studioCase.createMany({ data: ['DISPUTE','RIGHTS','REFUND','REFUND'].map((category, i) => ({
      memberId: id, actorId: owner, category, message: 'Secret complaint', resolvedAt: i === 3 ? new Date() : null,
    })) });
    expect(await read()).toMatchObject({
      activeCustomers: 2, activeSubscriptions: 1, pastDue: 1, waitlisted: 1,
      support: { disputes: 1, rights: 1, refundRequests: 1, refunds: 0, refundCents: 0 },
    });
    await expect(studioCommand({ db, env: { ...env, STUDIO_ID: 'different' } })).rejects.toThrow(/binding/);
  });

  it('counts only current holds and scheduled work, preserves spending commitments and reports missing caps safely', async () => {
    const active = { ...order, acceptedAt: new Date(), status: 'IN_PROGRESS', deliveryDays: 1 };
    const held = await db.billingOrder.create({ data: {
      ...active, fulfillmentMode: 'rehearsal', revisionsUsed: 1,
      productions: { create: [1, 2].map(version => ({ ...run, version, state: 'HELD', reason: 'Secret provider response' })) },
    } });
    const manual = await db.billingOrder.create({ data: { ...active, deliveryDays: 2 } });
    await db.billingOrder.create({ data: { ...active, status: 'IN_REVIEW' } });
    const queued = await db.billingOrder.create({ data: {
      ...active, deliveryDays: 3, fulfillmentMode: 'rehearsal',
      productions: { create: { ...run, expenses: { create: { ...operation, maximumMicros: 12_345n } } } },
    } });
    await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: true, intakeClosed: true } });
    const report = await read();
    expect(report).toMatchObject({
      productionPaused: true, intakeClosed: true,
      schedule: { totalSlots: 5, reservedSlots: 1, customerSlots: 4, activeOrders: 4, freeSlots: 0, awaitingReview: 1, held: 1, queueCount: 1 },
      failures: [{ orderId: held.id, version: 2 }],
      upcoming: [{ orderId: held.id, state: 'HELD' }, { orderId: manual.id, state: 'MANUAL' }, { orderId: queued.id, state: 'QUEUED' }],
      budget: { limitCents: 5000, usedCents: 2, committedCents: 998, freeCents: 4000 },
    });
    await db.billingOrder.update({ where: { id: manual.id }, data: { fulfillmentMode: 'rehearsal' } });
    const missing = await read();
    expect(missing.budget).toBeNull();
    expect(missing.upcoming[1]?.state).toBe('MISSING');
    expect(await db.billingReceipt.count()).toBe(0);
    expect(await db.orderSpend.count()).toBe(1);
    expect(await db.orderProduction.count()).toBe(3);
  });

  it('prepares a local morning brief without replaying events from before the overnight window', async () => {
    const { overnight } = await read();
    const start = new Date(overnight.from);
    expect(start.getUTCHours()).toBe(8); // 18:00 Brisbane
    const event = (action: string, createdAt: Date) => ({ actorId: owner, action, createdAt, details: { internal: 'Secret detail' } });
    await db.billingOrder.create({ data: {
      ...order, status: 'DELIVERED', deliveredAt: start, priceCents: 0,
      events: { create: [event('PRODUCTION_HELD', new Date(+start - 1)), event('PRODUCTION_HELD', start),
        event('RECOVERY_SCHEDULED', start), event('QA_PASSED', start)] },
    } });
    expect((await read()).overnight).toMatchObject({ delivered: 1, previews: 1, holds: 1, recoveries: 1 });
  });
});

it('counts only the latest confirmed local checkout per customer in a test ledger', async () => {
  const testEnv = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, STUDIO_ID: 'command-stripe',
    STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'stripe_test',
    STUDIO_PUBLIC_URL: 'https://studio.example', STRIPE_TEST_SECRET_KEY: 'sk_test_offline',
    STRIPE_TEST_WEBHOOK_SECRET: 'whsec_offline', STRIPE_TEST_TOPUP_CENTS: '1500', STRIPE_TEST_MONTHLY_CENTS: '5000',
    STRIPE_TEST_TOPUP_PRICE_ID: 'price_once', STRIPE_TEST_MONTHLY_PRICE_ID: 'price_plan',
    STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(), WORKER_ENABLED: 'false',
  });
  await assertStudioBinding(db, testEnv);
  await db.studioMember.create({ data: member(id) });
  const checkout = { memberId: id, kind: 'monthly', checkoutExpiresAt: new Date(), periodEnd: new Date(Date.now() + day) };
  await db.stripeTestCheckout.createMany({ data: [
    { ...checkout, requestId: randomUUID(), subscriptionId: 'Secret old', status: 'canceled', createdAt: new Date(Date.now() - 2 * day) },
    { ...checkout, requestId: randomUUID(), subscriptionId: 'Secret latest', status: 'active', createdAt: new Date(Date.now() - day) },
    { ...checkout, requestId: randomUUID(), status: 'incomplete' },
  ] });
  const report = await studioCommand({ db, env: testEnv });
  expect(report).toMatchObject({ activeCustomers: 1, activeSubscriptions: 1, pastDue: 0 });
  expect(JSON.stringify(report)).not.toMatch(/secret|checkout|subscriptionId|sk_test/i);
  await db.stripeTestCheckout.updateMany({ where: { status: 'active' }, data: { periodEnd: new Date(Date.now() - 1) } });
  expect(await studioCommand({ db, env: testEnv })).toMatchObject({ activeSubscriptions: 0, pastDue: 1 });
});
