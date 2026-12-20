import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { attribution, calendar, cleanPlan, dollars, estimate, marketAccess, offerChanges, segmentOf, type ChannelPlan, type Showcase } from './studio-market-model.ts';
import { ChangedOffer, MonthPlan } from './studio-market.tsx';

const plan: ChannelPlan = {
  name: 'West coast', niche: 'Maritime history', topic: 'The last lighthouse',
  look: 'paper', voice: 'warm', episodes: 4,
};
const offer = {
  style: 'Illustrated', episodeMinutes: 20, deliveryDays: 4, revisionLimit: 1, episodeCents: 32_000, sampleCents: 1_800,
};

describe('public channel planning', () => {
  it('accepts the three audience pages and drops tracking values outside the campaign vocabulary', () => {
    expect(['/start', '/start/creators', '/start/channels/', '/start/agencies', '/start/__proto__'].map(segmentOf))
      .toEqual(['creators', 'creators', 'channels', 'agencies', 'creators']);
    expect(attribution('?utm_source=YouTube&utm_campaign=Spring_27&ref=partner-1&invite=omit'))
      .toEqual({ source: 'youtube', campaign: 'spring_27', referral: 'partner-1' });
    expect(attribution('?utm_source=x%40foo.test&ref=<script>&utm_campaign=' + 'x'.repeat(65)))
      .toEqual({ source: '', campaign: '', referral: '' });
  });

  it('submits only the six creative preferences, without auth data, prices or permission to render', () => {
    const draft = { ...plan, niche: ' Maritime history ', name: 'West coast ', topic: ' The last lighthouse',
      password: 'secret', email: 'client@example.test', rights: true, creditCents: 100, approved: true, script: 'private' };
    expect(cleanPlan(draft)).toStrictEqual(plan);
  });

  it('takes credit once and never reduces an episode below zero', () => {
    expect(estimate(offer, 4)).toEqual({ first: 30_200, credit: 1_800, total: 128_000 });
    expect(estimate({ ...offer, episodeCents: 500 }, 2)).toEqual({ first: 0, credit: 500, total: 2_300 });
    expect(dollars(1_501)).toEqual('$15.01');
    expect(dollars(32_000)).toEqual('$320');
  });

  it('distributes the proposed topics over four weeks with the original story first', () => {
    for (const episodes of [1, 2, 4, 8] as const) {
      const dates = calendar({ ...plan, episodes });
      expect(dates).toHaveLength(episodes);
      expect(dates[0]).toEqual({ day: 1, title: plan.topic });
      expect(new Set(dates.map(d => d.day)).size).toBe(episodes);
      expect(dates.every(d => d.day >= 1 && d.day <= 28)).toBe(true);
    }
    expect(calendar(plan).map(s => s.day)).toEqual([1, 8, 15, 22]);
  });

  it('shows provisional USD pricing, the separate approval and escaped public input', () => {
    const html = renderToStaticMarkup(createElement(MonthPlan, { plan: { ...plan, topic: '<script>test</script>' }, offer }));
    expect(html).toContain('USD');
    expect(html).toContain('$1,280');
    expect(html).toContain('$302');
    expect(html).toContain('your approval');
    expect(html).toContain('&lt;script&gt;test&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });
});

const initial: Showcase = { name: 'Studio', mode: 'open', open: true, remaining: 8, offer };

describe('reviewing public access and terms', () => {
  it('distinguishes direct signup, invite-only applications and a temporary waitlist', () => {
    expect(marketAccess(initial)).toBe('Open beta');
    expect(marketAccess({ mode: 'open', open: false })).toBe('Waitlist only');
    expect(marketAccess({ mode: 'beta', open: true })).toBe('Invite-only beta');
    expect(marketAccess({ mode: 'beta', open: false })).toBe('Invite-only beta');
    expect(offerChanges(initial, { ...initial, open: false, remaining: 0 }, 1))
      .toEqual([{ label: 'Access', before: 'Open beta', now: 'Waitlist only' }]);
  });

  it('requires another review when account email delivery changes', () => {
    expect(offerChanges(initial, { ...initial, accountMail: true }, 1))
      .toEqual([{ label: 'Account emails', before: 'Off', now: 'Enabled' }]);
  });

  it('flags the selected recurring plan becoming unavailable without exposing inventory churn', () => {
    expect(offerChanges(initial, { ...initial, remaining: 4 }, 4)).toEqual([]);
    expect(offerChanges(initial, { ...initial, remaining: 1 }, 1)).toEqual([]);
    expect(offerChanges(initial, { ...initial, remaining: 3 }, 4))
      .toEqual([{ label: 'Monthly plan', before: 'Open', now: 'On hold' }]);
  });

  it('reviews new prices and terms even if the estimated total stays the same', () => {
    const repriced = { ...initial, offer: { ...offer, sampleCents: 2000 } };
    expect(estimate(initial.offer, 4).total).toBe(estimate(repriced.offer, 4).total);
    expect(offerChanges(initial, repriced, 4)).toEqual([{ label: 'Sample (USD)', before: '$18', now: '$20' }]);
    const changes = offerChanges(initial, { ...initial, mode: 'beta', offer: {
      ...offer, episodeMinutes: 15, episodeCents: 20_005, style: '<script>invalid</script>', deliveryDays: 1, revisionLimit: 0,
    } }, 1);
    expect(changes.map(change => change.label)).toEqual(['Access', 'Episode (USD)', 'Episode length', 'Style', 'First preview', 'Revisions']);
    const html = renderToStaticMarkup(createElement(ChangedOffer, { changes }));
    expect(html).toContain('role="status"');
    expect(html).toContain('$200.05');
    expect(html).toContain('1 day');
    expect(html).toContain('&lt;script&gt;invalid&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(renderToStaticMarkup(createElement(ChangedOffer, { changes: [] }))).toBe('');
  });
});
