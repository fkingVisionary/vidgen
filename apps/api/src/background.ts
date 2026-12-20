import { randomUUID } from 'node:crypto';
import type { Database } from '@docengine/database';
import { DIRECTOR_SWEEP_MS } from '@docengine/judge';
import type { AppContainer } from './container.ts';
import { HEARTBEAT_MS, mediaTarget, publicRehearsal, SCHEDULER_LEASE_MS } from './studio-availability.ts';

export { SCHEDULER_LEASE_MS };
const DAY_MS = 86_400_000;

interface Task {
  name: string;
  due: number;
  every: number;
  run: (now: number) => Promise<unknown>;
}

/**
 * The queue has one runner per worker process. Only periodic work needs a
 * leader. A short transaction serialises elections across replicas, including
 * overlapping deployments. No pooled connection is held between pulses or
 * while a publication, pitch, reconciliation or Director sweep runs.
 */
export async function renewScheduler(db: Database, worker: string, scheduler: string, startedAt: Date, mediaTarget: string | null = null): Promise<Date | null> {
  return db.$transaction(async (tx) => {
    // Read the clock after taking the lock. The following SELECT gets a fresh
    // snapshot of the previous holder's commit under READ COMMITTED.
    const [row] = await tx.$queryRaw<{ at: Date }[]>`
      SELECT clock_timestamp() AS at
      FROM pg_advisory_xact_lock(hashtextextended('vidgen:studio-scheduler', 0))`;
    if (!row) throw new Error('No database timestamp for the scheduler heartbeat');
    const seenAt = row.at;
    const beat = (id: string, role: 'worker' | 'scheduler') =>
      tx.studioHeartbeat.upsert({ where: { id }, create: { id, role, startedAt, seenAt, mediaTarget }, update: { seenAt, mediaTarget } });
    await beat(worker, 'worker');
    const leader = await tx.studioHeartbeat.findFirst({
      where: { role: 'scheduler' },
      orderBy: { seenAt: 'desc' },
      select: { id: true, seenAt: true },
    });
    if (leader && leader.id !== scheduler) {
      if (seenAt.getTime() - leader.seenAt.getTime() < SCHEDULER_LEASE_MS) return null;
      await tx.studioHeartbeat.deleteMany({ where: { role: 'scheduler' } });
    }
    await beat(scheduler, 'scheduler');
    return seenAt;
  }, { isolationLevel: 'ReadCommitted' });
}

/**
 * Use the same feature gates and cadence as the individual schedulers. Call
 * their individual ticks on a fresh lease only. Their own timers could keep
 * firing after losing leadership, and stopping the Director permanently
 * would also suppress ordinary job and owner nudges on a follower.
 */
function schedule(c: AppContainer, now: number, signal: AbortSignal): Task[] {
  const { env, director } = c;
  const tasks: Task[] = [
    { name: 'owner decisions', due: now + 30_000, every: DAY_MS, run: () => c.decisionReconciler.run() },
    { name: 'stale heartbeats', due: now, every: DAY_MS, run: (at) => c.db.studioHeartbeat.deleteMany({ where: { role: { in: ['worker', 'preview'] }, seenAt: { lt: new Date(at - DAY_MS) } } }) },
  ];
  if (env.STUDIO_KIND === 'customer' && env.STUDIO_AUTH === 'accounts' && env.STUDIO_BILLING !== 'off') {
    tasks.push({ name: 'scheduled quotes', due: now, every: 60_000, run: async () => {
      const { prepareSeriesQuotes } = await import('./order-series.ts');
      return prepareSeriesQuotes(c);
    } });
    if (env.STUDIO_STOREFRONT !== 'closed') {
      if (env.STUDIO_MAIL_API_KEY) tasks.push({ name: 'customer mail', due: now, every: HEARTBEAT_MS, run: async () => {
        const { flushStudioMail } = await import('./studio-mail.ts');
        return flushStudioMail(c);
      } });
      tasks.push({ name: 'membership renewals', due: now, every: 60_000, run: async () => {
        const { renewPlans } = await import('./studio-plans.ts');
        return renewPlans(c);
      } });
    }
    if (env.STUDIO_FULFILLMENT === 'rehearsal' && env.STUDIO_BILLING === 'sandbox') {
      tasks.push({ name: 'expire applications', due: now + 45_000, every: DAY_MS, run: async () => {
        const { expireProspects } = await import('./studio-showcase.ts');
        return expireProspects(c);
      } });
    }
    if (env.STUDIO_RETENTION_DAYS) tasks.push({ name: 'studio retention', due: now + 30_000, every: DAY_MS, run: async () => {
      const { expireStudioRecords } = await import('./order-retention.ts');
      return expireStudioRecords(c);
    } });
  }
  if (env.STUDIO_FULFILLMENT === 'rehearsal' || env.STUDIO_FULFILLMENT === 'native') {
    tasks.push({ name: 'customer orders', due: now, every: HEARTBEAT_MS, run: async () => {
      // Leave pending jobs untouched while this process cannot store media.
      if (publicRehearsal(env) && !mediaTarget(env, c.connectivity.current().storage)) return;
      const { runOrderProduction } = await import('./order-fulfillment.ts');
      await runOrderProduction(c, signal);
    } });
  }
  if (env.EPISODES_ENABLED && director) {
    tasks.push({ name: 'episodes', due: now, every: DIRECTOR_SWEEP_MS, run: () => director.sweep() });
  }
  if (env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET) {
    tasks.push({ name: 'upload cleanup', due: now, every: Infinity, run: () => c.publisher.sweepUploadDirs() });
    tasks.push({ name: 'publishing', due: now, every: 60_000, run: () => c.publisher.tick() });
  }
  if (env.AUTOPILOT_ENABLED && (env.IDEAS_AUTOGENERATE || (env.EPISODES_ENABLED && env.EPISODES_AUTOPITCH))) {
    tasks.push({ name: 'ideas', due: now + 120_000, every: env.IDEAS_INTERVAL_MINUTES * 60_000, run: () => c.ideasScheduler.tick() });
  }
  return tasks;
}

