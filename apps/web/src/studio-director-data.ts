import {
  boardEpisodeSchema, proofInput, boardIssue, boardScript, boardStages, studioBoardSchema,
  type BoardEpisode, type BoardScene, type StudioBoard, type StudioKit,
} from '@docengine/core';
import type { StudioSessionView } from './studio-account.tsx';
import { cleanKit, defaultKit, kitError, looks, voices } from './studio-wizard-data.ts';
import { boardPrefix, forgetBrief } from './studio-wizard-drafts.ts';

export const stages = ['Research', 'Script', 'Storyboard', 'Artwork', 'Voice', 'Editing', 'Final QA'] as const;
export const formats = { youtube: 'YouTube · 16:9', shorts: 'YouTube Shorts · 9:16', tiktok: 'TikTok · 9:16', instagram: 'Instagram Reels · 9:16' };
export const studioUrl = '/orders?new=SAMPLE&studio=1';
export const episodeUrl = '/orders?new=EPISODE&studio=1';
export const canDirect = ({ user, mode, workspace }: StudioSessionView, automation?: string | null) =>
  mode === 'accounts' && user?.role === 'CLIENT' && workspace.kind === 'customer' &&
  workspace.billing === 'sandbox' && automation === 'rehearsal';

export type Cut = { board: StudioBoard; kit: StudioKit };
export type Plan = Cut & { brief: string };
export type DraftBoard = Plan & {
  step: number; previous: Cut; requestId: string | null;
  customRequest?: boolean;
  alternates?: BoardEpisode[];
  // Local visual review only. Never supplied as production authority.
  frames?: string[];
};

function scene(visual: string, narration: string, shot: BoardScene['shot'], motion: BoardScene['motion']): BoardScene {
  return { visual, narration, host: true, caption: '', shot, motion };
}

