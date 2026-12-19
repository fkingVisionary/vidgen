import { z } from 'zod';

export const economicLimits = {
  episodeMinutes: [1, 120], offerCents: [1, 10_000_000], targetMarginBps: [0, 9500],
  feeBps: [0, 2500], fixedFeeCents: [0, 100_000], revisionLimit: [0, 10], reserveBps: [0, 10_000],
  monthlyPlanCents: [1, 100_000_000], planEpisodes: [1, 30], weeklyWorkMinutes: [0, 10_080],
  weeklyOrders: [0, 1000], creditCents: [0, 1_000_000_000], cashCents: [0, 1_000_000_000], payoutDays: [0, 90],
} as const;
export type EconomicScenario = Record<keyof typeof economicLimits, number>;
export const economicDefaults: EconomicScenario = {
  episodeMinutes: 30, offerCents: 39900, targetMarginBps: 3500, feeBps: 300, fixedFeeCents: 30,
  revisionLimit: 1, reserveBps: 2000, monthlyPlanCents: 149900, planEpisodes: 4, weeklyWorkMinutes: 3600,
  weeklyOrders: 2, creditCents: 0, cashCents: 0, payoutDays: 7,
};
export const maxEconomicBytes = 16 * 1024 * 1024;

export type EconomicBreakdown = { name: string; calls: number; spentMicros: number; pendingMicros: number; repeatedMicros: number };
export type EconomicAccount = {
  account: string; delivered: number; cancelled: number; revenueCents: number; refundsCents: number;
  costCents: number; contributionCents: number; incomplete: boolean;
};
export type EconomicPrice = {
  priceCents: number; minimumCents: number; costCents: number; feeCents: number;
  contributionCents: number; marginBps: number; sustainable: boolean;
};
export type EconomicHistory = {
  id: string; account: string | null; status: EconomicOrder['status']; kind: EconomicOrder['kind'];
  generationCents: number; operationsCents: number; pendingCents: number; costCents: number;
  revenueCents: number; contributionCents: number | null; minimumCents: number | null; incomplete: boolean;
};
export type EconomicReport = {
  source: EconomicLedger['source'];
  scenario: EconomicScenario;
  blockers: string[];
  ready: boolean;
  totals: {
    orders: number; delivered: number; cancelled: number; open: number; personal: number;
    finishedSeconds: number; measuredEpisodes: number; revisionRounds: number;
    spentMicros: number; initialMicros: number; correctionMicros: number; pendingMicros: number;
    repeatedMicros: number; cancelledMicros: number; unknownRepeats: number;
    generationPerMinuteCents: number | null; totalPerMinuteCents: number | null;
    revenueCents: number; contributionCents: number; incomplete: number;
  };
  providers: EconomicBreakdown[];
  stages: EconomicBreakdown[];
  accounts: EconomicAccount[];
  history: EconomicHistory[];
  pricing: null | {
    baseGenerationCents: number; revisionCents: number; operationsCents: number; reserveCents: number;
    fallbackRevision: boolean;
    episode: EconomicPrice;
    plan: EconomicPrice;
  };
  capacity: null | {
    customerMinutes: number; personalMinutes: number; weeklyCapacity: number; freeSlots: number;
    weeklyGenerationCents: number; weeklyOperatingCents: number;
    creditDays: number | null; cashDays: number | null;
    creditShortfallCents: number; cashShortfallCents: number;
  };
};

const ref = z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/);
const amount = z.int().min(0).max(1_000_000_000);
const micros = z.int().min(0).max(100_000_000_000);
const charge = z.strictObject({
  id: ref, provider: ref, stage: ref, version: z.int().min(1).max(101),
  spentMicros: micros.nullable(), maximumMicros: micros,
  basis: z.enum(['vendor', 'metered', 'estimate', 'rehearsal', 'pending']),
  repeated: z.boolean().nullable(),
});
const order = z.strictObject({
  id: ref, account: ref.nullable(), kind: z.enum(['episode', 'sample']),
  status: z.enum(['delivered', 'cancelled', 'open']),
  targetSeconds: z.int().min(1).max(86400), finishedSeconds: z.int().min(1).max(86400).nullable(),
  productionMinutes: z.int().min(1).max(525600).nullable(),
  priceCents: amount.nullable(), creditCents: amount, refundCents: amount.nullable(),
  operatorCents: amount, overheadCents: amount, feeCents: amount.nullable(),
  revisions: z.int().min(0).max(100), verified: z.boolean(), charges: z.array(charge).max(50000),
});
const ledger = z.strictObject({
  schema: z.literal('studio.economics.v1'),
  source: z.enum(['demo', 'sandbox', 'stripe_test', 'measured']),
  currency: z.literal('USD'), complete: z.boolean(), orders: z.array(order).max(2000),
});
export type EconomicCharge = z.infer<typeof charge>;
export type EconomicOrder = z.infer<typeof order>;
export type EconomicLedger = z.infer<typeof ledger>;

