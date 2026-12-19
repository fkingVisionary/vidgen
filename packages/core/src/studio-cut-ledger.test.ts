import { describe, expect, it } from 'vitest';
import { anthologyDemo } from './studio-anthology.ts';
import {
  auditCutLedger, cutLedgerDemo, maxCutInventoryBytes, parseCutInventory, parseCutInventoryJson,
} from './studio-cut-ledger.ts';

function example() {
  const { baseline, candidate } = anthologyDemo();
  const { inventory, ledger } = cutLedgerDemo(baseline, candidate);
  const order = ledger.orders[0]!;
  const original = inventory.versions[0]!;
  const revision = inventory.versions[1]!;
  const run = (digest = candidate.media.sha256) => auditCutLedger(baseline, candidate, inventory, ledger, digest);
  return { baseline, candidate, inventory, ledger, order, original, revision, run };
}

type Example = ReturnType<typeof example>;

// Construct a measured-shaped local test case with independent references.
function recorded() {
  const sample = example();
  const { baseline, candidate, inventory, ledger, order } = sample;
  inventory.source = ledger.source = 'measured';
  inventory.episodeId = 'episode-a';
  for (const [i, cut] of [baseline, candidate].entries()) {
    const v = inventory.versions[i]!;
    cut.source = 'measured';
    cut.episodeId = inventory.episodeId;
    cut.reviewer = 'Reviewer';
    cut.media.sha256 = v.sha256 = (i ? '4' : '3').repeat(64);
    cut.previousSha256 = v.previousSha256 = i ? baseline.media.sha256 : null;
    for (const [n, s] of cut.segments.entries()) {
      s.sha256 = v.segments[n]!.sha256 = (i && s.id === 'story-3' ? 'af' : String(n + 10)).repeat(32);
    }
    for (const a of v.attempts) { a.provider = 'vendor'; a.basis = 'metered'; }
  }
  inventory.approvedSha256 = candidate.media.sha256;
  for (const c of order.charges) { c.provider = 'vendor'; c.basis = 'metered'; }
  return sample;
}

