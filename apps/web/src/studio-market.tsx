import { StudioBrand } from './studio-brand.tsx';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PRODUCT_NAME } from './product.ts';
import { attribution, calendar, cleanPlan, dollars, estimate, marketAccess, offerChanges, segmentOf, segments, type ChannelPlan, type OfferChange, type Segment, type Showcase } from './studio-market-model.ts';
import { StudioReel } from './studio-reel.tsx';
import { StyleSketch } from './studio-wizard-art.tsx';
import { looks, voices } from './studio-wizard-data.ts';
import { Narrators } from './studio-wizard-tools.tsx';
import './studio-market.css';

type Props = { onSignIn: () => void; onJoined: () => void };
type Visit = { show: Showcase; token: string };
type Progress = 'editing' | 'working' | 'queued';

const visitKey = 'studio-showcase-visit';
function remember(value?: string) {
  try {
    if (value) sessionStorage.setItem(visitKey, value);
    else sessionStorage.removeItem(visitKey);
  } catch { /* Storage is optional in private browsing. */ }
}

async function showcase<T>(path: string, body?: object): Promise<T> {
  const res = await fetch('/api/showcase' + path, {
    mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    ...(body && { method: 'POST', headers: { 'x-studio-action': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    if (res.status === 401 || res.status === 404 || res.status === 410) remember();
    throw new Error(typeof data?.message === 'string' ? data.message : 'The studio could not complete that request. Please try again.');
  }
  return data as T;
}

async function begin(segment: Segment) {
  const show = await showcase<Showcase>('');
  const prefix = segment + '/';
  try {
    const saved = sessionStorage.getItem(visitKey);
    if (saved?.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(saved.slice(prefix.length))) return { show, token: saved.slice(prefix.length) };
  } catch { /* Use the current page only. */ }
  const { token } = await showcase<{ token: string }>('/visit', { segment, ...attribution(window.location.search) });
  remember(prefix + token);
  return { show, token };
}

function Arrow() {
  return <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
    <path d="M3 12h17m-7-7 7 7-7 7" />
  </svg>;
}

function Masthead({ name, segment, onSignIn }: Pick<Props, 'onSignIn'> & { name: string; segment: Segment }) {
  const { source, campaign, referral } = attribution(window.location.search);
  const query = new URLSearchParams();
  if (source) query.set('utm_source', source);
  if (campaign) query.set('utm_campaign', campaign);
  if (referral) query.set('ref', referral);
  return <header className="sm-frame sm-mast">
    <a href="#showcase" className="sm-brand">
      <StudioBrand name={name} />
    </a>
    <nav aria-label="Who we work with">
      {(Object.keys(segments) as Segment[]).map(key => <a key={key} aria-current={key === segment ? 'page' : undefined}
        href={key === segment ? '#showcase' : '/start/' + key + (query.size ? '?' + query : '')}>{segments[key].label}</a>)}
    </nav>
    <button type="button" onClick={onSignIn}>Sign in <Arrow /></button>
  </header>;
}

export function MonthPlan({ plan, offer }: { plan: ChannelPlan; offer: Showcase['offer'] }) {
  const amounts = estimate(offer, plan.episodes);
  return <aside className="sm-summary" aria-labelledby="month-plan">
    <p className="sm-label">Four-week preview</p>
    <h3 id="month-plan">{plan.name.trim() || 'Your channel'}</h3>
    <p className="sm-note">{looks[plan.look].label} illustration · {voices[plan.voice].label} narration</p>
    <ol>{calendar(plan).map(slot => <li key={slot.day}><span>Day {slot.day}</span>{slot.title}</li>)}</ol>
    <dl aria-live="polite">
      <div><dt>30-second sample</dt><dd>{dollars(offer.sampleCents)}</dd></div>
      <div><dt>{plan.episodes} × {offer.episodeMinutes}-minute episode{plan.episodes > 1 ? 's' : ''}</dt>
        <dd>{dollars(offer.episodeCents * plan.episodes)}</dd></div>
      <div><dt>Eligible sample credit</dt><dd>−{dollars(amounts.credit)}</dd></div>
      <div className="sm-total"><dt>Estimated total</dt><dd>{dollars(amounts.total)}</dd></div>
    </dl>
    <p className="sm-note">Test prices in USD. With the sample credit, your first episode would cost {dollars(amounts.first)} in test credit. Each order requires a separate quote and your approval. Other lengths need a custom quote.</p>
  </aside>;
}

function Brief({ plan, edit, segment }: { plan: ChannelPlan; edit: (p: Partial<ChannelPlan>) => void; segment: Segment }) {
  return <>
    <div className="sm-pair">
      <label>Channel name<input type="text" required maxLength={60} value={plan.name} onChange={e => edit({ name: e.target.value })} placeholder="Your channel or brand" /></label>
      <label>Niche or audience<input type="text" required maxLength={80} value={plan.niche} onChange={e => edit({ niche: e.target.value })} placeholder={segments[segment].example} /></label>
    </div>
    <label>Your first story<textarea required maxLength={200} rows={3} value={plan.topic} onChange={e => edit({ topic: e.target.value })}
      placeholder="Why is there a lighthouse in the middle of the desert?" /></label>
    <fieldset>
      <legend>Episodes in four weeks</legend>
      <div className="sm-frequency">{([1, 2, 4, 8] as const).map(n =>
        <button key={n} type="button" aria-pressed={plan.episodes === n} onClick={() => edit({ episodes: n })}>{n}</button>)}</div>
      <p className="sm-note">Use fictional details for this test. Planning doesn’t schedule production or reserve funds.</p>
    </fieldset>
  </>;
}

function Direction({ plan, edit }: { plan: ChannelPlan; edit: (p: Partial<ChannelPlan>) => void }) {
  return <>
    <fieldset>
      <legend>Illustration style</legend>
      <div className="sm-looks">
        {(Object.keys(looks) as ChannelPlan['look'][]).map(look => <button key={look} type="button" aria-pressed={plan.look === look}
          onClick={() => edit({ look })}>
          <StyleSketch styleKey={look}/><span>{looks[look].label}</span>
        </button>)}
      </div>
    </fieldset>
    <fieldset><legend>Narration</legend><Narrators selected={plan.voice} choose={voice => edit({ voice })} /></fieldset>
  </>;
}

export function ChangedOffer({ changes }: { changes: OfferChange[] }) {
  if (!changes.length) return null;
  return <div className="sm-changes" role="status">
    <strong>Review the updated details</strong>
    <table>
      <thead><tr><th scope="col">Term</th><th scope="col">Before</th><th scope="col">Now</th></tr></thead>
      <tbody>{changes.map(({ label, before, now }) => <tr key={label}>
        <th scope="row">{label}</th><td>{before}</td><td>{now}</td>
      </tr>)}</tbody>
    </table>
    <p>Your channel idea is saved. Review these changes before continuing.</p>
  </div>;
}

function Planner({ visit: { token, show }, segment, onJoined, onSignIn, plan, edit, step, move, progress, update, restart, refresh }:
  Props & { visit: Visit; segment: Segment; plan: ChannelPlan; edit: (p: Partial<ChannelPlan>) => void; step: number; move: (s: number) => void;
    progress: Progress; update: (p: Progress) => void; restart: () => void; refresh: (v: Visit) => void }) {
  const open = show.mode === 'open' && show.open;
  const busy = progress === 'working';
  const [changes, setChanges] = useState<OfferChange[]>([]);
  const [saved, setSaved] = useState(false);
  const [contact, setContact] = useState(false);
  const [error, setError] = useState('');
  const email = useRef<HTMLInputElement>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (step === 0) {
      const config = cleanPlan(plan);
      if (!config.name || !config.niche || !config.topic) return setError('Fill in all three fields before continuing.');
      edit(config);
      return move(1);
    }
    // Capture the fields before disabling the form. Never put credentials
    // into visit state or send them when the reviewed terms have changed.
    const form = step === 2 ? new FormData(event.currentTarget) : null;
    const displayName = String(form?.get('displayName') ?? '').trim();
    if (form && !displayName) return setError('Enter your name to continue.');
    update('working');
    let next: Progress = 'editing';
    let joining = false;
    try {
      const latest = await showcase<Showcase>('');
      const differences = offerChanges(show, latest, plan.episodes);
      if (!form) await showcase('/plan', { token, config: cleanPlan(plan) });
      refresh({ token, show: latest });
      if (!form || differences.length) {
        setChanges(differences);
        move(2);
        return;
      }
      joining = true;
      const result = await showcase<{ status: 'waitlisted' | 'joined' }>('/join', {
        token, email: String(form.get('email')).trim(), contact, displayName,
        ...(open && { password: form.get('password') }),
      });
      remember();
      if (result.status === 'joined') onJoined();
      else if (result.status === 'waitlisted') {
        // Capacity can change between the offer read and the locked join.
        refresh({ token, show: { ...latest, open: false, remaining: 0 } });
        next = 'queued';
        move(2);
      } else setError('Please check your account before trying again.');
    } catch (e) {
      setError(e instanceof TypeError
        ? joining ? 'The connection dropped before we could confirm your request. If you created a test account, try signing in first.'
          : 'We couldn’t check the current offer. Your idea is still here. Check your connection and try again.'
        : (e as Error).message);
    } finally { update(next); }
  }
  async function save() {
    if (!email.current?.reportValidity() || busy || !contact) return;
    setError('');
    update('working');
    try {
      await showcase('/save', { token, email: email.current.value.trim(), contact: !saved });
      setContact(!saved);
      setSaved(!saved);
    } catch (e) { setError((e as Error).message); }
    finally { update('editing'); }
  }
  const stepTitle = ['Sketch your channel', 'Choose the direction', open ? 'Save your channel' : 'Join the waitlist'];
  if (progress === 'queued') return <section className="sm-frame sm-confirm" role="status">
    <p className="sm-label">Beta access</p>
    <h2>You’re on the waitlist.</h2>
    <p>No new account was created. {show.accountMail ? 'If approved, check your email for a private invitation.' : 'If approved, ask the studio owner for your private link.'} Open the newest link in a signed-out browser within 48 hours to review your brief.</p>
    <p className="sm-note">{!show.accountMail && 'This sandbox sends no email. '}Applying does not place an order, reserve credit or start production.</p>
    <button className="sm-cta" type="button" onClick={onSignIn}>Back to sign in <Arrow /></button>
  </section>;
  return <div className="sm-frame sm-layout">
    <form className="sm-form" onSubmit={submit}>
      <header>
        <p className="sm-label">Step 0{step + 1} of 03</p>
        <h2>{stepTitle[step]}</h2>
      </header>
      {step === 2 && <ChangedOffer changes={changes} />}
      {step === 0 && <Brief plan={plan} edit={edit} segment={segment}/>}
      {step === 1 && <fieldset className="sm-direction" disabled={busy}><Direction plan={plan} edit={edit}/></fieldset>}
      {step === 1 && <p className="sm-note">Reviewing saves your creative preferences to the test studio. A sample order will produce a marked test clip with synthetic sound.</p>}
      <div hidden={step !== 2}>
        <fieldset className="sm-account" disabled={step !== 2 || busy}>
          <p>{open ? 'Create a test account to review your sample brief. Registration is free and starts no orders. Your test wallet starts empty.' :
            (show.mode === 'beta' ? 'This beta is invite-only.' : 'New test accounts are temporarily on hold.') +
            (show.accountMail ? ' The owner reviews requests. Check your email for an invitation if approved.' :
              ' The owner reviews requests and shares private links directly. No email will be sent.')}</p>
          {open && show.accountMail && <p className="sm-note">Use an email you can access. Open the verification link and set a new password to finish signing up.</p>}
          <div className="sm-pair">
            <label>Display name<input name="displayName" autoComplete="name" required maxLength={80} /></label>
            <label>Email<input ref={email} name="email" readOnly={saved} autoCapitalize="none" autoComplete="email" type="email" required maxLength={254} /></label>
          </div>
          {open && step === 2 && <label>Create a password<input type="password" autoComplete="new-password" name="password" minLength={12} maxLength={128} required />
            <span className="sm-note">Use 12–128 characters. Choose a password just for this test.</span></label>}
          <div>
            <label className="sm-check"><input type="checkbox" checked={contact} disabled={saved} onChange={e => setContact(e.target.checked)} />
              I’d like occasional studio updates and reminders about this plan.</label>
            <p className="sm-note">{show.accountMail ? 'Optional. You’ll still receive account and delivery emails.' : 'Optional. This test studio previews messages locally and sends no emails.'}</p>
            {contact && <button type="button" className="sm-text" onClick={save}>
              {saved ? 'Withdraw permission and edit email' : 'Save a reminder request'}</button>}
            {saved && <p role="status">Reminder preference saved. You can finish signing up here.</p>}
          </div>
        </fieldset>
      </div>
      <a className="sm-breakdown" href="#month-plan">
        <span>View four-week estimate</span> <strong>{dollars(estimate(show.offer, plan.episodes).total)} USD</strong>
      </a>
      {plan.episodes > 1 && show.remaining < plan.episodes &&
        <p className="sm-note">A recurring plan of this size is currently unavailable. You can still plan individual quotes.</p>}
      {error && <div role="alert">
        <p>{error}</p>
        <button type="button" className="sm-text" onClick={restart}>Start a fresh visit with this idea</button>
      </div>}
      <div className="sm-actions">
        {step > 0 && <button type="button" disabled={busy} onClick={() => { setError(''); move(step - 1); }}>Back</button>}
        <button type="submit" className="sm-cta" disabled={busy}>
          {busy ? 'Saving…' : step === 0 ? 'Choose look & voice' : step === 1 ? 'Review my plan' : open ? 'Create test account' : 'Join waitlist'}
          <Arrow />
        </button>
      </div>
      <p className="sm-note">{marketAccess(show)} · No real payments or production</p>
    </form>
    <MonthPlan plan={plan} offer={show.offer} />
  </div>;
}

export function StudioMarket({ onSignIn, onJoined }: Props) {
  const segment = segmentOf(window.location.pathname);
  const copy = segments[segment];
  const [visit, setVisit] = useState<Visit | null>(null);
  const [failed, setFailed] = useState(false);
  const [step, setStep] = useState(0);
  const [progress, update] = useState<Progress>('editing');
  const [plan, setPlan] = useState<ChannelPlan>({ name: '', niche: '', topic: '', look: 'editorial', voice: 'studio', episodes: segment === 'creators' ? 1 : 4 });
  const planning = useRef<HTMLElement>(null);
  const start = useRef<Promise<Visit> | null>(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let mounted = true;
    // Keep the first touch stable across development StrictMode effects.
    start.current ??= begin(segment);
    start.current.then(v => { if (mounted) setVisit(v); }, () => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [segment, attempt]);
  function restart() {
    // Recheck intake and forget stale credentials. Never resubmit a registration.
    remember();
    start.current = null;
    setVisit(null);
    setFailed(false);
    update('editing');
    move(0);
    retry(n => n + 1);
  }
  function edit(change: Partial<ChannelPlan>) { setPlan(previous => ({ ...previous, ...change })); }
  function move(target: number) {
    setStep(target);
    requestAnimationFrame(() => {
      planning.current?.focus({ preventScroll: true });
      planning.current?.scrollIntoView({ block: 'start' });
    });
  }
  const offer = visit?.show.offer;
  const name = visit?.show.name || PRODUCT_NAME;
  return <main className="studio-market" id="showcase">
    <Masthead segment={segment} name={name} onSignIn={onSignIn}/>
    <div className="sm-frame sm-hero">
      <div className="sm-copy" data-segment={segment}>
        <p className="sm-label">Illustrated documentaries</p>
        <h1>{copy.line}<br/><em>{copy.ending}</em></h1>
        <p>{copy.intro}</p>
        <button className="sm-cta" onClick={() => move(step)} type="button">
          {progress === 'queued' ? 'View application' : step === 0 ? 'Plan my video' : 'Continue planning'} <Arrow />
        </button>
        <small>{visit && marketAccess(visit.show) + ' · '}Test clips only · No real charges</small>
      </div>
      <div className="sm-reel">
        <StudioReel onChoose={topic => {
          if (progress === 'editing') { edit({ topic }); move(0); }
          else move(step);
        }} />
      </div>
    </div>
    {offer && <section className="sm-frame sm-terms" aria-label="Sample and episode prices">
      <div><strong>{dollars(offer.sampleCents)}</strong><span>30-second sample · Test USD</span></div>
      <div><strong>{dollars(offer.episodeCents)}</strong><span>{offer.episodeMinutes}-minute episode · Test USD</span></div>
      <div><strong>{offer.deliveryDays} day{offer.deliveryDays === 1 ? '' : 's'}</strong><span>First preview after acceptance</span></div>
      <div><strong>{offer.revisionLimit}</strong><span>Included revision{offer.revisionLimit === 1 ? '' : 's'}</span></div>
    </section>}
    <section className="sm-paper" tabIndex={-1} ref={planning} id="planner" aria-label="Plan your first sample">
      {visit ? <Planner {...{ visit, segment, onJoined, onSignIn, plan, edit, step, move, progress, update, restart }} refresh={setVisit}/> :
        <div className="sm-frame sm-confirm" role="status">
          <p>{failed ? 'The planner is unavailable. Try again or sign in to an existing account.' : 'Checking the current studio offer…'}</p>
          {failed && <button className="sm-cta" type="button" onClick={restart}>Try again <Arrow /></button>}
        </div>}
    </section>
    {offer && <section className="sm-frame sm-questions" aria-label="Before your first order">
      <h2>Before you order</h2>
      <div>
        <details>
          <summary>What will I see in this beta?</summary>
          <p>The illustrated scenes above are concepts. Once you join, you can try the quote, review and download process with a 30-second test clip. This studio uses simulated funds and synthetic media.</p>
        </details>
        <details>
          <summary>How does the sample credit work?</summary>
          <p>Approve your test sample and its credit can reduce your first full episode by up to {dollars(estimate(offer, 1).credit)}. Check the credit on your quote before accepting. Only one sample counts.</p>
        </details>
        <details>
          <summary>What happens after I accept a quote?</summary>
          <p>The studio reserves your test credit and prepares a private preview. Review it, request any included changes, then approve the final cut to settle the order and download your MP4. You control publishing.</p>
        </details>
      </div>
    </section>}
    <footer className="sm-frame sm-end"><span>{name}{visit && ' · ' + marketAccess(visit.show)}</span><button type="button" onClick={onSignIn}>Sign in <Arrow /></button></footer>
  </main>;
}
