import type { StudioDailyView, StudioReportDay } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { ordersUrl } from './studio-orders.ts';
import { ScheduleReport } from './studio-schedule.tsx';

const hint = 'text-xs leading-relaxed text-stone-600';
const printable = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
// The API returns studio-local calendar dates. Preserve those dates in every browser time zone.
const dayName = (day: StudioReportDay) => printable.format(new Date(day.date + 'T00:00:00Z')) + (day.partial ? ' · So far today' : '');

function Activity({ day }: { day: StudioReportDay }) {
  const service = [
    ['Accepted', day.accepted], ['Delivered', day.delivered], ['Cancelled', day.cancelled], ['Previews', day.previews],
    ['Changes requested', day.revisions], ['Recoveries scheduled', day.recoveries], ['Holds', day.holds],
    ['First previews on time', day.withDeadline ? day.onTime + ' of ' + day.withDeadline : 'No deadlines'],
  ] as const;
  const costs = [
    ['Verified sales', day.revenueCents], ['Production', day.generationCents], ['Cancelled work', day.cancellationCostCents],
    ['Pending charges', day.pendingCents], ['Operator', day.operatorCents], ['Overhead', day.overheadCents],
  ] as const;
  return (
    <>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl bg-stone-50 p-3 sm:grid-cols-4">
        {service.map(([label, value]) => <div key={label}>
          <dt className={hint}>{label}</dt>
          <dd className="mt-0.5 font-semibold tabular-nums">{value}</dd>
        </div>)}
      </dl>
      <p className="text-xs font-medium text-stone-700">Satisfaction · {day.averageScore == null || !day.ratings
        ? 'No ratings' : day.averageScore.toFixed(1) + ' / 5 from ' + day.ratings + (day.ratings === 1 ? ' rating' : ' ratings')}</p>
      <dl className="space-y-1.5 tabular-nums">
        {costs.map(([label, cents]) => <div key={label} className="flex flex-wrap justify-between gap-x-2">
          <dt>{label}</dt><dd>{formatCents(cents)}</dd>
        </div>)}
        <div className="flex flex-wrap justify-between gap-x-2 border-t border-stone-200 pt-2 font-semibold">
          <dt>Estimated contribution</dt>
          <dd className={day.contributionCents < 0 ? 'text-red-800' : 'text-emerald-800'}>{formatCents(day.contributionCents)}</dd>
        </div>
      </dl>
      {day.unverified > 0 && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-950">
        {day.unverified === 1 ? '1 order has' : day.unverified + ' orders have'} incomplete cost or settlement records. Review Billing before relying on these estimates.
      </p>}
      <p className={hint}>Sales use confirmed settlements after credits. Costs follow the day each order was delivered or cancelled. Pending charges count at their maximum. Reconciliation can change earlier estimates.</p>
    </>
  );
}

function DailyReport({ workspace, member }: { workspace: string; member: string }) {
  const [date, setDate] = useState('');
  const query = useQuery({
    queryKey: ['studio-daily', workspace, member],
    queryFn: () => request<StudioDailyView>('GET', ordersUrl + '/daily?days=30'),
    retry: false, refetchInterval: 120_000,
  });
  const data = query.isError || query.isPaused ? undefined : query.data;
  const days = data?.days ?? [];
  const day = days.find(item => item.date === date) ?? days.find(item => !item.partial) ?? days[0];
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">
        Daily report
        {day && <span className="font-normal text-stone-600"> · {dayName(day)} · {day.delivered} delivered</span>}
      </summary>
      <div className="space-y-3 pb-4">
        {data && day ? <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="min-w-0">
              <span className="mb-1 block text-xs font-medium">Report date · {data.timeZone}</span>
              <select className="min-h-11 max-w-full rounded-lg border border-stone-300 bg-white px-2 text-base"
                value={day.date} onChange={event => setDate(event.target.value)}>
                {days.map(item => <option value={item.date} key={item.date}>{dayName(item)}</option>)}
              </select>
            </label>
            <p className={hint}>{data.mode === 'rehearsal' ? 'Rehearsal · All amounts simulated' :
              data.mode === 'native' ? 'Test sales · Actual provider charges possible' : 'Test sales · Manual production'}</p>
          </div>
          <Activity day={day} />
        </> : query.isFetching ? <p role="status">Checking daily totals…</p> :
          <p role="alert">Couldn’t load the daily report.</p>}
        <button type="button" className="min-h-11 text-xs font-semibold underline" disabled={query.isFetching}
          onClick={() => void query.refetch()}>Refresh daily report</button>
      </div>
    </details>
  );
}

export function OwnerReports({ pick }: { pick: (id: string) => void }) {
  const { workspace, user } = useStudioSession();
  if (user?.role !== 'OWNER' || workspace.kind !== 'customer' || !workspace.billing || workspace.billing === 'off') return null;
  return (
    <section aria-label="Scheduling and daily reports" className="min-w-0 divide-y divide-stone-200 rounded-2xl border border-stone-200 bg-white px-4 sm:px-5">
      <ScheduleReport pick={pick} />
      <DailyReport key={workspace.id + user.id} workspace={workspace.id} member={user.id} />
    </section>
  );
}
