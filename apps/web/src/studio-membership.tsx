import type { BillingOrder, RenewalBlock, StudioPlansAction, StudioPlansView } from '@docengine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, request } from './api.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents, type BillingAccount } from './studio-billing.ts';
import {
  creditStatement, exactTopUp, planLabels, planRecovery, reviewTerms, selectOffer, stillAvailable, testInvoice, tierName, type PlanIntent,
} from './studio-membership-actions.ts';

const api = '/api/billing/plans';
const panel = 'min-w-0 rounded-2xl border border-stone-200 bg-white p-4 sm:p-5';
const hint = 'text-xs leading-relaxed text-slate-600';
const notice = 'rounded-xl bg-amber-50 p-3 text-sm text-amber-950';
const base = 'inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50';
const primary = base + ' bg-[#087867] text-white enabled:hover:bg-[#056555]';
const secondary = base + ' border border-slate-300 enabled:hover:bg-slate-50';
const link = 'inline-flex min-h-11 items-center text-sm font-medium text-[#087867] underline-offset-4 hover:underline';
const section = 'space-y-2 border-t border-slate-200 pt-4';

function usePlans(memberId?: string) {
  const { user, workspace } = useStudioSession();
  const allowed = (workspace.storefront === 'beta' || workspace.storefront === 'open') &&
    workspace.billing === 'sandbox' && workspace.kind === 'customer' && user?.role === 'CLIENT'
    && (!memberId || memberId === user.id);
  const queryKey = ['billing', workspace.id, user?.id, 'plans'] as const;
  const query = useQuery({
    queryKey, queryFn: () => request<StudioPlansView>('GET', api),
    enabled: allowed, retry: false, refetchInterval: 60_000,
  });
  return { allowed, query, queryKey, view: allowed && !query.isError ? query.data : undefined };
}

type PickAction = (intent: PlanIntent) => void;
type Selection = {
  intent: PlanIntent;
  requestId: string;
  version: number;
  status: StudioPlansView['status'];
  terms: ReturnType<typeof reviewTerms>;
};

