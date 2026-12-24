import type { AutonomyLevel, ChannelStatus } from '@docengine/core';
import { levelName } from './judge-plan.ts';

/**
 * The words of the channel lifecycle (dashboard package S2), kept apart from
 * the components so they can be read and tested as text: what each state is
 * called, which actions a channel offers in it, and what each confirm sheet
 * says will happen and will not. Written for an owner on a phone: short,
 * plain, and the same every time.
 */

export type LifecycleAction = 'pause' | 'resume' | 'archive' | 'bring-back';

export const CHANNEL_STATE_WORDS: Record<ChannelStatus, string> = { ACTIVE: 'Active', PAUSED: 'Paused', ARCHIVED: 'Archived' };

/** One line under a channel's name saying what its state means (nothing for an active channel). */
export const CHANNEL_STATE_LINE: Record<ChannelStatus, string | null> = {
  ACTIVE: null,
  PAUSED: 'Nothing new starts until you resume it. Work already running finishes.',
  ARCHIVED: 'Out of your lists and inbox. Nothing starts, and its guide is frozen. Nothing was deleted.',
};

/** The actions a channel offers in each state, in the order they are shown. */
export function channelActions(status: ChannelStatus): LifecycleAction[] {
  if (status === 'ACTIVE') return ['pause', 'archive'];
  if (status === 'PAUSED') return ['resume', 'archive'];
  return ['bring-back'];
}

/** The status each action asks for. */
export const ACTION_STATUS: Record<LifecycleAction, ChannelStatus> = { pause: 'PAUSED', resume: 'ACTIVE', archive: 'ARCHIVED', 'bring-back': 'ACTIVE' };

export interface ConfirmWords {
  /** The button that opens the sheet. */
  button: string;
  title: string;
  /** What will happen. */
  will: string[];
  /** What will not. */
  willNot: string[];
  /** The button that does it. */
  confirm: string;
  /** While it is being done. */
  doing: string;
  /** Whether the sheet asks why: not at all, as an option, or before it can be confirmed. */
  why: 'no' | 'optional' | 'required';
}

/** "Pause History & Economics?", and "Pause Say What?" for a name that ends in its own question mark. */
const ask = (verb: string, name: string) => `${verb} ${name}${/[?!]$/.test(name) ? '' : '?'}`;

/** What a confirm sheet says for a channel named `name`. */
export function channelConfirm(action: LifecycleAction, name: string): ConfirmWords {
  switch (action) {
    case 'pause':
      return {
        button: 'Pause',
        title: ask('Pause', name),
        will: [
          'Nothing new starts: no ideas, no research, no script, no pictures, no publishing.',
          'Work that is running right now finishes and is kept.',
          'Videos approved for publishing wait until you resume.',
          'It goes to Manual: you decide every step.',
        ],
        willNot: ['Nothing is deleted.', 'You can still read everything, edit the guide and deny ideas.'],
        confirm: 'Pause channel',
        doing: 'Pausing…',
        why: 'optional',
      };
    case 'resume':
      return {
        button: 'Resume',
        title: ask('Resume', name),
        will: [
          'You can start work in it again.',
          'Jobs and uploads that were waiting start again.',
          'It comes back set to Manual: the Autopilot does nothing until you change that yourself.',
        ],
        willNot: ['Nothing else changes.'],
        confirm: 'Resume channel',
        doing: 'Resuming…',
        why: 'no',
      };
    case 'archive':
      return {
        button: 'Archive',
        title: ask('Archive', name),
        will: [
          'It leaves your lists, pickers and inbox. You find it under “Show archived”.',
          'Nothing new starts in it, and its guide is frozen.',
          'It goes to Manual.',
        ],
        willNot: ['Nothing is deleted: its ideas, films, cast and costs are kept.', 'You can bring it back at any time.'],
        confirm: 'Archive channel',
        doing: 'Archiving…',
        why: 'optional',
      };
    case 'bring-back':
      return {
        button: 'Bring back',
        title: ask('Bring back', name),
        will: [
          'It returns to your lists, pickers and inbox.',
          'It comes back active and set to Manual: nothing starts on its own until you change that yourself.',
        ],
        willNot: ['Nothing else changes: everything is as you left it.'],
        confirm: 'Bring back',
        doing: 'Bringing back…',
        why: 'no',
      };
  }
}

