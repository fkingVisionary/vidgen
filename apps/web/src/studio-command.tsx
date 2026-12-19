import type { StudioCommandData } from '@docengine/core';
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { request } from './api.ts';
import { useAnchor } from './components/NextStep.tsx';
import { secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents as money } from './studio-billing.ts';
import { StudioGuard } from './studio-guard.tsx';
import { spendPercent } from './studio-operations.ts';
import { orderCard, productionLabels } from './studio-orders.ts';

type Report = { report: StudioCommandData };
const hint = 'text-xs leading-relaxed text-stone-600';
const heading = 'text-base font-semibold tracking-tight';
const action = 'inline-flex min-h-11 items-center font-semibold text-teal-800 underline underline-offset-4 hover:text-teal-950';
const warning = 'rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950';
const periods = [['today', 'Today'], ['week', 'This week'], ['month', 'This month']] as const;
const production = { off: 'Manual production', rehearsal: 'Simulated production costs', native: 'Native production can incur real costs' };
const stages = { ...productionLabels, MANUAL: 'Manual production', MISSING: 'Missing production record' };

// Use the report clock and time zone throughout, even on a travelling owner's phone.
function stamp(iso: string, timeZone: string) {
  return <time dateTime={iso}>{new Date(iso).toLocaleString('en-AU', {
    timeZone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })}</time>;
}

function Rows({ items }: { items: [string, ReactNode][] }) {
  return <dl className="space-y-2 tabular-nums">
    {items.map(([name, value]) => <div key={name} className="flex flex-wrap justify-between gap-x-2">
      <dt>{name}</dt><dd className="font-semibold">{value}</dd>
    </div>)}
  </dl>;
}

function Snapshot({ report: r }: Report) {
  const [period, setPeriod] = useState<keyof StudioCommandData['periods']>('today');
  const p = r.periods[period];
  const s = r.schedule;
  const figures = [
    ['Active customers', r.activeCustomers, '#customers'],
    ['Active subscriptions', r.activeSubscriptions, '#customers'],
    ['In production', s.activeOrders - s.held - s.awaitingReview, '#deliveries'],
    ['On hold', s.held, '#holds'],
    ['Free slots', s.freeSlots, '#capacity'],
    ['Budget left', r.budget ? money(r.budget.freeCents) : 'Unknown', '#budget'],
  ] as const;
  return <section className="rounded-2xl bg-slate-900 p-4 text-white sm:p-6" aria-label="Studio snapshot">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div role="group" aria-label="Revenue period" className="flex grow rounded-xl bg-slate-800 p-1 sm:grow-0">
        {periods.map(([key, label]) => <button type="button" key={key} onClick={() => setPeriod(key)} aria-pressed={period === key}
          className={'min-h-11 grow rounded-lg px-2 text-xs font-semibold sm:px-4 sm:text-sm ' +
            (period === key ? 'bg-white text-slate-900' : 'text-slate-200 hover:bg-slate-700')}>{label}</button>)}
      </div>
      <p className="text-xs text-slate-300">From {p.start} · {p.delivered} delivered · {p.cancelled} cancelled</p>
    </div>
    <dl aria-live="polite" className="mt-4 grid gap-3 tabular-nums min-[380px]:grid-cols-2">
      <div>
        <dt className="text-sm text-slate-300">Verified revenue</dt>
        <dd className="mt-1 text-xl font-semibold tracking-tight sm:text-3xl">{money(p.revenueCents)}</dd>
      </div>
      <div>
        <dt className="text-sm text-slate-300">Est. contribution</dt>
        <dd className={'mt-1 text-xl font-semibold tracking-tight sm:text-3xl ' + (p.contributionCents < 0 ? 'text-rose-200' : 'text-teal-200')}>
          {money(p.contributionCents)}
        </dd>
      </div>
    </dl>
    {p.unverified > 0 && <p className={warning + ' mt-3'}>
      {p.unverified === 1 ? '1 delivery has' : p.unverified + ' deliveries have'} incomplete settlement or cost records. <Link to="/billing" className="font-semibold underline">Check billing</Link>
    </p>}
    <details className="text-slate-200">
      <summary className="min-h-11 cursor-pointer py-3 text-xs font-semibold">Costs and coverage{p.pendingCents > 0 && ' · ' + money(p.pendingCents) + ' pending'}</summary>
      <div className="space-y-3 pb-4">
        <Rows items={[
          ['Delivered production', money(p.generationCents)], ['Cancelled production', money(p.cancellationCostCents)],
          ['Operator time', money(p.operatorCents)], ['Order overhead', money(p.overheadCents)], ['Pending maximum', money(p.pendingCents)],
        ]} />
        <p className="text-xs leading-relaxed text-slate-300">
          Revenue counts settled deliveries after credits. Contribution deducts recorded costs and pending maximums when orders close.
          It excludes open work, tax, marketing and general expenses. Refunds and chargebacks appear separately under Customers.
        </p>
      </div>
    </details>
    <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-slate-700 pt-3 sm:grid-cols-3 lg:grid-cols-6">
      {figures.map(([label, count, href]) => <Link key={label} to={href} className="group min-h-11 rounded-lg hover:bg-slate-800">
        <span className="block text-xs text-slate-300 group-hover:underline">{label} <span aria-hidden>↓</span></span>
        <span className={'text-base font-semibold tabular-nums ' + (href === '#holds' && s.held ? 'text-amber-200' : '')}>{count}</span>
      </Link>)}
    </div>
  </section>;
}

