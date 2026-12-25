import { hostname } from 'node:os';
import type { Database, Job, Prisma, Tx } from '@docengine/database';
import { ProviderError, type ProviderSet } from '@docengine/providers';
import { asAttempt, type AttemptWork } from './attempt.ts';
import { createStageContext } from './context.ts';
import { NonRetryableError } from './errors.ts';
import { EVENT } from './events.ts';
import type { StageHandlers } from './handlers.ts';
import { closeInterruptedCalls } from './interrupted-calls.ts';
import { silentLogger, type Logger } from './logger.ts';
import type { ProjectService } from './project-service.ts';
import { giveTryBack, type JobClaim, type JobQueue } from './queue.ts';
import {
  MOST_ATTEMPTS, PROGRESS_AFTER_MS, SERVICE_RETRY_DELAYS_MS,
  serviceFault, serviceRetryDelayMs, transactionMayPass, dueWords,
} from './retry.ts';

export interface JobRunnerOptions {
  db: Database;
  queue: JobQueue;
  projects: ProjectService;
  handlers: StageHandlers;
  providers: ProviderSet;
  logger?: Logger;
  workerId?: string;
  pollIntervalMs?: number;
  concurrency?: number;
  /** RUNNING jobs without a heartbeat for this long are treated as abandoned. */
  lockTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  /** The waits after a service was down (KI-970). None where `retryBaseDelayMs` is 0: a drain retries at once. */
  serviceRetryDelaysMs?: readonly number[];
  /** How long an attempt must have run for what it got done to give it its try back. */
  progressAfterMs?: number;
  /**
   * Called once a job's outcome is committed (it succeeded, or failed for
   * good): the autopilot looks at the project then. Awaited, so a drain runs
   * what it starts; an error is logged, never fails the job or the loop.
   */
  onJobSettled?: (job: Job) => Promise<void>;
}

export function isRetryable(err: unknown): boolean {
  if (err instanceof ProviderError) return err.retryable;
  if (err instanceof NonRetryableError) return false;
  if (err instanceof Error && err.name === 'ZodError') return false; // invalid data does not fix itself
  // An error from a package below the pipeline that says so itself (a channel configuration that cannot be resolved).
  if (err instanceof Error && (err as { retryable?: unknown }).retryable === false) return false;
  return true;
}

/** Exponential backoff: base, 2×base, 4×base … capped. `attempt` is 1-based. */
export function retryDelayMs(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
}

const errorMessage = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

/** Wide limits for the transaction that writes a job's outcome (KI-970): it is the last step of hours of work. */
const RECORD_LIMITS = { maxWait: 20_000, timeout: 60_000 };
/** The pauses before an outcome that could not be written is written again: a database restart is over within them. */
const RECORD_PAUSES_MS = [1_000, 3_000, 10_000, 30_000, 60_000];

/**
 * Executes queued jobs. In V1 it runs inside the API process
 * (WORKER_ENABLED=true); `apps/api/src/worker.ts` runs the same runner as a
 * standalone process, which is how stages scale out later.
 */
export class JobRunner {
  readonly workerId: string;
  private readonly o: Required<Omit<JobRunnerOptions, 'logger' | 'workerId' | 'onJobSettled'>> & { logger: Logger; onJobSettled?: JobRunnerOptions['onJobSettled'] };
  private loops: Promise<void>[] = [];
  private abort = new AbortController();
  private recovering: Promise<number> | null = null;

  constructor(opts: JobRunnerOptions) {
    this.workerId = opts.workerId ?? `${hostname()}:${process.pid}`;
    const defined = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as JobRunnerOptions;
    this.o = {
      pollIntervalMs: 1_000,
      concurrency: 1,
      lockTimeoutMs: 15 * 60_000,
      heartbeatIntervalMs: 30_000,
      retryBaseDelayMs: 5_000,
      retryMaxDelayMs: 5 * 60_000,
      serviceRetryDelaysMs: opts.retryBaseDelayMs === 0 ? [0] : SERVICE_RETRY_DELAYS_MS,
      progressAfterMs: PROGRESS_AFTER_MS,
      ...defined,
      logger: (opts.logger ?? silentLogger).child({ workerId: this.workerId }),
    };
    // A healthy job must heartbeat several times per lock timeout, or it would be "recovered" while still running.
    this.o.heartbeatIntervalMs = Math.min(this.o.heartbeatIntervalMs, Math.floor(this.o.lockTimeoutMs / 3));
  }

