import type { BillingMetrics, BillingOrder, BillingOrderKind, BillingOrdersView, StudioOffer } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { request } from '../api.ts';
import { approve, danger, pill, primary, secondary } from '../components/ui.ts';
import { formatDate } from '../format.ts';
import { useStudioSession } from '../studio-account.tsx';
import { formatCents, useBilling } from '../studio-billing.ts';
import { briefPayload, decimalCents, expiredQuote, needsAction, orderCard, orderField, orderKind, orderLabel, orderPath, ordersUrl, overdue, type OrderAction, type SubmitOrder } from '../studio-orders.ts';
import { DeliveryFiles, SharePreview } from '../studio-orders-media.tsx';
import { AutomationControl, OrderProgress } from '../studio-orders-production.tsx';

const button = `${primary} min-h-11`;
const other = `${secondary} min-h-11`;
const inputLabel = 'block min-w-0 text-sm font-medium';
const hint = 'text-sm leading-relaxed text-stone-600';
const summary = 'min-h-11 cursor-pointer py-3 text-sm font-semibold';

function useOrderWrite(done?: (order: BillingOrder) => void) {
  const client = useQueryClient();
  const { user, workspace } = useStudioSession();
  const key = ['billing-orders', workspace.id, user?.id];
  return useMutation({
    mutationFn: ({ path, data }: { path: string; data: object }) => request<BillingOrder>('POST', path, data),
    retry: false,
    onSuccess: async (order) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<BillingOrdersView>(key, (old) => old && ({
        ...old, orders: [order, ...old.orders.filter((item) => item.id !== order.id)],
      }));
      done?.(order);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: ['billing', workspace.id, user?.id] });
    },
  });
}

function Message({ error }: { error: Error | null }) {
  return error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error.message}</p> : null;
}

function StudioTerms({ offer, kind }: { offer: StudioOffer; kind: BillingOrderKind }) {
  const sample = kind === 'SAMPLE';
  return (
    <section className="space-y-3 rounded-xl bg-slate-900 p-4 text-white" aria-live="polite">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs text-slate-300">Base price before credit</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{formatCents(sample ? offer.sampleCents : offer.episodeCents)}</p>
        </div>
        <p className="text-sm font-medium">{sample ? '30 seconds' : `${offer.episodeMinutes} min`}</p>
      </div>
      <p className="text-sm whitespace-pre-wrap text-slate-100">{offer.style}</p>
      <div className="flex flex-wrap justify-between gap-2 border-t border-white/20 pt-3 text-sm">
        <span>{offer.revisionLimit} {offer.revisionLimit === 1 ? 'revision' : 'revisions'} included</span>
        <span>Delivery within {offer.deliveryDays} {offer.deliveryDays === 1 ? 'day' : 'days'} of acceptance</span>
      </div>
    </section>
  );
}

