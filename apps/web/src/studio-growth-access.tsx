import type { StudioRegistration } from '@docengine/core';
import { useEffect, useState, type FormEvent } from 'react';
import { request } from './api.ts';
import { primary, secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { inviteLink } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { decimalCents, orderCard, orderField } from './studio-orders.ts';
import { RegistrationControls } from './studio-registration.tsx';

export interface Prospects {
  accountMail?: true;
  mailQueue?: { pending: number; delayed: number; unconfirmed: number };
  registration: StudioRegistration;
  leads: {
    id: string; displayName: string; email: string; appliedAt: string; source: string; campaign: string;
    referral: string; segment: string; niche: string; contact: boolean; status: 'waitlisted' | 'invited'; inviteId: string | null; expiresAt: string | null;
  }[];
  contacts: { id: string; email: string }[];
  campaigns: { id: string; costCents: number }[];
  mode: 'open' | 'beta';
}
type Lead = Prospects['leads'][number];
type Refresh = { refresh: () => Promise<unknown> };
const hint = 'text-xs leading-relaxed text-stone-600';
const button = primary + ' min-h-11';
const other = secondary + ' min-h-11';
const endpoint = '/api/billing/prospects/';
const targets = [
  ['/start', 'All visitors'], ['/start/creators', 'New creators'],
  ['/start/channels', 'Established channels'], ['/start/agencies', 'Agencies'],
] as const;

// Build from the origin only. A copied campaign must never include an invitation
// fragment, signed-in dashboard URL or tracking tags from a previous visit.
export function campaignLink(origin: string, path: string, source: string, campaign: string, referral: string) {
  const tags = { utm_source: source, utm_campaign: campaign, ref: referral };
  if (!targets.some(t => t[0] === path) || !source || !campaign ||
      Object.values(tags).some(value => value && !/^[a-z0-9_-]{1,64}$/.test(value))) return null;
  const url = new URL(path, new URL(origin).origin);
  for (const [name, value] of Object.entries(tags)) if (value) url.searchParams.set(name, value);
  return url.href;
}

function CopyLink({ url, label }: { url: string; label: string }) {
  const [state, setState] = useState('');
  return <div className="space-y-2">
    <input aria-label={label} className={orderField} readOnly value={url} onFocus={e => e.target.select()} />
    <button type="button" className={other} onClick={async () => {
      try { await navigator.clipboard.writeText(url); setState('Copied'); }
      catch { setState('Select the link and copy it manually.'); }
    }}>Copy {label.toLowerCase()}</button>
    <span className="ml-2 text-xs" role="status">{state}</span>
  </div>;
}

function CampaignSpend({ id, cost, refresh }: Refresh & { id: string; cost?: number }) {
  const [state, setState] = useState('');
  const [error, setError] = useState('');
  const [amount, setAmount] = useState(cost === undefined ? '' : (cost / 100).toFixed(2));
  const cents = decimalCents(amount);
  const invalid = cents === null || cents > 99_999_999;
  const busy = state === 'Saving…';
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || invalid || cost === cents) return;
    setState('Saving…');
    setError('');
    try {
      await request('POST', '/api/billing/campaigns', { id, costCents: cents });
      await refresh();
      setState('Saved');
    } catch (err) {
      setState('');
      setError((err as Error).message);
    }
  }
  return <form onSubmit={save} className="space-y-3 border-t border-stone-200 pt-4">
    <label className="block font-medium">Lifetime spend on {id} (USD)
      <input className={orderField} required inputMode="decimal" value={amount} disabled={busy}
        onChange={e => { setAmount(e.target.value); setState(''); setError(''); }} />
    </label>
    <p className={hint}>All sources using this campaign share one total. Saving replaces the recorded amount and updates acquisition cost. No payment is made.</p>
    {amount && invalid && <p role="alert">Enter 0 to 999999.99 with up to two decimal places.</p>}
    <button type="submit" className={button} disabled={busy || invalid || cost === cents}>
      {cost === undefined ? 'Record spend' : 'Update spend'}
    </button>
    <span role="status" className="ml-2">{state}</span>
    {error && <p role="alert" className="text-red-800">{error}</p>}
  </form>;
}

