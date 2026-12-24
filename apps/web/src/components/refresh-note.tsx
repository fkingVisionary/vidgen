import { plainReason } from '../animation-plan.ts';
import { ApiError } from '../api.ts';
import { plainRefusal } from '../episode-plan.ts';
import { REFRESH_WORDS, refreshWhy } from '../refresh-plan.ts';
import { Details } from './episode/sheet.tsx';

/**
 * KI-912: the one line a page shows near its top while its last refresh failed; the page under it stays as it was.
 * KI-911, `why`: where the server itself answered with an error, what it said, folded under "Details". An error that
 * lasts is then not hidden behind "Trying again.".
 */
export function RefreshNote({ className = '', why }: { className?: string; why?: string | undefined }) {
  return (
    <div role="status" className={`rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ${className}`} data-refresh-failed>
      <p>{REFRESH_WORDS.failed}</p>
      <Details text={why ?? null} />
    </div>
  );
}

/**
 * KI-911: the `why` of a read that failed, in the owner's words (no ids, no setting names). Undefined where the signal
 * dropped: only an answer from the server is worth unfolding.
 */
export const whyOf = (error: unknown): string | undefined => (error instanceof ApiError ? refreshWhy(error, (text) => plainRefusal(plainReason(text))) : undefined);
