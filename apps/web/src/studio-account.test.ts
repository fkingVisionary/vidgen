import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessFromHash, needsVerification, ForgotPassword, NewPassword, PendingVerification } from './studio-account-mail.tsx';
import { requestAccess, accountRequest, inviteFromHash, inviteLink, opensSavedBrief, watchCustomerLogout, StudioSession, StudioSignIn, type StudioSessionView } from './studio-account.tsx';

afterEach(() => { vi.unstubAllGlobals(); });

describe('workspace entry', () => {
  it('does not mount the studio until the session is resolved', () => {
    const client = new QueryClient();
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(StudioSession, null, createElement('p', null, 'private project title'))));
    expect(html).toContain('Opening workspace');
    expect(html).not.toContain('private project title');
    client.clear();
  });

  it('brands customer access without changing the existing owner console', () => {
    const names = { id: 'test', name: 'Pilot studio' };
    const common = { onCancel: vi.fn(), onSuccess: vi.fn(), token: null };
    const html = renderToStaticMarkup(createElement(StudioSignIn, {
      ...common, workspace: { ...names, kind: 'customer', storefront: 'beta', billing: 'sandbox' },
    }));
    expect(html).toContain('studio-theme studio-access');
    expect(html).toContain('Pilot studio');
    expect(html).toContain('Private beta · Sandbox');
    expect(html).toContain('First visit?');
    expect(html).toContain('href="/start"');
    expect(html).toMatch(/autocomplete="current-password"/i);
    const owner = renderToStaticMarkup(createElement(StudioSignIn, {
      ...common, workspace: { ...names, kind: 'owner' },
    }));
    expect(owner).toContain('Pilot studio');
    expect(owner).not.toMatch(/studio-theme|studio-access|Storyboard still|Private beta|href="\/start"/);
  });

  it('explains sandbox access and keeps one-time credentials out of the rendered invitation', () => {
    const token = 'synthetic-setup-fragment'.repeat(2);
    const invitation = renderToStaticMarkup(createElement(StudioSignIn, {
      workspace: { id: 'test', name: 'Pilot studio', kind: 'customer', storefront: 'beta', billing: 'sandbox' },
      onCancel: vi.fn(), onSuccess: vi.fn(), token,
    }));
    expect(invitation).toContain('Accept invitation');
    expect(invitation).toContain('Sandbox access only');
    expect(invitation).toContain('aria-describedby="password-help"');
    expect(invitation).toMatch(/autocomplete="new-password"/i);
    expect(invitation).not.toContain(token);
    expect(invitation).not.toContain('href="/start"');
    expect(invitation).not.toContain('name="email"');
  });

  it('carries an invitation in the fragment only and leaves ordinary anchors alone', () => {
    const token = 'q9-_+/& =';
    const location = new URL(inviteLink('https://studio.example', token));
    expect(location.pathname).toBe('/');
    expect(location.search).toBe('');
    expect(inviteFromHash(location.hash)).toBe(token);
    expect(inviteFromHash('#invite=')).toBe('');
    expect(inviteFromHash('#judge')).toBeNull();
    expect(inviteFromHash('#section&invite=bad')).toBeNull();
  });

  it('allows the owner console in legacy mode and requires individual accounts for customers', async () => {
    const legacy = { mode: 'legacy', workspace: { id: 'one', kind: 'owner', name: 'Workspace' }, user: null };
    const customer = { ...legacy, workspace: { ...legacy.workspace, kind: 'customer' } };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(legacy))
      .mockResolvedValueOnce(Response.json(customer))
      .mockResolvedValueOnce(Response.json({ ...customer, mode: 'accounts' }))
      .mockResolvedValueOnce(Response.json({ ...customer, mode: 'accounts', user: { id: 'x', email: 'a@example.com', name: 'A', role: 'UNKNOWN' } }));
    vi.stubGlobal('fetch', fetch);
    await expect(accountRequest('session')).resolves.toEqual(legacy);
    await expect(accountRequest('session')).rejects.toThrow(/verify access/);
    await expect(accountRequest('session')).resolves.toMatchObject({ mode: 'accounts', user: null });
    await expect(accountRequest('session')).rejects.toThrow(/verify access/);
  });

  it('only restores an approved customer brief for an explicit sandbox client handoff', () => {
    const view: StudioSessionView = {
      mode: 'accounts', restoreSample: true,
      workspace: { id: 'pilot', name: 'Demo', kind: 'customer', billing: 'sandbox', storefront: 'beta' },
      user: { id: 'a', name: 'Guest', email: 'guest@example.test', role: 'CLIENT' },
    };
    expect(opensSavedBrief(view)).toBe(true);
    expect(opensSavedBrief({ ...view, restoreSample: false })).toBe(false);
    expect(opensSavedBrief({ ...view, user: null })).toBe(false);
    expect(opensSavedBrief({ ...view, user: { ...view.user!, role: 'OWNER' } })).toBe(false);
    expect(opensSavedBrief({ ...view, workspace: { ...view.workspace, billing: 'stripe_test' } })).toBe(false);
    expect(opensSavedBrief({ ...view, workspace: { ...view.workspace, kind: 'owner' } })).toBe(false);
  });

  it('limits cross-tab invalidation to signed-in customer sandboxes and never trusts account data', () => {
    const view: StudioSessionView = {
      workspace: { id: 'one', name: 'Pilot', kind: 'customer', storefront: 'beta', billing: 'sandbox' },
      mode: 'accounts', user: { id: 'member', role: 'CLIENT', name: 'Buyer', email: 'buyer@example.test' },
    };
    const clear = vi.fn();
    vi.stubGlobal('BroadcastChannel', class {});
    expect(watchCustomerLogout({ ...view, user: null }, clear)).toBeUndefined();
    for (const patch of [{ kind: 'owner' }, { billing: 'stripe_test' }, { storefront: undefined }] as const) {
      expect(watchCustomerLogout({ ...view, workspace: { ...view.workspace, ...patch } }, clear)).toBeUndefined();
    }
    const channel = watchCustomerLogout(view, clear)!;
    channel.onmessage!(new MessageEvent('message', { data: { user: view.user } }));
    expect(clear).not.toHaveBeenCalled();
    channel.onmessage!(new MessageEvent('message', { data: 'signed-out' }));
    expect(clear).toHaveBeenCalledOnce();
    vi.stubGlobal('BroadcastChannel', undefined);
    expect(watchCustomerLogout(view, clear)).toBeUndefined();
  });

  it('sends same-origin JSON writes with the action header, including revocation', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await accountRequest('invites/example', 'DELETE');
    expect(fetch).toHaveBeenCalledWith('/api/studio/invites/example', expect.objectContaining({
      method: 'DELETE', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-studio-action': '1' }, body: '{}',
    }));
  });

  it('keeps failed login on the form but signals an expired team session to the shell', async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json({ message: 'Sign in required' }, { status: 401 })));
    await expect(accountRequest('login', 'POST', {})).rejects.toThrow('Sign in required');
    expect(dispatchEvent).not.toHaveBeenCalled();
    await expect(accountRequest('team')).rejects.toThrow('Sign in required');
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'studio:unauthorized' }));
  });
});

