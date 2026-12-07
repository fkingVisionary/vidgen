import type { ModelTrialCell, ModelTrialOptions, ModelTrialResult } from '@docengine/animation';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';
import { MODEL_TRIAL_PREFIX, setModelTrialRunner } from './model-trial.ts';

/**
 * The drawing model comparison's routes with a scripted runner (no picture is
 * painted): the 202 and the run in the background, one at a time, the grid
 * filling in as each picture is saved, the pictures through the API (only a
 * listed one), cancel, and the auth every /api route has.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];
const PASSWORD = 'a-long-enough-secret';
const AUTH = { authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}` };
const JPEG = Buffer.from('scripted jpeg');

/** The comparison's stand-in: saves one picture per model, reports it, then waits while held (or until stopped). */
class ScriptedRunner {
  calls: ModelTrialOptions[] = [];
  fail: string | null = null;
  private release: (() => void) | null = null;
  private gate: Promise<void> | null = null;
  hold() {
    this.gate = new Promise((res) => (this.release = res));
  }
  open() {
    this.release?.();
  }
  run = async (o: ModelTrialOptions): Promise<ModelTrialResult> => {
    this.calls.push(o);
    const cells: ModelTrialCell[] = [];
    for (const model of o.models!) {
      const slug = model.replace(/[^A-Za-z0-9.-]+/g, '-');
      await o.save(`${slug}/crew-1.jpg`, JPEG, 'image/jpeg');
      cells.push({ model, item: 'crew-1', label: 'Crew member 1', kind: 'character', status: 'PASSED', reasons: [], issues: [], costUsd: 0.01, notes: [], files: { preview: `${slug}/crew-1.jpg`, original: `${slug}/crew-1.png`, sprite: null }, error: null });
      o.onProgress?.({ spentUsd: 0.01 * cells.length, cells: cells.slice(), notes: [] });
    }
    if (this.gate) {
      await Promise.race([
        this.gate,
        new Promise((_, rej) => {
          if (o.signal?.aborted) rej(o.signal.reason);
          o.signal?.addEventListener('abort', () => rej(o.signal!.reason), { once: true });
        }),
      ]);
    }
    if (this.fail) throw new Error(this.fail);
    return { channel: 'say-what', guideVersion: 15, period: 'Stockholm, Sweden, 2009', spentUsd: 0.04, cells, notes: ['scripted'], models: o.models!.map((model) => ({ model, label: model, pictures: 1, passed: 1, failed: 0, unchecked: 0, errors: 0, costUsd: 0.01 })) };
  };
}

async function start(extraEnv: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ...extraEnv });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  const runner = new ScriptedRunner();
  setModelTrialRunner(c, runner.run);
  const app = await buildApp(c);
  open.push({ app, c });
  return { app, c, runner };
}

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

type View = { runId: string; status: string; spentUsd: number; planned: number; cells: (ModelTrialCell & { urls: { preview: string | null; original: string | null } | null })[]; notes: string[]; error: string | null; summary: unknown[]; models: { model: string; label: string }[] };

async function settled(app: FastifyInstance, runId: string, headers: Record<string, string> = {}): Promise<View> {
  for (let i = 0; i < 250; i++) {
    const view = (await app.inject({ method: 'GET', url: `/api/animation/model-trial/${runId}`, headers })).json<View>();
    if (view.status !== 'RUNNING') return view;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`run ${runId} is still RUNNING`);
}

