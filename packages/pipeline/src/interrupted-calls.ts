import type { Database, Tx } from '@docengine/database';
import { BATCH_OPERATION } from './batch.ts';

/** What the ledger says of a call whose job stopped before it was answered (shown with the call wherever calls are listed). */
export const INTERRUPTED_CALL_NOTE =
  'Interrupted: the job stopped before this call was answered. The provider may still have charged for it; if it did, that charge is not counted here.';

/**
 * Closes the calls a job left open. A call is recorded as RUNNING before it is made, and its cost is written when it
 * is answered; a job that stopped in between (its server was replaced, or died) left the row RUNNING for good with no
 * cost, so a call that may have been charged read as one still on its way, at $0. Each is closed as failed, saying that
 * it was interrupted and may still have been charged.
 *
 * No cost is made up: a row keeps the figures it has, and every sum reads it once, as it did. An attempt that is
 * still alive (its lock was lost, not its process) writes its answer and cost over the same row when the call returns,
 * so that call is still one row. A request out with the AI's batch service is not closed: its answer is still wanted,
 * and the job takes it when it carries on (batch.ts).
 */
export async function closeInterruptedCalls(db: Database | Tx, jobId: string): Promise<number> {
  const { count } = await db.providerCall.updateMany({
    where: { jobId, status: 'RUNNING', operation: { not: BATCH_OPERATION } },
    data: { status: 'FAILED', error: INTERRUPTED_CALL_NOTE, completedAt: new Date() },
  });
  return count;
}
