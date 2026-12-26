/**
 * The pilot rehearsal's server (PILOT-DRY): the app's own server (apps/api/src/server.ts) with every provider MOCK,
 * booted in this process so that the boot seed can give Say What? its brand files in the same storage the app reads.
 *
 * Why not `pnpm start` with STORAGE_PROVIDER=mock: the boot seed (apps/api/src/seed.ts) skips Say What? on MOCK storage
 * ("its brand files need durable storage"), and MOCK storage lives in the server's memory, so a separate seed process
 * could not fill it anyway. Here storage is a MOCK store kept on disk (disk-storage.ts) so that a restart mid-render
 * can be rehearsed, as production's bucket survives a deploy.
 *
 * REHEARSAL_AI:
 * - `mock` (default): the app's MOCK AI, as `AI_PROVIDER=mock` gives it (its only fixtures are the topic ideas).
 * - `scripted`: the scripted model of scripted-ai.ts in the AI slot (not MOCK, so the real stages run), the MOCK
 *   pictures charged as a picture service charges, and the scripted research stage and the small picture size of
 *   scripted-stages.ts (see there). Everything else stays MOCK unless REHEARSAL_VOICE says.
 * REHEARSAL_VOICE:
 * - `mock` (default): the app's MOCK voice. Every storyboard is timed against MOCK narration, which never passes its
 *   gate (MOCK_NARRATION), so the stories stop there.
 * - `scripted`: the scripted voice of scripted-voice.ts (the MOCK voice's timings, a speech-like signal, reported as not
 *   MOCK), on this storage reported as durable (the voice refuses MOCK storage for a voice that is not MOCK). The
 *   music, video, render, research and publishing slots stay MOCK.
 * REHEARSAL_PLATFORM:
 * - unset (default): no publishing client, as a server without the platform's client id: Gate 2's Approve is refused in
 *   the page's words and nothing is recorded (PILOT-DRY).
 * - `scripted`: the scripted platform of the Gate 2 fixtures (test/fixtures/episode-gate2.ts: no network, a token and
 *   video id answered in place) as the publishing client, and Say What? connected to a stand-in account, so that Gate 2's
 *   Approve is taken, recorded (LEARN-0) and uploaded to nowhere (PILOT-DRY-2). No credential: the client id is a
 *   placeholder and the stand-in refresh token is sealed with the development key.
 *
 * Production's flags: EPISODES_ENABLED, AUTOPILOT_ENABLED on, EPISODES_AUTOPITCH off, QA_MODEL set, the raised
 * ceilings (STUDIO_MAX_VIDEO_COST_USD 16, ANIMATION_MAX_COST_USD 25), the director's read of the staging on, the small
 * vision model of the picture checks and the gap reader named, VOICE_MAX_CHARACTERS 12000, DISPLAY_FX_RATE 1.45.
 * No credential is read: the env is built from DATABASE_URL alone (taken from .env) and these flags.
 *
 * Only a rehearsal database is ever opened (KI-985): one whose name does not contain "rehearsal" is refused before
 * anything connects to it, on every start, not only where REHEARSAL_RESET=1 empties it. `check` says that alone, for a
 * script that has the database's tables to make first.
 *
 *   REHEARSAL_DIR=/tmp/rehearsal PORT=3471 pnpm exec tsx scripts/rehearsal/server.ts [check]
 *
 * Two readings of its own, beside the app's (KI-985): GET /api/rehearsal/ledger, what the ledger holds for each project
 * and job of an episode and whether anything was sent to a publisher; and GET /api/rehearsal/moving, when anything last
 * happened, for the driver to tell a long step from one that has stopped.
 */
import { readFileSync, existsSync } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseEnv as parseEnvFile } from 'node:util';
import { seedAnimationLibrary, seedSayWhat } from '../../modules/animation/src/index.ts';
import { TOPIC_IDEAS_MOCK_FIXTURES, YouTubeClient, tokenKey } from '../../modules/judge/src/index.ts';
import type { Database } from '../../packages/database/src/index.ts';
import { truncateAll } from '../../packages/database/src/testing.ts';
import { ProjectService } from '../../packages/pipeline/src/index.ts';
import { ALL_MOCK, createProviders, describeProviders, type ProviderSet } from '../../packages/providers/src/index.ts';
import { buildApp } from '../../apps/api/src/app.ts';
import { createContainer, runsEpisodeSweep } from '../../apps/api/src/container.ts';
import { seedDemoProject } from '../../apps/api/src/demo.ts';
import { parseEnv, type Env } from '../../apps/api/src/env.ts';
import { createLogger } from '../../apps/api/src/logger.ts';
import { DiskStorage } from './disk-storage.ts';
import { forgetRehearsal } from './faults.ts';

