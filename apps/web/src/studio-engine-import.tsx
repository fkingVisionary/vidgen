import type { StudioEngineDestination, StudioEnginePlan, StudioEnginePreview, StudioEngineRequest } from '@docengine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { primary, secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { canImportPlan, compatibleChannels, episodeCapCents, PlanConflict, planRequest, readEnginePlan, sendPlan, type PlanChannel } from './studio-engine-plan.ts';
import { orderField } from './studio-orders.ts';

type Choices = { channels: PlanChannel[]; episodes: boolean; current?: string };
type Review = { request: StudioEngineRequest; preview: StudioEnginePreview };
const action = primary + ' min-h-11';
const other = secondary + ' min-h-11';
const hint = 'text-sm leading-relaxed text-stone-600';

export function EnginePlanImport(props: Choices) {
  const session = useStudioSession();
  const [open, setOpen] = useState(false);
  if (!canImportPlan(session) || !session.user) return null;
  return <>
    <button type="button" className={other + ' inline-flex items-center gap-2'} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 13V2m-4 4 4-4 4 4M3 12v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/>
      </svg>
      Import engine plan
    </button>
    {open && <PlanDialog key={session.workspace.id + '/' + session.user.id} {...props} member={session.user.id} close={() => setOpen(false)} />}
  </>;
}

const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');

export function PlanSummary({ plan }: { plan: StudioEnginePlan }) {
  let at = 0;
  return <section className="overflow-hidden rounded-xl border border-stone-200" aria-label="Imported outline">
    <div className="bg-stone-900 px-4 py-3 text-white">
      <h3 className="text-base font-semibold">{plan.structure === 'single' ? 'Single film' : 'Anthology · ' + plan.parts.length + ' stories'} · {plan.minutes} min</h3>
      <div className="mt-3 flex gap-1" aria-hidden="true">
        {plan.parts.map((part, index) => <span key={index} style={{ flexGrow: part.seconds }}
          className={'h-1.5 rounded-sm ' + (index % 2 ? 'bg-amber-200' : 'bg-teal-300')}/>)}
      </div>
    </div>
    <ol className="divide-y divide-stone-100">
      {plan.parts.map((part, index) => {
        const start = at;
        at += part.seconds;
        return <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2" key={index}>
          <span className="min-w-0 flex-1 basis-32 font-medium wrap-anywhere">{part.title}</span>
          <span className="text-xs text-stone-600 tabular-nums">{clock(start)} – {clock(at)}</span>
        </li>;
      })}
    </ol>
  </section>;
}

