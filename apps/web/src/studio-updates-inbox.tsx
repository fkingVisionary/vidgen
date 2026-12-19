import type { StudioUpdatesView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { request } from './api.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { ordersUrl } from './studio-orders.ts';
import { alertKey, setProjectAlerts, useProjectAlerts, useProjectAlertSetting } from './studio-updates-alerts.ts';

const endpoint = ordersUrl + '/updates';
const action = 'inline-flex min-h-11 items-center text-sm font-semibold text-[#087867] underline-offset-4 hover:underline disabled:opacity-50';

function Inbox({ member, workspace }: { member: string; workspace: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const client = useQueryClient();
  const queryKey = ['studio-updates', workspace, member];
  const key = alertKey(workspace, member);
  const setting = useProjectAlertSetting(key);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const query = useQuery({
    queryKey, queryFn: () => request<StudioUpdatesView>('GET', endpoint),
    refetchInterval: 30_000, refetchIntervalInBackground: setting === 'on', retry: false,
  });
  const data = query.isError || query.isPaused ? undefined : query.data;
  useProjectAlerts(key, setting === 'on' ? data : undefined);
  const mark = useMutation({
    mutationFn: (through: string) => request<{ seenAt: string }>('POST', endpoint + '/seen', { through }),
    retry: false, networkMode: 'always',
    // Re-read the account instead of clearing locally. A new update could arrive during acknowledgement.
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });
  async function toggle() {
    if (!data || busy) return;
    setBusy(true);
    setNote('');
    try {
      if (!await setProjectAlerts(key, data, setting !== 'on')) setNote('Permission was declined. Your updates are still available here.');
    } catch {
      setNote('Couldn’t change alerts. Check your browser permissions.');
    } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-label={data?.unread ? 'Updates, ' + data.unread + ' unread' : 'Updates'}
        className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-slate-600 hover:text-slate-900"
        onClick={() => {
          dialog.current?.showModal();
          void query.refetch();
        }}>
        Updates
        {data && data.unread > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#087867] px-1.5 text-[11px] font-semibold tabular-nums text-white">
          {data.unread > 99 ? '99+' : data.unread}
        </span>}
      </button>
      <dialog ref={dialog} aria-label="Project updates"
        className="m-auto max-h-[85dvh] w-[min(93vw,29rem)] max-w-none overflow-y-auto overscroll-contain rounded-2xl border border-black/10 bg-white text-[#13253a] shadow-xl backdrop:bg-[#13253a]/40">
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-stone-100 bg-white px-4 py-1">
          <h2 className="text-lg font-semibold tracking-tight">Project updates</h2>
          <button type="button" className={action} onClick={() => dialog.current?.close()}>Close</button>
        </header>
        {!data ? <div className="p-4">
          {query.isFetching ? <p role="status">Checking for updates…</p> : <>
            <p role="alert">Couldn’t load your updates.</p>
            <button type="button" className={action} onClick={() => void query.refetch()}>Try again</button>
          </>}
        </div> : <div className="px-4 pb-3">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <span role="status" className="py-3 text-sm">{data.unread > 0 ? data.unread + ' unread' : 'All caught up'}</span>
            {data.unread > 0 && <button type="button" className={action} disabled={mark.isPending}
              onClick={() => mark.mutate(data.asOf)}>{mark.isPending ? 'Updating…' : 'Mark all as read'}</button>}
          </div>
          {mark.isError && <p role="alert" className="text-sm text-red-800">Couldn’t update your read status. Please try again.</p>}
          <div className="mb-2 rounded-xl bg-[#eff6f3] px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <h3 className="text-sm font-semibold">Device alerts</h3>
              {setting !== 'blocked' && setting !== 'unavailable' &&
                <button type="button" role="switch" aria-checked={setting === 'on'} aria-label="Device alerts"
                  className={action} disabled={busy} onClick={() => void toggle()}>
                  {setting === 'on' ? 'Turn off' : 'Turn on'}
                </button>}
            </div>
            <p className="text-xs leading-relaxed text-slate-600" role="status">{note ||
              (setting === 'blocked' ? 'Your browser has blocked notifications. You can still read updates here.' :
                setting === 'unavailable' ? 'This browser supports in-app updates only.' :
                setting === 'error' ? 'Couldn’t show an alert. Check device permissions and try again.' :
                'Get a private alert while your browser keeps this studio running. No project details appear on your lock screen.')}</p>
          </div>
          {!data.items.length && <p className="py-4 text-sm">Quote, production and delivery updates will appear here.</p>}
          {data.items.length >= 40 && <p className="py-2 text-xs text-slate-600">Showing the latest 40 updates. Marking all as read includes older updates.</p>}
          <ol className="divide-y divide-stone-100">
            {data.items.map(item => (
              <li key={item.id}>
                <Link className="flex min-h-11 items-start gap-2.5 rounded-lg py-3 hover:bg-stone-50"
                  to={'/orders?project=' + encodeURIComponent(item.orderId)}
                  onClick={() => {
                    dialog.current?.close();
                    void client.invalidateQueries({ queryKey: ['billing-orders', workspace, member] });
                  }}>
                  <span aria-hidden className={'mt-1.5 size-2 shrink-0 rounded-full ' + (item.unread ? 'bg-[#087867]' : 'bg-stone-200')} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-slate-600">
                      <span>{item.kind === 'EPISODE' ? 'Episode' : 'Sample'} · {item.orderId.slice(-6)}</span>
                      <time dateTime={item.at}>{formatDate(item.at)}</time>
                    </span>
                    <span className={'mt-1 block text-sm ' + (item.unread ? 'font-semibold' : '')}>
                      {item.unread && <span className="sr-only">Unread. </span>}{item.message}
                    </span>
                    {item.attention && <span className="mt-1 block text-xs font-semibold text-[#087867]">View project →</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </div>}
      </dialog>
    </>
  );
}

export function BuyerUpdates() {
  const { user, workspace } = useStudioSession();
  if (user?.role !== 'CLIENT' || workspace.kind !== 'customer' || !workspace.billing || workspace.billing === 'off') return null;
  return <Inbox key={alertKey(workspace.id, user.id)} member={user.id} workspace={workspace.id} />;
}