const ROOT = resolve(import.meta.dirname, '../..');

/**
 * DATABASE_URL from the environment, else from the worktree's .env (no other value of it is used). It is read by the
 * same parser as the migrations' config reads it by (packages/database/prisma.config.ts): the database whose name is
 * checked is the one they change.
 */
function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = resolve(ROOT, '.env');
  if (!existsSync(file)) throw new Error('DATABASE_URL is not set and there is no .env');
  const url = parseEnvFile(readFileSync(file, 'utf8')).DATABASE_URL;
  if (!url) throw new Error('.env has no DATABASE_URL');
  return url;
}

/**
 * KI-985: the name of the database a rehearsal may open. It is emptied, seeded and written to for hours, so its name
 * must say that it is one. Only the name is said when it is refused: the address holds a password.
 */
export function rehearsalDatabaseName(url: string): string {
  // An address that cannot be read is not repeated either: the error of new URL() holds all of it.
  if (!URL.canParse(url)) throw new Error('DATABASE_URL is not an address with a database in it');
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!name.includes('rehearsal')) {
    throw new Error(`Refusing to open the database "${name}": a rehearsal runs on one with "rehearsal" in its name`);
  }
  return name;
}

export const REHEARSAL_FLAGS = {
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  WORKER_ENABLED: 'true',
  WORKER_CONCURRENCY: '1',
  EPISODES_ENABLED: 'true',
  AUTOPILOT_ENABLED: 'true',
  EPISODES_AUTOPITCH: 'false',
  QA_MODEL: 'qa-rehearsal-model',
  STUDIO_MAX_VIDEO_COST_USD: '16',
  ANIMATION_MAX_COST_USD: '25',
  ANIMATION_QA_MODEL: 'fake-vision',
  ANIMATION_GAP_READER_MODEL: 'fake-vision',
  ANIMATION_DIRECTOR_REVIEW: 'on',
  VOICE_MAX_CHARACTERS: '12000',
  DISPLAY_FX_RATE: '1.45',
} as const;

/**
 * The seed gives Say What? its own voice (SW-011), a profile for the real voice provider; with the voice slot MOCK no
 * story can be narrated on it (the profile is refused as being for another voice provider than the configured one:
 * each story escalates cannot-start). The rehearsal gives the channel a profile for the MOCK voice instead, as
 * the owner would on the voice profiles page (POST /api/voice/profiles, then the channel's voice), once.
 */
async function mockVoiceForSayWhat(c: ReturnType<typeof createContainer>, logger: ReturnType<typeof createLogger>): Promise<void> {
  if (!c.providers.voice.info.mock && c.providers.voice.info.name !== 'scripted-voice') return;
  const channel = await c.db.channel.findUnique({ where: { slug: 'say-what' }, select: { id: true, voiceProfileFamilyId: true } });
  if (!channel) return;
  const current = channel.voiceProfileFamilyId ? await c.db.voiceProfile.findFirst({ where: { familyId: channel.voiceProfileFamilyId }, orderBy: { version: 'desc' }, select: { provider: true } }) : null;
  if (current?.provider === c.providers.voice.info.name) return;
  const made = await c.voice.createProfileFamily({ name: `Say What? narrator (rehearsal, ${c.providers.voice.info.name} voice)` }, 'rehearsal');
  await c.db.channel.update({ where: { id: channel.id }, data: { voiceProfileFamilyId: made.familyId } });
  logger.warn({ familyId: made.familyId, was: current?.provider ?? null }, "rehearsal: Say What?'s voice is a MOCK voice profile (the seeded one is for the real provider)");
}

/** Money as the ledger's rows hold it, summed as the app sums it (a vendor's figure, else our estimate). */
const usdOf = (c: { actualCostUsd: unknown; estimatedCostUsd: unknown }): number =>
  Number(c.actualCostUsd ?? c.estimatedCostUsd ?? 0);
const sum = (ns: readonly number[]): number => Math.round(ns.reduce((a, b) => a + b, 0) * 1e6) / 1e6;

/**
 * When a file of the assembly's or the final check's last changed. Putting the video together says nothing to the
 * database for as long as it takes (half an hour on a busy machine), while the file it writes grows.
 */
async function lastWritten(dir: string | undefined): Promise<Date | null> {
  const names = dir ? await readdir(dir, { recursive: true }).catch(() => []) : [];
  const times = await Promise.all(names.map((n) => stat(resolve(dir!, n)).then((s) => s.mtimeMs, () => 0)));
  return times.length ? new Date(Math.max(...times)) : null;
}

