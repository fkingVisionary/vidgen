import type { GuardAction, GuardAlert, GuardView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { request } from './api.ts';
import { danger, primary, secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { orderCard, orderField } from './studio-orders.ts';

const url = '/api/billing/command/guard';
const hint = 'text-xs leading-relaxed text-stone-600';
const action = secondary + ' min-h-11';
const link = 'inline-flex min-h-11 items-center font-semibold text-teal-800 underline underline-offset-2';
const summary = 'min-h-11 cursor-pointer py-3 font-semibold';
type Controls = { busy: boolean; save: (input: GuardAction, done?: () => void) => void };
type Episode = GuardView['episodes'][number];
const blankPlan = { title: '', due: '', minutes: '30' };
type Planner = { plan: typeof blankPlan; edit: (plan: typeof blankPlan) => void };
type Provider = Extract<GuardAction, { action: 'outage' }>['provider'];
const services: Record<Provider, string> = {
  image: 'Image generation', voice: 'Voice', language: 'Language model', storage: 'Storage', other: 'Other provider',
};

/** Convert the device clock to UTC once. Reject dates that roll over, including daylight-saving gaps. */
export function episodeDeadline(local: string, now: number): string | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) return null;
  const date = new Date(local);
  const delay = date.getTime() - now;
  if (!(delay > 0 && delay <= 365 * 86_400_000)) return null;
  const clock = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  return clock === local ? date.toISOString() : null;
}

function DeliveryDraft({ draft }: { draft: string }) {
  const [result, setResult] = useState('');
  return <details className="mt-2 rounded-lg bg-stone-50 px-3">
    <summary className={summary}>Delivery update · Draft only</summary>
    <textarea aria-label="Draft delivery update" className={orderField} value={draft} rows={4} readOnly onFocus={e => e.target.select()} />
    <div className="flex flex-wrap items-center gap-3 py-3">
      <button type="button" className={action} onClick={async () => {
        try { await navigator.clipboard.writeText(draft); setResult('Copied. Nothing was sent.'); }
        catch { setResult('Select the text and copy it manually.'); }
      }}>Copy draft</button>
      <span role="status" className={hint}>{result || 'Review before sharing. Nothing is sent automatically.'}</span>
    </div>
  </details>;
}

function Finding({ item, busy, save }: Controls & { item: GuardAlert }) {
  return <li className="min-w-0 py-3">
    <h3 className="font-semibold">
      {item.urgent && <span className="text-red-800">Urgent · </span>}{item.title}
    </h3>
    <p className="mt-1 text-stone-700">{item.detail}</p>
    {item.reason === 'DELIVERY' && item.draft && <DeliveryDraft key={item.draft} draft={item.draft} />}
    <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-1">
      {item.orderId
        ? <Link className={link} to={'/orders?project=' + encodeURIComponent(item.orderId)}>View order {item.orderId.slice(0, 8)}</Link>
        : item.reason === 'PERSONAL' ? <a className={link} href="#personal-plan">Check personal calendar</a>
        : <Link className={link} to={item.memberId ? '/billing?account=' + encodeURIComponent(item.memberId) : '/orders'}>
          {item.memberId ? 'Check customer billing' : 'Check order controls'}
        </Link>}
      {item.canReview && !item.reviewed && <button type="button" aria-label={'Mark reviewed · ' + item.title} className="min-h-11 font-medium underline underline-offset-2 disabled:opacity-40"
        disabled={busy} onClick={() => save({ action: 'review', key: item.key })}>Mark reviewed</button>}
    </div>
  </li>;
}

function Queue({ view, ...controls }: Controls & { view: GuardView }) {
  const [expanded, setExpanded] = useState(false);
  const pending = view.alerts.filter(item => !item.reviewed).sort((a, b) => Number(b.urgent) - Number(a.urgent));
  const reviewed = view.alerts.filter(item => item.reviewed);
  const show = (items: GuardAlert[]) => <ul className="divide-y divide-stone-200">
    {items.map(item => <Finding key={item.key} item={item} {...controls} />)}
  </ul>;
  return <div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="guard-heading" className="text-lg font-semibold tracking-tight">Action queue</h2>
      <span className={hint}>Checked {formatDate(view.asOf)} · Device time</span>
    </div>
    {view.stopId ? <p className="mt-2 rounded-lg bg-red-50 px-3 font-semibold text-red-900">
      Safety stop active · <Link className={link} to="/orders">Review in Orders</Link>
    </p> : view.paused && <p className="mt-2 font-semibold text-amber-900">Customer automation paused</p>}
    {pending.length ? <>
      <p className={hint}>{pending.length} current {pending.length === 1 ? 'alert' : 'alerts'}{pending.some(item => item.canReview) &&
        ' · Marking an alert reviewed only records your acknowledgement.'}</p>
      {show(expanded ? pending : pending.slice(0, 3))}
      {pending.length > 3 && <button type="button" className={link} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer alerts' : 'Show ' + (pending.length - 3) + ' more alerts'}
      </button>}
    </> : view.total <= view.alerts.length && <p className="mt-2 text-teal-800">No outstanding alerts.</p>}
    {!!reviewed.length && <details>
      <summary className={summary}>Reviewed · {reviewed.length}</summary>
      {show(reviewed)}
    </details>}
    {view.total > view.alerts.length && <p className={hint}>Showing {view.alerts.length} of {view.total} alerts. <Link className={link} to="/orders">Check orders</Link></p>}
  </div>;
}

