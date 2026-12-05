import { statusIndex, type EpisodeHoldChoice, type EpisodeResumeAction, type EpisodeStatus } from '@docengine/core';
import type { EpisodeSnapshot, HoldSpec, ResumeSnap } from '../director-ctx.ts';

/**
 * What the handlers share: the holds every status can need (nothing can start, the budget cannot be read) and the
 * owner's answers to them.
 */

/** The owner's "go on as things stand" (after a fix made elsewhere). */
export const CONTINUE: EpisodeHoldChoice = { action: 'CONTINUE', label: 'Go on: I have fixed it' };

/** Nothing new can start on the episode's projects (a channel paused or archived, a project archived): the owner's. */
export function cannotStartHold(why: string, what: string): HoldSpec {
  return { kind: 'config', code: 'cannot-start', key: `cannot-start:${what}:${why.slice(0, 120)}`, message: `The Director cannot start ${what}: ${why}`, choices: [{ action: 'CONTINUE', label: 'Go on: it can start now' }] };
}

/** The episode's budget cannot be read (a grant on its frame project does not read as one): nothing is committed until it is repaired. */
export function unreadableBudgetHold(problem: string): HoldSpec {
  return { kind: 'config', code: 'config', key: `budget-unreadable:${problem.slice(0, 200)}`, message: `The episode's budget cannot be read (${problem}): nothing is committed until the grant is repaired`, choices: [{ action: 'CONTINUE', label: 'Go on: the grant is repaired' }] };
}

/** The channel's status, when it is not active: nothing new starts on the episode (null: it is active). */
export function channelRefusal(snap: Pick<EpisodeSnapshot, 'episode'>): string | null {
  const { channel } = snap.episode;
  return channel.status === 'ACTIVE' ? null : `${channel.name} is ${channel.status.toLowerCase()}: nothing new starts in it until it is active again`;
}

/**
 * The owner's newest answer to the hold escalated with `key` (null: that hold was never answered), and with `action`
 * only that choice. An answer to another hold never counts: "hold until the owner says go on, then act" asks about
 * its own key.
 */
export function resumedFor(snap: Pick<EpisodeSnapshot, 'resumes'>, key: string, action?: EpisodeResumeAction): ResumeSnap | null {
  return snap.resumes.filter((r) => r.escalationKey === key && (!action || r.action === action)).at(-1) ?? null;
}

/** Where a rendered story's project is at least (its render's status): one in a RENDERED segment earlier than this was rewound by hand. */
const RENDERED_AT = statusIndex('STORYBOARD_APPROVED');

/**
 * A story finished for its episode (its STORY segment in the running order in force is RENDERED) whose own project was
 * rewound by hand to before its render, not reopened by its Director (episodes/budget.ts reopenStory takes the segment
 * out of RENDERED first). The Autopilot starts nothing on it (finishedStory) and tells the Director; the episode is
 * held so the owner sees it (kind order, code hold), once per rewind (the project's phase run). Their "go on" leaves
 * the story as it was rendered: the episode uses its render, and nothing starts on the story until its Director
 * reopens it. Their REOPEN (KI-207; not offered once the episode is approved for publishing) reopens it through
 * reopenStory (EpisodeService.resume): its fix is granted, its segment leaves RENDERED, and its render is made again
 * from where it was rewound.
 */
export function rewoundStoryHold(snap: Pick<EpisodeSnapshot, 'members' | 'resumes'> & { episode?: Pick<EpisodeSnapshot['episode'], 'status'> }): HoldSpec | null {
  for (const m of snap.members) {
    if (m.archived || m.segmentStatus !== 'RENDERED' || m.status === 'FAILED' || statusIndex(m.status) >= RENDERED_AT) continue;
    const key = `story-rewound:${m.projectId}:${m.phaseSeq}`;
    if (resumedFor(snap, key)) continue;
    return {
      kind: 'order',
      code: 'hold',
      key,
      message: `Story ${m.candidateKey ? `${m.candidateKey} ` : ''}"${m.title}" was rewound by hand on its own project to before its render, but it is rendered in the episode's running order: nothing starts on it until its Director reopens it, and the episode goes on with its render`,
      choices: [
        { action: 'CONTINUE', label: 'Go on with the story as it was rendered' },
        ...(snap.episode && snap.episode.status === 'APPROVED' ? [] : [{ action: 'REOPEN' as const, label: 'Reopen the story: make its render again from where it was rewound' }]),
      ],
    };
  }
  return null;
}

/** How many sweeps in a row may find the episode's step ending in the same error before the episode is held (stuckHold). */
export const DIRECTOR_STUCK_AFTER = 5;

/** The Director's step for the status failed the same way on DIRECTOR_STUCK_AFTER sweeps in a row: the owner is told (kind job-failed, code stuck). */
export function stuckHold(status: EpisodeStatus, error: string, times: number): HoldSpec {
  return {
    kind: 'job-failed',
    code: 'stuck',
    key: `director-stuck:${status}:${error.slice(0, 200)}`,
    message: `The Director's ${status} step ended the same way ${times} times in a row, so it is no longer tried on its own: ${error.slice(0, 600)}`,
    choices: [{ action: 'CONTINUE', label: 'Go on: try the step again' }],
  };
}