/** The rehearsal's own readings, straight from the tables, so that the pages are not held against themselves. */
function rehearsalRoutes(app: Awaited<ReturnType<typeof buildApp>>, db: Database): void {
  app.get('/api/rehearsal/ledger', async (req) => {
    const episodeId = String((req.query as { episodeId?: unknown }).episodeId ?? '');
    const episode = await db.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { frameProjectId: true } });
    const projects = await db.project.findMany({
      where: { OR: [{ id: episode.frameProjectId }, { episodeId }] },
      select: { id: true, title: true, kind: true, status: true },
      orderBy: { createdAt: 'asc' },
    });
    const ids = projects.map((p) => p.id);
    const calls = await db.providerCall.findMany({
      where: { projectId: { in: ids } },
      select: {
        projectId: true,
        jobId: true,
        status: true,
        estimatedCostUsd: true,
        actualCostUsd: true,
        costBasis: true,
      },
    });
    const jobs = await db.job.findMany({
      where: { projectId: { in: ids } },
      select: { id: true, projectId: true, type: true, status: true, attempts: true },
      orderBy: { createdAt: 'asc' },
    });
    return {
      usd: sum(calls.map(usdOf)),
      calls: calls.length,
      unpriced: calls.filter((c) => c.costBasis === 'UNPRICED').length,
      failedCalls: calls.filter((c) => c.status === 'FAILED').length,
      projects: projects.map((p) => ({ ...p, usd: sum(calls.filter((c) => c.projectId === p.id).map(usdOf)) })),
      jobs: jobs.map((j) => ({ ...j, usd: sum(calls.filter((c) => c.jobId === j.id).map(usdOf)) })),
      publications: await db.publication.count(),
    };
  });
  app.get('/api/rehearsal/moving', async () => {
    const [file, event, call, job, running] = await Promise.all([
      lastWritten(process.env.EPISODE_WORK_DIR),
      db.projectEvent.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true, message: true } }),
      db.providerCall.findFirst({ orderBy: { startedAt: 'desc' }, select: { startedAt: true, completedAt: true } }),
      db.job.findFirst({ orderBy: { updatedAt: 'desc' }, select: { updatedAt: true, type: true, status: true } }),
      db.job.findMany({
        where: { status: { in: ['QUEUED', 'RUNNING'] } },
        select: { type: true, status: true, runAfter: true, projectId: true },
      }),
    ]);
    return { file, event, call, job, running };
  });
}

/** The stand-ins of REHEARSAL_AI=scripted: the model, the pictures, and the stages put in the job runner. */
async function scriptedStandIns(mocks: ProviderSet, env: Env) {
  const s = await import('./scripted-ai.ts');
  const st = await import('./scripted-stages.ts');
  return {
    providers: { ai: new s.ScriptedAI(mocks.ai), image: new st.ScriptedImages() },
    install: (c: ReturnType<typeof createContainer>) => st.installScriptedStages(c, env),
  };
}

