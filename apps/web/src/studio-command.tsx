import type { StudioCommandData } from '@docengine/core';
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { request } from './api.ts';
import { useAnchor } from './components/NextStep.tsx';
import { useStudioSession } from './studio-account.tsx';
import { formatCents as money } from './studio-billing.ts';
import { StudioGuard } from './studio-guard.tsx';
import { spendPercent } from './studio-operations.ts';
import { productionLabels } from './studio-orders.ts';
import { StoryboardFrame } from './studio-reel-art.tsx';
import './studio-command.css';

type Report = { report: StudioCommandData };
const panel = 'command-panel';
const hint = 'command-note';
const heading = 'command-heading';
const action = 'command-link';
const warning = 'command-warning';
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
  return <dl className="command-rows">
    {items.map(([name, value]) => <div key={name} className="flex flex-wrap justify-between gap-x-2">
      <dt>{name}</dt><dd className="font-semibold">{value}</dd>
    </div>)}
  </dl>;
}

const symbols = {
  people: 'M4 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M6.5 7a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M17 4a3 3 0 0 1 0 6m0 3a5 5 0 0 1 4 5v2',
  card: 'M3 5h18v14H3zM3 10h18M7 15h3',
  film: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  pause: 'M2.5 12a9.5 9.5 0 1 0 19 0 9.5 9.5 0 1 0-19 0M10 9v6m4-6v6',
  slots: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7',
  wallet: 'M20 8H5a2 2 0 0 1 0-4h12v4M3 6v12a2 2 0 0 0 2 2h15V8M20 12h-5v4h5',
  refresh: 'M20 5v5h-5m-11 9v-5h5M4 9a8.5 8.5 0 0 1 16 1M4 14a8.5 8.5 0 0 0 16 1',
  sunrise: 'M2 17h20M6 21h12M6 17a6 6 0 0 1 12 0M12 3v4M3 7l3 3m15-3-3 3',
};

function Icon({ name }: { name: keyof typeof symbols }) {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={symbols[name]} /></svg>;
}

function Snapshot({ report: r }: Report) {
  const [period, setPeriod] = useState<keyof StudioCommandData['periods']>('today');
  const p = r.periods[period];
  const s = r.schedule;
  const figures = [
    ['people', 'Active customers', r.activeCustomers, '#customers'],
    ['card', 'Active subscriptions', r.activeSubscriptions, '#customers'],
    ['film', 'In production', s.activeOrders - s.held - s.awaitingReview, '#deliveries'],
    ['pause', 'On hold', s.held, '#holds'],
    ['slots', 'Free slots', s.freeSlots, '#capacity'],
    ['wallet', 'Budget left', r.budget ? money(r.budget.freeCents) : 'Unknown', '#budget'],
  ] as const;
  return <section className="command-snapshot" aria-label="Studio snapshot">
    <div className="command-period">
      <div role="group" aria-label="Revenue period">
        {periods.map(([key, label]) => <button type="button" key={key} onClick={() => setPeriod(key)}
          aria-pressed={period === key}>{label}</button>)}
      </div>
      <p className={hint}>From {p.start} · {p.delivered} delivered · {p.cancelled} cancelled</p>
    </div>
    <dl aria-live="polite" aria-atomic="true" className="command-revenue">
      <div>
        <dt>Verified revenue</dt>
        <dd>{money(p.revenueCents)}</dd>
      </div>
      <div>
        <dt>Est. contribution</dt>
        <dd className={p.contributionCents < 0 ? 'command-loss' : 'command-gain'}>{money(p.contributionCents)}</dd>
      </div>
    </dl>
    {p.unverified > 0 && <p className={warning + ' mt-3'}>
      {p.unverified === 1 ? '1 delivery has' : p.unverified + ' deliveries have'} incomplete settlement or cost records. <Link to="/billing" className="font-semibold underline">Check billing</Link>
    </p>}
    <details className="command-costs">
      <summary className={action}>Costs and coverage{p.pendingCents > 0 && ' · ' + money(p.pendingCents) + ' pending'}</summary>
      <div className="space-y-3 pb-4">
        <Rows items={[
          ['Delivered production', money(p.generationCents)], ['Cancelled production', money(p.cancellationCostCents)],
          ['Operator time', money(p.operatorCents)], ['Order overhead', money(p.overheadCents)], ['Pending maximum', money(p.pendingCents)],
        ]} />
        <p className={hint}>
          Revenue counts settled deliveries after credits. Contribution deducts recorded costs and pending maximums when orders close.
          It excludes open work, tax, marketing and general expenses. Refunds and chargebacks appear separately under Customers.
        </p>
      </div>
    </details>
    <div className="command-metrics">
      {figures.map(([icon, label, count, href]) => <Link key={label} to={href}>
        <Icon name={icon} />
        <span>{label}</span>
        <strong className={href === '#holds' && s.held ? 'command-attention' : undefined}>{count}</strong>
      </Link>)}
    </div>
  </section>;
}