function Morning({ report: r }: Report) {
  const n = r.overnight;
  return <section className="rounded-2xl border border-teal-800/15 bg-teal-50 px-4 py-3 text-teal-950 sm:px-5">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 className={heading}>Morning summary</h2>
      <p className="text-xs">{stamp(n.from, r.timeZone)} – {stamp(n.to, r.timeZone)}</p>
    </div>
    <p className="mt-1 leading-relaxed tabular-nums">
      <strong>{n.delivered}</strong> delivered · <strong>{n.previews}</strong> previews ready · <strong>{n.holds}</strong> put on hold · <strong>{n.recoveries}</strong> retries scheduled
    </p>
  </section>;
}

function Budget({ report: { budget: b } }: Report) {
  const over = b && b.usedCents + b.committedCents - b.limitCents;
  return <section className={orderCard} id="budget">
    <h2 className={heading}>Generation budget · UTC month</h2>
    {!b ? <p className={warning}>Remaining budget unavailable. Check the spending limits on active orders before approving work.</p> : <>
      <p><strong className="text-2xl font-semibold tracking-tight tabular-nums">{money(b.freeCents)}</strong> left of {money(b.limitCents)}</p>
      <div aria-hidden className="flex h-2 overflow-hidden rounded-full bg-stone-100">
        <div className="shrink-0 bg-slate-800" style={{ width: spendPercent(b.usedCents, b.limitCents) + '%' }} />
        <div className="shrink-0 bg-amber-500" style={{ width: spendPercent(b.committedCents, b.limitCents) + '%' }} />
      </div>
      <Rows items={[['Used and pending', money(b.usedCents)], ['Committed to orders', money(b.committedCents)]]} />
      {over !== null && over > 0 && <p className={warning}>Used and committed costs exceed the monthly limit by {money(over)}.</p>}
      <p className={hint}>Pending calls count at their maximum. Each order also has its own spending limit.</p>
    </>}
  </section>;
}

function Capacity({ report: { schedule: s, productionPaused, timeZone } }: Report) {
  const rate = s.customerSlots ? 100 * s.activeOrders / s.customerSlots : null;
  return <section className={orderCard} id="capacity">
    <h2 className={heading}>Production capacity</h2>
    <p><strong className="text-2xl font-semibold tracking-tight tabular-nums">{s.freeSlots} free</strong> of {s.customerSlots} customer slots
      {rate !== null && ' · ' + Math.round(rate) + '% used'}</p>
    <div aria-hidden className="h-2 overflow-hidden rounded-full bg-stone-100">
      <div className={'h-full ' + (s.freeSlots ? 'bg-teal-700' : 'bg-amber-600')}
        style={{ width: spendPercent(s.activeOrders, s.customerSlots) + '%' }} />
    </div>
    <Rows items={[
      ['Reserved for own channels', s.reservedSlots], ['Queued, running or in QA', s.queueCount], ['Awaiting customer review', s.awaitingReview],
    ]} />
    {s.clearAt && !productionPaused && <p className={hint}>Estimated end of automatic work · {stamp(s.clearAt, timeZone)}</p>}
    <p className={hint}>Held, manual and review orders also use customer slots.</p>
  </section>;
}

