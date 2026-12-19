import type { StudioKit } from '@docengine/core';

export const segments = {
  creators: {
    label: 'New creators', line: 'Your story,', ending: 'illustrated.',
    intro: 'Start a YouTube channel without going on camera. Plan a narrated film, choose its look and try a 30-second cut of your own idea.',
    example: 'Ocean mysteries',
  },
  channels: {
    label: 'Channels', line: 'Your series,', ending: 'on schedule.',
    intro: 'Set a rhythm for your next four weeks. Try a narrated scene in your channel’s style before you plan a full episode.',
    example: 'Science for curious adults',
  },
  agencies: {
    label: 'Agencies', line: 'Many brands,', ending: 'distinct voices.',
    intro: 'Start with one client brief. Review an illustrated sample together, then keep each brand’s direction, budget and series calendar separate.',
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
