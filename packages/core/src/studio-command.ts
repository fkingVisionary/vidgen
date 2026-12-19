import type { StudioScheduleView } from './studio-schedule.ts';

/** USD cents. The current local calendar period includes today's partial results. */
export interface StudioCommandPeriod {
  start: string; // YYYY-MM-DD in timeZone
  delivered: number;
  cancelled: number;
  revenueCents: number;
  generationCents: number;
  cancellationCostCents: number;
  operatorCents: number;
  overheadCents: number;
  pendingCents: number;
  /** Closed-order contribution including pending maximums, excluding tax, marketing and general expenses. */
  contributionCents: number;
  unverified: number;
}

export interface StudioCommandData {
  asOf: string;
  timeZone: string;
  mode: 'off' | 'rehearsal' | 'native';
  billing: 'off' | 'sandbox' | 'stripe_test';
  periods: Record<'today' | 'week' | 'month', StudioCommandPeriod>;
  activeCustomers: number;
  activeSubscriptions: number;
  pastDue: number;
  waitlisted: number; // storefront applicants
  schedule: StudioScheduleView;
  productionPaused: boolean;
  intakeClosed: boolean;
  /** Null if any active production is missing its original cap. */
  budget: { usedCents: number; committedCents: number; freeCents: number; limitCents: number } | null;
  support: {
    disputes: number; rights: number; refundRequests: number; // open cases
    refunds: number; refundCents: number; chargebacks: number; chargebackCents: number; // month to date
  };
  /** Latest overnight window, local 18:00–08:00, partial before 08:00. */
  overnight: { from: string; to: string; delivered: number; previews: number; holds: number; recoveries: number };
  /** Up to 20 open customer orders due for preview, including manual work. */
  upcoming: { orderId: string; kind: 'SAMPLE' | 'EPISODE'; dueAt: string; state: 'HELD' | 'MISSING' | 'MANUAL' | 'QUEUED' | 'RUNNING' | 'QA' }[];
  /** Up to 20 current holds. See schedule.held for total. */
  failures: { orderId: string; kind: 'SAMPLE' | 'EPISODE'; version: number; heldAt: string }[];
}