describe('client email verification and recovery', () => {
  const workspace: StudioSessionView['workspace'] = {
    id: 'sample', kind: 'customer', name: 'Test', storefront: 'beta', billing: 'sandbox', accountMail: true,
  };
  const client = { id: 'guest', role: 'CLIENT', name: 'Guest', email: 'guest@example.test' } as const;
  const token = 't-_'.repeat(14) + 'a';
  const request = vi.fn();
  const cancel = vi.fn();

  it('recognises only complete single-action mail fragments and ignores unrelated routes', () => {
    for (const action of ['reset', 'verify']) {
      expect(accessFromHash('#' + action + '=' + token)).toEqual({ action, token });
      for (const broken of ['', token.slice(1), token + 'n', token + '&reset=' + token, token.replace('-', '%2D')]) {
        expect(accessFromHash('#' + action + '=' + broken)).toEqual({ action, token: '' });
      }
    }
    for (const hash of ['#judge', '#invite=' + token, '?reset=' + token, '#section&verify=' + token]) {
      expect(accessFromHash(hash)).toBeNull();
    }
  });

  it('locks only pending clients and fails closed if their confirmation is missing', () => {
    const view = { mode: 'accounts', workspace, user: client } as const;
    expect(needsVerification(view)).toBe(true);
    expect(needsVerification({ ...view, user: { ...client, emailVerified: false } })).toBe(true);
    expect(needsVerification({ ...view, user: { ...client, emailVerified: true } })).toBe(false);
    expect(needsVerification({ ...view, user: null })).toBe(false);
    expect(needsVerification({ ...view, user: { ...client, role: 'OWNER' } })).toBe(false);
    expect(needsVerification({ ...view, workspace: { ...workspace, accountMail: undefined } })).toBe(false);
  });

  it('shows recovery on enabled login only and never renders a link token or consumes it on opening', () => {
    const html = (room: StudioSessionView['workspace'], invite: string | null = null) =>
      renderToStaticMarkup(createElement(StudioSignIn, { workspace: room, token: invite, onCancel: cancel, onSuccess: vi.fn() }));
    expect(html(workspace)).toContain('Forgot password?');
    expect(html(workspace, token)).not.toContain('Forgot password?');
    expect(html({ ...workspace, accountMail: undefined })).not.toContain('Forgot password?');
    for (const action of ['verify', 'reset'] as const) {
      const form = renderToStaticMarkup(createElement(NewPassword, {
        link: { action, token }, request, success: vi.fn(), cancel, logout: cancel,
      }));
      expect(form).not.toContain(token);
      expect(form.match(/autocomplete="new-password"/gi)).toHaveLength(2);
      expect(form).toContain('Confirm new password');
      expect(form).toContain(action === 'verify' ? 'Verify and set password' : 'Reset password');
    }
    const locked = renderToStaticMarkup(createElement(PendingVerification, { email: client.email, request, logout: cancel }));
    expect(locked).toContain('Resend verification email');
    expect(locked).toContain('Sign out');
    expect(locked).not.toContain('href=');
    expect(renderToStaticMarkup(createElement(ForgotPassword, { request, cancel }))).toContain('Send reset link');
    expect(request).not.toHaveBeenCalled();
  });

  it('requires an affirmative reply and submits only to the studio without redirects or referrers', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: false }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await requestAccess('forgot', { email: client.email });
    expect(fetch).toHaveBeenCalledWith('/api/studio/access/forgot', expect.objectContaining({
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', body: JSON.stringify({ email: client.email }),
    }));
    await expect(requestAccess('reset', { token, password: 'synthetic-password' })).rejects.toThrow();
    await expect(requestAccess('resend', {})).rejects.toThrow();
  });
});