export function CampaignBuilder({ campaigns, refresh }: Refresh & Pick<Prospects, 'campaigns'>) {
  const [path, setPath] = useState<string>(targets[0][0]);
  const [source, setSource] = useState('youtube');
  const [name, setName] = useState('');
  const [ref, setRef] = useState('');
  const url = typeof window === 'undefined' ? null : campaignLink(window.location.origin, path, source, name, ref);
  const cost = campaigns.find(c => c.id === name)?.costCents;
  return <div className="grid items-start gap-4 md:grid-cols-2">
    <section className={orderCard}>
      <h2 className="text-lg font-semibold">Create a campaign link</h2>
      <label className="block font-medium">Landing page
        <select className={orderField} value={path} onChange={e => setPath(e.target.value)}>
          {targets.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="block font-medium">Source
        <input className={orderField} maxLength={64} autoCapitalize="none" value={source} onChange={e => setSource(e.target.value.toLowerCase())} />
      </label>
      <label className="block font-medium">Campaign
        <input className={orderField} maxLength={64} autoCapitalize="none" placeholder="channel-launch" value={name} onChange={e => setName(e.target.value.toLowerCase())} />
      </label>
      <label className="block font-medium">Referral or affiliate code (optional)
        <input className={orderField} maxLength={64} autoCapitalize="none" value={ref} onChange={e => setRef(e.target.value.toLowerCase())} />
      </label>
      <p className={hint}>Use up to 64 lowercase letters, digits, underscores or hyphens. Keep personal details out of public links. Referrals track interest only. Rewards are off.</p>
      {url ? <CopyLink key={url} url={url} label="Campaign link" /> :
        <p role="status" className="rounded-lg bg-stone-100 p-3">{!name || !source ? 'Enter a source and campaign to build a link.' : 'Check the characters in each field.'}</p>}
    </section>
    <section className={orderCard}>
      <h2 className="text-lg font-semibold">Campaign costs</h2>
      {!campaigns.length ? <p className={hint}>Start with a campaign link, then record its cost here.</p> :
        <ul className="max-h-56 divide-y divide-stone-100 overflow-auto">
          {campaigns.map(c => <li key={c.id}><button className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 text-left" type="button"
            onClick={() => setName(c.id)}><span className="font-medium underline">{c.id}</span>{formatCents(c.costCents)}</button></li>)}
        </ul>}
      {/^[a-z0-9_-]{1,64}$/.test(name) && <CampaignSpend key={name + '/' + cost} id={name} cost={cost} refresh={refresh} />}
    </section>
  </div>;
}

export function StopContact({ id, refresh }: Refresh & { id: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <div>
    <button type="button" className="min-h-11 text-sm font-medium underline disabled:opacity-40" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        await request('POST', endpoint + encodeURIComponent(id) + '/unsubscribe', {});
        await refresh();
      } catch (err) { setError((err as Error).message); }
      finally { setBusy(false); }
    }}>{busy ? 'Updating…' : 'Stop follow-ups'}</button>
    {error && <p role="alert" className="text-red-800">{error}</p>}
  </div>;
}

function Applicant({ lead, refresh, registration }: Refresh & { lead: Lead; registration: StudioRegistration }) {
  const [decision, decide] = useState<{ action: 'invite' | 'archive'; expectedInviteId: string | null }>();
  const confirm = decision?.expectedInviteId === lead.inviteId ? decision?.action : undefined;
  const [issued, setIssued] = useState<{ id: string; url: string; queued: boolean }>();
  const [now, setNow] = useState(Date.now);
  const expires = Date.parse(lead.expiresAt ?? '');
  const active = lead.status === 'invited' && expires > now;
  const blocked = registration.paused || (registration.remaining === 0 && !active);
  const url = active && issued?.id === lead.inviteId ? issued.url : '';
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [active, expires, now]);
  useEffect(() => {
    if (decision && !confirm) decide(undefined);
    if (issued && !url) setIssued(undefined);
  }, [decision, confirm, issued, url]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const invited = lead.status === 'invited';
  // Keep single-use tokens in this applicant's local state, outside both query and mutation caches.
  async function apply() {
    if (!confirm || !decision || busy || (confirm === 'invite' && blocked)) return;
    setBusy(true);
    setError('');
    try {
      const path = endpoint + encodeURIComponent(lead.id) + '/';
      const body = { expectedInviteId: decision.expectedInviteId };
      if (confirm === 'invite') {
        const result = await request<{ token: string; inviteId: string; emailQueued?: true }>('POST', path + 'invite', body);
        await refresh();
        setNow(Date.now());
        setIssued({ id: result.inviteId, queued: !!result.emailQueued, url: inviteLink(window.location.origin, result.token) });
      } else {
        await request('POST', path + 'archive', body);
        await refresh();
      }
      decide(undefined);
    } catch (err) {
      decide(undefined);
      setError((err as Error).message);
      await refresh();
    }
    finally { setBusy(false); }
  }
  return <li className="space-y-2 py-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{lead.displayName}</h3>
      <span className={hint}>{invited ? 'Invited' : 'Waiting'} · {formatDate(lead.appliedAt)}</span>
    </div>
    <p className="wrap-anywhere">{lead.email}</p>
    {invited && <p className={hint}>{active ? 'Link expires ' + formatDate(lead.expiresAt!)
      : 'Link expired or revoked. Replace it to grant access.'}</p>}
    <p className={hint}>{[lead.segment, lead.niche, lead.source, lead.campaign, lead.referral].filter(Boolean).join(' · ')}</p>
    <p className={hint}>{lead.contact ? 'Opted into follow-ups' : 'No promotional follow-ups'}</p>
    {url ? <div className="rounded-xl bg-teal-50 p-3">
      <p role="status">Private single-use link for {lead.email}. {issued?.queued ? 'Invitation email queued. You can also copy the link before leaving.' : 'Copy it before leaving. No email was sent.'} The applicant can open it in a signed-out browser to review their saved brief.</p>
      <CopyLink url={url} label="Invitation link" />
      <button type="button" className="min-h-11 font-medium underline" onClick={() => setIssued(undefined)}>Hide private link</button>
    </div> : confirm ? <div className="space-y-2 rounded-xl bg-stone-100 p-3">
      <p>{confirm === 'archive' ? 'Erase this application’s contact details and revoke any invitation?' :
        (invited ? 'Replace the previous link and invalidate it for ' : 'Create a private client invitation for ') + lead.email + '?'}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || (confirm === 'invite' && blocked)} onClick={() => void apply()}>
          {busy ? 'Saving…' : confirm === 'archive' ? 'Confirm archive' : 'Create invitation'}
        </button>
        <button type="button" className={other} disabled={busy} onClick={() => decide(undefined)}>Cancel</button>
      </div>
    </div> : <div className="flex flex-wrap gap-3">
      <button type="button" className={other} disabled={busy || blocked} onClick={() => { setError(''); decide({ action: 'invite', expectedInviteId: lead.inviteId }); }}>{invited ? 'Replace link' : 'Approve application'}</button>
      <button type="button" className="min-h-11 px-2 underline" disabled={busy} onClick={() => { setError(''); decide({ action: 'archive', expectedInviteId: lead.inviteId }); }}>Archive</button>
    </div>}
    {error && <p role="alert" className="text-red-800">{error}</p>}
  </li>;
}

