import type { BillingOrderKind } from './billing-orders.ts';

/** Safe in-app copy for the signed-in buyer. IDs refer to this account's projects only. */
export interface StudioUpdatesView {
  asOf: string;
  unread: number;
  items: {
    id: string;
    orderId: string;
    kind: BillingOrderKind;
    message: string;
    at: string;
    unread: boolean;
    attention: boolean;
  }[];
}

/** Day of delivery or cancellation, using current cost evidence for each completed order. */
export interface StudioReportDay {
  date: string;
  partial: boolean;
  accepted: number;
  delivered: number;
  cancelled: number;
  previews: number;
  revisions: number;
  recoveries: number;
  holds: number;
  onTime: number;
  withDeadline: number;
  revenueCents: number;
  generationCents: number;
  pendingCents: number;
  cancellationCostCents: number;
  operatorCents: number;
  overheadCents: number;
  contributionCents: number;
  unverified: number;
  ratings: number;
  averageScore: number | null;
}

export interface StudioDailyView {
  asOf: string;
  timeZone: string;
  mode: 'off' | 'rehearsal' | 'native';
  /** Newest first. The day still in progress has partial = true. */
  days: StudioReportDay[];
}