/** Accept only anonymous ledger fields. Never echo the payload, even for validation errors. */
export function parseEconomicLedger(input: unknown): EconomicLedger {
  if (input && typeof input === 'object' && 'orders' in input && Array.isArray(input.orders)) {
    if (input.orders.length > 2000) throw new Error('Limit the export to 2,000 orders.');
    let count = 0;
    for (const row of input.orders) {
      if (Array.isArray(row?.charges)) count += row.charges.length;
      if (count > 50000) throw new Error('Limit the export to 50,000 charges.');
    }
  }
  const parsed = ledger.safeParse(input);
  if (!parsed.success) throw new Error('Check the USD ledger schema, anonymous identifiers and integer cost fields.');
  const data = parsed.data;
  const orders = new Set<string>();
  const charges = new Set<string>();
  for (const row of data.orders) {
    if (orders.has(row.id)) throw new Error('Duplicate order. Include each order just once.');
    orders.add(row.id);
    if (row.creditCents + (row.refundCents ?? 0) > (row.priceCents ?? 0)) {
      throw new Error('Credits and attributed refunds must fit the original price.');
    }
    if (row.account === null && (row.priceCents || row.creditCents || row.refundCents)) {
      throw new Error('Personal episodes cannot record customer revenue.');
    }
    if (row.status !== 'delivered' && row.refundCents) {
      throw new Error('Only attribute refunds against delivered revenue. Exclude wallet reversals.');
    }
    for (const entry of row.charges) {
      if (charges.has(entry.id)) throw new Error('Duplicate charge. Use a unique reference across all orders.');
      charges.add(entry.id);
      if ((entry.spentMicros === null) !== (entry.basis === 'pending')) {
        throw new Error('Pending charges require a null amount. All settled charges require a recorded amount.');
      }
      if (entry.version > row.revisions + 1) throw new Error('A charge refers to a missing revision.');
      if (data.source === 'measured' &&
        (entry.basis === 'rehearsal' || /^(mock|demo|simulated|rehearsal)$/i.test(entry.provider))) {
        throw new Error('Keep rehearsal costs out of measured ledgers.');
      }
    }
  }
  return data;
}

export function parseEconomicJson(text: string): EconomicLedger {
  let bytes = 0;
  for (const c of text) {
    const n = c.codePointAt(0)!;
    bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
    if (bytes > maxEconomicBytes) throw new Error('The ledger exceeds 16 MiB.');
  }
  let input: unknown;
  try { input = JSON.parse(text); } catch { throw new Error('Choose a valid JSON ledger.'); }
  return parseEconomicLedger(input);
}

export function parseEconomicScenario(input: unknown): EconomicScenario {
  const keys = Object.keys(economicLimits) as (keyof EconomicScenario)[];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== keys.length) {
    throw new Error('Supply every scenario field and no additional fields.');
  }
  const result = {} as EconomicScenario;
  for (const key of keys) {
    const [lo, hi] = economicLimits[key];
    const v = (input as EconomicScenario)[key];
    if (!Object.hasOwn(input, key) || !Number.isSafeInteger(v) || v < lo || v > hi) {
      throw new Error('Check the integer range for ' + key + '.');
    }
    result[key] = v;
  }
  if (result.feeBps + result.targetMarginBps >= 10000) {
    throw new Error('Fees and target margin together must stay below 100%.');
  }
  return result;
}

const cent = 10000;
const bps = 10000;
function safe(value: number) {
  if (!Number.isSafeInteger(value)) throw new Error('This scenario exceeds the supported accounting range.');
  return value;
}

// Only return safe JSON integers. BigInt keeps the intermediate products exact,
// especially when normalising long episodes and pricing an entire subscription.
function up(value: number, multiple: number, divisor: number) {
  return safe(Number((BigInt(safe(value)) * BigInt(multiple) + BigInt(divisor - 1)) / BigInt(divisor)));
}

