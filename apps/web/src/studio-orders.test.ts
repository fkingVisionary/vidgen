import type { BillingOrder, BillingOrdersView, StudioOffer } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { BriefForm, OrderDetail, OrderMetrics } from './pages/OrdersPage.tsx';
import { AutomationControl } from './studio-orders-production.tsx';
import { briefPayload, decimalCents, expiredQuote, needsAction, orderKind, orderLabel, overdue } from './studio-orders.ts';

const stamp = '2026-12-19T01:00:00.000Z';
const now = Date.parse(stamp);
const quote: BillingOrder = {
  id: 'order-7', memberId: 'buyer', memberEmail: 'buyer@example.com',
  kind: 'EPISODE', brief: 'A story about rain', style: 'Animated', targetSeconds: 1800, status: 'QUOTED',
  quoteVersion: 2, priceCents: 22350, creditCents: 2025, totalCents: 20325, sampleOrderId: 'sample-3',
  revisionLimit: 1, revisionsUsed: 0, deliveryDays: 5, expiresAt: '2099-12-29T00:00:00.000Z', acceptedAt: null,
  dueAt: null, startedAt: null, previewVersion: null, approvedVersion: null, revisionNotes: null,
  previewUrl: null, deliveryUrl: null, downloadUrl: null, deliveredAt: null, cancelledAt: null, reason: null,
  supportMinutes: 21, operatorCostCents: 8000, createdAt: stamp, updatedAt: stamp,
};
const review: BillingOrder = {
  ...quote, status: 'IN_REVIEW', previewUrl: '/api/billing/orders/order-7/preview/3/master',
  previewVersion: 3, acceptedAt: stamp, dueAt: stamp, startedAt: stamp,
};

function detail(order: BillingOrder, owner = false, paused = false) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(['order-delivery', order.id, 3], {
    title: 'Rain', version: 3, mock: true, durationMs: 1_800_000,
    files: [{ name: 'master', label: 'MP4 video' }, { name: 'srt', label: 'SRT captions' }],
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, null, createElement(OrderDetail, { order, owner, paused, newEpisode: () => {} }))));
  client.clear();
  return html;
}

describe('optional studio format', () => {
  const offer: StudioOffer = {
    style: 'Flat paper animation', sampleCents: 2499, episodeCents: 27000,
    episodeMinutes: 18, revisionLimit: 1, deliveryDays: 4,
  };
  function briefForm(initialKind: BillingOrder['kind'], standardOffer?: StudioOffer, automation?: BillingOrdersView['automation']) {
    const client = new QueryClient();
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(BriefForm, { initialKind, standardOffer, automation, onCreated: () => {}, cancel: null })));
    client.clear();
    return html;
  }
  it('shows the fixed terms before requesting an instant quote, with a custom option', () => {
    const sample = briefForm('SAMPLE', offer);
    expect(sample).toContain('US$24.99');
    expect(sample).toContain('30 seconds');
    expect(sample).toContain('Custom quote');
    expect(sample).toContain('Get instant quote');
    const episode = briefForm('EPISODE', offer);
    expect(episode).toContain('US$270.00');
    expect(episode).toContain('18 min');
    expect(episode).toContain(offer.style);
    expect(episode).toContain('1 revision included');
    expect(episode).toContain('Delivery within 4 days of acceptance');
    expect(episode).not.toContain('Target length (minutes)');
    expect(episode).not.toContain('Accept quote');
  });
  it('retains the custom form without a configured offer', () => {
    const html = briefForm('EPISODE');
    expect(html).toContain('Style and voice');
    expect(html).toContain('Target length (minutes)');
    expect(html).toContain('Send private brief');
    expect(html).not.toContain('instant quote');
  });
  it('explains what starts on confirmation for native and rehearsal workspaces', () => {
    expect(briefForm('EPISODE', offer, 'native')).toContain('Production starts automatically');
    expect(briefForm('SAMPLE', offer, 'native')).toContain('The studio team produces your sample');
    expect(briefForm('EPISODE', offer, 'rehearsal')).toContain('watermarked rehearsal');
    expect(briefForm('SAMPLE', offer, 'rehearsal')).toContain('for testing only');
    expect(briefForm('EPISODE', undefined, 'native')).not.toContain('starts automatically');
  });
  it('never sends custom terms or acceptance with a standard quote request', () => {
    const form = new FormData();
    form.set('brief', ' A short history ');
    form.set('style', 'Custom');
    form.set('duration', '12');
    form.set('priceCents', '12345');
    expect(briefPayload('EPISODE', true, form)).toEqual({ kind: 'EPISODE', brief: 'A short history', standard: true });
    expect(briefPayload('EPISODE', false, form)).toEqual({ kind: 'EPISODE', brief: 'A short history', style: 'Custom', targetSeconds: 720 });
    expect(briefPayload('SAMPLE', false, form)).toMatchObject({ targetSeconds: 30 });
  });
});

