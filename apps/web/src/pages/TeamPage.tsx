import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { danger, pill, primary, secondary } from '../components/ui.ts';
import { accountRequest, inviteLink, roleDescription, roleName, useStudioSession, type StudioRole, type StudioUser } from '../studio-account.tsx';

type Member = StudioUser & { active: boolean };
type Invitation = Pick<StudioUser, 'id' | 'email' | 'role'> & { expiresAt: string };
interface TeamView {
  members: Member[];
  invites: Invitation[];
}

const panel = 'min-w-0 space-y-4 rounded-xl border border-stone-200 bg-white p-4 sm:p-5';
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-stone-300 bg-white px-3 text-base font-normal focus:outline-slate-600';
const label = 'text-sm font-medium text-stone-800';

function RolePicker({ role, onChange, inviting }: { role: StudioRole; onChange: (role: StudioRole) => void; inviting?: boolean }) {
  const { workspace } = useStudioSession();
  const clients = workspace.billing === 'sandbox' || workspace.billing === 'stripe_test';
  return (
    <div className="space-y-2">
      <label className={label}>
        Role
        <select className={field} value={role} onChange={(event) => onChange(event.target.value as StudioRole)}>
          {inviting && clients && <option value="CLIENT">Client · orders and billing only</option>}
          <option value="REVIEWER">Reviewer</option>
          <option value="PRODUCER">Producer</option>
          <option value="OWNER">Owner</option>
        </select>
      </label>
      <p className="text-sm text-stone-600">{roleDescription[role]}</p>
    </div>
  );
}

function InvitePerson({ invites, refresh }: { invites: Invitation[]; refresh: () => Promise<Invitation[] | undefined> }) {
  const { workspace } = useStudioSession();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StudioRole>('REVIEWER');
  const [url, setUrl] = useState('');
  const [queued, setQueued] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [expiresAt, setExpiresAt] = useState<string>();
  const address = email.trim().toLowerCase();
  const pending = invites.find((invite) => invite.email === address);

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      const { token, emailQueued } = await accountRequest<{ token: string; emailQueued?: true }>('invites', 'POST', { email: address, role });
      const updated = await refresh();
      setExpiresAt(updated?.find((invite) => invite.email === address)?.expiresAt);
      setQueued(!!emailQueued);
      setUrl(inviteLink(window.location.origin, token));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setError('');
    } catch {
      setError('Select the link and copy it manually.');
    }
  }

  if (url && (!expiresAt || expiresAt === pending?.expiresAt)) return (
    <section className={panel}>
      <h2 className="font-semibold" role="status">Invitation ready</h2>
      <p className="text-sm break-words text-stone-700">{queued ? 'Invitation email queued for ' : 'Send this link privately to '}<strong>{email}</strong>. Anyone with the link can join as {roleName[role].toLowerCase()}. You can only copy it here.</p>
      <input aria-label="Invitation link" className={field} readOnly value={url} onFocus={(event) => event.target.select()} />
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button className={`${primary} min-h-11 grow`} onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
        <button className={`${secondary} min-h-11`} onClick={() => {
          setUrl('');
          setEmail('');
          setError('');
          setCopied(false);
          setRole('REVIEWER');
        }}>Done</button>
      </div>
    </section>
  );
  return (
    <form className={panel} onSubmit={invite}>
      <h2 className="font-semibold">Invite a teammate</h2>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <label className={`block ${label}`}>
          Email
          <input className={field} type="email" autoCapitalize="none" autoComplete="off" required maxLength={254} value={email} onChange={(event) => {
            setEmail(event.target.value);
            setUrl('');
            setCopied(false);
          }} />
        </label>
        <RolePicker role={role} onChange={setRole} inviting />
        {error && <p role="alert" className="text-sm break-words text-red-700">{error}</p>}
        {pending && <p className="text-sm text-amber-900">A new link will cancel the previous invitation to this email.</p>}
        <button type="submit" className={`${primary} min-h-11 w-full`}>{busy ? 'Creating…' : pending ? 'Replace invitation link' : 'Create invitation link'}</button>
      </fieldset>
      <p className="text-xs text-stone-600">{workspace.accountMail && role === 'CLIENT' ? 'This queues a single-use client invitation by email. It expires in 48 hours.' : 'Share the single-use link within 48 hours. No email is sent.'}</p>
    </form>
  );
}

