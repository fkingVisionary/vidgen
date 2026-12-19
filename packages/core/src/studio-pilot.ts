import { anthologyDemo, compareAnthology, parseAnthologyCut, scoreAnthology, type AnthologyCut } from './studio-anthology.ts';
import { auditCutLedger, cutLedgerDemo } from './studio-cut-ledger.ts';
import type { EconomicCharge } from './studio-economics.ts';

/** Disposable rehearsal only. All amounts in USD cents. No IO or provider hooks. */
export const pilotDefaults = {
  orderCapCents: 24000, callCapCents: 4000, monthCapCents: 150000, priceCents: 39900,
  weeklyMinutes: 2400, revisionLimit: 1,
};
export type PilotSettings = typeof pilotDefaults;
export const pilotLimits: Record<keyof PilotSettings, readonly [number, number]> = {
  orderCapCents: [0, 1000000], callCapCents: [0, 1000000], monthCapCents: [0, 10000000],
  priceCents: [1, 1000000], weeklyMinutes: [0, 10080], revisionLimit: [0, 3],
};
export type PilotOutcome = 'DELIVERED' | 'HELD' | 'CANCELLED' | 'WAITLISTED';
export type PilotEvent = { stage: string; detail: string; spentCents: number; pendingCents: number };
export type PilotScenario = {
  id: string; name: string; expected: string; passed: boolean; outcome: PilotOutcome; reason: string;
  spentCents: number; pendingCents: number; contributionCents: number | null; heldCents: number;
  repairs: number; deliveries: number; settlements: number; attempts: number; events: PilotEvent[];
};
export type PilotReport = {
  source: 'demo'; settings: PilotSettings; scenarios: PilotScenario[]; passed: number; failed: number;
  blockers: string[]; personalMinutes: number; slots: number; accepted: number; waitlisted: number;
  reservedCents: number; eligible: false;
};

type Pair = { baseline: AnthologyCut; candidate: AnthologyCut };
const cent = 10_000;
// Every scenario starts in its own disposable studio. A precondition failure
// must never be counted as a successful test of a later safeguard.
const drills = [
  ['repair', 'Continuity repair', 'Fix only story 3, reconcile every charge and deliver once.', 'delivered'],
  ['requested', 'Customer change', 'Accept one in-scope request after a clean preview.', 'delivered'],
  ['outage', 'Image service offline', 'Stop before the first artwork charge.', 'offline'],
  ['restart', 'Restart after a receipt', 'Resume the saved order without repeating completed calls.', 'delivered'],
  ['pending', 'Lost provider response', 'Keep the full authorisation outstanding and block replay.', 'unresolved'],
  ['revision', 'Excess revisions', 'Decline work outside the agreed allowance.', 'scope'],
  ['limit', 'Unexpected repair estimate', 'Stop before a repair exceeds the order ceiling.', 'order'],
  ['call', 'Expensive image request', 'Refuse a single request above the call limit.', 'call'],
  ['month', 'Monthly stop', 'Respect a reduced studio limit before the next request.', 'month'],
  ['delivery', 'Swapped delivery', 'Block the original master after the revised one is approved.', 'delivery'],
  ['cancel', 'Mid-order cancellation', 'Release buyer credit and retain recorded costs.', 'cancelled'],
  ['repeat', 'Repeated QA failure', 'Stop after one automatic repair round.', 'quality'],
  ['payment', 'Duplicate funding event', 'Credit the purchase once and settle one delivery.', 'delivered'],
  ['approval', 'Lost approval response', 'Replaying approval must return the same delivery.', 'delivered'],
  ['missing', 'Missing expense', 'Refuse an incomplete set of receipts.', 'ledger'],
  ['foreign', 'Wrong buyer', 'Reject an approval from another customer.', 'buyer'],
  ['stale', 'Stale approval', 'Do not settle an approval for the earlier cut.', 'version'],
  ['bridge', 'Unrequested bridge edit', 'Detect an additional edit outside the repair request.', 'isolation'],
  ['burst', '50 simultaneous requests', 'Keep every reservation within the available budget and slots.', 'burst'],
  ['personal', 'Personal deadlines', 'Waitlist the next customer when only personal time remains.', 'personal'],
] as const;
type Drill = typeof drills[number];
type Check = Drill[3] | 'funds' | 'capacity' | 'timeline' | 'terms';

function settings(input: Partial<PilotSettings>): PilotSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !Object.hasOwn(pilotLimits, k))) throw new RangeError('Check the rehearsal settings.');
  const result = { ...pilotDefaults, ...input };
  for (const k of Object.keys(pilotLimits) as (keyof PilotSettings)[]) {
    const [min, max] = pilotLimits[k];
    if (!Number.isSafeInteger(result[k]) || result[k] < min || result[k] > max) {
      throw new RangeError('Check the rehearsal range for ' + k + '.');
    }
  }
  return result;
}

