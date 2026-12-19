import type { GrowthBreakdown, GrowthDraft, GrowthFunnel, GrowthHealth, GrowthReport } from '@docengine/core';
import type { StudioPlan, StudioPlanEvent, StudioProspect } from '@docengine/database';

import { renewalBlock } from './studio-renewal.ts';

export const day = 86_400_000;
export type Visit = Pick<StudioProspect, 'id' | 'email' | 'memberId' | 'contact' | 'configuredAt' | 'appliedAt'
  | 'status' | 'source' | 'segment' | 'campaign' | 'niche' | 'referral' | 'updatedAt'>;
export type Membership = Pick<StudioPlan, 'memberId' | 'status' | 'priceCents' | 'periodEnd' | 'nextPriceCents' | 'tier' | 'updatedAt'>;
export type Event = Pick<StudioPlanEvent, 'memberId' | 'createdAt' | 'amountCents' | 'action'>;

export type Sale = {
  memberId: string; kind: string; status: string; deliveredAt: Date | null; expiresAt: Date | null;
  net: number; revisions: number; score: string | null; cost: number; recent: number; pending: number;
};
export type Account = {
  id: string; name: string; email: string; active: boolean; closing: boolean; closed: boolean;
  blocked: boolean; support: boolean; debt: boolean; creditExpiry: Date | null; monthlyFree: number;
};

type Input = {
  asOf: Date;
  campaigns: { id: string; costCents: number }[];
  visits: Visit[];
  accounts: Account[];
  sales: Sale[];
  plans: Membership[];
  events: Event[];
  outstandingCents: number;
  capacity: GrowthReport['capacity'];
};

function empty(): GrowthFunnel {
  return {
    visits: 0, configured: 0, waitlisted: 0, registrations: 0, buyers: 0, samples: 0, convertedSamples: 0,
    trackedRegistrations: 0, trackedBuyers: 0, episodes: 0, convertedEpisodes: 0, subscriptions: 0, revenueCents: 0, contributionCents: 0,
    spendCents: 0, cacCents: null, roiPercent: null,
  };
}

function acquisition(row: GrowthFunnel) {
  if (!row.spendCents) return;
  if (row.buyers) row.cacCents = Math.round(row.spendCents / row.buyers);
  row.roiPercent = Math.round(10_000 * (row.contributionCents - row.spendCents) / row.spendCents) / 100;
}

const dimensions = ['source', 'campaign', 'segment', 'referral', 'niche'] as const;
function attribution(campaigns: Input['campaigns']) {
  const funnel = empty();
  const groups = new Map<string, GrowthBreakdown>();
  function bucket(dimension: GrowthBreakdown['dimension'], label: string) {
    const key = dimension + '/' + label;
    if (!groups.has(key)) groups.set(key, { ...empty(), dimension, label });
    return groups.get(key)!;
  }
  // Spend is per campaign. Splitting it across other dimensions without
  // a breakdown would fabricate source, niche or referral acquisition costs.
  for (const campaign of campaigns) {
    funnel.spendCents += campaign.costCents;
    bucket('campaign', campaign.id).spendCents = campaign.costCents;
  }
  function add(v: Visit | undefined, sale?: ReturnType<typeof orders>, firstPlan?: Date) {
    const rows: GrowthFunnel[] = [funnel];
    for (const dim of dimensions) {
      const value = v?.[dim];
      if (dim === 'referral' && !value) continue;
      rows.push(bucket(dim, value || 'Unattributed'));
    }
    for (const row of rows) {
      if (v) {
        row.visits++;
        if (v.configuredAt) row.configured++;
        if (v.status === 'waitlisted') row.waitlisted++;
      }
      if (!sale) continue;
      row.registrations++;
      if (v) row.trackedRegistrations++;
      if (v && sale.revenue > 0) row.trackedBuyers++;
      row.revenueCents += sale.revenue;
      row.contributionCents += sale.revenue - sale.cost;
      if (sale.revenue > 0) row.buyers++;
      if (sale.sample) row.samples++;
      if (sale.episode) row.episodes++;
      if (sale.sample && sale.lastEpisode && sale.lastEpisode > sale.sample) row.convertedSamples++;
      if (firstPlan) {
        row.subscriptions++;
        if (sale.episode && firstPlan > sale.episode) row.convertedEpisodes++;
      }
    }
  }
  function finish() {
    const attribution = [...groups.values()].sort((a, b) => b.revenueCents - a.revenueCents || b.visits - a.visits || a.label.localeCompare(b.label));
    for (const row of [funnel, ...attribution]) acquisition(row);
    return { funnel, attribution };
  }
  return { add, finish };
}

