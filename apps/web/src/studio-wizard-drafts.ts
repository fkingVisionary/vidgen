import { validTreatment } from './studio-treatment.ts';
import type { BillingOrderKind } from '@docengine/core';
import { restorableDirection } from './studio-memory-model.ts';
import { looks, quotePayload, voices, type Draft } from './studio-wizard-data.ts';

const prefix = 'studio:brief:v1:';
const lifetime = 12 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface SavedBrief {
  draft: Draft;
  step: number;
  savedAt: number;
  requestId: string | null;
}

// A reused brand starts its own draft, independent of a blank project or another order.
export function briefKey(workspace: string, member: string | undefined, kind: BillingOrderKind, source?: string) {
  return workspace && member ? prefix + JSON.stringify([workspace, member, kind, source ?? null]) : '';
}

export const boardPrefix = 'studio:board:v1:';

function keys(start = prefix) {
  const result: string[] = [];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(start)) result.push(key);
    }
  } catch { /* Storage may be disabled. Editing and retries still work in memory. */ }
  return result;
}

export function clearBriefDrafts() {
  for (const key of [...keys(), ...keys(boardPrefix)]) forgetBrief(key);
}

function text(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max;
}

// Incomplete fields, including a half-typed colour, must survive a refresh.
// Submission still performs the normal full validation at every step.
function valid({ draft, step, savedAt, requestId }: SavedBrief, now: number) {
  const kit = draft?.kit;
  return Number.isSafeInteger(savedAt) && savedAt <= now && now - savedAt < lifetime &&
    Number.isInteger(step) && step >= 0 && step <= 3 &&
    (requestId === null || (typeof requestId === 'string' && uuid.test(requestId))) &&
    (draft?.kind === 'SAMPLE' || draft?.kind === 'EPISODE') && typeof draft.standard === 'boolean' &&
    (draft.treatment === undefined || validTreatment(draft.treatment)) &&
    (draft.direction === undefined || restorableDirection(draft.direction)) &&
    text(draft.brief, 5000) && text(draft.script, 5000) && text(draft.style, 500) && text(draft.minutes, 24) &&
    kit && text(kit.name, 80) && text(kit.audience, 200) && text(kit.tone, 120) && text(kit.color, 7) &&
    typeof kit.look === 'string' && Object.hasOwn(looks, kit.look) && typeof kit.voice === 'string' && Object.hasOwn(voices, kit.voice);
}

export function loadBrief(key: string): SavedBrief | null {
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const value: SavedBrief = JSON.parse(raw);
    if (value && valid(value, Date.now())) return value;
  } catch { /* Ignore corrupt data and blocked storage. */ }
  forgetBrief(key);
  return null;
}

export function rememberBrief(key: string, value: SavedBrief) {
  if (!key) return false;
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // A stale previous version could be mistaken for the last submitted draft.
    forgetBrief(key);
    return false;
  }
}

export function forgetBrief(key: string, completed?: string) {
  if (!key) return;
  try {
    if (!completed || loadBrief(key)?.requestId === completed) sessionStorage.removeItem(key);
  } catch { /* Best effort when the browser disables storage. */ }
}

export function latestBriefLink(workspace: string, member: string | undefined, reusable: Set<string>) {
  if (!workspace || !member) return null;
  let last: { savedAt: number; url: string } | null = null;
  for (const key of keys()) {
    const value = loadBrief(key);
    if (!value || (last && value.savedAt <= last.savedAt)) continue;
    try {
      const [, , kind, source] = JSON.parse(key.slice(prefix.length));
      if ((kind !== 'SAMPLE' && kind !== 'EPISODE') || (source !== null && !reusable.has(source))) continue;
      if (key !== briefKey(workspace, member, kind, source)) continue;
      last = { savedAt: value.savedAt, url: '/orders?new=' + kind + (source ? '&kit=' + encodeURIComponent(source) : '') };
    } catch { /* An unrecognised storage key cannot select a project. */ }
  }
  return last?.url ?? null;
}

/** Bind a retry to exactly the fields sent to the server. Preserve it through navigation and reloads. */
export function snapshot(draft: Draft, step: number, previous: SavedBrief | null, sending = false): SavedBrief {
  const unchanged = previous?.requestId && JSON.stringify(quotePayload(previous.draft)) === JSON.stringify(quotePayload(draft));
  const requestId = unchanged ? previous.requestId : sending ? crypto.randomUUID() : null;
  return { draft, step, savedAt: Date.now(), requestId };
}