  /** Effective heartbeat interval (always well inside the lock timeout). */
  get heartbeatIntervalMs(): number {
    return this.o.heartbeatIntervalMs;
  }

  get running(): boolean {
    return this.loops.length > 0;
  }

  start(): void {
    if (this.running) return;
    this.abort = new AbortController();
    this.loops = [this.recoveryLoop(), ...Array.from({ length: this.o.concurrency }, () => this.loop())];
    this.o.logger.info({ concurrency: this.o.concurrency, queue: this.o.queue.name }, 'job runner started');
  }

  /** Stops polling and waits for in-flight jobs to finish. */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.abort.abort();
    await Promise.allSettled(this.loops);
    this.loops = [];
    this.o.logger.info({}, 'job runner stopped');
  }

  /** Claims and executes at most one job. Returns false if nothing was runnable. */
  async runOnce(): Promise<boolean> {
    const job = await this.o.queue.claim(this.workerId);
    if (!job) return false;
    await this.execute(job);
    return true;
  }

  /** Runs jobs until none are runnable. For tests and one-off scripts. */
  async drain(maxJobs = 1_000): Promise<number> {
    let n = 0;
    while (n < maxJobs && (await this.runOnce())) n++;
    return n;
  }

  /** Fails-or-retries RUNNING jobs whose worker died (no heartbeat within the lock timeout). */
  recoverAbandoned(): Promise<number> {
    this.recovering ??= this.recoverClaims().finally(() => { this.recovering = null; });
    return this.recovering;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async recoverClaims(): Promise<number> {
    const abandoned = await this.o.queue.findAbandoned(this.o.lockTimeoutMs);
    let count = 0;
    for (const job of abandoned) {
      if (this.abort.signal.aborted) break;
      const err = new Error(`Worker ${job.lockedBy ?? 'unknown'} stopped responding (no heartbeat for ${this.o.lockTimeoutMs}ms)`);
      const log = this.o.logger.child({ jobId: job.id, projectId: job.projectId, jobType: job.type });
      if (await this.handleFailure(job, err, log, { abandoned: true })) count++;
    }
    if (count > 0) this.o.logger.warn({ count }, 'recovered abandoned jobs');
    return count;
  }

  /** Independent of render slots. A long job must never defer the next search for lost workers. */
  private async recoveryLoop(): Promise<void> {
    const signal = this.abort.signal;
    while (!signal.aborted) {
      try {
        await this.recoverAbandoned();
      } catch (err) {
        this.o.logger.error({ err: errorMessage(err) }, 'job recovery loop error');
      }
      await sleep(Math.min(60_000, this.o.lockTimeoutMs), signal);
    }
  }

  private async loop(): Promise<void> {
    const signal = this.abort.signal;
    while (!signal.aborted) {
      let didWork = false;
      try {
        didWork = await this.runOnce();
      } catch (err) {
        // Infrastructure trouble (e.g. database unreachable). Never crash the process; back off and retry.
        this.o.logger.error({ err: errorMessage(err) }, 'job runner loop error');
      }
      if (!didWork) await sleep(this.o.pollIntervalMs, signal);
    }
  }

  private async execute(job: Job): Promise<void> {
    const log = this.o.logger.child({ jobId: job.id, projectId: job.projectId, jobType: job.type, attempt: job.attempts });
    const started = performance.now();
    const lost = new AbortController();
    const triesAtClaim = job.maxAttempts;
    const work: AttemptWork = { partSaved: false };
    const heartbeat = setInterval(() => {
      this.o.queue.heartbeat(job.id, this.workerId, job.attempts).then((owned) => {
        if (!owned) lost.abort();
        else return this.creditProgress(job, triesAtClaim, performance.now() - started, work, log);
      }).catch((err) => log.warn({ err: errorMessage(err) }, 'heartbeat failed'));
    }, this.o.heartbeatIntervalMs);
    heartbeat.unref();
    log.info({}, 'job started');

    try {
      // Calls an earlier attempt of this job left open (its worker was replaced, or died, while they were out) are closed
      // before it runs again: nothing else ever would, and they read as still on their way, at no cost.
      await this.closeCalls(job.id, log);
      const handler = this.o.handlers[job.type];
      if (!handler) throw new NonRetryableError(`No stage handler registered for ${job.type}`);

      const project = await this.o.db.project.findUniqueOrThrow({ where: { id: job.projectId } });
      const languageVersion = job.languageVersionId
        ? await this.o.db.languageVersion.findUniqueOrThrow({ where: { id: job.languageVersionId } })
        : await this.o.db.languageVersion.findUniqueOrThrow({
            where: { projectId_language: { projectId: project.id, language: project.masterLanguage } },
          });
      const ctx = createStageContext({
        job,
        project,
        languageVersion,
        db: this.o.db,
        providers: this.o.providers,
        logger: log,
        signal: AbortSignal.any([this.abort.signal, lost.signal]),
      });

      const result = await asAttempt(work, () => handler.run(ctx));
      const isMock = handler.mock || ctx.usedMockProvider();
      const durationMs = Math.round(performance.now() - started);

      const committed = await this.recordSuccess(job, result, { isMock, durationMs }, log);
      if (!committed) return;
      log.info({ durationMs, status: 'SUCCEEDED', isMock }, 'job succeeded');
      await this.settled(job, log);
    } catch (err) {
      if (lost.signal.aborted) {
        log.warn({}, 'job lock lost; obsolete attempt stopped');
      } else if (this.abort.signal.aborted) {
        // Interrupted by shutdown (e.g. a Railway redeploy), not by a fault: hand the job back without using up an attempt.
        await this.release(job, triesAtClaim, log);
      } else {
        await this.handleFailure(job, err, log, { durationMs: Math.round(performance.now() - started) });
      }
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * KI-970: an attempt that has run for a while and got something done gets its try back, so that a long render is
   * ended by three tries that got nothing done, not by any three in its whole life (MOST_ATTEMPTS in all). The
   * job in memory is raised with the row: it is the one the stage has, and a stage asks it whether this is the last
   * try before it writes that its work failed. So it is done while the attempt runs, and not once it has failed.
   */
  private async creditProgress(
    job: Job, triesAtClaim: number, ranMs: number, work: AttemptWork, log: Logger,
  ): Promise<void> {
    if (ranMs < this.o.progressAfterMs || triesAtClaim >= MOST_ATTEMPTS || job.maxAttempts > triesAtClaim) return;
    if (!(await giveTryBack(this.o.db, job, triesAtClaim, this.o.progressAfterMs, work.partSaved))) return;
    job.maxAttempts = triesAtClaim + 1;
    log.info({ maxAttempts: job.maxAttempts }, 'this attempt got something done; its try is given back');
  }

  /**
   * Marks the job done, with what follows from it, in one transaction. False: another worker has the job now. By this
   * point hours of work are saved, so a database that is away for a moment is waited for (KI-970).
   */
  private recordSuccess(
    job: Job, result: unknown, { isMock, durationMs }: { isMock: boolean; durationMs: number }, log: Logger,
  ): Promise<boolean> {
    const completedAt = new Date();
    return this.record(log, RECORD_PAUSES_MS, async (tx) => {
      const claimed = await tx.job.updateMany({
        where: { id: job.id, status: 'RUNNING', lockedBy: this.workerId, attempts: job.attempts },
        data: {
          status: 'SUCCEEDED',
          result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue,
          isMock,
          error: null,
          completedAt,
          lockedAt: null,
          lockedBy: null,
        },
      });
      if (claimed.count === 0) {
        if (await recordedAlready(tx, job, 'SUCCEEDED', completedAt)) return true;
        log.warn({}, 'job lock lost before completion; result discarded');
        return false;
      }
      const done = await tx.job.findUniqueOrThrow({ where: { id: job.id } });
      await tx.projectEvent.create({
        data: {
          projectId: job.projectId,
          jobId: job.id,
          type: EVENT.JOB_SUCCEEDED,
          message: `${job.type} succeeded${isMock ? ' (MOCK)' : ''} in ${durationMs}ms`,
          data: { durationMs, attempt: job.attempts, isMock },
        },
      });
      await this.o.projects.onJobSucceeded(tx, done);
      return true;
    });
  }

  /**
   * One transaction that writes a job's outcome, done again after each pause while the database is away (or busy, or
   * met another transaction). Each run is guarded by the claim, so one whose answer was lost after it was saved is
   * not written twice. A shutdown ends the pause and leaves one last run.
   */
  private async record<T>(log: Logger, pausesMs: readonly number[], write: (tx: Tx) => Promise<T>): Promise<T> {
    for (let run = 0; ; run++) {
      const stopping = this.abort.signal.aborted;
      try {
        return await this.o.db.$transaction(write, RECORD_LIMITS);
      } catch (err) {
        const pause = pausesMs[run];
        if (pause === undefined || stopping || !transactionMayPass(err)) throw err;
        log.warn({ err: errorMessage(err), pauseMs: pause }, 'the job\'s outcome could not be saved; saving it again');
        await sleep(pause, this.abort.signal);
      }
    }
  }

  private async release(job: Job, triesAtClaim: number, log: Logger): Promise<void> {
    try {
      // KI-513: it keeps its place in the queue (its run_after, never later than now): it was the one to run, and is
      // not put behind the jobs queued while it ran. The try is handed back whole, so one given for progress goes too.
      await this.o.db.$executeRaw`
        UPDATE jobs
           SET status = 'QUEUED', attempts = GREATEST(attempts - 1, 0), max_attempts = ${triesAtClaim},
               locked_at = NULL, locked_by = NULL, run_after = LEAST(run_after, now()), updated_at = now()
         WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND locked_by = ${this.workerId} AND attempts = ${job.attempts}`;
      log.warn({ status: 'RELEASED' }, 'job interrupted by shutdown; returned to the queue');
    } catch (err) {
      log.error({ err: errorMessage(err) }, 'could not release job on shutdown; it will be recovered after the lock timeout');
    }
  }

  private async handleFailure(job: JobClaim, err: unknown, log: Logger, { abandoned, durationMs }: { abandoned?: boolean; durationMs?: number }): Promise<boolean> {
    const lockOwner = job.lockedBy;
    if (!lockOwner) return false;
    const message = errorMessage(err).slice(0, 4_000);
    const retry = isRetryable(err) && job.attempts < job.maxAttempts;
    const completedAt = new Date();
    try {
      // KI-970: the database that was away when the job failed is often away still, and a failure that is not written
      // leaves the job running in name until its lock runs out. A worker found dead is looked at again each minute.
      const changed = await this.record(log, abandoned ? [] : RECORD_PAUSES_MS, async (tx) => {
        if (abandoned) {
          // The scan is a hint. A heartbeat or another attempt could have
          // arrived since. Recheck the exact, still-expired claim under the
          // same row lock as the retry/failure, and skip a contested row.
          const rows = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM jobs
             WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND locked_by = ${lockOwner}
               AND attempts = ${job.attempts} AND locked_at = ${job.lockedAt}
               AND locked_at < now() - (${Math.round(this.o.lockTimeoutMs)}::int * interval '1 millisecond')
             FOR UPDATE SKIP LOCKED`;
          if (!rows.length) return false;
        }
        // A job of an episode's member that was stopped while it ran (its episode cancelled, or the member archived) is
        // never queued again: it ends CANCELLED, as the stop would have left it had it been queued (KI-381). Films never.
        const stopped = retry ? await stoppedMemberOf(tx, job.projectId) : null;
        if (stopped) {
          const n = await tx.job.updateMany({
            where: { id: job.id, status: 'RUNNING', lockedBy: lockOwner, attempts: job.attempts },
            data: { status: 'CANCELLED', error: message, completedAt, lockedAt: null, lockedBy: null },
          });
          if (n.count === 0) return recordedAlready(tx, job, 'CANCELLED', completedAt);
          // A render's own code leaves its row waiting for the next try when a try fails ("Retrying: …"). There is no
          // next try, so the row is closed here, as onJobFailed closes the row of a job that failed for good: left
          // open, all that reads it (the story's page, the episode's lanes) waited for a render nobody was making.
          if (job.type === 'ANIMATION_RENDER') {
            await tx.animationRender.updateMany({
              where: { jobId: job.id, status: { in: ['QUEUED', 'RUNNING'] } },
              data: { status: 'FAILED', error: RENDER_STOPPED_NOTE[stopped], finishedAt: new Date() },
            });
          }
          await tx.projectEvent.create({
            data: {
              projectId: job.projectId,
              jobId: job.id,
              type: EVENT.JOB_CANCELLED,
              message: `${job.type} attempt ${job.attempts}/${job.maxAttempts} failed and is not tried again: ${STOPPED_WORDS[stopped]}: ${message}`.slice(0, 2_000),
              data: { attempt: job.attempts, error: message, stopped },
            },
          });
          log.warn({ durationMs, status: 'CANCELLED', stopped, err: message }, 'job failed; not retried: its episode or project was stopped');
        } else if (retry) {
          // KI-970: a service that is down is waited for; a job's own error is tried again at once, as ever.
          const down = serviceFault(err, Object.values(this.o.providers));
          const inARow = await failedInARow(tx, job);
          const delayMs = down
            ? serviceRetryDelayMs(inARow, job.maxAttempts - job.attempts, this.o.serviceRetryDelaysMs)
            : retryDelayMs(job.attempts, this.o.retryBaseDelayMs, this.o.retryMaxDelayMs);
          const attempt = `${job.type} attempt ${job.attempts}/${job.maxAttempts}`;
          const next = `This step is tried again ${dueWords(delayMs)}; what is already saved is kept.`;
          // The pages show the first line of a waiting job's error, for up to half an hour: it says what is down and
          // that nothing needs doing (when it is tried again is the row's run_after). The error itself is kept below.
          const error = down
            ? `${down}. This step is tried again by itself; what is already saved is kept.\n${message}`
            : message;
          const n = await tx.$executeRaw`
            UPDATE jobs
               SET status = 'QUEUED', error = ${error}, locked_at = NULL, locked_by = NULL, updated_at = now(),
                   run_after = now() + (${delayMs}::int * interval '1 millisecond')
             WHERE id = ${job.id}::uuid AND status = 'RUNNING' AND locked_by = ${lockOwner} AND attempts = ${job.attempts}`;
          if (n === 0) return false;
          await tx.projectEvent.create({
            data: {
              projectId: job.projectId,
              jobId: job.id,
              type: EVENT.JOB_RETRY_SCHEDULED,
              message: down
                ? `${down}. ${next} (${attempt}: ${message})`
                : `${attempt} failed; retrying in ${Math.round(delayMs / 1000)}s: ${message}`,
              data: {
                attempt: job.attempts, maxAttempts: job.maxAttempts, inARow, delayMs, error: message,
                ...(down ? { serviceDown: down } : {}),
              },
            },
          });
          log.warn({ durationMs, status: 'RETRY_SCHEDULED', delayMs, err: message }, 'job failed; retry scheduled');
        } else {
          const n = await tx.job.updateMany({
            where: { id: job.id, status: 'RUNNING', lockedBy: lockOwner, attempts: job.attempts },
            data: { status: 'FAILED', error: message, completedAt, lockedAt: null, lockedBy: null },
          });
          if (n.count === 0) return recordedAlready(tx, job, 'FAILED', completedAt);
          const failed = await tx.job.findUniqueOrThrow({ where: { id: job.id } });
          await tx.projectEvent.create({
            data: {
              projectId: job.projectId,
              jobId: job.id,
              type: EVENT.JOB_FAILED,
              message: `${job.type} failed after ${job.attempts} attempt(s): ${message}`,
              data: { attempt: job.attempts, error: message, retryable: isRetryable(err) },
            },
          });
          await this.o.projects.onJobFailed(tx, failed, { abandoned: abandoned === true });
          log.error({ durationMs, status: 'FAILED', err: message }, 'job failed');
        }
        return true;
      });
      if (!changed) return false;
    } catch (dbErr) {
      log.error({ err: errorMessage(dbErr), original: message }, 'could not record job failure');
      return false;
    }
    // A worker that died left the calls it had out open. A job that is not tried again is never claimed again, so they
    // are closed here (one that is tried again has them closed when it is claimed, too).
    if (abandoned) await this.closeCalls(job.id, log);
    if (retry) {
      const queued = await this.o.db.job.findUnique({ where: { id: job.id } });
      if (queued?.status === 'QUEUED') await this.o.queue.notify(queued);
    } else {
      await this.settled(job, log);
    }
    return true;
  }

  /** Closes the calls a stopped attempt of the job left open (never throws: the ledger's note is no reason to fail a job). */
  private async closeCalls(jobId: string, log: Logger): Promise<void> {
    try {
      const closed = await closeInterruptedCalls(this.o.db, jobId);
      if (closed > 0) log.warn({ closed }, 'provider calls left open by an interrupted attempt closed: they may have been charged, and no cost is counted for them');
    } catch (err) {
      log.warn({ err: errorMessage(err) }, 'provider calls left open by an interrupted attempt could not be closed');
    }
  }

  /** The job's outcome is committed: hand it to the settle hook (never throws). */
  private async settled(job: JobClaim, log: Logger): Promise<void> {
    if (!this.o.onJobSettled) return;
    try {
      const now = await this.o.db.job.findUnique({ where: { id: job.id } });
      if (now && (now.status === 'SUCCEEDED' || now.status === 'FAILED')) await this.o.onJobSettled(now);
    } catch (err) {
      log.error({ err: errorMessage(err) }, 'job settle hook failed');
    }
  }
}

/** Why a member of an episode is stopped: its episode was cancelled, or the member itself archived (replaced, or closed with its episode). */
type Stopped = 'EPISODE_CANCELLED' | 'ARCHIVED';
const STOPPED_WORDS: Record<Stopped, string> = { EPISODE_CANCELLED: 'its episode was stopped', ARCHIVED: 'its project is archived' };
/**
 * What a render says when a try of it failed and it is not tried again, its episode or its project having been
 * stopped meanwhile (the render's page shows it). It says what happened and no more: whether the work goes on is the
 * owner's decision about the episode.
 */
export const RENDER_STOPPED_NOTE: Record<Stopped, string> = {
  EPISODE_CANCELLED: 'This render was not finished: its episode was stopped while the render was being made.',
  ARCHIVED: 'This render was not finished: its project was archived while the render was being made.',
};

/**
 * KI-970: how many tries in a row have failed since the job last got something done, this one counted: the wait for a
 * service goes by it. Counted from the job's first try, a long render that worked for hours in each of three tries
 * would wait half an hour for a blip in its fourth. A try that got something done was given back, so the job may have
 * more tries than when the one before it failed; its own fault is the first of a new row. The last failure's event
 * holds both numbers (without one, every try counts).
 */
async function failedInARow(tx: Tx, job: JobClaim): Promise<number> {
  const last = await tx.projectEvent.findFirst({
    where: { jobId: job.id, type: EVENT.JOB_RETRY_SCHEDULED },
    orderBy: { createdAt: 'desc' },
    select: { data: true },
  });
  const before = (last?.data ?? {}) as { inARow?: number; maxAttempts?: number };
  if (before.inARow === undefined || before.maxAttempts === undefined) return job.attempts;
  return job.maxAttempts > before.maxAttempts ? 1 : before.inARow + 1;
}

/** Whether this very claim wrote that outcome already: its first answer was lost with the connection (KI-970). */
async function recordedAlready(
  tx: Tx, job: JobClaim, status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED', completedAt: Date,
): Promise<boolean> {
  return !!(await tx.job.findFirst({ where: { id: job.id, status, attempts: job.attempts, completedAt } }));
}

/** Whether a project is an episode's member (story or frame) that is stopped; null for a film, or a member that goes on. */
async function stoppedMemberOf(tx: Tx, projectId: string): Promise<Stopped | null> {
  const p = await tx.project.findUnique({ where: { id: projectId }, select: { kind: true, archivedAt: true, episode: { select: { status: true } } } });
  if (!p || p.kind === 'FILM') return null;
  if (p.episode?.status === 'CANCELLED') return 'EPISODE_CANCELLED';
  return p.archivedAt ? 'ARCHIVED' : null;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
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