function Morning({ report: r }: Report) {
  const n = r.overnight;
  return <section className="command-panel command-morning">
    <h2 className={heading}><Icon name="sunrise" />Morning summary</h2>
    <p className={hint}>{stamp(n.from, r.timeZone)} – {stamp(n.to, r.timeZone)}</p>
    <Rows items={[
      ['Delivered', n.delivered], ['Previews ready', n.previews], ['Put on hold', n.holds], ['Retries scheduled', n.recoveries],
    ]} />
  </section>;
}

function Budget({ report: { budget: b } }: Report) {
  const over = b && b.usedCents + b.committedCents - b.limitCents;
  return <section className={panel} id="budget">
    <h2 className={heading}>Generation budget · UTC month</h2>
    {!b ? <p className={warning}>Remaining budget unavailable. Check the spending limits on active orders before approving work.</p> : <>
      <p><strong className="command-balance">{money(b.freeCents)}</strong> left of {money(b.limitCents)}</p>
      <div aria-hidden className="command-meter">
        <div style={{ width: spendPercent(b.usedCents, b.limitCents) + '%' }} />
        <div className="command-committed" style={{ width: spendPercent(b.committedCents, b.limitCents) + '%' }} />
      </div>
      <Rows items={[['Used and pending', money(b.usedCents)], ['Committed to orders', money(b.committedCents)]]} />
      {over !== null && over > 0 && <p className={warning}>Used and committed costs exceed the monthly limit by {money(over)}.</p>}
      <p className={hint}>Pending calls count at their maximum. Each order also has its own spending limit.</p>
    </>}
  </section>;
}

function Capacity({ report: { schedule: s, productionPaused, timeZone } }: Report) {
  const rate = s.customerSlots ? 100 * s.activeOrders / s.customerSlots : null;
  return <section className={panel} id="capacity">
    <h2 className={heading}>Production capacity</h2>
    <p><strong className="command-balance">{s.freeSlots} free</strong> of {s.customerSlots} customer slots
      {rate !== null && ' · ' + Math.round(rate) + '% used'}</p>
    <div aria-hidden className="command-meter">
      <div className={s.freeSlots ? undefined : 'command-committed'}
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
      className="command-order">
      <div>
        <h3 className="font-semibold">
          {order.kind === 'SAMPLE' ? 'Sample' : 'Episode'} · {order.orderId.slice(0, 8)}
        </h3>
        {children}
      </div>
      <span aria-hidden className="shrink-0 text-xl">›</span>
    </Link>
  </li>;
}

function OrderList({ items, empty }: { items: ReactNode[]; empty: string }) {
  if (!items.length) return <p className={hint}>{empty}</p>;
  return <>
    <ul className="command-list">{items.slice(0, 4)}</ul>
    {items.length > 4 && <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Show {items.length - 4} more</summary>
      <ul className="command-list">{items.slice(4)}</ul>
    </details>}
    {items.length === 20 && <p className={hint}>Showing the first 20. Open Orders for the full list.</p>}
  </>;
}

