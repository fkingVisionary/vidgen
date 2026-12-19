import type { BillingOrder, StudioPlanOffer, StudioPlansView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import type { BillingAccount } from './studio-billing.ts';
import { creditStatement, exactTopUp, planRecovery, reviewTerms, selectOffer, stillAvailable, testInvoice } from './studio-membership-actions.ts';
import { MembershipInvitation, QuoteTopUp, StudioMembership } from './studio-membership.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const stamp = '2026-12-19T01:00:00.000Z';
const end = '2099-01-19T01:00:00.000Z';
const account: BillingAccount = {
  id: 'customer', name: 'Example', email: 'buyer@example.test', active: true, deletionRequestedAt: null,
  plan: { status: 'none', periodEnd: null }, availableCents: 501, reservedCents: 300, owedCents: 0,
  expiringCents: 0, nextExpiry: null,
  receipts: [{ id: 'test-id', kind: 'TOP_UP', amountCents: 801, createdAt: stamp, orderId: null }],
};
const quote: BillingOrder = {
  id: 'order-1', memberId: account.id, memberEmail: account.email, kind: 'SAMPLE', brief: 'First film', targetSeconds: 30,
  style: 'Drawing', status: 'QUOTED', quoteVersion: 4, priceCents: 1900, creditCents: 0, totalCents: 1900, sampleOrderId: null,
  revisionLimit: 1, revisionsUsed: 0, deliveryDays: 5, expiresAt: end, acceptedAt: null, dueAt: null, startedAt: null,
  previewVersion: null, approvedVersion: null, revisionNotes: null, previewUrl: null, deliveryUrl: null, downloadUrl: null,
  deliveredAt: null, cancelledAt: null, reason: null, supportMinutes: null, operatorCostCents: null, createdAt: stamp, updatedAt: stamp,
};
const offer: StudioPlanOffer = { tier: 'creator', priceCents: 64000, slots: 2, availability: 'open' };
const larger: StudioPlanOffer = { tier: 'growth', priceCents: 128000, slots: 4, availability: 'full' };
const view: StudioPlansView = {
  version: 1, tier: null, priceCents: 0, status: 'none', periodEnd: null, slots: 0, nextTier: null, nextPriceCents: null, retryAt: null,
  failures: 0, failNext: false, monthlyAvailableCents: 0, rolloverDays: 5, offers: [offer, larger],
  availableCents: 501, reservedCents: 300, stoppedRenewal: null, blockedReason: null, shortfalls: [{ orderId: quote.id, kind: quote.kind, amountCents: 1399, quoteVersion: 4 }],
  events: [],
};
const active: StudioPlansView = { ...view, tier: offer.tier, priceCents: offer.priceCents, slots: 2, status: 'active', periodEnd: end };

function render(data: StudioPlansView, element: ReactElement = createElement(StudioMembership, { account }),
  role: StudioRole = 'CLIENT', billing: 'sandbox' | 'stripe_test' = 'sandbox', enabled = true) {
  const user = { id: account.id, name: account.name, email: account.email, role };
  vi.mocked(useStudioSession).mockReturnValue({
    user, logout: () => {}, mode: 'accounts', workspace: { id: 'workspace', name: 'Studio', kind: 'customer', billing, storefront: enabled ? 'beta' : undefined },
  });
  const client = new QueryClient();
  client.setQueryData(['billing', 'workspace', user.id, 'plans'], data);
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)));
  client.clear();
  return html;
}

