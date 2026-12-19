import { describe, expect, it } from 'vitest';
import { day, growthReport, type Account, type Membership, type Sale, type Visit } from './studio-growth-model.ts';

const asOf = new Date('2026-01-25T10:00:00Z');
const on = (days: number) => new Date(+asOf + day * days);
const account: Account = {
  id: 'a', email: 'buyer@example.test', name: 'Buyer', active: true, closing: false, closed: false,
  blocked: false, support: false, debt: false, creditExpiry: null, monthlyFree: 0,
};
const visit: Visit = {
  id: 'v', email: account.email, contact: true, memberId: 'a', status: 'joined', updatedAt: on(-7), configuredAt: on(-8),
  appliedAt: null, source: 'video', campaign: 'test', niche: 'History', segment: 'agency', referral: 'friend',
};
const plan: Membership = {
  memberId: 'a', tier: 'creator', priceCents: 60000, nextPriceCents: 90000,
  status: 'active', periodEnd: on(6), updatedAt: on(-10),
};
const sale: Sale = {
  memberId: 'a', kind: 'SAMPLE', status: 'DELIVERED', deliveredAt: on(-3), expiresAt: null,
  score: '5', net: 2000, cost: 1000, recent: 1000, pending: 0, revisions: 0,
};
const base = {
  capacity: { budget: null, ceilingCents: null, total: 10, available: 7, committed: 0, protected: 1, recovery: 2, waitlisted: 0 },
  asOf, accounts: [account], visits: [visit], sales: [sale], plans: [], events: [], campaigns: [], outstandingCents: 0,
};

