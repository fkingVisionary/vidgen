import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { BillingPage } from './pages/BillingPage.tsx';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import { formatCents, hostedStripeUrl, planState, receiptText, sandboxRefunds, type BillingAccount, type BillingView, type StripeView } from './studio-billing.ts';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const account: BillingAccount = {
  id: 'customer', name: 'Morgan', email: 'morgan@example.test', active: true, deletionRequestedAt: null,
  plan: { status: 'none', periodEnd: null }, availableCents: 15035, reservedCents: 300, owedCents: 0,
  expiringCents: 0, nextExpiry: null,
  receipts: [{ id: 'receipt-1', kind: 'TOP_UP', amountCents: 15335, createdAt: '2026-12-19T04:35:10Z', orderId: null }],
};
const billing: BillingView = { mode: 'sandbox', topupCents: 2500, monthlyCents: 10000, accounts: [account] };

function render(role: StudioRole, data = billing, stripe?: StripeView, path = '/billing', kind: 'customer' | 'owner' = 'customer') {
  const user = { id: 'customer', name: account.name, email: account.email, role };
  vi.mocked(useStudioSession).mockReturnValue({
    user, logout: () => {}, mode: 'accounts', workspace: { id: 'studio', name: 'Studio', kind, billing: data.mode },
  });
  const client = new QueryClient();
  const key = ['billing', 'studio', user.id];
  client.setQueryData(key, data);
  if (stripe) client.setQueryData([...key, 'stripe'], stripe);
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(BillingPage))));
  client.clear();
  return html;
}

describe('client and owner billing', () => {
  it('shows client funds, onboarding, receipts and privacy controls without operator actions', () => {
    const html = render('CLIENT');
    for (const text of ['US$150.35', 'US$3.00', 'href="/orders"', 'Download', 'Export my data', 'Request account deletion', 'test credit']) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('Test a payment');
    expect(html).not.toContain('Manage billing in Stripe');
    expect(html).not.toContain('Permanently delete');
  });

  it('summarises all wallet balances only for owners and keeps holds separate', () => {
    const other = { ...account, id: 'other', availableCents: 800, reservedCents: 304 };
    const data = { ...billing, accounts: [account, other] };
    const owner = render('OWNER', data);
    const client = render('CLIENT', data);
    for (const text of ['All client wallets', 'US$158.35', 'US$6.04']) {
      expect(owner).toContain(text);
      expect(client).not.toContain(text);
    }
    expect(render('OWNER', { ...billing, accounts: [] })).not.toContain('All client wallets');
  });

  it('keeps cached balances hidden from other roles or a different client', () => {
    for (const role of ['REVIEWER', 'PRODUCER'] as const) expect(render(role)).not.toContain('US$150.35');
    const other = { ...account, id: 'other', email: 'other@example.test' };
    const html = render('CLIENT', { ...billing, accounts: [other] });
    expect(html).not.toContain('US$150.35');
    expect(html).not.toContain(other.email);
  });

  it('shows only the requested wallet and offers recovery for missing or ambiguous account links', () => {
    const other = { ...account, id: 'other', availableCents: 800, reservedCents: 304, receipts: [] };
    const data = { ...billing, accounts: [account, other] };
    const wallet = (query: string) => render('OWNER', data, undefined, '/billing?' + query);
    const selected = wallet('account=other');
    expect(selected).toContain('US$8.00');
    expect(selected).not.toMatch(/US\$150\.35|US\$158\.35|All client wallets/);
    expect(wallet('account=customer')).toContain('US$150.35');
    for (const query of ['account=removed', 'account=', 'account=customer&account=other']) {
      const html = wallet(query);
      expect(html).toContain('This wallet is unavailable');
      expect(html).toContain('href="/billing"');
      expect(html).not.toMatch(/US\$|All client wallets|Test a payment|Credit balance/);
    }
    const client = render('CLIENT', data, undefined, '/billing?account=other');
    expect(client).toContain('US$150.35');
    expect(client).not.toContain('US$8.00');
  });

  it('leaves the creator studio billing overview and wallet styles intact', () => {
    const owner = render('OWNER', billing, undefined, '/billing', 'owner');
    expect(owner).not.toMatch(/All client wallets|studio-kicker|US\$/);
    expect(owner).toContain('Select a client');
    const wallet = render('OWNER', billing, undefined, '/billing?account=customer', 'owner');
    expect(wallet).toContain('bg-slate-900');
    expect(wallet).toContain('US$150.35');
  });

  it('offers withdrawal to the client and requires manual file review before owner fulfilment', () => {
    const data = { ...billing, accounts: [{ ...account, deletionRequestedAt: '2026-12-19T04:36:17Z' }] };
    const client = render('CLIENT', data);
    expect(client).toContain('Withdraw request');
    expect(client).not.toContain('Request account deletion');
    const owner = render('OWNER', data);
    expect(owner).toMatch(/<button[^>]+disabled=""[^>]*>Permanently delete account/);
    expect(owner).toContain('production files');
    expect(owner).not.toContain('Export my data');
  });

  it('keeps outstanding reversals separate from monthly credit and blocks deletion', () => {
    const data = { ...billing, accounts: [{ ...account, owedCents: 2300, deletionRequestedAt: '2026-12-19T04:36:17Z' }] };
    const client = render('CLIENT', data);
    expect(client).toContain('US$23.00 outstanding');
    expect(client).toContain('one-time top-ups');
    expect(client).toContain('Monthly credits can’t cover it');
    const owner = render('OWNER', data);
    expect(owner).toContain('Clear this client’s balance and holds first');
    expect(owner).toMatch(/<input[^>]+type="checkbox"[^>]+disabled=""/);
  });

  it('never assumes that a successful checkout redirect confirms payment', () => {
    const html = render('CLIENT', { ...billing, mode: 'stripe_test' }, {
      currency: 'USD', topupCents: 3000, monthlyCents: 9000, portalAvailable: true,
      subscription: { status: 'past_due', expiresAt: null, cancelAtPeriodEnd: false },
    }, '/billing?checkout=success');
    expect(html).toContain('after Stripe confirms payment');
    expect(html).toContain('US$30.00');
    expect(html).toContain('US$150.35');
    expect(html).toContain('Payment failed');
    expect(html).toContain('Manage billing in Stripe');
    expect(html).not.toContain('Subscribe with Stripe');
  });
});