/**
 * Resume's sheet when the pause recorded a level above L0 (KI-365): the same sheet, with the way back at that level as
 * its first button and the plain Resume (at L0) as its second. Nothing brings the level back but this tap.
 */
export function resumeAtLevel(name: string, level: AutonomyLevel): ConfirmWords & { restore: string; restoring: string } {
  const plain = channelConfirm('resume', name);
  return {
    ...plain,
    will: [plain.will[0]!, plain.will[1]!, `Choose how it works: ${levelName(level)}, as before the pause (the Autopilot moves its videos on again), or Manual (it does nothing until you change that yourself).`],
    restore: `Resume with ${levelName(level)}, as before the pause`,
    restoring: 'Resuming…',
    confirm: 'Resume on Manual',
  };
}

/** What the confirm sheet says for archiving a film, or bringing one back. */
export function filmConfirm(action: 'archive' | 'bring-back', title: string): ConfirmWords {
  if (action === 'archive') {
    return {
      button: 'Archive this film',
      title: `Archive “${title}”?`,
      will: ['It leaves the project list and the inbox. You find it under “Show archived”.', 'Nothing starts on it: no job, no approval, no publishing.'],
      willNot: ['Nothing is deleted: its research, script, pictures, renders and costs are kept.', 'You can bring it back at any time.'],
      confirm: 'Archive film',
      doing: 'Archiving…',
      why: 'required',
    };
  }
  return {
    button: 'Bring back',
    title: `Bring back “${title}”?`,
    will: ['It returns to the project list and the inbox, where it was.'],
    willNot: ['Nothing starts on its own.'],
    confirm: 'Bring back',
    doing: 'Bringing back…',
    why: 'no',
  };
}

/** "Paused by Ana on 3 Dec: on holiday" from a channel's newest status change. */
export function changeLine(change: { to: ChannelStatus; actor: string; reason: string | null; at: string } | null, date: (iso: string) => string): string | null {
  if (!change) return null;
  const verb = change.to === 'PAUSED' ? 'Paused' : change.to === 'ARCHIVED' ? 'Archived' : 'Made active';
  return `${verb} by ${change.actor} on ${date(change.at)}${change.reason ? `: ${change.reason}` : ''}`;
}

/** Only an active channel is offered where a project picks its channel (the list never has an internal or archived one). */
export const pickable = <T extends { status: string }>(channels: readonly T[]): T[] => channels.filter((c) => c.status === 'ACTIVE');

// ── The archive sheet of a channel ───────────────────────────────────────────

/** "2 queued jobs will be cancelled…": what archiving a paused channel does to the jobs that were waiting (nothing to say for none). */
export function archiveCancelsLine(queued: number): string | null {
  if (queued <= 0) return null;
  return queued === 1 ? '1 queued job will be cancelled. Its film keeps a note of it.' : `${queued} queued jobs will be cancelled. Each film keeps a note of it.`;
}

/** The channels a channel can be folded into when it is archived: the owner's other active ones. */
export const foldTargets = <T extends { slug: string; status: string; internal: boolean }>(channels: readonly T[], self: string): T[] => channels.filter((c) => c.slug !== self && c.status === 'ACTIVE' && !c.internal);

// ── Ideas of a channel that is held ──────────────────────────────────────────

/**
 * What a waiting idea offers, by its channel's status: Approve and Deny in an active channel; in a paused one Deny
 * only, with a line that says how to approve it; in an archived one neither (it is kept, and read).
 */
export function ideaDecisions(channel: { name: string; status: ChannelStatus }): { approve: boolean; deny: boolean; line: string | null } {
  if (channel.status === 'PAUSED') return { approve: false, deny: true, line: `Resume ${channel.name} to approve this idea` };
  if (channel.status === 'ARCHIVED') return { approve: false, deny: false, line: null };
  return { approve: true, deny: true, line: null };
}

/** The heading over an archived channel's ideas, and the line under it. */
export const KEPT_IDEAS = {
  title: 'Ideas kept with this channel',
  line: 'Every idea pitched for this channel is kept with it, and nothing was deleted. Bring the channel back to approve or deny the ones that wait.',
} as const;