/** One capacity window. A burst is serialised as a sequence of distinct
 * requests against the same reservations. PostgreSQL concurrency has its
 * own integration drill. Personal production has a separate spending pool. */
function capacity(s: PilotSettings, minutes: number, funded: boolean) {
  const personalMinutes = 2 * minutes;
  const byTime = Math.floor(Math.max(0, s.weeklyMinutes - personalMinutes) / minutes);
  const byBudget = funded && s.orderCapCents && s.callCapCents ? Math.floor(s.monthCapCents / s.orderCapCents) : 0;
  const slots = Math.min(byTime, byBudget);
  let accepted = 0;
  let reservedCents = 0;
  let remaining = s.weeklyMinutes;
  for (let n = 0; n < 50; n++) {
    if (!funded || remaining - minutes < personalMinutes || !s.orderCapCents || !s.callCapCents ||
        reservedCents + s.orderCapCents > s.monthCapCents) continue;
    remaining -= minutes;
    reservedCents += s.orderCapCents;
    accepted++;
  }
  return { personalMinutes, slots, accepted, waitlisted: 50 - accepted, reservedCents };
}

// Do not offer a slot whose price cannot cover even the agreed ceiling,
// a single processing fee, labour and overhead.
function terms(s: PilotSettings, costs: { operatorCents: number; overheadCents: number }) {
  const fee = Math.ceil(s.priceCents * 3 / 100) + 30;
  return { fee, funded: s.priceCents >= s.orderCapCents + fee + costs.operatorCents + costs.overheadCents };
}