describe('billing records and payment options', () => {
  it('refunds only the server-listed remainder and drops the selection when that amount changes', () => {
    expect(sandboxRefunds(account)).toEqual([]);
    const payments = (amountCents: number) => sandboxRefunds({
      ...account, refundablePayments: [{ receiptId: 'older-receipt', amountCents, kind: 'MONTHLY' }],
    });
    const [choice] = payments(2345);
    expect(choice?.payload).toEqual({ receiptId: 'older-receipt', expectedAmountCents: 2345 });
    expect(choice?.label).toContain('US$23.45');
    expect(payments(1375).find((row) => row.key === choice?.key)).toBeUndefined();
  });

  it('formats cents without approximations and excludes payment processor fields from receipts', () => {
    expect(formatCents(1)).toBe('US$0.01');
    expect(formatCents(123456)).toBe('US$1,234.56');
    const row = { ...account.receipts[0]!, paymentId: 'private-id', orderId: 'order-1' };
    const receipt = receiptText('stripe_test', row);
    expect(receipt).toContain('Stripe test');
    expect(receipt).toContain('US$153.35');
    expect(receipt).toContain('order-1');
    expect(receipt).not.toContain('private-id');
  });

  it('distinguishes cancellation, expiring periods and payment failures', () => {
    const end = '2026-12-20T00:00:00Z';
    const now = Date.parse(end) - 1;
    const current = { status: 'active', periodEnd: end } as const;
    expect(planState(current, null, now).label).toBe('Active');
    expect(planState(current, null, now + 1).label).toBe('Allowance expired');
    expect(planState(current, { status: 'active', expiresAt: end, cancelAtPeriodEnd: true }, now).label).toBe('Cancels at period end');
    expect(planState({ ...current, status: 'canceled' }).allowStart).toBe(true);
    expect(planState({ ...current, status: 'past_due' }).label).toBe('Payment failed');
    expect(planState(current, { status: 'incomplete', expiresAt: null, cancelAtPeriodEnd: false }).allowStart).toBe(false);
  });

  it('limits redirects to the matching HTTPS session service', () => {
    const checkout = 'https://checkout.stripe.com/c/pay/test';
    const portal = 'https://billing.stripe.com/p/session/test';
    expect(hostedStripeUrl(checkout, false)).toBe(checkout);
    expect(hostedStripeUrl(portal, true)).toBe(portal);
    for (const url of [portal, 'http://checkout.stripe.com', 'https://checkout.stripe.com.invalid', 'https://user@checkout.stripe.com', '/local']) {
      expect(() => hostedStripeUrl(url, false)).toThrow();
    }
  });
});
