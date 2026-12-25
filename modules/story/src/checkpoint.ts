import type { Prisma } from '@docengine/database';
import { writeAgain, type StageContext } from '@docengine/pipeline';
import type { z } from 'zod';
import { PROMPT_VERSION } from './prompts.ts';

/**
 * Saved progress of a story job (jobs.checkpoint): the raw output of each
 * paid model call. Everything else is recomputed from them deterministically,
 * so a retry (automatic, or a manual Retry, which inherits the checkpoint)
 * resumes after the last completed call instead of paying for it again.
 *
 * A step is reused only if every step before it was reused, and only if its
 * saved output still validates. A checkpoint written by another format or
 * prompt version is ignored.
 */
export const CHECKPOINT_VERSION = 1;

const SKIPPED = { skipped: true } as const;

interface Saved {
  version: number;
  promptVersion: string;
  job: string;
  steps: Record<string, unknown>;
  /** What an attempt left for the next one that is no step's answer (leave). */
  left?: Record<string, unknown>;
}

export class StepCheckpoint<S extends string> {
  private saved: Saved;
  private resuming = true;
  /** The write in progress (write). */
  private writing: Promise<unknown> = Promise.resolve();
  /** Steps reused from an earlier attempt (no provider calls). */
  readonly reused: S[] = [];

  constructor(
    private readonly ctx: StageContext,
    private readonly order: readonly S[],
    /** Saved progress from another prompt version is not reused (the story prompts by default). */
    private readonly promptVersion: string = PROMPT_VERSION,
  ) {
    this.saved = this.fresh();
  }

  private fresh(): Saved {
    return { version: CHECKPOINT_VERSION, promptVersion: this.promptVersion, job: this.ctx.job.type, steps: {} };
  }

  /** Load the job's saved progress. Returns false if it existed but was written by another version. */
  async load(): Promise<boolean> {
    const row = await this.ctx.db.job.findUnique({ where: { id: this.ctx.job.id }, select: { checkpoint: true } });
    const raw = row?.checkpoint as Partial<Saved> | null | undefined;
    if (!raw || typeof raw !== 'object') return true;
    if (raw.version !== CHECKPOINT_VERSION || raw.promptVersion !== this.promptVersion || raw.job !== this.ctx.job.type || typeof raw.steps !== 'object' || !raw.steps) {
      return false;
    }
    this.saved = raw as Saved;
    return true;
  }

  /** Reuse the saved output of `step`, or compute it and save it. */
  async step<T>(step: S, schema: z.ZodType<T>, compute: () => Promise<T>): Promise<T> {
    if (this.resuming && step in this.saved.steps) {
      const parsed = schema.safeParse(this.saved.steps[step]);
      if (parsed.success) {
        this.reused.push(step);
        return parsed.data;
      }
    }
    this.resuming = false;
    const value = await compute();
    // A job being stopped (a deploy) saves nothing it worked out while stopping. A model call the stop cut short can
    // come back as a stand-in ("the call failed: carried on without it"); saved, the job's next run would take that
    // stand-in for the step's real answer and never ask again. Thrown instead, the next run works the step out again.
    // (A context with no signal is a test's: it never stops.)
    (this.ctx.signal as AbortSignal | undefined)?.throwIfAborted();
    await this.save(step, value);
    return value;
  }

  /**
   * Of these consecutive steps, those `step` would compute now rather than reuse: every one from the first that is not
   * saved or no longer validates. Changes nothing; lets a caller ask for them all ahead (in one batch) before stepping.
   */
  toCompute(steps: readonly { step: S; schema: z.ZodType<unknown> }[]): S[] {
    let reusing = this.resuming;
    const out: S[] = [];
    for (const { step, schema } of steps) {
      if (reusing && step in this.saved.steps && schema.safeParse(this.saved.steps[step]).success) continue;
      reusing = false;
      out.push(step);
    }
    return out;
  }

  /**
   * Whether `step` is saved by the attempt being carried on. Read only: nothing is computed, saved or dropped (a render
   * asks it of a step added after a job began, so that job is never asked the new step: STAGEKEEP-1, KI-896).
   */
  has(step: S): boolean {
    return this.resuming && step in this.saved.steps;
  }

  /** Record that a step was not needed this time, so later steps can still be reused. */
  async skip(step: S): Promise<void> {
    const prior = this.saved.steps[step];
    if (this.resuming && prior && typeof prior === 'object' && 'skipped' in prior) return;
    this.resuming = false;
    await this.save(step, SKIPPED);
  }

  /**
   * Keeps something for the job's next attempt that is no step's answer: the answers the look judge gave before its
   * service went down, the pictures no service makes (KI-969). It stands beside the steps, and stays when one is saved.
   * `done` false: it is no work done (what was not made, what may have been charged), so the row does not say that the
   * job saved where it is, and the attempt gets no try back for it (KI-970, giveTryBack).
   */
  async leave(name: string, value: unknown, { done = true }: { done?: boolean } = {}): Promise<void> {
    this.saved = { ...this.saved, left: { ...this.saved.left, [name]: value } };
    await this.write(done);
  }

  /** What was left under `name`, in this attempt or one before it; null: nothing, or it no longer validates. */
  left<T>(name: string, schema: z.ZodType<T>): T | null {
    const parsed = schema.safeParse(this.saved.left?.[name]);
    return parsed.success ? parsed.data : null;
  }

  async clear(): Promise<void> {
    await this.ctx.db.$executeRaw`UPDATE jobs SET checkpoint = NULL WHERE id = ${this.ctx.job.id}::uuid`;
  }

  /** Save a step; later steps are dropped (they were derived from the previous value). */
  private async save(step: S, value: unknown): Promise<void> {
    const index = this.order.indexOf(step);
    const steps: Record<string, unknown> = {};
    for (const earlier of this.order.slice(0, index)) if (earlier in this.saved.steps) steps[earlier] = this.saved.steps[earlier];
    steps[step] = value;
    this.saved = { ...this.fresh(), steps, ...(this.saved.left ? { left: this.saved.left } : {}) };
    await this.write();
  }

  /**
   * Writes everything kept so far, one write at a time: two at once could land in the other order. It is paid work, so
   * a database that is away is waited for (KI-970).
   */
  private write(done = true): Promise<void> {
    const { db, job, signal } = this.ctx;
    const write = this.writing.then(() =>
      writeAgain(
        async () => {
          const checkpoint = this.saved as unknown as Prisma.InputJsonValue;
          if (done) await db.job.update({ where: { id: job.id }, data: { checkpoint } });
          else {
            const text = JSON.stringify(checkpoint);
            await db.$executeRaw`UPDATE jobs SET checkpoint = ${text}::jsonb WHERE id = ${job.id}::uuid`;
          }
        },
        { signal },
      ));
    this.writing = write.catch(() => undefined);
    return write;
  }
}
