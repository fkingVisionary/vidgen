import { randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, relative, sep } from 'node:path';
import { DEFAULT_ANIMATION_RENDER_CONFIG, LOOK_BENCH_PROFILES, lookBenchCapRefusal, runLookBench, type LookBenchProfile, type LookBenchProgress, type LookBenchResult } from '@docengine/animation';
import { roundUsd } from '@docengine/core';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { sendRanged } from '../media.ts';

/**
 * The look bench in production: the bench (modules/animation/src/bench)
 * run inside the API process, where the providers are, triggered over the
 * authenticated API with a hard cap, its outputs read back through the same
 * API. It uses the container's providers and the ANIMATION_RENDER settings
 * (ANIMATION_QA_MODEL, ANIMATION_LOOK_THRESHOLD, the render's browser and
 * frame size), but renders with two browser tabs, and never while a
 * production render is running (409): it does not compete with one.
 *
 *   POST /api/animation/look-bench                  { profile, maxCostUsd?, fresh? } → 202 { runId, … } (400: the cap cannot cover the look judge)
 *   GET  /api/animation/look-bench                  the recent runs
 *   GET  /api/animation/look-bench/:runId           run.json, with a URL for each file
 *   GET  /api/animation/look-bench/:runId/files/*   one file of the run (the MP4 with byte ranges)
 *   POST /api/animation/look-bench/:runId/cancel    stop the active run → 202 (409: not active)
 *
 * One run at a time, in the background; its state is only in storage
 * (bench/look/<runId>/run.json: RUNNING at the start, DONE or FAILED at the
 * end, INTERRUPTED when it is stopped: cancelled, past its time limit of
 * LOOK_BENCH_MAX_MINUTES, or the server stopping) and an in-process flag. A
 * stopped run that does not stop within a minute is abandoned, so it never
 * holds the bench until a restart. A record still RUNNING while no run is
 * active in this process is reported INTERRUPTED (the server restarted
 * during it). The run's local files are in a temp dir, uploaded under
 * bench/look/<runId>/ and then removed; a temp dir a crash left behind is
 * swept at startup and before each run once it is 6 hours old.
 */

export const LOOK_BENCH_PREFIX = 'bench/look';
/** The most one run may spend (USD), and what it may spend when the request does not say. */
export const LOOK_BENCH_MAX_COST_USD = 5;
export const LOOK_BENCH_DEFAULT_COST_USD = 1;
/** How long a server that is stopping waits for the run it interrupts to write its record. */
const STOP_WAIT_MS = 15_000;
/** The bench renders with this many browser tabs (not ANIMATION_RENDER_CONCURRENCY): it leaves the machine to production. */
const LOOK_BENCH_RENDER_TABS = 2;
/** A run's temp dir (look-bench-<runId>-…) left behind by a crash is removed once it is this old. */
const STALE_TEMP_MS = 6 * 60 * 60_000;
const TEMP_PREFIX = 'look-bench-';
/** How long a stopped run has to stop before it is abandoned (recorded INTERRUPTED, the bench free again). */
const ABANDON_AFTER_MS = 60_000;
/** Why a run was stopped: its INTERRUPTED record's error. */
const SERVER_STOPPED = 'the server stopped';
const CANCELLED = 'cancelled';
const RUN_ID = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const FILE_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const RECENT = 20;

const StartBody = z
  .object({
    profile: z.enum(LOOK_BENCH_PROFILES),
    maxCostUsd: z.number().positive().max(LOOK_BENCH_MAX_COST_USD).default(LOOK_BENCH_DEFAULT_COST_USD),
    fresh: z.boolean().default(false),
  })
  .strict();

export type LookBenchStatus = 'RUNNING' | 'DONE' | 'FAILED' | 'INTERRUPTED';
const STATUSES: readonly string[] = ['RUNNING', 'DONE', 'FAILED', 'INTERRUPTED'] satisfies LookBenchStatus[];

export interface LookBenchFile {
  /** Relative to the run (frames/SH001-1.png, public/cast/sets/…png, silent.mp4). */
  path: string;
  bytes: number;
  contentType: string;
}

