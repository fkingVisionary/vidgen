import type { GrowthBreakdown, GrowthFunnel, GrowthReport } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { request } from './api.ts';
import { secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents as money } from './studio-billing.ts';
import { AccessPanel, CampaignBuilder, StopContact, type Prospects } from './studio-growth-access.tsx';
import { decimalCents, orderCard, orderField } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const heading = 'text-base font-semibold tracking-tight';
const pages = ['Overview', 'Acquisition', 'Campaigns', 'Retention', 'Access'] as const;
const pct = (n: number | null) => n === null ? '—' : n.toFixed(1) + '%';
const ratio = (n: number, count: number) => pct(count ? 100 * n / count : null);
const dimensions = { campaign: 'Campaign', source: 'Source', referral: 'Referral', niche: 'Niche', segment: 'Audience' };

function Values({ rows }: { rows: [string, string | number][] }) {
  return <dl className="space-y-2 tabular-nums">
    {rows.map(([key, value]) => <div key={key} className="flex flex-wrap justify-between gap-x-3">
      <dt className="text-stone-600">{key}</dt><dd className="font-medium">{value}</dd>
    </div>)}
  </dl>;
}

function Bar({ label, detail, value, total }: { label: string; detail: string | number; value: number; total: number }) {
  return <div className="space-y-1.5">
    <p className="flex flex-wrap justify-between gap-x-2">
      <span>{label}</span><strong className="font-medium tabular-nums">{detail}</strong>
    </p>
    <div className="h-2 overflow-hidden rounded-full bg-stone-100" aria-hidden>
      <div className="h-full rounded-full bg-teal-700" style={{ width: (total ? Math.min(100, 100 * value / total) : 0) + '%' }} />
    </div>
  </div>;
}

function Capacity({ capacity: c, prevented30d: stops }: Pick<GrowthReport, 'capacity' | 'prevented30d'>) {
  const { budget } = c;
  const total = Object.values(stops).reduce((sum, value) => sum + value, 0);
  const held = c.committed + c.protected + c.recovery;
  const breakdown: [string, number, string][] = [
    ['Own channels', c.protected, 'bg-slate-700'], ['Recovery', c.recovery, 'bg-amber-600'],
    ['Memberships', c.committed, 'bg-sky-700'], ['Unavailable', Math.max(0, c.total - held - c.available), 'bg-stone-400'],
    ['Available', c.available, 'bg-teal-600'],
  ];
  return <section className={orderCard + ' lg:col-span-2'}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className={heading}>Monthly production capacity</h2>
      <p className="font-medium tabular-nums">{c.available} of {c.total} slots available · {c.waitlisted} plans waiting</p>
    </div>
    {c.total > 0 && <div aria-hidden className="flex h-3 gap-px overflow-hidden rounded-full bg-stone-100">
      {breakdown.filter(([, n]) => n > 0).map(([name, n, color]) =>
        <div className={color} key={name} style={{ flex: n }} />)}
    </div>}
    <dl className="flex flex-wrap gap-x-5 gap-y-2">
      {breakdown.map(([name, n, color]) => <div key={name} className="flex items-center gap-2">
        <span className={'size-2.5 rounded-full ' + color} aria-hidden /><dt>{name}</dt><dd className="font-semibold">{n}</dd>
      </div>)}
    </dl>
    {c.available === 1 && <p role="status">One slot remains. The smallest plan needs two, so new memberships are waitlisted.</p>}
    {held > c.total && <p role="alert" className="text-amber-900">Current commitments exceed the configured limit by {held - c.total} slots.</p>}
    <p className={hint}>One slot represents a standard episode. Membership commitments include scheduled upgrades. One-off orders and budget or pricing limits can make other slots unavailable.</p>
    <div className="grid gap-5 border-t border-stone-200 pt-4 md:grid-cols-2">
      <section className="min-w-0 space-y-3">
        <h3 className="font-semibold">Monthly production budget</h3>
        {budget ? <>
          <Values rows={[
            ['Sandbox cap', money(budget.limitCents)], ['Spent or pending', money(budget.usedCents)],
            ['Committed to open work', money(budget.committedCents)], ['Uncommitted', money(budget.freeCents)],
            ['Maximum per standard episode', c.ceilingCents === null ? 'Unavailable' : money(c.ceilingCents)],
          ]} />
          {c.ceilingCents !== null && Math.floor(budget.freeCents / c.ceilingCents) < c.committed &&
            <p role="alert" className="text-amber-900">The remaining budget cannot cover all membership slots at their maximum cost. Review commitments before renewal.</p>}
          <p className={hint}>Customer credit holds are separate. Uncommitted budget still needs to cover membership slots.</p>
        </> : <p role="alert">Production costs could not be verified. Review open work before accepting new plans.</p>}
      </section>
      <section className="min-w-0 space-y-3">
        <h3 className="font-semibold">Prevented renewals · {total} in 30 days</h3>
        <Values rows={[
          ['Spending limit', stops.budget], ['Production slots', stops.capacity], ['Changed terms', stops.terms],
          ['Account restrictions', stops.account], ['Studio stopped', stops.studio], ['Offer unavailable', stops.unavailable],
        ]} />
        <p className={hint}>These checks paused a plan without adding credit. Requested pauses, cancellations and payment declines are excluded. Customers must confirm before restarting.</p>
      </section>
    </div>
  </section>;
}

