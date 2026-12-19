import type { StripeTestCheckout, Tx } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';
import type Stripe from 'stripe';
import { creditPayment, lockMember, refundPayment } from './billing-ledger.ts';
import { TestBilling, check, id, retry } from './billing-stripe-core.ts';

type Commit = (tx: Tx) => Promise<unknown>;
const ignore: Commit = async () => {};

async function canPost(tx: Tx, memberId: string, paymentId?: string) {
  await lockMember(tx, memberId);
  const profile = await tx.billingProfile.findUnique({ where: { memberId } });
  if (!profile?.closedAt && !profile?.closingAt) return true;
  // Never acknowledge unseen funds while closure is reconciling. A retry
  // can post once the failed preflight releases its fence.
  if (paymentId) {
    const lot = await tx.billingLot.findUnique({ where: { paymentId } });
    if (!lot || lot.memberId !== memberId) retry();
  } else if (profile.closingAt && !profile.closedAt) retry();
  return false;
}

/** Retrieve authoritative objects with the test key. The signed notification only selects an object. */
async function payment(b: TestBilling, paymentId: string | undefined) {
  check(paymentId);
  const pi = await b.stripe.paymentIntents.retrieve(paymentId);
  check(pi.id === paymentId && pi.livemode === false && pi.status === 'succeeded' && pi.currency === 'usd' && pi.customer);
  return pi;
}

async function subscription(b: TestBilling, subscriptionId: string) {
  // Observe the local version before reading Stripe. If another event changes
  // it while this request is in flight, retry with the newer remote state.
  const version = await b.db.stripeTestCheckout.findUnique({ where: { subscriptionId }, select: { updatedAt: true } });
  const sub = await b.stripe.subscriptions.retrieve(subscriptionId);
  check(sub.livemode === false && sub.id === subscriptionId && sub.currency === 'usd');
  const item = sub.items.data[0];
  check(!sub.items.has_more && sub.items.data.length === 1 && item?.quantity === 1);
  b.validatePrice(item.price, 'monthly');
  const row = await b.checkoutFor(id(sub.customer), sub.metadata, 'monthly');
  if (row.subscriptionId) {
    check(row.subscriptionId === sub.id);
    if (!version || +row.updatedAt !== +version.updatedAt) retry();
  }
  else {
    // An invoice can precede the checkout completion notification.
    const { session } = await b.checkedSession(row.sessionId!);
    if (session.status !== 'complete') retry();
    check(id(session.subscription) === sub.id);
  }
  return { row, sub };
}

/** Period end is paid-through time, never the end of an unpaid renewal. */
async function updatePlan(tx: Tx, row: StripeTestCheckout, sub: Stripe.Subscription, paidThrough?: Date, paymentId?: string) {
  if (!await canPost(tx, row.memberId, paymentId)) return false;
  const updated = await tx.stripeTestCheckout.updateMany({
    where: {
      requestId: row.requestId, updatedAt: row.updatedAt, status: row.status, subscriptionId: row.subscriptionId,
      periodEnd: row.periodEnd, cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    },
    data: {
      subscriptionId: sub.id, status: sub.status, cancelAtPeriodEnd: sub.cancel_at_period_end || !!sub.cancel_at,
      ...(paidThrough && (!row.periodEnd || paidThrough > row.periodEnd) ? { periodEnd: paidThrough } : {}),
    },
  });
  // Concurrent, out-of-order deliveries retry with a fresh Stripe subscription snapshot.
  if (!updated.count) retry();
  return true;
}

async function invoiceEvent(b: TestBilling, event: Stripe.Event, invoiceId: string): Promise<Commit> {
  const invoice = await b.stripe.invoices.retrieve(invoiceId);
  const subscriptionId = id(invoice.parent?.subscription_details?.subscription);
  check(invoice.livemode === false && invoice.id === invoiceId && subscriptionId);
  const { row, sub } = await subscription(b, subscriptionId);
  check(id(invoice.customer) === id(sub.customer));
  if (event.type === 'invoice.payment_failed') return tx => updatePlan(tx, row, sub);

  const amountCents = b.offers.monthly.cents;
  const line = invoice.lines.data[0];
  check((invoice.billing_reason === 'subscription_create' || invoice.billing_reason === 'subscription_cycle') &&
    invoice.status === 'paid' && invoice.currency === 'usd' && invoice.amount_paid === amountCents && invoice.total === amountCents &&
    !invoice.lines.has_more && invoice.lines.data.length === 1 && line?.quantity === 1 && line.amount === amountCents &&
    line.currency === 'usd' && id(line.pricing?.price_details?.price) === b.offers.monthly.price &&
    !line.parent?.subscription_item_details?.proration &&
    (line.parent?.subscription_item_details?.subscription ?? id(line.subscription)) === sub.id &&
    line.period.end > line.period.start);
  const payments = await b.stripe.invoicePayments.list({ invoice: invoiceId, status: 'paid', limit: 2 });
  const paid = payments.data[0];
  check(paid && !payments.has_more && payments.data.length === 1 && paid.livemode === false &&
    paid.status === 'paid' && paid.payment.type === 'payment_intent' && id(paid.invoice) === invoiceId &&
    paid.currency === 'usd' && paid.amount_paid === amountCents);
  const pi = await payment(b, id(paid.payment.payment_intent));
  check(id(pi.customer) === id(sub.customer) && pi.amount_received === amountCents);
  const expiresAt = new Date(line.period.end * 1000);
  return async tx => {
    if (!await updatePlan(tx, row, sub, expiresAt, pi.id)) return;
    await creditPayment(tx, { memberId: row.memberId, paymentId: pi.id, eventId: event.id, amountCents, expiresAt });
  };
}

