import {
  parseStudioEnginePlan, studioEnginePlan, type ChannelListItemView, type StudioEngineDestination,
  type StudioEnginePlan, type StudioEnginePreview, type StudioEngineRequest,
} from '@docengine/core';
import type { StudioSessionView } from './studio-account.tsx';
import { decimalCents } from './studio-orders.ts';

export type PlanChannel = Pick<ChannelListItemView, 'id' | 'name' | 'guideVersion' | 'internal' | 'status'> & {
  format: 'EPISODE' | 'FILM' | null;
};

export function canImportPlan({ mode, workspace, user }: StudioSessionView) {
  return mode === 'accounts' && user?.role === 'OWNER' && workspace.kind === 'owner' && workspace.billing === 'off' && !workspace.storefront;
}

export function compatibleChannels(channels: PlanChannel[], plan: StudioEnginePlan, episodes: boolean) {
  const anthology = plan.structure === 'anthology';
  return channels.filter(c => !c.internal && c.status === 'ACTIVE' && c.guideVersion !== null &&
    (anthology ? episodes && c.format === 'EPISODE' : c.format === 'FILM'));
}

// Validate on the device before the first request. Rebuild from the core
// allowlist so a brief, script or file metadata can never ride along.
export function readEnginePlan(json: string) {
  return studioEnginePlan(parseStudioEnginePlan(JSON.parse(json)));
}

export function episodeCapCents(amount: string) {
  const cents = decimalCents(amount);
  return cents !== null && cents >= 100 && cents <= 100000 ? cents : null;
}

export function planRequest(plan: StudioEnginePlan, channelId: string, amount: string): StudioEngineRequest | null {
  if (!channelId) return null;
  if (plan.structure === 'single') return { channelId, plan };
  const capCents = episodeCapCents(amount);
  return capCents !== null ? { channelId, plan, capCents } : null;
}

export function checkDestination(value: StudioEngineDestination, plan: StudioEnginePlan) {
  const film = plan.structure === 'single';
  if (value?.kind !== (film ? 'film' : 'anthology') ||
      typeof value.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value.id) ||
      value.href !== (film ? '/projects/' : '/episodes/') + value.id) throw new Error('Invalid destination.');
  return value;
}

export function checkPreview(result: StudioEnginePreview, input: StudioEngineRequest) {
  const plan = studioEnginePlan(parseStudioEnginePlan(result.plan));
  if (JSON.stringify(plan) !== JSON.stringify(input.plan) || result.channel?.id !== input.channelId ||
      typeof result.channel.name !== 'string' || !result.channel.name.trim() ||
      !Number.isSafeInteger(result.channel.guideVersion) || result.channel.guideVersion < 1 ||
      typeof result.digest !== 'string' || !/^[a-f0-9]{64}$/.test(result.digest) ||
      (input.capCents === undefined ? result.capCents !== null :
        !Number.isSafeInteger(result.capCents) || result.capCents === null || result.capCents < 100 || result.capCents > input.capCents)) {
    throw new Error('Changed plan.');
  }
  if (result.existing !== null) checkDestination(result.existing, plan);
  return result;
}

// Keep internal errors out of the UI. Only the known owner-facing conflicts
// can be displayed, never arbitrary messages from a service or provider.
const conflicts = new Set([
  'Enable anthology episodes in this owner studio before importing a series.',
  'Choose an active production channel.',
  'Choose a channel with a current guide that matches the format of the plan.',
  'This story count exceeds the channel guide.',
  'Review the episode budget in this channel’s guide.',
  'Decide the open pitch on this channel before importing another one.',
  'The plan, owner or channel settings changed. Review the plan again.',
  'The episode settings changed. Review the plan again.',
  'This plan was imported under different settings. Check the existing draft.',
]);
export class PlanConflict extends Error {}

export async function sendPlan(member: string, input: StudioEngineRequest, preview?: StudioEnginePreview) {
  // Do not submit a second import after the studio identifies a prior one.
  if (preview) {
    checkPreview(preview, input);
    if (preview.existing) throw new Error('Already imported.');
  }
  const response = await fetch('/api/studio/engine-plan/' + (preview ? 'import' : 'preview'), {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    headers: { 'content-type': 'application/json', 'x-studio-action': '1', 'x-studio-member': member },
    body: JSON.stringify(preview ? { ...input, digest: preview.digest, confirm: true } : input),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('studio:unauthorized'));
    if (response.status === 403) throw new PlanConflict('Sign in with the production owner account and check the plan again.');
    if (response.status === 409) {
      const reply = await response.json().catch(() => null);
      const message = reply?.message;
      if (typeof message === 'string' && (conflicts.has(message) ||
        /^Choose a runtime of [0-9]{1,4} to [0-9]{1,4} minutes for this story count[.]$/.test(message))) {
        throw new PlanConflict(message);
      }
    }
    throw new Error('Studio could not complete the request.');
  }
  const data = await response.json();
  return preview ? checkDestination(data, input.plan) : checkPreview(data, input);
}