/** One paid month up front. Bound the estimate even when observed churn is zero.
 * Use subscriber acquisition assumptions, never the cost per one-off buyer. */
export function membershipValue(price: string, cost: string, acquisition: string, churn: string) {
  const fee = decimalCents(price), spend = decimalCents(cost), cac = decimalCents(acquisition), bps = decimalCents(churn);
  if (!fee || spend === null || cac === null || bps === null || bps > 10_000 || Math.max(fee, spend, cac) > 99_999_999) return null;
  let contribution = 0;
  let payback = null;
  for (let month = 1; month <= 24; month++) {
    contribution += (fee - spend) * (1 - bps / 10_000) ** (month - 1);
    if (Math.round(contribution) >= cac && payback === null) payback = month;
  }
  return { gross: Math.round(contribution), net: Math.round(contribution) - cac, payback };
}

function LifetimeEstimate({ churn }: { churn: number | null }) {
  const [input, setInput] = useState({ price: '', cost: '', acquisition: '', churn: churn?.toFixed(2) ?? '' });
  const fields = [
    ['price', 'Monthly price (USD)'], ['cost', 'Monthly production costs (USD)'],
    ['acquisition', 'Cost to acquire one subscriber (USD)'], ['churn', 'Monthly churn (%)'],
  ] as const;
  const result = membershipValue(input.price, input.cost, input.acquisition, input.churn);
  return <details className="rounded-2xl border border-stone-200 bg-white px-4 lg:col-span-2 sm:px-5">
    <summary className="min-h-11 cursor-pointer py-3 font-semibold">Estimate subscriber lifetime value · 24 months</summary>
    <div className="space-y-4 pb-4">
      <p className={hint}>Model one new subscriber who pays the first month and has the same chance of leaving after each payment. Churn starts at the observed 30-day rate when available. Enter costs including revisions. These assumptions stay on this page.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map(([key, label]) => <label className="block font-medium" key={key}>{label}
          <input className={orderField} inputMode="decimal" value={input[key]} onChange={e => setInput({ ...input, [key]: e.target.value })} />
        </label>)}
      </div>
      {result ? <Values rows={[
        ['Expected contribution', money(result.gross)], ['After acquisition', money(result.net)],
        ['Acquisition payback', result.payback === null ? 'Beyond this period' : 'Month ' + result.payback],
      ]} /> : <p className={hint}>Use a positive price, costs of zero or more and 0–100% churn. Enter up to two decimal places.</p>}
    </div>
  </details>;
}

