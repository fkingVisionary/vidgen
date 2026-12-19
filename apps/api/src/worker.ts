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
  const shutdown = async (signal: string) => {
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
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'error during worker shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
