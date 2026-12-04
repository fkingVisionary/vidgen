import type { Decision, EpisodeSnapshot, Handler } from '../director-ctx.ts';

/**
 * ORDERING (docs/design/ANTHOLOGY_EPISODES.md): the running order (§5): orders the stories, checks the runtime
 * window, writes the frame script. Not built yet: A5b2 replaces this file's handler; the dispatch table
 * (steps/index.ts) already routes the status here, so director.ts never changes for it.
 */

export function decideOrdering(snap: EpisodeSnapshot): Decision<never> {
  return { kind: 'wait', why: `the episode is ${snap.episode.status.toLowerCase()}: its step is not built yet (A5b2)` };
}

export const ordering: Handler<never> = { decide: decideOrdering };
