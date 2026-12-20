import type { BillingMetrics, BillingOrder, BillingOrdersView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { request } from '../api.ts';
import { approve, danger, pill, primary, secondary } from '../components/ui.ts';
import { formatDate } from '../format.ts';
import { useStudioSession } from '../studio-account.tsx';
import { formatCents, useBilling } from '../studio-billing.ts';
import { decimalCents, expiredQuote, needsAction, orderCard, orderField, orderKind, orderLabel, orderPath, ordersUrl, overdue, type OrderAction, type SubmitOrder } from '../studio-orders.ts';
import { outlineTime } from '../studio-episode-player.tsx';
import { DeliveryFiles, SharePreview } from '../studio-orders-media.tsx';
import { AutomationControl, OrderProgress } from '../studio-orders-production.tsx';
import { titleOf } from '../studio-creator.ts';
import { CreatorProjects } from '../studio-creator-projects.tsx';
import { MasterCheck } from '../studio-master-check.tsx';
import { ReviewScript } from '../studio-review-script.tsx';
import { LatestFeedback, SceneChanges } from '../studio-creator-changes.tsx';
import { MembershipInvitation, QuoteTopUp } from '../studio-membership.tsx';
import { useOnboarding } from '../studio-onboarding.tsx';
import { runtimeTitle } from '../studio-runtime.ts';
import { canDirect, draftKey } from '../studio-director-data.ts';
import { DirectorWorkspace, StudioEntry, SubmittedBoard } from '../studio-director.tsx';
import { StudioWizard } from '../studio-wizard.tsx';
import { StudioHealth } from '../studio-health.tsx';
import { StudioSimulation } from '../studio-simulation.tsx';
import { OrderSupport, StudioProtection } from '../studio-protection.tsx';
import { OwnerReports } from '../studio-updates.tsx';
import { OrderMemory, DirectionSummary } from '../studio-memory.tsx';
import { StudioProfit } from '../studio-profit.tsx';

const button = `${primary} min-h-11`;
const other = `${secondary} min-h-11`;
const inputLabel = 'block min-w-0 text-sm font-medium';
const hint = 'text-sm leading-relaxed text-stone-600';
const summary = 'min-h-11 cursor-pointer py-3 text-sm font-semibold';

// Mutation responses contain the full private board. Keep them out of the
// compact project shelf, even between the optimistic refresh and the next GET.
export function forProjectShelf(order: BillingOrder): BillingOrder {
  const creative = order.creative;
  const board = creative?.board;
  const episode = board?.episode;
  if (!creative || !board || !episode?.parts.some(p => p.narration !== undefined)) return order;
  const parts = episode.parts.map(({ narration: _text, ...settings }) => settings);
  return { ...order, episodeScriptOmitted: true, creative: { ...creative, board: { ...board, episode: { ...episode, parts } } } };
}

function useOrderWrite(done?: (order: BillingOrder) => void) {
  const client = useQueryClient();
  const { user, workspace } = useStudioSession();
  const key = ['billing-orders', workspace.id, user?.id];
  return useMutation({
    mutationFn: ({ path, data }: { path: string; data: object }) => request<BillingOrder>('POST', path, data),
    retry: false, gcTime: 0,
    onSuccess: async (order) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<BillingOrdersView>(key, (old) => old && ({
        ...old, orders: [forProjectShelf(order), ...old.orders.filter((item) => item.id !== order.id)],
      }));
      done?.(order);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: ['billing', workspace.id, user?.id] });
      for (const area of user?.role === 'OWNER' ? ['studio-health', 'studio-schedule', 'studio-daily'] : ['studio-updates']) {
        void client.invalidateQueries({ queryKey: [area, workspace.id, user?.id] });
      }
    },
  });
}

