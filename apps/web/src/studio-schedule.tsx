import type { StudioScheduleView } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { request } from './api.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { reportTime } from './studio-operations.ts';
import { ordersUrl } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const states = { QUEUED: 'Queued', RUNNING: 'In production', QA: 'Checking media' };
const decisions = { slots: 'No open slot', deadline: 'Deadline at risk' };
const labels = { SAMPLE: 'Sample', EPISODE: 'Episode' };
type PickOrder = { pick: (id: string) => void };

function Queue({ data, pick }: PickOrder & { data: StudioScheduleView }) {
  return (
    <>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl bg-stone-50 p-3 text-sm sm:grid-cols-4">
        {[
          ['Open slots', data.freeSlots + ' of ' + data.customerSlots],
          ['Accepted orders', data.activeOrders],
          ['In review', data.awaitingReview],
          ['On hold', data.held],
        ].map(([label, value]) => <div key={label}>
          <dt className={hint}>{label}</dt><dd className="font-semibold tabular-nums">{value}</dd>
        </div>)}
      </dl>
      {!!data.reservedSlots && <p className={hint}>{data.reservedSlots} of {data.totalSlots} total slots reserved for your own work.</p>}
      {data.clearAt && <div>
        <p className="font-semibold">Queue expected to clear {formatDate(data.clearAt)}</p>
        <ol className="mt-2 divide-y divide-stone-100">
          {data.queue.map((order, index) => (
            <li key={order.orderId}>
              <button type="button" onClick={() => pick(order.orderId)}
                className="flex min-h-11 w-full items-start gap-3 rounded-lg py-2 text-left hover:bg-stone-50">
                <span aria-hidden className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-stone-100 text-xs font-medium">{index + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <span className="font-semibold text-emerald-800 underline underline-offset-2">{labels[order.kind]} {order.orderId.slice(0, 8)} · v{order.version}</span>
                    <span className={hint}>{states[order.state]}</span>
                  </span>
                  <span className="mt-1 block">Preview {formatDate(order.previewAt)}</span>
                  <span className={order.atRisk ? 'text-xs font-semibold text-red-800' : hint}>
                    {order.atRisk && 'At risk · '}Due {formatDate(order.dueAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
        {data.queueCount > data.queue.length && <p className={hint}>Showing the first {data.queue.length} of {data.queueCount} scheduled orders.</p>}
      </div>}
      {!!data.offers.length && <div className="space-y-2">
        <h3 className="font-semibold">If a new order starts today</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {data.offers.map(offer => (
            <div key={offer.kind} className="space-y-1 rounded-xl border border-stone-200 p-3">
              <div className="flex flex-wrap justify-between gap-1">
                <span className="font-medium">{labels[offer.kind]} · {reportTime(offer.targetSeconds * 1000)}</span>
                <span className={'text-xs font-semibold ' + (offer.constraint ? 'text-amber-800' : 'text-emerald-800')}>
                  {offer.constraint ? decisions[offer.constraint] : 'Fits schedule'}
                </span>
              </div>
              <p>Preview {formatDate(offer.previewAt)}</p>
              <p className={hint}>Due {formatDate(offer.dueAt)}</p>
              <p className={hint}>Production {reportTime(offer.serviceSeconds * 1000)} · {offer.source === 'fallback'
                ? 'Planning estimate' : '75th percentile of ' + offer.observations + ' similar runs'}</p>
            </div>
          ))}
        </div>
        <p className={hint}>Each estimate considers one new order, assuming workers stay available. It excludes holds and buyer review. Intake and spending limits apply separately.</p>
      </div>}
      {!data.queue.length && !data.offers.length && <p className={hint}>No automatic work scheduled.</p>}
    </>
  );
}

/** The parent limits this section to customer studio owners. */
export function ScheduleReport({ pick }: PickOrder) {
  const { workspace, user } = useStudioSession();
  const enabled = user?.role === 'OWNER' && workspace.kind === 'customer' && workspace.billing !== 'off' && !!workspace.billing;
  const query = useQuery({
    queryKey: ['studio-schedule', workspace.id, user?.id],
    queryFn: () => request<StudioScheduleView>('GET', ordersUrl + '/schedule'),
    enabled, retry: false, refetchInterval: 30_000,
  });
  if (!enabled) return null;
  const data = query.isError || query.isPaused ? undefined : query.data;
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">
        Production schedule
        {data && <span className={data.atRisk ? 'font-medium text-red-800' : 'font-normal text-stone-600'}>
          {' · '}{data.atRisk ? data.atRisk + ' at risk' : data.queueCount + ' scheduled'}
        </span>}
      </summary>
      <div className="space-y-3 pb-4">
        {data ? <Queue data={data} pick={pick} /> : query.isFetching ? <p role="status">Checking capacity…</p> :
          <p role="alert">Couldn’t verify the schedule.</p>}
        <div className="flex flex-wrap items-center justify-between gap-x-3 border-t border-stone-200">
          {data && <span className={hint}>As of {formatDate(data.asOf)} · Device time</span>}
          <button type="button" className="min-h-11 text-xs font-semibold underline" disabled={query.isFetching}
            onClick={() => void query.refetch()}>Refresh schedule</button>
        </div>
      </div>
    </details>
  );
}