/** run.json: a run as it is stored. */
export interface LookBenchRecord {
  runId: string;
  status: LookBenchStatus;
  profile: LookBenchProfile;
  maxCostUsd: number;
  fresh: boolean;
  startedAt: string;
  finishedAt: string | null;
  startedBy: string;
  /** MOCK providers: their pictures are placeholders, a MOCK AI checks and judges nothing, MOCK storage is lost on a restart. */
  mock: { image: boolean; ai: boolean; storage: boolean };
  /** What the cap counted (estimates, the recorded cost where higher), USD. */
  spentUsd: number | null;
  /** What the provider_calls ledger recorded for the run's calls, USD. */
  ledger: { calls: number; usd: number; imageUsd: number; aiUsd: number } | null;
  judged: boolean | null;
  ok: boolean | null;
  threshold: number | null;
  channel: string | null;
  guideVersion: number | null;
  anchors: LookBenchResult['anchors'] | null;
  scores: LookBenchResult['scenes'];
  cast: LookBenchResult['cast'];
  notes: string[];
  /** Wall time of each step, ms. */
  timings: Record<string, number>;
  error: string | null;
  files: LookBenchFile[];
}

export interface LookBenchRunRequest {
  runId: string;
  profile: LookBenchProfile;
  maxCostUsd: number;
  fresh: boolean;
  /** A temp dir for the run's files (uploaded, then removed, by the route). */
  outDir: string;
  signal: AbortSignal;
  /** What the run knows so far (a run that fails, or is stopped, keeps the latest in its record). */
  onProgress: (progress: LookBenchProgress) => void;
}
export type LookBenchRunner = (run: LookBenchRunRequest) => Promise<LookBenchResult>;

const runners = new WeakMap<AppContainer, { runner: LookBenchRunner; abandonAfterMs?: number; tempDir?: string }>();

/** The run going on in this process (one at a time). */
interface ActiveRun {
  runId: string;
  controller: AbortController;
  /** Why it was stopped (SERVER_STOPPED, CANCELLED, the time limit), once it is. */
  stopped: string | null;
  /** Stops it at its time limit. */
  timer: NodeJS.Timeout | null;
  /** Settles once its final record is written. */
  done: Promise<void> | null;
}

/** Tests: the runner a container's bench routes use instead of the bench itself (set before the app is built), how soon a stopped run that does not stop is abandoned, and where the runs' temp dirs go (and are swept). */
export function setLookBenchRunner(c: AppContainer, runner: LookBenchRunner, opts: { abandonAfterMs?: number; tempDir?: string } = {}): void {
  runners.set(c, { runner, ...opts });
}

/**
 * Removes the run temp dirs (look-bench-…) under `dir` that are older than
 * 6 hours: what a crash or a kill left behind (a run removes its own). Only
 * directories (never a link), and nothing it cannot read; returns their names.
 */
export async function sweepStaleBenchDirs(dir: string, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return removed;
  }
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith(TEMP_PREFIX)) continue;
    const path = join(dir, e.name);
    try {
      if (now - (await stat(path)).mtimeMs < STALE_TEMP_MS) continue;
      await rm(path, { recursive: true, force: true });
      removed.push(e.name);
    } catch {
      // Gone already, or not ours to read: left alone.
    }
  }
  return removed;
}

/** The bench with the container's providers and the ANIMATION_RENDER settings. */
const benchRunner =
  (c: AppContainer): LookBenchRunner =>
  (run) =>
    runLookBench({
      db: c.db,
      providers: c.providers,
      outDir: run.outDir,
      profile: run.profile,
      fresh: run.fresh,
      runId: run.runId,
      maxCostUsd: run.maxCostUsd,
      signal: run.signal,
      onProgress: run.onProgress,
      width: DEFAULT_ANIMATION_RENDER_CONFIG.width,
      height: DEFAULT_ANIMATION_RENDER_CONFIG.height,
      threshold: c.env.ANIMATION_LOOK_THRESHOLD,
      ...(c.env.ANIMATION_QA_MODEL ? { qaModel: c.env.ANIMATION_QA_MODEL } : {}),
      concurrency: LOOK_BENCH_RENDER_TABS,
      mockAiHint: '',
    });

const CONTENT_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.mp4': 'video/mp4', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
const contentTypeOf = (path: string) => CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const newRunId = () => `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`;
const runPrefix = (runId: string) => `${LOOK_BENCH_PREFIX}/${runId}`;
const fileUrl = (runId: string, path: string) => `/api/animation/look-bench/${runId}/files/${path.split('/').map(encodeURIComponent).join('/')}`;