function EpisodeRow({ episode, overdue, busy, save }: Controls & { episode: Episode; overdue: boolean }) {
  const [choice, setChoice] = useState<'finish' | 'remove'>();
  return <li className="py-3">
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <div>
        <h4 className="font-semibold">{episode.title} · {episode.minutes} min</h4>
        <p className={overdue ? 'text-xs font-medium text-red-800' : hint}>
          {overdue ? 'Overdue' : 'Due'} · <time dateTime={episode.dueAt}>{formatDate(episode.dueAt)}</time>
        </p>
      </div>
      {!choice && <div className="flex gap-4">
        <button type="button" aria-label={'Mark finished · ' + episode.title} className={link} disabled={busy} onClick={() => setChoice('finish')}>Mark finished</button>
        <button type="button" aria-label={'Remove · ' + episode.title} className="min-h-11 text-stone-700 underline" disabled={busy} onClick={() => setChoice('remove')}>Remove</button>
      </div>}
    </div>
    {choice && <div className="mt-2 space-y-2 rounded-lg bg-amber-50 p-3">
      <p>This removes the deadline from the calendar and may release extra capacity to customer orders.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary + ' min-h-11'} disabled={busy}
          onClick={() => save({ action: choice, id: episode.id }, () => setChoice(undefined))}>
          {choice === 'finish' ? 'Confirm finished' : 'Confirm removal'}
        </button>
        <button type="button" className={action} disabled={busy} onClick={() => setChoice(undefined)}>Cancel</button>
      </div>
    </div>}
  </li>;
}

function Calendar({ view, plan, edit, ...controls }: Controls & Planner & { view: GuardView }) {
  const [error, setError] = useState('');
  const episodes = [...view.episodes].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  const next = episodes[0];
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  function schedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = plan.title.trim();
    const dueAt = episodeDeadline(plan.due, Date.now());
    const minutes = Number(plan.minutes);
    if (!title || title.length > 80 || /\p{Cc}/u.test(title)) return setError('Give your episode a plain text title of up to 80 characters.');
    if (!dueAt) return setError('Choose a future deadline within 365 days, using a valid device time.');
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) return setError('Enter a whole number from 1 to 180 minutes.');
    setError('');
    controls.save({ action: 'schedule', title, dueAt, minutes }, () => edit(blankPlan));
  }
  return <details className="min-w-0 border-t border-stone-200">
    <summary className={summary}>Personal channel · {episodes.length} planned
      <span className="mt-1 block text-xs font-normal text-stone-600">{next
        ? next.title + ' · ' + formatDate(next.dueAt) : 'Add an episode deadline'}
        {' · '}{view.protectedSlots} {view.protectedSlots === 1 ? 'slot' : 'slots'} protected
      </span>
    </summary>
    <p id="personal-plan" className={hint}>Your base reservation is {view.reserved}. From 48 hours before a deadline until 24 hours after it,
      the studio can protect extra capacity without moving accepted orders. This calendar only plans time. It never starts generation or publishes an episode.</p>
    {!!episodes.length && <ul className="mt-2 max-h-80 divide-y divide-stone-200 overflow-auto">
      {episodes.map(episode => <EpisodeRow key={episode.id} episode={episode} overdue={Date.parse(episode.dueAt) < Date.parse(view.asOf)} {...controls} />)}
    </ul>}
    {episodes.length >= 52 ? <p className="py-3">Finish or remove an episode to add another deadline.</p> :
      <form className="my-3 space-y-3 rounded-xl bg-stone-50 p-3" onSubmit={schedule}>
        <div className="grid min-w-0 items-end gap-3 md:grid-cols-[minmax(0,1fr)_minmax(16rem,1fr)_7rem]">
          <label className="min-w-0 font-medium">Episode title
            <input className={orderField} type="text" name="title" required maxLength={80} disabled={controls.busy}
              value={plan.title} onChange={e => edit({ ...plan, title: e.target.value })} />
          </label>
          <label className="min-w-0 font-medium">Deadline · {zone}
            <input className={orderField + ' max-w-full appearance-none'} type="datetime-local" name="due" required disabled={controls.busy}
              value={plan.due} onChange={e => edit({ ...plan, due: e.target.value })} />
          </label>
          <label className="min-w-0 font-medium">Minutes
            <input className={orderField} type="number" inputMode="numeric" min={1} max={180} step={1} name="minutes" required disabled={controls.busy}
              value={plan.minutes} onChange={e => edit({ ...plan, minutes: e.target.value })} />
          </label>
        </div>
        {error && <p role="alert" className="text-red-800">{error}</p>}
        <button className={primary + ' min-h-11'} type="submit" disabled={controls.busy}>Add deadline</button>
      </form>}
  </details>;
}

