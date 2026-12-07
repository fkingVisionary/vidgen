import { createHash } from 'node:crypto';
import type { Prisma } from '@docengine/database';
import {
  anyAnswerExpected,
  SLOT_KINDS,
  type AIBatchAnswer,
  type AIBatchExpectation,
  type AIBatchService,
  type CallMeta,
  type ObjectGenerationRequest,
  type ObjectGenerationResult,
} from '@docengine/providers';
import { priceCall, type StageContext } from './context.ts';

/**
 * Structured requests asked through the AI's batch service at its reduced price (SW-044), with a bounded wait.
 *
 * - Each request gets a provider_calls row when the batch is sent (RUNNING, operation `generateObject.batch`, the
 *   batch id as `providerJobId`, `{ batch: { id, customId } }` in its request summary), settled once the batch has
 *   ended: SUCCEEDED at the batch price, or FAILED with the reason (and the cost, when the answer was billed).
 * - A batch not ended within `maxWaitMs` of being sent is cancelled; what it did not answer is missing from the
 *   result, and the caller asks it at the normal price.
 * - The custom id is a hash of the request, so a job that stopped and resumed finds its own batch rows by it and
 *   takes their answers, waiting for a batch still out or reading an ended one's results again; it never sends a
 *   request twice. On abort nothing is cancelled: the wait stops and the rows stay RUNNING for the resumed job.
 * - Before anything is sent, batch rows of the project whose job no longer runs are settled (best effort).
 */

export const BATCH_OPERATION = 'generateObject.batch';
export const BATCH_POLL_MS = 30_000;
export const BATCH_MAX_WAIT_MS = 60 * 60_000;
/** How long a cancelled batch may take to end before the wait gives up (its rows stay RUNNING for the sweep). */
export const BATCH_CANCEL_WAIT_MS = 10 * 60_000;
/** Reading an ended batch's results: tries before its rows are left RUNNING for the sweep. */
const RESULT_TRIES = 3;

export interface BatchItem<T> {
  /** The caller's key for the answer (a source URL, a step name). */
  key: string;
  request: ObjectGenerationRequest<T>;
  /** The ledger's request summary, as `callProvider` records it; the task and the batch are added. */
  ledger?: Record<string, unknown>;
  /** The ledger's response summary of an answer, as `callProvider`'s `summarize`. */
  summarize?: (result: ObjectGenerationResult<T>) => unknown;
  shotId?: string;
}