describe('studio growth and retention', () => {
  it('counts only explicit renewal stops inside the last 30 days', () => {
    const event = (action: string, days = -1) => ({ action, createdAt: on(days), amountCents: 0, memberId: 'a' });
    const report = growthReport({ ...base, events: [
      event('renewal_blocked_terms', -30), event('renewal_blocked_terms', -31), event('renewal_blocked_terms', 1),
      event('renewal_blocked_budget'), event('renewal_blocked_capacity'), event('renewal_blocked_unknown'),
      event('suspend'), event('end'), event('failed'), event('pause'),
    ] });
    expect(report.prevented30d).toEqual({ terms: 1, budget: 1, capacity: 1, account: 0, studio: 0, unavailable: 0 });
  });

  it('leaves unmeasurable rates unknown and projects no cash for unfunded leads', () => {
    const report = growthReport({ ...base, accounts: [], sales: [], visits: [{ ...visit, status: 'waitlisted', memberId: null }] });
    expect(report.funnel).toMatchObject({ visits: 1, waitlisted: 1, registrations: 0, cacCents: null, roiPercent: null });
    expect(report.recurring).toMatchObject({ churnPercent: null, averageBuyerContributionCents: null, active: 0 });
    expect(report.projections.every(row => !row.renewalsCents && !row.cashGapCents)).toBe(true);
    expect(report.drafts).toEqual([]);
  });

  it('counts a member once and requires conversions to follow delivery, excluding prior memberships and top-ups', () => {
    const report = growthReport({
      ...base, plans: [plan],
      events: [
        { memberId: 'a', createdAt: on(-11), action: 'topup', amountCents: 1200 },
        { memberId: 'a', createdAt: on(-7), action: 'start', amountCents: 60000 },
        { memberId: 'a', createdAt: on(-1), action: 'renew', amountCents: 60000 },
      ],
      sales: [sale, { ...sale, kind: 'EPISODE', deliveredAt: on(-6) }, { ...sale, net: 0 }, { ...sale, status: 'CANCELLED' }],
      campaigns: [{ id: 'test', costCents: 1000 }, { id: 'empty', costCents: 2000 }],
    });
    expect(report.funnel).toMatchObject({ buyers: 1, subscriptions: 1, samples: 1, episodes: 1, convertedSamples: 0,
      convertedEpisodes: 0, revenueCents: 4000, contributionCents: 0, spendCents: 3000, cacCents: 3000, roiPercent: -100 });
    expect(report.attribution.find(row => row.label === 'empty')).toMatchObject({ visits: 0, cacCents: null, roiPercent: -100 });
    expect(report.attribution.find(row => row.label === 'friend')).toMatchObject({ dimension: 'referral', visits: 1, cacCents: null });
    expect(report.drafts).toHaveLength(1);
  });

  it('forecasts scheduled changes at calendar boundaries and covers cash needed before each receipt', () => {
    const report = growthReport({ ...base, plans: [plan], sales: [{ ...sale, recent: 3000, pending: 450 }] });
    expect(report.recurring).toMatchObject({ mrrCents: 60000, arrCents: 720000 });
    // Jan 31, Feb 28 then Mar 28. Six days pass before the first renewal.
    expect(report.projections).toEqual([
      { days: 30, renewalsCents: 90000, costsCents: 3450, cashGapCents: 1050 },
      { days: 60, renewalsCents: 180000, costsCents: 6450, cashGapCents: 1050 },
      { days: 90, renewalsCents: 270000, costsCents: 9450, cashGapCents: 1050 },
    ]);
  });

  it('distinguishes churn from new starts, pauses and reactivations at the opening boundary', () => {
    const report = growthReport({
      ...base, accounts: [account, { ...account, id: 'b' }, { ...account, id: 'c' }],
      plans: [plan, { ...plan, memberId: 'b', status: 'pausing' }, { ...plan, memberId: 'c', status: 'past_due' }],
      events: [
        { memberId: 'a', createdAt: on(-40), action: 'start', amountCents: 60000 },
        { memberId: 'a', createdAt: on(-32), action: 'pause', amountCents: 0 },
        { memberId: 'a', createdAt: on(-7), action: 'resume', amountCents: 60000 },
        { memberId: 'b', createdAt: on(-30), action: 'start', amountCents: 60000 },
        { memberId: 'c', createdAt: on(-1), action: 'failed', amountCents: 0 },
      ],
    });
    expect(report.recurring).toMatchObject({ active: 1, ending: 1, pastDue: 1, opening30d: 1, lost30d: 1, churnPercent: 100 });
    expect(report.cohorts).toEqual([{ month: '2025-12', subscribers: 2, retained: 1 }]);
  });

  it('suppresses drafts when consent, account health, or the selected quote changes', () => {
    const quote = { ...sale, status: 'QUOTED', expiresAt: on(1), cost: 0, deliveredAt: null };
    expect(growthReport({ ...base, sales: [quote] }).drafts[0]?.trigger).toBe('Quote expires soon');
    expect(growthReport({ ...base, sales: [{ ...quote, expiresAt: asOf }] }).drafts).toEqual([]);
    for (const risk of [{ closing: true }, { debt: true }, { blocked: true }, { active: false }, { support: true }, { closed: true }]) {
      expect(growthReport({ ...base, accounts: [{ ...account, ...risk }] }).drafts).toEqual([]);
    }
    expect(growthReport(base).drafts[0]?.trigger).toBe('Sample delivered');
    expect(growthReport({ ...base, visits: [visit, { ...visit, id: 'optout', contact: false, memberId: null }] }).drafts).toEqual([]);
    expect(growthReport({ ...base, visits: [{ ...visit, email: 'wrong@example.test' }] }).drafts).toEqual([]);
    expect(growthReport({ ...base, sales: [{ ...sale, score: '2' }] }).customers[0]?.priority).toBe('review');
    expect(growthReport({ ...base, sales: [{ ...sale, score: '2' }] }).drafts).toEqual([]);
  });

  it('prioritises failed payment or release holds over upgrades and omits stale renewals from expected income', () => {
    const overdue = growthReport({ ...base, plans: [{ ...plan, status: 'past_due' }] });
    expect(overdue.customers[0]?.priority).toBe('review');
    expect(overdue.drafts[0]?.trigger).toBe('Renewal failed');
    expect(overdue.recurring).toMatchObject({ pastDue: 1, active: 0, mrrCents: 0 });
    const held = growthReport({ ...base, plans: [plan], accounts: [{ ...account, blocked: true }] });
    const stale = growthReport({ ...base, plans: [{ ...plan, periodEnd: on(-2) }] });
    for (const report of [held, stale]) {
      expect(report.drafts).toEqual([]);
      expect(report.customers[0]?.priority).toBe('review');
      expect(report.projections.every(p => !p.renewalsCents)).toBe(true);
    }
  });

  it('uses one preview per address within the setup reminder window and drops stale or converted drafts', () => {
    const saved = { ...visit, memberId: null, status: 'saved', updatedAt: on(-2) };
    expect(growthReport({ ...base, visits: [saved] }).drafts).toEqual([]);
    for (const days of [-10, 0]) {
      expect(growthReport({ ...base, accounts: [], visits: [{ ...saved, updatedAt: on(days) }] }).drafts).toEqual([]);
    }
    const report = growthReport({ ...base, accounts: [], visits: [saved, { ...saved, id: 'again' }] });
    expect(report.drafts).toHaveLength(1);
    expect(report.drafts[0]).toMatchObject({ id: visit.id, dueAt: new Date(+on(-2) + 2 * 3600_000).toISOString(), trigger: 'Unfinished setup' });
  });
});
