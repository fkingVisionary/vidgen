/**
 * A page that is read again every few seconds, when one of those reads fails (KI-912: the phone lost its signal for a
 * moment). The page as it was last read stays, with one line saying so; only a page that has never been read has
 * nothing to show, and says why.
 */
export const REFRESH_WORDS = { failed: 'Could not refresh just now. Trying again.' } as const;

/**
 * What a read that may have failed leaves to show: the page, the page with the line, or the error alone.
 * KI-911, `isPaused`: with the phone offline a read is not failed but put on hold until the signal is back, so it is no
 * error. A page that was read before is then as old as its last read, and says so with the same line.
 */
export function refreshState(q: { isError: boolean; data: unknown; isPaused?: boolean }): 'FRESH' | 'STALE' | 'NOTHING' {
  const read = q.data !== undefined && q.data !== null;
  if (q.isError) return read ? 'STALE' : 'NOTHING';
  return q.isPaused && read ? 'STALE' : 'FRESH';
}

/** How long after a failed refresh a page that is otherwise read once (an ended episode) is read again. */
export const REFRESH_RETRY_MS = 30_000;

/** A page's refresh interval, kept going while its last read failed, so that "Trying again." is true. */
export const retryingMs = (interval: number | false, failed: boolean): number | false => (interval !== false ? interval : failed ? REFRESH_RETRY_MS : false);

/**
 * KI-911: what is behind a refresh that failed, for the folded "Details" under the line. Only where the server itself
 * answered with an error (the answer has a status): that can last, and "Trying again." alone would hide it. A dropped
 * signal has no answer and nothing more to say. `plain` puts the server's words into the owner's.
 */
export function refreshWhy(error: unknown, plain: (text: string) => string = (text) => text): string | undefined {
  const e = error as { status?: unknown; message?: unknown } | null | undefined;
  if (!e || typeof e.status !== 'number') return undefined;
  const said = typeof e.message === 'string' ? plain(e.message).trim() : '';
  // An answer with no words of its own (a gateway's error page) is "HTTP 502" to the page: said plainly.
  return !said || /^HTTP \d{3}$/.test(said) ? `The server answered with an error (${e.status}).` : said;
}