function orders(sales: Sale[], now: number) {
  const delivered = sales.filter(s => s.status === 'DELIVERED').sort((a, b) => Number(a.deliveredAt) - Number(b.deliveredAt));
  const episodes = delivered.filter(s => s.kind === 'EPISODE');
  const paidSamples = delivered.filter(s => s.kind === 'SAMPLE' && s.net > 0);
  const latestQuote = sales.flatMap(s => s.status === 'QUOTED' && s.expiresAt && +s.expiresAt > now ? [s.expiresAt] : [])
    .sort((a, b) => +a - +b)[0];
  return {
    deliveries: delivered.length,
    revenue: delivered.reduce((sum, s) => sum + s.net, 0),
    cost: sales.reduce((sum, s) => sum + s.cost, 0),
    recent: sales.reduce((sum, s) => sum + s.recent, 0),
    pending: sales.reduce((sum, s) => sum + s.pending, 0),
    sample: paidSamples[0]?.deliveredAt,
    episode: episodes[0]?.deliveredAt,
    lastEpisode: episodes.at(-1)?.deliveredAt,
    last: delivered.at(-1)?.deliveredAt,
    ratings: delivered.filter(x => x.score !== null).slice(-2).map(x => Number(x.score)),
    revisions: delivered.slice(-3).reduce((sum, s) => sum + s.revisions, 0),
    quote: latestQuote,
    working: sales.some(s => !['DELIVERED', 'CANCELLED', 'QUOTED'].includes(s.status)),
  };
}

type Signal = Pick<GrowthHealth, 'priority' | 'reason' | 'action'> & {
  preview?: Omit<GrowthDraft, 'recipient' | 'id'>;
};

function review(reason: string, action: string): Signal { return { priority: 'review', reason, action }; }
function nudge(reason: string, action: string, due: number, subject: string, body: string): Signal {
  return { priority: 'opportunity', reason, action, preview: { trigger: reason, subject, body, dueAt: new Date(due).toISOString() } };
}

// Prioritise support over sales. Never put private briefs, cancellation notes,
// balance amounts, invitation tokens or stored feedback text into a draft.
function signal(account: Account, sale: ReturnType<typeof orders>, plan: Membership | undefined, now: number): Signal {
  if (!account.active || account.closing || account.blocked) return review('Account on hold', 'Resolve the account status before new work.');
  if (account.support) return review('Unresolved support request', 'Review the open case before offering new work.');
  if (account.debt) return review('Reversed payment', 'Reconcile the outstanding balance before a new reservation.');
  if (plan?.status === 'past_due') return {
    ...nudge('Renewal failed', 'Check the payment retry schedule.', +plan.updatedAt, 'Review your studio membership',
      'Your renewal needs attention. Open Billing to check your membership and retry options.'),
    priority: 'review',
  };
  if (plan?.status === 'active' && (!plan.periodEnd || +plan.periodEnd <= now)) {
    return review('Renewal awaiting reconciliation', 'Check the latest payment event before making an offer.');
  }
  const score = sale.ratings.at(-1);
  if (score !== undefined && (score < 4 || score < (sale.ratings[0] ?? score))) {
    return review('Low or declining rating', 'Check the last delivery and collect feedback.');
  }
  if (sale.revisions >= 3) return review('Repeated revisions', 'Review creative preferences and the last three deliveries.');
  if (sale.cost > sale.revenue && !sale.working) return review('Costs exceed delivered revenue', 'Review production cost and pricing before a new quote.');
  if (sale.quote && +sale.quote - now <= 2 * day) {
    return nudge('Quote expires soon', 'Review the upcoming quote expiry.', +sale.quote - 2 * day, 'Your studio quote is expiring',
      'A quote expires within two days. Open Projects to check the price and timing. No funds are held until you accept it.');
  }
  if (plan?.status === 'active' && account.creditExpiry && +account.creditExpiry - now <= 7 * day) {
    return nudge('Monthly credit expiring', 'Offer help planning the next episode.', +account.creditExpiry - 7 * day,
      'Plan your next episode', 'Some monthly credit expires within seven days. Check Billing for the exact date and balance, then review your series calendar.');
  }
  if (sale.quote || sale.working) return { priority: 'steady', reason: 'Open project', action: 'Track the current project.' };
  if (plan?.status === 'active' && plan.periodEnd && +plan.periodEnd - now <= 3 * day) {
    return nudge('Renewal approaching', 'Confirm the upcoming membership terms.', +plan.periodEnd - 3 * day,
      'Your membership renews soon', 'Review your renewal date, monthly credit and scheduled changes in Billing.');
  }
  if (plan?.status === 'active' && !account.monthlyFree && sale.lastEpisode) {
    return nudge('Monthly credit used', 'Compare plan sizes for next month.', +sale.lastEpisode,
      'Check next month’s production budget', 'Open Billing to compare available monthly credit options before scheduling more episodes.');
  }
  if (sale.last && now - +sale.last >= 30 * day && (!plan || plan.status === 'active')) {
    return nudge('No delivery in 30 days', 'Check whether the publishing schedule changed.', +sale.last + 30 * day,
      'How is your release schedule looking?', 'Review upcoming episodes in Projects. You can also check your plan or pause a membership from Billing.');
  }
  if (sale.episode && !plan) return nudge('Episode delivered', 'Compare monthly credit with individual orders.', +sale.episode,
    'Ready to plan the next episode?', 'Build a calendar in Projects and compare a monthly credit plan with individual orders in Billing.');
  if (sale.sample && !sale.episode && !plan) return nudge('Sample delivered', 'Explain sample credit on the first episode.', +sale.sample,
    'Turn your sample into a full episode', 'Request your first full episode in Projects. Your quote will show any eligible sample credit before you accept.');
  if (plan && ['ending', 'pausing'].includes(plan.status)) return review('Membership winding down', 'Check remaining work and respect the scheduled change.');
  return { priority: 'steady', reason: 'No urgent signals', action: 'No follow-up needed.' };
}

