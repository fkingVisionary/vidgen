import { bindBillingMember } from './api.ts';
import { clearBriefDrafts } from './studio-wizard-drafts.ts';
import { useQueryClient } from '@tanstack/react-query';
import { Suspense, lazy, createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { primary, secondary } from './components/ui.ts';
import { PRODUCT_NAME } from './product.ts';
import { ForgotPassword, NewPassword, PendingVerification, accessFromHash, needsVerification, type AccessLink, type AccessRequest } from './studio-account-mail.tsx';
import { StudioBrand } from './studio-brand.tsx';
import { StoryboardFrame } from './studio-reel-art.tsx';
import './studio-access.css';

const StudioMarket = lazy(() => import('./studio-market.tsx').then(m => ({ default: m.StudioMarket })));

export type StudioRole = 'OWNER' | 'PRODUCER' | 'REVIEWER' | 'CLIENT';
export type StudioUser = { id: string; email: string; name: string; role: StudioRole; emailVerified?: boolean };
export interface StudioSessionView {
  mode: 'legacy' | 'accounts';
  workspace: { id: string; name: string; kind: 'owner' | 'customer'; accountMail?: true; storefront?: 'beta' | 'open'; billing?: 'off' | 'sandbox' | 'stripe_test' };
  user: StudioUser | null;
  restoreSample?: boolean;
}

export const roleName: Record<StudioRole, string> = { OWNER: 'Owner', PRODUCER: 'Producer', REVIEWER: 'Reviewer', CLIENT: 'Client' };
export const roleDescription: Record<StudioRole, string> = {
  OWNER: 'Manage the team, run productions, connect channels and publish videos.',
  PRODUCER: 'Run productions and manage operations. Only owners can manage access, connect channels or publish.',
  CLIENT: 'Request a quote, fund orders, review your own work and download approved versions.',
  REVIEWER: 'Watch assigned cuts and leave timecoded notes. No access to production or publishing controls.',
};

/** The shell can also render on its own, as the original single-operator console. */
const SessionContext = createContext<StudioSessionView & { logout: () => void }>({
  mode: 'legacy',
  workspace: { id: '', name: PRODUCT_NAME, kind: 'owner' },
  user: null,
  logout: () => {},
});
export const useStudioSession = () => useContext(SessionContext);

/** Unknown or incomplete replies must never fall through to the legacy console. */
function validSession(session: StudioSessionView) {
  if (typeof session.workspace?.name !== 'string' || typeof session.workspace.id !== 'string') return false;
  if (session.workspace.kind !== 'owner' && session.workspace.kind !== 'customer') return false;
  if (session.workspace.accountMail !== undefined &&
      (session.workspace.accountMail !== true || session.workspace.kind !== 'customer')) return false;
  if (session.user?.role === 'CLIENT' && (session.workspace.kind !== 'customer' ||
    !['sandbox', 'stripe_test'].includes(session.workspace.billing ?? ''))) return false;
  if (session.mode === 'legacy') return session.user === null && session.workspace.kind === 'owner';
  const user = session.user;
  return session.mode === 'accounts' && (user === null || (
    typeof user?.id === 'string' && typeof user.name === 'string' && typeof user.email === 'string' && Object.hasOwn(roleName, user.role)
  ));
}

/** Keep credentials, invite secrets and password-bearing requests out of the query and mutation caches. */
export async function accountRequest<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', data?: object): Promise<T> {
  const response = await fetch(`/api/studio/${path}`, {
    method,
    credentials: 'same-origin',
    mode: 'same-origin',
    cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    ...(method === 'GET' ? {} : {
      headers: { 'content-type': 'application/json', 'x-studio-action': '1' },
      body: JSON.stringify(data ?? {}),
    }),
  });
  const sessionReply = path === 'session' || path === 'login' || path === 'accept';
  if ((response.status === 204 && !sessionReply) || (path === 'logout' && response.status === 401)) return undefined as T;
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    if (response.status === 401 && (!path.startsWith('access/') || path === 'access/resend') && path !== 'login' && path !== 'accept' && path !== 'session') {
      window.dispatchEvent(new Event('studio:unauthorized'));
    }
    if (response.status === 409 && body?.error === 'PLACE_EXPIRED') {
      throw new Error('Your reserved place expired. Contact the studio about availability.', { cause: 'PLACE_EXPIRED' });
    }
    throw new Error(typeof body?.message === 'string' ? body.message : 'The studio could not complete your request. Please try again.');
  }
  if (sessionReply && !validSession(body)) throw new Error('Could not verify access to this workspace.');
  return body as T;
}