// Only use the customer's words. Never infer facts, quotes or sources.
export function outline(brief: string): Pick<StudioBoard, 'title' | 'scenes'> {
  const lines = brief.trim().split(/\n+|\s*\|\s*|(?<=[.!?])\s+/u)
    .map(line => line.replace(/\s+/gu, ' ').trim()).filter(Boolean);
  const clip = (s: string, width: number) => s.length <= width ? s : s.slice(0, width - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
  const subject = clip(lines[0] || 'The lighthouse at dusk', 64);
  const point = lines[1] || 'Look closer. Which detail would you have missed on the first pass?';
  const finish = lines[2] || 'Now go back to that opening moment. What do you see differently?';
  return {
    title: subject,
    scenes: [
      scene('Establish the setting for ' + subject, clip(lines[0] || 'At dusk, a single light appears on the horizon. Who is it guiding home?', 198), 'wide', 'push'),
      scene('Isolate a telling detail. ' + clip(point, 145), clip(point, 198), 'detail', 'pan'),
      scene('Return to the opening view of ' + subject, clip(finish, 198), 'medium', 'still'),
    ],
  };
}

export function newBoard(brief = '', kit: StudioKit = { ...defaultKit, color: '#f7b773' }, source?: StudioBoard): DraftBoard {
  const board: StudioBoard = source ? { ...source, approved: 0 } : {
    version: 1, mode: 'auto', approved: 0, research: '', ...outline(brief),
    style: kit.look === 'paper' ? 'paper' : kit.look === 'cinematic' ? 'noir' : 'coast',
    host: null, accent: 'auto', speed: 'natural', format: 'youtube', captions: 'boxed', transition: 'dissolve',
    score: 'piano', mix: 25, sfx: 'off', lettering: 'serif', outro: '',
  };
  // A remix is a new order. Let the buyer opt in to delivering its own text.
  if (board.episode?.deliveryCaptions) board.episode = { ...board.episode, deliveryCaptions: false };
  return { board, kit, brief, step: 0, previous: { board, kit }, requestId: null };
}

export function issue(d: Plan) {
  if (!d.brief.trim() || d.brief.length > 5000) return { step: 0, message: 'Write a video brief of up to 5,000 characters.' };
  const message = kitError(d.kit);
  if (message) return { step: 0, message };
  return boardIssue(d.board);
}

export function frameKeys({ board, kit }: Cut): string[] {
  return board.episode?.parts.map((_, index) => {
    try { return JSON.stringify(proofInput(board, kit.color, index)); }
    catch { return ''; }
  }) ?? [];
}

export function framesReady(d: DraftBoard) {
  return d.board.mode !== 'director' || frameKeys(d).every(key => key && d.frames?.includes(key));
}

export function markFrames(d: DraftBoard, frames: string[]): DraftBoard {
  // A lost quote response must be retried with the same payload and request ID.
  if (d.requestId) return d;
  const reviewed = frameKeys(d).filter(key => key && frames.includes(key));
  if (d.board.mode !== 'director' || reviewed.length === d.board.episode?.parts.length || d.board.approved < boardStages.length) {
    return { ...d, frames: reviewed };
  }
  const next = { ...d, frames: reviewed, board: { ...d.board, approved: boardStages.length - 1 }, requestId: null };
  delete next.customRequest;
  return next;
}

// Changing a field reopens its review and every subsequent decision.
// Moving between tabs, listening and comparing leave the retry key intact.
export function revise(d: DraftBoard, from: number, change: Partial<Plan>): DraftBoard {
  const next = { ...d, ...change };
  if (next.brief === d.brief && JSON.stringify(next.board) === JSON.stringify(d.board) &&
    JSON.stringify(next.kit) === JSON.stringify(d.kit)) return d;
  next.board = { ...next.board, approved: Math.min(d.board.approved, from) };
  if (d.frames) next.frames = frameKeys(next).filter(k => k && d.frames!.includes(k));
  next.requestId = null;
  delete next.customRequest;
  return next;
}

export function approve(d: DraftBoard) {
  const problem = issue(d);
  if (d.step === boardStages.length - 1 && !framesReady(d)) return d;
  if (d.board.mode !== 'director' || d.board.approved !== d.step || (problem && problem.step <= d.step)) return d;
  return { ...d, step: Math.min(d.step + 1, boardStages.length - 1), requestId: null,
    board: { ...d.board, approved: d.step + 1 } };
}

export function withRuntime(d: DraftBoard, episode: BoardEpisode | undefined) {
  const old = d.board.episode;
  const board = { ...d.board };
  if (episode) board.episode = episode;
  else delete board.episode;
  const revised = revise(d, 0, { board });
  if (old?.structure === episode?.structure) return revised;
  const alternates = (d.alternates ?? []).filter(a => a.structure !== old?.structure && a.structure !== episode?.structure);
  if (old) alternates.unshift(old);
  return { ...revised, alternates };
}

export function customEpisode(d: DraftBoard, standardMinutes?: number) {
  return !!d.board.episode && (d.requestId && d.customRequest !== undefined
    ? d.customRequest : d.board.episode.minutes !== standardMinutes);
}

export function quote(d: DraftBoard, available: boolean, standardMinutes?: number) {
  const { board, kit, requestId, brief } = d;
  if (!available || !requestId || issue(d) || board.approved !== (board.mode === 'auto' ? 0 : boardStages.length)) return null;
  const fields = { brief: brief.trim(), requestId, creative: { board, kit: cleanKit(kit), script: boardScript(board) } };
  if (!board.episode) return { ...fields, kind: 'SAMPLE', standard: true };
  return customEpisode(d, standardMinutes)
    ? { ...fields, kind: 'EPISODE', targetSeconds: board.episode.minutes * 60, style: 'Storyboard episode' }
    : { ...fields, kind: 'EPISODE', standard: true };
}

export const draftKey = (workspace: string, user: string, source?: string, episode = false) =>
  workspace && user ? boardPrefix + JSON.stringify([workspace, user, source ?? null, ...(episode ? ['episode'] : [])]) : '';

function validCut(c: Cut) {
  const kit = c?.kit;
  return kit && Object.hasOwn(looks, kit.look) && Object.hasOwn(voices, kit.voice) &&
    [kit.name, kit.audience, kit.tone, kit.color, kit.voice, kit.look].every(s => typeof s === 'string' && !s.includes('\0')) &&
    !kitError(kit) && studioBoardSchema.safeParse(c.board).success;
}

export function readBoard(key: string): DraftBoard | null {
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const d: DraftBoard & { savedAt: number } = JSON.parse(raw);
    const age = Date.now() - d.savedAt;
    if (Number.isSafeInteger(d.savedAt) && age >= 0 && age < 12 * 60 * 60 * 1000 &&
      Number.isInteger(d.step) && d.step >= 0 && d.step < stages.length &&
      typeof d.brief === 'string' && d.brief.length <= 5000 &&
      (d.requestId === null || (typeof d.requestId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(d.requestId))) &&
      (d.customRequest === undefined || typeof d.customRequest === 'boolean') &&
      (d.frames === undefined || (Array.isArray(d.frames) && d.frames.length <= 10 &&
        d.frames.every(k => typeof k === 'string' && k.length < 4096))) &&
      (d.alternates === undefined || (Array.isArray(d.alternates) && d.alternates.length <= 4 &&
        d.alternates.every(plan => boardEpisodeSchema.safeParse(plan).success))) &&
      validCut(d) && validCut(d.previous)) {
      // Older drafts predate opening checks. Reopen final QA only on unsent drafts.
      return d.board.approved === boardStages.length && !framesReady(d) ? markFrames(d, d.frames ?? []) : d;
    }
  } catch { /* Treat unavailable storage or corrupt drafts as empty. */ }
  forgetBrief(key);
  return null;
}

export function saveBoard(key: string, value: DraftBoard) {
  if (!key) return false;
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...value, savedAt: Date.now() }));
    return true;
  } catch {
    forgetBrief(key);
    return false;
  }
}
