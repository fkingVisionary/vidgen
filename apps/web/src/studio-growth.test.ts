import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import { AccessPanel, CampaignBuilder, campaignLink, type Prospects } from './studio-growth-access.tsx';
import { clientLimit, RegistrationControls } from './studio-registration.tsx';
import { membershipValue, StudioGrowth } from './studio-growth.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

function render(role: StudioRole, storefront?: 'beta' | 'open', billing: 'sandbox' | 'stripe_test' = 'sandbox', available = 10) {
  vi.mocked(useStudioSession).mockReturnValue({
    mode: 'accounts', workspace: { id: 'studio', name: 'Studio', kind: 'customer', billing, storefront },
    user: { id: 'owner-id', name: 'Test', email: 'owner@example.test', role }, logout: () => {},
  });
  const client = new QueryClient();
  client.setQueryData(['studio-growth', 'studio', 'other'], { asOf: 'PRIVATE DATA' });
  client.setQueryData(['studio-growth', 'studio', 'owner-id'], {
    asOf: '2026-02-10T01:00:00Z',
    funnel: { revenueCents: 25000, contributionCents: -199 },
    recurring: {
      mrrCents: 50000, arrCents: 600000, active: 1, ending: 1, pastDue: 0, paused: 1, cancelled: 0,
      averageBuyerContributionCents: null, outstandingCents: 1200, pendingCents: 1, costs30dCents: 120000,
      opening30d: 0, lost30d: 0, churnPercent: null,
    },
    prevented30d: { studio: 1, budget: 2, account: 0, terms: 1, capacity: 1, unavailable: 0 },
    capacity: { ceilingCents: 500, budget: { limitCents: 2000, usedCents: 80, committedCents: 500, freeCents: 1420 }, total: 45, available, protected: 2, recovery: 2, committed: 30, waitlisted: 8 },
    drafts: [{ recipient: 'private@example.test' }], customers: [], attribution: [],
    projections: [{ days: 30, renewalsCents: 0, costsCents: 0, cashGapCents: 0 }],
    cohorts: [{ month: '2026-02', retained: 1, subscribers: 4 }],
  });
  const result = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(StudioGrowth)));
  client.clear();
  return result;
}

const registration: Prospects['registration'] = {
  clients: 2, invited: 1, remaining: 2, limit: 5, paused: false, hold: null, version: 1, checkedAt: '2026-03-22T13:00:00Z',
};

