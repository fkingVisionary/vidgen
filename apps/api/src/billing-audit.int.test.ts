import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { billingAudit } from './billing-audit.ts';
import { creditPayment, refundPayment, releaseOrder, reserveOrder, settleOrder } from './billing-ledger.ts';

const db = useTestDatabase();
const buyer = async () => (await db.studioMember.create({ data: {
  email: randomUUID() + '@private.invalid', name: 'Private buyer', passwordHash: 'fixture', role: 'CLIENT',
} })).id;
async function deposit(memberId: string, amountCents: number, monthly = false) {
  const paymentId = randomUUID();
  const expiresAt = monthly ? new Date(Date.now() + 86_400_000) : null;
  await db.$transaction(tx => creditPayment(tx, { memberId, amountCents, expiresAt, paymentId, eventId: randomUUID() }));
  return paymentId;
}
const sample = { kind: 'SAMPLE', style: 'mock', brief: 'Private topic', targetSeconds: 30, priceCents: 500 };
const reserved = { ...sample, status: 'RESERVED', acceptedAt: new Date() };
async function order(memberId: string) {
  const { id: orderId } = await db.billingOrder.create({ data: { ...reserved, memberId } });
  await db.$transaction(tx => reserveOrder(tx, { orderId, memberId, amountCents: sample.priceCents }));
  return { orderId, memberId };
}

async function preview(orderId: string, version: number) {
  const checksum = 'a'.repeat(64);
  const asset = await db.mediaAsset.create({ data: {
    mimeType: 'video/mp4', kind: 'VIDEO_CLIP', storageKey: 'private/' + randomUUID(), sizeBytes: 100n, checksumSha256: checksum,
  } });
  const master = { id: asset.id, key: asset.storageKey, size: 100, checksum, blocks: [checksum] };
  const snapshot = { master, durationMs: 30_000, extras: [], title: 'Private title', mock: true };
  await db.billingDelivery.create({ data: { orderId, version, kind: 'sample', sourceId: randomUUID(), assetId: asset.id, checksum, sizeBytes: 100n, snapshot } });
  await db.billingOrder.update({ where: { id: orderId }, data: { status: 'IN_REVIEW', previewVersion: version } });
  return asset;
}

