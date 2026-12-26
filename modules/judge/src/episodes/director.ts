import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { EPISODE_ESCALATED, EPISODE_LOOPS, type EpisodeStatus } from '@docengine/core';
import { ConflictError, silentLogger, type Logger } from '@docengine/pipeline';
import { EpisodeBudgetUnreadableError } from './budget.ts';
import { DirectorCtx, type Applied, type Decision, type DirectorDeps, type EpisodeSnapshot, type HoldSpec } from './director-ctx.ts';
import { pendingGuardRows, writeLedger } from './ledger.ts';
import { answeredByFacts, namingReplacement } from './steps/commissioning.ts';
import { firstScriptAnswered, firstWatchAnswered } from './steps/first-story.ts';
import { frameStepAnswered } from './steps/frame-l0.ts';
import { frameFactsAnswered } from './steps/producing.ts';
import { DIRECTOR_STUCK_AFTER, memberEscalationAnswered, memberEscalationHold, namesAnswered, namesHold, rewoundStoryHold, stuckHold, unreadableBudgetHold } from './steps/common.ts';
import { CLOSED_STATUSES, HANDLERS, type AnyHandler } from './steps/index.ts';

/**
 * The EpisodeDirector (docs/design/ANTHOLOGY_EPISODES.md §1.8): the one process that moves an anthology episode from
 * status to status. It never remembers anything between looks: each look reads the episode as it is stored (a
 * snapshot), asks the status's handler (steps/index.ts HANDLERS) for one decision, and carries it out — a wait, a
 * status change (with its EPISODE_STATUS_CHANGED event), a hold for the owner (an escalation; the status never
 * changes), or one action of the handler's own, applied in a transaction that re-checks what it decided on.
 *
 * One advancer per episode across processes: the episode's lease (episodes.lease_owner / lease_until,
 * EPISODE_LOOPS.leaseSec), claimed with a conditional UPDATE, renewed before each action, released when the advance is
 * done. A Director that cannot claim it marks it (its end moves a millisecond on) and returns at once (LEASED); the
 * holder sees the mark when it renews or releases and looks once more, so a nudge is never lost to a busy lease. An
 * advance takes at most EPISODE_LOOPS.directorActions actions; with more to do (or a mark still pending at that bound)
 * it looks again on its own a few seconds later, and the sweep goes on from there in any case.
 *
 * Every look writes the ledger rows of the pitch's guard drops first (idempotent), whatever the status and even while
 * the episode is held (a weak pitch's hold waits for Gate 1). A held episode is otherwise left alone until the owner
 * clears the hold (EpisodeService.resume), which nudges it, or until the facts answer it (a commission the Judge did
 * not decide, whose research a person then approved on the story's project: answeredByFacts; a story escalated by its
 * Autopilot that has moved on since: memberEscalationAnswered; at L0, the frame moved on from the step its hold asked
 * the owner for: frameStepAnswered), which the Director clears itself. Before the status's
 * handler, every look of an open episode holds it for a finished story rewound by hand on its own project
 * (rewoundStoryHold), and, while its stories and frame are made, for a story or the frame its Autopilot escalated to a
 * person (memberEscalationHold). A step that ends in the same error on DIRECTOR_STUCK_AFTER sweeps in a
 * row holds the episode (job-failed, stuck) instead of being tried for ever.
 *
 * The sweep (start(), every DIRECTOR_SWEEP_MS) advances every episode that is not closed, not held (but for a hold for
 * names, or an L0 frame hold, which nothing else may tell the Director is answered), and whose lease is free, and every rejected or cancelled episode with a member project still to archive: at most SWEEP_LIMIT a sweep,
 * in id order, each sweep going on after the last one it reached (so every open episode is reached, however many).
 * It runs only where the job runner runs (a worker, or the API with WORKER_ENABLED), behind EPISODES_ENABLED.
 */

/** How often the sweep runs (ms). */
export const DIRECTOR_SWEEP_MS = 60_000;
/** An advance that used up its actions with more to do, or was marked at its bound, looks again on its own this much later (ms). */
export const DIRECTOR_AGAIN_MS = 5_000;
/** Passes of one lease (a mark seen at its release is owed a pass), within the advance's actions. */
const MAX_PASSES = 3;
/** Episodes one sweep advances at most (in id order; the next sweep goes on after the last). */
const SWEEP_LIMIT = 100;
/** Where the episode's stories and frame are made: a member's Autopilot escalation holds the episode (memberEscalationHold). */
const SURFACES_MEMBER_ESCALATIONS: readonly EpisodeStatus[] = ['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING', 'PRODUCING', 'ASSEMBLING', 'QA'];

