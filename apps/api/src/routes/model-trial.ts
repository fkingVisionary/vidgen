import { randomBytes } from 'node:crypto';
import { MODEL_TRIAL_MODELS, SAY_WHAT_MODEL_TRIAL, getEffectiveGuide, runModelTrial, trialPicturesPerModel, type ModelTrialCell, type ModelTrialOptions, type ModelTrialResult } from '@docengine/animation';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import { RUNWARE_MODELS } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { isRunFilePath } from './bench.ts';

/**
 * The drawing model comparison (MODEL-1) in production: story 1's people,
 * poses and places drawn by each candidate image model
 * (modules/animation/src/bench/models.ts), inside the API process where the
 * providers are, started by the owner from the channel's page, under a hard
 * cap. Nothing is stored in the library: each picture goes to storage under
 * bench/models/<runId>/ as soon as it is drawn, and run.json says how far the
 * run is, so the page shows the grid filling in.
 *
 *   POST /api/animation/model-trial                 { maxCostUsd? } → 202 { runId, … } (409: one is running)
 *   GET  /api/animation/model-trial                 the recent runs, and the one running now
 *   GET  /api/animation/model-trial/:runId          run.json, with a URL for each picture
 *   GET  /api/animation/model-trial/:runId/files/*  one picture of the run
 *   POST /api/animation/model-trial/:runId/cancel   stop the run → 202 (409: not running)
 *
 * One run at a time. A run past MODEL_TRIAL_MAX_MINUTES is stopped; a record
 * still RUNNING with no run active in this process is shown INTERRUPTED (the
 * server restarted during it).
 */

export const MODEL_TRIAL_PREFIX = 'bench/models';
/** The most one run may spend (USD), and what it spends when the request does not say. */
export const MODEL_TRIAL_MAX_COST_USD = 5;
export const MODEL_TRIAL_DEFAULT_COST_USD = 5;
const MODEL_TRIAL_MAX_MINUTES = 40;
const RUN_ID = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const RECENT = 10;

const StartBody = z.object({ maxCostUsd: z.number().positive().max(MODEL_TRIAL_MAX_COST_USD).default(MODEL_TRIAL_DEFAULT_COST_USD) }).strict();

export type ModelTrialStatus = 'RUNNING' | 'DONE' | 'FAILED' | 'INTERRUPTED';
const STATUSES: readonly string[] = ['RUNNING', 'DONE', 'FAILED', 'INTERRUPTED'] satisfies ModelTrialStatus[];

/** run.json: a run as it is stored. */
export interface ModelTrialRecord {
  runId: string;
  status: ModelTrialStatus;
  maxCostUsd: number;
  startedAt: string;
  finishedAt: string | null;
  startedBy: string;
  mock: { image: boolean; ai: boolean; storage: boolean };
  /** The models compared, in the grid's order, with their names. */
  models: { model: string; label: string }[];
  /** The pictures the run makes (per model × models). */
  planned: number;
  spentUsd: number;
  channel: string | null;
  guideVersion: number | null;
  period: string | null;
  cells: ModelTrialCell[];
  summary: ModelTrialResult['models'];
  notes: string[];
  error: string | null;
}