describe('quote amounts and deadlines', () => {
  it('uses exact cents for decimal inputs and rejects ambiguous precision', () => {
    expect(decimalCents('0.29')).toBe(29);
    expect(decimalCents('100.5')).toBe(10050);
    expect(decimalCents(' 97 ')).toBe(9700);
    for (const invalid of ['1e4', '9.999', '-50', '', '7,00', '987654321234567890']) expect(decimalCents(invalid)).toBeNull();
  });
  it('moves expired quotes back to the studio and marks late production separately', () => {
    const expired = { ...quote, expiresAt: stamp };
    expect(needsAction(quote, false, now)).toBe(true);
    expect(needsAction(quote, true, now)).toBe(false);
    expect(expiredQuote(expired, now)).toBe(true);
    expect(orderLabel(expired, now)).toBe('Quote expired');
    expect(needsAction(expired, true, now)).toBe(true);
    expect(needsAction(expired, false, now)).toBe(false);
    expect(overdue({ status: 'RESERVED', dueAt: stamp }, now + 1)).toBe(true);
    expect(overdue(review, now + 1)).toBe(false);
    expect(orderKind(quote)).toBe('Episode · 30 min');
    expect(orderKind({ kind: 'SAMPLE', targetSeconds: 30 })).toBe('Sample · 30 sec');
  });
});

describe('buyer and operator order views', () => {
  it('shows the credit, final limit and delivery terms without internal figures', () => {
    const html = detail(quote);
    expect(html).toContain('US$223.50 less US$20.25 sample credit');
    expect(html).toContain('US$203.25');
    expect(html).toContain('5 days');
    expect(html).toContain('1 included');
    expect(html).not.toContain('Internal costs');
    expect(html).not.toContain('Update quote');
    expect(html).not.toContain(quote.memberEmail);
  });
  it('separates client cancellation before production from operator controls', () => {
    expect(detail({ ...quote, status: 'RESERVED', acceptedAt: stamp })).toContain('Confirm cancellation');
    expect(detail({ ...quote, status: 'IN_PROGRESS' })).not.toContain('Confirm cancellation');
    const staff = detail({ ...quote, status: 'IN_PROGRESS' }, true);
    expect(staff).toContain('Internal costs and support');
    expect(staff).toContain('Share a preview');
    expect(staff).toContain('Confirm cancellation');
    expect(staff).toContain(quote.memberEmail);
  });
  it('ties approval to the selected preview and accounts for used revisions', () => {
    const html = detail(review);
    expect(html).toContain(review.previewUrl);
    expect(html).toContain('Approve preview v3');
    expect(html).toContain('Request changes');
    expect(html).not.toContain('Download files');
    expect(detail({ ...review, revisionsUsed: 1 })).not.toContain('Request changes');
    expect(detail(review, true)).not.toContain('Approve preview');
  });
  it('only renders download links for files supplied by the approved version', () => {
    const html = detail({ ...review, approvedVersion: 3, previewUrl: null, status: 'DELIVERED', deliveredAt: stamp });
    expect(html).toContain('/api/billing/orders/order-7/delivery/3/master');
    expect(html).toContain('/api/billing/orders/order-7/delivery/3/srt');
    expect(html).not.toContain('/thumbnail');
    expect(html).not.toContain('Confirm cancellation');
  });
  it('separates repeat episode buyers from repeat clients and labels simulated figures', () => {
    const html = renderToStaticMarkup(createElement(OrderMetrics, { metrics: {
      deliveredOrders: 9, deliveredEpisodes: 6, cancelledOrders: 1, payingClients: 5, repeatClients: 3, repeatEpisodeClients: 2,
      revenueCents: 49000, reservedCents: 12000, sampleCreditsCents: 4000, operatorCostCents: 10000, supportMinutes: 77,
    } }));
    expect(html).toContain('test activity');
    expect(html).toContain('3 repeat clients out of 5 paying clients');
    expect(html).toContain('2 repeat episode clients');
    expect(html).toContain('77 support minutes');
  });
});

