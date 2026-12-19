import { useQuery } from '@tanstack/react-query';
import { request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';

export interface BillingReceipt {
  id: string;
  kind: 'TOP_UP' | 'MONTHLY' | 'REFUND' | 'CHARGEBACK' | 'RESERVE' | 'SETTLE' | 'RELEASE';
  amountCents: number;
  createdAt: string;
  orderId: string | null;
}

export interface BillingAccount {
  id: string;
  name: string;
  email: string;
  active: boolean;
  deletionRequestedAt: string | null;
  plan: { status: 'none' | 'active' | 'past_due' | 'canceled' | 'ending'; periodEnd: string | null };
  availableCents: number;
  reservedCents: number;
  owedCents: number;
  expiringCents: number;
  nextExpiry: string | null;
  receipts: BillingReceipt[];
  membership?: { tier: string; status: string };
  refundablePayments?: { receiptId: string; amountCents: number; kind: 'TOP_UP' | 'MONTHLY' }[];
}

export interface BillingView {
  mode: 'sandbox' | 'stripe_test';
  topupCents: number;
  monthlyCents: number;
  accounts: BillingAccount[];
}

export interface StripeView {
  monthlyCents: number;
  topupCents: number;
  currency: 'USD';
  portalAvailable: boolean;
  subscription: { status: string; expiresAt: string | null; cancelAtPeriodEnd: boolean } | null;
}

export function useBilling() {
  const { user, workspace } = useStudioSession();
  return useQuery({
    queryKey: ['billing', workspace.id, user?.id],
    queryFn: () => request<BillingView>('GET', '/api/billing'),
    enabled: (user?.role === 'OWNER' || user?.role === 'CLIENT') &&
      (workspace.billing === 'sandbox' || workspace.billing === 'stripe_test'),
    retry: false,
  });
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const formatCents = (cents: number) => usd.format(cents / 100).replace('$', 'US$');

export const receiptLabel: Record<BillingReceipt['kind'], string> = {
  TOP_UP: 'Credit top-up', MONTHLY: 'Monthly allowance', REFUND: 'Refund', CHARGEBACK: 'Payment reversed',
  RESERVE: 'Credit reserved', SETTLE: 'Order charge', RELEASE: 'Credit released',
};

/** Bind the amount the owner saw to their choice, even across a background balance refresh. */
export function sandboxRefunds(account: BillingAccount) {
  return (account.refundablePayments ?? []).map(({ receiptId, amountCents, kind }) => ({
    key: receiptId + ':' + amountCents,
    label: formatCents(amountCents) + ' · ' + receiptLabel[kind] + ' · ' + receiptId,
    payload: { receiptId, expectedAmountCents: amountCents },
  }));
}

/** Only follow a hosted session issued for the requested Stripe service. */
export function hostedStripeUrl(value: string, portal: boolean) {
  const url = new URL(value);
  const expected = portal ? 'https://billing.stripe.com' : 'https://checkout.stripe.com';
  if (url.origin !== expected || url.username || url.password) throw new Error('Invalid Stripe destination.');
  return url.href;
}

export function receiptText(mode: BillingView['mode'], receipt: BillingReceipt) {
  return [
    mode === 'sandbox' ? 'Sandbox receipt' : 'Stripe test receipt',
    'Test transaction only. No real funds exchanged.',
    '',
    receiptLabel[receipt.kind],
    'Amount in USD  ' + formatCents(receipt.amountCents),
    'Recorded  ' + receipt.createdAt,
    'Receipt  ' + receipt.id,
    ...(receipt.orderId ? ['Order  ' + receipt.orderId] : []),
    '',
  ].join('\n');
}

/** A checkout return only indicates navigation. Access and balances always come from the server. */
export function planState(plan: BillingAccount['plan'], subscription?: StripeView['subscription'], now = Date.now()) {
  const status = subscription?.status ?? plan.status;
  const until = subscription?.expiresAt ?? plan.periodEnd;
  const expired = !!until && Date.parse(until) <= now;
  const ending = subscription?.cancelAtPeriodEnd || status === 'ending';
  if (status === 'none') return { label: 'No monthly plan', allowStart: true, warning: false, until: null };
  if (status === 'incomplete_expired') return { label: 'Checkout expired', allowStart: true, warning: true, until: null };
  if (status === 'canceled') return { label: expired ? 'Cancelled · Allowance expired' : 'Cancelled', allowStart: true, warning: false, until };
  if (status === 'past_due' || status === 'unpaid') return { label: 'Payment failed', allowStart: false, warning: true, until };
  if (status === 'paused') return { label: 'Paused', allowStart: false, warning: true, until };
  if (status === 'incomplete') return { label: 'Payment pending', allowStart: false, warning: true, until: null };
  if (expired) return { label: 'Allowance expired', allowStart: false, warning: true, until };
  if (ending) return { label: 'Cancels at period end', allowStart: false, warning: false, until };
  if (status === 'active' || status === 'trialing') return { label: 'Active', allowStart: false, warning: false, until };
  return { label: 'Check subscription', allowStart: false, warning: true, until };
}
