import type { BillingOrder, SeriesView, StudioSeries } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';
import { hint, secondary } from './studio-memory-fields.tsx';
import { orderField, ordersUrl } from './studio-orders.ts';
import { SeriesCalendar } from './studio-series-calendar.tsx';
import { SeriesLibrary } from './studio-series-library.tsx';
import { SeriesSettings } from './studio-series-profile.tsx';

const endpoint = ordersUrl + '/series';
type Edit = { kind: 'profile'; channel?: StudioSeries } | { kind: 'plan'; channel: StudioSeries; price: number };
type Change = { path?: string; body: object; message: string; created?: string };

function Planner({ orders, workspace, member }: { orders: BillingOrder[]; workspace: string; member: string }) {
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const [selected, setSelected] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const panel = useRef<HTMLDetailsElement>(null);
  const client = useQueryClient();
  const scoped = (area: string) => [area, workspace, member];
  const key = scoped('studio-series');
  const query = useQuery({
    queryKey: key, queryFn: () => request<SeriesView>('GET', endpoint), enabled: open,
    retry: false, refetchInterval: open ? 30_000 : false,
  });
  const view = query.data;
  const channels = view?.channels ?? [];
  const channel = channels.find(c => c.id === selected) ?? channels[0];
  const stale = edit?.channel && channels.find(c => c.id === edit.channel!.id)?.version !== edit.channel.version;
  const projects = new Map(orders.map(order => [order.id, order]));
  const top = () => requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'start' }));
  const write = useMutation({
    mutationFn: ({ path = '', body }: Change) => request<SeriesView>('POST', endpoint + path, body),
    retry: false, networkMode: 'always',
    onSuccess: async (data, change) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, data);
      if (change.created) {
        const created = data.channels.find(c => c.name === change.created && !channels.some(old => old.id === c.id));
        if (created) setSelected(created.id);
      }
      setEdit(null);
      top();
    },
    onSettled: () => Promise.all(['studio-series', 'billing-orders', 'studio-updates']
      .map(area => client.invalidateQueries({ queryKey: scoped(area) }))),
  });
  function begin(next: Edit | null) {
    write.reset();
    setEdit(next);
    top();
  }
  const control = channel ? '/' + encodeURIComponent(channel.id) + '/' : '';
  return (
    <details ref={panel} className="creator-card group min-w-0 scroll-mt-20 wrap-anywhere"
      onToggle={event => { setOpen(event.currentTarget.open); setVisited(true); }}>
      <summary className="flex min-h-16 list-none items-center gap-3 rounded-2xl p-4 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#daf2e9] text-[#086454]">
          <svg aria-hidden width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <rect x="3" y="5" width="18" height="16" rx="3" />
            <path d="M7 3v4m10-4v4M3 10h18m-14 4h3m4 0h3M7 17h3" />
          </svg>
        </span>
        <span className="min-w-0 grow">
          <strong className="block text-base font-semibold tracking-tight">Series planner</strong>
          <span className={hint}>{channel ? channel.name + ' · ' + channels.length + (channels.length === 1 ? ' channel' : ' channels')
            : 'Plan recurring episodes with a monthly limit'}</span>
        </span>
        <svg aria-hidden className="shrink-0 group-open:rotate-180" width="18" height="18" viewBox="0 0 18 18">
          <path d="m4 7 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" /></svg>
      </summary>
      {visited && <div className="min-w-0 space-y-4 border-t border-black/10 p-4 sm:p-6">
        {query.isError || query.isPaused ? <p role="alert" className="text-sm text-amber-950">
          The calendar could not refresh. Check your connection.{' '}
          <button type="button" className={secondary} onClick={() => void query.refetch()}>Refresh calendar</button>
        </p> : !view && <p role="status" className={hint}>Loading channels…</p>}
        {stale && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
          This channel changed while you were editing. Copy the changes you want to keep before reloading.{' '}
          <button className={secondary} type="button" onClick={() => begin(null)}>Discard edits and reload</button>
        </p>}
        {write.isSuccess && <p className="text-sm font-medium text-[#135649]" role="status">{write.variables.message}</p>}
        {view && <fieldset className="min-w-0 space-y-5" disabled={write.isPending || !!stale || query.isError || query.isPaused}>
          {!edit && channel && <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 grow text-sm font-semibold">Channel
              <select aria-label="Channel" className={orderField} value={channel.id}
                onChange={e => { write.reset(); setSelected(e.target.value); }}>
                {channels.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            {channels.length < 8 && <button type="button" className={secondary} onClick={() => begin({ kind: 'profile' })}>+ Add channel</button>}
          </div>}
          {edit?.kind === 'plan' ? (
            <SeriesCalendar channel={edit.channel} projects={projects} view={view} price={edit.price} cancel={() => begin(null)}
              approve={items => write.mutate({
                path: '/' + encodeURIComponent(edit.channel.id) + '/approve',
                body: { version: edit.channel.version, items, priceCents: edit.price, rights: true },
                message: 'Plan saved. Review each quote separately before production.',
              })} />
          ) : edit?.kind === 'profile' || !channel ? (
            <SeriesSettings channel={edit?.channel} view={view} projects={orders} cancel={channel ? () => begin(null) : undefined}
              save={profile => write.mutate({
                body: { ...(edit?.channel && { id: edit.channel.id }), version: edit?.channel?.version ?? 0, profile },
                created: edit?.channel ? undefined : profile.name, message: 'Channel saved.',
              })} />
          ) : (
            <SeriesLibrary key={channel.id} view={view} projects={projects} channel={channel}
              plan={() => view.priceCents && begin({ kind: 'plan', channel, price: view.priceCents })}
              edit={() => begin({ kind: 'profile', channel })}
              pause={() => write.mutate({ path: control + 'pause', body: { version: channel.version, paused: !channel.paused },
                message: channel.paused ? 'Quote preparation resumed.' : 'Quote preparation paused.' })}
              act={(action, slot) => write.mutate({ path: control + action, body: { version: channel.version, slotId: slot.id },
                message: action === 'skip' ? 'Episode skipped.' : 'Retry requested. Check the latest episode status.' })} />
          )}
        </fieldset>}
        {write.isPending && <p role="status" className={hint}>Saving…</p>}
        {write.isError && !stale && <p role="alert" className="text-sm text-red-800">{write.error.message}</p>}
      </div>}
    </details>
  );
}

export function SeriesPlanner({ orders }: { orders: BillingOrder[] }) {
  const { user, workspace } = useStudioSession();
  if (user?.role !== 'CLIENT' || workspace.kind !== 'customer' || !['sandbox', 'stripe_test'].includes(workspace.billing ?? '')) return null;
  return <Planner key={workspace.id + ':' + user.id} orders={orders.filter(o => o.memberId === user.id)} workspace={workspace.id} member={user.id} />;
}
