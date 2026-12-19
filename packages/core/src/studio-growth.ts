// USD cents, UTC months and distinct people throughout. Test subscriptions
// describe recurring commitments, never recognised delivery revenue.
export type GrowthFunnel = {
  visits: number;
  configured: number;
  waitlisted: number;
  registrations: number;
  trackedRegistrations: number;
  trackedBuyers: number;
  buyers: number;
  samples: number;
  convertedSamples: number;
  episodes: number;
  convertedEpisodes: number;
  subscriptions: number;
  spendCents: number;
  cacCents: number | null;
  roiPercent: number | null;
  revenueCents: number;
  contributionCents: number;
};
export type GrowthBreakdown = GrowthFunnel & {
  dimension: 'source' | 'campaign' | 'referral' | 'niche' | 'segment';
  label: string;
};
export type GrowthHealth = {
  memberId: string;
  name: string;
  status: string;
  plan: string | null;
  deliveries: number;
  revenueCents: number;
  costCents: number;
  contributionCents: number;
  pendingCents: number;
  lastDelivery: string | null;
  priority: 'review' | 'opportunity' | 'steady';
  reason: string;
  action: string;
};
export type GrowthDraft = {
  id: string;
  recipient: string;
  trigger: string;
  subject: string;
  body: string;
  dueAt: string;
};
export type GrowthReport = {
  prevented30d: Record<import('./studio-plans.ts').RenewalBlock, number>;
  asOf: string;
  funnel: GrowthFunnel;
  attribution: GrowthBreakdown[];
  capacity: { total: number; available: number; committed: number; protected: number; recovery: number; waitlisted: number;
    ceilingCents: number | null;
    budget: { limitCents: number; usedCents: number; committedCents: number; freeCents: number } | null;
  };
  recurring: {
    mrrCents: number;
    arrCents: number;
    active: number;
    ending: number;
    pastDue: number;
    paused: number;
    cancelled: number;
    opening30d: number;
    lost30d: number;
    churnPercent: number | null;
    averageBuyerContributionCents: number | null;
    outstandingCents: number;
    pendingCents: number;
    costs30dCents: number;
  };
  projections: {
    days: 30 | 60 | 90;
    renewalsCents: number;
    costsCents: number;
    cashGapCents: number;
  }[];
  cohorts: { month: string; subscribers: number; retained: number }[];
  customers: GrowthHealth[];
  drafts: GrowthDraft[];
};