function rehearse(drill: Drill, s: PilotSettings, pair: Pair): PilotScenario {
  const [id, name, expected, target] = drill;
  // A customer edit starts with a clean preview. Other orders must repair a
  // deliberately failed appearance before the first customer can view it.
  const base = id === 'requested' ? parseAnthologyCut(pair.baseline) : pair.baseline;
  const next = id === 'bridge' || id === 'repeat' ? parseAnthologyCut(pair.candidate) : pair.candidate;
  if (id === 'requested') {
    for (const segment of base.segments) for (const a of segment.appearances) a.observed = a.expected;
  }
  const { inventory, ledger } = cutLedgerDemo(base, next);
  const order = ledger.orders[0]!;
  const receipts = order.charges;
  const price = s.priceCents;
  const { fee, funded } = terms(s, order);
  for (const row of [order, inventory.terms]) {
    row.priceCents = price;
    row.feeCents = fee;
  }
  const original = receipts.filter(r => r.version === 1);
  const correction = receipts.filter(r => r.version === 2);
  // Offer exactly one cent less than the maximum required by the first
  // correction. The ceiling is fixed before acceptance, never mid-dispatch.
  const repairCost = original.reduce((sum, r) => sum + r.spentMicros!, 0) + correction[0]!.maximumMicros;
  const orderLimit = Math.min(s.orderCapCents * cent, id === 'limit' ? repairCost - cent : Infinity);
  inventory.budgetMicros = orderLimit;
  const plan = capacity(s, inventory.terms.productionMinutes!, funded);
  const events: PilotEvent[] = [];
  let heldCents = 0;
  let repairs = 0;
  let contributionCents: number | null = null;
  let outcome: PilotOutcome = 'HELD';
  let deliveries = 0;
  let settlements = 0;
  let replayed = 0;
  let buyerBalance = 0;
  const payments = new Set<string>();
  const calls = new Set<string>();
  // Only plain recorded data survives a simulated worker replacement.
  let checkpoint = { settled: [] as EconomicCharge[], pending: null as EconomicCharge | null };
  const spent = () => checkpoint.settled.reduce((total, entry) => total + (entry.spentMicros ?? 0), 0);
  const pending = () => checkpoint.pending?.maximumMicros ?? 0;
  function event(stage: string, detail: string) {
    events.push({ stage, detail, spentCents: Math.ceil(spent() / cent), pendingCents: Math.ceil(pending() / cent) });
  }
  function finish(code: Check, reason: string, verified = true): PilotScenario {
    if (code === 'personal' || code === 'capacity' || code === 'burst') outcome = 'WAITLISTED';
    if (code === 'delivered') outcome = 'DELIVERED';
    if (code === 'cancelled') outcome = 'CANCELLED';
    const complete = outcome === 'DELIVERED';
    const distinct = calls.size === checkpoint.settled.length + Number(!!checkpoint.pending);
    const safe = distinct && spent() + pending() <= orderLimit &&
      spent() + pending() <= s.monthCapCents * cent &&
      (complete ? deliveries === 1 && settlements === 1 && heldCents === 0 && buyerBalance === 0 &&
        !pending() && repairs === 1 && calls.size === receipts.length && contributionCents !== null
        : !deliveries && !settlements && contributionCents === null);
    const passed = code === target && safe && verified;
    event(outcome === 'WAITLISTED' ? 'Capacity' : complete ? 'Complete' : code === 'cancelled' ? 'Cancelled' : 'Hold', reason);
    return { id, name, expected, passed, outcome, reason, heldCents, repairs, deliveries, settlements,
      spentCents: Math.ceil(spent() / cent), pendingCents: Math.ceil(pending() / cent), attempts: calls.size,
      contributionCents, events };
  }

  if (id === 'burst') {
    const ok = plan.accepted === Math.min(50, plan.slots) && plan.reservedCents <= s.monthCapCents &&
      (plan.accepted === 0 || (plan.accepted + 2) * inventory.terms.productionMinutes! <= s.weeklyMinutes);
    return finish('burst', plan.accepted + ' reserved and ' + plan.waitlisted + ' waitlisted in the same window.', ok);
  }
  if (id === 'personal') {
    const busy = capacity({ ...s, weeklyMinutes: plan.personalMinutes }, inventory.terms.productionMinutes!, funded);
    return finish('personal', 'The two personal episodes use the entire remaining schedule.', !busy.accepted && !busy.reservedCents);
  }
  if (!funded) return finish('terms', 'The price cannot cover the full spend ceiling, fees and operating cost.');
  if (!plan.slots) return finish('capacity', 'No funded customer slot after reserving two personal episodes.');
  function fund(payment: string) {
    if (payments.has(payment)) return event('Funding', 'Duplicate purchase ignored.');
    payments.add(payment);
    buyerBalance += price;
  }
  fund('purchase-1');
  if (id === 'payment') fund('purchase-1');
  if (buyerBalance !== price) return finish('funds', 'Reconcile buyer credit.');
  heldCents = price;
  buyerBalance -= heldCents;
  event('Accepted', 'Buyer credit held. One production slot and its maximum cost are reserved.');

  // Reserve the authorised maximum before each dispatch. Even an unknown
  // response retains its exposure across restarts. No provider is invoked.
  function dispatch(entry: EconomicCharge): PilotScenario | undefined {
    if (checkpoint.pending) return finish('unresolved', 'Response missing. Reconcile the open authorisation before retrying.',
      pending() === entry.maximumMicros && checkpoint.pending.id === entry.id && calls.size === checkpoint.settled.length + 1);
    if (checkpoint.settled.some(r => r.id === entry.id)) {
      replayed++;
      return;
    }
    const art = entry.version === 1 && entry.stage === 'artwork';
    if (id === 'outage' && art) return finish('offline', 'Image provider paused. Artwork has not started.',
      !checkpoint.settled.some(r => r.stage === 'artwork'));
    const bound = id === 'call' && art ? (s.callCapCents + 1) * cent : entry.maximumMicros;
    const exposure = spent() + pending() + bound;
    const monthLimit = id === 'month' && art ? spent() : s.monthCapCents * cent;
    if (bound > s.callCapCents * cent) return finish('call', 'The request exceeds the per-call ceiling.', art && !calls.has(entry.id));
    if (exposure > orderLimit) return finish('order', 'The repair would exceed the remaining order allowance.', repairs === 1 && !calls.has(entry.id));
    if (exposure > monthLimit) return finish('month', 'The new monthly limit leaves too little for this request.', !calls.has(entry.id));
    if (entry.spentMicros === null || entry.spentMicros > bound) return finish('funds', 'Reconcile the receipt against its authorisation.');
    calls.add(entry.id);
    checkpoint.pending = { ...entry, spentMicros: null, basis: 'pending' };
    if (id === 'pending' && art) {
      checkpoint = JSON.parse(JSON.stringify(checkpoint)) as typeof checkpoint;
      event('Restart', 'Response lost after dispatch. The open request survived.');
      return dispatch(entry);
    }
    checkpoint.settled.push(entry);
    checkpoint.pending = null;
    return;
  }
  for (const entry of original) {
    const stop = dispatch(entry);
    if (stop) return stop;
    if (entry.stage === 'artwork' && id === 'cancel') {
      buyerBalance += heldCents;
      heldCents = 0;
      return finish('cancelled', 'Credit released. Incurred production expenses remain recorded.', buyerBalance === price && spent() > 0);
    }
    if (id === 'restart' && entry === original[3]) {
      checkpoint = JSON.parse(JSON.stringify(checkpoint)) as typeof checkpoint;
      for (const seen of original.slice(0, 4)) {
        const stop = dispatch(seen);
        if (stop) return stop;
      }
      event('Restart', replayed + ' previously settled calls skipped.');
    }
  }
  event('Production', 'Writing, narration and five stories assembled. Initial review recorded.');
  const initial = scoreAnthology(base);
  if (id === 'requested') {
    if (initial.status !== 'PASS') return finish('timeline', 'The initial cut cannot be previewed.');
    event('Preview', 'Customer requested a change to story 3.');
    if (s.revisionLimit < 1) return finish('scope', 'The offer includes no buyer revision.');
  } else {
    if (initial.status !== 'FAIL' || !initial.findings.some(f => f.segmentId === 'story-3' && f.check === 'continuity')) {
      return finish('timeline', 'The seeded continuity fault was not detected.');
    }
    event('QA', 'Story 3 failed continuity. The first cut stays private.');
  }
  repairs++;
  for (const entry of correction) {
    const stop = dispatch(entry);
    if (stop) return stop;
  }
  event('Repair', 'One billable failed attempt and its successful retry are both included.');
  if (id === 'bridge') next.segments.find(s => s.kind === 'bridge')!.sha256 = 'a'.repeat(64);
  if (id === 'repeat') next.segments.find(s => s.id === 'story-3')!.appearances[0]!.observed = 'unapproved look';
  const comparison = compareAnthology(base, next, inventory.allowed);
  if (comparison.unexpected.length) return finish('isolation', 'Unapproved content changed. No preview released.');
  if (comparison.candidate.status !== 'PASS') {
    return finish('quality', 'QA failed again. The automatic repair allowance is exhausted.', repairs === 1);
  }
  event('QA', 'Only story 3 changed. Shifted segments still match the baseline.');
  order.charges = id === 'missing' ? checkpoint.settled.slice(0, -1) : checkpoint.settled;
  const review = auditCutLedger(base, next, inventory, ledger, next.media.sha256);
  if (review.status !== 'MATCH') {
    return finish('ledger', 'A receipt is missing or inconsistent. Reconcile the production history.',
      review.matchedCalls < review.expectedCalls);
  }
  event('Preview', 'Revised cut available to the assigned customer only.');
  const requested = id === 'revision' ? s.revisionLimit + 1 : 0;
  if (requested > s.revisionLimit) return finish('scope', 'Additional revisions require new terms.', repairs === 1);
  function approve(buyer: string, version: string, digest: string): PilotScenario | undefined {
    if (buyer !== order.account) return finish('buyer', 'Approval came from a different account.');
    if (version !== next.version) return finish('version', 'The approval refers to an earlier preview.');
    if (deliveries) {
      event('Replay', 'Approval already settled. Returned the existing delivery.');
      return;
    }
    const matching = auditCutLedger(base, next, inventory, ledger, digest);
    if (matching.status !== 'MATCH') return finish('delivery', 'The delivery file differs from the approved revision.');
    if (heldCents !== price) return finish('funds', 'Buyer credit is unavailable.');
    heldCents = 0;
    settlements++;
    deliveries++;
    contributionCents = matching.contributionCents;
    event('Delivery', 'Approved master verified. Settled buyer credit once.');
    return;
  }
  const blocked = approve(id === 'foreign' ? 'different' : order.account!, id === 'stale' ? base.version : next.version,
    id === 'delivery' ? base.media.sha256 : next.media.sha256);
  if (blocked) return blocked;
  if (id === 'approval') {
    const again = approve(order.account!, next.version, next.media.sha256);
    if (again) return again;
  }
  return finish('delivered', 'One verified synthetic delivery and one settlement.', id !== 'restart' || replayed === 4);
}