type Order = StudioCommandData['upcoming'][number] | StudioCommandData['failures'][number];

function OrderLink({ order, children }: { order: Order; children: ReactNode }) {
  return <li>
    <Link to={'/orders?project=' + encodeURIComponent(order.orderId)}
      className="group flex min-h-11 items-center justify-between gap-3 rounded-lg py-3 hover:bg-stone-50">
      <div>
        <h3 className="font-semibold text-teal-800 group-hover:underline">
          {order.kind === 'SAMPLE' ? 'Sample' : 'Episode'} · {order.orderId.slice(0, 8)}
        </h3>
        {children}
      </div>
      <span aria-hidden className="shrink-0 text-xl text-teal-800">→</span>
    </Link>
  </li>;
}

function OrderList({ items, empty }: { items: ReactNode[]; empty: string }) {
  if (!items.length) return <p className={hint}>{empty}</p>;
  return <>
    <ul className="divide-y divide-stone-100">{items.slice(0, 4)}</ul>
    {items.length > 4 && <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Show {items.length - 4} more</summary>
      <ul className="divide-y divide-stone-100">{items.slice(4)}</ul>
    </details>}
    {items.length === 20 && <p className={hint}>Showing the first 20. Open Orders for the full list.</p>}
  </>;
}

function Orders({ report: r }: Report) {
  const { schedule: s, timeZone } = r;
  const predictions = new Map(s.queue.map(row => [row.orderId, row]));
  return <>
    <section className={orderCard} id="holds">
      <h2 className={heading}>Production holds · {s.held}</h2>
      <OrderList empty="No orders on hold." items={r.failures.map(o =>
        <OrderLink key={o.orderId} order={o}>
          <p className={hint}>Version {o.version} · Held {stamp(o.heldAt, timeZone)}</p>
        </OrderLink>)} />
      <Link className={action} to="/orders">Review client orders</Link>
    </section>
    <section className={orderCard} id="deliveries">
      <h2 className={heading}>Delivery deadlines</h2>
      <p className={hint}>Next previews due · {r.productionPaused ? 'Automatic forecasts paused' : s.atRisk + ' at risk in the automatic queue'}</p>
      <OrderList empty="No upcoming preview deadlines." items={r.upcoming.map(o => {
        const late = Date.parse(o.dueAt) <= Date.parse(r.asOf);
        const forecast = predictions.get(o.orderId);
        return <OrderLink key={o.orderId} order={o}>
          <p className={hint}>
            {stages[o.state]} · <span className={late ? 'font-semibold text-rose-800' : ''}>
              {late ? 'Overdue' : 'Due'} {stamp(o.dueAt, timeZone)}
            </span>
          </p>
          {forecast && !r.productionPaused && <p className={hint}>
            {forecast.atRisk && !late && <strong className="text-amber-800">At risk · </strong>}
            Estimated preview {stamp(forecast.previewAt, timeZone)}
          </p>}
        </OrderLink>;
      })} />
    </section>
  </>;
}

function Customers({ report: r }: Report) {
  const c = r.support;
  return <section className={orderCard} id="customers">
    <div className="flex flex-wrap items-center justify-between gap-x-4">
      <h2 className={heading}>Customers</h2>
      <Link className={action} to="/billing">Open billing</Link>
    </div>
    <div className="grid gap-5 lg:grid-cols-3">
      <Rows items={[
        ['Active accounts', r.activeCustomers], ['Active subscriptions', r.activeSubscriptions],
        ['Payments overdue', r.pastDue], ['Waitlisted applicants', r.waitlisted],
      ]} />
      <Rows items={[
        ['Open disputes', c.disputes], ['Rights complaints', c.rights], ['Refund requests', c.refundRequests],
      ]} />
      <Rows items={[
        ['Refunds this month', c.refunds + ' · ' + money(c.refundCents)], ['Chargebacks this month', c.chargebacks + ' · ' + money(c.chargebackCents)],
      ]} />
    </div>
    <p className={hint}>Active accounts include enabled customers without a purchase. Refunds and chargebacks reverse account credit.</p>
  </section>;
}

