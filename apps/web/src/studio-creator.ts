import type { BillingOrder, SceneEdit } from '@docengine/core';
import { formatDate } from './format.ts';
import { needsAction, orderLabel } from './studio-orders.ts';

export type ProjectFilter = 'all' | 'action' | 'production' | 'delivered';

export function titleOf(order: BillingOrder) {
  const firstLine = order.brief.trim().split('\n', 1)[0]!.trim();
  return firstLine.length > 88 ? firstLine.slice(0, 87).trimEnd() + '…' : firstLine;
}

export function projectGroup(order: BillingOrder, now: number): ProjectFilter {
  if (needsAction(order, false, now)) return 'action';
  if (order.status === 'DELIVERED') return 'delivered';
  if (['RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED'].includes(order.status)) return 'production';
  return 'all';
}

/** Requests and cancelled orders are visible in All. No project changes order during a review. */
export function projectShelf(orders: BillingOrder[], filter: ProjectFilter, search: string, now: number) {
  const text = search.trim().toLowerCase();
  return orders.filter((item) => {
    if (filter !== 'all' && projectGroup(item, now) !== filter) return false;
    return !text || [item.brief, item.style, item.creative?.kit.name, item.kind, orderLabel(item, now)]
      .some((value) => value?.toLowerCase().includes(text));
  }).sort((a, b) => Number(needsAction(b, false, now)) - Number(needsAction(a, false, now)) ||
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** The quoted deadline is distinct from a historical forecast, and stale forecasts don't count down to zero. */
export function projectTiming(order: BillingOrder, now: number) {
  if (order.status === 'DELIVERED') return 'Delivered ' + formatDate(order.deliveredAt);
  if (order.status === 'QUOTED' && order.expiresAt && Date.parse(order.expiresAt) > now) return 'Expires ' + formatDate(order.expiresAt);
  if (projectGroup(order, now) === 'production') {
    const eta = order.production?.etaAt;
    if (order.production?.state !== 'HELD' && eta && Date.parse(eta) > now) return 'Estimated finish ' + formatDate(eta);
    if (order.dueAt) return (Date.parse(order.dueAt) < now ? 'Overdue since ' : 'Due ') + formatDate(order.dueAt);
  }
  return 'Updated ' + formatDate(order.updatedAt);
}

export const sceneTime = (second: number) => `${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')}`;

export function markScene(seconds: number, target: number, edits: SceneEdit[]): { second: number } | { error: string } {
  const second = Math.floor(seconds);
  if (edits.length >= 12) return { error: 'A revision can include up to 12 moments.' };
  if (!Number.isFinite(second) || second < 0 || second >= target) return { error: 'Choose a moment before ' + sceneTime(target) + ' or describe it in the summary.' };
  if (edits.some((item) => item.second === second)) return { error: 'You already marked ' + sceneTime(second) + '. Edit the existing note instead.' };
  return { second };
}

export function revisionPayload(version: number, summary: string, edits: SceneEdit[]): { data: { version: number; notes: string; sceneEdits?: SceneEdit[] } } | { error: string } {
  const notes = summary.trim();
  if (!notes) return { error: 'Add a summary of the changes you want.' };
  const sceneEdits = edits.map((item) => ({ second: item.second, note: item.note.trim() }));
  const blank = sceneEdits.find((item) => !item.note);
  if (blank) return { error: 'Describe the change at ' + sceneTime(blank.second) + ' or remove that moment.' };
  return { data: { version, notes, ...(sceneEdits.length ? { sceneEdits } : {}) } };
}
