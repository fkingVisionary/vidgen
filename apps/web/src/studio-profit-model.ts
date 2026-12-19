import type { BillingOrder, OrderEconomics } from '@docengine/core';

export type Scope = 'all' | 'simulation' | 'production';
export type Group = 'outcome' | 'customer' | 'plan' | 'order';
const status = {
  DELIVERED: 'Delivered', CANCELLED: 'Cancelled', RESERVED: 'Open work', IN_PROGRESS: 'Open work',
  IN_REVIEW: 'Open work', REVISION_REQUESTED: 'Open work', REQUESTED: 'Briefs and quotes', QUOTED: 'Briefs and quotes',
};
const plans: Record<string, string> = {
  none: 'No monthly plan', active: 'Active', ending: 'Cancels at period end', canceled: 'Cancelled', past_due: 'Payment overdue',
};

function line(order: BillingOrder, costs: OrderEconomics) {
  const outcome = status[order.status];
  const operator = order.operatorCostCents ?? 0;
  const expense = costs.spentCents + costs.overheadCents + operator;
  const revenue = order.status === 'DELIVERED' ? order.totalCents ?? 0 : 0;
  const held = outcome === 'Open work' ? order.totalCents ?? 0 : 0;
  const exposure = expense + costs.pendingCents;
  const uncovered = outcome === 'Open work' ? Math.max(0, exposure - held) : 0;
  const tracked = Object.keys(costs.stages).length > 0;
  const started = !!order.startedAt || order.status === 'DELIVERED' || tracked || costs.pendingCents > 0;
  const suggested = costs.forecast?.suggestedCents;
  const price = order.priceCents;
  // Suggestions are gross, with the sample credit already allowed for in the quoted price.
  const advice = order.status !== 'QUOTED' || price === null || suggested === undefined ? null :
    suggested === null ? { amount: null } : suggested > price ? { amount: suggested } : null;
  return { order, costs, outcome, operator, expense, revenue, held, uncovered, tracked, started, advice };
}

export type ProfitLine = ReturnType<typeof line>;

export function totals(lines: ProfitLine[]) {
  const result = {
    orders: lines.length, delivered: 0, revenue: 0, expense: 0, pending: 0, held: 0, uncovered: 0,
    operator: 0, generation: 0, overhead: 0, cancelledExposure: 0, deliveredCost: 0, started: 0, tracked: 0,
    withForecast: 0, openExposure: 0, simulated: 0, pendingOrders: 0, supportMinutes: 0,
  };
  for (const l of lines) {
    result.revenue += l.revenue;
    result.expense += l.expense;
    result.pending += l.costs.pendingCents;
    result.held += l.held;
    result.uncovered += l.uncovered;
    result.operator += l.operator;
    result.generation += l.costs.spentCents;
    result.overhead += l.costs.overheadCents;
    result.supportMinutes += l.order.supportMinutes ?? 0;
    if (l.order.status === 'DELIVERED') {
      result.delivered++;
      result.deliveredCost += l.expense;
    }
    if (l.order.status === 'CANCELLED') result.cancelledExposure += l.expense + l.costs.pendingCents;
    if (l.outcome === 'Open work') result.openExposure += l.expense + l.costs.pendingCents;
    if (l.started) result.started++;
    if (l.tracked) result.tracked++;
    if (l.costs.forecast && l.tracked) result.withForecast++;
    if (l.costs.simulated) result.simulated++;
    if (l.costs.pendingCents > 0) result.pendingOrders++;
  }
  const contribution = result.revenue - result.expense;
  const deliveredMargin = result.revenue ? (result.revenue - result.deliveredCost) / result.revenue : null;
  return { ...result, contribution, atMaximum: contribution - result.pending, deliveredMargin };
}

export function profitLines(orders: BillingOrder[], scope: Scope) {
  return orders.flatMap(order => {
    const costs = order.ownerEconomics;
    if (!costs || (scope !== 'all' && costs.simulated !== (scope === 'simulation'))) return [];
    return [line(order, costs)];
  });
}

export function groups(lines: ProfitLine[], by: Group) {
  const buckets = new Map<string, { label: string; members: ProfitLine[] }>();
  for (const l of lines) {
    const key = by === 'outcome' ? l.outcome : by === 'plan' ? l.costs.subscription ?? 'unknown' :
      by === 'customer' ? l.order.memberId : l.order.id;
    const label = by === 'outcome' ? key : by === 'plan' ? plans[key] ?? 'Unknown plan' :
      by === 'customer' ? l.order.memberEmail : orderName(l.order);
    const group = buckets.get(key) ?? { label, members: [] };
    group.members.push(l);
    buckets.set(key, group);
  }
  return [...buckets.entries()].map(([key, group]) => ({
    key, label: group.label, members: group.members, ...totals(group.members),
  })).sort((a, b) => b.revenue - a.revenue || b.expense - a.expense || a.label.localeCompare(b.label));
}

export function orderName(order: BillingOrder) {
  return (order.kind === 'SAMPLE' ? 'Sample' : 'Episode') + ' · ' + order.id.slice(-8);
}

const stageNames = { research: 'Research', writing: 'Writing', voice: 'Voice', artwork: 'Artwork', review: 'Review', other: 'Other' };

// Only compare the same orders on both sides. Unsettled caps are not recorded spend.
export function compareStages(lines: ProfitLine[]) {
  const comparable = lines.filter(l => l.tracked && l.costs.forecast);
  return Object.entries(stageNames).map(([key, name]) => {
    const expected = comparable.reduce((sum, l) => sum + (l.costs.forecast?.stages[key] ?? 0), 0);
    const recorded = comparable.reduce((sum, l) => sum + (l.costs.stages[key] ?? 0), 0);
    return { key, name, expected, recorded, difference: recorded - expected };
  }).filter(row => row.expected || row.recorded);
}

type Period = {
  id: string; endsAt: string; customer: string; orders: number;
  revenue: number; expense: number; pending: number;
};

/** Keep fractional-cent remainders with top-ups or, for monthly-only orders, with the final period. */
export function subscriptionPeriods(lines: ProfitLine[]) {
  const periods = new Map<string, Period>();
  let unverified = 0;
  for (const l of lines) {
    if (l.order.status !== 'DELIVERED' || l.revenue <= 0) continue;
    const allocations = l.costs.periods;
    if (!allocations || allocations.some(a => a.fundedCents <= 0) ||
      allocations.reduce((n, a) => n + a.fundedCents, 0) > l.revenue) {
      unverified++;
      continue;
    }
    let remainder = l.expense;
    let outstanding = l.costs.pendingCents;
    let balance = l.revenue;
    for (const a of allocations) {
      balance -= a.fundedCents;
      const share = (total: number) => Number(BigInt(total) * BigInt(a.fundedCents) / BigInt(l.revenue));
      const cost = balance ? share(l.expense) : remainder;
      const pending = balance ? share(l.costs.pendingCents) : outstanding;
      const period = periods.get(a.id) ?? {
        id: a.id, endsAt: a.endsAt, customer: l.order.memberEmail, orders: 0, revenue: 0, expense: 0, pending: 0,
      };
      period.orders++;
      period.revenue += a.fundedCents;
      period.expense += cost;
      period.pending += pending;
      periods.set(a.id, period);
      remainder -= cost;
      outstanding -= pending;
    }
  }
  return {
    unverified,
    rows: [...periods.values()].map(p => ({ ...p, contribution: p.revenue - p.expense }))
      .sort((a, b) => b.endsAt.localeCompare(a.endsAt) || a.customer.localeCompare(b.customer)),
  };
}
