import type { Decision, EpisodeSnapshot, Handler } from '../director-ctx.ts';

/**
 * NARRATING (docs/design/ANTHOLOGY_EPISODES.md): the narration (§7): narrates the frame and the stories, measures the
 * runtime. Not built yet: A5b2 replaces this file's handler; the dispatch table (steps/index.ts) already routes the
 * status here, so director.ts never changes for it.
 */

export function decideNarrating(snap: EpisodeSnapshot): Decision<never> {
  return { kind: 'wait', why: `the episode is ${snap.episode.status.toLowerCase()}: its step is not built yet (A5b2)` };
}

export const narrating: Handler<never> = { decide: decideNarrating };