function Message({ error }: { error: Error | null }) {
  return error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error.message}</p> : null;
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
    <div className="studio-quote space-y-3 rounded-xl bg-slate-900 p-4 text-white">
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
function ClientChoice({ order, submit, player }: { order: BillingOrder; submit: SubmitOrder; player: RefObject<HTMLVideoElement | null> }) {
  const [rights, setRights] = useState(false);
  const [choice, setChoice] = useState<'accept' | 'approve' | 'revise' | null>(null);
  const balance = useBilling();
  const { user, workspace } = useStudioSession();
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
        {workspace.storefront && !account.deletionRequestedAt && !account.owedCents && <QuoteTopUp account={account} order={order} />}
        <Link className={`${button} inline-flex items-center`} to="/billing">Open billing</Link>
      </div>
    );
    return (
      <div className="space-y-3">
        <p className={hint}>{formatCents(account.availableCents)} available. Accepting reserves {formatCents(total)} until you approve the final video. You can cancel before production starts.</p>
        {choice === 'accept' ? (
          <div className="flex flex-wrap gap-3">
            <label className="flex min-h-11 w-full items-center gap-3 text-sm leading-relaxed">
              <input type="checkbox" checked={rights} onChange={e => setRights(e.target.checked)} />
              I own or have permission to use the scripts, artwork, likenesses and other material I supplied for this video.
            </label>
            <button type="button" className={button} disabled={!rights} onClick={() => submit('accept', { quoteVersion: order.quoteVersion, rights: true })}>Confirm reservation of {formatCents(total)}</button>
            <button type="button" className={other} onClick={() => setChoice(null)}>Back</button>
          </div>
        ) : <button type="button" className={button} onClick={() => setChoice('accept')}>Accept quote</button>}
      </div>
    );
  }
  const version = order.previewVersion;
  if (order.status !== 'IN_REVIEW' || !version || !order.previewUrl) return null;
  if (choice === 'revise') return <SceneChanges order={order} version={version} submit={submit} player={player} back={() => setChoice(null)} />;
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

function ReviewCuts({ order, player }: { order: BillingOrder; player: RefObject<HTMLVideoElement | null> }) {
  const [position, select] = useState(0);
  const [message, announce] = useState('');
  const joins = order.previewJoins;
  const cut = joins?.[position];
  if (!joins || !cut) return null;
  const title = order.creative?.board?.episode?.parts[cut.part - 1]?.title;
  function seek(ms: number) {
    const video = player.current;
    if (!video?.readyState || !Number.isFinite(video.duration) || Math.abs(video.duration - order.targetSeconds) > 0.5) {
      announce('Wait for this preview to load. Reload the page if its length has changed.');
      return;
    }
    video.pause();
    video.currentTime = ms / 1000;
    announce('Paused at ' + outlineTime(ms / 1000) + (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : ''));
  }
  return <section className="es-files es-cuts" aria-label="Review cuts">
    <label>Check a transition
      <select value={position} onChange={event => { select(Number(event.target.value)); announce(''); }}>
        {joins.map((row, i) => <option key={row.part} value={i}>
          {outlineTime(row.cutMs / 1000)} · Part {row.part - 1} → {row.part}
        </option>)}
      </select>
    </label>
    <p>Compare the studio’s review frames on either side of {title || 'Part ' + cut.part}.</p>
    <div>
      <button type="button" onClick={() => seek(cut.beforeMs)}>Before cut</button>
      <button type="button" onClick={() => seek(cut.cutMs)}>At cut</button>
      <button type="button" onClick={() => seek(cut.afterMs)}>After cut</button>
    </div>
    <small role="status">{message}</small>
  </section>;
}

