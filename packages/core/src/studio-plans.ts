/** Rehearsal memberships only. USD cents, no real cards or production authorisation. */
export type StudioPlanOffer = {
  tier: string;
  slots: number;
  priceCents: number;
  availability: 'open' | 'full' | 'blocked';
};

export type RenewalBlock = 'account' | 'studio' | 'terms' | 'capacity' | 'budget' | 'unavailable';

export type StudioPlansView = {
  reservedCents: number;
  stoppedRenewal: { reason: RenewalBlock; tier: string; at: string } | null;
  version: number;
  status: 'none' | 'active' | 'pausing' | 'paused' | 'ending' | 'canceled' | 'past_due' | 'waitlist';
  tier: string | null;
  priceCents: number;
  slots: number;
  nextTier: string | null;
  nextPriceCents: number | null;
  periodEnd: string | null;
  retryAt: string | null;
  failures: number;
  failNext: boolean;
  monthlyAvailableCents: number;
  rolloverDays: number;
  offers: StudioPlanOffer[];
  availableCents: number;
  blockedReason: string | null;
  shortfalls: { orderId: string; quoteVersion: number; kind: string; amountCents: number }[];
  events: { id: string; action: string; tier: string | null; amountCents: number; createdAt: string }[];
};

export type StudioPlansAction = {
  requestId: string;
  version: number;
} & (
  | { action: 'start' | 'change' | 'waitlist' | 'retry' | 'resume'; tier: string; amountCents: number }
  | { action: 'pause' | 'cancel'; feedback?: string }
  | { action: 'fail_next' | 'restore' }
  | { action: 'topup'; orderId: string; quoteVersion: number; amountCents: number }
);
