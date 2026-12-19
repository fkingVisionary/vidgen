// Browser-safe audit of an independently retained production history.
// The caller measures the actual final file. No file name, URL or provider data is required.
import { z } from 'zod';
import { compareAnthology, parseAnthologyCut, type AnthologyCut } from './studio-anthology.ts';
import { analyseEconomics, parseEconomicLedger, type EconomicCharge, type EconomicLedger } from './studio-economics.ts';

export const maxCutInventoryBytes = 16 * 1024 * 1024;

const key = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const cents = z.int().min(0).max(1_000_000_000);
const micros = z.int().min(0).max(100_000_000_000);
const terms = z.strictObject({
  priceCents: cents.nullable(), creditCents: cents, feeCents: cents.nullable(), refundCents: cents.nullable(),
  operatorCents: cents, overheadCents: cents, productionMinutes: z.int().min(1).max(525600).nullable(),
});
const attempt = z.strictObject({
  callId: key, receiptId: key, segmentId: key.nullable(), provider: key, stage: key,
  repeated: z.boolean().nullable(), outcome: z.enum(['succeeded', 'failed', 'pending']),
  basis: z.enum(['vendor', 'metered', 'estimate', 'rehearsal', 'pending']),
  spentMicros: micros.nullable(), maximumMicros: micros,
});
const segment = z.strictObject({
  id: key, kind: z.enum(['cold', 'intro', 'story', 'bridge', 'conclusion']),
  durationMs: z.int().positive().max(7_200_000), sha256: hash.nullable(),
});
const version = z.strictObject({
  version: key, sha256: hash, previousSha256: hash.nullable(), durationMs: z.int().positive().max(7_200_000),
  approval: z.enum(['PENDING', 'REVISED', 'APPROVED']), segments: z.array(segment).max(14),
  expectedCalls: z.int().positive().max(50_000), attempts: z.array(attempt).max(50_000),
});
const inventorySchema = z.strictObject({
  schema: z.literal('studio.cut-inventory.v1'), source: z.enum(['demo', 'measured']),
  episodeId: key, orderId: key, account: key.nullable(), complete: z.boolean(),
  targetSeconds: z.int().positive().max(86400), allowed: z.array(key).max(14),
  approvedSha256: hash.nullable(), budgetMicros: z.int().positive().max(5_000_000_000_000_000),
  terms, versions: z.array(version).min(2).max(101),
});

export type CutInventory = z.infer<typeof inventorySchema>;
type CutVersion = CutInventory['versions'][number];
type Attempt = CutVersion['attempts'][number];
export type CutLedgerReport = {
  status: 'HOLD' | 'MATCH';
  eligible: boolean;
  blockers: string[];
  spentMicros: number;
  pendingMicros: number;
  expectedCalls: number;
  matchedCalls: number;
  costCents: number | null;
  revenueCents: number | null;
  contributionCents: number | null;
  versions: {
    version: string; calls: number; failed: number; retries: number;
    spentMicros: number; pendingMicros: number;
  }[];
};

export function parseCutInventory(input: unknown): CutInventory {
  if (input && typeof input === 'object' && 'versions' in input && Array.isArray(input.versions)) {
    if (input.versions.length > 101) throw new Error('Limit the history to 101 versions.');
    let total = 0;
    for (const row of input.versions) {
      if (Array.isArray(row?.attempts)) total += row.attempts.length;
      if (total > 50_000) throw new Error('Limit the history to 50,000 attempts.');
      if (Array.isArray(row?.segments) && row.segments.length > 14) throw new Error('Check the segment count.');
    }
  }
  if (input && typeof input === 'object' && 'allowed' in input && Array.isArray(input.allowed) && input.allowed.length > 14) {
    throw new Error('Check the approved repair list.');
  }
  const parsed = inventorySchema.safeParse(input);
  if (!parsed.success) throw new Error('Check the cut inventory schema, anonymous references and amounts.');
  return parsed.data;
}

export function parseCutInventoryJson(text: string): CutInventory {
  if (text.length > maxCutInventoryBytes) throw new Error('The cut inventory exceeds 16 MiB.');
  let bytes = 0;
  for (const c of text) {
    const n = c.codePointAt(0)!;
    bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
    if (bytes > maxCutInventoryBytes) throw new Error('The cut inventory exceeds 16 MiB.');
  }
  let input: unknown;
  try { input = JSON.parse(text); } catch { throw new Error('Choose a valid JSON cut inventory.'); }
  return parseCutInventory(input);
}