function Overview({ report }: { report: GrowthReport }) {
  const { recurring: r, projections, cohorts, funnel: f } = report;
  const scale = Math.max(0, ...projections.flatMap(p => [p.costsCents, p.renewalsCents]));
  return <div className="grid gap-4 lg:grid-cols-2">
    <section className="min-w-0 space-y-5 rounded-2xl bg-slate-900 p-5 text-white sm:p-6">
      <div>
        <h2 className="font-medium text-teal-200">Monthly recurring revenue</h2>
        <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{money(r.mrrCents)}</p>
        <p className="mt-1 text-sm text-slate-300">{money(r.arrCents)} annualised · {r.active} active</p>
      </div>
      <dl className="grid grid-cols-2 gap-4 border-t border-white/20 pt-4 text-slate-300">
        {[['Ending or pausing', r.ending], ['Payment overdue', r.pastDue], ['Paused', r.paused], ['Cancelled', r.cancelled]].map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd className="text-lg font-semibold text-white tabular-nums">{value}</dd></div>)}
      </dl>
      <p className="text-xs leading-relaxed text-slate-300">Only active, renewing memberships count toward recurring revenue. One-time purchases and manual test credits are excluded.</p>
    </section>
    <section className={orderCard}>
      <h2 className={heading}>Delivery economics</h2>
      <Values rows={[
        ['Delivered revenue', money(f.revenueCents)], ['Contribution', money(f.contributionCents)],
        ['Average contribution per buyer', r.averageBuyerContributionCents === null ? '—' : money(r.averageBuyerContributionCents)],
        ['Credit reserved', money(r.outstandingCents)], ['Pending cost exposure', money(r.pendingCents)],
        ['Recorded costs in 30 days', money(r.costs30dCents)],
      ]} />
      <p className={hint}>Delivered revenue excludes deposits and holds. Contribution uses simulated costs before campaign spend. Use actual provider receipts to assess production margins.</p>
    </section>
    <Capacity capacity={report.capacity} prevented30d={report.prevented30d} />
    <section className={orderCard + ' lg:col-span-2'}>
      <h2 className={heading}>How much cash could we need?</h2>
      <div className="grid gap-5 md:grid-cols-3">
        {projections.map(p => <section key={p.days} className="space-y-3">
          <h3 className="font-semibold">Next {p.days} days</h3>
          <Bar label="Renewals" value={p.renewalsCents} total={scale} detail={money(p.renewalsCents)} />
          <Bar label="Costs" value={p.costsCents} total={scale} detail={money(p.costsCents)} />
          <p className={'rounded-lg px-3 py-2 ' + (p.cashGapCents > 0 ? 'bg-amber-50 text-amber-950' : 'bg-teal-50 text-teal-950')}>
            Peak shortfall <strong className="tabular-nums">{money(p.cashGapCents)}</strong>
          </p>
        </section>)}
      </div>
      <p className={hint}>Estimates use planned renewals, the last 30 days of costs and pending maximums. They exclude acquisition costs and new top-ups. Each period starts today.</p>
    </section>
    <section className={orderCard}>
      <h2 className={heading}>Member retention</h2>
      <Values rows={[
        ['Active 30 days ago', r.opening30d], ['No longer active', r.lost30d], ['30-day churn', pct(r.churnPercent)],
      ]} />
      <p className={hint}>Churn compares today’s membership status with the active subscribers at the start of the period. A dash means there was no starting group.</p>
    </section>
    <section className={orderCard}>
      <h2 className={heading}>Still active by start month</h2>
      {!cohorts.length && <p>Waiting for the first paid test membership.</p>}
      <div className="max-h-64 space-y-3 overflow-y-auto">
        {cohorts.map(c => <Bar key={c.month} label={c.month} value={c.retained} total={c.subscribers}
          detail={c.retained + ' of ' + c.subscribers + ' · ' + ratio(c.retained, c.subscribers)} />)}
      </div>
      <p className={hint}>Each group begins in the month of its first paid membership, in UTC.</p>
    </section>
    <LifetimeEstimate churn={r.churnPercent} />
  </div>;
}

function Conversions({ row, spending }: { row: GrowthFunnel; spending: boolean }) {
  const figures: [string, string | number][] = [
    ['Visit to registration', ratio(row.trackedRegistrations, row.visits)],
    ['Visit to paid delivery', ratio(row.trackedBuyers, row.visits)],
    ['Sample to episode', row.convertedSamples + ' of ' + row.samples + ' · ' + ratio(row.convertedSamples, row.samples)],
    ['Episode to membership', row.convertedEpisodes + ' of ' + row.episodes + ' · ' + ratio(row.convertedEpisodes, row.episodes)],
    ['Revenue', money(row.revenueCents)], ['Contribution', money(row.contributionCents)],
  ];
  if (spending) figures.push(['Recorded spend', money(row.spendCents)],
    ['Cost per buyer', row.cacCents === null ? '—' : money(row.cacCents)], ['Campaign return', pct(row.roiPercent)]);
  return <Values rows={figures} />;
}