export function BriefForm({ onCreated, cancel, initialKind, standardOffer, automation }: {
  onCreated: (order: BillingOrder) => void;
  cancel: (() => void) | null;
  initialKind: BillingOrderKind;
  standardOffer?: StudioOffer;
  automation?: BillingOrdersView['automation'];
}) {
  const [kind, setKind] = useState(initialKind);
  const [useStandard, setUseStandard] = useState(!!standardOffer);
  const standard = useStandard && !!standardOffer;
  const [style, setStyle] = useState('');
  const [minutes, setMinutes] = useState('30');
  const [missingBrief, setMissingBrief] = useState(false);
  const write = useOrderWrite(onCreated);
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (write.isPending) return;
    const data = briefPayload(kind, standard, new FormData(event.currentTarget));
    if (!data.brief) return setMissingBrief(true);
    write.mutate({ path: ordersUrl, data });
  }
  return (
    <form onSubmit={create} className={`${orderCard} mx-auto max-w-2xl`}>
      <h2 className="text-lg font-semibold tracking-tight">Request a quote</h2>
      <fieldset disabled={write.isPending} className="min-w-0 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {(['SAMPLE', 'EPISODE'] as const).map((item) => (
            <button key={item} type="button" aria-pressed={kind === item} onClick={() => setKind(item)}
              className="min-h-12 rounded-xl border border-stone-200 text-sm font-semibold aria-pressed:border-stone-900 aria-pressed:bg-stone-900 aria-pressed:text-white">
              {item === 'SAMPLE' ? '30s paid sample' : 'Full episode'}
            </button>
          ))}
        </div>
        {standardOffer && (
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">Production format</legend>
            <div className="flex flex-wrap gap-x-5">
              <label className="inline-flex min-h-11 items-center gap-2 text-sm">
                <input className="size-4 accent-slate-900" type="radio" name="format" value="standard" checked={standard} onChange={() => setUseStandard(true)} />
                Studio format · instant quote
              </label>
              <label className="inline-flex min-h-11 items-center gap-2 text-sm">
                <input className="size-4 accent-slate-900" type="radio" name="format" value="custom" checked={!standard} onChange={() => setUseStandard(false)} />
                Custom quote
              </label>
            </div>
            {standard && <StudioTerms offer={standardOffer} kind={kind} />}
            {standard && automation && (
              <p className={hint}>
                {automation === 'rehearsal'
                  ? 'Confirming this quote starts a watermarked rehearsal automatically. The video is for testing only.'
                  : kind === 'EPISODE'
                    ? 'Production starts automatically when you confirm this episode quote.'
                    : 'The studio team produces your sample after you confirm the quote.'}
              </p>
            )}
          </fieldset>
        )}
        <p className={hint}>Your highest-priced delivered sample counts towards your first episode, up to the episode price. Check the credit on your quote before accepting.</p>
        <label className={inputLabel}>
          Video brief
          <textarea name="brief" rows={5} className={orderField} required maxLength={5000} onChange={() => setMissingBrief(false)} placeholder="What’s the story? Include your audience, key points and anything to avoid." />
        </label>
        {missingBrief && <p role="alert" className="text-sm text-red-700">Enter your video brief.</p>}
        {!standard && <label className={inputLabel}>
          Style and voice
          <textarea name="style" rows={2} className={orderField} required maxLength={500} value={style} onChange={(event) => setStyle(event.target.value)} placeholder="Visual style, narration, pace and tone" />
        </label>}
        {!standard && kind === 'EPISODE' && <label className={inputLabel}>
          Target length (minutes)
          <input className={orderField} name="duration" type="number" inputMode="numeric" value={minutes} onChange={(event) => setMinutes(event.target.value)} min={1} max={120} required />
        </label>}
        <Message error={write.error} />
        <div className="flex flex-wrap gap-3">
          <button className={`${button} grow`} type="submit">{write.isPending ? 'Sending…' : standard ? 'Get instant quote' : 'Send private brief'}</button>
          {cancel && <button className={other} type="button" onClick={cancel}>Back</button>}
        </div>
        <p className="text-xs text-stone-600">The studio team sees your brief. Sending it is free. You decide whether to reserve funds once you have a quote.</p>
      </fieldset>
    </form>
  );
}

function Numeric({ name, label, min, max, initial, money = false }: { name: string; label: string; min: number; max: number; initial?: number | null; money?: boolean }) {
  return (
    <label className={inputLabel}>
      {label}
      <input className={orderField} name={name} required type="number" inputMode={money ? 'decimal' : 'numeric'}
        step={money ? '0.01' : 1} min={min} max={max} defaultValue={initial == null ? '' : money ? (initial / 100).toFixed(2) : initial} />
    </label>
  );
}