function matchesCut(v: CutVersion, cut: AnthologyCut) {
  return v.version === cut.version && v.sha256 === cut.media.sha256 && v.previousSha256 === cut.previousSha256 &&
    v.durationMs === cut.media.durationMs && v.segments.length === cut.segments.length &&
    v.segments.every((s, i) => {
      const actual = cut.segments[i]!;
      return s.id === actual.id && s.kind === actual.kind && s.durationMs === actual.durationMs &&
        !!s.sha256 && s.sha256 === actual.sha256;
    });
}

function matchesReceipt(attempt: Attempt, index: number, entry: EconomicCharge | undefined) {
  return entry && entry.version === index + 1 && entry.stage === attempt.stage && entry.provider === attempt.provider &&
    entry.maximumMicros === attempt.maximumMicros && entry.spentMicros === attempt.spentMicros &&
    entry.basis === attempt.basis && entry.repeated === attempt.repeated;
}

// Never match on the amount, a file name or a position in the collection.
// Case variations must not allow a second use of an existing anonymous ID.
function unique(ids: Set<string>, id: string) {
  const key = id.toLowerCase();
  if (ids.has(key)) return false;
  ids.add(key);
  return true;
}

/** Recompute QA, join the production log to receipts and compare the approved
 * master to the caller's independent file digest. MATCH never launches work. */
