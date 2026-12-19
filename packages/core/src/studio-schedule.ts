import type { BillingOrderKind } from './billing-orders.ts';

/** Owner view of automatic preview capacity. Excludes customer review time. */
export interface StudioScheduleView {
  asOf: string;
  totalSlots: number;
  reservedSlots: number;
  customerSlots: number;
  activeOrders: number;
  freeSlots: number;
  held: number;
  awaitingReview: number;
  queueCount: number;
  atRisk: number;
  /** Predicted finish for currently scheduled work. Null for an empty queue. */
  clearAt: string | null;
  /** First 20. Held orders and orders in review retain slots but have no worker time assigned. */
  queue: {
    orderId: string;
    kind: BillingOrderKind;
    version: number;
    state: 'QUEUED' | 'RUNNING' | 'QA';
    dueAt: string;
    previewAt: string;
    atRisk: boolean;
  }[];
  /** One new standard order, considered independently. Only schedule and slot constraints apply here. */
  offers: {
    kind: BillingOrderKind;
    targetSeconds: number;
    observations: number;
    source: 'history' | 'fallback';
    serviceSeconds: number;
    previewAt: string;
    dueAt: string;
    constraint: 'slots' | 'deadline' | null;
  }[];
}
