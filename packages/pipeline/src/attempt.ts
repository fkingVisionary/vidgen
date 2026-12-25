import { AsyncLocalStorage } from 'node:async_hooks';

/** What the attempt in hand got done that its job's row does not show. */
export interface AttemptWork {
  /** It stored a finished part of its work that a later attempt goes on from (partSaved). */
  partSaved: boolean;
}

const inHand = new AsyncLocalStorage<AttemptWork>();

/** Runs a job's handler so that what it says it stored (partSaved) is noted on `work`. */
export const asAttempt = <T>(work: AttemptWork, run: () => Promise<T>): Promise<T> => inHand.run(work, run);

/**
 * Said by whatever stores a finished part of a job's work where the next attempt finds it (KI-970): a part of the
 * video, a drawing, a sound, a take of the narration. A render draws its video for hours, part by part, and saves its
 * step only after the last one: without this those hours read as nothing done, and three short faults in them ended
 * the render. Never said of a part that was stored already, nor of a paid answer that is thrown away. Outside a job it
 * does nothing.
 */
export function partSaved(): void {
  const work = inHand.getStore();
  if (work) work.partSaved = true;
}
