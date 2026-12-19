import type { Database, StripeTestCheckout, Tx } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';
import Stripe from 'stripe';
import { lockMember } from './billing-ledger.ts';
import type { Env } from './env.ts';

export type Offer = 'topup' | 'monthly';
export type StripeContext = Pick<import('./container.ts').AppContainer, 'env' | 'db'>;
export const id = (value: string | { id: string } | null | undefined) => typeof value === 'string' ? value : value?.id;

/** Avoid disclosing provider messages, customer identifiers or webhook payloads in logs or responses. */
export function check(ok: unknown): asserts ok {
  if (!ok) throw new DomainError('Stripe test data does not match this account and offer.', 400, 'INVALID_STRIPE_TEST_DATA');
}

export function retry(): never {
  throw new DomainError('Payment details are still updating. Try again shortly.', 409, 'STRIPE_PENDING');
}

const ended = ['canceled', 'incomplete_expired'];
function activePlan(): never {
  throw new DomainError('Manage your existing plan in the billing portal.', 409, 'PLAN_EXISTS');
}

async function noLocalPlan(tx: Tx, memberId: string) {
  if (await tx.stripeTestCheckout.count({
    where: { memberId, kind: 'monthly', subscriptionId: { not: null }, OR: [{ status: null }, { status: { notIn: ended } }] },
  })) activePlan();
}

export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError('Stripe test billing is temporarily unavailable.', 502, 'STRIPE_UNAVAILABLE');
  }
}

export async function openAccount(tx: Tx, memberId: string, allowCancellation = false) {
  const profile = await tx.billingProfile.findUnique({ where: { memberId } });
  if ((!allowCancellation && profile?.deletionRequestedAt) || profile?.closingAt || profile?.closedAt) {
    throw new DomainError('Account closure is in progress.', 409, 'ACCOUNT_CLOSING');
  }
}

export function redirect(raw: string | null, destination: 'checkout' | 'billing') {
  check(raw);
  const url = new URL(raw);
  check(url.origin === 'https://' + destination + '.stripe.com' && !url.username && !url.password);
  return { url: url.href };
}

/** This adapter has no live-mode branch. All prices and redirect origins are server-owned. */
export class TestBilling {
  readonly stripe: Stripe;
  readonly db: Database;
  readonly env: Env;
  readonly offers: Record<Offer, { cents: number; price: string }>;
  readonly returnURL: string;

  constructor(c: StripeContext, httpClient?: Stripe.HttpClient) {
    const e = c.env;
    if (e.STUDIO_BILLING !== 'stripe_test' || !e.STRIPE_TEST_SECRET_KEY?.startsWith('sk_test_') ||
        !e.STRIPE_TEST_WEBHOOK_SECRET?.startsWith('whsec_') || !e.STUDIO_PUBLIC_URL ||
        !e.STRIPE_TEST_MONTHLY_CENTS || !e.STRIPE_TEST_TOPUP_CENTS ||
        !e.STRIPE_TEST_MONTHLY_PRICE_ID || !e.STRIPE_TEST_TOPUP_PRICE_ID ||
        e.STRIPE_TEST_MONTHLY_PRICE_ID === e.STRIPE_TEST_TOPUP_PRICE_ID) {
      throw new Error('Stripe test billing is not configured.');
    }
    this.db = c.db;
    this.env = e;
    this.stripe = new Stripe(e.STRIPE_TEST_SECRET_KEY, { httpClient, timeout: 7000, maxNetworkRetries: 0, telemetry: false });
    this.offers = {
      topup: { cents: e.STRIPE_TEST_TOPUP_CENTS, price: e.STRIPE_TEST_TOPUP_PRICE_ID },
      monthly: { cents: e.STRIPE_TEST_MONTHLY_CENTS, price: e.STRIPE_TEST_MONTHLY_PRICE_ID },
    };
    this.returnURL = new URL('/billing', e.STUDIO_PUBLIC_URL).href;
  }

