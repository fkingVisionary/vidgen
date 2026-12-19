import type { BillingOrder, SeriesSlot, SeriesView, StudioSeries } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStudioSession } from './studio-account.tsx';
import { SeriesCalendar } from './studio-series-calendar.tsx';
import { MonthGrid, SeriesLibrary } from './studio-series-library.tsx';
import {
  activeSlots, alignedDates, calendarLabel, channelInput, followingDate, proposal, proposalError, seriesProfile, settingsError,
} from './studio-series-model.ts';
import { SeriesSettings } from './studio-series-profile.tsx';
import { SeriesPlanner } from './studio-series.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const today = '2026-12-19';
const channel: StudioSeries = {
  ...seriesProfile(today), id: 'show', version: 3, paused: false, slots: [],
  name: 'The Greenhouse', niche: 'native bees', monthlyCents: 100000, shortsPerEpisode: 3,
};
const slot: SeriesSlot = {
  id: 'sun', topic: 'At sunrise', sequence: 1, state: 'PLANNED', estimateCents: 30000,
  date: '2026-12-26', dueDate: '2026-12-30', orderId: null, note: null,
};
const view: SeriesView = {
  channels: [channel], today, timeZone: 'Australia/Brisbane', priceCents: 30000, deliveryDays: 4, episodeMinutes: 20,
  intakeClosed: false, availableSlots: 1, clearAt: null,
};
const session: ReturnType<typeof useStudioSession> = {
  workspace: { id: 'test', kind: 'customer', name: 'Studio', billing: 'sandbox' },
  user: { id: 'me', role: 'CLIENT', name: 'Buyer', email: 'client@example.test' },
  mode: 'accounts', logout: () => {},
};
function render(node: ReactNode) {
  const client = new QueryClient();
  const html = renderToStaticMarkup(h(QueryClientProvider, { client }, h(MemoryRouter, null, node)));
  client.clear();
  return html;
}
beforeEach(() => { vi.mocked(useStudioSession).mockReturnValue(session); });

