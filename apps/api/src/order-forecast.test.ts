import type { BillingOrder, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { describe, expect, it, vi } from 'vitest';
import { parseEnv, type Env } from './env.ts';
import { assertAffordable, forecast } from './order-forecast.ts';

const defaults = parseEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgresql://localhost/unused_test' });
const native: Env = {
  ...defaults, STUDIO_PRICING: 'adaptive', STUDIO_FULFILLMENT: 'native', STUDIO_MIN_MARGIN_PERCENT: 35,
  STUDIO_OVERHEAD_CENTS: 50, STUDIO_ORDER_CAP_CENTS: 5_000, STUDIO_MONTHLY_CAP_CENTS: 10_000,
  STUDIO_CALL_CAP_CENTS: 1_000, STUDIO_MAX_VIDEO_COST_USD: 50,
};
const order = { kind: 'EPISODE', style: 'Paper cutouts', targetSeconds: 61, operatorCostCents: 23,
  priceCents: 1_468, creditCents: 100, fulfillmentMode: 'native' } as BillingOrder;
const noHistory = { $queryRaw: async () => [] } as unknown as Tx;

describe('production cost and quote floors', () => {
  it('rounds up each cost and quotes enough after credit to preserve the net margin', async () => {
    const f = await forecast(noHistory, native, order, 1000, order.creditCents);
    // 679 cents of generation + 136 buffer + 73 overhead = 888. At 65% the minimum net is 1367.
    expect(f).toEqual({
      pricing: 'adaptive', source: 'configured', observations: 0, generationCents: 679, bufferCents: 136,
      overheadCents: 73, suggestedCents: 1467, stages: { research: 0, writing: 0, voice: 0, artwork: 0, review: 0, other: 679 },
    });
    expect(() => assertAffordable(native, { ...order, priceCents: 1467 }, f)).not.toThrow();
    expect(() => assertAffordable(native, { ...order, priceCents: 1466 }, f)).toThrow(ConflictError);
    expect(() => assertAffordable(native, { ...order, operatorCostCents: 30 }, f)).toThrow(/margin/);
    expect(() => assertAffordable(native, { ...order, creditCents: 150 }, f)).toThrow(/margin/);
    expect((await forecast(noHistory, native, order, 2100, 100)).suggestedCents).toBe(2100);
  });

  it('reserves room for revisions under all automatic spending ceilings', async () => {
    const f = await forecast(noHistory, native, order, 1000, 100);
    for (const limit of [
      { STUDIO_ORDER_CAP_CENTS: 814 }, { STUDIO_MONTHLY_CAP_CENTS: 814 }, { STUDIO_MAX_VIDEO_COST_USD: 8 },
    ]) {
      expect(() => assertAffordable({ ...native, ...limit }, order, f)).toThrow(/limits/);
    }
    expect(() => assertAffordable({ ...native, STUDIO_ORDER_CAP_CENTS: 815 }, order, f)).not.toThrow();
    expect(() => assertAffordable({ ...native, STUDIO_FULFILLMENT: 'off', STUDIO_ORDER_CAP_CENTS: 0 }, { ...order, fulfillmentMode: null }, f)).not.toThrow();
  });

  it('uses one simulated call and ignores native history during rehearsal', async () => {
    const env: Env = { ...native, STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REHEARSAL_CENTS_PER_MINUTE: 81, STUDIO_CALL_CAP_CENTS: 41 };
    const sample = { ...order, kind: 'SAMPLE', targetSeconds: 30, fulfillmentMode: 'rehearsal', creditCents: 0 };
    const query = vi.fn();
    const f = await forecast({ $queryRaw: query } as unknown as Tx, env, sample, 500, 0);
    expect(query).not.toHaveBeenCalled();
    expect(f).toMatchObject({ pricing: 'adaptive', source: 'simulation', generationCents: 41, bufferCents: 9, suggestedCents: 500, stages: { other: 41 } });
    expect(() => assertAffordable(env, sample, f)).not.toThrow();
    expect(() => assertAffordable({ ...env, STUDIO_CALL_CAP_CENTS: 40 }, sample, f)).toThrow(/per-call/);
    expect(() => assertAffordable(native, sample, f)).toThrow(/settings changed/);
  });

  it('keeps fixed prices informational and handles infeasible margins or prices without overflow', async () => {
    expect(defaults.STUDIO_PRICING).toBe('fixed');
    const env = { ...defaults, STUDIO_MIN_MARGIN_PERCENT: 100 };
    const f = await forecast(noHistory, env, order, 100, 100);
    expect(f).toMatchObject({ pricing: 'fixed', suggestedCents: null });
    expect(() => assertAffordable(env, order, f)).not.toThrow();
    expect(() => assertAffordable({ ...env, STUDIO_PRICING: 'adaptive' }, order, f)).toThrow(/quote limit/);
    const costly = { ...native, STUDIO_COST_PER_MINUTE_CENTS: 9_999_999, STUDIO_REVISION_BUFFER_PERCENT: 500 };
    expect((await forecast(noHistory, costly, { ...order, targetSeconds: 7200 }, 100, 0)).suggestedCents).toBeNull();
  });

  it('uses the duration-adjusted upper quartile and conserves whole cents across all stages', async () => {
    const observations = [
      { seconds: 120, total: 12_000_000n }, { seconds: 90, total: 15_000_001n },
      { seconds: 60, total: 99_999_999n }, { seconds: 60, total: 7_000_000n },
    ].map(r => ({ ...r, research: 123_456n, voice: 123_456n, artwork: 65_432n, writing: 100_000n, review: 400_000n }));
    const tx = { $queryRaw: async () => observations } as unknown as Tx;
    const f = await forecast(tx, native, { ...order, targetSeconds: 60 }, 100, 0);
    // Costs per minute are 600, 700, just over 1000 and just under 10000 cents.
    expect(f).toMatchObject({ observations: 4, source: 'history', generationCents: 1001 });
    expect(Object.values(f.stages).reduce((total, value) => total + value, 0)).toBe(1001);
    expect(Object.values(f.stages).every(c => Number.isInteger(c) && c >= 0)).toBe(true);
    const higherFloor = await forecast(tx, { ...native, STUDIO_COST_PER_MINUTE_CENTS: 1234 }, { ...order, targetSeconds: 60 }, 100, 0);
    expect(higherFloor).toMatchObject({ observations: 4, source: 'configured', generationCents: 1234 });
    expect(Object.values(higherFloor.stages).reduce((total, value) => total + value, 0)).toBe(1234);
  });
});
