import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { parseEnv } from './env.ts';
import { forecast } from './order-forecast.ts';

const db = useTestDatabase();
const env = {
  ...parseEnv({ NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL! }),
  STUDIO_FULFILLMENT: 'native' as const, STUDIO_PRICING: 'adaptive' as const, STUDIO_COST_PER_MINUTE_CENTS: 100,
};
const brief = { kind: 'EPISODE', style: 'Cutout', operatorCostCents: 5, targetSeconds: 120 };
let memberId: string;
beforeEach(async () => {
  const buyer = await db.studioMember.create({ data: {
    name: 'Test', email: randomUUID() + '@example.test', passwordHash: 'unused', role: 'CLIENT',
  } });
  memberId = buyer.id;
});

interface Prior {
  style?: string;
  status?: string;
  kind?: string;
  targetSeconds?: number;
  deliveredAt?: Date | null;
  mode?: string;
  basis?: string;
  cost?: number;
  unresolved?: boolean;
}

function sale({ mode = 'native', basis = 'VENDOR', cost = 900, unresolved = false, ...order }: Prior = {}) {
  return db.billingOrder.create({ data: {
    memberId, ...brief, brief: 'Unrelated client text', status: 'DELIVERED', fulfillmentMode: mode, deliveredAt: new Date(),
    ...order,
    productions: { create: {
      version: 1, capCents: 2000, mode, state: 'DELIVERED',
      expenses: { create: [
        { operationKey: 'a', stage: 'research', model: 'test', service: 'test', operation: 'test',
          maximumMicros: BigInt(cost) * 10_000n, spentMicros: BigInt(cost) * 10_000n, settledAt: new Date(), basis },
        ...(unresolved ? [{ operationKey: 'b', stage: 'voice', model: 'test', service: 'test', operation: 'test', maximumMicros: 10_000n }] : []),
      ] },
    } },
  } });
}

describe('comparability of order cost history', () => {
  it('includes revisions once per sale and excludes incomplete, simulated and dissimilar orders', async () => {
    const prior = await sale({ targetSeconds: 60, cost: 125 });
    await db.orderProduction.create({ data: {
      orderId: prior.id, version: 2, capCents: 2000, mode: 'native', state: 'DELIVERED',
      expenses: { create: [
        { operationKey: 'c', stage: 'artwork', model: 'test', service: 'test', operation: 'test', maximumMicros: 500_000n, spentMicros: 500_000n, settledAt: new Date(), basis: 'METERED' },
        { operationKey: 'd', stage: 'legacy', model: 'test', service: 'test', operation: 'test', maximumMicros: 250_000n, spentMicros: 250_000n, settledAt: new Date(), basis: 'MAXIMUM' },
      ] },
    } });
    for (const data of [
      { style: 'Different' }, { kind: 'SAMPLE' }, { targetSeconds: 241 }, { targetSeconds: 59 },
      { status: 'CANCELLED' }, { status: 'IN_REVIEW' }, { deliveredAt: null }, { mode: 'rehearsal' },
      { unresolved: true }, { basis: 'SIMULATED' }, { cost: 0 },
    ]) await sale(data);
    const f = await db.$transaction(tx => forecast(tx, env, brief, 100, 75));
    expect(f).toEqual({
      pricing: 'adaptive', source: 'history', observations: 1,
      generationCents: 400, overheadCents: 5, bufferCents: 80, suggestedCents: 1045,
      stages: { research: 250, writing: 0, voice: 0, artwork: 100, review: 0, other: 50 },
    });
  });

  it('uses a bounded window ordered by delivery date, with a configured floor for cheap orders', async () => {
    for (let i = 0; i < 30; i++) await sale({ cost: 50 });
    // Insert older deliveries last, with enough high outliers to change an unbounded upper quartile.
    for (let i = 0; i < 12; i++) await sale({ deliveredAt: new Date(0), cost: 2000 });
    const f = await forecast(db, env, brief, 100, 0);
    expect(f).toMatchObject({ observations: 30, generationCents: 200, source: 'configured', stages: { research: 200 } });
  });
});
