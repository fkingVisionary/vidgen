import type { Decision, EpisodeSnapshot, Handler } from '../director-ctx.ts';

/**
 * QA (docs/design/ANTHOLOGY_EPISODES.md): final QA (§9.2–9.4): judges the cut, routes its fixes. Not built yet: A5b3
 * replaces this file's handler; the dispatch table (steps/index.ts) already routes the status here, so director.ts
 * never changes for it.
 */

export function decideQa(snap: EpisodeSnapshot): Decision<never> {
  return { kind: 'wait', why: `the episode is ${snap.episode.status.toLowerCase()}: its step is not built yet (A5b3)` };
}

export const qa: Handler<never> = { decide: decideQa };
