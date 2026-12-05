import { DomainError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { PROBE_SECONDS, runRenderProbe, type RenderProbeOptions, type RenderProbeResult } from '../render-probe.ts';

/**
 * Operations on the running instance. The render-speed probe (render-probe.ts):
 * synthetic content rendered on this machine's CPU at the production
 * settings, no provider called, the timings and the pilot's estimate kept in
 * memory (a restart forgets them).
 *
 *   POST /api/ops/render-probe   { seconds?: 10..120 (default 30) } → 202 { status: 'RUNNING', … }
 *                                409 PROBE_RUNNING while a probe runs; 409 RENDER_RUNNING while an ANIMATION_RENDER,
 *                                EPISODE_FRAME_RENDER or EPISODE_ASSEMBLE job runs (its worker heart-beating within
 *                                JOB_LOCK_TIMEOUT_MS, as the look bench counts one): it never competes with real work
 *   GET  /api/ops/render-probe   the probe running now (with its progress and the last result), or the last result:
 *                                NONE, DONE (each part's numbers and the estimate in plain words) or FAILED
 *
 * Authenticated like every /api route (auth.ts). One probe at a time; it is
 * stopped when the server stops and after PROBE_MAX_MINUTES. Nothing stops a
 * job from starting while it runs: a render job that ran meanwhile is named
 * in the result's notes, and its numbers are then not clean.
 */

/** The jobs a probe never competes with. */
export const PROBE_BLOCKING_JOBS = ['ANIMATION_RENDER', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE'] as const;
/** A probe still running after this long is stopped (FAILED). */
export const PROBE_MAX_MINUTES = 60;
/** How long a server that is stopping waits for the probe it stops. */
const STOP_WAIT_MS = 15_000;
/** RENDER_PROBE_AT_BOOT_SECONDS: how long after startup the probe starts (the deploy's own checks are done by then). */
const BOOT_DELAY_MS = 90_000;

const StartBody = z.object({ seconds: z.number().int().min(PROBE_SECONDS.min).max(PROBE_SECONDS.max).default(PROBE_SECONDS.default) }).strict();

export type RenderProbeRunner = (opts: RenderProbeOptions) => Promise<RenderProbeResult>;
const runners = new WeakMap<AppContainer, RenderProbeRunner>();

/** Tests: what a container's probe route runs instead of the probe itself (set before the app is built). */
export function setRenderProbeRunner(c: AppContainer, runner: RenderProbeRunner): void {
  runners.set(c, runner);
}

const bootDelays = new WeakMap<AppContainer, number>();
/** Tests: how long after startup RENDER_PROBE_AT_BOOT_SECONDS starts its probe (set before the app is built). */
export function setRenderProbeBootDelay(c: AppContainer, ms: number): void {
  bootDelays.set(c, ms);
}

interface ProbeRun {
  status: 'RUNNING' | 'DONE' | 'FAILED';
  seconds: number;
  startedAt: Date;
  startedBy: string;
  finishedAt: Date | null;
  /** What it is doing (the last line it reported). */
  progress: string | null;
  error: string | null;
  result: RenderProbeResult | null;
  /** Lines about the run itself (a render job that ran meanwhile). */
  notes: string[];
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function opsRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const runner = runners.get(c) ?? runRenderProbe;
  let running: { run: ProbeRun; controller: AbortController; done: Promise<void> } | null = null;
  let last: ProbeRun | null = null;

  /** A blocking job that runs now (its worker heart-beating within the lock timeout), if any. */
  const renderJob = () =>
    c.db.job.findFirst({
      where: { type: { in: [...PROBE_BLOCKING_JOBS] }, status: 'RUNNING', OR: [{ lockedAt: null }, { lockedAt: { gte: new Date(Date.now() - c.env.JOB_LOCK_TIMEOUT_MS) } }] },
      select: { id: true, type: true },
      orderBy: { startedAt: 'asc' },
    });

  const view = (r: ProbeRun) => {
    const base = { status: r.status, seconds: r.seconds, startedAt: r.startedAt.toISOString(), startedBy: r.startedBy, finishedAt: r.finishedAt?.toISOString() ?? null };
    if (r.status === 'RUNNING') return { ...base, progress: r.progress };
    if (r.status === 'FAILED') return { ...base, progress: r.progress, error: r.error, notes: r.notes };
    const x = r.result!;
    return { ...base, summary: x.extrapolation.summary, parts: x.parts, extras: x.extras, extrapolation: x.extrapolation, machine: x.machine, settings: x.settings, bundle: x.bundle, prepareSeconds: x.prepareSeconds, notes: [...r.notes, ...x.notes] };
  };

  /**
   * One probe, then its outcome written all at once: a reader never sees it DONE or FAILED before its notes are
   * written and its slot is free (the slot is freed by the caller in the same turn).
   */
  const execute = async (run: ProbeRun, controller: AbortController): Promise<Pick<ProbeRun, 'status' | 'result' | 'error' | 'notes'>> => {
    const timer = setTimeout(() => controller.abort(new Error(`the probe passed its time limit of ${PROBE_MAX_MINUTES} minutes`)), PROBE_MAX_MINUTES * 60_000);
    timer.unref();
    let outcome: Pick<ProbeRun, 'status' | 'result' | 'error'>;
    try {
      const result = await runner({
        seconds: run.seconds,
        ...(c.env.ANIMATION_RENDER_CONCURRENCY ? { stageConcurrency: c.env.ANIMATION_RENDER_CONCURRENCY } : {}),
        signal: controller.signal,
        onProgress: (line) => (run.progress = line),
      });
      outcome = { status: 'DONE', result, error: null };
    } catch (err) {
      outcome = { status: 'FAILED', result: null, error: controller.signal.aborted ? `stopped: ${message(controller.signal.reason)}` : message(err) };
    } finally {
      clearTimeout(timer);
    }
    // A render job that ran while it did shared the machine with it.
    const notes: string[] = [];
    try {
      const jobs = await c.db.job.findMany({
        where: { type: { in: [...PROBE_BLOCKING_JOBS] }, OR: [{ status: 'RUNNING' }, { startedAt: { gte: run.startedAt } }, { completedAt: { gte: run.startedAt } }] },
        select: { id: true, type: true },
        orderBy: { startedAt: 'asc' },
      });
      if (jobs.length) notes.push(`${jobs.map((j) => `${j.type} job ${j.id}`).join(', ')} ran while the probe did: these numbers were measured on a machine that was also rendering; run the probe again when nothing renders`);
    } catch (err) {
      notes.push(`Whether a render job ran while the probe did could not be checked: ${message(err)}`);
    }
    const x = outcome.result;
    c.logger.info(
      {
        status: outcome.status,
        seconds: run.seconds,
        startedBy: run.startedBy,
        summary: x?.extrapolation.summary ?? null,
        lines: x?.extrapolation.lines ?? null,
        parts: x?.parts.map((p) => ({ name: p.name, wallSeconds: p.wallSeconds, framesPerSecond: p.framesPerSecond, secondsPerVideoMinute: p.secondsPerVideoMinute, peakRssMb: p.peakRssMb, cpuCount: p.cpuCount, concurrency: p.concurrency, concurrencySource: p.concurrencySource })) ?? null,
        extras: x?.extras.map((e) => ({ name: e.name, secondsPerVideoMinute: e.secondsPerVideoMinute })) ?? null,
        machine: x?.machine ?? null,
        error: outcome.error,
        notes: [...notes, ...(x?.notes ?? [])],
      },
      'render probe finished',
    );
    return { ...outcome, notes };
  };

  // A server that stops stops the probe, and waits a little for it.
  app.addHook('onClose', async () => {
    const r = running;
    if (!r) return;
    r.controller.abort(new Error('the server stopped'));
    await Promise.race([r.done, new Promise((res) => setTimeout(res, STOP_WAIT_MS).unref())]);
  });

  /** One probe started in the background (a DomainError 409 while one runs, or while a render or assembly job does). */
  const start = async (seconds: number, actor: string): Promise<ProbeRun> => {
    if (running) throw new DomainError(`A render probe is already running (started ${running.run.startedAt.toISOString()}): one at a time`, 409, 'PROBE_RUNNING');
    const controller = new AbortController();
    const run: ProbeRun = { status: 'RUNNING', seconds, startedAt: new Date(), startedBy: actor, finishedAt: null, progress: 'starting', error: null, result: null, notes: [] };
    // Taken before anything is awaited: a second request at the same moment gets the 409.
    const slot = { run, controller, done: Promise.resolve() };
    running = slot;
    let job: { id: string; type: string } | null;
    try {
      job = await renderJob();
    } catch (err) {
      running = null;
      throw err;
    }
    if (job) {
      running = null;
      throw new DomainError(`An ${job.type} job is running (job ${job.id}): the probe does not compete with real work; start it again once nothing renders`, 409, 'RENDER_RUNNING');
    }
    c.logger.info({ seconds: run.seconds, actor: run.startedBy }, 'render probe started');
    slot.done = execute(run, controller)
      .catch((err: unknown) => ({ status: 'FAILED' as const, result: null, error: message(err), notes: [] }))
      .then((outcome) => {
        Object.assign(run, outcome, { finishedAt: new Date() });
        last = run;
        if (running === slot) running = null;
      });
    return run;
  };

  /** Start a probe: 202 at once, the probe in the background (409 while one runs, or while a render or assembly job does). */
  app.post('/api/ops/render-probe', async (req, reply) => {
    const body = StartBody.parse(req.body ?? {});
    const run = await start(body.seconds, actorOf(req));
    return reply.code(202).send({ ...view(run), url: '/api/ops/render-probe' });
  });

  // RENDER_PROBE_AT_BOOT_SECONDS: one probe about 90 s after startup, its numbers in the log ("render probe finished").
  const atBoot = c.env.RENDER_PROBE_AT_BOOT_SECONDS;
  if (atBoot) {
    const timer = setTimeout(() => {
      start(atBoot, 'startup').catch((err: unknown) => c.logger.warn({ err: message(err) }, 'render probe at startup not started'));
    }, bootDelays.get(c) ?? BOOT_DELAY_MS);
    timer.unref();
    app.addHook('onClose', async () => clearTimeout(timer));
  }

  /** The probe running now, with the last result; or the last result; or NONE. */
  app.get('/api/ops/render-probe', async () => {
    if (running) return { ...view(running.run), last: last ? view(last) : null };
    if (last) return view(last);
    return { status: 'NONE', message: 'No render probe has run since this server started (results are kept in memory only): POST /api/ops/render-probe starts one' };
  });
}
