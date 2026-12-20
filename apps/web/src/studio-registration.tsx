import type { StudioRegistration } from '@docengine/core';
import { useState } from 'react';
import { request } from './api.ts';
import { primary, secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { orderCard, orderField } from './studio-orders.ts';

const reasons = {
  pricing: 'Check the standard offer and cost settings before sharing a link.',
  paused: 'New client invitations and instant signup are paused. Visitors can still apply.',
  full: 'All places are taken. Increase the limit or wait for an invitation to expire.',
  intake: 'Check the intake and production switches in Operations.',
  slots: 'All production slots are busy. Signup can resume when a slot clears.',
  budget: 'The remaining production budget cannot cover a sample.',
  setup: 'Check the customer workspace and its active owner.',
  workers: 'Check the render worker and scheduler. Both must be running and able to use the studio’s media bucket.',
  storage: 'Check the S3 storage connection before accepting new work.',
} satisfies Record<NonNullable<StudioRegistration['hold']>, string>;

export function clientLimit(raw: string) {
  if (!raw) return null;
  return /^[1-9]\d{0,5}$/.test(raw) && Number(raw) <= 100_000 ? Number(raw) : undefined;
}

type Edit = { version: number; action: 'limit' | 'resume'; input: string };
const action = secondary + ' min-h-11';
const confirm = primary + ' min-h-11';

export function RegistrationControls({ value, mode, refresh }: {
  value: StudioRegistration; mode: 'beta' | 'open'; refresh: () => Promise<unknown>;
}) {
  const [edit, setEdit] = useState<Edit>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const used = value.clients + value.invited;
  const stale = !!edit && value.version !== edit.version;
  const limit = clientLimit(edit?.input ?? '');
  const available = mode === 'beta' ? 'Invitation only' : 'Instant signup';
  const title = value.hold === 'pricing' ? 'Offer unavailable' : value.hold ? 'Waitlist only' : available;
  function begin(next?: Edit['action']) {
    setNotice('');
    setError('');
    setEdit(next ? { version: value.version, action: next, input: String(value.limit ?? '') } : undefined);
  }
  async function save(paused: boolean, limit: number | null) {
    if (busy || stale) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await request('POST', '/api/billing/prospects/registration', { version: value.version, paused, limit });
      setNotice(paused === value.paused ? 'Client limit saved.' : paused ? 'Registration paused.' : 'Registration resumed.');
      setEdit(undefined);
    } catch (err) { setError((err as Error).message); }
    finally {
      try { await refresh(); } finally { setBusy(false); }
    }
  }
  return <section className={orderCard + ' grid items-start gap-5 space-y-0 md:grid-cols-2'} aria-label="Client registration">
    <div className="finance-feature min-w-0 space-y-3 rounded-xl p-4">
      <p className="finance-label">Client registration</p>
      <h2 className="text-2xl font-semibold">{title}</h2>
      <p className="finance-muted">{value.hold ? reasons[value.hold] : mode === 'beta'
        ? 'Review each application before issuing a private link.' : 'Visitors can create test accounts without approval.'}</p>
      <dl className="grid grid-cols-3 gap-2 text-xs">
        {([['Clients', value.clients], ['Invited', value.invited], ['Places left', value.remaining ?? 'No limit']] as const)
          .map(([label, count]) => <div key={label}><dt className="finance-muted">{label}</dt><dd className="font-semibold tabular-nums">{count}</dd></div>)}
      </dl>
      <p className="finance-muted text-xs">Checked {formatDate(value.checkedAt)}</p>
    </div>
    <div className="min-w-0 space-y-3">
      <h3 className="font-semibold">Client limit · {value.limit ?? 'No limit'}</h3>
      <p className="text-xs leading-relaxed text-stone-600">Each client account and unexpired client invitation takes one place. A new account awaiting email verification holds its place for 24 hours. Pausing or lowering the limit keeps existing links, accounts and orders active.</p>
      {stale ? <div role="alert">
        <p>Another owner updated registration. Review the new settings before making a change.</p>
        <button type="button" className={action} disabled={busy} onClick={() => begin()}>Review settings</button>
      </div> : !edit ? <div className="flex flex-wrap gap-2">
        <button type="button" className={action} disabled={busy} onClick={() => begin('limit')}>Edit limit</button>
        <button type="button" className={action} disabled={busy} onClick={() => value.paused ? begin('resume') : void save(true, value.limit)}>
          {value.paused ? 'Resume registration' : 'Pause registration'}
        </button>
      </div> : <form className="space-y-2" onSubmit={e => {
        e.preventDefault();
        if (edit.action === 'resume') void save(false, value.limit);
        else if (limit !== undefined && limit !== value.limit) void save(value.paused, limit);
      }}>
        {edit.action === 'resume' ? <p>{mode === 'beta' ? 'Allow client invitations again? Signup stays invitation only.'
          : 'Allow invitations and automatic signup when capacity and service checks pass?'}</p> : <>
          <label className="block font-medium">Client limit
            <input className={orderField} inputMode="numeric" value={edit.input} disabled={busy}
              onChange={e => setEdit({ ...edit, input: e.target.value })} placeholder="No limit" />
          </label>
          {limit === undefined ? <p role="alert">Enter a whole number from 1 to 100,000 or clear the field.</p> :
            <p className="text-xs">{limit === null ? 'An empty field removes the limit.' : limit <= used ?
              'This limit leaves no places for new clients.' : String(limit - used) + ' places left after saving.'}
              {value.paused && ' Registration will stay paused.'}</p>}
        </>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={confirm} disabled={busy || (edit.action === 'limit' && (limit === undefined || limit === value.limit))}>
            {edit.action === 'resume' ? 'Confirm resume' : 'Save limit'}
          </button>
          <button type="button" className={action} disabled={busy} onClick={() => begin()}>Cancel</button>
        </div>
      </form>}
      <p role="status" className="text-xs">{busy ? 'Saving…' : notice}</p>
      {error && <p role="alert" className="text-red-800">{error}</p>}
    </div>
  </section>;
}
