import { createElement as el } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioSessionView } from './studio-account.tsx';
import { StudioNavigation } from './studio-navigation.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const workspace: StudioSessionView['workspace'] = {
  id: 'demo', name: 'Studio Beta', kind: 'customer', billing: 'sandbox', storefront: 'beta',
};
const owner = { id: 'owner', name: 'Local Owner', email: 'local@example.invalid', role: 'OWNER' as const };

function render(changes: Partial<StudioSessionView> = {}) {
  vi.mocked(useStudioSession).mockReturnValue({ mode: 'accounts', workspace, user: owner, ...changes, logout: vi.fn() });
  return renderToStaticMarkup(el(MemoryRouter, { initialEntries: ['/orders'] },
    el(StudioNavigation, { system: { tone: 'green', waiting: 2 } })));
}

describe('customer studio navigation', () => {
  it('reserves the dashboard for signed-in customer studio owners with test billing', () => {
    for (const role of ['CLIENT', 'REVIEWER', 'PRODUCER'] as const) {
      expect(render({ user: { ...owner, role } })).toBe('');
    }
    expect(render({ user: null })).toBe('');
    expect(render({ mode: 'legacy' })).toBe('');
    expect(render({ workspace: { ...workspace, kind: 'owner' } })).toBe('');
    expect(render({ workspace: { ...workspace, billing: 'off' } })).toBe('');
  });

  it('marks the current destination and keeps the inbox, team and status accessible', () => {
    const html = render();
    for (const path of ['command', 'growth', 'billing', 'team', 'inbox', 'more/system']) {
      expect(html).toContain('href="/' + path + '"');
    }
    expect(html).toMatch(/<a [^>]*aria-current="page"[^>]*>Orders<\/a>/);
    expect(html).toContain('Sandbox');
    expect(html).toContain('data-health="green"');
    expect(html).toContain('Sign out');
    expect(html).not.toContain(owner.email);
  });

  it('honours storefront availability and labels test payments separately', () => {
    const html = render({ workspace: { ...workspace, billing: 'stripe_test', storefront: undefined } });
    expect(html).toContain('Stripe test');
    expect(html).not.toContain('href="/growth"');
  });
});
