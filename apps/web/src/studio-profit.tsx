import type { BillingOrder } from '@docengine/core';
import { useState } from 'react';
import { useStudioSession } from './studio-account.tsx';
import { formatCents as money } from './studio-billing.ts';
import { orderCard, orderField, orderLabels } from './studio-orders.ts';
import { compareStages, groups, orderName, profitLines, subscriptionPeriods, totals, type Group, type ProfitLine, type Scope } from './studio-profit-model.ts';
import { formatDate } from './format.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const section = 'space-y-3 border-t border-stone-200 pt-4';
const tone = (cents: number) => cents < 0 ? 'text-red-700' : cents > 0 ? 'text-emerald-800' : 'text-stone-800';
const plural = (count: number) => count + (count === 1 ? ' order' : ' orders');
const margin = (rate: number | null) => rate === null ? '—' : (rate * 100).toFixed(1) + '%';

function Money({ label, value, signed = false }: { label: string; value: number; signed?: boolean }) {
  return <div className="min-w-0">
    <dt className={hint}>{label}</dt>
    <dd className={'font-semibold tabular-nums ' + (signed ? tone(value) : '')}>{money(value)}</dd>
  </div>;
}

function Advice({ lines }: { lines: ProfitLine[] }) {
  const review = lines.filter(l => l.advice);
  if (!review.length) return null;
  return (
    <section className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
      <h3 className="font-semibold">Review pricing · {review.length}</h3>
      <p className="text-xs">Use the saved forecast to revise the quote before acceptance. Suggested prices already allow for sample credit.</p>
      <ul className="max-h-64 divide-y divide-amber-200 overflow-y-auto">
        {review.map(({ order, advice }) => (
          <li className="py-3 last:pb-0" key={order.id}>
            <p className="text-xs">{orderName(order)} · {order.memberEmail}</p>
            <p className="mt-1 font-medium">
              {advice?.amount == null ? 'Reduce the scope. The margin target exceeds the quote limit.' :
                <>Raise {money(order.priceCents!)} to {money(advice.amount)} (+{money(advice.amount - order.priceCents!)}).</>}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function StageComparison({ lines }: { lines: ProfitLine[] }) {
  const stages = compareStages(lines);
  const scale = Math.max(1, ...stages.flatMap(s => [s.expected, s.recorded]));
  return (
    <div className="space-y-3">
      <p className={hint}>Generation only · {plural(totals(lines).withForecast)} with both recorded spend and a saved forecast. Costs include revisions. Pending charges and revision buffers are excluded.</p>
      {stages.some(s => s.key === 'other' && s.expected) && <p className={hint}>Other includes estimates without a stage breakdown. Check the combined cost before changing a stage budget.</p>}
      {!stages.length ? <p>No stage costs to compare yet.</p> : <>
        <div className="grid grid-cols-[1fr_1fr_1fr] gap-1 text-xs text-stone-600">
          <span>Stage</span><span className="text-right">Forecast</span><span className="text-right">Recorded</span>
        </div>
        {stages.map(s => (
          <div className="space-y-1.5" key={s.key}>
            <div className="grid grid-cols-3 gap-1 text-sm tabular-nums">
              <span className="font-medium">{s.name}</span>
              <span className="text-right text-stone-600">{money(s.expected)}</span>
              <span className={'text-right font-medium ' + (s.difference > 0 ? 'text-amber-800' : 'text-slate-800')}>{money(s.recorded)}</span>
            </div>
            <svg aria-hidden viewBox="0 0 100 10" preserveAspectRatio="none" className="h-2.5 w-full rounded-sm bg-stone-100">
              <rect width={100 * s.expected / scale} height="4" className="fill-stone-400" />
              <rect y="6" width={100 * s.recorded / scale} height="4" className={s.difference > 0 ? 'fill-amber-600' : 'fill-slate-800'} />
            </svg>
            {s.difference > 0 && <p className="text-right text-xs text-amber-800">{money(s.difference)} over forecast</p>}
          </div>
        ))}
      </>}
    </div>
  );
}

function Breakdown({ lines, by }: { lines: ProfitLine[]; by: Group }) {
  const rows = groups(lines, by);
  return (
    <div>
      {by === 'plan' && <p className={hint}>Grouped by the client’s current plan status. Orders may have used any combination of credits.</p>}
      <ul className="max-h-[34rem] divide-y divide-stone-100 overflow-y-auto">
        {rows.map(row => {
          const first = row.members[0]!;
          return (
            <li className="space-y-2 py-3" key={row.key}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h4 className="font-semibold">{row.label}</h4>
                <p className={hint}>{by === 'order' ? first.order.memberEmail + ' · ' + orderLabels[first.order.status] : plural(row.orders) + ' · ' + row.delivered + ' delivered'}</p>
              </div>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Money label="Revenue" value={row.revenue} />
                <Money label="Recorded costs" value={row.expense} />
                <Money label="Pending max." value={row.pending} />
                <Money label="Result at max." value={row.atMaximum} signed />
              </dl>
              <details>
                <summary className="min-h-9 cursor-pointer py-2 text-xs font-medium underline underline-offset-2">Cost details</summary>
                <div className="space-y-2 pt-1">
                  <p className={hint}>{money(row.generation)} generation · {money(row.overhead)} overhead · {money(row.operator)} operator · {row.supportMinutes} min support</p>
                  <p className={hint}>Recorded result {money(row.contribution)} · Delivered margin {margin(row.deliveredMargin)} · {row.tracked} of {row.started} started orders with generation records</p>
                  {by === 'order' && <p className={hint}>Order {first.order.id}{first.costs.simulated && ' · Simulation'}</p>}
                  {by === 'order' && first.costs.forecast && <p className={hint}>Saved estimate · {money(first.costs.forecast.generationCents)} generation + {money(first.costs.forecast.bufferCents)} revision buffer + {money(first.costs.forecast.overheadCents)} overhead and operator costs.</p>}
                  {row.withForecast > 0 && <StageComparison lines={row.members} />}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Periods({ lines }: { lines: ProfitLine[] }) {
  const { rows, unverified } = subscriptionPeriods(lines);
  return (
    <section className="space-y-3">
      <p className={hint}>Each period earns its share of delivered orders paid with that month’s credit. Costs follow the same proportion. Unused credit, top-ups, open holds and cash refunds are excluded.</p>
      {unverified > 0 && <p className="text-xs text-amber-800">Excluded {plural(unverified)} with unverified funding.</p>}
      {!rows.length && <p>No delivered orders funded with monthly credit yet.</p>}
      <ul className="max-h-[34rem] divide-y divide-stone-100 overflow-y-auto">
        {rows.map(p => (
          <li key={p.id} className="space-y-2 py-3">
            <h4 className="font-semibold">{p.customer}</h4>
            <p className={hint}>Period end · {formatDate(p.endsAt)} · {plural(p.orders)}</p>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Money label="Revenue share" value={p.revenue} />
              <Money label="Cost share" value={p.expense} />
              <Money label="Net contribution" value={p.contribution} signed />
              <Money label="Pending max." value={p.pending} />
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Dashboard({ orders }: { orders: BillingOrder[] }) {
  const [view, setView] = useState<Group | 'stage' | 'period'>('outcome');
  const [scope, setScope] = useState<Scope>('all');
  const available = orders.filter(o => o.ownerEconomics);
  const missing = orders.length - available.length;
  const simulations = available.filter(o => o.ownerEconomics?.simulated).length;
  const mixed = simulations > 0 && simulations < available.length;
  const lines = profitLines(available, mixed ? scope : 'all');
  const sum = totals(lines);
  const issues = lines.filter(row => row.advice).length;
  return (
    <details className={orderCard + ' group/profit text-sm'}>
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold tracking-tight">Order profitability</h2>
          <p className={hint}>{plural(sum.orders)} · {sum.simulated} simulated · {sum.pendingOrders} awaiting costs</p>
          {sum.tracked < sum.started && <p className="text-xs text-amber-800">Generation costs incomplete</p>}
          {issues > 0 && <p className="text-xs font-medium text-amber-800">Review {issues} {issues === 1 ? 'quote' : 'quotes'}</p>}
          {missing > 0 && <p className="text-xs text-amber-800">{plural(missing)} excluded until costs refresh.</p>}
        </div>
        <div className="flex items-center gap-3">
          <div>
            <p className={hint}>Recorded result</p>
            <p className={'text-xl font-semibold tabular-nums ' + tone(sum.contribution)}>{money(sum.contribution)}</p>
          </div>
          <svg aria-hidden viewBox="0 0 20 20" className="size-5 shrink-0 group-open/profit:rotate-180">
            <path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </summary>
      {mixed && <label className="block font-medium">Activity
        <select className={orderField} value={scope} onChange={e => setScope(e.target.value as Scope)}>
          <option value="all">All orders</option><option value="production">Exclude simulations</option><option value="simulation">Simulations only</option>
        </select>
      </label>}
      <div className={section}>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Money label="Delivered revenue" value={sum.revenue} />
          <Money label="Recorded costs" value={sum.expense} />
          <Money label="Pending max." value={sum.pending} />
          <Money label="Result at max." value={sum.atMaximum} signed />
        </dl>
        <p className={hint}>Revenue counts delivered orders after sample credits. Wallet deposits and reserved credit are excluded. The result deducts recorded costs across all orders, including ongoing and cancelled work.</p>
        <p className={hint}>{money(sum.generation)} generation · {money(sum.operator)} operator · {money(sum.overhead)} overhead at the current rate per started order</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 rounded-xl bg-stone-100 p-3">
            <h3 className="font-medium">Delivered margin · {margin(sum.deliveredMargin)}</h3>
            <p className={hint}>Based on recorded costs for delivered orders. Generation records cover {sum.tracked} of {sum.started} started orders.</p>
            {sum.tracked < sum.started && <p className="text-xs text-amber-800">Missing generation costs may overstate the result.</p>}
          </div>
          <div className="space-y-1 rounded-xl bg-stone-100 p-3">
            <h3 className="font-medium">Open work · {money(sum.held)} reserved</h3>
            <p className={hint}>Costs including pending maximums total {money(sum.openExposure)} on open work and {money(sum.cancelledExposure)} on cancelled orders.</p>
            {sum.uncovered > 0 && <p className="text-xs text-amber-800">{money(sum.uncovered)} exceeds the corresponding order holds.</p>}
          </div>
        </div>
        {sum.pending > 0 && <p className="text-xs text-amber-800">Unconfirmed costs could reach {money(sum.pending)}. The result at maximum deducts that full amount.</p>}
      </div>
      <Advice lines={lines} />
      <div className={section}>
        <label className="flex flex-wrap items-center justify-between gap-2 font-semibold">Breakdown
          <select className={orderField + ' sm:w-56'} value={view} onChange={e => setView(e.target.value as typeof view)}>
            <option value="outcome">Order status</option><option value="order">Order</option><option value="customer">Client</option>
            <option value="plan">Current subscription</option><option value="period">Subscription period</option>
            <option value="stage">Production stage</option>
          </select>
        </label>
        {view === 'period' ? <Periods lines={lines} /> : view === 'stage' ? <StageComparison lines={lines} /> : <Breakdown key={view} by={view} lines={lines} />}
      </div>
    </details>
  );
}

export function StudioProfit({ orders }: { orders: BillingOrder[] }) {
  const { user } = useStudioSession();
  if (user?.role !== 'OWNER' || !orders.length) return null;
  return <Dashboard orders={orders} />;
}