export function OrderDetail({ order, owner, newEpisode, paused = false, intakeClosed }: { intakeClosed?: boolean; order: BillingOrder; owner: boolean; newEpisode: () => void; paused?: boolean }) {
  const { workspace } = useStudioSession();
  const write = useOrderWrite();
  const storyboard = useFullStoryboard(order);
  const reviewOrder: BillingOrder = order.episodeScriptOmitted && storyboard.board && order.creative
    ? { ...order, episodeScriptOmitted: undefined, creative: { ...order.creative, board: storyboard.board } }
    : order;
  const player = useRef<HTMLVideoElement>(null);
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
    <article className={owner ? orderCard : 'creator-detail grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]'}>
      <section className={owner ? 'space-y-4' : 'creator-card min-w-0 space-y-5 p-4 sm:p-6'}>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight">{orderKind(order)}</h2>
          <span className={`${pill} ${delivered ? 'bg-emerald-50 text-emerald-800' : needsAction(order, owner, Date.now()) ? 'bg-amber-50 text-amber-900' : 'bg-stone-100 text-stone-700'}`}>
            {orderLabel(order, Date.now())}
          </span>
        </div>
        <p className="text-xs text-stone-600">{owner && `${order.memberEmail} · `}Requested {formatDate(order.createdAt)}</p>
      </header>
      {owner && <ProjectBrief order={order} storyboard={storyboard} owner />}
      {!owner && order.status === 'REQUESTED' && <p className={hint}>The studio is reviewing your brief. You’ll see a price and delivery window here before reserving credit.</p>}
      {(owner || order.status === 'QUOTED') && <QuoteSummary order={order} />}
      {order.production && <OrderProgress production={order.production} owner={owner} />}
      {overdue(order, Date.now()) && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
        Delivery is overdue. {owner ? 'Update the client with your progress.' : 'Ask the studio for an update.'}
      </p>}
      {!owner && order.status === 'RESERVED' && <p className={hint}>Production hasn’t started. You can still cancel to release the reserved funds.</p>}
      <LatestFeedback order={order} player={player} buyer={!owner} />
      {order.status === 'IN_REVIEW' && order.previewUrl && <section className="space-y-2">
        <h3 className="font-semibold">Preview v{order.previewVersion}</h3>
        <div className="relative overflow-hidden rounded-xl bg-black">
          <video key={attempt} ref={player} className="block aspect-video w-full" src={order.previewUrl} controls preload="metadata" playsInline onError={() => setVideoError(true)} />
          {rehearsal && <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/75 px-2 py-1 text-xs font-semibold tracking-wide text-white uppercase">
            Rehearsal · test only
          </span>}
        </div>
        {!videoError && <MasterCheck key={'master-' + order.previewVersion + '-' + attempt} order={order} player={player} />}
        {rehearsal && !videoError && <ReviewCuts key={attempt} order={order} player={player}/>}
        {rehearsal && !videoError && !owner && <ReviewScript key={'script-' + attempt} order={reviewOrder} player={player}/>}
        {videoError && <div className="space-y-2">
          <p role="alert" className="text-sm text-red-700">This preview could not be played. Check your connection or ask the studio for help.</p>
          <button type="button" className={other} onClick={() => { setVideoError(false); setAttempt(attempt + 1); }}>Reload preview</button>
        </div>}
      </section>}
      {cancelled && <p className={hint}>Cancelled {formatDate(order.cancelledAt)} · {order.reason}</p>}
      {delivered && order.approvedVersion && <>
        <MasterCheck key={'delivered-' + order.approvedVersion} order={order} />
        <DeliveryFiles id={order.id} version={order.approvedVersion} rehearsal={rehearsal} />
      </>}
      {!owner && <OrderMemory order={order} />}
      {delivered && !owner && workspace.storefront && order.kind === 'EPISODE' && <MembershipInvitation />}
      {delivered && !owner && order.kind === 'SAMPLE' && <button type="button" className={other} onClick={newEpisode}>Request an episode quote</button>}
      <fieldset className="min-w-0 space-y-3" disabled={write.isPending}>
        {owner ? <OwnerTasks order={order} submit={submit} paused={paused} /> :
          intakeClosed && order.status === 'QUOTED'
            ? <p role="status" className={hint}>The studio is closed to new orders. You can accept this quote if intake reopens before it expires.</p>
            : (order.status === 'QUOTED' || order.status === 'IN_REVIEW') &&
              <fieldset hidden={videoError} disabled={videoError} className="min-w-0">
                <ClientChoice order={reviewOrder} submit={submit} player={player} />
              </fieldset>}
        {owner && <details className="border-t border-stone-100">
          <summary className={summary}>Internal costs and support</summary>
          <PriceForm order={order} submit={submit} support />
        </details>}
        {canCancel && <CancelOrder order={order} submit={submit} />}
      </fieldset>
      {write.isPending && <p role="status" className={hint}>Saving…</p>}
      {write.isSuccess && write.variables.path.endsWith('/support') && <p role="status" className="text-sm text-emerald-800">Internal totals saved.</p>}
      {write.error instanceof TypeError && write.variables?.path.endsWith('/revise')
        ? <p role="alert" className={hint}>Couldn’t confirm feedback. Check your connection. {'partRevision' in write.variables.data
          ? 'Send the same camera and artwork settings again.' : 'scriptRevision' in write.variables.data
            ? 'Send the same narration and pace again.' : 'Choose Send feedback again with the same notes.'} A retry won’t use another revision.</p>
        : <Message error={write.error} />}
      </section>
      {!owner && <aside className="min-w-0 space-y-4">
        {order.status !== 'QUOTED' && <QuoteSummary order={order} />}
        <div className="creator-card min-w-0 p-4 sm:p-5">
          <ProjectBrief order={order} storyboard={storyboard} owner={false} />
        </div>
      </aside>}
    </article>
  );
}

