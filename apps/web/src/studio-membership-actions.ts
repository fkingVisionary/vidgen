import type { BillingOrder, StudioPlanOffer, StudioPlansAction, StudioPlansView } from '@docengine/core';
import { formatDate } from './format.ts';
import { formatCents, receiptLabel, type BillingAccount } from './studio-billing.ts';
import { expiredQuote } from './studio-orders.ts';

type WithoutId<T> = T extends unknown ? Omit<T, 'requestId' | 'version'> : never;
export type PlanIntent = WithoutId<StudioPlansAction>;
type PlanEvent = StudioPlansView['events'][number];

export const tierName = (tier: string) => tier.slice(0, 1).toUpperCase() + tier.slice(1);

export const planLabels = {
  none: 'Pay as you go', active: 'Active', paused: 'Paused', pausing: 'Pause scheduled',
  ending: 'Cancellation scheduled', canceled: 'Cancelled', waitlist: 'On the waitlist', past_due: 'Payment failed',
} satisfies Record<StudioPlansView['status'], string>;

export function selectOffer(view: StudioPlansView, offer: StudioPlanOffer): PlanIntent | null {
  if (view.blockedReason || offer.availability === 'blocked') return null;
  const { tier, priceCents: amountCents } = offer;
  if (view.status === 'active') {
    if (offer.availability === 'full' ||
      ((view.nextTier ?? view.tier) === tier && (view.nextPriceCents ?? view.priceCents) === amountCents)) return null;
    return { action: 'change', tier, amountCents };
  }
  if (!['none', 'canceled', 'waitlist'].includes(view.status)) return null;
  if (offer.availability === 'full') {
    if (view.status === 'waitlist' && view.tier === tier) return null;
    return { action: 'waitlist', tier, amountCents };
  }
  return { action: 'start', tier, amountCents };
}

export function planRecovery(view: StudioPlansView): PlanIntent | null {
  if (view.blockedReason || !view.tier) return null;
  const tier = view.tier;
  const current = view.offers.find(row => row.tier === tier && row.availability === 'open');
  if (!current) return null;
  if (view.status === 'paused') return { action: 'resume', tier, amountCents: current.priceCents };
  if (current.priceCents !== view.priceCents) return null;
  if (view.status === 'past_due') return { action: 'retry', tier, amountCents: view.priceCents };
  if (view.status === 'ending' || view.status === 'pausing') return { action: 'resume', tier, amountCents: view.priceCents };
  return null;
}

/** The catalogue and unheld balance can change without a plan version change. */
export function stillAvailable(view: StudioPlansView, choice: PlanIntent) {
  switch (choice.action) {
    case 'cancel': case 'pause': case 'restore': return true;
    case 'fail_next': return !view.failNext && !view.blockedReason;
    case 'topup': return !view.blockedReason && view.shortfalls.some(row =>
      row.orderId === choice.orderId && row.quoteVersion === choice.quoteVersion && row.amountCents === choice.amountCents);
    default: {
      const offer = view.offers.find(row => row.tier === choice.tier);
      const current = choice.action === 'retry' || choice.action === 'resume' ? planRecovery(view) : offer && selectOffer(view, offer);
      return !!current && 'tier' in current && current.action === choice.action && current.tier === choice.tier &&
        current.amountCents === choice.amountCents;
    }
  }
}

/** Never infer an amount to fund from the wallet alone. Match the displayed quote to the server's offer. */
export function exactTopUp(view: StudioPlansView, account: BillingAccount, order: BillingOrder, now: number): PlanIntent | null {
  if (account.id !== order.memberId || account.owedCents || !account.active || account.deletionRequestedAt ||
      order.status !== 'QUOTED' || order.totalCents === null || expiredQuote(order, now) ||
      view.blockedReason || view.availableCents !== account.availableCents) return null;
  const { id: orderId, quoteVersion } = order;
  const amountCents = order.totalCents - account.availableCents;
  const matches = view.shortfalls.some(row => row.orderId === orderId && row.quoteVersion === quoteVersion &&
    row.kind === order.kind && row.amountCents === amountCents);
  return matches && amountCents > 0 ? { action: 'topup', orderId, quoteVersion, amountCents } : null;
}