describe('cut production history', () => {
  it('reconciles the shifted repair, includes the failed attempt once and never releases demo evidence', () => {
    const { run, inventory, ledger, order } = example();
    expect(parseCutInventoryJson(JSON.stringify(inventory))).toEqual(inventory);
    // Unrelated spend and sales in a larger studio are excluded. Receipt order is immaterial.
    ledger.orders.unshift({ ...order, id: 'unrelated', priceCents: 90000, charges: [] });
    order.charges.reverse();
    expect(run()).toEqual({
      status: 'MATCH', eligible: false, expectedCalls: 11, matchedCalls: 11, blockers: [],
      spentMicros: 153_500_000, pendingMicros: 0, revenueCents: 39900, costCents: 19077, contributionCents: 20823,
      versions: [
        { version: 'cut-1', calls: 8, failed: 0, retries: 0, spentMicros: 145_500_000, pendingMicros: 0 },
        { version: 'cut-2', calls: 3, failed: 1, retries: 1, spentMicros: 8_000_000, pendingMicros: 0 },
      ],
    });
  });

  it('checks the measured source, actual file, approved order and caller-supplied change list', () => {
    const { run, baseline, candidate } = recorded();
    expect(run()).toMatchObject({ status: 'MATCH', eligible: true });
    expect(run('')).toMatchObject({ status: 'HOLD', eligible: false, contributionCents: null });
    expect(run(baseline.media.sha256)).toMatchObject({ status: 'HOLD', eligible: false });
    expect(() => cutLedgerDemo(baseline, candidate)).toThrow(/synthetic/);
  });

  it('allows a personal episode without counting a customer settlement', () => {
    const { run, inventory, order } = recorded();
    inventory.account = order.account = null;
    order.verified = false;
    inventory.terms.priceCents = order.priceCents = null;
    inventory.terms.feeCents = order.feeCents = 0;
    expect(run()).toMatchObject({ status: 'MATCH', costCents: 17850, revenueCents: 0, contributionCents: null });
  });

  const corruptions: [string, (sample: Example) => void][] = [
    ['foreign assignment', s => { s.inventory.episodeId = 'other'; }],
    ['missing approval', s => { s.inventory.approvedSha256 = null; }],
    ['stale approval', s => { s.inventory.approvedSha256 = s.original.sha256; }],
    ['pending decision', s => { s.revision.approval = 'PENDING'; }],
    ['stale revision', s => { s.revision.previousSha256 = null; }],
    ['unexpected repair', s => { s.inventory.allowed = ['story-2']; }],
    ['unapproved correction', s => { s.inventory.allowed = []; }],
    ['different bytes', s => { s.revision.sha256 = 'c'.repeat(64); }],
    ['removed segment', s => { s.original.segments.pop(); }],
    ['substituted story', s => { s.revision.segments[2]!.sha256 = 'a'.repeat(64); }],
    ['failed final QA', s => { s.candidate.segments[2]!.visualCueMs = 4500; }],
    ['unknown order', s => { s.inventory.orderId = 'missing'; }],
    ['different buyer', s => { s.order.account = 'buyer-b'; }],
    ['stale runtime', s => { s.order.finishedSeconds = 1800; }],
    ['unverified sale', s => { s.order.verified = false; }],
    ['missing fee', s => { s.order.feeCents = s.inventory.terms.feeCents = null; }],
    ['unrecorded refund', s => { s.order.refundCents = 100; }],
    ['incomplete inventory', s => { s.inventory.complete = false; }],
    ['partial ledger', s => { s.ledger.complete = false; }],
    ['pending order', s => { s.order.status = 'open'; }],
    ['demo in measured audit', s => { s.inventory.source = 'demo'; }],
    ['attempt replay', s => { s.revision.attempts[0]!.callId = 'CALL-1'; }],
    ['duplicate receipt link', s => { s.revision.attempts[0]!.receiptId = 'receipt-1'; }],
    ['unmapped stage', s => { s.order.charges[0]!.stage = 'other'; }],
    ['moved charge', s => { s.order.charges[0]!.version = 2; }],
    ['wrong provider', s => { s.order.charges[0]!.provider = 'replacement'; }],
    ['understated expense', s => { s.order.charges[0]!.spentMicros = 0; }],
    ['estimate', s => { s.order.charges[0]!.basis = s.original.attempts[0]!.basis = 'estimate'; }],
    ['unknown retry', s => { s.order.charges[0]!.repeated = s.original.attempts[0]!.repeated = null; }],
    ['over budget', s => { s.inventory.budgetMicros = 153_499_999; }],
    ['attempt above cap', s => { s.original.attempts[0]!.maximumMicros = s.order.charges[0]!.maximumMicros = 12; }],
    ['unrecorded attempt', s => { s.revision.attempts.pop(); }],
    ['missing changed-story evidence', s => { s.revision.attempts[1]!.segmentId = 'story-4'; }],
    ['omitted original story', s => { s.original.attempts.splice(3, 1); s.order.charges.splice(3, 1); }],
    ['case variant of a reused receipt', s => { s.order.charges[0]!.id = 'RECEIPT-2'; }],
  ];
  it.each(corruptions)('holds for %s without reporting profit', (_label, change) => {
    const data = recorded();
    change(data);
    expect(data.run()).toMatchObject({ status: 'HOLD', eligible: false, contributionCents: null });
  });

  it('accounts for an unresolved failed call at its maximum even when the receipt is absent', () => {
    const { revision, order, run } = recorded();
    const a = revision.attempts[0]!;
    const charge = order.charges[8]!;
    charge.basis = a.basis = 'pending';
    a.spentMicros = charge.spentMicros = null;
    expect(run()).toMatchObject({ status: 'HOLD', matchedCalls: 11, spentMicros: 152_000_000, pendingMicros: 3_000_000 });
    order.charges.splice(8, 1);
    expect(run()).toMatchObject({ status: 'HOLD', matchedCalls: 10, spentMicros: 152_000_000, pendingMicros: 3_000_000 });
  });

  it('holds when a billed failure was omitted from both exports', () => {
    const { revision, order, run } = recorded();
    revision.attempts.shift();
    order.charges.splice(8, 1);
    expect(run()).toMatchObject({
      status: 'HOLD', eligible: false, expectedCalls: 11, matchedCalls: 10, contributionCents: null,
      blockers: [expect.stringContaining('independent provider call count')],
    });
  });

  it('preserves spend from a prior repair and detects a gap in the chain', () => {
    const { inventory, original, order, baseline, run } = recorded();
    const first = JSON.parse(JSON.stringify(original)) as typeof original;
    first.sha256 = 'a'.repeat(64);
    first.version = 'early-cut';
    first.segments[2]!.sha256 = 'b'.repeat(64);
    original.previousSha256 = baseline.previousSha256 = first.sha256;
    inventory.versions.unshift(first);
    for (const c of order.charges) c.version++;
    order.revisions++;
    const row = { ...order.charges[2]!, id: 'early-receipt', version: 2, maximumMicros: 1_000_000, spentMicros: 500_000 };
    const earlier = original.attempts[2]!;
    original.attempts = [{ ...earlier, callId: 'repair', receiptId: row.id, maximumMicros: 1_000_000, spentMicros: 500_000 }];
    original.expectedCalls = 1;
    order.charges.push(row);
    for (const a of first.attempts) order.charges.find(c => c.id === a.receiptId)!.version = 1;
    expect(run()).toMatchObject({
      status: 'MATCH', expectedCalls: 12, matchedCalls: 12, spentMicros: 154_000_000, contributionCents: 20773,
    });
    first.sha256 = 'd'.repeat(64);
    expect(run().status).toBe('HOLD');
  });

  it('bounds inputs, rejects extra fields privately and refuses duplicate ledger IDs', () => {
    const { inventory, order, run } = example();
    expect(() => parseCutInventoryJson('secret')).toThrow(/^Choose a valid/);
    expect(() => parseCutInventoryJson(' '.repeat(maxCutInventoryBytes) + '1')).toThrow(/16 MiB/);
    expect(() => parseCutInventory({ ...inventory, 'secret-name': 'private' })).toThrow(/^(?!.*secret-name).*schema/);
    expect(() => parseCutInventory({ versions: [{ attempts: Array(50001).fill(null) }] })).toThrow(/50,000/);
    order.charges.push({ ...order.charges[0]! });
    expect(() => run()).toThrow(/Duplicate charge/);
  });
});