function byMember<T extends { memberId: string }>(values: T[]) {
  const rows = new Map<string, T[]>();
  for (const item of values) {
    const list = rows.get(item.memberId) ?? [];
    list.push(item);
    rows.set(item.memberId, list);
  }
  return rows;
}

function nextMonth(ms: number) {
  const date = new Date(ms);
  date.setUTCMonth(date.getUTCMonth() + 2, 0);
  date.setUTCDate(Math.min(new Date(ms).getUTCDate(), date.getUTCDate()));
  return +date;
}

// Model the pre-payment cash trough, not just costs minus receipts at period end.
// The outstanding authorisation maximum is included once at time zero.
function projections(now: number, plans: Membership[], costs30: number, pending: number): GrowthReport['projections'] {
  const payments: { at: number; amount: number }[] = [];
  for (const plan of plans) {
    if (!plan.periodEnd || +plan.periodEnd <= now) continue;
    for (let at = +plan.periodEnd; at <= now + 90 * day; at = nextMonth(at)) {
      payments.push({ at, amount: plan.nextPriceCents ?? plan.priceCents });
    }
  }
  payments.sort((a, b) => a.at - b.at);
  const cost = (time: number) => pending + Math.round(costs30 * ((time - now) / (30 * day)));
  return ([30, 60, 90] as const).map(days => {
    let renewalsCents = 0;
    let cashGapCents = pending;
    const end = now + days * day;
    for (const payment of payments) {
      if (payment.at > end) break;
      cashGapCents = Math.max(cashGapCents, cost(payment.at) - renewalsCents);
      renewalsCents += payment.amount;
    }
    const costsCents = cost(end);
    return { days, renewalsCents, costsCents, cashGapCents: Math.max(cashGapCents, costsCents - renewalsCents) };
  });
}

/** Compute draft previews from the same consent snapshot as the report. The
 * endpoint has no access to a mail transport, outbox or generation provider. */