describe('the drawing model comparison (/api/animation/model-trial)', () => {
  it('starts one run at a time, shows the grid filling in, then the result; pictures only as listed', async () => {
    const { app, c, runner } = await start();
    runner.hold();
    const before = (await app.inject({ method: 'GET', url: '/api/animation/model-trial' })).json<{ active: unknown; models: { model: string; label: string }[]; inUse: string; picturesPerModel: number; defaultCostUsd: number; runs: unknown[] }>();
    expect(before).toMatchObject({ active: null, picturesPerModel: 10, defaultCostUsd: 5, runs: [], inUse: 'mock' });
    expect(before.models.map((m) => m.model)).toEqual(['runware:400@4', 'bfl:flux@3-image-klein', 'bfl:flux@3.1-image', 'bytedance:seedream@5.5']);
    expect(before.models.map((m) => m.label)).toEqual(['FLUX.2 [klein] 4B', 'FLUX 3 Klein', 'FLUX 3.1', 'Seedream 5.5']);

    const res = await app.inject({ method: 'POST', url: '/api/animation/model-trial', payload: {} });
    expect(res.statusCode).toBe(202);
    const { runId, planned, maxCostUsd } = res.json<{ runId: string; planned: number; maxCostUsd: number }>();
    expect({ planned, maxCostUsd }).toEqual({ planned: 40, maxCostUsd: 5 });
    expect((await app.inject({ method: 'POST', url: '/api/animation/model-trial', payload: {} })).statusCode).toBe(409);
    expect(runner.calls[0]).toMatchObject({ maxCostUsd: 5, models: before.models.map((m) => m.model), fixture: { channel: 'say-what' } });
    // The check's model is named (ANIMATION_QA_MODEL unset: the writing model, which is what runs), so it is priced at its own rate.
    expect(runner.calls[0]!.qaModel).toBe(c.env.AI_MODEL);

    // While it runs: the cells saved so far, each with its picture.
    let mid: View | null = null;
    for (let i = 0; i < 100 && (mid?.cells.length ?? 0) < 4; i++) {
      await new Promise((r) => setTimeout(r, 20));
      mid = (await app.inject({ method: 'GET', url: `/api/animation/model-trial/${runId}` })).json<View>();
    }
    expect(mid).toMatchObject({ status: 'RUNNING', planned: 40 });
    expect(mid!.cells).toHaveLength(4);
    const pic = await app.inject({ method: 'GET', url: mid!.cells[0]!.urls!.preview! });
    expect(pic.statusCode).toBe(200);
    expect(pic.headers['content-type']).toBe('image/jpeg');
    expect(pic.rawPayload.equals(JPEG)).toBe(true);
    expect(await c.providers.storage.head(`${MODEL_TRIAL_PREFIX}/${runId}/runware-400-4/crew-1.jpg`)).toBeTruthy();
    // A picture no cell lists, or a path outside the run, is never served.
    expect((await app.inject({ method: 'GET', url: `/api/animation/model-trial/${runId}/files/runware-400-4/other.jpg` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/animation/model-trial/${runId}/files/..%2Frun.json` })).statusCode).toBe(400);

    runner.open();
    const done = await settled(app, runId);
    expect(done).toMatchObject({ status: 'DONE', spentUsd: 0.04, error: null, notes: ['scripted'] });
    expect(done.summary).toHaveLength(4);
    const list = (await app.inject({ method: 'GET', url: '/api/animation/model-trial' })).json<{ active: unknown; runs: { runId: string; status: string; drawn: number }[] }>();
    expect(list).toMatchObject({ active: null, runs: [{ runId, status: 'DONE', drawn: 4 }] });
    expect((await app.inject({ method: 'GET', url: '/api/animation/model-trial/20260101T000000Z-abcdef' })).statusCode).toBe(404);
  });

  it('a cancelled run is INTERRUPTED with what it drew; a failed one FAILED with its error', async () => {
    const { app, runner } = await start();
    runner.hold();
    const { runId } = (await app.inject({ method: 'POST', url: '/api/animation/model-trial', payload: { maxCostUsd: 2 } })).json<{ runId: string }>();
    const cancel = await app.inject({ method: 'POST', url: `/api/animation/model-trial/${runId}/cancel` });
    expect(cancel.statusCode).toBe(202);
    const stopped = await settled(app, runId);
    expect(stopped).toMatchObject({ status: 'INTERRUPTED', error: 'cancelled' });
    expect(stopped.notes).toContain('INTERRUPTED: cancelled');
    expect((await app.inject({ method: 'POST', url: `/api/animation/model-trial/${runId}/cancel` })).statusCode).toBe(409);

    runner.open();
    runner.fail = 'the drawing went wrong';
    const second = (await app.inject({ method: 'POST', url: '/api/animation/model-trial', payload: {} })).json<{ runId: string }>();
    const failed = await settled(app, second.runId);
    expect(failed).toMatchObject({ status: 'FAILED', error: 'the drawing went wrong' });
    expect(failed.cells).toHaveLength(4);
    expect((await app.inject({ method: 'POST', url: '/api/animation/model-trial', payload: { maxCostUsd: 6 } })).statusCode).toBe(400);
  });

  it('needs the dashboard password like every /api route', async () => {
    const { app } = await start({ DASHBOARD_PASSWORD: PASSWORD });
    expect((await app.inject({ method: 'GET', url: '/api/animation/model-trial' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/animation/model-trial', payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/animation/model-trial', headers: AUTH })).statusCode).toBe(200);
  });
});