export interface EpisodeDirectorDeps extends DirectorDeps {
  /** The sweep's interval (ms; DIRECTOR_SWEEP_MS by default). */
  sweepIntervalMs?: number;
  /** How the lease names this process (a fresh one by default; tests name two Directors). */
  owner?: string;
  /** Episodes one sweep advances at most (SWEEP_LIMIT by default; tests set fewer). */
  sweepLimit?: number;
  /** A status's handler in place of the dispatch table's (tests only: a handler that renews the lease, or fails). */
  handlers?: Partial<Record<EpisodeStatus, AnyHandler>>;
}

/**
 * What came of an advance: ADVANCED (this Director looked and acted or waits), LEASED (another Director holds the
 * episode: it was told by the mark), HELD (the episode waits for its owner), GONE (no such episode).
 */
export type DirectorOutcome = 'ADVANCED' | 'LEASED' | 'HELD' | 'GONE';

export interface AdvanceResult {
  outcome: DirectorOutcome;
  /** Actions taken (status changes, escalations and the handlers' own). */
  actions: number;
  /** The episode's status when it stopped (null: not read). */
  status: EpisodeStatus | null;
  /** Why it stopped: what it waits on, the hold, or the error (null: it used up its actions). */
  waiting: string | null;
}

type Pass = AdvanceResult & { lost?: boolean };