export const requestAccess: AccessRequest = async (action, body) => {
  const result = await accountRequest<{ ok: boolean }>('access/' + action, 'POST', body);
  if (result?.ok !== true) throw new Error('Could not confirm the account change.');
};

export function inviteLink(origin: string, token: string) {
  return `${origin}/#invite=${encodeURIComponent(token)}`;
}

/** Leave normal anchors such as #judge alone. The token lives only in this tab's component state. */
export function inviteFromHash(hash: string) {
  return hash.startsWith('#invite=') ? new URLSearchParams(hash.slice(1)).get('invite') : null;
}

export function opensSavedBrief(session: StudioSessionView) {
  const { workspace, user } = session;
  return session.restoreSample === true && session.mode === 'accounts' && user?.role === 'CLIENT' &&
    workspace.kind === 'customer' && workspace.billing === 'sandbox' &&
    (workspace.storefront === 'beta' || workspace.storefront === 'open');
}

type Workspace = StudioSessionView['workspace'];

function AccountCard({ children, workspace }: { children: ReactNode; workspace?: Workspace }) {
  if (workspace?.kind === 'customer') return (
    <main className="studio-theme studio-access">
      <div className="studio-access-panel">
        <div className="studio-access-poster" aria-hidden="true">
          <StoryboardFrame scene="coast" />
          <div>
            <span>Storyboard still</span>
            <em>The Last Keeper</em>
          </div>
        </div>
        <section className="studio-access-form">
          <div className="studio-access-mast"><StudioBrand name={workspace.name} /></div>
          {children}
        </section>
      </div>
    </main>
  );

  return (
    <main className="grid min-h-dvh place-items-center bg-stone-100 px-4 py-10">
      <section className="w-full min-w-0 max-w-sm space-y-6 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm [overflow-wrap:anywhere] sm:p-8">
        <div className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <img src="/icon.svg" width="28" height="28" alt="" />
          {PRODUCT_NAME}
        </div>
        {children}
      </section>
    </main>
  );
}

const field = 'mt-1 block min-h-12 w-full min-w-0 rounded-lg border border-stone-300 px-3 text-base font-normal focus:border-slate-600 focus:outline-2 focus:outline-slate-600';

