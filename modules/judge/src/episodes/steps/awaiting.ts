import type { Decision, EpisodeSnapshot, Handler } from '../director-ctx.ts';

/**
 * AWAITING_APPROVAL, APPROVED and PUBLISHED (docs/design/ANTHOLOGY_EPISODES.md): Gate 2 and publication (§9.5, §10):
 * waits for the owner, then packages and publishes. Not built yet: A5b3 replaces this file's handler; the dispatch
 * table (steps/index.ts) already routes the status here, so director.ts never changes for it.
 */

export function decideAwaiting(snap: EpisodeSnapshot): Decision<never> {
  return { kind: 'wait', why: `the episode is ${snap.episode.status.toLowerCase()}: its step is not built yet (A5b3)` };
}

export const awaiting: Handler<never> = { decide: decideAwaiting };
