import type {
  AccountIncident, AccountJournal, BillingOrder, ProtectionAccount, ProtectionAction, ProtectionSignal,
  ProtectionSummary, SupportHistory, SupportKind,
} from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { request } from './api.ts';
import { danger, primary, secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { orderCard, orderField, orderPath, ordersUrl } from './studio-orders.ts';

const queue = ordersUrl + '/protection';
const small = 'text-xs leading-relaxed text-stone-600';
const secondaryAction = secondary + ' min-h-11';
const button = primary + ' min-h-11';
const cases = { REFUND: 'Refund request', DISPUTE: 'Billing dispute', RIGHTS: 'Rights or ownership concern' };
const labels = { ...cases, BLOCK: 'New orders paused', UNBLOCK: 'New orders resumed', NOTE: 'Private note' };
const signals: Record<ProtectionSignal, string> = {
  BRIEFS: 'briefs in 1 hour', CANCELLATIONS: 'cancellations in 7 days', CHARGEBACKS: 'chargebacks in 30 days',
  REFUNDS: 'refunds in 30 days', PENDING: 'unresolved provider requests', DISPUTES: 'open billing disputes',
  RIGHTS: 'open rights concerns',
};
type PickOrder = { pick: (id: string) => void };

function useScope() {
  const { workspace, user } = useStudioSession();
  return {
    allowed: workspace.kind === 'customer' && (workspace.billing === 'sandbox' || workspace.billing === 'stripe_test'),
    role: user?.role, id: user?.id, mode: workspace.billing, key: ['studio-protection', workspace.id, user?.id],
  };
}

function useSave(path: string, after: () => void) {
  const client = useQueryClient();
  const { key } = useScope();
  return useMutation({
    mutationFn: (data: object) => request('POST', path, data),
    networkMode: 'always', retry: false, gcTime: 0, onSuccess: after,
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}

function Retry({ refresh }: { refresh: () => void }) {
  return <p role="alert" className="text-sm text-red-800">Couldn’t load the latest requests.{' '}
    <button type="button" className="min-h-11 underline" onClick={refresh}>Try again</button></p>;
}

function Failure({ error }: { error: Error | null }) {
  return error ? <p role="alert" className="text-sm text-red-800">{error.message}</p> : null;
}

export function OrderSupport({ order }: { order: Pick<BillingOrder, 'id' | 'memberId'> }) {
  const { allowed, role, id, key } = useScope();
  if (!allowed || role !== 'CLIENT' || id !== order.memberId) return null;
  return <ProjectHelp key={JSON.stringify([...key, order.id])} orderId={order.id} />;
}

function ProjectHelp({ orderId }: { orderId: string }) {
  const { key } = useScope();
  const path = orderPath(orderId) + '/cases';
  const history = useQuery({
    queryKey: [...key, 'cases', orderId], queryFn: () => request<SupportHistory>('GET', path),
    refetchInterval: 30_000, retry: false,
  });
  const [category, setCategory] = useState<SupportKind>('REFUND');
  const [message, setMessage] = useState('');
  const send = useSave(path, () => setMessage(''));
  const data = history.data;
  const latest = data?.cases[0];
  const waiting = latest && !latest.resolvedAt;
  return (
    <details className="min-w-0 space-y-3 rounded-xl border border-stone-200 bg-white px-4 text-sm text-stone-900">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">
        Project support{waiting ? ' · Awaiting a reply' : latest ? ' · Studio replied' : ''}
      </summary>
      {history.isError ? <Retry refresh={() => void history.refetch()} /> : !data ? <p role="status">Checking requests…</p> : <>
        {!!data.cases.length && <ol className="max-h-72 divide-y divide-stone-200 overflow-y-auto rounded-lg bg-stone-50 px-3">
          {data.cases.map(item => <li className="space-y-1 py-3 wrap-anywhere" key={item.id}>
            <p className="font-semibold">{cases[item.category]} · {formatDate(item.createdAt)}</p>
            <p className="whitespace-pre-wrap">{item.message}</p>
            {item.resolvedAt ? <>
              <p className="pt-2 font-semibold text-emerald-800">Studio response · {formatDate(item.resolvedAt)}</p>
              <p className="whitespace-pre-wrap">{item.resolution}</p>
            </> : <p className={small}>The studio will reply here. You can keep using your project.</p>}
          </li>)}
        </ol>}
        {!waiting && <form className="space-y-3 pb-3" onSubmit={event => {
          event.preventDefault();
          if (message.trim() && !send.isPending) send.mutate({ category, message: message.trim(), previousId: latest?.id ?? null });
        }}>
          <label className="block font-medium">What do you need help with?
            <select className={orderField} disabled={send.isPending} value={category} onChange={e => setCategory(e.target.value as SupportKind)}>
              {Object.entries(cases).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="block font-medium">Message to the studio
            <textarea className={orderField} disabled={send.isPending} required maxLength={1000} value={message}
              rows={3} onChange={e => setMessage(e.target.value)} />
          </label>
          <p className={small}>Leave out passwords and card details. Sending a request leaves your order and balance unchanged.</p>
          <button type="submit" className={button} disabled={send.isPending || !message.trim()}>
            {send.isPending ? 'Sending…' : 'Send support request'}
          </button>
          <Failure error={send.error} />
        </form>}
      </>}
    </details>
  );
}

function Decision({ data, first }: { data: AccountJournal; first: () => void }) {
  const [action, setAction] = useState<ProtectionAction>('NOTE');
  const [message, setMessage] = useState('');
  const [version, setVersion] = useState(data.version);
  const save = useSave(queue + '/' + data.memberId + '/decision', () => {
    setMessage('');
    setAction('NOTE');
    first();
  });
  if (data.closing) return <p className={small}>Closure requested. Resolve outstanding support requests before closing the account.</p>;
  const stale = version !== data.version && (!!message || action !== 'NOTE');
  const select = (next: ProtectionAction) => { setVersion(data.version); setAction(next); save.reset(); };
  return (
    <div className="space-y-2 rounded-xl bg-stone-50 p-3">
      <p className="text-sm font-semibold">{data.blocked ? 'New orders paused for this client' : 'Client can place new orders'}</p>
      <p className={small}>A pause blocks new briefs and quote acceptance. Existing production, downloads and support continue.</p>
      <label className="block font-medium">Account action
        <select className={orderField} disabled={save.isPending || stale} value={action} onChange={e => select(e.target.value as ProtectionAction)}>
          <option value="NOTE">Add private note</option>
          {data.blocked ? <option value="UNBLOCK">Resume new orders</option> : <option value="BLOCK">Pause new orders</option>}
        </select>
      </label>
      <label className="block font-medium">Private owner note
        <textarea className={orderField} rows={2} value={message} disabled={save.isPending} maxLength={1000}
          onChange={e => { if (!message && action === 'NOTE') setVersion(data.version); setMessage(e.target.value); }} />
      </label>
      {stale ? <p role="alert" className={small}>Account activity changed. Review the journal before acting.{' '}
        <button type="button" className="min-h-11 underline" onClick={() => select('NOTE')}>Review changes</button></p> :
        <button type="button" className={(action === 'BLOCK' ? danger : secondary) + ' min-h-11'} disabled={save.isPending || !message.trim()}
          onClick={() => save.mutate({ version, message: message.trim(), action })}>
          {save.isPending ? 'Saving…' : action === 'NOTE' ? 'Save private note' : action === 'BLOCK' ? 'Confirm pause' : 'Confirm resume'}
        </button>}
      {save.isSuccess && <p role="status" className={small}>Action recorded in the journal.</p>}
      <Failure error={save.error} />
    </div>
  );
}

function Entry({ item, memberId, pick, first }: PickOrder & { item: AccountIncident; memberId: string; first: () => void }) {
  const [reply, setReply] = useState('');
  const save = useSave(queue + '/' + memberId + '/resolve', first);
  const { mode } = useScope();
  const orderId = item.orderId;
  return (
    <li className="min-w-0 space-y-2 py-3 wrap-anywhere">
      <p className="font-semibold">{labels[item.category]} · {formatDate(item.createdAt)}</p>
      <p className="whitespace-pre-wrap">{item.message}</p>
      {orderId && <button className="min-h-11 font-semibold underline" type="button" onClick={() => pick(orderId)}>View order {orderId.slice(0, 8)}</button>}
      {item.resolvedAt ? <div className="space-y-1">
        {item.resolution && <p className="whitespace-pre-wrap">Studio reply · {item.resolution}</p>}
        <p className={small}>Recorded by {item.resolvedBy?.slice(0, 8)} · {formatDate(item.resolvedAt)}</p>
      </div> : <>
        {item.category !== 'RIGHTS' && <p className={small}>
          <Link className="inline-flex min-h-11 items-center font-semibold underline" to={'/billing?account=' + memberId}>Review this wallet</Link>
          {mode === 'sandbox' ? ' · Refund eligible unused test credit in Billing.' : ' · Check payment activity in Stripe test mode.'}
        </p>}
        <label className="block font-medium">Response visible to this client
          <textarea className={orderField} maxLength={1000} value={reply} disabled={save.isPending} rows={3} onChange={e => setReply(e.target.value)} />
        </label>
        <p className={small}>Resolving posts this reply in the project. No payment or order changes are made.</p>
        <button type="button" className={button} disabled={!reply.trim() || save.isPending}
          onClick={() => save.mutate({ caseId: item.id, resolution: reply.trim() })}>
          {save.isPending ? 'Saving…' : 'Reply and resolve'}
        </button>
        <Failure error={save.error} />
      </>}
    </li>
  );
}

function Journal({ account, pick }: PickOrder & { account: ProtectionAccount }) {
  const { key } = useScope();
  const [page, setPage] = useState(0);
  const id = account.memberId;
  const query = useQuery({
    queryKey: [...key, 'journal', id, page], refetchInterval: 30_000, retry: false,
    queryFn: () => request<AccountJournal>('GET', queue + '/' + id + '?page=' + page),
  });
  const data = query.data;
  const first = () => setPage(0);
  if (query.isError) return <Retry refresh={() => void query.refetch()} />;
  if (!data) return <p role="status">Loading account activity…</p>;
  return <>
    <div className="space-y-1">
      <h3 className="font-semibold wrap-anywhere">{account.email}</h3>
      {Object.entries(account.signals).map(([code, count]) =>
        <p key={code} className="text-amber-900">{count} · {signals[code as ProtectionSignal]}</p>)}
    </div>
    {!!data.channels?.length && <details className="rounded-xl bg-stone-50 px-3">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Channel assignments · {data.channels.length}</summary>
      <ul className="divide-y divide-stone-200 pb-3">
        {data.channels.map(channel => <li key={channel.id} className="space-y-1 py-2 wrap-anywhere">
          <p className="font-semibold">{channel.name}{channel.paused && ' · Paused'}</p>
          <p>{channel.scheduled} planned · {channel.held} held</p>
          <p>Native guide · {channel.destination ?? 'Unassigned'}</p>
          <code className="select-all text-xs">{channel.id}</code>
        </li>)}
      </ul>
    </details>}
    <Decision data={data} first={first} />
    <h3 className="font-semibold">Incident journal · Open requests first</h3>
    {!data.entries.length ? <p className={small}>No requests or notes on this account yet.</p> :
      <ol className="divide-y divide-stone-200">{data.entries.map(item =>
        <Entry key={item.id} item={item} memberId={id} first={first} pick={pick} />)}</ol>}
    {(page > 0 || data.hasMore) && <div className="flex gap-2">
      <button type="button" className={secondaryAction} disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
      <button type="button" className={secondaryAction} disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
  </>;
}

export function StudioProtection({ pick }: PickOrder) {
  const { allowed, role, key } = useScope();
  const enabled = allowed && role === 'OWNER';
  const [selected, setSelected] = useState('');
  const query = useQuery({
    queryKey: key, queryFn: () => request<ProtectionSummary>('GET', queue), enabled, retry: false, refetchInterval: 60_000,
  });
  if (!enabled) return null;
  const data = query.isError ? undefined : query.data;
  const account = data?.clients.find(row => row.memberId === selected);
  return (
    <details className={orderCard + ' text-sm'}>
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">
        Account review{data && <span className="font-normal text-stone-600"> · {data.openCases} open requests · {data.blocked} paused</span>}
      </summary>
      {query.isError ? <Retry refresh={() => void query.refetch()} /> : !data ? <p role="status">Loading accounts…</p> : <>
        <p className={small}>{data.attention} accounts to review. Activity alerts never pause orders automatically.</p>
        <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div className="min-w-0 space-y-3">
            <label className="block font-medium">Review client
              <select className={orderField} value={account?.memberId ?? ''} onChange={e => setSelected(e.target.value)}>
                <option value="">Choose a client</option>
                {data.clients.map(row => <option key={row.memberId} value={row.memberId}>
                  {row.openCases ? row.openCases + ' open · ' : ''}{row.blocked ? 'Paused · ' : ''}
                  {Object.keys(row.signals).length ? 'Review · ' : ''}{row.email}
                </option>)}
              </select>
            </label>
            <ul className="divide-y divide-stone-200">
              {data.clients.filter(row => row.openCases || row.blocked || Object.keys(row.signals).length).slice(0, 5).map(row =>
                <li key={row.memberId}><button type="button" className="block min-h-11 w-full py-2 text-left hover:bg-stone-50"
                  onClick={() => setSelected(row.memberId)}>
                  <span className="block font-semibold wrap-anywhere">{row.email}</span>
                  <span className={small}>{row.openCases} open · {Object.keys(row.signals).length} alerts{row.blocked ? ' · Paused' : ''}</span>
                </button></li>)}
            </ul>
          </div>
          {account && <div className="min-w-0 space-y-3"><Journal key={JSON.stringify([...key, account.memberId])} account={account} pick={pick} /></div>}
        </div>
      </>}
    </details>
  );
}
