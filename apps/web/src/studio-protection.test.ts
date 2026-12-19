import type { ProtectionSummary, SupportHistory } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { BillingPage } from './pages/BillingPage.tsx';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import type { BillingView } from './studio-billing.ts';
import { OrderSupport, StudioProtection } from './studio-protection.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const summary: ProtectionSummary = {
  clients: [{ memberId: 'client', email: 'buyer@example.test', openCases: 1, blocked: true, signals: { CHARGEBACKS: 1 } }],
  openCases: 1, attention: 1, blocked: 1,
};
const history: SupportHistory = {
  orderId: 'order', cases: [{ category: 'RIGHTS', id: 'case', createdAt: '2026-12-01T10:00:00.000Z',
    message: 'Confirm image rights', resolvedAt: '2026-12-01T11:00:00.000Z', resolution: 'Licence verified.' }],
};
const billing: BillingView = {
  mode: 'sandbox', monthlyCents: 20000, topupCents: 5000,
  accounts: [{ id: 'client', email: 'buyer@example.test', name: 'Customer', active: true, deletionRequestedAt: null,
    expiringCents: 0, nextExpiry: null, plan: { status: 'none', periodEnd: null },
    availableCents: 3200, reservedCents: 0, owedCents: 0, receipts: [] }],
};

function render(role: StudioRole, workspace = 'private', account?: string, pending = false) {
  const client = new QueryClient();
  const id = role.toLowerCase();
  client.setQueryData(['studio-protection', 'private', 'owner'], summary);
  client.setQueryData(['billing', 'private', 'owner'], billing);
  client.setQueryData(['studio-protection', 'private', 'client', 'cases', 'order'], pending ? {
    orderId: 'order', cases: [{ ...history.cases[0], resolution: null, resolvedAt: null }],
  } : history);
  vi.mocked(useStudioSession).mockReturnValue({
    workspace: { id: workspace, kind: 'customer', name: 'Test', billing: 'sandbox' },
    user: { id, role, email: 'somebody@example.test', name: 'Person' }, mode: 'accounts', logout: () => {},
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, {
    initialEntries: [account ? '/billing?account=' + account : '/orders'],
  }, account ? createElement(BillingPage) : [
    createElement(StudioProtection, { key: 'owner', pick: vi.fn() }),
    createElement(OrderSupport, { key: 'buyer', order: { id: 'order', memberId: 'client' } }),
  ])));
  client.clear();
  return html;
}

describe('private support and account review', () => {
  it('keeps customer messages, account flags and notes isolated by role and workspace', () => {
    const owner = render('OWNER');
    expect(owner).toContain('buyer@example.test');
    expect(owner).toContain('1 paused');
    expect(owner).not.toContain('Licence verified');
    const buyer = render('CLIENT');
    expect(buyer).toContain('Licence verified');
    expect(buyer).toContain('Send support request');
    expect(buyer).not.toMatch(/Account review|buyer@example.test/);
    expect(render('CLIENT', 'other')).not.toContain('Licence verified');
    expect(render('OWNER', 'other')).not.toContain('buyer@example.test');
    expect(render('PRODUCER')).toBe('');
    expect(render('REVIEWER')).toBe('');
  });
  it('waits for an existing request before allowing another', () => {
    const html = render('CLIENT', 'private', undefined, true);
    expect(html).toContain('Awaiting a reply');
    expect(html).not.toContain('Send support request');
  });
  it('preselects only an existing wallet on the billing handoff', () => {
    expect(render('OWNER', 'private', 'client')).toContain('US$32.00');
    expect(render('OWNER', 'private', 'unknown')).not.toContain('US$32.00');
  });
});
