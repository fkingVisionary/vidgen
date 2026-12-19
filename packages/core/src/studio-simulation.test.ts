import { describe, expect, it } from 'vitest';
import {
  simulateStudio, simulationSizes, stressedStudioScenario, studioScenario, type StudioScenario,
} from './studio-simulation.ts';

const run = (changes: Partial<StudioScenario> = {}) => simulateStudio({ ...studioScenario, ...changes });

describe('studio month simulator', () => {
  it('separates delivered revenue, gross profit, contribution, acquisition, overhead and cash needs', () => {
    const projection = run();
    expect(projection).toMatchObject({
      active: 10, demand: 10, delivered: 10, bookedCents: 399_000, earnedCents: 399_000,
      generationCents: 175_000, grossCents: 224_000, feesCents: 12_270, contributionCents: 211_730,
      netCents: 161_730, workingCapitalCents: 237_270, outstandingCents: 0, breakEvenCustomers: 3,
    });
    expect(projection.grossMargin).toBeCloseTo(224 / 399);
    expect(projection.contributionMargin).toBeCloseTo(211730 / 399000);
    expect(projection.days[0]).toMatchObject({ delivered: 10, receivedCents: 0 });
    expect(projection.days[3]!.receivedCents).toBe(399_000);
    expect(projection.days.at(-1)?.cashCents).toBe(161_730);
    expect(run({ payoutDays: 30 }).outstandingCents).toBe(399_000);
    expect(run({ payoutDays: 30 }).netCents).toBe(161_730);
  });

  it('applies churn to opening subscribers, allocates remainder cents and charges fees once per package', () => {
    expect(run({
      churnPercent: 50, newCustomers: 2, monthlyPriceCents: 10_001, videos: 3, acquisitionCents: 4_000,
      feeBps: 100, feeCents: 0, generationCents: 100, deliveryCents: 25, overheadCents: 0,
    })).toMatchObject({ lost: 5, active: 7, complete: 7, unserved: 0, growthRate: -0.3, retentionRate: 0.5, demand: 21, delivered: 21, earnedCents: 70_007,
      feesCents: 707, deliveryCents: 525, acquisitionCents: 8_000, netCents: 58_675 });
    expect(run({ churnPercent: 100 })).toMatchObject({ active: 0, demand: 0, earnedCents: 0, grossMargin: null,
      breakEvenCustomers: null, netCents: -50_000, workingCapitalCents: 50_000 });
  });

  it('declines a request one cent over the full authorised limit and releases unused headroom', () => {
    const almost = run({ budgetCents: 21_874 });
    expect(almost).toMatchObject({ delivered: 0, complete: 0, unserved: 10, generationCents: 0, overBudget: 10, breakEvenCustomers: null });
    const exact = run({ budgetCents: 21_875 });
    expect(exact).toMatchObject({ delivered: 1, peakAuthorisedCents: 21_875, generationCents: 17_500, overBudget: 9 });
    expect(run({ budgetCents: 39_375 })).toMatchObject({ delivered: 2, overBudget: 8 });
    expect(run({ budgetCents: 21_875, priceRisePercent: 1 })).toMatchObject({ delivered: 0, overBudget: 10 });
  });

  it('carries failed spend without earned revenue and bounds revision loops', () => {
    expect(run({ failurePercent: 100, revisionPercent: 100, priceRisePercent: 50 })).toMatchObject({
      failures: 10, failureCents: 262_500, earnedCents: 0, unearnedCents: 399_000, revisions: 0, grossCents: -262_500,
    });
    const edited = run({ requestedRevisions: 6, revisionLimit: 2, revisionPercent: 100, interruptedPercent: 100 });
    expect(edited).toMatchObject({ delivered: 10, revisions: 20, excess: 40, revisionCents: 87_500,
      interruptions: 10, generationCents: 262_500, busyHours: 100 });
  });

  it('keeps reserved lanes out of the queue and handles competing deadlines and outages', () => {
    expect(run({ workers: 2, protectedWorkers: 2 })).toMatchObject({
      delivered: 0, declined: 10, protectedHours: 1440, generationCents: 0,
    });
    expect(run({ workers: 2, hours: 6, deadlineDays: 1 })).toMatchObject({ delivered: 4, declined: 6 });
    expect(run({ workers: 2, hours: 6, deadlineDays: 1, urgentPercent: 100 })).toMatchObject({ delivered: 2 });
    expect(run({ workers: 2, hours: 6, deadlineDays: 1, urgentPercent: 50 })).toMatchObject({ delivered: 4, declined: 6 });
    expect(run({ workers: 2, hours: 6, deadlineDays: 1, databaseHours: 4, providerHours: 8 })).toMatchObject({
      delivered: 2, declined: 8, outage: 12, availableHours: 708,
    });
    expect(run({ databaseHours: 720 })).toMatchObject({ delivered: 0, declined: 10, busyHours: 0 });
    expect(run({ hours: 12, deadlineDays: 1, interruptedPercent: 100, urgentPercent: 100 })).toMatchObject({
      delivered: 3, late: 3, declined: 7,
    });
  });

  it('carries incomplete starts into exposure without paying out at month end', () => {
    expect(run({ workers: 2, deadlineDays: 30, providerHours: 714, interruptedPercent: 100 })).toMatchObject({
      pending: 1, pendingAuthorisedCents: 21_875, generationCents: 17_500, delivered: 0, earnedCents: 0, declined: 9,
    });
    expect(run({ workers: 2, deadlineDays: 30, providerHours: 714 })).toMatchObject({
      delivered: 1, pending: 0, outstandingCents: 39_900,
    });
  });

  it('isolates repeated episode identifiers, foreign writes and duplicate settlement notices', () => {
    const original = run({ videos: 4 });
    const replayed = run({ videos: 4, foreignAttempts: 3, duplicatePayments: 4, duplicateNotices: 5 });
    expect(replayed).toEqual({ ...original, ignoredPayments: 40, denied: 120, duplicates: 200 });
    expect(original).toMatchObject({ delivered: 40, earnedCents: 399_000, unearnedCents: 0 });
  });

  it.each(simulationSizes)('replays the same month and reconciles each outcome at %i subscribers', customers => {
    for (const preset of [studioScenario, stressedStudioScenario]) {
      const input = { ...preset, customers, newCustomers: Math.round(customers * preset.churnPercent / 100) };
      const result = simulateStudio(input);
      expect(result).toEqual(simulateStudio(input));
      expect(result.maxQueue).toBeGreaterThanOrEqual(customers);
      expect(result.days).toHaveLength(30);
      expect(result.complete + result.unserved).toBeLessThanOrEqual(result.active);
      expect(result.busyHours).toBeLessThanOrEqual(result.availableHours);
      expect(result.delivered + result.pending + result.declined + result.failures + result.overBudget).toBe(result.demand);
      expect(result.days.at(-1)!.cashCents + result.outstandingCents).toBe(result.netCents);
      expect(result.earnedCents + result.unearnedCents).toBe(result.bookedCents);
      expect(result.peakAuthorisedCents).toBeLessThanOrEqual(input.budgetCents);
      expect(result.generationCents).toBeLessThanOrEqual(result.peakAuthorisedCents);
    }
  });

  it('rejects malformed or unbounded inputs before allocating any work', () => {
    for (const changes of [{ videos: 0 }, { generationCents: NaN }, { newCustomers: -1 }, { monthlyPriceCents: 1, videos: 2 },
      { churnPercent: 100.5 }, { budgetCents: Infinity }, { protectedWorkers: 6 }, { feeBps: 10_001 }, { workers: 200 }]) {
      expect(() => run(changes)).toThrow(RangeError);
    }
  });
});
