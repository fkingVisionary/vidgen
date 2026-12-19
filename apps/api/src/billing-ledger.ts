import type { BillingReservation, Tx } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';

/**
 * One prepaid USD account per studio member. All operations run in the caller's
 * READ COMMITTED transaction, alongside the order change or processor inbox row.
 * Take an order lock first if needed. All ledger calls take the member lock
 * first, then any global idempotency keys, in the same order. Read the database
 * clock AFTER waiting, since now() is pinned to transaction start in Postgres.
 * Do not call a processor or deliver media from inside these transactions.
 */
type Funding = { memberId: string; paymentId: string; eventId: string; amountCents: number; expiresAt?: Date | null };
type Reversal = {
  memberId?: string;
  paymentId: string;
  eventId: string;
  refundId: string;
  amountCents: number;
  reason?: 'REFUND' | 'CHARGEBACK';
};
type Order = { memberId: string; orderId: string };
type Hold = Order & { amountCents: number };
type Status = 'RESERVED' | 'SETTLED' | 'RELEASED';
type Kind = 'TOP_UP' | 'MONTHLY' | 'REFUND' | 'CHARGEBACK' | 'RESERVE' | 'SETTLE' | 'RELEASE';
type Effect = { memberId: string; applied: boolean };
type Reservation = { orderId: string; amountCents: number; status: Status };
export type LedgerBalance = {
  availableCents: number;
  reservedCents: number;
  owedCents: number;
  expiringCents: number;
  nextExpiry: string | null;
  receipts: { id: string; kind: Kind; amountCents: number; createdAt: string; orderId: string | null }[];
};

const invalid = () => new DomainError('Invalid credit amount or reference.', 400, 'INVALID_CREDIT');
const conflict = () => new DomainError('This credit reference has already been used with different details.', 409, 'CREDIT_CONFLICT');
const noPayment = () => new DomainError('No matching funded payment is recorded yet.', 409, 'PAYMENT_NOT_FOUND');
const reversed = () => new DomainError('Cover the reversed payment with a one-time top-up before accepting or delivering an order. Monthly credits cannot cover this balance.', 409, 'CREDIT_REVERSED');

function positive(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > 2_147_483_647) throw invalid();
}