function PriceForm({ order, submit, support = false }: { order: BillingOrder; submit: SubmitOrder; support?: boolean }) {
  const [error, setError] = useState('');
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const cents = decimalCents(String(form.get('amount')));
    if (cents === null) return setError('Enter a dollar amount with at most two decimal places.');
    setError('');
    if (support) return submit('support', { operatorCostCents: cents, supportMinutes: Number(form.get('minutes')) });
    submit('quote', {
      priceCents: cents, revisionLimit: Number(form.get('revisions')), deliveryDays: Number(form.get('days')),
      expiresAt: new Date(Date.now() + Number(form.get('validity')) * 86_400_000).toISOString(),
    });
  }
  return (
    <form onSubmit={send} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {support ? <>
          <Numeric name="amount" label="Total operator cost (USD)" money min={0} max={99999.99} initial={order.operatorCostCents} />
          <Numeric name="minutes" label="Total support minutes" min={0} max={1_000_000} initial={order.supportMinutes} />
        </> : <>
          <Numeric name="amount" label="Price before credit (USD)" money min={0.01} max={99999.99} initial={order.priceCents} />
          <Numeric name="revisions" label="Included revisions" min={0} max={50} initial={order.quoteVersion ? order.revisionLimit : 1} />
          <Numeric name="days" label="Delivery time (days)" min={1} max={365} initial={order.deliveryDays ?? 7} />
          <Numeric name="validity" label="Quote valid for (days)" min={1} max={365} initial={7} />
        </>}
      </div>
      <p className={hint}>{support ? 'These internal totals replace the previous figures. They do not affect the client’s price.' : 'The client sees the final price after eligible sample credit. Delivery time starts when they accept.'}</p>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" className={button}>{support ? 'Save internal totals' : order.quoteVersion ? 'Send updated quote' : 'Send quote'}</button>
    </form>
  );
}

function QuoteSummary({ order }: { order: BillingOrder }) {
  if (order.priceCents === null || order.totalCents === null || order.status === 'CANCELLED') return null;
  const quote = order.status === 'QUOTED';
  return (
    <div className="space-y-3 rounded-xl bg-slate-900 p-4 text-white">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-slate-300">{quote ? 'Maximum charge' : order.status === 'DELIVERED' ? 'Charged' : 'Reserved'}</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{formatCents(order.totalCents)}</p>
        </div>
        <p className="text-xs text-slate-300">Quote v{order.quoteVersion}</p>
      </div>
      {order.creditCents > 0 && <p className="text-sm text-emerald-200">{formatCents(order.priceCents)} less {formatCents(order.creditCents)} sample credit</p>}
      <dl className="grid grid-cols-2 gap-3 border-t border-white/20 pt-3 text-sm">
        <div><dt className="text-xs text-slate-300">{quote ? 'Delivery after acceptance' : order.deliveredAt ? 'Delivered' : 'Due'}</dt>
          <dd className="mt-1">{quote ? `${order.deliveryDays} day${order.deliveryDays === 1 ? '' : 's'}` : formatDate(order.deliveredAt ?? order.dueAt)}</dd>
        </div>
        <div><dt className="text-xs text-slate-300">Revisions</dt><dd className="mt-1">{quote ? `${order.revisionLimit} included` : `${order.revisionsUsed} of ${order.revisionLimit} used`}</dd></div>
      </dl>
      {quote && <p className="text-xs text-slate-300">Expires {formatDate(order.expiresAt)}</p>}
    </div>
  );
}

