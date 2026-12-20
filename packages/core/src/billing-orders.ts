import type { PartRevision, ScriptRevision, StudioBoard } from './studio-board.ts';
import type { StudioDirection } from './studio-memory.ts';

/** The quoted and collected amounts are integer USD cents. */
export type BillingOrderKind = 'SAMPLE' | 'EPISODE';
export type StudioKit = {
  name: string;
  audience: string;
  tone: string;
  look: 'editorial' | 'paper' | 'cinematic';
  voice: 'studio' | 'warm' | 'bright';
  color: string;
};
export type OrderCreative = { board?: StudioBoard; direction?: StudioDirection; kit: StudioKit; script: string };
export type SceneEdit = { second: number; note: string };
export type OrderForecast = {
  pricing: 'fixed' | 'adaptive';
  source: 'configured' | 'history' | 'simulation';
  observations: number;
  generationCents: number;
  overheadCents: number;
  bufferCents: number;
  suggestedCents: number | null;
  stages: Record<string, number>;
};
export type OrderEconomics = {
  periods?: { id: string; endsAt: string; fundedCents: number }[];
  forecast: OrderForecast | null;
  stages: Record<string, number>;
  spentCents: number;
  pendingCents: number;
  overheadCents: number;
  subscription: string | null;
  simulated: boolean;
};
export interface OrderProductionView {
  /** Owner only. Derived from the current production receipt, never the retail price. */
  partExpense?: { kind?: 'artwork' | 'narration'; seconds: number; pendingCents: number; spentCents: number };
  recoveryCount?: number;
  retryAt?: string;
  etaAt?: string;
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
  creative?: OrderCreative;
  /** Compact list only. Fetch the private order before displaying or reusing this script. */
  episodeScriptOmitted?: true;
  sceneEdits?: SceneEdit[];
  partRevision?: PartRevision;
  /** Narration lives only on the authenticated full board, never in this summary. */
  scriptRevision?: Pick<ScriptRevision, 'index' | 'pace'>;
  ownerEconomics?: OrderEconomics;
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
  previewJoins?: { part: number; cutMs: number; beforeMs: number; afterMs: number }[];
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
  intakeVersion?: number;
  safetyStopped?: boolean;
  intakeClosed?: boolean;
  adaptive?: boolean;
  nativeSamples?: boolean;
  automation?: 'native' | 'rehearsal';
  paused?: boolean;
  standardOffer?: StudioOffer;
  orders: BillingOrder[];
  metrics: BillingMetrics | null;
}

/** Owner-only snapshot. The public project list exposes only intakeClosed. */
export interface StudioHealthView {
  safety?: StudioSafetyView;
  checkedAt: string;
  intake: { closed: boolean; version: number };
  mode: 'off' | 'rehearsal' | 'native';
  paused: boolean;
  slots: { used: number; limit: number };
  capacity: { usedCents: number; committedCents: number; freeCents: number; limitCents: number; activeOrders: number } | null;
  audit: {
    checkedAccounts: number;
    checkedOrders: number;
    issueCount: number;
    issues: { code: string; orderId: string | null; message: string }[];
  };
  checks: { label: string; state: 'ok' | 'warning' | 'blocked'; message: string }[];
  attentionCount: number;
  attention: { orderId: string; code: string; urgent: boolean; message: string }[];
}

/** No member identifiers, request contents or processor references. */
export interface StudioSafetyView {
  activeId: string | null;
  burstCapCents: number;
  burstUsedCents: number;
  spikeMultiplier: number;
  spikeMinCents: number;
  incidents: {
    id: string;
    provider?: string;
    reason: 'EMERGENCY' | 'OVERRUN' | 'SPIKE' | 'BURST';
    orderId: string | null;
    observedMicros: string | null;
    limitMicros: string | null;
    createdAt: string;
    resolvedAt: string | null;
  }[];
}