describe('owner billing audit', () => {
  it('reads an empty studio in a read-only transaction and includes clients only', async () => {
    await db.studioMember.create({ data: { email: 'owner@example.invalid', name: 'Owner', passwordHash: 'fixture', role: 'OWNER' } });
    await buyer();
    const result = await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return billingAudit(tx);
    });
    expect(result).toEqual({ checkedAccounts: 1, checkedOrders: 0, issueCount: 0, issues: [] });
  });

  it('matches mixed funds, released cents reused after cancellation, revisions, full discounts and account redaction', async () => {
    const memberId = await buyer();
    await deposit(memberId, 200, true);
    await deposit(memberId, 300);
    await db.billingOrder.create({ data: { ...sample, memberId, status: 'CANCELLED', cancelledAt: new Date() } });
    const first = await order(memberId);
    await db.$transaction(tx => releaseOrder(tx, first));
    await db.billingOrder.update({ where: { id: first.orderId }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    const paid = await order(memberId);
    const id = paid.orderId;
    await preview(id, 1);
    expect((await billingAudit(db)).issues).toEqual([]);
    await db.billingOrder.update({ where: { id }, data: { status: 'REVISION_REQUESTED', revisionsUsed: 1 } });
    await preview(id, 2);
    await db.$transaction(tx => settleOrder(tx, paid));
    await db.billingOrder.update({ where: { id }, data: { status: 'DELIVERED', approvedVersion: 2, deliveredAt: new Date() } });
    const episode = await db.billingOrder.create({ data: {
      ...reserved, memberId, kind: 'EPISODE', sampleOrderId: id, creditedSampleId: id, creditCents: 500,
    } });
    expect(await billingAudit(db)).toEqual({ checkedAccounts: 1, checkedOrders: 4, issueCount: 0, issues: [] });
    await db.billingOrder.update({ where: { id: episode.id }, data: { creditedSampleId: null } });
    expect((await billingAudit(db)).issues).toMatchObject([{ orderId: episode.id, code: 'SAMPLE_CREDIT' }]);
    await db.billingOrder.update({ where: { id: episode.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await db.billingProfile.create({ data: { memberId, closedAt: new Date() } });
    await db.billingDelivery.updateMany({ data: { snapshot: {} } });
    expect((await billingAudit(db)).issueCount).toBe(0);
  });

  it('distinguishes an uncovered reversal from a legitimate refund and excludes monthly credit from debt coverage', async () => {
    const memberId = await buyer();
    const paymentId = await deposit(memberId, 600, true);
    await order(memberId);
    // Moving expiry behind the present but after reservation should retain the hold.
    const hold = await db.billingReservation.findFirstOrThrow();
    await db.billingLot.update({ where: { paymentId }, data: { expiresAt: new Date(+hold.createdAt + 1) } });
    const refund = (amountCents: number) => db.$transaction(tx => refundPayment(tx, {
      paymentId, amountCents, eventId: randomUUID(), refundId: randomUUID(), reason: 'CHARGEBACK',
    }));
    await refund(100);
    expect((await billingAudit(db)).issues).toEqual([]);
    await refund(250);
    await deposit(memberId, 1000, true);
    expect((await billingAudit(db)).issues).toMatchObject([{ code: 'ACCOUNT_DEBT', orderId: null }]);
    await deposit(memberId, 250);
    expect((await billingAudit(db)).issues).toEqual([]);
  });

  it('detects unbacked, misplaced and duplicate receipts and mismatched order terms', async () => {
    const memberId = await buyer();
    const other = await buyer();
    await deposit(memberId, 1000);
    const { orderId } = await order(memberId);
    const where = { id: orderId };
    await db.billingOrder.update({ where, data: { priceCents: 600 } });
    await db.billingAllocation.updateMany({ where: { orderId }, data: { amountCents: 400 } });
    await db.billingReceipt.create({ data: { memberId: other, orderId, operationKey: randomUUID(), kind: 'RESERVE', amountCents: 500 } });
    await db.billingReceipt.updateMany({ where: { kind: 'TOP_UP' }, data: { amountCents: 1 } });
    const result = await billingAudit(db);
    expect(result.issues).toMatchObject([
      { code: 'ALLOCATION', orderId }, { code: 'RECEIPT', orderId }, { code: 'RESERVATION', orderId },
      { code: 'FUNDING', orderId: null },
    ]);
    expect(await db.billingAllocation.findFirstOrThrow()).toMatchObject({ amountCents: 400 });
  });

  it('requires a settled hold and matching current MP4 record before showing a clean delivery', async () => {
    const memberId = await buyer();
    await deposit(memberId, 500);
    const paid = await order(memberId);
    const id = paid.orderId;
    await db.billingOrder.update({ where: { id }, data: {
      status: 'DELIVERED', previewVersion: 1, approvedVersion: 1, deliveredAt: new Date(),
    } });
    expect((await billingAudit(db)).issues).toMatchObject([{ code: 'GRANT', orderId: id }, { code: 'RESERVATION', orderId: id }]);
    const asset = await preview(id, 1);
    await db.billingOrder.update({ where: { id }, data: { status: 'DELIVERED' } });
    await db.$transaction(tx => settleOrder(tx, paid));
    expect((await billingAudit(db)).issueCount).toBe(0);
    await db.mediaAsset.update({ where: { id: asset.id }, data: { storageKey: 'substitution' } });
    expect((await billingAudit(db)).issues).toMatchObject([{ code: 'GRANT', orderId: id }]);
    await db.billingOrder.update({ where: { id }, data: { approvedVersion: 2 } });
    expect((await billingAudit(db)).issues).toMatchObject([{ code: 'GRANT' }, { code: 'ORDER_STATE' }]);
  });

  it('bounds sample size while counting all problems and returning no raw references or text', async () => {
    const memberId = await buyer();
    const paymentId = await deposit(memberId, 500);
    await db.$transaction(tx => reserveOrder(tx, { orderId: 'unsafe-private-key', amountCents: 500, memberId }));
    const orphan = await billingAudit(db);
    expect(orphan.issues).toMatchObject([{ code: 'ORPHAN', orderId: null }]);
    expect(JSON.stringify(orphan)).not.toContain('unsafe-private-key');
    await db.billingOrder.createMany({ data: Array.from({ length: 23 }, () => ({ ...reserved, memberId })) });
    const report = await billingAudit(db);
    expect(report.checkedOrders).toBe(23);
    expect(report.issueCount).toBe(24);
    expect(report.issues).toHaveLength(20);
    expect(report.issues.every(i => i.code === 'RESERVATION' && i.message)).toBe(true);
    expect(JSON.stringify(report)).not.toContain(paymentId);
    expect(JSON.stringify(report)).not.toContain(memberId);
    expect(JSON.stringify(report)).not.toMatch(/private/i);
  });
});
