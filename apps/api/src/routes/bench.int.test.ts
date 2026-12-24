import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookBenchJudgeEstimate, type LookBenchResult } from '@docengine/animation';
import { ALL_MOCK, ProviderError, createProviders, type AIProvider, type ProviderSet } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';
import { LOOK_BENCH_PREFIX, setLookBenchRunner, sweepStaleBenchDirs, type LookBenchRunRequest } from './bench.ts';

/**
 * The look bench trigger with a scripted runner in place of the bench (no
 * render, no provider): the 202 and the background run, one at a time,
 * the cap and profile checks, run.json and its files through the API (never
 * a path outside the run), 404s and the auth every /api route has.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];
/** Each app's own temp parent, so a test never sweeps the machine's temp dir. */
let temps: string[] = [];
const PASSWORD = 'a-long-enough-secret';
const AUTH = { authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}` };
const RUN_ID = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const PNG = Buffer.from('scripted png bytes');
const MP4 = Buffer.from('0123456789abcdefghij');
const ANCHOR = { source: 'painted' as const, status: 'APPROVED', assetId: 'a1', file: 'anchor-character.png', costUsd: 0.002, reasons: [] };

/** The bench's stand-in: writes a few outputs, waits while held (or until the run is stopped), and returns a result. */
class ScriptedRunner {
  calls: LookBenchRunRequest[] = [];
  fail: string | null = null;
  /** Stuck: it never returns, and does not see the abort either. */
  stuck = false;
  private gate: Promise<void> | null = null;
  private release: (() => void) | null = null;
  hold() {
    this.gate = new Promise((res) => (this.release = res));
  }
  open() {
    this.release?.();
    this.gate = null;
  }
  run = async (req: LookBenchRunRequest): Promise<LookBenchResult> => {
    this.calls.push(req);
    await mkdir(join(req.outDir, 'frames'), { recursive: true });
    await mkdir(join(req.outDir, 'public/cast/characters/the-seamstress'), { recursive: true });
    await writeFile(join(req.outDir, 'frames/SH001-1.png'), PNG);
    await writeFile(join(req.outDir, 'public/cast/characters/the-seamstress/base.png'), PNG);
    await writeFile(join(req.outDir, 'anchor-character.png'), PNG);
    if (this.fail) {
      // What a bench that fails has reported by then: its anchors, the cast so far, its spend.
      req.onProgress({ spentUsd: 0.12, anchors: { character: ANCHOR, set: { ...ANCHOR, assetId: 'a2', file: 'anchor-set.png' } }, cast: [{ kind: 'character', key: 'the-seamstress', status: 'APPROVED', file: 'public/cast/characters/the-seamstress/base.png' }], notes: ['scripted progress'], channel: 'look-bench-say-what', guideVersion: 2 });
      throw new Error(this.fail);
    }
    await writeFile(join(req.outDir, 'silent.mp4'), MP4);
    await writeFile(join(req.outDir, 'scores.json'), JSON.stringify({ scripted: true }));
    if (this.stuck) await new Promise(() => undefined);
    if (this.gate) {
      await Promise.race([
        this.gate,
        new Promise((_, rej) => {
          if (req.signal.aborted) rej(req.signal.reason);
          req.signal.addEventListener('abort', () => rej(req.signal.reason), { once: true });
        }),
      ]);
    }
    const anchor = ANCHOR;
    return {
      outDir: req.outDir,
      scenes: [{ id: 'SH001', shotKey: 'SH001', styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, score: 7.6, ok: true, issues: [] }] as unknown as LookBenchResult['scenes'],
      judged: true,
      ok: true,
      notes: ['scripted run'],
      spentUsd: 0.42,
      cast: [{ kind: 'character', key: 'the-seamstress', status: 'APPROVED', file: 'public/cast/characters/the-seamstress/base.png' }],
      profile: req.profile,
      channel: 'look-bench-say-what',
      guideVersion: 2,
      threshold: 6,
      maxCostUsd: req.maxCostUsd,
      anchors: { character: anchor, set: { ...anchor, assetId: 'a2', file: 'anchor-set.png' } },
      mock: { image: true, ai: false, storage: true },
      timings: { render: 5 },
    };
  };
}

/** An AI provider that is never called, priced per input and output token (no rates: unpriced). */
function pricedAi(rates: [number, number] | null): AIProvider {
  const fail = async (): Promise<never> => {
    throw new ProviderError('fake-vision', 'not called in these tests', false);
  };
  return {
    info: { kind: 'AI', name: 'fake-vision', mock: false, rates: rates ? [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: rates[0] }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: rates[1] }] : [] },
    generateText: fail,
    generateObject: fail,
  } as AIProvider;
}

async function start(extraEnv: Record<string, string> = {}, opts: { abandonAfterMs?: number; providers?: ProviderSet; tempDir?: string } = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ...extraEnv });
  const c = createContainer(env, pino({ level: 'silent' }), { db, ...(opts.providers ? { providers: opts.providers } : {}) });
  const runner = new ScriptedRunner();
  const tempDir = opts.tempDir ?? (await mkdtemp(join(tmpdir(), 'bench-route-test-')));
  temps.push(tempDir);
  setLookBenchRunner(c, runner.run, { tempDir, ...(opts.abandonAfterMs === undefined ? {} : { abandonAfterMs: opts.abandonAfterMs }) });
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
  for (const dir of temps) await rm(dir, { recursive: true, force: true });
  temps = [];
});

type View = { runId: string; status: string; files: { path: string; url: string; contentType: string; bytes: number }[]; notes: string[]; [k: string]: unknown };

/** The run's view once it has left RUNNING. */
async function settled(app: FastifyInstance, runId: string, headers: Record<string, string> = {}): Promise<View> {
  for (let i = 0; i < 250; i++) {
    const view = (await app.inject({ method: 'GET', url: `/api/animation/look-bench/${runId}`, headers })).json<View>();
    if (view.status !== 'RUNNING') return view;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`run ${runId} is still RUNNING`);
}

describe('the look bench trigger (POST /api/animation/look-bench)', () => {
  it('starts one run in the background (202), refuses a second while it runs (409), then stores its record and files', async () => {
    const { app, runner } = await start();
    runner.hold();
    const res = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } });
    expect(res.statusCode).toBe(202);
    const started = res.json<{ runId: string; profile: string; maxCostUsd: number; startedAt: string; fresh: boolean }>();
    expect(started).toMatchObject({ profile: 'say-what', maxCostUsd: 1, fresh: false });
    expect(started.runId).toMatch(RUN_ID);
    expect(Number.isNaN(Date.parse(started.startedAt))).toBe(false);

    // While it runs: RUNNING, listed as the active run, and a second start is refused.
    const running = (await app.inject({ method: 'GET', url: `/api/animation/look-bench/${started.runId}` })).json<View>();
    expect(running).toMatchObject({ runId: started.runId, status: 'RUNNING', profile: 'say-what', maxCostUsd: 1, fresh: false, files: [], error: null });
    expect(running.notes).toEqual(expect.arrayContaining([expect.stringContaining('MOCK images')]));
    const second = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'history-economics' } });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: 'CONFLICT' });
    const listed = (await app.inject({ method: 'GET', url: '/api/animation/look-bench' })).json<{ active: { runId: string } | null; runs: { runId: string; status: string }[] }>();
    expect(listed.active).toEqual({ runId: started.runId });
    expect(listed.runs[0]).toMatchObject({ runId: started.runId, status: 'RUNNING' });

    runner.open();
    const done = await settled(app, started.runId);
    // The status shape: run.json as stored, with a same-origin URL per file.
    expect(Object.keys(done).sort()).toEqual(['anchors', 'cast', 'channel', 'error', 'files', 'finishedAt', 'fresh', 'guideVersion', 'judged', 'ledger', 'maxCostUsd', 'mock', 'notes', 'ok', 'profile', 'runId', 'scores', 'spentUsd', 'startedAt', 'startedBy', 'status', 'threshold', 'timings'].sort());
    expect(done).toMatchObject({ status: 'DONE', profile: 'say-what', maxCostUsd: 1, spentUsd: 0.42, judged: true, ok: true, channel: 'look-bench-say-what', guideVersion: 2, threshold: 6, error: null, ledger: { calls: 0, usd: 0 }, cast: [{ key: 'the-seamstress', status: 'APPROVED' }], anchors: { character: { source: 'painted' } } });
    expect(done.notes).toEqual(expect.arrayContaining(['scripted run', expect.stringContaining('MOCK AI')]));
    expect(done.files.map((f) => f.path)).toEqual(['anchor-character.png', 'frames/SH001-1.png', 'public/cast/characters/the-seamstress/base.png', 'scores.json', 'silent.mp4']);
    expect(done.files.find((f) => f.path === 'silent.mp4')).toEqual({ path: 'silent.mp4', bytes: MP4.length, contentType: 'video/mp4', url: `/api/animation/look-bench/${started.runId}/files/silent.mp4` });
    expect(done.timings).toMatchObject({ render: 5 });
    // The runner had the request's settings and a temp dir, removed after the upload.
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]).toMatchObject({ runId: started.runId, profile: 'say-what', maxCostUsd: 1, fresh: false });
    expect(existsSync(runner.calls[0]!.outDir)).toBe(false);

    // Done: another run may start.
    const next = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'history-economics', maxCostUsd: 5, fresh: true } });
    expect(next.statusCode).toBe(202);
    expect(next.json()).toMatchObject({ profile: 'history-economics', maxCostUsd: 5, fresh: true });
    expect((await settled(app, next.json<{ runId: string }>().runId)).status).toBe('DONE');
    expect(runner.calls[1]).toMatchObject({ profile: 'history-economics', maxCostUsd: 5, fresh: true });
  });

  it('refuses a cap that is not a number over 0 and at most 5, and an unknown profile (400, nothing started)', async () => {
    const { app, runner } = await start();
    for (const payload of [
      { profile: 'say-what', maxCostUsd: 0 },
      { profile: 'say-what', maxCostUsd: -1 },
      { profile: 'say-what', maxCostUsd: 5.01 },
      { profile: 'say-what', maxCostUsd: 50 },
      { profile: 'say-what', maxCostUsd: '2' },
      { profile: 'say-what', maxCostUsd: null },
      { profile: 'say-what', maxCostUsd: true },
      { profile: 'say-what', maxCostUsd: [1] },
      { profile: 'say-what', fresh: 'yes' },
      { profile: 'nope' },
      { profile: 'say-what-production' },
      {},
      { profile: 'say-what', maxCost: 2 },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    }
    expect(runner.calls).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench' })).json()).toEqual({ active: null, notes: [], runs: [] });
  });

  it("streams a run's files with their content types (the MP4 with byte ranges) and never a path outside the run", async () => {
    const { app, c } = await start();
    const runId = (await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).json<{ runId: string }>().runId;
    await settled(app, runId);
    const base = `/api/animation/look-bench/${runId}/files`;
    const png = await app.inject({ method: 'GET', url: `${base}/frames/SH001-1.png` });
    expect(png.statusCode).toBe(200);
    expect(png.headers['content-type']).toBe('image/png');
    expect(png.rawPayload.equals(PNG)).toBe(true);
    const json = await app.inject({ method: 'GET', url: `${base}/scores.json` });
    expect(json.headers['content-type']).toMatch(/^application\/json/);
    expect(json.json()).toEqual({ scripted: true });
    const ranged = await app.inject({ method: 'GET', url: `${base}/silent.mp4`, headers: { range: 'bytes=2-5' } });
    expect(ranged.statusCode).toBe(206);
    expect(ranged.headers['content-type']).toBe('video/mp4');
    expect(ranged.headers['content-range']).toBe(`bytes 2-5/${MP4.length}`);
    expect(ranged.body).toBe('2345');
    expect((await app.inject({ method: 'GET', url: `${base}/silent.mp4` })).rawPayload.equals(MP4)).toBe(true);

    // Something else in storage, beside the run and elsewhere: never reachable through the run's files.
    await c.providers.storage.put(`${LOOK_BENCH_PREFIX}/secret.json`, '{"secret":1}', { contentType: 'application/json' });
    await c.providers.storage.put('projects/p1/shared/secret.json', '{"secret":2}', { contentType: 'application/json' });
    for (const path of [
      '..%2Fsecret.json',
      '..%2F..%2F..%2Fprojects%2Fp1%2Fshared%2Fsecret.json',
      'frames%2F..%2F..%2Fsecret.json',
      'frames/..%2F..%2Fsecret.json',
      '%2e%2e%2fsecret.json',
      '%252e%252e%252fsecret.json',
      '..%5Csecret.json',
      '%2Fprojects%2Fp1%2Fshared%2Fsecret.json',
      'frames//SH001-1.png',
      'run.json',
      'nothing.png',
    ]) {
      const res = await app.inject({ method: 'GET', url: `${base}/${path}` });
      expect([400, 404], path).toContain(res.statusCode);
      expect(res.body).not.toMatch(/"secret":\s*\d/);
    }
    for (const path of ['..%2Fsecret.json', '%2e%2e%2fsecret.json', 'frames%2F..%2F..%2Fsecret.json', '%2Fprojects%2Fp1%2Fshared%2Fsecret.json']) {
      expect((await app.inject({ method: 'GET', url: `${base}/${path}` })).json(), path).toMatchObject({ error: 'BAD_PATH' });
    }
  });

  it('404s an unknown run and its files; a record left RUNNING by a stopped server reads INTERRUPTED', async () => {
    const { app, c } = await start();
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000000Z-abcdef' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench/not-a-run' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000000Z-abcdef/files/silent.mp4' })).statusCode).toBe(404);
    const runId = '20260101T000000Z-0a0b0c';
    await c.providers.storage.put(`${LOOK_BENCH_PREFIX}/${runId}/run.json`, JSON.stringify({ runId, status: 'RUNNING', profile: 'say-what', maxCostUsd: 1, fresh: false, startedAt: '2026-01-01T00:00:00.000Z', finishedAt: null, notes: [], files: [] }), { contentType: 'application/json' });
    const view = (await app.inject({ method: 'GET', url: `/api/animation/look-bench/${runId}` })).json<View>();
    expect(view.status).toBe('INTERRUPTED');
    expect(view.notes).toEqual([expect.stringContaining('no run is active in this process')]);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench' })).json()).toMatchObject({ active: null, runs: [{ runId, status: 'INTERRUPTED' }] });
  });

  it('skips a run whose record cannot be read in the list (with a note), 409s it on its own, and reads a record without files or notes', async () => {
    const { app, c } = await start();
    const put = (runId: string, body: string) => c.providers.storage.put(`${LOOK_BENCH_PREFIX}/${runId}/run.json`, body, { contentType: 'application/json' });
    await put('20260101T000001Z-aaaaaa', '{"runId": "20260101T000001Z-aaaaaa", "status": "DO');
    await put('20260101T000002Z-bbbbbb', JSON.stringify({ runId: '20260101T000009Z-ffffff', status: 'DONE' }));
    await put('20260101T000003Z-cccccc', JSON.stringify(['not', 'a', 'record']));
    await put('20260101T000004Z-dddddd', JSON.stringify({ runId: '20260101T000004Z-dddddd', status: 'DONE', profile: 'say-what' }));
    const list = (await app.inject({ method: 'GET', url: '/api/animation/look-bench' })).json<{ runs: { runId: string; status: string }[]; notes: string[] }>();
    expect(list.runs).toEqual([expect.objectContaining({ runId: '20260101T000004Z-dddddd', status: 'DONE' })]);
    expect(list.notes).toHaveLength(3);
    expect(list.notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^run 20260101T000001Z-aaaaaa skipped: .*run\.json is not JSON/),
        expect.stringMatching(/^run 20260101T000002Z-bbbbbb skipped: .*not this run's/),
        expect.stringMatching(/^run 20260101T000003Z-cccccc skipped: .*not an object/),
      ]),
    );
    const bad = await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000001Z-aaaaaa' });
    expect(bad.statusCode).toBe(409);
    expect(bad.json()).toMatchObject({ error: 'CONFLICT', message: expect.stringContaining('cannot be read') });
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000001Z-aaaaaa/files/silent.mp4' })).statusCode).toBe(409);
    const bare = (await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000004Z-dddddd' })).json<View>();
    expect(bare).toMatchObject({ runId: '20260101T000004Z-dddddd', status: 'DONE', files: [], notes: [] });
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000004Z-dddddd/files/silent.mp4' })).statusCode).toBe(404);
  });

  it('records a failed run as FAILED with its error, with what it left and what it knew (the cast, the anchors, the spend)', async () => {
    const { app, runner } = await start();
    runner.fail = 'the render failed';
    const runId = (await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'history-economics' } })).json<{ runId: string }>().runId;
    const view = await settled(app, runId);
    expect(view).toMatchObject({ status: 'FAILED', error: 'the render failed', spentUsd: 0.12, judged: null, channel: 'look-bench-say-what', guideVersion: 2, cast: [{ key: 'the-seamstress', status: 'APPROVED' }], anchors: { character: { assetId: 'a1' }, set: { assetId: 'a2' } } });
    expect(view.notes).toEqual(expect.arrayContaining(['scripted progress']));
    expect(view.files.map((f) => f.path)).toEqual(['anchor-character.png', 'frames/SH001-1.png', 'public/cast/characters/the-seamstress/base.png']);
    expect(existsSync(runner.calls[0]!.outDir)).toBe(false);
  });

  it('interrupts the run when the server stops, and says so in its record', async () => {
    const { app, c, runner } = await start();
    runner.hold();
    const runId = (await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).json<{ runId: string }>().runId;
    await app.close();
    open = open.filter((o) => o.app !== app);
    const record = JSON.parse(Buffer.from(await c.providers.storage.get(`${LOOK_BENCH_PREFIX}/${runId}/run.json`)).toString('utf8')) as View;
    expect(record).toMatchObject({ status: 'INTERRUPTED', error: 'the server stopped', files: [] });
    expect(record.notes).toEqual(expect.arrayContaining(['INTERRUPTED: the server stopped during the run']));
    expect(existsSync(runner.calls[0]!.outDir)).toBe(false);
    await c.close();
  });

  it('cancels the active run (202): it is recorded INTERRUPTED, "cancelled"; 409 once it is not running, 404 for an unknown run', async () => {
    const { app, runner } = await start();
    runner.hold();
    const runId = (await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).json<{ runId: string }>().runId;
    const cancel = await app.inject({ method: 'POST', url: `/api/animation/look-bench/${runId}/cancel` });
    expect(cancel.statusCode).toBe(202);
    expect(cancel.json()).toEqual({ runId, status: 'CANCELLING', url: `/api/animation/look-bench/${runId}` });
    const view = await settled(app, runId);
    expect(view).toMatchObject({ status: 'INTERRUPTED', error: 'cancelled', files: [] });
    expect(view.notes).toEqual(expect.arrayContaining(['INTERRUPTED: cancelled']));
    expect(existsSync(runner.calls[0]!.outDir)).toBe(false);

    // Not running any more: 409; an unknown or malformed run: 404.
    const again = await app.inject({ method: 'POST', url: `/api/animation/look-bench/${runId}/cancel` });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'CONFLICT', message: expect.stringContaining('INTERRUPTED') });
    expect((await app.inject({ method: 'POST', url: '/api/animation/look-bench/20260101T000000Z-abcdef/cancel' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/animation/look-bench/not-a-run/cancel' })).statusCode).toBe(404);
    // A finished run is not running either.
    runner.open();
    const done = (await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).json<{ runId: string }>().runId;
    expect((await settled(app, done)).status).toBe('DONE');
    expect((await app.inject({ method: 'POST', url: `/api/animation/look-bench/${done}/cancel` })).statusCode).toBe(409);
  });

  it('stops a run at its time limit (LOOK_BENCH_MAX_MINUTES), and abandons one that does not stop, so the bench is free again', async () => {
    const limited = await start({ LOOK_BENCH_MAX_MINUTES: '0.002' });
    limited.runner.hold();
    const runId = (await limited.app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).json<{ runId: string }>().runId;
    const view = await settled(limited.app, runId);
    expect(view).toMatchObject({ status: 'INTERRUPTED', error: 'the run passed its time limit of 0.002 minutes', files: [] });
    expect(view.notes).toEqual(expect.arrayContaining(['INTERRUPTED: the run passed its time limit of 0.002 minutes']));

    // A run that ignores the stop: abandoned after the grace, recorded INTERRUPTED, and the next run may start.
    const stuck = await start({}, { abandonAfterMs: 100 });
    stuck.runner.stuck = true;
    const first = (await stuck.app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).json<{ runId: string }>().runId;
    expect((await stuck.app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).statusCode).toBe(409);
    expect((await stuck.app.inject({ method: 'POST', url: `/api/animation/look-bench/${first}/cancel` })).statusCode).toBe(202);
    const gone = await settled(stuck.app, first);
    expect(gone).toMatchObject({ status: 'INTERRUPTED', error: 'cancelled' });
    expect(gone.notes).toEqual(expect.arrayContaining(['INTERRUPTED: cancelled', expect.stringContaining('abandoned')]));
    expect(existsSync(stuck.runner.calls[0]!.outDir)).toBe(false);
    stuck.runner.stuck = false;
    const next = await stuck.app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } });
    expect(next.statusCode).toBe(202);
    expect((await settled(stuck.app, next.json<{ runId: string }>().runId)).status).toBe('DONE');
  });

  it('refuses a run while a production render is running (409), and starts one once it is not', async () => {
    const { app, runner } = await start();
    const project = await db.project.create({ data: { slug: 'a-render', title: 'A render', topic: 'A topic' } });
    const job = await db.job.create({ data: { projectId: project.id, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq: 0, lockedAt: new Date(), lockedBy: 'worker-1' } });
    const refused = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'RENDER_RUNNING', message: expect.stringContaining(`A production render is running (job ${job.id})`) });
    expect(runner.calls).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench' })).json()).toEqual({ active: null, notes: [], runs: [] });

    // A render whose worker died (no heartbeat within the lock timeout) is not running; nor is a finished one.
    await db.job.update({ where: { id: job.id }, data: { lockedAt: new Date(Date.now() - 60 * 60_000) } });
    const started = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } });
    expect(started.statusCode).toBe(202);
    expect((await settled(app, started.json<{ runId: string }>().runId)).status).toBe('DONE');
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', lockedAt: null } });
    const after = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } });
    expect(after.statusCode).toBe(202);
    expect((await settled(app, after.json<{ runId: string }>().runId)).status).toBe('DONE');
  });

  it("refuses a cap that cannot cover the look judge's estimate (400, with the least cap), and a judge without a price (409)", async () => {
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai: pricedAi([1e-4, 5e-4]) };
    const judge = lookBenchJudgeEstimate({ providers, profile: 'say-what' });
    expect(judge.usd).toBeGreaterThan(1);
    expect(judge.usd).toBeLessThan(5);
    const minimum = Math.ceil(judge.usd! * 100) / 100;
    const { app, runner } = await start({}, { providers });
    const low = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what', maxCostUsd: 1 } });
    expect(low.statusCode).toBe(400);
    expect(low.json()).toMatchObject({ error: 'CAP_TOO_LOW', message: expect.stringContaining(`the cap must be at least $${minimum}`) });
    expect(runner.calls).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench' })).json()).toEqual({ active: null, notes: [], runs: [] });
    // A cap that covers it starts.
    const ok = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what', maxCostUsd: minimum } });
    expect(ok.statusCode).toBe(202);
    expect((await settled(app, ok.json<{ runId: string }>().runId)).status).toBe('DONE');

    const unpriced = await start({}, { providers: { ...createProviders(ALL_MOCK), ai: pricedAi(null) } });
    const res = await unpriced.app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what', maxCostUsd: 5 } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'JUDGE_UNPRICED' });
    expect(unpriced.runner.calls).toHaveLength(0);
  });

  it("sweeps the temp dirs a crash left behind once they are 6 hours old, at startup and before each run (only the bench's, only dirs)", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'bench-route-sweep-'));
    temps.push(tempDir);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60_000);
    const make = async (name: string, hours: number, dir = true) => {
      const path = join(tempDir, name);
      if (dir) {
        await mkdir(join(path, 'frames'), { recursive: true });
        await writeFile(join(path, 'frames', 'SH001-1.png'), PNG);
      } else await writeFile(path, PNG);
      await utimes(path, hoursAgo(hours), hoursAgo(hours));
    };
    await make('look-bench-20260101T000000Z-aaaaaa-x1', 7);
    await make('look-bench-20260101T000000Z-bbbbbb-x2', 1);
    await make('someone-else-x3', 7);
    await make('look-bench-a-file', 7, false);
    expect(await sweepStaleBenchDirs(tempDir, Date.now() - 2 * 60 * 60_000)).toEqual([]);

    // At startup.
    const { app } = await start({}, { tempDir });
    for (let i = 0; i < 100 && existsSync(join(tempDir, 'look-bench-20260101T000000Z-aaaaaa-x1')); i++) await new Promise((res) => setTimeout(res, 20));
    expect((await readdir(tempDir)).sort()).toEqual(['look-bench-20260101T000000Z-bbbbbb-x2', 'look-bench-a-file', 'someone-else-x3']);

    // Before a run.
    await make('look-bench-20260101T000000Z-cccccc-x4', 6.5);
    const runId = (await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).json<{ runId: string }>().runId;
    expect((await settled(app, runId)).status).toBe('DONE');
    expect((await readdir(tempDir)).sort()).toEqual(['look-bench-20260101T000000Z-bbbbbb-x2', 'look-bench-a-file', 'someone-else-x3']);
  });

  it('is behind the dashboard auth like every /api route', async () => {
    const { app, runner } = await start({ DASHBOARD_PASSWORD: PASSWORD });
    expect((await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000000Z-abcdef' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/animation/look-bench/20260101T000000Z-abcdef/files/silent.mp4' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/animation/look-bench/20260101T000000Z-abcdef/cancel' })).statusCode).toBe(401);
    expect(runner.calls).toHaveLength(0);
    const res = await app.inject({ method: 'POST', url: '/api/animation/look-bench', payload: { profile: 'say-what', maxCostUsd: 2.5 }, headers: { ...AUTH, 'x-studio-action': '1' } });
    expect(res.statusCode).toBe(202);
    const view = await settled(app, res.json<{ runId: string }>().runId, AUTH);
    expect(view).toMatchObject({ status: 'DONE', startedBy: 'admin', maxCostUsd: 2.5 });
    expect((await app.inject({ method: 'GET', url: view.files[0]!.url, headers: AUTH })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: view.files[0]!.url })).statusCode).toBe(401);
  });
});