export function StudioSignIn({ workspace, token, onCancel, onSuccess, notice }: {
  notice?: string;
  workspace: Workspace;
  token: string | null;
  onCancel: () => void;
  onSuccess: (session: StudioSessionView) => void;
}) {
  const publicEntry = !!workspace.storefront;
  const joining = token !== null;
  const recoverable = !joining && workspace.kind === 'customer' && workspace.accountMail === true;
  const [forgot, setForgot] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get('password'));
    const name = String(fields.get('name') ?? '').trim();
    const email = String(fields.get('email') ?? '').trim();
    if (joining && !name) return setError('Enter a display name.');
    setError('');
    setBusy(true);
    try {
      const session = joining
        ? await accountRequest<StudioSessionView>('accept', 'POST', { token, name, password })
        : await accountRequest<StudioSessionView>('login', 'POST', { email, password });
      if (session.mode !== 'accounts' || !session.user) throw new Error('Could not sign in. Please try again.');
      // BrowserRouter mounts after authentication. Keep the single-use link and
      // the original application details out of history and the destination URL.
      if (joining && opensSavedBrief(session)) window.history.replaceState(null, '', '/orders?new=SAMPLE&welcome=1');
      onSuccess(session);
    } catch (err) {
      setError(err instanceof TypeError && joining
        ? 'Connection interrupted. Try signing in with your test account before requesting another link.'
        : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (recoverable && forgot) return (
    <AccountCard workspace={workspace}><ForgotPassword request={requestAccess} cancel={() => setForgot(false)} /></AccountCard>
  );
  return (
    <AccountCard workspace={workspace}>
      <div className="space-y-1">
        {workspace.kind === 'customer' && <p className="studio-access-label">
          {workspace.storefront === 'beta' ? 'Private beta' : 'Private workspace'}
          {workspace.billing === 'sandbox' && ' · Sandbox'}
        </p>}
        <h1 className="text-2xl font-semibold tracking-tight">{joining ? 'Join the workspace' : 'Sign in'}</h1>
        {workspace.kind === 'owner' && <p className="text-sm break-words text-stone-600">{workspace.name}</p>}
        {!joining && workspace.storefront === 'beta' && <p className="studio-access-help">First visit? Open your private invitation link to create a password.</p>}
      </div>
      {notice && !joining && <p role="status" className="studio-access-success">{notice}</p>}
      {joining && publicEntry && <p className="text-sm text-stone-600">
        Sandbox access only. Use the latest private link and a unique test password.
        Accepting does not place an order or charge you.
        {workspace.accountMail && ' Client access requires email verification.'}
      </p>}
      <form className="space-y-4" onSubmit={submit}>
        <label className="block text-sm font-medium">
          {joining ? 'Display name' : 'Email'}
          {joining ? (
            <input className={field} name="name" autoComplete="name" required maxLength={80} />
          ) : (
            <input className={field} name="email" type="email" autoComplete="username" autoCapitalize="none" maxLength={254} required />
          )}
        </label>
        <div>
          <label className="block text-sm font-medium" htmlFor="account-password">{joining ? 'Create a password' : 'Password'}</label>
          <div className="relative">
            <input id="account-password" name="password" className={`${field} pr-16`} type={visible ? 'text' : 'password'} autoComplete={joining ? 'new-password' : 'current-password'} required minLength={joining ? 12 : undefined} maxLength={128} aria-describedby={joining ? 'password-help' : undefined} />
            <button type="button" className="absolute inset-y-0 right-0 px-3 text-sm font-medium text-slate-700" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
              {visible ? 'Hide' : 'Show'}
            </button>
          </div>
          {joining && <p className="mt-1 text-xs text-stone-600" id="password-help">Use 12 to 128 characters.</p>}
        </div>
        {error && <p role="alert" className="text-sm break-words text-red-700">{error}</p>}
        <button type="submit" className={`${primary} min-h-12 w-full`} disabled={busy}>{busy ? 'Please wait…' : joining ? 'Accept invitation' : 'Sign in'}</button>
        {recoverable && <button type="button" className="studio-access-recover min-h-11 w-full text-sm font-medium underline" disabled={busy}
          onClick={() => { setError(''); setForgot(true); }}>Forgot password?</button>}
        {joining ? (
          <button type="button" className="min-h-11 w-full text-sm text-stone-600 underline" disabled={busy} onClick={onCancel}>Sign in with an existing account</button>
        ) : (
          <p className="text-center text-xs text-stone-600">New here? {publicEntry ?
            <a className="inline-flex min-h-11 items-center font-semibold underline" href="/start">Explore the studio</a> :
            'Ask the workspace owner for an invitation.'}</p>
        )}
      </form>
    </AccountCard>
  );
}

// Broadcast only an invalidation within this origin. Other tabs never receive
// a user ID, a token or a draft. The normal session checks remain the fallback.
export function watchCustomerLogout(view: StudioSessionView, clear: () => void) {
  if (view.mode !== 'accounts' || !view.user || view.workspace.kind !== 'customer' ||
      view.workspace.billing !== 'sandbox' || !view.workspace.storefront) return;
  try {
    const channel = new BroadcastChannel('studio:customer-session');
    channel.onmessage = event => { if (event.data === 'signed-out') clear(); };
    return channel;
  } catch {
    return undefined;
  }
}

/** Mount above the router so even direct page links wait for a resolved session before fetching studio data. */
export function StudioSession({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [session, setSession] = useState<StudioSessionView | null>(null);
  const logoutChannel = useRef<BroadcastChannel | undefined>(undefined);
  const [token, setToken] = useState<string | null>(null);
  const [mail, setMail] = useState<AccessLink | null>(null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session?.workspace.kind !== 'customer') return;
    const theme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!theme) return;
    const previous = theme.content;
    theme.content = '#101617';
    return () => { theme.content = previous; };
  }, [session?.workspace.kind]);

  // Remove single-use links before the first paint and before any account request.
  // A second link must also discard passwords typed for the earlier one.
  useLayoutEffect(() => {
    function takeLink() {
      const hash = window.location.hash;
      const invite = inviteFromHash(hash);
      const access = accessFromHash(hash);
      if (invite === null && !access) return;
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      setNotice('');
      setRevision(previous => previous + 1);
      setMail(access);
      setToken(invite === null ? null : /^[A-Za-z0-9_-]{32,128}$/.test(invite) ? invite : '');
    }
    takeLink();
    window.addEventListener('hashchange', takeLink);
    return () => window.removeEventListener('hashchange', takeLink);
  }, []);

  useEffect(() => {
    let current = true;
    accountRequest<StudioSessionView>('session').then(
      (view) => {
        if (!current) return;
        bindBillingMember(view.user?.id);
        if (!view.user) clearBriefDrafts();
        setSession(view);
      },
      (err: Error) => { if (current) setError(err.message); },
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (!session?.user) return;
    const channel = watchCustomerLogout(session, () => {
      clearBriefDrafts();
      client.clear();
      bindBillingMember();
      setToken(null);
      setMail(null);
      setError('');
      setSession({ ...session, user: null });
      window.history.replaceState(null, '', '/');
    });
    logoutChannel.current = channel;
    return () => {
      channel?.close();
      logoutChannel.current = undefined;
    };
  }, [client, session]);

  useEffect(() => {
    if (session?.mode !== 'accounts' || !session.user || busy || mail) return;
    let current = true;
    function reset() {
      if (!current) return;
      current = false;
      clearBriefDrafts();
      client.clear();
      window.location.reload();
    }
    // Another tab may have changed the cookie. Recheck before reusing this account's cached views.
    const check = async () => {
      if (document.hidden) return;
      const view = await accountRequest<StudioSessionView>('session').catch(() => null);
      if (view && (view.user?.id !== session.user?.id || view.user?.role !== session.user?.role || view.workspace.id !== session.workspace.id ||
          needsVerification(view) !== needsVerification(session))) reset();
    };
    window.addEventListener('studio:unauthorized', reset);
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 60_000);
    return () => {
      current = false;
      window.removeEventListener('studio:unauthorized', reset);
      window.removeEventListener('pageshow', check);
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
    };
  }, [client, session, busy, mail]);

  function signIn(view: StudioSessionView) {
    bindBillingMember(view.user?.id);
    clearBriefDrafts();
    client.clear();
    setToken(null);
    setMail(null);
    setNotice('');
    setError('');
    setSession(view);
  }

  function finishAccess(view: StudioSessionView, action: AccessLink['action']) {
    // The server revoked all sessions. No automatic sign-in from an email link.
    try { logoutChannel.current?.postMessage('signed-out'); } catch { /* Session checks cover closed tabs. */ }
    signIn({ workspace: view.workspace, mode: view.mode, user: null });
    setNotice((action === 'verify' ? 'Email verified.' : 'Password updated.') + ' Sign in with your new password.');
    if (/^\/start(?:\/|$)/.test(window.location.pathname)) window.history.replaceState(null, '', '/');
  }

  async function logout() {
    if (!session || busy) return;
    setBusy(true);
    setError('');
    try {
      await accountRequest<void>('logout', 'POST', {});
      try { logoutChannel.current?.postMessage('signed-out'); }
      catch { /* A closed channel must never prevent local sign-out. */ }
      clearBriefDrafts();
      client.clear();
      bindBillingMember();
      setSession({ ...session, user: null });
      window.history.replaceState(null, '', '/');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!session || busy) return (
    <AccountCard workspace={session?.workspace}>
      {error ? <>
        <p role="alert" className="text-sm text-red-700">{error}</p>
        <button className={`${secondary} min-h-11 w-full`} onClick={() => window.location.reload()}>Try again</button>
      </> : <p role="status" className="text-sm text-stone-600">{busy ? 'Signing out…' : 'Opening workspace…'}</p>}
    </AccountCard>
  );
  if (session.mode === 'accounts' && mail) {
    const cancel = () => { setMail(null); setError(''); };
    if (!session.workspace.accountMail || !mail.token) return (
      <AccountCard workspace={session.workspace}>
        <h1>Link unavailable</h1>
        <p>{session.workspace.accountMail ? 'Open the complete link from your latest email.' : 'Contact the studio for help with account access.'}</p>
        <button type="button" className={secondary + ' min-h-11 w-full'} onClick={cancel}>Go back</button>
      </AccountCard>
    );
    if (session.user && !needsVerification(session)) return (
      <AccountCard workspace={session.workspace}>
        <h1>Switch accounts?</h1>
        <p>You’re signed in as {session.user.email}. Sign out before using this account link.</p>
        {error && <p role="alert">{error}</p>}
        <button type="button" className={primary + ' min-h-11 w-full'} onClick={logout}>Sign out and continue</button>
        <button type="button" className={secondary + ' min-h-11 w-full'} onClick={cancel}>Cancel</button>
      </AccountCard>
    );
    return (
      <AccountCard workspace={session.workspace}>
        {error && <p role="alert">{error}</p>}
        <NewPassword key={revision} link={mail} email={session.user?.email} request={requestAccess}
          success={() => finishAccess(session, mail.action)} logout={logout} cancel={cancel} />
      </AccountCard>
    );
  }
  if (session.mode === 'accounts' && token !== null && (session.user || !token)) return (
    <AccountCard workspace={session.workspace}>
      <h1 className="text-xl font-semibold">{token ? 'Switch accounts?' : 'Incomplete invitation'}</h1>
      {token && session.user ? <>
        <p className="text-sm break-words">You’re signed in as {session.user.email}. Sign out to use this invitation.</p>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button className={`${primary} min-h-11 w-full`} onClick={logout}>Sign out and continue</button>
      </> : <p className="text-sm">Ask the owner to send the complete invitation link.</p>}
      <button className={`${secondary} min-h-11 w-full`} onClick={() => setToken(null)}>Cancel</button>
    </AccountCard>
  );
  if (session.user && needsVerification(session)) return (
    <AccountCard workspace={session.workspace}>
      {error && <p role="alert">{error}</p>}
      <PendingVerification email={session.user.email} request={requestAccess} logout={logout} />
    </AccountCard>
  );
  if (session.mode === 'accounts' && !session.user && token === null && session.workspace.storefront &&
      /^\/start(?:\/|$)/.test(window.location.pathname)) return (
    <Suspense fallback={<p role="status" className="p-6">Opening the studio…</p>}>
      <StudioMarket onSignIn={() => window.location.assign('/orders')}
        onJoined={() => window.location.replace('/orders?new=SAMPLE&welcome=1')} />
    </Suspense>
  );
  if (session.mode === 'accounts' && !session.user) return (
    <StudioSignIn key={token === null ? 'login' : 'join-' + revision} notice={notice} workspace={session.workspace} token={token} onCancel={() => setToken(null)} onSuccess={signIn} />
  );
  return (
    <SessionContext.Provider value={{ ...session, logout }}>
      {error && <p className="bg-red-50 p-3 text-sm text-red-800" role="alert">Could not sign out. {error}</p>}
      {children}
    </SessionContext.Provider>
  );
}
