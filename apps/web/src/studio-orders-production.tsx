import type { BillingOrdersView } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { request } from './api.ts';
import { danger, primary, secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { ordersUrl, type OrderProduction } from './studio-orders.ts';

/** Pause immediately. Resuming can incur provider charges, so require an explicit second tap. */
export function AutomationControl({ owner, paused, intakeVersion }: { owner: boolean; paused?: boolean; intakeVersion?: number }) {
  const client = useQueryClient();
  const { user, workspace } = useStudioSession();
  const key = ['billing-orders', workspace.id, user?.id];
  const [confirm, setConfirm] = useState(false);
  const change = useMutation({
    mutationFn: (value: boolean) => request<{ paused: boolean }>('POST', ordersUrl + '/automation-pause',
      value ? { paused: true } : { paused: false, intakeVersion }),
    retry: false, networkMode: 'always',
    onSuccess: async (saved) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<BillingOrdersView>(key, (old) => old && { ...old, paused: saved.paused });
      setConfirm(false);
    },
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ['studio-health', workspace.id, user?.id] }),
      client.invalidateQueries({ queryKey: ['studio-schedule', workspace.id, user?.id] }),
    ]),
  });
  if (!owner || typeof paused !== 'boolean') return null;
  return (
    <section className={`space-y-3 rounded-xl border p-4 ${paused ? 'border-amber-200 bg-amber-50' : 'border-stone-200 bg-white'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold" role="status">
          <span aria-hidden className={`size-2 rounded-full ${paused ? 'bg-amber-600' : 'bg-emerald-600'}`} />
          {paused ? 'Order automation paused' : 'Order automation enabled'}
        </h2>
        <fieldset disabled={change.isPending} className="flex min-w-0 flex-wrap gap-2">
          {paused && confirm ? <>
            <button type="button" className={`${primary} min-h-11`} onClick={() => change.mutate(false)}>Confirm resume</button>
            <button type="button" className={`${secondary} min-h-11`} onClick={() => setConfirm(false)}>Back</button>
          </> : (
            <button type="button" className={`${paused ? primary : danger} min-h-11`} onClick={() => paused ? setConfirm(true) : change.mutate(true)}>
              {paused ? 'Resume automation' : 'Pause automation'}
            </button>
          )}
        </fieldset>
      </div>
      <p className="text-sm text-stone-700">
        {paused
          ? 'New automatic work and paid calls are blocked. Resuming lets queued orders use provider budgets again.'
          : 'Pausing blocks new automatic work and paid calls across this studio.'}
        {' '}Calls already sent may still incur charges.
      </p>
      {change.isPending && <p role="status" className="text-sm">Updating automation…</p>}
      {change.isError && <p role="alert" className="text-sm text-red-700">{change.error.message}</p>}
    </section>
  );
}

const steps = [
  ['QUEUED', 'Queue'],
  ['RUNNING', 'Make'],
  ['QA', 'Check'],
  ['REVIEW', 'Review'],
  ['DELIVERED', 'Final'],
] as const;

/** A milestone is an observed state. In particular, time in a queue is not a percentage of the render. */
function Progress({ state }: { state: OrderProduction['state'] }) {
  const current = steps.findIndex(([key]) => key === state);
  if (current === -1) return null;
  return (
    <ol className="grid grid-cols-5 gap-1" aria-label="Production steps">
      {steps.map(([key, label], index) => (
        <li key={key} aria-current={index === current ? 'step' : undefined}
          className="space-y-1 text-center text-[11px] text-stone-500 aria-[current=step]:font-semibold aria-[current=step]:text-stone-950 sm:text-xs">
          <span aria-hidden className={`block h-1 rounded-full ${index < current || state === 'DELIVERED' ? 'bg-emerald-600' : index === current ? 'bg-slate-900' : 'bg-stone-200'}`} />
          <span>{label}</span>
        </li>
      ))}
    </ol>
  );
}

function Amount({ label, cents }: { label: string; cents: number | null }) {
  return (
    <div>
      <dt className="text-xs text-stone-600">{label}</dt>
      <dd className="mt-1 text-sm font-semibold tabular-nums">{cents == null ? 'Unavailable' : formatCents(cents)}</dd>
    </div>
  );
}

function ProviderBudget({ production }: { production: OrderProduction }) {
  return (
    <section className="space-y-3 border-t border-stone-200 pt-3" aria-label="Provider budget">
      <h4 className="text-sm font-semibold">Provider costs · studio only</h4>
      {production.partExpense && <p className="text-sm">
        {production.partExpense.kind === 'narration' ? 'Narration timing' :
          production.partExpense.kind === 'artwork' ? 'Artwork revision' : 'Camera revision'} · {production.partExpense.seconds}s · {production.partExpense.pendingCents
          ? formatCents(production.partExpense.pendingCents) + ' pending'
          : formatCents(production.partExpense.spentCents) + ' simulated cost'}. Included in the totals below.
      </p>}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Amount label="Spent" cents={production.spentCents} />
        <Amount label="Reserved for providers" cents={production.pendingCents} />
        <Amount label="Order cap" cents={production.capCents} />
      </dl>
      <dl className="grid grid-cols-2 gap-3 border-t border-stone-200 pt-3">
        <Amount label="Studio spend + reservations this month (UTC)" cents={production.monthlyCents} />
        <Amount label="Monthly studio cap" cents={production.monthlyCapCents} />
      </dl>
      <p className="text-xs text-stone-600">These costs are separate from the client’s reserved credit.</p>
      {production.projectId && (
        <Link className="inline-flex min-h-11 items-center text-sm font-medium underline" to={`/projects/${encodeURIComponent(production.projectId)}`}>Open production project</Link>
      )}
    </section>
  );
}

export function OrderProgress({ production, owner }: { production: OrderProduction; owner: boolean }) {
  const held = production.state === 'HELD';
  return (
    <section className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-3 sm:p-4" aria-label="Automatic production">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Automatic production · v{production.version}</h3>
        {production.mode === 'rehearsal' && (
          <span className="rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950">Rehearsal · test only</span>
        )}
      </div>
      <Progress state={production.state} />
      <p role="status" className="text-sm leading-relaxed text-stone-700">{production.stage}</p>
      {production.retryAt && !held && ['QUEUED', 'RUNNING', 'QA'].includes(production.state) && (
        <p className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950">
          Recovery scheduled for {formatDate(production.retryAt)}. No action needed.
        </p>
      )}
      {owner && !!production.recoveryCount && <p className="text-xs text-stone-600">Automatic recoveries scheduled · {production.recoveryCount}</p>}
      {!production.retryAt && production.etaAt && Date.parse(production.etaAt) > Date.now() && ['QUEUED', 'RUNNING', 'QA'].includes(production.state) && (
        <div className="border-t border-stone-200 pt-3">
          <p className="text-sm font-medium">Estimated finish {formatDate(production.etaAt)}</p>
          <p className="mt-1 text-xs text-stone-600">Based on earlier production runs. Your quoted deadline is shown separately.</p>
        </div>
      )}
      {held && (
        <div className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-950">
          <p>{owner ? production.reason || 'Check the production project before retrying.' : 'The studio needs to check this order before production can continue.'}</p>
          {owner && (production.pendingCents ?? 0) > 0 && <p className="mt-1">New automatic spending is blocked until you review the outstanding provider reservations.</p>}
        </div>
      )}
      {owner && <ProviderBudget production={production} />}
    </section>
  );
}