function CommandPage({ scope, storefront, billing }: { scope: string[]; storefront: boolean; billing: 'sandbox' | 'stripe_test' }) {
  const client = useQueryClient();
  const guardKey = ['studio-guard', ...scope];
  const fetchingGuard = useIsFetching({ queryKey: guardKey });
  const query = useQuery({
    queryKey: ['studio-command', ...scope], queryFn: () => request<StudioCommandData>('GET', '/api/billing/command'),
    refetchInterval: 60_000, retry: false, gcTime: 0,
  });
  const busy = query.isFetching || fetchingGuard > 0;
  function refresh() {
    void query.refetch();
    void client.invalidateQueries({ queryKey: guardKey });
  }

  // Keep intervention controls reachable during a reporting outage. Never present failed refreshes as current.
  const data = query.isSuccess && !query.isPaused ? query.data : null;
  const { hash } = useLocation();
  useAnchor(hash === '#actions' || (!!data && ['#customers', '#deliveries', '#holds', '#capacity', '#budget'].includes(hash)));
  return <div className="mx-auto max-w-5xl space-y-4 text-sm text-stone-900 wrap-anywhere">
    <header>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Command centre</h1>
        <button type="button" className={secondary + ' min-h-11'} disabled={busy} onClick={refresh}>{busy ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      <p className={hint}>{billing === 'sandbox' ? 'Sandbox' : 'Stripe test'} · Test revenue in USD{data && ' · ' + production[data.mode]}</p>
      {data && <p className={hint}>Updated {stamp(data.asOf, data.timeZone)} · {data.timeZone}</p>}
      <nav aria-label="Studio tools" className="flex flex-wrap gap-x-3 text-xs sm:gap-x-5 sm:text-sm">
        <Link className={action} to="#actions">Actions ↓</Link>
        <Link className={action} to="/orders">Orders</Link>
        <Link className={action} to="/billing">Billing</Link>
        {storefront && <Link className={action} to="/growth">Growth</Link>}
        <Link className={action} to="/economics">Economics</Link>
        <Link className={action} to="/audience">Audience insights</Link>
        <Link className={action} to="/readiness">Production readiness</Link>
        <Link className={action} to="/episode-qa">Episode QA</Link>
        <Link className={action} to="/benchmark">Benchmark</Link>
      </nav>
    </header>
    {(query.isError || query.isPaused) && <p role="alert" className={warning}>Couldn’t load the latest report. Refresh to try again.</p>}
    {query.isPending && !query.isPaused && <p role="status">Loading the latest report…</p>}
    {data && <>
      {(data.productionPaused || data.intakeClosed) && <p className={warning} role="status">
        {data.productionPaused && 'Automatic production is paused. '}{data.intakeClosed && 'Order intake is closed. '}
        <Link className="font-semibold underline" to="/orders">Review controls</Link>
      </p>}
      <Snapshot report={data} />
      <Morning report={data} />
    </>}
    <div className="rounded-2xl" id="actions"><StudioGuard /></div>
    {data && <>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Budget report={data} />
        <Capacity report={data} />
        <Orders report={data} />
      </div>
      <Customers report={data} />
    </>}
  </div>;
}

export function StudioCommand() {
  const { mode, workspace, user } = useStudioSession();
  if (mode !== 'accounts' || workspace.kind !== 'customer' || user?.role !== 'OWNER' ||
      (workspace.billing !== 'sandbox' && workspace.billing !== 'stripe_test')) return null;
  return <CommandPage key={JSON.stringify([workspace.id, user.id])} scope={[workspace.id, user.id]} billing={workspace.billing}
    storefront={workspace.billing === 'sandbox' && !!workspace.storefront} />;
}