  metadata(memberId: string) {
    return { studioId: this.env.STUDIO_ID, memberId };
  }

  private mutate<T>(memberId: string, work: (tx: Tx) => Promise<T>) {
    return this.db.$transaction(async (tx) => {
      await lockMember(tx, memberId);
      await openAccount(tx, memberId);
      return work(tx);
    }, { isolationLevel: 'ReadCommitted' });
  }

  async customer(memberId: string, create: boolean) {
    const mapping = await this.db.stripeTestCustomer.findUnique({ where: { memberId } });
    if (!create && !mapping) throw new DomainError('Complete checkout before opening the portal.', 409, 'NO_CUSTOMER');
    const customer = mapping
      ? await this.stripe.customers.retrieve(mapping.customerId)
      : await this.stripe.customers.create({ metadata: this.metadata(memberId) }, { idempotencyKey: 'test-customer:' + this.env.STUDIO_ID + ':' + memberId });
    if (mapping) check(customer.id === mapping.customerId);
    check(!customer.deleted && customer.livemode === false && customer.metadata.studioId === this.env.STUDIO_ID && customer.metadata.memberId === memberId);
    if (!mapping) {
      const saved = await this.mutate(memberId, tx => tx.stripeTestCustomer.upsert({ where: { memberId }, create: { memberId, customerId: customer.id }, update: {} }));
      check(saved.customerId === customer.id);
    }
    return customer.id;
  }

  validatePrice(price: Stripe.Price, kind: Offer) {
    const offer = this.offers[kind];
    check(price.livemode === false && price.id === offer.price && price.currency === 'usd' && price.unit_amount === offer.cents &&
      price.billing_scheme === 'per_unit' && !price.custom_unit_amount && !price.transform_quantity);
    if (kind === 'monthly') {
      check(price.type === 'recurring' && price.recurring?.interval === 'month' && price.recurring.interval_count === 1 &&
        price.recurring.usage_type === 'licensed' && !price.recurring.trial_period_days);
    } else check(price.type === 'one_time' && !price.recurring);
  }

  /** Only a checkout issued by this studio for this customer can authorise funding. */
  async checkoutFor(customerId: string | undefined, metadata: Stripe.Metadata | null, kind: Offer) {
    check(customerId && metadata?.studioId === this.env.STUDIO_ID && metadata.kind === kind && metadata.requestId);
    const mapped = await this.db.stripeTestCustomer.findUnique({ where: { customerId } });
    check(mapped && mapped.memberId === metadata.memberId);
    const row = await this.db.stripeTestCheckout.findUnique({ where: { requestId: metadata.requestId } });
    check(row && row.memberId === mapped.memberId && row.kind === kind);
    if (!row.sessionId) retry();
    return row;
  }

  async checkedSession(sessionId: string) {
    const session = await this.stripe.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
    check(session.id === sessionId && session.livemode === false && (session.mode === 'payment' || session.mode === 'subscription'));
    const kind = session.mode === 'payment' ? 'topup' : 'monthly';
    const row = await this.checkoutFor(id(session.customer), session.metadata, kind);
    check(row.sessionId === session.id && session.client_reference_id === row.requestId);
    const lines = session.line_items;
    const line = lines?.data[0];
    check(lines && !lines.has_more && lines.data.length === 1 && line?.quantity === 1 && line.price);
    this.validatePrice(line.price, kind);
    check(session.currency === 'usd' && session.amount_total === this.offers[kind].cents);
    return { row, session };
  }

  /** A delayed completion or renewal may not have reached our webhook yet. */
  async noActivePlan(memberId: string, customer: string) {
    await noLocalPlan(this.db, memberId);
    for await (const plan of this.stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
      check(plan.livemode === false && id(plan.customer) === customer);
      if (!ended.includes(plan.status)) activePlan();
    }
  }

