import type { ChannelStatus } from '@docengine/core';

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
          'Autonomy goes to L0: you decide every step.',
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
          'It comes back at autonomy L0: the Autopilot does nothing until you raise the level yourself.',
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
          'Autonomy goes to L0.',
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
          'It comes back active at autonomy L0: nothing starts on its own until you raise the level yourself.',
        ],
        willNot: ['Nothing else changes: everything is as you left it.'],
        confirm: 'Bring back',
        doing: 'Bringing back…',
        why: 'no',
      };
  }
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