/** Confirmation lives inside a detail view keyed by the quoted terms and the preview version. */
function ClientChoice({ order, submit }: { order: BillingOrder; submit: SubmitOrder }) {
  const [choice, setChoice] = useState<'accept' | 'approve' | 'revise' | null>(null);
  const balance = useBilling();
  const { user } = useStudioSession();
  const account = balance.data?.accounts.find((item) => item.id === user?.id);
  const total = order.totalCents;
  if (total === null) return null;
  if (order.status === 'QUOTED') {
    if (expiredQuote(order, Date.now())) return <p className={hint}>This quote expired. The studio can send a new one.</p>;
    if (!account || balance.isError) return (
      <div className="space-y-2">
        <p className={hint}>{balance.isPending ? 'Checking available credit…' : 'Your balance could not be verified.'}</p>
        {!balance.isPending && <button type="button" className={other} onClick={() => void balance.refetch()}>Check again</button>}
      </div>
    );
    if (account.availableCents < total || account.owedCents > 0 || account.deletionRequestedAt) return (
      <div className="space-y-2">
        <p className={hint}>{account.deletionRequestedAt ? 'Your account is pending deletion.' : account.owedCents > 0 ? 'Resolve the outstanding balance before accepting.' :
          `You have ${formatCents(account.availableCents)} available. Add at least ${formatCents(total - account.availableCents)} to reserve this order.`}</p>
        <Link className={`${button} inline-flex items-center`} to="/billing">Open billing</Link>
      </div>
    );
    return (
      <div className="space-y-3">
        <p className={hint}>{formatCents(account.availableCents)} available. Accepting reserves {formatCents(total)} until you approve the final video. You can cancel before production starts.</p>
        {choice === 'accept' ? (
          <div className="flex flex-wrap gap-3">
            <button type="button" className={button} onClick={() => submit('accept', { quoteVersion: order.quoteVersion })}>Confirm reservation of {formatCents(total)}</button>
            <button type="button" className={other} onClick={() => setChoice(null)}>Back</button>
          </div>
        ) : <button type="button" className={button} onClick={() => setChoice('accept')}>Accept quote</button>}
      </div>
    );
  }
  const version = order.previewVersion;
  if (order.status !== 'IN_REVIEW' || !version || !order.previewUrl) return null;
  if (choice === 'revise') return (
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      submit('revise', { version, notes: String(new FormData(event.currentTarget).get('notes')).trim() });
    }}>
      <label className={inputLabel}>
        Changes for preview v{version}
        <textarea required className={orderField} name="notes" rows={4} maxLength={2500} placeholder="Include timestamps and what you’d like changed." />
      </label>
      <p className={hint}>This uses one included revision. Your price stays the same.</p>
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={button}>Send feedback</button>
        <button type="button" className={other} onClick={() => setChoice(null)}>Back</button>
      </div>
    </form>
  );
  if (choice === 'approve') return (
    <div className="space-y-3">
      <p className={hint}>Approving v{version} charges {formatCents(total)} from the reserved funds and unlocks the final files. This closes revisions.</p>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={`${approve} min-h-11`} onClick={() => submit('approve', { version })}>Approve and pay {formatCents(total)}</button>
        <button type="button" className={other} onClick={() => setChoice(null)}>Back</button>
      </div>
    </div>
  );
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={button} onClick={() => setChoice('approve')}>Approve preview v{version}</button>
      {order.revisionsUsed < order.revisionLimit
        ? <button type="button" className={other} onClick={() => setChoice('revise')}>Request changes</button>
        : <p className={hint}>No included revisions remaining.</p>}
    </div>
  );
}

function OwnerTasks({ order, submit, paused }: { order: BillingOrder; submit: SubmitOrder; paused: boolean }) {
  const pending = order.production?.pendingRequests;
  if (pending?.length) return (
    <details className="rounded-xl bg-amber-50 px-3 pb-2 text-sm text-amber-950">
      <summary className={summary}>Review uncertain provider charges ({pending.length})</summary>
      <p>Check the provider statement first. Record the full reserved amount only if it covers the charge. This keeps the full amount in your costs and leaves production stopped.</p>
      {pending.map(item => (
        <form key={item.id} className="mt-3 space-y-2 border-t border-amber-200 py-3" onSubmit={event => {
          event.preventDefault();
          submit('account-maximum', { id: item.id, maximumMicros: item.maximumMicros, verified: true });
        }}>
          <p>{item.service} · {item.operation} · {formatDate(item.createdAt)}</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" required />
            I verified this request cost no more than USD {(Number(item.maximumMicros) / 1e6).toFixed(6)}.
          </label>
          <button className={other} type="submit">Record full reserved cost</button>
        </form>
      ))}
    </details>
  );
  if (order.production && ['RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED'].includes(order.status)) {
    if (order.production.state !== 'HELD' || !order.production.canRetry) return null;
    if (paused) return <p className={hint}>Resume studio automation before retrying this order.</p>;
    return (
      <div className="space-y-2">
        <p className={hint}>Review the hold and budget first. Retrying can use the remaining provider budget.</p>
        <button className={button} type="button" onClick={() => submit('retry-production', {})}>Retry production</button>
      </div>
    );
  }
  switch (order.status) {
    case 'REQUESTED': return <PriceForm order={order} submit={submit} />;
    case 'QUOTED': return (
      <details className="border-t border-stone-100" open={expiredQuote(order, Date.now())}>
        <summary className={summary}>Update quote</summary>
        <PriceForm order={order} submit={submit} />
      </details>
    );
    case 'RESERVED': return <>
      <p className={hint}>Start when the team is ready. This closes client cancellation. The production team still needs to create the video.</p>
      <button type="button" className={button} onClick={() => submit('start', {})}>Mark production started</button>
    </>;
    case 'REVISION_REQUESTED':
    case 'IN_PROGRESS': return <SharePreview order={order} submit={submit} />;
    case 'IN_REVIEW': return <p className={hint}>Waiting for the client to review this version.</p>;
    default: return null;
  }
}

