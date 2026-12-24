import { startBackground } from './background.ts';
import { createBoundContainer } from './container.ts';
import { loadEnv } from './env.ts';
import { createLogger } from './logger.ts';

/**
 * Standalone worker: the same queue and scheduler as the embedded one,
 * without HTTP. Keep the studio's feature flags and provider credentials
 * consistent on all worker replicas, including any embedded ones.
 */
async function main() {
  const env = loadEnv();
  const logger = createLogger(env, 'worker');
  const c = await createBoundContainer(env, logger);
  const stopBackground = startBackground(c, 'worker');

  let shuttingDown = false;
  let exitCode = 0;
  const shutdown = async (signal: string, code = 0) => {
    // A crash during a shutdown already under way still ends the process non-zero.
    exitCode = Math.max(exitCode, code);
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'worker shutting down');
    const force = setTimeout(() => {
      logger.error('worker shutdown timed out; exiting');
      process.exit(1);
    }, 25_000);
    force.unref();
    try {
      await stopBackground();
      await c.close();
      process.exit(exitCode);
    } catch (err) {
      logger.error({ err }, 'error during worker shutdown');
      process.exit(1);
    }
  };
  // KI-921: a throw outside any promise, or a rejection nothing handles, used to end the worker at once, leaving its
  // running jobs to wait out their 15-minute lock. It is logged once, then the worker stops as it does on SIGTERM (jobs
  // released) and exits non-zero. A second one meanwhile is neither logged nor started again.
  let crashed = false;
  const crash = (kind: string) => (err: unknown) => {
    if (crashed) return;
    crashed = true;
    // Also should the process end by itself before the shutdown does (nothing left to wait for): never a clean exit.
    process.exitCode = 1;
    logger.fatal({ err }, `${kind}: worker shutting down`);
    void shutdown(kind, 1);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('uncaughtException', crash('uncaughtException'));
  process.on('unhandledRejection', crash('unhandledRejection'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