// Each new preview can change the script, pace or illustration of one part.
// Keep each full board with its own revision and never replace price or status.
function useFullStoryboard(order?: BillingOrder) {
  const { user, workspace } = useStudioSession();
  const deferred = order?.episodeScriptOmitted;
  const detail = useQuery({
    queryKey: ['episode-storyboard', workspace.id, user?.id, user?.role, order?.memberId, order?.id, order?.revisionsUsed, order?.previewVersion],
    enabled: !!user && !!deferred,
    retry: false, staleTime: Infinity, gcTime: 0,
    queryFn: async () => {
      if (!order || !user || (user.role !== 'OWNER' && order.memberId !== user.id)) throw new Error('Project unavailable.');
      const full = await request<BillingOrder>('GET', orderPath(order.id));
      const board = full.creative?.board;
      if (full.id !== order.id || full.memberId !== order.memberId || full.episodeScriptOmitted ||
        full.targetSeconds !== order.targetSeconds || full.quoteVersion !== order.quoteVersion ||
        full.revisionsUsed !== order.revisionsUsed || full.previewVersion !== order.previewVersion ||
        !board?.episode?.parts.some(p => p.narration !== undefined)) throw new Error('Incomplete script.');
      return board;
    },
  });
  const board = deferred ? detail.data : order?.creative?.board;
  const notice = deferred && !board ? detail.isError ? <div className={hint}>
    <p role="alert">Couldn’t load the private script. Retry before reviewing or remixing this board.</p>
    <button type="button" className={other} onClick={() => void detail.refetch()}>Retry script</button>
  </div> : <p role="status" className={hint}>Loading private script…</p> : null;
  return { board, notice };
}