function MemberRow({ member, self, refresh }: { member: Member; self: boolean; refresh: () => void }) {
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState(member.role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);

  async function update(change: { active: boolean } | { role: StudioRole }) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await accountRequest<void>(`members/${encodeURIComponent(member.id)}`, 'PATCH', change);
      refresh();
      setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-semibold break-words">{member.name}{self && ' (you)'}</p>
          <p className="text-sm break-words text-stone-600">{member.email}</p>
          <p className="text-xs text-stone-600">{roleName[member.role]}{!member.active && ' · Access disabled'}</p>
        </div>
        {!self && <button className={`${secondary} min-h-11 shrink-0`} aria-expanded={editing} aria-label={`${editing ? 'Cancel changes for' : 'Manage'} ${member.name}`} disabled={busy} onClick={() => {
          setEditing(!editing);
          setRole(member.role);
          setConfirm(false);
          setError('');
        }}>{editing ? 'Cancel' : 'Manage'}</button>}
      </div>
      {editing && (
        <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-lg bg-stone-50 p-3">
          <p className="text-xs text-stone-600">Changing a role or disabling access signs this person out, cancels their invitations and removes their review assignments.</p>
          {confirm ? <>
            <p className="text-sm break-words">{member.active ? `Disable access for ${member.email}?` : `Restore access for ${member.email} as ${roleName[member.role].toLowerCase()}?`}</p>
            <div className="flex flex-wrap gap-3">
              <button className={`${member.active ? danger : primary} min-h-11`} onClick={() => update({ active: !member.active })}>{member.active ? 'Confirm disable' : 'Confirm restore'}</button>
              <button className={`${secondary} min-h-11`} onClick={() => setConfirm(false)}>Back</button>
            </div>
          </> : <>
            {member.role !== 'CLIENT' && <RolePicker role={role} onChange={setRole} />}
            <div className="flex flex-wrap gap-3">
              {member.role !== 'CLIENT' && <button className={`${primary} min-h-11`} disabled={role === member.role} onClick={() => update({ role })}>Save role</button>}
              <button className={`${member.active ? danger : secondary} min-h-11`} onClick={() => setConfirm(true)}>{member.active ? 'Disable access' : 'Restore access'}</button>
            </div>
          </>}
          {error && <p role="alert" className="text-sm break-words text-red-700">{error}</p>}
        </fieldset>
      )}
    </li>
  );
}

function PendingRow({ invite, refresh }: { invite: Invitation; refresh: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function revoke() {
    if (busy) return;
    setBusy(true);
    try {
      await accountRequest<void>(`invites/${encodeURIComponent(invite.id)}`, 'DELETE');
      refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium break-words">{invite.email}</p>
        <p className="text-xs text-stone-600">{roleName[invite.role]} · Expires {new Date(invite.expiresAt).toLocaleString()}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {confirm && <button className={`${secondary} min-h-11`} disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>}
        <button className={`${danger} min-h-11`} disabled={busy} onClick={() => confirm ? revoke() : setConfirm(true)}>{confirm ? 'Confirm revoke' : 'Revoke'}</button>
      </div>
      {error && <p role="alert" className="text-sm break-words text-red-700">{error}</p>}
    </li>
  );
}

function TeamControls({ ownerId }: { ownerId: string }) {
  const team = useQuery({
    queryKey: ['studio-team', ownerId],
    queryFn: () => accountRequest<TeamView>('team'),
    refetchInterval: 60_000,
    retry: false,
  });
  const refresh = async () => (await team.refetch()).data?.invites;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
      <InvitePerson refresh={refresh} invites={team.data?.invites ?? []} />
      <div className="min-w-0 space-y-5">
        {team.isPending && <p role="status" className="text-sm text-stone-600">Loading team…</p>}
        {team.isError && <div className={panel}>
          <p role="alert" className="text-sm text-red-700">{team.error.message}</p>
          <button className={`${secondary} min-h-11`} onClick={refresh}>Try again</button>
        </div>}
        {team.data && <>
          {team.data.invites.length > 0 && <section className={panel}>
            <h2 className="font-semibold">Pending invitations</h2>
            <ul className="divide-y divide-stone-200">{team.data.invites.map((invite) => <PendingRow key={invite.id} invite={invite} refresh={refresh} />)}</ul>
          </section>}
          <section className={panel}>
            <h2 className="font-semibold">Members · {team.data.members.filter((member) => member.active).length} active</h2>
            <ul className="divide-y divide-stone-200">{team.data.members.map((member) => (
              <MemberRow key={`${member.id}-${member.role}-${member.active}`} member={member} self={member.id === ownerId} refresh={refresh} />
            ))}</ul>
          </section>
        </>}
      </div>
    </div>
  );
}

export function TeamPage() {
  const { mode, workspace, user } = useStudioSession();
  if (mode === 'legacy' || !user) return <p className="text-sm text-stone-600">Team accounts are disabled for this workspace.</p>;
  return (
    <div className="mx-auto max-w-4xl space-y-5 [overflow-wrap:anywhere]">
      <div>
        <p className="text-sm break-words text-stone-600">{workspace.name}</p>
        <h1 className="text-2xl font-semibold tracking-tight">{user.role === 'OWNER' ? 'Team and access' : 'My account'}</h1>
      </div>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold break-words">{user.name}</h2>
              <span className={`${pill} bg-slate-100 text-slate-800`}>{roleName[user.role]}</span>
            </div>
            <p className="text-sm break-words text-stone-600">{user.email}</p>
          </div>
          <Link className={`${secondary} inline-flex min-h-11 items-center`} to="/reviews">Cut reviews</Link>
        </div>
        <p className="text-sm text-stone-600">{roleDescription[user.role]}</p>
      </section>
      {user.role === 'OWNER' && <TeamControls ownerId={user.id} />}
    </div>
  );
}