async function checkoutEvent(b: TestBilling, event: Stripe.Event, sessionId: string): Promise<Commit> {
  const { session, row } = await b.checkedSession(sessionId);
  if (session.status === 'expired') return async tx => {
    await lockMember(tx, row.memberId);
    await tx.stripeTestCheckout.update({ where: { requestId: row.requestId }, data: { checkoutExpiresAt: new Date(0) } });
  };
  if (session.status !== 'complete') retry();
  if (row.kind === 'monthly') {
    const subscriptionId = id(session.subscription);
    check(subscriptionId);
    const current = await subscription(b, subscriptionId);
    check(current.row.requestId === row.requestId);
    return tx => updatePlan(tx, current.row, current.sub); // Only invoice.paid funds a monthly plan.
  }
  if (session.payment_status !== 'paid') return ignore;
  const pi = await payment(b, id(session.payment_intent));
  const amountCents = b.offers.topup.cents;
  check(id(pi.customer) === id(session.customer) && pi.amount_received === amountCents &&
    pi.metadata.studioId === b.env.STUDIO_ID && pi.metadata.memberId === row.memberId && pi.metadata.requestId === row.requestId);
  return async tx => {
    if (await canPost(tx, row.memberId, pi.id)) await creditPayment(tx, { memberId: row.memberId, paymentId: pi.id, eventId: event.id, amountCents });
  };
}

async function reversal(b: TestBilling, event: Stripe.Event, objectId: string): Promise<Commit> {
  const dispute = event.type === 'charge.dispute.closed';
  const reversal = dispute ? await b.stripe.disputes.retrieve(objectId) : await b.stripe.refunds.retrieve(objectId);
  check(reversal.id === objectId && reversal.currency === 'usd');
  if (reversal.object === 'dispute') {
    check(reversal.livemode === false);
    if (reversal.status !== 'lost') return ignore;
  } else if (reversal.status !== 'succeeded') return ignore;
  const pi = await payment(b, id(reversal.payment_intent));
  const customerId = id(pi.customer);
  check(customerId);
  const mapped = await b.db.stripeTestCustomer.findUnique({ where: { customerId } });
  check(mapped && pi.amount_received >= reversal.amount);
  return tx => refundPayment(tx, {
    eventId: event.id, memberId: mapped.memberId, paymentId: pi.id, refundId: reversal.id,
    amountCents: reversal.amount, reason: dispute ? 'CHARGEBACK' : 'REFUND',
  });
}

async function resolveEvent(b: TestBilling, event: Stripe.Event): Promise<Commit> {
  const obj = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.expired':
      check(obj.object === 'checkout.session');
      return checkoutEvent(b, event, obj.id);
    case 'invoice.paid':
    case 'invoice.payment_failed':
      check(obj.object === 'invoice' && obj.id);
      return invoiceEvent(b, event, obj.id);
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      check(obj.object === 'subscription');
      const { row, sub } = await subscription(b, obj.id);
      return tx => updatePlan(tx, row, sub);
    }
    case 'refund.created':
    case 'refund.updated':
      check(obj.object === 'refund');
      return reversal(b, event, obj.id);
    case 'charge.dispute.closed':
      check(obj.object === 'dispute');
      return reversal(b, event, obj.id);
    default: return ignore;
  }
}

export async function stripeWebhook(b: TestBilling, body: unknown, signature: string | string[] | undefined) {
  let event: Stripe.Event;
  try {
    if (!Buffer.isBuffer(body) || typeof signature !== 'string') throw new Error();
    event = b.stripe.webhooks.constructEvent(body, signature, b.env.STRIPE_TEST_WEBHOOK_SECRET!, 300);
  } catch {
    throw new DomainError('Invalid webhook signature.', 400, 'INVALID_WEBHOOK');
  }
  check(event.livemode === false && !event.account && !event.context && event.object === 'event' && /^evt_[a-zA-Z0-9_]+$/.test(event.id));
  if (await b.db.stripeTestEvent.findUnique({ where: { id: event.id } })) return;
  const commit = await resolveEvent(b, event);
  // No network I/O under a database lock. A failed mutation rolls the receipt
  // back so a genuine retry can succeed (e.g. refund delivered before funding).
  await b.db.$transaction(async tx => {
    const inserted = await tx.stripeTestEvent.createMany({ data: [{ id: event.id, type: event.type }], skipDuplicates: true });
    if (inserted.count) await commit(tx);
  }, { isolationLevel: 'ReadCommitted' });
}
