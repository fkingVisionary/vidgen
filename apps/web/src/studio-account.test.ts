import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountRequest, inviteFromHash, inviteLink, opensSavedBrief, watchCustomerLogout, StudioSession, StudioSignIn, type StudioSessionView } from './studio-account.tsx';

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
