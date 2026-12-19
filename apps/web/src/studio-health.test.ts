import type { StudioHealthView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import { StudioHealth } from './studio-health.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const sample: StudioHealthView = {
  checkedAt: '2026-12-19T02:00:00.000Z',
  intake: { closed: false, version: 2 },
  mode: 'rehearsal', paused: false, slots: { used: 1, limit: 4 },
  capacity: { usedCents: 150, committedCents: 450, freeCents: 400, limitCents: 1000, activeOrders: 1 },
  audit: { checkedAccounts: 2, checkedOrders: 3, issueCount: 0, issues: [] },
  checks: [{ state: 'ok', label: 'Worker', message: 'Ready.' }],
  attention: [], attentionCount: 0,
};

function render(data: StudioHealthView, role: StudioRole = 'OWNER', workspace = 'private') {
  const client = new QueryClient();
  client.setQueryData(['studio-health', 'private', 'member'], data);
  vi.mocked(useStudioSession).mockReturnValue({
    workspace: { id: workspace, kind: 'customer', name: 'Test', billing: 'sandbox' },
    user: { id: 'member', role, email: 'private@example.com', name: 'Private name' },
    mode: 'accounts', logout: () => {},
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(StudioHealth, { pick: vi.fn() })));
  client.clear();
  return html;
}

describe('owner order health', () => {
  it('keeps the summary private even if a cached snapshot exists', () => {
    for (const role of ['PRODUCER', 'REVIEWER', 'CLIENT'] as const) expect(render(sample, role)).toBe('');
    expect(render(sample, 'OWNER', 'other')).toContain('Checking studio capacity');
    expect(render(sample, 'OWNER', 'other')).not.toContain('US$');
  });

  it('distinguishes usage, commitments, remaining budget, slot count and simulated costs', () => {
    const html = render(sample);
    for (const text of ['1 of 4 slots', 'Simulated generation costs only', 'US$1.50', 'US$4.50', 'US$4.00',
      'width="15"', 'width="45"', 'width="40"', 'Pending calls count at their maximum', '1 active order', 'Passed',
      'Close intake', 'Checked 2 accounts and 3 orders']) expect(html).toContain(text);
    expect(html).not.toContain('Reopen intake');
  });

  it('shows the active incident and keeps reopening unavailable until the owner reviews it', () => {
    const stopped: StudioHealthView = {
      ...sample, mode: 'native', paused: true, intake: { closed: true, version: 3 },
      safety: {
        activeId: 'incident', burstCapCents: 200, burstUsedCents: 170, spikeMultiplier: 3, spikeMinCents: 100,
        incidents: [{ id: 'incident', reason: 'SPIKE', orderId: '12345678-extra', observedMicros: '1500001',
          limitMicros: '1500000', createdAt: sample.checkedAt, resolvedAt: null }],
      },
    };
    const html = render(stopped);
    for (const text of ['New orders and spending stopped', 'Check order 12345678', '$1.500001',
      'Clear stop and stay paused', 'Needs review']) expect(html).toContain(text);
    expect(html).not.toMatch(/Reopen intake|12345678-extra/);
    expect(render(stopped, 'CLIENT')).toBe('');
  });

  it('shows paid generation risk even when intake is closed and an overage has exhausted all capacity', () => {
    const html = render({ ...sample, intake: { closed: true, version: 3 }, mode: 'native', paused: true,
      slots: { used: 4, limit: 4 }, capacity: { ...sample.capacity!, usedCents: 1200, freeCents: 0 } });
    for (const text of ['incur real provider charges', 'Order intake closed', 'Reopen intake', 'At capacity',
      'exceed the limit by US$6.50', 'width="100"']) expect(html).toContain(text);
    expect(html).not.toContain('Confirm reopening');
    expect(html).not.toContain('width="-');
  });

  it('surfaces urgent actions, truncated lists and billing issues without exposing internal codes', () => {
    const html = render({ ...sample,
      audit: { ...sample.audit, issueCount: 3, issues: [{ code: 'AUDIT_DEBT', orderId: null, message: 'Check customer balances.' }] },
      checks: [
        { state: 'blocked', label: 'Worker', message: 'No signal.' },
        { state: 'warning', label: 'Limits', message: 'Low budget.' },
      ],
      attentionCount: 4, attention: [{ orderId: '12345678-more', urgent: true, code: 'HELD_TASK', message: 'Review the held order.' }],
    });
    for (const text of ['Urgent', 'Showing 1 of 4', 'View order 12345678', '1 blocked', '1 warning', '3 billing issues',
      'Check customer balances.', 'Review the held order.', 'Showing 1 of 3 issues']) expect(html).toContain(text);
    for (const hidden of ['AUDIT_DEBT', 'HELD_TASK', 'private@example.com', '12345678-more', 'Passed']) expect(html).not.toContain(hidden);
  });

  it('omits automated budgets in manual mode and handles an explicitly zero rehearsal limit', () => {
    const manual = render({ ...sample, mode: 'off', capacity: null });
    expect(manual).toContain('Manual production');
    expect(manual).not.toContain('Monthly limit');
    const zero = render({ ...sample, capacity: { ...sample.capacity!, limitCents: 0, freeCents: 0 } });
    expect(zero).not.toMatch(/NaN|Infinity/);
    expect(zero).toContain('exceed the limit by US$6.00');
  });
});