function down(value: number, multiple: number, divisor: number) {
  const quotient = BigInt(safe(value)) * BigInt(multiple);
  return safe(Number(quotient >= 0 ? quotient / BigInt(divisor) : (quotient - BigInt(divisor - 1)) / BigInt(divisor)));
}

function fee(price: number, s: EconomicScenario) {
  return safe(up(price, s.feeBps, bps) + s.fixedFeeCents);
}

// Start at the exact fractional lower bound and resolve processor-cent
// rounding. Evaluate an offered price separately near the rounding boundary.
function floorPrice(cost: number, s: EconomicScenario) {
  const divisor = bps - s.targetMarginBps - s.feeBps;
  let p = up(cost + s.fixedFeeCents, bps, divisor);
  while (p - cost - fee(p, s) < up(p, s.targetMarginBps, bps)) p = safe(p + 1);
  return p;
}

function evaluate(costCents: number, priceCents: number, s: EconomicScenario): EconomicPrice {
  const minimumCents = floorPrice(costCents, s);
  const feeCents = fee(priceCents, s);
  const contributionCents = safe(priceCents - costCents - feeCents);
  const marginBps = down(contributionCents, bps, priceCents);
  return { priceCents, minimumCents, costCents, feeCents, contributionCents, marginBps, sustainable: marginBps >= s.targetMarginBps };
}

function breakdown(map: Map<string, EconomicBreakdown>, name: string, entry: EconomicCharge) {
  const value = map.get(name) ?? { name, calls: 0, spentMicros: 0, pendingMicros: 0, repeatedMicros: 0 };
  value.calls++;
  value.spentMicros += entry.spentMicros ?? 0;
  if (entry.spentMicros === null) value.pendingMicros += entry.maximumMicros;
  if (entry.repeated) value.repeatedMicros += entry.spentMicros ?? 0;
  map.set(name, value);
}

type Sample = { seconds: number; base: number; rounds: number[]; operating: number; minutes: number | null };
type Estimate = NonNullable<EconomicReport['pricing']>;

function project(samples: Sample[], seconds: number, s: EconomicScenario) {
  let baseGenerationCents = 0;
  let worstRound = 0;
  let operationsCents = 0;
  let maxMinutes = 0;
  // Use separate upper envelopes for generation, corrections and operator costs.
  // Include every recorded attempt once in its own version's cost.
  for (const sample of samples) {
    baseGenerationCents = Math.max(baseGenerationCents, up(sample.base, seconds, sample.seconds * cent));
    for (const round of sample.rounds) worstRound = Math.max(worstRound, up(round, seconds, sample.seconds * cent));
    operationsCents = Math.max(operationsCents, sample.operating);
    if (sample.minutes) maxMinutes = Math.max(maxMinutes, up(sample.minutes, seconds, sample.seconds));
  }
  const fallbackRevision = s.revisionLimit > 0 && !worstRound;
  const revisionCents = safe((worstRound || baseGenerationCents) * s.revisionLimit);
  const gen = safe(baseGenerationCents + revisionCents);
  const credit = safe(gen + up(gen, s.reserveBps, bps));
  const cash = safe(operationsCents + up(operationsCents, s.reserveBps, bps));
  const reserveCents = safe(credit - gen + (cash - operationsCents));
  // Observations include existing corrections. Budget a full additional
  // cycle per offered revision because per-round time is often unavailable.
  const minutes = up(maxMinutes * (1 + s.revisionLimit), bps + s.reserveBps, bps);
  return { baseGenerationCents, revisionCents, operationsCents, reserveCents, fallbackRevision, credit, cash, minutes };
}