describe('owner growth dashboard', () => {
  it('keeps owner reports out of disabled, processor-backed and non-owner workspaces', () => {
    for (const role of ['CLIENT', 'REVIEWER', 'PRODUCER'] as const) expect(render(role, 'open')).toBe('');
    expect(render('OWNER')).toBe('');
    expect(render('OWNER', 'open', 'stripe_test')).toBe('');
    for (const mode of ['open', 'beta'] as const) {
      const html = render('OWNER', mode);
      for (const item of ['Monthly recurring revenue', 'US$500.00', 'US$6,000.00', '-US$1.99', '1 of 4 · 25.0%',
        '10 of 45 slots available', 'Prevented renewals · 5 in 30 days', 'Monthly production budget',
        'US$14.20', 'The remaining budget cannot cover', '8 plans waiting', 'Peak shortfall', 'Retention', 'Acquisition', 'Access', 'Campaigns', mode === 'beta' ? 'Private beta' : 'Open registration']) {
        expect(html).toContain(item);
      }
      expect(html).not.toMatch(/NaN|Infinity|private@example|PRIVATE DATA|owner-id/);
    }
  });

  it('distinguishes a single spare slot from a sellable membership', () => {
    expect(render('OWNER', 'beta', 'sandbox', 1)).toContain('The smallest plan needs two');
  });

  it('limits lifetime value to two years and counts the first paid month before churn', () => {
    expect(membershipValue('200', '150', '300', '0')).toEqual({ gross: 120000, net: 90000, payback: 6 });
    expect(membershipValue('200', '150', '300', '100')).toEqual({ gross: 5000, net: -25000, payback: null });
    expect(membershipValue('200', '240', '20', '50')).toEqual({ gross: -8000, net: -10000, payback: null });
    for (const input of ['', '-1', '7.777', '100.01', 'NaN', '1e1']) {
      expect(membershipValue('200', '150', '30', input)).toBeNull();
    }
    expect(membershipValue('0', '1', '1', '2')).toBeNull();
  });

  it('builds the storefront URL from a clean origin and strictly validates public tags', () => {
    const origin = 'https://studio.example/growth?account=private#invite=secret';
    for (const sector of ['', '/creators', '/agencies', '/channels']) {
      const url = campaignLink(origin, '/start' + sector, 'youtube', 'launch-week', 'partner_1');
      expect(url).toBe('https://studio.example/start' + sector + '?utm_source=youtube&utm_campaign=launch-week&ref=partner_1');
    }
    expect(campaignLink(origin, '/start', 'web', 'organic', '')).toBe('https://studio.example/start?utm_source=web&utm_campaign=organic');
    for (const invalid of ['.','Start','a b','%0A','x'.repeat(65),'info@example.test','abc&ref=x','a#b']) {
      expect(campaignLink(origin, '/start', 'youtube', invalid, '')).toBeNull();
      expect(campaignLink(origin, '/start', invalid, 'launch', '')).toBeNull();
      expect(campaignLink(origin, '/start', 'youtube', 'launch', invalid)).toBeNull();
    }
    expect(campaignLink(origin, '/start', '', 'a', '')).toBeNull();
    expect(campaignLink(origin, '/start', 'a', '', '')).toBeNull();
    expect(campaignLink(origin, '//external.example/', 'a', 'b', '')).toBeNull();
  });

  it('shows consent, invitation state and total spend without rendering unsolicited messages or secrets', () => {
    const prospects: Prospects = {
      registration,
      leads: [{ id: 'id1', displayName: 'Applicant', email: 'beta@example.test', status: 'waitlisted', inviteId: null, expiresAt: null,
        appliedAt: '2026-03-22T13:00:00Z', source: 'organic', campaign: 'alpha', segment: 'creators',
        niche: 'Ocean life', referral: '', contact: false }],
      contacts: [{ id: 'id2', email: 'subscriber@example.test' }], mode: 'beta',
      campaigns: [{ id: 'alpha', costCents: 7299 }],
    };
    const refresh = async () => {};
    const html = renderToStaticMarkup(createElement(AccessPanel, { prospects, refresh }));
    expect(html).toContain('No promotional follow-ups');
    expect(html).toContain('Approve application');
    expect(html).toContain('Stop follow-ups');
    expect(html).not.toMatch(/href=|mailto:|#invite|Confirm archive|Invitation link/);
    prospects.leads[0]!.status = 'invited';
    const expired = renderToStaticMarkup(createElement(AccessPanel, { prospects, refresh }));
    expect(expired).toContain('Replace link');
    expect(expired).toContain('Link expired or revoked');
    prospects.leads[0]!.expiresAt = new Date(Date.now() + 60_000).toISOString();
    prospects.leads[0]!.inviteId = 'private-id';
    const pending = renderToStaticMarkup(createElement(AccessPanel, { prospects, refresh }));
    expect(pending).toContain('Link expires');
    expect(pending).not.toMatch(/private-id|#invite|Invitation link/);
    const page = renderToStaticMarkup(createElement(CampaignBuilder, { campaigns: prospects.campaigns, refresh }));
    expect(page).toContain('US$72.99');
    expect(page).not.toContain('example.test');
  });

  it('shows aggregate mail health only when enabled and flags delayed or exhausted sends', () => {
    const prospects: Prospects = { registration, leads: [], contacts: [], mode: 'beta', campaigns: [] };
    const panel = () => renderToStaticMarkup(createElement(AccessPanel, { prospects, refresh: async () => {} }));
    prospects.mailQueue = { pending: 11, delayed: 7, unconfirmed: 3 };
    expect(panel()).not.toContain('Email queue');
    prospects.accountMail = true;
    const html = panel();
    expect(html).toContain('Email queue');
    for (const [label, count] of [['Pending', 11], ['Delayed · 2 min or more', 7], ['Unconfirmed after 5 attempts', 3]]) {
      expect(html).toMatch(new RegExp(label + '</dt><dd[^>]*>' + count + '</dd>'));
    }
    expect(html).toContain('Retries have stopped');
    expect(html).not.toMatch(/href=|mailto:|#invite|#verify|#reset/);
    prospects.mailQueue.unconfirmed = 0;
    expect(panel()).toContain('Check the scheduler');
    prospects.mailQueue.delayed = 0;
    expect(panel()).not.toMatch(/Check the scheduler|Retries have stopped/);
  });

  it('shows why signup is unavailable and distinguishes an invite from an instant account', () => {
    const status = (mode: Prospects['mode'], hold: Prospects['registration']['hold']) =>
      renderToStaticMarkup(createElement(RegistrationControls, {
        mode, value: { ...registration, hold, paused: hold === 'paused' }, refresh: async () => {},
      }));
    expect(status('beta', null)).toContain('Invitation only');
    expect(status('open', null)).toContain('Instant signup');
    expect(status('open', 'full')).toContain('Waitlist only');
    expect(status('open', 'paused')).toContain('Resume registration');
    expect(status('open', 'workers')).toContain('worker and scheduler');
    expect(status('open', 'storage')).toContain('S3 storage');
    expect(status('beta', 'pricing')).toContain('Offer unavailable');
    for (const raw of ['0', '-1', '11.5', '1e2', '100001', ' ', '001']) expect(clientLimit(raw)).toBeUndefined();
    expect(clientLimit('')).toBeNull();
    expect(clientLimit('100000')).toBe(100000);
  });
});
