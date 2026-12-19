import type { GuardView, StudioCommandData, StudioCommandPeriod } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as el } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole, type StudioSessionView } from './studio-account.tsx';
import { StudioCommand } from './studio-command.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const asOf = '2026-09-01T23:00:00Z';
const period: StudioCommandPeriod = {
  start: '2026-09-02', delivered: 1, cancelled: 1, revenueCents: 12345, generationCents: 10700,
  cancellationCostCents: 1450, operatorCents: 500, overheadCents: 99, pendingCents: 100, contributionCents: -504, unverified: 1,
};
const data: StudioCommandData = {
  asOf, timeZone: 'Australia/Brisbane', mode: 'rehearsal', billing: 'sandbox',
  periods: { today: period, week: period, month: period },
  activeCustomers: 11, activeSubscriptions: 3, pastDue: 2, waitlisted: 7,
  schedule: {
    asOf, totalSlots: 6, reservedSlots: 2, customerSlots: 4, activeOrders: 3, freeSlots: 1, held: 1,
    awaitingReview: 1, queueCount: 1, atRisk: 1, clearAt: '2026-09-02T01:00:00Z', offers: [],
    queue: [{ orderId: 'ep/1?', kind: 'EPISODE', version: 2, state: 'QA', dueAt: '2026-09-02T00:00:00Z',
      previewAt: '2026-09-02T01:00:00Z', atRisk: true }],
  },
  productionPaused: false, intakeClosed: false,
  budget: { usedCents: 5400, committedCents: 3000, freeCents: 1600, limitCents: 10000 },
  support: { disputes: 1, rights: 1, refundRequests: 1, refunds: 1, refundCents: 9900, chargebacks: 2, chargebackCents: 4500 },
  overnight: { from: '2026-09-01T08:00:00Z', to: '2026-09-01T22:00:00Z', delivered: 0, previews: 2, holds: 1, recoveries: 0 },
  upcoming: [
    { orderId: 'sample123', kind: 'SAMPLE', dueAt: '2026-09-01T22:00:00Z', state: 'HELD' },
    { orderId: 'ep/1?', kind: 'EPISODE', dueAt: '2026-09-02T00:00:00Z', state: 'QA' },
  ],
  failures: [{ orderId: 'sample123', kind: 'SAMPLE', version: 1, heldAt: '2026-09-01T10:00:00Z' }],
};

type Context = {
  role?: StudioRole; workspace?: Partial<StudioSessionView['workspace']>; mode?: StudioSessionView['mode'];
  report?: Partial<StudioCommandData> | null;
};

function render({ role = 'OWNER', workspace = {}, mode = 'accounts', report }: Context = {}) {
  vi.mocked(useStudioSession).mockReturnValue({
    mode, workspace: { id: 'studio', name: 'Example', kind: 'customer', billing: 'sandbox', storefront: 'beta', ...workspace },
    user: { id: 'owner', name: 'Example', email: 'owner@example.test', role }, logout() {},
  });
  const client = new QueryClient();
  client.setQueryData(['studio-command', 'studio', 'other'], { asOf: 'PRIVATE' });
  client.setQueryData(['studio-command', 'other', 'owner'], { asOf: 'PRIVATE' });
  client.setQueryData<GuardView>(['studio-guard', 'studio', 'owner'], {
    asOf, alerts: [], total: 0, reserved: 1, protectedSlots: 2, full: false, paused: false,
    stopId: null, automation: true, episodes: [{ id: 'e1', minutes: 30, title: 'Personal pilot', dueAt: asOf }],
  });
  if (report !== null) client.setQueryData(['studio-command', 'studio', 'owner'], { ...data, ...report });
  const html = renderToStaticMarkup(el(QueryClientProvider, { client }, el(MemoryRouter, { initialEntries: ['/command'] }, el(StudioCommand))));
  client.clear();
  return html;
}

