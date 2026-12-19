import type { BillingOrder, OrderEconomics } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import { compareStages, groups, profitLines, subscriptionPeriods, totals } from './studio-profit-model.ts';
import { StudioProfit } from './studio-profit.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));
const stamp = '2026-12-19T01:00:00.000Z';
const forecast = {
  pricing: 'fixed', source: 'history', observations: 3, generationCents: 160, overheadCents: 80, bufferCents: 40,
  stages: { voice: 100, artwork: 60 }, suggestedCents: 1400,
} as const;
const values: OrderEconomics = {
  forecast, spentCents: 200, pendingCents: 0, overheadCents: 50,
  simulated: false, subscription: 'active', stages: { voice: 70, artwork: 130 },
};
const delivered: BillingOrder = {
  id: 'episode-1', memberEmail: 'client@example.test', memberId: 'member-1',
  kind: 'EPISODE', brief: 'Private', style: 'Private', targetSeconds: 900, status: 'DELIVERED',
  quoteVersion: 1, priceCents: 1300, creditCents: 300, totalCents: 1000, sampleOrderId: 'sample-1',
  revisionLimit: 1, revisionsUsed: 1, deliveryDays: 4, expiresAt: null, acceptedAt: stamp,
  dueAt: null, startedAt: stamp, previewVersion: 2, approvedVersion: 2, revisionNotes: null,
  previewUrl: null, deliveryUrl: null, downloadUrl: null, deliveredAt: stamp, cancelledAt: null,
  reason: null, supportMinutes: 12, operatorCostCents: 100, createdAt: stamp, updatedAt: stamp, ownerEconomics: values,
};
const cancelled: BillingOrder = {
  ...delivered, status: 'CANCELLED', id: 'cancelled-2', deliveredAt: null, cancelledAt: stamp, operatorCostCents: 20,
  ownerEconomics: { ...values, spentCents: 100, stages: { voice: 100 }, pendingCents: 80, forecast: null },
};
const active: BillingOrder = {
  ...delivered, id: 'active-3', status: 'IN_PROGRESS', memberId: 'member-2', memberEmail: 'other@example.test',
  deliveredAt: null, operatorCostCents: 0, totalCents: 100, creditCents: 0, priceCents: 100,
  ownerEconomics: { ...values, pendingCents: 30, spentCents: 120, stages: { research: 120 }, forecast: null, simulated: true, subscription: 'none' },
};
const quote: BillingOrder = {
  ...delivered, id: 'quote-4', status: 'QUOTED', acceptedAt: null, startedAt: null, deliveredAt: null, operatorCostCents: 0,
  ownerEconomics: { ...values, stages: {}, spentCents: 0, overheadCents: 0 },
};
const orders = [delivered, active, quote, cancelled];
const lines = profitLines(orders, 'all');

function render(role: StudioRole, rows = orders) {
  vi.mocked(useStudioSession).mockReturnValue({
    user: { role, name: 'Test', id: 'test', email: 'owner@example.test' }, logout: () => {}, mode: 'accounts',
    workspace: { id: 'studio', name: 'Studio', kind: 'customer', billing: 'sandbox' },
  });
  return renderToStaticMarkup(createElement(StudioProfit, { orders: rows }));
}

describe('owner profitability', () => {
  it('earns only the delivered price after credit and counts all accrued costs and outstanding maximums once', () => {
    expect(totals(lines)).toMatchObject({
      delivered: 1, deliveredMargin: 0.65, revenue: 1000, held: 100, expense: 690, pending: 110,
      cancelledExposure: 250, openExposure: 200, uncovered: 100, contribution: 310, atMaximum: 200,
      tracked: 3, started: 3, withForecast: 1, operator: 120, overhead: 150, generation: 420,
    });
    expect(totals(profitLines([active, quote], 'all')).deliveredMargin).toBeNull();
    const extra = { ...active, id: 'other', totalCents: 10000 };
    expect(totals(profitLines([active, extra], 'all')).uncovered).toBe(100);
  });

  it('separates outcomes, customers, current plan status and simulations', () => {
    expect(groups(lines, 'customer')).toMatchObject([
      { key: 'member-1', orders: 3, revenue: 1000, pending: 80 }, { key: 'member-2', orders: 1, revenue: 0, pending: 30 },
    ]);
    expect(groups(lines, 'plan').map(g => g.label)).toEqual(['Active', 'No monthly plan']);
    expect(groups(lines, 'order')).toHaveLength(4);
    expect(groups(lines, 'outcome').find(g => g.key === 'Cancelled')).toMatchObject({ revenue: 0, atMaximum: -250 });
    expect(profitLines(orders, 'simulation').map(l => l.order.id)).toEqual([active.id]);
    expect(profitLines(orders, 'production')).toHaveLength(3);
  });

  it('uses the same set of orders for forecast and actual stage spend', () => {
    expect(compareStages(lines)).toEqual([
      { key: 'voice', name: 'Voice', expected: 100, recorded: 70, difference: -30 },
      { key: 'artwork', name: 'Artwork', expected: 60, recorded: 130, difference: 70 },
    ]);
  });

  it('assigns only the monthly share on mixed orders, then reconciles the last cent on monthly-only orders', () => {
    const a = { id: 'month-a', endsAt: '2026-11-12T00:00:00Z', fundedCents: 333 };
    const b = { id: 'month-b', endsAt: '2026-12-12T00:00:00Z', fundedCents: 667 };
    const funded = (id: string, periods: typeof a[]) => ({
      ...delivered, id, ownerEconomics: { ...values, periods, pendingCents: 17, subscription: 'canceled' },
    });
    const mixed = funded('mixed', [a]);
    const monthly = funded('monthly', [a, b]);
    const report = subscriptionPeriods(profitLines([
      mixed, monthly, funded('topup', []), { ...monthly, id: 'cancel', status: 'CANCELLED' },
      { ...mixed, id: 'reserved', status: 'RESERVED' }, delivered, funded('invalid', [a, { ...b, fundedCents: 668 }]),
    ], 'all'));
    expect(report.unverified).toBe(2);
    expect(report.rows).toMatchObject([
      { id: 'month-b', orders: 1, revenue: 667, expense: 234, pending: 12, contribution: 433 },
      { id: 'month-a', orders: 2, revenue: 666, expense: 232, pending: 10, contribution: 434 },
    ]);
  });

  it('flags only open low quotes using gross suggestions without applying sample credit twice', () => {
    expect(lines.filter(l => l.advice).map(l => l.order.id)).toEqual([quote.id]);
    expect(render('OWNER')).toContain('Raise US$13.00 to US$14.00 (+US$1.00)');
    const covered = { ...quote, priceCents: 1400, totalCents: 1100 };
    expect(profitLines([covered], 'all')[0]?.advice).toBeNull();
    const unpriced = { ...quote, ownerEconomics: { ...values, forecast: { ...forecast, suggestedCents: null } } };
    expect(render('OWNER', [unpriced])).toContain('Reduce the scope');
  });

  it('keeps costs owner-only, notes missing records and avoids leaking raw briefs', () => {
    for (const role of ['CLIENT', 'REVIEWER', 'PRODUCER'] as const) expect(render(role)).toBe('');
    const html = render('OWNER', [...orders, { ...quote, id: 'unavailable', ownerEconomics: undefined }]);
    expect(html).toContain('1 order excluded');
    expect(html).toContain('US$3.10');
    expect(html).toContain('US$2.00');
    expect(html).toContain('1 simulated');
    expect(html).not.toContain(delivered.brief);
  });
});