/** Tests: the runner a container's routes use instead of the comparison itself. */
const runners = new WeakMap<AppContainer, (o: ModelTrialOptions) => Promise<ModelTrialResult>>();
export function setModelTrialRunner(c: AppContainer, runner: (o: ModelTrialOptions) => Promise<ModelTrialResult>): void {
  runners.set(c, runner);
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const newRunId = () => `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`;
const runPrefix = (runId: string) => `${MODEL_TRIAL_PREFIX}/${runId}`;
const fileUrl = (runId: string, path: string) => `/api/animation/model-trial/${runId}/files/${path.split('/').map(encodeURIComponent).join('/')}`;

export async function modelTrialRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const runner = runners.get(c) ?? runModelTrial;
  const storage = c.providers.storage;
  let active: { runId: string; controller: AbortController; stopped: string | null } | null = null;

  /** Record writes, one after another (the last one wins), never failing the run. */
  let writing: Promise<void> = Promise.resolve();
  const writeRecord = (r: ModelTrialRecord) => {
    const body = JSON.stringify(r, null, 2);
    writing = writing.then(async () => void (await storage.put(`${runPrefix(r.runId)}/run.json`, body, { contentType: 'application/json' }))).catch((err: unknown) => c.logger.warn({ err, runId: r.runId }, 'model trial: its record could not be stored'));
    return writing;
  };
  const readRecord = async (runId: string): Promise<ModelTrialRecord | null> => {
    const key = `${runPrefix(runId)}/run.json`;
    if (!RUN_ID.test(runId) || !(await storage.head(key))) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(await storage.get(key)).toString('utf8'));
    } catch (err) {
      throw new ConflictError(`The record of model trial ${runId} cannot be read (${message(err)})`);
    }
    const r = parsed as Partial<ModelTrialRecord> | null;
    if (!r || typeof r !== 'object' || r.runId !== runId || typeof r.status !== 'string' || !STATUSES.includes(r.status)) throw new ConflictError(`The record of model trial ${runId} cannot be read`);
    return r as ModelTrialRecord;
  };
  /** As the API shows it: INTERRUPTED when it says RUNNING and no run is active here; a URL for each picture. */
  const view = (r: ModelTrialRecord) => {
    const lost = r.status === 'RUNNING' && active?.runId !== r.runId;
    const url = (path: string | null) => (path ? fileUrl(r.runId, path) : null);
    return {
      ...r,
      status: lost ? ('INTERRUPTED' as const) : r.status,
      notes: lost ? [...(r.notes ?? []), 'INTERRUPTED: the server stopped or restarted during the run'] : (r.notes ?? []),
      cells: (r.cells ?? []).map((cell) => ({ ...cell, urls: cell.files ? { preview: url(cell.files.preview), original: url(cell.files.original), sprite: url(cell.files.sprite) } : null })),
    };
  };

  app.addHook('onClose', async () => {
    if (active && !active.controller.signal.aborted) {
      active.stopped = 'the server stopped';
      active.controller.abort(new Error(active.stopped));
    }
    await writing;
  });

  /** Start a run: 202 at once, the drawing in the background (409 while one is running). */
  app.post('/api/animation/model-trial', async (req, reply) => {
    const body = StartBody.parse(req.body ?? {});
    if (active) throw new ConflictError('A drawing model comparison is already running: one at a time');
    const runId = newRunId();
    const controller = new AbortController();
    const run = { runId, controller, stopped: null as string | null };
    active = run;
    const fixture = SAY_WHAT_MODEL_TRIAL;
    const models = [...MODEL_TRIAL_MODELS];
    const record: ModelTrialRecord = {
      runId,
      status: 'RUNNING',
      maxCostUsd: body.maxCostUsd,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      startedBy: actorOf(req),
      mock: { image: c.providers.image.info.mock, ai: c.providers.ai.info.mock, storage: storage.info.mock },
      models: models.map((model) => ({ model, label: RUNWARE_MODELS[model]?.label ?? model })),
      planned: trialPicturesPerModel(fixture) * models.length,
      spentUsd: 0,
      channel: fixture.channel,
      guideVersion: null,
      period: fixture.period,
      cells: [],
      summary: [],
      notes: [],
      error: null,
    };
    try {
      await storage.put(`${runPrefix(runId)}/run.json`, JSON.stringify(record, null, 2), { contentType: 'application/json' });
    } catch (err) {
      active = null;
      throw new DomainError(`The run's record could not be stored, so nothing was started: ${message(err)}`, 503, 'STORAGE_UNAVAILABLE');
    }
    req.log.info({ runId, maxCostUsd: body.maxCostUsd, actor: record.startedBy }, 'model trial started');
    const timer = setTimeout(() => {
      run.stopped = `the run passed its time limit of ${MODEL_TRIAL_MAX_MINUTES} minutes`;
      controller.abort(new Error(run.stopped));
    }, MODEL_TRIAL_MAX_MINUTES * 60_000);
    timer.unref();
    void (async () => {
      let result: ModelTrialResult | null = null;
      let error: unknown = null;
      let last = record;
      try {
        result = await runner({
          db: c.db,
          providers: c.providers,
          runId,
          maxCostUsd: body.maxCostUsd,
          fixture,
          models,
          signal: controller.signal,
          save: async (path, bytes, contentType) => {
            if (!isRunFilePath(path)) throw new Error(`not a path inside a run: ${path}`);
            await storage.put(`${runPrefix(runId)}/${path}`, bytes, { contentType });
          },
          onProgress: (p) => {
            last = { ...last, spentUsd: Math.round(p.spentUsd * 1e4) / 1e4, cells: p.cells, notes: p.notes };
            void writeRecord(last);
          },
          // The check's model named, so its calls are priced at its own rate (unnamed, the cap would price each at the
          // dearest model's): ANIMATION_QA_MODEL, else the writing model, which is what runs when it is unset.
          qaModel: c.env.ANIMATION_QA_MODEL ?? c.env.AI_MODEL,
        });
      } catch (err) {
        error = err;
      } finally {
        clearTimeout(timer);
      }
      const stopped = controller.signal.aborted;
      const final: ModelTrialRecord = {
        ...last,
        status: stopped ? 'INTERRUPTED' : error ? 'FAILED' : 'DONE',
        finishedAt: new Date().toISOString(),
        ...(result ? { spentUsd: result.spentUsd, cells: result.cells, summary: result.models, guideVersion: result.guideVersion } : {}),
        notes: [...(result?.notes ?? last.notes), ...(stopped ? [`INTERRUPTED: ${run.stopped ?? 'stopped'}`] : [])],
        error: stopped ? (run.stopped ?? 'stopped') : error ? message(error) : null,
      };
      await writeRecord(final);
      if (active === run) active = null;
      c.logger.info({ runId, status: final.status, spentUsd: final.spentUsd, error: final.error }, 'model trial finished');
    })();
    return reply.code(202).send({ runId, maxCostUsd: body.maxCostUsd, startedAt: record.startedAt, planned: record.planned, url: `/api/animation/model-trial/${runId}` });
  });

  /** The recent runs, newest first, and the one running now. */
  app.get('/api/animation/model-trial', async () => {
    const ids = [...new Set((await storage.list(`${MODEL_TRIAL_PREFIX}/`)).map((o) => o.key.slice(MODEL_TRIAL_PREFIX.length + 1).split('/')[0]!))]
      .filter((id) => RUN_ID.test(id))
      .sort()
      .reverse()
      .slice(0, RECENT);
    const runs = (await Promise.all(ids.map((id) => readRecord(id).catch(() => null)))).filter((r): r is ModelTrialRecord => r !== null).map(view);
    // The model the channel draws with now: its guide's, else the provider's default.
    const guide = await getEffectiveGuide(c.db, SAY_WHAT_MODEL_TRIAL.channel).catch(() => null);
    return {
      active: active ? { runId: active.runId } : null,
      inUse: guide?.content.profile.production.imageModel ?? c.providers.image.defaults.model,
      models: MODEL_TRIAL_MODELS.map((model) => ({ model, label: RUNWARE_MODELS[model]?.label ?? model })),
      picturesPerModel: trialPicturesPerModel(SAY_WHAT_MODEL_TRIAL),
      defaultCostUsd: MODEL_TRIAL_DEFAULT_COST_USD,
      runs: runs.map((r) => ({ runId: r.runId, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt, spentUsd: r.spentUsd, drawn: r.cells.filter((x) => x.files).length, planned: r.planned, url: `/api/animation/model-trial/${r.runId}` })),
    };
  });

  /** Stop the run going on now: it is recorded INTERRUPTED (404: no such run; 409: it is not running). */
  app.post('/api/animation/model-trial/:runId/cancel', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    if (active && active.runId === runId) {
      active.stopped = 'cancelled';
      active.controller.abort(new Error('cancelled'));
      req.log.info({ runId, actor: actorOf(req) }, 'model trial cancelled');
      return reply.code(202).send({ runId, status: 'CANCELLING' });
    }
    const record = await readRecord(runId);
    if (!record) throw new NotFoundError('Model trial', runId);
    throw new ConflictError(`Model trial ${runId} is not running (${view(record).status})`);
  });

  app.get('/api/animation/model-trial/:runId', async (req) => {
    const { runId } = req.params as { runId: string };
    const record = await readRecord(runId);
    if (!record) throw new NotFoundError('Model trial', runId);
    return view(record);
  });

  /** One picture of a run: only a file one of its cells lists. */
  app.get('/api/animation/model-trial/:runId/files/*', async (req, reply) => {
    const { runId, '*': path } = req.params as { runId: string; '*': string };
    if (!isRunFilePath(path)) throw new DomainError(`Not a path inside a run: "${path.slice(0, 200)}"`, 400, 'BAD_PATH');
    const record = await readRecord(runId);
    if (!record) throw new NotFoundError('Model trial', runId);
    // A picture of a cell still being written is listed once it is stored (the cell lists it after its save).
    const listed = (record.cells ?? []).some((cell) => cell.files && [cell.files.preview, cell.files.original, cell.files.sprite].includes(path));
    if (!listed) throw new NotFoundError(`Picture of model trial ${runId}`, path);
    let bytes: Uint8Array;
    try {
      bytes = await storage.get(`${runPrefix(runId)}/${path}`);
    } catch (err) {
      throw new ConflictError(`The picture is not in storage (${message(err)})`);
    }
    return reply
      .header('cache-control', 'private, max-age=3600')
      .type(path.endsWith('.jpg') ? 'image/jpeg' : 'image/png')
      .send(Buffer.from(bytes));
  });
}