export interface BatchOptions {
  /** Between two polls (default 30 s). */
  pollMs?: number;
  /** From the batch being sent to it being cancelled (default 60 minutes). */
  maxWaitMs?: number;
  /** From the cancel to giving up on the batch ending (default 10 minutes). */
  cancelWaitMs?: number;
  /** Waits `ms` or until `signal` aborts (tests pass a faster one). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface BatchRow {
  id: string;
  providerJobId: string | null;
  status: string;
  request: Prisma.JsonValue;
  startedAt: Date;
}

/** A batch this call waits for, or reads again. */
interface Tracked {
  batchId: string;
  /** Its rows still RUNNING (to settle once it ends); none for a batch that ended before (its answers are read again). */
  running: BatchRow[];
  /** Custom ids whose answers the caller wants from it. */
  wanted: Set<string>;
  deadline: number;
  cancelledAt: number | null;
  state: 'waiting' | 'ended' | 'lost';
}

/**
 * The answers the batch service gave, by item key; an item missing from the map was not answered (ask it at the
 * normal price). Empty at once when the AI provider has no batch service.
 */
export async function askInBatch<T>(ctx: StageContext, items: readonly BatchItem<T>[], opts: BatchOptions = {}): Promise<Map<string, ObjectGenerationResult<T>>> {
  const service = ctx.providers.ai.batch;
  const answers = new Map<string, ObjectGenerationResult<T>>();
  if (!service || items.length === 0) return answers;
  ctx.signal.throwIfAborted();
  const pollMs = opts.pollMs ?? BATCH_POLL_MS;
  const maxWaitMs = opts.maxWaitMs ?? BATCH_MAX_WAIT_MS;
  const cancelWaitMs = opts.cancelWaitMs ?? BATCH_CANCEL_WAIT_MS;
  const sleep = opts.sleep ?? sleepFor;
  const info = ctx.providers.ai.info;

  await settleOrphanBatches(ctx, { maxWaitMs }).catch((err: unknown) => ctx.logger.warn({ err: errorMessage(err) }, 'batch rows of stopped jobs could not be settled'));

  // Items by custom id: identical requests share one request and its answer.
  const byId = new Map<string, BatchItem<T>[]>();
  for (const item of items) {
    const id = batchCustomId(item.request as ObjectGenerationRequest<unknown>);
    const same = byId.get(id);
    if (same) same.push(item);
    else byId.set(id, [item]);
  }
  const expected = new Map<string, AIBatchExpectation>();
  for (const [id, [item]] of byId) expected.set(id, expectationOf(item!.request as ObjectGenerationRequest<unknown>));

  // This job's earlier batches (it stopped and resumed): still out, or ended with an answer it has not used yet.
  const own = await ctx.db.providerCall.findMany({
    where: { jobId: ctx.job.id, operation: BATCH_OPERATION, provider: info.name, providerJobId: { not: null } },
    select: { id: true, providerJobId: true, status: true, request: true, startedAt: true },
    orderBy: { startedAt: 'desc' },
  });
  const tracked = new Map<string, Tracked>();
  const covered = new Set<string>();
  for (const row of own) {
    const customId = customIdOf(row.request);
    if (!customId || !byId.has(customId) || covered.has(customId)) continue;
    covered.add(customId);
    // Asked before and not answered: the caller asks it at the normal price, as it would have then.
    if (row.status !== 'RUNNING' && row.status !== 'SUCCEEDED') continue;
    track(tracked, row, maxWaitMs).wanted.add(customId);
  }
  // A batch still out is settled whole, its other rows included (their requests have changed since: nobody waits for them).
  for (const row of own) {
    const t = tracked.get(row.providerJobId!);
    if (t && row.status === 'RUNNING' && !t.running.some((r) => r.id === row.id)) t.running.push(row);
  }
  const resumed = [...tracked.values()].reduce((n, t) => n + t.wanted.size, 0);

  const fresh = [...byId.keys()].filter((id) => !covered.has(id));
  if (fresh.length > 0) {
    let batchId: string | null = null;
    // The wait is counted from here on this clock (not the database's), so a resumed job keeps the same limit.
    const sentAt = new Date();
    try {
      // Not given the job's signal: an abort mid-send could leave a batch out that no row records, paid for twice.
      batchId = (await service.submit(fresh.map((customId) => ({ customId, request: requestOf(byId.get(customId)![0]!.request) })))).batchId;
    } catch (err) {
      ctx.logger.warn({ err: errorMessage(err), requests: fresh.length }, 'the batch service did not take the batch');
      await ctx.progress(`The AI's batch service did not take the batch (${errorMessage(err).slice(0, 200)}); asking its ${requestsWord(fresh.length)} at the normal price`);
    }
    if (batchId) {
      await ctx.db.providerCall.createMany({
        data: fresh.map((customId) => {
          const item = byId.get(customId)![0]!;
          return {
            projectId: ctx.job.projectId,
            jobId: ctx.job.id,
            languageVersionId: ctx.job.languageVersionId,
            shotId: item.shotId ?? null,
            kind: SLOT_KINDS.ai,
            provider: info.name,
            operation: BATCH_OPERATION,
            isMock: info.mock,
            status: 'RUNNING' as const,
            startedAt: sentAt,
            providerJobId: batchId,
            request: toJson({ task: item.request.task, ...item.ledger, batch: { id: batchId, customId } }),
          };
        }),
      });
      const rows = await ctx.db.providerCall.findMany({
        where: { jobId: ctx.job.id, operation: BATCH_OPERATION, providerJobId: batchId, status: 'RUNNING' },
        select: { id: true, providerJobId: true, status: true, request: true, startedAt: true },
      });
      for (const row of rows) {
        const t = track(tracked, row, maxWaitMs);
        t.running.push(row);
        t.wanted.add(customIdOf(row.request)!);
      }
      await ctx.progress(`Sent ${requestsWord(fresh.length)} to the AI's batch service (${priceWords(service.priceFactor)}), waiting at most ${waitWords(maxWaitMs)}`, { batchId, requests: fresh.length });
    }
  }
  if (resumed > 0) {
    await ctx.progress(`Found ${requestsWord(resumed)} sent to the AI's batch service before the job stopped; taking their answers`, { batches: [...tracked.keys()] });
  }
  if (tracked.size === 0) return answers;

  await waitForBatches(ctx, service, [...tracked.values()], { pollMs, maxWaitMs, cancelWaitMs, sleep });

  let answered = 0;
  for (const t of tracked.values()) {
    if (t.state !== 'ended') continue;
    const want = new Map<string, AIBatchExpectation>();
    for (const id of t.wanted) want.set(id, expected.get(id)!);
    for (const row of t.running) {
      const id = customIdOf(row.request);
      if (id && !want.has(id)) want.set(id, anyAnswerExpected(taskOf(row.request)));
    }
    const results = await readResults(ctx, service, t.batchId, want, { pollMs, sleep });
    if (!results) continue; // rows stay RUNNING: a later sweep settles them
    for (const row of t.running) {
      const id = customIdOf(row.request);
      const item = id && t.wanted.has(id) ? byId.get(id)![0] : undefined;
      await settleRow(ctx, row, id ? results.get(id) : undefined, info.rates, item ? (r) => item.summarize?.(r as ObjectGenerationResult<T>) : undefined);
    }
    for (const id of t.wanted) {
      const answer = results.get(id);
      if (!answer?.answered) continue;
      answered++;
      for (const item of byId.get(id)!) answers.set(item.key, { object: answer.object as T, meta: answer.meta });
    }
  }
  const rest = byId.size - answered;
  await ctx.progress(`Batch answered ${answered} of ${byId.size}${rest > 0 ? `; asking the other ${rest} at the normal price` : ''}`, { answered, requests: byId.size, batches: [...tracked.keys()] });
  return answers;
}

/**
 * Settles the batch rows of this project whose job no longer runs or waits to (finished, failed, cancelled or gone):
 * an ended batch's answers are recorded at their honest cost, with a note that nobody used them; a batch still out
 * past the wait limit is cancelled, and a later sweep collects it. Returns how many rows were settled.
 */
export async function settleOrphanBatches(ctx: StageContext, opts: { maxWaitMs?: number } = {}): Promise<number> {
  const service = ctx.providers.ai.batch;
  if (!service) return 0;
  const info = ctx.providers.ai.info;
  const maxWaitMs = opts.maxWaitMs ?? BATCH_MAX_WAIT_MS;
  const rows = await ctx.db.providerCall.findMany({
    where: {
      projectId: ctx.job.projectId,
      operation: BATCH_OPERATION,
      provider: info.name,
      status: 'RUNNING',
      providerJobId: { not: null },
      OR: [{ jobId: null }, { job: { status: { in: ['SUCCEEDED', 'FAILED', 'CANCELLED'] } } }],
    },
    select: { id: true, providerJobId: true, status: true, request: true, startedAt: true },
  });
  const byBatch = new Map<string, BatchRow[]>();
  for (const row of rows) {
    const list = byBatch.get(row.providerJobId!);
    if (list) list.push(row);
    else byBatch.set(row.providerJobId!, [row]);
  }
  let settled = 0;
  for (const [batchId, list] of byBatch) {
    ctx.signal.throwIfAborted();
    try {
      const { ended } = await service.poll(batchId, ctx.signal);
      if (!ended) {
        const sent = Math.min(...list.map((r) => r.startedAt.getTime()));
        if (Date.now() - sent >= maxWaitMs) await service.cancel(batchId, ctx.signal);
        continue;
      }
      const want = new Map<string, AIBatchExpectation>();
      for (const row of list) {
        const id = customIdOf(row.request);
        if (id) want.set(id, anyAnswerExpected(taskOf(row.request)));
      }
      const results = await service.results(batchId, want, ctx.signal);
      for (const row of list) {
        const id = customIdOf(row.request);
        if (await settleRow(ctx, row, id ? results.get(id) : undefined, info.rates, undefined, 'answered after its job had stopped, so nothing used it')) settled++;
      }
    } catch (err) {
      ctx.signal.throwIfAborted();
      ctx.logger.warn({ err: errorMessage(err), batchId }, 'a batch of a stopped job could not be settled; a later sweep tries again');
    }
  }
  if (settled > 0) ctx.logger.info({ settled, batches: byBatch.size }, 'batch rows of stopped jobs settled');
  return settled;
}

/**
 * The custom id of a request: a hash of everything that shapes its answer, so the same request gets the same id in
 * a resumed job. 43 characters of A-Z, a-z, 0-9, _ and - (base64url of a SHA-256).
 */
export function batchCustomId(req: ObjectGenerationRequest<unknown>): string {
  const h = createHash('sha256');
  const part = (value: string) => h.update(`${value.length}:${value}`);
  part(req.task);
  part(req.model ?? '');
  part(req.system ?? '');
  part(req.cacheSystemPrompt ? 'cache' : '');
  part(req.schemaName);
  part(req.effort ?? '');
  part(String(req.maxTokens ?? ''));
  part(String(req.messages.length));
  for (const m of req.messages) {
    part(m.role);
    part(m.content);
    part(String(m.images?.length ?? 0));
    for (const img of m.images ?? []) {
      part(img.mimeType);
      part(img.label ?? '');
      part(createHash('sha256').update(img.data).digest('hex'));
    }
  }
  return h.digest('base64url');
}

async function waitForBatches(
  ctx: StageContext,
  service: AIBatchService,
  batches: Tracked[],
  opts: { pollMs: number; maxWaitMs: number; cancelWaitMs: number; sleep: (ms: number, signal: AbortSignal) => Promise<void> },
): Promise<void> {
  for (;;) {
    for (const t of batches) {
      if (t.state !== 'waiting') continue;
      try {
        if ((await service.poll(t.batchId, ctx.signal)).ended) {
          t.state = 'ended';
          continue;
        }
      } catch (err) {
        ctx.signal.throwIfAborted();
        ctx.logger.warn({ err: errorMessage(err), batchId: t.batchId }, 'the batch service could not be polled; trying again');
      }
      const now = Date.now();
      if (t.cancelledAt === null && now >= t.deadline) {
        t.cancelledAt = now;
        try {
          await service.cancel(t.batchId, ctx.signal);
        } catch (err) {
          ctx.signal.throwIfAborted();
          ctx.logger.warn({ err: errorMessage(err), batchId: t.batchId }, 'the batch could not be cancelled; waiting for it to end');
        }
        await ctx.progress(`The AI's batch service had not finished within ${waitWords(opts.maxWaitMs)}: cancelled the batch, taking what it answered`, { batchId: t.batchId });
      } else if (t.cancelledAt !== null && now - t.cancelledAt >= opts.cancelWaitMs) {
        // Its rows stay RUNNING for a later sweep; the caller asks its requests at the normal price.
        t.state = 'lost';
        ctx.logger.warn({ batchId: t.batchId }, 'a cancelled batch did not end in time; its requests are asked at the normal price');
      }
    }
    if (batches.every((t) => t.state !== 'waiting')) return;
    await opts.sleep(opts.pollMs, ctx.signal);
    ctx.signal.throwIfAborted();
  }
}

async function readResults(
  ctx: StageContext,
  service: AIBatchService,
  batchId: string,
  want: ReadonlyMap<string, AIBatchExpectation>,
  opts: { pollMs: number; sleep: (ms: number, signal: AbortSignal) => Promise<void> },
): Promise<Map<string, AIBatchAnswer> | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await service.results(batchId, want, ctx.signal);
    } catch (err) {
      ctx.signal.throwIfAborted();
      ctx.logger.warn({ err: errorMessage(err), batchId, attempt }, 'the batch results could not be read');
      if (attempt >= RESULT_TRIES) return null;
      await opts.sleep(opts.pollMs, ctx.signal);
      ctx.signal.throwIfAborted();
    }
  }
}