function model(samples: Sample[], s: EconomicScenario): Pick<EconomicReport, 'pricing' | 'capacity'> {
  if (!samples.length) return { pricing: null, capacity: null };
  const { credit, cash, minutes, ...estimate } = project(samples, s.episodeMinutes * 60, s);
  const pricing: Estimate = {
    ...estimate,
    episode: evaluate(safe(credit + cash), s.offerCents, s),
    plan: evaluate(safe((credit + cash) * s.planEpisodes), s.monthlyPlanCents, s),
  };
  if (!minutes || samples.some(sample => !sample.minutes)) return { pricing, capacity: null };
  const personal = project(samples, 30 * 60, s);
  const personalMinutes = 2 * personal.minutes;
  const weeklyGenerationCents = safe(2 * personal.credit + s.weeklyOrders * credit);
  const weeklyOperatingCents = safe(2 * personal.cash + s.weeklyOrders * cash);
  // Generation credit and cash are separate pools. Do not assume provider
  // credit can cover payroll or that an unreceived payout can fund a job.
  const horizon = Math.max(7, s.payoutDays);
  const slots = (balance: number, own: number, customer: number) => {
    const after = down(balance, 7, horizon) - 2 * own;
    if (after < 0) return 0;
    return customer ? Math.floor(after / customer) : Number.MAX_SAFE_INTEGER;
  };
  const weeklyCapacity = Math.max(0, Math.min(
    Math.floor((s.weeklyWorkMinutes - personalMinutes) / minutes),
    slots(s.creditCents, personal.credit, credit), slots(s.cashCents, personal.cash, cash),
  ));
  return { pricing, capacity: {
    customerMinutes: minutes, personalMinutes, weeklyCapacity, freeSlots: Math.max(0, weeklyCapacity - s.weeklyOrders),
    weeklyGenerationCents, weeklyOperatingCents,
    creditDays: weeklyGenerationCents ? down(s.creditCents, 7, weeklyGenerationCents) : null,
    cashDays: weeklyOperatingCents ? down(s.cashCents, 7, weeklyOperatingCents) : null,
    creditShortfallCents: Math.max(0, up(weeklyGenerationCents, horizon, 7) - s.creditCents),
    cashShortfallCents: Math.max(0, up(weeklyOperatingCents, horizon, 7) - s.cashCents),
  } };
}

/**
 * Economic evidence screen, never an authorisation. Inputs may be local
 * assertions. Never infer independent QA, available credit or live payments.
 */
