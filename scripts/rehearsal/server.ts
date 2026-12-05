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
 * - `scripted`: the scripted model of scripted-ai.ts in the AI slot (not MOCK, so the real stages run) and the
 *   scripted stages of scripted-stages.ts in place of research, story and script (see there). Everything else, the
 *   voice, pictures, music, video, render and publishing slots, stays MOCK.
 *
 * Production's flags: EPISODES_ENABLED, AUTOPILOT_ENABLED on, EPISODES_AUTOPITCH off, QA_MODEL set, the raised
 * ceilings (STUDIO_MAX_VIDEO_COST_USD 16, ANIMATION_MAX_COST_USD 5), VOICE_MAX_CHARACTERS 12000, DISPLAY_FX_RATE 1.45.
 * No credential is read: the env is built from DATABASE_URL alone (taken from .env) and these flags.
 *
 *   REHEARSAL_DIR=/tmp/pilotdry PORT=3471 pnpm exec tsx scripts/rehearsal/server.ts
 */
import { readFileSync, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { seedAnimationLibrary, seedSayWhat } from '../../modules/animation/src/index.ts';
import { TOPIC_IDEAS_MOCK_FIXTURES } from '../../modules/judge/src/index.ts';
import { truncateAll } from '../../packages/database/src/testing.ts';
import { ProjectService } from '../../packages/pipeline/src/index.ts';
import { ALL_MOCK, createProviders, describeProviders, type ProviderSet } from '../../packages/providers/src/index.ts';
import { buildApp } from '../../apps/api/src/app.ts';
import { createContainer, runsEpisodeSweep } from '../../apps/api/src/container.ts';
import { seedDemoProject } from '../../apps/api/src/demo.ts';
import { parseEnv } from '../../apps/api/src/env.ts';
import { createLogger } from '../../apps/api/src/logger.ts';
import { DiskStorage } from './disk-storage.ts';

const ROOT = resolve(import.meta.dirname, '../..');

/** DATABASE_URL from the environment, else from the worktree's .env (that line alone: no other value is read). */
function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = resolve(ROOT, '.env');
  if (!existsSync(file)) throw new Error('DATABASE_URL is not set and there is no .env');
  const line = readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('DATABASE_URL='));
  if (!line) throw new Error('.env has no DATABASE_URL');
  return line.slice('DATABASE_URL='.length).trim();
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
  ANIMATION_MAX_COST_USD: '5',
  VOICE_MAX_CHARACTERS: '12000',
  DISPLAY_FX_RATE: '1.45',
} as const;

async function main(): Promise<void> {
  const dir = process.env.REHEARSAL_DIR;
  if (!dir) throw new Error('REHEARSAL_DIR is not set (where the MOCK storage and the run files are kept)');
  await mkdir(dir, { recursive: true });
  const mode = (process.env.REHEARSAL_AI ?? 'mock') as 'mock' | 'scripted';
  const env = parseEnv({
    ...REHEARSAL_FLAGS,
    DATABASE_URL: databaseUrl(),
    PORT: process.env.PORT ?? '3471',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
    WEB_DIST_DIR: '/nonexistent',
    ...(process.env.WORKER_POLL_INTERVAL_MS ? { WORKER_POLL_INTERVAL_MS: process.env.WORKER_POLL_INTERVAL_MS } : {}),
    ...(process.env.ANIMATION_RENDER_CONCURRENCY ? { ANIMATION_RENDER_CONCURRENCY: process.env.ANIMATION_RENDER_CONCURRENCY } : {}),
  });
  const logger = createLogger(env, 'api');
  const storage = new DiskStorage(resolve(dir, 'storage'));
  const mocks = createProviders(ALL_MOCK, { aiFixtures: TOPIC_IDEAS_MOCK_FIXTURES });
  let providers: ProviderSet = { ...mocks, storage };
  let scripted: { install: (c: ReturnType<typeof createContainer>) => void } | null = null;
  if (mode === 'scripted') {
    const s = await import('./scripted-ai.ts');
    const ai = new s.ScriptedAI(mocks.ai);
    providers = { ...providers, ai };
    const st = await import('./scripted-stages.ts');
    scripted = { install: (c) => st.installScriptedStages(c, ai) };
  }
  const notMock = describeProviders(providers).filter((p) => !p.mock).map((p) => p.kind);
  if (notMock.length && !(mode === 'scripted' && notMock.join() === 'AI')) throw new Error(`Refusing to start: not MOCK: ${notMock.join(', ')}`);

  // The boot seed (apps/api/src/seed.ts), into this server's storage.
  const c = createContainer(env, logger, { providers });
  if (process.env.REHEARSAL_RESET === '1') {
    // A fresh rehearsal: only a rehearsal database is ever emptied.
    if (!/pilotdry|rehearsal/.test(env.DATABASE_URL)) throw new Error('REHEARSAL_RESET empties the database: its name must contain "pilotdry" or "rehearsal"');
    await truncateAll(c.db);
    logger.warn('rehearsal: the database was emptied (REHEARSAL_RESET=1)');
  }
  const demo = await seedDemoProject(c.db, new ProjectService({ db: c.db }));
  logger.info({ demo }, 'rehearsal seed: demo project');
  const library = await seedAnimationLibrary(c.db, storage);
  logger.info({ channelId: library.channelId, created: library.created }, 'rehearsal seed: History & Economics');
  const sw = await seedSayWhat(c.db, storage, { voice: { model: 'eleven_v4', outputFormat: 'mp3_44100_128' }, root: ROOT });
  logger.info({ sayWhat: sw }, 'rehearsal seed: Say What?');
  scripted?.install(c);

  const app = await buildApp(c);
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
      await app.close();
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
  c.runner.start();
  c.ideasScheduler.start();
  c.publisher.start();
  if (runsEpisodeSweep(env, 'server')) c.director?.start();
  logger.info({ port: env.PORT, mode }, 'rehearsal server started');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