/** Starts a standalone or embedded worker and returns its shutdown hook. */
export function startBackground(c: AppContainer, mode: 'server' | 'worker'): () => Promise<void> {
  if (mode === 'server' && !c.env.WORKER_ENABLED) return async () => {};
  const preview = c.env.WORKER_LANE === 'preview';
  if (preview && mode !== 'worker') throw new Error('A preview worker must run standalone.');
  c.runner.start();
  const startedAt = new Date();
  const id = randomUUID();
  const worker = `${preview ? 'preview' : 'worker'}:${id}`;
  const scheduler = `scheduler:${id}`;
  const pending = new Map<string, Promise<void>>();
  const shutdown = new AbortController();
  let tasks: Task[] | undefined;
  let pulse: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;

  async function renew() {
    if (preview) {
      // Preview workers never contend for the scheduler or signal that
      // the production workers are alive. Use database time at both ends.
      await c.db.$executeRaw`
        INSERT INTO studio_heartbeats (id, role, started_at, seen_at)
        VALUES (${worker}, 'preview', now(), now())
        ON CONFLICT (id) DO UPDATE SET seen_at = now()`;
      return;
    }
    const sent = performance.now();
    const target = publicRehearsal(c.env) ? mediaTarget(c.env, c.connectivity.current().storage) : null;
    const lease = await renewScheduler(c.db, worker, scheduler, startedAt, target);
    if (stopping) return;
    if (!lease) {
      if (tasks) c.logger.info({ scheduler }, 'background scheduler now on standby');
      tasks = undefined;
      return;
    }
    // A stalled connection may deliver the result after another worker has
    // taken over. Never dispatch on an old response.
    if (performance.now() - sent >= HEARTBEAT_MS) return;
    const now = lease.getTime();
    if (!tasks) {
      tasks = schedule(c, now, shutdown.signal);
      c.logger.info({ scheduler }, 'background scheduler elected');
    }
    for (const task of tasks) {
      if (task.due > now || pending.has(task.name)) continue;
      // Missed intervals run once; never replay a backlog of paid pitches.
      task.due += (1 + Math.floor((now - task.due) / task.every)) * task.every;
      const work = (async () => {
        try {
          await task.run(now);
        } catch (err) {
          c.logger.error({ err, task: task.name }, 'background task failed');
        }
      })().finally(() => pending.delete(task.name));
      pending.set(task.name, work);
    }
  }

  function tick() {
    if (pulse || stopping) return;
    pulse = renew()
      .catch((err: unknown) => c.logger.error({ err }, 'background heartbeat failed; skipping scheduled work'))
      .finally(() => { pulse = undefined; });
  }
  const timer = setInterval(tick, HEARTBEAT_MS);
  timer.unref();
  tick();

  return () => {
    if (stopping) return stopping;
    clearInterval(timer);
    shutdown.abort();
    // Abort the job before waiting on HTTP or uploads. A successor can
    // acquire the lease immediately after the last periodic task drains.
    stopping = (async () => {
      await Promise.all([c.runner.stop(), pulse, ...pending.values()]);
      await c.db.studioHeartbeat.deleteMany({ where: { id: { in: [worker, scheduler] } } })
        .catch((err: unknown) => c.logger.warn({ err }, 'could not remove worker heartbeats; they will expire'));
    })();
    return stopping;
  };
}
