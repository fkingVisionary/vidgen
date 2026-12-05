import type { Decision, EpisodeSnapshot, Handler } from '../director-ctx.ts';

/**
 * PRODUCING (docs/design/ANTHOLOGY_EPISODES.md): production (§8): storyboards and renders the stories and the frame's
 * segments. Not built yet: A5b2 replaces this file's handler; the dispatch table (steps/index.ts) already routes the
 * status here, so director.ts never changes for it.
 */

export function decideProducing(snap: EpisodeSnapshot): Decision<never> {
  return { kind: 'wait', why: `the episode is ${snap.episode.status.toLowerCase()}: its step is not built yet (A5b2)` };
}

export const producing: Handler<never> = { decide: decideProducing };