/** A path inside a run: relative, plain segments only (no "..", ".", empty, absolute, backslash or still-encoded part). */
export function isRunFilePath(path: string): boolean {
  return path.length > 0 && path.length <= 512 && FILE_PATH.test(path) && path.split('/').every((s) => s !== '.' && s !== '..');
}

function mockNotes(mock: LookBenchRecord['mock']): string[] {
  return [
    ...(mock.image ? ['MOCK images: the image provider is MOCK, so every picture is a placeholder'] : []),
    ...(mock.ai ? ['MOCK AI: the AI provider is MOCK, so no vision check or look judge runs'] : []),
    ...(mock.storage ? ["MOCK storage: the run's files are in this process's memory and are lost on a restart"] : []),
  ];
}

async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
}

export async function benchRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const scripted = runners.get(c);
  const runner = scripted?.runner ?? benchRunner(c);
  const abandonAfterMs = scripted?.abandonAfterMs ?? ABANDON_AFTER_MS;
  const tempDir = scripted?.tempDir ?? tmpdir();
  /** The stale temp dirs a crash left behind, removed (at startup and before each run). */
  const sweep = async () => {
    const removed = await sweepStaleBenchDirs(tempDir);
    if (removed.length) c.logger.info({ removed }, 'look bench: stale temp dirs removed');
  };
  void sweep().catch((err: unknown) => c.logger.warn({ err }, 'look bench: the stale temp dirs could not be swept'));
  const maxMinutes = c.env.LOOK_BENCH_MAX_MINUTES;
  const storage = c.providers.storage;
  let active: ActiveRun | null = null;
  /** Stops a run (once): the bench sees the abort, and its record says why. */
  const stop = (run: ActiveRun, reason: string) => {
    if (run.controller.signal.aborted) return;
    run.stopped = reason;
    run.controller.abort(new Error(reason));
  };

  const writeRecord = (r: LookBenchRecord) => storage.put(`${runPrefix(r.runId)}/run.json`, JSON.stringify(r, null, 2), { contentType: 'application/json' });
  /** A run's stored record (null: none); one that cannot be read (not JSON, not this run's, no known status) is a 409. */
  const readRecord = async (runId: string): Promise<LookBenchRecord | null> => {
    const key = `${runPrefix(runId)}/run.json`;
    if (!(await storage.head(key))) return null;
    const malformed = (why: string) => new ConflictError(`The record of look bench run ${runId} cannot be read (${why})`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(await storage.get(key)).toString('utf8'));
    } catch (err) {
      throw malformed(`run.json is not JSON: ${message(err)}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw malformed('run.json is not an object');
    const r = parsed as Partial<LookBenchRecord>;
    if (r.runId !== runId) throw malformed("run.json is not this run's");
    if (typeof r.status !== 'string' || !STATUSES.includes(r.status)) throw malformed(`run.json has no known status (${String(r.status).slice(0, 40)})`);
    return r as LookBenchRecord;
  };
  /** The stored record as the API shows it: INTERRUPTED when it says RUNNING and no run is active here; a URL per file (none listed: none). */
  const view = (r: LookBenchRecord) => {
    const lost = r.status === 'RUNNING' && active?.runId !== r.runId;
    const notes = Array.isArray(r.notes) ? r.notes : [];
    const files = Array.isArray(r.files) ? r.files : [];
    return {
      ...r,
      status: lost ? ('INTERRUPTED' as const) : r.status,
      notes: lost ? [...notes, 'INTERRUPTED: no run is active in this process (the server stopped or restarted during it); its record still says RUNNING'] : notes,
      files: files.map((f) => ({ ...f, url: fileUrl(r.runId, f.path) })),
    };
  };
  const ledgerOf = async (runId: string): Promise<LookBenchRecord['ledger']> => {
    const rows = await c.db.providerCall.findMany({ where: { request: { path: ['lookBench'], equals: runId } }, select: { kind: true, actualCostUsd: true, estimatedCostUsd: true } });
    const cost = (r: (typeof rows)[number]) => Number(r.actualCostUsd ?? r.estimatedCostUsd ?? 0);
    const sum = (kind?: string) => roundUsd(rows.filter((r) => !kind || r.kind === kind).reduce((n, r) => n + cost(r), 0));
    return { calls: rows.length, usd: sum(), imageUsd: sum('IMAGE'), aiUsd: sum('AI') };
  };
  /** The run's files, uploaded under its prefix (streamed where the storage can). */
  const upload = async (runId: string, dir: string): Promise<LookBenchFile[]> => {
    const out: LookBenchFile[] = [];
    for (const path of await filesIn(dir)) {
      if (!isRunFilePath(path) || path === 'run.json') continue;
      const local = join(dir, path);
      const key = `${runPrefix(runId)}/${path}`;
      const contentType = contentTypeOf(path);
      if (storage.putFile) await storage.putFile(key, local, { contentType });
      else await storage.put(key, new Uint8Array(await readFile(local)), { contentType });
      out.push({ path, bytes: (await stat(local)).size, contentType });
    }
    return out;
  };

  /**
   * One run, in the background: the bench, the upload, the temp dir removed, then the final record — the last
   * thing it does, so a client that reads DONE, FAILED or INTERRUPTED finds the temp dir gone and may start the
   * next run (`release` frees the one-at-a-time slot as soon as the record is stored). A run that has not
   * stopped `abandonAfterMs` after it was stopped is abandoned: recorded INTERRUPTED, the slot freed (what it
   * still does is ignored; its calls stay under its cap).
   */
  const execute = async (record: LookBenchRecord, run: ActiveRun, release: () => void): Promise<void> => {
    const { controller } = run;
    const t0 = Date.now();
    let outDir: string | null = null;
    let result: LookBenchResult | null = null;
    let error: unknown = null;
    let files: LookBenchFile[] = [];
    let uploadMs = 0;
    let progress: LookBenchProgress | null = null;
    let abandoned = false;
    let abandonTimer: NodeJS.Timeout | null = null;
    const giveUp = new Promise<never>((_, reject) => {
      const arm = () => {
        abandonTimer = setTimeout(() => {
          abandoned = true;
          reject(new Error(`${run.stopped ?? 'stopped'}: the run did not stop within ${Math.round(abandonAfterMs / 1000)} s and was abandoned`));
        }, abandonAfterMs);
        abandonTimer.unref();
      };
      if (controller.signal.aborted) arm();
      else controller.signal.addEventListener('abort', arm, { once: true });
    });
    giveUp.catch(() => undefined);
    try {
      await sweep().catch((err: unknown) => c.logger.warn({ err }, 'look bench: the stale temp dirs could not be swept'));
      outDir = await mkdtemp(join(tempDir, `${TEMP_PREFIX}${record.runId}-`));
      const bench = runner({ runId: record.runId, profile: record.profile, maxCostUsd: record.maxCostUsd, fresh: record.fresh, outDir, signal: controller.signal, onProgress: (p) => (progress = p) });
      bench.catch(() => undefined);
      result = await Promise.race([bench, giveUp]);
    } catch (err) {
      error = err;
    } finally {
      if (abandonTimer) clearTimeout(abandonTimer);
    }
    // Stopped: it did not finish (one that finished as it was stopped is DONE, its files uploaded).
    const stopped = error !== null && controller.signal.aborted;
    // What a failed run left is uploaded too (the cast pictures of a run whose render failed); a stopped one is not.
    if (outDir && !stopped) {
      const u0 = Date.now();
      try {
        files = await upload(record.runId, outDir);
      } catch (err) {
        error ??= err;
      }
      uploadMs = Date.now() - u0;
    }
    const ledger = await ledgerOf(record.runId).catch(() => null);
    // A run that did not finish keeps what it reported last: its spend, anchors, cast and notes so far.
    const known: LookBenchProgress | null = result ?? progress;
    const final: LookBenchRecord = {
      ...record,
      status: error === null ? 'DONE' : stopped ? 'INTERRUPTED' : 'FAILED',
      finishedAt: new Date().toISOString(),
      spentUsd: known?.spentUsd ?? null,
      ledger,
      judged: result?.judged ?? null,
      ok: result?.ok ?? null,
      threshold: result?.threshold ?? null,
      channel: known?.channel ?? null,
      guideVersion: known?.guideVersion ?? null,
      anchors: known?.anchors ?? null,
      scores: result?.scenes ?? [],
      cast: known?.cast ?? [],
      notes: [
        ...record.notes,
        ...(known?.notes ?? []),
        ...(stopped ? [`INTERRUPTED: ${run.stopped === SERVER_STOPPED ? 'the server stopped during the run' : (run.stopped ?? 'stopped')}`] : []),
        ...(abandoned ? [`the run did not stop within ${Math.round(abandonAfterMs / 1000)} s of being stopped: abandoned, so the bench is free (a step it was in may still finish in the background, under its cap)`] : []),
      ],
      timings: { ...(result?.timings ?? {}), ...(outDir && !stopped ? { upload: uploadMs } : {}), run: Date.now() - t0 },
      error: error === null ? null : stopped ? (run.stopped ?? message(error)) : message(error),
      files,
    };
    if (outDir) await rm(outDir, { recursive: true, force: true }).catch(() => undefined);
    try {
      await writeRecord(final);
    } catch (err) {
      c.logger.error({ err, runId: record.runId }, 'look bench: the final run record could not be stored');
    }
    release();
    c.logger.info({ runId: record.runId, status: final.status, spentUsd: final.spentUsd, ledgerUsd: ledger?.usd ?? null, judged: final.judged, ok: final.ok, error: final.error }, 'look bench finished');
  };

  // A server that stops interrupts the run (its record says so) and waits a little for it to write that.
  app.addHook('onClose', async () => {
    const run = active;
    if (!run) return;
    stop(run, SERVER_STOPPED);
    await Promise.race([run.done, new Promise((res) => setTimeout(res, STOP_WAIT_MS).unref())]);
  });

  /** A production render running now (its worker heart-beating within the lock timeout), if any. */
  const productionRender = () =>
    c.db.job.findFirst({
      where: { type: 'ANIMATION_RENDER', status: 'RUNNING', OR: [{ lockedAt: null }, { lockedAt: { gte: new Date(Date.now() - c.env.JOB_LOCK_TIMEOUT_MS) } }] },
      select: { id: true },
    });

  /** Start a run: 202 at once, the run in the background (400: the cap cannot cover the look judge; 409 while one is running, or while a production render is). */
  app.post('/api/animation/look-bench', async (req, reply) => {
    const body = StartBody.parse(req.body ?? {});
    // The look judge's estimate is held back from the start of the run: a cap that cannot cover it at all is refused here.
    const refused = lookBenchCapRefusal({ providers: c.providers, profile: body.profile, maxCostUsd: body.maxCostUsd, ...(c.env.ANIMATION_QA_MODEL ? { qaModel: c.env.ANIMATION_QA_MODEL } : {}) });
    if (refused) throw new DomainError(refused.message, refused.minimumUsd === null ? 409 : 400, refused.minimumUsd === null ? 'JUDGE_UNPRICED' : 'CAP_TOO_LOW');
    if (active) throw new ConflictError(`A look bench run is already running (${active.runId}): one at a time`);
    const controller = new AbortController();
    const runId = newRunId();
    // Taken before anything is awaited: a second request at the same moment gets the 409.
    const run: ActiveRun = { runId, controller, stopped: null, timer: null, done: null };
    active = run;
    // The bench never competes with a production render for the machine: it waits until none is running.
    let render: { id: string } | null;
    try {
      render = await productionRender();
    } catch (err) {
      active = null;
      throw err;
    }
    if (render) {
      active = null;
      throw new DomainError(`A production render is running (job ${render.id}): the look bench does not compete with it; start it again once the render is done`, 409, 'RENDER_RUNNING');
    }
    const mock = { image: c.providers.image.info.mock, ai: c.providers.ai.info.mock, storage: storage.info.mock };
    const record: LookBenchRecord = {
      runId,
      status: 'RUNNING',
      profile: body.profile,
      maxCostUsd: body.maxCostUsd,
      fresh: body.fresh,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      startedBy: actorOf(req),
      mock,
      spentUsd: null,
      ledger: null,
      judged: null,
      ok: null,
      threshold: null,
      channel: null,
      guideVersion: null,
      anchors: null,
      scores: [],
      cast: [],
      notes: mockNotes(mock),
      timings: {},
      error: null,
      files: [],
    };
    try {
      await writeRecord(record);
    } catch (err) {
      active = null;
      throw new DomainError(`The run's record could not be stored, so nothing was started: ${message(err)}`, 503, 'STORAGE_UNAVAILABLE');
    }
    req.log.info({ runId, profile: body.profile, maxCostUsd: body.maxCostUsd, fresh: body.fresh, actor: record.startedBy, mock }, 'look bench started');
    const release = () => {
      if (run.timer) clearTimeout(run.timer);
      run.timer = null;
      if (active === run) active = null;
    };
    // Its time limit: a run still going is stopped (INTERRUPTED), never left holding the bench.
    run.timer = setTimeout(() => stop(run, `the run passed its time limit of ${maxMinutes} minutes`), maxMinutes * 60_000);
    run.timer.unref();
    run.done = execute(record, run, release).finally(release);
    return reply.code(202).send({ runId, profile: body.profile, maxCostUsd: body.maxCostUsd, fresh: body.fresh, startedAt: record.startedAt, url: `/api/animation/look-bench/${runId}` });
  });

  /** The recent runs, newest first, and the one running now; a run whose record cannot be read is skipped, with a note. */
  app.get('/api/animation/look-bench', async () => {
    const ids = [...new Set((await storage.list(`${LOOK_BENCH_PREFIX}/`)).map((o) => o.key.slice(LOOK_BENCH_PREFIX.length + 1).split('/')[0]!))]
      .filter((id) => RUN_ID.test(id))
      .sort()
      .reverse()
      .slice(0, RECENT);
    const notes: string[] = [];
    const read = await Promise.all(
      ids.map((id) =>
        readRecord(id).catch((err: unknown) => {
          notes.push(`run ${id} skipped: ${message(err)}`);
          return null;
        }),
      ),
    );
    const runs = read.filter((r): r is LookBenchRecord => r !== null).map(view);
    return {
      active: active ? { runId: active.runId } : null,
      notes,
      runs: runs.map((r) => ({ runId: r.runId, status: r.status, profile: r.profile, maxCostUsd: r.maxCostUsd, fresh: r.fresh, startedAt: r.startedAt, finishedAt: r.finishedAt, spentUsd: r.spentUsd, judged: r.judged, ok: r.ok, url: `/api/animation/look-bench/${r.runId}` })),
    };
  });

  /** Stop the active run: it is recorded INTERRUPTED with "cancelled" (404: no such run; 409: it is not running). */
  app.post('/api/animation/look-bench/:runId/cancel', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = active;
    if (run && run.runId === runId) {
      stop(run, CANCELLED);
      req.log.info({ runId, actor: actorOf(req) }, 'look bench cancelled');
      return reply.code(202).send({ runId, status: 'CANCELLING', url: `/api/animation/look-bench/${runId}` });
    }
    const record = RUN_ID.test(runId) ? await readRecord(runId) : null;
    if (!record) throw new NotFoundError('Look bench run', runId);
    throw new ConflictError(`Look bench run ${runId} is not running (${view(record).status}): only the active run can be cancelled`);
  });

  /** A run: its run.json, with a same-origin URL for each file. */
  app.get('/api/animation/look-bench/:runId', async (req) => {
    const { runId } = req.params as { runId: string };
    const record = RUN_ID.test(runId) ? await readRecord(runId) : null;
    if (!record) throw new NotFoundError('Look bench run', runId);
    return view(record);
  });

  /** One file of a run, by its path in the run (only files the run lists; nothing outside its prefix). */
  app.get('/api/animation/look-bench/:runId/files/*', async (req, reply) => {
    const { runId, '*': path } = req.params as { runId: string; '*': string };
    if (!isRunFilePath(path)) throw new DomainError(`Not a path inside a run: "${path.slice(0, 200)}"`, 400, 'BAD_PATH');
    const record = RUN_ID.test(runId) ? await readRecord(runId) : null;
    if (!record) throw new NotFoundError('Look bench run', runId);
    const file = (Array.isArray(record.files) ? record.files : []).find((f) => f.path === path);
    if (!file) throw new NotFoundError(`File of look bench run ${runId}`, path);
    let bytes: Uint8Array;
    try {
      bytes = await storage.get(`${runPrefix(runId)}/${path}`);
    } catch (err) {
      throw new ConflictError(`The file is not in storage (${message(err)})${storage.info.mock ? ': MOCK storage is in memory and was emptied by a restart' : ''}`);
    }
    if (file.contentType === 'video/mp4') return sendRanged(req, reply, bytes, file.contentType, { mock: record.mock.image });
    return reply.header('cache-control', 'private, max-age=3600').type(file.contentType).send(Buffer.from(bytes));
  });
}