async function main(): Promise<void> {
  const database = databaseUrl();
  const databaseName = rehearsalDatabaseName(database);
  if (process.argv[2] === 'check') {
    console.log(`The rehearsal database is "${databaseName}"`);
    return;
  }
  const dir = process.env.REHEARSAL_DIR;
  if (!dir) throw new Error('REHEARSAL_DIR is not set (where the MOCK storage and the run files are kept)');
  await mkdir(dir, { recursive: true });
  if (process.env.REHEARSAL_RESET === '1') forgetRehearsal(dir);
  const mode = (process.env.REHEARSAL_AI ?? 'mock') as 'mock' | 'scripted';
  const env = parseEnv({
    ...REHEARSAL_FLAGS,
    DATABASE_URL: database,
    PORT: process.env.PORT ?? '3471',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
    WEB_DIST_DIR: '/nonexistent',
    ...(process.env.REHEARSAL_WORKER === '0' ? { WORKER_ENABLED: 'false' } : {}),
    ...(process.env.WORKER_POLL_INTERVAL_MS ? { WORKER_POLL_INTERVAL_MS: process.env.WORKER_POLL_INTERVAL_MS } : {}),
    ...(process.env.ANIMATION_RENDER_CONCURRENCY ? { ANIMATION_RENDER_CONCURRENCY: process.env.ANIMATION_RENDER_CONCURRENCY } : {}),
    // A story over its cost share (PILOT-DRY step 4): a lower ceiling per story for the episodes pitched on this run.
    ...(process.env.REHEARSAL_STORY_CAP_USD ? { STUDIO_MAX_VIDEO_COST_USD: process.env.REHEARSAL_STORY_CAP_USD } : {}),
  });
  const logger = createLogger(env, 'api');
  const scriptedVoice = process.env.REHEARSAL_VOICE === 'scripted';
  const storage = new DiskStorage(resolve(dir, 'storage'), { durable: scriptedVoice });
  const mocks = createProviders(ALL_MOCK, { aiFixtures: TOPIC_IDEAS_MOCK_FIXTURES });
  let providers: ProviderSet = { ...mocks, storage };
  if (scriptedVoice) providers = { ...providers, voice: new (await import('./scripted-voice.ts')).ScriptedVoice() };
  const scripted = mode === 'scripted' ? await scriptedStandIns(mocks, env) : null;
  if (scripted) providers = { ...providers, ...scripted.providers };
  // Only the scripted slots may be other than MOCK, and only by their own names: nothing real is ever wired.
  const allowed = new Set([
    ...(scripted ? ['AI:fake-ai', 'IMAGE:scripted-images'] : []),
    ...(scriptedVoice ? ['VOICE:scripted-voice', 'STORAGE:rehearsal-disk'] : []),
  ]);
  const notMock = describeProviders(providers).filter((p) => !p.mock).map((p) => `${p.kind}:${p.name}`);
  const refused = notMock.filter((p) => !allowed.has(p));
  if (refused.length) throw new Error(`Refusing to start: not MOCK: ${refused.join(', ')}`);

  // REHEARSAL_PLATFORM=scripted: the publishing client answers from a script, never from the network.
  const platform = process.env.REHEARSAL_PLATFORM === 'scripted' ? (await import('../../test/fixtures/episode-gate2.ts')) : null;
  const youtube = platform ? new YouTubeClient({ clientId: 'rehearsal-stand-in', clientSecret: 'rehearsal-stand-in', fetch: platform.scriptedPlatform().fetch }) : undefined;

  // The boot seed (apps/api/src/seed.ts), into this server's storage.
  const c = createContainer(env, logger, { providers, ...(youtube ? { youtube } : {}) });
  if (process.env.REHEARSAL_RESET === '1') {
    // A fresh rehearsal (only a rehearsal database gets this far).
    await truncateAll(c.db);
    logger.warn('rehearsal: the database was emptied (REHEARSAL_RESET=1)');
  }
  const demo = await seedDemoProject(c.db, new ProjectService({ db: c.db }));
  logger.info({ demo }, 'rehearsal seed: demo project');
  const library = await seedAnimationLibrary(c.db, storage);
  logger.info({ channelId: library.channelId, created: library.created }, 'rehearsal seed: History & Economics');
  const sw = await seedSayWhat(c.db, storage, { voice: { model: 'eleven_v4', outputFormat: 'mp3_44100_128' }, root: ROOT });
  logger.info({ sayWhat: sw }, 'rehearsal seed: Say What?');
  await mockVoiceForSayWhat(c, logger);
  scripted?.install(c);
  if (platform) {
    const channel = await c.db.channel.findUnique({ where: { slug: 'say-what' }, select: { id: true } });
    if (channel && !(await c.db.channelConnection.findUnique({ where: { channelId: channel.id } }))) await platform.connectChannel(c.db, channel.id, tokenKey(env), { title: 'Say What? (rehearsal stand-in)' });
    logger.warn('rehearsal: publishing goes to the scripted platform (REHEARSAL_PLATFORM=scripted): nothing leaves this machine');
  }

  const app = await buildApp(c);
  rehearsalRoutes(app, c.db);
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down: draining HTTP and worker');
    const force = setTimeout(() => {
      logger.error('shutdown timed out; exiting');
      process.exit(1);
    }, 25_000);
    force.unref();
    try {
      // As apps/api/src/server.ts (RESUME-1): the worker is told before the HTTP server drains, so a render in hand is
      // abandoned and its job handed back at once, without using an attempt.
      const workerStopped = c.runner.stop();
      await app.close();
      await workerStopped;
      await c.close();
      logger.info('shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled promise rejection'));
  await app.listen({ port: env.PORT, host: env.HOST });
  // REHEARSAL_WORKER=0: the HTTP API alone (no worker, no sweeps), as a new deployment serves the page before its
  // worker claims anything: the restart rehearsal reads the episode page in that gap (RESUME-1's "Waits to carry on").
  if (process.env.REHEARSAL_WORKER === '0') {
    logger.warn({ port: env.PORT }, 'rehearsal server started without its worker (REHEARSAL_WORKER=0): it only serves the API');
    return;
  }
  c.runner.start();
  c.ideasScheduler.start();
  // LEARN-0: the owner decisions' reconciler, as the app's server starts it with the worker.
  c.decisionReconciler.start();
  c.publisher.start();
  if (runsEpisodeSweep(env, 'server')) c.director?.start();
  logger.info({ port: env.PORT, mode, voice: providers.voice.info.name, storage: providers.storage.info.name, platform: platform ? 'scripted' : 'none' }, 'rehearsal server started');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
