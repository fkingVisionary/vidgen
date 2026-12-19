import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ApiError, request } from '../api.ts';
import { danger, input, primary, secondary } from '../components/ui.ts';
import '../studio-finance.css';
import { formatDate } from '../format.ts';
import { StudioPreferences } from '../studio-onboarding.tsx';
import { StudioMembership } from '../studio-membership.tsx';
import { useStudioSession } from '../studio-account.tsx';
import {
  formatCents, hostedStripeUrl, planState, receiptLabel, receiptText, sandboxRefunds, useBilling,
  type BillingAccount, type BillingReceipt, type BillingView, type StripeView,
} from '../studio-billing.ts';

const panel = 'min-w-0 rounded-2xl border border-stone-200 bg-white p-4 sm:p-5';
const heading = 'text-base font-semibold tracking-tight';
const small = 'text-xs leading-relaxed text-stone-600';
const button = secondary + ' min-h-11';
const action = primary + ' inline-flex min-h-11 items-center justify-center';
const notice = 'rounded-xl bg-amber-50 p-3 text-sm text-amber-900';
type AccountProps = { account: BillingAccount; data: BillingView };

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Keep passwords and hosted session URLs out of the mutation cache. Reuse IDs on an ambiguous retry. */
function useAction() {
  const running = useRef(false);
  const ids = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function run(task: () => Promise<void>, success = '') {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
      setMessage(success);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not complete this request. Refresh your balance and try again.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  async function postOnce<T>(url: string, data: object) {
    const key = JSON.stringify([url, data]);
    const requestId = ids.current.get(key) ?? crypto.randomUUID();
    ids.current.set(key, requestId);
    const result = await request<T>('POST', url, { ...data, requestId });
    ids.current.delete(key);
    return result;
  }
  const feedback = error ? <p role="alert" className={notice}>{error}</p> :
    message ? <p role="status" className="text-sm text-emerald-800">{message}</p> : null;
  return { run, busy, feedback, postOnce };
}

function Wallet({ account }: { account: BillingAccount }) {
  return (
    <section className="finance-feature rounded-2xl bg-slate-900 p-5 text-white sm:p-6" aria-label="Credit balance">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="finance-label text-sm text-slate-200">Available credit</h2>
        <span className="finance-muted rounded-full bg-white/10 px-2 py-1 text-xs text-slate-200">USD</span>
      </div>
      <p className="finance-amount mt-1 text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{formatCents(account.availableCents)}</p>
      <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-white/15 pt-4">
        <div>
          <dt className="finance-muted text-xs text-slate-300">Held for orders</dt>
          <dd className="mt-1 font-semibold tabular-nums">{formatCents(account.reservedCents)}</dd>
        </div>
        <div>
          <dt className="finance-muted text-xs text-slate-300">Expiring next</dt>
          <dd className="mt-1 font-semibold tabular-nums">{formatCents(account.expiringCents)}</dd>
          {account.nextExpiry && <dd className="finance-muted mt-1 text-xs text-slate-300">{formatDate(account.nextExpiry)}</dd>}
        </div>
      </dl>
      {account.owedCents > 0 && <p className="mt-4 rounded-xl bg-amber-100 p-3 text-sm text-amber-950">A reversed payment left {formatCents(account.owedCents)} outstanding. Use one-time top-ups to clear the balance. Monthly credits can’t cover it and keep their original expiry.</p>}
    </section>
  );
}

function GettingStarted({ account }: { account: BillingAccount }) {
  return (
    <section className={panel}>
      <h2 className={heading}>Order a video</h2>
      <ol className="my-4 space-y-3 text-sm">
        {['Send a brief for a free quote.', 'Add credit and reserve the quoted amount.', 'Review and download your video.'].map((step, i) => (
          <li key={step} className="flex items-start gap-3">
            <span aria-hidden className="grid size-6 shrink-0 place-content-center rounded-full bg-stone-100 text-xs font-semibold text-stone-600">{i + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <Link className={action + ' w-full'} to="/orders">{account.deletionRequestedAt ? 'View orders' : 'Go to orders'}</Link>
    </section>
  );
}

function Plan({ account, stripe }: { account: BillingAccount; stripe?: StripeView }) {
  const state = planState(account.plan, stripe?.subscription);
  const tone = state.warning ? 'text-amber-800' : state.label === 'Active' ? 'text-emerald-800' : 'text-stone-600';
  return (
    <div className="space-y-1">
      <p className={`text-sm font-medium ${tone}`}>{state.label}</p>
      {state.until && <p className={small}>Period end · {formatDate(state.until)}</p>}
      {state.warning && <p className={small}>{stripe?.portalAvailable ? 'Review payments in the Stripe customer portal.' : 'Contact the studio if you need help with your allowance.'}</p>}
    </div>
  );
}

function PaymentOptions({ account, data }: AccountProps) {
  const { workspace } = useStudioSession();
  const { run, feedback, busy, postOnce } = useAction();
  const hosted = data.mode === 'stripe_test';
  const stripe = useQuery({
    queryKey: ['billing', workspace.id, account.id, 'stripe'],
    queryFn: () => request<StripeView>('GET', '/api/billing/stripe'),
    enabled: hosted,
    retry: false,
  });
  const options = stripe.isError ? undefined : stripe.data;
  const start = planState(account.plan, options?.subscription).allowStart;
  const blocked = busy || !options || !!account.deletionRequestedAt || !account.active;
  function open(kind: 'topup' | 'monthly' | 'portal') {
    void run(async () => {
      const portal = kind === 'portal';
      const response = portal
        ? await request<{ url: string }>('POST', '/api/billing/stripe/portal', {})
        : await postOnce<{ url: string }>('/api/billing/stripe/checkout', { kind });
      window.location.assign(hostedStripeUrl(response.url, portal));
    });
  }
  return (
    <section className={panel + ' space-y-4'}>
      <h2 className={heading}>Add credit</h2>
      <div>
        <div className="flex flex-wrap justify-between gap-2 font-medium">
          <h3>One-time top-up</h3><p>{formatCents(options?.topupCents ?? data.topupCents)}</p>
        </div>
        <p className={small + ' mt-1'}>Top-up credit never expires.</p>
        {hosted && <button disabled={blocked} className={action + ' mt-3 w-full'} onClick={() => open('topup')}>Top up with Stripe</button>}
      </div>
      <div className="space-y-2 border-t border-stone-100 pt-4">
        <div className="flex flex-wrap justify-between gap-2 font-medium">
          <h3>Monthly allowance</h3><p>{formatCents(options?.monthlyCents ?? data.monthlyCents)} / month</p>
        </div>
        <Plan account={account} stripe={options} />
        <p className={small}>Unused monthly credit expires at the end of each period.{hosted && start && ' Your plan renews monthly until cancelled.'}</p>
        {hosted && start && <button disabled={blocked} className={button + ' w-full'} onClick={() => open('monthly')}>Subscribe with Stripe</button>}
      </div>
      {!hosted && <p className="rounded-xl bg-stone-100 p-3 text-sm text-stone-700">Ask the studio owner to add test credit or change your sandbox plan.</p>}
      {hosted && <div className="space-y-2 border-t border-stone-100 pt-4">
        {stripe.isPending && <p role="status" className={small}>Checking payment options…</p>}
        {stripe.isError && <p role="alert" className={notice}>Payment options are unavailable. <button className="underline" onClick={() => void stripe.refetch()}>Retry</button></p>}
        {options?.portalAvailable && <button disabled={busy} className={button + ' w-full'} onClick={() => open('portal')}>Manage billing in Stripe</button>}
        <p className={small}>Stripe hosts checkout and subscription changes. Use test payment details only.</p>
        {busy && <p role="status" className={small}>Opening Stripe…</p>}
        {feedback}
      </div>}
    </section>
  );
}

function Receipts({ account, data }: AccountProps) {
  const [all, setAll] = useState(false);
  const rows = all ? account.receipts : account.receipts.slice(0, 5);
  function save(receipt: BillingReceipt) {
    download('receipt-' + receipt.id + '.txt', receiptText(data.mode, receipt), 'text/plain;charset=utf-8');
  }
  return (
    <section className={panel}>
      <h2 className={heading}>Recent receipts</h2>
      {!rows.length && <p className={small + ' mt-3'}>Payments, order holds and charges will appear here.</p>}
      <ul className="mt-2 divide-y divide-stone-100">
        {rows.map((receipt) => (
          <li key={receipt.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
            <div className="min-w-0 flex-1 basis-40">
              <p className="font-medium">{receiptLabel[receipt.kind]}</p>
              <p className={small}>{formatDate(receipt.createdAt)}{receipt.orderId && ' · Order ' + receipt.orderId}</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-4">
              <span className="font-medium tabular-nums">{formatCents(receipt.amountCents)}</span>
              <button className="min-h-11 text-xs font-medium text-stone-700 underline underline-offset-2" onClick={() => save(receipt)} aria-label={`Download ${receiptLabel[receipt.kind]} receipt ${receipt.id}`}>Download</button>
            </div>
          </li>
        ))}
      </ul>
      {account.receipts.length > 5 && <button className={button} aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all recent receipts'}</button>}
    </section>
  );
}

function Privacy({ account }: { account: BillingAccount }) {
  const { run, feedback, busy } = useAction();
  const [confirm, setConfirm] = useState(false);
  const client = useQueryClient();
  function exportData() {
    void run(async () => {
      const data = await request<unknown>('GET', '/api/billing/export');
      if (!data || typeof data !== 'object') throw new Error('Missing account export');
      download('account-export.json', JSON.stringify(data, null, 2), 'application/json');
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get('password') ?? '');
    form.reset();
    void run(async () => {
      await request('POST', '/api/billing/deletion', { password });
      setConfirm(false);
      await client.invalidateQueries({ queryKey: ['billing'] });
    }, 'Deletion request sent for review.');
  }
  function revoke() {
    void run(async () => {
      await request('DELETE', '/api/billing/deletion');
      await client.invalidateQueries({ queryKey: ['billing'] });
    }, 'Deletion request withdrawn.');
  }
  return (
    <section className={panel + ' space-y-4'}>
      <h2 className={heading}>Your data</h2>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-lg text-stone-600">Save your account records as JSON. Download video files separately from <Link className="underline" to="/orders">Orders</Link>.</p>
        <button className={button} disabled={busy} onClick={exportData}>Export my data</button>
      </div>
      <div className="space-y-3 border-t border-stone-100 pt-4">
        {account.deletionRequestedAt ? <>
          <p>Deletion requested on {formatDate(account.deletionRequestedAt)}. You can withdraw the request before the studio completes its review.</p>
          <button className={button} disabled={busy} onClick={revoke}>Withdraw request</button>
        </> : confirm ? (
          <form onSubmit={submit} className="space-y-3">
            <p>Save any files you need and cancel your subscription first. The studio will review open orders, funds and production files before removing your account. Deletion is permanent. The studio retains transaction records for reconciliation.</p>
            <label className="block max-w-sm font-medium">Current password
              <input type="password" autoComplete="current-password" required name="password" maxLength={128} disabled={busy} className={input + ' min-h-11 text-base'} />
            </label>
            <div className="flex flex-wrap gap-3">
              <button type="submit" disabled={busy} className={danger + ' min-h-11'}>Send deletion request</button>
              <button type="button" disabled={busy} className={button} onClick={() => setConfirm(false)}>Keep account</button>
            </div>
          </form>
        ) : <button className="min-h-11 text-red-700 underline underline-offset-2" disabled={busy} onClick={() => setConfirm(true)}>Request account deletion</button>}
      </div>
      {feedback}
    </section>
  );
}

function DeletionReview({ account }: { account: BillingAccount }) {
  const [reviewed, setReviewed] = useState(false);
  const { run, feedback, busy } = useAction();
  const client = useQueryClient();
  const hasBalance = !!(account.availableCents || account.reservedCents || account.owedCents);
  const subscribed = account.plan.status !== 'none' && account.plan.status !== 'canceled';
  const blocked = hasBalance || subscribed;
  function finish() {
    if (!reviewed || blocked) return;
    void run(async () => {
      await request('POST', '/api/billing/deletion/' + encodeURIComponent(account.id), { confirm: true });
      setReviewed(false);
      await client.invalidateQueries({ queryKey: ['billing'] });
    }, 'Account deleted.');
  }
  return (
    <li className="space-y-3 py-4 last:pb-0">
      <div>
        <p className="font-medium">{account.name} · {account.email}</p>
        <p className={small}>Requested {formatDate(account.deletionRequestedAt)}</p>
      </div>
      <p className={small}>{formatCents(account.availableCents)} available · {formatCents(account.reservedCents)} held · {formatCents(account.owedCents)} owed</p>
      {blocked && <p className={notice}>
        {hasBalance && 'Clear this client’s balance and holds first. '}
        {subscribed && 'Cancel the plan and wait until the paid period ends.'}
      </p>}
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" checked={reviewed} disabled={busy || blocked} onChange={(e) => setReviewed(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-stone-900" />
        I’ve reviewed the production files for this client and handled any required removal separately.
      </label>
      <button className={danger + ' min-h-11'} disabled={!reviewed || busy || blocked} onClick={finish}>Permanently delete account</button>
      {feedback}
    </li>
  );
}

function Sandbox({ account, data }: AccountProps) {
  const { run, feedback, busy, postOnce } = useAction();
  const client = useQueryClient();
  const [selection, setSelection] = useState('');
  const payments = sandboxRefunds(account);
  const selected = payments.find((payment) => payment.key === selection);
  const restricted = busy || !!account.deletionRequestedAt || !account.active;
  const funded = !!account.plan.periodEnd && Date.parse(account.plan.periodEnd) > Date.now();
  function simulate(action: 'TOP_UP' | 'MONTHLY' | 'FAIL' | 'CANCEL' | 'REFUND') {
    if (action === 'REFUND' && !selected) return;
    void run(async () => {
      try {
        await postOnce('/api/billing/sandbox', { memberId: account.id, action, ...(action === 'REFUND' ? selected?.payload : {}) });
      } finally {
        setSelection('');
        await client.invalidateQueries({ queryKey: ['billing'] });
      }
    }, 'Sandbox transaction recorded.');
  }
  return (
    <section className={panel + ' space-y-4'}>
      <h2 className={heading}>Test a payment</h2>
      <Plan account={account} />
      {(account.deletionRequestedAt || !account.active) && <p className={small}>Only refunds and cancellations are available for this account.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <button className={button} disabled={restricted} onClick={() => simulate('TOP_UP')}>Top up {formatCents(data.topupCents)}</button>
        {account.membership ? (
          <p className={small}>The client manages the {account.membership.tier} plan in Billing. Current status is {account.membership.status.replaceAll('_', ' ')}.</p>
        ) : <>
          <button className={button} disabled={restricted || funded} onClick={() => simulate('MONTHLY')}>Grant {formatCents(data.monthlyCents)} monthly</button>
          <button className={button} disabled={restricted} onClick={() => simulate('FAIL')}>Fail renewal</button>
          <button className={button} disabled={busy} onClick={() => simulate('CANCEL')}>Cancel plan</button>
        </>}
      </div>
      {payments.length > 0 && <div className="space-y-3 border-t border-stone-100 pt-4">
        <label className="block font-medium">Refund unused credit
          <select value={selected?.key ?? ''} onChange={(e) => setSelection(e.target.value)} disabled={busy} className={input + ' min-h-11 font-normal'}>
            <option value="">Choose a payment</option>
            {payments.map((row) => <option key={row.key} value={row.key}>{row.label}</option>)}
          </select>
        </label>
        {selected && <p className={small}>Receipt {selected.payload.receiptId}</p>}
        <button className={button} disabled={busy || !selected} onClick={() => simulate('REFUND')}>
          Refund remaining{selected && ' ' + formatCents(selected.payload.expectedAmountCents)}
        </button>
      </div>}
      {feedback}
    </section>
  );
}

function WalletTotals({ accounts }: Pick<BillingView, 'accounts'>) {
  const available = accounts.reduce((sum, account) => sum + account.availableCents, 0);
  const held = accounts.reduce((sum, account) => sum + account.reservedCents, 0);
  return (
    <dl className="finance-totals" aria-label="All client wallets">
      <div><dt>Accounts</dt><dd>{accounts.length}</dd></div>
      <div><dt>Available credit</dt><dd>{formatCents(available)}</dd></div>
      <div><dt>Held for orders</dt><dd>{formatCents(held)}</dd></div>
    </dl>
  );
}

function OwnerBilling({ data, customer }: { data: BillingView; customer: boolean }) {
  const [params, setParams] = useSearchParams();
  const [local, setLocal] = useState(params.get('account') ?? '');
  // Follow customer studio handoffs even when the router reuses the page.
  // A broken or ambiguous link must never look like a wallet overview.
  const ids = customer ? params.getAll('account') : [local];
  const account = ids.length === 1 ? data.accounts.find((a) => a.id === ids[0]) : undefined;
  const stale = customer && ids.length > 0 && !account;
  function select(id: string) {
    if (!customer) return setLocal(id);
    const next = new URLSearchParams(params);
    if (id) next.set('account', id);
    else next.delete('account');
    setParams(next, { replace: true, preventScrollReset: true });
  }
  const queue = data.accounts.filter((a) => a.deletionRequestedAt);
  return (
    <>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={heading}>Client wallets</h2>
          <Link className="inline-flex min-h-11 items-center font-medium underline" to="/orders">View orders</Link>
        </div>
        {ids.length === 0 && data.accounts.length > 0 && <WalletTotals accounts={data.accounts} />}
        {stale && <p className={notice + ' my-3'} role="alert">
          This wallet is unavailable. <Link to="/billing" replace className="underline">Return to the wallet overview</Link>
        </p>}
        {!data.accounts.length ? <p className={small}><Link className="underline" to="/team">Invite a client</Link> to get started.</p> :
          <label className="block font-medium">Client account
            <select className={input + ' min-h-11 font-normal'} value={account?.id ?? ''} onChange={(e) => select(e.target.value)}>
              <option value="">{customer && !stale ? 'All wallets' : 'Select a client'}</option>
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.email}{a.active ? '' : ' · Inactive'}</option>)}
            </select>
          </label>}
      </section>
      {account && <div key={account.id} className="space-y-4">
        <div className="grid items-start gap-4 md:grid-cols-2">
          <Wallet account={account} />
          {data.mode === 'sandbox' ? <Sandbox account={account} data={data} /> :
            <section className={panel + ' space-y-2'}>
              <h2 className={heading}>Monthly allowance</h2>
              <Plan account={account} />
              {!account.active && <p className={small}>This account is inactive.</p>}
            </section>}
        </div>
        <Receipts account={account} data={data} />
      </div>}
      <section className={panel + ' space-y-2'}>
        <h2 className={heading}>Deletion requests · {queue.length}</h2>
        {queue.length ? <>
          <p className={small}>Resolve open orders, subscriptions, holds and balances first. Account deletion removes personal details permanently. Production files need separate manual review.</p>
          <ul className="divide-y divide-stone-100">
            {queue.map((a) => <DeletionReview key={a.id + a.deletionRequestedAt} account={a} />)}
          </ul>
        </> : <p className={small}>No requests awaiting review.</p>}
      </section>
    </>
  );
}

function ClientBilling({ account, data }: AccountProps) {
  const { workspace } = useStudioSession();
  const [params] = useSearchParams();
  const checkout = data.mode === 'stripe_test' ? params.get('checkout') : null;
  const client = useQueryClient();
  useEffect(() => {
    if (checkout !== 'success') return;
    // A webhook may arrive after the hosted redirect. Refresh a few times without assuming payment.
    const timers = [3, 8, 16, 30].map((s) => window.setTimeout(() => {
      void client.invalidateQueries({ queryKey: ['billing'] });
    }, s * 1000));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [checkout, client]);
  return (
    <>
      {checkout === 'success' && <p role="status" className="rounded-xl bg-slate-100 p-3">Back from checkout. Credits appear after Stripe confirms payment. Check your receipts before trying again.</p>}
      {checkout === 'cancelled' && <p role="status" className={notice}>Checkout cancelled. You can try again whenever you’re ready.</p>}
      {account.deletionRequestedAt && <p className={notice}>Your deletion request is under review. <a className="underline" href="#privacy">Manage request</a></p>}
      <div className="grid items-start gap-4 md:grid-cols-2">
        <div className="space-y-4">
          <Wallet account={account} />
          <GettingStarted account={account} />
        </div>
        {workspace.storefront ? <StudioMembership account={account} /> : <PaymentOptions account={account} data={data} />}
      </div>
      <Receipts account={account} data={data} />
      {workspace.storefront && <StudioPreferences closing={!!account.deletionRequestedAt} />}
      <div id="privacy"><Privacy account={account} /></div>
    </>
  );
}

export function BillingPage() {
  const { user, workspace } = useStudioSession();
  const client = useQueryClient();
  const query = useBilling();
  const sandbox = workspace.billing === 'sandbox';
  if ((!sandbox && workspace.billing !== 'stripe_test') || (user?.role !== 'CLIENT' && user?.role !== 'OWNER')) {
    return <p>Billing is unavailable for this account.</p>;
  }
  const owner = user.role === 'OWNER';
  const customer = workspace.kind === 'customer';
  const data = !query.isError && query.data?.mode === workspace.billing ? query.data : undefined;
  const account = data?.accounts.find((a) => a.id === user.id);
  return (
    <div className={customer ? 'studio-finance mx-auto max-w-5xl space-y-5 text-sm wrap-anywhere' : 'space-y-4 text-sm wrap-anywhere'}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {customer && <p className="studio-kicker">{owner ? 'Account overview' : 'Credits & plans'}</p>}
          <h1 className="text-2xl font-semibold tracking-tight">{owner ? 'Client billing' : 'Billing'}</h1>
          <p className="mt-1 text-xs font-medium text-amber-800">{sandbox ? 'Sandbox' : 'Stripe test'} · No real payments</p>
        </div>
        <button className={button} disabled={query.isFetching} onClick={() => void client.invalidateQueries({ queryKey: ['billing'] })}>
          {query.isFetching ? 'Updating…' : 'Refresh'}
        </button>
      </header>
      {query.isPending ? <p role="status">Checking balances…</p> :
        !data || (!owner && !account) ? <p role="alert" className={notice}>{query.error instanceof ApiError ? query.error.message : 'Unable to verify billing details. Refresh to try again.'}</p> :
        owner ? <OwnerBilling data={data} customer={customer} /> : <ClientBilling key={user.id} account={account!} data={data} />}
    </div>
  );
}
