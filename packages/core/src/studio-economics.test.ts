import { describe, expect, it } from 'vitest';
import {
  analyseEconomics, economicDefaults, economicDemo, economicTemplate, parseEconomicJson,
  parseEconomicLedger, parseEconomicScenario, type EconomicLedger, type EconomicOrder,
} from './studio-economics.ts';

const scenario = {
  ...economicDefaults, offerCents: 50000, monthlyPlanCents: 200000, targetMarginBps: 3000,
  reserveBps: 0, weeklyWorkMinutes: 4000, cashCents: 300000, creditCents: 1000000,
};

function episode(id: string, account: string | null = 'client'): EconomicOrder {
  return {
    id, account, kind: 'episode', status: 'delivered', targetSeconds: 1800, finishedSeconds: 1800,
    priceCents: account === null ? null : 50000, operatorCents: 2000, overheadCents: 1000, creditCents: 0,
    refundCents: 0, feeCents: account === null ? 0 : 1530, productionMinutes: 300,
    revisions: 0, verified: account !== null,
    charges: [{ id: id + '-1', provider: 'vendor', stage: 'artwork', version: 1, basis: 'vendor',
      spentMicros: 150_000_000, maximumMicros: 150_000_000, repeated: false }],
  };
}

function measured(): EconomicLedger {
  const corrected = episode('revised');
  corrected.revisions++;
  corrected.charges.push({
    ...corrected.charges[0]!, id: 'revised-2', stage: 'voice', version: 2, basis: 'metered', spentMicros: 20_000_000,
  });
  return { ...economicTemplate(), complete: true,
    orders: [episode('a'), corrected, episode('c', null), episode('d', null)] };
}

describe('economic evidence and scenario boundaries', () => {
  it('parses plain JSON without disclosing unsupported fields and blocks cross-source rehearsal data', () => {
    const sample = measured();
    expect(parseEconomicJson(JSON.stringify(sample))).toEqual(sample);
    expect(() => parseEconomicJson('{ private')).toThrow('valid JSON');
    expect(() => parseEconomicLedger({ ...sample, 'SECRET-NOTE': 'private' })).toThrow(/^(?!.*SECRET-NOTE).*schema/);
    expect(() => parseEconomicLedger({ ...sample, currency: 'AUD' })).toThrow();
    expect(() => parseEconomicLedger({ ...economicDemo(), source: 'measured' })).toThrow('rehearsal');
    const mock = measured();
    mock.orders[0]!.charges[0]!.provider = 'MOCK';
    expect(() => parseEconomicLedger(mock)).toThrow('rehearsal');
    expect(() => parseEconomicLedger({ ...sample, orders: Array(2001).fill(null) })).toThrow('2,000');
    expect(() => parseEconomicLedger({ ...sample, orders: [{ charges: Array(50001) }] })).toThrow('50,000');
    expect(() => parseEconomicLedger({ ...sample, orders: [{ ...episode('a'), id: 'any@example.org' }] })).toThrow();
    expect(() => parseEconomicLedger({ ...sample, orders: [{ ...episode('a'), account: null }] })).toThrow('Personal');
  });

  it('rejects replayed receipts, invalid revision links, credit inflation and ambiguous costs', () => {
    const data = measured();
    const buyer = data.orders[0]!;
    data.orders.push(buyer);
    expect(() => parseEconomicLedger(data)).toThrow('Duplicate order');
    data.orders.pop();
    buyer.charges.push({ ...buyer.charges[0]! });
    expect(() => parseEconomicLedger(data)).toThrow('Duplicate charge');
    buyer.charges.pop();
    buyer.creditCents = 50000;
    buyer.refundCents = 1;
    expect(() => parseEconomicLedger(data)).toThrow(/refunds/);
    buyer.refundCents = 0;
    buyer.charges[0]!.version++;
    expect(() => parseEconomicLedger(data)).toThrow('missing revision');
    buyer.charges[0]!.version--;
    buyer.charges[0]!.spentMicros = null;
    expect(() => parseEconomicLedger(data)).toThrow('Pending');
    buyer.charges[0]!.spentMicros = 5.25;
    expect(() => parseEconomicLedger(data)).toThrow();
  });

  it('validates every field and handles large integer arithmetic safely', () => {
    for (const change of [{ foo: 2 }, { feeBps: -1 }, { monthlyPlanCents: 2.01 }, { revisionLimit: 100 },
      { weeklyWorkMinutes: NaN }, { feeBps: 999, targetMarginBps: 9001 }, { episodeMinutes: '30' }]) {
      expect(() => parseEconomicScenario({ ...scenario, ...change })).toThrow();
    }
    const data = measured();
    const row = data.orders[0]!;
    row.finishedSeconds = 1;
    row.charges = Array.from({ length: 1000 }, (_, i) => ({
      ...row.charges[0]!, id: 'cost-' + i, spentMicros: 100_000_000_000, maximumMicros: 100_000_000_000,
    }));
    expect(() => analyseEconomics(data, { ...scenario, feeBps: 499, targetMarginBps: 9500 })).toThrow('range');
  });
});

