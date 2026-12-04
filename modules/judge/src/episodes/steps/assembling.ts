import type { Decision, EpisodeSnapshot, Handler } from '../director-ctx.ts';

/**
 * ASSEMBLING (docs/design/ANTHOLOGY_EPISODES.md): assembly (§9.1): assembles a cut of the episode. Not built yet:
 * A5b3 replaces this file's handler; the dispatch table (steps/index.ts) already routes the status here, so
 * director.ts never changes for it.
 */

export function decideAssembling(snap: EpisodeSnapshot): Decision<never> {
  return { kind: 'wait', why: `the episode is ${snap.episode.status.toLowerCase()}: its step is not built yet (A5b3)` };
}

export const assembling: Handler<never> = { decide: decideAssembling };