describe('automatic order production', () => {
  const production: NonNullable<BillingOrder['production']> = {
    state: 'RUNNING', mode: 'native', version: 2, stage: 'Building the storyboard', reason: null,
    spentCents: 3210, pendingCents: 1001, capCents: 8300, monthlyCents: 87654, monthlyCapCents: 195000,
    projectId: 'internal-project', canRetry: false,
  };
  const running: BillingOrder = { ...quote, status: 'IN_PROGRESS', acceptedAt: stamp, production };
  it('only offers the studio pause control to owners when the server exposes its state', () => {
    function control(owner: boolean, paused?: boolean) {
      const client = new QueryClient();
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AutomationControl, { owner, paused })));
      client.clear();
      return html;
    }
    expect(control(false, true)).toBe('');
    expect(control(false, false)).toBe('');
    expect(control(true)).toBe('');
    expect(control(true, false)).toContain('Pause automation');
    expect(control(true, false)).toContain('Calls already sent may still incur charges');
    expect(control(true, true)).toContain('Resume automation');
    expect(control(true, true)).not.toContain('Confirm resume');
  });
  it('shows live milestones and keeps the manual start and preview controls out of automatic orders', () => {
    const html = detail(running, true);
    expect(html).toContain('Building the storyboard');
    expect(html).toContain('aria-current="step"');
    expect(html).not.toContain('Share a preview');
    expect(html).not.toContain('Mark production started');
    expect(html).toContain('Confirm cancellation');
    expect(detail(running)).not.toContain('Confirm cancellation');
    expect(needsAction(running, true, now)).toBe(false);
    const queued: BillingOrder = { ...running, status: 'RESERVED', production: { ...production, state: 'QUEUED' } };
    expect(detail(queued, true)).not.toContain('Mark production started');
    expect(detail(queued)).toContain('Confirm cancellation');
    expect(orderLabel({ ...running, production: { ...production, state: 'QA' } }, now)).toBe('Quality checks');
  });
  it('keeps hold details, provider amounts and retry private to the owner even with unredacted data', () => {
    const held: BillingOrder = {
      ...running, production: { ...production, state: 'HELD', stage: 'Waiting for the studio', reason: 'Private provider note', canRetry: true },
    };
    const staff = detail(held, true);
    expect(staff).toContain('New automatic spending is blocked');
    expect(staff).toContain('US$203.25');
    expect(needsAction(held, true, now)).toBe(true);
    expect(needsAction(held, false, now)).toBe(false);
    const buyer = detail(held);
    expect(buyer).toContain('Production on hold');
    for (const value of ['Private provider note', 'Retry production', 'internal-project', 'US$32.10', 'US$10.01', 'US$83.00', 'US$876.54', 'US$1,950.00']) {
      expect(staff).toContain(value);
      expect(buyer).not.toContain(value);
    }
    expect(detail({ ...held, production: { ...production, state: 'HELD' } }, true)).not.toContain('Retry production');
    expect(detail({ ...running, production: { ...production, canRetry: true } }, true)).not.toContain('Retry production');
    expect(detail(held, true, true)).not.toContain('Retry production');
    expect(detail(held, true, true)).toContain('Resume studio automation');
    expect(detail(held, true, true)).toContain('Confirm cancellation');
  });
  it('keeps rehearsal previews and deliveries clearly marked and preserves approval and revisions', () => {
    const ready: BillingOrder = { ...review, production: { ...production, state: 'REVIEW', mode: 'rehearsal', version: 3 } };
    const html = detail(ready);
    expect(html).toContain('Rehearsal · test only');
    expect(html).toContain('Approve preview v3');
    expect(html).toContain('Request changes');
    expect(needsAction(ready, false, now)).toBe(true);
    expect(needsAction(ready, true, now)).toBe(false);
    const delivered = detail({
      ...ready, status: 'DELIVERED', approvedVersion: 3, deliveredAt: stamp,
      production: { ...production, mode: 'rehearsal', version: 3, state: 'DELIVERED' },
    });
    expect(delivered).toContain('Watermarked rehearsal files');
    expect(delivered).toContain('/delivery/3/master');
    expect(delivered).not.toContain('Confirm cancellation');
  });
});