describe('closed contribution and provider leakage', () => {
  it('counts cancellation loss and credits once, keeps open/personal costs separate and rounds after summing a version', () => {
    const row = episode('delivery');
    row.charges[0]!.spentMicros = 4999;
    row.charges.push({ ...row.charges[0]!, id: 'extra', spentMicros: 5001, repeated: true });
    row.creditCents = 1000;
    row.refundCents = 2000;
    const cancelled = { ...episode('cancelled'), status: 'cancelled' as const, priceCents: null, finishedSeconds: null, feeCents: 0 };
    const open = { ...episode('open'), status: 'open' as const, finishedSeconds: null };
    const result = analyseEconomics({ ...measured(), orders: [row, cancelled, open, episode('mine', null)] }, scenario);
    expect(result.history[0]).toMatchObject({ generationCents: 1, costCents: 4531, revenueCents: 47000, contributionCents: 42469 });
    expect(result.history[1]).toMatchObject({ contributionCents: -18000, minimumCents: null });
    expect(result.history.slice(2).every(o => o.contributionCents === null)).toBe(true);
    expect(result.accounts).toEqual([{
      account: 'client', incomplete: false, delivered: 1, cancelled: 1,
      revenueCents: 47000, refundsCents: 2000, costCents: 22531, contributionCents: 24469,
    }]);
    expect(result.totals).toMatchObject({
      delivered: 2, cancelled: 1, open: 1, personal: 1, cancelledMicros: 150000000, repeatedMicros: 5001,
      generationPerMinuteCents: 251, totalPerMinuteCents: 376, contributionCents: 24469,
    });
    expect(result.stages[0]).toEqual({ ...result.providers[0], name: 'artwork' });
    expect(result.blockers.join(' ')).toContain('repeated');
  });

  it('preserves true overages, counts unsettled amounts at maximum and refuses unverified earnings', () => {
    const data = measured();
    const delivery = data.orders[0]!;
    delivery.verified = false;
    delivery.charges[0]!.maximumMicros = 1;
    delivery.charges.push({ ...delivery.charges[0]!, id: 'uncertain', maximumMicros: 10001,
      basis: 'pending', spentMicros: null, repeated: null });
    const report = analyseEconomics(data, scenario);
    expect(report.history[0]).toMatchObject({ revenueCents: 0, generationCents: 15000, pendingCents: 2, costCents: 19532 });
    expect(report.totals).toMatchObject({ pendingMicros: 10001, unknownRepeats: 1, measuredEpisodes: 3 });
    expect(report.blockers.join(' ')).toMatch(/above.*outstanding/);
    expect(report.ready).toBe(false);
  });

  it('keeps an empty or sample-only ledger from qualifying a price', () => {
    const sample = { ...episode('example'), kind: 'sample' };
    for (const orders of [[], [sample]]) {
      expect(analyseEconomics({ ...economicTemplate(), orders }, scenario)).toMatchObject({ ready: false, capacity: null, pricing: null });
    }
    const data = measured();
    data.orders[0]!.finishedSeconds = null;
    expect(analyseEconomics(data, scenario).totals.generationPerMinuteCents).toBeNull();
  });
});