describe('sandbox monthly plans', () => {
  it('ties tier choice to confirmed availability and exact prices', () => {
    const change = selectOffer(view, offer)!;
    expect(change).toEqual({ action: 'start', tier: 'creator', amountCents: 64000 });
    expect(selectOffer(view, larger)).toEqual({ action: 'waitlist', tier: 'growth', amountCents: 128000 });
    expect(selectOffer(active, larger)).toBeNull();
    expect(selectOffer({ ...view, blockedReason: 'Intake paused' }, offer)).toBeNull();
    expect(stillAvailable(view, change)).toBe(true);
    expect(stillAvailable({ ...view, offers: [{ ...offer, priceCents: 65000 }] }, change)).toBe(false);
    expect(stillAvailable({ ...view, offers: [{ ...offer, availability: 'full' }] }, change)).toBe(false);
    expect(render(view)).toContain('Join waitlist');
    expect(render({ ...view, offers: [] })).toContain('Monthly offers are unavailable');
  });

  it('uses the current price when resuming an expired pause and contracted terms for a scheduled one', () => {
    const options: StudioPlanOffer[] = [{ ...offer, priceCents: 65000 }];
    const pausing = { ...active, status: 'pausing' } as const;
    const before = planRecovery(pausing)!;
    expect(planRecovery({ ...pausing, offers: options })).toBeNull();
    const after = planRecovery({ ...pausing, status: 'paused', offers: options })!;
    expect(before).toMatchObject({ action: 'resume', amountCents: 64000 });
    expect(after).toMatchObject({ action: 'resume', amountCents: 65000 });
    expect(reviewTerms(pausing, before).detail).toContain('continue on');
    expect(reviewTerms({ ...pausing, status: 'paused' }, after).detail).toContain('US$650.00 in test credit today');
    expect(planRecovery({ ...active, status: 'paused', offers: [] })).toBeNull();
  });

  it('distinguishes a blocked switch from a manual pause and quotes the current resume price', () => {
    const paused: StudioPlansView = { ...active, status: 'paused', periodEnd: null,
      stoppedRenewal: { reason: 'budget', tier: 'growth', at: stamp }, offers: [{ ...offer, priceCents: 65000 }] };
    const html = render(paused);
    for (const text of ['Growth renewal stopped', 'remaining production budget', 'US$3.00 held for orders',
      'Resuming Creator', 'US$650.00 in test credit', 'Check availability', 'Review reserved orders']) expect(html).toContain(text);
    expect(html).not.toContain('Retry payment');
    expect(render({ ...paused, stoppedRenewal: null })).not.toContain('renewal stopped');
    const blocked = render({ ...paused, blockedReason: 'Intake closed' });
    expect(blocked).not.toContain('Resume plan');
    expect(blocked).toContain('Cancel plan');
  });

  it('provides cancellation, payment recovery and a way to undo a pending tier change', () => {
    const pending = { ...active, nextTier: 'growth', nextPriceCents: 128000 };
    expect(selectOffer(pending, offer)).toMatchObject({ action: 'change', tier: 'creator' });
    expect(render(pending)).toContain('your plan will pause');
    expect(render({ ...pending, offers: [offer, { ...larger, availability: 'open' }] })).toContain('Switches to Growth at US$1,280.00');
    const due = { ...active, status: 'past_due', retryAt: end } as const;
    expect(planRecovery(due)).toEqual({ action: 'retry', tier: 'creator', amountCents: 64000 });
    const html = render(due);
    expect(html).toContain('Cancel plan');
    expect(html).toContain('Retry payment');
    expect(html).toContain('Next check');
    const blocked = render({ ...due, blockedReason: 'New work paused' });
    expect(blocked).toContain('Cancel plan');
    expect(blocked).not.toContain('Retry payment');
  });

  it('protects plan records by role, member and billing mode even with a cached view', () => {
    expect(render(active, undefined, 'OWNER')).toBe('');
    expect(render(active, undefined, 'CLIENT', 'sandbox', false)).toBe('');
    expect(render(active, undefined, 'CLIENT', 'stripe_test')).toBe('');
    expect(render(active, createElement(StudioMembership, { account: { ...account, id: 'other' } }))).toBe('');
    expect(render(view, createElement(MembershipInvitation))).toContain('/billing#membership');
    expect(render(active, createElement(MembershipInvitation))).toBe('');
  });

  it('offers only an exact and current quote shortfall, separately from acceptance', () => {
    const choice = exactTopUp(view, account, quote, Date.parse(stamp))!;
    expect(choice).toEqual({ action: 'topup', orderId: 'order-1', quoteVersion: 4, amountCents: 1399 });
    expect(reviewTerms(view, choice).detail).toContain('accept it separately');
    expect(render(view, createElement(QuoteTopUp, { order: quote, account }))).toContain('Add US$13.99 test credit');
    for (const stale of [{ ...quote, memberId: 'other' }, { ...quote, totalCents: 1901 },
      { ...quote, quoteVersion: 5 }, { ...quote, expiresAt: stamp }]) {
      expect(exactTopUp(view, account, stale, Date.parse(stamp))).toBeNull();
    }
    for (const changed of [{ ...account, owedCents: 1 }, { ...account, availableCents: 503 }, { ...account, deletionRequestedAt: stamp }]) {
      expect(exactTopUp(view, changed, quote, Date.parse(stamp))).toBeNull();
    }
    expect(stillAvailable({ ...view, shortfalls: [] }, choice)).toBe(false);
  });

  it('distinguishes paid test invoices from failed attempts and omits private fields', () => {
    const row = { id: 'invoice', action: 'start', tier: 'creator', createdAt: stamp, amountCents: 64000, feedback: 'private' };
    const failed = { ...row, id: 'failed-payment', amountCents: 0, action: 'failed' };
    expect(testInvoice(row)).toContain('Test payment  US$640.00');
    expect(testInvoice(row)).not.toContain('private');
    expect(testInvoice(failed)).toBeNull();
    expect(render({ ...active, events: [row, failed] }).match(/Download test invoice/g)).toHaveLength(1);
    expect(creditStatement(account, new Date(stamp))).toContain('Credit top-up    US$8.01');
    expect(creditStatement(account, new Date(stamp))).not.toContain(account.email);
  });
});
