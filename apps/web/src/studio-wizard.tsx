import type { BillingOrderKind, BillingOrdersView, StudioKit, StudioOffer } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { ordersUrl } from './studio-orders.ts';
import { StyleSketch } from './studio-wizard-art.tsx';
import { cleanKit, defaultKit, kitError, looks, quotePayload, scriptLimit, stepError, validColor, voices, type Draft } from './studio-wizard-data.ts';
import { Narrators, WritingAid } from './studio-wizard-tools.tsx';
import './studio-wizard.css';

export type StudioWizardProps = {
  initialKind: BillingOrderKind;
  initialKit?: StudioKit;
  initialStep?: 'brand';
  standardOffer?: StudioOffer;
  automation?: BillingOrdersView['automation'];
  adaptive?: boolean;
  nativeSamples?: boolean;
  cancel: (() => void) | null;
  submit: (data: object) => void;
  pending: boolean;
  error: Error | null;
};

const steps = ['Story', 'Brand', 'Voice', 'Review'];
const headings = ['What’s your story?', 'Set the visual direction', 'Choose your narration', 'Review your brief'];
const colors = ['#087867', '#2D588E', '#8A6398', '#DC6544', '#E3A235', '#13253A'];
type EditProps = { draft: Draft; change: (patch: Partial<Draft>) => void };

function Story({ draft, change, offer }: EditProps & { offer?: StudioOffer }) {
  const episode = draft.kind === 'EPISODE';
  return <>
    <div className="sw-formats">
      {(['SAMPLE', 'EPISODE'] as const).map(kind => (
        <button type="button" key={kind} aria-pressed={draft.kind === kind} onClick={() => change({ kind })}>
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {kind === 'SAMPLE' ? <><circle cx="12" cy="12" r="9"/><path d="M10 8v8l6-4z"/></> :
              <><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 4v16m12-16v16M2 9h4m12 0h4M2 15h4m12 0h4"/></>}
          </svg>
          <span><strong>{kind === 'SAMPLE' ? 'Paid sample' : 'Full episode'}</strong>
            <small>{kind === 'SAMPLE' ? '30 seconds' : offer && draft.standard ? offer.episodeMinutes + ' min' : 'Choose a length'}</small>
          </span><span className="sw-dot"/>
        </button>
      ))}
    </div>
    <label className="sw-field">
      <span>Video brief <small>{draft.brief.length.toLocaleString('en-US')} / 5,000</small></span>
      <textarea rows={5} maxLength={5000} name="brief" value={draft.brief} onChange={e => change({ brief: e.target.value })}
        placeholder="What should viewers discover? Add key moments, details to include or anything to avoid." required/>
    </label>
    <WritingAid task="topic" draft={draft} apply={brief => change({ brief })}/>
    {offer && <fieldset className="sw-pricing">
      <legend>Production format</legend>
      <div className="sw-inline">
        <label><input type="radio" name="offer" checked={draft.standard} onChange={() => change({ standard: true })}/> Studio format · instant quote</label>
        <label><input type="radio" name="offer" checked={!draft.standard} onChange={() => change({ standard: false })}/> Custom quote</label>
      </div>
    </fieldset>}
    {episode && !draft.standard && <label className="sw-field">
      Target length (minutes)
      <input type="number" name="duration" inputMode="numeric" min="1" max="120" step="1" value={draft.minutes} onChange={e => change({ minutes: e.target.value })}/>
    </label>}
  </>;
}

const kitUrl = ordersUrl + '/kit';
function SavedKit({ value, apply }: { value: StudioKit; apply: (kit: StudioKit) => void }) {
  const { workspace, user } = useStudioSession();
  const client = useQueryClient();
  const queryKey = ['order-kit', workspace.id, user?.id];
  const [confirm, setConfirm] = useState(false);
  const read = useQuery({ queryKey, queryFn: () => request<{ kit: StudioKit | null }>('GET', kitUrl), retry: false });
  const write = useMutation({
    mutationFn: (kit: StudioKit | null) => request<{ kit: StudioKit | null }>('POST', kitUrl, { kit }),
    onSuccess: async data => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      setConfirm(false);
    },
  });
  const saved = read.data?.kit;
  const same = saved && JSON.stringify(cleanKit(saved)) === JSON.stringify(cleanKit(value));
  return (
    <div className="sw-kit">
      <strong>Reusable brand kit</strong>
      <p className="sw-hint">Save your brand, colours, look and narrator for future briefs. Existing orders stay unchanged.</p>
      <div className="sw-inline">
        {confirm ? <>
          <span>Remove this saved kit?</span>
          <button type="button" className="sw-link sw-delete" disabled={write.isPending} onClick={() => write.mutate(null)}>Yes, remove</button>
          <button type="button" className="sw-link" disabled={write.isPending} onClick={() => setConfirm(false)}>Keep it</button>
        </> : <>
          {saved && !same && <button type="button" className="sw-light" disabled={write.isPending} onClick={() => { apply(saved); write.reset(); }}>Use {saved.name || 'saved kit'}</button>}
          <button type="button" className="sw-light" disabled={!!same || read.isPending || read.isError || write.isPending || !!kitError(value)}
            onClick={() => write.mutate(cleanKit(value))}>
            {read.isPending ? 'Loading kit…' : write.isPending ? 'Saving…' : same ? 'Kit saved ✓' : saved ? 'Replace saved kit' : 'Save brand kit'}
          </button>
          {saved && <button type="button" className="sw-link" disabled={write.isPending} onClick={() => setConfirm(true)}>Remove saved kit</button>}
        </>}
      </div>
      {read.isError && <p role="alert">Your kit could not load. <button type="button" className="sw-link" onClick={() => void read.refetch()}>Try again</button></p>}
      {write.error && <p role="alert">{write.error.message}</p>}
      {write.isSuccess && !write.data.kit && <p role="status">Saved kit removed. Your current brief is intact.</p>}
    </div>
  );
}

