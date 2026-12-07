import type { Database } from '@docengine/database';
import type { ProviderSet } from '@docengine/providers';
import type { CastLibraryDeps } from '../cast/service.ts';
import { libraryCaller, type CallProvider } from '../ledger.ts';

/** A paid call the cap did not allow (its estimate would pass the cap, or it has no price: null). */
export interface CapRefusal {
  slot: 'image' | 'ai';
  usd: number | null;
}

/** A call that was made and failed (a provider error), as the ledger recorded it. */
export interface CallFailure {
  slot: 'image' | 'ai';
  operation: string;
  message: string;
}

export interface BenchCap {
  /** The cast library's budget: may a call estimated at `usd` be made (null: no price, never)? */
  budget: NonNullable<CastLibraryDeps['budget']>;
  /** Every paid call through the provider_calls ledger, tagged with the run's id (request.lookBench, or the tag given). */
  call: CallProvider;
  /** Holds `usd` back from every call until `release` (the look judge's estimate, so the cast cannot spend it). */
  holdBack(usd: number): void;
  release(): void;
  /** What the run has spent: each call's estimate, or its recorded cost when that is higher. */
  spent(): number;
  refused(): CapRefusal[];
  failures(): CallFailure[];
}

/**
 * One cap over every paid call of a look bench run. Before a call its
 * estimate is checked against what the run has spent and what is held back
 * (a call without a price is never made: it could not be kept under the
 * cap); after it, the ledger's recorded cost counts instead of the estimate
 * when it is higher. The cap must be a number above 0. `tag` names the
 * request field the run's id is recorded under (the look bench's lookBench).
 */
export function benchCap(db: Database, providers: ProviderSet, max: number, runId: string | null, tag = 'lookBench'): BenchCap {
  if (typeof max !== 'number' || !Number.isFinite(max) || max <= 0) throw new Error(`A look bench cap must be a number of dollars above 0 (got ${String(max)})`);
  let spent = 0;
  let held = 0;
  const reserved: Partial<Record<'image' | 'ai', number>> = {};
  const refused: CapRefusal[] = [];
  const failures: CallFailure[] = [];
  const ledger = libraryCaller(db, providers);
  const budget = async (slot: 'image' | 'ai', usd: number | null): Promise<boolean> => {
    if (usd === null || !Number.isFinite(usd) || usd < 0 || spent + held + usd > max + 1e-9) {
      refused.push({ slot, usd });
      return false;
    }
    spent += usd;
    reserved[slot] = usd;
    return true;
  };
  const tagged = (request: unknown) => (runId === null ? request : { ...(request && typeof request === 'object' ? request : { request }), [tag]: runId });
  const call: CallProvider = async (slot, operation, fn, opts = {}) => {
    const kind = slot === 'image' || slot === 'ai' ? slot : null;
    const was = kind ? (reserved[kind] ?? 0) : 0;
    if (kind) delete reserved[kind];
    let id: string | null = null;
    try {
      return await ledger(slot, operation, fn, {
        ...opts,
        request: tagged(opts.request),
        onRecorded: (x) => {
          id = x;
          opts.onRecorded?.(x);
        },
      });
    } catch (err) {
      if (kind) failures.push({ slot: kind, operation, message: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      if (id) {
        const row = await db.providerCall.findUnique({ where: { id }, select: { actualCostUsd: true, estimatedCostUsd: true } });
        const cost = Number(row?.actualCostUsd ?? row?.estimatedCostUsd ?? 0);
        if (cost > was) spent += cost - was;
      }
    }
  };
  return {
    budget,
    call,
    holdBack: (usd) => {
      held = Math.max(0, usd);
    },
    release: () => {
      held = 0;
    },
    spent: () => spent,
    refused: () => refused.slice(),
    failures: () => failures.slice(),
  };
}