export function auditCutLedger(
  baseline: unknown, candidate: unknown, inventory: unknown, ledger: unknown, actualSha256: string,
): CutLedgerReport {
  const base = parseAnthologyCut(baseline);
  const next = parseAnthologyCut(candidate);
  const log = parseCutInventory(inventory);
  const data = parseEconomicLedger(ledger);
  const blockers = new Set<string>();
  const final = log.versions.at(-1)!;
  if (log.source !== data.source || log.source !== base.source || log.source !== next.source) {
    blockers.add('Keep measured and simulated evidence separate.');
  }
  if (!log.complete || !data.complete) blockers.add('Reconcile both inventories before review.');
  if (log.episodeId !== base.episodeId || log.episodeId !== next.episodeId ||
      !matchesCut(log.versions.at(-2)!, base) || !matchesCut(final, next)) {
    blockers.add('The assignment, exported cuts or segment fingerprints differ from the retained history.');
  }
  if (final.approval !== 'APPROVED' || log.approvedSha256 !== next.media.sha256 ||
      log.approvedSha256 !== final.sha256) blockers.add('Obtain approval for the recorded final cut.');
  if (!hash.safeParse(actualSha256).success || actualSha256 !== next.media.sha256) {
    blockers.add('Check the actual delivery file against the approved master fingerprint.');
  }
  try {
    const qa = compareAnthology(base, next, log.allowed);
    if (qa.candidate.status !== 'PASS' || (log.source === 'measured' && !qa.candidate.eligible)) {
      blockers.add('The final export requires a passing QA comparison.');
    }
    if (!qa.changed.length || qa.unexpected.length || qa.changed.length !== log.allowed.length ||
      qa.changed.some(id => !log.allowed.includes(id))) {
      blockers.add('Reconcile changed segments against the approved repair request.');
    }
  } catch {
    blockers.add('Check the revision link, approved repair list and episode plan.');
  }

  const orderIds = new Set<string>();
  const ledgerIds = new Set<string>();
  for (const row of data.orders) {
    if (!unique(orderIds, row.id) || row.charges.some(entry => !unique(ledgerIds, entry.id))) {
      blockers.add('Remove ambiguous order or receipt references.');
    }
  }
  const order = data.orders.find(row => row.id === log.orderId);
  if (!order || order.kind !== 'episode' || order.account !== log.account || order.status !== 'delivered' ||
      order.revisions + 1 !== log.versions.length || order.targetSeconds !== log.targetSeconds ||
      order.finishedSeconds !== Math.floor(next.media.durationMs / 1000)) {
    blockers.add('Match the delivered order, account, runtime and revision count to this episode.');
  }
  if (order) {
    const fields = Object.keys(log.terms) as (keyof CutInventory['terms'])[];
    if (fields.some(k => log.terms[k] !== order[k])) blockers.add('Reconcile terms, fees, refunds and operating costs.');
    if (order.account !== null && (!order.verified || order.priceCents === null ||
        order.feeCents === null || order.refundCents === null)) blockers.add('Verify the customer settlement and fees.');
    if (!order.productionMinutes) blockers.add('Supply the measured production time.');
  }

  const receipts = new Map(order?.charges.map(item => [item.id, item]));
  const calls = new Set<string>();
  const ids = new Set<string>();
  const labels = new Set<string>();
  const fingerprints = new Set<string>();
  const versions: CutLedgerReport['versions'] = [];
  let matchedCalls = 0;
  let expectedCalls = 0;
  let spentMicros = 0;
  let pendingMicros = 0;
  for (const [i, cut] of log.versions.entries()) {
    const prior = log.versions[i - 1];
    expectedCalls += cut.expectedCalls;
    if (cut.expectedCalls !== cut.attempts.length) {
      blockers.add('Reconcile the version against the independent provider call count.');
    }
    if (!unique(labels, cut.version) || !unique(fingerprints, cut.sha256) ||
        cut.previousSha256 !== (prior?.sha256 ?? null) || (cut !== final && cut.approval !== 'REVISED')) {
      blockers.add('Resolve a duplicate, unapproved or disconnected production version.');
    }
    const segments = new Set<string>();
    if (cut.segments.length !== final.segments.length || cut.segments.some((s, n) =>
      !s.sha256 || !unique(segments, s.id) || s.id !== final.segments[n]!.id || s.kind !== final.segments[n]!.kind)) {
      blockers.add('Supply a complete ordered segment history for each version.');
    }
    const covered = new Set<string | null>();
    const stats = { version: cut.version, calls: cut.attempts.length, failed: 0, retries: 0, spentMicros: 0, pendingMicros: 0 };
    for (const a of cut.attempts) {
      if (!unique(calls, a.callId) || !unique(ids, a.receiptId)) blockers.add('An attempt or receipt was reused.');
      if (a.segmentId !== null && !cut.segments.some(s => s.id === a.segmentId)) {
        blockers.add('Reconcile attempts against the segments in their own version.');
      }
      if (a.outcome === 'succeeded') covered.add(a.segmentId);
      if (a.outcome === 'failed') stats.failed++;
      if (a.repeated) stats.retries++;
      if (a.repeated === null) blockers.add('Identify every repeated attempt.');
      if (a.outcome === 'pending' || a.spentMicros === null || a.basis === 'pending') {
        blockers.add('Reconcile outstanding attempts before assessing contribution.');
      } else if (log.source === 'demo' ? a.basis !== 'rehearsal' : !['vendor', 'metered'].includes(a.basis)) {
        blockers.add('Supply settled receipts with the correct evidence source.');
      }
      const entry = receipts.get(a.receiptId);
      if (!matchesReceipt(a, i, entry)) blockers.add('A receipt is missing or differs from the recorded attempt.');
      else matchedCalls++;
      receipts.delete(a.receiptId);
      stats.spentMicros += entry?.spentMicros ?? 0;
      if (!entry || entry.spentMicros === null) stats.pendingMicros += Math.max(a.maximumMicros, entry?.maximumMicros ?? 0);
      if ((a.spentMicros ?? 0) > a.maximumMicros || (entry && (entry.spentMicros ?? 0) > entry.maximumMicros)) {
        blockers.add('Investigate an attempt above its authorised limit.');
      }
    }
    // A first cut covers the frame and each story. Subsequent charges must
    // explain every changed segment, even if later segments merely moved.
    const required = cut.segments.filter((s, n) => prior
      ? s.sha256 !== prior.segments[n]?.sha256 || s.durationMs !== prior.segments[n]?.durationMs
      : s.kind === 'story');
    if ((!prior && !covered.has(null)) || !required.length || required.some(s => !covered.has(s.id))) {
      blockers.add('Trace the initial episode, each story and each repair to completed attempts.');
    }
    spentMicros += stats.spentMicros;
    pendingMicros += stats.pendingMicros;
    versions.push(stats);
  }
  if (receipts.size) {
    blockers.add('Receipts exist outside the attempt inventory.');
    for (const entry of receipts.values()) {
      spentMicros += entry.spentMicros ?? 0;
      if (entry.spentMicros === null) pendingMicros += entry.maximumMicros;
    }
  }
  if (!Number.isSafeInteger(spentMicros + pendingMicros)) throw new Error('Exposure is outside the supported accounting range.');
  if (spentMicros + pendingMicros > log.budgetMicros) blockers.add('Recorded exposure exceeds the approved generation budget.');
  // Keep financial results unavailable on a mismatched join. In particular,
  // a different episode's profitable history cannot subsidise this cut.
  const row = !blockers.size && order ? analyseEconomics({ ...data, orders: [order] }).history[0] : null;
  const ok = blockers.size === 0;
  return {
    status: ok ? 'MATCH' : 'HOLD', eligible: ok && log.source === 'measured',
    blockers: [...blockers], expectedCalls, matchedCalls, spentMicros, pendingMicros, versions,
    costCents: row?.costCents ?? null, revenueCents: row?.revenueCents ?? null, contributionCents: row?.contributionCents ?? null,
  };
}