export function analyseEconomics(input: unknown, scenario: unknown = economicDefaults): EconomicReport {
  const data = parseEconomicLedger(input);
  const s = parseEconomicScenario(scenario);
  const blockers = new Set<string>();
  const providers = new Map<string, EconomicBreakdown>();
  const stages = new Map<string, EconomicBreakdown>();
  const accounts = new Map<string, EconomicAccount>();
  const history: EconomicHistory[] = [];
  const samples: Sample[] = [];
  const totals: EconomicReport['totals'] = {
    orders: data.orders.length, delivered: 0, cancelled: 0, open: 0, personal: 0, finishedSeconds: 0,
    measuredEpisodes: 0, revisionRounds: 0, spentMicros: 0, initialMicros: 0, correctionMicros: 0,
    pendingMicros: 0, repeatedMicros: 0, cancelledMicros: 0, unknownRepeats: 0,
    generationPerMinuteCents: null, totalPerMinuteCents: null, revenueCents: 0, contributionCents: 0, incomplete: 0,
  };
  let deliveredMicros = 0;
  let deliveredCosts = 0;
  let durationsKnown = true;
  let personalEvidence = 0;
  let matchingEpisodes = 0;
  const buyers = new Map<string, number>();
  if (data.source !== 'measured') blockers.add('Example and test ledgers cannot establish commercial readiness.');
  if (!data.complete) blockers.add('The export is partial. Reconcile all costs and orders.');
  if (!data.orders.length) blockers.add('Supply actual receipts before calculating a price.');
  for (const row of data.orders) {
    const personal = row.account === null;
    const delivered = row.status === 'delivered';
    const cancelled = row.status === 'cancelled';
    totals[row.status]++;
    if (personal) totals.personal++;
    let incomplete = false;
    const flag = (message: string) => { incomplete = true; blockers.add(message); };
    const versionMicros = new Map<number, number>();
    let spent = 0;
    let pending = 0;
    let measured = data.source === 'measured';
    for (const entry of row.charges) {
      const settled = entry.spentMicros ?? 0;
      const risk = entry.spentMicros === null ? entry.maximumMicros : 0;
      if (entry.spentMicros === null) flag('Reconcile outstanding authorisations, including zero-value calls.');
      if (entry.basis !== 'vendor' && entry.basis !== 'metered') {
        measured = false;
        if (entry.basis !== 'pending') flag('Replace simulated or estimated costs with recorded provider charges.');
      }
      if (settled > entry.maximumMicros) flag('Investigate charges above their authorised maximum.');
      if (entry.repeated === null) {
        totals.unknownRepeats++;
        flag('Confirm which attempts were repeated before assessing avoidable cost.');
      }
      if (entry.repeated) totals.repeatedMicros += settled;
      if (entry.version === 1) totals.initialMicros += settled;
      else totals.correctionMicros += settled;
      versionMicros.set(entry.version, (versionMicros.get(entry.version) ?? 0) + settled + risk);
      spent += settled;
      pending += risk;
      breakdown(providers, entry.provider, entry);
      breakdown(stages, entry.stage, entry);
    }
    totals.spentMicros += spent;
    totals.pendingMicros += pending;
    totals.revisionRounds += row.revisions;
    if (cancelled) totals.cancelledMicros += spent;
    if (delivered && (!versionMicros.get(1) || versionMicros.size !== row.revisions + 1)) {
      flag('Check first-cut costs and supply receipts for every revision.');
      measured = false;
    }
    if (!personal && delivered && (!row.verified || row.priceCents === null)) {
      flag('Exclude unverified settlement amounts and reconcile those deliveries.');
    }
    if (!personal && row.status !== 'open' && (row.feeCents === null || row.refundCents === null)) {
      flag('Confirm processing fees and attributable refunds on closed customer orders.');
    }
    if (row.status === 'open') flag('Allow for unfinished commitments and close them before signing off the ledger.');
    const generationCents = up(spent, 1, cent);
    const pendingCents = up(pending, 1, cent);
    const operationsCents = row.operatorCents + row.overheadCents;
    const costCents = generationCents + pendingCents + operationsCents + (row.feeCents ?? 0);
    const revenueCents = !personal && delivered && row.verified
      ? (row.priceCents ?? 0) - row.creditCents - (row.refundCents ?? 0) : 0;
    if (delivered) {
      if (!row.finishedSeconds) {
        durationsKnown = false;
        flag('Measure finished runtime on every delivered master.');
      }
      totals.finishedSeconds += row.finishedSeconds ?? 0;
      deliveredMicros += spent;
      deliveredCosts += costCents;
      if (row.kind === 'episode') {
        if (!row.productionMinutes) flag('Record production time for every completed episode.');
        if (row.finishedSeconds && Math.abs(row.finishedSeconds - row.targetSeconds) * 10 > row.targetSeconds) {
          flag('Reconcile delivered episode lengths outside 10% of their intended runtime.');
        }
        if (row.finishedSeconds && versionMicros.get(1)) {
          const rounds = Array.from(versionMicros, ([version, cost]) => version > 1 ? cost : 0).filter(v => v > 0);
          samples.push({
            seconds: row.finishedSeconds, base: versionMicros.get(1)!, rounds,
            operating: operationsCents, minutes: row.productionMinutes,
          });
          if (measured) {
            totals.measuredEpisodes++;
            const comparable = Math.abs(row.finishedSeconds - s.episodeMinutes * 60) <= s.episodeMinutes * 6;
            if (comparable) matchingEpisodes++;
            if (row.account === null) {
              if (Math.abs(row.finishedSeconds - 1800) <= 180) personalEvidence++;
            } else if (comparable && revenueCents > 0) buyers.set(row.account, (buyers.get(row.account) ?? 0) + 1);
          }
        }
      }
    }
    // Re-quote the same work including its credit and known refund. Processor
    // fees are recalculated from the scenario, never counted a second time.
    const minimumCents = delivered && !personal && row.charges.length
      ? safe(row.creditCents + floorPrice(generationCents + pendingCents + operationsCents + (row.refundCents ?? 0), s)) : null;
    const contributionCents = personal || row.status === 'open' ? null : revenueCents - costCents;
    history.push({ id: row.id, account: row.account, status: row.status, kind: row.kind,
      generationCents, pendingCents, operationsCents, costCents, revenueCents, contributionCents, minimumCents, incomplete });
    if (incomplete) totals.incomplete++;
    if (row.account !== null && contributionCents !== null) {
      const account = accounts.get(row.account) ?? {
        account: row.account, delivered: 0, cancelled: 0, revenueCents: 0, refundsCents: 0,
        costCents: 0, contributionCents: 0, incomplete: false,
      };
      if (delivered) account.delivered++;
      if (cancelled) account.cancelled++;
      account.revenueCents += revenueCents;
      account.refundsCents += row.refundCents ?? 0;
      account.costCents += costCents;
      account.contributionCents += contributionCents;
      account.incomplete ||= incomplete || !data.complete;
      accounts.set(row.account, account);
      totals.revenueCents += revenueCents;
      totals.contributionCents += contributionCents;
    }
  }
  if (totals.finishedSeconds && durationsKnown) {
    totals.generationPerMinuteCents = up(deliveredMicros, 60, totals.finishedSeconds * cent);
    totals.totalPerMinuteCents = up(deliveredCosts, 60, totals.finishedSeconds);
  }
  if (totals.repeatedMicros) blockers.add('Review repeated charges. A retry is not necessarily waste.');
  if (totals.measuredEpisodes < 3 || matchingEpisodes < 3) blockers.add('Measure three complete episodes within 10% of the proposed runtime.');
  if (personalEvidence < 2) blockers.add('Measure two personal episodes near 30 minutes to check the reserved schedule.');
  if (![...buyers.values()].some(n => n >= 2)) blockers.add('Verify two paid episodes near the proposed length for a returning customer.');
  if ([...accounts.values()].some(a => a.contributionCents < 0)) blockers.add('Investigate negative closed-order contribution before scaling.');
  if (!totals.revenueCents || totals.contributionCents < up(totals.revenueCents, s.targetMarginBps, bps)) {
    blockers.add('Recorded customer contribution has not met the target margin.');
  }
  const { pricing, capacity } = model(samples, s);
  if (!pricing) blockers.add('Provide delivered episode receipts with measured runtime and first-cut spend.');
  if (pricing?.fallbackRevision) blockers.add('Measure a revision round. The forecast currently prices a full repeat.');
  if (pricing && !pricing.episode.sustainable) blockers.add('The proposed episode price misses the target margin.');
  if (pricing && !pricing.plan.sustainable) blockers.add('The fully used plan misses the target margin.');
  if (!capacity) blockers.add('Measure production time to calculate weekly capacity.');
  if (capacity) {
    if (capacity.creditShortfallCents) blockers.add('Provider credit cannot cover the funding window.');
    if (capacity.cashShortfallCents) blockers.add('Operating cash cannot cover the funding window.');
    if (capacity.weeklyCapacity < Math.max(1, s.weeklyOrders)) blockers.add('Protect personal episodes and cover the weekly commitment before adding orders.');
    if (4 * capacity.weeklyCapacity < s.planEpisodes) blockers.add('One fully used plan exceeds four weeks of customer capacity.');
  }
  const bySpend = (a: EconomicBreakdown, b: EconomicBreakdown) => b.spentMicros - a.spentMicros || a.name.localeCompare(b.name);
  return {
    source: data.source, scenario: s, blockers: [...blockers], ready: blockers.size === 0, totals, pricing, capacity,
    providers: [...providers.values()].sort(bySpend), stages: [...stages.values()].sort(bySpend),
    accounts: [...accounts.values()].sort((a, b) => a.contributionCents - b.contributionCents || a.account.localeCompare(b.account)),
    history,
  };
}