export function growthReport(input: Input): GrowthReport {
  const { asOf, visits, accounts, campaigns } = input;
  const now = +asOf;
  const opening = now - 30 * day;
  const sources = attribution(campaigns);
  const members = new Map(accounts.map(a => [a.id, a]));
  const registered = new Set(accounts.map(a => a.email.toLowerCase()));
  const byAccount = new Map<string, Visit>();
  const sales = byMember(input.sales);
  const events = byMember(input.events);
  const plans = new Map(input.plans.map(p => [p.memberId, p]));
  const cohorts = new Map<string, GrowthReport['cohorts'][number]>();
  const active: Membership[] = [];
  const drafts: GrowthDraft[] = [];
  const customers: GrowthHealth[] = [];
  const seen = new Set<string>();
  let opening30d = 0, lost30d = 0, costs30dCents = 0, pendingCents = 0, buyerContribution = 0;

  // Never follow up with an address that has opted out via a duplicate lead.
  const excluded = new Set(visits.flatMap(v => !v.contact && v.email ? [v.email.toLowerCase()] : []));
  function preview(v: Visit, draft: Signal['preview']) {
    if (!draft || !v.contact || !v.email || v.status === 'archived') return;
    const email = v.email.toLowerCase();
    if (seen.has(email) || excluded.has(email)) return;
    seen.add(email);
    drafts.push({ id: v.id, recipient: email, ...draft });
  }
  for (const v of visits) {
    if (v.memberId && members.has(v.memberId)) {
      byAccount.set(v.memberId, v);
      continue;
    }
    sources.add(v);
    const due = +v.updatedAt + 2 * 3600_000;
    if (v.status === 'saved' && !v.memberId && v.email && !registered.has(v.email.toLowerCase()) && due <= now && now < +v.updatedAt + 7 * day) {
      preview(v, {
        dueAt: new Date(due).toISOString(), trigger: 'Unfinished setup', subject: 'Continue planning your channel',
        body: 'Visit the channel planner to review your sample price and finish setting up your channel.',
      });
    }
  }

  for (const account of accounts) {
    const visit = byAccount.get(account.id);
    const plan = plans.get(account.id);
    const sale = orders(sales.get(account.id) ?? [], now);
    const history = (events.get(account.id) ?? []).filter(e => !['topup', 'fail_next', 'restore'].includes(e.action))
      .sort((a, b) => +a.createdAt - +b.createdAt);
    const first = history.find(e => e.amountCents > 0)?.createdAt;
    const initial = history.findLast(e => +e.createdAt <= opening);
    const renewing = plan?.status === 'active' && !!plan.periodEnd && +plan.periodEnd > now && account.active
      && !account.blocked && !account.debt && !account.closing && !account.closed;
    if (renewing) active.push(plan);
    if (initial && ['start', 'renew', 'retry', 'resume', 'change'].includes(initial.action)) {
      opening30d++;
      if (!renewing) lost30d++;
    }
    if (first) {
      const month = first.toISOString().slice(0, 7);
      const cohort = cohorts.get(month) ?? { month, subscribers: 0, retained: 0 };
      cohort.subscribers++;
      if (renewing) cohort.retained++;
      cohorts.set(month, cohort);
    }
    sources.add(visit, sale, first);
    const contributionCents = sale.revenue - sale.cost;
    pendingCents += sale.pending;
    costs30dCents += sale.recent;
    if (sale.revenue > 0) buyerContribution += contributionCents;
    if (account.closed) continue;
    const { preview: message, ...action } = signal(account, sale, plan, now);
    customers.push({
      memberId: account.id, name: account.name, status: plan?.status ?? 'none', plan: plan?.tier ?? null,
      deliveries: sale.deliveries, revenueCents: sale.revenue, costCents: sale.cost, contributionCents,
      pendingCents: sale.pending, lastDelivery: sale.last?.toISOString() ?? null, ...action,
    });
    if (visit?.status === 'joined' && visit.email?.toLowerCase() === account.email.toLowerCase()) preview(visit, message);
  }
  const priority = { review: 0, opportunity: 1, steady: 2 };
  customers.sort((a, b) => priority[a.priority] - priority[b.priority] || a.name.localeCompare(b.name));
  drafts.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id));
  const { funnel, attribution: breakdown } = sources.finish();
  const prevented30d: GrowthReport['prevented30d'] = {
    account: 0, studio: 0, terms: 0, capacity: 0, budget: 0, unavailable: 0,
  };
  for (const event of input.events) {
    if (+event.createdAt < +asOf - 30 * day || event.createdAt > asOf) continue;
    const reason = renewalBlock(event.action);
    if (reason) prevented30d[reason]++;
  }
  const mrrCents = active.reduce((sum, plan) => sum + plan.priceCents, 0);
  const count = (...states: string[]) => input.plans.filter(p => states.includes(p.status)).length;
  return {
    asOf: asOf.toISOString(), prevented30d, capacity: input.capacity, funnel, attribution: breakdown, customers, drafts,
    recurring: {
      mrrCents, arrCents: mrrCents * 12, active: active.length, ending: count('ending', 'pausing'),
      pastDue: count('past_due'), paused: count('paused'), cancelled: count('canceled'),
      opening30d, lost30d, churnPercent: opening30d ? Math.round(10_000 * lost30d / opening30d) / 100 : null,
      averageBuyerContributionCents: funnel.buyers ? Math.round(buyerContribution / funnel.buyers) : null,
      outstandingCents: input.outstandingCents, pendingCents, costs30dCents,
    },
    projections: projections(now, active, costs30dCents, pendingCents),
    cohorts: [...cohorts.values()].sort((a, b) => b.month.localeCompare(a.month)),
  };
}
