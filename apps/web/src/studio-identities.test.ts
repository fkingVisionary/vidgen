import type { BoardIdentity } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useStudioSession } from './studio-account.tsx';
import { IdentityLibrary, reusableSettings } from './studio-identities.tsx';
import { defaultKit } from './studio-wizard-data.ts';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));
type Session = ReturnType<typeof useStudioSession>;
const session: Session = {
  user: { id: 'viewer', role: 'CLIENT', name: 'Tester', email: 'example@studio.test' },
  workspace: { id: 'house', kind: 'customer', billing: 'sandbox', name: 'Studio' },
  mode: 'accounts', logout: () => {},
};
const identity: BoardIdentity = {
  style: 'coast', host: {
    name: 'Hazel', face: 'tan', hair: 'crop', hairColor: 'ink', outfit: 'sweater', glasses: true, color: '#112233',
  },
  accent: 'en-AU', speed: 'natural', format: 'youtube', captions: 'highlight', transition: 'cut',
  score: 'strings', mix: 40, sfx: 'chime',
};
const kit = { ...defaultKit, name: 'Field notes' };
const board = { ...identity, research: 'Private notes', scenes: ['Narration'], approved: 4, title: 'Hidden', mode: 'auto' };

function render(scope: Session, count = 1) {
  vi.mocked(useStudioSession).mockReturnValue(scope);
  const client = new QueryClient();
  const items = Array.from({ length: count }, (_, i) => ({ id: 'id' + i, name: 'Island ' + i, identity, kit }));
  client.setQueryData(['studio-identities', 'house', 'viewer'], { version: 4, items });
  const apply = vi.fn();
  const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(IdentityLibrary, { board, kit, apply })));
  expect(apply).not.toHaveBeenCalled();
  client.clear();
  return markup;
}

it('copies reusable settings only and keeps host and kit edits independent', () => {
  const snapshot = reusableSettings(board, { ...kit, name: ' Field notes ' });
  expect(snapshot).toEqual({ identity, kit });
  snapshot.identity.host!.name = 'New host';
  snapshot.kit.name = 'Another channel';
  expect(board.host?.name).toBe('Hazel');
  expect(kit.name).toBe('Field notes');
});

it('leaves the choice empty and all destructive actions hidden until a saved identity is selected', () => {
  const markup = render(session);
  expect(markup).toContain('Channel identities');
  expect(markup).toContain('Island 0');
  expect(markup).toContain('New identity');
  expect(markup).toContain('Save identity');
  expect(markup).not.toMatch(/Update from draft|Delete|Apply to draft|Private notes|Narration/);
  expect(render(session, 0)).not.toContain('Saved identity');
  const full = render(session, 8);
  expect(full).toContain('All eight slots are full');
  expect(full).not.toContain('Save identity');
});

it('never renders another workspace or account cache, or any library for a non-sandbox client', () => {
  expect(render({ ...session, workspace: { ...session.workspace, id: 'elsewhere' } })).not.toContain('Island 0');
  expect(render({ ...session, user: { ...session.user!, id: 'other' } })).not.toContain('Island 0');
  for (const role of ['OWNER', 'PRODUCER', 'REVIEWER'] as const) {
    expect(render({ ...session, user: { ...session.user!, role } })).toBe('');
  }
  expect(render({ ...session, mode: 'legacy' })).toBe('');
  expect(render({ ...session, user: null })).toBe('');
  expect(render({ ...session, workspace: { ...session.workspace, kind: 'owner' } })).toBe('');
  expect(render({ ...session, workspace: { ...session.workspace, billing: 'stripe_test' } })).toBe('');
});
