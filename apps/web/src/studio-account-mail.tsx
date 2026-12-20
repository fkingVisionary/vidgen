import { useState, type FormEvent } from 'react';
import { primary, secondary } from './components/ui.ts';
import type { StudioSessionView } from './studio-account.tsx';

type Mode = 'reset' | 'verify';
export type AccessLink = { action: Mode; token: string };
export type AccessRequest = (action: Mode | 'forgot' | 'resend', body: object) => Promise<void>;

// Keep invalid links distinguishable from normal anchors. Never try to recover
// a token by dropping unexpected parameters or decoding a second action.
export function accessFromHash(hash: string): AccessLink | null {
  const action = hash.startsWith('#verify=') ? 'verify' : hash.startsWith('#reset=') ? 'reset' : null;
  if (!action) return null;
  const token = hash.slice(action.length + 2);
  return { action, token: /^[A-Za-z0-9_-]{43}$/.test(token) ? token : '' };
}

export function needsVerification(view: StudioSessionView) {
  return view.mode === 'accounts' && view.workspace.accountMail === true &&
    view.user?.role === 'CLIENT' && view.user.emailVerified !== true;
}

const submitButton = primary + ' min-h-12 w-full';
const backButton = secondary + ' min-h-11 w-full';
const field = 'mt-1 block min-h-12 min-w-0 w-full px-3 font-normal';
const networkMessage = 'Couldn’t reach the studio. Check your connection and try again.';

export function ForgotPassword({ request, cancel }: { request: AccessRequest; cancel: () => void }) {
  const [state, setState] = useState<'ready' | 'busy' | 'done'>('ready');
  const [error, setError] = useState('');
  const busy = state === 'busy';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state !== 'ready') return;
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim();
    setError('');
    setState('busy');
    try {
      await request('forgot', { email });
      setState('done');
    } catch (err) {
      setError(err instanceof TypeError ? networkMessage : 'Couldn’t request a link. Please wait and try again.');
      setState('ready');
    }
  }
  return <>
    <div>
      <p className="studio-access-label">Client access</p>
      <h1>{state === 'done' ? 'Check your email' : 'Forgot your password?'}</h1>
      {state === 'done' ? <p role="status" className="studio-access-help">If an eligible client account matches that email, you’ll receive a private reset link. Check your spam folder too.</p>
        : <p className="studio-access-help">Enter the email you use for this studio to request a single-use link.</p>}
    </div>
    {state === 'done' ? <button type="button" className={submitButton} onClick={cancel}>Back to sign in</button> :
      <form className="space-y-4" onSubmit={submit}>
        <label className="block font-medium">Email
          <input className={field} name="email" type="email" autoComplete="username" autoCapitalize="none" required maxLength={254} disabled={busy} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className={submitButton} disabled={busy}>{busy ? 'Requesting link…' : 'Send reset link'}</button>
        <button type="button" className={backButton} disabled={busy} onClick={cancel}>Back to sign in</button>
      </form>}
  </>;
}

export function PendingVerification({ email, request, logout }: {
  email: string; request: AccessRequest; logout: () => void;
}) {
  const [state, setState] = useState<'ready' | 'busy' | 'done' | 'failed'>('ready');
  const busy = state === 'busy';
  async function resend() {
    if (busy) return;
    setState('busy');
    try {
      await request('resend', {});
      setState('done');
    } catch { setState('failed'); }
  }
  return <>
    <div>
      <p className="studio-access-label">Verify your account</p>
      <h1>Check your email</h1>
      <p className="studio-access-help">Open the latest verification link sent to <strong>{email}</strong> and set a new password to unlock your studio.</p>
    </div>
    <p>New accounts hold a place for 24 hours. After that, access depends on availability.</p>
    <p>Check your spam folder. If the address is wrong, sign out and contact the studio.</p>
    {state === 'done' && <p role="status" className="studio-access-success">Request received. Use the newest email in your inbox.</p>}
    {state === 'failed' && <p role="alert">Couldn’t request another link. Please wait and try again.</p>}
    <button type="button" className={submitButton} disabled={busy} onClick={() => void resend()}>
      {busy ? 'Requesting link…' : 'Resend verification email'}
    </button>
    <button type="button" className={backButton} disabled={busy} onClick={logout}>Sign out</button>
  </>;
}

export function NewPassword({ link, email, request, success, cancel, logout }: {
  link: AccessLink; email?: string; request: AccessRequest; success: () => void; cancel: () => void; logout: () => void;
}) {
  const verify = link.action === 'verify';
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !link.token) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password') ?? '');
    if (password.length < 12 || password.length > 128) return setError('Use 12 to 128 characters.');
    if (form.get('confirm') !== password) return setError('The passwords don’t match. Enter the same password twice.');
    setBusy(true);
    setError('');
    try {
      await request(link.action, { token: link.token, password });
      success();
    } catch (err) {
      setError(err instanceof Error && err.cause === 'PLACE_EXPIRED' ? err.message :
        err instanceof TypeError ? 'Connection interrupted. Try signing in with the new password before requesting another link.' :
        (email ? 'Check that this link belongs to the signed-in account. ' : '') +
        (verify ? 'Use the latest verification email or sign in to request a new one.' : 'Use your latest reset link or request a new one from sign in.'));
    } finally { setBusy(false); }
  }

  return <>
    <div>
      <p className="studio-access-label">{verify ? 'Email verification' : 'Account recovery'}</p>
      <h1>{verify ? 'Verify your email' : 'Reset your password'}</h1>
      {email && <p className="studio-access-help">Signed in as <strong>{email}</strong></p>}
      <p className="studio-access-help">Choose a new password just for this studio. You’ll need to sign in again on all devices.</p>
    </div>
    <form className="space-y-4" onSubmit={submit}>
      <div>
        <label className="block font-medium" htmlFor="new-password">New password</label>
        <div className="relative">
          <input id="new-password" className={field + ' pr-16'} name="password" type={visible ? 'text' : 'password'} autoComplete="new-password"
            aria-describedby="password-help" required minLength={12} maxLength={128} disabled={busy} />
          <button type="button" className="absolute inset-y-0 right-0 min-h-11 px-3 text-sm" disabled={busy}
            aria-label={visible ? 'Hide passwords' : 'Show passwords'} onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
        </div>
        <p id="password-help" className="mt-1">Use 12 to 128 characters.</p>
      </div>
      <label className="block font-medium">Confirm new password
        <input className={field} name="confirm" type={visible ? 'text' : 'password'} autoComplete="new-password"
          required minLength={12} maxLength={128} disabled={busy} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className={submitButton} disabled={busy}>{busy ? 'Saving…' : verify ? 'Verify and set password' : 'Reset password'}</button>
      <button type="button" className={backButton} onClick={cancel} disabled={busy}>{email ? 'Back to verification' : 'Back to sign in'}</button>
      {email && <button type="button" className="min-h-11 w-full text-sm underline" disabled={busy} onClick={logout}>Sign out and switch accounts</button>}
    </form>
  </>;
}
