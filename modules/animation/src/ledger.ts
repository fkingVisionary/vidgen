import type { Database, Prisma } from '@docengine/database';
import { priceCall, type StageContext } from '@docengine/pipeline';
import { ProviderError, SLOT_KINDS, type ProviderSet } from '@docengine/providers';

/**
 * Every paid library call goes through the provider_calls ledger, exactly
 * as a stage's calls do (StageContext.callProvider). Inside a job, pass the
 * job's own `ctx.callProvider` so the call is stamped with the job; outside
 * one (the library page, a script, a test), `libraryCaller` records it the
 * same way with the project it was made for, if any.
 */
export type CallProvider = StageContext['callProvider'];

const toJson = (value: unknown): Prisma.InputJsonValue | undefined => (value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue));
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function libraryCaller(db: Database, providers: ProviderSet, scope: { projectId?: string | null; jobId?: string | null } = {}): CallProvider {
  return async (slot, operation, fn, opts = {}) => {
    const info = providers[slot].info;
    const call = await db.providerCall.create({
      data: { projectId: scope.projectId ?? null, jobId: scope.jobId ?? null, shotId: opts.shotId ?? null, kind: SLOT_KINDS[slot], provider: info.name, operation, isMock: info.mock, status: 'RUNNING', request: toJson(opts.request) },
    });
    const started = performance.now();
    try {
      const result = await fn();
      const { meta } = result;
      const price = priceCall(meta, info.rates);
      await db.providerCall.update({
        where: { id: call.id },
        data: {
          status: 'SUCCEEDED',
          model: meta.model ?? null,
          isMock: meta.mock,
          providerJobId: meta.providerJobId ?? null,
          providerRequestId: meta.providerRequestId ?? null,
          usage: toJson(meta.usage) ?? [],
          response: toJson(opts.summarize?.(result)),
          estimatedCostUsd: price.estimatedCostUsd,
          actualCostUsd: price.actualCostUsd,
          costBasis: price.costBasis,
          costNote: price.costNote,
          completedAt: new Date(),
          durationMs: Math.round(performance.now() - started),
        },
      });
      opts.onRecorded?.(call.id);
      return result;
    } catch (err) {
      const failure = err instanceof ProviderError ? err : null;
      const billed = failure?.meta ? priceCall(failure.meta, info.rates) : null;
      await db.providerCall.update({
        where: { id: call.id },
        data: {
          status: 'FAILED',
          error: message(err),
          completedAt: new Date(),
          durationMs: Math.round(performance.now() - started),
          ...(billed && failure?.meta
            ? { model: failure.meta.model ?? null, usage: toJson(failure.meta.usage) ?? [], estimatedCostUsd: billed.estimatedCostUsd, actualCostUsd: billed.actualCostUsd, costBasis: billed.costBasis, costNote: billed.costNote }
            : {}),
        },
      });
      opts.onRecorded?.(call.id);
      throw err;
    }
  };
}