function Orders({ report: r }: Report) {
  const { schedule: s, timeZone } = r;
  const predictions = new Map(s.queue.map(row => [row.orderId, row]));
  return <>
    <section className={panel} id="holds">
      <h2 className={heading}>Production holds · {s.held}</h2>
      <OrderList empty="No orders on hold." items={r.failures.map(o =>
        <OrderLink key={o.orderId} order={o}>
          <p className={hint}>Version {o.version} · Held {stamp(o.heldAt, timeZone)}</p>
        </OrderLink>)} />
      <Link className={action} to="/orders">Review client orders</Link>
    </section>
    <section className={panel} id="deliveries">
      <h2 className={heading}>Delivery deadlines</h2>
      <p className={hint}>Next previews due · {r.productionPaused ? 'Automatic forecasts paused' : s.atRisk + ' at risk in the automatic queue'}</p>
      <OrderList empty="No upcoming preview deadlines." items={r.upcoming.map(o => {
        const late = Date.parse(o.dueAt) <= Date.parse(r.asOf);
        const forecast = predictions.get(o.orderId);
        return <OrderLink key={o.orderId} order={o}>
          <p className={hint}>
            {stages[o.state]} · <span className={late ? 'command-loss font-semibold' : ''}>
              {late ? 'Overdue' : 'Due'} {stamp(o.dueAt, timeZone)}
            </span>
          </p>
          {forecast && !r.productionPaused && <p className={hint}>
            {forecast.atRisk && !late && <strong className="command-attention">At risk · </strong>}
            Estimated preview {stamp(forecast.previewAt, timeZone)}
          </p>}
        </OrderLink>;
      })} />
    </section>
  </>;
}

function Customers({ report: r, storefront }: Report & { storefront: boolean }) {
  const c = r.support;
  return <section className={panel} id="customers">
    <div className="flex flex-wrap items-center justify-between gap-x-4">
      <h2 className={heading}>Customers</h2>
      <div className="flex flex-wrap gap-x-4">
        {storefront && <Link className={action} to="/growth">Review growth</Link>}
        <Link className={action} to="/billing">Open billing</Link>
      </div>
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
  useAnchor(hash === '#actions' || hash === '#tools' || (!!data && ['#customers', '#deliveries', '#holds', '#capacity', '#budget'].includes(hash)));
  return <div className="studio-command">
    <header className="command-header">
      <div className="command-art"><StoryboardFrame scene="coast" /></div>
      <div className="command-title">
        <p>{billing === 'sandbox' ? 'Sandbox' : 'Stripe test'} · Test revenue in USD</p>
        <h1>Command centre</h1>
        {data && <p className={data.mode === 'native' ? 'command-attention' : undefined}>{production[data.mode]}</p>}
        <div className="command-shortcuts">
          <Link to="#actions">Actions</Link>
          <Link to="#tools">Studio tools</Link>
        </div>
      </div>
    </header>
    <div className="command-sync">
      {data && <p className={hint}>Updated {stamp(data.asOf, data.timeZone)} · {data.timeZone}</p>}
      <button type="button" disabled={busy} onClick={refresh}><Icon name="refresh" />{busy ? 'Refreshing…' : 'Refresh'}</button>
    </div>
    {(query.isError || query.isPaused) && <p role="alert" className={warning}>Couldn’t load the latest report. Refresh to try again.</p>}
    {query.isPending && !query.isPaused && <p role="status">Loading the latest report…</p>}
    {data && <>
      {(data.productionPaused || data.intakeClosed) && <p className={warning} role="status">
        {data.productionPaused && 'Automatic production is paused. '}{data.intakeClosed && 'Order intake is closed. '}
        <Link className="font-semibold underline" to="/orders">Review controls</Link>
      </p>}
      <Snapshot report={data} />
    </>}
    <div className={data ? 'command-overview' : undefined}>
      <div id="actions"><StudioGuard /></div>
      {data && <Morning report={data} />}
    </div>
    {data && <>
      <div className="command-stats">
        <Budget report={data} />
        <Capacity report={data} />
        <Orders report={data} />
      </div>
      <Customers report={data} storefront={storefront} />
    </>}
    <nav id="tools" aria-label="Studio tools" className={panel}>
      <h2 className={heading}>Studio tools</h2>
      <div className="command-tools">
        <Link to="/economics">Economics</Link>
        <Link to="/audience">Audience insights</Link>
        <Link to="/readiness">Production readiness</Link>
        <Link to="/episode-qa">Episode QA</Link>
        <Link to="/benchmark">Benchmark</Link>
      </div>
    </nav>
  </div>;
}

export function StudioCommand() {
  const { mode, workspace, user } = useStudioSession();
  if (mode !== 'accounts' || workspace.kind !== 'customer' || user?.role !== 'OWNER' ||
      (workspace.billing !== 'sandbox' && workspace.billing !== 'stripe_test')) return null;
  return <CommandPage key={JSON.stringify([workspace.id, user.id])} scope={[workspace.id, user.id]} billing={workspace.billing}
    storefront={workspace.billing === 'sandbox' && !!workspace.storefront} />;
}