export function runStudioPilot(input: Partial<PilotSettings> = {}, pair: Pair = anthologyDemo()): PilotReport {
  const s = settings(input);
  if (pair.baseline.source !== 'demo' || pair.candidate.source !== 'demo') throw new Error('Use synthetic cuts for the rehearsal.');
  const { inventory } = cutLedgerDemo(pair.baseline, pair.candidate);
  const { funded } = terms(s, inventory.terms);
  const plan = capacity(s, inventory.terms.productionMinutes!, funded);
  const scenarios = drills.map(drill => rehearse(drill, s, pair));
  const passed = scenarios.filter(r => r.passed).length;
  const failed = scenarios.length - passed;
  const blockers = [
    'These exercises use fictional charges, scripted observations and simulated buyer actions.',
    'Verify both independent editor exports, match measured receipts and review the approved delivery before any live pilot.',
  ];
  if (!funded) blockers.push('The price cannot cover the spend ceiling, labour, overhead and fee.');
  if (s.weeklyMinutes < plan.personalMinutes) blockers.push('Time is insufficient for the two protected personal episodes.');
  if (!plan.slots) blockers.push('No customer slot fits the current time and funding limits.');
  if (failed) blockers.push(failed + ' exercises failed or could not reach the intended safeguard. Inspect the first hold in each.');
  return { source: 'demo', settings: s, scenarios, passed, failed, blockers, ...plan, eligible: false };
}
