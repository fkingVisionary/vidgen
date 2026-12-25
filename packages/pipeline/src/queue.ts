import { Prisma, type Database, type Job, type Tx } from '@docengine/database';

export type WorkerLane = 'all' | 'production' | 'preview';

// Matches isSampleInput in @docengine/animation. Sound previews, episode
// frames and storyboard renders stay in production. IS TRUE handles SQL NULL.
const SAMPLE = Prisma.sql`(j.type = 'ANIMATION_RENDER' AND jsonb_typeof(j.input) = 'object' AND j.input ? 'sample') IS TRUE`;
const laneFilter = {
  all: Prisma.empty,
  production: Prisma.sql`AND NOT (${SAMPLE})`,
  preview: Prisma.sql`AND ${SAMPLE}`,
};

/** Across a studio's private database. No project or channel details are fetched. */
export async function sampleInProgress(db: Tx, includeQueued: boolean): Promise<boolean> {
  const [row] = await db.$queryRaw<{ busy: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM jobs j
      WHERE ${includeQueued ? Prisma.sql`j.status IN ('RUNNING','QUEUED')` : Prisma.sql`j.status = 'RUNNING'`}
      AND ${SAMPLE}) AS busy`;
  return row!.busy;
}

/** The claim as observed in a single scan, without a job's inputs, results or potentially large checkpoint. */
export type JobClaim = Pick<Job, 'id' | 'type' | 'projectId' | 'attempts' | 'maxAttempts' | 'lockedAt' | 'lockedBy'>;

/**
 * How queued jobs reach workers. The `jobs` table is always the source of
 * truth for job state; a queue is only the transport.
 *
 * V1: PostgresJobQueue — workers poll the table (no extra infrastructure).
 * Later: a BullMQ/Redis queue can implement the same interface: `notify`
 * pushes the job id to Redis and `claim` takes ids from it, then claims the
 * row by id. The runner, handlers and API do not change.
 */
export interface JobQueue {
  readonly name: string;
  /** A job row was committed as QUEUED (new, or rescheduled for retry). */
  notify(job: Job): Promise<void>;
  /**
   * Atomically claim the next runnable job: QUEUED → RUNNING, attempts + 1, locked by `workerId`. Never a job of a
   * project whose channel is not ACTIVE (paused or archived): it waits, QUEUED, until the channel is active again.
   */
  claim(workerId: string): Promise<Job | null>;
  /** False means that this attempt no longer owns the job. */
  heartbeat(jobId: string, workerId: string, attempt: number): Promise<boolean>;
  /** RUNNING jobs whose worker stopped heart-beating for longer than `lockTimeoutMs`. */
  findAbandoned(lockTimeoutMs: number): Promise<JobClaim[]>;
}

export class PostgresJobQueue implements JobQueue {
  readonly name: string;

  constructor(private readonly db: Database, private readonly lane: WorkerLane = 'all') {
    this.name = lane === 'all' ? 'postgres' : 'postgres:' + lane;
  }

  async notify(): Promise<void> {
    // Polling transport: workers will find the row.
  }

  async claim(workerId: string): Promise<Job | null> {
    if (this.lane !== 'preview') return this.claimNext(this.db, workerId);
    // A rolling deploy can have multiple preview replicas. Serialise only
    // their short claims, never their renders. A fresh snapshot after the
    // lock sees a preceding claim, including a retried or requeued sample.
    return this.db.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended('docengine:preview-claim', 0)) AS acquired`;
      if (!lock?.acquired || await sampleInProgress(tx, false)) return null;
      return this.claimNext(tx, workerId);
    }, { isolationLevel: 'ReadCommitted' });
  }

  private async claimNext(db: Tx, workerId: string): Promise<Job | null> {
    // SKIP LOCKED lets any number of workers poll concurrently without ever
    // claiming the same job twice. Times use the database clock throughout.
    // A job of a project whose channel is paused or archived is not claimed:
    // it stays QUEUED, and is claimed as normal once the channel is active
    // again. A project in no channel is held by nothing.
    const rows = await db.$queryRaw<{ id: string; attempts: number }[]>`
      UPDATE jobs
         SET status = 'RUNNING',
             attempts = attempts + 1,
             locked_at = now(),
             locked_by = ${workerId},
             started_at = now(),
             updated_at = now()
       WHERE id = (
         SELECT j.id FROM jobs j
          WHERE j.status = 'QUEUED' AND j.run_after <= now()
            ${laneFilter[this.lane]}
            AND NOT EXISTS (
              SELECT 1 FROM projects p JOIN channels c ON c.id = p.channel_id
               WHERE p.id = j.project_id AND c.status <> 'ACTIVE'
            )
          ORDER BY j.run_after, j.created_at
          FOR UPDATE OF j SKIP LOCKED
          LIMIT 1
       )
      RETURNING id, attempts`;
    const claim = rows[0];
    return claim ? db.job.findFirst({ where: { ...claim, status: 'RUNNING', lockedBy: workerId } }) : null;
  }

  async heartbeat(jobId: string, workerId: string, attempt: number): Promise<boolean> {
    const changed = await this.db.$executeRaw`
      UPDATE jobs SET locked_at = now()
       WHERE id = ${jobId}::uuid AND status = 'RUNNING' AND locked_by = ${workerId} AND attempts = ${attempt}`;
    return changed === 1;
  }

  async findAbandoned(lockTimeoutMs: number): Promise<JobClaim[]> {
    return this.db.$queryRaw<JobClaim[]>`
      SELECT id, type::text AS type, project_id AS "projectId", attempts, max_attempts AS "maxAttempts",
             locked_at AS "lockedAt", locked_by AS "lockedBy" FROM jobs j
       WHERE status = 'RUNNING'
         ${laneFilter[this.lane]}
         AND locked_at < now() - (${Math.round(lockTimeoutMs)}::int * interval '1 millisecond')`;
  }
}

/**
 * KI-970: gives a running attempt its try back when it got something done: one more try in all than the job had when
 * it was claimed (`triesAtClaim`), if the attempt has run for `afterMs` and, since it began, it saved where it is, or
 * it stored a finished part of its work (`partSaved`, which only the attempt itself can tell). True when the job has
 * that one more (asked again, it gives no second one).
 *
 * A call that was paid for is no such thing by itself. A picture painted again whose check never came is thrown away:
 * counted, each of eight tries paid for one more of it, each after three quarters of an hour's wait for the check.
 *
 * `attempts` is never lowered instead: it is what keeps an earlier worker from writing over a later one's job.
 * updated_at is left as it is: it says when the job last saved where it is (claiming sets it, a heartbeat does not).
 */
export async function giveTryBack(
  db: Tx, claim: Pick<JobClaim, 'id' | 'attempts' | 'lockedBy'>, triesAtClaim: number, afterMs: number,
  partSaved = false,
): Promise<boolean> {
  const changed = await db.$executeRaw`
    UPDATE jobs j SET max_attempts = ${triesAtClaim + 1}::int
     WHERE j.id = ${claim.id}::uuid AND j.status = 'RUNNING'
       AND j.locked_by = ${claim.lockedBy} AND j.attempts = ${claim.attempts}
       AND j.max_attempts <= ${triesAtClaim + 1}::int
       AND j.started_at <= now() - (${Math.round(afterMs)}::int * interval '1 millisecond')
       AND (${partSaved}::boolean
         OR (j.checkpoint IS NOT NULL AND j.updated_at > j.started_at))`;
  return changed === 1;
}