describe('offer sustainability and protected weekly commitments', () => {
  it('prices each observed correction, respects the processor-cent boundary and charges one fee on a full plan', () => {
    const report = analyseEconomics(measured(), scenario);
    expect(report.pricing).toMatchObject({
      baseGenerationCents: 15000, revisionCents: 2000, operationsCents: 3000,
      reserveCents: 0, fallbackRevision: false, episode: { feeCents: 1530, costCents: 20000 },
      plan: { costCents: 80000, feeCents: 6030, contributionCents: 113970 },
    });
    expect(report.totals).toMatchObject({
      initialMicros: 600000000, correctionMicros: 20000000, measuredEpisodes: 4, revisionRounds: 1,
    });
    expect(report.stages.map(s => s.name)).toEqual(['artwork', 'voice']);
    const p = report.pricing!.episode.minimumCents;
    expect(analyseEconomics(measured(), { ...scenario, offerCents: p }).pricing!.episode.sustainable).toBe(true);
    expect(analyseEconomics(measured(), { ...scenario, offerCents: p - 1 }).pricing!.episode.sustainable).toBe(false);
    expect(report.history[1]!.minimumCents).toBe(p);
    expect(report.history[0]!.minimumCents).toBeLessThan(p);
    expect(report.ready).toBe(true);
    expect(analyseEconomics(measured(), { ...scenario, monthlyPlanCents: 50000 }).ready).toBe(false);
  });

  it('provides a full first-cut fallback, with reserve, but requires real revision evidence before sign-off', () => {
    const data = measured();
    data.orders[1] = episode('alt');
    const report = analyseEconomics(data, { ...scenario, reserveBps: 1000, revisionLimit: 2 });
    expect(report.pricing).toMatchObject({ fallbackRevision: true, revisionCents: 30000, reserveCents: 4800 });
    expect(report.blockers.join(' ')).toMatch(/full repeat/);
  });

  it('reserves two 30-minute owner productions before client slots and honours separate funding pools', () => {
    const model = analyseEconomics(measured(), scenario);
    expect(model.capacity).toMatchObject({
      personalMinutes: 1200, customerMinutes: 600, weeklyCapacity: 4, freeSlots: 2,
      weeklyGenerationCents: 68000, weeklyOperatingCents: 12000, creditDays: 102, cashDays: 175,
      creditShortfallCents: 0, cashShortfallCents: 0,
    });
    const shorter = analyseEconomics(measured(), { ...scenario, episodeMinutes: 15 });
    expect(shorter.capacity).toMatchObject({ personalMinutes: 1200, customerMinutes: 300 });
    const low = analyseEconomics(measured(), { ...scenario, payoutDays: 14, creditCents: 135999, cashCents: 23999 });
    expect(low.capacity).toMatchObject({
      weeklyCapacity: 1, freeSlots: 0, creditDays: 13, cashDays: 13, creditShortfallCents: 1, cashShortfallCents: 1,
    });
    expect(low.ready).toBe(false);
    expect(analyseEconomics(measured(), { ...scenario, weeklyWorkMinutes: 1000 }).capacity!.weeklyCapacity).toBe(0);
  });

  it('does not let tiny paid episodes stand in for repeat sales at the proposed length', () => {
    const data = measured();
    const buyer = data.orders[0]!;
    buyer.targetSeconds = buyer.finishedSeconds = 120;
    const report = analyseEconomics(data, scenario);
    expect(report.blockers.join(' ')).toContain('returning customer');
    buyer.finishedSeconds = 1800;
    expect(analyseEconomics(data, scenario).blockers.join(' ')).toContain('intended runtime');
  });

  it('never certifies examples, payment rehearsals, missing timing, missing fees or incomplete histories', () => {
    for (const source of ['demo', 'sandbox', 'stripe_test']) {
      expect(analyseEconomics({ ...measured(), source }, scenario).ready).toBe(false);
    }
    expect(analyseEconomics(economicDemo(), scenario).ready).toBe(false);
    expect(analyseEconomics({ ...measured(), complete: false }, scenario).ready).toBe(false);
    const data = measured();
    data.orders[0]!.feeCents = null;
    expect(analyseEconomics(data, scenario).ready).toBe(false);
    data.orders[1]!.productionMinutes = null;
    expect(analyseEconomics(data, scenario).capacity).toBeNull();
  });
});
