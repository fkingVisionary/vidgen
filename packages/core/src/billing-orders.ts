/** The quoted and collected amounts are integer USD cents. */
export type BillingOrderKind = 'SAMPLE' | 'EPISODE';
export interface OrderProductionView {
  mode: 'native' | 'rehearsal';
  state: 'QUEUED' | 'RUNNING' | 'QA' | 'REVIEW' | 'HELD' | 'CANCELLED' | 'DELIVERED';
  version: number;
  stage: string;
  reason: string | null;
  capCents: number | null;
  spentCents: number | null;
  pendingCents: number | null;
  monthlyCents: number | null;
  monthlyCapCents: number | null;
  projectId: string | null;
  canRetry: boolean;
  pendingRequests?: { id: string; service: string; operation: string; maximumMicros: string; createdAt: string }[];
}
export type BillingOrderStatus = 'REQUESTED' | 'QUOTED' | 'RESERVED' | 'IN_PROGRESS' | 'IN_REVIEW' | 'REVISION_REQUESTED' | 'DELIVERED' | 'CANCELLED';

export interface BillingOrder {
  production?: OrderProductionView;
  id: string;
  memberId: string;
  memberEmail: string;
  kind: BillingOrderKind;
  brief: string;
  targetSeconds: number;
  style: string;
  status: BillingOrderStatus;
  quoteVersion: number;
  priceCents: number | null;
  creditCents: number;
  totalCents: number | null;
  sampleOrderId: string | null;
  revisionLimit: number;
  revisionsUsed: number;
  deliveryDays: number | null;
  expiresAt: string | null;
  acceptedAt: string | null;
  dueAt: string | null;
  startedAt: string | null;
  previewVersion: number | null;
  approvedVersion: number | null;
  revisionNotes: string | null;
  previewUrl: string | null;
  deliveryUrl: string | null;
  downloadUrl: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  reason: string | null;
  /** Internal figures are visible to the operator only. */
  supportMinutes: number | null;
  operatorCostCents: number | null;
  createdAt: string;
  updatedAt: string;
}

/** All-time figures. Repeat clients have at least two delivered orders. */
export interface BillingMetrics {
  deliveredOrders: number;
  deliveredEpisodes: number;
  cancelledOrders: number;
  payingClients: number;
  repeatClients: number;
  repeatEpisodeClients: number;
  revenueCents: number;
  reservedCents: number;
  sampleCreditsCents: number;
  operatorCostCents: number;
  supportMinutes: number;
}

export interface StudioOffer {
  style: string;
  sampleCents: number;
  episodeCents: number;
  episodeMinutes: number;
  revisionLimit: number;
  deliveryDays: number;
}

export interface BillingOrdersView {
  automation?: 'native' | 'rehearsal';
  paused?: boolean;
  standardOffer?: StudioOffer;
  orders: BillingOrder[];
  metrics: BillingMetrics | null;
}