function MailQueue({ pending, delayed, unconfirmed }: NonNullable<Prospects['mailQueue']>) {
  return <section className={orderCard} aria-label="Email queue">
    <h2 className="text-lg font-semibold">Email queue</h2>
    <dl className="grid gap-2 sm:grid-cols-3">
      {([['Pending', pending], ['Delayed · 2 min or more', delayed], ['Unconfirmed after 5 attempts', unconfirmed]] as const)
        .map(([label, count]) => <div key={label} className="flex items-center justify-between gap-3 rounded-xl bg-stone-50 px-3 py-2 sm:block">
          <dt className={hint}>{label}</dt>
          <dd className="text-lg font-semibold tabular-nums">{count}</dd>
        </div>)}
    </dl>
    <p className={hint}>Pending includes all unexpired emails awaiting confirmation. An email can be both delayed and unconfirmed.</p>
    {(unconfirmed > 0 || delayed > 0) && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
      {unconfirmed > 0 ? 'Retries have stopped for unconfirmed emails. Check the email provider before sending another link.'
        : 'Some emails are taking longer than usual. Check the scheduler and email provider if delays continue.'}
    </p>}
  </section>;
}

export function AccessPanel({ prospects, refresh }: Refresh & { prospects: Prospects }) {
  const [search, setSearch] = useState('');
  const match = (item: string) => item.toLowerCase().includes(search.trim().toLowerCase());
  const leads = prospects.leads.filter(lead => match(lead.email + ' ' + lead.displayName));
  const contacts = prospects.contacts.filter(contact => match(contact.email));
  return <div className="space-y-4">
    <RegistrationControls value={prospects.registration} mode={prospects.mode} refresh={refresh} />
    {prospects.accountMail && prospects.mailQueue && <MailQueue {...prospects.mailQueue} />}
    <label className="block text-sm font-medium">Find an applicant or contact
      <input className={orderField} type="search" value={search} placeholder="Name or email" onChange={e => setSearch(e.target.value)} />
    </label>
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className={orderCard}>
        <h2 className="text-lg font-semibold">Beta applications · {leads.length}</h2>
        <p className={hint}>Only the applicant should receive the link. {prospects.accountMail ? 'Approval queues an invitation email and reserves a client place.' : 'Approval does not reserve a production slot or send email.'}</p>
        {!leads.length ? <p>No matching applications.</p> : <ul className="divide-y divide-stone-200">
          {leads.map(lead => <Applicant key={lead.id} lead={lead} registration={prospects.registration} refresh={refresh} />)}
        </ul>}
      </section>
      <section className={orderCard}>
        <h2 className="text-lg font-semibold">Follow-up consent · {contacts.length}</h2>
        <p className={hint}>Remove consent here if a contact opts out. This clears their suggested follow-ups.</p>
        {!contacts.length ? <p>No matching contacts.</p> : <ul className="divide-y divide-stone-200">
          {contacts.map(c => <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-2 py-1">
            {c.email}<StopContact id={c.id} refresh={refresh} />
          </li>)}
        </ul>}
      </section>
    </div>
  </div>;
}