function CancelOrder({ order, submit }: { order: BillingOrder; submit: SubmitOrder }) {
  return (
    <details className="border-t border-stone-100">
      <summary className={`${summary} text-red-800`}>Cancel order</summary>
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        submit('cancel', { reason: String(new FormData(event.currentTarget).get('reason')).trim() });
      }}>
        <p className={hint}>Cancellation is final. {order.acceptedAt ? 'The reserved credit will be released.' : 'No funds have been reserved.'}</p>
        <label className={inputLabel}>
          Reason for cancellation
          <textarea required name="reason" className={orderField} maxLength={1000} rows={2} />
        </label>
        <button className={`${danger} min-h-11`} type="submit">Confirm cancellation</button>
      </form>
    </details>
  );
}

export function OrderDetail({ order, owner, newEpisode, paused = false }: { order: BillingOrder; owner: boolean; newEpisode: () => void; paused?: boolean }) {
  const write = useOrderWrite();
  const [videoError, setVideoError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const submit = (action: OrderAction, data: object) => {
    if (!write.isPending) write.mutate({ path: `${orderPath(order.id)}/${action}`, data });
  };
  const cancelled = order.status === 'CANCELLED';
  const delivered = order.status === 'DELIVERED';
  const rehearsal = order.production?.mode === 'rehearsal';
  const canCancel = !cancelled && !delivered && (owner || ['REQUESTED', 'QUOTED', 'RESERVED'].includes(order.status));
  return (
    <article className={orderCard}>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight">{orderKind(order)}</h2>
          <span className={`${pill} ${delivered ? 'bg-emerald-50 text-emerald-800' : needsAction(order, owner, Date.now()) ? 'bg-amber-50 text-amber-900' : 'bg-stone-100 text-stone-700'}`}>
            {orderLabel(order, Date.now())}
          </span>
        </div>
        <p className="text-xs text-stone-600">{owner && `${order.memberEmail} · `}Requested {formatDate(order.createdAt)}</p>
      </header>
      <details open={order.status === 'REQUESTED'} className="rounded-xl bg-stone-50 px-3">
        <summary className={summary}>Brief and style</summary>
        <p className="pb-3 text-sm whitespace-pre-wrap">{order.brief}</p>
        <p className="pb-3 text-sm whitespace-pre-wrap text-stone-600">{order.style}</p>
      </details>
      {!owner && order.status === 'REQUESTED' && <p className={hint}>The studio is reviewing your brief. You’ll see a price and delivery window here before reserving credit.</p>}
      <QuoteSummary order={order} />
      {order.production && <OrderProgress production={order.production} owner={owner} />}
      {overdue(order, Date.now()) && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
        Delivery is overdue. {owner ? 'Update the client with your progress.' : 'Ask the studio for an update.'}
      </p>}
      {!owner && order.status === 'RESERVED' && <p className={hint}>Production hasn’t started. You can still cancel to release the reserved funds.</p>}
      {order.revisionNotes && !cancelled && <div className="space-y-1 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
        <h3 className="font-semibold">Latest feedback</h3>
        <p className="whitespace-pre-wrap">{order.revisionNotes}</p>
      </div>}
      {order.status === 'IN_REVIEW' && order.previewUrl && <section className="space-y-2">
        <h3 className="font-semibold">Preview v{order.previewVersion}</h3>
        <div className="relative overflow-hidden rounded-xl bg-black">
          <video key={attempt} className="block aspect-video w-full" src={order.previewUrl} controls preload="metadata" playsInline onError={() => setVideoError(true)} />
          {rehearsal && <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/75 px-2 py-1 text-xs font-semibold tracking-wide text-white uppercase">
            Rehearsal · test only
          </span>}
        </div>
        {videoError && <div className="space-y-2">
          <p role="alert" className="text-sm text-red-700">This preview could not be played. Check your connection or ask the studio for help.</p>
          <button type="button" className={other} onClick={() => { setVideoError(false); setAttempt(attempt + 1); }}>Reload preview</button>
        </div>}
      </section>}
      {cancelled && <p className={hint}>Cancelled {formatDate(order.cancelledAt)} · {order.reason}</p>}
      {delivered && order.approvedVersion && <DeliveryFiles id={order.id} version={order.approvedVersion} rehearsal={rehearsal} />}
      {delivered && !owner && order.kind === 'SAMPLE' && <button type="button" className={other} onClick={newEpisode}>Request an episode quote</button>}
      <fieldset className="min-w-0 space-y-3" disabled={write.isPending}>
        {owner ? <OwnerTasks order={order} submit={submit} paused={paused} /> :
          !videoError && (order.status === 'QUOTED' || order.status === 'IN_REVIEW') && <ClientChoice order={order} submit={submit} />}
        {owner && <details className="border-t border-stone-100">
          <summary className={summary}>Internal costs and support</summary>
          <PriceForm order={order} submit={submit} support />
        </details>}
        {canCancel && <CancelOrder order={order} submit={submit} />}
      </fieldset>
      {write.isPending && <p role="status" className={hint}>Saving…</p>}
      {write.isSuccess && write.variables.path.endsWith('/support') && <p role="status" className="text-sm text-emerald-800">Internal totals saved.</p>}
      <Message error={write.error} />
    </article>
  );
}

export function OrderMetrics({ metrics }: { metrics: BillingMetrics }) {
  const totals = [
    ['Revenue', formatCents(metrics.revenueCents)],
    ['Reserved', formatCents(metrics.reservedCents)],
    ['Delivered', metrics.deliveredOrders],
    ['Repeat clients', metrics.repeatClients],
  ];
  return (
    <section className="rounded-2xl bg-slate-900 px-4 py-5 text-white sm:p-6">
      <h2 className="text-sm font-semibold">All orders · test activity</h2>
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {totals.map(([label, value]) => <div key={label}>
          <dt className="text-xs text-slate-300">{label}</dt>
          <dd className="mt-1 text-xl font-semibold tracking-tight tabular-nums">{value}</dd>
        </div>)}
      </dl>
      <details className="mt-4 border-t border-white/20">
        <summary className={summary}>Repeat orders and costs</summary>
        <div className="space-y-2 text-sm text-slate-200">
          <p>{metrics.repeatClients} repeat clients out of {metrics.payingClients} paying clients. Repeat clients have at least two delivered orders.</p>
          <p>{metrics.deliveredEpisodes} episodes delivered · {metrics.repeatEpisodeClients} repeat episode clients · {metrics.cancelledOrders} cancelled orders</p>
          <p>{formatCents(metrics.sampleCreditsCents)} in sample credits · {formatCents(metrics.operatorCostCents)} in recorded operator costs · {metrics.supportMinutes} support minutes</p>
        </div>
      </details>
    </section>
  );
}

function OrderList({ orders, owner, current, pick, now }: { orders: BillingOrder[]; owner: boolean; current: string; pick: (id: string) => void; now: number }) {
  return (
    <div className="min-w-0">
      <label className={`${inputLabel} lg:hidden`}>
        Select order · {orders.length}
        <select className={orderField} value={current} onChange={(event) => pick(event.target.value)}>
          {orders.map((order) => <option key={order.id} value={order.id}>
            {order.production?.mode === 'rehearsal' && 'Test · '}{overdue(order, now) && 'Overdue · '}{owner ? order.memberEmail + ' · ' : ''}{orderLabel(order, now)} · {orderKind(order)} · {order.brief.slice(0, 60)}
          </option>)}
        </select>
      </label>
      <nav aria-label="Video orders" className="hidden max-h-[70vh] space-y-1 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-2 lg:block">
        {orders.map((order) => (
          <button key={order.id} type="button" aria-pressed={current === order.id} onClick={() => pick(order.id)}
            className="block w-full space-y-1 rounded-xl p-3 text-left hover:bg-stone-100 aria-pressed:bg-slate-900 aria-pressed:text-white">
            <span className="block text-xs opacity-80">{order.production?.mode === 'rehearsal' && 'Test · '}{overdue(order, now) && 'Overdue · '}{orderKind(order)} · {orderLabel(order, now)}</span>
            <span className="line-clamp-2 text-sm font-medium">{order.brief}</span>
            <span className="block truncate text-xs opacity-80">{owner ? order.memberEmail : formatDate(order.createdAt)}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

export function OrdersPage() {
  const { user, workspace } = useStudioSession();
  const owner = user?.role === 'OWNER';
  const enabled = (owner || user?.role === 'CLIENT') && (workspace.billing === 'sandbox' || workspace.billing === 'stripe_test');
  const [creating, setCreating] = useState<BillingOrderKind | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['billing-orders', workspace.id, user?.id],
    queryFn: () => request<BillingOrdersView>('GET', ordersUrl),
    enabled,
    refetchInterval: ({ state }) => state.data?.orders.some((order) =>
      order.production && ['QUEUED', 'RUNNING', 'QA'].includes(order.production.state)) ? 10_000 : 20_000,
    retry: false,
  });
  const now = Date.now();
  const orders = [...(list.data?.orders ?? [])].sort((a, b) => Number(needsAction(b, owner, now)) - Number(needsAction(a, owner, now)));
  const current = orders.find((order) => order.id === selected) ?? orders[0];
  // A fresh brief or a status change must never switch the active order during a review.
  useEffect(() => {
    if (current && !selected) setSelected(current.id);
  }, [current?.id, selected]);
  if (!enabled) return <p>Orders are unavailable in this workspace.</p>;
  const attention = orders.filter((order) => needsAction(order, owner, now)).length;
  return (
    <div className="mx-auto max-w-5xl space-y-5 wrap-anywhere">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{owner ? 'Client orders' : 'My orders'}</h1>
          <p className={hint}>{attention ? `${attention} awaiting your action` : owner ? 'Quotes, production and delivery' : 'Private briefs, quotes and downloads'}</p>
        </div>
        <div className="flex items-center gap-3">
          {owner && <Link className="inline-flex min-h-11 items-center text-sm font-medium underline" to="/billing">Billing</Link>}
          {!owner && current && !creating && <button type="button" className={button} onClick={() => setCreating('SAMPLE')}>New brief</button>}
        </div>
      </header>
      <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
        <strong>{workspace.billing === 'sandbox' ? 'Sandbox' : 'Stripe test'}</strong> · All prices are in USD. No real payments are taken.
      </p>
      {list.isPending && <p role="status" className={hint}>Loading orders…</p>}
      {list.isError && <div className="space-y-3">
        <Message error={list.error} />
        <button type="button" className={other} onClick={() => void list.refetch()}>Try again</button>
      </div>}
      {owner && <AutomationControl key={String(list.data?.paused)} owner={owner} paused={list.data?.paused} />}
      {owner && list.data?.metrics && <OrderMetrics metrics={list.data.metrics} />}
      {list.data && (!owner && (creating || !current) ? (
        <BriefForm initialKind={creating ?? 'SAMPLE'} standardOffer={list.data.standardOffer} automation={list.data.automation} cancel={current ? () => setCreating(null) : null} onCreated={(order) => { setSelected(order.id); setCreating(null); }} />
      ) : current ? (
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <OrderList orders={orders} owner={owner} current={current.id} pick={setSelected} now={now} />
          <OrderDetail key={`${current.id}-${current.status}-${current.quoteVersion}-${current.previewVersion}`} order={current} owner={owner} paused={list.data.paused} newEpisode={() => setCreating('EPISODE')} />
        </div>
      ) : <p className={`${orderCard} text-sm text-stone-600`}>No briefs yet. New requests will appear here.</p>)}
    </div>
  );
}
