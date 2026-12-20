import type { StudioKit } from '@docengine/core';

export const segments = {
  creators: {
    label: 'New creators', line: 'Your story,', ending: 'illustrated.',
    intro: 'Plan your first YouTube documentary, choose its look and try the review process with a 30-second test clip.',
    example: 'Ocean mysteries',
  },
  channels: {
    label: 'Channels', line: 'Your series,', ending: 'on schedule.',
    intro: 'Map out four weeks of stories. Choose a visual style, audition a voice and estimate the cost of your next series.',
    example: 'Science for curious adults',
  },
  agencies: {
    label: 'Agencies', line: 'Many brands,', ending: 'distinct voices.',
    intro: 'Start with one client brief. Explore illustration and voice options, then review a four-week calendar and budget.',
    example: 'Design and architecture',
  },
} as const;
export type Segment = keyof typeof segments;
export type ChannelPlan = Pick<StudioKit, 'look' | 'voice'> & {
  name: string;
  niche: string;
  topic: string;
  episodes: 1 | 2 | 4 | 8;
};
export type Showcase = {
  mode: 'open' | 'beta';
  accountMail?: true;
  name: string;
  offer: {
    style: string;
    episodeMinutes: number;
    sampleCents: number;
    episodeCents: number;
    deliveryDays: number;
    revisionLimit: number;
  };
  open: boolean;
  remaining: number;
};

export function segmentOf(path: string): Segment {
  const part = path.split('/')[2];
  return part === 'channels' || part === 'agencies' ? part : 'creators';
}

// Do not propagate arbitrary query data, email addresses or invite secrets.
export function attribution(search: string) {
  const params = new URLSearchParams(search);
  function value(name: string) {
    const raw = params.get(name)?.toLowerCase() ?? '';
    return /^[a-z0-9_-]{1,64}$/.test(raw) ? raw : '';
  }
  return { source: value('utm_source'), campaign: value('utm_campaign'), referral: value('ref') };
}

export function cleanPlan(plan: ChannelPlan): ChannelPlan {
  const { name, niche, topic, episodes, look, voice } = plan;
  return { name: name.trim(), niche: niche.trim(), topic: topic.trim(), episodes, look, voice };
}

/** The same sample is only credited once. No order, price override or allowance
 * is sent by the public planner. A fresh quote in Projects sets the real terms. */
export function estimate(offer: Showcase['offer'], episodes: ChannelPlan['episodes']) {
  const credit = Math.min(offer.episodeCents, offer.sampleCents);
  return {
    credit, first: offer.episodeCents - credit,
    total: offer.episodeCents * episodes + offer.sampleCents - credit,
  };
}

export function calendar(input: ChannelPlan) {
  const { topic, niche, episodes } = cleanPlan(input);
  const subject = niche || 'your subject';
  const prompts = [
    topic || 'Your first story', 'How ' + subject + ' changed over time', 'A day with someone working in ' + subject,
    'One misconception about ' + subject, 'The hidden costs of ' + subject, 'A turning point for ' + subject,
    'A field guide to ' + subject, 'The next big question in ' + subject,
  ];
  return prompts.slice(0, episodes).map((title, i) => ({ day: 1 + Math.floor(i * 28 / episodes), title }));
}

export function dollars(cents: number) {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0 });
}

export function marketAccess(show: Pick<Showcase, 'mode' | 'open'>) {
  if (show.mode === 'beta') return 'Invite-only beta';
  return show.mode === 'open' && show.open ? 'Open beta' : 'Waitlist only';
}

export type OfferChange = { label: string; before: string; now: string };

/** Compare the visible decision, not every fluctuation in the studio queue.
 * Keep this projection separate from both the visit token and signup fields. */
export function offerChanges(before: Showcase, now: Showcase, episodes: ChannelPlan['episodes']): OfferChange[] {
  function terms(show: Showcase) {
    const { offer } = show;
    return {
      'Access': marketAccess(show),
      'Account emails': show.accountMail ? 'Enabled' : 'Off',
      'Sample (USD)': dollars(offer.sampleCents),
      'Episode (USD)': dollars(offer.episodeCents),
      'Episode length': offer.episodeMinutes + ' min',
      'Style': offer.style,
      'First preview': offer.deliveryDays + (offer.deliveryDays === 1 ? ' day' : ' days'),
      'Revisions': String(offer.revisionLimit),
      ...(episodes > 1 && { 'Monthly plan': show.remaining >= episodes ? 'Open' : 'On hold' }),
    };
  }
  const previous = terms(before);
  return Object.entries(terms(now)).flatMap(([label, value]) => {
    const old = previous[label as keyof typeof previous];
    return old === value || old === undefined ? [] : [{ label, before: old, now: value }];
  });
}
