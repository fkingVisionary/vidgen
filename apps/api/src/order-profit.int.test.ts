import { randomUUID } from 'node:crypto';
import type { OrderForecast } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { parseEnv } from './env.ts';
import { economics } from './order-profit.ts';

const db = useTestDatabase();
const env = parseEnv({
  NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: process.env.TEST_DATABASE_URL!,
  STUDIO_KIND: 'customer', STUDIO_ID: 'costs', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
  STUDIO_OVERHEAD_CENTS: '40',
});
const forecast: OrderForecast = {
  pricing: 'fixed', source: 'configured', observations: 0, generationCents: 30, bufferCents: 5, overheadCents: 65,
  suggestedCents: 200, stages: { research: 10, writing: 15, voice: 5, artwork: 0, review: 0, other: 0 },
};

async function member() {
  const row = await db.studioMember.create({
    data: { email: randomUUID() + '@example.test', name: 'Buyer', role: 'CLIENT', passwordHash: 'unused' },
  });
  return row.id;
}

function receipt(stage: string, spentMicros: bigint | null) {
  return {
    stage, spentMicros, maximumMicros: 30_001n, operationKey: randomUUID(),
    service: 'fixture', operation: 'test', model: 'test', settledAt: spentMicros === null ? null : new Date(),
  };
}

describe('owner order economics', () => {
  it('sums revisions before rounding, separates pending maximums and keeps quote data distinct from actuals', async () => {
    const memberId = await member();
    const data = { memberId, kind: 'SAMPLE', brief: 'Private', style: 'Private', targetSeconds: 30 };
    const [cancelled, quote] = await Promise.all([
      db.billingOrder.create({ data: {
        ...data, status: 'CANCELLED', startedAt: new Date(), operatorCostCents: 25, forecast, fulfillmentMode: 'native',
        productions: { create: [
          { mode: 'native', version: 1, capCents: 900, expenses: { create: [receipt('research', 6_300n), receipt('voice', 7_500n)] } },
          { mode: 'native', version: 2, capCents: 900, expenses: { create: [receipt('research', 6_200n), receipt('artwork', null)] } },
        ] },
      } }),
      db.billingOrder.create({ data: { ...data, status: 'QUOTED', forecast: { ...forecast, source: 'simulation' } } }),
    ]);
    await db.billingProfile.create({ data: { memberId, sandboxStatus: 'ending', sandboxPeriodEnd: new Date(Date.now() + 3600_000) } });
    const result = await economics(db, env, [cancelled, quote]);
    expect(result.get(cancelled.id)).toEqual({
      spentCents: 2, pendingCents: 4, stages: { research: 1, voice: 1 }, forecast,
      overheadCents: 40, simulated: false, subscription: 'ending',
    });
    expect(result.get(quote.id)).toMatchObject({
      spentCents: 0, pendingCents: 0, stages: {}, overheadCents: 0, subscription: 'ending', simulated: true,
    });
    expect(await economics(db, env, [])).toEqual(new Map());
    await db.billingProfile.update({ where: { memberId }, data: { sandboxPeriodEnd: new Date(0) } });
    expect((await economics(db, env, [quote])).get(quote.id)?.subscription).toBe('canceled');
  });

  it('uses the latest subscription status for each member and omits malformed legacy forecasts', async () => {
    const memberId = await member();
    const guest = await member();
    const data = { kind: 'SAMPLE', brief: 'Private', style: 'Private', targetSeconds: 30, forecast: { ...forecast, generationCents: 450 } };
    const first = await db.billingOrder.create({ data: { ...data, memberId, fulfillmentMode: 'rehearsal' } });
    const other = await db.billingOrder.create({ data: { ...data, memberId: guest } });
    const session = { memberId, checkoutExpiresAt: new Date(), periodEnd: new Date(Date.now() + 86_400_000), kind: 'monthly' };
    await db.stripeTestCheckout.createMany({ data: [
      { ...session, createdAt: new Date(0), requestId: randomUUID(), subscriptionId: 'old', status: 'canceled' },
      { ...session, createdAt: new Date(1), requestId: randomUUID(), subscriptionId: 'current', status: 'active' },
      { ...session, createdAt: new Date(2), requestId: randomUUID(), status: 'incomplete' },
    ] });
    const result = await economics(db, { ...env, STUDIO_BILLING: 'stripe_test' }, [first, other]);
    expect(result.get(first.id)).toMatchObject({ subscription: 'active', forecast: null, simulated: true });
    expect(result.get(other.id)).toMatchObject({ subscription: 'none', forecast: null, simulated: false });
  });

  it('only attributes the settled monthly part of a delivered order after verifying every funding source', async () => {
    const memberId = await member();
    const expiresAt = new Date('2027-01-15T05:00:00.000Z');
    const makeLot = (client: string, end: Date | null) => db.billingLot.create({
      data: { memberId: client, paymentId: 'payment-' + randomUUID(), amountCents: 20_000, expiresAt: end },
    });
    const monthly = await makeLot(memberId, expiresAt);
    const cash = await makeLot(memberId, null);
    const other = await makeLot(await member(), expiresAt);
    async function reserve(lotId: string, amountCents = 300, status = 'SETTLED', state = 'DELIVERED') {
      const order = await db.billingOrder.create({ data: {
        memberId, kind: 'EPISODE', targetSeconds: 600, style: 'Test', brief: 'Private',
        priceCents: 1100, creditCents: 100, status: state,
      } });
      await db.billingReservation.create({ data: {
        memberId, orderId: order.id, status, amountCents: 1000,
        allocations: { createMany: { data: [{ lotId, amountCents }, { lotId: cash.id, amountCents: 700 }] } },
      } });
      return order;
    }
    const mixed = await reserve(monthly.id);
    const invalid = [
      await reserve(other.id), await reserve(monthly.id, 299), await reserve(monthly.id, 300, 'RESERVED'),
      await reserve(monthly.id, 300, 'SETTLED', 'CANCELLED'),
    ];
    const result = await economics(db, env, [mixed, ...invalid]);
    expect(result.get(mixed.id)?.periods).toEqual([{ id: monthly.id, endsAt: expiresAt.toISOString(), fundedCents: 300 }]);
    for (const row of invalid) expect(result.get(row.id)?.periods).toBeUndefined();
    expect(JSON.stringify([...result.values()])).not.toContain('payment-');
  });
});