function ConfirmPlan({ selection, stale, dismiss, refresh }: {
  selection: Selection;
  stale: boolean;
  dismiss: (saved: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const { intent, terms, requestId, version } = selection;
  const dialog = useRef<HTMLDialogElement>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [sent, setSent] = useState(false);
  const cancelling = intent.action === 'cancel';
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  async function confirm() {
    if (sending.current || stale) return;
    sending.current = true;
    setBusy(true);
    setError('');
    setSent(true);
    try {
      const data: StudioPlansAction = { ...intent, requestId, version, ...(feedback.trim() && { feedback: feedback.trim() }) };
      await request<StudioPlansView>('POST', api, data);
      await refresh();
      dismiss(true);
    } catch (err) {
      // Keep the same action and request ID on an ambiguous retry. A refresh
      // catches both changes in another tab and a successful, lost response.
      await refresh();
      setError(err instanceof ApiError ? err.message : 'No confirmation received. Check your balance before retrying.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-label={terms.title} onCancel={event => { event.preventDefault(); if (!busy) dismiss(false); }}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md space-y-4 rounded-2xl bg-white p-5 text-sm text-[#13253a] shadow-xl backdrop:bg-slate-950/55 sm:p-7">
      <p className="text-xs font-semibold tracking-widest text-[#087867] uppercase">Sandbox · Test credit only</p>
      <h3 className="text-2xl font-semibold tracking-tight">{terms.title}</h3>
      <p className="leading-relaxed">{terms.detail}</p>
      {cancelling && selection.status !== 'waitlist' && <label className="block font-medium">
        What could we improve? <span className={hint}>(optional)</span>
        <textarea className="mt-2 block w-full rounded-lg border border-slate-300 p-3 text-base font-normal" rows={3}
          maxLength={500} value={feedback} disabled={sent} onChange={e => setFeedback(e.target.value)} />
      </label>}
      {stale && !busy ? <p className={notice} role="alert">Your account changed. Close this window and review the latest details.</p>
        : error && <p className={notice} role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {!stale && <button type="button" disabled={busy} onClick={() => void confirm()}
          className={cancelling ? base + ' bg-rose-800 text-white' : primary}>
          {busy ? 'Checking…' : error ? 'Retry same request' : cancelling ? 'Confirm cancellation' : 'Confirm'}
        </button>}
        <button type="button" className={secondary} disabled={busy} onClick={() => dismiss(false)}>{stale || error ? 'Close' : 'Go back'}</button>
      </div>
    </dialog>
  );
}

/** A purchase, plan change or waitlist place always needs a separate, explicit confirmation. */
function useChoice(view: StudioPlansView | undefined, key: readonly (string | undefined)[]) {
  const client = useQueryClient();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [saved, setSaved] = useState('');
  const pick: PickAction = intent => {
    if (!view) return;
    setSaved('');
    setSelection({ intent, version: view.version, status: view.status, terms: reviewTerms(view, intent), requestId: crypto.randomUUID() });
  };
  const refresh = async () => {
    await Promise.all(['billing', 'billing-orders'].map(area => client.invalidateQueries({ queryKey: [area, key[1], key[2]] })));
  };
  const dismiss = (ok: boolean) => {
    if (ok && selection) setSaved(selection.intent.action === 'topup' ? 'Test credit added. Open your quote to confirm it.' : 'Your plan settings were updated.');
    setSelection(null);
  };
  const stale = !!selection && (!view || view.version !== selection.version || selection.status !== view.status ||
    !stillAvailable(view, selection.intent) || reviewTerms(view, selection.intent).detail !== selection.terms.detail);
  return {
    pick, feedback: <>
      {saved && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{saved}</p>}
      {selection && <ConfirmPlan selection={selection} stale={stale} refresh={refresh} dismiss={dismiss} />}
    </>,
  };
}

function Plans({ view, pick }: { view: StudioPlansView; pick: PickAction }) {
  const active = view.status === 'active';
  if (!view.offers.length) return <p className={hint}>Monthly offers are unavailable right now. You can still review individual quotes in Projects.</p>;
  return (
    <div className="space-y-3">
      <p className={hint}>Each month adds the plan price in credit. Episode counts use the current standard quote. You still approve every order.</p>
      <div className="space-y-2">
        {view.offers.map(offer => {
          const { slots, tier, priceCents } = offer;
          const choice = selectOffer(view, offer);
          const selected = active && (view.nextTier ?? view.tier) === tier && (view.nextPriceCents ?? view.priceCents) === priceCents;
          const waitlisted = view.status === 'waitlist' && tier === view.tier;
          const label = choice?.action === 'waitlist' ? 'Join waitlist' : choice?.action === 'start' ? 'Choose' :
            choice?.action === 'change' ? (tier !== view.tier ? 'Switch' : view.priceCents === priceCents ? 'Keep' : 'Update price') :
            selected ? (view.nextTier ? 'Scheduled' : 'Current') : waitlisted ? 'Waitlisted' :
            offer.availability === 'full' ? 'Full' : 'Unavailable';
          return (
            <button type="button" key={tier} disabled={!choice} onClick={() => choice && pick(choice)}
              className={'flex min-h-16 w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border p-3 text-left ' +
                (selected || waitlisted ? 'border-[#087867]/50 bg-[#edf9f5]' : 'border-slate-200 enabled:hover:border-[#087867] enabled:hover:bg-slate-50')}>
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-semibold">{tierName(tier)}</span>
                <span className={hint}>{slots} episodes × {formatCents(priceCents / slots)}</span>
              </span>
              <span className="ml-auto flex min-w-0 flex-col items-end gap-1">
                <span className="font-semibold tabular-nums">{formatCents(priceCents)} <span className={hint}>/ mo</span></span>
                <span className={'text-xs font-semibold ' + (choice ? 'text-[#087867]' : 'text-slate-600')}>{label}{choice && ' →'}</span>
              </span>
            </button>
          );
        })}
      </div>
      <p className={hint}>Monthly credit lasts through the paid period{view.rolloverDays > 0 && ` plus ${view.rolloverDays} days`}. Reserved credit stays with its order.</p>
    </div>
  );
}

const stopExplanation: Record<RenewalBlock, string> = {
  account: 'Your account was ineligible for new credit. Contact the studio if the hold continues.',
  studio: 'The studio had stopped accepting new funding.',
  terms: 'The price or included episodes changed. Review the current terms before resuming.',
  capacity: 'The studio had too few production slots for this tier.',
  budget: 'The plan exceeded the studio’s remaining production budget.',
  unavailable: 'The studio could not verify a suitable offer.',
};

function ManagePlan({ view, pick, refresh, checking }: {
  view: StudioPlansView; pick: PickAction; refresh: () => void; checking: boolean;
}) {
  const { tier, status, priceCents, periodEnd, nextTier, nextPriceCents } = view;
  const recovery = planRecovery(view);
  const stopped = status === 'paused' && view.stoppedRenewal;
  const waitlist = status === 'waitlist';
  const noPlan = status === 'none' || status === 'canceled';
  const hasPeriod = status === 'active' || status === 'pausing' || status === 'ending';
  const canRenew = !view.blockedReason && view.offers.some(row => row.availability === 'open' &&
    row.tier === (nextTier ?? tier) && row.priceCents === (nextPriceCents ?? priceCents));
  return (
    <>
      {view.blockedReason && <p role="status" className={notice}>{view.blockedReason}</p>}
      {tier && !noPlan && <div className="space-y-2">
        <p className="flex flex-wrap items-baseline justify-between gap-1 text-xl font-semibold tracking-tight">
          {tierName(tier)}
          <span className="text-sm font-medium tracking-normal tabular-nums">{status === 'paused' && 'Previous rate · '}{formatCents(priceCents)} / month</span>
        </p>
        {waitlist && <p className={hint}>No funds held. Return here to choose your plan once space opens.</p>}
        {hasPeriod && <p className={hint}>{status === 'pausing' ? 'Pauses' : status === 'ending' ? 'Ends' : !canRenew ? 'Renewal check' :
          nextTier && nextPriceCents !== null ? `Switches to ${tierName(nextTier)} at ${formatCents(nextPriceCents)} per month` :
            'Renews'} on {formatDate(periodEnd)}</p>}
        {status === 'active' && !canRenew && <p className={notice}>Your next plan is currently unavailable. If the same terms are unavailable at renewal, your plan will pause.</p>}
        {stopped && <section role="status" className="space-y-2 rounded-xl bg-amber-50 p-3 text-sm leading-relaxed text-amber-950">
          <h3 className="font-semibold">{tierName(stopped.tier)} renewal stopped on {formatDate(stopped.at)}</h3>
          <p>{stopExplanation[stopped.reason]} No new credit was issued. There is no automatic retry.</p>
          <p>{formatCents(view.availableCents)} available · {formatCents(view.reservedCents)} held for orders.</p>
          {view.reservedCents > 0 && <Link className={link} to="/orders">Review reserved orders</Link>}
        </section>}
        {status === 'paused' && recovery && 'amountCents' in recovery && <p className={hint}>
          Resuming {tierName(tier)} starts a new month with {formatCents(recovery.amountCents)} in test credit after you confirm.
        </p>}
        {status === 'paused' && !recovery && !view.blockedReason && <p className={notice}>This plan has no opening yet. Check again later or cancel.</p>}
        {status === 'past_due' && <p role="status" className={notice}>
          The test renewal failed. No new funds were added.{view.retryAt && ' Next check on ' + formatDate(view.retryAt) + '.'}
        </p>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {status === 'paused' && <button type="button" className={secondary} disabled={checking} aria-busy={checking} onClick={refresh}>
            Check availability
          </button>}
          {recovery && <button type="button" className={primary} onClick={() => pick(recovery)}>
            {status === 'past_due' ? 'Retry payment' : status === 'ending' ? 'Keep plan' : 'Resume plan'}
          </button>}
          {status === 'active' && <button type="button" className={secondary} onClick={() => pick({ action: 'pause' })}>Pause plan</button>}
          {status !== 'ending' && <button type="button" className={link + ' text-slate-700'} onClick={() => pick({ action: 'cancel' })}>
            {waitlist ? 'Leave waitlist' : 'Cancel plan'}
          </button>}
        </div>
      </div>}
      {(noPlan || waitlist) && <Plans view={view} pick={pick} />}
      {status === 'active' && <details className={section}>
        <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Change monthly plan</summary>
        <Plans view={view} pick={pick} />
      </details>}
    </>
  );
}

function TopUps({ view, pick }: { view: StudioPlansView; pick: PickAction }) {
  if (!view.shortfalls.length || view.blockedReason) return null;
  return (
    <div className={section}>
      <h3 className="font-semibold">Pay per project</h3>
      <p className={hint}>Add just the missing credit. A one-time top-up never expires. Choose one quote at a time to use your current balance.</p>
      {view.shortfalls.map(({ orderId, quoteVersion, kind, amountCents }) => (
        <div key={orderId} className="flex flex-wrap items-center justify-between gap-2">
          <Link className={link} to={'/orders?project=' + encodeURIComponent(orderId)}>
            {kind === 'SAMPLE' ? 'Sample' : 'Episode'} · {orderId.slice(0, 8)} ↗
          </Link>
          <button type="button" className={secondary} onClick={() => pick({ action: 'topup', orderId, quoteVersion, amountCents })}>
            Add {formatCents(amountCents)}
          </button>
        </div>
      ))}
    </div>
  );
}

function saveText(name: string, text: string) {
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  anchor.href = url;
  anchor.download = name + '.txt';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function Statement({ view, account }: { view: StudioPlansView; account: BillingAccount }) {
  const invoices = view.events.filter(row => row.amountCents > 0);
  return (
    <details className={section}>
      <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Credit usage and test invoices</summary>
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-stone-50 p-3 tabular-nums">
        <div><dt className={hint}>Monthly credit left</dt><dd>{formatCents(view.monthlyAvailableCents)}</dd></div>
        <div><dt className={hint}>Held for orders</dt><dd>{formatCents(view.reservedCents)}</dd></div>
      </dl>
      <p className={hint}>Monthly credit includes any unexpired rollover. Holds include funds from all payment types.</p>
      <button type="button" className={link} onClick={() => saveText('test-statement', creditStatement(account, new Date()))}>
        Download credit statement
      </button>
      {invoices.map(row => <div key={row.id} className="flex flex-wrap items-center justify-between gap-1 border-t border-slate-200 py-2">
        <div><p className="font-medium">{row.action === 'topup' ? 'Top-up' : tierName(row.tier ?? 'studio')} · {formatCents(row.amountCents)}</p>
          <p className={hint}>{formatDate(row.createdAt)}</p></div>
        <button type="button" className={link} onClick={() => saveText('test-invoice-' + row.id, testInvoice(row)!)}>Download test invoice</button>
      </div>)}
    </details>
  );
}

export function StudioMembership({ account }: { account: BillingAccount }) {
  const { allowed, view, query, queryKey } = usePlans(account.id);
  const { pick, feedback } = useChoice(view, queryKey);
  const card = useRef<HTMLElement>(null);
  const ready = !!view;
  useEffect(() => {
    if (ready && window.location.hash === '#membership') card.current?.scrollIntoView({ block: 'start' });
  }, [ready]);
  if (!allowed) return null;
  if (!view) return <div className={panel} role="status">{query.isPending ? 'Checking plans…' : <>
    Plans are unavailable. <button type="button" className={link} onClick={() => void query.refetch()}>Check again</button>
  </>}</div>;
  return (
    <section className={panel + ' scroll-mt-6 space-y-4'} ref={card} id="membership" aria-label="Monthly plans">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">Monthly plans</h2>
        <span className="rounded-full bg-[#edf9f5] px-2.5 py-1 text-xs font-semibold text-[#076451]">{planLabels[view.status]}</span>
      </div>
      {feedback}
      {view.shortfalls.length > 0 && !account.deletionRequestedAt && !account.owedCents && <TopUps view={view} pick={pick} />}
      <ManagePlan view={view} pick={pick} checking={query.isFetching} refresh={() => void query.refetch()} />
      <Statement view={view} account={account} />
      {view.status === 'active' && <details className={section}>
        <summary className="min-h-11 cursor-pointer py-2.5 text-xs font-medium text-slate-600">Test a renewal failure</summary>
        <p className={hint}>{view.failNext ? 'Your next renewal is set to fail once.' : 'Check how payment recovery works in the sandbox.'}</p>
        <button type="button" disabled={!!view.blockedReason && !view.failNext} className={secondary}
          onClick={() => pick({ action: view.failNext ? 'restore' : 'fail_next' })}>
          {view.failNext ? 'Remove test failure' : 'Fail next renewal'}
        </button>
      </details>}
    </section>
  );
}

export function QuoteTopUp({ order, account }: { order: BillingOrder; account: BillingAccount }) {
  const { view, queryKey } = usePlans(account.id);
  const { pick, feedback } = useChoice(view, queryKey);
  const choice = view && exactTopUp(view, account, order, Date.now());
  if (!choice || choice.action !== 'topup') return null;
  return <div className="space-y-2">
    <button type="button" className={primary} onClick={() => pick(choice)}>Add {formatCents(choice.amountCents)} test credit</button>
    <p className={hint}>One-time top-up. You’ll still review and accept the quote.</p>
    {feedback}
  </div>;
}

export function MembershipInvitation() {
  const { view } = usePlans();
  if (!view || view.blockedReason || (view.status !== 'none' && view.status !== 'canceled') ||
    !view.offers.some(row => row.availability === 'open')) return null;
  return <Link className="block space-y-1 rounded-xl bg-[#edf9f5] p-4 hover:bg-[#dff6ee]" to="/billing#membership">
    <span className="block text-base font-semibold tracking-tight">Planning a regular series?</span>
    <span className="block text-sm text-[#076451]">Compare monthly plans →</span>
  </Link>;
}
