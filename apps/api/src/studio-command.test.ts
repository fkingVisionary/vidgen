import type { StudioReportDay } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { commandPeriods } from './studio-command.ts';

function history(today: string): StudioReportDay[] {
  return Array.from({ length: 31 }, (_, i) => ({
    date: new Date(Date.parse(today) - i * 86_400_000).toISOString().slice(0, 10), partial: i === 0,
    accepted: 1, delivered: 1, cancelled: 0, previews: 0, revisions: 0, recoveries: 0, holds: 0, onTime: 0, withDeadline: 0,
    revenueCents: 100, generationCents: 40, pendingCents: 0, cancellationCostCents: 0, operatorCents: 0, overheadCents: 0,
    contributionCents: 60, unverified: 0, ratings: 0, averageScore: null,
  }));
}

describe('studio reporting periods', () => {
  it('uses Monday weeks and local calendar months across year, leap day and clock boundaries', () => {
    expect(commandPeriods(history('2026-01-01'))).toMatchObject({
      today: { start: '2026-01-01', revenueCents: 100 }, week: { start: '2025-12-29', revenueCents: 400 },
      month: { start: '2026-01-01', revenueCents: 100 },
    });
    expect(commandPeriods(history('2024-02-29')).month).toMatchObject({ start: '2024-02-01', revenueCents: 2900 });
    expect(commandPeriods(history('2025-11-02')).week).toMatchObject({ start: '2025-10-27', contributionCents: 420 });
    expect(commandPeriods(history('2025-03-31'))).toMatchObject({
      week: { start: '2025-03-31', delivered: 1 }, month: { start: '2025-03-01', delivered: 31 },
    });
  });

  it('rejects a period total outside the safe integer range', () => {
    const rows = history('2026-04-03');
    rows[0]!.revenueCents = Number.MAX_SAFE_INTEGER;
    expect(() => commandPeriods(rows)).toThrow(/reconciliation/);
  });
});