describe('channel planning', () => {
  it('limits the control to customer workspaces with test billing and buyer accounts', () => {
    const planner = h(SeriesPlanner, { orders: [] });
    expect(render(planner)).toContain('Series planner');
    for (const workspace of [{ ...session.workspace, billing: 'off' as const }, { ...session.workspace, kind: 'owner' as const }]) {
      vi.mocked(useStudioSession).mockReturnValue({ ...session, workspace });
      expect(render(planner)).toBe('');
    }
    vi.mocked(useStudioSession).mockReturnValue({ ...session, user: { ...session.user!, role: 'OWNER' } });
    expect(render(planner)).toBe('');
  });

  it('keeps schedules and rights outside the profile payload, rejecting imprecise limits', () => {
    const value = channelInput({ ...channel, name: ' Greenhouse ' }, '730.09');
    expect(value).toMatchObject({ name: 'Greenhouse', kit: { name: 'Greenhouse' }, monthlyCents: 73009 });
    expect(Object.keys(value)).not.toContain('slots');
    expect(Object.keys(value)).not.toContain('version');
    expect(Object.keys(value)).not.toContain('paused');
    for (const text of ['1.999', '1e4', '0', '1000000', '-1']) {
      expect(settingsError(channelInput(channel, text), today)).toMatch(/limit/);
    }
    expect(settingsError(value, today)).toBe('');
    expect(settingsError({ ...value, firstDate: '2024-01-31' }, today)).toBe('');
    expect(settingsError({ ...value, firstDate: '2028-01-31' }, today)).toMatch(/date/);
  });

  it('continues a cadence without repeating active dates and frees cancelled or skipped episodes', () => {
    const slots = [slot, { ...slot, id: 'skip', state: 'SKIPPED' as const, date: '2027-01-02' },
      { ...slot, id: 'cancel', state: 'QUOTED' as const, orderId: 'old', date: '2027-01-09' }];
    const active = activeSlots({ ...channel, slots }, new Map([['old', { status: 'CANCELLED' } as BillingOrder]]));
    expect(active).toEqual([slot]);
    expect(followingDate(today, channel, active)).toBe('2026-12-27');
    const draft = proposal(channel, today, '2027-01-09', active);
    expect(draft.map(row => row.date)).toEqual([today, '2027-01-02', '2027-01-09']);
    expect(proposalError(draft, active, today)).toBe('');
    expect(proposalError([{ date: today, topic: 'At SUNRISE!' }], active, today)).toMatch(/repeat/);
    expect(proposalError([slot], active, today)).toMatch(/different date/);
    expect(proposalError([{ ...slot, date: '2026-12-18' }], [], today)).toMatch(/today/);
    expect(proposalError([{ ...slot, date: '2027-02-30' }], [], today)).toMatch(/today/);
  });

  it('realigns multi-month and manually extended plans without losing dates or changing studio time', () => {
    const monthly = { ...channel, cadence: 'monthly' as const, firstDate: '2026-12-31' };
    expect(alignedDates(monthly, today, '2027-05-01', [{ ...slot, date: '2027-01-31' }], 3)).toEqual([
      '2026-12-31', '2027-02-28', '2027-03-31',
    ]);
    expect(alignedDates(channel, today, '2027-12-19', [slot], 12)).toHaveLength(12);
    expect(calendarLabel('2027-01-01')).toContain('2027');
    expect(calendarLabel('2027-01', true)).toBe('January 2027');
  });

  it('renders a separate profile with explicit channel limit and planned Shorts', () => {
    const html = render(h(SeriesSettings, { view, channel, projects: [], save: vi.fn() }));
    for (const phrase of ['Channel subjects', 'Monthly limit', 'Story continuity', 'Narration style', 'Shorts are excluded', 'Save channel']) {
      expect(html).toContain(phrase);
    }
  });

  it('shows gross costs and studio dates, gates approval on rights and blocks stale prices', () => {
    const calendar = (change: Partial<SeriesView>, budget = channel.monthlyCents) => render(h(SeriesCalendar, {
      view: { ...view, ...change }, price: 30000, projects: new Map(), channel: { ...channel, monthlyCents: budget },
      approve: vi.fn(), cancel: vi.fn(),
    }));
    const html = calendar({});
    for (const phrase of ['US$1,200.00', '12 Shorts planned', 'December 2026', 'January 2027', 'Australia/Brisbane',
      'I own or have permission', 'native bees', 'Accept each quote separately', 'Approve 4 quote dates']) expect(html).toContain(phrase);
    expect(html).toMatch(/disabled=""[^>]*>Approve 4 quote dates/);
    expect(calendar({ priceCents: 30001 })).toContain('Pricing changed');
    expect(calendar({ intakeClosed: true })).toContain('New quotes are paused');
    expect(calendar({}, 59999)).toContain('Move or remove episodes');
    expect(calendar({}, 59999)).not.toContain('I own or have permission');
  });

  it('lays out a Monday-first leap month with held and issued quotes in the budget', () => {
    const slots = [
      { ...slot, date: '2028-02-01', state: 'HELD' as const },
      { ...slot, date: '2028-02-29', state: 'QUOTED' as const },
    ];
    const html = render(h(MonthGrid, { slots, month: '2028-02', limit: 100000 }));
    expect(html).toContain('February 2028');
    expect(html).toContain('grid-column-start:2');
    expect(html).toContain('>29</span>');
    expect(html).not.toContain('>30</span>');
    expect(html).toContain('US$600.00 of US$1,000.00');
    expect(html).toContain('On hold · 1');
    expect(html).toContain('Issued · 1');
  });

  it('links issued quotes to their own projects and allows only eligible held episodes to retry', () => {
    const slots = [
      { ...slot, date: today, state: 'HELD' as const },
      { ...slot, id: 'held', state: 'HELD' as const },
      { ...slot, id: 'issued', state: 'QUOTED' as const, orderId: 'id/1' },
    ];
    const library = (paused: boolean) => render(h(SeriesLibrary, {
      channel: { ...channel, paused, slots }, view, projects: new Map(), plan: vi.fn(), edit: vi.fn(), pause: vi.fn(), act: vi.fn(),
    }));
    const html = library(false);
    expect(html).toContain('/orders?project=id%2F1');
    expect(html).toContain('Channel ID');
    expect(html).toContain('>show</code>');
    expect(html).toContain('Quote calendar');
    expect(html.match(/Retry quote/g)).toHaveLength(1);
    expect(html.match(/Skip episode/g)).toHaveLength(2);
    expect(library(true)).not.toContain('Retry quote');
    expect(library(true)).toContain('Resume quotes');
  });
});
