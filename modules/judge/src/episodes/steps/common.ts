import type { EpisodeHoldChoice } from '@docengine/core';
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

/** The owner's newest answer after `since` (null: none). */
export function resumedSince(snap: Pick<EpisodeSnapshot, 'resumes'>, since: Date | null): ResumeSnap | null {
  return snap.resumes.filter((r) => !since || r.createdAt > since).at(-1) ?? null;
}