function Brand({ draft, change }: EditProps) {
  const { kit } = draft;
  const update = (patch: Partial<StudioKit>) => change({ kit: { ...kit, ...patch } });
  return <>
    <div className="sw-looks">
      {(Object.keys(looks) as StudioKit['look'][]).map(look => (
        <button type="button" aria-pressed={kit.look === look} key={look} onClick={() => update({ look })}>
          <span className="sw-image"><StyleSketch styleKey={look} accent={kit.color}/></span>
          <strong>{looks[look].label} <span className="sw-dot"/></strong><small>{looks[look].detail}</small>
        </button>
      ))}
    </div>
    <p className="sw-hint">These illustrations show a creative direction. Your finished scenes will follow the brief and production format.</p>
    <SavedKit value={kit} apply={kit => change({ kit })}/>
    <div className="sw-columns">
      <label className="sw-field">Brand or channel name<input value={kit.name} maxLength={80} placeholder="Optional" onChange={e => update({ name: e.target.value })}/></label>
      <label className="sw-field">Tone<input value={kit.tone} maxLength={120} placeholder="Curious and conversational" onChange={e => update({ tone: e.target.value })}/></label>
    </div>
    <label className="sw-field">Who’s watching?<input value={kit.audience} maxLength={200} placeholder="Describe your audience" onChange={e => update({ audience: e.target.value })}/></label>
    <fieldset className="sw-palette">
      <legend>Brand colour</legend>
      <div className="sw-inline">
        <label className="sw-colour"><input type="color" aria-label="Pick a custom brand colour" value={validColor(kit.color) ? kit.color : defaultKit.color} onChange={e => update({ color: e.target.value })}/></label>
        <input type="text" aria-label="Brand colour in hexadecimal" autoComplete="off" maxLength={7} value={kit.color} onChange={e => update({ color: e.target.value })}/>
        <div className="sw-swatches">{colors.map(color => (
          <button type="button" key={color} aria-pressed={color === kit.color.toUpperCase()} aria-label={'Use colour ' + color} onClick={() => update({ color })}>
            <span style={{ background: color }}/>
          </button>
        ))}</div>
      </div>
    </fieldset>
    {!draft.standard && <label className="sw-field">
      Style and voice
      <textarea rows={2} value={draft.style} maxLength={500} placeholder="Any custom direction beyond the look and narrator you select?" onChange={e => change({ style: e.target.value })}/>
    </label>}
  </>;
}