export function reviewTerms(view: StudioPlansView, choice: PlanIntent) {
  const price = 'amountCents' in choice ? formatCents(choice.amountCents) : '';
  const name = 'tier' in choice ? tierName(choice.tier) : '';
  const end = formatDate(view.periodEnd);
  const monthly = `Add ${price} in test credit today. The plan renews monthly at ${price} until you pause or cancel.`;
  switch (choice.action) {
    case 'start': return { title: 'Start ' + name, detail: monthly };
    case 'change': return {
      title: view.tier !== choice.tier ? 'Switch to ' + name : view.priceCents === choice.amountCents ? 'Keep ' + name : 'Update ' + name + ' price',
      detail: `Your next renewal on ${end} will be ${price} per month. Your current credit stays the same.`,
    };
    case 'waitlist': return {
      title: 'Join the ' + name + ' waitlist',
      detail: `No payment or automatic sign-up. Check back here to confirm the ${price} monthly plan when space opens.`,
    };
    case 'pause': return {
      title: 'Pause at renewal',
      detail: `Your plan will pause on ${end}. Existing reservations stay in place. To resume later, you’ll need an available opening.`,
    };
    case 'cancel':
      if (view.status === 'waitlist') return { title: 'Leave waitlist', detail: 'You can join again if the plan is full.' };
      return {
        title: 'Cancel plan',
        detail: ['paused', 'past_due'].includes(view.status)
          ? 'Stop the plan and any payment retries now. Existing reservations stay in place.'
          : `Renewals stop on ${end}. Reserved funds stay with your orders and unused credit keeps its original expiry.`,
      };
    case 'retry': return { title: 'Retry ' + name + ' payment', detail: monthly };
    case 'resume': return {
      title: 'Resume ' + name,
      detail: view.status === 'paused' ? monthly : `Keep your plan. Monthly renewals of ${price} will continue on ${end}.`,
    };
    case 'topup': return {
      title: 'Add ' + price + ' once',
      detail: `This adds test credit for the shortfall on quote v${choice.quoteVersion}. Return to the quote to accept it separately.`,
    };
    case 'fail_next': return { title: 'Simulate a missed payment', detail: 'The next test renewal will fail so you can practise recovering it.' };
    case 'restore': return { title: 'Restore test payments', detail: 'Remove the planned test failure before your next renewal.' };
  }
}

export function testInvoice(row: PlanEvent) {
  if (row.amountCents <= 0) return null;
  const item = row.action === 'topup' ? 'One-time credit top-up' : tierName(row.tier ?? 'studio') + ' monthly allowance';
  return [
    'STUDIO   /   TEST INVOICE', 'Sandbox only. No money changed hands. This is not a tax invoice.', '',
    'Invoice ID  ' + row.id, 'Issued  ' + row.createdAt, '', item,
    'Total  ' + formatCents(row.amountCents), 'Test payment  ' + formatCents(row.amountCents), 'Due  US$0.00', '',
  ].join('\n');
}

export function creditStatement(account: BillingAccount, now: Date) {
  return [
    'STUDIO   /   SANDBOX CREDIT STATEMENT', 'Test credit only. Prepared ' + now.toISOString(), '',
    'Available  ' + formatCents(account.availableCents), 'Reserved  ' + formatCents(account.reservedCents),
    'Outstanding  ' + formatCents(account.owedCents), '', 'Recent activity, up to 50 receipts',
    ...account.receipts.map(row => [row.createdAt, receiptLabel[row.kind], formatCents(row.amountCents), row.id].join('    ')), '',
  ].join('\n');
}
