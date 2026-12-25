import { estimateCost, roundUsd, type CostBasis, type Rate } from '@docengine/core';
import type { Database, Job, LanguageVersion, Prisma, Project } from '@docengine/database';
import { ProviderError, SLOT_KINDS, type CallMeta, type ProviderSet, type ProviderSlot } from '@docengine/providers';
import { EVENT } from './events.ts';
import type { Logger } from './logger.ts';
import { transactionMayPass } from './retry.ts';
import { writeAgain } from './write-again.ts';

export interface CallProviderOptions<T> {
  /** Summary of the request for the ledger (prompt, parameters). Never include credentials. */
  request?: unknown;
  /** Summary of the response for the ledger; defaults to none (responses can be large). */
  summarize?: (result: T) => unknown;
  shotId?: string;
  /** Receives the ledger row's id once the call is recorded (succeeded or failed), to link it to what it produced. */
  onRecorded?: (callId: string) => void;
}

/** Everything a stage handler may use. Handlers never construct providers or DB clients themselves. */
export interface StageContext {
  readonly job: Job;
  readonly project: Project;
  readonly languageVersion: LanguageVersion;
  readonly db: Database;
  readonly providers: ProviderSet;
  readonly logger: Logger;
  readonly signal: AbortSignal;
  /**
   * Invoke a billable provider operation and record it in the provider_calls
   * ledger (duration, usage, estimated cost, mock flag, errors).
   */
  callProvider<T extends { meta: CallMeta }>(
    slot: ProviderSlot,
    operation: string,
    fn: () => Promise<T>,
    opts?: CallProviderOptions<T>,
  ): Promise<T>;
  /** True if any provider call made through this context was served by a MOCK. */
  usedMockProvider(): boolean;
  /** Record a progress note on the project's activity log (visible live in the dashboard). */
  progress(message: string, data?: Record<string, unknown>): Promise<void>;
}

/**
 * Prices a call and says where the number comes from. Costs are never
 * invented: a vendor-reported amount wins; otherwise usage × rate card is an
 * ESTIMATE; usage with no rate (or no usage at all) is UNPRICED.
 */
export function priceCall(meta: CallMeta, rates: readonly Rate[]): {
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  costBasis: CostBasis;
  costNote: string | null;
  unpriced: CallMeta['usage'];
} {
  const estimate = estimateCost(meta.provider, meta.model, meta.usage, rates);
  // An answer from the AI's batch service is billed at a share of the list price (half: SW-044).
  const factor = meta.priceFactor ?? 1;
  const estimatedCostUsd = meta.usage.length > 0 ? roundUsd(estimate.costUsd * factor) : null;
  const actualCostUsd = meta.actualCostUsd === undefined ? null : roundUsd(meta.actualCostUsd);
  let costBasis: CostBasis;
  let note = meta.costNote ?? null;
  if (factor !== 1) note = `${note ? `${note}; ` : ''}at the batch price, ${factor} × the list price`;
  if (meta.mock) costBasis = 'MOCK';
  else if (actualCostUsd !== null) costBasis = 'VENDOR_REPORTED';
  else if (meta.usage.length === 0 || estimate.unpriced.length > 0) {
    costBasis = 'UNPRICED';
    const missing = estimate.unpriced.map((u) => `${u.quantity} ${u.unit}`).join(', ') || 'no usage reported';
    note = `${note ? `${note}. ` : ''}No price configured for: ${missing}`;
  } else costBasis = 'ESTIMATED';
  return { estimatedCostUsd, actualCostUsd, costBasis, costNote: note, unpriced: estimate.unpriced };
}

const toJson = (value: unknown): Prisma.InputJsonValue | undefined =>
  value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * How a call ended, still not written after all the pauses (KI-970): written beside the job for up to half an hour
 * more, a minute apart. The job goes on to its next try; its ceilings count the call's cost once the row has it.
 */
const LATE_PAUSES_MS: readonly number[] = Array.from({ length: 30 }, () => 60_000);

/** The response summary with how the call went (HTTP attempts, whether usage was reported or counted, the vendor's own figures as `reported`, raw and unpriced), when the provider says. */
function withCallFacts(summary: unknown, facts: { attempts?: number | undefined; usageSource?: CallMeta['usageSource']; reported?: CallMeta['reportedUsage'] }): unknown {
  const known = Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined));
  if (!Object.keys(known).length) return summary;
  if (summary === undefined) return known;
  return summary !== null && typeof summary === 'object' && !Array.isArray(summary) ? { ...summary, ...known } : { summary, ...known };
}