/** Records a row's outcome once (a row another sweep settled first is left alone); true when this call settled it. */
async function settleRow(
  ctx: StageContext,
  row: BatchRow,
  answer: AIBatchAnswer | undefined,
  rates: Parameters<typeof priceCall>[1],
  summarize: ((r: ObjectGenerationResult<unknown>) => unknown) | undefined,
  note?: string,
): Promise<boolean> {
  const completedAt = new Date();
  const durationMs = completedAt.getTime() - row.startedAt.getTime();
  const billed = (meta: CallMeta) => {
    const price = priceCall(meta, rates);
    if (price.costBasis === 'UNPRICED') ctx.logger.warn({ provider: meta.provider, model: meta.model, unpriced: price.unpriced }, 'provider usage has no price; cost under-reported');
    return {
      model: meta.model ?? null,
      isMock: meta.mock,
      providerRequestId: meta.providerRequestId ?? null,
      usage: toJson(meta.usage) ?? [],
      estimatedCostUsd: price.estimatedCostUsd,
      actualCostUsd: price.actualCostUsd,
      costBasis: price.costBasis,
      costNote: note ? `${price.costNote ? `${price.costNote}; ` : ''}${note}` : price.costNote,
    };
  };
  let data: Prisma.ProviderCallUpdateManyMutationInput;
  if (answer?.answered) {
    const summary = summarize?.({ object: answer.object, meta: answer.meta });
    data = { status: 'SUCCEEDED', ...billed(answer.meta), ...(summary === undefined ? {} : { response: toJson(summary) }), completedAt, durationMs };
  } else {
    const reason = answer ? answer.reason : 'the batch service reported no outcome for this request';
    data = { status: 'FAILED', error: note ? `${reason} (${note})` : reason, ...(answer?.meta ? billed(answer.meta) : {}), completedAt, durationMs };
  }
  const { count } = await ctx.db.providerCall.updateMany({ where: { id: row.id, status: 'RUNNING' }, data });
  return count > 0;
}