describe('mobile owner command centre', () => {
  it('checks owner, customer workspace and billing before mounting private reports or controls', () => {
    for (const role of ['PRODUCER', 'REVIEWER', 'CLIENT'] as const) expect(render({ role })).toBe('');
    expect(render({ workspace: { billing: 'off' } })).toBe('');
    expect(render({ workspace: { kind: 'owner' } })).toBe('');
    expect(render({ mode: 'legacy' })).toBe('');
    expect(render({ workspace: { storefront: undefined } })).not.toContain('href="/growth"');
    const html = render({ workspace: { billing: 'stripe_test' }, report: { billing: 'stripe_test', mode: 'native' } });
    expect(html).toContain('Native production can incur real costs');
    expect(html).toContain('Stripe test');
    expect(html).not.toContain('href="/growth"');
  });

  it('keeps the action queue accessible while waiting for data scoped to this owner and workspace', () => {
    const html = render({ report: null });
    expect(html).toContain('Action queue');
    expect(html).toContain('Personal pilot');
    expect(html).toContain('Loading the latest report');
    expect(html).not.toMatch(/PRIVATE|Morning summary|US\$/);
  });

  it('keeps shortcuts and studio tools available before the first report arrives', () => {
    const html = render({ report: null });
    for (const target of ['#tools', '#actions']) expect(html).toContain('href="/command' + target + '"');
    expect(html).toContain('id="tools"');
    for (const page of ['economics', 'audience', 'readiness', 'episode-qa', 'benchmark']) {
      expect(html).toContain('href="/' + page + '"');
    }
    expect(html).not.toContain('aria-label="Revenue period"');
  });

  it('identifies the selected period and announces both changing totals together', () => {
    const html = render();
    expect(html).toContain('aria-label="Revenue period"');
    expect(html).toMatch(/aria-pressed="true">Today/);
    expect(html).toMatch(/aria-live="polite" aria-atomic="true"[^>]*>.*Verified revenue.*Est. contribution/);
  });

  it('links the headline figures to sections on the same page and keeps decisions above reporting detail', () => {
    const html = render();
    for (const section of ['actions', 'holds', 'deliveries', 'budget', 'capacity', 'customers']) {
      expect(html).toContain('href="/command#' + section + '"');
      expect(html).toContain('id="' + section + '"');
    }
    expect(html.indexOf('Action queue')).toBeLessThan(html.indexOf('Generation budget'));
  });

  it('shows incomplete coverage, pending costs, protected slots, deadlines and encoded owner order links', () => {
    const html = render();
    for (const text of [
      'Morning summary', 'Action queue', 'Australia/Brisbane', 'This week', 'This month', 'Sandbox', 'Simulated production costs',
      'US$123.45', '-US$5.04', 'US$1.00 pending', 'incomplete settlement', '75% used', 'US$16.00', '1 · US$99.00', '2 · US$45.00',
      'Overdue', 'At risk', 'Estimated preview', 'Production holds · 1', 'href="/orders?project=ep%2F1%3F"', 'href="/benchmark"',
      'href="/growth"', 'href="/billing"', 'href="/orders"',
    ]) expect(html).toContain(text);
    expect(html).not.toMatch(/NaN|Infinity|PRIVATE|owner@example/);
  });

  it('withdraws forecasts when paused and never substitutes a zero for unknown budget or utilisation', () => {
    const html = render({ report: {
      budget: null, productionPaused: true, intakeClosed: true,
      schedule: { ...data.schedule, customerSlots: 0, freeSlots: 0 },
    } });
    for (const text of ['Automatic production is paused', 'Order intake is closed', 'Remaining budget unavailable']) expect(html).toContain(text);
    expect(html).not.toMatch(/Estimated preview|Estimated end|% used|NaN|Infinity|US\$0.00/);
  });

  it('shows excess reservations and empty queues when no deliveries are due', () => {
    const html = render({ report: {
      budget: { usedCents: 5400, committedCents: 5000, freeCents: 0, limitCents: 10000 },
      upcoming: [], failures: [], schedule: { ...data.schedule, queue: [], queueCount: 0, held: 0, atRisk: 0, clearAt: null },
    } });
    expect(html).toContain('exceed the monthly limit by US$4.00');
    expect(html).toContain('No orders on hold');
    expect(html).toContain('No upcoming preview deadlines');
  });
});