export function economicTemplate(): EconomicLedger {
  return { schema: 'studio.economics.v1', source: 'measured', currency: 'USD', complete: false, orders: [] };
}

/** Fictional costs and receipts. Not derived from any real user or studio. */
export function economicDemo(): EconomicLedger {
  const orders: EconomicOrder[] = [];
  for (const [i, account] of ['buyer-a', 'buyer-a', 'buyer-b', null, null].entries()) {
    const id = 'example-' + (i + 1);
    const charges: EconomicCharge[] = [];
    function add(stage: string, provider: string, cents: number, version = 1, repeated = false) {
      charges.push({
        id: id + '-' + (charges.length + 1), provider, stage, version, spentMicros: cents * cent,
        maximumMicros: cents * cent, basis: 'rehearsal', repeated,
      });
    }
    add('writing', 'script', 1750);
    add('voice', 'narrator', 4300);
    add('artwork', 'illustrator', 9400 + i * 200);
    if (i === 1) {
      add('artwork', 'illustrator', 2250, 2);
      add('review', 'critic', 350, 2, true);
    }
    orders.push({
      id, account, kind: 'episode', status: 'delivered', targetSeconds: 1800, finishedSeconds: 1800,
      productionMinutes: i === 1 ? 300 : 250, priceCents: account ? 39900 : null, creditCents: i === 0 ? 1000 : 0,
      refundCents: i === 2 ? 18000 : 0, operatorCents: 2100, overheadCents: 700, feeCents: account ? 1200 : 0,
      revisions: i === 1 ? 1 : 0, verified: !!account, charges,
    });
  }
  return { ...economicTemplate(), source: 'demo', complete: true, orders };
}