function track(tracked: Map<string, Tracked>, row: BatchRow, maxWaitMs: number): Tracked {
  const batchId = row.providerJobId!;
  let t = tracked.get(batchId);
  if (!t) {
    // An ended batch's answers are read again; one still out is waited for until its limit, counted from when it was sent.
    t = { batchId, running: [], wanted: new Set(), deadline: row.startedAt.getTime() + maxWaitMs, cancelledAt: null, state: row.status === 'RUNNING' ? 'waiting' : 'ended' };
    tracked.set(batchId, t);
  }
  if (row.status === 'RUNNING') t.state = 'waiting';
  t.deadline = Math.min(t.deadline, row.startedAt.getTime() + maxWaitMs);
  return t;
}

/** The request as the batch service takes it: its signal belongs to this run of the job, not to the batch. */
function requestOf<T>(req: ObjectGenerationRequest<T>): ObjectGenerationRequest<unknown> {
  return { ...(req as ObjectGenerationRequest<unknown>), signal: undefined };
}

function expectationOf(req: ObjectGenerationRequest<unknown>): AIBatchExpectation {
  return { task: req.task, schema: req.schema, schemaName: req.schemaName, ...(req.maxTokens === undefined ? {} : { maxTokens: req.maxTokens }) };
}

function customIdOf(request: Prisma.JsonValue): string | null {
  const batch = request !== null && typeof request === 'object' && !Array.isArray(request) ? request['batch'] : undefined;
  const id = batch !== null && typeof batch === 'object' && !Array.isArray(batch) ? batch?.['customId'] : undefined;
  return typeof id === 'string' ? id : null;
}

function taskOf(request: Prisma.JsonValue): string {
  const task = request !== null && typeof request === 'object' && !Array.isArray(request) ? request['task'] : undefined;
  return typeof task === 'string' ? task : 'batch';
}

const requestsWord = (n: number) => `${n} request${n === 1 ? '' : 's'}`;

function priceWords(factor: number): string {
  return factor === 0.5 ? 'half price' : `${factor} × the price`;
}

function waitWords(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`;
}

const toJson = (value: unknown): Prisma.InputJsonValue | undefined =>
  value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}
