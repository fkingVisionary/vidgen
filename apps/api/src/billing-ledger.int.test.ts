import { randomUUID } from 'node:crypto';
import type { Tx } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { assertNoDebt, creditPayment, ledgerBalance, refundablePayments, refundPayment, releaseOrder, reserveOrder, settleOrder, unusedPayment } from './billing-ledger.ts';

const db = useTestDatabase();
const tx = <T>(fn: (c: Tx) => Promise<T>) => db.$transaction(fn, { isolationLevel: 'ReadCommitted' });
const member = async () => (await db.studioMember.create({ data: { email: randomUUID() + '@example.invalid', name: 'Buyer', role: 'CLIENT', passwordHash: 'fixture' } })).id;
const balance = (id: string) => tx((c) => ledgerBalance(c, id));
const refundable = (id: string) => tx((c) => refundablePayments(c, id));
const payment = (memberId: string, amountCents: number, expiresAt: Date | null = null) =>
  ({ memberId, amountCents, expiresAt, eventId: randomUUID(), paymentId: randomUUID() });
const hold = (memberId: string, amountCents: number) => ({ memberId, orderId: randomUUID(), amountCents });
const reversal = (paymentId: string, amountCents: number) => ({ paymentId, amountCents, eventId: randomUUID(), refundId: randomUUID() });