function Outage({ busy, save }: Controls) {
  const [provider, setProvider] = useState<Provider | ''>('');
  const [confirm, setConfirm] = useState(false);
  return <details className="border-t border-stone-200" onToggle={event => {
    if (!event.currentTarget.open) setConfirm(false);
  }}>
    <summary className={summary}>Report a provider outage</summary>
    <div className="space-y-3 rounded-xl bg-red-50 p-3 text-red-950">
      <p>This safety stop closes intake and pauses new generation for <strong>all customer orders</strong>.
        Calls already sent may still cost money. Review the incident and reopen manually in Orders.</p>
      <label className="block font-medium">Unavailable service
        <select className={orderField} value={provider} disabled={busy}
          onChange={e => { setProvider(e.target.value as Provider | ''); setConfirm(false); }}>
          <option value="">Select service</option>
          {Object.entries(services).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {confirm && provider ? <>
        <p className="font-semibold">{services[provider]} outage · Stop all customer production?</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary + ' min-h-11'} disabled={busy}
            onClick={() => { setConfirm(false); save({ action: 'outage', provider }); }}>Confirm safety stop</button>
          <button type="button" className={action} disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      </> : <button type="button" className={danger + ' min-h-11'} disabled={!provider || busy} onClick={() => setConfirm(true)}>
        Review safety stop
      </button>}
    </div>
  </details>;
}

const saved = {
  finish: 'Episode marked finished.', remove: 'Deadline removed.', schedule: 'Episode added to your personal calendar.',
  outage: 'Safety stop recorded. Check Orders before reopening.', review: 'Review recorded.',
};

function OwnerQueue({ workspace, member }: { workspace: string; member: string }) {
  const client = useQueryClient();
  // A failed refresh hides the report. Keep unsaved planning fields only for this signed-in owner.
  const [plan, edit] = useState(blankPlan);
  const key = (area: string) => [area, workspace, member];
  const query = useQuery({
    queryKey: key('studio-guard'), queryFn: () => request<GuardView>('GET', url),
    retry: false, refetchInterval: 30_000, gcTime: 0,
  });
  const write = useMutation({
    mutationFn: (input: GuardAction) => request<{ saved: true }>('POST', url, input),
    retry: false, networkMode: 'always', gcTime: 0,
    onSettled: () => Promise.all(['studio-guard', 'studio-command', 'studio-health', 'billing-orders', 'studio-schedule']
      .map(area => client.invalidateQueries({ queryKey: key(area) }))),
  });
  const view = query.isError || query.isPaused ? undefined : query.data;
  const controls: Controls = {
    busy: write.isPending,
    save: (input, done) => {
      if (view && !write.isPending) write.mutate(input, { onSuccess: done });
    },
  };
  if (!view) return <section className={orderCard}>
    <h2 className="font-semibold">Action queue</h2>
    {query.isFetching ? <p role="status">Checking alerts and deadlines…</p> : <div>
      <p role="alert" className="text-red-800">Couldn’t verify the latest alerts or deadlines.</p>
      <button type="button" className={link} onClick={() => void query.refetch()}>Retry queue</button>
    </div>}
  </section>;
  return <section className={orderCard + ' text-sm wrap-anywhere'} aria-labelledby="guard-heading">
    <Queue view={view} {...controls} />
    <div>
      <Calendar view={view} plan={plan} edit={edit} {...controls} />
      {view.automation && !view.stopId && <Outage {...controls} />}
    </div>
    {write.isError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{write.error.message}</p>}
    {(write.isPending || write.isSuccess) && <p role="status" className="text-sm font-medium text-teal-800">
      {write.isPending ? 'Saving…' : saved[write.variables.action]}
    </p>}
  </section>;
}

export function StudioGuard() {
  const { mode, user, workspace } = useStudioSession();
  if (mode !== 'accounts' || user?.role !== 'OWNER' || workspace.kind !== 'customer' ||
      (workspace.billing !== 'sandbox' && workspace.billing !== 'stripe_test')) return null;
  return <OwnerQueue key={JSON.stringify([workspace.id, user.id])} workspace={workspace.id} member={user.id} />;
}
