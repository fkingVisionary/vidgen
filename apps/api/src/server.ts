import { buildApp } from './app.ts';
import { startBackground } from './background.ts';
import { createBoundContainer } from './container.ts';
import { loadEnv } from './env.ts';
import { createLogger } from './logger.ts';
import { APP_VERSION } from './version.ts';

/**
 * Production entry point: HTTP API + dashboard, with the job worker embedded
 * (WORKER_ENABLED=true) so V1 runs as a single Railway service.
 */
async function main() {
  const env = loadEnv();
  if (env.WORKER_LANE === 'preview') throw new Error('WORKER_LANE=preview requires the standalone worker entry point.');
  const logger = createLogger(env);
  const c = await createBoundContainer(env, logger);
  const app = await buildApp(c);

  let stopBackground: (() => Promise<void>) | undefined;
  let shuttingDown = false;
  let exitCode = 0;
  const shutdown = async (signal: string, code = 0) => {
    // A crash during a shutdown already under way still ends the process non-zero.
    exitCode = Math.max(exitCode, code);
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down: draining HTTP and worker');
    const force = setTimeout(() => {
      logger.error('shutdown timed out; exiting');
      process.exit(1);
    }, 25_000);
    force.unref();
    try {
      // The worker is told before the HTTP server drains: a render in hand is abandoned and its job released at once (KI-23).
      await Promise.all([stopBackground?.(), app.close()]);
      await c.close();
      logger.info('shutdown complete');
      process.exit(exitCode);
    } catch (err) {
      logger.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  // KI-921: a throw outside any promise used to end the process at once, leaving its running jobs to wait out their
  // 15-minute lock. It is logged once, then the process stops as it does on SIGTERM (jobs released) and exits non-zero
  // so the platform starts a new one. A second throw meanwhile is neither logged nor started again.
  let crashed = false;
  const crash = (err: unknown) => {
    if (crashed) return;
    crashed = true;
    // Also should the process end by itself before the shutdown does (nothing left to wait for): never a clean exit.
    process.exitCode = 1;
    logger.fatal({ err }, 'uncaught exception: shutting down');
    void shutdown('uncaughtException', 1);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled promise rejection'));

  await app.listen({ port: env.PORT, host: env.HOST });
  if (shuttingDown) return;
  stopBackground = startBackground(c, 'server');
  logger.info({ version: APP_VERSION, port: env.PORT, worker: env.WORKER_ENABLED, env: env.NODE_ENV }, 'documentary engine started');
}

main().catch((err) => {
  // Configuration errors (missing env, unimplemented provider) land here with a readable message.
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