function Narration({ draft, change, native }: EditProps & { native: boolean }) {
  const limit = scriptLimit(draft.kind);
  const words = draft.script.trim() ? draft.script.trim().split(/\s+/).length : 0;
  return <>
    <Narrators selected={draft.kit.voice} choose={voice => change({ kit: { ...draft.kit, voice } })}/>
    <label className="sw-field">
      <span>Script or outline <small>Optional</small></span>
      <textarea rows={6} placeholder="Paste your script or outline the moments you want to hear." maxLength={limit} value={draft.script}
        onChange={e => change({ script: e.target.value })}/>
      <span><small>{words} {words === 1 ? 'word' : 'words'}</small><small>{draft.script.length} / {limit.toLocaleString('en-US')}</small></span>
    </label>
    {draft.kind === 'SAMPLE' && <p className="sw-hint">{native
      ? 'Plan three 10-second beats. The studio may shorten your wording to fit the 30-second sample.'
      : 'About 60 to 75 spoken words fit in 30 seconds. Your script guides the final edit.'}</p>}
    <WritingAid task="script" draft={draft} apply={script => change({ script })}/>
    <SavedKit value={draft.kit} apply={kit => change({ kit })}/>
  </>;
}

function Review({ draft, edit }: { draft: Draft; edit: (index: number) => void }) {
  const kit = cleanKit(draft.kit);
  const blocks = [
    ['Story', draft.brief.trim()],
    ['Brand', [kit.name, looks[kit.look].label, kit.color, kit.tone, kit.audience, !draft.standard && draft.style.trim()].filter(Boolean).join(' · ')],
    ['Narration', voices[kit.voice].label + ' voice' + (draft.script.trim() ? '\n\n' + draft.script.trim() : ' · Studio-written script')],
  ];
  return <>
    {blocks.map(([label, content], i) => (
      <section className="sw-review" key={label}>
        <div><h3>{label}</h3><button type="button" className="sw-link" aria-label={'Edit ' + label} onClick={() => edit(i)}>Edit</button></div>
        <p>{content}</p>
      </section>
    ))}
    <p className="sw-hint">Requesting a quote is free. You choose whether to reserve funds after reviewing it.</p>
  </>;
}

function Summary({ draft, options }: { draft: Draft; options: StudioWizardProps }) {
  const { standardOffer: offer, adaptive, automation, nativeSamples } = options;
  const sample = draft.kind === 'SAMPLE';
  const standard = draft.standard && offer;
  const minutes = standard ? offer.episodeMinutes : Number(draft.minutes);
  return (
    <aside className="sw-summary" aria-label="Project summary">
      <div className="sw-image"><StyleSketch styleKey={draft.kit.look} accent={draft.kit.color}/><span>Style reference</span></div>
      <div className="sw-details">
        <p className="sw-eyebrow">{sample ? 'Paid sample' : 'Full episode'} · {sample ? '30 seconds' : minutes >= 1 && minutes <= 120 ? minutes + ' min' : 'Custom length'}</p>
        <h3>{draft.kit.name.trim() || looks[draft.kit.look].label}</h3>
        <p>{draft.kit.name.trim() && looks[draft.kit.look].label + ' · '}{voices[draft.kit.voice].label} voice</p>
        <div className="sw-price" aria-live="polite">
          {standard ? <>
            <small>{adaptive ? 'Minimum before credit' : 'Base price before credit'}</small>
            <strong>{formatCents(sample ? offer.sampleCents : offer.episodeCents)}</strong>
            {adaptive && <p>The instant quote may be higher based on production costs.</p>}
            <p>{offer.style}</p>
            <p>{offer.revisionLimit} {offer.revisionLimit === 1 ? 'revision' : 'revisions'} included</p>
            <p>Delivery within {offer.deliveryDays} {offer.deliveryDays === 1 ? 'day' : 'days'} of acceptance</p>
          </> : <>
            <strong>Custom quote</strong>
            <p>The studio will confirm the price, timing and revisions after reading your brief.</p>
          </>}
        </div>
        {standard && automation && <p className="sw-notice" data-test-mode={automation === 'rehearsal'}>
          {automation === 'rehearsal' ? 'Confirming this quote starts a watermarked rehearsal for testing only.' :
            sample && !nativeSamples ? 'The studio team produces your sample after you confirm the quote.' :
              'Production starts automatically when you confirm the quote.'}
        </p>}
        <p className="sw-hint">Your highest-priced delivered sample counts towards your first episode, up to the episode price.</p>
      </div>
    </aside>
  );
}