/** Invented local example for the default third-story repair. Never derive
 * a measured production inventory from the very export it is meant to test. */
export function cutLedgerDemo(baseline: AnthologyCut, candidate: AnthologyCut): {
  inventory: CutInventory; ledger: EconomicLedger;
} {
  const base = parseAnthologyCut(baseline);
  const next = parseAnthologyCut(candidate);
  if (base.source !== 'demo' || next.source !== 'demo') throw new Error('Supply two synthetic cuts for the example.');
  const charges: EconomicCharge[] = [];
  const versions = [base, next].map((cut, i): CutVersion => {
    const attempts: Attempt[] = [];
    function record(stage: string, cents: number, limit: number, segmentId: string | null = null,
      outcome: Attempt['outcome'] = 'succeeded', repeated = false) {
      const n = charges.length + 1;
      const amounts = {
        provider: 'mock', stage, spentMicros: cents * 10_000, maximumMicros: limit * 10_000,
        repeated, basis: 'rehearsal' as const,
      };
      const receiptId = 'receipt-' + n;
      charges.push({ ...amounts, id: receiptId, version: i + 1 });
      attempts.push({ ...amounts, callId: 'call-' + n, receiptId, segmentId, outcome });
    }
    if (i === 0) {
      record('writing', 500, 700);
      record('voice', 900, 1200);
      for (const s of cut.segments) if (s.kind === 'story') record('artwork', 2600, 3000, s.id);
    } else {
      record('artwork', 150, 300, 'story-3', 'failed');
      record('artwork', 500, 750, 'story-3', 'succeeded', true);
    }
    record('review', 150, 200);
    return {
      version: cut.version, sha256: cut.media.sha256, durationMs: cut.media.durationMs, previousSha256: cut.previousSha256,
      approval: i ? 'APPROVED' : 'REVISED', expectedCalls: attempts.length, attempts,
      segments: cut.segments.map(({ id, kind, durationMs, sha256 }) => ({ id, kind, durationMs, sha256 })),
    };
  });
  const terms = {
    priceCents: 39900, creditCents: 0, refundCents: 0, feeCents: 1227,
    operatorCents: 2000, overheadCents: 500, productionMinutes: 270,
  };
  const inventory: CutInventory = {
    schema: 'studio.cut-inventory.v1', source: 'demo', episodeId: base.episodeId, orderId: 'pilot-order', account: 'pilot-buyer',
    allowed: ['story-3'], approvedSha256: next.media.sha256, complete: true, budgetMicros: 200_000_000,
    targetSeconds: Math.floor(base.media.durationMs / 1000), terms, versions,
  };
  const ledger: EconomicLedger = {
    schema: 'studio.economics.v1', currency: 'USD', source: 'demo', complete: true,
    orders: [{
      ...terms, id: inventory.orderId, account: inventory.account, kind: 'episode', status: 'delivered',
      targetSeconds: inventory.targetSeconds, finishedSeconds: Math.floor(next.media.durationMs / 1000),
      verified: true, revisions: 1, charges,
    }],
  };
  return { inventory, ledger };
}