export function createStageContext(args: {
  job: Job;
  project: Project;
  languageVersion: LanguageVersion;
  db: Database;
  providers: ProviderSet;
  logger: Logger;
  signal: AbortSignal;
  /** The pauses before a call's ledger row is written again while the database is away (writeAgain's; tests' own). */
  writePausesMs?: readonly number[];
}): StageContext {
  let usedMock = false;
  const { db, job, providers, logger, signal } = args;

  return {
    ...args,
    usedMockProvider: () => usedMock,

    async progress(message, data = {}) {
      await db.projectEvent.create({
        data: { projectId: job.projectId, jobId: job.id, type: EVENT.JOB_PROGRESS, message, data: toJson(data) ?? {} },
      });
      logger.info(data, message);
    },

    async callProvider<T extends { meta: CallMeta }>(
      slot: ProviderSlot, operation: string, fn: () => Promise<T>, opts: CallProviderOptions<T> = {},
    ): Promise<T> {
      const info = providers[slot].info;
      if (info.mock) usedMock = true;
      const call = await db.providerCall.create({
        data: {
          projectId: job.projectId,
          jobId: job.id,
          languageVersionId: job.languageVersionId,
          shotId: opts.shotId ?? null,
          kind: SLOT_KINDS[slot],
          provider: info.name,
          operation,
          isMock: info.mock,
          status: 'RUNNING',
          request: toJson(opts.request),
        },
      });
      const started = performance.now();
      /**
       * Writes on the call's row how it ended. KI-970: a database that was away at that moment lost what a paid call
       * cost, and its answer: it was asked, and paid for, again. So the write is made again until it is saved.
       */
      const record = async (data: Prisma.ProviderCallUpdateInput): Promise<void> => {
        const write = () => db.providerCall.update({ where: { id: call.id }, data });
        const onPause = (err: unknown, pauseMs: number) =>
          logger.warn({ err: errorMessage(err), pauseMs }, "a call's ledger row could not be saved; saving it again");
        try {
          await writeAgain(write, { signal, pausesMs: args.writePausesMs, onPause });
        } catch (err) {
          if (transactionMayPass(err) && !signal.aborted) {
            void writeAgain(write, { signal, pausesMs: args.writePausesMs ?? LATE_PAUSES_MS }).catch((late: unknown) =>
              logger.error({ callId: call.id, err: errorMessage(late) }, "a call's ledger row was never saved"));
          }
          throw err;
        }
      };
      /** Records a call that failed, with what was billed for it all the same (`meta`), if anything. */
      const recordFailure = async (err: unknown, meta?: CallMeta): Promise<void> => {
        const durationMs = Math.round(performance.now() - started);
        // A failed call may still have been billed (e.g. truncated or invalid LLM output): record its usage.
        const failure = err instanceof ProviderError ? err : null;
        const used = meta ?? failure?.meta;
        const billed = used ? priceCall(used, info.rates) : null;
        const attempts = used?.attempts ?? failure?.attempts;
        const facts = { attempts, usageSource: used?.usageSource, reported: used?.reportedUsage };
        const response = withCallFacts(undefined, facts);
        await record({
          status: 'FAILED',
          error: errorMessage(err),
          completedAt: new Date(),
          durationMs,
          ...(response === undefined ? {} : { response: toJson(response) }),
          ...(billed && used
            ? {
                model: used.model ?? null,
                usage: toJson(used.usage) ?? [],
                providerRequestId: used.providerRequestId ?? null,
                providerJobId: used.providerJobId ?? null,
                estimatedCostUsd: billed.estimatedCostUsd,
                actualCostUsd: billed.actualCostUsd,
                costBasis: billed.costBasis,
                costNote: billed.costNote,
              }
            : {}),
        });
        const billedUsd = billed ? (billed.actualCostUsd ?? billed.estimatedCostUsd) : null;
        logger.warn({ provider: info.name, operation, durationMs, err: errorMessage(err), ...(billedUsd ? { costUsd: billedUsd, costBasis: billed?.costBasis } : {}) }, 'provider call failed');
        opts.onRecorded?.(call.id);
      };
      let result: T;
      let price: ReturnType<typeof priceCall>;
      let answered: Prisma.ProviderCallUpdateInput;
      try {
        result = await fn();
        const { meta } = result;
        price = priceCall(meta, info.rates);
        if (price.costBasis === 'UNPRICED') {
          logger.warn({ provider: meta.provider, model: meta.model, unpriced: price.unpriced }, 'provider usage has no price; cost under-reported');
        }
        answered = {
          status: 'SUCCEEDED',
          // A row closed as interrupted while this call was still out (its job was claimed again: closeInterruptedCalls)
          // is this call's all the same: answered, it says so, and its cost is counted on this one row.
          error: null,
          model: meta.model ?? null,
          isMock: meta.mock,
          providerJobId: 'providerJobId' in result && typeof result.providerJobId === 'string' ? result.providerJobId : (meta.providerJobId ?? null),
          providerRequestId: meta.providerRequestId ?? null,
          usage: toJson(meta.usage) ?? [],
          response: toJson(withCallFacts(opts.summarize?.(result), { attempts: meta.attempts, usageSource: meta.usageSource, reported: meta.reportedUsage })),
          estimatedCostUsd: price.estimatedCostUsd,
          actualCostUsd: price.actualCostUsd,
          costBasis: price.costBasis,
          costNote: price.costNote,
          completedAt: new Date(),
          durationMs: Math.round(performance.now() - started),
        };
      } catch (err) {
        // The job hears of the call's own failure, whatever became of the row.
        await recordFailure(err).catch((unsaved: unknown) =>
          logger.error({ callId: call.id, err: errorMessage(unsaved) }, 'a failed call could not be recorded'));
        throw err;
      }
      try {
        await record(answered);
      } catch (err) {
        // The row itself was refused (what it holds, not the database being away): it says so, and what it cost.
        if (!transactionMayPass(err)) await recordFailure(err, result.meta);
        throw err;
      }
      const { meta } = result;
      // costUsd is what the call costs: the vendor's own charge when it reports one, else our estimate (it once
      // printed the estimate under a VENDOR_REPORTED basis: a Seedream picture read US$0.067, upper bound, where
      // Runware charged about US$0.035).
      logger.info(
        {
          provider: meta.provider,
          operation,
          model: meta.model,
          durationMs: answered.durationMs,
          mock: meta.mock,
          costUsd: price.actualCostUsd ?? price.estimatedCostUsd,
          ...(price.actualCostUsd !== null && price.estimatedCostUsd !== null ? { estimatedCostUsd: price.estimatedCostUsd } : {}),
          costBasis: price.costBasis,
        },
        'provider call succeeded',
      );
      opts.onRecorded?.(call.id);
      return result;
    },
  };
}