export function StudioWizard(options: StudioWizardProps) {
  const { initialKind, initialKit, initialStep, standardOffer, cancel, submit, pending, error } = options;
  const [value, setValue] = useState<Draft>(() => ({
    kind: initialKind, kit: initialKit ? cleanKit(initialKit) : defaultKit,
    brief: '', standard: !!standardOffer, minutes: String(standardOffer?.episodeMinutes ?? 30), style: '', script: '',
  }));
  const draft = value.standard && !standardOffer ? { ...value, standard: false } : value;
  const [step, setStep] = useState(initialStep === 'brand' ? 1 : 0);
  const [warning, setWarning] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const navigate = useRef(false);
  useEffect(() => {
    if (!navigate.current) return;
    navigate.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: 'nearest' });
  }, [step]);

  function change(patch: Partial<Draft>) {
    setWarning('');
    setValue(previous => ({ ...previous, ...patch }));
  }
  function go(next: number) {
    if (pending) return;
    setWarning('');
    if (next === 3) {
      for (let i = 0; i < 3; i++) {
        const issue = stepError(i, draft);
        if (issue) { next = i; setWarning(issue); break; }
      }
    }
    navigate.current = next !== step;
    setStep(next);
  }
  function proceed(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (step === 3) {
      if ([0, 1, 2].some(i => stepError(i, draft))) return go(3);
      submit(quotePayload(draft));
      return;
    }
    const issue = stepError(step, draft);
    if (issue) return setWarning(issue);
    go(step === 1 && !draft.brief.trim() ? 0 : step + 1);
  }
  const editor = { draft, change };
  return (
    <form className="studio-wizard" noValidate onSubmit={proceed} aria-busy={pending}>
      <fieldset disabled={pending}>
        <div className="sw-line">
          <nav aria-label="Brief steps">{steps.map((label, index) => (
            <button key={label} type="button" onClick={() => go(index)} aria-current={step === index ? 'step' : undefined}>
              <span>{index + 1}</span>{label}
            </button>
          ))}</nav>
          {cancel && <button type="button" className="sw-link sw-cancel" onClick={cancel}>Cancel</button>}
        </div>
        <div className="sw-layout" data-review={step === 3}>
          <div className="sw-editor">
            <p className="sw-eyebrow">Step {step + 1} of 4</p>
            <h2 tabIndex={-1} ref={heading}>{headings[step]}</h2>
            {step === 0 && <Story {...editor} offer={standardOffer}/>}
            {step === 1 && <Brand {...editor}/>}
            {step === 2 && <Narration {...editor} native={draft.standard && options.automation === 'native' && !!options.nativeSamples}/>}
            {step === 3 && <Review draft={draft} edit={go}/>}
          </div>
          <Summary draft={draft} options={options}/>
          <div className="sw-footer">
            {(warning || step === 3 && error) && <p role="alert">{warning || error?.message}</p>}
            <div className="sw-actions">
              {step > 0 && <button type="button" className="sw-link" onClick={() => go(step - 1)}>← Back</button>}
              <button className="sw-action" type="submit">
                {pending ? 'Sending…' : step === 3 ? draft.standard ? 'Get instant quote' : 'Send private brief' :
                  step === 1 && !draft.brief.trim() ? 'Add your story →' : step === 2 ? 'Review brief →' : 'Continue →'}
              </button>
            </div>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