function Acquisition({ report }: { report: GrowthReport }) {
  const [dimension, setDimension] = useState<GrowthBreakdown['dimension']>('campaign');
  const [term, setTerm] = useState('');
  const f = report.funnel;
  const rows = report.attribution.filter(r => r.dimension === dimension && r.label.toLowerCase().includes(term.trim().toLowerCase()))
    .sort((a, b) => b.contributionCents - a.contributionCents || b.visits - a.visits);
  const stages: [string, number][] = [
    ['Tracked visits', f.visits], ['Configured a channel', f.configured], ['Currently waitlisted', f.waitlisted],
    ['Registered', f.registrations], ['Paid buyers', f.buyers], ['Started a subscription', f.subscriptions],
  ];
  const scale = Math.max(...stages.map(([, value]) => value));
  return <div className="grid gap-4 md:grid-cols-2">
    <section className={orderCard}>
      <h2 className={heading}>Customer journey</h2>
      {stages.map(([label, value]) => <Bar key={label} value={value} total={scale} detail={value} label={label} />)}
      <p className={hint}>Distinct counts across all recorded activity. Invited clients can skip the public site or waitlist. Customers can order an episode without a sample.</p>
    </section>
    <section className={orderCard}>
      <h2 className={heading}>Conversion and return</h2>
      <Conversions row={f} spending />
      <p className={hint}>Visit rates exclude untracked registrations and purchases. Buyers have a paid delivery. Return compares contribution after campaign spend with recorded spend. Add spend under Campaigns. A dash indicates there is no basis for a rate.</p>
    </section>
    <section className={orderCard + ' md:col-span-2'}>
      <h2 className={heading}>Attribution</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block font-medium">Group by
          <select className={orderField} value={dimension} onChange={e => { setDimension(e.target.value as typeof dimension); setTerm(''); }}>
            {Object.entries(dimensions).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="block font-medium">Filter by {dimensions[dimension].toLowerCase()}
          <input type="search" className={orderField} value={term} onChange={e => setTerm(e.target.value)} />
        </label>
      </div>
      <p className={hint}>Sorted by contribution. Expand a group to review its conversions. Costs apply to whole campaigns only.</p>
      {!rows.length && <p>No matching activity.</p>}
      {rows.map(row => <details key={dimension + '/' + row.label} className="rounded-xl bg-stone-50 px-3">
        <summary className="min-h-11 cursor-pointer py-3">
          <strong>{row.label}</strong> · {row.visits} visits · {row.buyers} buyers · {money(row.contributionCents)} contribution
        </summary>
        <div className="grid gap-4 pb-4 md:grid-cols-2">
          <Values rows={[['Configured', row.configured], ['Waitlisted', row.waitlisted], ['Registered', row.registrations],
            ['New subscriptions', row.subscriptions], ['Registration to purchase', ratio(row.buyers, row.registrations)]]} />
          <Conversions row={row} spending={dimension === 'campaign'} />
        </div>
      </details>)}
    </section>
  </div>;
}

function Retention({ report, refresh }: { report: GrowthReport; refresh: () => Promise<unknown> }) {
  const [priority, setPriority] = useState('');
  const [search, setSearch] = useState('');
  const customers = report.customers.filter(c => (!priority || priority === c.priority) && c.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="grid items-start gap-4 lg:grid-cols-2">
    <section className={orderCard}>
      <h2 className={heading}>Customer health · {customers.length}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block font-medium">Customer
          <input className={orderField} type="search" value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <label className="block font-medium">Priority
          <select className={orderField} value={priority} onChange={e => setPriority(e.target.value)}>
            <option value="">All accounts</option><option value="review">Review needed</option>
            <option value="opportunity">Opportunity</option><option value="steady">Steady</option>
          </select>
        </label>
      </div>
      {!customers.length && <p>No matching accounts.</p>}
      {customers.map(c => <details key={c.memberId} className="border-t border-stone-200">
        <summary className="min-h-11 cursor-pointer py-3"><strong>{c.name}</strong> · {c.priority} · {money(c.contributionCents)}
          <span className={hint + ' block'}>{c.reason}</span>
        </summary>
        <p className="mb-3 rounded-lg bg-teal-50 p-3 text-teal-950">{c.action}</p>
        <Values rows={[
          ['Membership', [c.plan, c.status.replaceAll('_', ' ')].filter(Boolean).join(' · ')], ['Deliveries', c.deliveries],
          ['Last delivery', formatDate(c.lastDelivery)], ['Revenue', money(c.revenueCents)], ['Costs', money(c.costCents)],
          ['Pending exposure', money(c.pendingCents)],
        ]} />
        <Link to={'/billing?account=' + encodeURIComponent(c.memberId)} className="inline-flex min-h-11 items-center font-medium underline">Review account</Link>
      </details>)}
    </section>
    <section className={orderCard}>
      <h2 className={heading}>Follow-up drafts · {report.drafts.length}</h2>
      <p className={hint}>Generated for opted-in contacts only. No messages are sent. Refresh to check consent before reviewing a draft.</p>
      {!report.drafts.length && <p>No follow-ups are due.</p>}
      {report.drafts.map(d => <details className="rounded-xl bg-stone-50 px-3" key={d.id}>
        <summary className="min-h-11 cursor-pointer py-3"><strong>{d.subject}</strong>
          <span className={hint + ' block'}>{d.recipient} · {formatDate(d.dueAt)}</span>
        </summary>
        <p className="mb-2 text-xs font-medium">{d.trigger}</p>
        <p className="whitespace-pre-wrap">{d.body}</p>
        <StopContact id={d.id} refresh={refresh} />
      </details>)}
    </section>
  </div>;
}

function Dashboard({ scope, beta }: { scope: string[]; beta: boolean }) {
  const [tab, setTab] = useState<typeof pages[number]>('Overview');
  const report = useQuery({
    queryKey: ['studio-growth', ...scope], queryFn: () => request<GrowthReport>('GET', '/api/billing/growth'),
    retry: false, gcTime: 0, refetchInterval: 60_000,
  });
  const manage = tab === 'Campaigns' || tab === 'Access';
  const prospects = useQuery({
    queryKey: ['studio-prospects', ...scope], queryFn: () => request<Prospects>('GET', '/api/billing/prospects'),
    enabled: manage, retry: false, gcTime: 0,
  });
  const refresh = () => Promise.all([report.refetch(), manage && prospects.refetch()]);
  const current = manage ? prospects : report;
  const data = report.data;
  return <div className="mx-auto max-w-5xl space-y-5 text-sm text-stone-900 wrap-anywhere">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Growth</h1>
        <p className="mt-1 text-stone-600">{beta ? 'Private beta' : 'Open registration'} · Sandbox · Test USD only</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <p className={hint}>{data && !manage ? 'As of ' + formatDate(data.asOf) : ''}</p>
        <button type="button" className={secondary + ' min-h-11'} disabled={current.isFetching} onClick={() => void refresh()}>
          {current.isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
    </header>
    <nav className="flex flex-wrap gap-1 rounded-xl bg-stone-100 p-1" aria-label="Growth">
      {pages.map(page => <button type="button" key={page} aria-pressed={tab === page} onClick={() => setTab(page)}
        className={'min-h-11 grow rounded-lg px-3 font-medium ' + (tab === page ? 'bg-white text-stone-950 shadow-sm' : 'text-stone-600 hover:bg-white/60')}>
        {page}
      </button>)}
    </nav>
    {current.isError ? <p className={orderCard} role="alert">Couldn’t load current data. Refresh to try again.</p> :
      !current.data ? <p role="status">Loading {tab.toLowerCase()}…</p> : <>
        {tab === 'Overview' && data && <Overview report={data} />}
        {tab === 'Acquisition' && data && <Acquisition report={data} />}
        {tab === 'Retention' && data && <Retention report={data} refresh={refresh} />}
        {tab === 'Campaigns' && prospects.data && <CampaignBuilder campaigns={prospects.data.campaigns} refresh={refresh} />}
        {tab === 'Access' && prospects.data && <AccessPanel prospects={prospects.data} refresh={refresh} />}
      </>}
  </div>;
}

export function StudioGrowth() {
  const { workspace, user, mode } = useStudioSession();
  if (mode !== 'accounts' || user?.role !== 'OWNER' || workspace.kind !== 'customer' ||
      workspace.billing !== 'sandbox' || (workspace.storefront !== 'beta' && workspace.storefront !== 'open')) return null;
  return <Dashboard key={workspace.id + user.id} scope={[workspace.id, user.id]} beta={workspace.storefront === 'beta'} />;
}