export class EpisodeDirector {
  readonly owner: string;
  private readonly logger: Logger;
  private readonly running = new Map<string, Promise<AdvanceResult>>();
  /** Episodes nudged in this process while an advance of theirs ran: it advances once more. */
  private readonly again = new Set<string>();
  /** The end of each lease this Director holds, as it last set it (epoch ms): any other value is a mark. */
  private readonly leases = new Map<string, string>();
  /** One look owed later per episode (DIRECTOR_AGAIN_MS), until stop(). */
  private readonly later = new Map<string, ReturnType<typeof setTimeout>>();
  /** The same error that ended each of an episode's last advances, and how many in a row (DIRECTOR_STUCK_AFTER). */
  private readonly failing = new Map<string, { error: string; times: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping: Promise<number> | null = null;
  /** The last episode the previous sweep reached, when it stopped at its limit (null: the next sweep starts over). */
  private sweepAfter: string | null = null;
  private stopped = false;

  constructor(private readonly deps: EpisodeDirectorDeps) {
    this.owner = deps.owner ?? `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
    this.logger = (deps.logger ?? silentLogger).child({ component: 'director' });
  }

  /** Tells the Director to look at the episode (fire-and-forget; debounced: a nudge while it advances makes it look once more). */
  nudge(episodeId: string): void {
    if (this.stopped) return;
    void this.advance(episodeId, 'nudge');
  }

  /**
   * Advances the episode (never throws). One advance per episode at a time in this process: a call while one runs
   * makes it advance once more when it is done, and answers with that run's result.
   */
  advance(episodeId: string, trigger = 'nudge'): Promise<AdvanceResult> {
    const current = this.running.get(episodeId);
    if (current) {
      this.again.add(episodeId);
      return current;
    }
    const run = this.run(episodeId, trigger).finally(() => {
      this.running.delete(episodeId);
      this.leases.delete(episodeId);
    });
    this.running.set(episodeId, run);
    return run;
  }

  /**
   * Advances every episode that is due (open and not held, its lease free; or closed with members to archive), at most
   * sweepLimit, in id order after the last one the previous sweep reached; returns how many it advanced. One sweep at a
   * time.
   */
  sweep(): Promise<number> {
    if (this.sweeping) return this.sweeping;
    const run = (async () => {
      const limit = this.deps.sweepLimit ?? SWEEP_LIMIT;
      const after = this.sweepAfter;
      const due = await this.deps.db.$queryRaw<{ id: string }[]>`
        SELECT e.id::text AS id FROM episodes e
         WHERE (e.lease_until IS NULL OR e.lease_until < now())
           AND (${after}::uuid IS NULL OR e.id > ${after}::uuid)
           AND ((e.status::text NOT IN ('DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED') AND e.hold_reason IS NULL)
                -- Held for names the pronunciation pass left: the owner decides them on a voice page, which tells no
                -- one, so the sweep looks for the answer itself (namesAnswered; PILOT-DRY). So for an L0 frame hold
                -- (L0-FRAME, KI-640): the owner's step on the frame's page answers it (frameStepAnswered). And for the
                -- frame's failed step or rejected script (KI-937): trying it again there answers it (frameFactsAnswered).
                OR (e.status::text NOT IN ('DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED') AND e.hold_reason IS NOT NULL AND EXISTS (
                      SELECT 1 FROM project_events ev WHERE ev.project_id = e.frame_project_id AND ev.type = ${EPISODE_ESCALATED}
                         AND ev.created_at = e.held_at
                         AND (ev.data->>'code' = 'names' OR ev.data->>'kind' = 'frame' OR ev.data->>'key' LIKE 'frame-failed:%'
                              OR ev.data->>'key' LIKE 'frame-retry-refused:%' OR ev.data->>'key' LIKE 'frame-script-rejected:%')))
                OR (e.status::text IN ('REJECTED', 'CANCELLED') AND EXISTS (
                      SELECT 1 FROM projects p WHERE p.episode_id = e.id AND p.archived_at IS NULL
                         AND NOT EXISTS (SELECT 1 FROM catalogue_stories c WHERE c.project_id = p.id))))
         ORDER BY e.id ASC
         LIMIT ${limit}`;
      this.sweepAfter = due.length < limit ? null : due.at(-1)!.id;
      let advanced = 0;
      for (const { id } of due) {
        if (this.stopped) break;
        const r = await this.advance(id, 'sweep');
        if (r.outcome !== 'LEASED' && r.outcome !== 'GONE') advanced++;
      }
      return advanced;
    })()
      .catch((err: unknown) => {
        this.logger.error({ err: err instanceof Error ? err.message : String(err) }, 'the episode sweep failed');
        return 0;
      })
      .finally(() => {
        this.sweeping = null;
      });
    this.sweeping = run;
    return run;
  }

  /** Starts the sweep (where the job runner runs): one now, then every sweepIntervalMs. */
  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => void this.sweep(), this.deps.sweepIntervalMs ?? DIRECTOR_SWEEP_MS);
    this.timer.unref?.();
    void this.sweep();
  }

  /** Stops the sweep and the looks owed for later; advances already running finish (settled() waits for them). */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const t of this.later.values()) clearTimeout(t);
    this.later.clear();
  }

  /** Whether the sweep timer runs. */
  get sweepRunning(): boolean {
    return this.timer !== null;
  }

  /** Resolves once no advance and no sweep is running (tests, shutdown). */
  async settled(): Promise<void> {
    while (this.running.size || this.sweeping) await Promise.allSettled([...this.running.values(), ...(this.sweeping ? [this.sweeping] : [])]);
  }

  // ── One advance ────────────────────────────────────────────────────────────

  private async run(episodeId: string, trigger: string): Promise<AdvanceResult> {
    let result: AdvanceResult = { outcome: 'LEASED', actions: 0, status: null, waiting: 'another Director holds the episode' };
    try {
      do {
        this.again.delete(episodeId);
        // Another Director holds it: it was told (the mark), and looks again before it lets go.
        if (!(await this.claim(episodeId))) return result;
        try {
          let actions = 0;
          for (let pass = 1; ; pass++) {
            const p = await this.pass(episodeId, trigger, EPISODE_LOOPS.directorActions - actions);
            actions += p.actions;
            result = { outcome: p.outcome, actions, status: p.status, waiting: p.waiting };
            if (p.lost || p.outcome === 'GONE') break;
            // Nobody marked the lease since it was last renewed: done. Marked: a nudge elsewhere is owed a look.
            if (await this.release(episodeId)) {
              if (p.waiting === null) this.lookAgainLater(episodeId, 'its actions were used up with more to do');
              break;
            }
            if (actions >= EPISODE_LOOPS.directorActions || pass >= MAX_PASSES) {
              this.lookAgainLater(episodeId, 'it was nudged elsewhere at the bound of its actions');
              break;
            }
            if (!(await this.renew(episodeId))) break;
          }
        } finally {
          await this.letGo(episodeId).catch((err: unknown) => this.logger.error({ episodeId, err: err instanceof Error ? err.message : String(err) }, "the episode's lease could not be released: it expires on its own"));
        }
      } while (this.again.has(episodeId));
    } catch (err) {
      this.logger.error({ episodeId, trigger, err: err instanceof Error ? err.message : String(err) }, 'the Director failed');
      result = { ...result, outcome: result.outcome === 'LEASED' ? 'ADVANCED' : result.outcome, waiting: `failed: ${err instanceof Error ? err.message : String(err)}` };
    }
    return this.countFailure(episodeId, trigger, result);
  }

  /**
   * Counts the sweeps whose advance of an episode ends in the same error (thrown, or refused: a ConflictError) in a
   * row. At DIRECTOR_STUCK_AFTER the episode is held for its owner (stuckHold) instead of being tried at every sweep for
   * ever. An advance that ends otherwise, whatever started it, resets the count; a nudge's failure, or another
   * Director's advance (LEASED), neither counts nor resets it (a burst of nudges is not a stuck step). The count is this
   * process's own.
   */
  private async countFailure(episodeId: string, trigger: string, r: AdvanceResult): Promise<AdvanceResult> {
    if (r.outcome === 'LEASED') return r;
    const error = r.waiting !== null && /^(failed|refused): /.test(r.waiting) ? r.waiting : null;
    if (!error) {
      this.failing.delete(episodeId);
      return r;
    }
    if (trigger !== 'sweep') return r;
    const prev = this.failing.get(episodeId);
    const times = prev?.error === error ? prev.times + 1 : 1;
    this.failing.set(episodeId, { error, times });
    if (times < DIRECTOR_STUCK_AFTER) return r;
    try {
      const status = r.status ?? (await this.deps.db.episode.findUnique({ where: { id: episodeId }, select: { status: true } }))?.status;
      if (!status) return r;
      const hold = stuckHold(status, error, times);
      // Under the episode's row lock, and only if it is not held and its status is still this one (escalate).
      if (!(await new DirectorCtx(this.deps, episodeId, async () => false).escalate(hold, status))) return r;
      this.failing.delete(episodeId);
      return { ...r, outcome: 'HELD', actions: r.actions + 1, status, waiting: hold.message };
    } catch (err) {
      this.logger.error({ episodeId, err: err instanceof Error ? err.message : String(err) }, 'the Director could not hold an episode whose step keeps failing');
      return r;
    }
  }

  /** Looks and acts until a look waits, the episode is held, or `budget` actions are taken. */
  private async pass(episodeId: string, trigger: string, budget: number): Promise<Pass> {
    // A handler renews before a paid call inside its apply, after this pass's snapshot: a mark left since is kept.
    const ctx = new DirectorCtx(this.deps, episodeId, () => this.renewKeepingMark(episodeId));
    let actions = 0;
    let status: EpisodeStatus | null = null;
    for (;;) {
      if (!(await this.renew(episodeId))) return { outcome: 'LEASED', actions, status, waiting: 'the lease was lost to another Director', lost: true };
      const snap = await ctx.snapshot();
      if (!snap) return { outcome: 'GONE', actions, status, waiting: 'the episode cannot be found' };
      status = snap.episode.status;
      const guard = pendingGuardRows(snap);
      if (guard.length) {
        const written = await writeLedger(this.deps.db, guard);
        if (written) this.logger.info({ episodeId, rows: written }, "the Director wrote the ledger rows of the pitch's guard drops");
      }
      if (snap.episode.holdReason !== null) {
        // A hold the facts answered since (a person decided the story on its project) is cleared, and the look goes on.
        const answered = answeredByFacts(snap) ?? memberEscalationAnswered(snap) ?? namesAnswered(snap) ?? firstWatchAnswered(snap) ?? firstScriptAnswered(snap) ?? frameStepAnswered(snap) ?? frameFactsAnswered(snap);
        if (answered && actions < budget && (await ctx.clearAnsweredHold(answered))) {
          actions++;
          // What waited on the hold (a narration for its names) is looked at again by its Autopilot.
          this.nudgeOpenMembers(ctx, snap, `a hold was answered: ${answered.why}`);
          continue;
        }
        return { outcome: 'HELD', actions, status, waiting: snap.episode.holdReason };
      }
      if (actions >= budget) return { outcome: 'ADVANCED', actions, status, waiting: null };

      const handler = this.deps.handlers?.[status] ?? HANDLERS[status];
      let decision: Decision<unknown>;
      let applied: Applied | null = null;
      try {
        // A finished story rewound by hand on its own project: the owner sees it, whatever the status's handler does.
        const rewound = isClosed(status) ? null : rewoundStoryHold(snap);
        // A story (or the frame) its Autopilot escalated to a person: the owner is told, whatever the status's handler waits for.
        const escalated = rewound ?? (SURFACES_MEMBER_ESCALATIONS.includes(status) ? (memberEscalationHold(snap) ?? namesHold(snap)) : null);
        if (escalated) decision = { kind: 'hold', hold: namingReplacement(snap, escalated) };
        else {
          const extra = handler.load ? await handler.load(ctx, snap) : undefined;
          decision = handler.decide(snap, extra);
          this.logger.debug({ episodeId, trigger, status, decision: decision.kind, why: 'why' in decision ? decision.why : undefined }, 'the Director decided');
          if (decision.kind === 'act') {
            if (!handler.apply) throw new Error(`The ${status} handler decided an action and has no apply`);
            applied = await handler.apply(ctx, snap, decision.action, extra);
          }
        }
      } catch (err) {
        if (err instanceof EpisodeBudgetUnreadableError) {
          decision = { kind: 'hold', hold: unreadableBudgetHold(err.message) };
        } else if (err instanceof ConflictError) {
          // Refused by a precondition that moved between the decision and its transaction: the next look decides again.
          this.logger.warn({ episodeId, status, err: err.message }, 'the Director was refused: it looks again at its next nudge');
          return { outcome: 'ADVANCED', actions, status, waiting: `refused: ${err.message}` };
        } else throw err;
      }

      if (decision.kind === 'wait') return { outcome: 'ADVANCED', actions, status, waiting: decision.why };
      if (decision.kind === 'status') {
        const moved = await ctx.setStatus(status, decision.to, decision.reason);
        actions++;
        if (moved) this.nudgeOpenMembers(ctx, snap, `the episode is ${decision.to.toLowerCase()}`);
        continue;
      }
      const hold = decision.kind === 'hold' ? decision.hold : applied && typeof applied === 'object' && 'hold' in applied ? applied.hold : null;
      if (hold) return this.hold(ctx, hold, status, actions);
      if (applied === 'did') {
        actions++;
        continue;
      }
      return { outcome: 'ADVANCED', actions, status, waiting: applied && typeof applied === 'object' && 'wait' in applied ? applied.wait : null };
    }
  }

  private async hold(ctx: DirectorCtx, hold: HoldSpec, status: EpisodeStatus, actions: number): Promise<Pass> {
    const escalated = await ctx.escalate(hold, status);
    if (escalated) return { outcome: 'HELD', actions: actions + 1, status, waiting: hold.message };
    // Held meanwhile, moved on, or this very hold was escalated since the owner last cleared one: nothing more now.
    return { outcome: 'ADVANCED', actions, status, waiting: `the owner was told already: ${hold.message}` };
  }

  /** After a status change: the Autopilot of every open member looks again (what it may start depends on the status). */
  private nudgeOpenMembers(ctx: DirectorCtx, snap: EpisodeSnapshot, why: string): void {
    const open = [...(snap.frame.archived ? [] : [snap.episode.frameProjectId]), ...snap.members.filter((m) => !m.archived).map((m) => m.projectId)];
    ctx.nudgeMembers(open, why);
  }

  /** One advance of the episode DIRECTOR_AGAIN_MS from now (at most one pending per episode; none after stop()). */
  private lookAgainLater(episodeId: string, why: string): void {
    if (this.stopped || this.later.has(episodeId)) return;
    const timer = setTimeout(() => {
      this.later.delete(episodeId);
      if (!this.stopped) void this.advance(episodeId, `again: ${why}`);
    }, DIRECTOR_AGAIN_MS);
    timer.unref?.();
    this.later.set(episodeId, timer);
    this.logger.debug({ episodeId, why, inMs: DIRECTOR_AGAIN_MS }, 'the Director looks at the episode again shortly');
  }

  // ── The lease ──────────────────────────────────────────────────────────────

  /**
   * Claims the episode's lease (false: another Director holds it, or the episode does not exist). A lease another
   * Director holds is marked: its end moves a millisecond on, which the holder sees when it renews or releases.
   */
  private async claim(episodeId: string): Promise<boolean> {
    const { db } = this.deps;
    for (let tries = 0; tries < 3; tries++) {
      const rows = await db.$queryRaw<{ until: bigint }[]>`
        UPDATE episodes SET lease_owner = ${this.owner}, lease_until = now() + ${EPISODE_LOOPS.leaseSec}::int * interval '1 second'
         WHERE id = ${episodeId}::uuid AND (lease_until IS NULL OR lease_until < now() OR lease_owner = ${this.owner})
         RETURNING (extract(epoch from lease_until) * 1000)::bigint AS until`;
      if (rows[0]) {
        this.leases.set(episodeId, String(rows[0].until));
        return true;
      }
      const marked = await db.$executeRaw`
        UPDATE episodes SET lease_until = lease_until + interval '1 millisecond'
         WHERE id = ${episodeId}::uuid AND lease_until >= now() AND lease_owner IS DISTINCT FROM ${this.owner}`;
      if (marked > 0) return false;
      // Neither: the episode does not exist, or the holder let go between the two statements (claimed on the next try).
      const exists = await db.episode.findUnique({ where: { id: episodeId }, select: { id: true } });
      if (!exists) return false;
    }
    return false;
  }

  /** Renews the lease (false: it was lost). A lease whose end is not the one this Director set was marked: that is absorbed by the look that follows. */
  private async renew(episodeId: string): Promise<boolean> {
    const rows = await this.deps.db.$queryRaw<{ until: bigint }[]>`
      UPDATE episodes SET lease_until = now() + ${EPISODE_LOOPS.leaseSec}::int * interval '1 second'
       WHERE id = ${episodeId}::uuid AND lease_owner = ${this.owner}
       RETURNING (extract(epoch from lease_until) * 1000)::bigint AS until`;
    const row = rows[0];
    if (!row) return false;
    this.leases.set(episodeId, String(row.until));
    return true;
  }

  /**
   * Renews the lease before a paid call inside an apply (ctx.renewLease; false: it was lost). Unlike renew, which runs
   * before a snapshot, it keeps a mark another Director left since this one last set the lease: the new end is one
   * millisecond past the end stored as this Director's, so the release fails and another pass looks at what the
   * nudge was for, instead of the mark being lost to a renewal after the snapshot.
   */
  private async renewKeepingMark(episodeId: string): Promise<boolean> {
    const mine = this.leases.get(episodeId);
    if (mine === undefined) return this.renew(episodeId);
    const rows = await this.deps.db.$queryRaw<{ until: bigint; marked: boolean }[]>`
      WITH held AS (
        SELECT (extract(epoch from lease_until) * 1000)::bigint AS was FROM episodes
         WHERE id = ${episodeId}::uuid AND lease_owner = ${this.owner} FOR UPDATE)
      UPDATE episodes e
         SET lease_until = now() + ${EPISODE_LOOPS.leaseSec}::int * interval '1 second'
                         + CASE WHEN held.was IS DISTINCT FROM ${BigInt(mine)} THEN interval '1 millisecond' ELSE interval '0' END
        FROM held
       WHERE e.id = ${episodeId}::uuid AND e.lease_owner = ${this.owner}
       RETURNING (extract(epoch from e.lease_until) * 1000)::bigint AS until, held.was IS DISTINCT FROM ${BigInt(mine)} AS marked`;
    const row = rows[0];
    if (!row) return false;
    this.leases.set(episodeId, String(row.marked ? BigInt(row.until) - 1n : BigInt(row.until)));
    return true;
  }

  /** Releases the lease as this Director last set it (false: it was marked since, or is not this one's any more). */
  private async release(episodeId: string): Promise<boolean> {
    const mine = this.leases.get(episodeId);
    if (mine === undefined) return false;
    const released = await this.deps.db.$executeRaw`
      UPDATE episodes SET lease_owner = NULL, lease_until = NULL
       WHERE id = ${episodeId}::uuid AND lease_owner = ${this.owner} AND (extract(epoch from lease_until) * 1000)::bigint = ${BigInt(mine)}`;
    if (released > 0) this.leases.delete(episodeId);
    return released > 0;
  }

  /** Releases the lease whatever its end (the last thing an advance does; nothing when released or lost already). */
  private async letGo(episodeId: string): Promise<void> {
    await this.deps.db.$executeRaw`UPDATE episodes SET lease_owner = NULL, lease_until = NULL WHERE id = ${episodeId}::uuid AND lease_owner = ${this.owner}`;
    this.leases.delete(episodeId);
  }
}

/** Whether an episode is closed for the Director (nothing more is made; a closed episode's members are archived first). */
export const isClosed = (status: EpisodeStatus) => CLOSED_STATUSES.includes(status);