  private async verifyExpired(memberId: string, customer: string) {
    const rows = await this.db.stripeTestCheckout.findMany({
      where: { memberId, kind: 'monthly', subscriptionId: null, checkoutExpiresAt: { gt: new Date(0), lte: new Date() } },
    });
    for (const row of rows) {
      // A local timeout is not proof of expiry. Recover a missing session ID
      // after an interrupted checkout call using Stripe's customer history.
      let session: Stripe.Checkout.Session | null = row.sessionId ? await this.stripe.checkout.sessions.retrieve(row.sessionId) : null;
      if (!session) {
        for await (const candidate of this.stripe.checkout.sessions.list({ customer, limit: 100 })) {
          if (candidate.client_reference_id === row.requestId) { session = candidate; break; }
        }
      }
      if (session) {
        check(!session.livemode && id(session.customer) === customer && session.client_reference_id === row.requestId);
        if (session.status !== 'expired') retry();
      }
      await this.mutate(memberId, tx => tx.stripeTestCheckout.updateMany({
        where: { requestId: row.requestId, subscriptionId: null, sessionId: row.sessionId },
        data: { checkoutExpiresAt: new Date(0) },
      }));
    }
  }

  async reserve(memberId: string, kind: Offer, requestId: string): Promise<StripeTestCheckout> {
    return this.mutate(memberId, async (tx) => {
      if (kind === 'monthly') await noLocalPlan(tx, memberId);
      const existing = await tx.stripeTestCheckout.findUnique({ where: { requestId } });
      if (existing) {
        check(existing.memberId === memberId && existing.kind === kind && existing.checkoutExpiresAt > new Date());
        return existing;
      }
      if (kind === 'monthly') {
        const latest = await tx.stripeTestCheckout.findFirst({
          where: { memberId, kind, subscriptionId: null, checkoutExpiresAt: { gt: new Date(0) } }, orderBy: { createdAt: 'desc' },
        });
        // Reopen the same pending session on repeated clicks or a cancelled browser redirect.
        if (latest && latest.checkoutExpiresAt <= new Date()) retry();
        if (latest) return latest;
      }
      return tx.stripeTestCheckout.create({ data: { memberId, kind, requestId, checkoutExpiresAt: new Date(Date.now() + 3600000) } });
    });
  }

  async checkout(memberId: string, kind: Offer, requestId: string) {
    await openAccount(this.db, memberId);
    const offer = this.offers[kind];
    const price = await this.stripe.prices.retrieve(offer.price);
    this.validatePrice(price, kind);
    check(price.active);
    const customer = await this.customer(memberId, true);
    if (kind === 'monthly') {
      await this.noActivePlan(memberId, customer);
      await this.verifyExpired(memberId, customer);
    }
    const row = await this.reserve(memberId, kind, requestId);
    const metadata = { ...this.metadata(memberId), kind, requestId: row.requestId };
    const session = row.sessionId
      ? await this.stripe.checkout.sessions.retrieve(row.sessionId)
      : await this.stripe.checkout.sessions.create({
        customer, metadata, client_reference_id: row.requestId, line_items: [{ price: offer.price, quantity: 1 }],
        ...(kind === 'monthly' ? { mode: 'subscription', subscription_data: { metadata } } : { mode: 'payment', payment_intent_data: { metadata } }),
        allowed_payment_method_types: ['card'], adaptive_pricing: { enabled: false },
        success_url: this.returnURL + '?checkout=success', cancel_url: this.returnURL + '?checkout=cancelled',
        expires_at: Math.floor(row.checkoutExpiresAt.getTime() / 1000),
      }, { idempotencyKey: 'test-checkout:' + this.env.STUDIO_ID + ':' + row.requestId });
    check(session.livemode === false && session.status === 'open' && id(session.customer) === customer &&
      session.client_reference_id === row.requestId && session.currency === 'usd' && session.amount_total === offer.cents);
    const url = redirect(session.url, 'checkout');
    if (!row.sessionId) await this.mutate(memberId, tx => tx.stripeTestCheckout.update({ where: { requestId: row.requestId }, data: { sessionId: session.id } }));
    else await openAccount(this.db, memberId);
    return url;
  }
}