function key(s: string) {
  if (typeof s !== 'string' || !s || s.length > 512 || /[\s\x00-\x1f]/.test(s)) throw invalid();
  return s;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function uuid(id: string) {
  if (!UUID.test(id)) throw invalid();
  return id.toLowerCase();
}

async function lock(tx: Tx, ref: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'studio:billing:' + ref}, 0))`;
}

export async function lockMember(tx: Tx, memberId: string) {
  const canonical = uuid(memberId);
  await lock(tx, 'member:' + canonical);
  return canonical;
}

async function clock(tx: Tx) {
  const [row] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
  if (!row) throw new Error('No database clock for the credit ledger');
  return row.at;
}

/** Guard both the event ID and the economic operation (e.g. two webhook IDs for one payment). */
async function replay(tx: Tx, eventId: string, operationKey: string, memberId: string, kind: Kind, amountCents: number, paymentId: string) {
  await lock(tx, 'event:' + key(eventId));
  await lock(tx, 'operation:' + operationKey);
  const seen = await tx.billingEvent.findUnique({ where: { eventId }, select: { receiptId: true } });
  const receipt = await tx.billingReceipt.findUnique({
    where: { operationKey },
    select: { id: true, memberId: true, kind: true, amountCents: true, lot: { select: { paymentId: true } } },
  });
  if (seen && seen.receiptId !== receipt?.id) throw conflict();
  if (!receipt) return false;
  if (receipt.memberId !== memberId || receipt.kind !== kind || receipt.amountCents !== amountCents || receipt.lot?.paymentId !== paymentId) throw conflict();
  if (!seen) await tx.billingEvent.create({ data: { eventId, receiptId: receipt.id, receivedAt: await clock(tx) } });
  return true;
}

async function fundedReceipt(tx: Tx, input: { memberId: string; operationKey: string; lotId: string; amountCents: number; kind: Kind }, eventId: string, at: Date): Promise<Effect> {
  await tx.billingReceipt.create({
    data: { ...input, createdAt: at, events: { create: { eventId, receivedAt: at } } },
  });
  return { memberId: input.memberId, applied: true };
}

/** A delayed monthly payment keeps its original period end, even when already expired. */
export async function creditPayment(tx: Tx, input: Funding): Promise<Effect> {
  const { amountCents, eventId, expiresAt = null } = input;
  positive(amountCents);
  if (expiresAt !== null && (!(expiresAt instanceof Date) || !Number.isFinite(+expiresAt))) throw invalid();
  const memberId = await lockMember(tx, input.memberId);
  const paymentId = key(input.paymentId);
  const operationKey = 'payment:' + paymentId;
  const kind = expiresAt ? 'MONTHLY' : 'TOP_UP';
  if (await replay(tx, eventId, operationKey, memberId, kind, amountCents, paymentId)) return { memberId, applied: false };
  const at = await clock(tx);
  const lot = await tx.billingLot.create({ data: { memberId, paymentId, amountCents, expiresAt, createdAt: at } });
  return fundedReceipt(tx, { memberId, operationKey, lotId: lot.id, amountCents, kind }, eventId, at);
}

/**
 * Processor-confirmed reversal of the ORIGINAL lot, even after use or expiry.
 * Never manufacture a fresh negative grant. Refunded unused expired credit was
 * already unavailable. Only consumed or held value beyond the reduced grant
 * can create a shortfall. A refund out of order is retriable, never acknowledged
 * as processed before its original payment arrives.
 */
export async function refundPayment(tx: Tx, input: Reversal): Promise<Effect> {
  const { amountCents, eventId, reason: kind = 'REFUND' } = input;
  positive(amountCents);
  if (kind !== 'REFUND' && kind !== 'CHARGEBACK') throw invalid();
  const paymentId = key(input.paymentId);
  const operationKey = 'reversal:' + key(input.refundId);
  const lot = await tx.billingLot.findUnique({ where: { paymentId } });
  if (!lot || (input.memberId !== undefined && uuid(input.memberId) !== lot.memberId)) throw noPayment();
  const memberId = await lockMember(tx, lot.memberId);
  if (await replay(tx, eventId, operationKey, memberId, kind, amountCents, paymentId)) return { memberId, applied: false };
  const totals = await tx.billingReceipt.aggregate({ where: { lotId: lot.id, kind: { in: ['REFUND', 'CHARGEBACK'] } }, _sum: { amountCents: true } });
  if (amountCents > lot.amountCents - (totals._sum.amountCents ?? 0)) {
    throw new DomainError('Reversals exceed the original payment.', 409, 'REFUND_EXCEEDS_PAYMENT');
  }
  return fundedReceipt(tx, { memberId, operationKey, lotId: lot.id, amountCents, kind }, eventId, await clock(tx));
}

type Lot = { id: string; expiresAt: Date | null; free: number; held: number };

/** Compute from immutable allocations and reversals, never a mutable cached balance. */
async function funds(tx: Tx, memberId: string, at: Date) {
  const lots = await tx.$queryRaw<Lot[]>`
    WITH usage AS (
      SELECT a.lot_id, SUM(a.amount_cents) AS allocated,
             SUM(a.amount_cents) FILTER (WHERE r.status = 'RESERVED') AS held
      FROM billing_reservations r JOIN billing_allocations a ON a.order_id = r.order_id
      WHERE r.member_id = ${memberId}::uuid AND r.status IN ('RESERVED','SETTLED')
      GROUP BY a.lot_id
    ), reversals AS (
      SELECT lot_id, SUM(amount_cents) AS reversed FROM billing_receipts
      WHERE member_id = ${memberId}::uuid AND kind IN ('REFUND','CHARGEBACK') GROUP BY lot_id
    ), balances AS (
      SELECT l.id, l.expires_at, l.created_at,
             (l.amount_cents - COALESCE(u.allocated,0) - COALESCE(r.reversed,0))::int AS free,
             COALESCE(u.held,0)::int AS held
      FROM billing_lots l LEFT JOIN usage u ON u.lot_id = l.id LEFT JOIN reversals r ON r.lot_id = l.id
      WHERE l.member_id = ${memberId}::uuid
    )
    SELECT id, expires_at AS "expiresAt", free, held FROM balances
    WHERE held > 0 OR free < 0 OR (free > 0 AND (expires_at IS NULL OR expires_at > ${at}))
    ORDER BY expires_at ASC NULLS LAST, created_at, id`;

  const spendable: Lot[] = [];
  let permanent = 0;
  let monthly = 0;
  let reservedCents = 0;
  for (const lot of lots) {
    reservedCents += lot.held;
    if (lot.free > 0 && lot.expiresAt && lot.expiresAt <= at) continue;
    // A temporary grant must never mask a permanent loss. Otherwise a debt
    // can disappear, permit delivery, then reappear on the next renewal date.
    if (lot.free > 0 && lot.expiresAt) monthly += lot.free;
    else permanent += lot.free;
    if (lot.free > 0) spendable.push(lot);
  }
  if (![permanent, monthly, permanent + monthly, reservedCents].every(Number.isSafeInteger)) throw new Error('Account exceeds ledger reporting precision');
  const owedCents = Math.max(0, -permanent);
  const availableCents = owedCents ? 0 : permanent + monthly;
  const expiry = spendable[0]?.expiresAt;
  const expiringCents = expiry ? spendable.reduce((sum, l) => l.expiresAt && +l.expiresAt === +expiry ? sum + l.free : sum, 0) : 0;
  return { spendable, permanent, availableCents, reservedCents, owedCents, expiringCents, nextExpiry: expiry?.toISOString() ?? null };
}

/** Expiring credit, including any grace period. Holds are already excluded. */
export async function ledgerMonthlyAvailable(tx: Tx, id: string) {
  const memberId = await lockMember(tx, id);
  const { spendable, owedCents } = await funds(tx, memberId, await clock(tx));
  return owedCents ? 0 : spendable.reduce((sum, lot) => lot.expiresAt ? sum + lot.free : sum, 0);
}

/** Only return receipt IDs, never processor or webhook identifiers. */
export async function ledgerBalance(tx: Tx, id: string): Promise<LedgerBalance> {
  const memberId = await lockMember(tx, id);
  const { spendable: _, permanent: _permanent, ...balance } = await funds(tx, memberId, await clock(tx));
  const rows = await tx.billingReceipt.findMany({
    where: { memberId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
    select: { id: true, kind: true, amountCents: true, createdAt: true, orderId: true },
  });
  return { ...balance, receipts: rows.map((r) => ({ ...r, kind: r.kind as Kind, createdAt: r.createdAt.toISOString() })) };
}

type RefundablePayment = { receiptId: string; amountCents: number; kind: 'TOP_UP' | 'MONTHLY' };

/**
 * Sandbox refund candidates. Re-read and match the chosen amount inside the
 * transaction that calls refundPayment. The member lock protects this check
 * from concurrent holds and reversals. Funding history is independent of the
 * latest 50 entries shown in the account statement.
 */
export async function refundablePayments(tx: Tx, id: string): Promise<RefundablePayment[]> {
  const memberId = await lockMember(tx, id);
  const receipts = await tx.billingReceipt.findMany({
    where: { memberId, kind: { in: ['TOP_UP', 'MONTHLY'] } },
    select: { id: true, kind: true, lotId: true },
  });
  const byLot = new Map(receipts.map((r) => [r.lotId, r]));
  const { spendable, permanent } = await funds(tx, memberId, await clock(tx));
  // All offers together must leave enough permanent funding to cover debt.
  // Allocate the refundable portion in the same oldest-first order as holds.
  let remaining = Math.max(0, permanent);
  const offers: RefundablePayment[] = [];
  for (const lot of spendable) {
    if (lot.held > 0) continue;
    const receipt = byLot.get(lot.id);
    const kind = lot.expiresAt ? 'MONTHLY' : 'TOP_UP';
    if (receipt?.kind !== kind) continue;
    const amountCents = kind === 'MONTHLY' ? lot.free : Math.min(lot.free, remaining);
    if (amountCents <= 0) continue;
    if (kind === 'TOP_UP') remaining -= amountCents;
    offers.push({ receiptId: receipt.id, amountCents, kind });
  }
  return offers;
}

/** Owner-initiated sandbox refunds are stricter than processor reversals. Call refundPayment in this same transaction. */
export async function unusedPayment(tx: Tx, id: string, receiptId: string) {
  const memberId = await lockMember(tx, id);
  const payment = await tx.billingReceipt.findFirst({
    where: { id: uuid(receiptId), memberId, kind: { in: ['TOP_UP','MONTHLY'] } },
    select: { lot: { select: { id: true, paymentId: true, amountCents: true, expiresAt: true } } },
  });
  const lot = payment?.lot;
  if (!lot) throw noPayment();
  const { permanent, spendable } = await funds(tx, memberId, await clock(tx));
  // Refunding a top-up must not uncover previously offset reversal debt.
  if ((!lot.expiresAt && permanent < lot.amountCents) || !spendable.some((l) => l.id === lot.id && l.free === lot.amountCents)) {
    throw new DomainError('Only an unused, unexpired payment can be refunded here.', 409, 'PAYMENT_IN_USE');
  }
  return { paymentId: lot.paymentId, amountCents: lot.amountCents };
}

export async function assertNoDebt(tx: Tx, id: string): Promise<void> {
  const memberId = await lockMember(tx, id);
  await checkCoverage(tx, memberId, await clock(tx));
}

async function checkCoverage(tx: Tx, memberId: string, at: Date) {
  if ((await funds(tx, memberId, at)).owedCents > 0) throw reversed();
}

function result(row: BillingReservation): Reservation {
  if (row.status !== 'RESERVED' && row.status !== 'SETTLED' && row.status !== 'RELEASED') throw conflict();
  return { orderId: row.orderId, amountCents: row.amountCents, status: row.status };
}

async function reservation(tx: Tx, input: Order) {
  const memberId = await lockMember(tx, input.memberId);
  const orderId = UUID.test(input.orderId) ? uuid(input.orderId) : key(input.orderId);
  await lock(tx, 'reservation:' + orderId);
  const current = await tx.billingReservation.findUnique({ where: { orderId } });
  if (current && current.memberId !== memberId) throw conflict();
  return { memberId, orderId, current };
}

/**
 * Hold against earliest expiring lots first. An order gets one immutable quote
 * amount. On replay return its current state, never resurrect a closed hold.
 */
export async function reserveOrder(tx: Tx, input: Hold): Promise<Reservation> {
  const { amountCents } = input;
  positive(amountCents);
  const { memberId, orderId, current } = await reservation(tx, input);
  if (current) {
    if (current.amountCents !== amountCents) throw conflict();
    return result(current);
  }
  const at = await clock(tx);
  const { spendable, availableCents, owedCents } = await funds(tx, memberId, at);
  if (owedCents) throw reversed();
  if (availableCents < amountCents) {
    throw new DomainError('There is not enough prepaid credit to reserve this quote.', 409, 'INSUFFICIENT_CREDIT');
  }
  let remaining = amountCents;
  const allocations = [];
  for (const lot of spendable) {
    const used = Math.min(remaining, lot.free);
    allocations.push({ lotId: lot.id, amountCents: used });
    remaining -= used;
    if (remaining === 0) break;
  }
  if (remaining !== 0) throw new Error('The credit hold could not be fully allocated');
  const row = await tx.billingReservation.create({
    data: {
      memberId, orderId, amountCents, createdAt: at, status: 'RESERVED',
      allocations: { createMany: { data: allocations } },
      receipts: { create: { memberId, operationKey: 'reserve:' + orderId, amountCents, kind: 'RESERVE', createdAt: at } },
    },
  });
  return result(row);
}

async function closeOrder(tx: Tx, input: Order, status: 'SETTLED' | 'RELEASED'): Promise<Reservation> {
  const { memberId, orderId, current } = await reservation(tx, input);
  if (!current) throw new DomainError('No reservation exists for this order.', 409, 'RESERVATION_NOT_FOUND');
  if (current.status === status) return result(current);
  if (current.status !== 'RESERVED') throw new DomainError('This order’s reservation has already closed.', 409, 'RESERVATION_CLOSED');
  const at = await clock(tx);
  if (status === 'SETTLED') await checkCoverage(tx, memberId, at);
  const kind = status === 'SETTLED' ? 'SETTLE' : 'RELEASE';
  const row = await tx.billingReservation.update({
    where: { orderId },
    data: {
      status, closedAt: at,
      receipts: { create: { memberId, operationKey: 'close:' + orderId, kind, amountCents: current.amountCents, createdAt: at } },
    },
  });
  return result(row);
}

/** Reserved credit remains valid for delivery even after the underlying lot expires. */
export function settleOrder(tx: Tx, order: Order) {
  return closeOrder(tx, order, 'SETTLED');
}

/** Releasing retains the original expiry. It never mints replacement credit. */
export function releaseOrder(tx: Tx, order: Order) {
  return closeOrder(tx, order, 'RELEASED');
}
