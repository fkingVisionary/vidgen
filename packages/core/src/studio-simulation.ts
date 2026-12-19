// A synthetic month, independent of the live studio, clock, network and billing ledger.
// All money is integer US cents. One tick is an hour. The same inputs replay exactly.
export const simulationSizes = [10, 50, 100, 500] as const;
export const simulationLimits = {
  newCustomers: [0, 500], churnPercent: [0, 100], acquisitionCents: [0, 1_000_000],
  monthlyPriceCents: [1, 10_000_000], videos: [1, 12], generationCents: [0, 1_000_000],
  overheadCents: [0, 100_000_000], deliveryCents: [0, 1_000_000], feeBps: [0, 10_000],
  feeCents: [0, 100_000], payoutDays: [0, 30], budgetCents: [0, 1_000_000_000],
  workers: [1, 100], protectedWorkers: [0, 100], hours: [1, 120], deadlineDays: [1, 30],
  urgentPercent: [0, 100], priceRisePercent: [0, 500], revisionPercent: [0, 100],
  requestedRevisions: [0, 10], revisionLimit: [0, 3], failurePercent: [0, 100],
  interruptedPercent: [0, 100], providerHours: [0, 720], databaseHours: [0, 720],
  duplicatePayments: [0, 10], duplicateNotices: [0, 10], foreignAttempts: [0, 10],
} as const;
export type SimulationField = keyof typeof simulationLimits;
export type StudioScenario = Readonly<Record<SimulationField, number> & { customers: typeof simulationSizes[number] }>;

export const studioScenario: StudioScenario = {
  customers: 10, newCustomers: 0, churnPercent: 0, acquisitionCents: 5_000,
  monthlyPriceCents: 39_900, videos: 1, generationCents: 17_500,
  overheadCents: 50_000, deliveryCents: 0, feeBps: 300, feeCents: 30,
  payoutDays: 3, budgetCents: 10_000_000,
  workers: 4, protectedWorkers: 1, hours: 6, deadlineDays: 7, urgentPercent: 0,
  priceRisePercent: 0, revisionPercent: 0, requestedRevisions: 1, revisionLimit: 1,
  failurePercent: 0, interruptedPercent: 0, providerHours: 0, databaseHours: 0,
  duplicatePayments: 0, duplicateNotices: 0, foreignAttempts: 0,
};

export const stressedStudioScenario: StudioScenario = {
  ...studioScenario, customers: 500, newCustomers: 50, churnPercent: 10,
  monthlyPriceCents: 139_600, videos: 4, workers: 16, protectedWorkers: 2,
  priceRisePercent: 60, providerHours: 16, databaseHours: 8,
  urgentPercent: 30, interruptedPercent: 20, failurePercent: 8,
  revisionPercent: 35, requestedRevisions: 5, duplicatePayments: 2, duplicateNotices: 2, foreignAttempts: 1,
};

const month = 30 * 24;
type Job = { buyer: number; episode: number; due: number; share: number; index: number };
type Run = { job: Job; finish: number; failed: boolean; cost: number };

// Scatter each exact (rounded) cohort through the month with an independent fixed seed.
// Assigning the first N jobs to every disruption would make unrelated risks coincide.
function cohort(size: number, percent: number, seed: number) {
  const count = Math.round(size * percent / 100);
  const chosen = new Uint8Array(size);
  if (count === size) return chosen.fill(1);
  if (count === 0) return chosen;
  const ids = Array.from({ length: size }, (_, i) => i);
  for (let i = 0; i < count; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const j = i + Math.floor((seed / 2 ** 32) * (size - i));
    chosen[ids[j]!] = 1;
    ids[j] = ids[i]!;
  }
  return chosen;
}

/** A model of per-account settlement and replay, never a route to a real payment.
 * Episode numbers repeat across customers on purpose. */
