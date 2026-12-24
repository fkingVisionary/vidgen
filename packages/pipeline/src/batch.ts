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
import { EVENT } from './events.ts';

/**
 * Structured requests asked through the AI's batch service at its reduced price (SW-044), with a bounded wait.
 *
 * - Each request gets a provider_calls row when the batch is sent (RUNNING, operation `generateObject.batch`, the
 *   batch id as `providerJobId`, `{ batch: { id, customId } }` in its request summary), settled once the batch has
 *   ended: SUCCEEDED at the batch price, or FAILED with the reason (and the cost, when the answer was billed).
 * - A batch not ended within `maxWaitMs` of being sent is cancelled; what it did not answer is missing from the
 *   result, and the caller asks it at the normal price.
 * - A request the service refused for a reason the AI provider has since worked around (its answer carries `resend`:
 *   a JSON schema the service would not enforce, now given in the instructions) is sent once more, in one new batch,
 *   before anything is asked at the normal price (KI-686). Why the rest went unanswered is in the closing progress
 *   line and the log.
 * - The custom id is a hash of the request, so a job that stopped and resumed finds its own batch rows by it and
 *   takes their answers, waiting for a batch still out or reading an ended one's results again; it never sends a
 *   request twice. On abort nothing is cancelled: the wait stops and the rows stay RUNNING for the resumed job.
 * - Before anything is sent, batch rows of the project whose job no longer runs are settled (best effort). The rows
 *   still out of the job an owner's Retry replaced with this one are taken over first (adoptRetriedBatches), so the
 *   Retry waits for that batch instead of paying for a second one.
 * - What the job an owner's Retry replaced was already answered (and charged) is not sent again either: the Retry reads
 *   those answers from the ended batch again, as a job reads its own after a restart. Their rows stay as they are, on
 *   the job that was charged: nothing is recorded or charged a second time.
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

  // An owner's Retry is a new job. What the job it retries left with the batch service is taken over first, or the line
  // after this one would book those answers as used by nobody, and this job would send, and pay for, them again.
  const retried = await stoppedRetriedJobs(ctx).catch((err: unknown) => {
    ctx.logger.warn({ err: errorMessage(err) }, 'the jobs this one retries could not be read: their batches are not taken over');
    return [] as string[];
  });
  await adoptRetriedBatches(ctx, retried).catch((err: unknown) => ctx.logger.warn({ err: errorMessage(err) }, 'batch rows of the retried job could not be taken over'));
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

  // Why each request this call wants is not answered, while it is not (by custom id); and those worth sending again.
  const why = new Map<string, string>();
  const resend = new Map<string, string>();

  // This job's earlier batches (it stopped and resumed): still out, or ended with an answer it has not used yet.
  const own = await ctx.db.providerCall.findMany({
    where: { jobId: ctx.job.id, operation: BATCH_OPERATION, provider: info.name, providerJobId: { not: null } },
    select: { id: true, providerJobId: true, status: true, request: true, startedAt: true },
    orderBy: { startedAt: 'desc' },
  });
  const tracked = new Map<string, Tracked>();
  const covered = new Set<string>();
  // A request sent again (KI-686) has two rows: the newest one still out or answered is the one taken, whatever their
  // times (two batches can be sent within one millisecond).
  for (const row of own) {
    const customId = customIdOf(row.request);
    if (!customId || !byId.has(customId) || covered.has(customId) || (row.status !== 'RUNNING' && row.status !== 'SUCCEEDED')) continue;
    covered.add(customId);
    track(tracked, row, maxWaitMs).wanted.add(customId);
  }
  // Answered, and charged, to a job this one retries (it failed after its batch answered and before it had saved what
  // it made of the answers): read from that batch again, never sent or paid for a second time. Read only: the row
  // stays on the job that was charged, as it was settled (it is not among the batch's rows to settle below).
  const inherited = retried.length
    ? await ctx.db.providerCall.findMany({
        where: { jobId: { in: retried }, projectId: ctx.job.projectId, operation: BATCH_OPERATION, provider: info.name, status: 'SUCCEEDED', providerJobId: { not: null } },
        select: { id: true, providerJobId: true, status: true, request: true, startedAt: true },
        orderBy: { startedAt: 'desc' },
      })
    : [];
  for (const row of inherited) {
    const customId = customIdOf(row.request);
    if (!customId || !byId.has(customId) || covered.has(customId)) continue;
    covered.add(customId);
    track(tracked, row, maxWaitMs).wanted.add(customId);
  }
  // Asked before and not answered, nor sent again since: the caller asks it at the normal price, as it would have then.
  for (const row of own) {
    const customId = customIdOf(row.request);
    if (!customId || !byId.has(customId) || covered.has(customId)) continue;
    covered.add(customId);
    why.set(customId, 'not answered by an earlier batch of this job');
  }
  // A batch still out is settled whole, its other rows included (their requests have changed since: nobody waits for them).
  for (const row of own) {
    const t = tracked.get(row.providerJobId!);
    if (t && row.status === 'RUNNING' && !t.running.some((r) => r.id === row.id)) t.running.push(row);
  }
  const resumed = [...tracked.values()].reduce((n, t) => n + t.wanted.size, 0);

  /** Sends `ids` as one batch, its rows recorded and tracked in `into`; false when the service did not take it. */
  const send = async (ids: readonly string[], into: Map<string, Tracked>, again?: string): Promise<boolean> => {
    let batchId: string;
    // The wait is counted from here on this clock (not the database's), so a resumed job keeps the same limit.
    const sentAt = new Date();
    try {
      // Not given the job's signal: an abort mid-send could leave a batch out that no row records, paid for twice.
      batchId = (await service.submit(ids.map((customId) => ({ customId, request: requestOf(byId.get(customId)![0]!.request) })))).batchId;
    } catch (err) {
      ctx.logger.warn({ err: errorMessage(err), requests: ids.length }, 'the batch service did not take the batch');
      await ctx.progress(`The AI's batch service did not take the batch (${errorMessage(err).slice(0, 200)}); asking its ${requestsWord(ids.length)} at the normal price`);
      for (const id of ids) why.set(id, `the batch service did not take the batch (${errorMessage(err).slice(0, 200)})`);
      return false;
    }
    await ctx.db.providerCall.createMany({
      data: ids.map((customId) => {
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
      const t = track(into, row, maxWaitMs);
      t.running.push(row);
      t.wanted.add(customIdOf(row.request)!);
    }
    const sent = `Sent ${requestsWord(ids.length)} to the AI's batch service${again ? ' again' : ''} (${priceWords(service.priceFactor)}), waiting at most ${waitWords(maxWaitMs)}`;
    await ctx.progress(again ? `${sent}: ${again}` : sent, { batchId, requests: ids.length });
    return true;
  };

  /** Reads the answers of the ended batches into `answers`, settling their rows; what is not answered says why in `why`. */
  const read = async (batches: Iterable<Tracked>): Promise<void> => {
    for (const t of batches) {
      if (t.state !== 'ended') {
        for (const id of t.wanted) why.set(id, `the batch did not end within ${waitWords(cancelWaitMs)} of being cancelled`);
        continue;
      }
      const want = new Map<string, AIBatchExpectation>();
      for (const id of t.wanted) want.set(id, expected.get(id)!);
      for (const row of t.running) {
        const id = customIdOf(row.request);
        if (id && !want.has(id)) want.set(id, anyAnswerExpected(taskOf(row.request)));
      }
      const results = await readResults(ctx, service, t.batchId, want, { pollMs, sleep });
      if (!results) {
        // Its rows stay RUNNING: a later sweep settles them.
        for (const id of t.wanted) why.set(id, 'the batch results could not be read');
        continue;
      }
      for (const row of t.running) {
        const id = customIdOf(row.request);
        const item = id && t.wanted.has(id) ? byId.get(id)![0] : undefined;
        await settleRow(ctx, row, id ? results.get(id) : undefined, info.rates, item ? (r) => item.summarize?.(r as ObjectGenerationResult<T>) : undefined);
      }
      for (const id of t.wanted) {
        const answer = results.get(id);
        resend.delete(id);
        if (answer?.answered) {
          why.delete(id);
          for (const item of byId.get(id)!) answers.set(item.key, { object: answer.object as T, meta: answer.meta });
        } else {
          why.set(id, answer ? answer.reason : 'the batch service reported no outcome for this request');
          if (answer?.resend) resend.set(id, answer.resend);
        }
      }
    }
  };

  const fresh = [...byId.keys()].filter((id) => !covered.has(id));
  if (fresh.length > 0) await send(fresh, tracked);
  if (resumed > 0) {
    await ctx.progress(`Found ${requestsWord(resumed)} sent to the AI's batch service before the job stopped; taking their answers`, { batches: [...tracked.keys()] });
  }
  if (tracked.size === 0) return answers;

  const waiting = { pollMs, maxWaitMs, cancelWaitMs, sleep };
  await waitForBatches(ctx, service, [...tracked.values()], waiting);
  await read(tracked.values());

  // KI-686: what the service refused for a reason the provider has since worked around (a JSON schema it would not
  // enforce, now given in the instructions) is sent again at once, in one more batch, rather than asked at the normal
  // price. Once only: what that batch does not answer is asked at the normal price.
  const batches = [...tracked.keys()];
  if (resend.size > 0) {
    const again = new Map<string, Tracked>();
    if (await send([...resend.keys()], again, [...new Set(resend.values())].join('; '))) {
      await waitForBatches(ctx, service, [...again.values()], waiting);
      await read(again.values());
      batches.push(...again.keys());
    }
  }

  const answered = [...byId.values()].filter((items) => answers.has(items[0]!.key)).length;
  const rest = byId.size - answered;
  // Why the rest were not answered, the commonest reason first (KI-686: three batches answered nothing for five days
  // before anyone could tell why).
  const counts = new Map<string, number>();
  for (const [id, reason] of why) {
    if (answers.has(byId.get(id)![0]!.key)) continue;
    const plain = plainReason(reason, byId.get(id)![0]!.request.task);
    counts.set(plain, (counts.get(plain) ?? 0) + 1);
  }
  const unanswered = [...counts].sort((x, y) => y[1] - x[1]).map(([reason, count]) => ({ reason, count }));
  if (unanswered.length > 0) ctx.logger.warn({ unanswered: unanswered.slice(0, 5), batches }, 'the batch service left requests unanswered');
  const whyWords = unanswered.length > 0 ? `; not answered: ${unanswered.slice(0, 2).map((u) => `${u.count} × ${clip(u.reason, 160)}`).join(', ')}${unanswered.length > 2 ? ', and more' : ''}` : '';
  await ctx.progress(`Batch answered ${answered} of ${byId.size}${rest > 0 ? `; asking the other ${rest} at the normal price` : ''}${whyWords}`, {
    answered,
    requests: byId.size,
    batches,
    ...(unanswered.length > 0 ? { unanswered: unanswered.slice(0, 5) } : {}),
  });
  return answers;
}

/** How far back a chain of Retries is followed (a Retry of a Retry of …). */
const RETRY_CHAIN_MAX = 20;

/**
 * The jobs this job carries on from, nearest first: the job an owner's Retry replaced with this one, the job that one
 * replaced, and so on. A Retry is a new job with the old one's input and saved steps (ProjectService.retryJob); the
 * event that queued it, written with it in one transaction, names the job it retries.
 */
async function retriedJobsOf(ctx: StageContext): Promise<string[]> {
  const out: string[] = [];
  let current = ctx.job.id;
  for (let hop = 0; hop < RETRY_CHAIN_MAX; hop++) {
    const queued = await ctx.db.projectEvent.findFirst({ where: { jobId: current, projectId: ctx.job.projectId, type: EVENT.JOB_QUEUED }, orderBy: { createdAt: 'asc' }, select: { data: true } });
    const retryOf = (queued?.data as { retryOf?: unknown } | null | undefined)?.retryOf;
    if (typeof retryOf !== 'string' || retryOf === ctx.job.id || out.includes(retryOf)) break;
    out.push(retryOf);
    current = retryOf;
  }
  return out;
}

/** Of the jobs this job carries on from, those of the same kind and project that have stopped for good. */
async function stoppedRetriedJobs(ctx: StageContext): Promise<string[]> {
  if (!ctx.providers.ai.batch) return [];
  const retried = await retriedJobsOf(ctx);
  if (!retried.length) return [];
  const stopped = await ctx.db.job.findMany({ where: { id: { in: retried }, projectId: ctx.job.projectId, type: ctx.job.type, status: { in: ['FAILED', 'CANCELLED'] } }, select: { id: true } });
  return stopped.map((j) => j.id);
}

/**
 * Takes over the requests still out with the batch service that the job this one retries sent: their rows become this
 * job's, so it finds them as it finds its own after a restart, waits for their answers and sends nothing twice. Only
 * rows not answered yet are taken, and only from a job of the same kind and project that has stopped for good. An
 * answered row keeps its cost on the job that got it, and askInBatch reads its answer from the batch again where this
 * job asks the same request. Returns how many rows were taken over. `from`: those jobs, where the caller has read them.
 */
export async function adoptRetriedBatches(ctx: StageContext, from?: readonly string[]): Promise<number> {
  if (!ctx.providers.ai.batch) return 0;
  from ??= await stoppedRetriedJobs(ctx);
  if (!from.length) return 0;
  const { count } = await ctx.db.providerCall.updateMany({
    where: { jobId: { in: [...from] }, projectId: ctx.job.projectId, operation: BATCH_OPERATION, provider: ctx.providers.ai.info.name, status: 'RUNNING', providerJobId: { not: null } },
    data: { jobId: ctx.job.id },
  });
  if (count > 0) ctx.logger.info({ adopted: count, from }, 'batch rows of the retried job taken over');
  return count;
}

/** What the ledger says of an answer that came once its job had finished or was gone: no job is left to use it. */
export const BATCH_UNUSED_NOTE = 'answered after its job had stopped, so nothing used it';
/**
 * And of one that came once its job had failed or been cancelled. An owner's Retry of that job reads the answer from
 * the batch again instead of paying for it a second time (askInBatch), so it is not said that nothing used it.
 */
export const BATCH_UNUSED_YET_NOTE = 'answered after its job had stopped, before the job used it; a Retry of the job can still use it';

/**
 * Settles the batch rows of this project whose job no longer runs or waits to (finished, failed, cancelled or gone):
 * an ended batch's answers are recorded at their honest cost, with a note that the job did not use them; a batch still
 * out past the wait limit is cancelled, and a later sweep collects it. Returns how many rows were settled.
 *
 * The rows of a job that failed or was cancelled are settled too, though an owner may still press Retry on it: left
 * out, an answer that was charged would have no cost in the ledger for as long as nobody did. The Retry loses nothing
 * by it: it reads a settled answer from the batch again (askInBatch), and takes over a row that is still out.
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
    select: { id: true, jobId: true, providerJobId: true, status: true, request: true, startedAt: true },
  });
  // The jobs among them an owner can still press Retry on (ProjectService.retryJob: a failed or a cancelled one).
  const jobIds = [...new Set(rows.flatMap((r) => (r.jobId ? [r.jobId] : [])))];
  const retryable = new Set(jobIds.length ? (await ctx.db.job.findMany({ where: { id: { in: jobIds }, status: { in: ['FAILED', 'CANCELLED'] } }, select: { id: true } })).map((j) => j.id) : []);
  const byBatch = new Map<string, (BatchRow & { jobId: string | null })[]>();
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
        if (await settleRow(ctx, row, id ? results.get(id) : undefined, info.rates, undefined, row.jobId && retryable.has(row.jobId) ? BATCH_UNUSED_YET_NOTE : BATCH_UNUSED_NOTE)) settled++;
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

/** A request's reason without the provider and task it starts with (`[anthropic] animation.choreograph: `). */
function plainReason(reason: string, task: string): string {
  const r = reason.replace(/^\[[^\]]*\]\s*/, '');
  return r.startsWith(`${task}: `) ? r.slice(task.length + 2) : r;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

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
