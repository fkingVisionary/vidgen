import { StudioSafety } from './studio-safety.tsx';
import type { StudioHealthView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from './api.ts';
import { primary, secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { spendPercent } from './studio-operations.ts';
import { ordersUrl } from './studio-orders.ts';

type PickOrder = { pick: (id: string) => void };
type Intake = StudioHealthView['intake'];
const card = 'min-w-0 rounded-2xl border border-stone-200 bg-white p-4 sm:p-5';
const help = 'text-xs leading-relaxed text-stone-600';
const summary = 'min-h-11 cursor-pointer py-3 text-sm font-semibold';
const plural = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');

function Budget({ capacity }: { capacity: NonNullable<StudioHealthView['capacity']> }) {
  const { usedCents, committedCents, freeCents, limitCents, activeOrders } = capacity;
  const allocated = usedCents + committedCents;
  const used = spendPercent(usedCents, limitCents);
  const total = spendPercent(allocated, limitCents);
  const items = [
    ['Used + pending', usedCents, 'bg-slate-800'],
    ['Committed', committedCents, 'bg-amber-500'],
    ['Available', freeCents, 'bg-emerald-500'],
  ] as const;
  return (
    <div className="space-y-2 rounded-xl bg-stone-50 p-3 sm:p-4">
      <h3 className="flex flex-wrap justify-between gap-1 text-sm font-semibold">
        <span>Monthly limit <span className="text-xs font-normal text-stone-600">· UTC</span></span>
        <span className="tabular-nums">{formatCents(limitCents)}</span>
      </h3>
      <svg aria-hidden viewBox="0 0 100 8" preserveAspectRatio="none" className="h-2 w-full rounded-full bg-stone-200">
        {limitCents > 0 && <>
          <rect width={used} height="8" className="fill-slate-800" />
          <rect x={used} width={total - used} height="8" className="fill-amber-500" />
          <rect x={total} width={100 - total} height="8" className="fill-emerald-500" />
        </>}
      </svg>
      <dl className="grid gap-1 sm:grid-cols-3 sm:gap-3">
        {items.map(([label, amount, colour]) => (
          <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-2 sm:block">
            <dt className="flex items-center gap-1.5 text-xs text-stone-700">
              <span aria-hidden className={'size-2 rounded-full ' + colour} />{label}
            </dt>
            <dd className="text-sm font-semibold tabular-nums sm:mt-1 sm:text-base">{formatCents(amount)}</dd>
          </div>
        ))}
      </dl>
      {allocated > limitCents && <p className="text-sm font-medium text-red-800">
        Usage and commitments exceed the limit by {formatCents(allocated - limitCents)}.
      </p>}
      <p className={help}>Pending calls count at their maximum.{activeOrders > 0 && <> Commitments cover {plural(activeOrders, 'active order')}.</>}</p>
    </div>
  );
}

function Finding({ orderId, message, urgent, pick }: PickOrder & { orderId: string | null; message: string; urgent?: boolean }) {
  const body = <span>{urgent && <strong className="text-red-800">Urgent · </strong>}{message}</span>;
  return (
    <li className="text-sm">
      {orderId ? (
        <button type="button" onClick={() => pick(orderId)}
          className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg py-2 text-left hover:bg-stone-50">
          {body}
          <span className="text-xs font-semibold text-emerald-800 underline underline-offset-2">View order {orderId.slice(0, 8)}</span>
        </button>
      ) : <p className="py-2">{body}</p>}
    </li>
  );
}

function Diagnostics({ data, pick }: { data: StudioHealthView } & PickOrder) {
  const { checks, audit, attentionCount, attention } = data;
  const blocked = checks.filter(c => c.state === 'blocked').length;
  const warnings = checks.filter(c => c.state === 'warning').length;
  const counts = [
    blocked && blocked + ' blocked', warnings && plural(warnings, 'warning'),
    audit.issueCount && plural(audit.issueCount, 'billing issue'),
  ].filter(Boolean);
  return (
    <div className="mt-3 divide-y divide-stone-200 border-t border-stone-200">
      {attentionCount > 0 && (
        <details>
          <summary className={summary}>
            Orders to review · {attentionCount}
            {attention.some(a => a.urgent) && <span className="ml-2 text-xs text-red-800">Urgent</span>}
          </summary>
          <ul className="divide-y divide-stone-100">
            {attention.map(item => <Finding key={item.orderId + item.code} {...item} pick={pick} />)}
          </ul>
          {attentionCount > attention.length && <p className={help + ' pb-2'}>Showing {attention.length} of {attentionCount}.</p>}
        </details>
      )}
      <details>
        <summary className={summary}>
          Studio checks · <span className={blocked || audit.issueCount ? 'text-red-800' : warnings ? 'text-amber-800' : 'text-emerald-800'}>
            {counts.join(' · ') || 'Passed'}
          </span>
        </summary>
        <dl className="space-y-2">
          {checks.map(({ label, state, message }) => (
            <div key={label}>
              <dt className="text-sm font-medium">{label} · {state === 'blocked' ? <span className="text-red-800">Blocked</span> :
                state === 'warning' ? <span className="text-amber-800">Warning</span> : <span className="text-emerald-800">OK</span>}</dt>
              <dd className={help}>{message}</dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-3 border-t border-stone-200 pt-3 text-sm font-medium">Billing review</h3>
        <p className={help}>Checked {plural(audit.checkedAccounts, 'account')} and {plural(audit.checkedOrders, 'order')}.</p>
        <ul className="divide-y divide-stone-100">
          {audit.issues.map((item, i) => <Finding key={item.code + i} {...item} pick={pick} />)}
        </ul>
        {audit.issueCount > audit.issues.length && <p className={help}>Showing {audit.issues.length} of {plural(audit.issueCount, 'issue')}.</p>}
      </details>
    </div>
  );
}

/** A refreshed version invalidates an earlier confirmation, even if intake has since returned to its old state. */
export function StudioHealth({ pick, automation }: PickOrder & { automation?: 'native' | 'rehearsal' }) {
  const { user, workspace } = useStudioSession();
  const enabled = user?.role === 'OWNER' && workspace.kind === 'customer' && (workspace.billing === 'sandbox' || workspace.billing === 'stripe_test');
  const client = useQueryClient();
  const key = ['studio-health', workspace.id, user?.id];
  const [confirmVersion, setConfirmVersion] = useState<number | null>(null);
  const health = useQuery({
    queryKey: key, queryFn: () => request<StudioHealthView>('GET', ordersUrl + '/health'),
    enabled, refetchInterval: 30_000, retry: false,
  });
  const change = useMutation({
    mutationFn: (input: Intake) => request<Intake>('POST', ordersUrl + '/intake', input),
    retry: false, networkMode: 'always',
    onMutate: () => setConfirmVersion(null),
    onSuccess: async intake => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<StudioHealthView>(key, old => old && old.intake.version < intake.version ? { ...old, intake } : old);
    },
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ['billing-orders', workspace.id, user?.id] }),
    ]),
  });
  if (!enabled) return null;
  const data = health.data;
  if (health.isError || health.isPaused) return (
    <section className={card + ' space-y-3'}>
      {automation && <StudioSafety pick={pick} />}
      <p role="alert" className="text-sm text-amber-900">Couldn’t verify intake or available budget. Refresh before making changes.</p>
      <button className={secondary + ' min-h-11'} type="button" disabled={health.isFetching} onClick={() => void health.refetch()}>Retry checks</button>
    </section>
  );
  if (!data) return <p role="status" className={help}>Checking studio capacity…</p>;
  const { intake: { closed, version }, slots, capacity, mode } = data;
  return (
    <section aria-label="Studio health" className={card}>
      {data.safety && <StudioSafety key={data.safety.activeId} status={data.safety} pick={pick} />}
      <div className={capacity ? 'grid items-start gap-3 md:grid-cols-[2fr_3fr] md:gap-6' : undefined}>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 aria-live="polite" className="flex items-center gap-2 font-semibold">
                <span aria-hidden className={'size-2 rounded-full ' + (closed ? 'bg-amber-500' : 'bg-emerald-600')} />
                Order intake {closed ? 'closed' : 'open'}
              </h2>
              <p className={help}>{slots.used} of {slots.limit} {slots.limit === 1 ? 'slot' : 'slots'} in use{slots.used >= slots.limit && ' · At capacity'}</p>
            </div>
            {!data.safety?.activeId && <fieldset disabled={change.isPending} className="flex min-w-0 flex-wrap gap-2">
              {closed && confirmVersion === version ? <>
                <button className={primary + ' min-h-11'} type="button" onClick={() => change.mutate({ closed: false, version })}>Confirm reopening</button>
                <button className={secondary + ' min-h-11'} type="button" onClick={() => setConfirmVersion(null)}>Back</button>
              </> : <button className={secondary + ' min-h-11'} type="button"
                onClick={() => closed ? setConfirmVersion(version) : change.mutate({ closed: true, version })}>
                {closed ? 'Reopen intake' : 'Close intake'}
              </button>}
            </fieldset>}
          </div>
          <p className={help}>Closing intake stops new briefs and quote acceptances. Existing orders stay active.</p>
          {change.isPending && <p className={help} role="status">Updating intake…</p>}
          {change.isError && <p role="alert" className="text-sm text-red-800">{change.error.message}</p>}
          {mode === 'native' ? <p className="rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-950">Native generation can incur real provider charges, even with test credit.</p> :
            <p className={help}>{mode === 'rehearsal' ? 'Rehearsal · Simulated generation costs only.' : 'Manual production · Order automation is off.'}</p>}
        </div>
        {capacity && <Budget capacity={capacity} />}
      </div>
      <Diagnostics data={data} pick={pick} />
      <div className="flex flex-wrap items-center justify-between gap-x-2 border-t border-stone-200">
        <p className={help}>Checked {formatDate(data.checkedAt)}</p>
        <button type="button" disabled={health.isFetching || change.isPending} onClick={() => void health.refetch()}
          className="min-h-11 text-xs font-semibold underline underline-offset-2 disabled:opacity-50">Refresh checks</button>
      </div>
    </section>
  );
}