function syntheticLedger(customers: number, credit: number, repeats: number) {
  const accounts = Array.from({ length: customers }, () => ({ balance: 0, settled: new Set<number>() }));
  const payments = new Set<number>();
  const notices = new Set<string>();
  let ignoredPayments = 0;
  for (const [buyer, account] of accounts.entries()) {
    const payment = buyer + 1;
    for (let attempt = 0; attempt <= repeats; attempt++) {
      // Alternate exact replays with distinct event IDs for the same purchase.
      const event = payment + '/' + Math.floor(attempt / 2);
      if (notices.has(event) || payments.has(payment)) {
        ignoredPayments++;
        continue;
      }
      notices.add(event);
      payments.add(payment);
      account.balance += credit;
    }
  }
  function apply(actor: number, job: Job) {
    const account = accounts[actor];
    if (!account || actor !== job.buyer) return 'denied';
    if (account.settled.has(job.episode)) return 'duplicate';
    if (account.balance < job.share) throw new Error('Simulation exceeded one customer’s funding.');
    account.balance -= job.share;
    account.settled.add(job.episode);
    return 'settled';
  }
  return {
    apply, ignoredPayments,
    remaining: () => accounts.reduce((n, a) => n + a.balance, 0),
    complete: () => accounts.filter(a => a.balance === 0).length,
    unserved: () => accounts.filter(a => a.balance === credit).length,
  };
}

/**
 * Compare packages using a synthetic prepaid month. Each subscriber requests one
 * job at the start of each equal interval. Ready work competes by earliest deadline.
 * Lanes reserve the full allowed revision cost before starting. A worker interruption
 * adds one hour using the same receipt. A failed first cut spends its full cost.
 */
