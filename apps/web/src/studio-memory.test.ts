import type { BillingOrder, OrderExperience, StudioDirection, StudioMemoryView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStudioSession } from './studio-account.tsx';
import { applyDirection, blankDirection, notesIssue, uniqueNotes } from './studio-memory-model.ts';
import { BriefDirection, CreativeProfile, DirectionSummary, OrderMemory } from './studio-memory.tsx';
import { defaultKit, quotePayload, stepError, type Draft } from './studio-wizard-data.ts';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const session: ReturnType<typeof useStudioSession> = {
  user: { id: 'viewer', role: 'CLIENT', name: 'Tester', email: 'example@studio.test' },
  workspace: { id: 'house', kind: 'customer', billing: 'sandbox', name: 'Studio' },
  mode: 'accounts', logout: () => {},
};
const direction: StudioDirection = {
  ...blankDirection, characters: 'Mina the explorer', pace: 'brisk', avoid: ['Heavy film grain'],
};
const profile: StudioMemoryView = {
  version: 3, profile: direction, ratings: { count: 2, average: 4.5 },
  suggestions: [
    { label: 'Try a mystery', reason: 'You rated this structure highly.', direction: { structure: 'mystery' } },
    { label: 'Your favourite kit', reason: 'Used on a recent project.', kit: { ...defaultKit, name: 'Northern coast' } },
  ],
};
const delivered = {
  id: 'my-video', memberId: 'viewer', status: 'DELIVERED', approvedVersion: 2, revisionsUsed: 1,
  deliveredAt: '2026-12-18T12:00:00Z',
} as BillingOrder;
const experience: OrderExperience = {
  id: delivered.id, version: 3, feedback: { score: 4, note: 'Loved the opening', dislikes: ['Flash cuts'] },
  revisions: [{ version: 1, createdAt: '2026-12-17T12:00:00Z', notes: 'More energy',
    sceneEdits: [{ second: 79, note: 'Show the boat' }] }],
};

function render(node: ReactNode, order = delivered, closing = false) {
  const client = new QueryClient();
  const key = ['studio-memory', 'house', 'viewer'];
  client.setQueryData(key, profile);
  client.setQueryData([...key, 'experience', order.id, order.revisionsUsed, order.status], experience);
  client.setQueryData(['billing', 'house', 'viewer'], { accounts: [{ id: 'viewer', deletionRequestedAt: closing ? delivered.deliveredAt : null }] });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, node));
  client.clear();
  return html;
}

beforeEach(() => { vi.mocked(useStudioSession).mockReturnValue(session); });

describe('personal creative direction', () => {
  it('explains optional suggestions and keeps stored characters out of a new brief until explicitly chosen', () => {
    const home = render(createElement(CreativeProfile));
    for (const value of ['Mina the explorer', 'Clear profile', '4.5 / 5', 'You rated this structure highly.', 'Apply suggestion']) {
      expect(home).toContain(value);
    }
    const props = { change: vi.fn(), useKit: vi.fn() };
    const initial = render(createElement(BriefDirection, props));
    for (const value of ['Use my profile', 'Add direction', 'Northern coast', 'Use this brand kit']) expect(initial).toContain(value);
    expect(initial).not.toContain(direction.characters);
    const editing = render(createElement(BriefDirection, { ...props, direction }));
    expect(editing).toContain(direction.characters);
    expect(editing).toContain('Remove direction');
    expect(props.change).not.toHaveBeenCalled();
    expect(props.useKit).not.toHaveBeenCalled();
  });

  it('keeps profile and order feedback scoped to the workspace and signed-in buyer', () => {
    const other = { ...delivered, memberId: 'other' };
    expect(render(createElement(OrderMemory, { order: other }), other)).toBe('');
    for (const identity of [
      { ...session, user: { ...session.user!, role: 'OWNER' as const } },
      { ...session, user: null },
      { ...session, workspace: { ...session.workspace, billing: 'off' as const } },
    ]) {
      vi.mocked(useStudioSession).mockReturnValue(identity);
      expect(render(createElement(CreativeProfile))).toBe('');
      expect(render(createElement(OrderMemory, { order: delivered }))).toBe('');
    }
    vi.mocked(useStudioSession).mockReturnValue({ ...session, workspace: { ...session.workspace, id: 'other' } });
    expect(render(createElement(CreativeProfile))).not.toContain(direction.characters);
    expect(render(createElement(OrderMemory, { order: delivered }))).toBe('');
  });

  it('shows dated scene feedback but limits rating controls to approved, delivered projects on open accounts', () => {
    const rating = render(createElement(OrderMemory, { order: delivered }));
    for (const value of ['4 out of 5', 'Loved the opening', 'Flash cuts', 'Edit feedback', 'Remove rating']) expect(rating).toContain(value);
    const preview = { ...delivered, status: 'IN_REVIEW' as const, approvedVersion: null, deliveredAt: null };
    const unapproved = { ...delivered, approvedVersion: null };
    const undelivered = { ...delivered, deliveredAt: null };
    for (const history of [
      render(createElement(OrderMemory, { order: preview }), preview),
      render(createElement(OrderMemory, { order: unapproved }), unapproved),
      render(createElement(OrderMemory, { order: undelivered }), undelivered),
      render(createElement(OrderMemory, { order: delivered }), delivered, true),
    ]) {
      for (const value of ['Feedback on preview 1', 'More energy', '1:19', 'Show the boat']) expect(history).toContain(value);
      expect(history).not.toContain('Loved the opening');
      expect(history).not.toContain('Video rating');
    }
  });

  it('merges one suggestion without mutating the saved cast, includes only explicit fields and omits blank direction', () => {
    const draft: Draft = { kind: 'SAMPLE', brief: 'Sail north', standard: true, minutes: '30', style: '', kit: defaultKit, script: '' };
    expect(quotePayload({ ...draft, direction: blankDirection })).toEqual(quotePayload(draft));
    const copy = applyDirection(direction, { structure: 'mystery', avoid: [' Heavy   film grain ', ' Rapid zooms '] });
    const chosen = { ...copy, privateNote: 'Only for me', narration: '  Bright  ' };
    const creative = quotePayload({ ...draft, direction: chosen }).creative;
    copy.avoid.push('Later edit');
    expect(direction.avoid).toEqual(['Heavy film grain']);
    expect(creative.direction).toEqual({ ...direction, structure: 'mystery', avoid: ['Heavy film grain', 'Rapid zooms'], narration: 'Bright' });
    const html = render(createElement(DirectionSummary, { direction: creative.direction! }));
    for (const value of ['Mystery and reveal', 'Brisk', 'Mina the explorer', 'Rapid zooms', 'Bright']) expect(html).toContain(value);
    expect(html).not.toContain('Only for me');
    expect(html).not.toContain('Later edit');
  });

  it('validates both exclusion limits and individual lines without silently truncating entries', () => {
    const avoid = Array.from({ length: 13 }, (_, i) => 'Line ' + i);
    expect(uniqueNotes([' Quiet ', '', 'quiET', 'Drone shots', 'drone   shots'])).toEqual(['Quiet', 'Drone shots']);
    expect(notesIssue(avoid.slice(0, 6), 6)).toBe('');
    expect(notesIssue(avoid.slice(0, 7), 6)).toContain('6');
    expect(notesIssue(['x'.repeat(121)], 12)).toContain('120');
    expect(notesIssue(['First\nSecond'], 12)).toContain('one line');
    expect(stepError(1, { kit: defaultKit, standard: true, direction: { ...direction, avoid } } as Draft)).toContain('12');
  });
});
