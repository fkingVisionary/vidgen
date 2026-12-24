import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';
import { extrapolate, pilotPlan, sayWhatAnthology, type RenderProbeOptions, type RenderProbeResult } from '../render-probe.ts';
import { setRenderProbeBootDelay, setRenderProbeRunner } from './ops.ts';

/**
 * The render probe's route with a scripted probe in place of the real one (no render): the 202 and the background
 * run, one at a time, never while a render or assembly job runs, the result kept in memory, the request's limits,
 * and the auth every /api route has.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];
const PASSWORD = 'a-long-enough-secret';
const AUTH = { authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}` };

const result = (seconds: number): RenderProbeResult => {
  const part = (name: 'stage' | 'presenter' | 'ffmpeg', rate: number) => ({
    name,
    what: name,
    videoSeconds: name === 'ffmpeg' ? 2 * seconds : seconds,
    frames: (name === 'ffmpeg' ? 60 : 30) * seconds,
    wallSeconds: (rate * seconds) / 60,
    framesPerSecond: 1,
    secondsPerVideoMinute: rate,
    peakRssMb: 900,
    cpuCount: 8,
    concurrency: name === 'ffmpeg' ? null : 8,
    concurrencySource: 'scripted',
  });
  const rates = { stage: 114, presenter: 60, mixMux: 6, assembly: 12, detectors: 6, bundleSeconds: 30 };
  return {
    seconds,
    settings: { width: 1920, height: 1080, fps: 30 },
    machine: { cpuCount: 8, availableParallelism: 8, cpus: 8, cpuQuota: null, memoryLimitMb: null, totalMemoryMb: 16000, ffmpeg: '5.1.9' },
    bundle: { seconds: 30, reused: false },
    prepareSeconds: 1,
    parts: [part('stage', 114), part('presenter', 60), part('ffmpeg', 12)],
    extras: [],
    extrapolation: extrapolate(rates, pilotPlan(sayWhatAnthology())),
    notes: [],
  };
};

/** The probe's stand-in: reports progress, waits while held (or until it is stopped), then returns a result or fails. */
class ScriptedProbe {
  calls: RenderProbeOptions[] = [];
  fail: string | null = null;
  private gate: Promise<void> | null = null;
  private release: (() => void) | null = null;
  hold() {
    this.gate = new Promise((res) => (this.release = res));
  }
  open() {
    this.release?.();
    this.gate = null;
  }
  run = async (opts: RenderProbeOptions): Promise<RenderProbeResult> => {
    this.calls.push(opts);
    opts.onProgress?.('stage: 40% (360/900 frames)');
    if (this.gate) {
      await Promise.race([
        this.gate,
        new Promise((_, rej) => {
          if (opts.signal?.aborted) rej(opts.signal.reason);
          opts.signal?.addEventListener('abort', () => rej(opts.signal!.reason), { once: true });
        }),
      ]);
    }
    if (this.fail) throw new Error(this.fail);
    return result(opts.seconds);
  };
}

async function start(extraEnv: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ...extraEnv });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  const probe = new ScriptedProbe();
  setRenderProbeRunner(c, probe.run);
  const app = await buildApp(c);
  open.push({ app, c });
  return { app, c, probe };
}

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

type View = { status: string; [k: string]: unknown };