export function simulateStudio(s: StudioScenario) {
  if (!simulationSizes.includes(s.customers)) throw new RangeError('Choose a supported customer count.');
  for (const field of Object.keys(simulationLimits) as SimulationField[]) {
    const [min, max] = simulationLimits[field];
    if (!Number.isSafeInteger(s[field]) || s[field] < min || s[field] > max) throw new RangeError('Invalid ' + field);
  }
  if (s.protectedWorkers > s.workers) throw new RangeError('Reserved workers exceed total workers.');
  if (s.monthlyPriceCents < s.videos) throw new RangeError('Allow at least one cent per delivery.');
  const lost = Math.round(s.customers * s.churnPercent / 100);
  const active = s.customers - lost + s.newCustomers;
  const demand = active * s.videos;
  const ledger = syntheticLedger(active, s.monthlyPriceCents, s.duplicatePayments);
  const urgent = cohort(demand, s.urgentPercent, 487);
  const failed = cohort(demand, s.failurePercent, 523);
  const restarted = cohort(demand, s.interruptedPercent, 12381);
  const revised = cohort(demand, s.revisionPercent, 198437);
  const lanes = s.workers - s.protectedWorkers;
  const outage = Math.min(month, s.providerHours + s.databaseHours);
  const base = Math.ceil(s.generationCents * (100 + s.priceRisePercent) / 100);
  const revisionCost = Math.ceil(base / 4);
  const reserve = base + s.revisionLimit * revisionCost;
  const booked = active * s.monthlyPriceCents;
  const fees = active * (s.feeCents + Math.ceil(s.monthlyPriceCents * s.feeBps / 10_000));
  const acquisition = s.newCustomers * s.acquisitionCents;
  const fixed = s.overheadCents + acquisition;
  const waiting: Job[] = [];
  const running: Run[] = [];
  const daily = Array.from({ length: 30 }, (_, i) => ({
    day: i + 1, delivered: 0, spendCents: i === 0 ? fixed + fees : 0, receivedCents: 0,
  }));
  let committed = 0, peak = 0, spent = 0, failedCost = 0, reworkCost = 0;
  let earned = 0, late = 0, delivered = 0, failures = 0, declined = 0, overBudget = 0;
  let revisions = 0, excess = 0, interruptions = 0, duplicates = 0, denied = 0;
  let decision = 0, busyHours = 0, maxQueue = 0;
  for (let hour = 0; hour <= month; hour++) {
    // At an exact day boundary credit the delivery to the day ending then.
    const finishDay = Math.max(0, Math.ceil(hour / 24) - 1);
    for (let i = running.length - 1; i >= 0; i--) {
      const run = running[i]!;
      if (run.finish !== hour) continue;
      running.splice(i, 1);
      committed -= reserve;
      spent += run.cost;
      if (run.failed) {
        failures++;
        failedCost += run.cost;
        continue;
      }
      const job = run.job;
      // Deliberately attempt cross-account writes before and same-order replays after settlement.
      for (let n = 0; n < s.foreignAttempts; n++) {
        if (ledger.apply(active > 1 ? (job.buyer + 1) % active : -1, job) === 'denied') denied++;
      }
      if (ledger.apply(job.buyer, job) !== 'settled') throw new Error('Duplicate synthetic delivery.');
      for (let n = 0; n < s.duplicateNotices; n++) {
        if (ledger.apply(job.buyer, job) === 'duplicate') duplicates++;
      }
      earned += job.share;
      delivered++;
      if (run.finish > job.due) late++;
      daily[finishDay]!.delivered++;
      daily[finishDay]!.spendCents += s.deliveryCents;
      const payout = daily[finishDay + s.payoutDays];
      if (payout) payout.receivedCents += job.share;
    }
    if (hour === month) break;
    if (decision < s.videos && hour === Math.floor(month * decision / s.videos)) {
      const episode = decision++;
      const share = Math.floor(s.monthlyPriceCents / s.videos) + Number(episode < s.monthlyPriceCents % s.videos);
      for (let buyer = 0; buyer < active; buyer++) {
        const index = episode * active + buyer;
        const due = hour + s.deadlineDays * (urgent[index] ? 12 : 24);
        waiting.push({ buyer, episode, index, share, due });
      }
      waiting.sort((a, b) => b.due - a.due || b.index - a.index);
      maxQueue = Math.max(maxQueue, waiting.length);
    }
    if (hour < outage) continue;
    while (waiting.length && running.length < lanes) {
      const job = waiting.at(-1)!;
      // Estimate first cut only. Extra revisions or a restart can still make it late.
      if (hour + s.hours > Math.min(job.due, month)) {
        waiting.pop();
        declined++;
        continue;
      }
      if (spent + committed + reserve > s.budgetCents) {
        // Wait for unused reservations to release before turning away the rest.
        if (running.length) break;
        overBudget += waiting.length;
        waiting.length = 0;
        break;
      }
      waiting.pop();
      const fail = !!failed[job.index];
      const requested = !fail && revised[job.index] ? s.requestedRevisions : 0;
      const allowed = Math.min(s.revisionLimit, requested);
      const restart = restarted[job.index]!;
      const duration = s.hours + Math.ceil(allowed * s.hours / 4) + restart;
      const cost = base + allowed * revisionCost;
      interruptions += restart;
      revisions += allowed;
      excess += requested - allowed;
      reworkCost += allowed * revisionCost;
      busyHours += Math.min(duration, month - hour);
      committed += reserve;
      peak = Math.max(peak, spent + committed);
      daily[Math.floor(hour / 24)]!.spendCents += cost;
      running.push({ job, finish: hour + duration, failed: fail, cost });
    }
  }
  declined += waiting.length;
  // Charge all starts up front, including work still in progress at midnight.
  const pending = running.length;
  const generation = spent + running.reduce((sum, run) => sum + run.cost, 0);
  const withheld = ledger.remaining();
  if (withheld + earned !== booked || peak > s.budgetCents || generation > peak ||
    delivered + failures + declined + overBudget + pending !== demand) throw new Error('Simulation failed to reconcile.');
  const gross = earned - generation - delivered * s.deliveryCents;
  const contribution = gross - fees;
  const net = contribution - fixed;
  let cash = 0, gap = 0, receipts = 0;
  const days = daily.map(day => {
    cash -= day.spendCents;
    gap = Math.max(gap, -cash);
    cash += day.receivedCents;
    receipts += day.receivedCents;
    return { ...day, cashCents: cash };
  });
  return {
    active, lost, demand, delivered, late, failures, declined, overBudget, pending,
    retentionRate: (s.customers - lost) / s.customers, growthRate: (active - s.customers) / s.customers,
    complete: ledger.complete(), unserved: ledger.unserved(), ignoredPayments: ledger.ignoredPayments,
    revisions, excess, interruptions, duplicates, denied, outage, maxQueue,
    availableHours: lanes * (month - outage), busyHours, protectedHours: s.protectedWorkers * month,
    earnedCents: earned, bookedCents: booked, unearnedCents: withheld,
    generationCents: generation, peakAuthorisedCents: peak, pendingAuthorisedCents: committed,
    revisionCents: reworkCost, failureCents: failedCost, deliveryCents: delivered * s.deliveryCents,
    feesCents: fees, acquisitionCents: acquisition, grossCents: gross, contributionCents: contribution,
    netCents: net, workingCapitalCents: gap, outstandingCents: earned - receipts,
    grossMargin: earned ? gross / earned : null, contributionMargin: earned ? contribution / earned : null,
    breakEvenCustomers: contribution > 0 ? Math.ceil(fixed * active / contribution) : null,
    days,
  };
}

export type StudioProjection = ReturnType<typeof simulateStudio>;
