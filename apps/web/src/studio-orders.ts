import type { BillingOrder, BillingOrderKind } from '@docengine/core';

export const ordersUrl = '/api/billing/orders';
export const orderPath = (id: string) => `${ordersUrl}/${encodeURIComponent(id)}`;

/** Standard pricing, credits and fixed production terms always come from the server. */
export function briefPayload(kind: BillingOrderKind, standard: boolean, form: FormData) {
  const brief = String(form.get('brief') ?? '').trim();
  if (standard) return { kind, brief, standard: true };
  const style = String(form.get('style') ?? '').trim();
  const targetSeconds = kind === 'SAMPLE' ? 30 : Number(form.get('duration')) * 60;
  return { kind, brief, style, targetSeconds };
}

export const orderField = 'mt-1 block min-h-11 min-w-0 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-base font-normal text-stone-900 focus:outline-slate-700';
export const orderCard = 'min-w-0 space-y-4 rounded-2xl border border-stone-200 bg-white p-4 sm:p-5';
export type OrderAction = 'quote' | 'accept' | 'start' | 'preview' | 'revise' | 'approve' | 'cancel' | 'support' | 'retry-production' | 'account-maximum';
export type SubmitOrder = (action: OrderAction, data: object) => void;

export const orderLabels = {
  REQUESTED: 'Brief received',
  QUOTED: 'Quote ready',
  RESERVED: 'Funds reserved',
  IN_PROGRESS: 'In production',
  IN_REVIEW: 'Ready to review',
  REVISION_REQUESTED: 'Changes requested',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
} satisfies Record<BillingOrder['status'], string>;

/** Keep quote and cost inputs in integer cents, rejecting precision loss and scientific notation. */
export function decimalCents(text: string): number | null {
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!parts) return null;
  const cents = Number(parts[1] + (parts[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function runtimeLabel(seconds: number) {
  if (seconds < 60) return `${seconds} sec`;
  return seconds % 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} sec` : `${seconds / 60} min`;
}

export type OrderProduction = NonNullable<BillingOrder['production']>;
type Stage = Pick<BillingOrder, 'status' | 'expiresAt' | 'production'>;

export const productionLabels = {
  QUEUED: 'Queued',
  RUNNING: 'In production',
  QA: 'Quality checks',
  REVIEW: 'Ready to review',
  HELD: 'Production on hold',
  CANCELLED: 'Cancelled',
  DELIVERED: 'Delivered',
} satisfies Record<OrderProduction['state'], string>;

function automaticStage(order: Stage) {
  return order.production && ['RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED', 'IN_REVIEW'].includes(order.status)
    ? order.production.state : null;
}

export function overdue(order: Pick<BillingOrder, 'status' | 'dueAt'>, now: number) {
  return !!order.dueAt && ['RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED'].includes(order.status) && Date.parse(order.dueAt) < now;
}

export function expiredQuote(order: Stage, now: number) {
  return order.status === 'QUOTED' && (!order.expiresAt || !(Date.parse(order.expiresAt) > now));
}

export function orderLabel(order: Stage, now: number) {
  const stage = automaticStage(order);
  if (stage) return productionLabels[stage];
  return expiredQuote(order, now) ? 'Quote expired' : orderLabels[order.status];
}

/** A buyer and the production team have different next steps at each handover. */
export function needsAction(order: Stage, owner: boolean, now: number) {
  if (order.status === 'QUOTED') return owner === expiredQuote(order, now);
  const stage = automaticStage(order);
  if (stage) return owner ? stage === 'HELD' : order.status === 'IN_REVIEW' && stage === 'REVIEW';
  return owner
    ? ['REQUESTED', 'RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED'].includes(order.status)
    : order.status === 'IN_REVIEW';
}

export function orderKind(order: Pick<BillingOrder, 'kind' | 'targetSeconds'>) {
  return `${order.kind === 'SAMPLE' ? 'Sample' : 'Episode'} · ${runtimeLabel(order.targetSeconds)}`;
}