function ProjectBrief({ order, owner, storyboard }: {
  order: BillingOrder; owner: boolean; storyboard: ReturnType<typeof useFullStoryboard>;
}) {
  const creative = order.creative;
  const { board, notice } = storyboard;
  return <>
    <details open={!owner || order.status === 'REQUESTED'} className={owner ? 'rounded-xl bg-stone-50 px-3' : ''}>
      <summary className={summary}>Brief and style</summary>
      <p className="max-h-64 overflow-auto pb-3 text-sm whitespace-pre-wrap">{order.brief}</p>
      {creative?.board?.episode && <p className="sd-view-label">{runtimeTitle(creative.board.episode)}</p>}
      <p className="pb-3 text-sm whitespace-pre-wrap text-stone-600">{order.style}</p>
    </details>
    {creative && <>
      {notice}
      {board && <SubmittedBoard key={order.id} orderId={order.status === 'CANCELLED' ? undefined : order.id} board={board} kit={creative.kit}
        remix={owner ? undefined : order.id} handoff={owner && order.status !== 'CANCELLED' && order.production?.mode !== 'native'}/>}
      {creative.script && <details className="border-t border-black/10">
        <summary className={summary}>{creative.board?.episode ? 'Trailer script' : 'Script'}</summary>
        <p className="max-h-72 overflow-auto text-sm whitespace-pre-wrap">{creative.script}</p>
      </details>}
      <section className="space-y-2 border-t border-black/10 pt-4">
        <h3 className="text-xs font-semibold tracking-wider text-slate-500 uppercase">Brand kit</h3>
        <p className="flex items-center gap-2 text-sm font-semibold">
          {/^#[a-f0-9]{6}$/i.test(creative.kit.color) && <span className="size-4 shrink-0 rounded-full border border-black/10" style={{ backgroundColor: creative.kit.color }} />}
          {creative.kit.name || 'Project style'}
        </p>
        {(creative.kit.audience || creative.kit.tone) && <p className={hint}>{[creative.kit.audience, creative.kit.tone].filter(Boolean).join(' · ')}</p>}
        <p className={hint}>{creative.kit.look} · {creative.kit.voice} voice</p>
        {creative.direction && <DirectionSummary direction={creative.direction} />}
        {!owner && <Link to={`/orders?new=EPISODE&kit=${encodeURIComponent(order.id)}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-[#087867] underline">Reuse this brand</Link>}
      </section>
    </>}
  </>;
}

export function OrderMetrics({ metrics }: { metrics: BillingMetrics }) {
  const totals = [
    ['Revenue', formatCents(metrics.revenueCents)],
    ['Reserved', formatCents(metrics.reservedCents)],
    ['Delivered', metrics.deliveredOrders],
    ['Repeat clients', metrics.repeatClients],
  ];
  return (
    <section className="studio-statement rounded-2xl bg-slate-900 px-4 py-5 text-white sm:p-6">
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

function ClientWorkspace({ data, orders, now, lastSync }: { data: BillingOrdersView; orders: BillingOrder[]; now: number; lastSync: number }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const session = useStudioSession();
  const newKind = params.get('new');
  const boards = (newKind === 'SAMPLE' || newKind === 'EPISODE') && canDirect(session, data.automation);
  const startEpisode = boards && newKind === 'EPISODE' && params.get('studio') === '1';
  const firstSample = (newKind === 'SAMPLE' || startEpisode) && !orders.length;
  const onboarding = useOnboarding(firstSample);
  const projectId = params.get('project');
  const current = orders.find((order) => order.id === projectId);
  const reuse = orders.find((order) => order.id === params.get('kit'));
  const remix = boards && params.get('studio') === '1';
  const source = useFullStoryboard(remix ? reuse : undefined);
  const expandSample = params.get('expand') === '1' && newKind === 'EPISODE' && reuse?.kind === 'SAMPLE' && reuse.status === 'DELIVERED';
  const write = useOrderWrite((order) => navigate('/orders?project=' + encodeURIComponent(order.id), { replace: true }));
  if (firstSample && onboarding.isError && !onboarding.data) return (
    <section className={orderCard}>
      <h1 role="alert" className="font-semibold">Couldn’t restore your channel brief</h1>
      <p className={hint}>Check your connection and retry. No order was placed or credit reserved.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={other} disabled={onboarding.isFetching}
          onClick={() => void onboarding.refetch()}>Retry saved brief</button>
        <button type="button" className={other} onClick={() => navigate('/orders')}>Back to projects</button>
      </div>
    </section>
  );
  if (firstSample && onboarding.isLoading) return <p role="status">Restoring your channel brief…</p>;
  if (remix && session.user) {
    if (params.has('kit') && !reuse) return <p role="alert">This storyboard is unavailable. <Link to="/orders">Back to projects</Link></p>;
    if (source.notice) return <section>{source.notice}<Link to="/orders">Back to projects</Link></section>;
    const key = draftKey(session.workspace.id, session.user.id, reuse?.id, startEpisode);
    return <DirectorWorkspace key={key} storageKey={key}
      initialStructure={startEpisode ? (params.get('format') === 'anthology' ? 'anthology' : 'single') : undefined}
      initialTopic={reuse?.brief ?? onboarding.data?.config?.topic} source={source.board}
      initialKit={reuse?.creative?.kit ?? onboarding.data?.kit ?? undefined}
      offer={data.standardOffer} intakeClosed={data.intakeClosed}
      submit={payload => write.mutateAsync({ path: ordersUrl, data: payload }).then(() => true, () => false)}
      pending={write.isPending} error={write.error}/>;
  }
  if (newKind === 'SAMPLE' || newKind === 'EPISODE') {
    return (
      <div className="mx-auto max-w-[1040px]">
        {boards && <StudioEntry source={reuse?.id} episode={newKind === 'EPISODE'}/>}
        <StudioWizard key={`${newKind}-${reuse?.id ?? ''}`} initialKind={newKind} standardOffer={data.standardOffer}
          sourceOrderId={reuse?.id} intakeClosed={data.intakeClosed}
          initialTopic={expandSample ? reuse.brief : firstSample ? onboarding.data?.config?.topic : undefined}
          initialKit={reuse?.creative?.kit ?? (firstSample ? onboarding.data?.kit ?? undefined : undefined)} initialStep={!expandSample && (reuse?.creative?.kit || params.get('step') === 'brand') ? 'brand' : undefined}
          automation={data.automation} nativeSamples={data.nativeSamples} adaptive={data.adaptive}
          cancel={() => navigate(reuse ? '/orders?project=' + encodeURIComponent(reuse.id) : '/orders')}
          submit={(payload: object) => write.mutateAsync({ path: ordersUrl, data: payload }).then(() => true, () => false)}
          pending={write.isPending} error={write.error} />
      </div>
    );
  }
  if (!projectId) return <CreatorProjects orders={orders} data={data} now={now} lastSync={lastSync} />;
  return (
    <div className="creator-board space-y-5">
      <Link className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-[#087867]" to="/orders"><span aria-hidden>←</span> All projects</Link>
      {current ? <>
        <h1 className="max-w-3xl text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">{titleOf(current)}</h1>
        <OrderDetail key={`${current.id}-${current.status}-${current.quoteVersion}-${current.previewVersion}`}
          order={current} owner={false} intakeClosed={data.intakeClosed} newEpisode={() => navigate('/orders?new=EPISODE&expand=1&kit=' + encodeURIComponent(current.id))} />
        <OrderSupport key={current.id} order={current} />
      </> : <p className="creator-card p-5" role="alert">This project is unavailable in your account.</p>}
    </div>
  );
}

export function OrdersPage() {
  const { user, workspace } = useStudioSession();
  const owner = user?.role === 'OWNER';
  const enabled = (owner || user?.role === 'CLIENT') && (workspace.billing === 'sandbox' || workspace.billing === 'stripe_test');
  const detail = useRef<HTMLDivElement>(null);
  const [query] = useSearchParams();
  const target = owner ? query.get('project') : null;
  const [selected, setSelected] = useState<string | null>(target);
  const pending = useRef(target);
  useEffect(() => {
    pending.current = target;
    setSelected(target);
  }, [target]);
  const list = useQuery({
    queryKey: ['billing-orders', workspace.id, user?.id],
    queryFn: () => request<BillingOrdersView>('GET', ordersUrl + '?omitScripts=1'),
    enabled,
    refetchInterval: ({ state }) => state.data?.orders.some((order) =>
      order.production && ['QUEUED', 'RUNNING', 'QA'].includes(order.production.state)) ? 10_000 : 20_000,
    retry: false,
  });
  const now = Date.now();
  const orders = (list.data?.orders ?? []).filter((item) => owner || item.memberId === user?.id)
    .sort((a, b) => Number(needsAction(b, owner, now)) - Number(needsAction(a, owner, now)));
  const current = selected !== null ? orders.find(order => order.id === selected) : orders[0];
  useEffect(() => {
    if (!owner || !current || current.id !== pending.current) return;
    const handle = requestAnimationFrame(() => {
      pending.current = null;
      detail.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(handle);
  }, [current?.id, owner]);
  // A fresh brief or a status change must never switch the active order during a review.
  useEffect(() => {
    if (current && !selected) setSelected(current.id);
  }, [current?.id, selected]);
  if (!enabled) return <p>Orders are unavailable in this workspace.</p>;
  const notice = list.isPending ? <p role="status" className={hint}>Loading projects…</p> : list.isError ? (
    <div className="space-y-3">
      <Message error={list.error} />
      <button type="button" className={other} onClick={() => void list.refetch()}>Try again</button>
    </div>
  ) : null;
  if (!owner) return (
    <div className="space-y-5 wrap-anywhere">
      {notice}
      {list.data && <ClientWorkspace orders={orders} data={list.data} now={now} lastSync={list.dataUpdatedAt} />}
      <p className="text-xs text-slate-600">Test workspace · All prices are in USD. No real payments are taken.</p>
    </div>
  );
  const pick = (id: string) => {
    if (!orders.some(order => order.id === id)) { void list.refetch(); setSelected(id); return; }
    setSelected(id);
    requestAnimationFrame(() => {
      detail.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: 'start' });
    });
  };
  const attention = orders.filter((order) => needsAction(order, owner, now)).length;
  return (
    <div className="mx-auto max-w-5xl space-y-5 wrap-anywhere">
      {workspace.kind === 'customer' ? (
        <header className="studio-order-top">
          <div>
            <p className="studio-kicker">Production</p>
            <h1>Client orders</h1>
            <p className={hint}>{attention ? `${attention} awaiting your action · ` : ''}
              {workspace.billing === 'sandbox' ? 'Sandbox' : 'Stripe test'} · All prices are in USD. No real payments are taken.</p>
          </div>
          {!!orders.length && <a href="#order-list" className="studio-jump">View orders · {orders.length}</a>}
        </header>
      ) : (
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Client orders</h1>
            <p className={hint}>{attention ? `${attention} awaiting your action` : 'Quotes, production and delivery'}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link className="inline-flex min-h-11 items-center text-sm font-medium underline" to="/command">Command centre</Link>
            {workspace.storefront && <Link className="inline-flex min-h-11 items-center text-sm font-medium underline" to="/growth">Growth</Link>}
            <Link className="inline-flex min-h-11 items-center text-sm font-medium underline" to="/billing">Billing</Link>
          </div>
        </header>
      )}
      {notice}
      <StudioHealth pick={pick} automation={list.data?.automation} />
      <OwnerReports pick={pick} />
      <StudioSimulation />
      <StudioProtection pick={pick} />
      {!list.data?.safetyStopped && <AutomationControl key={String(list.data?.paused) + '-' + list.data?.intakeVersion}
        owner={owner} paused={list.data?.paused} intakeVersion={list.data?.intakeVersion} />}
      {list.data?.metrics && <OrderMetrics metrics={list.data.metrics} />}
      {list.data && <StudioProfit orders={orders} />}
      {list.data && (current ? (
        <div id="order-list" tabIndex={-1} className="grid min-w-0 items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <OrderList orders={orders} owner={owner} current={current.id} pick={setSelected} now={now} />
          <div ref={detail} tabIndex={-1} className="min-w-0 scroll-mt-20">
            <OrderDetail key={`${current.id}-${current.status}-${current.quoteVersion}-${current.previewVersion}`} order={current} owner={owner} paused={list.data.paused} newEpisode={() => {}} />
          </div>
        </div>
      ) : selected !== null ? <p className={orderCard} role="alert">
        This order is unavailable. <Link className="font-semibold underline" to="/orders" onClick={() => setSelected(null)}>View all orders</Link>
      </p> : workspace.kind !== 'customer' ? <p className={orderCard + ' text-sm text-stone-600'}>No briefs yet. New requests will appear here.</p> : <section className={orderCard + ' studio-order-empty'}>
        <h2>No briefs yet</h2>
        <p>New requests will appear here.</p>
      </section>)}
    </div>
  );
}
