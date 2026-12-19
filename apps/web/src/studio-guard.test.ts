import type { GuardAlert, GuardView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole, type StudioSessionView } from './studio-account.tsx';
import { episodeDeadline, StudioGuard } from './studio-guard.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const late: GuardAlert = {
  key: 'private-key', reason: 'DELIVERY', title: 'Check a late order', detail: 'Due yesterday',
  orderId: 'one&two/three', draft: 'A <short> update', urgent: true, reviewed: false, canReview: true,
};
const sample: GuardView = {
  asOf: '2026-12-19T00:00:00Z', alerts: [late], total: 1, reserved: 1, protectedSlots: 2,
  full: false, paused: false, automation: true, stopId: null,
  episodes: [
    { id: 'later', title: 'Episode B', dueAt: '2026-12-20T23:30:00Z', minutes: 12 },
    { id: 'earlier', title: 'Episode A', dueAt: '2026-12-18T23:30:00Z', minutes: 30 },
  ],
};

function render(data = sample, role: StudioRole = 'OWNER', scope: Partial<StudioSessionView['workspace']> = {}) {
  const client = new QueryClient();
  client.setQueryData(['studio-guard', 'customer', 'own'], data);
  vi.mocked(useStudioSession).mockReturnValue({
    mode: 'accounts', logout: vi.fn(),
    workspace: { id: 'customer', kind: 'customer', billing: 'sandbox', name: 'Studio', ...scope },
    user: { id: 'own', role, name: 'Owner', email: 'owner@example.com' },
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, null, createElement(StudioGuard))));
  client.clear();
  return html;
}

describe('studio guard', () => {
  it('isolates cached operations and personal planning by owner and workspace', () => {
    for (const role of ['CLIENT', 'PRODUCER', 'REVIEWER'] as const) expect(render(sample, role)).toBe('');
    expect(render(sample, 'OWNER', { kind: 'owner' })).toBe('');
    expect(render(sample, 'OWNER', { billing: 'off' })).toBe('');
    expect(render(sample, 'OWNER', { id: 'other' })).not.toMatch(/Episode A|late order|No outstanding alerts/);
    expect(render(sample, 'OWNER', { billing: 'stripe_test' })).toContain('Episode A');
  });

  it('only exposes copyable text for delivery drafts and uses encoded same-site order links', () => {
    const html = render();
    expect(html).toContain('href="/orders?project=one%26two%2Fthree"');
    expect(html).toContain('A &lt;short&gt; update');
    expect(html).toContain('Copy draft');
    expect(html).toContain('Mark reviewed');
    expect(html).not.toMatch(/private-key|mailto:|Send draft|<short>/);
    const reviewed = render({ ...sample, alerts: [{ ...late, reason: 'REVISIONS', reviewed: true }] });
    expect(reviewed).toContain('Reviewed · 1');
    expect(reviewed).not.toMatch(/Copy draft|short|Mark reviewed/);
  });

  it('surfaces urgent cases first and distinguishes truncated snapshots from an empty queue', () => {
    const pricing: GuardAlert = { key: 'price', reason: 'PRICING', urgent: false, title: 'Check pricing',
      detail: 'High support cost', memberId: 'customer/1&2', reviewed: false, canReview: false };
    const html = render({ ...sample, alerts: [pricing, late], total: 7 });
    expect(html.indexOf('Check a late order')).toBeLessThan(html.indexOf('Check pricing'));
    expect(html).toContain('Showing 2 of 7 alerts');
    expect(html).toContain('href="/billing?account=customer%2F1%262"');
    expect(render({ ...sample, alerts: [pricing] })).not.toContain('Mark reviewed');
    expect(render({ ...sample, alerts: [], total: 4 })).not.toContain('No outstanding alerts');
    expect(render({ ...sample, alerts: [], total: 0 })).toContain('No outstanding alerts');
  });

  it('guards the provider stop and never offers a resume or one-click confirmation', () => {
    const html = render();
    expect(html).toMatch(/disabled="">Review safety stop/);
    expect(html).toContain('all customer orders');
    expect(html).not.toMatch(/Confirm safety stop|Resume/);
    const stopped = render({ ...sample, stopId: 'stop', paused: true });
    expect(stopped).toContain('Safety stop active');
    expect(stopped).not.toMatch(/Report a provider outage|Resume/);
    expect(render({ ...sample, automation: false })).not.toContain('Report a provider outage');
  });

  it('orders personal deadlines, highlights overdue episodes and protects completion and removal', () => {
    const html = render();
    expect(html.indexOf('Episode A')).toBeLessThan(html.indexOf('Episode B'));
    expect(html).toContain('Overdue');
    expect(html).toContain('2 slots protected');
    expect(html).toContain('Add deadline');
    expect(html).toContain('Mark finished');
    expect(html).not.toMatch(/Confirm finished|Confirm removal/);
    const episodes = Array.from({ length: 52 }, (_, i) => ({ ...sample.episodes[1]!, id: String(i) }));
    expect(render({ ...sample, episodes })).not.toContain('Add deadline');
  });

  it('serializes valid local deadlines to UTC and rejects past, rollover and distant dates', () => {
    const now = new Date(2027, 0, 1, 12).getTime();
    expect(episodeDeadline('2027-01-02T13:30', now)).toBe(new Date(2027, 0, 2, 13, 30).toISOString());
    for (const invalid of ['', '2027-02-29T12:00', '2027-02-18T24:00', '2027-01-01T12:00', '2027-01-01T12:00Z',
      '2028-01-03T12:30', '2026-12-31T12:00', 'oops']) expect(episodeDeadline(invalid, now)).toBeNull();
  });
});