/** The probe's view once it has left RUNNING. */
async function settled(app: FastifyInstance, headers: Record<string, string> = {}): Promise<View> {
  for (let i = 0; i < 200; i++) {
    const view = (await app.inject({ method: 'GET', url: '/api/ops/render-probe', headers })).json<View>();
    if (view.status !== 'RUNNING') return view;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error('the probe is still RUNNING');
}

const renderJob = async (type: 'ANIMATION_RENDER' | 'EPISODE_FRAME_RENDER' | 'EPISODE_ASSEMBLE', data: { status?: 'RUNNING' | 'SUCCEEDED'; lockedAt?: Date | null; startedAt?: Date } = {}) => {
  const project = await db.project.create({ data: { slug: `p-${type.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`, title: 'A render', topic: 'A topic' } });
  return db.job.create({ data: { projectId: project.id, type, status: data.status ?? 'RUNNING', phaseSeq: 0, lockedAt: data.lockedAt === undefined ? new Date() : data.lockedAt, lockedBy: 'worker-1', startedAt: data.startedAt ?? new Date() } });
};

describe('POST and GET /api/ops/render-probe', () => {
  it('starts one probe in the background (202), refuses a second while it runs (409), then returns its result', async () => {
    const { app, probe } = await start({ ANIMATION_RENDER_CONCURRENCY: '3' });
    expect((await app.inject({ method: 'GET', url: '/api/ops/render-probe' })).json()).toMatchObject({ status: 'NONE' });

    probe.hold();
    const started = await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: {} });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ status: 'RUNNING', seconds: 30, startedBy: 'dashboard', finishedAt: null, url: '/api/ops/render-probe' });
    // The stage part renders at ANIMATION_RENDER_CONCURRENCY; the presenter part at the CPU count (no setting).
    expect(probe.calls).toHaveLength(1);
    expect(probe.calls[0]).toMatchObject({ seconds: 30, stageConcurrency: 3 });
    expect(probe.calls[0]!.presenterConcurrency).toBeUndefined();

    const again = await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 60 } });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'PROBE_RUNNING' });
    expect((await app.inject({ method: 'GET', url: '/api/ops/render-probe' })).json()).toMatchObject({ status: 'RUNNING', seconds: 30, progress: 'stage: 40% (360/900 frames)', last: null });

    probe.open();
    const done = await settled(app);
    expect(done).toMatchObject({
      status: 'DONE',
      seconds: 30,
      summary: 'a 5-minute story renders in about 10 min; the 3-story pilot with its frame in about 38 min',
      machine: { cpuCount: 8 },
      bundle: { seconds: 30, reused: false },
      notes: [],
    });
    expect((done.parts as { name: string }[]).map((p) => p.name)).toEqual(['stage', 'presenter', 'ffmpeg']);
    expect(done.parts).toEqual(result(30).parts);
    expect((done.extrapolation as { lines: string[] }).lines).toHaveLength(5);
    expect(done.finishedAt).toEqual(expect.any(String));

    // The next one may start; while it runs, the last result is shown beside it.
    probe.hold();
    const next = await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 120 } });
    expect(next.statusCode).toBe(202);
    expect((await app.inject({ method: 'GET', url: '/api/ops/render-probe' })).json()).toMatchObject({ status: 'RUNNING', seconds: 120, last: { status: 'DONE', seconds: 30 } });
    probe.open();
    expect(await settled(app)).toMatchObject({ status: 'DONE', seconds: 120 });
  });

  it('refuses a probe while a render, frame render or assembly job runs (409), not for a dead or finished one', async () => {
    const { app, probe } = await start();
    for (const type of ['ANIMATION_RENDER', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE'] as const) {
      const job = await renderJob(type);
      const refused = await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 10 } });
      expect(refused.statusCode, type).toBe(409);
      expect(refused.json()).toMatchObject({ error: 'RENDER_RUNNING', message: expect.stringContaining(`An ${type} job is running (job ${job.id})`) });
      await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', lockedAt: null, completedAt: new Date(Date.now() - 60_000) } });
    }
    expect(probe.calls).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/api/ops/render-probe' })).json()).toMatchObject({ status: 'NONE' });

    // A job whose worker died (no heartbeat within the lock timeout) is not running; another kind of job never blocks it.
    const dead = await renderJob('ANIMATION_RENDER', { lockedAt: new Date(Date.now() - 2 * 60 * 60_000), startedAt: new Date(Date.now() - 2 * 60 * 60_000) });
    const project = await db.project.create({ data: { slug: 'a-voice', title: 'A voice', topic: 'A topic' } });
    await db.job.create({ data: { projectId: project.id, type: 'VOICE', status: 'RUNNING', phaseSeq: 0, lockedAt: new Date(), startedAt: new Date() } });
    const started = await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 10 } });
    expect(started.statusCode).toBe(202);
    // The dead job is still RUNNING: the result says it shared the machine.
    const done = await settled(app);
    expect(done.status).toBe('DONE');
    expect(done.notes).toEqual([`ANIMATION_RENDER job ${dead.id} ran while the probe did: these numbers were measured on a machine that was also rendering; run the probe again when nothing renders`]);
  });

  it('names a render job that started while the probe ran', async () => {
    const { app, probe } = await start();
    probe.hold();
    expect((await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 10 } })).statusCode).toBe(202);
    const job = await renderJob('EPISODE_ASSEMBLE');
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    probe.open();
    expect((await settled(app)).notes).toEqual([expect.stringContaining(`EPISODE_ASSEMBLE job ${job.id} ran while the probe did`)]);
  });

  it('RENDER_PROBE_AT_BOOT_SECONDS starts one probe after startup, not while a render job runs; unset, none starts', async () => {
    const boot = async (extraEnv: Record<string, string>) => {
      const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ...extraEnv });
      const c = createContainer(env, pino({ level: 'silent' }), { db });
      const probe = new ScriptedProbe();
      setRenderProbeRunner(c, probe.run);
      setRenderProbeBootDelay(c, 20);
      const app = await buildApp(c);
      open.push({ app, c });
      return { app, probe };
    };
    const wait = () => new Promise((res) => setTimeout(res, 150));

    const on = await boot({ RENDER_PROBE_AT_BOOT_SECONDS: '20', ANIMATION_RENDER_CONCURRENCY: '2' });
    await wait();
    expect(on.probe.calls).toHaveLength(1);
    expect(on.probe.calls[0]).toMatchObject({ seconds: 20, stageConcurrency: 2 });
    expect(await settled(on.app)).toMatchObject({ status: 'DONE', seconds: 20, startedBy: 'startup' });

    const off = await boot({});
    await wait();
    expect(off.probe.calls).toHaveLength(0);

    const job = await renderJob('ANIMATION_RENDER');
    const busy = await boot({ RENDER_PROBE_AT_BOOT_SECONDS: '20' });
    await wait();
    expect(busy.probe.calls).toHaveLength(0);
    expect((await busy.app.inject({ method: 'GET', url: '/api/ops/render-probe' })).json()).toMatchObject({ status: 'NONE' });
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', lockedAt: null, completedAt: new Date() } });
  });

  it('records a probe that fails as FAILED with its error, and frees the slot', async () => {
    const { app, probe } = await start();
    probe.fail = 'spawn ffmpeg ENOENT';
    expect((await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 10 } })).statusCode).toBe(202);
    expect(await settled(app)).toMatchObject({ status: 'FAILED', seconds: 10, error: 'spawn ffmpeg ENOENT', progress: 'stage: 40% (360/900 frames)', notes: [] });
    probe.fail = null;
    expect((await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 10 } })).statusCode).toBe(202);
    expect((await settled(app)).status).toBe('DONE');
  });

  it('accepts 10 to 120 seconds only, and nothing else in the body', async () => {
    const { app, probe } = await start();
    for (const payload of [{ seconds: 9 }, { seconds: 121 }, { seconds: 30.5 }, { seconds: '30' }, { seconds: 30, fresh: true }]) {
      const r = await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
      expect(r.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    }
    expect(probe.calls).toHaveLength(0);
  });

  it('is authenticated like every /api route', async () => {
    const { app, probe } = await start({ DASHBOARD_PASSWORD: PASSWORD });
    expect((await app.inject({ method: 'GET', url: '/api/ops/render-probe' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: {} })).statusCode).toBe(401);
    expect(probe.calls).toHaveLength(0);
    const started = await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 10 }, headers: { ...AUTH, 'x-studio-action': '1' } });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ startedBy: 'admin' });
    expect((await settled(app, AUTH)).status).toBe('DONE');
  });

  it('stops a running probe when the server stops', async () => {
    const { app, c, probe } = await start();
    probe.hold();
    expect((await app.inject({ method: 'POST', url: '/api/ops/render-probe', payload: { seconds: 10 } })).statusCode).toBe(202);
    await app.close();
    expect(probe.calls[0]!.signal?.aborted).toBe(true);
    open = open.filter((o) => o.c !== c);
    await c.close();
  });
});