function PlanDialog({ member, channels, episodes, current, close }: Choices & { member: string; close: () => void }) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<StudioEnginePlan>();
  const [id, select] = useState('');
  const [amount, setAmount] = useState('');
  const [review, setReview] = useState<Review>();
  const [consent, agree] = useState(false);
  const [created, setCreated] = useState<StudioEngineDestination>();
  const [error, setError] = useState('');
  const anthology = plan?.structure === 'anthology';
  const choices = plan ? compatibleChannels(channels, plan, episodes) : [];
  const input = plan && choices.some(c => c.id === id) ? planRequest(plan, id, amount) : null;
  const destination = created ?? review?.preview.existing;
  useEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);

  // Preserve a clear starting point when a long outline advances on mobile.
  useEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    if (plan) {
      panel.querySelector('h2')?.focus({ preventScroll: true });
      panel.scrollTop = 0;
    }
  }, [plan, review, created]);
  useEffect(() => {
    if (error) dialog.current?.querySelector<HTMLElement>('[role="alert"]')?.focus();
  }, [error]);

  function reset() {
    agree(false);
    setError('');
    setReview(undefined);
  }
  async function choose(file: File) {
    if (lock.current) return;
    lock.current = true;
    reset();
    setPlan(undefined);
    setAmount('');
    setBusy(true);
    try {
      if (file.size > 16_384) throw new Error();
      const local = readEnginePlan(await file.text());
      setPlan(local);
      select(compatibleChannels(channels, local, episodes).find(c => c.id === current)?.id ?? '');
    } catch {
      setError('Choose an Engine plan .json exported from a single film or anthology. Check the titles and timings in the storyboard before exporting again.');
    } finally { lock.current = false; setBusy(false); }
  }

  async function submit() {
    if (!input || lock.current || destination || (review && !consent)) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      // The confirmation uses exactly the input checked by the server.
      const result = await sendPlan(member, review?.request ?? input, review?.preview);
      if ('digest' in result) setReview({ request: input, preview: result });
      else {
        setCreated(result);
        for (const key of ['projects', 'channels', 'readiness', 'episodes']) void client.invalidateQueries({ queryKey: [key] });
      }
    } catch (reason) {
      reset();
      setError(reason instanceof PlanConflict ? reason.message : review ? 'Couldn’t confirm the import. Check the same plan again to find an existing draft before retrying.'
        : 'Couldn’t check this plan. Check your connection, channel guide, runtime and spending limit, then try again.');
    } finally { lock.current = false; setBusy(false); }
  }

  return <dialog ref={dialog} aria-labelledby="plan-heading" onCancel={event => { event.preventDefault(); if (!busy) close(); }}
    className="m-auto max-h-[90dvh] w-[calc(100%_-_1.5rem)] max-w-lg overflow-y-auto overscroll-contain rounded-2xl bg-white p-4 text-sm text-stone-900 shadow-xl backdrop:bg-stone-950/50 sm:p-6">
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 id="plan-heading" tabIndex={-1} className="text-xl font-semibold tracking-tight">{destination ? 'Production draft' : review ? 'Review import' : 'Import engine plan'}</h2>
        <button type="button" className="min-h-11 px-1 font-medium underline" disabled={busy} onClick={close}>Close</button>
      </div>
      {!review && <>
        {!plan && <p className={hint}>Choose the <b>Engine plan .json</b> file from a submitted storyboard. The file contains the format, titles and timings. Scripts stay in the storyboard.</p>}
        <label className={other + ' relative flex w-fit cursor-pointer items-center focus-within:outline-2 focus-within:outline-offset-2'}>
          {plan ? 'Replace file' : 'Choose plan file'}
          <input className="absolute inset-0 w-full cursor-pointer opacity-0" type="file" accept=".json,application/json" disabled={busy}
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void choose(file); }}/>
        </label>
      </>}
      {plan && <PlanSummary plan={plan}/>}
      {plan && !review && (choices.length ? <>
        <label className="block font-medium">Destination channel
          <select className={orderField} value={id} disabled={busy} onChange={e => { select(e.target.value); reset(); }}>
            <option value="">Choose a channel</option>
            {choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        {anthology && <div>
          <label className="block font-medium">Episode spending limit (USD)
            <input inputMode="decimal" className={orderField} value={amount} disabled={busy}
              onChange={e => { setAmount(e.target.value); reset(); }} placeholder="1.00 – 1000.00"/>
          </label>
          <p className={hint}>This is a ceiling for later production. The channel can enforce a lower limit.</p>
          {amount && episodeCapCents(amount) === null && <p role="alert">Enter US$1 to US$1,000 with up to two decimal places.</p>}
        </div>}
        <button type="button" className={action} disabled={busy || !input} onClick={() => void submit()}>{busy ? 'Checking…' : 'Check plan'}</button>
      </> : <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-950">{anthology && !episodes ?
        'Enable episodes in this studio before importing an anthology.' :
        'This plan needs an active ' + (anthology ? 'anthology' : 'single-film') + ' channel with a matching guide.'}</p>)}
      {review && !review.preview.existing && <div className="space-y-1 rounded-lg bg-stone-100 p-3 wrap-anywhere">
        <p className="font-semibold">{review.preview.channel.name} · Guide v{review.preview.channel.guideVersion}</p>
        {review.preview.capCents !== null && <p>Episode limit · {formatCents(review.preview.capCents)}
          {review.preview.capCents !== review.request.capCents && ' (reduced by the channel)'}</p>}
      </div>}
      {destination ? <div className="space-y-3">
        <p role="status">{created ? 'Draft created. No generation or publishing started.' : 'This plan already has a draft. Open it to check the current settings.'}</p>
        <p className={hint}>{anthology ? 'Starting discovery can use generation credits.' : 'Starting research can incur provider charges.'}</p>
        <Link to={destination.href} className={action + ' inline-flex items-center'}>{anthology ? 'Open episode' : 'Open film'}</Link>
      </div> : review && <>
        <p className={hint}>{anthology ? 'The pitch keeps the story titles and total runtime. Part timings are estimates. Starting discovery later can use generation credits.' :
          'This saves a film idea for manual review. Starting research later can incur provider charges.'} Importing costs nothing and leaves the order unchanged.</p>
        <label className="flex min-h-11 items-center gap-3 font-medium">
          <input className="size-5 shrink-0" type="checkbox" checked={consent} disabled={busy} onChange={e => agree(e.target.checked)}/>
          I have permission to use these titles on this channel and have checked the plan.
        </label>
        {!input && <p role="alert">The channel changed. Go back and check the plan again.</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || !consent || !input} className={action} onClick={() => void submit()}>
            {busy ? 'Saving…' : anthology ? 'Create held pitch' : 'Create film idea'}
          </button>
          <button type="button" className={other} disabled={busy} onClick={reset}>Back</button>
        </div>
      </>}
      {error && <p role="alert" tabIndex={-1} className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      {!plan && busy && <p role="status">Reading file…</p>}
    </div>
  </dialog>;
}