describe('prepaid studio credit ledger', () => {
  it('deduplicates payments and webhook aliases even under concurrent arrival and rejects conflicting replays', async () => {
    const id = await member();
    const p = payment(id, 1000);
    const effects = await Promise.all([p, p, { ...p, eventId: randomUUID() }].map((x) => tx((c) => creditPayment(c, x))));
    expect(effects.filter((r) => r.applied)).toHaveLength(1);
    expect(await db.billingEvent.count()).toBe(2);
    const b = await balance(id);
    expect(b.availableCents).toBe(1000);
    expect(b.receipts).toHaveLength(1);
    expect(b.receipts[0]).toMatchObject({ kind: 'TOP_UP', amountCents: 1000 });
    expect(JSON.stringify(b)).not.toContain(p.paymentId);
    expect(JSON.stringify(b)).not.toContain(p.eventId);
    const other = await member();
    for (const changed of [{ memberId: other }, { amountCents: 1200 }, { paymentId: randomUUID() }, { expiresAt: new Date() }]) {
      await expect(tx((c) => creditPayment(c, { ...p, ...changed }))).rejects.toMatchObject({ code: 'CREDIT_CONFLICT' });
    }
    expect((await balance(other)).availableCents).toBe(0);
  });

  it('reserves the earliest monthly expiry first and never resells held or settled cents', async () => {
    const memberId = await member();
    const first = new Date(Date.now() + 86_400_000);
    const second = new Date(+first + 86_400_000);
    for (const p of [payment(memberId, 500), payment(memberId, 300, second), payment(memberId, 200, first)]) {
      await tx((c) => creditPayment(c, p));
    }
    expect(await balance(memberId)).toMatchObject({ nextExpiry: first.toISOString(), expiringCents: 200 });
    const order = hold(memberId, 350);
    await tx((c) => reserveOrder(c, order));
    await tx((c) => reserveOrder(c, order));
    expect(await balance(memberId)).toMatchObject({ availableCents: 650, reservedCents: 350, nextExpiry: second.toISOString(), expiringCents: 150 });
    const portions = await db.billingAllocation.findMany({ where: { orderId: order.orderId }, orderBy: { amountCents: 'asc' } });
    expect(portions.map((r) => r.amountCents)).toEqual([150, 200]);
    await expect(tx((c) => reserveOrder(c, { ...order, amountCents: 120 }))).rejects.toMatchObject({ code: 'CREDIT_CONFLICT' });
    const other = await member();
    await expect(tx((c) => releaseOrder(c, { ...order, memberId: other }))).rejects.toMatchObject({ code: 'CREDIT_CONFLICT' });
    await Promise.all([1, 2].map(() => tx((c) => settleOrder(c, order))));
    expect(await tx((c) => reserveOrder(c, order))).toMatchObject({ status: 'SETTLED' });
    await expect(tx((c) => releaseOrder(c, order))).rejects.toMatchObject({ code: 'RESERVATION_CLOSED' });
    expect(await balance(memberId)).toMatchObject({ availableCents: 650, reservedCents: 0, owedCents: 0 });
    expect(await db.billingReceipt.count({ where: { orderId: order.orderId } })).toBe(2);
  });

  it('serializes competing quotes, releases once, and rolls back the entire order transaction on failure', async () => {
    const memberId = await member();
    await tx((c) => creditPayment(c, payment(memberId, 1000)));
    const offers = [hold(memberId, 750), hold(memberId.toUpperCase(), 750)];
    const transactions = await Promise.allSettled(offers.map((h) => tx((c) => reserveOrder(c, h))));
    expect(transactions.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    expect(transactions.find((t) => t.status === 'rejected')).toMatchObject({ reason: { code: 'INSUFFICIENT_CREDIT' } });
    const winner = offers[transactions.findIndex((t) => t.status === 'fulfilled')]!;
    await expect(tx(async (c) => { await settleOrder(c, winner); throw new Error('delivery aborted'); })).rejects.toThrow('delivery aborted');
    expect(await balance(memberId)).toMatchObject({ availableCents: 250, reservedCents: 750 });
    await Promise.all([1, 2].map(() => tx((c) => releaseOrder(c, winner))));
    await expect(tx((c) => settleOrder(c, winner))).rejects.toMatchObject({ code: 'RESERVATION_CLOSED' });
    expect(await balance(memberId)).toMatchObject({ availableCents: 1000, reservedCents: 0 });
    expect(await db.billingReceipt.count({ where: { kind: 'RELEASE' } })).toBe(1);
  });

  it('uses the post-wait clock, never renews expired monthly credit, and preserves valid reservations across expiry', async () => {
    const id = await member();
    const toSettle = hold(id, 150);
    const toRelease = hold(id, 100);
    const grant = payment(id, 500, new Date(Date.now() + 60_000));
    await tx(async (c) => {
      await creditPayment(c, grant);
      await reserveOrder(c, toSettle);
      await reserveOrder(c, toRelease);
      // Advance only this test lot to just after this transaction began.
      await c.$executeRaw`UPDATE billing_lots SET expires_at = now() + interval '2 milliseconds' WHERE member_id = ${id}::uuid`;
      await c.$executeRaw`SELECT pg_sleep(0.01)`;
      expect(await ledgerBalance(c, id)).toMatchObject({ reservedCents: 250, availableCents: 0, nextExpiry: null });
      await releaseOrder(c, toRelease);
      await settleOrder(c, toSettle);
    });
    expect(await balance(id)).toMatchObject({ availableCents: 0, reservedCents: 0, owedCents: 0 });
    await tx((c) => creditPayment(c, { ...grant, eventId: randomUUID() }));
    const late = payment(id, 900, new Date(Date.now() - 86_400_000));
    await tx((c) => creditPayment(c, late));
    await tx((c) => refundPayment(c, reversal(late.paymentId, 900)));
    expect(await balance(id)).toMatchObject({ availableCents: 0, owedCents: 0 });
    await tx((c) => refundPayment(c, reversal(grant.paymentId, 500)));
    expect(await balance(id)).toMatchObject({ availableCents: 0, owedCents: 150 });
  });

  it('takes reversals against the original funding before and after use, with no double debit or unsupported delivery', async () => {
    const id = await member();
    const p = payment(id, 1000);
    const reversal1 = reversal(p.paymentId, 250);
    await expect(tx((c) => refundPayment(c, reversal1))).rejects.toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
    await tx((c) => creditPayment(c, p));
    const order = hold(id, 850);
    await tx((c) => reserveOrder(c, order));
    const r = await Promise.all([reversal1, { ...reversal1, eventId: randomUUID() }].map((x) => tx((c) => refundPayment(c, x))));
    expect(r.filter((v) => v.applied)).toHaveLength(1);
    expect(await balance(id)).toMatchObject({ availableCents: 0, owedCents: 100, reservedCents: 850 });
    await expect(tx((c) => assertNoDebt(c, id))).rejects.toMatchObject({ code: 'CREDIT_REVERSED' });
    await expect(tx((c) => settleOrder(c, order))).rejects.toMatchObject({ code: 'CREDIT_REVERSED' });
    await tx((c) => creditPayment(c, payment(id, 100)));
    await tx((c) => settleOrder(c, order));
    await tx((c) => refundPayment(c, { ...reversal(p.paymentId, 750), reason: 'CHARGEBACK' }));
    expect(await balance(id)).toMatchObject({ availableCents: 0, owedCents: 750, reservedCents: 0 });
    await expect(tx((c) => refundPayment(c, reversal(p.paymentId, 1)))).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_PAYMENT' });
    await tx((c) => creditPayment(c, payment(id, 800)));
    expect(await balance(id)).toMatchObject({ availableCents: 50, owedCents: 0 });
  });

  it('limits owner refunds to the unused original payment and ignores processor IDs on other accounts', async () => {
    const id = await member();
    const other = await member();
    const p = payment(id, 1200);
    await tx((c) => creditPayment(c, p));
    const receipt = (await balance(id)).receipts[0]!;
    await expect(tx((c) => unusedPayment(c, other, receipt.id))).rejects.toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
    await expect(tx((c) => refundPayment(c, { ...reversal(p.paymentId, 1200), memberId: other }))).rejects.toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
    const order = hold(id, 1);
    await tx((c) => reserveOrder(c, order));
    await tx((c) => creditPayment(c, payment(id, 2400)));
    await expect(tx((c) => unusedPayment(c, id, receipt.id))).rejects.toMatchObject({ code: 'PAYMENT_IN_USE' });
    await tx((c) => releaseOrder(c, order));
    await tx(async (c) => {
      const unused = await unusedPayment(c, id, receipt.id);
      expect(unused).toEqual({ amountCents: 1200, paymentId: p.paymentId });
      await refundPayment(c, reversal(unused.paymentId, unused.amountCents));
    });
    await expect(tx((c) => unusedPayment(c, id, receipt.id))).rejects.toMatchObject({ code: 'PAYMENT_IN_USE' });
    expect((await balance(id)).availableCents).toBe(2400);
  });

  it('refuses invalid monetary values before creating any rows', async () => {
    const id = await member();
    for (const invalid of [0, -10, 0.001, Number.NaN, Infinity, 2 ** 31]) {
      await expect(tx((c) => creditPayment(c, payment(id, invalid)))).rejects.toMatchObject({ code: 'INVALID_CREDIT' });
      await expect(tx((c) => reserveOrder(c, hold(id, invalid)))).rejects.toMatchObject({ code: 'INVALID_CREDIT' });
    }
    expect(await db.billingLot.count()).toBe(0);
    expect((await balance(id)).receipts).toHaveLength(0);
  });

  it('keeps temporary grants out of reversal coverage and blocks refunds of top-ups used to cover a shortfall', async () => {
    const id = await member();
    const payment1 = payment(id, 500);
    const order = hold(id, 500);
    await tx((c) => creditPayment(c, payment1));
    await tx((c) => reserveOrder(c, order));
    await tx((c) => settleOrder(c, order));
    await tx((c) => refundPayment(c, { ...reversal(payment1.paymentId, 500), reason: 'CHARGEBACK' }));
    await tx((c) => creditPayment(c, payment(id, 1600, new Date(Date.now() + 86_400_000))));
    expect(await balance(id)).toMatchObject({ owedCents: 500, availableCents: 0, expiringCents: 1600 });
    await expect(tx((c) => reserveOrder(c, hold(id, 10)))).rejects.toMatchObject({ code: 'CREDIT_REVERSED' });
    await tx((c) => creditPayment(c, payment(id, 600)));
    const after = await balance(id);
    expect(after).toMatchObject({ owedCents: 0, availableCents: 1700, expiringCents: 1600 });
    const topUp = after.receipts.find((r) => r.kind === 'TOP_UP' && r.amountCents === 600)!;
    await expect(tx((c) => unusedPayment(c, id, topUp.id))).rejects.toMatchObject({ code: 'PAYMENT_IN_USE' });
    await tx((c) => reserveOrder(c, hold(id, 1700)));
    expect(await balance(id)).toMatchObject({ owedCents: 0, availableCents: 0, reservedCents: 1700 });
  });

  it('serializes final cancellation versus delivery and keeps a single permanent outcome', async () => {
    const id = await member();
    const order = hold(id, 75);
    await tx((c) => creditPayment(c, payment(id, 100)));
    await tx((c) => reserveOrder(c, order));
    const results = await Promise.allSettled([
      tx((c) => settleOrder(c, order)), tx((c) => releaseOrder(c, { ...order, orderId: order.orderId.toUpperCase() })),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const state = await balance(id);
    const closes = state.receipts.filter((r) => ['SETTLE','RELEASE'].includes(r.kind));
    expect(closes).toHaveLength(1);
    expect(state).toMatchObject({ reservedCents: 0, availableCents: closes[0]!.kind === 'SETTLE' ? 25 : 100 });
  });

  it('refunds only unspent amounts, skipping expired, fully refunded and held lots without hiding unrelated funds', async () => {
    const id = await member();
    const monthly = payment(id, 1000, new Date(Date.now() + 86_400_000));
    const permanent = payment(id, 300);
    await tx((c) => creditPayment(c, payment(id, 500, new Date(Date.now() - 86_400_000))));
    await tx((c) => creditPayment(c, monthly));
    await tx((c) => creditPayment(c, permanent));
    const [allowance, deposit] = await refundable(id);
    expect(allowance).toMatchObject({ amountCents: 1000, kind: 'MONTHLY' });
    expect(deposit).toMatchObject({ amountCents: 300, kind: 'TOP_UP' });
    const used = hold(id, 600);
    const pending = hold(id, 100);
    await tx((c) => reserveOrder(c, used));
    await tx((c) => settleOrder(c, used));
    await tx((c) => reserveOrder(c, pending));
    expect(await refundable(id)).toEqual([deposit]);
    await tx((c) => refundPayment(c, reversal(permanent.paymentId, 300)));
    expect(await refundable(id)).toEqual([]);
    expect(await balance(id)).toMatchObject({ reservedCents: 100, availableCents: 300 });
    await tx((c) => releaseOrder(c, pending));
    await tx((c) => refundPayment(c, reversal(monthly.paymentId, 50)));
    expect(await refundable(id)).toEqual([{ ...allowance, amountCents: 350 }]);
    await expect(tx((c) => unusedPayment(c, id, allowance!.receiptId))).rejects.toMatchObject({ code: 'PAYMENT_IN_USE' });
    await tx((c) => refundPayment(c, reversal(monthly.paymentId, 350)));
    expect(await refundable(id)).toEqual([]);
    expect(await balance(id)).toMatchObject({ availableCents: 0, owedCents: 0 });
  });

  it('keeps old deposits refundable independently of statement length and account', async () => {
    const id = await member();
    const other = await member();
    await tx((c) => creditPayment(c, payment(id, 1700)));
    const receiptId = (await balance(id)).receipts[0]!.id;
    // Fifty newer entries, all on the normal reservation and cancellation paths.
    await db.$transaction(async (c) => {
      for (let i = 0; i < 25; i++) {
        const order = hold(id, 100);
        await reserveOrder(c, order);
        await releaseOrder(c, order);
      }
    }, { timeout: 20_000 });
    const recent = (await balance(id)).receipts;
    expect(recent).toHaveLength(50);
    expect(recent.some((r) => r.id === receiptId)).toBe(false);
    expect(await refundable(id)).toEqual([{ receiptId, kind: 'TOP_UP', amountCents: 1700 }]);
    expect(await refundable(other)).toEqual([]);
  });

  it('never offers the same permanent reversal coverage twice across multiple top-ups', async () => {
    const id = await member();
    const reversed = payment(id, 500);
    const spent = hold(id, 500);
    await tx((c) => creditPayment(c, reversed));
    await tx((c) => reserveOrder(c, spent));
    await tx((c) => settleOrder(c, spent));
    await tx((c) => refundPayment(c, { ...reversal(reversed.paymentId, 500), reason: 'CHARGEBACK' }));
    await tx((c) => creditPayment(c, payment(id, 400)));
    expect(await refundable(id)).toEqual([]);
    await tx((c) => creditPayment(c, payment(id, 350)));
    await tx((c) => creditPayment(c, payment(id, 1200, new Date(Date.now() + 86_400_000))));
    const offers = await refundable(id);
    expect(offers.map((o) => [o.kind, o.amountCents])).toEqual([['MONTHLY', 1200], ['TOP_UP', 250]]);
    for (const offer of offers) {
      await tx(async (c) => {
        expect(await refundablePayments(c, id)).toContainEqual(offer);
        const receipt = await c.billingReceipt.findUniqueOrThrow({ where: { id: offer.receiptId }, select: { lot: true } });
        await refundPayment(c, reversal(receipt.lot!.paymentId, offer.amountCents));
      });
    }
    expect(await refundable(id)).toEqual([]);
    expect(await balance(id)).toMatchObject({ availableCents: 0, owedCents: 0, reservedCents: 0 });
  });
});
