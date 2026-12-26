import type { HealthView } from '@docengine/core';
import { describeProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { hasDashboardCredentials } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { studioUser } from '../studio-auth.ts';
import { APP_VERSION } from '../version.ts';

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref())]);

/**
 * KI-990: how many videos are on their way to YouTube now (publications UPLOADING), so that whoever deploys can wait the
 * few minutes one takes instead of restarting the server under it. Null: it could not be told. It never fails the check.
 */
async function uploadsUnderWay(c: AppContainer): Promise<number | null> {
  try {
    return await withTimeout(c.db.publication.count({ where: { status: 'UPLOADING' } }), 3_000);
  } catch {
    return null;
  }
}

/**
 * Public (no auth): used by Railway's deploy health check, which is told only whether the app is ready. The full
 * report is for the signed-in owner (KI-920). Reveals no secrets either way.
 */
export async function healthRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  app.get('/api/health', async (req, reply) => {
    // Connectivity was checked once at startup; a check still running reads as not confirmed. Both waits run together.
    const [database, connectivity] = await Promise.all([
      withTimeout(c.db.$queryRaw`SELECT 1`, 3_000).then(
        (): HealthView['database'] => 'ok',
        (err: unknown): HealthView['database'] => {
          app.log.error({ err: err instanceof Error ? err.message : String(err) }, 'health check: database unreachable');
          return 'error';
        },
      ),
      withTimeout(c.connectivity.done, 3_000).catch(() => c.connectivity.current()),
    ]);
    const member = studioUser(req);
    // KI-920: with the shared password the report (version, commit, providers, what failed at start-up) goes only to a
    // request that carries it. With no password configured (development) the whole app is open, and so is this.
    const diagnostics = c.env.STUDIO_AUTH === 'accounts'
      ? member?.role === 'OWNER' || member?.role === 'PRODUCER'
      : !c.env.DASHBOARD_PASSWORD || hasDashboardCredentials(req);
    if (!diagnostics) {
      // The platform only needs readiness. Keep diagnostics within the production team.
      return reply.code(database === 'ok' ? 200 : 503).send({ status: database === 'ok' ? 'ok' : 'degraded' });
    }
    const providers = describeProviders(c.providers);
    const uploading = database === 'ok' ? await uploadsUnderWay(c) : null;
    const body: HealthView = {
      status: database === 'ok' ? 'ok' : 'degraded',
      version: APP_VERSION,
      commit: c.env.RAILWAY_GIT_COMMIT_SHA ?? null,
      environment: c.env.NODE_ENV,
      database,
      worker: c.runner.running ? 'embedded' : 'disabled',
      mockMode: providers.some((p) => p.mock),
      providers,
      realStages: c.realStages,
      episodes: c.env.EPISODES_ENABLED,
      uploading,
      ...connectivity,
    };
    return reply.code(database === 'ok' ? 200 : 503).send(body);
  });
}
