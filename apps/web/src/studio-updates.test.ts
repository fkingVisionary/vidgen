import type { StudioDailyView, StudioScheduleView, StudioUpdatesView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import { OrderProgress } from './studio-orders-production.tsx';
import { OwnerReports } from './studio-updates.tsx';
import { alertKey, alertSnapshot } from './studio-updates-alerts.ts';
import { BuyerUpdates } from './studio-updates-inbox.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const stamp = '2026-12-19T02:00:00.000Z';
const later = '2026-12-19T03:00:00.000Z';
const feed: StudioUpdatesView = {
  asOf: stamp, unread: 1, items: [{
    id: 'opaque', orderId: 'billing-order-id', at: stamp, message: 'The studio sent a quote.',
    attention: true, unread: true, kind: 'EPISODE',
  }],
};
const day = {
  date: '2026-12-18', partial: false, accepted: 3, delivered: 2, cancelled: 1, previews: 2, revisions: 1, recoveries: 1,
  holds: 1, onTime: 1, withDeadline: 2, revenueCents: 3000, generationCents: 1000, pendingCents: 200,
  cancellationCostCents: 50, operatorCents: 100, overheadCents: 200, contributionCents: 1450, unverified: 1,
  ratings: 2, averageScore: 4.5,
};
const daily: StudioDailyView = {
  asOf: stamp, timeZone: 'Australia/Brisbane', mode: 'rehearsal',
  days: [{ ...day, date: '2026-12-19', partial: true, delivered: 9, contributionCents: 78999 }, day],
};
const schedule: StudioScheduleView = {
  asOf: stamp, totalSlots: 6, reservedSlots: 2, customerSlots: 4, activeOrders: 3, freeSlots: 1, held: 1,
  awaitingReview: 1, queueCount: 1, atRisk: 1, clearAt: later,
  queue: [{ orderId: 'scheduled-id', kind: 'SAMPLE', version: 2, state: 'QA', dueAt: stamp, previewAt: later, atRisk: true }],
  offers: [
    { kind: 'SAMPLE', targetSeconds: 30, observations: 1, source: 'fallback', serviceSeconds: 60, previewAt: later, dueAt: stamp, constraint: 'deadline' },
    { kind: 'EPISODE', targetSeconds: 600, observations: 5, source: 'history', serviceSeconds: 900, previewAt: stamp, dueAt: later, constraint: null },
  ],
};

function render(role: StudioRole, workspace = 'private', account = 'member') {
  const client = new QueryClient();
  client.setQueryData(['studio-updates', 'private', 'member'], feed);
  client.setQueryData(['studio-daily', 'private', 'member'], daily);
  client.setQueryData(['studio-schedule', 'private', 'member'], schedule);
  vi.mocked(useStudioSession).mockReturnValue({
    workspace: { id: workspace, kind: 'customer', name: 'Test', billing: 'sandbox' },
    user: { id: account, role, email: 'sample@example.test', name: 'Person' },
    mode: 'accounts', logout: () => {},
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null,
    createElement(OwnerReports, { pick: vi.fn() }), createElement(BuyerUpdates))));
  client.clear();
  return html;
}

describe('private daily reports, bookings and updates', () => {
  it('opens on the most recent closed day and distinguishes incomplete records and test amounts', () => {
    const html = render('OWNER');
    for (const text of ['Daily report', 'Australia/Brisbane', 'So far today', '2 delivered', '1 of 2', 'US$14.50', 'US$0.50',
      'incomplete cost', '4.5 / 5 from 2 ratings', 'All amounts simulated']) expect(html).toContain(text);
    expect(html).not.toMatch(/US\$789.99|The studio sent a quote/);
  });
  it('explains constrained capacity and differentiates history from a planning estimate', () => {
    const html = render('OWNER');
    for (const text of ['Production schedule', '1 at risk', '2 of 6 total slots', '1 of 4', 'Checking media', 'Deadline at risk',
      'Planning estimate', '75th percentile of 5 similar runs', 'Fits schedule']) expect(html).toContain(text);
  });
  it('keeps report and inbox data separated by role, workspace and account', () => {
    for (const role of ['PRODUCER', 'REVIEWER'] as const) expect(render(role)).toBe('');
    for (const role of ['OWNER', 'CLIENT'] as const) {
      expect(render(role, 'another')).not.toMatch(/US\$|Checking media|The studio sent a quote/);
      expect(render(role, 'private', 'other')).not.toMatch(/US\$|Checking media|The studio sent a quote/);
    }
    const html = render('CLIENT');
    expect(html).not.toMatch(/US\$|Production schedule|Daily report/);
    for (const text of ['The studio sent a quote', '/orders?project=billing-order-id', '1 unread', 'Mark all as read',
      'in-app updates only']) expect(html).toContain(text);
  });
  it('shows scheduled recovery in place of a superseded finish estimate', () => {
    const renderProgress = (owner: boolean) => renderToStaticMarkup(createElement(OrderProgress, { owner, production: {
      mode: 'rehearsal', state: 'QUEUED', version: 1, recoveryCount: 2, retryAt: later,
      etaAt: '2099-01-01T00:00:00.000Z', stage: 'Resuming work', pendingCents: 0, spentCents: 123,
      monthlyCapCents: null, monthlyCents: null, capCents: null, canRetry: false, reason: null, projectId: null,
    } }));
    expect(renderProgress(true)).toContain('Automatic recoveries scheduled · 2');
    expect(renderProgress(false)).toContain('Recovery scheduled for');
    expect(renderProgress(false)).not.toMatch(/Estimated finish|US\$|Automatic recoveries scheduled/);
  });
});

describe('private browser notifications', () => {
  it('suppresses old events on opt-in and stale replies, and never stores a project or its message', () => {
    const baseline = alertSnapshot(feed, null)!;
    expect(baseline.notify).toBe(false);
    expect(baseline.saved).not.toMatch(/billing-order|quote|EPISODE/);
    expect(alertSnapshot(feed, 'bad')!.notify).toBe(false);
    expect(alertSnapshot(feed, baseline.saved)).toBeNull();
    expect(alertSnapshot({ ...feed, asOf: later }, baseline.saved)!.notify).toBe(false);
    expect(alertKey('studio', 'a')).not.toBe(alertKey('studio', 'b'));
    expect(alertKey('studio', 'a')).not.toBe(alertKey('another', 'a'));
  });
  it('alerts only once for new unread events and ignores old events reappearing after a feed change', () => {
    const initial = alertSnapshot(feed, null)!;
    const item = { ...feed.items[0]!, id: 'new', at: later };
    const next = alertSnapshot({ ...feed, items: [item], asOf: later }, initial.saved)!;
    expect(next.notify).toBe(true);
    expect(alertSnapshot({ ...feed, items: [{ ...item, unread: false }], asOf: later }, initial.saved)!.notify).toBe(false);
    expect(alertSnapshot({ ...feed, items: [item, ...feed.items], asOf: '2026-12-20T00:00:00.000Z' }, next.saved)!.notify).toBe(false);
    expect(alertSnapshot(feed, next.saved)).toBeNull();
  });
});
